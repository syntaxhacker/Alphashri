"""Render NIFTY_TIMING HTML (self-contained) + MD from builder outputs."""
import base64
import json
from pathlib import Path

OUT = Path(__file__).resolve().parent
FIG = OUT / "figures"

CSS = ("body{background:#0D1117;color:#E6EDF3;font-family:system-ui,sans-serif;"
       "max-width:1100px;margin:0 auto;padding:24px;line-height:1.55}"
       "h1,h2{border-bottom:1px solid #30363D;padding-bottom:6px}"
       "table{border-collapse:collapse;width:100%;margin:12px 0;font-size:13px}"
       "th,td{border:1px solid #30363D;padding:5px 8px;text-align:right;font-variant-numeric:tabular-nums}"
       "th:first-child,td:first-child{text-align:left}"
       "th{background:#161B22}img{max-width:100%;background:#0D1117;border:1px solid #30363D;border-radius:6px}"
       ".up{color:#3FB950}.dn{color:#F85149}.dim{color:#8B949E}"
       ".spos{color:#58A6FF}.sneg{color:#D29922}"
       "details{margin:10px 0}summary{cursor:pointer;font-weight:600}"
       ".warn{background:#161B22;border-left:3px solid #D29922;padding:8px 12px;margin:12px 0}"
       ".gloss{background:#161B22;border:1px solid #30363D;border-radius:6px;padding:8px 12px;margin:12px 0}"
       ".gloss dt{font-weight:700;margin-top:6px}.gloss dd{margin:2px 0 6px 0;color:#E6EDF3}"
       ".gloss dd .dim{color:#8B949E}")

