#!/usr/bin/env python
"""Write the VWAP/MSS/FVG study artefacts: HTML, JSON and two CSVs."""
from __future__ import annotations

import html
import json
import math
import os
from typing import Any

import pandas as pd

from .strategy import OUTDIR

OUT_HTML = os.path.join(OUTDIR, "index.html")
OUT_JSON = os.path.join(OUTDIR, "summary.json")
OUT_GRID = os.path.join(OUTDIR, "grid.csv")
OUT_TRADES = os.path.join(OUTDIR, "trades.csv")


def _clean(value: Any) -> Any:
    """Keep the JSON standard-compliant: non-finite floats become null."""
    if isinstance(value, dict):
        return {k: _clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_clean(v) for v in value]
    if isinstance(value, float) and not math.isfinite(value):
        return None
    if isinstance(value, (int,)) and not isinstance(value, bool):
        return value
    return value


def num(value: Any, digits: int = 4, sign: bool = False) -> str:
    if value is None or not isinstance(value, (int, float)) or not math.isfinite(float(value)):
        return "n/a"
    return f"{value:+.{digits}f}" if sign else f"{value:.{digits}f}"


def pct(value: Any, digits: int = 1) -> str:
    """Bootstrap win-rate CIs are fractions (0..1); scale them before '%'."""
    if value is None or not isinstance(value, (int, float)) or not math.isfinite(float(value)):
        return "n/a"
    text = f"{float(value) * 100:.{digits}f}"
    return text.removesuffix(".0") + "%" if digits else text + "%"


def _metric_cells(stats: dict[str, Any]) -> str:
    ci = stats.get("ci_exp") or [None, None]
    ciw = stats.get("ci_win") or [None, None]
    cells = [
        stats.get("n", 0),
        num(stats.get("expectancy_R"), 4, True),
        num(stats.get("win_rate"), 1) + "%",
        num(stats.get("profit_factor"), 2),
        num(stats.get("max_drawdown_R"), 3),
        num(ci[0], 4, True) + " .. " + num(ci[1], 4, True),
        pct(ciw[0]) + " .. " + pct(ciw[1]),
        num(stats.get("binomial_p"), 4),
    ]
    return "".join(f"<td>{html.escape(str(c))}</td>" for c in cells)


_METRIC_HEADERS = (
    "<th>n</th><th>expectancy R</th><th>win %</th><th>PF</th>"
    "<th>max DD R</th><th>95% CI exp R</th><th>95% CI win %</th><th>binom p</th>"
)


def grid_table(rows: list[dict[str, Any]], best_id: str) -> str:
    head = (
        "<tr><th>cell</th><th>swing</th><th>HTF</th><th>FVG</th><th>fill</th>"
        "<th>VWAP</th>"
        + "<th colspan=\"8\" class=\"grp\">TRAIN (first 70%)</th>"
        + "<th colspan=\"8\" class=\"grp\">HOLDOUT (last 30%)</th></tr>"
        + "<tr><th></th><th></th><th></th><th></th><th></th><th></th>"
        + _METRIC_HEADERS + _METRIC_HEADERS + "</tr>"
    )
    body = []
    for row in rows:
        cfg = row
        cls = ' class="best"' if row["cell_id"] == best_id else ""
        body.append(
            f"<tr{cls}><td>{html.escape(row['cell_id'])}</td>"
            f"<td>{cfg['swing_length']}</td><td>{cfg['htf_min']}m</td>"
            f"<td>{'strict' if cfg['strict_fvg'] else 'bare'}</td>"
            f"<td>{cfg['fill_mode']}</td><td>{cfg['vwap_filter']}</td>"
            f"{_metric_cells(row['train'])}{_metric_cells(row['holdout'])}</tr>"
        )
    return f"<table class='grid'><thead>{head}</thead><tbody>{''.join(body)}</tbody></table>"


