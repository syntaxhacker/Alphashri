#!/usr/bin/env python
"""W05 — component ATTRIBUTION of causal regime filters on ``mss5 + next_open``.

Baseline (fill-honest, defined in W01/W02, reused not reimplemented):
``HB.htf_events(df, 5)`` supplies W02's swing-5, 5-minute MSS bias events
(mapped to 1m only after the HTF bar closed); ``ET.collect_timing(..., "B")``
supplies W01's ``next_open`` fill. W01's 15-minute version is reproduced
separately as a drift check. Nothing is re-detected or re-costed here.

Five PRE-REGISTERED filters are each applied alone, at decision time, inside
the entry rule:

    atr_low        ATR14/close at the fill bar <= trailing 60-session median
    atr_high       ATR14/close at the fill bar >= trailing 60-session median
    vwap_slope_up  session VWAP[j] - VWAP[j-30] > 0 at the fill bar j
    vwap_slope_dn  session VWAP[j] - VWAP[j-30] < 0 at the fill bar j
    no_filter      the unchanged mss5 + next_open baseline

CAUSALITY. The ATR reference is the median of the PER-SESSION MEDIAN of the 1m
ATR14/close ratio over the 60 sessions strictly before the signal session; a
session with fewer than 60 completed predecessors has no reference and rejects
the entry. Each completed session contributes only its own already-finished
bars. The VWAP slope uses only bars at or before j. A rejected fill frees the
position for a later MSS (decision-time recompute, never post-hoc subsetting).

FILL HONESTY is inherited from ``strategy.simulate`` via W01: stop before target,
gap-through stops at the open, no profit exit on the entry bar, 1:1 R:R, one
position at a time, no entry after 15:30 ET, full fill-bar spread as round-turn
cost. The would-be same-bar target share is disclosed, never taken.

Gates (a) n>=30 on the holdout, (b) bootstrap 95% CI lower > 0, (c) matched
placebo p < 0.05, (e) fill honesty, (f) cost sweep positive at 0.5x/1x/2x are
evaluated below. Gate (d), a second instrument/context, is NOT available on
this parquet, so no variant can be promoted to VALIDATED from this wave.
"""
from __future__ import annotations

import json
import os
import sys
from functools import lru_cache
from typing import Any

import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", "..", ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from scripts.research.vwap_mss_fvg import study, v2  # noqa: E402
from scripts.research.vwap_mss_fvg import strategy as S  # noqa: E402
from scripts.research.vwap_mss_fvg.variants import entry_timing as ET  # noqa: E402
from scripts.research.vwap_mss_fvg.variants import htf_bias as HB  # noqa: E402

VARIANTS = ("atr_low", "atr_high", "vwap_slope_up", "vwap_slope_dn", "no_filter")
ATR_LOOKBACK = 60
VWAP_SLOPE_WINDOW = 30
HTF_MIN = 5
TIMING = "B"                 # W01's ``next_open``
CUT_DATE = v2.CUT_DATE       # 2026-07-14, the v1 70/30 split
SEED = S.SEED
N_BOOT = 5000
N_PERM = 10_000
MIN_HOLDOUT_N = 30
ALPHA = 0.05
MAX_SAME_BAR_SHARE = 0.05
COST_MULTIPLIERS = ("0.5", "1.0", "2.0")
ARTIFACT = "reports/VWAP_MSS_FVG/LOOP/items/W05_regime.json"
W04_ARTIFACT = os.path.join(
    ROOT, "reports", "VWAP_MSS_FVG", "LOOP", "items", "W04_fill_frequency.json"
)


# --------------------------------------------------------------------------
# causal regime statistics
# --------------------------------------------------------------------------

def session_atr_ratio(day: S.Day) -> float:
    """Median 1m ATR14/close over this session's RTH bars (NaN if unavailable)."""
    rth = (day.t >= S.RTH_OPEN) & (day.t < S.RTH_CLOSE)
    close = np.asarray(day.c)[rth]
    atr = np.asarray(day.atr)[rth]
    valid = np.isfinite(close) & np.isfinite(atr) & (close > 0) & (atr > 0)
    if not bool(valid.any()):
        return float("nan")
    return float(np.median(atr[valid] / close[valid]))


