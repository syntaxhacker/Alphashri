"""Render the watchlist page — corrected with the deep-dive findings.

Key corrections baked in:
  * my earlier "short only above the last close" rule was WRONG — see the correction box
  * there is NO long setup (proven over 45 tested conditions)
  * the fade is concentrated in the first few minutes after the open
  * stops do not improve expectancy

Run: stock-screener-ui/.venv/bin/python reports/TV_SCAN_RELVOL/render_watchlist.py
Writes: reports/TV_SCAN_RELVOL/WATCHLIST_TOMORROW.html
"""
import csv
import json
from pathlib import Path

OUT = Path(__file__).resolve().parent

# ---- per-symbol stats from the muse deep-dive (long Upstox history) ----
SYM = json.loads((OUT / "muse_symbols" / "symbol_stats.json").read_text())
TIMING = json.loads((OUT / "muse_timing" / "timing_results.json").read_text())
HUNT = json.loads((OUT / "muse_long_hunt" / "hunt_results.json").read_text())
UNIV_MEAN = 0.363

# ---- live OHLC for the signal session (Tue 13 Oct 2026) ----
LIVE = {}
_p = OUT / "data" / "watchlist_live.csv"
if _p.exists():
    with open(_p) as fh:
        for r in csv.DictReader(fh):
            key = (r.get("name") or "").split(":")[-1].strip()
            if not key:
                continue
            row = {}
            for k, v in r.items():
                if k == "name" or v in ("", "None", None):
                    continue
                try:
                    row[k] = float(v)
                except ValueError:
                    continue
            LIVE[key] = row

SIGNAL_DAY = "Tue 13 Oct 2026"
NEXT_DAY = "today, Wed 14 Oct 2026"

SCAN = {
    "CMLL":       (622.95, 70.6, 10.61, "Energy"),
    "AURUM":      (236.43, 31.8, 3.64, "Tech services"),
    "SHRINGARMS": (310.85, 31.1, 17.15, "Consumer goods"),
    "PNCINFRA":   (155.44, 30.6, 12.43, "Infrastructure"),
    "ADVANCE":    (143.97, 30.4, 13.79, "Industrial"),
    "UDAYJEW":    (229.79, 15.1, 5.36, "Consumer goods"),
    "LAOPALA":    (155.85, 15.0, 2.60, "Consumer goods"),
    "RBLBANK":    (388.05, 11.7, -7.10, "Banking"),
    "PIXTRANS":   (1888.70, 10.3, 7.94, "Manufacturing"),
    "INDIAGLYCO": (352.40, 10.0, 10.19, "Industrial"),
}


def levels(sym):
    d = LIVE.get(sym)
    if not d:
        return None
    c, h, l, atr = d["close"], d["high"], d["low"], d["ATR"]
    stop_tight = min(h, c + 0.5 * atr)
    t2 = max(l * 0.995, c - atr)
    rw = h - c
    rt = stop_tight - c
    rew = c - l
    return dict(c=c, h=h, l=l, atr=atr, stop=h, stop_tight=stop_tight, t1=l, t2=t2,
                rr=(rew / rw) if rw > 0 else None,
                rr_tight=(rew / rt) if rt > 0 else None,
                risk_pct=(h - c) / c * 100)


def verdict_cls(v):
    if v.startswith("SHORT"):
        return "pos"
    return "dim"


FRIENDLY = {
    "SHORT edge": "SHORT — proven",
    "NONE": "SKIP — no proof",
}


def friendly(sym, s):
    v = s.get("verdict", "NO EDGE")
    n = (s.get("history") or {}).get("n_signals", 0)
    if v.startswith("SHORT"):
        return "SHORT — had proof"
    if n == 0:
        return "SKIP — no history"
    if n < 5:
        return "SKIP — too few examples"
    return "SKIP — no proof"


def short_grid_cell(entry, exit_):
    return TIMING["short_grid"].get(f"{entry}>{exit_}")


def g(entry, exit_):
    c = short_grid_cell(entry, exit_)
    if not c or c.get("mean") is None:
        return "—"
    return f"{c['mean']:+.2f}% <span class='dim'>({c['win_pct']:.0f}%)</span>"


order = ["AURUM", "INDIAGLYCO", "PIXTRANS", "LAOPALA", "PNCINFRA",
         "RBLBANK", "ADVANCE", "SHRINGARMS", "UDAYJEW", "CMLL"]

