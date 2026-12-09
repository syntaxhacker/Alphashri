#!/usr/bin/env python
"""W13 — the train-frozen strict-v2 filter on the W12 NIFTY 1m baseline.

W12's ``nifty_baseline.py`` has landed, so this wave imports its frame adapter,
IST clock, spread proxy, 70/30 split, baseline simulator, placebo and
fill-honesty checks rather than duplicating them. The v2 thresholds are READ
from ``reports/VWAP_MSS_FVG/v2.json`` — never re-derived or tuned — and are
applied at decision time inside the entry rule. The unfiltered comparator is
W12's ``run_baseline`` verbatim. Both variants are reported; no winner is
picked after seeing results.

Hard gate (verbatim from ``reports/VWAP_MSS_FVG/LOOP/STATE.md``) is reproduced
by ``WB.GATE_TEXT``. Reproduce:
    .venv/bin/python -m scripts.research.vwap_mss_fvg.variants.nifty_frozen_v2
"""
from __future__ import annotations

import json
import os
import sys
from typing import Any

import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", "..", ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from .. import strategy as S  # noqa: E402
from .. import v2  # noqa: E402
from . import entry_timing as E  # noqa: E402
from . import nifty_baseline as WB  # noqa: E402

ID = "W13"
TOPIC = "nifty_frozen_v2"
VARIANTS: tuple[str, ...] = ("frozen_v2", "unfiltered")
ARTIFACT = "scripts/research/vwap_mss_fvg/variants/nifty_frozen_v2.py"
ITEM = "reports/VWAP_MSS_FVG/LOOP/items/W13_nifty_frozen_v2.json"

# W12 is the single source for the context — none of these are restated here.
TZ = WB.TZ
SESSION_OPEN = WB.SESSION_OPEN
LAST_ENTRY = WB.LAST_ENTRY
EOD = WB.EOD
TRAIN_FRAC = WB.TRAIN_FRAC
SPREAD_PROXY = WB.SPREAD_PROXY
COST_SPREAD_POINTS = WB.SPREAD_POINTS
CELL: dict[str, Any] = {
    "swing_length": WB.SWING,
    "htf_min": WB.HTF_MIN,
    "strict_fvg": WB.STRICT_FVG,
    "fill_mode": "next_open",
    "vwap_filter": "on",
}
N_BOOT = WB.N_BOOT
N_PERM = WB.N_PERM
SEED = WB.SEED
MIN_HOLDOUT_N = 30
ALPHA = WB.ALPHA
MAX_SAME_BAR_SHARE = 0.05
# Pre-registered corrections from W12's data-integrity fix. Never re-fit these.
EXPECTED_VALID_SESSIONS = 308
EXPECTED_CUT = "2026-05-15"
EXPECTED_TRAIN_SESSIONS = 215
EXPECTED_HOLDOUT_SESSIONS = 93
GATE_TEXT = WB.GATE_TEXT
SCHEMA_KEYS: tuple[str, ...] = (
    "id", "topic", "variant", "gate_result", "numbers", "artifact", "note",
)
NUMBER_KEYS: tuple[str, ...] = (
    "sessions", "cut_date", "train_n", "train_mean_R", "holdout_n",
    "holdout_mean_R", "holdout_ci_low", "placebo_p",
    "same_bar_target_share", "cost_sweep", "delta_vs_unfiltered_R",
)


# --------------------------------------------------------------------------
# frozen inputs and W12 adapters
# --------------------------------------------------------------------------

def load_frozen_thresholds(path: str | None = None) -> dict[str, Any]:
    """Read v2.json verbatim; fail closed if it was not frozen before holdout."""
    with open(path or v2.JSON_OUT) as fh:
        th = json.load(fh)["thresholds"]
    if not th.get("frozen_before_holdout"):
        raise ValueError("v2 thresholds are not marked as frozen before holdout")
    return th


def load_nifty(path: str | None = None) -> pd.DataFrame:
    """W12's read-only IST frame; no second parquet reader or spread proxy."""
    return WB.load_nifty(path)


def session_dates(frame: pd.DataFrame) -> list[str]:
    """W12's VALID sessions only: >=60 in-session bars and >=50% with volume."""
    return WB.valid_session_dates(frame)


def split_dates(dates: list[str]) -> tuple[list[str], list[str], str | None]:
    return WB.split_dates(dates)