def write_report(summary: dict[str, Any], trades: list[dict[str, Any]]) -> None:
    os.makedirs(OUTDIR, exist_ok=True)
    summary = _clean(summary)

    with open(OUT_JSON, "w") as fh:
        json.dump(summary, fh, indent=2, allow_nan=False)

    grid_rows = []
    for row in summary["grid"]:
        flat = {
            "cell_id": row["cell_id"],
            "swing_length": row["swing_length"],
            "htf_min": row["htf_min"],
            "strict_fvg": row["strict_fvg"],
            "fill_mode": row["fill_mode"],
            "vwap_filter": row["vwap_filter"],
        }
        for part in ("train", "holdout"):
            for key in ("n", "expectancy_R", "win_rate", "profit_factor",
                        "max_drawdown_R", "binomial_p"):
                flat[f"{part}_{key}"] = row[part].get(key)
            for key, label in (("ci_exp", "ci_exp_R"), ("ci_win", "ci_win_pct")):
                ci = row[part].get(key) or [None, None]
                flat[f"{part}_{label}_low"] = ci[0]
                flat[f"{part}_{label}_high"] = ci[1]
        flat["baseline_expectancy_R"] = row["random_baseline"].get("expectancy_R")
        flat["baseline_n"] = row["random_baseline"].get("n")
        flat["baseline_win_rate"] = row["random_baseline"].get("win_rate")
        flat["baseline_cost_risk_ratio"] = row["random_baseline"].get("cost_risk_ratio")
        flat["baseline_matched_risk_points"] = row["random_baseline"].get(
            "matched_risk_points"
        )
        grid_rows.append(flat)
    pd.DataFrame(grid_rows).to_csv(OUT_GRID, index=False)

    trade_cols = ["cell_id", "segment", "date", "entry_t", "side", "R", "gross", "net",
                  "risk", "exit", "exit_px", "exit_t", "bars", "mss_htf_idx", "fvg_idx",
                  "fill_gap"]
    pd.DataFrame(trades, columns=trade_cols).to_csv(OUT_TRADES, index=False)

    d = summary["data"]
    rules = summary["rules"]
    best = summary["best_by_train"]
    bt, bh = best["train"], best["holdout"]
    baseline = best["random_baseline"]
    v = summary["verdict"]
    ci = bh.get("ci_exp") or [None, None]
    ciw = bh.get("ci_win") or [None, None]

    html_text = f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>NQ MSS → FVG study</title>
<style>
:root {{ color-scheme: dark; }}
body {{ margin:0; padding:24px; background:#0b0e13; color:#d8dee9;
        font:14px/1.5 system-ui,-apple-system,Segoe UI,sans-serif; }}