GLOSSARY = """
<h2>0a. Plain-English glossary — what the words mean</h2>
<p class="dim">Read this first. Every jargon word in the report is explained below in one line.</p>
<dl class="gloss">
<dt>Candle (Open / High / Low / Close)</dt>
<dd>One 5-minute slice. <span class="dim">Open = price at start, Close = price at end, High/Low = extremes. Green candle = closed higher than it opened; red = closed lower.</span></dd>
<dt>Range %</dt>
<dd>How big the whole day was: (day-high − day-low) ÷ open × 100. <span class="dim">1% on Nifty ≈ 225 points.</span></dd>
<dt>Drift %</dt>
<dd>Where the day ended vs where it started: (close − open) ÷ open × 100. <span class="dim">Small drift + big range = choppy day; big drift = trending day.</span></dd>
<dt>ORB = Opening-Range Breakout (09:15–09:45)</dt>
<dd>Take the highest and lowest price of the first 30 minutes — that box is the "opening range".
A trade fires on the <b>first</b> 5-min close outside the box (with a 0.1% buffer so tiny pokes don't count).
<span class="dim">▲ long = broke above the box (betting up); ▼ short = broke below (betting down). Held till 15:20 in this study.</span></dd>
<dt>LONG / SHORT</dt>
<dd>LONG = you profit if price goes up. SHORT = you profit if price goes down.</dd>
<dt>VWAP (average price line)</dt>
<dd>The blue line on each day chart: the running average price since 09:15.
<span class="dim">Nifty index bars carry no volume, so this is a plain average of (high+low+close)÷3 — not volume-weighted. Price above VWAP = buyers in charge so far; below = sellers in charge.</span></dd>
<dt>vwap_at_entry / vs_vwap_pct (new columns in the ORB table)</dt>
<dd>Where the average-price line was at the exact minute your ORB trade fired, and how far your entry was from it.
<span class="dim">Example: entry 23,297 with vs_vwap +0.16% means you bought 0.16% above the average — slightly chasing.</span></dd>
<dt>RSI(14) — strength meter 0–100</dt>
<dd>Above 55 = strong momentum; below 45 = weak; 45–55 = no-man's land.
<span class="dim">rsi14_5m_at_entry is the meter reading on 5-min bars at your entry minute (warmed up from August data, so no cold-start gaps).</span></dd>
<dt>ADX + DI spread (trend meter)</dt>
<dd>ADX above 25 with the two direction lines 10+ points apart = the market is actually trending, not just wiggling.
<span class="dim">Used only for the 10:00 "is there a trend?" check.</span></dd>
<dt>ATR (typical wiggle size)</dt>
<dd>Average bar size as % of price (≈0.19% here). <span class="dim">We quote wins/losses in ATR units so a 0.5% move on a calm day counts more than on a wild day.</span></dd>
<dt>MFE (best it got) / MAE (worst it got)</dt>
<dd>MFE = how far the trade went in your favour at its best. MAE = how far it went against you at its worst — your pain.
<span class="dim">Above the diagonal on the MFE-vs-MAE chart = winners had more room than pain.</span></dd>
<dt>Expectancy / gross %</dt>
<dd>Average profit per trade idea before costs, measured as 0.5 × (up-wiggles − down-wiggles) from entry to close.
<span class="dim">Tiny numbers like +0.01% mean "no real edge" — costs would eat it.</span></dd>
<dt>Theta (time decay)</dt>
<dd>Options melt a little every minute you hold them. <span class="dim">Here it is second-order: bad entries hurt far more than decay.</span></dd>
<dt>Hit rate / P+ and Wilson [lo, hi]</dt>
<dd>"7/8 = 0.875 [0.53, 0.98]" means: won 7 of 8, and the honest 95% range for the true win rate is 53%–98%.
<span class="dim">With only 20 days every range is wide — that is the report telling you not to over-trust it.</span></dd>
<dt>Big-move day (range ≥ 1%) / Trend day</dt>
<dd>Big-move = the day's range was at least 1% — only 7 of 20 days. Trend day = close-to-open covered 60%+ of the range (10/20).</dd>
<dt>Top-25% / Bottom-25% close</dt>
<dd>Closed in the top quarter of the day's range (strong finish) or bottom quarter (weak finish).</dd>
<dt>Gap %</dt>
<dd>Today's 09:15 open vs yesterday's 15:30 close. <span class="dim">Beyond ±0.3% is the report's "big-day" filter.</span></dd>
<dt>entry_reason (ORB table)</dt>
<dd>One-line plain-English trigger note per trade: which OR level broke and by how much, where entry sat vs VWAP, the RSI zone, overnight gap and VIX.
<span class="dim">Everything in it was known at the entry minute — no lookahead.</span></dd>
<dt>Chart colors</dt>
<dd><b>Green/red = candles only.</b> All statistics use <span class="spos"><b>blue = good/positive</b></span> and
<span class="sneg"><b>amber = bad/negative</b></span>, gray = neutral — so you never mistake a stat bar for a price candle.
On day charts the opening-range box is amber and markers are blue ▲ / amber ▼ (entry) with a white edge,
plus a ◆ in the same color for the 15:20 exit.</dd>
</dl>
"""


def img(name, alt=""):
    p = FIG / f"{name}.png"
    b64 = base64.b64encode(p.read_bytes()).decode()
    return f'<img src="data:image/png;base64,{b64}" alt="{alt}" loading="lazy"/>'


def df_table(path, cols=None, fmt=None):
    import pandas as pd
    df = pd.read_csv(path)
    if cols:
        df = df[cols]
    h = ["<table><tr>" + "".join(f"<th>{c}</th>" for c in df.columns) + "</tr>"]
    for _, r in df.iterrows():
        tds = []
        for c in df.columns:
            v = r[c]
            if fmt and c in fmt:
                v = fmt[c](v)
            tds.append(f"<td>{v}</td>")
        h.append("<tr>" + "".join(tds) + "</tr>")
    h.append("</table>")
    return "\n".join(h)


stats = json.load(open(OUT / "master_stats.json"))
uni = stats["universe"]