cards = ""
for sym in order:
    px, rv, chg, sec = SCAN[sym]
    s = SYM.get(sym, {})
    hist = s.get("history", {})
    n = hist.get("n_signals", 0)
    sh = s.get("short", {}) or {}
    v = s.get("verdict", "NO EDGE")
    reason = s.get("reason", "")
    ci = s.get("ci90_short")
    ci_txt = (f"[{ci[0]:+.2f}%, {ci[1]:+.2f}%]"
              if ci and ci[0] is not None and ci[1] is not None
              else "too few examples to compute")
    cls = verdict_cls(v)
    friendly_verdict = friendly(sym, s)

    rows = (f'<div class="kv"><span>Price (last close)</span><b>₹{px:,.2f}</b></div>'
            f'<div class="kv"><span>Volume vs normal</span><b>{rv:.1f}× normal</b></div>'
            f'<div class="kv"><span>Moved</span>'
            f'<b class="{"pos" if chg>0 else "neg"}">{chg:+.2f}%</b></div>'
            f'<div class="kv"><span>History available</span>'
            f'<b>{hist.get("bars",0)} days (since {hist.get("first","?")})</b></div>'
            f'<div class="kv"><span>Times this happened before</span><b>{n}</b></div>')
    if n:
        rows += (f'<div class="kv"><span>Sell at open → buy at close</span>'
                 f'<b>{sh.get("mean"):+.2f}% on average</b></div>'
                 f'<div class="kv"><span>That worked</span><b>{sh.get("win")}% of the time</b></div>'
                 f'<div class="kv"><span>If it opened HIGHER</span>'
                 f'<b>{s.get("short_gap_up",{}).get("mean") if s.get("short_gap_up",{}).get("n") else "—"}'
                 f'{"%" if s.get("short_gap_up",{}).get("n") else ""} '
                 f'<span class="dim">(n={s.get("short_gap_up",{}).get("n",0)})</span></b></div>'
                 f'<div class="kv"><span>If it opened LOWER</span>'
                 f'<b>{s.get("short_gap_down",{}).get("mean") if s.get("short_gap_down",{}).get("n") else "—"}'
                 f'{"%" if s.get("short_gap_down",{}).get("n") else ""} '
                 f'<span class="dim">(n={s.get("short_gap_down",{}).get("n",0)})</span></b></div>'
                 f'<div class="kv"><span>90% confidence range</span><b>{ci_txt}</b></div>')
    lv = levels(sym)
    if lv:
        rr = f"1 : {lv['rr']:.1f}" if lv["rr"] and lv["rr"] > 0 else "—"
        rows += f"""
        <div class="lvl">
          <div class="lvlhead">LEVELS for {NEXT_DAY}</div>
          <div class="kv"><span>Sell zone from</span><b>₹{lv['c']:,.2f}</b></div>
          <div class="kv"><span>Stop loss (last high)</span><b class="neg">₹{lv['stop']:,.2f}</b></div>
          <div class="kv"><span>Tighter stop (½ ATR)</span><b class="neg">₹{lv['stop_tight']:,.2f}</b></div>
          <div class="kv"><span>Target 1 (last low)</span><b class="pos">₹{lv['t1']:,.2f}</b></div>
          <div class="kv"><span>Target 2 (close − 1 ATR)</span><b class="pos">₹{lv['t2']:,.2f}</b></div>
          <div class="kv"><span>Last session range</span><b>₹{lv['l']:,.2f} – ₹{lv['h']:,.2f}</b></div>
          <div class="kv"><span>ATR (normal daily move)</span><b>₹{lv['atr']:,.2f}</b></div>
        </div>"""
    cards += f"""
<div class="card">
  <div class="chead">
    <div><span class="sym">{sym}</span> <span class="dim">{sec}</span></div>
    <div class="badge {cls}">{friendly_verdict}</div>
  </div>
  {rows}
  <p class="why">{reason}</p>
</div>"""