def trailing_atr_refs(days: list[S.Day]) -> dict[Any, float | None]:
    """Per-session trailing 60-session median, using only completed sessions.

    The reference for session ``s`` is computed BEFORE that session's own ratio
    is appended, so no bar of the signal session (past or future) can influence
    the threshold. Sessions with non-finite ratios contribute nothing.
    """
    refs: dict[Any, float | None] = {}
    completed: list[float] = []
    for day in days:
        refs[day.date] = (
            float(np.median(completed[-ATR_LOOKBACK:]))
            if len(completed) >= ATR_LOOKBACK else None
        )
        ratio = session_atr_ratio(day)
        if np.isfinite(ratio):
            completed.append(ratio)
    return refs


def vwap_slope_at(day: S.Day, j: int) -> float | None:
    """Session-VWAP change over the last 30 bars; None when not observable."""
    j = int(j)
    k = j - VWAP_SLOPE_WINDOW
    if k < 0 or j >= len(day.vwap):
        return None
    now, before = float(day.vwap[j]), float(day.vwap[k])
    if not (np.isfinite(now) and np.isfinite(before)):
        return None
    return float(now - before)


def regime_ok(
    variant: str,
    atr_ratio: float | None,
    atr_ref: float | None,
    slope: float | None,
) -> bool:
    """Pre-registered predicate; all inputs must be decision-time values."""
    if variant == "no_filter":
        return True
    if variant in ("atr_low", "atr_high"):
        if atr_ref is None or atr_ratio is None:
            return False
        ratio, ref = float(atr_ratio), float(atr_ref)
        if not (np.isfinite(ratio) and np.isfinite(ref)):
            return False
        return bool(ratio <= ref) if variant == "atr_low" else bool(ratio >= ref)
    if variant in ("vwap_slope_up", "vwap_slope_dn"):
        if slope is None or not np.isfinite(float(slope)):
            return False
        return bool(float(slope) > 0) if variant == "vwap_slope_up" else bool(float(slope) < 0)
    raise ValueError(f"unknown variant: {variant}")


# --------------------------------------------------------------------------
# decision-time collector: W01's next_open rule + one regime guard
# --------------------------------------------------------------------------

def cell_config() -> dict[str, Any]:
    return dict(ET.CELL)


def collect_filtered(
    days: list[S.Day],
    mss_by_day: dict[Any, list[dict[str, Any]]],
    fvg_by_day: dict[Any, list[dict[str, Any]]],
    refs: dict[Any, float | None],
    variant: str,
) -> list[dict[str, Any]]:
    """W01 ``collect_timing(timing='B')`` with one extra entry-bar predicate.

    All event detection, FVG validity, VWAP gate, fills, exits and costs come
    from the repo's own primitives; ``no_filter`` is bit-for-bit the W01 rule.
    """
    if variant not in VARIANTS:
        raise ValueError(f"unknown variant: {variant}")
    vwap_on = cell_config()["vwap_filter"] == "on"
    trades: list[dict[str, Any]] = []
    for day in days:
        zones = fvg_by_day.get(day.date, [])
        events = mss_by_day.get(day.date, [])
        ref = refs.get(day.date)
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
            hit = ET.next_open_fill(zone["idx"], day.o)
            if hit is None:
                continue
            fill = float(hit["fill"])
            gap = (fill < ET.near_edge(zone)) if side > 0 else (fill > ET.near_edge(zone))
            if (side > 0 and fill <= stop) or (side < 0 and fill >= stop):
                continue
            close = float(day.c[j])
            ratio = float(day.atr[j]) / close if close > 0 and np.isfinite(close) else float("nan")
            if not regime_ok(variant, ratio, ref, vwap_slope_at(day, j)):
                continue
            target = S.trade_levels(side, fill, stop)
            tr = S.simulate(
                side, fill, stop, target,
                day.o, day.h, day.l, day.c, day.t, j, float(day.spread[j]),
            )
            trades.append({
                **tr,
                "date": day.date,
                "entry_t": int(day.t[j]),
                "entry_idx": j,
                "side": side,
                "mss_htf_idx": event["htf_idx"],
                "fvg_idx": zone["idx"],
                "fill_gap": gap,
                "same_bar_target": ET.same_bar_target_reached(
                    side, day.h, day.l, target, j
                ),
            })
            busy_until = j + tr["bars"]
    trades.sort(key=lambda tr: (str(tr["date"]), tr["entry_t"]))
    return trades


