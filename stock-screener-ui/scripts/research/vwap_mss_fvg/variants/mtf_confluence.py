#!/usr/bin/env python
"""W09 — multi-timeframe FVG confluence on the frozen mss5 + next_open rule.

Four PRE-REGISTERED variants, all run once and all reported (no winner picked
after seeing results):

    no_confluence    baseline: reproduce W04 ``mss5_next_open`` exactly
    fvg5_and_1m      require an unfilled 5m FVG, same direction, overlapping
                     (or within 0.1 * ATR14 of) the 1m entry FVG
    fvg15_and_1m     the same test against 15m FVGs
    fvg5_prior_bias  require the last 5m FVG before the MSS to be in the MSS
                     direction, but still enter on the 1m FVG

Causality: HTF FVGs come from ``ict_pine.imbalance.fvg`` on resampled HTF bars
and become usable only at the bar's close, mapped forward to the first 1m bar
at/after that close. A zone is unfilled only if ``imbalance.fvg_breaks`` has no
break observable at/before the 1m FVG decision bar. HTF MSS events use the same
close-mapped forward rule as the v1 study. Entry, stop, target, fill-bar spread,
one-position-per-event and all fill-honesty rules are inherited unchanged from
``strategy`` / ``entry_timing`` / ``fill_frequency``; no signal or cost formula
is reimplemented here.
"""
from __future__ import annotations

import json
import os
import sys
from collections import defaultdict
from typing import Any

import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", "..", ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from scripts.research.ict_pine import imbalance  # noqa: E402

from .. import study, v2  # noqa: E402
from .. import strategy as S  # noqa: E402
from . import entry_timing as E  # noqa: E402
from . import fill_frequency as F  # noqa: E402

VARIANTS: tuple[str, ...] = (
    "no_confluence", "fvg5_and_1m", "fvg15_and_1m", "fvg5_prior_bias",
)
CELL: dict[str, Any] = dict(F.CELL)          # swing 5, strict 1m FVG, next_open, VWAP on
SWING = 5
HTF_BIAS_MIN = 5                              # the W04 mss5 bias source
HTF_STRICT = True                             # same displacement gate as the 1m FVG
TOL_ATR_FRAC = 0.1
SCHEMA_KEYS: tuple[str, ...] = (
    "id", "topic", "variant", "gate_result", "numbers", "artifact", "note"
)
NUMBER_KEYS: tuple[str, ...] = (
    "train_n", "train_mean_R", "holdout_n", "holdout_mean_R",
    "holdout_ci_low", "placebo_p", "same_bar_target_share",
    "skipped_no_confluence", "cost_sweep", "delta_vs_baseline_R",
)
COST_KEYS: tuple[str, ...] = F.COST_KEYS
MIN_HOLDOUT_N = v2.MIN_HOLDOUT_N
ALPHA = v2.ALPHA
MAX_SAME_BAR_SHARE = F.MAX_SAME_BAR_SHARE
N_BOOT = 5000
N_PERM = 10_000
ARTIFACT = "scripts/research/vwap_mss_fvg/variants/mtf_confluence.py"
ITEM = "reports/VWAP_MSS_FVG/LOOP/items/W09_mtf_confluence.json"


# --------------------------------------------------------------------------
# pure helpers — no clock, no I/O, no holdout contact
# --------------------------------------------------------------------------

def zone_touch(
    one_bottom: float,
    one_top: float,
    htf_bottom: float,
    htf_top: float,
    atr14: float,
    tol_frac: float = TOL_ATR_FRAC,
) -> bool:
    """Overlap of the 1m entry FVG with the HTF FVG widened by 0.1 * ATR14."""
    values = (one_bottom, one_top, htf_bottom, htf_top, atr14)
    if not all(np.isfinite(float(v)) for v in values):
        return False
    tol = float(tol_frac) * max(float(atr14), 0.0)
    return bool(float(one_top) >= float(htf_bottom) - tol
                and float(one_bottom) <= float(htf_top) + tol)


def last_prior_zone(
    zones: list[dict[str, Any]], cutoff_idx: int
) -> dict[str, Any] | None:
    """Latest HTF FVG whose bar index is strictly before ``cutoff_idx``."""
    prior = [z for z in zones if int(z["htf_idx"]) < int(cutoff_idx)]
    if not prior:
        return None
    return max(prior, key=lambda z: int(z["htf_idx"]))


