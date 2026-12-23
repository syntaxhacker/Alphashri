#!/usr/bin/env python3
"""Build the visualisation-first NIFTY/SENSEX intraday activity report (inline SVG)."""
import html as H
import json
import math
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))
A = json.load(open(os.path.join(HERE, "data", "analysis.json")))
S = A["series"]
FC = A["futures_corr"]
COV = A["coverage"]
FUT = A["futures"]

OUT = os.path.join(HERE, "nifty-sensex-volume.html")

# ---------------------------------------------------------------- palette
INK = "#0f172a"
MUTED = "#64748b"
GRID = "#e2e8f0"
PANEL = "#f8fafc"
BORDER = "#e2e8f0"
NIFTY = "#2563eb"
SENSEX = "#ea580c"
NIFTY_L = "#bfdbfe"
SENSEX_L = "#fed7aa"
SESSION_BG = "#eef2f7"
WD = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
SLOT_MIN = 375


# ---------------------------------------------------------------- svg helpers
def esc(s):
    return H.escape(str(s))


def text(x, y, s, size=11, fill=MUTED, anchor="start", weight=400, extra=""):
    return (f'<text x="{x:.1f}" y="{y:.1f}" font-size="{size}" fill="{fill}" '
            f'text-anchor="{anchor}" font-weight="{weight}"{extra}>{esc(s)}</text>')


def line(x1, y1, x2, y2, stroke=GRID, w=1, dash=None, opacity=1.0):
    d = f' stroke-dasharray="{dash}"' if dash else ""
    return (f'<line x1="{x1:.1f}" y1="{y1:.1f}" x2="{x2:.1f}" y2="{y2:.1f}" '
            f'stroke="{stroke}" stroke-width="{w}" opacity="{opacity}"{d}/>')


def rect(x, y, w, h, fill, rx=0, stroke=None, sw=1, opacity=1.0):
    s = f' stroke="{stroke}" stroke-width="{sw}"' if stroke else ""
    return (f'<rect x="{x:.1f}" y="{y:.1f}" width="{max(w, 0):.1f}" height="{max(h, 0):.1f}" '
            f'fill="{fill}" rx="{rx}" opacity="{opacity}"{s}/>')


def poly(pts, stroke=None, w=1.5, fill="none", dash=None, opacity=1.0):
    d = " ".join(f"{x:.1f},{y:.1f}" for x, y in pts)
    attrs = f'fill="{fill}"'
    if stroke:
        attrs += f' stroke="{stroke}" stroke-width="{w}" stroke-linejoin="round" stroke-linecap="round"'
    if dash:
        attrs += f' stroke-dasharray="{dash}"'
    return f'<polyline points="{d}" {attrs} opacity="{opacity}"/>'


def polygon(pts, fill, opacity=1.0):
    d = " ".join(f"{x:.1f},{y:.1f}" for x, y in pts)
    return f'<polygon points="{d}" fill="{fill}" opacity="{opacity}"/>'


def circle(x, y, r, fill, stroke=None, sw=1):
    s = f' stroke="{stroke}" stroke-width="{sw}"' if stroke else ""
    return f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{r}" fill="{fill}"{s}/>'


def svg(w, h, body, aria):
    return (f'<svg viewBox="0 0 {w} {h}" xmlns="http://www.w3.org/2000/svg" role="img" '
            f'aria-label="{esc(aria)}">{body}</svg>')


def mx(d0, d1, x0, x1):
    return lambda v: x0 + (v - d0) / (d1 - d0) * (x1 - x0)


def my(d0, d1, ybot, ytop):
    return lambda v: ybot - (v - d0) / (d1 - d0) * (ybot - ytop)


def nice_max(v):
    if v <= 0:
        return 1
    mag = 10 ** math.floor(math.log10(v))
    for m in (1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10):
        if v <= m * mag:
            return m * mag
    return 10 * mag


def fmt(v, d=1):
    return f"{v:,.{d}f}"


def hhmm(m):
    m = int(round(m))
    return f"{m // 60:02d}:{m % 60:02d}"


def hhmm_span(a, b):
    return f"{hhmm(a)}\u2013{hhmm(b)}"


def lerp(c1, c2, t):
    a = tuple(int(c1[i:i + 2], 16) for i in (1, 3, 5))
    b = tuple(int(c2[i:i + 2], 16) for i in (1, 3, 5))
    return "#" + "".join(f"{round(a[j] + (b[j] - a[j]) * t):02x}" for j in range(3))


def scale_color(stops, t):
    t = max(0.0, min(1.0, t))
    if t >= 1:
        return stops[-1]
    pos = t * (len(stops) - 1)
    i = int(pos)
    return lerp(stops[i], stops[i + 1], pos - i)


def frame(x0, y0, x1, y1):
    return (line(x0, y1, x1, y1, stroke="#94a3b8", w=1) +
            line(x0, y0, x0, y1, stroke="#94a3b8", w=1))


# ---------------------------------------------------------------- 1. profiles
def x_axis_24h(y, x0, x1, labels=True):
    out = []
    for h in range(0, 25, 2):
        x = mx(0, 1440, x0, x1)(h * 60)
        out.append(line(x, y, x, y + (0 if not labels else 4), stroke="#cbd5e1", w=0.8))
        if labels:
            out.append(text(x, y + 16, f"{h:02d}:00", size=9.5, anchor="middle"))
    return "".join(out)


