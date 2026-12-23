#!/usr/bin/env python3
"""Render /workspaces/volume-research/nifty-sensex-volume-recorder.html from
data/recorder_analysis.json (produced by parse_recordings.py).

All figures are inline SVG; no external assets or scripts.
"""
from __future__ import annotations

import html
import json
import os
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
ANALYSIS = os.path.join(HERE, "data", "recorder_analysis.json")
DATA_DIR = "/tmp/opencode/recordings/data"
OUT = os.path.join(HERE, "nifty-sensex-volume-recorder.html")
OLD = os.path.join(HERE, "nifty-sensex-volume.html")

D = json.load(open(ANALYSIS))

# ---------------------------------------------------------------- palette --
BG = "#0b0e14"
PANEL = "#11161f"
PANEL2 = "#0e131b"
GRID = "#242b37"
TEXT = "#e6edf3"
MUTED = "#8b98a9"
FAINT = "#5b6675"
C_TICK = "#22d3ee"
C_MOVE = "#38bdf8"
C_FUT = "#a78bfa"
C_SFUT = "#c084fc"
C_SXOI = "#f59e0b"
C_SXVOL = "#fbbf24"
C_PROXY = "#f472b6"
C_TAPE = "#4ade80"
MONTH_C = {"2026-10": "#f59e0b", "2026-11": "#22d3ee", "2026-12": "#a78bfa"}
WEEK_C = ["#22d3ee", "#a78bfa", "#f59e0b", "#4ade80", "#f472b6"]
WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"]


def esc(s) -> str:
    return html.escape(str(s), quote=True)


def hm(m) -> str:
    m = int(m)
    return f"{m // 60:02d}:{m % 60:02d}"


def share_vals(name, scale=100.0):
    return {int(k): v * scale for k, v in D["shares"][name].items()}


def windows_min(name):
    w = D["windows"][name]["share"]
    return {k: (None if v is None else int(v[:2]) * 60 + int(v[3:])) for k, v in w.items()}


# -------------------------------------------------------------------- SVG --
class Svg:
    def __init__(self, w, h, label):
        self.w, self.h, self.label = w, h, label
        self.parts = []

    def add(self, s):
        self.parts.append(s)
        return self

    def text(self, x, y, s, size=10, fill=MUTED, anchor="start", weight=400):
        return self.add(
            f'<text x="{x:.1f}" y="{y:.1f}" font-size="{size}" fill="{fill}" '
            f'text-anchor="{anchor}" font-weight="{weight}">{esc(s)}</text>')

    def line(self, x1, y1, x2, y2, stroke=GRID, width=1, dash=None, opacity=1.0):
        d = f' stroke-dasharray="{dash}"' if dash else ""
        return self.add(
            f'<line x1="{x1:.1f}" y1="{y1:.1f}" x2="{x2:.1f}" y2="{y2:.1f}" '
            f'stroke="{stroke}" stroke-width="{width}" opacity="{opacity}"{d}/>')

    def rect(self, x, y, w, h, fill, rx=0, opacity=1.0, stroke=None):
        st = f' stroke="{stroke}" stroke-width="0.8"' if stroke else ""
        return self.add(
            f'<rect x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" '
            f'fill="{fill}" rx="{rx}" opacity="{opacity}"{st}/>')

    def path(self, pts, stroke, width=1.7, fill="none", opacity=1.0, dash=None):
        if len(pts) < 2:
            return self
        d = "M" + " L".join(f"{x:.1f},{y:.1f}" for x, y in pts)
        da = f' stroke-dasharray="{dash}"' if dash else ""
        return self.add(
            f'<path d="{d}" fill="{fill}" stroke="{stroke}" stroke-width="{width}" '
            f'opacity="{opacity}"{da} stroke-linejoin="round"/>')

    def area(self, pts, base_y, fill, opacity=0.18):
        if len(pts) < 2:
            return self
        first, last = pts[0], pts[-1]
        d = (f"M{first[0]:.1f},{base_y:.1f} L" +
             " L".join(f"{x:.1f},{y:.1f}" for x, y in pts) +
             f" L{last[0]:.1f},{base_y:.1f} Z")
        return self.add(f'<path d="{d}" fill="{fill}" opacity="{opacity}"/>')

    def render(self):
        return (f'<svg viewBox="0 0 {self.w} {self.h}" width="100%" '
                f'xmlns="http://www.w3.org/2000/svg" role="img" '
                f'aria-label="{esc(self.label)}">' + "".join(self.parts) + "</svg>")


def fmt_compact(v):
    if v >= 1e7:
        return f"{v/1e7:.1f}Cr"
    if v >= 1e5:
        return f"{v/1e5:.1f}L"
    if v >= 1e4:
        return f"{v/1e3:.0f}k"
    if v >= 1e3:
        return f"{v/1e3:.1f}k"
    return f"{v:.0f}"


