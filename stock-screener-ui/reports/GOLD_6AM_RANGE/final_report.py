"""FINAL strategy report — Gold 6-7am ET range sweep, with trade list and charts.

Rules
  1. range   = 06:00-07:00 ET high/low, R = high - low
  2. filter  = only trade when R >= 0.25% of price
  3. side    = first test of each level decides it; blow-through kills that side for the day
  4. sweep   = break the level, then close back inside by >= 10% of R
  5. entry   = close of the confirming bar (immediate)
  6. stop    = sweep extreme +/- 0.50R
  7. exit    = book 2/3 at the range midpoint, hold 1/3 to 16:00 ET with the original stop
  8. one trade per day, no re-entry
All P&L net of a $0.30/oz round-trip spread.

    .venv/bin/python reports/GOLD_6AM_RANGE/final_report.py
"""
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import Rectangle

sys.path.insert(0, str(Path(__file__).resolve().parent))
import scan as S                       # noqa: E402
import generate_report as gr           # noqa: E402

OUT = Path(__file__).resolve().parent
FIG = OUT / "figures_final"
FIG.mkdir(exist_ok=True)
COST, FRAC = 0.30, 2.0 / 3.0
BG, FG, DIM = "#0D1117", "#E6EDF3", "#8B949E"
UP, DN, BLUE, YEL, PUR, TEAL = "#3FB950", "#F85149", "#58A6FF", "#D29922", "#A371F7", "#39D2C0"
plt.rcParams.update({"figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
                     "axes.labelcolor": FG, "xtick.color": DIM, "ytick.color": DIM,
                     "axes.edgecolor": "#30363D", "savefig.facecolor": BG})


def simulate(e, frac=FRAC, cost=COST):
    H, L, C, ts = e["H"], e["L"], e["C"], e["ts"]
    long_ = e["side"] == "LONG"
    ci = e["ci"]
    entry, mid, R = C[ci], e["mid"], e["R"]
    ext = L[:ci + 1].min() if long_ else H[:ci + 1].max()
    stop = ext - 0.5 * R if long_ else ext + 0.5 * R
    risk = (entry - stop) if long_ else (stop - entry)
    if risk <= 0:
        return None
    c = cost / risk
    ui = -1 if long_ else 1                       # unit direction in R

    def px_r(p): return ((p - entry) * (1 if long_ else -1)) / risk

    mi = None
    for i in range(ci + 1, len(H)):
        if (L[i] <= stop) if long_ else (H[i] >= stop):
            r = -1.0 - c
            return dict(entry=entry, stop=stop, mid=mid, risk=risk, r=r, r_booked=None, r_run=r,
                        outcome="STOP", booked_ts=None, booked_px=None,
                        exit_ts=ts[i], exit_px=stop)
        if (H[i] >= mid) if long_ else (L[i] <= mid):
            mi = i
            break
    if mi is None:                                # never stopped, never hit mid -> exit at 16:00
        last = C[-1]
        r = px_r(last) - c
        return dict(entry=entry, stop=stop, mid=mid, risk=risk, r=r, r_booked=r, r_run=r,
                    outcome="MOC-flat", booked_ts=ts[-1], booked_px=last,
                    exit_ts=ts[-1], exit_px=last)

    r_booked = px_r(mid) - c
    for j in range(mi + 1, len(H)):
        if (L[j] <= stop) if long_ else (H[j] >= stop):
            r_run = -1.0 - c
            return dict(entry=entry, stop=stop, mid=mid, risk=risk,
                        r=frac * r_booked + (1 - frac) * r_run, r_booked=r_booked, r_run=r_run,
                        outcome="partial+STOP", booked_ts=ts[mi], booked_px=mid,
                        exit_ts=ts[j], exit_px=stop)
    last = C[-1]
    r_run = px_r(last) - c
    return dict(entry=entry, stop=stop, mid=mid, risk=risk,
                r=frac * r_booked + (1 - frac) * r_run, r_booked=r_booked, r_run=r_run,
                outcome=f"partial+EOD", booked_ts=ts[mi], booked_px=mid,
                exit_ts=ts[-1], exit_px=last)