def profile_panel(x0, y0, w, h, rec, color, title, show_x, yclip=None):
    x1 = x0 + w
    plot_top = y0 + 24
    plot_bot = y0 + h - (22 if show_x else 8)
    prof = rec["profile"]
    maxv = max(p["med_range"] for p in prof)
    ymax = min(nice_max(maxv * 1.08), yclip) if yclip else nice_max(maxv * 1.08)
    X = mx(0, 1440, x0 + 42, x1 - 12)
    Y = my(0, ymax, plot_bot, plot_top)
    clamp = lambda v: min(v, ymax)  # noqa: E731
    out = [text(x0 + 4, y0 + 12, title, size=12, fill=INK, weight=600)]
    # session band + hour grid
    out.append(rect(X(555), plot_top, X(930) - X(555), plot_bot - plot_top, SESSION_BG))
    for hh in range(9, 16):
        x = X(555 + (hh - 9) * 60)
        if X(555) < x < X(930):
            out.append(line(x, plot_top, x, plot_bot, stroke="#dde3ea", w=0.8))
    out.append(line(X(555), plot_top, X(555), plot_bot, stroke="#cbd5e1", w=0.9, dash="2,3"))
    out.append(line(X(930), plot_top, X(930), plot_bot, stroke="#cbd5e1", w=0.9, dash="2,3"))
    # y ticks
    for i in range(4):
        v = ymax * i / 3
        yy = Y(v)
        out.append(line(x0 + 42, yy, x1 - 12, yy, stroke=GRID, w=0.7))
        out.append(text(x0 + 38, yy + 3.5, fmt(v, 0), size=9.5, anchor="end"))
    # area + body line
    pts_r = [(X(p["mod"] + 2.5), Y(clamp(p["med_range"]))) for p in prof]
    out.append(polygon(pts_r + [(pts_r[-1][0], plot_bot), (pts_r[0][0], plot_bot)], color, 0.18))
    out.append(poly(pts_r, stroke=color, w=1.8))
    pts_b = [(X(p["mod"] + 2.5), Y(clamp(p["med_body"]))) for p in prof]
    out.append(poly(pts_b, stroke=color, w=1.2, dash="3,2", opacity=0.9))
    # peak annotation
    pk = max(prof, key=lambda p: p["med_range"])
    px, py = X(pk["mod"] + 2.5), Y(clamp(pk["med_range"]))
    out.append(circle(px, py, 2.6, color))
    lab = f"{hhmm(pk['mod'])} \u00b7 {fmt(pk['med_range'], 0)} pts" + (" (clipped)" if pk["med_range"] > ymax else "")
    anchor = "start" if px < x1 - 150 else "end"
    dx = 8 if anchor == "start" else -8
    out.append(text(px + dx, py - 6, lab, size=9.5, fill=color, anchor=anchor, weight=600))
    # legend
    lx = x1 - 190
    out.append(line(lx, y0 + 8, lx + 16, y0 + 8, stroke=color, w=1.8))
    out.append(text(lx + 21, y0 + 11.5, "median range (H\u2013L)", size=9.5))
    out.append(line(lx + 118, y0 + 8, lx + 134, y0 + 8, stroke=color, w=1.2, dash="3,2"))
    out.append(text(lx + 139, y0 + 11.5, "body |C\u2013O|", size=9.5))
    if show_x:
        out.append(x_axis_24h(plot_bot, x0 + 42, x1 - 12))
    return "".join(out)


def fig_profiles():
    W, H = 1120, 4 * 172 + 16
    body = []
    specs = [("NIFTY_5m", NIFTY, "NIFTY (^NSEI) \u00b7 5-minute bars \u00b7 60 sessions", None),
             ("NIFTY_1h", NIFTY, "NIFTY (^NSEI) \u00b7 1-hour bars \u00b7 728 sessions (2.9 y)", None),
             ("SENSEX_5m", SENSEX, "SENSEX (^BSESN) \u00b7 5-minute bars \u00b7 60 sessions", 200),
             ("SENSEX_1h", SENSEX, "SENSEX (^BSESN) \u00b7 1-hour bars \u00b7 728 sessions (2.9 y)", None)]
    for i, (k, c, t, clip) in enumerate(specs):
        body.append(profile_panel(8, 8 + i * 172, 1104, 164, S[k], c, t, show_x=(i == 3), yclip=clip))
    return svg(W, H, "".join(body), "24-hour IST median range and body profiles for NIFTY and SENSEX, 5m and 1h")


# ---------------------------------------------------------------- 2. concentration
def conc_panel(x0, y0, w, h, name, color):
    x1, y1 = x0 + w, y0 + h
    px0, px1 = x0 + 46, x1 - 14
    py0, py1 = y1 - 34, y0 + 30
    X = mx(0, 1, px0, px1)
    Y = my(0, 1, py0, py1)
    out = [text(x0 + 2, y0 + 14, name, size=12.5, fill=color, weight=700)]
    # frame + ticks
    for f in (0, .25, .5, .75, 1):
        out.append(line(px0, Y(f), px1, Y(f), stroke=GRID, w=0.7))
        out.append(line(X(f), py0, X(f), py0 + 3, stroke="#94a3b8", w=0.8))
        out.append(text(px0 - 8, Y(f) + 3.5, f"{int(f*100)}%", size=9.5, anchor="end"))
        if f > 0:
            out.append(text(X(f), py0 + 15, f"{int(f*100)}%", size=9.5, anchor="middle"))
    out.append(frame(px0, py0, px1, py1))
    out.append(text((px0 + px1) / 2, py0 + 30, "share of session minutes (ranked by activity)", size=9.5, anchor="middle"))
    out.append(text(x0 + 10, (py0 + py1) / 2, "share of movement", size=9.5, anchor="middle",
                    extra=f' transform="rotate(-90 {x0 + 10} {(py0 + py1) / 2})"'))
    out.append(line(X(0), Y(0), X(1), Y(1), stroke="#94a3b8", w=1, dash="3,3"))
    out.append(text(X(0.55), Y(0.55) + 12, "uniform", size=9, fill="#94a3b8", anchor="middle"))
    for lvl in (0.5, 0.8):
        out.append(line(px0, Y(lvl), px1, Y(lvl), stroke=INK, w=0.8, dash="1,3"))
        out.append(text(px1, Y(lvl) - 3, f"{int(lvl*100)}%", size=9, fill=INK, anchor="end"))
    stats = {}
    for interval, dash, wgt in (("1h", None, 2.2), ("5m", "5,3", 1.6)):
        rec = S[f"{name}_{interval}"]
        cc = rec["conc_range_50"]
        cum = cc["cum_curve"]
        n = cc["n_slots"]
        pts = [(X(0), Y(0))] + [(X((i + 1) / n), Y(cum[i])) for i in range(n)]
        out.append(poly(pts, stroke=color, w=wgt, dash=dash))
        for target, ccx in ((0.5, rec["conc_range_50"]), (0.8, rec["conc_range_80"])):
            k = ccx["minutes_needed"]
            out.append(circle(X(k / n), Y(ccx["cum_curve"][k - 1]), 3.2, "#fff", stroke=color, sw=1.6))
            stats[(target, interval)] = f"{k}/{n}"
    out.append(text(px0 + 8, Y(0.95), f"50%: 1h {stats[(0.5, '1h')]} \u00b7 5m {stats[(0.5, '5m')]}", size=9, fill=INK, weight=600))
    out.append(text(px0 + 8, Y(0.87), f"80%: 1h {stats[(0.8, '1h')]} \u00b7 5m {stats[(0.8, '5m')]}", size=9, fill=INK, weight=600))
    lx = px0 + 10
    for i, (interval, dash) in enumerate((("1h", None), ("5m", "5,3"))):
        out.append(line(lx + i * 82, y0 + 14, lx + i * 82 + 18, y0 + 14, stroke=color, w=2, dash=dash))
        out.append(text(lx + i * 82 + 23, y0 + 17.5, f"{interval} bars", size=9.5))
    return "".join(out)


