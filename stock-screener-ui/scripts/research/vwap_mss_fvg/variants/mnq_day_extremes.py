#!/usr/bin/env python
"""W16 — NY-session MNQ=F day-extreme TARGET rules (research only).

The user question is: "NY session MNQ, FVG entry, target day high or day low."
This changes the TARGET of the frozen fill-honest ``mss5 + next_open`` entry,
not its signal or its fill. Three PRE-REGISTERED checks are run once each:

    prev_high_low     longs target the PREVIOUS session high, shorts the
                      previous session low. Both are fixed before the session,
                      so no bar of the current session can leak into them.
    running_high_low  longs target the running session high built from bars
                      STRICTLY BEFORE the fill bar, shorts the running low.
    next_open_1to1    W15 ``mnq_mss5_next_open`` verbatim, as the attribution
                      control (1:1 FVG-edge stop).

Both day-extreme variants are a DIFFERENT STRATEGY with an achieved R:R that is
not 1:1. They are NOT a promotion of the 1:1 rule and a positive result here
must never be read as validation of the 1:1 hypothesis.

Entry, HTF causality, stop and fill honesty are inherited unchanged: swing-5 5m
MSS usable only at/after the HTF close mapped forward to 1m, strict 1m FVG,
VWAP on, market entry at the open of the bar after the FVG, stop at the opposite
FVG edge, no entry at/after 15:30 ET, stop checked before target, no profit exit
on the entry-fill bar, gap-through stops filled at the bar OPEN, one position
per event. A magnet is skipped at decision time when the target is not strictly
beyond entry by more than the spread; a skipped entry frees the position for a
later MSS.

COST SOURCE ASSUMPTION (explicit, pre-declared): Yahoo has no bid/ask. The
spread is the FROZEN Dukascopy RTH train median (1.1223217391305957 pts), the
same assumption as W15 and ``oos_yf.py``; it is assumed, not observed. The
0.5x / 1x / 2x sweep uses that constant as its base.

Gate is the verbatim hard gate from STATE.md, fail-closed (n<30 =>
INSUFFICIENT). Independence is inherited from the W15 artifact: MNQ=F and NQ=F
track the same index, so gate (d) is not satisfied in substance.

Reproduce: .venv/bin/python -m scripts.research.vwap_mss_fvg.variants.mnq_day_extremes
"""
from __future__ import annotations

import fcntl
import json
import os
import sys
from typing import Any, Callable

import numpy as np
import pandas as pd

from scripts.research.vwap_mss_fvg import strategy as S  # noqa: E402
from scripts.research.vwap_mss_fvg.variants import entry_timing as E  # noqa: E402
from scripts.research.vwap_mss_fvg.variants import fill_frequency as F  # noqa: E402
from scripts.research.vwap_mss_fvg.variants import mnq_ny_session as MN  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", "..", ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

SYMBOL = MN.SYMBOL_MNQ
SWING, HTF_MIN = MN.SWING, MN.HTF_MIN
TIMING, STRICT_FVG, VWAP_ON = MN.TIMING, MN.STRICT_FVG, MN.VWAP_ON
FROZEN_SPREAD = MN.FROZEN_SPREAD
MIN_N, ALPHA = MN.MIN_N, MN.ALPHA
N_BOOT, N_PERM = MN.N_BOOT, MN.N_PERM
SPREAD_MULTIPLIERS = MN.SPREAD_MULTIPLIERS
SEED = S.SEED

VARIANTS: tuple[str, ...] = ("prev_high_low", "running_high_low", "next_open_1to1")
DAY_EXTREME_VARIANTS = VARIANTS[:2]
RECORD_KEYS: tuple[str, ...] = (
    "id", "topic", "variant", "gate_result", "numbers", "artifact", "note"
)
NUMBER_KEYS: tuple[str, ...] = (
    "sessions", "n", "wr", "mean_R", "ci_low", "placebo_p",
    "same_bar_target_share", "gap_stop_share", "rr_median",
    "skipped_no_magnet", "cost_sweep", "delta_vs_control_R",
)
COST_KEYS: tuple[str, ...] = ("0.5", "1.0", "2.0")

GATE_TEXT = MN.GATE_TEXT  # verbatim from STATE.md; never paraphrased
ARTIFACT = "scripts/research/vwap_mss_fvg/variants/mnq_day_extremes.py"
ITEM = "reports/VWAP_MSS_FVG/LOOP/items/W16_mnq_day_extremes.json"
W15_ITEM = "reports/VWAP_MSS_FVG/LOOP/items/W15_mnq_ny_session.json"
LEDGER = "reports/VWAP_MSS_FVG/LOOP/LEDGER.md"