def assert_split_contract(
    sessions: list[str],
    train_dates: list[str],
    hold_dates: list[str],
    cut: str | None,
) -> None:
    """Fail loudly on a stale W12 adapter or a reintroduced zero-volume split."""
    if len(sessions) != EXPECTED_VALID_SESSIONS:
        raise ValueError(
            f"valid-session drift: got {len(sessions)}, expected "
            f"{EXPECTED_VALID_SESSIONS}; W12's valid_session_dates changed"
        )
    if cut != EXPECTED_CUT:
        raise ValueError(
            f"split drift: got cut {cut}, expected {EXPECTED_CUT}"
        )
    if (len(train_dates), len(hold_dates)) != (
        EXPECTED_TRAIN_SESSIONS, EXPECTED_HOLDOUT_SESSIONS
    ):
        raise ValueError(
            f"split drift: got {len(train_dates)}/{len(hold_dates)} "
            f"train/holdout sessions, expected "
            f"{EXPECTED_TRAIN_SESSIONS}/{EXPECTED_HOLDOUT_SESSIONS}"
        )
    with open(os.path.join(ROOT, WB.ITEM), encoding="utf-8") as fh:
        w12 = json.load(fh)["numbers"]
    if (int(w12["sessions"]), str(w12["cut_date"])) != (
        EXPECTED_VALID_SESSIONS, EXPECTED_CUT
    ):
        raise ValueError(
            f"W12 artifact disagrees with the frozen split: sessions="
            f"{w12['sessions']} cut={w12['cut_date']}"
        )


def events_and_zones(
    frame: pd.DataFrame,
) -> tuple[dict[Any, list[dict[str, Any]]], dict[Any, list[dict[str, Any]]]]:
    return WB.events_and_zones(frame)


def entry_window_ok(mss_idx: int, j: int, t: np.ndarray) -> bool:
    """W12's hard 15:15 IST no-entry gate, reused unchanged."""
    return WB.entry_window_ok(mss_idx, j, t)


def matched_placebo_p(
    trades: list[dict[str, Any]],
    days: list[S.Day],
    n_perm: int = N_PERM,
    seed: int = SEED,
) -> float:
    return WB.matched_placebo_p(trades, days, n_perm=n_perm, seed=seed)


def fill_honesty_checks() -> dict[str, bool]:
    return WB.fill_honesty_checks()


# --------------------------------------------------------------------------
# the frozen filter (thresholds only from v2.json)
# --------------------------------------------------------------------------

def frozen_filter_ok(context: dict[str, Any], thresholds: dict[str, Any]) -> bool:
    """All four v2 conditions; no threshold is recomputed from this sample."""
    side = int(context["side"])
    fvg_atr = float(context["fvg_atr"])
    cost_risk = float(context["cost_risk"])
    dist_atr = float(context["dist_atr"])
    if not (np.isfinite(fvg_atr) and np.isfinite(cost_risk) and np.isfinite(dist_atr)):
        return False
    return bool(
        side == -1
        and fvg_atr >= float(thresholds["fvg_atr_min"])
        and cost_risk <= float(thresholds["cost_risk_max"])
        and dist_atr < 0.0
    )


class _FrozenTradeList(list):
    """A trade list that also carries the decision-time rejection count."""

    skipped_risk = 0