def fig_concentration():
    W, H = 1120, 330
    body = [conc_panel(8, 8, 548, 310, "NIFTY", NIFTY),
            conc_panel(564, 8, 548, 310, "SENSEX", SENSEX)]
    return svg(W, H, "".join(body), "Concentration curves: ranked share of session minutes vs share of movement")


# ---------------------------------------------------------------- 3. weekday small multiples
def fig_weekday():
    W, H = 1120, 250
    out = []
    pw = 208
    for i, wd in enumerate(range(5)):
        x0 = 8 + i * (pw + 8)
        y0, h = 8, 232
        px0, px1 = x0 + 30, x0 + pw - 6
        py0, py1 = y0 + h - 30, y0 + 34
        Y = my(0, 2.1, py0, py1)
        n = next((w["n"] for w in S["NIFTY_1h"]["weekday"] if w["wd"] == wd), 0)
        out.append(text(x0 + 2, y0 + 13, f"{WD[wd]}", size=12, fill=INK, weight=700))
        out.append(text(x0 + 2, y0 + 25, f"n={n} sessions", size=9, fill=MUTED))
        for f in (0, 0.5, 1, 1.5, 2):
            yy = Y(f)
            out.append(line(px0, yy, px1, yy, stroke=GRID if f != 1 else "#94a3b8", w=0.7,
                            dash=None if f != 1 else "2,3"))
            if i == 0:
                out.append(text(px0 - 6, yy + 3.5, f"{f:g}", size=9, anchor="end"))
        slots = sorted({p["mod"] for p in S["NIFTY_1h"]["wd_profile"]})
        bw = (px1 - px0) / len(slots)
        for j, m in enumerate(slots):
            for k, (key, c) in enumerate((("NIFTY_1h", NIFTY), ("SENSEX_1h", SENSEX))):
                v = next((p["rel"] for p in S[key]["wd_profile"] if p["mod"] == m and p["wd"] == wd), 0)
                bx = px0 + j * bw + 2 + k * (bw - 4) / 2
                out.append(rect(bx, Y(v), (bw - 4) / 2 - 1, py0 - Y(v), c, rx=1))
        for j, m in enumerate(slots):
            if j % 2 == 0:
                out.append(text(px0 + (j + 0.5) * bw, py0 + 14, hhmm(m), size=8, anchor="middle"))
        out.append(frame(px0, py0, px1, py1))
    out.append(line(1000, 13, 1016, 13, stroke=NIFTY, w=5))
    out.append(text(1021, 16.5, "NIFTY", size=9.5))
    out.append(line(1060, 13, 1076, 13, stroke=SENSEX, w=5))
    out.append(text(1081, 16.5, "SENSEX", size=9.5))
    out.append(text(1112, 30, "median range / session median", size=8.5, anchor="end"))
    return svg(W, H, "".join(out), "Weekday small multiples of the 1-hour IST activity profile, NIFTY and SENSEX")


# ---------------------------------------------------------------- 4. heatmap
def heat_panel(x0, y0, name, color_lo, color_hi, color):
    w, h = 520, 344
    rec = S[f"{name}_5m"]
    cells = {(c["b"], c["wd"]): c for c in rec["heat_30xwd"]}
    rels = [c["rel"] for c in rec["heat_30xwd"] if c["wd"] < 5]
    vmax = min(max(rels), 3.0)
    capped = max(rels) > vmax
    cw, ch = 74, 20
    gx, gy = x0 + 66, y0 + 46
    out = [text(x0 + 2, y0 + 14, f"{name} \u00b7 5m bars \u00b7 60 sessions", size=12.5, fill=color, weight=700)]
    out.append(text(x0 + 2, y0 + 27, "median range relative to the session median (1.0 = typical 5-min bar)", size=8.8))
    for wd in range(5):
        out.append(text(gx + wd * cw + cw / 2, gy - 6, WD[wd], size=9.5, anchor="middle", weight=600))
    for b in range(13):
        y = gy + b * ch
        start = 555 + b * 30
        lab = hhmm(start) if b < 12 else "15:15*"
        out.append(text(gx - 6, y + ch / 2 + 3.5, lab, size=9, anchor="end"))
        for wd in range(5):
            c = cells.get((b, wd))
            if not c:
                continue
            t = c["rel"] / vmax
            fill = scale_color([color_lo, color_hi], t)
            tx = gx + wd * cw
            out.append(rect(tx + 1, y + 1, cw - 2, ch - 2, fill, rx=2))
            txt_fill = "#fff" if t > 0.62 else INK
            out.append(text(tx + cw / 2, y + ch / 2 + 3.5, f"{c['rel']:.1f}", size=8.8,
                            fill=txt_fill, anchor="middle"))
    out.append(text(gx - 6, gy + 13 * ch + 14, "* last row is 15 min", size=8.5))
    # legend
    lx, ly = gx, gy + 13 * ch + 26
    out.append(text(lx, ly + 4, "0", size=8.5, anchor="end"))
    for i in range(40):
        out.append(rect(lx + i * 4, ly - 6, 4, 8, scale_color([color_lo, color_hi], i / 39)))
    out.append(text(lx + 164, ly + 4, f"{fmt(vmax, 1)}{'+' if capped else ''}", size=8.5))
    return "".join(out)


def fig_heatmap():
    body = [heat_panel(8, 8, "NIFTY", "#eff6ff", "#1d4ed8", NIFTY),
            heat_panel(564, 8, "SENSEX", "#fff7ed", "#c2410c", SENSEX)]
    return svg(1120, 380, "".join(body), "Volatility heatmap: 30-minute bucket by weekday, relative median range")