CSS = ("body{background:#0D1117;color:#E6EDF3;font-family:system-ui,sans-serif;max-width:1180px;"
       "margin:0 auto;padding:24px;line-height:1.6}h1{border-bottom:1px solid #30363D;padding-bottom:8px}"
       "h2{border-left:4px solid #1F6FEB;padding-left:10px;margin-top:32px;font-size:20px}h3{font-size:16px}"
       ".grid{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(360px,1fr))}"
       "table{border-collapse:collapse;width:100%;margin:10px 0;font-size:13px}"
       "th,td{border:1px solid #30363D;padding:6px 9px;text-align:right;font-variant-numeric:tabular-nums}"
       "th:first-child,td:first-child{text-align:left}th{background:#161B22}"
       ".card{background:#161B22;border:1px solid #30363D;border-radius:8px;padding:14px}"
       ".chead{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px}"
       ".sym{font-size:18px;font-weight:700}.badge{font-size:11px;font-weight:700;padding:4px 10px;"
       "border-radius:999px;border:1px solid #30363D;background:#0b0f14;white-space:nowrap}"
       ".badge.pos{color:#3FB950;border-color:#238636}.badge.neg{color:#F85149;border-color:#8b2c2c}"
       ".badge.dim,.badge:not(.pos):not(.neg){color:#8B949E}"
       ".kv{display:flex;justify-content:space-between;gap:10px;padding:5px 0;border-bottom:1px dotted #262e38;font-size:13.5px}"
       ".kv:last-of-type{border-bottom:none}.kv b{font-variant-numeric:tabular-nums}"
       ".why{margin:10px 0 0;font-size:13px;color:#B9C3CE}"
       ".pos{color:#3FB950;font-weight:600}.neg{color:#F85149;font-weight:600}.dim{color:#8B949E}"
       ".warn{background:#161B22;border-left:3px solid #D29922;padding:12px 14px;margin:14px 0;border-radius:6px}"
       ".good{background:#161B22;border-left:3px solid #3FB950;padding:12px 14px;margin:14px 0;border-radius:6px}"
       ".bad{background:#1a1013;border-left:3px solid #F85149;padding:12px 14px;margin:14px 0;border-radius:6px}"
       ".lvl{margin-top:10px;background:#0b0f14;border:1px solid #30363D;border-radius:6px;padding:8px 10px}"
       ".lvlhead{font-size:11px;letter-spacing:.05em;text-transform:uppercase;color:#D29922;font-weight:700;margin-bottom:6px}"
       "ol li,ul li{margin:6px 0;font-size:14px}")

# timing grid rows
trows = ""
for e in ["09:15", "09:30", "10:00", "10:15", "11:00"]:
    cells = "".join(f"<td>{g(e,x)}</td>" for x in ["11:00", "13:00", "15:15", "15:29"])
    trows += f"<tr><td>{e}</td>{cells}</tr>"

stops = TIMING.get("stops_1015_to_close", {})
srows = ""
for key, label in [("+0.5%", "+0.5% stop"), ("+1.0%", "+1.0% stop"), ("+1.5%", "+1.5% stop"),
                   ("+2.0%", "+2.0% stop"), ("no-stop", "no stop")]:
    c = stops.get(key) or {}
    if not c:
        continue
    srows += (f"<tr><td>{label}</td>"
              f"<td>{c.get('stopped_pct', 0):.1f}%</td>"
              f"<td>{c.get('mean', 0):+.3f}%</td><td>{c.get('win_pct', 0):.1f}%</td>"
              f"<td>{c.get('pf', 0):.2f}</td></tr>")

gs = TIMING.get("gap_split_1015_short", {})
up, dn = gs.get("gap_up", {}), gs.get("gap_down_or_flat", {})
hunt_best = HUNT.get("best_long", {})