DIFFERENT_HYPOTHESIS_TEXT = (
    "Variants prev_high_low and running_high_low are a DIFFERENT STRATEGY: "
    "their achieved R:R is not 1:1. They are NOT a promotion of the 1:1 rule "
    "and any positive result here is not a validation of the 1:1 hypothesis."
)
COST_NOTE = MN.COST_NOTE
SESSION_NOTE = MN.SESSION_NOTE
INSTRUMENT_NOTE = MN.INSTRUMENT_NOTE


# --------------------------------------------------------------------------
# pure helpers
# --------------------------------------------------------------------------

def _num(value: Any, digits: int = 6) -> float | None:
    if value is None:
        return None
    v = float(value)
    return round(v, digits) if np.isfinite(v) else None


def target_price(
    kind: str,
    side: int,
    entry: float,
    stop: float,
    day: S.Day,
    j: int,
    prev_extreme: float | None,
) -> float | None:
    """The causal target for a fill on bar `j`; never reads bar `j` or later."""
    if kind == "next_open_1to1":
        return S.trade_levels(int(side), float(entry), float(stop))
    if kind == "prev_high_low":
        if prev_extreme is None or not np.isfinite(float(prev_extreme)):
            return None
        return float(prev_extreme)
    if kind == "running_high_low":
        j = int(j)
        if j <= 0:
            return None
        prior = day.h[:j] if int(side) > 0 else day.l[:j]
        if not len(prior):
            return None
        return float(np.max(prior)) if int(side) > 0 else float(np.min(prior))
    raise ValueError(f"unknown target rule: {kind}")


def magnet_ok(side: int, entry: float, target: float | None, spread: float) -> bool:
    """Target must be strictly beyond entry by more than the round-turn cost."""
    if target is None or not np.isfinite(float(target)):
        return False
    side, entry, target, spread = int(side), float(entry), float(target), float(spread)
    if not np.isfinite(spread):
        return False
    return bool(target - entry > spread) if side > 0 else bool(entry - target > spread)


def previous_extremes(days: list[S.Day]) -> dict[Any, tuple[float | None, float | None]]:
    """Per session, the completed PREVIOUS session's high and low (RTH only)."""
    out: dict[Any, tuple[float | None, float | None]] = {}
    prev_high = prev_low = None
    for day in days:
        out[day.date] = (prev_high, prev_low)
        prev_high = float(np.max(day.h))
        prev_low = float(np.min(day.l))
    return out


def collect_variant(
    days: list[S.Day],
    mss_by_day: dict[Any, list[dict[str, Any]]],
    zones_by_day: dict[Any, list[dict[str, Any]]],
    kind: str,
    prev_by_date: dict[Any, tuple[float | None, float | None]],
    spread_pts: float = FROZEN_SPREAD,
) -> tuple[list[dict[str, Any]], int]:
    """Simulate each usable MSS once; return (trades, decision-time skips)."""
    if kind == "next_open_1to1":
        # Exact W15 attribution control: reuse its baseline, do not re-derive it.
        raw = MN.collect_baseline(days, mss_by_day, zones_by_day)
        for tr in raw:
            tr["rr_achieved"] = 1.0
        return raw, 0

    trades: list[dict[str, Any]] = []
    skipped = 0
    vwap_on = VWAP_ON
    for day in days:
        zones = zones_by_day.get(day.date, [])
        events = mss_by_day.get(day.date, [])
        prev_high, prev_low = prev_by_date.get(day.date, (None, None))
        busy_until = -1
        for event in events:
            mss_idx = int(event["idx"])
            if mss_idx <= busy_until or not S.entry_window_ok(mss_idx, mss_idx, day.t):
                continue
            side = int(event["dir"])
            zone = S.first_aligned_fvg(
                mss_idx, side, zones, spread=day.spread, atr=day.atr
            )
            if zone is None:
                continue
            if not S.entry_allowed(
                int(day.t[zone["idx"]]), float(day.c[zone["idx"]]),
                float(day.vwap[zone["idx"]]), side, vwap_on,
            ):
                continue
            stop = float(zone["bottom"] if side > 0 else zone["top"])
            j = int(zone["idx"]) + 1
            if j >= len(day.t) or not S.entry_window_ok(mss_idx, j, day.t):
                continue
            hit = E.next_open_fill(int(zone["idx"]), day.o)
            if hit is None:
                continue
            fill = float(hit["fill"])
            if (side > 0 and fill <= stop) or (side < 0 and fill >= stop):
                continue
            spread = float(day.spread[j])
            risk = abs(fill - stop)
            if risk <= 0:
                continue
            extreme = prev_high if side > 0 else prev_low
            target = target_price(kind, side, fill, stop, day, j, extreme)
            if not magnet_ok(side, fill, target, spread):
                skipped += 1
                continue  # decision time: the position stays free for a later MSS
            tr = S.simulate(
                side, fill, stop, float(target), day.o, day.h, day.l, day.c,
                day.t, j, spread,
            )
            edge = E.near_edge(zone)
            trades.append({
                **tr,
                "date": day.date,
                "entry_t": int(day.t[j]),
                "entry_idx": j,
                "entry": fill,
                "stop": stop,
                "target": float(target),
                "side": side,
                "mss_htf_idx": event.get("htf_idx"),
                "fvg_idx": zone["idx"],
                "spread": spread,
                "risk": risk,
                "fill_gap": bool(fill < edge) if side > 0 else bool(fill > edge),
                "same_bar_target": E.same_bar_target_reached(
                    side, day.h, day.l, float(target), j
                ),
                "rr_achieved": float(abs(float(target) - fill) / risk),
            })
            busy_until = j + tr["bars"]
    trades.sort(key=lambda tr: (str(tr["date"]), tr["entry_t"]))
    return trades, skipped


