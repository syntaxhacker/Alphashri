#!/usr/bin/env python
"""W07 — VWAP as a TARGET/MAGNET rather than only an entry filter.

Wave 1..6 used VWAP only as a decision-time side filter. This wave asks a
genuinely different question: can session VWAP itself be the profit objective?
Four PRE-REGISTERED variants are run exactly once each; none is selected after
seeing a result and no threshold is tuned:

    vwap_target              target = session VWAP at the fill bar, stop at an
                             equal distance the other side (exact 1:1 R:R).
                             Skip when VWAP is on the wrong side of the fill.
    vwap_target_then_session same, but any trade still open at 15:30 ET exits
                             at that bar's close (time exit, R still charged).
    vwap_reclaim_stop        baseline 1R-from-FVG-edge target, but a close back
                             through VWAP against the position exits at that
                             close (early exit, reported and counted).
    no_change                W04 ``mss5_next_open`` reproduced verbatim for
                             attribution; no rule changed at all.

Everything else is frozen at W04's fill-honest baseline: swing-5 5m MSS usable
only at the HTF bar close mapped forward to 1m, strict 1m FVG with the same
height floor, VWAP filter on at the zone bar, market entry at the open of the
bar after FVG formation, no entry after 15:30 ET, one position per event, stop
checked before target, no profit exit on the entry-fill bar, gap-through stops
filled at the bar open, and the full ``spread_pts`` of the fill bar as cost.
VWAP is the causal cumulative RTH typical-price average of ``strategy.py``; no
future bar is read. All four are reported; a positive result on this parquet
and cut is still not a second-instrument confirmation (gate d).
"""
from __future__ import annotations

import json
import os
import sys
from typing import Any

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", "..", ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from .. import strategy as S  # noqa: E402
from .. import study, v2  # noqa: E402
from . import entry_timing as E  # noqa: E402
from . import fill_frequency as F  # noqa: E402

VARIANTS: tuple[str, ...] = (
    "vwap_target", "vwap_target_then_session", "vwap_reclaim_stop", "no_change",
)
CELL: dict[str, Any] = {
    "swing_length": 5,
    "htf_min": 5,
    "strict_fvg": True,
    "fill_mode": "next_open",
    "vwap_filter": "on",
}
# 15:30 ET is both the last-entry cutoff and this wave's forced session exit.
SESSION_EXIT = 15 * 60 + 30
SCHEMA_KEYS: tuple[str, ...] = (
    "id", "topic", "variant", "gate_result", "numbers", "artifact", "note"
)
NUMBER_KEYS: tuple[str, ...] = (
    "train_n", "train_mean_R", "holdout_n", "holdout_mean_R",
    "holdout_ci_low", "placebo_p", "same_bar_target_share",
    "gap_stop_share", "time_exit_share", "cost_sweep",
    "delta_vs_baseline_R",
)
COST_KEYS: tuple[str, ...] = F.COST_KEYS
MIN_HOLDOUT_N: int = v2.MIN_HOLDOUT_N
ALPHA: float = v2.ALPHA
MAX_SAME_BAR_SHARE: float = F.MAX_SAME_BAR_SHARE
N_BOOT: int = F.N_BOOT
N_PERM: int = F.N_PERM
SEED: int = S.SEED
ARTIFACT = "scripts/research/vwap_mss_fvg/variants/vwap_target.py"
ITEM = "reports/VWAP_MSS_FVG/LOOP/items/W07_vwap_target.json"


# --------------------------------------------------------------------------
# pure helpers — no I/O, no data, no threshold fitting
# --------------------------------------------------------------------------

def vwap_target_levels(
    side: int, fill: float, vwap: float
) -> tuple[float, float] | None:
    """(target, stop) from a causal fill-bar VWAP, exactly 1:1 around the fill.

    A long only has a VWAP target above the fill; a short only below. Anything
    else is a skip, never a flipped trade or a moved stop.
    """
    f, v = float(fill), float(vwap)
    if not (np.isfinite(f) and np.isfinite(v)):
        return None
    if (side > 0 and not v > f) or (side < 0 and not v < f):
        return None
    risk = abs(v - f)
    if not np.isfinite(risk) or risk <= 0:
        return None
    return float(v), float(2.0 * f - v)


def reclaim_bar(
    side: int, close: np.ndarray, vwap: np.ndarray, start: int
) -> int | None:
    """First bar at/after ``start`` whose close is back through session VWAP."""
    c, w = np.asarray(close, dtype=float), np.asarray(vwap, dtype=float)
    for k in range(max(int(start), 0), min(len(c), len(w))):
        v = float(w[k])
        if not np.isfinite(v):
            continue
        crossed = (int(side) > 0 and float(c[k]) <= v) or (
            int(side) < 0 and float(c[k]) >= v
        )
        if crossed:
            return k
    return None


