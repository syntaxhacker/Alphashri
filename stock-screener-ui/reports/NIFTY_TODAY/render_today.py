"""Render NIFTY_TODAY expiry-day report (self-contained HTML)."""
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
       "th:first-child,td:first-child{text-align:left}th{background:#161B22}"
       "img{max-width:100%;background:#0D1117;border:1px solid #30363D;border-radius:6px}"
       ".up{color:#3FB950}.dn{color:#F85149}.dim{color:#8B949E}"
       ".warn{background:#161B22;border-left:3px solid #D29922;padding:8px 12px;margin:12px 0}"
       "td.pos{color:#3FB950;font-weight:600}td.neg{color:#F85149;font-weight:600}"
       "td.hit{color:#3FB950;font-weight:700}td.miss{color:#8B949E}"
       "h2{border-left:4px solid #1F6FEB;padding-left:10px}")


def img(name):
    return '<img src="data:image/png;base64,' + base64.b64encode(
        (FIG / f"{name}.png").read_bytes()).decode() + '" loading="lazy"/>'


def md_section(fname):
    """Minimal MD→HTML: headers, tables, bullets, bold, links. Trusted local files."""
    import re
    out = []
    in_table = False
    for raw in (OUT / fname).read_text().splitlines():
        line = raw.rstrip()
        if line.startswith("|"):
            cells = [c.strip() for c in line.strip("|").split("|")]
            if all(set(c) <= set("-: ") for c in cells):
                continue
            tag = "th" if not in_table else "td"
            if not in_table:
                out.append("<table>")
                in_table = True
            tds = []
            for c in cells:
                inner = md_inline(c)
                cls = ""
                if tag == "td":
                    low = re.sub(r"<[^>]+>", "", inner).strip().lower()
                    if low.startswith("confirmed"):
                        cls = ' class="hit"'
                    elif low.startswith("likely"):
                        cls = ' class="pos"'
                    elif low.startswith("rumor") or "unverified" in low:
                        cls = ' class="neg"'
                tds.append(f"<{tag}{cls}>{inner}</{tag}>")
            out.append("<tr>" + "".join(tds) + "</tr>")
        else:
            if in_table:
                out.append("</table>")
                in_table = False
            if line.startswith("### "):
                out.append(f"<h3>{md_inline(line[4:])}</h3>")
            elif line.startswith("## "):
                out.append(f"<h3>{md_inline(line[3:])}</h3>")
            elif line.startswith("# "):
                out.append(f"<h3>{md_inline(line[2:])}</h3>")
            elif line.startswith(("- ", "* ")):
                out.append(f"<ul><li>{md_inline(line[2:])}</li></ul>")
            elif line.strip() == "":
                continue
            else:
                out.append(f"<p>{md_inline(line)}</p>")
    if in_table:
        out.append("</table>")
    return "\n".join(out)


def md_inline(s):
    import re
    s = re.sub(r"\[([^\]]+)\]\(([^)]+)\)", r'<a href="\2">\1</a>', s)
    s = re.sub(r"\*\*([^*]+)\*\*", r"<b>\1</b>", s)
    return s


s = json.load(open(OUT / "session_stats.json"))
p = json.load(open(OUT / "positioning_stats.json"))