def matched_placebo_p(
    trades: list[dict[str, Any]],
    days: list[S.Day],
    kind: str,
    n_perm: int = N_PERM,
    seed: int = SEED,
    prev_by_date: dict[Any, tuple[float | None, float | None]] | None = None,
) -> float:
    """One-sided matched placebo: random same-session bars, matched risk/cost.

    For a day-extreme target the placebo applies the SAME target rule at the
    random bar, so the null removes entry timing/side information but keeps the
    target mechanism. Up to 12 fresh bars are drawn when a magnet is invalid;
    the final fallback (documented in the note) is the 1:1 edge target.
    """
    if not trades:
        return float("nan")
    by_date = {day.date: day for day in days}
    allowed: dict[Any, np.ndarray] = {}
    specs: list[tuple[Any, float, float | None, float | None]] = []
    for tr in trades:
        day = by_date.get(tr["date"])
        if day is None or float(tr["risk"]) <= 0:
            return float("nan")
        if tr["date"] not in allowed:
            allowed[tr["date"]] = np.flatnonzero(
                (day.t >= S.RTH_OPEN) & (day.t < S.LAST_ENTRY)
            )
        if not len(allowed[tr["date"]]):
            return float("nan")
        ph, pl = (prev_by_date or {}).get(tr["date"], (None, None))
        specs.append((tr["date"], float(tr["risk"]), ph, pl))

    rng = np.random.default_rng(seed)
    observed = float(np.mean([float(tr["R"]) for tr in trades]))
    counts = 0
    for _ in range(int(n_perm)):
        sample = np.empty(len(specs), dtype=float)
        for k, (date, risk, prev_high, prev_low) in enumerate(specs):
            day = by_date[date]
            side = int(rng.choice((-1, 1)))
            entry = stop = None
            target = None
            for _attempt in range(12):
                j = int(rng.choice(allowed[date]))
                entry = float(day.o[j])
                stop = entry - side * risk
                extreme = prev_high if side > 0 else prev_low
                candidate = target_price(kind, side, entry, stop, day, j, extreme)
                if magnet_ok(side, entry, candidate, float(day.spread[j])):
                    target, target_j = candidate, j
                    break
            if target is None:
                # A session with no valid magnet for the random side; keep the
                # sample size matched with the 1:1 exit instead of dropping it.
                target = S.trade_levels(side, float(entry), float(stop))
                target_j = j
            sample[k] = float(S.simulate(
                side, float(entry), float(stop), float(target), day.o, day.h,
                day.l, day.c, day.t, target_j, float(day.spread[target_j]),
            )["R"])
        if float(sample.mean()) >= observed - 1e-12:
            counts += 1
    return (1.0 + counts) / (1.0 + int(n_perm))


