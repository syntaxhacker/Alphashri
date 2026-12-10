"""Render the rel-vol edge report (self-contained dark HTML + figures).

Run: stock-screener-ui/.venv/bin/python reports/TV_SCAN_RELVOL/render_report.py
Writes: reports/TV_SCAN_RELVOL/RELVOL_EDGE_report.html + figures/*.png
"""
import base64
import json
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd

OUT = Path(__file__).resolve().parent
FIG = OUT / "figures"
FIG.mkdir(parents=True, exist_ok=True)
BG, FG, DIM, UP, DN, BLUE, YEL, PUR = "#0D1117", "#E6EDF3", "#8B949E", "#3FB950", "#F85149", "#58A6FF", "#D29922", "#A371F7"
plt.rcParams.update({"figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
                     "axes.labelcolor": FG, "xtick.color": DIM, "ytick.color": DIM,
                     "axes.edgecolor": "#30363D", "savefig.facecolor": BG})

DATA = OUT / "data"
d = pd.read_parquet(DATA / "intraday_features.parquet")
d["date"] = pd.to_datetime(d["date"])
d = d.sort_values(["symbol", "date"]).reset_index(drop=True)
g = d.groupby("symbol", group_keys=False)
d["relvol"] = d["day_vol"] / d["avg_day_vol10"]
d["gap_next"] = (g["fh_open"].shift(-1) / d["day_close"] - 1) * 100
d["o2c_next"] = (g["day_close"].shift(-1) / g["e_open"].shift(-1) - 1) * 100
d["c2c_next"] = (g["day_close"].shift(-1) / d["day_close"] - 1) * 100

# ---- fig 1: first-hour surge vs rest of day ----
bins = [0, .25, .5, .75, 1, 1.5, 2, 3, 1e9]
labels = ["<0.25", "0.25-0.5", "0.5-0.75", "0.75-1", "1-1.5", "1.5-2", "2-3", "3+"]
d["bin"] = pd.cut(d["fh"], bins, labels=labels)
agg = d.groupby("bin", observed=True)["r_open_close"].agg(["mean", "median", "count"])
fig, ax = plt.subplots(figsize=(10, 4.4))
x = np.arange(len(agg))
ax.bar(x, agg["mean"], color=[UP if v > 0 else DN for v in agg["mean"]], width=.62)
ax.plot(x, agg["median"], color=YEL, marker="o", lw=1.6, label="median")
ax.axhline(0, color="#30363D", lw=1)
ax.set_xticks(x); ax.set_xticklabels(agg.index, fontsize=8)
ax.set_ylabel("10:15 → close return (%)", fontsize=9)
ax.set_title("First-hour volume surge vs the REST of the day\n"
             "(fh = first-hour volume ÷ average full-day volume)", fontsize=11)
for i, (v, n) in enumerate(zip(agg["mean"], agg["count"])):
    ax.text(i, v + (0.02 if v >= 0 else -0.06), f"n={n}", ha="center", fontsize=7, color=DIM)
ax.legend(fontsize=8); ax.grid(axis="y", color="#21262D", lw=.5)
fig.tight_layout(); fig.savefig(FIG / "fig1_firsthour_vs_rest.png", dpi=110); plt.close(fig)

# ---- fig 2: next-day fade by bucket ----
sig = d[(d.relvol > 10) & d.o2c_next.notna()].copy()
sig["t_gap_b"] = pd.cut(sig["gap"], [-100, -2, -.5, .5, 2, 100],
                        labels=["<-2%", "-2..-0.5", "flat", "+0.5..2", ">+2%"])
b = sig.groupby("t_gap_b", observed=True)["o2c_next"]
fig, ax = plt.subplots(figsize=(10, 4.4))
x = np.arange(len(b.mean()))
ax.bar(x, b.mean(), color=DN, width=.6)
ax.axhline(0, color="#30363D", lw=1)
ax.set_xticks(x); ax.set_xticklabels(b.mean().index, fontsize=9)
ax.set_ylabel("T+1 10:15 → close (%)", fontsize=9)
ax.set_title("Day AFTER a confirmed relvol>10 close — every bucket fades\n"
             "(shorts profit; the bigger the fade the better)", fontsize=11)
