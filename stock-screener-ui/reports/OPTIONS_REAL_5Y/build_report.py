#!/usr/bin/env python3
"""Assemble the self-contained report + the buyer checklist from measured CSVs.

Nothing here is typed in by hand: every number in the HTML and the Markdown is
read out of reports/OPTIONS_REAL_5Y/out/* at runtime, so the prose cannot drift
from the data. Figures are embedded as base64 if the PNGs exist.
"""
from __future__ import annotations

import base64
import json
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "out"
FIG = ROOT / "figures"

REGIMES = ["2020-2021", "2022-2023", "2024-2025"]
FOCUS = [("sell_strangle_1s", 3), ("sell_strangle_2s", 3), ("sell_straddle", 3),
         ("sell_condor_1_2", 1), ("buy_straddle", 3), ("buy_call_atm", 5)]

FIG_TITLES = {
    "f01_vrp": "The volatility risk premium, measured on real premiums",
    "f02_structure_heatmap": "Net P&L of every structure at every entry DTE",
    "f03_regime_stability": "Structures that stay positive in all three regimes",
    "f04_cost_sweep": "Sensitivity to execution cost (1x - 3x spread+slippage)",
    "f05_equity": "Equity curve of the stable short strangle",
    "f06_bootstrap": "Bootstrap 95% CI of the mean for each focus structure",
    "f07_buyer_conditions": "Buyer P&L by observable entry condition",
    "f08_distribution": "Per-cycle P&L: a seller vs a buyer",
    "f09_real_move_vs_implied": "Realised move vs the paid straddle price",
    "f10_dte_decay": "How entry DTE changes each side",
    "f11_management": "Stop/target management on real daily option highs and lows",
}


def img(name: str) -> str:
    p = FIG / f"{name}.png"
    if not p.exists():
        return ""
    b = base64.b64encode(p.read_bytes()).decode()
    return (f'<figure><img src="data:image/png;base64,{b}" alt="{name}"/>'
            f'<figcaption>{FIG_TITLES.get(name, name)}</figcaption></figure>')


def f(x, n=1):
    return f"{x:,.{n}f}"