def trade_metrics(
    trades: list[dict[str, Any]],
    days: list[S.Day],
    kind: str,
    prev_by_date: dict[Any, tuple[float | None, float | None]] | None = None,
) -> dict[str, Any]:
    """Seeded bootstrap, matched placebo and the pre-declared cost sweep."""
    rs = [float(tr["R"]) for tr in trades]
    ci_low, ci_high = S.bootstrap_ci(rs, n_resamples=N_BOOT, seed=SEED)
    rr = [float(tr["rr_achieved"]) for tr in trades if np.isfinite(float(tr["rr_achieved"]))]
    placebo = (
        E.matched_placebo_p(trades, days, n_perm=N_PERM, seed=SEED)
        if kind == "next_open_1to1"
        else matched_placebo_p(trades, days, kind, n_perm=N_PERM, seed=SEED,
                               prev_by_date=prev_by_date or {})
    )
    return {
        "n": len(rs),
        "wr": _num(100.0 * float(np.mean(np.asarray(rs) > 0))) if rs else None,
        "mean_R": _num(np.mean(rs)) if rs else None,
        "ci_low": _num(ci_low),
        "ci_high": _num(ci_high),
        "placebo_p": _num(placebo),
        "same_bar_target_share": _num(F.same_bar_target_share(trades)),
        "gap_stop_share": _num(F.gap_stop_share(trades)),
        "cost_sweep": {k: _num(v) for k, v in F.cost_sweep(trades).items()},
        "rr_median": _num(np.median(rr)) if rr else None,
        "rr_min": _num(np.min(rr)) if rr else None,
        "rr_max": _num(np.max(rr)) if rr else None,
        "fill_honest": all(MN.fill_honesty_checks().values()),
    }


def independence_from_w15(
    w15_records: list[dict[str, Any]] | None = None,
    path: str | None = None,
) -> bool | None:
    """Inherit the W15 MNQ-vs-NQ verdict instead of re-fetching NQ."""
    records = w15_records
    if records is None:
        full = path or os.path.join(ROOT, W15_ITEM)
        if not os.path.isfile(full):
            return None
        with open(full) as fh:
            records = json.load(fh)
    for row in records or []:
        if row.get("variant") == "independence_check":
            value = (row.get("numbers") or {}).get("independent")
            return bool(value) if value is not None else None
    return None


def gate_result(metrics: dict[str, Any], independent: bool | None) -> str:
    """STATE.md verbatim, fail-closed; an unverified gate (d) is a FAIL."""
    if independent is None:
        return "FAIL"
    return MN.gate_result(metrics, independent)


def build_record(variant: str, metrics: dict[str, Any]) -> dict[str, Any]:
    """Emit the exact W16 schema; every caveat lives in the note."""
    sweep = metrics.get("cost_sweep")
    numbers = {
        "sessions": int(metrics["sessions"]) if metrics.get("sessions") is not None else None,
        "n": int(metrics["n"]) if metrics.get("n") is not None else None,
        "wr": _num(metrics.get("wr")),
        "mean_R": _num(metrics.get("mean_R")),
        "ci_low": _num(metrics.get("ci_low")),
        "placebo_p": _num(metrics.get("placebo_p")),
        "same_bar_target_share": _num(metrics.get("same_bar_target_share")),
        "gap_stop_share": _num(metrics.get("gap_stop_share")),
        "rr_median": _num(metrics.get("rr_median")),
        "skipped_no_magnet": (
            int(metrics["skipped_no_magnet"])
            if metrics.get("skipped_no_magnet") is not None else None
        ),
        "cost_sweep": (
            {key: _num((sweep or {}).get(key)) for key in COST_KEYS} if sweep else None
        ),
        "delta_vs_control_R": _num(metrics.get("delta_vs_control_R")),
    }
    note = (
        f"W16 {variant}: {metrics.get('note', '')} "
        f"{DIFFERENT_HYPOTHESIS_TEXT} {COST_NOTE} {INSTRUMENT_NOTE} {SESSION_NOTE} "
        f"Bootstrap 5,000 resamples and matched placebo 10,000 seeded "
        f"permutations (seed {SEED}); placebo uses the same target rule at a "
        f"random same-session bar (1:1 fallback when no magnet is valid). "
        f"Cost sweep keys are 0.5, 1.0, 2.0 on the frozen spread. "
        f"Achieved R:R = |target-entry|/|entry-stop|; reported median/min/max "
        f"in the artifact, not fixed at 1:1. "
        f"Gate from STATE.md verbatim: {GATE_TEXT} "
        f"Fail-closed verdict: n<{MIN_N} => INSUFFICIENT; gate (d) is inherited "
        f"from W15 (MNQ and NQ are the same index), so this is not independent "
        f"second-instrument evidence. No promotion of an unvalidated variant. "
        f"Reproduce: .venv/bin/python -m "
        f"{ARTIFACT[:-3].replace('/', '.')}"
    )
    return {
        "id": "W16",
        "topic": "mnq_day_extremes",
        "variant": variant,
        "gate_result": metrics["gate_result"],
        "numbers": numbers,
        "artifact": ARTIFACT,
        "note": note,
    }


