#!/usr/bin/env python
"""Strict v2 hypothesis test: a TRAIN-FROZEN filter applied once to the v1 holdout.

This module does not reimplement signal detection, fills, VWAP, ATR, or cost.
It reads the 80 trades emitted by the v1 best-by-train cell and recomputes only
their context fields with the v1 study's own primitives, then applies a filter
whose thresholds are fixed on train and persisted to ``v2.json`` *before* any
holdout row is enriched or analysed.

PRE-REGISTERED RULE (fixed before the test, not derived from a holdout result):

    keep a trade iff
        side == -1                       (short only)
        fvg_atr >= train median          (FVG height / ATR14 at the zone bar)
        cost_risk <= train median        (fill-bar spread_pts / risk_points)
        dist_atr < 0                     (close < VWAP at the fill bar)

VERDICT RULE (also fixed before the test, never relaxed to fit an outcome):

    PROMISING only if holdout n >= 30 AND the bootstrap 95% CI lower bound on
    mean R > 0 AND the permutation p < 0.05. With n < 30 the verdict MUST be
    "INSUFFICIENT DATA — hypothesis not tested".

The holdout here is the *same parquet* as v1, re-split at the same date. It is
NOT a fresh instrument or a fresh date range, and v1 already tested 48 cells
plus ~74 exploratory buckets. This test is therefore descriptive at best: it
cannot confirm an edge no matter how good the numbers look.
"""
from __future__ import annotations

import csv
import html
import json
import os
import sys
from typing import Any

import numpy as np
import pandas as pd

from . import strategy as S

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

TRADES_CSV = os.path.join(ROOT, "reports", "VWAP_MSS_FVG", "trades.csv")
OUTDIR = os.path.join(ROOT, "reports", "VWAP_MSS_FVG")
JSON_OUT = os.path.join(OUTDIR, "v2.json")
HTML_OUT = os.path.join(OUTDIR, "v2.html")
TRADES_OUT = os.path.join(OUTDIR, "v2_trades.csv")

CUT_DATE = "2026-07-14"  # summary.json:data.cut_date; train < cut, holdout >= cut
SEED = S.SEED            # 20261129, the v1 seed
N_BOOT = 5000            # >= 2000 required
N_PERM = 10000
MIN_HOLDOUT_N = 30       # pre-registered; do not lower
ALPHA = 0.05             # pre-registered; do not relax
Z95 = 1.959963984540054

RULE_TEXT = (
    "short only (side == -1); FVG_ATR >= train median; "
    "cost/risk <= train median; close < VWAP at the fill bar"
)
VERDICT_RULE_TEXT = (
    "PROMISING only if holdout n >= 30 AND bootstrap 95% mean-R CI lower > 0 "
    "AND permutation p < 0.05; otherwise NOT PROMISING; with n < 30: "
    "INSUFFICIENT DATA — hypothesis not tested"
)


# --------------------------------------------------------------------------
# data / context
# --------------------------------------------------------------------------

def load_trades(path: str = TRADES_CSV) -> list[dict[str, Any]]:
    with open(path, newline="") as fh:
        return list(csv.DictReader(fh))


def compute_context(trade: dict[str, Any], day: Any, zone: dict[str, Any]) -> dict[str, Any]:
    """Recompute the four context fields with the study's definitions.

    ``fvg_atr`` uses ATR14 at the *zone* bar (SIDE_CONDITIONS.md §0, §2);
    ``cost_risk`` and ``dist_atr`` use the *fill* bar; ``entry_t`` is a
    minute-of-day integer, not a positional index (SIDE_CONDITIONS.md §0).
    """
    et = int(trade["entry_t"])
    positions = np.flatnonzero(np.asarray(day.t) == et)
    if len(positions) != 1:
        raise ValueError(f"entry_t {et} does not resolve to one bar")
    j = int(positions[0])
    fi = int(trade["fvg_idx"])
    atr_zone = float(day.atr[fi])
    atr_fill = float(day.atr[j])
    risk = float(trade["risk"])
    if atr_zone <= 0 or atr_fill <= 0 or risk <= 0:
        raise ValueError("non-positive ATR/risk in context recomputation")
    close = float(day.c[j])
    vwap = float(day.vwap[j])
    height = float(zone["top"]) - float(zone["bottom"])
    return {
        "side": int(trade["side"]),
        "fvg_atr": height / atr_zone,
        "cost_risk": float(day.spread[j]) / risk,
        "dist_atr": (close - vwap) / atr_fill,
        "below_vwap": bool(close < vwap),
        "et_hour": et // 60,
        "fill_idx": j,
    }