def apply_reclaim(
    tr: dict[str, Any],
    side: int,
    day: S.Day,
    j: int,
    fill: float,
    spread_pts: float,
    risk_points: float,
) -> dict[str, Any]:
    """Overlay a close-through-VWAP exit on a fill-honest baseline trade.

    ``S.simulate`` keeps stop-before-target, gap fills at the open and no
    entry-bar profit exit. An earlier stop or target wins; the reclaim exit only
    replaces outcomes that would have happened later (or at EOD on that bar).
    """
    base_j = int(j) + int(tr["bars"])
    k = reclaim_bar(side, day.c, day.vwap, j)
    if k is None or k > base_j:
        return tr
    if tr["exit"] in ("stop", "stop_gap", "target") and base_j <= k:
        return tr
    exit_px = float(day.c[k])
    gross = float((exit_px - float(fill)) * int(side))
    if int(k) == int(j) and gross > 0:
        return tr  # no profit exit on the entry-fill bar, even via reclaim
    return {
        **tr,
        "R": S.r_multiple(gross, float(spread_pts), float(risk_points)),
        "gross": gross,
        "net": gross - float(spread_pts),
        "exit": "reclaim",
        "exit_px": exit_px,
        "exit_t": int(day.t[k]),
        "bars": int(k) - int(j),
    }


def time_exit_share(trades: list[dict[str, Any]]) -> float:
    """Share of fills that ended on the session clock, over train+holdout."""
    if not trades:
        return float("nan")
    return float(np.mean([tr.get("exit") == "time" for tr in trades]))


def _rounded(value: float, digits: int = 6) -> float:
    v = float(value)
    return float(round(v, digits)) if np.isfinite(v) else v


# --------------------------------------------------------------------------
# simulation — delegates all unchanged machinery to W04 / W01 / v1 primitives
# --------------------------------------------------------------------------

def collect_variant(
    days: list[S.Day],
    mss_by_day: dict[Any, list[dict[str, Any]]],
    fvg_by_day: dict[Any, list[dict[str, Any]]],
    variant: str,
) -> list[dict[str, Any]]:
    """Run one variant across all sessions, one position per MSS event."""
    if variant not in VARIANTS:
        raise ValueError(f"unknown variant: {variant}")
    if variant == "no_change":
        return F.collect_combo(days, mss_by_day, fvg_by_day, cost_filter=False)

    vwap_on = CELL["vwap_filter"] == "on"
    trades: list[dict[str, Any]] = []
    for day in days:
        zones = fvg_by_day.get(day.date, [])
        events = mss_by_day.get(day.date, [])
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
            edge_stop = float(zone["bottom"] if side > 0 else zone["top"])
            j = int(zone["idx"]) + 1
            if j >= len(day.t) or not S.entry_window_ok(mss_idx, j, day.t):
                continue
            hit = E.next_open_fill(zone["idx"], day.o)
            if hit is None:
                continue
            fill = float(hit["fill"])
            if (side > 0 and fill <= edge_stop) or (side < 0 and fill >= edge_stop):
                continue
            spread = float(day.spread[j])

            if variant in ("vwap_target", "vwap_target_then_session"):
                levels = vwap_target_levels(side, fill, day.vwap[j])
                if levels is None:
                    continue
                target, stop = levels
                risk = abs(fill - stop)
                if variant == "vwap_target_then_session":
                    tr = S.simulate(
                        side, fill, stop, target,
                        day.o, day.h, day.l, day.c, day.t, j, spread,
                        eod=SESSION_EXIT,
                    )
                else:
                    tr = S.simulate(
                        side, fill, stop, target,
                        day.o, day.h, day.l, day.c, day.t, j, spread,
                    )
            else:
                stop = edge_stop
                target = S.trade_levels(side, fill, stop)
                risk = abs(fill - stop)
                if not np.isfinite(risk) or risk <= 0:
                    continue
                baseline = S.simulate(
                    side, fill, stop, target,
                    day.o, day.h, day.l, day.c, day.t, j, spread,
                )
                tr = apply_reclaim(baseline, side, day, j, fill, spread, risk)

            edge = E.near_edge(zone)
            trades.append({
                **tr,
                "date": day.date,
                "entry_t": int(day.t[j]),
                "entry_idx": j,
                "side": side,
                "mss_htf_idx": event.get("htf_idx"),
                "fvg_idx": zone["idx"],
                "spread": spread,
                "risk": risk,
                "fill_gap": bool(fill < edge) if side > 0 else bool(fill > edge),
                "same_bar_target": E.same_bar_target_reached(
                    side, day.h, day.l, target, j
                ),
            })
            busy_until = j + tr["bars"]
    trades.sort(key=lambda tr: (str(tr["date"]), tr["entry_t"]))
    return trades


