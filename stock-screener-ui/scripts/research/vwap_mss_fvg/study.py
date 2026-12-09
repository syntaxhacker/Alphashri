#!/usr/bin/env python
"""Run the full 48-cell MSS -> FVG study and hand a summary to ``report.py``."""
from __future__ import annotations

import os
import sys
from collections import defaultdict
from typing import Any

import numpy as np
import pandas as pd

from . import report, strategy as S

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)


def _htf_mss(df: pd.DataFrame) -> dict[tuple[int, int], dict[object, list[dict[str, Any]]]]:
    """MSS events from ``compute_ict`` on each HTF, mapped to causal 1m bars."""
    from scripts.research.ict_pine import compute_ict

    local_pos = np.empty(len(df), dtype=int)
    for positions in df.groupby(df.index.date).indices.values():
        positions = np.asarray(positions, dtype=int)
        local_pos[positions] = np.arange(len(positions))

    out: dict[tuple[int, int], dict[object, list[dict[str, Any]]]] = {}
    for swing in (3, 5, 7):
        for minutes in (5, 15):
            htf = S.resample_htf(df, minutes)
            ict = compute_ict(htf, swing_length=swing, strict_fvg=False)
            mapped = S.map_mss_to_1m(htf.index, ict["structure"]["mss"], df.index)
            by_day: dict[object, list[dict[str, Any]]] = defaultdict(list)
            for event in mapped:
                ts = df.index[event["idx"]]
                # An MSS closing on the calendar boundary maps into the next
                # session; those are discarded rather than leaking across nights.
                if ts.date() != htf.index[event["htf_idx"]].date():
                    continue
                by_day[ts.date()].append({**event, "idx": int(local_pos[event["idx"]])})
            out[(swing, minutes)] = dict(by_day)
    return out


def _fvg_zones(df: pd.DataFrame) -> dict[bool, dict[object, list[dict[str, Any]]]]:
    """1m FVG zones straight from the ICT primitive (no copied detection)."""
    from scripts.research.ict_pine import imbalance

    frames = {
        date: g[["o", "h", "l", "c"]].rename(
            columns={"o": "open", "h": "high", "l": "low", "c": "close"}
        )
        for date, g in df.groupby(df.index.date)
    }
    out: dict[bool, dict[object, list[dict[str, Any]]]] = {}
    for strict in (True, False):
        out[strict] = {
            date: imbalance.fvg(frame, strict=strict) for date, frame in frames.items()
        }
    return out


def random_baseline(
    days: list[S.Day], n: int, risk_points: float, seed: int = S.SEED
) -> dict[str, Any]:
    """Seeded random entries/sides, fixed at a strategy-matched risk unit.

    The entry timestamps and sides come from the same RNG draws as the original
    baseline; only the risk unit changes, so the comparator is risk-matched and
    the spread cost is identical to the strategy's.
    """
    empty = {
        **S.metrics([]),
        "ci_exp": [float("nan"), float("nan")],
        "ci_win": [float("nan"), float("nan")],
        "seed": seed,
        "matched_risk_points": float(risk_points),
        "cost_risk_ratio": None,
        "cost_risk_ratio_mean": None,
    }
    if n <= 0 or risk_points <= 0:
        return empty
    rng = np.random.default_rng(seed)
    candidates = [
        (day, j)
        for day in days
        for j in range(len(day.t))
        if S.RTH_OPEN <= day.t[j] < S.LAST_ENTRY
    ]
    if not candidates:
        return empty
    picks = rng.choice(len(candidates), size=n, replace=True)
    trades = []
    for pick in picks:
        day, j = candidates[int(pick)]
        side = int(rng.choice((-1, 1)))
        entry = float(day.o[j])
        stop = entry - side * risk_points
        trades.append(S.simulate(
            side, entry, stop, S.trade_levels(side, entry, stop),
            day.o, day.h, day.l, day.c, day.t, j, day.spread[j],
        ))
    stats = S.metrics(trades)
    r = np.asarray([tr["R"] for tr in trades], dtype=float)
    win = (r > 0).astype(float)
    ratios = np.asarray(
        [(tr["gross"] - tr["net"]) / tr["risk"] for tr in trades], dtype=float
    )
    return {
        **stats,
        "ci_exp": list(S.bootstrap_ci(r, seed=seed)),
        "ci_win": list(S.bootstrap_ci(win, seed=seed)),
        "seed": seed,
        "matched_risk_points": float(risk_points),
        "cost_risk_ratio": round(float(np.median(ratios)), 5),
        "cost_risk_ratio_mean": round(float(ratios.mean()), 5),
    }