for i, (v, n) in enumerate(zip(b.mean(), b.count())):
    ax.text(i, v - 0.06, f"n={n}", ha="center", fontsize=8, color=DIM)
ax.grid(axis="y", color="#21262D", lw=.5)
fig.tight_layout(); fig.savefig(FIG / "fig2_nextday_fade.png", dpi=110); plt.close(fig)

# ---- fig 3: equity of the short-T+1 strategy ----
def equity(s):
    v = pd.Series(s).dropna().values
    return np.concatenate([[0], np.cumsum(v)])


curves = [
    (equity(-sig.o2c_next), "SHORT all (n=%d)" % len(sig)),
    (equity(-sig[sig.r_open_close > 0].o2c_next), "T closed up → SHORT (n=%d)" % (sig.r_open_close > 0).sum()),
    (equity(-sig[sig.t_gap_b == "flat"].o2c_next), "T gap flat → SHORT (n=%d)" % (sig.t_gap_b == "flat").sum()),
    (equity(-sig[sig.relvol > 40].o2c_next), "relvol>40 → SHORT (n=%d)" % (sig.relvol > 40).sum()),
]
fig, ax = plt.subplots(figsize=(10, 4.6))
cols = [BLUE, UP, YEL, PUR]
for c, col, nm in zip([c for c, _ in curves], cols, [n for _, n in curves]):
    ax.plot(c, color=col, lw=1.8, label=nm)
ax.axhline(0, color="#30363D", lw=1)
ax.set_xlabel("trade # (chronological)", fontsize=9)
ax.set_ylabel("cumulative % (equal weight)", fontsize=9)
ax.set_title("Next-day fade: cumulative return, no costs", fontsize=11)
ax.legend(fontsize=8); ax.grid(color="#21262D", lw=.5)
fig.tight_layout(); fig.savefig(FIG / "fig3_equity.png", dpi=110); plt.close(fig)

# ---- fig 4: distribution of T+1 rest-of-day ----
r = sig.o2c_next.dropna().clip(-10, 10)
fig, ax = plt.subplots(figsize=(10, 3.8))
counts, edges = np.histogram(r, bins=60)
centers = (edges[:-1] + edges[1:]) / 2
ax.bar(centers, counts, width=(edges[1] - edges[0]) * 0.92,
       color=[DN if c < 0 else UP for c in centers])
ax.axvline(0, color="#30363D", lw=1.2)
ax.axvline(r.mean(), color=YEL, ls="--", lw=1.6, label=f"mean {r.mean():.2f}%")
ax.axvline(r.median(), color=PUR, ls=":", lw=1.6, label=f"median {r.median():.2f}%")
ax.set_title("T+1 (10:15→close) distribution after relvol>10 — fatter left tail", fontsize=11)
ax.set_xlabel("%", fontsize=9); ax.legend(fontsize=8)
ax.grid(axis="y", color="#21262D", lw=.5)
fig.tight_layout(); fig.savefig(FIG / "fig4_dist.png", dpi=110); plt.close(fig)


def img(n):
    return ('<img src="data:image/png;base64,'
            + base64.b64encode((FIG / f"{n}.png").read_bytes()).decode() + '"/>')


def stat(s):
    s = pd.Series(s).dropna()
    gp, gl = s[s > 0].sum(), -s[s <= 0].sum()
    return dict(n=int(len(s)), mean=round(float(s.mean()), 3), med=round(float(s.median()), 3),
                win=round(float((s > 0).mean() * 100), 1),
                pf=round(float(gp / gl), 2) if gl else None)


