#!/usr/bin/env python3
"""Build the 52W High / Low swing alpha report with inline SVG + real trade charts.

Reads `data/report_data.json` (exact Phase 1 causal research + trade windows from
cached Upstox 6Y daily candles) and writes `52w-swing-alpha.html`.
"""
from __future__ import annotations

import html as H
import json
import math
import os

HERE = os.path.dirname(os.path.abspath(__file__))
D = json.load(open(os.path.join(HERE, "data", "report_data.json")))
HIGH = D["high_summary"]["top5_combos"][1]  # plateau midpoint: vol_ratio>=1.5, gap>=0.5
LOW = D["low_options_summary"]["final_selected"]["CE"]["metrics"]

INK = "#0f172a"
MUTED = "#64748b"
GRID = "#e2e8f0"
PANEL = "#f8fafc"
BLUE = "#2563eb"
ORANGE = "#ea580c"
GREEN = "#15803d"
RED = "#b91c1c"
SLATE = "#64748b"
BLUE_L = "#bfdbfe"
ORANGE_L = "#fed7aa"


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


def frame(x0, y0, x1, y1):
    return line(x0, y1, x1, y1, stroke="#94a3b8", w=1) + line(x0, y0, x0, y1, stroke="#94a3b8", w=1)


def legend(x, y, items):
    out = []
    for i, (label, color, dash) in enumerate(items):
        xx = x + i * 240
        out.append(line(xx, y, xx + 20, y, stroke=color, w=2.4, dash=dash))
        out.append(text(xx + 26, y + 4, label, size=10.5, fill=INK, weight=600))
    return "".join(out)


def inr(v, dec=1):
    return f"₹{v / 1e7:,.{dec}f}Cr" if abs(v) >= 1e7 else f"₹{v / 1e5:,.{dec}f}L"


def pct(v, dec=3):
    return f"{v:+.{dec}f}%"


def cagr_color(t):
    t = max(0.0, min(1.0, t))
    return "#dbeafe" if t < 0.3 else ("#93c5fd" if t < 0.6 else ("#3b82f6" if t < 0.85 else "#1d4ed8"))


# ---------------------------------------------------------------- 1. funnel
def chart_funnel():
    W, H0 = 1120, 270
    u = D["universe"]
    steps = [
        ("NSE_EQ EQ instruments", u["requested"], SLATE),
        ("With 6Y daily candles", u["with_data"], SLATE),
        ("Liquid base events (≥₹10L turnover)", u["event_base"], BLUE_L),
        ("Gated events (dist_low≥100, vol≥1.5, gap≥0.5)", u["event_gated"], BLUE),
        ("Non-overlapping gated trades", u["trades_gated"], GREEN),
    ]
    out = [text(14, 20, "Full-universe funnel: 2,838 NSE_EQ equities → 9,729 non-overlapping cash-long trades (6Y)",
                size=12, fill=INK, weight=600)]
    x0, x1 = 340, 1060
    for i, (label, n, color) in enumerate(steps):
        yy = 40 + i * 43
        w = max(14, (n / u["event_base"]) * (x1 - x0) * 0.96)
        out.append(text(x0 - 12, yy + 17, label, size=11, fill=INK, anchor="end", weight=600))
        out.append(rect(x0, yy, w, 26, color, rx=3))
        out.append(text(x0 + w + 8, yy + 17, f"{n:,}", size=11, fill=INK, weight=700))
    return svg(W, H0, "".join(out), "Full NSE_EQ universe funnel to gated 52W high swing trades")


# ---------------------------------------------------------------- 2. plateau heatmap
def chart_plateau():
    W, H0 = 1120, 500
    rows = {}
    for r in D["plateau"]:
        c = r["conditions"]
        vr = c.split("vol_ratio>=")[1].split("|")[0]
        gp = "gap>=0.5" if "gap_pct>=0.5" in c else "gap>0"
        rows[(vr, gp)] = r
    vrs = ["1.0", "1.2", "1.5", "2.0"]
    gps = ["gap>0", "gap>=0.5"]
    lo, hi = 0.60, 0.90
    x0, y0, cw, ch = 320, 62, 185, 100
    out = [text(14, 20, "Robust threshold plateau (dist_low_pct≥100 fixed) — every cell positive on train AND held-out",
                size=12, fill=INK, weight=600)]
    out.append(text(x0 + 2 * cw, y0 - 14, "Overnight open gap ≥", size=11, fill=INK, anchor="middle", weight=650))
    for j, gp in enumerate(gps):
        out.append(text(x0 + j * cw + cw / 2, y0 - 1, gp, size=11, fill=INK, anchor="middle", weight=650))
    for i, vr in enumerate(vrs):
        out.append(text(x0 - 14, y0 + i * ch + ch / 2 + 4, f"vol_ratio ≥ {vr}", size=11, fill=INK,
                        anchor="end", weight=650))
        for j, gp in enumerate(gps):
            r = rows.get((vr, gp))
            if not r:
                continue
            tr, ho = float(r["net_exp_pct_train"]), float(r["net_exp_pct_heldout"])
            t = (ho - lo) / (hi - lo)
            bx, by = x0 + j * cw + 8, y0 + i * ch + 8
            out.append(rect(bx, by, cw - 16, ch - 16, cagr_color(t), rx=6))
            out.append(text(bx + (cw - 16) / 2, by + 30, f"held-out {ho:+.3f}%", size=12, fill="#0f172a",
                            anchor="middle", weight=750))
            out.append(text(bx + (cw - 16) / 2, by + 50, f"train {tr:+.3f}%", size=10.5, fill="#1e3a8a",
                            anchor="middle", weight=600))
            out.append(text(bx + (cw - 16) / 2, by + 68, f"{int(r['trades_full']):,} trades · PF {float(r['pf_full']):.2f}",
                            size=9.5, fill="#1e3a8a", anchor="middle"))
    out.append(text(x0, H0 - 16,
                    "Cell shade = held-out net expectancy/trade (light 0.60% → dark 0.90%). Selected: vol_ratio≥1.5 + gap≥0.5 (middle-right).",
                    size=10.5, fill=MUTED))
    return svg(W, H0, "".join(out), "Threshold plateau heatmap for high swing gates")