# --------------------------------------------------------------------------
# orchestration / outputs
# --------------------------------------------------------------------------

def run_all(
    downloader: Callable[[str, str, str], pd.DataFrame] | None = None,
    parquet: pd.DataFrame | None = None,
    spread_pts: float | None = None,
    log: Callable[[str], None] = print,
    w15_records: list[dict[str, Any]] | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Fetch MNQ once, run all three pre-registered variants exactly once."""
    spread = FROZEN_SPREAD if spread_pts is None else float(spread_pts)
    frame, manifest = MN.fetch_symbol(
        SYMBOL, spread_pts=spread, downloader=downloader
    )
    frame_et = MN.prepare_rth(frame)
    days = S.build_days(frame_et)
    mss, zones = MN.events_and_zones(frame_et)
    sessions = sorted({str(day.date) for day in days})
    prev_by_date = previous_extremes(days)
    independent = independence_from_w15(w15_records=w15_records)
    statuses = [row["status"] for row in manifest]
    log(f"{SYMBOL}: {len(frame)} bars, chunks {statuses.count('ok')} ok / "
        f"{statuses.count('empty')} empty / {statuses.count('error')} error, "
        f"{len(sessions)} RTH sessions")

    baseline = MN.collect_baseline(days, mss, zones)
    control = MN.trade_metrics(baseline, days)
    control_mean = float(control["mean_R"]) if control.get("mean_R") is not None else float("nan")

    metrics_by_variant: dict[str, dict[str, Any]] = {
        "next_open_1to1": control,
    }
    skipped_by_variant: dict[str, int] = {"next_open_1to1": 0}
    for kind in DAY_EXTREME_VARIANTS:
        trades, skipped = collect_variant(
            days, mss, zones, kind, prev_by_date, spread_pts=spread
        )
        skipped_by_variant[kind] = skipped
        metrics_by_variant[kind] = trade_metrics(trades, days, kind, prev_by_date)

    records: list[dict[str, Any]] = []
    for variant in VARIANTS:
        metrics = metrics_by_variant[variant]
        current = float(metrics["mean_R"]) if metrics.get("mean_R") is not None else float("nan")
        delta = current - control_mean if np.isfinite(current) and np.isfinite(control_mean) else float("nan")
        enriched = {
            **metrics,
            "sessions": len(sessions),
            "rr_median": 1.0 if variant == "next_open_1to1" else metrics.get("rr_median"),
            "skipped_no_magnet": skipped_by_variant[variant],
            "delta_vs_control_R": 0.0 if variant == "next_open_1to1" else _num(delta),
            "gate_result": gate_result(metrics, independent),
            "note": (
                f"MNQ=F NY RTH. "
                + ("W15 mnq_mss5_next_open reproduced verbatim via "
                   "mnq_ny_session.collect_baseline (1:1 FVG-edge stop). "
                   if variant == "next_open_1to1" else
                   f"{variant}: target fixed from the prior session's "
                   if variant == "prev_high_low" else
                   f"{variant}: target from bars strictly before the fill ")
                + f"{len(sessions)} sessions; control n={len(baseline)}; "
                f"skipped_no_magnet={skipped_by_variant[variant]}; "
                f"same-bar target share {metrics.get('same_bar_target_share')} "
                f"disclosed; gap-stop share {metrics.get('gap_stop_share')}."
            ),
        }
        records.append(build_record(variant, enriched))
        row = records[-1]["numbers"]
        log(f"{variant:18s} {records[-1]['gate_result']:12s} "
            f"n={row['n']} WR={row['wr']} R={row['mean_R']} "
            f"CIlo={row['ci_low']} p={row['placebo_p']} "
            f"RRmed={row['rr_median']} skip={row['skipped_no_magnet']} "
            f"delta={row['delta_vs_control_R']}")

    meta = {
        "spread_pts": spread,
        "symbol": SYMBOL,
        "fetches": 1,
        "chunk_statuses": statuses,
        "sessions": sessions,
        "bars": int(len(frame)),
        "sessions_count": len(sessions),
        "control_n": len(baseline),
        "skipped_no_magnet": skipped_by_variant,
        "rr_median": {
            v: (1.0 if v == "next_open_1to1" else _num(metrics_by_variant[v].get("rr_median")))
            for v in VARIANTS
        },
        "rr_distribution": {
            v: {
                "min": _num(metrics_by_variant[v].get("rr_min")),
                "median": (1.0 if v == "next_open_1to1"
                           else _num(metrics_by_variant[v].get("rr_median"))),
                "max": _num(metrics_by_variant[v].get("rr_max")),
            }
            for v in VARIANTS
        },
        "independence": independent,
        "n_boot": N_BOOT,
        "n_perm": N_PERM,
        "seed": SEED,
    }
    return records, meta


def write_results(path: str, records: list[dict[str, Any]]) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w") as fh:
        json.dump(records, fh, indent=2)
        fh.write("\n")


def build_ledger_row(records: list[dict[str, Any]], meta: dict[str, Any]) -> str:
    """One canonical 7-column LEDGER row summarising all three checks."""
    by_variant = {row["variant"]: row for row in records}
    order = ("FAIL", "INSUFFICIENT", "PASS")
    verdict = min(
        (row["gate_result"] for row in records),
        key=lambda value: order.index(value) if value in order else len(order),
    )
    parts = []
    for variant in VARIANTS:
        n = by_variant[variant]["numbers"]
        parts.append(
            f"{variant}: n/WR/R/CI/p/RR/skipped="
            f"{n['n']}/{n['wr']}/{n['mean_R']}/{n['ci_low']}/{n['placebo_p']}/"
            f"{n['rr_median']}/{n['skipped_no_magnet']}"
        )
    numbers = (
        f"sessions={meta.get('sessions_count')} " + "; ".join(parts)
        + f"; spread={meta.get('spread_pts')!r} ASSUMED; "
        f"independent={meta.get('independence')}; "
        f"rr_min/med/max={meta.get('rr_distribution')}"
    )
    artifact = (
        f"{ITEM}, {ARTIFACT}, "
        "tests/test_vwap_mss_fvg_mnq_day_extremes.py"
    )
    next_step = (
        "no promotion; day-extreme targets are a DIFFERENT STRATEGY (R:R != 1:1), "
        "not a validation of the 1:1 rule; MNQ is the same Nasdaq-100 index as "
        "NQ (W15 corr 0.999779) so gate (d) is unmet; needing >=30 sealed trades "
        "on a genuinely different instrument/context with an observed spread"
    )
    return (
        f"| W16 | MNQ=F NY-RTH day-extreme targets vs the 1:1 control "
        f"(prev-high/prev-low and running-high/running-low), R:R not 1:1 "
        f"disclosed as a different hypothesis | "
        f"{' / '.join(VARIANTS)} | {verdict} | {numbers} | {artifact} | "
        f"{next_step} |\n"
    )


def append_ledger_row(path: str, row: str) -> bool:
    """Append one row under an exclusive flock and fsync; idempotent on W16."""
    with open(path, "a+") as fh:
        fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
        try:
            fh.seek(0)
            existing = fh.read()
            if "| W16 |" in existing:
                return False
            fh.seek(0, os.SEEK_END)
            if existing and not existing.endswith("\n"):
                fh.write("\n")
            fh.write(row.rstrip("\n") + "\n")
            fh.flush()
            os.fsync(fh.fileno())
            return True
        finally:
            fcntl.flock(fh.fileno(), fcntl.LOCK_UN)


def main(outdir: str | None = None, ledger_path: str | None = None) -> int:
    records, meta = run_all()
    out = outdir or os.path.join(ROOT, "reports", "VWAP_MSS_FVG", "LOOP", "items")
    path = os.path.join(out, os.path.basename(ITEM))
    write_results(path, records)

    ledger = ledger_path or os.path.join(ROOT, LEDGER)
    appended = append_ledger_row(ledger, build_ledger_row(records, meta))

    print(json.dumps({
        "symbol": meta["symbol"],
        "spread_pts": meta["spread_pts"],
        "sessions": meta["sessions_count"],
        "bars": meta["bars"],
        "fetches": meta["fetches"],
        "independence": meta["independence"],
        "rr_distribution": meta["rr_distribution"],
        "skipped_no_magnet": meta["skipped_no_magnet"],
        "ledger_appended": appended,
    }, indent=2))
    for record in records:
        print(json.dumps(record["numbers"]))
    print(f"wrote {path}; ledger {'appended' if appended else 'already present'}: {ledger}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