html = f"""<!DOCTYPE html><html><head><meta charset="utf-8">
<title>NIFTY expiry-day EDA — 2026-10-13</title><style>{CSS}</style></head><body>
<h1>NIFTY expiry-day EDA — Tue 2026-10-13 (CLOSED)</h1>
<p class="dim">Close 22,702.05 (+1.51%) · 5m/1m yfinance + own OI tape (12:04→15:20, 132 rows) ·
tape has no morning rows — AM positioning inferred from price, labeled as such.
Full story: CLOSE_STORY.md · catalysts: NEWS_CLOSE.md.</p>

<h2>0. TL;DR</h2>
<ul>
<li>Flat open (+0.00% — flattest in 21 sessions) → 09:15 washout to <b>22,288.7</b> →
snap-back → OR-high break 09:50 → trend day: range <b>1.55% (85th pct)</b>, drift +1.21%,
above VWAP all day. Big-move day already banked.</li>
<li>Positioning afternoon: PCR-OI <b>1.17→1.42</b> (put writers piling), max-pain dragged
<b>22500→22600</b>, 22,600 puts +11.8M built, 22,600 calls −9.2M covered — call-writer
capitulation. GEX regime SHORT (pin is pain/wall-driven, not gamma).</li>
<li>Into close: <b>soft pin to 22,600</b>, expect 22,580–22,640 drift; upside tail only if the
22,700 call wall unwinds. Flip flickers 21,850–22,050 — ignore it.</li>
</ul>

<h2>1. Session price action</h2>
{img("fig1_day_candles")}
{img("fig2_windows_vs_baseline")}
{img("fig3_range_percentile")}

<h2>2. Positioning (tape-observed, 12:04→)</h2>
{img("pcr_trajectories")}
{img("net_doi_flow")}
{img("pain_flip_spot")}
{img("wall_oi_change")}

<h2>3. Key numbers</h2>
<table><tr><th>Metric</th><th>Value</th></tr>
<tr><td>Gap / Open</td><td>+0.00% / 22,364.15</td></tr>
<tr><td>OR 09:15–09:45</td><td>22,288.7 – 22,543.0 (1.14%, 2.4× 20d mean)</td></tr>
<tr><td>First touch</td><td class="up">LONG 09:50 @ 22,566 (+1.2% since, working)</td></tr>
<tr><td>HOD / LOD (+time)</td><td><span class="up">22,635.95 @ 14:34</span> / <span class="dn">22,288.7 @ 09:15</span></td></tr>
<tr><td>Range</td><td class="up">1.55% — 85th percentile, big-move day ✓</td></tr>
<tr><td>PCR-OI path</td><td>1.17 → 1.42 (put writing all afternoon)</td></tr>
<tr><td>Max-pain path</td><td>22500 → 22550 → 22600 (spot +31 over)</td></tr>
<tr><td>Net ΔOI flow</td><td class="up">+55.2M put-leaning (calls −54.2M covered)</td></tr>
<tr><td>Pin verdict</td><td>soft pin 22,600 → 22,580–22,640 into close</td></tr>
</table>
<div class="warn"><b>Coverage honesty:</b> no tape before 12:04 (recorder started mid-session) —
morning OI/flow claims are price-action inference, not observations. Session incomplete at write time.</div>

<h2>4. Into the close (15:20 tape, verified 0.000% vs live chain)</h2>
<table><tr><th>Metric</th><th>Close</th></tr>
<tr><td>Close vs max pain</td><td><b>22,702.05 vs 22,650 (+52.05, pinned just above)</b></td></tr>
<tr><td>Session OI</td><td>CE 309.7M→213.5M (<span class="dn">−31%</span>) · PE 361.3M→295.7M (−18%) — call unwind 1.5×</td></tr>
<tr><td>PCR-OI / PCR-Vol</td><td>1.38 (peak 1.45) / 0.96 — positioned bullish, flow call-heavy late</td></tr>
<tr><td>Net flow</td><td class="up">+82.2M (+16.14%), never negative all session</td></tr>
<tr><td>22,600CE wall</td><td>37.2M → gone by 15:11 (broken strike burnt/covered)</td></tr>
<tr><td>15:06 climax</td><td>+1.53B CE in one minute (~15× average) — covering cascade, not fresh longs</td></tr>
<tr><td>Last-hour ticks</td><td>CE −21.8% on 23/39 down-ticks; CE vol 54.8% of flow</td></tr>
</table>

<h2>5. Why it rallied (news, confidence-labeled)</h2>
{md_section("CLOSE_STORY.md")}
{md_section("NEWS_CLOSE.md")}
<p class="dim">Sources: session_stats.json · positioning_stats.json · SESSION_NOTES.md · POSITIONING_NOTES.md</p>
</body></html>"""
(OUT / "NIFTY_TODAY_report.html").write_text(html)
print("html KB:", len(html) // 1024)