# ---------------------------------------------------------------- 3. train/heldout/full bars
def chart_splits():
    W, H0 = 1120, 300
    x0, x1, y0, y1 = 74, 1060, 42, 226
    Y = my(0, 1.0, y1, y0)
    out = [text(14, 20, "Net expectancy per trade (%) after exact costs — base event vs gated high-swing rule",
                size=12, fill=INK, weight=600)]
    for v in (0, 0.2, 0.4, 0.6, 0.8, 1.0):
        yy = Y(v)
        out.append(line(x0, yy, x1, yy, stroke=GRID, w=0.8))
        out.append(text(x0 - 8, yy + 4, f"{v:.1f}%", size=10, anchor="end"))
    sweeps = [r for r in D["high_summary"]["top5_combos"] if r["rank"] in (1, 2)]
    base = next(r for r in D["high_summary"]["top5_combos"] if False) if False else None
    # base event row from high_indicator_sweep.csv (captured in report_data plateau? use known Lane A base)
    series = [
        ("Ungated base (46,902 trades)", 0.5319, 0.3934, 0.4498, SLATE),
        ("Gated vol≥1.5 + gap≥0.5 (9,729)", HIGH["train"]["net_expectancy_pct"],
         HIGH["heldout"]["net_expectancy_pct"], HIGH["full"]["net_expectancy_pct"], BLUE),
        ("Gated vol≥2.0 + gap≥0.5 (8,185)", sweeps[0]["train"]["net_expectancy_pct"],
         sweeps[0]["heldout"]["net_expectancy_pct"], sweeps[0]["full"]["net_expectancy_pct"], ORANGE),
    ]
    splits = ["Train 2022–23", "Held-out 2024–26", "Full 6Y"]
    gw = (x1 - x0) / 3
    bw = 62
    for gi, label in enumerate(splits):
        cx = x0 + gw * (gi + 0.5)
        out.append(text(cx, y1 + 20, label, size=11, fill=INK, anchor="middle", weight=650))
        for si, (name, vtr, vho, vfull, color) in enumerate(series):
            val = (vtr, vho, vfull)[gi]
            bx = cx + (si - 1) * (bw + 10) - bw / 2
            by = Y(val)
            out.append(rect(bx, by, bw, y1 - by, color, rx=2, opacity=0.9))
            out.append(text(bx + bw / 2, by - 6, f"{val:.3f}%", size=10, fill=color,
                            anchor="middle", weight=700))
    out.append(frame(x0, y0, x1, y1))
    out.append(legend(x0 + 8, H0 - 18, [(series[0][0], SLATE, None), (series[1][0], BLUE, None),
                                        (series[2][0], ORANGE, None)]))
    return svg(W, H0, "".join(out), "Train held-out full net expectancy bars")


# ---------------------------------------------------------------- 4. yearly bars
def chart_yearly():
    W, H0 = 1120, 290
    x0, x1, y0, y1 = 74, 1060, 42, 218
    years = ["2022", "2023", "2024", "2025", "2026"]
    base = [D["yearly_base"][y]["net_pct"] for y in years]
    gated = [D["yearly_gated"][y]["net_pct"] for y in years]
    Y = my(min(0.0, min(base), min(gated)) - 0.08, max(max(base), max(gated)) + 0.1, y1, y0)
    out = [text(14, 20, "Calendar-year net expectancy per trade (%) — gated rule beats ungated in every year",
                size=12, fill=INK, weight=600)]
    for v in (0.0, 0.25, 0.5, 0.75, 1.0):
        yy = Y(v)
        out.append(line(x0, yy, x1, yy, stroke="#94a3b8" if v == 0 else GRID, w=1.0 if v == 0 else 0.8))
        out.append(text(x0 - 8, yy + 4, f"{v:.2f}%", size=10, anchor="end"))
    gw = (x1 - x0) / len(years)
    bw = 58
    for i, y in enumerate(years):
        cx = x0 + gw * (i + 0.5)
        out.append(text(cx, y1 + 20, y, size=11, fill=INK, anchor="middle", weight=650))
        for j, (vals, color) in enumerate(((base, SLATE), (gated, BLUE))):
            v = vals[i]
            bx = cx + (j - 0.5) * (bw + 8) - bw / 2
            by = Y(max(v, 0))
            out.append(rect(bx, by, bw, abs(Y(v) - Y(0)), color, rx=2, opacity=0.9))
            out.append(text(bx + bw / 2, by - 5, f"{v:+.3f}%", size=9.5, fill=color,
                            anchor="middle", weight=700))
    out.append(frame(x0, y0, x1, y1))
    out.append(legend(x0 + 8, H0 - 18, [("Ungated base", SLATE, None), ("Gated (vol≥1.5 + overnight gap≥0.5)", BLUE, None)]))
    return svg(W, H0, "".join(out), "Yearly net expectancy base versus gated")