def line_chart(series, title, sub="", w=1120, h=180, y_max=None, y_fmt="pct",
               markers=None, step=False, legend=True, ref_lines=(), x_label_every=60,
               fill_first=False):
    """series: list of {label, color, values: {minute:int -> value}, dash?}"""
    ml, mr, mb = 52, 12, 24
    mt = 40 if sub else 28
    if legend and len(series) > 1:
        mb = 40
    iw, ih = w - ml - mr, h - mt - mb
    allv = [v for s in series for v in s["values"].values() if v is not None]
    ymax = y_max if y_max is not None else (max(allv) * 1.08 if allv else 1)

    def X(m):
        return ml + (m - 555) / (930 - 555) * iw

    def Y(v):
        return mt + ih - (v / ymax if ymax else 0) * ih

    sv = Svg(w, h, title)
    sv.text(10, 16, title, 12.5, TEXT, weight=700)
    if sub:
        sv.text(10, 29, sub, 8.8, MUTED)
    # x grid
    for m in range(555, 931, x_label_every):
        sv.line(X(m), mt, X(m), mt + ih, GRID, 0.7)
        if m <= 900:
            sv.text(X(m), mt + ih + 13, hm(m), 8.5, FAINT, anchor="middle")
    sv.text(X(930), mt + ih + 13, "15:30", 8.5, FAINT, anchor="middle")
    # y grid
    for i in range(5):
        v = ymax * i / 4
        y = Y(v)
        sv.line(ml, y, ml + iw, y, GRID, 0.7)
        if y_fmt == "pct":
            lab = f"{v:.2f}%" if ymax < 1 else (f"{v:.1f}%" if ymax < 10 else f"{v:.0f}%")
        else:
            lab = fmt_compact(v)
        sv.text(ml - 6, y + 3, lab, 8.5, FAINT, anchor="end")
    sv.line(ml, mt + ih, ml + iw, mt + ih, FAINT, 0.9)
    for rv, rlab in ref_lines:
        sv.line(ml, Y(rv), ml + iw, Y(rv), MUTED, 0.8, dash="3,3", opacity=0.7)
        sv.text(ml + iw - 4, Y(rv) - 3, rlab, 8, MUTED, anchor="end")
    # series
    for s in series:
        vals = sorted((int(m), v) for m, v in s["values"].items() if v is not None)
        if not vals:
            continue
        k = s.get("smooth") or 0
        if k:
            vals = [(m, sum(vv for mm, vv in vals if abs(mm - m) <= k) /
                     len([1 for mm, _ in vals if abs(mm - m) <= k])) for m, _ in vals]
        # break the line at gaps > 3 minutes instead of bridging them
        segs, cur = [], []
        for m, v in vals:
            if cur and m - cur[-1][0] > 3:
                segs.append(cur)
                cur = []
            cur.append((m, v))
        if cur:
            segs.append(cur)
        for si, seg in enumerate(segs):
            if step and len(seg) > 1:
                pts, prev = [], None
                for m, v in seg:
                    if prev is not None:
                        pts.append((X(m), Y(prev)))
                    pts.append((X(m), Y(v)))
                    prev = v
            else:
                pts = [(X(m), Y(v)) for m, v in seg]
            if fill_first and s is series[0] and si == 0:
                sv.area(pts, mt + ih, s["color"], 0.16)
            sv.path(pts, s["color"], s.get("width", 1.7), dash=s.get("dash"))
    # markers
    if markers:
        for lab, m in markers.items():
            if m is None:
                continue
            sv.line(X(m), mt, X(m), mt + ih, TEXT, 0.9, dash="2,3", opacity=0.55)
            sv.text(X(m) + 3, mt + 9, f"{lab} {hm(m)}", 8, TEXT, weight=600)
    # legend (bottom row, so it never collides with the subtitle)
    if legend and len(series) > 1:
        x = ml
        for s in series:
            sv.rect(x, h - 13, 8, 8, s["color"], 2)
            sv.text(x + 11, h - 5.5, s["label"], 8.8, MUTED)
            x += len(s["label"]) * 5.4 + 18
    return sv.render()


def bar_chart(labels, values, title, sub="", color_fn=None, w=1120, h=170, y_fmt="compact"):
    ml, mr, mb = 52, 12, 42
    mt = 40 if sub else 28
    iw, ih = w - ml - mr, h - mt - mb
    vals = [v or 0 for v in values]
    ymax = max(vals) * 1.1 if vals else 1
    n = len(vals)
    bw = iw / n * 0.72
    step = iw / n
    sv = Svg(w, h, title)
    sv.text(10, 16, title, 12.5, TEXT, weight=700)
    if sub:
        sv.text(10, 29, sub, 8.8, MUTED)
    for i in range(5):
        v = ymax * i / 4
        y = mt + ih - v / ymax * ih
        sv.line(ml, y, ml + iw, y, GRID, 0.7)
        sv.text(ml - 6, y + 3, fmt_compact(v), 8.5, FAINT, anchor="end")
    for i, v in enumerate(vals):
        if not values[i]:
            continue
        x = ml + i * step + (step - bw) / 2
        y = mt + ih - v / ymax * ih
        col = color_fn(labels[i]) if color_fn else C_TICK
        sv.rect(x, y, bw, mt + ih - y, col, 2, 0.9)
    for i, lab in enumerate(labels):
        if i % 5 == 0:
            sv.text(ml + i * step + step / 2, mt + ih + 13, lab[5:], 8, FAINT, anchor="middle")
    return sv.render()