def confluence_ok(
    variant: str,
    side: int,
    fvg_zone: dict[str, Any],
    one_atr: float,
    htf_zones: list[dict[str, Any]],
    mss_htf_idx: int,
    decision_local_idx: int,
) -> bool:
    """Decision-time confluence test; fail-closed and causal."""
    if variant == "no_confluence":
        return True
    if variant in ("fvg5_and_1m", "fvg15_and_1m"):
        for zone in htf_zones:
            if not S.fvg_aligned(int(side), str(zone["dir"])):
                continue
            if int(zone["usable_local"]) > int(decision_local_idx):
                continue
            broken = zone.get("broken_local")
            if broken is not None and int(broken) <= int(decision_local_idx):
                continue
            if zone_touch(
                float(fvg_zone["bottom"]), float(fvg_zone["top"]),
                float(zone["bottom"]), float(zone["top"]), float(one_atr),
            ):
                return True
        return False
    if variant == "fvg5_prior_bias":
        prior = last_prior_zone(htf_zones, int(mss_htf_idx))
        return bool(
            prior is not None and S.fvg_aligned(int(side), str(prior["dir"]))
        )
    raise ValueError(f"unknown variant: {variant}")


def gate(
    n: int, ci_low: float, p: float, share: float, survives_2x: bool
) -> str:
    """STATE.md hard gate minus (d), which this same-parquet wave cannot test."""
    if int(n) < MIN_HOLDOUT_N:
        return "INSUFFICIENT"
    if (np.isfinite(ci_low) and ci_low > 0 and np.isfinite(p) and p < ALPHA
            and np.isfinite(share) and share <= MAX_SAME_BAR_SHARE
            and bool(survives_2x)):
        return "PASS"
    return "FAIL"


# --------------------------------------------------------------------------
# HTF FVG data path — detection and breaks from the ICT primitive only
# --------------------------------------------------------------------------

def _global_to_local(df: pd.DataFrame) -> tuple[np.ndarray, np.ndarray]:
    date_by_pos = np.empty(len(df), dtype=object)
    local_by_pos = np.empty(len(df), dtype=int)
    all_dates = np.asarray(df.index.date, dtype=object)
    for positions in df.groupby(df.index.date).indices.values():
        positions = np.asarray(positions, dtype=int)
        date_by_pos[positions] = all_dates[positions]
        local_by_pos[positions] = np.arange(len(positions))
    return date_by_pos, local_by_pos


def _map_to_local(
    htf_index: pd.DatetimeIndex,
    htf_idx: int,
    minute_index: pd.DatetimeIndex,
    date_by_pos: np.ndarray,
    local_by_pos: np.ndarray,
) -> tuple[object, int] | None:
    """First 1m bar at/after an HTF close, within the same ET session."""
    close = S.htf_close_time(htf_index, int(htf_idx))
    pos = minute_index.searchsorted(close, side="left")
    if pos >= len(minute_index):
        return None
    date = date_by_pos[pos]
    if date != htf_index[int(htf_idx)].date():
        return None
    return date, int(local_by_pos[pos])


def htf_confluence_zones(
    df: pd.DataFrame, minutes: int, strict: bool = HTF_STRICT
) -> dict[Any, list[dict[str, Any]]]:
    """Usable, causally-mapped HTF FVG zones keyed by ET session."""
    htf = S.resample_htf(df, minutes)
    frame = htf.rename(columns={"o": "open", "h": "high", "l": "low", "c": "close"})
    zones = imbalance.fvg(frame, strict=strict)
    breaks = imbalance.fvg_breaks(frame, zones)
    break_by_zone = {
        int(event["fvg_idx"]): int(event["break_idx"]) for event in breaks
    }
    date_by_pos, local_by_pos = _global_to_local(df)
    out: dict[Any, list[dict[str, Any]]] = defaultdict(list)
    for zone in zones:
        zi = int(zone["idx"])
        usable = _map_to_local(htf.index, zi, df.index, date_by_pos, local_by_pos)
        if usable is None:
            continue
        broken_idx = break_by_zone.get(zi)
        broken = None
        if broken_idx is not None:
            mapped = _map_to_local(
                htf.index, broken_idx, df.index, date_by_pos, local_by_pos
            )
            if mapped is not None:
                broken = mapped[1]
        out[usable[0]].append({
            "dir": str(zone["dir"]),
            "top": float(zone["top"]),
            "bottom": float(zone["bottom"]),
            "htf_idx": zi,
            "usable_local": usable[1],
            "broken_local": broken,
        })
    return dict(out)


def confluence_by_timeframe(
    df: pd.DataFrame,
) -> dict[str, dict[Any, list[dict[str, Any]]]]:
    return {
        "5": htf_confluence_zones(df, 5),
        "15": htf_confluence_zones(df, 15),
    }