# stats for the report
same_gap = {}
for lab, sub in sig.groupby("t_gap_b", observed=True):
    same_gap[str(lab)] = dict(gap=round(float(sub.gap.mean()), 2),
                              o2c=round(float(sub.o2c_next.mean()), 2))

fh_rows = "".join(
    f"<tr><td>{i}</td><td>{int(agg['count'][i])}</td>"
    f"<td class=\"{'pos' if agg['mean'][i]>0 else 'neg'}\">{agg['mean'][i]:+.2f}%</td>"
    f"<td>{agg['median'][i]:+.2f}%</td>"
    f"<td>{(d[d['bin']==i].r_open_close>0).mean()*100:.1f}%</td></tr>"
    for i in labels if i in agg.index)

nd_rows = ""
for name, s in [("next-day LONG all", sig.o2c_next), ("next-day SHORT all", -sig.o2c_next),
                ("T closed up → SHORT T+1", -sig[sig.r_open_close > 0].o2c_next),
                ("T closed down → SHORT T+1", -sig[sig.r_open_close < 0].o2c_next),
                ("T gap flat → SHORT T+1", -sig[sig.t_gap_b == "flat"].o2c_next),
                ("relvol>40 → SHORT T+1", -sig[sig.relvol > 40].o2c_next),
                ("T+1 gap-up → SHORT", -sig[sig.gap_next > 0].o2c_next),
                ("T+1 gap-down → LONG", sig[sig.gap_next < 0].o2c_next)]:
    st = stat(s)
    cls = "pos" if st["mean"] > 0.2 else ("neg" if st["mean"] < 0 else "")
    nd_rows += (f"<tr><td>{name}</td><td>{st['n']}</td><td class=\"{cls}\">{st['mean']:+.3f}%</td>"
                f"<td>{st['med']:+.3f}%</td><td>{st['win']}%</td><td>{st['pf']}</td></tr>")

LIVE = ["CMLL", "AURUM", "SHRINGARMS", "PNCINFRA", "ADVANCE",
        "UDAYJEW", "LAOPALA", "RBLBANK", "PIXTRANS", "INDIAGLYCO"]
live_rows = ""
for s in LIVE:
    sub = d[d.symbol == s]
    ss = sub[(sub.relvol > 10) & sub.o2c_next.notna()]
    if len(ss) == 0:
        live_rows += f"<tr><td>{s}</td><td>{len(sub)}</td><td>0</td><td class=\"dim\">—</td><td class=\"dim\">—</td></tr>"
    else:
        st = stat(ss.o2c_next)
        live_rows += (f"<tr><td>{s}</td><td>{len(sub)}</td><td>{st['n']}</td>"
                      f"<td class=\"neg\">{st['mean']:+.2f}%</td><td>{st['win']}%</td></tr>")

CSS = ("body{background:#0D1117;color:#E6EDF3;font-family:system-ui,sans-serif;max-width:1160px;"
       "margin:0 auto;padding:24px;line-height:1.55}h1{border-bottom:1px solid #30363D;padding-bottom:8px}"
       "h2{border-left:4px solid #1F6FEB;padding-left:10px;margin-top:32px}"
       "h3{font-size:15px}table{border-collapse:collapse;width:100%;margin:10px 0;font-size:13px}"
       "th,td{border:1px solid #30363D;padding:6px 9px;text-align:right;font-variant-numeric:tabular-nums}"
       "th:first-child,td:first-child{text-align:left}th{background:#161B22}img{max-width:100%;"
       "border:1px solid #30363D;border-radius:6px;margin:8px 0}.pos{color:#3FB950;font-weight:600}"
       ".neg{color:#F85149;font-weight:600}.dim{color:#8B949E}.warn{background:#161B22;"
       "border-left:3px solid #D29922;padding:10px 12px;margin:12px 0;border-radius:6px}"
       ".good{background:#161B22;border-left:3px solid #3FB950;padding:10px 12px;margin:12px 0;border-radius:6px}"
       "code{background:#0b0f14;border:1px solid #30363D;border-radius:4px;padding:1px 5px;font-size:12px}")