live_path = OUT / "live_2026-10-13.json"
live_html = ""
live_md = []
if live_path.exists():
    lv = json.load(open(live_path))
    snaps = "".join(
        f"<tr><td>{s['t']}</td><td>{s['px']:.0f}</td><td>{s['vs_vwap_pct']:+.2f}%</td><td>{s['rsi']:.1f}</td></tr>"
        for s in lv["snapshots"])
    whys = "".join(f"<li>{w}</li>" for w in lv["why_calls_exploded"])
    live_html = f"""
<h2>8. Live note — {lv['date']} (session in progress, NOT in the 20-day stats)</h2>
<div class="warn"><b>Why calls exploded today:</b> flat gap (+0.00%) after Monday's -0.70% close, then a
+1.41% drift to {lv['close_1500']:.0f} ({lv['as_of']}) with a 1.90% range — a <b>big-move trend-up day</b>,
the mirror image of the drift-down regime in §1–§7. The 20-session stats above are untouched; this note
reads today through the same framework (OR / VWAP / RSI).</div>
<table><tr><th>Open</th><th>High</th><th>Low</th><th>Last</th><th>Range</th><th>Drift</th><th>Gap</th><th>Afternoon 12→15</th></tr>
<tr><td>{lv['open']:.0f}</td><td>{lv['high']:.0f}</td><td>{lv['low']:.0f}</td><td>{lv['close_1500']:.0f}</td>
<td>{lv['range_pct']:.2f}%</td><td>{lv['drift_pct']:+.2f}%</td><td>{lv['gap_pct']:+.2f}%</td><td>{lv['afternoon_leg_12_to_15_pct']:+.2f}%</td></tr></table>
<p><b>ORB:</b> the opening box was 1.26% wide (09:15 bar spiked to {lv['low']:.0f} then ripped), so
ORB-{lv['orb']['side']} only fired at <b>{lv['orb']['time']}</b> above OR-high {lv['orb']['level']:.0f}
({lv['orb']['buffer_pct']:+.2f}% buffer met) — a textbook late entry per the playbook.</p>
<table><tr><th>Time</th><th>Price</th><th>vs VWAP</th><th>RSI(14,5m)</th></tr>{snaps}</table>
<p class="dim">Morning rip overheated RSI to ~81 by 10:00; midday chop sat on VWAP and cooled it to ~56;
fresh afternoon money broke the wide OR at 14:15 (RSI back to ~77). Most call gains came off the 12:00 base, not the breakout.</p>
<p><b>Drivers (news, 13 Oct):</b></p>
<ul>{whys}</ul>
<p>{lv['verdict']}</p>
<p class="dim">{lv['regime_flip']}</p>
"""
    live_md = [f"## Live note — {lv['date']} (in progress, excluded from 20-day stats)", "",
               f"Flat gap {lv['gap_pct']:+.2f}%, range {lv['range_pct']:.2f}%, drift {lv['drift_pct']:+.2f}% to {lv['close_1500']:.0f} ({lv['as_of']}).",
               f"ORB-{lv['orb']['side']} {lv['orb']['time']} above {lv['orb']['level']:.0f} ({lv['orb']['buffer_pct']:+.2f}%).",
               "Why calls exploded:"]
    live_md += [f"- {w}" for w in lv["why_calls_exploded"]]
    live_md += ["", lv["verdict"]]

day_sections = []
for d in uni:
    day_sections.append(
        f"<details><summary>{d} — click for 5m candles, OR band, VWAP, entry ▲/▼ + exit ◆ markers</summary>"
        f"{img(f'day_{d}', d)}</details>")