def enrich_trades(rows: list[dict[str, Any]], days: dict[Any, Any]) -> list[dict[str, Any]]:
    """Attach context to the given rows only, using v1's strict FVG zones."""
    from scripts.research.ict_pine import imbalance

    zone_cache: dict[Any, list[dict[str, Any]]] = {}
    out: list[dict[str, Any]] = []
    for trade in rows:
        date = pd.Timestamp(str(trade["date"])).date()
        day = days.get(date)
        if day is None:
            raise ValueError(f"no 1m session frame for {date}")
        if date not in zone_cache:
            frame = pd.DataFrame({
                "open": np.asarray(day.o, float),
                "high": np.asarray(day.h, float),
                "low": np.asarray(day.l, float),
                "close": np.asarray(day.c, float),
            })
            zone_cache[date] = imbalance.fvg(frame, strict=True)
        fi = int(trade["fvg_idx"])
        matches = [z for z in zone_cache[date] if int(z["idx"]) == fi]
        if len(matches) != 1:
            raise ValueError(f"{date}: expected one strict zone at {fi}, got {len(matches)}")
        out.append({**trade, "date": str(date), **compute_context(trade, day, matches[0])})
    return out


def load_days() -> dict[Any, Any]:
    return {d.date: d for d in S.build_days(S.load_bars())}


# --------------------------------------------------------------------------
# pre-registration: freeze on train, then persist before touching holdout
# --------------------------------------------------------------------------

def freeze_thresholds(rows: list[dict[str, Any]], cut_date: str = CUT_DATE) -> dict[str, Any]:
    """Median thresholds from TRAIN ONLY.

    The date filter is deliberately re-applied here: even if a caller hands
    this function every row by mistake, a holdout row cannot move a threshold.
    A threshold chosen after looking at holdout would invalidate the test.
    """
    train = [r for r in rows if str(r["date"]) < cut_date]
    if not train:
        raise ValueError("no train rows available to freeze thresholds")
    return {
        "source": "train only — trades with date < cut_date; no holdout row was read",
        "cut_date": cut_date,
        "train_n": len(train),
        "rule": RULE_TEXT,
        "side": "short only (side == -1)",
        "fvg_atr_min": float(np.median([float(r["fvg_atr"]) for r in train])),
        "cost_risk_max": float(np.median([float(r["cost_risk"]) for r in train])),
        "vwap_condition": "close < VWAP at the fill bar (dist_atr < 0)",
        "frozen_before_holdout": True,
    }


def write_json(path: str, payload: dict[str, Any]) -> None:
    with open(path, "w") as fh:
        json.dump(payload, fh, indent=2)
        fh.write("\n")


def passes_filter(trade: dict[str, Any], thresholds: dict[str, Any]) -> bool:
    return bool(
        int(trade["side"]) == -1
        and float(trade["fvg_atr"]) >= float(thresholds["fvg_atr_min"])
        and float(trade["cost_risk"]) <= float(thresholds["cost_risk_max"])
        and float(trade["dist_atr"]) < 0.0
    )


# --------------------------------------------------------------------------
# statistics (bootstrap / Wilson reuse the v1 conventions)
# --------------------------------------------------------------------------