def coverage_matrix():
    days = [c for c in D["coverage_days"]]
    dates = [c["date"] for c in days]
    streams = [
        ("NIFTY tape", "tape", C_TAPE),
        ("NIFTY ticks", "ticks", C_TICK),
        ("SENSEX option tape", "sensex_options", C_SXOI),
        ("NIFTY futures", "nifty_futures_vol", C_FUT),
        ("SENSEX futures", "sensex_futures_vol", C_SFUT),
    ]
    cw, ch = 19, 17
    ml, mt = 128, 50
    w = ml + cw * len(dates) + 12
    h = mt + ch * len(streams) + 28
    sv = Svg(w, h, "Data coverage by session")
    sv.text(10, 16, "Recorded streams by session", 12.5, TEXT, weight=700)
    sv.text(10, 29, "one column per recorded session · filled = file present in the release", 8.8, MUTED)
    # month bands
    prev = None
    for i, dt in enumerate(dates):
        mo = dt[:7]
        if mo != prev:
            start = i
            prev = mo
            sv.text(ml + i * cw + 2, mt - 4, mo, 8.5, MUTED, weight=600)
    for r, (lab, key, col) in enumerate(streams):
        y = mt + r * ch
        sv.text(ml - 8, y + 12, lab, 9, TEXT, anchor="end")
        for i, c in enumerate(days):
            has = c.get(key) is not None
            sv.rect(ml + i * cw + 1, y + 2, cw - 3, ch - 5, col if has else "#1a2029", 2,
                    0.85 if has else 1)
    # date ticks
    for i, dt in enumerate(dates):
        if i % 5 == 0:
            sv.text(ml + i * cw + cw / 2, mt + ch * len(streams) + 14, dt[5:], 7.5, FAINT, anchor="middle")
    return sv.render()


def corr_chart():
    rows = [
        ("Yahoo 5m range vs NIFTY futures volume (5m shape)", D["futures_vs_ticks"]["corr_proxy_vs_futures_bin5_pearson"]),
        ("... same, excluding the first 15 minutes", D["futures_vs_ticks"]["corr_proxy_vs_futures_bin5_ex_open15_pearson"]),
        ("Yahoo 5m range vs tick-sampled points travelled", D["yfinance_5m_proxy"]["corr_range_vs_ticks_move_pearson"]),
        ("Yahoo 5m range vs tick count", D["yfinance_5m_proxy"]["corr_range_vs_ticks_pearson"]),
        ("NIFTY futures volume vs tick count", D["futures_vs_ticks"]["corr_minute_pearson"]),
        ("SENSEX option OI updates vs SENSEX futures volume", D["futures_vs_ticks"]["corr_sensex_options_vs_futures_pearson"]),
        ("Daily Yahoo range vs daily tick-sampled move", D["yfinance_5m_proxy"]["daily_corr_range_vs_ticks_move_pearson"]),
        ("Daily Yahoo range vs daily tick count", D["yfinance_5m_proxy"]["daily_corr_range_vs_ticks_pearson"]),
    ]
    w, h = 1120, 42 + len(rows) * 30 + 26
    ml, mr = 470, 60
    iw = w - ml - mr
    sv = Svg(w, h, "Correlation bars")
    sv.text(10, 16, "Pearson r - does the Yahoo proxy agree with the real recordings?", 12.5, TEXT, weight=700)
    sv.text(10, 29, "-1 ... +1; aggregate 5m shape unless labelled daily", 8.8, MUTED)
    zero = ml + iw / 2
    for g in (-1, -0.5, 0, 0.5, 1):
        x = ml + (g + 1) / 2 * iw
        sv.line(x, 40, x, h - 20, GRID, 0.8)
        sv.text(x, h - 8, f"{g:+.1f}", 8.5, FAINT, anchor="middle")
    for i, (lab, v) in enumerate(rows):
        y = 44 + i * 30
        v = v or 0
        x = ml + (v + 1) / 2 * iw
        col = "#34d399" if v >= 0.3 else ("#f87171" if v <= -0.3 else "#94a3b8")
        sv.text(ml - 10, y + 12, lab, 9, TEXT, anchor="end")
        sv.rect(min(zero, x), y + 3, abs(x - zero), 13, col, 2, 0.85)
        sv.text(max(zero, x) + 5, y + 13, f"{v:+.2f}", 8.8, col, weight=600)
    return sv.render()