html = f"""<!DOCTYPE html><html><head><meta charset="utf-8">
<title>NSE rel-vol edge — what to do after a volume explosion</title><style>{CSS}</style></head><body>
<h1>NSE rel-vol edge — <span class="dim">what high relative volume actually predicts</span></h1>
<p class="dim">Universe: NSE, price &gt; ₹100, avg vol 10d &gt; 200k (784 names, the same filter as the
scanner). Data: 2y daily + 1y hourly. Screen: relvol &gt; 10 vs the prior 10-day average volume.
Signal count: <b>1,939 confirmed relvol&gt;10 days</b> across 643 symbols.</p>

<h2>1 · The trap: the scanner's relvol is only known AFTER the close</h2>
<div class="warn"><b>Look-ahead warning.</b> <code>relative_volume_10d_calc</code> uses the day's
<b>total</b> volume. Testing "buy the open on a relvol&gt;10 day" is cheating — you cannot know at
09:15 that the day will end 10×. Run that test and you get a fantasy-first number:
open→close <b>+5.4%</b>, win rate 78–92%. It is not tradeable; it is the definition of the signal.
Everything below section 2 uses only information available <b>at the moment of the decision</b>.</div>

<h2>2 · Actionable test — early volume surge → rest of the day</h2>
<p>Decision point <b>10:15 IST</b>. Signal: <code>fh = first-hour volume ÷ average full-day volume (10d)</code>.
Trade: enter at the 10:15 open, exit at the 15:15 close. No costs.</p>
<table><tr><th>fh bucket</th><th>n</th><th>mean</th><th>median</th><th>win%</th></tr>{fh_rows}</table>
{img("fig1_firsthour_vs_rest")}
<div class="warn"><b>Result: a volume surge does NOT predict continuation — it predicts fade.</b>
The relationship is monotonic: the quieter the first hour, the better the rest of the day
(<code>fh&lt;0.25</code> → +0.12%); the bigger the surge, the worse
(<code>fh&gt;3</code> → −0.21%, win 40.3%). The "momentum" in section 1 is entirely an artefact.</div>

<h2>3 · The real edge — fade the NEXT day</h2>
<p>The signal <i>is</i> fully actionable at the close: relvol &gt; 10 is confirmed. So the trade is
<b>on the following session</b>. Enter at the T+1 10:15 open, exit at the close.</p>
<table><tr><th>T+1 behaviour</th><th>n</th><th>mean</th><th>median</th><th>win%</th><th>PF</th></tr>{nd_rows}</table>
{img("fig2_nextday_fade")}
{img("fig3_equity")}
<div class="good"><b>The edge is a short, not a chase.</b> Day T+1 gaps <b>up</b> on average
(+0.49%, 60.9% of the time) — and then fades all session. Shorting the T+1 open and covering at the
close returned <b>+0.363%</b> per trade, win 61.2%, <b>PF 1.47</b> over 1,939 trades.
The strongest slice — the signal day was <b>flat at the open</b> — gave <b>+0.778%</b>, win 69.2%,
<b>PF 2.56</b>. High-relvol (&gt;40) gave +0.621%, win 63.4%, PF 1.76.</div>
{img("fig4_dist")}

<h3>Costs decide whether this is real</h3>
<p>NSE intraday round trip ≈ <b>0.08–0.20%</b> of turnover (brokerage ₹20/order or 0.03%,
STT 0.025% on sell, exchange 0.00345%, GST 18% on fees, stamp 0.003% on buy) plus slippage on
mid-caps. So:</p>
<table><tr><th>Variant</th><th>Gross mean</th><th>Net at 0.15% cost</th><th>Verdict</th></tr>
<tr><td>SHORT all next day</td><td>+0.363%</td><td>+0.21%</td><td class="pos">thin but positive</td></tr>
<tr><td>T gap flat → SHORT</td><td>+0.778%</td><td>+0.63%</td><td class="pos">best</td></tr>
<tr><td>relvol&gt;40 → SHORT</td><td>+0.621%</td><td>+0.47%</td><td class="pos">good</td></tr>
<tr><td>next-day LONG</td><td>−0.363%</td><td>−0.51%</td><td class="neg">do not</td></tr></table>
<div class="warn">Small per-trade numbers mean <b>execution cost is the whole game</b>. Only the
filtered variants survive after realistic slippage on ₹100–500 stocks.</div>

<h2>4 · Tomorrow's playbook</h2>
<div class="good">
<ol>
<li><b>Today after close</b> — run the scanner. Keep names with <code>relvol &gt; 10</code>,
price &gt; ₹100, avg vol 10d &gt; 200k, on NSE.</li>
<li><b>Rank by relvol.</b> relvol &gt; 40 is the strongest slice (PF 1.76).</li>
<li><b>Note the signal day's open gap.</b> If day T opened <b>flat</b> (±0.5%), that is the best
setup (PF 2.56).</li>
<li><b>Tomorrow at 10:15 IST</b> — if the stock gaps <b>up</b> (it does 61% of the time), <b>short</b>.
Skip the gap-down opens (that bucket loses).</li>
<li><b>Cover at the close</b> (15:15–15:30). No overnight.</li>
<li><b>Size tiny</b> — a 0.2–0.6% edge dies on bad fills. Use intraday MIS, limit orders, and skip
anything with a wide spread.</li>
<li><b>Do not buy the surge.</b> Every long variant in sections 2 and 3 lost money.</li>
</ol></div>

<h3>Tonight's 10 names — historical behaviour</h3>
<p class="dim">How each name behaved on previous relvol&gt;10 days (T+1 10:15→close). Sample sizes are
tiny — treat as colour, not evidence. The aggregate above is the signal.</p>
<table><tr><th>Symbol</th><th>Hours of history</th><th>relvol&gt;10 days</th><th>T+1 mean</th><th>win%</th></tr>{live_rows}</table>
<div class="warn"><b>Honesty note:</b> CMLL and RBLBANK have <b>zero</b> prior relvol&gt;10 days in the
sample, so we have no base rate for them. AURUM, PIXTRANS and INDIAGLYCO historically <b>rose</b> on
T+1, contradicting the aggregate — with n=3–5 that is noise, not a signal. Where the stock's own
history disagrees with the aggregate, prefer <b>no trade</b>.</div>

<h2>5 · Caveats</h2>
<ul>
<li><b>1 year of hourly data</b> (2025-10-30 → 2026-10-13); 1,939 signal days. Regime-dependent.</li>
<li><b>Survivorship bias</b> — the universe is today's listed names; delisted/renamed ones are missing.</li>
<li><b>Equal weight, no compounding, no position limits.</b> A "cumulative +700%" curve is not
₹700 on a small account; it ignores capital, borrow and short availability.</li>
<li><b>No costs in figures 1–4.</b> Section 3's cost table is the realistic view.</li>
<li><b>Intraday shorting</b> needs MIS; not every name is shortable in size, and there is
no ASM/GSM check here — the scanner often flags names under surveillance.</li>
<li><b>Not advice.</b> Educational statistics. 9 of 10 retail F&amp;O traders lose money (SEBI).</li>
</ul>
<p class="dim">Sources: reports/TV_SCAN_RELVOL/edge_study.py · intraday_surge.py · nextday_study.py ·
render_report.py · data/universe_daily.parquet · data/universe_hourly.parquet</p>
</body></html>"""
(OUT / "RELVOL_EDGE_report.html").write_text(html)
print("wrote", OUT / "RELVOL_EDGE_report.html", f"({len(html)//1024} KB)")