def _with_ci(trades: list[dict[str, Any]]) -> dict[str, Any]:
    stats = S.metrics(trades)
    r = np.asarray([tr["R"] for tr in trades], dtype=float)
    win = (r > 0).astype(float)
    return {
        **stats,
        "ci_exp": list(S.bootstrap_ci(r, seed=S.SEED)),
        "ci_win": list(S.bootstrap_ci(win, seed=S.SEED)),
    }


def _num(value: Any, default: float = 0.0) -> float:
    if not isinstance(value, (int, float)) or not np.isfinite(value):
        return default
    return float(value)


def run_study(log=print) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    df = S.load_bars()
    days = S.build_days(df)
    dates = sorted({d.date for d in days})
    cut = dates[int(len(dates) * 0.70)]
    train_days = [d for d in days if d.date < cut]
    hold_days = [d for d in days if d.date >= cut]
    log(f"bars={len(df):,} sessions={len(days)} {dates[0]} -> {dates[-1]}")
    log(f"train {train_days[0].date} -> {train_days[-1].date} ({len(train_days)} sessions) | "
        f"holdout {hold_days[0].date} -> {hold_days[-1].date} ({len(hold_days)} sessions)")

    htf = _htf_mss(df)
    fvg = _fvg_zones(df)
    rows: list[dict[str, Any]] = []
    all_trades: dict[str, list[dict[str, Any]]] = {}
    for cfg in S.grid_configs():
        cell = S.cell_id(cfg)
        trades = S.collect(days, htf[(cfg["swing_length"], cfg["htf_min"])],
                           fvg[cfg["strict_fvg"]], cfg)
        tr = [t for t in trades if t["date"] < cut]
        ho = [t for t in trades if t["date"] >= cut]
        train, hold = _with_ci(tr), _with_ci(ho)
        rows.append({
            "cell_id": cell,
            **cfg,
            "train": train,
            "holdout": hold,
            "random_baseline": None,
        })
        all_trades[cell] = trades
    log(f"ran {len(rows)} cells")

    eligible = [r for r in rows if r["train"]["n"] >= 5]
    pool = eligible or rows
    best = max(pool, key=lambda r: (_num(r["train"]["expectancy_R"], -99), r["train"]["n"]))
    # One consistent risk unit for the comparator: median risk_points over all
    # trades of the best-by-train cell (train + holdout), not a per-bar estimate.
    matched_risk = float(np.median([tr["risk"] for tr in all_trades[best["cell_id"]]]))
    for row in rows:
        row["random_baseline"] = random_baseline(
            hold_days, row["holdout"]["n"], matched_risk
        )
    log(f"matched-risk baseline: {matched_risk:.4f} pts")
    best_trades = [
        {**{k: v for k, v in t.items() if k != "date"},
         "date": str(t["date"]),
         "segment": "train" if t["date"] < cut else "holdout",
         "cell_id": best["cell_id"]}
        for t in all_trades[best["cell_id"]]
    ]

    promising = [
        r["cell_id"] for r in rows
        if r["holdout"]["n"] >= 30
        and (r["holdout"]["expectancy_R"] or -1) > 0
        and (r["train"]["expectancy_R"] or -1) > 0
        and r["holdout"]["ci_exp"][0] > 0
    ]
    summary = {
        "study": "HTF MSS -> 1m FVG in HTF bias, NY VWAP filter, fixed 1:1 R:R",
        "data": {
            "file": os.path.relpath(S.BARS, ROOT),
            "bars": int(len(df)),
            "sessions": len(days),
            "first_session": str(dates[0]),
            "last_session": str(dates[-1]),
            "cut_date": str(cut),
            "train_sessions": len(train_days),
            "holdout_sessions": len(hold_days),
            "dropped_tail_bars": S.TAIL_BARS,
        },
        "rules": {
            "timezone": S.TZ, "rth": [S.RTH_OPEN, S.RTH_CLOSE],
            "last_entry": S.LAST_ENTRY, "eod": S.EOD,
            "max_hold_bars": S.MAX_HOLD_BARS, "rr": S.RR,
            "cost": "full spread_pts of the fill bar, round turn",
            "zone_height_floor": "max(spread_pts, 0.25 * ATR14)",
            "mss_source": "compute_ict(...).structure.mss on resampled HTF",
            "fvg_source": "ict_pine.imbalance.fvg on 1m bars",
            "bootstrap": {"resamples": 2000, "seed": S.SEED, "level": 0.95},
            "baseline": {
                "risk_rule": "median risk_points of all best-by-train cell trades (train + holdout)",
                "matched_risk_points": round(matched_risk, 5),
                "entry_rule": "same seeded entry times and sides as the original baseline; fixed risk unit",
                "cost": "same full spread_pts of the fill bar",
                "unmatched_baseline_reported": False,
                "cost_ratio": "median(spread_pts / matched risk_points) over baseline trades",
            },
        },
        "grid_size": len(rows),
        "cells_tested_bonferroni_alpha": round(0.05 / len(rows), 6),
        "grid": rows,
        "best_by_train": best,
        "matched_risk_baseline": {
            "cell_id": best["cell_id"],
            **best["random_baseline"],
        },
        "promising_cells": promising,
        "verdict": verdict(rows, best, promising),
    }
    return summary, best_trades