def collect_frozen(
    days: list[S.Day],
    mss_by_day: dict[Any, list[dict[str, Any]]],
    zones_by_day: dict[Any, list[dict[str, Any]]],
    thresholds: dict[str, Any],
) -> list[dict[str, Any]]:
    """W12's baseline entry rule plus the decision-time v2 filter.

    A rejected candidate frees the position slot for a later MSS on the same
    session instead of post-hoc subsetting a finished trade list. Fills, stops,
    targets, VWAP and ATR are the shared/W12 primitives, never reimplemented.
    """
    trades = _FrozenTradeList()
    skipped = 0
    for day in days:
        zones = zones_by_day.get(day.date, [])
        events = mss_by_day.get(day.date, [])
        busy_until = -1
        for event in events:
            mss_idx = int(event["idx"])
            if mss_idx <= busy_until or not WB.entry_window_ok(mss_idx, mss_idx, day.t):
                continue
            side = int(event["dir"])
            zone = None
            for cand in zones:
                if int(cand["idx"]) <= mss_idx or not S.fvg_aligned(side, cand["dir"]):
                    continue
                idx = int(cand["idx"])
                if S.valid_zone(cand, float(day.spread[idx]), float(day.atr[idx])):
                    zone = cand
                    break
            if zone is None:
                skipped += 1
                continue
            zi = int(zone["idx"])
            if not WB.entry_allowed(
                int(day.t[zi]), float(day.c[zi]), float(day.vwap[zi]),
                side, WB.VWAP_ON,
            ):
                continue
            stop = float(zone["bottom"] if side > 0 else zone["top"])
            j = zi + 1
            if j >= len(day.t) or not WB.entry_window_ok(mss_idx, j, day.t):
                continue
            hit = E.next_open_fill(zi, day.o)
            if hit is None:
                continue
            fill = float(hit["fill"])
            if (side > 0 and fill <= stop) or (side < 0 and fill >= stop):
                skipped += 1
                continue
            risk = abs(fill - stop)
            atr_zone, atr_fill = float(day.atr[zi]), float(day.atr[j])
            if risk <= 0 or atr_zone <= 0 or atr_fill <= 0:
                continue
            spread = float(day.spread[j])
            context = {
                "side": side,
                "fvg_atr": (
                    float(zone["top"]) - float(zone["bottom"])
                ) / atr_zone,
                "cost_risk": spread / risk,
                "dist_atr": (float(day.c[j]) - float(day.vwap[j])) / atr_fill,
            }
            if not frozen_filter_ok(context, thresholds):
                skipped += 1
                continue
            target = S.trade_levels(side, fill, stop, WB.RR)
            tr = S.simulate(
                side, fill, stop, target, day.o, day.h, day.l, day.c, day.t,
                j, spread, eod=WB.EOD,
            )
            trades.append({
                **tr, **context,
                "date": day.date,
                "entry_t": int(day.t[j]),
                "entry_idx": j,
                "side": side,
                "mss_htf_idx": event.get("htf_idx"),
                "fvg_idx": zi,
                "spread": spread,
                "risk": risk,
                "fill_gap": bool(
                    fill < E.near_edge(zone) if side > 0
                    else fill > E.near_edge(zone)
                ),
                "same_bar_target": E.same_bar_target_reached(
                    side, day.h, day.l, target, j
                ),
            })
            busy_until = j + tr["bars"]
            break
    trades.sort(key=lambda tr: (str(tr["date"]), tr["entry_t"]))
    trades.skipped_risk = skipped
    return trades


def collect_cell(
    days: list[S.Day],
    mss_by_day: dict[Any, list[dict[str, Any]]],
    zones_by_day: dict[Any, list[dict[str, Any]]],
    thresholds: dict[str, Any] | None,
) -> list[dict[str, Any]]:
    """No thresholds => W12's baseline verbatim; otherwise the v2 filter."""
    if thresholds is None:
        return WB.run_baseline(days, mss_by_day, zones_by_day)
    return collect_frozen(days, mss_by_day, zones_by_day, thresholds)


# --------------------------------------------------------------------------
# statistics and reporting
# --------------------------------------------------------------------------

def cost_sweep(trades: list[dict[str, Any]]) -> dict[str, float]:
    """R at W12's absolute 0.25/0.5/1.0 spread points on fixed fills."""
    if not trades:
        return {str(pts): float("nan") for pts in COST_SPREAD_POINTS}
    out: dict[str, float] = {}
    for pts in COST_SPREAD_POINTS:
        rs = [
            (float(tr["gross"]) - float(pts)) / float(tr["risk"])
            for tr in trades if float(tr["risk"]) > 0
        ]
        out[str(pts)] = float(np.mean(rs)) if rs else float("nan")
    return out


def cost_survives(sweep: dict[str, float]) -> bool:
    """Gate (f): the 2x leg (1.0 points) must still be finite and positive."""
    value = float(sweep["1.0"])
    return bool(np.isfinite(value) and value > 0.0)


def same_bar_target_share(trades: list[dict[str, Any]]) -> float:
    if not trades:
        return float("nan")
    return float(np.mean([
        tr.get("exit") == "target" and int(tr.get("bars", -1)) == 0
        for tr in trades
    ]))


def gap_stop_share(trades: list[dict[str, Any]]) -> float:
    if not trades:
        return float("nan")
    return float(np.mean([tr.get("exit") == "stop_gap" for tr in trades]))