# --------------------------------------------------------------------------
# reporting — exact schema, pre-registered gate, full disclosure
# --------------------------------------------------------------------------

def result_for(
    variant: str,
    train_trades: list[dict[str, Any]],
    holdout_trades: list[dict[str, Any]],
    holdout_days: list[S.Day],
    baseline_hold_mean_R: float,
    n_perm: int = N_PERM,
    n_boot: int = N_BOOT,
    seed: int = SEED,
) -> dict[str, Any]:
    """Build one exact-schema W07 record from already-simulated trades."""
    tr = np.asarray([t["R"] for t in train_trades], dtype=float)
    ho = np.asarray([t["R"] for t in holdout_trades], dtype=float)
    ci_low, _ = S.bootstrap_ci(ho, n_resamples=n_boot, seed=seed)
    p = E.matched_placebo_p(holdout_trades, holdout_days, n_perm=n_perm, seed=seed)
    sweep = F.cost_sweep(holdout_trades)
    all_trades = train_trades + holdout_trades
    numbers: dict[str, Any] = {
        "train_n": int(len(tr)),
        "train_mean_R": _rounded(tr.mean()) if len(tr) else float("nan"),
        "holdout_n": int(len(ho)),
        "holdout_mean_R": _rounded(ho.mean()) if len(ho) else float("nan"),
        "holdout_ci_low": _rounded(ci_low),
        "placebo_p": _rounded(p),
        "same_bar_target_share": _rounded(F.same_bar_target_share(all_trades)),
        "gap_stop_share": _rounded(F.gap_stop_share(all_trades)),
        "time_exit_share": _rounded(time_exit_share(all_trades)),
        "cost_sweep": {k: _rounded(v) for k, v in sweep.items()},
        "delta_vs_baseline_R": (
            _rounded(ho.mean() - float(baseline_hold_mean_R))
            if len(ho) else float("nan")
        ),
    }
    return {
        "id": "W07",
        "topic": "vwap_target",
        "variant": variant,
        "gate_result": F.gate(
            numbers["holdout_n"], ci_low, p,
            numbers["same_bar_target_share"], F.cost_survives(sweep),
        ),
        "numbers": numbers,
        "artifact": ARTIFACT,
        "note": _note(variant, n_perm, n_boot),
    }


def _note(variant: str, n_perm: int, n_boot: int) -> str:
    detail = {
        "vwap_target": (
            "target = causal session VWAP at the fill bar; stop = equal distance "
            "the other side (exact 1:1); skip when VWAP is on the wrong side of "
            "the fill. EOD stays 15:55 ET."
        ),
        "vwap_target_then_session": (
            "target = causal session VWAP at the fill bar; stop = equal distance "
            "the other side (exact 1:1); skip when VWAP is on the wrong side; "
            "any open trade is force-closed at the 15:30 ET bar close."
        ),
        "vwap_reclaim_stop": (
            "target stays 1R from the FVG edge; a close back through causal "
            "session VWAP against the position exits at that bar's close; an "
            "earlier stop or target always wins."
        ),
        "no_change": (
            "W04 mss5_next_open reproduced by delegating to F.collect_combo; "
            "no rule changed. Attribution control, not a hypothesis."
        ),
    }[variant]
    return (
        f"W07 {variant}: one of 4 variants tried (3 new pre-registered "
        f"VWAP-target/reclaim hypotheses plus the W04 no_change attribution "
        f"control), each "
        f"run once on the original v1 parquet and 2026-07-14 split; no winner "
        f"selected and no threshold tuned. {detail} All baseline machinery is "
        "inherited: swing-5 5m MSS usable only at HTF bar close mapped forward "
        "to 1m, strict 1m FVG, VWAP on at the zone bar, next-open market fill, "
        "no entry after 15:30 ET, one position per event, stop before target, "
        "no profit exit on the entry-fill bar, gap-through stops at the open, "
        "full fill-bar spread_pts as round-turn cost. Bootstrap "
        f"{n_boot} resamples and matched placebo {n_perm} same-session seeded "
        f"draws, seed {SEED}. same_bar_target_share uses W04's definition "
        "(exits at bars==0, never taken); gap_stop_share and time_exit_share "
        "are over train+holdout fills. delta_vs_baseline_R is holdout mean R "
        "minus the reproduced W04 mss5_next_open holdout mean R. Gate: holdout "
        f"n>={MIN_HOLDOUT_N}, boot95 CI lower>0, p<{ALPHA}, same-bar target "
        "share<=0.05, 2x-spread mean R>0. Gate (d) second instrument/context "
        "is NOT tested here — same parquet and cut as v1 — so even a "
        "computational PASS is not a VALIDATED promotion. "
        f"Reproduce: .venv/bin/python -m {ARTIFACT[:-3].replace('/', '.')}"
    )