def verdict(
    rows: list[dict[str, Any]],
    best: dict[str, Any],
    promising: list[str],
) -> dict[str, Any]:
    h, t = best["holdout"], best["train"]
    base = {
        "cells_tested": len(rows),
        "best_cell": best["cell_id"],
        "best_train_expectancy_R": t["expectancy_R"],
        "best_holdout_expectancy_R": h["expectancy_R"],
        "best_holdout_win_rate": h["win_rate"],
        "best_holdout_n": h["n"],
        "best_holdout_ci_exp": h["ci_exp"],
        "best_holdout_binomial_p": h["binomial_p"],
        "promising_cells": promising,
    }
    te, he = _num(t["expectancy_R"]), _num(h["expectancy_R"])
    hw = _num(h["win_rate"])
    clo, chi = _num(h["ci_exp"][0]), _num(h["ci_exp"][1])
    bp = _num(h["binomial_p"], 1.0)
    rb = best["random_baseline"]
    re_ = _num(rb.get("expectancy_R"))
    rw = _num(rb.get("win_rate"))
    n_neg_train = sum(
        1 for r in rows if _num(r["train"]["expectancy_R"], 1.0) < 0
    )
    risk = _num(rb.get("matched_risk_points"))
    ratio = rb.get("cost_risk_ratio")
    ratio_text = f"{ratio:.4f}" if isinstance(ratio, (int, float)) else "n/a"
    baseline_note = (
        f"The seeded random-entry 1:1 baseline keeps the same entry times and sides, "
        f"uses a risk unit matched to the best cell's median trade risk ({risk:.3f} pts; "
        f"median cost/risk {ratio_text}), and has n={rb.get('n', 0)}: expectancy "
        f"{re_:+.4f}R, win {rw:.1f}%. The strategy holdout is "
        f"{'above' if he > re_ else 'not above'} that risk-matched baseline. "
        f"The unmatched-risk baseline is not reported as a comparator. "
        f"{n_neg_train}/{len(rows)} cells had negative train expectancy. "
    )
    if promising:
        return {
            **base,
            "classification": "PRELIMINARY ONLY",
            "text": (
                f"{len(promising)} of {len(rows)} cells have positive train and holdout "
                f"expectancy with a holdout 95% CI above zero and n>=30. The best-by-train "
                f"cell {best['cell_id']} has train expectancy {te:+.4f}R and holdout "
                f"expectancy {he:+.4f}R (n={h['n']}, win {hw:.1f}%, "
                f"95% CI [{clo:+.4f}, {chi:+.4f}]R, binomial p={bp:.4f}). Because all "
                f"{len(rows)} cells were tested, a positive holdout in one cell is weak "
                f"evidence: the per-cell Bonferroni threshold is {0.05 / len(rows):.5f}, "
                f"so this is not a validated edge until confirmed on new data. "
                f"{baseline_note}"
            ),
        }
    why = "no cell had positive train and holdout expectancy with a 95% CI above zero at n>=30"
    return {
        **base,
        "classification": "NO EDGE",
        "text": (
            f"Answer: no usable edge in this specification. {why}; {len(rows)} cells "
            f"were tested. The best-by-train cell {best['cell_id']} scored "
            f"{te:+.4f}R on train but {he:+.4f}R on holdout "
            f"(n={h['n']}, win {hw:.1f}%, 95% CI [{clo:+.4f}, {chi:+.4f}]R, "
            f"binomial p={bp:.4f}). After the round-turn spread cost the expectancy "
            f"does not clear zero with confidence, so the probability/edge question is "
            f"answered in the negative for this data and rule set. {baseline_note}"
        ),
    }


def main() -> int:
    summary, trades = run_study()
    report.write_report(summary, trades)
    print(report.OUT_HTML)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