html = f"""<!DOCTYPE html><html><head><meta charset="utf-8">
<title>NIFTY options-buying timing EDA — 20 sessions</title><style>{CSS}</style></head><body>
<h1>NIFTY options-buying timing EDA</h1>
<p class="dim">20 complete sessions {uni[0]} → {uni[-1]} · 5-min bars (yfinance ^NSEI, IST) ·
master-recomputed from primary bars · agents' JSONs used as cross-checks only.</p>

<h2>0. TL;DR for the options buyer</h2>
<ul>
<li><b>No 30-min window has a real long-ATM edge.</b> All window expectancies sit within ±0.14% of zero;
all P(profit) Wilson intervals straddle 0.50. The opening 30 min is the <span class="dn">worst expectancy</span>
(largest adverse excursions). Least-bad entries: <b>13:45–15:15</b> (smallest theta bill, calmest adverse).</li>
<li><b>Edge concentrates on 7/20 big-move days (range ≥1%).</b> The other 13/20 grind premium whatever you do.
Filter: overnight gap beyond ±0.3% (6/10 → big day), then 10:30 VWAP side + RSI zone.</li>
<li><b>Best trigger: ORB-SHORT first-touch 7/8 (87.5%, Wilson [0.53,0.98], +2.18 ATR expectancy).</b>
ORB-LONG only 3/9 — this sample is a drift-down regime (23.4k→22.4k); fade longs, respect shorts.</li>
<li><b>Numbers to watch:</b> 10:00 ADX&gt;25 + DI spread&gt;10 (67% big-leg, weak alone);
10:30 price vs VWAP + RSI&gt;55/&lt;45 (100%/83% quartile-close reads, tiny n);
gap ±0.3% gate; ATR% median 0.187 (bands 0.167/0.211 — did NOT separate big days).</li>
<li><b>Theta reality:</b> at realistic weekly ATM premium (~0.5% of spot) theta is negligible vs
excursion edge; the sample's problem is adverse excursion, not decay. Size for MAE ≈1.3×MFE.</li>
</ul>

{GLOSSARY}

<h2>1. Universe &amp; verification</h2>
<p>Canonical: last 20 <b>complete</b> sessions {uni[0]}→{uni[-1]} (09-21 excluded: only 73 bars;
09-14 missing in feed; 10-02 Gandhi Jayanti). Volume is zero throughout (^NSEI index) so VWAP is
equal-weighted typical-price mean. Master recomputation vs agents:</p>
<table><tr><th>Stat</th><th>Master</th><th>Agents</th><th>Verdict</th></tr>
<tr><td>Trend days (|drift|&gt;0.6×range)</td><td>10/20</td><td>10/20</td><td class="up">match</td></tr>
<tr><td>Big-move days (range≥1%)</td><td>7/20</td><td>7/20</td><td class="up">match</td></tr>
<tr><td>ORB-short first-touch</td><td>7/8 [0.53,0.98]</td><td>7/8</td><td class="up">match (entry semantics clarified)</td></tr>
<tr><td>ORB-long first-touch</td><td>3/9</td><td>3/10</td><td>one-session window difference (09-21 cut)</td></tr>
<tr><td>Best window gross</td><td>≈+0.01%</td><td>+0.004%</td><td>same conclusion: no edge</td></tr>
<tr><td>VWAP+RSI combos</td><td>3/3 up, 5/6 down</td><td>3/3 up, 6/8 down</td><td>one-session window difference</td></tr>
</table>
<div class="warn"><b>Honesty box:</b> n=20 makes every interval ~40–60pp wide. Nothing here is a validated
edge — it is a regime description of a 5-week drift-down tape. Re-run after a regime flip before sizing up.</div>

<h2>2. Sessions (range distribution)</h2>
{img("ranges")}
{df_table(OUT / "sessions_20.csv", ["date", "open", "high", "low", "close", "range_pct", "drift_pct"])}

<h2>3. Entry-window expectancy (delta-0.5 proxy, hold to close)</h2>
{img("windows")}
{df_table(OUT / "window_stats.csv")}

<h2>4. ORB first-touch trades (buffer 0.1%, hold 15:20, no costs)</h2>
<p>Each row is the <b>first</b> break of the 09:15–09:45 box that day.
<span class="spos"><b>Blue ▲ = long</b></span> (broke above), <span class="sneg"><b>amber ▼ = short</b></span> (broke below) —
same blue/amber as the stats, never candle green/red.
<b>entry_time</b> is the 5-min bar that closed outside the box;
<b>vwap_at_entry</b> = average-price line at that minute, <b>vs_vwap_pct</b> = how far above (+) or below (−) the average you entered;
<b>rsi14_5m_at_entry</b> = strength meter (over 55 = hot, under 45 = weak). MFE = best it got, MAE = worst pain.
<b>entry_reason</b> = one-line plain-English why this trade fired (OR break + buffer, distance vs VWAP, RSI zone, overnight gap, VIX) — everything known at the entry minute, no lookahead.</p>
{img("orb")}
{df_table(OUT / "orb_trades.csv")}

<h2>5. Indicator triggers (Wilson 95%)</h2>
{img("triggers")}
{df_table(OUT / "indicator_triggers.csv")}

<h2>6. Per-day debug charts (20) — OR band, VWAP, entry ▲/▼ + exit ◆</h2>
<p class="dim">Amber box = opening range (09:15–09:45). Blue line = average price (VWAP).
Blue ▲ / amber ▼ with white edge = where the ORB trade fired; ◆ in the same side color = where it exited (15:20 close).
Green/red are the 5-min candles only. Days with no first-touch have no markers.</p>
{''.join(day_sections)}

<h2>7. Playbook</h2>
<ol>
<li>Gate on gap &gt;±0.3% and 10:30 VWAP+RSI agreement; otherwise sit out (13/20 days).</li>
<li>Enter 13:45–15:15 only on confirmed big-move days; never the opening 30 min for fresh longs.</li>
<li>Respect the short side of ORB in drift-down regimes; demand ADX&gt;25 + spread&gt;10 for continuation.</li>
<li>Size for MAE≈1.3×MFE; weekly ATM theta (~0.35%/30min of premium) is second-order.</li>
</ol>

{live_html}
<p class="dim">Generated by master recomputation · data: experiments/data/nifty_timing/ ·
cross-checks: reports/NIFTY_TIMING/{{TIMING_NOTES,INDICATOR_NOTES}}.md</p>
</body></html>"""