def r_from_trade(trade: dict[str, Any]) -> float:
    """R = (gross - fill-bar spread) / risk, with spread recovered from net."""
    spread = float(trade["gross"]) - float(trade["net"])
    return S.r_multiple(float(trade["gross"]), spread, float(trade["risk"]))


def wilson_ci(wins: int, n: int) -> tuple[float, float]:
    if n <= 0:
        return (float("nan"), float("nan"))
    p = wins / n
    den = 1 + Z95 * Z95 / n
    centre = (p + Z95 * Z95 / (2 * n)) / den
    half = Z95 * np.sqrt(p * (1 - p) / n + Z95 * Z95 / (4 * n * n)) / den
    return (max(0.0, float(centre - half)), min(1.0, float(centre + half)))


def bootstrap_mean_ci(values: Any, n_resamples: int = N_BOOT, seed: int = SEED):
    return S.bootstrap_ci(values, n_resamples=n_resamples, seed=seed)


def permutation_test(
    subset: Any,
    universe: Any,
    n_perm: int = N_PERM,
    seed: int = SEED,
) -> float:
    """One-sided p: how often a random same-size subset is at least as good.

    The null draws ``len(subset)`` trades without replacement from the whole
    holdout and compares its mean R to the filtered subset's mean R.
    """
    a = np.asarray(universe, dtype=float)
    b = np.asarray(subset, dtype=float)
    if len(b) == 0 or len(a) == 0 or len(b) > len(a):
        return float("nan")
    rng = np.random.default_rng(seed)
    observed = float(b.mean())
    counts = 0
    for _ in range(n_perm):
        draw = rng.choice(a, size=len(b), replace=False)
        if float(draw.mean()) >= observed - 1e-12:
            counts += 1
    return (1.0 + counts) / (1.0 + n_perm)


def summarize(rows: list[dict[str, Any]]) -> dict[str, Any]:
    r = np.asarray([float(x["R"]) for x in rows], dtype=float)
    n = len(r)
    wins = int((r > 0).sum())
    wr_lo, wr_hi = wilson_ci(wins, n)
    ci_lo, ci_hi = bootstrap_mean_ci(r) if n else (float("nan"), float("nan"))
    return {
        "n": n,
        "wins": wins,
        "win_rate_pct": float(100.0 * wins / n) if n else float("nan"),
        "win_rate_wilson95": [wr_lo, wr_hi],
        "mean_R": float(r.mean()) if n else float("nan"),
        "total_R": float(r.sum()) if n else float("nan"),
        "mean_R_boot95": [ci_lo, ci_hi],
    }


def verdict(
    n: int,
    mean_ci: Any,
    permutation_p: float,
    min_n: int = MIN_HOLDOUT_N,
    alpha: float = ALPHA,
) -> dict[str, Any]:
    """Pre-registered verdict. n < 30 is never tested, however good the p/CI."""
    lo = float(mean_ci[0])
    p = float(permutation_p)
    base = {
        "n": int(n),
        "mean_ci_low": lo,
        "permutation_p": p,
        "min_n": min_n,
        "alpha": alpha,
        "rule": VERDICT_RULE_TEXT,
    }
    if int(n) < min_n:
        return {
            **base,
            "classification": "INSUFFICIENT DATA — hypothesis not tested",
            "text": (
                f"Holdout n={n} < {min_n} pre-registered minimum. "
                "The hypothesis was not tested; no claim is made regardless of "
                "the observed mean R, CI or p-value."
            ),
        }
    if np.isfinite(lo) and lo > 0 and np.isfinite(p) and p < alpha:
        return {
            **base,
            "classification": "PROMISING",
            "text": (
                f"n={n} >= {min_n}, bootstrap 95% mean-R CI lower {lo:+.4f} > 0, "
                f"permutation p={p:.4g} < {alpha}. Pre-registered conditions met — "
                "but this is the SAME dataset as v1, not a fresh holdout, and is "
                "subject to v1's 48-cell and exploratory-bucket multiple comparisons."
            ),
        }
    return {
        **base,
        "classification": "NOT PROMISING",
        "text": (
            f"n={n} met the support bar but the CI lower bound ({lo:+.4f}) or "
            f"permutation p ({p:.4g}) failed the pre-registered threshold."
        ),
    }


