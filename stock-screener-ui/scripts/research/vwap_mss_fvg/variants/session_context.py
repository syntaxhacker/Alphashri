#!/usr/bin/env python
"""W03 — five PRE-REGISTERED session-context filters, tested one at a time.

Motivation (``reports/VWAP_MSS_FVG/SIDE_CONDITIONS.md`` §4, §10): longs entering
11:30–13:00 ET lost (-0.3339 R, n=10) while short entries in the opening hour
looked better (+0.2759 R, n=15). Those buckets were fitted on all 80 trades, so
they are hypotheses, not evidence. Each filter below is therefore fixed before
the holdout is touched, applied ONLY in the entry rule of the unchanged v1 cell,
and evaluated on the unchanged v1 train/holdout split.

DECISION TIME, NOT POST-HOC SUBSETTING: ``collect_filtered`` is a copy of
``strategy.collect`` with one extra predicate in the fill loop. A rejected entry
leaves the position free, so a later MSS may enter — the result is a recomputed
strategy, not a filtered list of the v1 trades.

CAUSALITY: the predicate reads only the entry (fill) bar's minute-of-day, close,
session VWAP and ATR14 — never a future bar, never the exit. All fill/exit
honesty rules stay exactly as in ``strategy.simulate``: stop before target, no
profit exit on the entry bar, gap-through stops at the open, 1:1 stop/target,
one position per MSS, no entry after 15:30 ET, full fill-bar spread as cost.
"""
from __future__ import annotations

import json
import os
import sys
from functools import lru_cache
from typing import Any

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", "..", ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from scripts.research.vwap_mss_fvg import study, v2  # noqa: E402
from scripts.research.vwap_mss_fvg import strategy as S  # noqa: E402

CELL_ID = "sl5_htf15_strict_edge_vwapon"  # v1 best-by-train cell, unchanged
CUT_DATE = v2.CUT_DATE                     # 2026-07-14, the v1 70% split
VARIANTS = (
    "open_only", "no_lunch", "late_only", "short_only", "vwap_extended",
)
OPEN_END = 10 * 60 + 30    # 10:30 ET
LUNCH_START = 11 * 60 + 30  # 11:30 ET
LUNCH_END = 13 * 60         # 13:00 ET
VWAP_EXT_K = 0.5            # symmetric, deliberately not tuned
SEED = S.SEED
N_BOOT = 5000
N_PERM = v2.N_PERM
MIN_HOLDOUT_N = v2.MIN_HOLDOUT_N
ALPHA = v2.ALPHA

OUT = os.path.join(ROOT, "reports", "VWAP_MSS_FVG", "LOOP", "items",
                   "W03_session_context.json")
ARTIFACT = os.path.relpath(OUT, ROOT)

DISCLOSURE = (
    "5 session-context variants tried one at a time (open_only, no_lunch, "
    "late_only, short_only, vwap_extended); no combinations and no threshold "
    "tuning. Same parquet and same cut as v1 — NOT a fresh holdout; v1's 48 "
    "cells and SIDE_CONDITIONS.md's ~74 exploratory buckets still apply."
)


# --------------------------------------------------------------------------
# pre-registered predicates — pure functions of entry-bar values only
# --------------------------------------------------------------------------

def entry_filter_ok(
    variant: str | None,
    side: int,
    t: int,
    close: float,
    vwap: float,
    atr: float,
) -> bool:
    """Whether an entry at bar ``t`` is allowed; all inputs are entry-bar values.

    ``None`` is the unfiltered v1 baseline. Every threshold is a session clock
    or the pre-registered 0.5 ATR multiplier — none is fitted on a holdout.
    """
    if variant is None:
        return True
    if variant == "open_only":
        return bool(S.RTH_OPEN <= int(t) < OPEN_END)
    if variant == "no_lunch":
        return bool(not (LUNCH_START <= int(t) < LUNCH_END))
    if variant == "late_only":
        return bool(int(t) >= LUNCH_END)
    if variant == "short_only":
        return int(side) == -1
    if variant == "vwap_extended":
        vals = (close, vwap, atr)
        if not all(np.isfinite(float(v)) for v in vals) or float(atr) <= 0:
            return False
        ext = VWAP_EXT_K * float(atr)
        if int(side) < 0:
            return bool(float(close) <= float(vwap) - ext)
        if int(side) > 0:
            return bool(float(close) >= float(vwap) + ext)
        return False
    raise ValueError(f"unknown variant: {variant}")