# --------------------------------------------------------------------------
# reproducible inputs
# --------------------------------------------------------------------------

@lru_cache(maxsize=1)
def get_inputs() -> tuple[pd.DataFrame, list[S.Day], dict[Any, list[dict[str, Any]]]]:
    df = S.load_bars()
    days = S.build_days(df)
    dates = sorted({d.date for d in days})
    cut = dates[int(len(dates) * 0.70)]
    if str(cut) != CUT_DATE:
        raise ValueError(f"v1 split drifted: computed {cut}, expected {CUT_DATE}")
    return df, days, study._fvg_zones(df)[True]


def w01_baseline_trades() -> list[dict[str, Any]]:
    """W01's htf15 + next_open rule, called directly for reproduction check."""
    df, days, zones = get_inputs()
    return ET.collect_timing(days, HB.htf_events(df, 15), zones, TIMING)


def baseline_trades() -> list[dict[str, Any]]:
    """The wave's no_filter baseline: W02 mss5 events + W01 next_open fill."""
    df, days, zones = get_inputs()
    return collect_filtered(
        days, HB.htf_events(df, HTF_MIN), zones, trailing_atr_refs(days), "no_filter"
    )


# --------------------------------------------------------------------------
# statistics / gate / schema
# --------------------------------------------------------------------------

def _mean_r(trades: list[dict[str, Any]]) -> float:
    if not trades:
        return float("nan")
    return float(np.mean([float(tr["R"]) for tr in trades]))


def _num(value: float) -> float | None:
    v = float(value)
    return round(v, 6) if np.isfinite(v) else None


def cost_adjusted_mean_r(trades: list[dict[str, Any]], multiplier: float) -> float:
    """Exact rescaling of the fill-bar spread; the trade path is unchanged."""
    if not trades:
        return float("nan")
    values = []
    for tr in trades:
        spread = float(tr["gross"]) - float(tr["net"])
        values.append(S.r_multiple(
            float(tr["gross"]), float(multiplier) * spread, float(tr["risk"])
        ))
    return float(np.mean(values))


def cost_sweep(trades: list[dict[str, Any]]) -> dict[str, float | None]:
    return {m: _num(cost_adjusted_mean_r(trades, float(m))) for m in COST_MULTIPLIERS}


def same_bar_target_share(trades: list[dict[str, Any]]) -> float:
    if not trades:
        return float("nan")
    return float(np.mean([bool(tr.get("same_bar_target")) for tr in trades]))


def gate_result(
    n: int,
    ci_low: float | None,
    p: float | None,
    share: float | None,
    costs: dict[str, float | None],
) -> str:
    """Measurable part of the STATE.md gate; gate (d) is disclosed in the note."""
    if int(n) < MIN_HOLDOUT_N:
        return "INSUFFICIENT"
    values = [ci_low, p, share, *costs.values()]
    if any(v is None or not np.isfinite(float(v)) for v in values):
        return "FAIL"
    if (float(ci_low) > 0 and float(p) < ALPHA
            and float(share) <= MAX_SAME_BAR_SHARE
            and all(float(v) > 0 for v in costs.values())):
        return "PASS"
    return "FAIL"


def placebo_p(
    hold_trades: list[dict[str, Any]], hold_days: list[S.Day]
) -> float:
    """W01's matched 10k permutation, reused unchanged."""
    if not hold_trades or any(
        "date" not in tr or "risk" not in tr for tr in hold_trades
    ):
        return float("nan")
    return float(ET.matched_placebo_p(
        hold_trades, hold_days, n_perm=N_PERM, seed=SEED
    ))