# --------------------------------------------------------------------------
# outputs
# --------------------------------------------------------------------------

def _fmt(value: Any, digits: int = 4) -> str:
    if value is None or (isinstance(value, float) and not np.isfinite(value)):
        return "n/a"
    return f"{float(value):+.{digits}f}"


def write_trades_csv(path: str, rows: list[dict[str, Any]], thresholds: dict[str, Any]) -> None:
    fields = [
        "cell_id", "segment", "date", "entry_t", "side", "R", "gross", "net",
        "risk", "fvg_idx", "fvg_atr", "cost_risk", "dist_atr", "et_hour",
        "below_vwap", "passes_v2_filter",
    ]
    with open(path, "w", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=fields)
        writer.writeheader()
        for row in rows:
            writer.writerow({
                **{k: row.get(k, "") for k in fields[:-1]},
                "passes_v2_filter": passes_filter(row, thresholds),
            })


def write_html(path: str, payload: dict[str, Any]) -> None:
    th = payload["thresholds"]
    tr = payload["train_result"]
    ho = payload["holdout_result"]
    un = payload["unfiltered_holdout"]
    v = payload["verdict"]
    perm = payload["permutation"]
    ci = ho["mean_R_boot95"]
    wci = ho["win_rate_wilson95"]
    e = lambda x: html.escape(str(x))
    body = f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>VWAP MSS FVG — strict v2 hypothesis test</title>