def collect_filtered(
    days: list[S.Day],
    mss_by_day: dict[Any, list[dict[str, Any]]],
    fvg_by_day: dict[Any, list[dict[str, Any]]],
    cfg: dict[str, Any],
    variant: str | None,
) -> list[dict[str, Any]]:
    """``strategy.collect`` with the filter inside the entry rule.

    The only change is the ``entry_filter_ok`` guard on the fill bar ``j``:
    a failed guard continues to the next candidate bar instead of entering.
    """
    vwap_on = cfg["vwap_filter"] == "on"
    trades: list[dict[str, Any]] = []
    for day in days:
        zones = fvg_by_day.get(day.date, [])
        events = mss_by_day.get(day.date, [])
        busy_until = -1
        for event in events:
            mss_idx = event["idx"]
            if mss_idx <= busy_until or not S.entry_window_ok(mss_idx, mss_idx, day.t):
                continue
            side = event["dir"]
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
            for j in range(zone["idx"] + 1, len(day.t)):
                if not S.entry_window_ok(mss_idx, j, day.t):
                    break
                fill = S.fvg_entry(zone, day.o, day.h, day.l, j, cfg["fill_mode"])
                if fill is None:
                    continue
                entry = fill["fill"]
                if (side > 0 and entry <= stop) or (side < 0 and entry >= stop):
                    break
                if not entry_filter_ok(
                    variant, side, int(day.t[j]), float(day.c[j]),
                    float(day.vwap[j]), float(day.atr[j]),
                ):
                    continue
                tr = S.simulate(
                    side, entry, stop, S.trade_levels(side, entry, stop),
                    day.o, day.h, day.l, day.c, day.t, j, day.spread[j],
                )
                trades.append({
                    **tr,
                    "date": day.date,
                    "entry_t": int(day.t[j]),
                    "side": side,
                    "mss_htf_idx": event["htf_idx"],
                    "fvg_idx": zone["idx"],
                    "fill_gap": fill["gap"],
                })
                busy_until = j + tr["bars"]
                break
    trades.sort(key=lambda tr: (tr["date"], tr["entry_t"]))
    return trades


def same_bar_target_share(trades: list[dict[str, Any]]) -> float:
    """Disclosed fill-honesty number: target exits on the entry-fill bar."""
    if not trades:
        return 0.0
    hits = sum(
        1 for tr in trades
        if int(tr.get("bars", -1)) == 0 and tr.get("exit") == "target"
    )
    return float(hits) / float(len(trades))


def placebo_p(subset: Any, universe: Any) -> float:
    """v2's matched-placebo permutation, reused without reimplementation."""
    return float(v2.permutation_test(
        list(subset), list(universe), n_perm=N_PERM, seed=SEED
    ))


def gate_result(n: int, ci_low: float | None, p: float | None) -> str:
    """PASS iff holdout n>=30 AND boot95 CI lower>0 AND placebo p<0.05."""
    if n is None or int(n) < MIN_HOLDOUT_N:
        return "INSUFFICIENT"
    if ci_low is None or p is None:
        return "FAIL"
    lo, pv = float(ci_low), float(p)
    if not (np.isfinite(lo) and np.isfinite(pv)):
        return "FAIL"
    if lo > 0.0 and pv < ALPHA:
        return "PASS"
    return "FAIL"


def _num(value: float) -> float | None:
    """JSON-safe: non-finite statistics are reported as null, never as numbers."""
    v = float(value)
    return v if np.isfinite(v) else None


def _mean_r(trades: list[dict[str, Any]]) -> float:
    if not trades:
        return float("nan")
    return float(np.mean([float(tr["R"]) for tr in trades]))