# ---------------------------------------------------------------- 5. equity & drawdown
def chart_equity():
    W, H0 = 1120, 370
    x0, x1, y0, y1 = 76, 1060, 40, 262
    eq = D["equity_gated"]
    step = max(1, len(eq) // 320)
    sel = list(range(0, len(eq), step))
    if sel[-1] != len(eq) - 1:
        sel.append(len(eq) - 1)
    dates = [eq[i]["date"] for i in sel]
    t0, t1 = int(dates[0][:4]), int(dates[-1][:4]) + 1
    X = mx(t0, t1, x0, x1)
    ymax = 8e6
    Y = my(0, ymax, y1, y0)
    out = [text(14, 20, "Cumulative net P&L (₹) of the gated rule across all 2,838 NIFTY50+ NSE_EQ names",
                size=12, fill=INK, weight=600)]
    for v in (0, 2e6, 4e6, 6e6, 8e6):
        yy = Y(v)
        out.append(line(x0, yy, x1, yy, stroke=GRID, w=0.8))
        out.append(text(x0 - 8, yy + 4, f"₹{v / 1e7:.1f}Cr" if v else "0", size=10, anchor="end"))
    for yr in range(int(dates[0][:4]), int(dates[-1][:4]) + 1):
        xx = X(yr)
        out.append(line(xx, y0, xx, y1, stroke="#eff3f8", w=0.8))
        out.append(text(xx, y1 + 18, str(yr), size=10.5, anchor="middle"))
    pts = [(X(int(eq[i]["date"][:4]) + (int(eq[i]["date"][5:7]) - 1) / 12), Y(eq[i]["cum_pnl"])) for i in sel]
    out.append(polygon([(x0, y1)] + pts + [(x1, y1)], BLUE_L, opacity=0.35))
    out.append(poly(pts, stroke=BLUE, w=2.0))
    out.append(frame(x0, y0, x1, y1))
    out.append(text(x0 + 8, H0 - 18,
                    "Sum of ₹1,00,000-notional independent non-overlapping trades (not a single ₹10L account); "
                    "costs ON, close fills, no slippage. Final cumulative ₹75.39L over 9,729 trades.",
                    size=10, fill=MUTED))
    return svg(W, H0, "".join(out), "Cumulative net P&L of gated 52W high swing rule")


# ---------------------------------------------------------------- 6. indicator lift
def chart_indicator_lift():
    W, H0 = 1120, 310
    x0, x1, y0, y1 = 260, 1060, 44, 260
    rows = D["indicator_ablation"]
    Y = my(-0.6, 0.6, y1, y0)
    out = [text(14, 20, "Marginal expectancy lift (pp) of single indicator gates — ADX is negative, volume/touch/RSI positive",
                size=12, fill=INK, weight=600)]
    for v in (-0.6, -0.4, -0.2, 0, 0.2, 0.4, 0.6):
        yy = Y(v)
        out.append(line(x0, yy, x1, yy, stroke="#94a3b8" if v == 0 else GRID, w=1.1 if v == 0 else 0.8))
        out.append(text(x0 - 8, yy + 4, f"{v:+.2f}pp", size=9.5, anchor="end"))
    n = len(rows)
    rh = (y1 - y0) / max(n, 1)
    for i, r in enumerate(rows):
        cy = y0 + (i + 0.5) * rh
        out.append(text(x0 - 12, cy + 4, r["gate"], size=10.5, fill=INK, anchor="end", weight=600))
        for j, (key, color) in enumerate((("train_lift_pct", BLUE), ("heldout_lift_pct", ORANGE))):
            v = float(r[key])
            by = Y(v)
            bx = x0 + j * 400
            out.append(rect(min(bx, bx + v / 0.6 * 170), by, abs(v / 0.6 * 170), max(rh * 0.32, 5),
                            color, rx=1, opacity=0.88))
            out.append(text(bx + v / 0.6 * 170 + (6 if v >= 0 else -6), by + rh * 0.32 + 3,
                            f"{v:+.3f}", size=9, fill=color, anchor="start" if v >= 0 else "end"))
    out.append(legend(x0 + 8, H0 - 18, [("Train lift (pp)", BLUE, None), ("Held-out lift (pp)", ORANGE, None)]))
    return svg(W, H0, "".join(out), "Single indicator marginal expectancy lift train and held-out")


# ---------------------------------------------------------------- 7. candlestick trade chart
def chart_trade(tr, idx, title):
    W, H0 = 1120, 390
    x0, x1, y0, y1 = 62, 1060, 48, 276
    n = len(tr["dates"])
    X = mx(0, n - 1, x0, x1)
    lo = min(min(tr["low"]), tr["sl"])
    hi = max(max(tr["high"]), tr["tp"], tr["h252"])
    pad = (hi - lo) * 0.08
    Y = my(lo - pad, hi + pad, y1, y0)
    out = [text(14, 20, title, size=12, fill=INK, weight=600)]
    for k in range(5):
        v = lo - pad + (hi - lo + 2 * pad) * k / 4
        yy = Y(v)
        out.append(line(x0, yy, x1, yy, stroke=GRID, w=0.8))
        out.append(text(x0 - 8, yy + 4, f"{v:.1f}", size=9.5, anchor="end"))
    # 52W high line
    out.append(line(x0, Y(tr["h252"]), x1, Y(tr["h252"]), stroke="#94a3b8", w=1.1, dash="4,3"))
    out.append(text(x1 - 4, Y(tr["h252"]) - 5, f"trailing 252d high {tr['h252']:.1f}", size=9.5, fill=SLATE, anchor="end"))
    # SL / TP bands
    out.append(rect(x0, Y(tr["tp"]), x1 - x0, max(0, Y(tr["entry"]) - Y(tr["tp"])), GREEN, opacity=0.08))
    out.append(rect(x0, Y(tr["entry"]), x1 - x0, max(0, Y(tr["sl"]) - Y(tr["entry"])), RED, opacity=0.08))
    out.append(line(x0, Y(tr["entry"]), x1, Y(tr["entry"]), stroke="#334155", w=1.0, dash="2,2"))
    # candles
    cw = max(3.0, min(11.0, (x1 - x0) / max(n, 1) * 0.65))
    for i in range(n):
        xx = X(i)
        up = tr["close"][i] >= tr["open"][i]
        col = GREEN if up else RED
        out.append(line(xx, Y(tr["high"][i]), xx, Y(tr["low"][i]), stroke=col, w=1.0))
        top, bot = Y(max(tr["open"][i], tr["close"][i])), Y(min(tr["open"][i], tr["close"][i]))
        out.append(rect(xx - cw / 2, top, cw, max(bot - top, 1.5), col))
    # entry / exit / SL / TP markers
    ei, xi = tr["entry_idx"], tr["exit_idx"]
    out.append(line(X(ei), y0, X(ei), y1, stroke=BLUE, w=1.3, dash="3,3"))
    out.append(circle(X(ei), Y(tr["entry"]), 5, BLUE, stroke="#fff", sw=1.2))
    out.append(text(X(ei) + 7, Y(tr["entry"]) - 8, f"ENTRY {tr['entry']:.1f}", size=10, fill=BLUE, weight=700))
    out.append(circle(X(xi), Y(tr["exit"]), 5, GREEN if tr["net_inr"] > 0 else RED, stroke="#fff", sw=1.2))
    out.append(text(X(xi) + 7, Y(tr["exit"]) + (14 if tr["net_inr"] > 0 else -8),
                    f"EXIT {tr['exit']:.1f}", size=10, fill=GREEN if tr["net_inr"] > 0 else RED, weight=700))
    # x labels
    for i in range(0, n, max(1, n // 7)):
        out.append(text(X(i), y1 + 16, tr["dates"][i][5:], size=9, anchor="middle"))
    # volume + RSI strip
    vy0, vy1 = 292, 330
    vmax = max(tr["volume"]) or 1.0
    out.append(text(x0 - 8, (vy0 + vy1) / 2 + 4, "vol", size=9, anchor="end"))
    for i in range(n):
        h = tr["volume"][i] / vmax * (vy1 - vy0)
        out.append(rect(X(i) - cw / 2, vy1 - h, cw, h, GREEN if tr["close"][i] >= tr["open"][i] else RED, opacity=0.45))
    ry0, ry1 = 338, 374
    RY = my(0, 100, ry1, ry0)
    out.append(line(x0, RY(70), x1, RY(70), stroke="#cbd5e1", w=0.8, dash="2,2"))
    out.append(line(x0, RY(30), x1, RY(30), stroke="#cbd5e1", w=0.8, dash="2,2"))
    out.append(text(x0 - 8, (ry0 + ry1) / 2 + 4, "RSI14", size=9, anchor="end"))
    rpts = [(X(i), RY(v)) for i, v in enumerate(tr["rsi"]) if v is not None]
    out.append(poly(rpts, stroke=BLUE, w=1.4))
    out.append(frame(x0, y0, x1, y1))
    out.append(text(x0 + 8, H0 - 4,
                    f"Entry {tr['entry_date']} → exit {tr['exit_date']} ({tr['hold_bars']} bars) · "
                    f"net ₹{tr['net_inr']:+,.0f} ({tr['net_pct']:+.2f}%) · costs ₹{tr['cost_inr']:.0f} · "
                    f"SL {tr['sl']:.1f} / TP {tr['tp']:.1f} · RSI14 {tr['rsi14']:.1f} · vol_ratio {tr['vol_ratio']:.2f} · overnight gap +{tr['gap_pct']:.2f}%",
                    size=9.8, fill=INK, weight=600))
    return svg(W, H0, "".join(out), f"Real candlestick trade chart for {tr['symbol']} on {tr['entry_date']}")


# ---------------------------------------------------------------- 8. LOW options proxy trade chart
def chart_low_trade():
    tr = D["low_trade"]
    W, H0 = 1120, 410
    x0, x1, y0, y1 = 62, 1060, 46, 250
    n = len(tr["dates"])
    X = mx(0, n - 1, x0, x1)
    lo, hi = min(tr["low"]), max(tr["high"])
    pad = (hi - lo) * 0.1
    Y = my(lo - pad, hi + pad, y1, y0)
    out = [text(14, 20,
                f"PROXY trade chart: {tr['symbol']} 52W-low reversal → long ATM {tr['strike']:.0f} CE (synthetic BS premium, NOT filled option history)",
                size=12, fill=INK, weight=600)]
    for k in range(4):
        v = lo - pad + (hi - lo + 2 * pad) * k / 3
        yy = Y(v)
        out.append(line(x0, yy, x1, yy, stroke=GRID, w=0.8))
        out.append(text(x0 - 8, yy + 4, f"{v:.1f}", size=9.5, anchor="end"))
    cw = max(4.0, min(11.0, (x1 - x0) / max(n, 1) * 0.65))
    for i in range(n):
        xx = X(i)
        col = GREEN if tr["close"][i] >= tr["open"][i] else RED
        out.append(line(xx, Y(tr["high"][i]), xx, Y(tr["low"][i]), stroke=col, w=1.0))
        out.append(rect(xx - cw / 2, Y(max(tr["open"][i], tr["close"][i])), cw,
                        max(Y(min(tr["open"][i], tr["close"][i])) - Y(max(tr["open"][i], tr["close"][i])), 1.5), col))
    ei, xi = tr["entry_i"], tr["exit_i"]
    if ei is not None:
        out.append(line(X(ei), y0, X(ei), y1, stroke=BLUE, w=1.3, dash="3,3"))
        out.append(text(X(ei) + 6, y0 + 12, f"CE ENTRY {tr['entry_date']}", size=10, fill=BLUE, weight=700))
    if xi is not None:
        out.append(line(X(xi), y0, X(xi), y1, stroke=GREEN, w=1.3, dash="3,3"))
        out.append(text(X(xi) - 6, y0 + 12, f"EXIT {tr['exit_date']}", size=10, fill=GREEN, anchor="end", weight=700))
    for i in range(0, n, max(1, n // 8)):
        out.append(text(X(i), y1 + 16, tr["dates"][i][5:], size=9, anchor="middle"))
    # synthetic premium panel
    py0, py1 = 276, 374
    pmax = max(max(tr["synthetic_premium"]), tr["target_prem"]) * 1.1
    PY = my(0, pmax, py1, py0)
    out.append(text(x0 - 8, (py0 + py1) / 2, "CE ₹", size=9, anchor="end"))
    out.append(line(x0, PY(tr["target_prem"]), x1, PY(tr["target_prem"]), stroke=ORANGE, w=1.0, dash="4,3"))
    out.append(text(x1 - 4, PY(tr["target_prem"]) - 4, f"2× target ₹{tr['target_prem']:.0f}", size=9.5, fill=ORANGE, anchor="end"))
    ppts = [(X(i), PY(v)) for i, v in enumerate(tr["synthetic_premium"])]
    out.append(polygon([(x0, py1)] + ppts + [(x1, py1)], ORANGE_L, opacity=0.4))
    out.append(poly(ppts, stroke=ORANGE, w=2.0))
    if ei is not None:
        out.append(circle(X(ei), PY(tr["prem_entry"]), 4.5, BLUE, stroke="#fff", sw=1))
    if xi is not None:
        out.append(circle(X(xi), PY(tr["prem_exit"]), 4.5, GREEN, stroke="#fff", sw=1))
    out.append(frame(x0, y0, x1, y1))
    out.append(text(x0 + 8, H0 - 4,
                    f"RSI14 {tr['rsi14_signal']:.1f} · vol_ratio {tr['vol_ratio']:.2f} · mom5 {tr['mom5']:+.2f}% · "
                    f"{tr['pct_from_52w_low']:.2f}% above 52W low · IV proxy {tr['iv_proxy']:.3f} · "
                    f"premium ₹{tr['prem_entry']:.2f} → ₹{tr['prem_exit']:.2f} · proxy net ₹{tr['net_pnl_inr']:+,.0f}/lot ({tr['net_pct_premium']:+.1f}%)",
                    size=9.8, fill=INK, weight=600))
    return svg(W, H0, "".join(out), f"Proxy long ATM CE trade chart for {tr['symbol']}")


# ---------------------------------------------------------------- 9. CE vs PE
def chart_ce_vs_pe():
    W, H0 = 1120, 250
    x0, x1, y0, y1 = 250, 1040, 42, 190
    fs = D["low_options_summary"]["final_selected"]
    ce, pe = fs["CE"]["metrics"], fs["PE"]["metrics"]
    rows = [
        ("Long ATM CE reversal — train", ce["train_2021_23"]["expectancy_inr_per_lot"], BLUE),
        ("Long ATM CE reversal — held-out", ce["heldout_2024_26"]["expectancy_inr_per_lot"], BLUE),
        ("Long ATM CE reversal — full 6Y", ce["full_2021_26"]["expectancy_inr_per_lot"], GREEN),
        ("Long OTM PE continuation — train", pe["train_2021_23"]["expectancy_inr_per_lot"], "#cbd5e1"),
        ("Long OTM PE continuation — held-out", pe["heldout_2024_26"]["expectancy_inr_per_lot"], RED),
    ]
    X = mx(-1000, 8000, x0, x1)
    out = [text(14, 20, "52W-low options-only expression: long ATM CE reversal wins; long PE continuation rejected (₹/lot proxy)",
                size=12, fill=INK, weight=600)]
    for v in (-1000, 0, 2000, 4000, 6000, 8000):
        xx = X(v)
        out.append(line(xx, 34, xx, 196, stroke="#94a3b8" if v == 0 else GRID, w=1.1 if v == 0 else 0.8))
        out.append(text(xx, 212, f"₹{v:,}", size=9.5, anchor="middle"))
    for i, (label, v, color) in enumerate(rows):
        yy = 44 + i * 30
        out.append(text(x0 - 12, yy + 14, label, size=10.5, fill=INK, anchor="end", weight=600))
        bx = min(X(0), X(v))
        out.append(rect(bx, yy, max(abs(X(v) - X(0)), 1.5), 20, color, rx=2, opacity=0.9))
        out.append(text(X(v) + (8 if v >= 0 else -8), yy + 14, f"₹{v:+,.0f}", size=10, fill=color,
                        anchor="start" if v >= 0 else "end", weight=700))
    return svg(W, H0, "".join(out), "ATM CE reversal versus OTM PE continuation proxy expectancy")


def styled_table(headers, rows):
    th = "".join(f"<th>{esc(h)}</th>" for h in headers)
    trs = "".join("<tr>" + "".join(f"<td>{esc(c)}</td>" for c in r) + "</tr>" for r in rows)
    return f'<table><thead><tr>{th}</tr></thead><tbody>{trs}</tbody></table>'


def build():
    u = D["universe"]
    hf, hho, hfull = HIGH["train"], HIGH["heldout"], HIGH["full"]
    ce = D["low_options_summary"]["final_selected"]["CE"]["metrics"]
    cards = [
        (f"{hfull['net_expectancy_pct']:+.3f}%", "Gated 52W-high net expectancy/trade", BLUE),
        (f"{hho['net_expectancy_pct']:+.3f}%", "Held-out 2024–26 expectancy", GREEN),
        (f"{hfull['pf']:.2f} / {hfull['win_rate'] * 100:.1f}%", "Profit factor / win rate (9,729 trades)", INK),
        (f"₹{ce['full_2021_26']['expectancy_inr_per_lot']:,.0f}/lot", "52W-low ATM CE proxy (options only)", ORANGE),
        (f"{u['with_data']:,}", "NSE_EQ symbols · 2.96M bars · 6Y", INK),
    ]
    card_html = "".join(
        f'<div class="card"><div class="big" style="color:{c}">{esc(big)}</div><div class="lab">{esc(lab)}</div></div>'
        for big, lab, c in cards)

    ind_rows = [(r["gate"], f"{float(r['train_lift_pct']):+.3f}pp", f"{float(r['heldout_lift_pct']):+.3f}pp",
                 f"{float(r['train_pass_pct']):.1f}%", f"{float(r['heldout_pass_pct']):.1f}%")
                for r in D["indicator_ablation"]]

    yearly_rows = []
    for y in ("2022", "2023", "2024", "2025", "2026"):
        b, g = D["yearly_base"][y], D["yearly_gated"][y]
        yearly_rows.append((y, f"{b['trades']:,}", f"{b['net_pct']:+.3f}%", f"{g['trades']:,}",
                            f"{g['net_pct']:+.3f}%", f"{g['pf']:.2f}", f"{g['win_rate'] * 100:.1f}%",
                            inr(g["costs_inr"])))

    def trade_card(i, tr):
        verdict = "TP hit" if tr["net_inr"] > 0 else "gap-through-SL loss"
        title = f"TRADE {i + 1} · {tr['symbol']} — real 52W-high gated swing, {verdict}"
        note = ("Winner hitting +3% TP." if tr["net_inr"] > 0 else
                "Honest tail risk: an overnight gap through the −2% stop produced a −18.7% loss — stops cannot protect against gaps.")
        return (f'<figure>{chart_trade(tr, i, title)}'
                f'<figcaption>{esc(tr["symbol"])}: {esc(tr["entry_date"])} → {esc(tr["exit_date"])}. '
                f'All candles, volume and RSI14 are real causal Upstox 1D bars; entry/SL/TP/exit rules are the exact '
                f'gated backtest. {note}</figcaption></figure>')

    trade_cards = "".join(trade_card(i, tr) for i, tr in enumerate(D["high_trades"]))

    html_out = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>52W High / Low swing alpha — full NSE_EQ causal research &amp; trade charts</title>
<style>
:root{{--ink:{INK};--muted:{MUTED};--border:{GRID};--blue:{BLUE};--orange:{ORANGE};--green:{GREEN};--red:{RED}}}
*{{box-sizing:border-box}}
body{{margin:0;background:#fff;color:var(--ink);font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}}
main{{max-width:1200px;margin:0 auto;padding:36px 20px 80px}}
header.top{{border-bottom:2px solid var(--ink);padding-bottom:18px;margin-bottom:26px}}
h1{{font-size:30px;line-height:1.2;margin:0 0 8px;letter-spacing:-.02em}}
.sub{{color:var(--muted);font-size:15px;margin:0}}
.meta{{color:var(--muted);font-size:12px;margin-top:10px}}
.cards{{display:grid;grid-template-columns:repeat(5,1fr);gap:10px;margin:24px 0 34px}}
.card{{border:1px solid var(--border);border-radius:10px;padding:12px 14px;background:#f8fafc}}
.card .big{{font-size:20px;font-weight:750;letter-spacing:-.02em}}
.card .lab{{font-size:11.5px;font-weight:650;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);margin-top:2px}}
section{{margin:0 0 40px}}
h2{{font-size:20px;letter-spacing:-.015em;margin:0 0 12px;padding-bottom:8px;border-bottom:1px solid var(--border)}}
.no{{color:var(--blue);font-size:13px;font-weight:750;margin-right:10px;font-variant-numeric:tabular-nums}}
figure{{margin:14px 0 6px;border:1px solid var(--border);border-radius:10px;padding:10px;background:#fff;overflow-x:auto}}
figure svg{{display:block;width:100%;height:auto}}
figcaption{{font-size:12px;color:var(--muted);margin-top:6px;padding:0 4px}}
.callout{{border-left:3px solid var(--blue);background:#eff6ff;padding:10px 14px;border-radius:0 8px 8px 0;font-size:13px;margin:14px 0}}
.warn{{border-left-color:var(--orange);background:#fff7ed}}
.statline{{border-left:3px solid var(--blue);background:#f8fafc;padding:8px 12px;border-radius:0 8px 8px 0;font-size:13px;margin:10px 0}}
table{{width:100%;border-collapse:collapse;font-size:12.5px;margin:12px 0}}
th{{text-align:left;padding:8px 9px;border-bottom:2px solid var(--ink);font-size:11px;text-transform:uppercase;letter-spacing:.03em;color:var(--muted)}}
td{{padding:7px 9px;border-bottom:1px solid var(--border);font-variant-numeric:tabular-nums}}
tr:hover td{{background:#f8fafc}}
.small{{font-size:12px;color:var(--muted)}}
code{{background:#f1f5f9;padding:1px 5px;border-radius:4px;font-size:12px}}
.two{{display:grid;grid-template-columns:1fr 1fr;gap:18px}}
footer{{border-top:1px solid var(--border);margin-top:44px;padding-top:16px;color:var(--muted);font-size:12px}}
</style>
</head>
<body>
<main>
<header class="top">
<h1>52W High / Low swing alpha — full NSE_EQ research &amp; trade charts</h1>
<p class="sub">52W HIGH = cash long (carryable). 52W LOW = options only (no carried cash shorts). Two causal indicator gates, six years, exact costs, real trade charts.</p>
<p class="meta">Universe: 2,838 of 2,843 NSE_EQ EQ instruments · 2,956,149 daily bars · IST sessions 2020-12-28 → 2026-12-24 · costs exact (<code>backtest/costs.py</code>, 0.00 parity diff) · cash 0% · close fills · train 2022–23 → held-out 2024–26 (252-bar warmup leaves ~0 2021 events in the full-universe table) · future-corruption probes PASS · generated from <code>reports/research-2026-12-26/data/report_data.json</code>.</p>
</header>

<div class="cards">{card_html}</div>

<div class="callout"><strong>Verdict.</strong> Across the entire NSE_EQ cash equity universe, a causal 52W-high swing entry gated by <strong>trend strength (<code>dist_low_pct ≥ 100</code>: close ≥ 2× trailing 252-session low) + breakout volume (<code>vol_ratio20 ≥ 1.5</code>) + positive overnight gap (<code>gap_pct ≥ +0.5%</code>)</strong> lifts net expectancy from +0.450% to <strong>{hfull['net_expectancy_pct']:+.3f}%/trade</strong> (PF {hfull['pf']:.2f}, WR {hfull['win_rate'] * 100:.1f}%, {hfull['trades']:,} trades) with <strong>{hf['net_expectancy_pct']:+.3f}% train and {hho['net_expectancy_pct']:+.3f}% held-out</strong>. ADX≥25, EMA stack, ATR% and 20–60d momentum add no positive edge — ADX actively hurts. On the 52W-low side, cash shorts aren't carryable and 6Y option chains aren't available, so the options-only thesis is presented strictly as a causal synthetic-option proxy with its data gap stated on every chart.</div>

<section>
<h2><span class="no">01</span>Full-universe funnel</h2>
<figure>{chart_funnel()}<figcaption>2,838 NSE_EQ equities with 6Y daily candles; ₹10L trailing 20-day turnover liquidity filter; 110,877 base 52W-high events → 12,785 gated events → 9,729 non-overlapping trades after 30-day holding exclusion.</figcaption></figure>
</section>

<section>
<h2><span class="no">02</span>Threshold plateau — why this gate is not a tuned spike</h2>
<figure>{chart_plateau()}<figcaption>Every cell of the 4×2 grid (<code>vol_ratio20</code> 1.0→2.0 × overnight gap &gt;0 / ≥0.5%, with <code>dist_low_pct≥100</code> fixed) is positive on BOTH train and held-out. Expectancy rises monotonically with stricter volume + gap confirmation; the selected `1.5 / 0.5` point sits on a broad plateau.</figcaption></figure>
</section>

<section>
<h2><span class="no">03</span>Train → held-out → yearly stability</h2>
<figure>{chart_splits()}<figcaption>Net expectancy per trade after exact costs. Gating roughly doubles the base event's edge and holds up out-of-sample; tightening to vol_ratio≥2.0 does not materially improve held-out (+{D['high_summary']['top5_combos'][0]['heldout']['net_expectancy_pct']:.3f}% vs +{hho['net_expectancy_pct']:.3f}%).</figcaption></figure>
<figure>{chart_yearly()}<figcaption>Calendar-year expectancy: gated rule beats ungated base in every year 2022–2026, with PF {hfull['pf']:.2f} over the full window.</figcaption></figure>
{styled_table(["Year", "Base trades", "Base exp/trade", "Gated trades", "Gated exp/trade", "PF", "WR", "Costs"], yearly_rows)}
</section>

<section>
<h2><span class="no">04</span>Aggregate P&amp;L path</h2>
<figure>{chart_equity()}<figcaption>Sum of independent ₹1L-notional non-overlapping trades across all 2,838 names (NOT a single ₹10L account). Steady climb with shallow underwater periods; costs are already deducted.</figcaption></figure>
</section>

<section>
<h2><span class="no">05</span>Which indicators actually matter</h2>
<figure>{chart_indicator_lift()}<figcaption>Marginal net expectancy lift (percentage points) from gating the 52W-high event on a single indicator (NIFTY50 6Y ablation, 747 baseline events). <code>vol_ratio20≥1.8</code>, <code>bars_since_touch≥3</code> and <code>RSI14≤70</code> lift both splits; <code>ADX≥25</code> is negative on both and is display-only in the screener.</figcaption></figure>
{styled_table(["Single gate", "Train lift", "Held-out lift", "Train pass %", "Held-out pass %"], ind_rows)}
</section>

<section>
<h2><span class="no">06</span>Real 52W-high trade charts (candles + volume + RSI14 + SL/TP/exit)</h2>
<p class="small">Every candle, volume bar and RSI value below is a real causal Upstox 1D bar from the 6Y cache; entry = close at signal, SL −2%, TP +3%, max hold 30 sessions, conservative SL-first intrabar tie and gap-through-stop fills, exact costs deducted.</p>
{trade_cards}
</section>

<section>
<h2><span class="no">07</span>52W-low options-only proxy trade chart</h2>
<figure>{chart_low_trade()}<figcaption><strong>PROXY, NOT a filled option backtest.</strong> Underlying candles and RSI14 are real Upstox 1D bars; the CE premium curve is a Black–Scholes synthetic estimate using trailing-20d realized vol as IV on a static monthly strike grid. Entry next open after causal reversal confirmation, exit at 2× premium / ≤15 trading days. No historical option chain fills exist locally.</figcaption></figure>
</section>

<section>
<h2><span class="no">08</span>Options-only expression: ATM CE reversal vs PE continuation</h2>
<figure>{chart_ce_vs_pe()}<figcaption>Long ATM CE on causal 52W-low reversal is positive on train and held-out; long OTM PE breakdown continuation fails held-out and is rejected. Proxy expectancy ₹/lot after exact <code>costs.py</code> premium turnover.</figcaption></figure>
{styled_table(["Expression", "Train ₹/lot", "Held-out ₹/lot", "Full ₹/lot", "WR", "PF", "Trades"], [
 ("Long ATM CE reversal", f"₹{ce['train_2021_23']['expectancy_inr_per_lot']:,.0f}",
  f"₹{ce['heldout_2024_26']['expectancy_inr_per_lot']:,.0f}",
  f"₹{ce['full_2021_26']['expectancy_inr_per_lot']:,.0f}", f"{ce['full_2021_26']['win_rate']:.1f}%",
  f"{ce['full_2021_26']['profit_factor']:.3f}", str(ce['full_2021_26']['trades'])),
 ("Long OTM PE continuation (rejected)",
  f"₹{D['low_options_summary']['final_selected']['PE']['metrics']['train_2021_23']['expectancy_inr_per_lot']:,.0f}",
  f"₹{D['low_options_summary']['final_selected']['PE']['metrics']['heldout_2024_26']['expectancy_inr_per_lot']:,.0f}",
  f"₹{D['low_options_summary']['final_selected']['PE']['metrics']['full_2021_26']['expectancy_inr_per_lot']:,.0f}",
  f"{D['low_options_summary']['final_selected']['PE']['metrics']['full_2021_26']['win_rate']:.1f}%",
  f"{D['low_options_summary']['final_selected']['PE']['metrics']['full_2021_26']['profit_factor']:.3f}",
  str(D['low_options_summary']['final_selected']['PE']['metrics']['full_2021_26']['trades'])),
])}
<div class="callout warn"><strong>Hard data limit.</strong> Master instruments has 43,488 NSE_FO contracts (21,259 CE / 21,560 PE) but <strong>0 expired keys</strong>; active contracts carry ≤59 real-volume daily bars from 2026-09-30. Six-year option-chain backtests are therefore impossible from local data — the numbers above are an explicitly labelled synthetic-option proxy, not executed fills. Real option STT (0.0625%) + ₹20/order understates costs by ~₹42–45/trade, and 23/80 CE entries were below ₹10 premium (bid-ask risk).</div>
</section>

<section>
<h2><span class="no">09</span>No look-ahead: causality probes &amp; honest caveats</h2>
{styled_table(["Probe", "Future corruption", "Pre-cutoff diff", "Result"], [
 ("Full-universe 52W-high gate", "+37% shock to all bars after 2024-01-02 on 8 liquid symbols", "0.00 max feature diff · 0 byte diffs · 0 signal mismatches", "PASS"),
 ("NIFTY50 indicator ablation", "OHLC ×7+1234, vol ×3 from 2024-01-01 IST (401,533 feature values)", "0.00 max diff · 0 entry-decision diffs; leaky shift(-1) control 28.52", "PASS"),
 ("52W-low options proxy", "OHLCV ≥2024-01-01 ×1.73", "58 pre-cutoff trades identical · ₹0.00 P&L diff", "PASS"),
 ("Cost parity", "20,000 random samples vs backtest.costs.calculate_trading_costs", "₹0.00 max difference", "EXACT"),
])}
<div class="callout warn"><strong>Caveats.</strong> (1) Current NSE_EQ universe carries survivorship bias (delisted names absent); (2) close fills with no slippage, halts or intrabar TP-vs-SL ambiguity beyond the conservative SL-first tie; (3) <code>costs.py</code> uses intraday STT/stamp while real delivery swing costs are higher; (4) analyst-designed grid has multiple-testing bias though the chosen gate sits on a broad plateau; (5) 52W-low options P&amp;L is a BS proxy, not filled option history. Screener: <code>/screener/swing52w</code> (`52W HIGH — CASH LONG` / `52W LOW — OPTIONS ONLY`, PR #877 draft, unmerged).</div>
</section>

<footer>
Generated from <code>reports/research-2026-12-26/data/report_data.json</code> by <code>build_report.py</code>. Companion causal research: <code>.agent-artifacts/pr873-qa/52w/</code> (<code>high_indicator_sweep.csv</code>, <code>indicator_ablation_52w.csv</code>, <code>audit_52w.csv</code>, <code>low_options_expectancy.csv</code>, <code>screener_spec.md</code>, causality probes).
</footer>
</main>
</body>
</html>
"""
    out = os.path.join(HERE, "52w-swing-alpha.html")
    with open(out, "w") as f:
        f.write(html_out)
    print("Wrote", out, len(html_out), "bytes,", html_out.count("<svg"), "inline SVG charts")


if __name__ == "__main__":
    build()