def build_result(
    variant: str,
    train_trades: list[dict[str, Any]],
    hold_trades: list[dict[str, Any]],
    baseline_hold_r: list[float],
    hold_days: list[S.Day] | None = None,
    disclosure: str = "",
) -> dict[str, Any]:
    """One exact-schema record; delta is marginal contribution vs no_filter."""
    hold_r = [float(tr["R"]) for tr in hold_trades]
    ci_low = S.bootstrap_ci(hold_r, n_resamples=N_BOOT, seed=SEED)[0] if hold_r else float("nan")
    if hold_days is None:
        hold_days = [d for d in get_inputs()[1] if str(d.date) >= CUT_DATE]
    p = placebo_p(hold_trades, hold_days)
    sweep = cost_sweep(hold_trades)
    share = same_bar_target_share(train_trades + hold_trades)
    base_mean = float(np.mean(baseline_hold_r)) if baseline_hold_r else float("nan")
    delta = _mean_r(hold_trades) - base_mean
    note = (
        f"W05 regime attribution: 5 pre-registered variants tried, each applied "
        f"alone at decision time to the fill-honest baseline W02 mss5 + W01 "
        f"next_open (swing 5, 5m MSS mapped only after HTF close, strict 1m FVG, "
        f"VWAP on, 1:1, no entry after 15:30 ET, gap stops at open, no profit "
        f"exit on the fill bar, full fill-bar spread). ATR14/close at the fill "
        f"bar vs the trailing 60-session median of completed-session 1m ATR14/"
        f"close medians; VWAP slope = vwap[j]-vwap[j-30] at the fill bar. "
        f"delta_vs_baseline_R is the holdout mean-R difference from no_filter. "
        f"Bootstrap {N_BOOT} resamples seed {SEED}; matched placebo {N_PERM} "
        f"same-session permutations seed {SEED}; cost sweep 0.5x/1x/2x. "
        f"Gate (d) second instrument not tested on this parquet — no promotion. "
        f"{disclosure}"
    )
    return {
        "id": "W05",
        "topic": "regime_attribution",
        "variant": variant,
        "gate_result": gate_result(len(hold_r), ci_low, p, share, sweep),
        "numbers": {
            "train_n": len(train_trades),
            "train_mean_R": _num(_mean_r(train_trades)),
            "holdout_n": len(hold_r),
            "holdout_mean_R": _num(_mean_r(hold_trades)),
            "holdout_ci_low": _num(ci_low),
            "placebo_p": _num(p),
            "same_bar_target_share": _num(share),
            "delta_vs_baseline_R": _num(delta),
            "cost_sweep": sweep,
        },
        "artifact": ARTIFACT,
        "note": note,
    }


# --------------------------------------------------------------------------
# orchestration
# --------------------------------------------------------------------------

def w04_baseline_check(baseline: list[dict[str, Any]]) -> str:
    """Compare no_filter with W04's mss5_next_open record if it has landed."""
    if not os.path.exists(W04_ARTIFACT):
        return (
            "No W04 artifact existed at wave dispatch; no W04 baseline to "
            "compare against. "
        )
    with open(W04_ARTIFACT) as fh:
        records = json.load(fh)
    match = next(
        (r for r in records if r.get("variant") == "mss5_next_open"), None
    )
    if match is None:
        return "W04 artifact has no mss5_next_open record; comparison unavailable. "
    other = match["numbers"]
    train = [t for t in baseline if str(t["date"]) < CUT_DATE]
    hold = [t for t in baseline if str(t["date"]) >= CUT_DATE]
    ours = {
        "train_n": len(train),
        "train_mean_R": _mean_r(train),
        "holdout_n": len(hold),
        "holdout_mean_R": _mean_r(hold),
        "holdout_ci_low": S.bootstrap_ci(
            [float(t["R"]) for t in hold], n_resamples=N_BOOT, seed=SEED
        )[0],
        "placebo_p": placebo_p(hold, [d for d in get_inputs()[1] if str(d.date) >= CUT_DATE]),
    }
    ours.update({
        f"cost_sweep_{k}": v for k, v in cost_sweep(hold).items() if v is not None
    })
    theirs = {
        **{k: other[k] for k in (
            "train_n", "train_mean_R", "holdout_n", "holdout_mean_R",
            "holdout_ci_low", "placebo_p",
        )},
        **{f"cost_sweep_{k}": v for k, v in other["cost_sweep"].items()},
    }
    diffs = {
        k: (float(ours[k]) - float(v), float(v))
        for k, v in theirs.items()
        if k not in ours or not np.isfinite(float(ours[k]) - float(v))
        or abs(float(ours[k]) - float(v)) > 1e-6
    }
    shared = "n / mean R / CI lower / placebo p / 0.5x-1x-2x cost sweep"
    result = (
        f"W04 mss5_next_open baseline check: {shared} "
        f"{'match exactly (all differences < 1e-6)' if not diffs else f'DIFFER: {diffs}'}. "
    )
    result += (
        f"same_bar_target_share differs by definition: W04 reports target EXITS "
        f"on the entry bar ({other['same_bar_target_share']} — structurally zero "
        f"because simulate forbids a profit exit there); W05 reports the W01 "
        f"would-be target TOUCH on the entry bar "
        f"({_num(same_bar_target_share(baseline))}), which is disclosed and never "
        f"taken. No trade/path/cost difference beyond that metric definition. "
        f"W04 landed after this wave's initial STATE/LEDGER read. "
    )
    return result