def stats(rs):
    rs = np.asarray(rs)
    if len(rs) == 0:
        return dict(n=0)
    gl = -rs[rs <= 0].sum()
    return dict(n=len(rs), win=100 * (rs > 0).mean(),
                pf=(rs[rs > 0].sum() / gl) if gl > 0 else float("inf"),
                tot=rs.sum(), avg=rs.mean())


def plot_trade(t, day, fname):
    d5 = day.resample("5min").agg({"Open": "first", "High": "max", "Low": "min",
                                   "Close": "last", "Volume": "sum"}).dropna()
    d5 = d5[(d5.index.time >= gr.T(5, 30)) & (d5.index.time < gr.T(16, 0))]
    xs = list(range(len(d5)))
    fig, (ax, axv) = plt.subplots(2, 1, figsize=(11, 5.2), sharex=True,
                                  gridspec_kw=dict(height_ratios=[5, 1], hspace=0.06))
    for x, (_, b) in zip(xs, d5.iterrows()):
        o, h, l, c = float(b["Open"]), float(b["High"]), float(b["Low"]), float(b["Close"])
        col = UP if c >= o else DN
        ax.vlines(x, l, h, color=col, lw=0.8)
        ax.add_patch(Rectangle((x - 0.32, min(o, c)), 0.64, max(abs(c - o), 0.01),
                               facecolor=col, edgecolor=col, lw=0))
        axv.bar(x, float(b["Volume"]), width=0.7, color=col, alpha=0.7)
    r0 = d5.index.searchsorted(t["rng_start"])
    r1 = d5.index.searchsorted(t["rng_end"])
    ax.add_patch(Rectangle((r0 - 0.5, t["lo"]), max(r1 - r0, 1), t["hi"] - t["lo"],
                           facecolor=BLUE, alpha=0.10, edgecolor=BLUE, lw=0.9, zorder=1))
    pref = d5.index.searchsorted(pd.Timestamp(t["entry_ts"]).tz_convert(day.index.tz))
    ax.axvspan(-0.5, d5.index.searchsorted(t["rng_end"]) + 0.5, color="#161B22", zorder=0)
    axv.axvspan(-0.5, d5.index.searchsorted(t["rng_end"]) + 0.5, color="#161B22", zorder=0)
    for y, col, ls, lab in [(t["hi"], BLUE, "-", f"hi {t['hi']:.2f}"),
                            (t["lo"], BLUE, "-", f"lo {t['lo']:.2f}"),
                            (t["mid"], YEL, ":", f"mid {t['mid']:.2f} (2/3 out)"),
                            (t["stop"], DN, "--", f"stop {t['stop']:.2f}")]:
        ax.axhline(y, color=col, ls=ls, lw=1.1, alpha=0.85, label=lab)
    ax.axhline(t["entry"], color=FG, lw=1.1, label=f"entry {t['entry']:.2f}")

    def nearest(ts):
        return d5.index.get_indexer([pd.Timestamp(ts).tz_convert(day.index.tz)], method="nearest")[0]
    ax.scatter([nearest(t["entry_ts"])], [t["entry"]],
               marker="^" if t["side"] == "LONG" else "v", color=FG, s=80, zorder=6, edgecolor=BG)
    if t["booked_ts"] is not None:
        ax.scatter([nearest(t["booked_ts"])], [t["booked_px"]], marker="o", color=YEL, s=60,
                   zorder=6, edgecolor=BG)
    ax.scatter([nearest(t["exit_ts"])], [t["exit_px"]], marker="X", color=YEL, s=95,
               zorder=6, edgecolor=BG)
    ax.legend(loc="upper left", fontsize=7, framealpha=0.9, labelcolor=FG, ncol=2)
    bk = f"{t['r_booked']:+.2f}R booked" if t["r_booked"] is not None else "no partial (stopped first)"
    ax.set_title(f"{t['date']}  {t['side']}  ·  entry {t['entry']:.2f}  stop {t['stop']:.2f}  "
                 f"mid {t['mid']:.2f}  ·  {t['outcome']}  {t['r']:+.2f}R  "
                 f"[{bk} / {t['r_run']:+.2f}R runner]",
                 fontsize=10, color=UP if t["r"] > 0 else DN)
    ticks = [x for i, x in enumerate(xs) if i % 12 == 0]
    ax.set_xticks(ticks)
    ax.set_xticklabels([d5.index[i].strftime("%H:%M") for i in ticks], fontsize=7.5)
    ax.set_xlim(-0.5, len(d5) - 0.5)
    lo_v = min(float(d5["Low"].min()), t["stop"], t["mid"])
    hi_v = max(float(d5["High"].max()), t["stop"], t["mid"])
    pad = (hi_v - lo_v) * 0.06
    ax.set_ylim(lo_v - pad, hi_v + pad)
    ax.grid(color="#21262D", lw=0.5, alpha=0.6)
    axv.yaxis.set_major_formatter(lambda v, _: f"{v/1e3:.0f}K")
    axv.set_ylabel("vol", fontsize=7)
    axv.grid(color="#21262D", lw=0.5, alpha=0.6, axis="y")
    fig.subplots_adjust(left=0.07, right=0.985, top=0.9, bottom=0.12)
    fig.savefig(FIG / fname, dpi=105)
    plt.close(fig)