def gate(
    n: int, ci_low: float, p: float, share: float, survives_2x: bool
) -> str:
    """The hard gate from STATE.md, fail-closed; no threshold is relaxed."""
    if int(n) < MIN_HOLDOUT_N:
        return "INSUFFICIENT"
    if (np.isfinite(ci_low) and ci_low > 0 and np.isfinite(p) and p < ALPHA
            and np.isfinite(share) and share <= MAX_SAME_BAR_SHARE
            and bool(survives_2x)):
        return "PASS"
    return "FAIL"


def _num(value: Any, digits: int = 6) -> float | None:
    """Strict-JSON-safe: non-finite statistics are emitted as null, not NaN."""
    v = float(value)
    return float(round(v, digits)) if np.isfinite(v) else None


def result_for(
    variant: str,
    train_trades: list[dict[str, Any]],
    holdout_trades: list[dict[str, Any]],
    holdout_days: list[S.Day],
    cut_date: str | None,
    sessions: list[str],
    unfiltered_holdout_mean_R: float,
    sweep: dict[str, float] | None = None,
    segment_info: dict[str, Any] | None = None,
    n_perm: int = N_PERM,
    n_boot: int = N_BOOT,
    seed: int = SEED,
) -> dict[str, Any]:
    """Emit the exact W13 schema for one variant."""
    tr = np.asarray([float(t["R"]) for t in train_trades], dtype=float)
    ho = np.asarray([float(t["R"]) for t in holdout_trades], dtype=float)
    ci_low, ci_high = S.bootstrap_ci(ho, n_resamples=n_boot, seed=seed)
    p = matched_placebo_p(holdout_trades, holdout_days, n_perm=n_perm, seed=seed)
    sweep = sweep if sweep is not None else cost_sweep(holdout_trades)
    share = same_bar_target_share(train_trades + holdout_trades)
    mean = float(ho.mean()) if len(ho) else float("nan")
    delta = mean - float(unfiltered_holdout_mean_R)
    numbers = {
        "sessions": int(len(sessions)),
        "cut_date": cut_date,
        "train_n": int(len(tr)),
        "train_mean_R": _num(tr.mean()) if len(tr) else None,
        "holdout_n": int(len(ho)),
        "holdout_mean_R": _num(mean),
        "holdout_ci_low": _num(ci_low),
        "placebo_p": _num(p),
        "same_bar_target_share": _num(share),
        "cost_sweep": {
            str(key): _num(value) for key, value in sweep.items()
        },
        "delta_vs_unfiltered_R": _num(delta),
    }
    verdict = gate(len(ho), ci_low, p, share, cost_survives(sweep))
    info = segment_info or {}
    hold_wr = (
        100.0 * float(np.mean(ho > 0)) if len(ho) else float("nan")
    )
    th = load_frozen_thresholds()
    sweep_text = "; ".join(
        f"{key} pts mean_R={_num(value)}" for key, value in sweep.items()
    )
    note = (
        f"W13 {variant}: one of two pre-registered results ({VARIANTS}) — both "
        "reported, none selected after seeing outcomes. W12's CORRECTED "
        "nifty_baseline.py is IMPORTED, not copied: its NIFTY50 1m parquet "
        "adapter, Asia/Kolkata clock (09:15-15:30, NO ENTRY AT/AFTER 15:15 IST), "
        "spread proxy, strict 1m FVG/5m MSS/next_open simulator, matched placebo "
        "and fill-honesty checks are all W12's. DATA-INTEGRITY CORRECTION: this "
        "wave SUPERSEDES its own earlier numbers from the broken split over all "
        "2273 raw sessions (cut 2023-12-27, train_n=0, unfiltered holdout "
        "n=240 mean_R=-0.035168, frozen-v2 holdout n=99 mean_R=-0.040134); "
        "those figures are WITHDRAWN and must not be cited. VALID SESSION RULE "
        "(W12, exact): a session needs at least "
        f"{WB.VALID_SESSION_MIN_BARS} in-session 09:15-15:29 IST bars AND "
        f"volume>0 on at least {int(WB.VALID_SESSION_VOLUME_FRAC * 100)}% of "
        f"them; {int(len(sessions))} of {int(info.get('total_sessions', 0))} "
        f"raw sessions survive ({info.get('valid_first')}->"
        f"{info.get('valid_last')}). The 70/30 split is recomputed from VALID "
        f"session dates only: cut {cut_date}, "
        f"{int(info.get('train_sessions', 0))} train sessions and "
        f"{int(info.get('holdout_sessions', 0))} holdout sessions; the module "
        "asserts 308 sessions / 2026-05-15 / 215-93 against W12's artifact and "
        "fails loudly on drift. The unfiltered comparator is W12 run_baseline "
        "verbatim. The frozen v2 rule (short only; "
        f"fvg_atr >= {th['fvg_atr_min']!r}; cost_risk <= "
        f"{th['cost_risk_max']!r}; close < VWAP at the fill bar) is READ from "
        "v2.json, never re-derived or tuned, and is applied at decision time — "
        "a rejected entry frees the slot for a later MSS. "
        f"DISCLOSURE: train n={int(len(tr))} mean_R="
        f"{_num(tr.mean()) if len(tr) else None}; holdout n={int(len(ho))} "
        f"WR={_num(hold_wr)}% mean_R={_num(mean)}; gap-stop share "
        f"{_num(gap_stop_share(train_trades + holdout_trades))}; "
        f"decision-time skipped candidates "
        f"{int(info.get('skipped', 0))} (zone below the spread/ATR floor, "
        "fill through the stop or a frozen-v2 rejection). "
        f"LOUD COST DISCLOSURE: spread_pts = {SPREAD_PROXY} index points is "
        "PRE-DECLARED, ASSUMED NOT OBSERVED (the parquet has no bid/ask); the "
        f"pre-declared sweep {COST_SPREAD_POINTS} points IS the 0.5x/1x/2x cost "
        f"gate: {sweep_text} (each leg re-runs the entry rule at that spread). "
        "LOUD VOLUME DISCLOSURE: index-level volume from the cached Upstox "
        "NIFTY50 parquet has UNVERIFIED provenance (likely aggregated turnover); "
        "W12's VWAP consumes it, so the VWAP filter is a proxy, not an observed "
        "traded VWAP. This is a weaker second context: positive numbers here do "
        f"not confirm the original NQ hypothesis. Fill honesty: "
        f"{fill_honesty_checks()}; same-bar target share {_num(share)} disclosed "
        f"(never taken); gap-stop share "
        f"{_num(gap_stop_share(train_trades + holdout_trades))}. "
        "The same-bar figure here is the W04 definition (an actual target EXIT "
        "on the fill bar); W12's wider 'target would have been touched' share "
        f"on these fills is "
        f"{_num(np.mean([bool(tr.get('same_bar_target')) for tr in train_trades + holdout_trades])) if (train_trades or holdout_trades) else float('nan')}"
        " and is never taken either. "
        + (
            "ZERO TRAIN TRADES: the pre-2025 cached bars carry zero volume, so "
            "W12's volume-weighted session VWAP is NaN and the VWAP-on rule "
            "opens no train position; train mean R is undefined. This is a data "
            "limitation, not evidence of an edge, and is why W12's train_n is "
            "also 0 on this cache. "
            if len(tr) == 0 else ""
        )
        + f"Bootstrap "
        f"{n_boot} resamples and matched placebo {n_perm} seeded permutations "
        f"with seed {seed}; 95% mean-R CI [{_num(ci_low)}, {_num(ci_high)}]; "
        f"one-sided p={_num(p)}. delta_vs_unfiltered_R = filtered holdout mean "
        f"minus unfiltered holdout mean ({_num(unfiltered_holdout_mean_R)}). "
        f"Gate from STATE.md verbatim: {GATE_TEXT} Verdict fail-closed: "
        f"n<{MIN_HOLDOUT_N} => INSUFFICIENT; otherwise PASS only with CI lower "
        "> 0, p < 0.05, same-bar share <= 0.05 and a positive 1.0-point (2x) "
        "mean. Gate (d): this run is itself the second-context test, but the "
        "baseline was already NEGATIVE on the primary NQ sample (W04), so no "
        "promotion follows from this wave. Reproduce: .venv/bin/python -m "
        f"{ARTIFACT[:-3].replace('/', '.')}"
    )
    return {
        "id": ID,
        "topic": TOPIC,
        "variant": variant,
        "gate_result": verdict,
        "numbers": numbers,
        "artifact": ARTIFACT,
        "note": note,
    }