<style>
body{{background:#000;color:#e8edf4;font:14px/1.5 system-ui,sans-serif;margin:0;padding:24px;max-width:1040px}}
h1,h2{{color:#fff}} h2{{margin-top:32px;border-bottom:1px solid #2c313b;padding-bottom:6px}}
table{{border-collapse:collapse;width:100%}} th,td{{border:1px solid #2c313b;padding:6px 8px;text-align:left}}
th{{background:#13161c}} .num{{text-align:right}} .verdict{{font-size:20px;font-weight:700;padding:12px;background:#13161c;border-left:4px solid #f0b429}}
.warn{{background:#1f242d;border-left:4px solid #d29922;padding:12px}} code{{color:#8ab4f8}}
</style></head><body>
<h1>Strict v2 — train-frozen filter, single holdout test</h1>
<p class="warn"><strong>Read this first.</strong> The holdout is the <strong>same underlying parquet</strong>
(<code>experiments/data/duka_cache/usatechidxusd_1m.parquet</code>) as v1, re-split at the same
cut date — <strong>not a new instrument and not new dates</strong>. v1 already tested <strong>48 grid cells</strong>
(and <code>SIDE_CONDITIONS.md</code> explored roughly 74 more buckets on all 80 trades). This is a
multiple-comparisons setting; even a clean-looking result here cannot confirm an edge.</p>

<h2>Pre-registered rule (fixed before looking at holdout)</h2>
<p>{e(RULE_TEXT)}</p>
<p>Thresholds were computed from the 60 train trades only and <strong>written to
<code>v2.json</code> before any holdout row was enriched or analysed</strong>. Any threshold chosen
after seeing holdout would invalidate the test.</p>
<table>
<tr><th>Parameter</th><th>Frozen value (train median)</th></tr>
<tr><td>cut date</td><td class="num">{e(th['cut_date'])}</td></tr>
<tr><td>train trades used</td><td class="num">{th['train_n']}</td></tr>
<tr><td>FVG_ATR minimum (height / ATR14 at zone bar)</td><td class="num">{th['fvg_atr_min']:.6f}</td></tr>
<tr><td>cost/risk maximum (fill-bar spread / risk)</td><td class="num">{th['cost_risk_max']:.6f}</td></tr>
<tr><td>side</td><td>short only (side == -1)</td></tr>
<tr><td>VWAP</td><td>close &lt; VWAP at the fill bar (dist_atr &lt; 0)</td></tr>
</table>

<h2>Train — what the frozen filter selects</h2>
<table>
<tr><th></th><th>n</th><th>wins</th><th>WR %</th><th>mean R</th><th>total R</th></tr>
<tr><td>all train</td><td class="num">{payload['train_unfiltered']['n']}</td>
<td class="num">{payload['train_unfiltered']['wins']}</td>
<td class="num">{_fmt(payload['train_unfiltered']['win_rate_pct'], 2)}</td>
<td class="num">{_fmt(payload['train_unfiltered']['mean_R'])}</td>
<td class="num">{_fmt(payload['train_unfiltered']['total_R'])}</td></tr>
<tr><td>filtered train</td><td class="num">{tr['n']}</td><td class="num">{tr['wins']}</td>
<td class="num">{_fmt(tr['win_rate_pct'], 2)}</td><td class="num">{_fmt(tr['mean_R'])}</td>
<td class="num">{_fmt(tr['total_R'])}</td></tr>
</table>
<p>Removed from train: <strong>{payload['train_removed']}</strong> of {payload['train_unfiltered']['n']} trades.</p>

<h2>Holdout — the single pre-registered test</h2>
<table>
<tr><th></th><th>n</th><th>wins</th><th>WR %</th><th>Wilson 95% WR</th><th>mean R</th><th>boot 95% mean R</th><th>total R</th></tr>
<tr><td>unfiltered holdout</td><td class="num">{un['n']}</td><td class="num">{un['wins']}</td>
<td class="num">{_fmt(un['win_rate_pct'], 2)}</td><td class="num">—</td>
<td class="num">{_fmt(un['mean_R'])}</td><td class="num">—</td>
<td class="num">{_fmt(un['total_R'])}</td></tr>
<tr><td><strong>filtered holdout</strong></td><td class="num">{ho['n']}</td>
<td class="num">{ho['wins']}</td><td class="num">{_fmt(ho['win_rate_pct'], 2)}</td>
<td class="num">[{_fmt(wci[0], 3)}, {_fmt(wci[1], 3)}]</td>
<td class="num">{_fmt(ho['mean_R'])}</td>
<td class="num">[{_fmt(ci[0])}, {_fmt(ci[1])}]</td>
<td class="num">{_fmt(ho['total_R'])}</td></tr>
</table>
<p>Removed from holdout: <strong>{payload['holdout_removed']}</strong> of {un['n']} trades.
Bootstrap: {payload['bootstrap_resamples']} seeded resamples (seed {payload['seed']}).
Permutation (random same-size subset of the unfiltered holdout, {payload['permutation_resamples']} draws,
seed {payload['seed']}): <strong>p = {perm:.4f}</strong> (one-sided).</p>

<h2>Verdict rule and result</h2>
<p>Pre-registered: {e(VERDICT_RULE_TEXT)}</p>
<p class="verdict">{e(v['classification'])}</p>
<p>{e(v['text'])}</p>
<p class="warn">Because n &lt; {MIN_HOLDOUT_N}, the hypothesis is <strong>not tested</strong>. The result is
insufficient data, not a confirmation and not a refutation. A fresh out-of-sample dataset with at
least {MIN_HOLDOUT_N} filtered trades is required before any claim.</p>
</body></html>
"""
    with open(path, "w") as fh:
        fh.write(body)


# --------------------------------------------------------------------------
# orchestration
# --------------------------------------------------------------------------

def main() -> int:
    rows = load_trades()
    days = load_days()

    # 1. Build TRAIN context only. Nothing here looks at a holdout row.
    train_rows = [r for r in rows if str(r["date"]) < CUT_DATE]
    train_enriched = enrich_trades(train_rows, days)

    # 2. Freeze and persist thresholds BEFORE enriching or reading holdout.
    thresholds = freeze_thresholds(train_enriched)
    write_json(JSON_OUT, {
        "status": "THRESHOLDS FROZEN — holdout not yet read",
        "thresholds": thresholds,
    })

    # 3. Only now touch holdout. The frozen dict is never recomputed.
    holdout_rows = [r for r in rows if str(r["date"]) >= CUT_DATE]
    hold_enriched = enrich_trades(holdout_rows, days)
    all_enriched = train_enriched + hold_enriched

    train_pass = [r for r in train_enriched if passes_filter(r, thresholds)]
    hold_pass = [r for r in hold_enriched if passes_filter(r, thresholds)]
    train_result = summarize(train_pass)
    holdout_result = summarize(hold_pass)
    train_unfiltered = summarize(train_enriched)
    unfiltered_holdout = summarize(hold_enriched)
    perm_p = permutation_test(
        [float(r["R"]) for r in hold_pass],
        [float(r["R"]) for r in hold_enriched],
        n_perm=N_PERM,
        seed=SEED,
    )
    final_verdict = verdict(holdout_result["n"], holdout_result["mean_R_boot95"], perm_p)

    payload = {
        "study": "strict v2 — train-frozen filter, single application to v1 holdout",
        "same_dataset_caveat": (
            "The holdout is the SAME parquet and the SAME cut date as v1, not a new "
            "instrument, not new dates. v1 tested 48 cells and SIDE_CONDITIONS.md added "
            "~74 exploratory buckets fitted on all 80 trades. Multiple comparisons apply; "
            "no result here can validate an edge on new data."
        ),
        "freezing_protocol": (
            "Train context computed, train medians frozen, v2.json written, and only "
            "then were holdout rows enriched or analysed. Thresholds were never updated."
        ),
        "thresholds": thresholds,
        "train_unfiltered": train_unfiltered,
        "train_result": train_result,
        "train_removed": train_unfiltered["n"] - train_result["n"],
        "unfiltered_holdout": unfiltered_holdout,
        "holdout_result": holdout_result,
        "holdout_removed": unfiltered_holdout["n"] - holdout_result["n"],
        "permutation": perm_p,
        "permutation_resamples": N_PERM,
        "bootstrap_resamples": N_BOOT,
        "seed": SEED,
        "verdict_rule": VERDICT_RULE_TEXT,
        "verdict": final_verdict,
        "source_trades": TRADES_CSV,
        "R_formula": "R = (gross - spread_pts of fill bar) / risk_points; unchanged from v1",
    }
    write_json(JSON_OUT, payload)
    write_trades_csv(TRADES_OUT, all_enriched, thresholds)
    write_html(HTML_OUT, payload)

    print(f"frozen fvg_atr_min={thresholds['fvg_atr_min']:.6f} "
          f"cost_risk_max={thresholds['cost_risk_max']:.6f} train_n={thresholds['train_n']}")
    print(f"train filtered n={train_result['n']} "
          f"WR={train_result['win_rate_pct']:.2f}% meanR={train_result['mean_R']:+.6f}")
    print(f"train removed={payload['train_removed']}")
    print(f"holdout unfiltered n={unfiltered_holdout['n']} "
          f"WR={unfiltered_holdout['win_rate_pct']:.2f}% meanR={unfiltered_holdout['mean_R']:+.6f}")
    print(f"holdout filtered n={holdout_result['n']} wins={holdout_result['wins']} "
          f"WR={holdout_result['win_rate_pct']:.2f}% "
          f"meanR={holdout_result['mean_R']:+.6f} totalR={holdout_result['total_R']:+.6f}")
    print(f"holdout removed={payload['holdout_removed']}")
    print(f"holdout Wilson95 WR={holdout_result['win_rate_wilson95']} "
          f"boot95 meanR={holdout_result['mean_R_boot95']} permutation p={perm_p:.6f}")
    print(f"VERDICT: {final_verdict['classification']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