# ---------------------------------------------------------------- 5. realized vol
def fig_rv():
    W, H = 1120, 240
    x0, y0, w, h = 8, 8, 1104, 224
    px0, px1 = x0 + 52, x0 + w - 14
    py0, py1 = y0 + h - 34, y0 + 34
    prof = S["NIFTY_1h"]["profile"]
    slots = [p["mod"] for p in prof]
    vals = {k: [next(p["rms_ret_bps_sqrtmin"] for p in S[k]["profile"] if p["mod"] == m) for m in slots]
            for k in ("NIFTY_1h", "SENSEX_1h")}
    vmax = nice_max(max(max(v) for v in vals.values()) * 1.15)
    Y = my(0, vmax, py0, py1)
    out = [text(x0 + 2, y0 + 14, "Realized volatility per \u221aminute by IST slot \u00b7 2-year 1h sample",
                size=12.5, fill=INK, weight=700)]
    out.append(text(x0 + 2, y0 + 27, "RMS of 1-hour log returns rescaled to \u221aminute (bps/\u221amin) \u2014 duration-fair, unlike raw range", size=8.8))
    for f in (0, .25, .5, .75, 1):
        yy = Y(vmax * f)
        out.append(line(px0, yy, px1, yy, stroke=GRID, w=0.7))
        out.append(text(px0 - 6, yy + 3.5, fmt(vmax * f, 1), size=9, anchor="end"))
    bw = (px1 - px0) / len(slots)
    for j, m in enumerate(slots):
        for k, (key, c) in enumerate((("NIFTY_1h", NIFTY), ("SENSEX_1h", SENSEX))):
            v = vals[key][j]
            bx = px0 + j * bw + 14 + k * (bw - 28) / 2
            out.append(rect(bx, Y(v), (bw - 28) / 2 - 2, py0 - Y(v), c, rx=2))
            out.append(text(bx + (bw - 28) / 4 - 1, Y(v) - 5, fmt(v, 1), size=9, anchor="middle", fill=c, weight=600))
        out.append(text(px0 + (j + 0.5) * bw, py0 + 15, hhmm(m), size=9.5, anchor="middle"))
    out.append(frame(px0, py0, px1, py1))
    out.append(line(880, 14, 896, 14, stroke=NIFTY, w=5)); out.append(text(901, 17.5, "NIFTY", size=9.5))
    out.append(line(950, 14, 966, 14, stroke=SENSEX, w=5)); out.append(text(971, 17.5, "SENSEX", size=9.5))
    return svg(W, H, "".join(out), "Realized volatility per square-root minute by IST hourly slot")


# ---------------------------------------------------------------- 6. ramp
def fig_ramp():
    W, H = 1120, 268
    x0, y0, w = 8, 8, 1104
    px0, px1 = x0 + 120, x0 + w - 20
    rows = [("first15", "first 15 min"), ("first30", "first 30 min"), ("first60", "first 60 min"),
            ("last15", "last 15 min"), ("last30", "last 30 min"), ("last60", "last 60 min")]
    recs = {"NIFTY": S["NIFTY_5m"], "SENSEX": S["SENSEX_5m"]}
    smax = max(max(recs["NIFTY"]["ramp"][k]["share"] for k in recs["NIFTY"]["ramp"]),
               max(recs["SENSEX"]["ramp"][k]["share"] for k in recs["SENSEX"]["ramp"])) * 1.15
    X = mx(0, 1, px0, px1)
    out = [text(x0 + 2, y0 + 14, "Open vs close ramp \u00b7 share of the day's summed range \u00b7 5m bars, 60 sessions",
                size=12.5, fill=INK, weight=700)]
    out.append(text(x0 + 2, y0 + 27, "grey tick = share expected if activity were uniform in time", size=8.8))
    rh = 32
    for i, (key, lab) in enumerate(rows):
        yy = y0 + 40 + i * rh
        out.append(text(px0 - 10, yy + 13, lab, size=10, anchor="end", fill=INK))
        for k, (nm, c) in enumerate((("NIFTY", NIFTY), ("SENSEX", SENSEX))):
            v = recs[nm]["ramp"][key]["share"]
            u = recs[nm]["ramp"][key]["uniform"]
            by = yy + 2 + k * 14
            out.append(rect(px0, by, X(v) - px0, 11, c, rx=2))
            out.append(line(X(u), by - 1, X(u), by + 12, stroke="#94a3b8", w=2))
            star = " *" if (nm == "NIFTY" and key in ("last15", "last30")) else ""
            out.append(text(X(v) + 5, by + 9.5, f"{v*100:.1f}%{star}", size=9, fill=c, weight=600))
        out.append(text(px1 + 2, yy + 13, "", size=9))
    out.append(line(px0, y0 + 40 + len(rows) * rh - 6, px1, y0 + 40 + len(rows) * rh - 6, stroke="#94a3b8", w=1))
    for f in (0, .1, .2, .3):
        out.append(text(X(f), y0 + 40 + len(rows) * rh + 8, f"{f*100:.0f}%", size=9, anchor="middle"))
    out.append(line(830, 14, 846, 14, stroke=NIFTY, w=5)); out.append(text(851, 17.5, "NIFTY", size=9.5))
    out.append(line(900, 14, 916, 14, stroke=SENSEX, w=5)); out.append(text(921, 17.5, "SENSEX", size=9.5))
    out.append(text(970, 17.5, "* NIFTY 5m close bars partly stale", size=9, fill="#b45309"))
    return svg(W, H, "".join(out), "Open and close ramp shares of daily movement, NIFTY and SENSEX")