# --------------------------------------------------------------------------
# simulation — the W04 entry path with a decision-time confluence gate
# --------------------------------------------------------------------------

def collect_mtf(
    days: list[S.Day],
    mss_by_day: dict[Any, list[dict[str, Any]]],
    fvg_by_day: dict[Any, list[dict[str, Any]]],
    variant: str,
    htf_zones_by_date: dict[Any, list[dict[str, Any]]] | None = None,
) -> tuple[list[dict[str, Any]], int]:
    """Simulate each MSS once; return trades and decision-time confluence skips."""
    if variant not in VARIANTS:
        raise ValueError(f"unknown variant: {variant}")
    htf_zones_by_date = htf_zones_by_date or {}
    vwap_on = CELL["vwap_filter"] == "on"
    trades: list[dict[str, Any]] = []
    skipped = 0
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
            if variant != "no_confluence" and not confluence_ok(
                variant, side, zone, float(day.atr[zone["idx"]]),
                htf_zones_by_date.get(day.date, []),
                int(event.get("htf_idx", -1)), int(zone["idx"]),
            ):
                skipped += 1
                continue
            spread = float(day.spread[j])
            risk = abs(fill - stop)
            target = S.trade_levels(side, fill, stop)
            tr = S.simulate(
                side, fill, stop, target,
                day.o, day.h, day.l, day.c, day.t, j, spread,
            )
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
    return trades, skipped


def _rounded(value: float, digits: int = 6) -> float:
    v = float(value)
    return float(round(v, digits)) if np.isfinite(v) else v


def _note(variant: str, n_perm: int, n_boot: int, context: str) -> str:
    return (
        f"W09 {variant}: one of 4 variants of the frozen mss5 + next_open rule "
        "(swing-5 5m MSS usable only at HTF close mapped forward to 1m, strict "
        "1m FVG, VWAP on, 1:1 RR, market entry at the open of the bar after the "
        "1m FVG, no entry after 15:30 ET, one position per event, stop before "
        "target, no profit exit on the entry-fill bar, gap-through stops at the "
        "open, full fill-bar spread). HTF FVGs are detected by "
        "ict_pine.imbalance.fvg(strict=True) on resampled 5m/15m frames, usable "
        "only after the HTF bar closes (fvg_breaks decides 'unfilled' as of the "
        "1m FVG decision bar); the overlap tolerance is 0.1 * ATR14. "
        f"All four variants are reported; no winner was cherry-picked. "
        f"All four: {context}. "
        f"skipped_no_confluence counts decision-time rejects of would-be entries "
        f"(0 for the baseline). Bootstrap {n_boot} resamples and matched placebo "
        f"{n_perm} same-session seeded draws, seed {S.SEED}. Gate (a) holdout "
        f"n>={MIN_HOLDOUT_N}, (b) boot95 CI lower>0, (c) p<{ALPHA}, (e) same-bar "
        f"target share<={MAX_SAME_BAR_SHARE} and (f) 2x-spread mean R>0. Gate (d) "
        "second instrument/context is NOT tested here (same v1 parquet and "
        "2026-07-14 split), so even a computational PASS is not a validated "
        f"promotion. Reproduce: .venv/bin/python -m {ARTIFACT[:-3].replace('/', '.')}"
    )


def result_for(
    variant: str,
    train_trades: list[dict[str, Any]],
    holdout_trades: list[dict[str, Any]],
    holdout_days: list[S.Day],
    baseline_hold_mean: float,
    skipped: int,
    n_perm: int = N_PERM,
    n_boot: int = N_BOOT,
    seed: int = S.SEED,
    note_context: str = "",
) -> dict[str, Any]:
    """Build one exact-schema W09 result record from already-simulated trades."""
    tr = np.asarray([t["R"] for t in train_trades], dtype=float)
    ho = np.asarray([t["R"] for t in holdout_trades], dtype=float)
    ci_low, _ = S.bootstrap_ci(ho, n_resamples=n_boot, seed=seed)
    p = E.matched_placebo_p(holdout_trades, holdout_days, n_perm=n_perm, seed=seed)
    sweep = F.cost_sweep(holdout_trades)
    share = F.same_bar_target_share(train_trades + holdout_trades)
    hold_mean = float(ho.mean()) if len(ho) else float("nan")
    if np.isfinite(hold_mean) and np.isfinite(float(baseline_hold_mean)):
        delta = hold_mean - float(baseline_hold_mean)
    else:
        delta = float("nan")
    numbers = {
        "train_n": int(len(tr)),
        "train_mean_R": _rounded(tr.mean()) if len(tr) else float("nan"),
        "holdout_n": int(len(ho)),
        "holdout_mean_R": _rounded(hold_mean),
        "holdout_ci_low": _rounded(ci_low),
        "placebo_p": _rounded(p),
        "same_bar_target_share": _rounded(share),
        "skipped_no_confluence": int(skipped),
        "cost_sweep": {k: _rounded(v) for k, v in sweep.items()},
        "delta_vs_baseline_R": _rounded(delta),
    }
    return {
        "id": "W09",
        "topic": "mtf_confluence",
        "variant": variant,
        "gate_result": gate(
            numbers["holdout_n"], ci_low, p, share, F.cost_survives(sweep)
        ),
        "numbers": numbers,
        "artifact": ARTIFACT,
        "note": _note(variant, n_perm, n_boot, note_context),
    }