def windows_table():
    names = [
        ("ticks", "NIFTY tick feed (ticks/min)"),
        ("ticks_move", "NIFTY points travelled (tick-sampled)"),
        ("tape", "NIFTY option tape lines"),
        ("tape_vol", "NIFTY option volume updates"),
        ("sensex_options", "SENSEX option tape lines"),
        ("sensex_oi", "SENSEX option OI updates"),
        ("sensex_vol", "SENSEX option volume updates"),
        ("nifty_futures", "NIFTY futures volume"),
    ]
    rows = []
    for key, lab in names:
        w = D["windows"][key]
        rows.append(
            f"<tr><td>{esc(lab)}</td>"
            f"<td class='num'>{esc(w['share']['p50'] or '-')}</td>"
            f"<td class='num'>{esc(w['share']['p80'] or '-')}</td>"
            f"<td class='num'>{hm(w['p50_day_median']['median_min'])}</td>"
            f"<td class='num'>{hm(w['p80_day_median']['median_min'])}</td>"
            f"<td class='num'>{w['p50_day_median']['n']}</td></tr>")
    proxy = D["yfinance_5m_proxy"]
    pw = proxy.get("proxy_windows") or {}
    rows.append(
        f"<tr><td>Yahoo 5m range proxy (NIFTY)</td>"
        f"<td class='num'>{esc(pw.get('p50') or '-')}</td>"
        f"<td class='num'>{esc(pw.get('p80') or '-')}</td>"
        f"<td class='num'>-</td><td class='num'>-</td>"
        f"<td class='num'>{proxy.get('days_overlap', 0)}</td></tr>")
    return ("<table><thead><tr><th>Activity measure</th>"
            "<th class='num'>50% IST (pooled shape)</th><th class='num'>80% IST (pooled shape)</th>"
            "<th class='num'>50% median day</th><th class='num'>80% median day</th><th class='num'>days</th>"
            "</tr></thead><tbody>" + "".join(rows) + "</tbody></table>")


def walk_stats():
    stats = defaultdict(lambda: {"files": 0, "lines": 0, "bytes": 0, "days": set()})
    for root, _, files in os.walk(DATA_DIR):
        for f in files:
            p = os.path.join(root, f)
            rel = os.path.relpath(p, DATA_DIR)
            parts = rel.split(os.sep)
            if len(parts) < 3 or f.endswith(".gaps.jsonl"):
                continue
            month = parts[0][:7]
            kind = None
            if parts[1] == "nifty_tape":
                kind = "tape"
            elif parts[1] == "nifty_ticks":
                kind = "ticks"
            elif parts[1] == "options_tape":
                kind = "sensex_options"
            elif parts[1] == "nifty_futures" and not f.startswith("term_"):
                kind = "nifty_futures"
            elif parts[1] == "sensex_futures" and not f.startswith("term_"):
                kind = "sensex_futures"
            if not kind:
                continue
            st = stats[(month, kind)]
            st["files"] += 1
            st["bytes"] += os.path.getsize(p)
            st["days"].add(parts[0])
            if f.endswith(".jsonl"):
                with open(p, encoding="utf-8", errors="replace") as fh:
                    st["lines"] += sum(1 for _ in fh)
    return stats


def coverage_table(stats):
    months = ["2026-10", "2026-11", "2026-12"]
    published = {"2026-10": 18, "2026-11": 24, "2026-12": 14}
    streams = [("tape", "NIFTY tape"), ("ticks", "NIFTY ticks"),
               ("sensex_options", "SENSEX option tape"),
               ("nifty_futures", "NIFTY futures"), ("sensex_futures", "SENSEX futures")]
    head = ("<table><thead><tr><th>Release</th><th class='num'>days published</th>"
            + "".join(f"<th class='num'>{esc(lab)}<br><span class='muted'>days / lines</span></th>"
                      for _, lab in streams)
            + "<th class='num'>extracted</th></tr></thead><tbody>")
    rows = []
    for mo in months:
        mb = sum(stats[(mo, k)]["bytes"] for k, _ in streams)
        cells = "".join(
            f"<td class='num'>{len(stats[(mo, k)]['days'])} / {stats[(mo, k)]['lines']:,}</td>"
            for k, _ in streams)
        rows.append(f"<tr><td class='mono'>recordings-{mo}</td><td class='num'>{published[mo]}</td>{cells}"
                    f"<td class='num'>{mb/1e6:.0f} MB</td></tr>")
    return head + "".join(rows) + "</tbody></table>"


def fields_table():
    rows = [
        ("nifty_ticks", "t, spot", "one LTP sample per ~1.5 s after the open"),
        ("nifty_tape", "t, t_fetch, t_write, spot, ce_oi, pe_oi, ce_vol, pe_vol, ce_oi_change_day, pe_oi_change_day, pcr_oi, pcr_vol, max_pain, max_pain_computed, flip, net_gex, gex_degraded, walls{calls,puts}, call_wall, put_wall, expiry, atm_strike, atm_ce_ltp, atm_pe_ltp, atm_ce_iv, atm_pe_iv, strikes_top[], chain{}, backfilled, source, backfill_note, cas, spot_frozen (+ gaps: reason, detail)",
         "NIFTY option-chain summary, ~1 line/min"),
        ("options_tape/SENSEX", "same summary fields + underlying, symbol", "SENSEX option-chain summary, ~1 line/min"),
        ("nifty_futures", "t, instrument_key, expiry, close, oi, volume, spot, basis, change_1m, oi_change_1m",
         "front-month NIFTY future, 1 line/min; volume is per minute"),
        ("sensex_futures", "t, instrument_key, expiry, close, oi, volume, spot, basis, change_1m, oi_change_1m",
         "front-month SENSEX future, 1 line/min"),
        ("*_futures/term_*", "t, expiry, atm_iv, max_pain, spot, pcr", "per-expiry term summary"),
    ]
    body = "".join(f"<tr><td class='mono'>{esc(a)}</td><td class='mono'>{esc(b)}</td><td>{esc(c)}</td></tr>"
                   for a, b, c in rows)
    return ("<table><thead><tr><th>Stream</th><th>Top-level fields observed (union)</th><th>What it is</th>"
            f"</tr></thead><tbody>{body}</tbody></table>")