# ---------------------------------------------------------------- 7. scatter + corr
def fig_scatter():
    W, H = 1120, 380
    x0, y0, w, h = 8, 8, 700, 364
    px0, px1 = x0 + 56, x0 + w - 16
    py0, py1 = y0 + h - 62, y0 + 48
    fc = FC["NIFTY_5m"]["range"]
    xs, ys = fc["shape_volume"], fc["shape_proxy"]
    xmax = nice_max(max(xs) * 1.05)
    ymax = nice_max(max(ys) * 1.05)
    X = mx(0, xmax, px0, px1)
    Y = my(0, ymax, py0, py1)
    out = [text(x0 + 2, y0 + 14, "NIFTY 5m range proxy vs real NIFTY futures volume \u00b7 23 overlapping sessions",
                size=12.5, fill=INK, weight=700)]
    out.append(text(x0 + 2, y0 + 27, "each dot = one 5-minute IST bucket (mean over days) \u00b7 colour = time of day", size=8.8))
    for f in (0, .25, .5, .75, 1):
        yy = Y(ymax * f)
        out.append(line(px0, yy, px1, yy, stroke=GRID, w=0.7))
        out.append(text(px0 - 6, yy + 3.5, fmt(ymax * f, 0), size=9, anchor="end"))
        xx = X(xmax * f)
        out.append(line(xx, py0, xx, py0 + 3, stroke="#94a3b8", w=0.8))
        out.append(text(xx, py0 + 15, f"{xmax * f:,.0f}", size=9, anchor="middle"))
    out.append(frame(px0, py0, px1, py1))
    out.append(text((px0 + px1) / 2, py0 + 46, "mean futures volume per 5-min bucket (source units)", size=9.5, anchor="middle"))
    out.append(text(x0 + 12, (py0 + py1) / 2, "mean NIFTY range (pts)", size=9.5, anchor="middle",
                    extra=f' transform="rotate(-90 {x0 + 12} {(py0 + py1) / 2})"'))
    # regression
    n = len(xs)
    mxv, myv = sum(xs) / n, sum(ys) / n
    b = sum((x - mxv) * (y - myv) for x, y in zip(xs, ys)) / sum((x - mxv) ** 2 for x in xs)
    a = myv - b * mxv
    out.append(line(X(0), Y(a), X(xmax), Y(a + b * xmax), stroke="#94a3b8", w=1.4, dash="4,3"))
    slots = [p["mod"] for p in S["NIFTY_5m"]["profile"]]
    for i, (x, y) in enumerate(zip(xs, ys)):
        t = i / (len(xs) - 1)
        c = scale_color(["#0ea5e9", "#94a3b8", "#f97316"], t) if t < .5 else scale_color(["#94a3b8", "#f97316"], (t - .5) * 2)
        out.append(circle(X(x), Y(y), 3.6, c, stroke="#fff", sw=0.8))
    out.append(text(px1 - 8, py0 - 12, f"Pearson r = {fc['pearson_shape']:.2f}   Spearman \u03c1 = {fc['spearman_shape']:.2f}",
                    size=11, fill=INK, weight=700, anchor="end"))
    for i, (lab, t) in enumerate((("09:15", 0), ("12:15", .5), ("15:25", 1))):
        c = scale_color(["#0ea5e9", "#94a3b8"], t) if t <= .5 else scale_color(["#94a3b8", "#f97316"], (t - .5) * 2)
        out.append(circle(px0 + 6 + i * 74, py0 + 32, 3.6, c))
        out.append(text(px0 + 13 + i * 74, py0 + 35.5, lab, size=9))
    # ---- corr bars
    bx0 = x0 + w + 8
    bw = 1120 - bx0 - 8
    out.append(text(bx0 + 2, y0 + 14, "Proxy vs futures-volume correlation", size=12.5, fill=INK, weight=700))
    out.append(text(bx0 + 2, y0 + 27, "shape = 75/7 bucket means \u00b7 within-day = day-demeaned bars", size=8.8))
    groups = [("Pearson (shape)", "pearson_shape"), ("Spearman (shape)", "spearman_shape"),
              ("Pearson (within day)", "pearson_within_day"), ("Pearson (day totals)", "day_totals")]
    series = [("NIFTY 5m", "NIFTY_5m", NIFTY), ("SENSEX 5m", "SENSEX_5m", SENSEX), ("NIFTY 1h", "NIFTY_1h", "#93c5fd")]
    gx0 = bx0 + 136
    gx1 = bx0 + bw - 46
    GX = mx(0, 1, gx0, gx1)
    for f in (0, .5, 1):
        out.append(line(GX(f), y0 + 44, GX(f), y0 + 44 + len(groups) * 66, stroke=GRID, w=0.7))
        out.append(text(GX(f), y0 + 44 + len(groups) * 66 + 14, f"{f:.1f}", size=9, anchor="middle"))
    for gi, (glab, gkey) in enumerate(groups):
        yy = y0 + 44 + gi * 66
        out.append(text(gx0 - 8, yy + 24, glab, size=9.5, anchor="end", fill=INK))
        for si, (slab, skey, c) in enumerate(series):
            src = FC[skey]
            v = src["day_totals"]["pearson"] if gkey == "day_totals" else src["range"][gkey]
            by = yy + si * 13
            out.append(rect(gx0, by, GX(v) - gx0, 10, c, rx=2))
            out.append(text(max(GX(v), gx0) + 5, by + 8.5, f"{v:.2f}", size=8.8, fill=c, weight=600))
    for si, (slab, skey, c) in enumerate(series):
        out.append(rect(bx0 + 2 + si * 98, y0 + 44 + len(groups) * 66 + 34, 9, 9, c, rx=2))
        out.append(text(bx0 + 15 + si * 98, y0 + 44 + len(groups) * 66 + 42, slab, size=8.8))
    return svg(W, H, "".join(out), "Scatter of NIFTY 5m range vs futures volume and correlation bars")


# ---------------------------------------------------------------- 8. seasonal
def season_panel(x0, y0, name, color):
    w = 536
    px0, px1 = x0 + 52, x0 + w - 10
    py0, py1 = y0 + 176, y0 + 40
    rec = S[f"{name}_1h"]
    months = rec["seasonal_month"]
    vmax = nice_max(max(m["median_daily_range"] for m in months) * 1.12)
    Y = my(0, vmax, py0, py1)
    out = [text(x0 + 2, y0 + 14, f"{name} \u00b7 median daily range by calendar month", size=12.5, fill=color, weight=700)]
    out.append(text(x0 + 2, y0 + 27, "2-year 1h sample \u00b7 n sessions under each month", size=8.8))
    out.append(line(px0, py0, px1, py0, stroke="#94a3b8", w=1))
    lo = min(m["median_daily_range"] for m in months)
    bw = (px1 - px0) / 12
    for i, m in enumerate(months):
        v = m["median_daily_range"]
        c = color if v > lo * 1.1 else "#cbd5e1"
        bx = px0 + i * bw + 4
        out.append(rect(bx, Y(v), bw - 8, py0 - Y(v), c, rx=2))
        out.append(text(bx + (bw - 8) / 2, Y(v) - 4, f"{v:.0f}", size=8.5, anchor="middle", fill=INK))
        out.append(text(bx + (bw - 8) / 2, py0 + 13, ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"][i],
                        size=9.5, anchor="middle", weight=600))
        out.append(text(bx + (bw - 8) / 2, py0 + 24, str(m["n"]), size=8, anchor="middle", fill=MUTED))
    return "".join(out)


def fig_seasonal():
    body = [season_panel(8, 8, "NIFTY", NIFTY), season_panel(564, 8, "SENSEX", SENSEX)]
    return svg(1120, 230, "".join(body), "Median daily range by calendar month, NIFTY and SENSEX")