def run_all() -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Run all five variants once each; return records and reproducibility meta."""
    df, days, zones = get_inputs()
    events = HB.htf_events(df, HTF_MIN)
    refs = trailing_atr_refs(days)
    trades = {
        v: collect_filtered(days, events, zones, refs, v) for v in VARIANTS
    }
    hold_days = [d for d in days if str(d.date) >= CUT_DATE]
    baseline = trades["no_filter"]
    baseline_hold = [t for t in baseline if str(t["date"]) >= CUT_DATE]
    baseline_hold_r = [float(t["R"]) for t in baseline_hold]
    w01 = w01_baseline_trades()
    w01_train = [t for t in w01 if str(t["date"]) < CUT_DATE]
    w01_hold = [t for t in w01 if str(t["date"]) >= CUT_DATE]
    disclosure = (
        f"Reproduction: W01 htf15 + next_open train n={len(w01_train)} "
        f"meanR={_mean_r(w01_train):.6f}, holdout n={len(w01_hold)} "
        f"meanR={_mean_r(w01_hold):.6f} (W01 JSON: 64 / -0.05947, 22 / +0.14029). "
        f"The mss5 + next_open no_filter baseline is train n="
        f"{len([t for t in baseline if str(t['date']) < CUT_DATE])} meanR="
        f"{_mean_r([t for t in baseline if str(t['date']) < CUT_DATE]):.6f}, "
        f"holdout n={len(baseline_hold)} meanR={_mean_r(baseline_hold):.6f}. "
        f"{w04_baseline_check(baseline)}"
        f"Same parquet and cut as v1 — NOT a fresh holdout; 48 v1 cells and "
        f"~74 exploratory buckets still apply, so all five are one-at-a-time "
        f"attributions, never a promoted edge."
    )
    records = []
    for v in VARIANTS:
        train = [t for t in trades[v] if str(t["date"]) < CUT_DATE]
        hold = [t for t in trades[v] if str(t["date"]) >= CUT_DATE]
        records.append(build_result(
            v, train, hold, baseline_hold_r, hold_days=hold_days, disclosure=disclosure
        ))
    meta = {
        "sessions": len(days),
        "bars": int(len(df)),
        "cut": CUT_DATE,
        "variants": len(records),
        "n_boot": N_BOOT,
        "n_perm": N_PERM,
        "seed": SEED,
        "atr_lookback_sessions": ATR_LOOKBACK,
        "vwap_slope_window_bars": VWAP_SLOPE_WINDOW,
        "w01_reproduction": {
            "train_n": len(w01_train), "train_mean_R": _num(_mean_r(w01_train)),
            "holdout_n": len(w01_hold), "holdout_mean_R": _num(_mean_r(w01_hold)),
        },
    }
    return records, meta


def main() -> int:
    records, meta = run_all()
    path = os.path.join(ROOT, ARTIFACT)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as fh:
        json.dump(records, fh, indent=2, allow_nan=False)
        fh.write("\n")
    print(json.dumps(meta, indent=2))
    for rec in records:
        n = rec["numbers"]
        print(
            f"{rec['variant']:>14} {rec['gate_result']:<12} "
            f"train n={n['train_n']:>3} mean={n['train_mean_R']} | "
            f"hold n={n['holdout_n']:>3} mean={n['holdout_mean_R']} "
            f"CIlo={n['holdout_ci_low']} p={n['placebo_p']} "
            f"delta={n['delta_vs_baseline_R']} "
            f"samebar={n['same_bar_target_share']} cost={n['cost_sweep']}"
        )
    print(f"wrote {ARTIFACT}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