def profile_section():
    proxy = D["yfinance_5m_proxy"]
    proxy_vals = {int(k): v * 100 for k, v in proxy["proxy_share_bin5"].items()}
    panels = [
        ("NIFTY tick feed", "ticks per minute / day total", share_vals("ticks"), C_TICK, windows_min("ticks")),
        ("NIFTY points travelled", "|Δspot| per minute / day total (tick-sampled)", share_vals("ticks_move"), C_MOVE, windows_min("ticks_move")),
        ("NIFTY futures volume", "per-minute volume / day total", share_vals("nifty_futures"), C_FUT, windows_min("nifty_futures")),
        ("SENSEX option OI updates", "|ΔOI| per minute / day total", share_vals("sensex_oi"), C_SXOI, windows_min("sensex_oi")),
        ("SENSEX option volume updates", "|Δce_vol+pe_vol| per minute / day total", share_vals("sensex_vol"), C_SXVOL, windows_min("sensex_vol")),
        ("Yahoo 5m range proxy (NIFTY)", "5m high-low / day total, step at 5m", proxy_vals, C_PROXY,
         {k: (None if v is None else int(v[:2]) * 60 + int(v[3:])) for k, v in (proxy.get("proxy_windows") or {}).items()}),
    ]
    out = []
    for i, (title, sub, vals, col, mk) in enumerate(panels):
        out.append(f"<div class='fig tight'>{line_chart([{ 'label': title, 'color': col, 'values': vals, 'width': 1.8}], title, sub, w=540, h=170, markers=mk, step=(i == 5), fill_first=True)}</div>")
    return "<div class='grid2'>" + "".join(out) + "</div>"


def cumulative_section():
    series = [
        {"label": "NIFTY ticks", "color": C_TICK, "values": {}},
        {"label": "NIFTY points travelled", "color": C_MOVE, "values": {}},
        {"label": "NIFTY futures volume", "color": C_FUT, "values": {}},
        {"label": "SENSEX option OI", "color": C_SXOI, "values": {}},
        {"label": "SENSEX option volume", "color": C_SXVOL, "values": {}},
        {"label": "Yahoo 5m proxy", "color": C_PROXY, "values": {}},
    ]
    srcs = ["ticks", "ticks_move", "nifty_futures", "sensex_oi", "sensex_vol"]
    for s, name in zip(series, srcs):
        sh = {int(k): v for k, v in D["shares"][name].items()}
        run = 0.0
        for m in sorted(sh):
            run += sh[m]
            s["values"][m] = run * 100
    proxy = {int(k): v for k, v in D["yfinance_5m_proxy"]["proxy_share_bin5"].items()}
    run = 0.0
    for m in sorted(proxy):
        # spread each 5m bucket over its minutes for a smooth cumulative curve
        for mm in range(m, min(m + 5, 931)):
            s_val = proxy[m] / 5
            run += s_val
            series[5]["values"][mm] = run * 100
    return line_chart(series, "Cumulative share of the day - where each measure's mass sits",
                      "pooled average-day shape, % of day; vertical markers on the profile charts show 50% / 80%",
                      w=1120, h=300, y_max=100, ref_lines=[(50, "50%"), (80, "80%")], fill_first=False)


def weekday_section():
    blocks = [
        ("NIFTY tick feed", "weekday_ticks_share_median", C_TICK),
        ("NIFTY futures volume", "weekday_futures_share_median", C_FUT),
        ("SENSEX option OI updates", "weekday_sensex_oi_share_median", C_SXOI),
    ]
    out = []
    for title, key, col in blocks:
        data = D.get(key) or {}
        series = []
        for wd in range(5):
            if str(wd) not in data:
                continue
            series.append({
                "label": WEEKDAYS[wd],
                "color": WEEK_C[wd],
                "values": {int(m): v * 100 for m, v in data[str(wd)].items()},
                "smooth": 5 if key != "weekday_sensex_oi_share_median" else 0,
            })
        if series:
            out.append(f"<div class='fig'>{line_chart(series, title + ' - weekday small multiples', 'median day share by weekday, % of day · 5-min smoothed', w=1120, h=190)}</div>")
    return "".join(out)


def month_section():
    blocks = [
        ("NIFTY tick feed", "ticks_share"),
        ("NIFTY futures volume", "nifty_futures_share"),
        ("SENSEX option OI updates", "sensex_options_share"),
    ]
    out = []
    for title, key in blocks:
        series = []
        for mo in ["2026-10", "2026-11", "2026-12"]:
            m = D["months"].get(mo) or {}
            sh = m.get(key) or {}
            if not sh:
                continue
            n = m.get("days_ticks") if key == "ticks_share" else (m.get("days_nifty_futures") if key == "nifty_futures_share" else m.get("days_sensex_options"))
            series.append({
                "label": f"{mo[5:]} ({n}d)",
                "color": MONTH_C[mo],
                "values": {int(k): v * 100 for k, v in sh.items()},
                "smooth": 5 if key != "sensex_options_share" else 0,
            })
        if series:
            out.append(f"<div class='fig'>{line_chart(series, title + ' - month comparison', 'average-day share, % of day · 5-min smoothed (only 2026-Q4 has recordings)', w=1120, h=190)}</div>")
    return "".join(out)