def fig_monthly_ts():
    W, H = 1120, 150
    x0, y0, w, h = 8, 8, 1104, 134
    px0, px1 = x0 + 52, x0 + w - 14
    py0, py1 = y0 + h - 30, y0 + 34
    data = {}
    for name in ("NIFTY", "SENSEX"):
        ts = S[f"{name}_1h"]["monthly_ts"]
        base = sorted(t["median_daily_range"] for t in ts)[len(ts) // 2]
        data[name] = [(t["ym"], t["median_daily_range"] / base * 100) for t in ts]
    labels = [d[0] for d in data["NIFTY"]]
    vmax = 160
    Y = my(0, vmax, py0, py1)
    X = mx(0, len(labels) - 1, px0, px1)
    out = [text(x0 + 2, y0 + 14, "Monthly activity over the 2-year sample \u00b7 median daily range indexed to each index's median (=100)",
                size=12.5, fill=INK, weight=700)]
    for f in (0, 50, 100, 150):
        yy = Y(f)
        out.append(line(px0, yy, px1, yy, stroke=GRID if f != 100 else "#94a3b8", w=0.7,
                        dash=None if f != 100 else "2,3"))
        out.append(text(px0 - 6, yy + 3.5, str(f), size=9, anchor="end"))
    for name, c in (("NIFTY", NIFTY), ("SENSEX", SENSEX)):
        pts = [(X(i), Y(v)) for i, (_, v) in enumerate(data[name])]
        out.append(poly(pts, stroke=c, w=1.7))
        for x, y in pts:
            out.append(circle(x, y, 2.2, c))
    for i, lab in enumerate(labels):
        if lab.endswith("-01") or i == 0:
            out.append(text(X(i), py0 + 14, lab[:4], size=9, anchor="middle"))
    out.append(line(930, 14, 946, 14, stroke=NIFTY, w=3)); out.append(text(951, 17.5, "NIFTY", size=9.5))
    out.append(line(1000, 14, 1016, 14, stroke=SENSEX, w=3)); out.append(text(1021, 17.5, "SENSEX", size=9.5))
    return svg(W, H, "".join(out), "Monthly median daily range over the 2-year sample, indexed")


# ---------------------------------------------------------------- 9. top slots table
def top_table(name):
    rec = S[f"{name}_1h"]
    rows = []
    for i, t in enumerate(rec["top_slots"][:7]):
        lab = hhmm(t["mod"]) + ("*" if t["mod"] == 915 else "")
        rows.append(f"<tr><td class='num'>{i+1}</td><td class='mono'>{lab}</td>"
                    f"<td class='num'>{fmt(t['med_range'],0)}</td><td class='num'>{t['share']*100:.1f}%</td></tr>")
    return ("<table><thead><tr><th class='num'>#</th><th>IST slot</th><th class='num'>median range</th>"
            f"<th class='num'>share</th></tr></thead><tbody>{''.join(rows)}</tbody></table>")


# ---------------------------------------------------------------- 10. coverage table
def coverage_table():
    rows = []
    for c in COV:
        idx = "NIFTY" if c["slug"] == "nsei" else "SENSEX"
        rows.append(
            f"<tr><td><b>{idx}</b> <span class='muted'>{c['ticker']}</span></td><td class='mono'>{c['interval']}</td>"
            f"<td class='mono'>{c['requested_period']}</td>"
            f"<td class='mono'>{c['first'][:16]}</td><td class='mono'>{c['last'][:16]}</td>"
            f"<td class='num'>{c['days_covered']}</td><td class='num'>{c['bars']:,}</td>"
            f"<td class='num'>{int(c['volume_sum']):,}</td></tr>")
    return ("<table><thead><tr><th>Index</th><th>Bar</th><th>Requested</th><th>First bar (IST)</th>"
            "<th>Last bar (IST)</th><th class='num'>Sessions</th><th class='num'>Bars</th>"
            f"<th class='num'>\u03a3 Volume</th></tr></thead><tbody>{''.join(rows)}</tbody></table>")


# ---------------------------------------------------------------- appendix svg
def appendix_svg():
    path = os.path.join(HERE, "archive", "nifty-sensex-volume-v1.html")
    if not os.path.exists(path):
        return "<p class='muted'>old illustration not found</p>"
    src = open(path, encoding="utf-8").read()
    m = re.search(r'<svg[^>]*aria-label="SENSEX futures 1m volume[^"]*"[^>]*>.*?</svg>', src, re.S)
    return m.group(0) if m else "<p class='muted'>old illustration not found</p>"


# ---------------------------------------------------------------- assemble
def rng(rec):
    return rec["first"][:16].replace("T", " "), rec["last"][:16].replace("T", " ")


n5_rv = S["NIFTY_5m"]["avg_daily_rv_pct"]
n1_rv = S["NIFTY_1h"]["avg_daily_rv_pct"]
c50 = S["NIFTY_1h"]["conc_range_50"]
c80 = S["NIFTY_1h"]["conc_range_80"]
c80s = S["SENSEX_1h"]["conc_range_80"]


def run_windows(runs):
    return " + ".join(hhmm_span(x["start"], min(x["end"] + 60, 930)) for x in runs)


run50 = run_windows(c50["runs"])
run80 = run_windows(c80["runs"])
run80s = run_windows(c80s["runs"])
fc5 = FC["NIFTY_5m"]["range"]
fcs = FC["SENSEX_5m"]["range"]

cards = [
    ("0", "index volume on Yahoo", f"verified on all {sum(c['bars'] for c in COV):,} bars \u2014 no volume exists for ^NSEI/^BSESN"),
    (f"{fc5['pearson_shape']:.2f}", "proxy vs futures volume", f"Pearson r of the 5m shape across 75 buckets, 23 overlapping sessions (Spearman \u03c1 {fc5['spearman_shape']:.2f})"),
    (f"{S['NIFTY_1h']['top_slots'][0]['share']*100:.0f}%", "of NIFTY activity in the first hour", "09:15\u201310:15 bar share of duration-normalized activity, 2-year 1h sample"),
    ("3/7", "hourly slots carry 50%", f"{run50} \u2014 80% needs 6/7 (NIFTY) or 5/7 (SENSEX)"),
    ("Jul\u2013Sep", "quietest months", f"median daily range {min(m['median_daily_range'] for m in S['NIFTY_1h']['seasonal_month']):.0f} pts vs {max(m['median_daily_range'] for m in S['NIFTY_1h']['seasonal_month']):.0f} at the peak"),
]

CSS = """
:root{--ink:#0f172a;--muted:#64748b;--border:#e2e8f0;--nifty:#2563eb;--sensex:#ea580c}
*{box-sizing:border-box}
body{margin:0;background:#fff;color:var(--ink);font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
main{max-width:1200px;margin:0 auto;padding:36px 20px 80px}
header.top{border-bottom:2px solid var(--ink);padding-bottom:18px;margin-bottom:26px}
h1{font-size:30px;line-height:1.2;margin:0 0 8px;letter-spacing:-.02em}
.sub{color:var(--muted);font-size:15px;margin:0}
.meta{color:var(--muted);font-size:12px;margin-top:10px}
.cards{display:grid;grid-template-columns:repeat(5,1fr);gap:10px;margin:24px 0 34px}
.card{border:1px solid var(--border);border-radius:10px;padding:12px 14px;background:#f8fafc}
.card .big{font-size:22px;font-weight:750;letter-spacing:-.02em}
.card .lab{font-size:11.5px;font-weight:650;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);margin-top:2px}
.card .why{font-size:11.5px;color:var(--muted);margin-top:6px}
section{margin:0 0 44px}
h2{font-size:20px;margin:0 0 4px;letter-spacing:-.01em}
h2 .no{color:var(--muted);font-weight:600;margin-right:8px}
.lede{color:var(--muted);margin:0 0 14px;font-size:13.5px;max-width:90ch}
.fig{border:1px solid var(--border);border-radius:12px;padding:14px;margin:14px 0;background:#fff}
.cap{font-size:12.5px;color:var(--muted);margin-top:6px}
.cap b{color:var(--ink)}
.callout{border-left:3px solid var(--nifty);background:#eff6ff;padding:10px 14px;border-radius:0 8px 8px 0;font-size:13px;margin:14px 0}
.callout.warn{border-color:#d97706;background:#fffbeb}
table{border-collapse:collapse;width:100%;font-size:12.5px;margin:10px 0}
th,td{padding:6px 10px;border-bottom:1px solid var(--border);text-align:left;vertical-align:top}
th{font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);font-weight:650}
td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}
.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px}
.muted{color:var(--muted)}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:16px}
.grid2 > div{min-width:0}
.note{font-size:12.5px;color:var(--muted)}
ul.tight{margin:8px 0 0;padding-left:20px;font-size:13px}
ul.tight li{margin:4px 0}
details.appx{border:1px solid var(--border);border-radius:10px;padding:12px 14px}
details.appx summary{cursor:pointer;font-weight:600;font-size:13.5px}
svg{display:block;max-width:100%;height:auto}
footer{border-top:1px solid var(--border);margin-top:50px;padding-top:14px;font-size:11.5px;color:var(--muted)}
code{background:#f1f5f9;padding:1px 5px;border-radius:4px;font-size:12px}
"""

HTML = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>NIFTY &amp; SENSEX \u2014 intraday activity (rebuilt on a 2-year Yahoo sample)</title>
<style>{CSS}</style>
</head>
<body>
<main>
<header class="top">
  <h1>NIFTY &amp; SENSEX \u2014 when does the Indian session actually move?</h1>
  <p class="sub">A rebuild on a much larger Yahoo Finance sample: 5-minute bars for 60 sessions and 1-hour bars for 728 sessions per index, all in IST.</p>
  <div class="meta">Source: yfinance 1.9.0 \u00b7 <code>^NSEI</code> \u00b7 <code>^BSESN</code> \u00b7 fetched 2026-12-23 \u00b7 report built by SubQ Savant 1.4 Free in OpenCode \u00b7 all times IST (Asia/Kolkata)</div>
</header>

<div class="cards">
{''.join(f'<div class="card"><div class="big">{b}</div><div class="lab">{l}</div><div class="why">{w}</div></div>' for b, l, w in cards)}
</div>

<section>
<h2><span class="no">01</span>Data actually returned</h2>
<p class="lede">Yahoo was reachable from here. Each request was fetched with retry/backoff; the table records what came back, not what was asked for.</p>
<div class="fig">
{coverage_table()}
<div class="cap">Requested <span class="mono">60d</span>/<span class="mono">730d</span>; Yahoo returned <b>60 sessions</b> of 5m bars and <b>728 sessions spanning 2024-01-09 \u2192 2026-12-23</b> for 1h (more calendar time than the 730d request \u2014 recorded as returned). Saved under <span class="mono">data/*.pkl</span>.</div>
</div>
<div class="callout warn"><b>Index volume is zero on Yahoo.</b> The Volume column is <b>0</b> on every one of the {sum(c['bars'] for c in COV):,} bars (NIFTY 5m 4,497; NIFTY 1h 5,084; SENSEX 5m 4,497; SENSEX 1h 5,087). Nothing in this report is volume for an index \u2014 every activity number is a price-based proxy, stated as such.</div>
</section>

<section>
<h2><span class="no">02</span>Activity proxies per 24h IST clock</h2>
<p class="lede">Median bar range (H\u2013L, area) and median body |C\u2013O| (dashed line) per time-of-day slot. Activity lives only inside the shaded 09:15\u201315:30 session, so the 24h axis is the honest frame: the session is a quarter of the clock.</p>
<div class="fig">
{fig_profiles()}
<div class="cap">Same shape at both granularities: a sharp open burst that decays by ~11:00, a mild lift into the close. NIFTY 5m bars at 15:15\u201315:20 are stale (53%/78% zero-range) and are excluded from the medians \u2014 the 2-year 1h panel is the trustworthy close view. SENSEX 5m y-axis is clipped at 200 pts (the 15:20 bar is 357).</div>
</div>
</section>

<section>
<h2><span class="no">03</span>Concentration of movement</h2>
<p class="lede">Slots ranked by activity (median range per \u221aminute). The curve answers: how few minutes of the session carry half of the movement?</p>
<div class="fig">
{fig_concentration()}
<div class="cap"><b>2-year 1h:</b> NIFTY 50% after 3 of 7 slots ({run50}), 80% after 6 of 7 (all but 12:15). SENSEX: same 50% set, 80% after 5 of 7 ({run80s}). <b>5m:</b> NIFTY 50% after {S['NIFTY_5m']['conc_range_50']['minutes_needed']} of 75 slots, 80% after {S['NIFTY_5m']['conc_range_80']['minutes_needed']} \u2014 front-loaded at both granularities.</div>
</div>
</section>

<section>
<h2><span class="no">04</span>Open ramp vs close ramp</h2>
<div class="fig">
{fig_ramp()}
<div class="cap">On 5m bars the opening 30 min is ~2\u00d7 its uniform share of daily movement for both indices; the SENSEX close also ramps (last 30 min 16.9%). NIFTY's 5m close is underestimated by stale bars \u2014 on the 2-year 1h data the final 15 min still carries 6.2% of movement vs 4.0% uniform.</div>
</div>
</section>

<section>
<h2><span class="no">05</span>Weekday split</h2>
<p class="lede">Five-weekday profile, normalized to each index's own session median so blue and orange are directly comparable. One Saturday session exists in the sample (n=1) and is excluded.</p>
<div class="fig">
{fig_weekday()}
<div class="cap">Weekdays are remarkably flat: median daily range NIFTY 496\u2013535 pts, SENSEX 1,561\u20131,778 pts across Mon\u2013Fri. The intraday shape repeats identically every weekday \u2014 no single day owns the open or the close. The 15:15 bar is 15 minutes, hence its low bars.</div>
</div>
</section>

<section>
<h2><span class="no">06</span>Volatility heatmap \u00b7 30-min \u00d7 weekday</h2>
<p class="lede">Median 5m range per 30-minute block and weekday, divided by the session median (1.0 = a typical 5-minute bar).</p>
<div class="fig">
{fig_heatmap()}
<div class="cap">The open block is 2\u20133\u00d7 a typical bar on every weekday for both indices; the mid-day blocks sit near or below 1.0. Weekday columns are near-identical \u2014 the time-of-day effect dwarfs the weekday effect. The NIFTY 15:15 row understates the close (stale bars); SENSEX's last row is erratic.</div>
</div>
</section>

<section>
<h2><span class="no">07</span>Realized volatility per \u221aminute</h2>
<div class="fig">
{fig_rv()}
<div class="cap">Duration-fair realized vol (RMS of 1h log returns \u221aminute): NIFTY \u2248 {next(p['rms_ret_bps_sqrtmin'] for p in S['NIFTY_1h']['profile'] if p['mod'] == 555):.1f} bps/\u221amin at the open vs {min(p['rms_ret_bps_sqrtmin'] for p in S['NIFTY_1h']['profile']):.1f} at the quietest slot. Average daily realized vol: NIFTY {n1_rv:.2f}% (2y 1h), SENSEX {S['SENSEX_1h']['avg_daily_rv_pct']:.2f}%. The 15:15 bar is 15 min, normalized accordingly.</div>
</div>
</section>

<section>
<h2><span class="no">08</span>Does the proxy track real volume?</h2>
<p class="lede">Cross-check against genuine NIFTY futures 1-minute volume already on disk (23 sessions, 2026-11-16 \u2192 2026-12-17, 8,625 minutes). If the range proxy is honest, its minute-of-day shape should follow the real volume shape on the overlapping days.</p>
<div class="fig">
{fig_scatter()}
<div class="cap"><b>Validated for NIFTY:</b> shape r = {fc5['pearson_shape']:.2f} (Spearman {fc5['spearman_shape']:.2f}), within-day r = {fc5['pearson_within_day']:.2f}, daily totals r = {FC['NIFTY_5m']['day_totals']['pearson']:.2f}. SENSEX is weaker as expected (r = {fcs['pearson_shape']:.2f}, \u03c1 = {fcs['spearman_shape']:.2f}) \u2014 it is a different index from the NIFTY futures. The 1h shape uses only 7 buckets, so treat it as weak evidence; its day-total r = {FC['NIFTY_1h']['day_totals']['pearson']:.2f}.</div>
</div>
</section>

<section>
<h2><span class="no">09</span>Monthly and seasonal variation</h2>
<div class="fig">
{fig_seasonal()}
<div class="cap">Every calendar month has n = 56\u201368 sessions (2.9 years), so the July\u2013September dip is not a small-sample artefact \u2014 for NIFTY the median daily range falls to ~{min(m['median_daily_range'] for m in S['NIFTY_1h']['seasonal_month']):.0f} pts from ~{max(m['median_daily_range'] for m in S['NIFTY_1h']['seasonal_month']):.0f} in the active months.</div>
</div>
<div class="fig">
{fig_monthly_ts()}
<div class="cap">Month-by-month view of the same data: the summer lull recurs each year rather than coming from a single episode.</div>
</div>
</section>

<section>
<h2><span class="no">10</span>Top activity slots</h2>
<div class="grid2">
<div class="fig"><b style="font-size:13px">NIFTY \u00b7 1h slots (2-year sample)</b>{top_table("NIFTY")}
<div class="cap">* 15-minute bar. Share = slot's part of duration-normalized activity.</div></div>
<div class="fig"><b style="font-size:13px">SENSEX \u00b7 1h slots (2-year sample)</b>{top_table("SENSEX")}
<div class="cap">Same ranking, same shape.</div></div>
</div>
</section>

<section>
<h2><span class="no">11</span>Methodology &amp; caveats</h2>
<ul class="tight">
<li><b>Proxies, not volume.</b> Yahoo carries no volume for indices, so activity is measured as bar range (H\u2013L), body |C\u2013O|, bar-to-bar |\u0394C| and realized volatility. None of these is presented as volume anywhere in this report.</li>
<li><b>Barbed wire on the close.</b> NIFTY 5m bars at 15:15 and 15:20 are zero-range 53%/78% of the time \u2014 stale prints, excluded from medians. SENSEX 5m has no zero bars but its close is erratic (15:20 median range 357 pts) \u2014 treat 5m close detail with care; the 2-year 1h panel is the stable view. 1h bars have 3\u20135 zero-range bars in 5,000.</li>
<li><b>1h granularity.</b> Only 7 slots per session (the last is 15 min), so 1h concentration and correlation numbers are coarse; they are quoted as such and never over-interpreted.</li>
<li><b>Futures cross-check.</b> The NIFTY futures pkl is a 23-session sample from a different instrument (futures, with real volume) \u2014 it validates the shape, not the level. Correlation uses bucket means; within-day uses day-demeaned bars.</li>
<li><b>Timezone.</b> All slot arithmetic is IST wall-clock (Asia/Kolkata); every session is 09:15\u201315:30 inclusive.</li>
<li><b>No fabrication.</b> Every number in this report is read from the pickled Yahoo frames under <span class="mono">data/</span> or the futures pkl; the scripts are <span class="mono">fetch_yf_indices.py</span>, <span class="mono">analyze_indices.py</span> and <span class="mono">build_report.py</span>.</li>
</ul>
</section>

<section>
<h2><span class="no">A</span>Appendix \u2014 the old single-session illustration</h2>
<details class="appx" open>
<summary>SENSEX futures 1m volume, 2026-12-22 (n = 1 session, illustrative only \u2014 kept from the previous report, not used for any statistic)</summary>
<div style="margin-top:10px">{appendix_svg()}</div>
<div class="cap">This is the only locally available true SENSEX volume: one session. It is shown for continuity only; no median, window or generalisation is computed from it.</div>
</details>
</section>

<footer>
yfinance 1.9.0 data fetched 2026-12-23 \u00b7 NIFTY = ^NSEI, SENSEX = ^BSESN \u00b7 futures reference: reports/NIFTY_OPEN_CLOSE_EDA/data/futures_1m.pkl \u00b7 generated by build_report.py \u00b7 all figures inline SVG, no external assets.
</footer>
</main>
</body>
</html>
"""

with open(OUT, "w", encoding="utf-8") as fh:
    fh.write(HTML)
print(f"wrote {OUT}  ({len(HTML):,} chars)")