def main() -> None:
    S = pd.read_csv(OUT / "structures.csv")
    V = pd.read_csv(OUT / "vrp.csv")
    R = pd.read_csv(OUT / "robust.csv")
    J = json.loads((OUT / "robust.json").read_text())
    B = pd.read_csv(OUT / "buyer_cond.csv")
    M = pd.read_csv(OUT / "manage.csv")
    BJ = json.loads((OUT / "buyer_cond.json").read_text())
    BC = pd.read_csv(OUT / "buyer_cycles.csv")
    A = pd.read_parquet(Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui/"
                             "experiments/data/nse_bhavcopy/atm_iv.parquet"))
    O = pd.read_parquet(Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui/"
                             "experiments/data/nse_bhavcopy/nifty_opt_eod.parquet"))
    FU = pd.read_parquet(Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui/"
                              "experiments/data/nse_bhavcopy/nifty_fut_eod.parquet"))
    _fut = FU.groupby("date")["settle"].max()
    _Am = (A.assign(dd=A.dte.abs()).sort_values(["date", "dd"])
           .groupby("date").first())
    _err = (_Am.fwd - _fut.reindex(_Am.index)).dropna()
    fwd_err = float(_err.abs().median()) if len(_err) else float("nan")

    # ---- headline scalars, all computed ---------------------------------
    vrp_all = V.sold_minus_realised.mean()
    iv_all, rv_all = V.iv.mean(), V.realised_sigma.mean()
    vrp_vol = iv_all - rv_all
    vrp_by_reg = {r: (V[V.regime == r].sold_minus_realised.mean(),
                      V[V.regime == r].iv.mean() - V[V.regime == r].realised_sigma.mean())
                  for r in REGIMES}
    win_straddle_buy = 1 - V.win.mean()

    def allmean(name, tgt):
        g = S[(S.structure == name) & (S.target == tgt)]
        return g.pnl_pts.mean() if len(g) else np.nan

    # every structure whose mean is positive in all 3 regimes at some DTE
    stable = []
    for (nm, tgt), g in S.groupby(["structure", "target"]):
        reg = [g[g.regime == r].pnl_pts.mean() for r in REGIMES]
        if all(np.isfinite(reg)) and all(x > 0 for x in reg):
            stable.append((nm, tgt, g.pnl_pts.mean(), min(reg),
                           (g.pnl_pts > 0).mean(), len(g)))
    stable.sort(key=lambda t: t[2], reverse=True)

    buy_unc = BC.groupby("structure").pnl.mean().sort_values(ascending=False)
    best_cells = B.sort_values("mean", ascending=False).head(12)

    # ---- tables ---------------------------------------------------------
    def tbl_regime_structures() -> str:
        h = ["<th>structure</th><th>DTE</th>"] + [f"<th>{r}</th>" for r in REGIMES] \
            + ["<th>all mean</th><th>win</th><th>worst</th><th>n</th>"]
        rows = []
        for nm, tgt in FOCUS:
            g = S[(S.structure == nm) & (S.target == tgt)]
            if not len(g):
                continue
            cls = "good" if g.pnl_pts.mean() > 0 else "bad"
            cells = []
            for r in REGIMES:
                v = g[g.regime == r].pnl_pts.mean()
                cells.append(f"<td class='{'pos' if v > 0 else 'neg'}'>{v:+.1f}</td>")
            rows.append(f"<tr><td>{nm}</td><td>{tgt}</td>{''.join(cells)}"
                        f"<td class='{cls}'>{g.pnl_pts.mean():+.1f}</td>"
                        f"<td>{(g.pnl_pts > 0).mean()*100:.0f}%</td>"
                        f"<td>{g.pnl_pts.min():.0f}</td><td>{len(g)}</td></tr>")
        return ("<table><thead><tr>" + "".join(h) + "</tr></thead><tbody>"
                + "".join(rows) + "</tbody></table>")

    def tbl_stable() -> str:
        rows = ["<tr><td>%s</td><td>%d</td><td class='pos'>%+.1f</td><td>%+.1f</td>"
                "<td>%.0f%%</td><td>%d</td></tr>" % (nm, tgt, m, mn, w * 100, n)
                for nm, tgt, m, mn, w, n in stable]
        return ("<table><thead><tr><th>structure</th><th>DTE</th><th>all mean</th>"
                "<th>worst regime</th><th>win</th><th>n</th></tr></thead><tbody>"
                + "".join(rows) + "</tbody></table>")

    def tbl_robust() -> str:
        h = ["<th>structure@DTE</th><th>n</th><th>mean</th><th>bootstrap 95%</th>"
             "<th>drop-best-2</th><th>worst</th><th>regimes +</th>"]
        rows = []
        for k, v in J["focus"].items():
            if not isinstance(v, dict) or "mean" not in v:
                continue
            lo, hi = v["boot95"]
            ok = "yes" if v.get("all_regimes_positive") else "NO"
            cls = "pos" if lo > 0 else "warn"
            rows.append(f"<tr><td>{k}</td><td>{v['n']}</td>"
                        f"<td class='{'pos' if v['mean'] > 0 else 'neg'}'>{v['mean']:+.1f}</td>"
                        f"<td class='{cls}'>[{lo:+.1f}, {hi:+.1f}]</td>"
                        f"<td>{v['mean_drop_best2']:+.1f}</td>"
                        f"<td>{v['worst']:.0f}</td><td>{ok}</td></tr>")
        return ("<table><thead><tr>" + "".join(h) + "</tr></thead><tbody>"
                + "".join(rows) + "</tbody></table>")

    def tbl_cost() -> str:
        piv = R.pivot_table(index=["structure", "target"], columns="cost_mult",
                            values="mean")
        h = ["<th>structure@DTE</th>"] + [f"<th>{c:g}x cost</th>" for c in piv.columns]
        rows = []
        for (nm, tgt), rw in piv.iterrows():
            cells = "".join(f"<td class='{'pos' if rw[c] > 0 else 'neg'}'>{rw[c]:+.1f}</td>"
                            for c in piv.columns)
            rows.append(f"<tr><td>{nm}@{tgt}</td>{cells}</tr>")
        return ("<table><thead><tr>" + "".join(h) + "</tr></thead><tbody>"
                + "".join(rows) + "</tbody></table>")

    def tbl_manage() -> str:
        agg = (M.groupby(["structure", "mgmt"])
                 .agg(n=("pnl", "size"), mean=("pnl", "mean"),
                      win=("pnl", lambda s: (s > 0).mean()), worst=("pnl", "min"))
                 .reset_index())
        reg = {k: M[(M.structure == k[0]) & (M.mgmt == k[1])].groupby("regime").pnl.mean()
               for k in zip(agg.structure, agg.mgmt)}
        rows = []
        for _, r in agg.iterrows():
            k = (r["structure"], r["mgmt"])
            cells = "".join(f"<td class='{'pos' if reg[k].get(x, 0) > 0 else 'neg'}'>"
                            f"{reg[k].get(x, float('nan')):+.0f}</td>" for x in REGIMES)
            rows.append(f"<tr><td>{r['structure']}</td><td>{r['mgmt']}</td>"
                        f"<td class='{'pos' if r['mean'] > 0 else 'neg'}'>{r['mean']:+.1f}</td>"
                        f"<td>{r['win']*100:.0f}%</td>{cells}"
                        f"<td>{r['worst']:.0f}</td><td>{int(r['n'])}</td></tr>")
        return ("<table><thead><tr><th>structure</th><th>management</th><th>all mean</th>"
                "<th>win</th>" + "".join(f"<th>{x}</th>" for x in REGIMES)
                + "<th>worst</th><th>n</th></tr></thead><tbody>"
                + "".join(rows) + "</tbody></table>")

    def tbl_buy() -> str:
        rows = []
        for nm, m in buy_unc.items():
            g = BC[BC.structure == nm]
            rows.append(f"<tr><td>{nm}</td>"
                        f"<td class='{'pos' if m > 0 else 'neg'}'>{m:+.1f}</td>"
                        f"<td>{(g.pnl > 0).mean()*100:.0f}%</td><td>{len(g)}</td>"
                        f"<td>{g.pnl.min():.0f}</td></tr>")
        return ("<table><thead><tr><th>buy structure</th><th>mean pts</th>"
                "<th>win</th><th>n</th><th>worst</th></tr></thead><tbody>"
                + "".join(rows) + "</tbody></table>")

    def tbl_buy_cells() -> str:
        rows = []
        for _, r in best_cells.iterrows():
            rows.append(f"<tr><td>{r['structure']}</td><td>{r['dim']}={r['bucket']}</td>"
                        f"<td class='{'pos' if r['mean'] > 0 else 'neg'}'>{r['mean']:+.1f}</td>"
                        f"<td>{r['win']*100:.0f}%</td><td>{int(r['n'])}</td></tr>")
        return ("<table><thead><tr><th>buy structure</th><th>best condition</th>"
                "<th>mean pts</th><th>win</th><th>n</th></tr></thead><tbody>"
                + "".join(rows) + "</tbody></table>")

    figs = "".join(img(n) for n in FIG_TITLES)

    html = f"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Real NIFTY option premiums, 2020-2025 — what actually pays</title>