h1 {{ font-size:22px; margin:0 0 6px; }} h2 {{ font-size:17px; margin:26px 0 8px; }}
p {{ max-width:1100px; }} .sub {{ color:#9aa4b2; margin-bottom:18px; }}
.box {{ border:1px solid #2c313b; background:#13161c; border-radius:10px;
        padding:16px; margin:14px 0; }}
.box.verdict {{ border-left:4px solid {'#d29922' if v['classification'] != 'NO EDGE' else '#dc2626'}; }}
table {{ border-collapse:collapse; width:100%; font-size:12px; }}
th,td {{ border:1px solid #2c313b; padding:5px 7px; text-align:right; white-space:nowrap; }}
th {{ background:#1f242d; color:#e6edf3; }} th.grp {{ text-align:center; }}
td:first-child,th:first-child {{ text-align:left; }}
tr.best td {{ background:#25331f; }}
.scroll {{ overflow-x:auto; }} code {{ color:#8ab4f8; }}
ul {{ max-width:1100px; }}
</style></head><body>
<h1>NQ 1m — MSS shift → FVG in HTF bias, VWAP filter, fixed 1:1 R:R</h1>
<div class="sub">{html.escape(d['first_session'])} → {html.escape(d['last_session'])} ·
{html.escape(f"{d['bars']:,}")} 1m bars · {d['sessions']} sessions · research only, no live code touched</div>

<div class="box verdict"><strong>Verdict: {html.escape(str(v['classification']))}</strong>
<p>{html.escape(str(v['text']))}</p></div>

<div class="box"><strong>Headline numbers (best cell by TRAIN expectancy):</strong>
<code>{html.escape(best['cell_id'])}</code>
<ul>
<li>Train: n={bt['n']}, expectancy {num(bt['expectancy_R'],4,True)}R, win {num(bt['win_rate'],1)}%, PF {num(bt['profit_factor'],2)}</li>
<li>Holdout: n={bh['n']}, expectancy <strong>{num(bh['expectancy_R'],4,True)}R</strong>,
win {num(bh['win_rate'],1)}%, PF {num(bh['profit_factor'],2)}, max DD {num(bh['max_drawdown_R'],3)}R</li>
<li>Holdout bootstrap 95% CI: expectancy [{num(ci[0],4,True)}, {num(ci[1],4,True)}]R;
win [{pct(ciw[0])}, {pct(ciw[1])}]; binomial p vs 50% = {num(bh['binomial_p'],4)}</li>
<li>Matched-risk random-entry 1:1 baseline (same seeded entry times and sides;
risk {num(baseline.get('matched_risk_points'),3)} pts; median cost/risk
{num(baseline.get('cost_risk_ratio'),4)}), same n ({baseline['n']}): expectancy
<strong>{num(baseline['expectancy_R'],4,True)}R</strong>, win {num(baseline['win_rate'],1)}%,
95% CI [{num((baseline.get('ci_exp') or [None,None])[0],4,True)}, {num((baseline.get('ci_exp') or [None,None])[1],4,True)}]R</li>
<li>Cells with a positive train + holdout CI-above-zero result at n≥30:
{len(summary['promising_cells'])} / {summary['grid_size']}</li>
</ul></div>

<h2>Methodology (all rules, no omitted branches)</h2>
<ul>
<li>Data: <code>{html.escape(d['file'])}</code>, Dukascopy NQ 1m, timestamps converted UTC →
{html.escape(rules['timezone'])}; the final {d['dropped_tail_bars']} bars of the file are dropped.
RTH {rules['rth'][0]:02d}:{rules['rth'][0]%60:02d}–{rules['rth'][1]:02d}:{rules['rth'][1]%60:02d} ET.</li>
<li>HTF: 1m bars resampled to 5m or 15m; MSS/BOS come from
<code>compute_ict(htf, swing_length).structure.mss</code> (the ICT package's own
<code>structure.market_structure</code> — no copied detection). A bull MSS is dir +1, bear −1.
An MSS is usable only from the first 1m bar at/after its HTF bar closes, so no lookahead.</li>
<li>FVGs come from <code>ict_pine.imbalance.fvg</code> on 1m bars; only a zone created strictly
after the MSS index and aligned with the MSS direction is eligible. One candidate (the first)
per MSS; no other FVG is tried if it never fills.</li>
<li>Session VWAP = cumulative typical price (H+L+C)/3 × volume / volume from 09:30 ET, reset
each session, using only current and past bars; no value outside RTH. With VWAP filter ON a
bull needs the signal-bar close &gt; VWAP, a bear close &lt; VWAP; OFF ignores it.</li>
<li>Entry at the near edge of the FVG (bull = zone top, bear = zone bottom) on a later bar
touching the zone. <code>edge</code>: if the bar OPENS through the edge, fill at the OPEN,
else at the edge; <code>next_open</code>: always fill at that bar's open. Zones with height ≤
max(spread_pts, 0.25 × ATR14) are skipped.</li>
<li>Stop at the opposite FVG edge; target = entry ± risk (exactly 1:1). Stop is checked before
target inside a bar; a bar opening beyond the stop fills at its open; no profit exit on the
entry bar (the stop may still fill). One position at a time.</li>
<li>Cost = the full <code>spread_pts</code> of the fill bar, subtracted from points before
dividing by risk: net R = (gross points − spread) / risk points. No new entries at/after
15:30 ET, expiry after 240 bars, force close at 15:55 ET, no overnight holds.</li>
<li>Split: first 70% of sessions = train (&lt; {html.escape(d['cut_date'])}), last 30% =
holdout (≥ {html.escape(d['cut_date'])}). Primary metric: holdout expectancy R. Secondary:
win rate, profit factor, trade count, max drawdown R, mean R (identical to expectancy for
fixed 1:1 R), binomial p vs 50%. Bootstrap: {rules['bootstrap']['resamples']:,} seeded
resamples at 95%, seed {rules['bootstrap']['seed']}.</li>
<li>All {summary['grid_size']} cells were run; every one is in the table below. The full grid
is swing length {{3,5,7}} × HTF {5,15}m × strict/bare FVG × edge/next-open fill × VWAP on/off.
Bonferroni per-cell α = {summary['cells_tested_bonferroni_alpha']:.5f}. A positive holdout in a
single cell is weak evidence, not validation; CIs crossing zero or n&lt;30 are never labelled
promising.</li>
<li>Random baseline: the same seeded 1m RTH entry times and sides, now held at one risk unit
matched to the strategy — {html.escape(str(rules['baseline']['risk_rule']))}
({num(rules['baseline']['matched_risk_points'],3)} pts) — with the identical full spread cost
and a 1:1 target/stop, matched to the strategy's trade count. Median cost/risk over baseline
trades = {num(baseline.get('cost_risk_ratio'),4)} (each trade's spread divided by the matched
risk). The unmatched-risk baseline is not reported as a comparator.</li>
</ul>

<h2>Train / holdout split</h2>
<div class="box">Train {html.escape(d['cut_date'])} exclusive: {d['train_sessions']} sessions ·
Holdout: {d['holdout_sessions']} sessions · cut date {html.escape(d['cut_date'])}</div>

<h2>Full grid — all {summary['grid_size']} cells (best-by-train highlighted)</h2>
<div class="scroll">{grid_table(summary['grid'], best['cell_id'])}</div>

<h2>Best-by-train cell → holdout result</h2>
<div class="box"><code>{html.escape(best['cell_id'])}</code>
<table><thead><tr><th>split</th>{_METRIC_HEADERS}</tr></thead>
<tbody><tr><td>train</td>{_metric_cells(bt)}</tr>
<tr><td>holdout</td>{_metric_cells(bh)}</tr>
<tr><td>matched-risk baseline (holdout)</td>{_metric_cells(baseline)}</tr></tbody></table></div>

<h2>Reading the answer</h2>
<p>{html.escape(str(v['text']))}</p>
<p class="sub">Artefacts: <code>index.html</code>, <code>summary.json</code>,
<code>grid.csv</code> ({len(grid_rows)} rows), <code>trades.csv</code>
({len(trades)} trades from the best-by-train cell, train + holdout).</p>
</body></html>"""

    with open(OUT_HTML, "w") as fh:
        fh.write(html_text)
    print("wrote", OUT_HTML, OUT_JSON, OUT_GRID, OUT_TRADES)