def run_all(log=print) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Run the frozen filter and W12's unfiltered baseline once each."""
    raw_frame = load_nifty()
    total_sessions = sorted({str(day) for day in raw_frame.index.date})
    sessions = session_dates(raw_frame)
    train_dates, hold_dates, cut = split_dates(sessions)
    assert_split_contract(sessions, train_dates, hold_dates, cut)
    valid_set = set(sessions)
    frame = raw_frame[
        pd.Index([str(day) for day in raw_frame.index.date]).isin(valid_set)
    ].copy()
    train_set, hold_set = set(train_dates), set(hold_dates)
    mss, zones = events_and_zones(frame)
    days = WB.build_days(frame)
    th = load_frozen_thresholds()
    log(
        f"bars={len(frame)} total_sessions={len(total_sessions)} "
        f"valid_sessions={len(sessions)} cut={cut} "
        f"train_sessions={len(train_dates)} holdout_sessions={len(hold_dates)}"
    )

    runs: dict[str, list[dict[str, Any]]] = {
        variant: collect_cell(
            days, mss, zones, th if variant == "frozen_v2" else None
        )
        for variant in VARIANTS
    }
    holdout_days = [day for day in days if str(day.date) in hold_set]
    unfiltered_hold = [
        tr for tr in runs["unfiltered"] if str(tr["date"]) in hold_set
    ]
    unfiltered_mean = (
        float(np.mean([float(tr["R"]) for tr in unfiltered_hold]))
        if unfiltered_hold else float("nan")
    )

    sweeps: dict[str, dict[str, float]] = {}
    for variant in VARIANTS:
        legs: dict[str, float] = {}
        for pts in COST_SPREAD_POINTS:
            scaled = WB.oos_yf.scaled_spread(frame, float(pts))
            rows = [
                tr for tr in collect_cell(
                    WB.build_days(scaled), mss, zones,
                    th if variant == "frozen_v2" else None,
                )
                if str(tr["date"]) in hold_set
            ]
            legs[str(pts)] = (
                float(np.mean([float(tr["R"]) for tr in rows])) if rows else float("nan")
            )
        sweeps[variant] = legs

    results: list[dict[str, Any]] = []
    for variant in VARIANTS:
        trades = runs[variant]
        train = [tr for tr in trades if str(tr["date"]) in train_set]
        hold = [tr for tr in trades if str(tr["date"]) in hold_set]
        delta_base = 0.0 if variant == "unfiltered" else unfiltered_mean
        record = result_for(
            variant, train, hold, holdout_days, cut, sessions, delta_base,
            sweep=sweeps[variant],
            segment_info={
                "total_sessions": len(total_sessions),
                "valid_first": sessions[0] if sessions else None,
                "valid_last": sessions[-1] if sessions else None,
                "train_sessions": len(train_dates),
                "holdout_sessions": len(hold_dates),
                "skipped": int(getattr(trades, "skipped_risk", 0)),
            },
        )
        results.append(record)
        n = record["numbers"]
        fmt = lambda value: f"{value:+.6f}" if value is not None else "n/a"
        log(
            f"{variant:11s} {record['gate_result']:12s} "
            f"train n={n['train_n']} mean={fmt(n['train_mean_R'])} | "
            f"hold n={n['holdout_n']} mean={fmt(n['holdout_mean_R'])} "
            f"ci_lo={n['holdout_ci_low']:+.6f} p={n['placebo_p']:.6f} "
            f"samebar={n['same_bar_target_share']:.4f} "
            f"delta={n['delta_vs_unfiltered_R']:+.6f} sweep={n['cost_sweep']}"
        )
    meta = {
        "parquet": os.path.relpath(WB.NIFTY_PARQUET, ROOT),
        "bars": int(len(frame)),
        "total_sessions": len(total_sessions),
        "sessions": len(sessions),
        "valid_session_rule": (
            f">={WB.VALID_SESSION_MIN_BARS} in-session bars and volume>0 on "
            f">={WB.VALID_SESSION_VOLUME_FRAC:.0%} of them"
        ),
        "first_session": sessions[0] if sessions else None,
        "last_session": sessions[-1] if sessions else None,
        "cut_date": cut,
        "train_sessions": len(train_dates),
        "holdout_sessions": len(hold_dates),
        "skipped": {
            variant: int(getattr(runs[variant], "skipped_risk", 0))
            for variant in VARIANTS
        },
        "spread_assumed": SPREAD_PROXY,
        "thresholds_read_from_v2": th,
        "w12_module": WB.ARTIFACT,
        "n_boot": N_BOOT, "n_perm": N_PERM, "seed": SEED,
        "network_calls": 0,
    }
    return results, meta


def write_results(path: str, results: list[dict[str, Any]]) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w") as fh:
        json.dump(results, fh, indent=2, ensure_ascii=False)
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