def run_all(log=print) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Run all four variants exactly once on the original v1 split."""
    df = S.load_bars()
    days = S.build_days(df)
    dates = sorted({d.date for d in days})
    cut = dates[int(len(dates) * 0.70)]
    if str(cut) != v2.CUT_DATE:
        raise AssertionError(f"split drift: derived {cut}, expected {v2.CUT_DATE}")
    mss5 = study._htf_mss(df)[(SWING, HTF_BIAS_MIN)]
    one_zones = study._fvg_zones(df)[True]
    htfs = confluence_by_timeframe(df)
    holdout_days = [d for d in days if d.date >= cut]
    log(f"cell={S.cell_id(CELL)} cut={cut} sessions={len(days)}")

    sources = {
        "no_confluence": {},
        "fvg5_and_1m": htfs["5"],
        "fvg15_and_1m": htfs["15"],
        "fvg5_prior_bias": htfs["5"],
    }
    per_variant: dict[str, tuple[list[dict[str, Any]], int]] = {}
    for variant in VARIANTS:
        trades, skipped = collect_mtf(
            days, mss5, one_zones, variant, sources[variant]
        )
        per_variant[variant] = (trades, skipped)
        hold = [t for t in trades if t["date"] >= cut]
        log(f"{variant:18s} fills={len(trades)} hold_n={len(hold)} skipped={skipped}")

    base_hold = [t for t in per_variant["no_confluence"][0] if t["date"] >= cut]
    base_mean = float(np.mean([t["R"] for t in base_hold])) if base_hold else float("nan")
    context = "; ".join(
        f"{v}: hold n={len([t for t in per_variant[v][0] if t['date'] >= cut])} "
        f"mean={float(np.mean([t['R'] for t in per_variant[v][0] if t['date'] >= cut])):+.6f} "
        f"skipped={per_variant[v][1]}"
        for v in VARIANTS
        if any(t["date"] >= cut for t in per_variant[v][0])
    )

    results: list[dict[str, Any]] = []
    for variant in VARIANTS:
        trades, skipped = per_variant[variant]
        train = [t for t in trades if t["date"] < cut]
        hold = [t for t in trades if t["date"] >= cut]
        result = result_for(
            variant, train, hold, holdout_days, base_mean, skipped,
            note_context=context,
        )
        results.append(result)
        n = result["numbers"]
        log(
            f"{variant:18s} {result['gate_result']:12s} "
            f"train n={n['train_n']} mean={n['train_mean_R']:+.6f} | "
            f"hold n={n['holdout_n']} mean={n['holdout_mean_R']:+.6f} "
            f"ci_lo={n['holdout_ci_low']:+.6f} p={n['placebo_p']:.6f} "
            f"samebar={n['same_bar_target_share']:.4f} skipped={n['skipped_no_confluence']} "
            f"delta={n['delta_vs_baseline_R']:+.6f} sweep={n['cost_sweep']}"
        )
    meta = {
        "bars": int(len(df)),
        "sessions": len(days),
        "cut_date": str(cut),
        "variants": len(results),
        "swing": SWING,
        "htf_bias_min": HTF_BIAS_MIN,
        "htf_strict": HTF_STRICT,
        "tol_atr_frac": TOL_ATR_FRAC,
        "n_perm": N_PERM,
        "n_boot": N_BOOT,
        "seed": S.SEED,
    }
    return results, meta


def write_results(path: str, results: list[dict[str, Any]]) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as fh:
        json.dump(results, fh, indent=2)
        fh.write("\n")


def main() -> int:
    results, meta = run_all()
    write_results(os.path.join(ROOT, ITEM), results)
    print(json.dumps(meta, indent=2))
    print(f"wrote {ITEM} ({len(results)} variants)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