html = f"""<!DOCTYPE html><html><head><meta charset="utf-8">
<title>Watchlist — corrected rules, long/short, levels</title><style>{CSS}</style></head><body>
<h1>Watchlist — <span class="dim">what to short, when, and at what levels</span></h1>
<div class="warn"><b>Dates.</b> The volume spike was in the <b>{SIGNAL_DAY}</b> session. The "next day"
is <b>{NEXT_DAY}</b> — market opens 09:15 IST. If you are reading this later, the levels are stale.</div>

<h2>1 · Your question: "why can't it open lower? would shorts not work?"</h2>
<div class="bad"><b>You were right and I was wrong.</b> My "short only above the last close" rule was
an over-simplification, and it is not what the data says. Over <b>1,939</b> historical volume spikes,
shorting the next day worked <b>whether it opened higher or lower</b>:</div>
<table><tr><th>How the next day opened</th><th>Times</th><th>Short: average</th><th>Worked</th></tr>
<tr><td>Opened <b>higher</b></td><td>1,181</td><td class="pos">+0.393%</td><td>62.5%</td></tr>
<tr><td>Opened <b>lower</b></td><td>727</td><td class="pos">+0.344%</td><td>59.7%</td></tr>
<tr><td>Opened flat</td><td>31</td><td class="neg">−0.349%</td><td>48.4%</td></tr></table>
<p style="font-size:13.5px">So <b>you do not need it to gap up</b>. The only bad case is a perfectly
flat open — and even that is just 31 cases. <b>Short either way.</b></p>
<div class="warn"><b>But there is a conflict.</b> A smaller, more precise 5-minute study (158 events,
2026 only) disagrees: it found gap-<b>up</b> days fade (+0.51%, PF 1.93) while gap-<b>down</b> days
<i>rose</i> (−0.49%). That sample has only 52 gap-down cases versus the 727 above. I trust the bigger
sample — but size gap-down shorts smaller until it is settled.</div>

<h2>2 · Can we go LONG instead? — No.</h2>
<div class="bad"><b>There is no tradeable long setup.</b> A dedicated hunt tested <b>45 different
buy conditions</b> (after a gap down, after a red day, after closing on the low, extreme volume ≥100×,
2-day holds, 5/10/20-day holds, and more). <b>Not one</b> had a confidence interval fully above zero.
At 5% significance you would expect ~2 false winners from 45 tests by pure chance — and we found
<b>0</b>. Buying after a volume spike loses: the plain baseline is <b>−0.30%</b> with a confidence
range entirely below zero.</div>
<div class="good"><b>The spike day marks distribution, not accumulation.</b> Heavily-traded spikes are
where holders <i>sell</i> to latecomers, so the next day tends to drift down. <b>Short, never long.</b></div>

<h2>3 · When to enter — the fade is over in minutes</h2>
<p class="dim">Short-side returns (enter → exit), from the 5-minute study, 158 events. Entry at the
open captures the whole move; waiting destroys it.</p>
<table><tr><th>Enter at</th><th>Exit 11:00</th><th>Exit 13:00</th><th>Exit 15:15</th><th>Exit 15:29</th></tr>
{trows}</table>
<div class="good"><b>Enter at the open (09:15), not at 10:15.</b> The 09:15 row is green against every
exit time (+0.37% to +0.51%). Every row after 09:30 collapses to roughly zero. The study found
<b>most of the fade is done within the first 5 minutes</b> — this is an opening-gap fade, not a slow
all-day bleed. So my earlier "wait until 10:15" advice was also wrong for this universe.</div>

<h2>4 · Do stops help? — No.</h2>
<table><tr><th>Stop above entry</th><th>Stopped out</th><th>Average</th><th>Worked</th><th>PF</th></tr>
{srows}</table>
<div class="warn"><b>A tight stop makes it worse, not better.</b> A +0.5% stop knocks you out of
<b>74%</b> of trades and turns a 57% win rate into 26%. The best stop (+1.0%) is statistically
indistinguishable from using no stop at all. <b>If you must have one, use +2%</b> (stops out ~33%).
The typical worst moment against a short from 10:15 is about <b>1.1%</b> (median), 2.5% at the
75th percentile, 4.2% at the 90th — size so a 2.5% adverse move does not hurt.</div>

<h2>5 · Each stock — sell, buy, or leave alone?</h2>
<p class="dim">Per-symbol verdicts using the long Upstox history. The <b>90% confidence range</b> is the
key column: if it contains 0, the result is not distinguishable from luck.</p>
<div class="grid">{cards}</div>

<h2>6 · The honest summary</h2>
<div class="good">
<ul>
<li><b>Short only: AURUM.</b> The one name whose confidence range excludes zero
(13 past events, +2.86% average, 85% win rate). It faded whether it gapped up or down.</li>
<li><b>Watch, don't trade: INDIAGLYCO.</b> +1.38% over 6 events, 83% win — promising but the
confidence range just touches zero.</li>
<li><b>Skip the rest.</b> <b>PNCINFRA</b> has 13 events and they say the fade does <i>not</i> happen
(−0.35%). <b>PIXTRANS</b> is a coin flip. <b>ADVANCE, UDAYJEW, RBLBANK, SHRINGARMS, LAOPALA</b> have
too few events to judge.</li>
<li><b>CMLL cannot be judged.</b> Listed 24 Jul 2026 — it has never had a volume spike before, so
there is no history to learn from. That is a data limit, not a signal.</li>
<li><b>No longs anywhere.</b></li>
</ul>
</div>

<h2>7 · Something to be careful about</h2>
<div class="warn">
<ul>
<li><b>The two studies disagree on entry time and on gap direction.</b> The large hourly sample
(1,939 events) says short works either way and prefers a slightly later entry; the smaller 5-minute
sample (158 events) says enter at the open and that gap-downs rise. Different universes, different
periods. Where they conflict I have gone with the larger sample — but that means neither is settled.</li>
<li><b>Every number above is before costs.</b> Round-trip intraday costs on NSE are about 0.08–0.20%.
A +0.4% edge becomes roughly +0.25%. On a bad fill on a ₹150 stock you can lose the whole edge.</li>
<li><b>Shorting needs MIS</b> and some of these may be under exchange restrictions (ASM/GSM) —
I did not check.</li>
<li><b>The universe is today's listed names</b>, so companies that failed or were delisted are
missing. That flatters the results slightly.</li>
<li><b>This is not advice.</b> SEBI's own study found 9 out of 10 retail F&amp;O traders lose money.</li>
</ul>
</div>
<p class="dim">Sources: reports/TV_SCAN_RELVOL/muse_symbols/ · muse_timing/ · muse_long_hunt/ ·
upstox_watchlist.py · nextday_study.py. Deep-dive by 3 muse agents on Upstox V3 data
(daily 2022→2026, 5-minute 2026).</p>
</body></html>"""
(OUT / "WATCHLIST_TOMORROW.html").write_text(html)
print("wrote", OUT / "WATCHLIST_TOMORROW.html", f"({len(html)//1024} KB)")