(OUT / "NIFTY_TIMING_report.html").write_text(html)

md = ["# NIFTY options-buying timing EDA (20 sessions)",
      f"Universe {uni[0]} → {uni[-1]}. See HTML for charts.",
      "", "## Window expectancy (top-5)", ""]
import pandas as pd
w = pd.read_csv(OUT / "window_stats.csv").sort_values("mean_gross_pct", ascending=False).head(5)
for _, r in w.iterrows():
    md.append(f"- {r['window']}: {r['mean_gross_pct']:.4f}% gross, P+ {r['pos']}/{r['n']} [{r['wilson_lo']},{r['wilson_hi']}]")
md += ["", "## ORB first-touch", "",
       "Columns: entry_time = 5-min bar that closed outside the 09:15-09:45 box;",
       "vwap_at_entry = average-price line at that minute; vs_vwap_pct = entry distance from average (+ above / - below);",
       "rsi14_5m_at_entry = strength meter 0-100 (>55 strong, <45 weak). MFE = best it got, MAE = worst pain.", ""]
t = pd.read_csv(OUT / "orb_trades.csv")
for s in ["LONG", "SHORT"]:
    sub = t[t.side == s]
    md.append(f"- ORB-{s}: {sub.win.sum()}/{len(sub)}")
md += ["", "### Entry reasons (one line per trade)", ""]
for _, r in t.iterrows():
    res = "WIN" if str(r["win"]) == "True" else "LOSS"
    md.append(f"- {r['date']} {r['side']} {r['entry_time']} @ {r['entry']}: {r['entry_reason']} Exit {r['exit']} ({res}).")
md += ["", "## Word meanings (plain English)", "",
       "- Candle: one 5-min slice (green = closed up, red = closed down).",
       "- ORB: first close outside the 09:15-09:45 box (0.1% buffer). LONG = broke above, SHORT = broke below.",
       "- VWAP: running average price line (no volume in index feed, so plain average).",
       "- RSI(14): strength 0-100; >55 strong, <45 weak.",
       "- ADX>25 + DI spread>10: market is truly trending.",
       "- ATR: typical bar size (~0.19%). MFE = best excursion, MAE = worst pain.",
       "- Hit rate 7/8 [0.53,0.98]: won 7 of 8, true rate honestly 53%-98% (n=20, wide by design).",
       "- Big-move day: range >= 1% (7/20). Gap: open vs prior close; +-0.3% is the filter.",
       "- Colors: green/red = candles only; blue = good, amber = bad in all stats.", ""]
md += ["", "## Indicator triggers", ""]
it = pd.read_csv(OUT / "indicator_triggers.csv")
for _, r in it.iterrows():
    md.append(f"- {r['rule']}: {r['hits']}/{r['n']} = {r['rate']} [{r['lo']},{r['hi']}]")
md += ["", "## Playbook", "1. Gap ±0.3% gate + 10:30 VWAP/RSI. 2. Late entries only. 3. Respect ORB shorts. 4. Size for MAE≈1.3×MFE."]
md += [""] + live_md
(OUT / "NIFTY_TIMING_report.md").write_text("\n".join(md))
print("wrote html + md,", len(html) // 1024, "KB html")