def build_result(
    variant: str,
    train_trades: list[dict[str, Any]],
    hold_trades: list[dict[str, Any]],
    baseline_hold_trades: list[dict[str, Any]],
) -> dict[str, Any]:
    """One exact-schema result record with every number computed from trades."""
    train_r = [float(tr["R"]) for tr in train_trades]
    hold_r = [float(tr["R"]) for tr in hold_trades]
    ci_low = S.bootstrap_ci(hold_r, n_resamples=N_BOOT, seed=SEED)[0] if hold_r else float("nan")
    p = placebo_p(hold_r, [float(tr["R"]) for tr in baseline_hold_trades])
    n = len(hold_r)
    note = (
        f"Pre-registered decision-time filter '{variant}' applied to v1 cell "
        f"{CELL_ID} (strict FVG, edge fill, 1:1, full fill-bar spread, cut "
        f"{CUT_DATE}, seed {SEED}, {N_BOOT} bootstrap / {N_PERM} placebo draws). "
        f"Entry-bar values only; no lookahead. {DISCLOSURE} "
        f"Gate: PASS iff holdout n>={MIN_HOLDOUT_N}, boot95 CI lower>0, "
        f"placebo p<{ALPHA}; same-bar target share disclosed."
    )
    return {
        "id": "W03",
        "topic": "session_context",
        "variant": variant,
        "gate_result": gate_result(n, ci_low, p),
        "numbers": {
            "train_n": len(train_r),
            "train_mean_R": _num(_mean_r(train_trades)),
            "holdout_n": n,
            "holdout_mean_R": _num(_mean_r(hold_trades)),
            "holdout_ci_low": _num(ci_low),
            "placebo_p": _num(p),
            "same_bar_target_share": same_bar_target_share(train_trades + hold_trades),
        },
        "artifact": ARTIFACT,
        "note": note,
    }


# --------------------------------------------------------------------------
# reproducible inputs / orchestration
# --------------------------------------------------------------------------

@lru_cache(maxsize=1)
def cell_config() -> dict[str, Any]:
    for cfg in S.grid_configs():
        if S.cell_id(cfg) == CELL_ID:
            return cfg
    raise ValueError(f"unknown v1 cell: {CELL_ID}")


@lru_cache(maxsize=1)
def get_inputs():
    df = S.load_bars()
    days = S.build_days(df)
    dates = sorted({d.date for d in days})
    cut = dates[int(len(dates) * 0.70)]
    if str(cut) != CUT_DATE:
        raise ValueError(f"v1 split drifted: computed {cut}, expected {CUT_DATE}")
    return df, days, study._htf_mss(df), study._fvg_zones(df)


def run_all() -> list[dict[str, Any]]:
    _, days, htf, fvg = get_inputs()
    cfg = cell_config()
    key = (cfg["swing_length"], cfg["htf_min"])
    events, zones = htf[key], fvg[cfg["strict_fvg"]]

    def split(trades):
        return (
            [tr for tr in trades if str(tr["date"]) < CUT_DATE],
            [tr for tr in trades if str(tr["date"]) >= CUT_DATE],
        )

    _, baseline_hold = split(collect_filtered(days, events, zones, cfg, None))
    records = []
    for variant in VARIANTS:
        train, hold = split(collect_filtered(days, events, zones, cfg, variant))
        records.append(build_result(variant, train, hold, baseline_hold))
    return records


def main() -> int:
    records = run_all()
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w") as fh:
        json.dump(records, fh, indent=2)
        fh.write("\n")
    for rec in records:
        n = rec["numbers"]
        print(f"{rec['variant']:>14}: {rec['gate_result']:<12} "
              f"train n={n['train_n']:>2} meanR={n['train_mean_R']} | "
              f"holdout n={n['holdout_n']:>2} meanR={n['holdout_mean_R']} "
              f"CIlo={n['holdout_ci_low']} p={n['placebo_p']} "
              f"samebar={n['same_bar_target_share']}")
    print(f"wrote {ARTIFACT} ({len(records)} variants; {DISCLOSURE})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