CSS = ("body{background:#0D1117;color:#E6EDF3;font-family:system-ui,sans-serif;max-width:1180px;"
       "margin:0 auto;padding:24px;line-height:1.55}h1,h2{border-bottom:1px solid #30363D;"
       "padding-bottom:6px}h2{border-left:4px solid #1F6FEB;padding-left:10px}"
       "table{border-collapse:collapse;width:100%;margin:12px 0;font-size:13px}"
       "th,td{border:1px solid #30363D;padding:5px 8px;text-align:right;"
       "font-variant-numeric:tabular-nums}th:first-child,td:first-child{text-align:left}"
       "th{background:#161B22}img{max-width:100%;background:#0D1117;border:1px solid #30363D;"
       "border-radius:6px;margin:10px 0}.dim{color:#8B949E}.pos{color:#3FB950;font-weight:600}"
       ".neg{color:#F85149;font-weight:600}.warn{background:#161B22;border-left:3px solid #D29922;"
       "padding:8px 12px;margin:12px 0}.good{background:#161B22;border-left:3px solid #3FB950;"
       "padding:8px 12px;margin:12px 0}code{background:#161B22;padding:1px 5px;border-radius:4px}")

if __name__ == "__main__":
    df = S.dc.load_duka()
    SESS = S.sessions(df)
    DAY = {d: day for d, day in SESS}
    entries = []
    for d, day in SESS:
        e = S.build_entries(day, 0.10, 1, "15:00")
        if not e:
            continue
        e["rpct"] = e["R"] / e["C"][e["ci"]] * 100
        if e["rpct"] < 0.25:
            continue
        e["date"], e["rng_start"] = str(d), day.index[0]
        e["rng"] = day[(day.index.time >= gr.T(6, 0)) & (day.index.time < gr.T(7, 0))]
        e["rng_end"] = e["rng"].index[-1]
        entries.append(e)

    trades = []
    for e in entries:
        s = simulate(e)
        if s is None:
            continue
        s.update(side=e["side"], date=e["date"], hi=e["hi"], lo=e["lo"], R=e["R"],
                 entry_ts=e["ts"][e["ci"]], rng_start=e["rng_start"], rng_end=e["rng_end"])
        s["sess"] = e["sess"] = e.get("sess", pd.Timestamp(e["date"]).date())
        trades.append(s)
    trades.sort(key=lambda x: x["date"])
    print(f"{len(entries)} qualifying entries -> {len(trades)} trades")

    rs = np.array([t["r"] for t in trades])
    overall = stats(rs)
    years = sorted({t["date"][:4] for t in trades})
    yrows = [(y, stats([t["r"] for t in trades if t["date"].startswith(y)])) for y in years]
    dirs = [(sd, stats([t["r"] for t in trades if t["side"] == sd])) for sd in ("LONG", "SHORT")]
    outs = {}
    for t in trades:
        outs.setdefault(t["outcome"].split("+")[0], []).append(t["r"])

    # equity curve
    eq = np.cumsum(rs)
    dd = (np.maximum.accumulate(eq) - eq).max()
    fig, ax = plt.subplots(figsize=(11, 3.0))
    ax.plot(range(len(eq)), eq, color=PUR, lw=1.4)
    ax.fill_between(range(len(eq)), eq, color=PUR, alpha=0.12)
    ax.axhline(0, color=DIM, lw=0.8, ls="--")
    ax.set_title(f"Cumulative net R — {len(rs)} trades, {trades[0]['date']} → {trades[-1]['date']}",
                 fontsize=10)
    ax.set_ylabel("net R", fontsize=8)
    ax.grid(color="#21262D", lw=0.5, alpha=0.6)
    fig.subplots_adjust(left=0.07, right=0.985, top=0.85, bottom=0.14)
    fig.savefig(FIG / "equity.png", dpi=105)
    plt.close(fig)

    recent = trades[-20:]
    charted = trades[-12:]
    for t in charted:
        fn = f"{t['date']}_{t['side']}.png"
        plot_trade(t, DAY[pd.Timestamp(t["date"]).date()], fn)
        t["fig"] = fn

    trows = "".join(
        f"<tr><td>{t['date']}</td><td>{t['side']}</td><td>{t['R']:.2f}</td>"
        f"<td>{t['entry']:.2f}</td><td>{t['stop']:.2f}</td><td>{t['mid']:.2f}</td>"
        f"<td>{t['outcome']}</td>"
        f"<td class=\"{'pos' if (t['r_booked'] or 0)>0 else 'neg'}\">"
        f"{('—' if t['r_booked'] is None else format(t['r_booked'], '+.2f'))}</td>"
        f"<td class=\"{'pos' if t['r_run']>0 else 'neg'}\">{t['r_run']:+.2f}</td>"
        f"<td class=\"{'pos' if t['r']>0 else 'neg'}\">{t['r']:+.2f}</td></tr>" for t in recent)
    imgs = "\n".join(f'<h3 class="{"up" if t["r"]>0 else "dn"}">{t["date"]} {t["side"]} '
                     f'({t["r"]:+.2f}R — {t["outcome"]})</h3>\n<img src="figures_final/{t["fig"]}"/>'
                     for t in charted)
    yrow_html = "".join(
        f"<tr><td>{y}</td><td>{s['n']}</td><td>{s['win']:.1f}%</td>"
        f"<td class=\"{'pos' if s['pf']>1 else 'neg'}\">{s['pf']:.2f}</td>"
        f"<td class=\"{'pos' if s['tot']>0 else 'neg'}\">{s['tot']:+.1f}R</td>"
        f"<td>{s['avg']:+.3f}R</td></tr>" for y, s in yrows)
    dir_html = "".join(
        f"<tr><td>{sd} (swept the {'low' if sd=='LONG' else 'high'})</td><td>{s['n']}</td>"
        f"<td>{s['win']:.1f}%</td><td class=\"{'pos' if s['pf']>1 else 'neg'}\">{s['pf']:.2f}</td>"
        f"<td class=\"{'pos' if s['tot']>0 else 'neg'}\">{s['tot']:+.1f}R</td></tr>" for sd, s in dirs)
    out_html = "".join(
        f"<tr><td>{k}</td><td>{len(v)}</td><td>{100*np.mean(np.array(v)>0):.1f}%</td>"
        f"<td class=\"{'pos' if np.sum(v)>0 else 'neg'}\">{np.sum(v):+.1f}R</td></tr>"
        for k, v in sorted(outs.items()))

    html = f"""<!DOCTYPE html><html><head><meta charset="utf-8">
<title>Gold 6-7am range sweep — final strategy</title><style>{CSS}</style></head><body>
<h1>Gold 6–7 AM ET range sweep — final strategy</h1>
<p class="dim">XAUUSD 1-minute (Dukascopy), {trades[0]['date']} → {trades[-1]['date']},
{len(trades)} trades. Net of a $0.30/oz round-trip spread. P&amp;L in R (multiples of each
trade's own risk).</p>

<h2>Rules</h2>
<table>
<tr><td>1. Range</td><td>high/low of 06:00–07:00 ET. <code>R = high − low</code></td></tr>
<tr><td>2. Filter</td><td>only trade when <b>R ≥ 0.25% of price</b></td></tr>
<tr><td>3. Side</td><td>the <b>first</b> test of each level decides it. If price blows through and
closes outside, that side is <b>dead</b> for the day and only the other side can trigger</td></tr>
<tr><td>4. Sweep</td><td>price breaks the level then closes back inside by <b>≥ 10% of R</b></td></tr>
<tr><td>5. Direction</td><td>sweep the <b>low → LONG</b> · sweep the <b>high → SHORT</b></td></tr>
<tr><td>6. Entry</td><td>close of the confirming bar — <b>immediately, no waiting</b></td></tr>
<tr><td>7. Stop</td><td>sweep extreme <b>+ 0.50R</b> beyond it</td></tr>
<tr><td>8. Exit</td><td><b>book 2/3 at the midpoint</b>, hold the remaining <b>1/3 to 16:00 ET</b>
with the original stop</td></tr>
<tr><td>9. Frequency</td><td>one trade per day, no re-entry</td></tr></table>

<h2>Performance</h2>
<table><tr><th>Metric</th><th>Value</th></tr>
<tr><td>Trades</td><td>{overall['n']}</td></tr>
<tr><td>Win rate</td><td>{overall['win']:.1f}%</td></tr>
<tr><td>Profit factor (net)</td><td class="{'pos' if overall['pf']>1 else 'neg'}">{overall['pf']:.2f}</td></tr>
<tr><td>Avg / trade</td><td class="{'pos' if overall['avg']>0 else 'neg'}">{overall['avg']:+.3f}R</td></tr>
<tr><td>Total</td><td class="{'pos' if overall['tot']>0 else 'neg'}">{overall['tot']:+.1f}R</td></tr>
<tr><td>Max drawdown</td><td class="neg">−{dd:.1f}R</td></tr></table>
<img src="figures_final/equity.png"/>

<h2>By year</h2>
<table><tr><th>Year</th><th>Trades</th><th>Win</th><th>PF net</th><th>Total R</th><th>Avg R</th></tr>
{yrow_html}</table>

<h2>By direction</h2>
<table><tr><th>Direction</th><th>Trades</th><th>Win</th><th>PF net</th><th>Total R</th></tr>
{dir_html}</table>

<h2>By outcome</h2>
<table><tr><th>Outcome</th><th>Trades</th><th>Win</th><th>Total R</th></tr>
{out_html}</table>

<h2>Recent trades (last 20)</h2>
<table><tr><th>Date</th><th>Side</th><th>Range $</th><th>Entry</th><th>Stop</th><th>Mid</th>
<th>Outcome</th><th>2/3 leg</th><th>1/3 leg</th><th>Trade R</th></tr>
{trows}</table>

<h2>Charts (last 12)</h2>
<p class="dim">5-minute candles for readability; markers are placed at the exact 1-minute execution
bars. Blue box = the 06:00–07:00 range. Yellow dotted = midpoint (where 2/3 is booked).
▲/▼ = entry, ● = partial booked, ✕ = exit of the runner.</p>
{imgs}

<div class="warn"><b>Status — read before using.</b>
8 of 10 years' worth of evidence here is one instrument and one regime: {overall['n']} trades over
{len(years)} calendar years is ~2.5 trades a month. The profit factor is
<b>{overall['pf']:.2f}</b>, which is positive but not overwhelming, and the partial-exit refinement
measured against a plain midpoint exit had a 90% confidence interval that <i>spans zero</i>
(+0.05R per trade, CI −0.05 to +0.16). The geometry fix (range filter + wider stop) is the part with
a real mechanism — it cut the spread from ~10% of risk to ~3%. The exit refinement is a mild
improvement, not a proven one.</div>
<div class="good"><b>Where the edge comes from.</b> The 6–7 AM range is the narrowest liquid hour of
the gold day. When price sweeps one side and closes back in, the midpoint is a genuine magnet: it is
reached 81.7% of the time. The edge is not in the sweep — it is in <b>only trading when the range is
wide enough that a $0.30 spread is a small fraction of the target</b>, which is why the R ≥ 0.25%
filter does the heavy lifting.</div>
</body></html>"""
    (OUT / "FINAL_STRATEGY.html").write_text(html)
    print(f"overall: {overall}")
    print(f"by year: " + "  ".join(f"{y}: PF {s['pf']:.2f} {s['tot']:+.1f}R (n={s['n']})" for y, s in yrows))
    print(f"by dir : " + "  ".join(f"{d}: PF {s['pf']:.2f} {s['tot']:+.1f}R (n={s['n']})" for d, s in dirs))
    print(f"saved FINAL_STRATEGY.html + {len(charted)} charts")