def run_all(log=print) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Run each of the four frozen variants exactly once on the v1 split."""
    df = S.load_bars()
    days = S.build_days(df)
    dates = sorted({d.date for d in days})
    cut = dates[int(len(dates) * 0.70)]
    if str(cut) != v2.CUT_DATE:
        raise AssertionError(f"split drift: derived {cut}, expected {v2.CUT_DATE}")
    htf = study._htf_mss(df)
    mss5 = htf[(CELL["swing_length"], CELL["htf_min"])]
    zones = study._fvg_zones(df)[CELL["strict_fvg"]]
    holdout_days = [d for d in days if d.date >= cut]
    log(f"cell=sl5_htf5_strict_next_open_vwapon cut={cut} sessions={len(days)}")

    collections = {
        variant: collect_variant(days, mss5, zones, variant) for variant in VARIANTS
    }
    base_hold = [
        t for t in collections["no_change"] if t["date"] >= cut
    ]
    base_hold_mean = (
        float(np.mean([t["R"] for t in base_hold])) if base_hold else 0.0
    )

    # Why a VWAP-target variant can be empty: count the no_change fills the
    # pre-registered fill-bar side rule rejects, so n=0 is disclosed as a
    # structural consequence rather than an unexplained missing statistic.
    by_date = {d.date: d for d in days}
    skipped_side = sum(
        1 for t in collections["no_change"]
        if vwap_target_levels(
            int(t["side"]),
            float(by_date[t["date"]].o[int(t["entry_idx"])]),
            float(by_date[t["date"]].vwap[int(t["entry_idx"])]),
        ) is None
    )
    n_base_fills = len(collections["no_change"])

    results: list[dict[str, Any]] = []
    for variant in VARIANTS:
        trades = collections[variant]
        train = [t for t in trades if t["date"] < cut]
        hold = [t for t in trades if t["date"] >= cut]
        result = result_for(variant, train, hold, holdout_days, base_hold_mean)
        if variant in ("vwap_target", "vwap_target_then_session") and skipped_side:
            result["note"] += (
                f" Structural finding: {skipped_side}/{n_base_fills} "
                "no_change fills were rejected by the pre-registered fill-bar "
                "VWAP-side rule (the zone-bar VWAP filter leaves VWAP on the "
                "wrong side of the fill), so this variant is empty by "
                "construction, not by post-hoc selection."
            )
        results.append(result)
        n = result["numbers"]
        log(
            f"{variant:26s} {result['gate_result']:12s} "
            f"train n={n['train_n']} mean={n['train_mean_R']:+.6f} | "
            f"hold n={n['holdout_n']} mean={n['holdout_mean_R']:+.6f} "
            f"ci_lo={n['holdout_ci_low']:+.6f} p={n['placebo_p']:.6f} "
            f"samebar={n['same_bar_target_share']:.4f} "
            f"gapstop={n['gap_stop_share']:.4f} "
            f"timeexit={n['time_exit_share']:.4f} sweep={n['cost_sweep']}"
        )

    # Attribution guard: the control must be numerically identical to W04's
    # own result_for on the same fills, including CI, placebo and cost sweep.
    control = results[VARIANTS.index("no_change")]
    w04 = F.result_for("mss5_next_open", [
        t for t in collections["no_change"] if t["date"] < cut
    ], base_hold, holdout_days)
    for key in (
        "train_n", "train_mean_R", "holdout_n", "holdout_mean_R",
        "holdout_ci_low", "placebo_p", "same_bar_target_share",
        "gap_stop_share", "cost_sweep",
    ):
        if control["numbers"][key] != w04["numbers"][key]:
            raise AssertionError(f"W04 attribution drift on {key}")

    meta = {
        "bars": int(len(df)),
        "sessions": len(days),
        "cut_date": str(cut),
        "variants": len(results),
        "baseline_hold_mean_R": _rounded(base_hold_mean),
        "session_exit": SESSION_EXIT,
        "n_perm": N_PERM,
        "n_boot": N_BOOT,
        "seed": SEED,
    }
    return results, meta


def write_results(path: str, results: list[dict[str, Any]]) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as fh:
        json.dump(results, fh, indent=2)
        fh.write("\n")


def main() -> int:
    results, meta = run_all()
    path = os.path.join(ROOT, ITEM)
    write_results(path, results)
    print(json.dumps(meta, indent=2))
    print(f"wrote {ITEM} ({len(results)} variants)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