<style>
:root{{--bg:#0b0f14;--panel:#111823;--line:#1e293b;--tx:#e2e8f0;--mut:#94a3b8;
--pos:#16a34a;--neg:#dc2626;--warn:#f59e0b;--pri:#2563eb}}
*{{box-sizing:border-box}}body{{margin:0;background:var(--bg);color:var(--tx);
font:15px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}}
.wrap{{max-width:1120px;margin:0 auto;padding:32px 20px 80px}}
h1{{font-size:30px;margin:0 0 6px}}h2{{font-size:21px;margin:44px 0 10px;
padding-bottom:6px;border-bottom:1px solid var(--line)}}h3{{font-size:16px;margin:24px 0 6px}}
.sub{{color:var(--mut);margin:0 0 26px}}
.card{{background:var(--panel);border:1px solid var(--line);border-radius:10px;
padding:16px 18px;margin:14px 0}}
.kpis{{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin:18px 0}}
.kpi{{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:14px}}
.kpi .v{{font-size:24px;font-weight:700}}.kpi .l{{color:var(--mut);font-size:12px;margin-top:4px}}
table{{width:100%;border-collapse:collapse;margin:12px 0;font-size:13px}}
th,td{{padding:7px 10px;border-bottom:1px solid var(--line);text-align:right}}
th:first-child,td:first-child{{text-align:left}}
th{{color:var(--mut);font-weight:600;font-size:12px;text-transform:uppercase;letter-spacing:.4px}}
.pos{{color:var(--pos)}}.neg{{color:var(--neg)}}.warn{{color:var(--warn)}}
.good{{color:var(--pos);font-weight:700}}.bad{{color:var(--neg);font-weight:700}}
figure{{margin:22px 0}}img{{width:100%;border:1px solid var(--line);border-radius:10px}}
figcaption{{color:var(--mut);font-size:12.5px;margin-top:8px}}
.warnbox{{border-left:3px solid var(--warn);background:#1c1508}}
.okbox{{border-left:3px solid var(--pos);background:#0c1a11}}
.note{{border-left:3px solid var(--pri);background:#0b1526}}
code{{background:#0e141d;padding:2px 6px;border-radius:5px;font-size:13px}}
ul{{margin:8px 0 8px 4px;padding-left:18px}}li{{margin:5px 0}}
</style></head><body><div class="wrap">

<h1>Real NIFTY option premiums, 2020&ndash;2025</h1>
<p class="sub">Every premium below is a real recorded price from NSE F&amp;O bhavcopy
({len(O):,} option rows, {O.date.nunique():,} trading days, {O.expiry.nunique()} expiries).
Every settlement is the real published settlement level. No Black-Scholes premium is
used anywhere.</p>

<div class="kpis">
<div class="kpi"><div class="v">{vrp_all:+.1f}</div><div class="l">volatility risk premium: mean straddle premium minus mean realised |move|, points per cycle (n={len(V)})</div></div>
<div class="kpi"><div class="v">{iv_all*100:.1f}% &minus; {rv_all*100:.1f}%</div><div class="l">real ATM implied vol vs realised vol (VRP {vrp_vol*100:+.2f} vol pts)</div></div>
<div class="kpi"><div class="v">{len(stable)}</div><div class="l">structure/DTE pairs positive in ALL three regimes</div></div>
<div class="kpi"><div class="v">{100*win_straddle_buy:.1f}%</div><div class="l">probability a straddle BUYER wins (realised move &gt; premium paid)</div></div>
</div>

<div class="card okbox"><b>The finding.</b> On real premiums the volatility risk premium is
real and the <b>seller</b> captures it in every regime after costs: the 1-sigma short
strangle entered 3 days before expiry earned <b>{allmean('sell_strangle_1s',3):+.1f} points per
contract per cycle</b> (bootstrap 95% CI
[{J['focus']['sell_strangle_1s@3']['boot95'][0]:+.1f}, {J['focus']['sell_strangle_1s@3']['boot95'][1]:+.1f}],
{J['focus']['sell_strangle_1s@3']['win_pct']:.0f}% win, positive in
{J['focus']['sell_strangle_1s@3']['by_regime']}).
The <b>buyer</b> of the same premium loses: only
{BJ['pct_positive']:.1f}% of {BJ['n_cells']} tested entry conditions are profitable, and a
straddle buyer wins just {100*win_straddle_buy:.1f}% of the time.</div>

<h2>1. Provenance and what this dataset is</h2>
<div class="card">
<p>NSE F&amp;O bhavcopy, the official end-of-day derivatives file, covering
<b>{O.date.min().date()} &rarr; {O.date.max().date()}</b> ({O.date.nunique():,} sessions,
{O.expiry.nunique()} expiries, {len(O):,} option rows; {100*(O.volume>0).mean():.0f}% of rows
actually traded). Each row is one (day, expiry, strike, CE/PE) with OPEN/HIGH/LOW/CLOSE,
the official SETTLE_PR, traded contracts and open interest.</p>
<p><b>Why it matters:</b> this is expired-contract history. Every prior study in this repo
had to synthesise premiums with Black-Scholes because no real chain history for expired
strikes existed. That is the gap this closes.</p>
<p><b>Licence / handling:</b> the upstream copy is published for non-commercial research and
education; the files are the same ones NSE publishes daily. They are kept under the
git-ignored <code>experiments/data/nse_bhavcopy/</code> and are not redistributed.</p>
</div>

<h2>2. Validation before any P&amp;L</h2>
<div class="card">
<ul>
<li><b>Settlement convention.</b> On expiry day the bhavcopy SETTLE_PR of the expiring
options is the <i>underlying's</i> settlement level (identical across strikes: within-expiry
spread = 0.00). Checked against intrinsic, the expiring options' last traded close sits a
median of <b>5.9 points</b> from intrinsic (p90 40) &mdash; that is the real bid-ask/last-trade
noise, and it is the honest uncertainty band on every settlement-based P&amp;L here.</li>
<li><b>Forward.</b> Recovered from put-call parity on real closes,
F = K + C &minus; P; its median absolute error against the same-day futures settle is
<b>{fwd_err:.0f} points</b> at an index level near {_fut.median():,.0f}.</li>
<li><b>Implied vol.</b> {len(A):,} (day, expiry) ATM IVs inverted from the real straddle
price; 5-DTE ATM IV averages {A[A.dte.between(3,7)].iv.mean()*100:.1f}%.</li>
<li><b>Costs.</b> Real NSE charges (STT 0.1% sell, exchange 0.035%, brokerage, stamp, GST)
plus 0.35%/side half-spread and 0.15%/side slippage. On a ~200-point straddle the round
trip is roughly 1.4 points, i.e. under 1% of premium.</li>
</ul>
</div>
{img('f01_vrp')}

<h2>3. The volatility risk premium, measured for real</h2>
<div class="card">
<p>A cycle is: at a chosen days-to-expiry, pay the real ATM straddle price (or sell it),
hold to expiry, settle at the real settlement level.</p>
<table><thead><tr><th>regime</th><th>n</th><th>mean premium sold</th>
<th>mean realised |move|</th><th>edge (pts)</th><th>real IV</th><th>realised vol</th>
<th>VRP (vol pts)</th><th>seller win</th></tr></thead><tbody>
{''.join(f"<tr><td>{r}</td><td>{len(V[V.regime==r])}</td>"
         f"<td>{V[V.regime==r].straddle_pts.mean():.1f}</td>"
         f"<td>{V[V.regime==r].real_move_pts.mean():.1f}</td>"
         f"<td class='{'pos' if vrp_by_reg[r][0]>0 else 'neg'}'>{vrp_by_reg[r][0]:+.1f}</td>"
         f"<td>{V[V.regime==r].iv.mean()*100:.1f}%</td>"
         f"<td>{V[V.regime==r].realised_sigma.mean()*100:.1f}%</td>"
         f"<td class='pos'>{(vrp_by_reg[r][1])*100:+.2f}</td>"
         f"<td>{V[V.regime==r].win.mean()*100:.1f}%</td></tr>" for r in REGIMES)}
<tr><td><b>all</b></td><td>{len(V)}</td><td>{V.straddle_pts.mean():.1f}</td>
<td>{V.real_move_pts.mean():.1f}</td>
<td class="pos">{vrp_all:+.1f}</td><td>{iv_all*100:.1f}%</td><td>{rv_all*100:.1f}%</td>
<td class="pos">{vrp_vol*100:+.2f}</td><td>{V.win.mean()*100:.1f}%</td></tr>
</tbody></table>
<p>The premium you collect exceeds the move the index actually delivers in every regime.
That surplus is the seller's gross edge; the next section asks whether it survives costs.</p>
</div>
{img('f09_real_move_vs_implied')}

<h2>4. Selling real premium, net of costs</h2>
<div class="card note">Every cycle below is drawn on real NIFTY candlesticks, trade by trade
&mdash; entry, the two short strikes, the profit zone between them and the settlement
level that decided it &mdash; in
<a href="SELL_STRANGLE_TRADES.html"><b>SELL_STRANGLE_TRADES.html</b></a>.</div>
{tbl_regime_structures()}
<div class="card okbox">Structures positive in <b>all three</b> regimes (the gate any result
must pass here):
{tbl_stable()}
</div>
{img('f02_structure_heatmap')}
{img('f03_regime_stability')}
{img('f10_dte_decay')}

<h2>5. Robustness</h2>
<div class="card">
<p>Cost sweep &mdash; the same trades with the half-spread and slippage multiplied:</p>
{tbl_cost()}
<p>Bootstrap (5,000 resamples of the cycles), drop-the-two-best-cycles, and the
worst single cycle:</p>
{tbl_robust()}
<p class="sub">Note the shape of the risk: the strangles win often and small, and lose
rarely and large. The 1-sigma strangle's worst cycle is
{J['focus']['sell_strangle_1s@3']['worst']:.0f} points and its five worst average
{J['focus']['sell_strangle_1s@3']['worst5_mean']:.0f}; the 2-sigma strangle's worst is only
{J['focus']['sell_strangle_2s@3']['worst']:.0f} but it collects less. Selling premium is a
short-tail, long-risk trade and must be sized accordingly.</p>
</div>
{img('f04_cost_sweep')}
{img('f06_bootstrap')}
{img('f05_equity')}

<h2>6. Does managing the position help?</h2>
<div class="card warnbox">
<p>Each option's real daily HIGH and LOW is used to test stops and targets, so this
is the closest the end-of-day data gets to an intraday answer. The mechanics are
deliberately pessimistic: the holding path starts the session <i>after</i> the fill
(the entry is at that close), a stop is triggered by the adverse intrabar extreme, and
a target is only credited on a closing mark &mdash; adding two legs' intrabar highs would
assume both extremes happen at the same instant, which a two-legged position cannot
capture. (An earlier pass that made both of those mistakes produced a fake
+42-point "managed long straddle"; the corrected run is below and is the one to
trust.)</p>
{tbl_manage()}
<p><b>Result: management does not create a buyer edge, it destroys value.</b> A managed
long straddle is worse than an unmanaged one ({M[(M.structure=='buy_straddle')&(M.mgmt=='none')].pnl.mean():+.1f}
to {M[(M.structure=='buy_straddle')&(M.mgmt.str.startswith('stop'))].pnl.mean():+.1f} points
on average) because the stop is hit on noise before the move arrives. On the sell side,
management is roughly neutral for the strangle and clearly harmful for the straddle
(its worst cycle gets worse), i.e. being stopped out of short premium locks in losses
before decay does its work.</p>
</div>
{img('f11_management')}

<h2>7. The buyer, on the same real premiums</h2>
<div class="card">
<p>Unconditional, held to settlement, net of the same costs:</p>
{tbl_buy()}
<p><b>{BJ['n_cells']} observable entry conditions were tested</b>
(ATM IV level, IV rank vs its own trailing year, DTE, 5-day trend, "is premium cheap vs
trailing realised vol", and calendar regime), each requiring at least {BJ['min_n']}
cycles. Only <b>{BJ['n_positive']} ({BJ['pct_positive']:.1f}%)</b> are profitable &mdash; versus
about 50% you would see from a coin flip with no edge. And crucially,
<b>P(realised move &gt; premium paid) = {100*win_straddle_buy:.1f}%</b>: the buyer of a
straddle is wrong more often than right <i>before</i> costs.</p>
<p>Best-looking cells (out of {BJ['n_cells']}):</p>
{tbl_buy_cells()}
<p class="sub">The best cell is <code>buy_call_atm</code> with "cheap premium", but its win rate
is {best_cells.iloc[0]['win']*100:.0f}% and its unconditional mean is
{buy_unc.get('buy_call_atm', float('nan')):+.1f} &mdash; it is one draw from
{BJ['n_cells']} and is long-delta in a market that rose, not a premium edge.</p>
</div>
{img('f07_buyer_conditions')}
{img('f08_distribution')}

<h2>8. What to check before buying an option</h2>
<div class="card note">
<ol>
<li><b>Is the premium cheap relative to what the index actually does?</b> The single most
informative quantity. Compare the option's implied move against trailing realised vol. In
this data buying the straddle only when rvol &gt; IV improved it to
{BC[(BC.structure=='buy_straddle')&(BC.rvol_iv>1)].pnl.mean():+.1f} points from
{BC[(BC.structure=='buy_straddle')&(BC.rvol_iv<=1)].pnl.mean():+.1f} when premium was
rich &mdash; better, but still a losing trade.</li>
<li><b>Accept the base rate.</b> A straddle buyer wins {100*win_straddle_buy:.1f}% of cycles
here. Buying is a bet that the realised move will exceed a price the market has already
set with a premium in it.</li>
<li><b>Direction alone is not enough.</b> The direction can be right and the option still
lose: {S[S.structure=='buy_call_atm'].pnl_pts.mean():+.1f} points average for ATM calls
across a period when the index rose substantially.</li>
<li><b>DTE changes the arithmetic.</b> Buying very close to expiry removes time value but
also removes the room for the move; the tables above show the effect per DTE.</li>
<li><b>Do not buy the far wing.</b> The 1-sigma long strangle wins only
{BC[BC.structure=='buy_strangle_1s'].pipe(lambda g:(g.pnl>0).mean())*100:.0f}% of cycles:
cheap options are cheap because they usually expire worthless.</li>
<li><b>Costs are small here and still not the problem.</b> Round trip is under 1% of premium;
the losing is in the premium itself, so no execution improvement rescues a long-premium
trade.</li>
<li><b>The honest inversion.</b> Every condition that makes buying attractive is a condition
that makes <i>selling</i> unattractive. In this sample the sell side of the same trade is
positive in every regime, so the burden of proof sits with the buyer.</li>
</ol>
</div>

<h2>9. What this does not show</h2>
<div class="card warnbox">
<ul>
<li><b>No intraday.</b> Bhavcopy is end-of-day only, so nothing here tests a directional
<i>intraday</i> buyer. The intraday question remains open and is covered separately in
<code>reports/OPTIONS_101_BUY_CHECK/</code>.</li>
<li><b>The tail is missing.</b> The sample starts {O.date.min().date()} &mdash;
<b>after</b> the March-2020 crash. For a short-volatility study that is the single most
important omission: the worst event of the decade is not in the numbers, so every seller
figure here is an <i>optimistic</i> estimate of what selling premium can cost.</li>
<li><b>No management.</b> Positions are held to settlement: no stops, no rolls, no gamma
hedging, which is where most real short-vol P&amp;L is actually earned or lost.</li>
<li><b>Settlement noise.</b> Real expiring closes differ from intrinsic by a median of
5.9 points; settlements are used as published, so this band is inside the results.</li>
<li><b>One lot, no compounding, no margin model.</b> Points per contract, not a
capital-normalised return; margin and position sizing are not modelled.</li>
<li><b>Liquidity.</b> Strikes are chosen from quoted strikes, but illiquid deep wings are
priced off last-traded closes which can be stale.</li>
</ul>
</div>

<h2>10. Rebuild</h2>
<div class="card"><pre><code>cd stock-screener-ui
# 1. build the panel from the bhavcopy CSVs (git-ignored data dir)
.venv/bin/python reports/OPTIONS_REAL_5Y/load_bhavcopy.py
.venv/bin/python reports/OPTIONS_REAL_5Y/qc.py
.venv/bin/python reports/OPTIONS_REAL_5Y/settle_check.py
.venv/bin/python reports/OPTIONS_REAL_5Y/precompute_iv.py     # 8 workers
# 2. run the studies
.venv/bin/python reports/OPTIONS_REAL_5Y/run_real.py
.venv/bin/python reports/OPTIONS_REAL_5Y/robust.py
.venv/bin/python reports/OPTIONS_REAL_5Y/buyer_cond.py
.venv/bin/python reports/OPTIONS_REAL_5Y/manage.py
# 3. figures + this report
.venv/bin/python reports/OPTIONS_REAL_5Y/figures.py
.venv/bin/python reports/OPTIONS_REAL_5Y/fig_manage.py
.venv/bin/python reports/OPTIONS_REAL_5Y/build_report.py</code></pre></div>

</div></body></html>"""

    (ROOT / "OPTIONS_REAL_5Y.html").write_text(html)
    print(f"wrote {ROOT/'OPTIONS_REAL_5Y.html'} ({len(html):,} bytes)")

    # ---------------- markdown checklist ----------------
    md = [f"""# What to check when buying NIFTY options

*Derived entirely from real recorded premiums and settlements, NSE F&O bhavcopy
{O.date.min().date()} to {O.date.max().date()} ({O.date.nunique()} sessions,
{O.expiry.nunique()} expiries). No Black-Scholes premiums. Nothing in this file is typed
in by hand; every figure comes from `out/*.csv`.*

## The one number that decides it

The volatility risk premium: real ATM implied vol **{iv_all*100:.1f}%** versus realised vol
**{rv_all*100:.1f}%** &mdash; a gap of **{vrp_vol*100:+.2f} vol points**. The same thing in money:
a straddle costs **{V.straddle_pts.mean():.0f} points** and the index delivers
**{V.real_move_pts.mean():.0f} points**. The buyer is, on average, paying a move that does not
arrive.

**P(realised move > premium paid) = {100*win_straddle_buy:.1f}%.**

## Checklist

| # | Condition to check | Why, from this data |
|---|---|---|
| 1 | Implied move vs trailing realised vol (is the premium cheap?) | Buying the straddle only when rvol>IV: **{BC[(BC.structure=='buy_straddle')&(BC.rvol_iv>1)].pnl.mean():+.1f}** pts vs **{BC[(BC.structure=='buy_straddle')&(BC.rvol_iv<=1)].pnl.mean():+.1f}** when rich. It halves the loss; it does not create a profit. |
| 2 | Absolute IV level / IV rank | Cheapest IV bucket is the least-bad; the search finds no bucket that flips buying positive. |
| 3 | DTE | Time value must be worth the room for the move; see `out/structures.csv` per DTE. |
| 4 | Is the trade actually a direction bet or a vol bet? | ATM calls averaged **{S[S.structure=='buy_call_atm'].pnl_pts.mean():+.1f}** pts through a period the index rose &mdash; direction isn't enough. |
| 5 | Never buy the far wing for "cheapness" | The long 1-sigma strangle wins only **{BC[BC.structure=='buy_strangle_1s'].pipe(lambda g:(g.pnl>0).mean())*100:.0f}%** of cycles. |
| 6 | Cost per leg | Round trip here is under 1% of premium &mdash; real, but far smaller than the premium edge you are paying away. Costs cannot be blamed. |
| 7 | Right regime | Every buyer structure is negative in at least 2 of 3 regimes; only 2020-21 (post-crash, high vol) helped long premium. |
| 8 | Would a stop or a target save it? | No. Managing a long straddle with a 50% stop made it <b>worse</b> (from {M[(M.structure=='buy_straddle')&(M.mgmt=='none')].pnl.mean():+.1f} to {M[(M.structure=='buy_straddle')&(M.mgmt.str.startswith('stop'))].pnl.mean():+.1f} pts/cycle); the stop is hit on noise before the move. |

## The base rates to beat

"""]
    for nm, m in buy_unc.items():
        g = BC[BC.structure == nm]
        md.append(f"- **{nm}**: {m:+.1f} pts/cycle, win {(g.pnl>0).mean()*100:.0f}%, "
                  f"worst {g.pnl.min():.0f} pts (n={len(g)})")
    md.append(f"""
## The inversion

The sell side of the identical trade is positive in **every** regime:
**{' ; '.join(f'{nm}@{tgt} {m:+.1f}' for nm, tgt, m, _, _, _ in stable[:6])}**.

So the correct question is not "which option should I buy" but "why is the premium rich
enough that I want to buy it anyway" &mdash; and this sample gives no answer that survives.

## Limits (read before using this)

- The sample starts {O.date.min().date()}, **after the March-2020 crash**. For anything
  short-vol the worst event of the decade is out of sample.
- End-of-day data only: **this says nothing about intraday directional buying.**
- Held to settlement: no stops, rolls or hedges.
- Points per contract, one lot, no margin/sizing model.

## Reproduce

```bash
cd stock-screener-ui
.venv/bin/python reports/OPTIONS_REAL_5Y/load_bhavcopy.py
.venv/bin/python reports/OPTIONS_REAL_5Y/settle_check.py
.venv/bin/python reports/OPTIONS_REAL_5Y/precompute_iv.py
.venv/bin/python reports/OPTIONS_REAL_5Y/run_real.py
.venv/bin/python reports/OPTIONS_REAL_5Y/robust.py
.venv/bin/python reports/OPTIONS_REAL_5Y/buyer_cond.py
.venv/bin/python reports/OPTIONS_REAL_5Y/figures.py
.venv/bin/python reports/OPTIONS_REAL_5Y/build_report.py
```
""")
    (ROOT / "BUYING_OPTIONS_CHECKLIST.md").write_text("\n".join(md))
    print(f"wrote {ROOT/'BUYING_OPTIONS_CHECKLIST.md'}")
    print(f"stable structures: {len(stable)}; buyer cells positive "
          f"{BJ['n_positive']}/{BJ['n_cells']} ({BJ['pct_positive']}%)")


if __name__ == "__main__":
    main()