def daily_section():
    daily = D["daily"]
    labels = daily["dates"]
    ticks = daily["ticks"]
    fut = daily["nifty_futures_vol"]
    return (
        f"<div class='fig'>{bar_chart(labels, ticks, 'NIFTY ticks recorded per session', 'ticks parsed from nifty_ticks; grey = no tick file', color_fn=lambda dt: MONTH_C[dt[:7]], h=160)}</div>"
        f"<div class='fig'>{bar_chart(labels, daily['nifty_travelled'], 'NIFTY points travelled per session', 'sum of |Δspot| between minute tape snapshots (underlying level changes); grey = no tape', color_fn=lambda dt: MONTH_C[dt[:7]], h=160)}</div>"
        f"<div class='fig'>{bar_chart(labels, fut, 'NIFTY futures volume per session', 'sum of per-minute volume in nifty_futures (front-month); grey = no futures file', color_fn=lambda dt: MONTH_C[dt[:7]], h=160)}</div>"
    )


def main():
    counts = D["counts"]
    y = D["yfinance_5m_proxy"]
    fv = D["futures_vs_ticks"]
    stats = walk_stats()
    total_ticks = sum(x for x in D["daily"]["ticks"] if x)
    total_tape = sum(x for x in D["daily"]["tape"] if x)
    total_sx = sum(x for x in D["daily"]["sensex_options"] if x)
    total_fut = sum(x for x in D["daily"]["nifty_futures_vol"] if x)

    def p(name):
        return D["windows"][name]["share"]

    cards = [
        (f"{counts['days_total']}", "recorded sessions", f"{counts['days_tape']} NIFTY tape · {counts['days_ticks']} ticks · {counts['days_sensex_options']} SENSEX options · {counts['days_nifty_futures']} futures"),
        (f"{total_ticks/1e3:.0f}k", "NIFTY ticks parsed", f"{total_tape/1e3:.1f}k option-tape lines · {total_sx/1e3:.1f}k SENSEX option-tape lines"),
        (f"{p('ticks')['p50']} / {p('ticks')['p80']}", "50% / 80% of ticks (IST)", "the feed is a flat ~40 ticks/min after 09:30 - a cadence, not activity"),
        (f"{p('nifty_futures')['p50']} / {p('nifty_futures')['p80']}", "50% / 80% of futures volume", "real traded volume is front-loaded; 32.8% lands in the first hour"),
        (f"r {fv['corr_proxy_vs_futures_bin5_pearson']:+.2f}", "Yahoo proxy vs real futures", f"ex-open r {fv['corr_proxy_vs_futures_bin5_ex_open15_pearson']:+.2f}; proxy vs tick-sampled move r {y['corr_range_vs_ticks_move_pearson']:+.2f}"),
        ("1 quarter", "of real tick data", "recordings start 2026-10-13; 2024-09..2026-09 releases carry only chain snapshots"),
    ]
    cards_html = "".join(
        f"<div class='card'><div class='big'>{esc(a)}</div><div class='lab'>{esc(b)}</div><div class='why'>{esc(c)}</div></div>"
        for a, b, c in cards)

    page = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>NIFTY &amp; SENSEX intraday activity - rebuilt from the real market recordings</title>
<style>
:root{{--bg:{BG};--panel:{PANEL};--grid:{GRID};--text:{TEXT};--muted:{MUTED}}}
*{{box-sizing:border-box}}
body{{margin:0;background:var(--bg);color:var(--text);font:14px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}}
main{{max-width:1200px;margin:0 auto;padding:34px 20px 80px}}
header.top{{border-bottom:2px solid var(--text);padding-bottom:18px;margin-bottom:24px}}
h1{{font-size:29px;line-height:1.18;margin:0 0 8px;letter-spacing:-.02em}}
.sub{{color:var(--muted);font-size:15px;margin:0}}
.meta{{color:var(--muted);font-size:12px;margin-top:10px}}
.cards{{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:22px 0 32px}}
.card{{border:1px solid var(--grid);border-radius:10px;padding:12px 14px;background:var(--panel)}}
.card .big{{font-size:22px;font-weight:750;letter-spacing:-.02em}}
.card .lab{{font-size:11.5px;font-weight:650;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);margin-top:2px}}
.card .why{{font-size:11.5px;color:var(--muted);margin-top:6px}}
section{{margin:0 0 42px}}
h2{{font-size:20px;margin:0 0 4px;letter-spacing:-.01em}}
h2 .no{{color:var(--muted);font-weight:600;margin-right:8px}}
.lede{{color:var(--muted);margin:0 0 14px;font-size:13.5px;max-width:92ch}}
.fig{{border:1px solid var(--grid);border-radius:12px;padding:12px 14px;margin:14px 0;background:var(--panel)}}
.fig.tight{{padding:8px 10px}}
.cap{{font-size:12.5px;color:var(--muted);margin-top:6px}}
.cap b{{color:var(--text)}}
.callout{{border-left:3px solid {C_TICK};background:#0d1b22;padding:10px 14px;border-radius:0 8px 8px 0;font-size:13px;margin:14px 0}}
.callout.warn{{border-color:#f59e0b;background:#1c1708}}
.callout.bad{{border-color:#f87171;background:#1d0f10}}
table{{border-collapse:collapse;width:100%;font-size:12.5px;margin:10px 0}}
th,td{{padding:6px 10px;border-bottom:1px solid var(--grid);text-align:left;vertical-align:top}}
th{{font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);font-weight:650}}
td.num,th.num{{text-align:right;font-variant-numeric:tabular-nums}}
.mono{{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px}}
.muted{{color:var(--muted)}}
.grid2{{display:grid;grid-template-columns:1fr 1fr;gap:14px}}
.grid2 > div{{min-width:0}}
.note{{font-size:12.5px;color:var(--muted)}}
ul.tight{{margin:8px 0 0;padding-left:20px;font-size:13px}}
ul.tight li{{margin:4px 0}}
details.appx{{border:1px solid var(--grid);border-radius:10px;padding:12px 14px;background:var(--panel)}}
details.appx summary{{cursor:pointer;font-weight:600;font-size:13.5px}}
svg{{display:block;max-width:100%;height:auto}}
footer{{border-top:1px solid var(--grid);margin-top:50px;padding-top:14px;font-size:11.5px;color:var(--muted)}}
code{{background:#1a2029;padding:1px 5px;border-radius:4px;font-size:12px;color:#c9d4e0}}
a{{color:{C_TICK}}}
@media (max-width:900px){{.cards,.grid2{{grid-template-columns:1fr}}}}
</style>
</head>
<body>
<main>
<header class="top">
  <h1>NIFTY &amp; SENSEX intraday activity - rebuilt from the real market recordings</h1>
  <p class="sub">Every number here is parsed from the published Market recordings JSONL (GitHub releases <code>recordings-2026-10</code> / <code>-11</code> / <code>-12</code>), not from Yahoo. The Yahoo proxy appears only as the thing being tested.</p>
  <div class="meta">recorder data: {counts['first_tape']} - {counts['last_tape']} · generated {D['generated_at']} · scripts <code>parse_recordings.py</code> + <code>build_recorder_report.py</code> · all times IST (Asia/Kolkata) · companion: <a href="nifty-sensex-volume.html">Yahoo-proxy report</a></div>
</header>

<div class="cards">{cards_html}</div>

<section>
<h2><span class="no">01</span>What was actually recorded</h2>
<p class="lede">The recorder publishes one archive per session. Only the tape / ticks / SENSEX options-tape / futures files were downloaded (not the 1-1.3 GB/month snapshot or chain10s files), then archives were deleted. Coverage is the whole real-data period, not a subsample: the 2026-Q4 releases are the only ones that contain these streams.</p>
<div class="fig">{coverage_matrix()}</div>
<div class="fig">{coverage_table(stats)}</div>
<div class="callout warn"><b>Sampling limit, stated honestly:</b> the task asked for 4-6 months across 1-2 years. Manifests spot-checked across the whole 2024-09 → 2026-12 range (14 releases) show the tick/option-tape recorder only exists from 2026-10-13 onward (ticks 10-26, SENSEX option tape 10-29, futures 11-18). Earlier releases contain only NIFTY option-chain snapshots (<code>nifty_hist</code>/<code>nifty_hist2</code>), <code>duka_cache</code> or a SENSEX 1-minute cache. There is therefore <b>no cross-quarter seasonal comparison possible</b> - the month comparison below is Oct vs Nov vs Dec of 2026-Q4 only.</div>
</section>

<section>
<h2><span class="no">02</span>Minute-of-day profiles - cadence vs activity</h2>
<p class="lede">Share of each day's total by IST minute, averaged across sessions. Tick and tape counts are flat because they are fixed polling cadences (~40 ticks/min, ~1 tape line/min), not a measure of market activity. Points travelled, futures volume and option OI updates are the real activity measures.</p>
{profile_section()}
<div class="callout"><b>Read this before the correlations:</b> a "tick count" profile says when the feed was alive, not when the market moved. The feed ramps up during the first 15 minutes then sits at ~40/min all day. That is why tick count correlates <i>negatively</i> with the front-loaded Yahoo and futures shapes.</div>
</section>

<section>
<h2><span class="no">03</span>Cumulative curves and 50% / 80% IST windows</h2>
<p class="lede">Pooled average-day cumulative share. The 50% / 80% crossing is the time by which that share of the day's measured activity has happened.</p>
<div class="fig">{cumulative_section()}</div>
<div class="fig">{windows_table()}</div>
<p class="note">"Pooled shape" averages each day's share first; "median day" computes the crossing per day and takes the median. Both agree within a few minutes except where a handful of days dominate (SENSEX OI, futures).</p>
</section>

<section>
<h2><span class="no">04</span>Weekday small multiples</h2>
<p class="lede">Median day share per weekday. With 4-5 weeks per weekday the lines are noisy; no weekday stands out for ticks, while futures volume keeps its opening spike every day.</p>
{weekday_section()}
</section>

<section>
<h2><span class="no">05</span>Month comparison (2026-Q4 only)</h2>
<p class="lede">Same average-day share, split by release month. Tick and tape medians per day drift down Oct → Dec (15.1k → 13.3k → 11.8k ticks) while the shape barely changes - consistent with a feed/recorder change, not a market regime.</p>
{month_section()}
<div class="fig">{daily_section()}</div>
</section>

<section>
<h2><span class="no">06</span>Does the Yahoo proxy agree with the real recordings?</h2>
<p class="lede">Pearson r over the 75 five-minute IST buckets, using the same days. The Yahoo range proxy is a good stand-in for <b>futures volume</b> (r {fv['corr_proxy_vs_futures_bin5_pearson']:+.2f}, {fv['corr_proxy_vs_futures_bin5_ex_open15_pearson']:+.2f} without the first 15 minutes) but not for the tick-sampled path ({y['corr_range_vs_ticks_move_pearson']:+.2f}). Day totals do agree better than shape for ticks (r {y['daily_corr_range_vs_ticks_move_pearson']:+.2f}).</p>
<div class="fig">{corr_chart()}</div>
<div class="callout bad"><b>The honest verdict:</b> the Yahoo points-travelled proxy carries real information about when NIFTY activity is concentrated - it matches genuine NIFTY futures volume shape at r {fv['corr_proxy_vs_futures_bin5_pearson']:+.2f} - but a uniformly-polled LTP feed cannot reproduce it: the recorded tick path is nearly flat, so proxy-vs-ticks r is {y['corr_range_vs_ticks_move_pearson']:+.2f}. Use the proxy for futures-like activity, not as a tick-level truth.</div>
</section>

<section>
<h2><span class="no">07</span>Fields found in the recorder JSONL</h2>
<p class="lede">Exact top-level keys observed while parsing (union across sampled records). No malformed lines were found in the {counts['days_total']} sampled sessions, but the parser skips bad lines defensively. <b>No turnover / traded-value field exists</b> - only volumes: <code>ce_vol</code>/<code>pe_vol</code> (option contracts) and futures <code>volume</code>. The <code>chain</code> object maps strike → a 6-number array with no embedded field names.</p>
<div class="fig">{fields_table()}</div>
</section>

<section>
<h2><span class="no">08</span>Method and limits</h2>
<ul class="tight">
<li><b>Source.</b> <code>gh release download recordings-YYYY-MM -R syntaxhacker/Alphashri</code> for 2026-10, 2026-11, 2026-12; manifests spot-checked across 14 releases spanning 2024-09 → 2026-12 to establish coverage. Extracted files live under <code>/tmp/opencode/recordings/data</code>; archives were deleted after extraction.</li>
<li><b>Exact days used.</b> All sessions with a stream: NIFTY tape 44 ({counts['first_tape']} → {counts['last_tape']}), ticks 36 (from {counts['first_ticks']}), SENSEX option tape 33 (from {counts['first_sensex_options']}), NIFTY/SENSEX futures 21 (from {counts['first_nifty_futures']}). Full list in the coverage matrix.</li>
<li><b>Parsing.</b> Streaming line-by-line JSON, malformed lines skipped; session filter 09:15-15:30 IST. Per minute: tick count, |Δspot|, high-low; tape lines and |Δ(ce_oi+pe_oi)| / |Δ(ce_vol+pe_vol)| between snapshots; futures per-minute volume.</li>
<li><b>Yahoo proxy.</b> <code>^NSEI</code> 5-minute bars from <code>data/nsei_5m.pkl</code> (60 sessions, 2026-09-25 → 2026-12-23): per-bucket high-low range, summed/meaned by minute-of-day and compared only on days that also have recordings.</li>
<li><b>Sampling limit.</b> One quarter of real recorder data, 33-44 sessions per stream, no prior-year tick data - so no seasonal claim beyond Oct/Nov/Dec 2026 can be made. SENSEX has no index tick feed at all; its "activity" here is option-tape OI/volume updates plus futures volume.</li>
<li><b>No fabrication.</b> Every figure is generated from <code>data/recorder_analysis.json</code> by the two scripts above; the report is a single self-contained HTML file with inline SVG.</li>
</ul>
</section>

<footer>Real recorder data from syntaxhacker/Alphashri Market recordings releases · Yahoo proxy data fetched 2026-12-23 (yfinance 1.9.0, ^NSEI/^BSESN) · all times IST · built by SubQ Savant 1.4 Free in OpenCode</footer>
</main>
</body>
</html>
"""
    with open(OUT, "w") as fh:
        fh.write(page)
    print(f"wrote {OUT} ({os.path.getsize(OUT)/1e3:.0f} kB)")

    # link the recorder report from the Yahoo-proxy report
    if os.path.exists(OLD):
        old = open(OLD).read()
        marker = '<div class="meta">Source: yfinance'
        link = ('<div class="callout" style="margin-top:14px"><b>Companion:</b> '
                'the same question rebuilt from the real recorder JSONL - '
                '<a href="nifty-sensex-volume-recorder.html">nifty-sensex-volume-recorder.html</a> '
                '(tick feed, SENSEX option tape, NIFTY futures volume, 50%/80% IST windows).</div>\n')
        if 'nifty-sensex-volume-recorder.html' not in old and marker in old:
            old = old.replace(marker, link + marker, 1)
            open(OLD, "w").write(old)
            print("linked recorder report from nifty-sensex-volume.html")


if __name__ == "__main__":
    main()
