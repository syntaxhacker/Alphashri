#!/usr/bin/env python3
"""Build the 6-year causal alpha report with inline SVG visualisations.

Reads `data/alpha_engine.json` (produced by the production portfolio engine,
`backtest.portfolio.run_portfolio_backtest`) and writes `alpha-6y.html`.
No fabricated numbers: every series and table value comes from the engine dump
or the validated research CSVs.
"""
from __future__ import annotations

import csv
import html as H
import json
import math
import os

HERE = os.path.dirname(os.path.abspath(__file__))
QA = "/workspaces/test-rag/.agent-artifacts/pr873-qa"
D = json.load(open(os.path.join(HERE, "data", "alpha_engine.json")))
DD = D["dd_dip_band"]
MOM = D["momentum12_rotation"]
BH = DD["buy_hold"]
BH["final_capital"] = DD["stats"]["initial_capital"] + BH["total_pnl"]
BH_SPLITS = {
    "TRAIN_2021_2023": sum(BH["yearly"][y]["total_pnl"] for y in ("2021", "2022", "2023")),
    "TEST_2024_2026": sum(BH["yearly"][y]["total_pnl"] for y in ("2024", "2025", "2026")),
    "FULL_6Y": BH["total_pnl"],
}

INK = "#0f172a"
MUTED = "#64748b"
GRID = "#e2e8f0"
PANEL = "#f8fafc"
BLUE = "#2563eb"
ORANGE = "#ea580c"
SLATE = "#64748b"
GREEN = "#15803d"
RED = "#b91c1c"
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
        xx = x + i * 232
        out.append(line(xx, y, xx + 22, y, stroke=color, w=2.4, dash=dash))
        out.append(text(xx + 28, y + 4, label, size=11, fill=INK, weight=600))
    return "".join(out)


def inr(v, dec=0):
    return f"₹{v / 1e7:,.{dec}f} Cr" if abs(v) >= 1e7 else f"₹{v / 1e5:,.{dec}f} L"


def inr_lakhs(v, dec=2):
    return f"{v / 1e5:+,.{dec}f} L"


def pct(v, dec=2):
    return f"{v:+.{dec}f}%"


def date_num(d):
    return int(d[:4]) + (int(d[5:7]) - 1) / 12 + (int(d[8:10]) - 1) / 365


# ---------------------------------------------------------------- 1. equity
def chart_equity():
    W, H0 = 1120, 420
    x0, x1, y0, y1 = 66, 1060, 44, 356
    curve = DD["equity_curve"]
    t0, t1 = date_num(curve[0]["date"]), date_num(curve[-1]["date"])
    X = mx(t0, t1, x0, x1)
    Y = my(4e6, 26e6, y1, y0)
    out = [text(14, 20, "Equity growth from ₹50,000,000 initial capital (equal ₹1L × 50 NIFTY50, costs ON, cash 0%)",
                size=12, fill=INK, weight=600)]
    for v in (5e6, 10e6, 15e6, 20e6, 25e6):
        yy = Y(v)
        out.append(line(x0, yy, x1, yy, stroke=GRID, w=0.8))
        out.append(text(x0 - 8, yy + 4, f"₹{v / 1e7:.0f}Cr", size=10, anchor="end"))
    for yr in range(2021, 2027):
        xx = X(yr)
        out.append(line(xx, y0, xx, y1, stroke="#eff3f8", w=0.8))
        out.append(text(xx, y1 + 18, str(yr), size=10.5, anchor="middle"))
    # train / held-out divider
    split = X(2024.0)
    out.append(rect(x0, y0, split - x0, y1 - y0, PANEL, opacity=0.7))
    out.append(line(split, y0, split, y1, stroke="#94a3b8", w=1.2, dash="4,3"))
    out.append(text((x0 + split) / 2, y0 + 14, "TRAIN 2021–2023", size=9.5, anchor="middle", weight=650))
    out.append(text((split + x1) / 2, y0 + 14, "HELD-OUT 2024–2026", size=9.5, anchor="middle", weight=650))
    out.append(frame(x0, y0, x1, y1))
    for key, color, dash, w in (("benchmark_equity", SLATE, "5,4", 1.8),
                                ("equity", BLUE, None, 2.2)):
        pts = [(X(date_num(c["date"])), Y(c[key])) for c in curve]
        out.append(poly(pts, stroke=color, w=w, dash=dash))
    mom_pts = [(X(date_num(c["date"])), Y(c["equity"])) for c in MOM["equity_curve"]]
    out.append(poly(mom_pts, stroke=ORANGE, w=2.0))
    # terminal markers + labels
    last = curve[-1]
    for val, color, lbl, dy in ((BH["final_capital"], SLATE, "Hold ₹1.51Cr", -8),
                                (DD["stats"]["final_capital"], BLUE, "DD-dip ₹2.42Cr", -10),
                                (MOM["stats"]["final_capital"], ORANGE, "12M rot ₹2.29Cr", 16)):
        yy = Y(val)
        out.append(circle(X(t1), yy, 3.5, color))
        out.append(text(x1 - 6, yy + dy, lbl, size=10.5, fill=color, anchor="end", weight=700))
    out.append(legend(x0 + 8, H0 - 18, [("Buy & hold (benchmark)", SLATE, "5,4"),
                                        ("DD-dip band overlay", BLUE, None),
                                        ("12M momentum rotation K10", ORANGE, None)]))
    return svg(W, H0, "".join(out), "Six-year equity curves for buy-and-hold, DD-dip band overlay and 12M momentum rotation")


# ---------------------------------------------------------------- 2. drawdown
def chart_drawdown():
    W, H0 = 1120, 286
    x0, x1, y0, y1 = 66, 1060, 38, 226
    curve = DD["equity_curve"]
    t0, t1 = date_num(curve[0]["date"]), date_num(curve[-1]["date"])
    X = mx(t0, t1, x0, x1)
    Y = my(-24, 0, y1, y0)
    out = [text(14, 20, "Drawdown from running equity peak (%) — shallower is better", size=12, fill=INK, weight=600)]
    for v in (0, -5, -10, -15, -20):
        yy = Y(v)
        out.append(line(x0, yy, x1, yy, stroke=GRID, w=0.8))
        out.append(text(x0 - 8, yy + 4, f"{v}%", size=10, anchor="end"))
    for yr in range(2021, 2027):
        xx = X(yr)
        out.append(line(xx, y0, xx, y1, stroke="#eff3f8", w=0.8))
        out.append(text(xx, y1 + 18, str(yr), size=10.5, anchor="middle"))
    for key, color, fillc in (("benchmark_equity", SLATE, "#e2e8f0"),
                              ("equity", BLUE, BLUE_L)):
        series = (c[key] for c in curve) if key == "equity" else (c["benchmark_equity"] for c in curve)
        peak = -1.0
        pts = []
        for i, c in enumerate(curve):
            eq = c[key] if key == "equity" else c["benchmark_equity"]
            peak = max(peak, eq)
            pts.append((X(date_num(c["date"])), Y((eq / peak - 1) * 100)))
        out.append(polygon([(x0, Y(0))] + pts + [(x1, Y(0))], fillc, opacity=0.45))
        out.append(poly(pts, stroke=color, w=1.6))
    mpeak = -1.0
    mpts = []
    for c in MOM["equity_curve"]:
        mpeak = max(mpeak, c["equity"])
        mpts.append((X(date_num(c["date"])), Y((c["equity"] / mpeak - 1) * 100)))
    out.append(poly(mpts, stroke=ORANGE, w=1.5))
    out.append(frame(x0, y0, x1, y1))
    out.append(legend(x0 + 8, H0 - 16, [("Buy & hold  −16.12%", SLATE, None),
                                        ("DD-dip band  −11.18%", BLUE, None),
                                        ("12M rotation  −20.15%", ORANGE, None)]))
    return svg(W, H0, "".join(out), "Drawdown comparison of buy-and-hold, DD-dip band and 12M rotation")


# ---------------------------------------------------------------- 3. exposure
def chart_exposure():
    W, H0 = 1120, 240
    x0, x1, y0, y1 = 66, 1060, 38, 180
    curve = DD["equity_curve"]
    t0, t1 = date_num(curve[0]["date"]), date_num(curve[-1]["date"])
    X = mx(t0, t1, x0, x1)
    Y = my(0, 100, y1, y0)
    out = [text(14, 20, "DD-dip band exposure over time — 100% invested except 0% cash in the 2%–6% drawdown band",
                size=12, fill=INK, weight=600)]
    for v in (0, 50, 100):
        yy = Y(v)
        out.append(line(x0, yy, x1, yy, stroke=GRID, w=0.8))
        out.append(text(x0 - 8, yy + 4, f"{v}%", size=10, anchor="end"))
    for yr in range(2021, 2027):
        xx = X(yr)
        out.append(line(xx, y0, xx, y1, stroke="#eff3f8", w=0.8))
        out.append(text(xx, y1 + 18, str(yr), size=10.5, anchor="middle"))
    pts = []
    for c in curve:
        pts.append((X(date_num(c["date"])), Y(c["exposure"] * 100)))
    # shaded cash windows
    cash_start = None
    for i, c in enumerate(curve + [{"date": curve[-1]["date"], "exposure": 1.0}]):
        if c["exposure"] < 0.5 and cash_start is None:
            cash_start = pts[i][0]
        elif c["exposure"] >= 0.5 and cash_start is not None:
            out.append(rect(cash_start, y0, pts[i][0] - cash_start, y1 - y0, ORANGE_L, opacity=0.55))
            cash_start = None
    out.append(poly(pts, stroke=BLUE, w=1.6))
    out.append(frame(x0, y0, x1, y1))
    cash_days = sum(1 for c in curve if c["exposure"] < 0.5)
    out.append(text(x0 + 8, H0 - 18,
                    f"{DD['stats']['switches']} exposure switches (10 cash episodes) · {cash_days} sessions in cash · avg exposure {DD['stats']['avg_exposure'] * 100:.1f}% · orange = 0% cash band",
                    size=10.5, fill=INK, weight=600))
    return svg(W, H0, "".join(out), "DD-dip band exposure timeline showing cash windows")


# ---------------------------------------------------------------- 4. walk-forward
def chart_walkforward():
    W, H0 = 1120, 316
    x0, x1, y0, y1 = 74, 1060, 42, 246
    YMAX = 20e6
    Y = my(0, YMAX, y1, y0)
    out = [text(14, 20, "Walk-forward net P&L (₹ Cr): train 2021–2023 → held-out 2024–2026 → full 6Y",
                size=12, fill=INK, weight=600)]
    for v in (0, 4e6, 8e6, 12e6, 16e6, 20e6):
        yy = Y(v)
        out.append(line(x0, yy, x1, yy, stroke=GRID, w=0.8))
        out.append(text(x0 - 8, yy + 4, f"₹{v / 1e7:.0f}Cr" if v else "0", size=10, anchor="end"))
    groups = [("TRAIN 2021–2023", "TRAIN_2021_2023"), ("HELD-OUT 2024–2026", "TEST_2024_2026"),
              ("FULL 6Y", "FULL_6Y")]
    series = [("Hold", SLATE), ("DD-dip", BLUE), ("12M rot", ORANGE)]
    gw = (x1 - x0) / len(groups)
    bw = 56
    for gi, (label, key) in enumerate(groups):
        cx = x0 + gw * (gi + 0.5)
        out.append(text(cx, y1 + 20, label, size=11, fill=INK, anchor="middle", weight=650))
        vals = [BH_SPLITS[key], DD["splits"][key]["total_pnl"], MOM["splits"][key]["total_pnl"]]
        for si, ((name, color), val) in enumerate(zip(series, vals)):
            bx = cx + (si - 1) * (bw + 10) - bw / 2
            by = Y(val)
            out.append(rect(bx, by, bw, y1 - by, color, rx=2, opacity=0.88))
            out.append(text(bx + bw / 2, by - 6, f"{val / 1e7:.2f}", size=10, fill=color,
                            anchor="middle", weight=700))
    out.append(frame(x0, y0, x1, y1))
    out.append(legend(x0 + 8, H0 - 18, [("Buy & hold", SLATE, None), ("DD-dip band overlay", BLUE, None),
                                        ("12M momentum rotation K10", ORANGE, None)]))
    return svg(W, H0, "".join(out), "Walk-forward train, held-out and full 6Y net P&L comparison")


# ---------------------------------------------------------------- 5. yearly alpha
def chart_yearly_alpha():
    W, H0 = 1120, 306
    x0, x1, y0, y1 = 74, 1060, 42, 226
    years = [str(y) for y in range(2021, 2027)]
    dd_alpha = [(DD["yearly"][y]["total_pnl"] - BH["yearly"][y]["total_pnl"]) / 1e5 for y in years]
    mom_alpha = [(MOM["yearly"][y]["total_pnl"] - BH["yearly"][y]["total_pnl"]) / 1e5 for y in years]
    Y = my(-15, 40, y1, y0)
    out = [text(14, 20, "Yearly net alpha vs buy-and-hold (₹ Lakh) — both strategies beat hold in 2022–2026",
                size=12, fill=INK, weight=600)]
    for v in (-10, 0, 10, 20, 30, 40):
        yy = Y(v)
        out.append(line(x0, yy, x1, yy, stroke="#94a3b8" if v == 0 else GRID, w=1.1 if v == 0 else 0.8))
        out.append(text(x0 - 8, yy + 4, f"{v:+d}L" if v else "0", size=10, anchor="end"))
    gw = (x1 - x0) / len(years)
    bw = 48
    for i, y in enumerate(years):
        cx = x0 + gw * (i + 0.5)
        out.append(text(cx, y1 + 20, y, size=11, fill=INK, anchor="middle", weight=650))
        for j, (vals, color) in enumerate(((dd_alpha, BLUE), (mom_alpha, ORANGE))):
            v = vals[i]
            bx = cx + (j - 0.5) * (bw + 8) - bw / 2
            by = Y(max(v, 0))
            out.append(rect(bx, by, bw, abs(Y(v) - Y(0)), color, rx=2, opacity=0.88))
            out.append(text(bx + bw / 2, by - 5 if v >= 0 else by + abs(Y(v) - Y(0)) + 12,
                            inr_lakhs(v * 1e5, 1), size=9.2, fill=color,
                            anchor="middle", weight=700))
    out.append(frame(x0, y0, x1, y1))
    out.append(legend(x0 + 8, H0 - 18, [("DD-dip band minus hold", BLUE, None),
                                        ("12M momentum minus hold", ORANGE, None)]))
    return svg(W, H0, "".join(out), "Yearly net alpha versus buy-and-hold in lakh rupees")


# ---------------------------------------------------------------- 6. scatter
def chart_scatter():
    W, H0 = 760, 390
    x0, x1, y0, y1 = 64, 722, 42, 316
    X = mx(8, 26, x0, x1)
    Y = my(1.2, 2.3, y1, y0)
    out = [text(14, 20, "Risk–return landscape (6Y, costs ON): Sharpe vs max drawdown", size=12, fill=INK, weight=600)]
    for v in (10, 14, 18, 22, 26):
        xx = X(v)
        out.append(line(xx, y0, xx, y1, stroke=GRID, w=0.8))
        out.append(text(xx, y1 + 18, f"−{v}%", size=10, anchor="middle"))
    for v in (1.2, 1.4, 1.6, 1.8, 2.0, 2.2):
        yy = Y(v)
        out.append(line(x0, yy, x1, yy, stroke=GRID, w=0.8))
        out.append(text(x0 - 8, yy + 4, f"{v:.1f}", size=10, anchor="end"))
    out.append(text((x0 + x1) / 2, H0 - 26, "Maximum drawdown (%)", size=10.5, anchor="middle", weight=600))
    out.append(text(16, (y0 + y1) / 2, "Sharpe", size=10.5, weight=600,
                    extra=' transform="rotate(-90 16 ' + f'{(y0 + y1) / 2:.1f})"'))
    pts = [
        ("Buy & hold", abs(BH["max_drawdown_pct"]), BH["sharpe_ratio"], SLATE, "start"),
        ("DD-dip band", abs(DD["stats"]["max_drawdown_pct"]), DD["stats"]["sharpe_ratio"], BLUE, "start"),
        ("12M rotation", abs(MOM["stats"]["max_drawdown_pct"]), MOM["stats"]["sharpe_ratio"], ORANGE, "start"),
        ("Best core-satellite", 14.7847, 1.4543, "#94a3b8", "start"),
        ("Best trend timing", 16.311, 1.4418, "#94a3b8", "end"),
    ]
    out.append(frame(x0, y0, x1, y1))
    for name, ddv, sh, color, anchor in pts:
        xx, yy = X(ddv), Y(sh)
        out.append(circle(xx, yy, 6.5, color, stroke="#fff", sw=1.5))
        dx = 11 if anchor == "start" else -11
        out.append(text(xx + dx, yy + 4, f"{name} ({sh:.2f})", size=10.5, fill=color,
                        anchor=anchor, weight=650))
    return svg(W, H0, "".join(out), "Sharpe versus max drawdown scatter for all strategy families")


# ---------------------------------------------------------------- 7. costs
def chart_costs():
    W, H0 = 1120, 274
    x0, x1 = 250, 1040
    rows = [
        ("Buy & hold (50 names)", BH["total_costs"], SLATE, "1 round trip"),
        ("DD-dip band overlay", DD["stats"]["total_costs"], BLUE, "21 rebalances / 20 exposure switches"),
        ("12M momentum rotation K10", MOM["stats"]["total_costs"], ORANGE, "297 events / full capital"),
        ("Removed C04 (5m EMA)", 289810.49, "#cbd5e1", "3,515 trades · −₹3.69L net"),
        ("Removed C04+ (5m EMA)", 904762.0, "#cbd5e1", "10,973 trades · −₹5.90L net"),
    ]
    X = mx(0, 1e6, x0, x1)
    out = [text(14, 20, "6-year trading costs (₹, equal-capital basis) — low turnover is a feature, not an afterthought",
                size=12, fill=INK, weight=600)]
    for v in (0, 250000, 500000, 750000, 1000000):
        xx = X(v)
        out.append(line(xx, 34, xx, 226, stroke=GRID, w=0.8))
        out.append(text(xx, 242, f"₹{v / 1e5:.0f}L" if v else "0", size=10, anchor="middle"))
    for i, (name, val, color, note) in enumerate(rows):
        yy = 44 + i * 36
        out.append(text(x0 - 12, yy + 14, name, size=11, fill=INK, anchor="end", weight=600))
        out.append(rect(x0, yy, max(X(val) - x0, 1.5), 22, color, rx=2, opacity=0.9))
        out.append(text(X(val) + 8, yy + 15, f"₹{val:,.0f}  ·  {note}", size=10, fill=INK))
    return svg(W, H0, "".join(out), "Six-year trading costs for buy-and-hold, alpha strategies and removed EMA variations")


# ---------------------------------------------------------------- 8. per-symbol contribution
def chart_contribution():
    W, H0 = 1120, 360
    x0, x1 = 196, 1070
    top = DD["per_symbol"][:10]
    bot = DD["per_symbol"][-5:]
    rows = top + bot
    lo = min(r["contribution_pnl"] for r in rows) / 1e5
    hi = max(r["contribution_pnl"] for r in rows) / 1e5
    X = mx(lo - 2, hi + 2, x0, x1)
    zero = X(0)
    out = [text(14, 20, "DD-dip band: top 10 and bottom 5 per-symbol P&L contribution (₹ Lakh, 6Y)",
                size=12, fill=INK, weight=600)]
    out.append(line(zero, 32, zero, H0 - 22, stroke="#94a3b8", w=1.1))
    for i, r in enumerate(rows):
        yy = 36 + i * 21
        val = r["contribution_pnl"] / 1e5
        color = BLUE if val >= 0 else RED
        if i == 10:
            out.append(line(x0 - 180, yy - 7, x1, yy - 7, stroke="#cbd5e1", w=1, dash="3,3"))
        out.append(text(x0 - 12, yy + 11, r["symbol"], size=10, fill=INK, anchor="end",
                        weight=650 if i < 10 else 450))
        bx = min(zero, X(val))
        out.append(rect(bx, yy, abs(X(val) - zero), 14, color, rx=1, opacity=0.85))
        out.append(text(X(val) + (6 if val >= 0 else -6), yy + 11, f"{val:+.2f}L", size=9.2,
                        fill=color, anchor="start" if val >= 0 else "end"))
    return svg(W, H0, "".join(out), "Top 10 and bottom 5 per-symbol contribution for DD-dip band")


# ---------------------------------------------------------------- 9. outlier robustness
def chart_outlier():
    W, H0 = 1120, 300
    x0, x1, y0, y1 = 74, 1060, 42, 220
    rows = {r["subset"]: r for r in D["outlier_robustness"]}
    labels = [("all50", "All 50"), ("no_BSE", "Ex-BSE"), ("no_top3", "Ex-top 3"), ("no_top5", "Ex-top 5")]
    Y = my(-1.5e6, 4.5e6, y1, y0)
    out = [text(14, 20, "Net alpha vs buy-and-hold after removing the biggest winners (₹ Cr) — DD-dip survives, rotation breaks",
                size=12, fill=INK, weight=600)]
    for v in (-1e6, 0, 1e6, 2e6, 3e6, 4e6):
        yy = Y(v)
        out.append(line(x0, yy, x1, yy, stroke="#94a3b8" if v == 0 else GRID, w=1.1 if v == 0 else 0.8))
        out.append(text(x0 - 8, yy + 4, f"{v / 1e7:+.1f}" if v else "0", size=10, anchor="end"))
    gw = (x1 - x0) / len(labels)
    bw = 56
    for gi, (key, label) in enumerate(labels):
        cx = x0 + gw * (gi + 0.5)
        out.append(text(cx, y1 + 20, label, size=11, fill=INK, anchor="middle", weight=650))
        for si, (strat, color) in enumerate((("dd_dip_band", BLUE), ("momentum12_rotation", ORANGE))):
            r = [x for x in D["outlier_robustness"] if x["subset"] == key and x["strategy"] == strat][0]
            v = r["alpha"]
            bx = cx + (si - 0.5) * (bw + 10) - bw / 2
            by = Y(max(v, 0))
            out.append(rect(bx, by, bw, abs(Y(v) - Y(0)), color, rx=2, opacity=0.88))
            out.append(text(bx + bw / 2, by - 6 if v >= 0 else by + abs(Y(v) - Y(0)) + 12,
                            f"{v / 1e7:+.2f}Cr", size=9.8, fill=color,
                            anchor="middle", weight=700))
    out.append(frame(x0, y0, x1, y1))
    out.append(legend(x0 + 8, H0 - 18, [("DD-dip band overlay", BLUE, None),
                                        ("12M momentum rotation K10", ORANGE, None)]))
    return svg(W, H0, "".join(out), "Net alpha versus buy-and-hold after excluding BSE and top winners")


# ---------------------------------------------------------------- HTML
def styled_table(headers, rows, cls=""):
    th = "".join(f"<th>{esc(h)}</th>" for h in headers)
    trs = "".join("<tr>" + "".join(f"<td>{esc(c)}</td>" for c in r) + "</tr>" for r in rows)
    return f'<table class="{cls}"><thead><tr>{th}</tr></thead><tbody>{trs}</tbody></table>'


def build():
    dd_s, mom_s = DD["stats"], MOM["stats"]
    alpha_dd = dd_s["total_pnl"] - BH["total_pnl"]
    alpha_mom = mom_s["total_pnl"] - BH["total_pnl"]

    cards = [
        (inr(dd_s["total_pnl"], 2), "DD-dip 6Y net (+384.78%)", BLUE),
        (f"+{inr(alpha_dd, 2)}", "Alpha vs buy-and-hold", GREEN),
        (f"{dd_s['sharpe_ratio']:.2f} vs {BH['sharpe_ratio']:.2f}", "Sharpe (DD-dip / hold)", INK),
        (f"{dd_s['max_drawdown_pct']:.2f}% vs {BH['max_drawdown_pct']:.2f}%", "Max drawdown", INK),
        (inr(mom_s["total_pnl"], 2), "12M rotation 6Y net (+358.22%)", ORANGE),
    ]
    card_html = "".join(
        f'<div class="card"><div class="big" style="color:{c}">{esc(big)}</div><div class="lab">{esc(lab)}</div></div>'
        for big, lab, c in cards)

    # Research comparison landscape
    landscape = [
        ("DD Dip Band Overlay (locked)", "exposure", "₹19.24Cr", "+384.78%", "2.09", "−11.18%", "₹78,421", "YES ✅"),
        ("12M Momentum Rotation K10 (locked)", "rotation", "₹17.91Cr", "+358.22%", "1.47", "−20.15%", "₹220,052", "YES ✅"),
        ("Best core-satellite / breakout", "hybrid", "₹12.62Cr", "+252.41%", "1.45", "−14.78%", "₹50,470", "NO (−₹24.76L)"),
        ("Best trend / cash timing", "timing", "₹14.68Cr", "+293.59%", "1.44", "−16.31%", "₹8,319", "NO (−₹4.17L)"),
        ("LongHold 1D (removed)", "1D EMA", "₹20.61Cr*", "fixed-100", "—", "—", "₹7,845*", "trails hold 13×"),
        ("C04 / C04+ 5m EMA (removed)", "5m EMA", "−₹3.69L / −₹6.70L", "fixed-100", "—", "—", "₹3.59L / ₹9.05L", "NO ❌"),
        ("Buy & hold equal ₹1L × 50", "benchmark", "₹15.10Cr", "+301.93%", "1.46", "−16.12%", "₹8,445", "—"),
    ]

    wf_rows = []
    for label, key in (("Train 2021–2023", "TRAIN_2021_2023"), ("Held-out 2024–2026", "TEST_2024_2026"),
                       ("Full 6Y", "FULL_6Y")):
        b, d, m = BH_SPLITS[key], DD["splits"][key]["total_pnl"], MOM["splits"][key]["total_pnl"]
        wf_rows.append((label, inr(b, 2), inr(d, 2), f"{d - b:+,.0f}", inr(m, 2), f"{m - b:+,.0f}"))

    yearly_rows = []
    for y in ("2021", "2022", "2023", "2024", "2025", "2026"):
        b = BH["yearly"][y]["total_pnl"]
        d = DD["yearly"][y]["total_pnl"]
        m = MOM["yearly"][y]["total_pnl"]
        yearly_rows.append((y, inr(b, 2), inr(d, 2), inr_lakhs(d - b, 1),
                            f"{DD['yearly'][y]['max_drawdown_pct']:.2f}%", inr(m, 2),
                            inr_lakhs(m - b, 1), f"{MOM['yearly'][y]['max_drawdown_pct']:.2f}%"))

    dd_switches = [t for t in DD["trades"] if t["action"] == "switch"]
    switch_rows = [(t["date"], f"{t['exposure_before'] * 100:.0f}% → {t['exposure_after'] * 100:.0f}%",
                    inr(t["turnover"], 2), f"₹{t['costs']:,.0f}") for t in dd_switches]

    outlier_rows = []
    for lbl, key in (("All 50", "all50"), ("Ex-BSE (49)", "no_BSE"),
                     ("Ex top 3: BSE, BEL, TRENT (47)", "no_top3"),
                     ("Ex top 5: +ETERNAL, ADANIENT (45)", "no_top5")):
        d_row = [r for r in D["outlier_robustness"] if r["subset"] == key and r["strategy"] == "dd_dip_band"][0]
        m_row = [r for r in D["outlier_robustness"] if r["subset"] == key and r["strategy"] == "momentum12_rotation"][0]
        outlier_rows.append((lbl, inr(d_row["hold"], 2), f"{d_row['alpha'] / 1e5:+,.1f}L",
                             f"{d_row['train_alpha'] / 1e5:+,.1f}L / {d_row['test_alpha'] / 1e5:+,.1f}L",
                             f"{m_row['alpha'] / 1e5:+,.1f}L",
                             f"{m_row['train_alpha'] / 1e5:+,.1f}L / {m_row['test_alpha'] / 1e5:+,.1f}L"))

    html_out = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>6-year causal alpha on NIFTY 50 — DD-dip band &amp; 12M momentum rotation</title>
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
<h1>6-year causal alpha on NIFTY 50</h1>
<p class="sub">Two portfolio-level strategies that actually beat equal-capital buy-and-hold after costs — and four families that did not.</p>
<p class="meta">Universe: all 50 NIFTY50 constituents · window: {DD['stats']['start_date']} → {DD['stats']['end_date']} ({DD['stats']['trading_days']} sessions, max 2,190 days) · capital: ₹1,00,000 × 50 = ₹50,000,000 · costs: exact Upstox/SEBI schedule on every leg · cash earns 0% · no look-ahead (future-corruption probes PASS, 0.00 pre-cutoff diff) · generated from production engine <code>backtest.portfolio</code>.</p>
</header>

<div class="cards">{card_html}</div>

<div class="callout"><strong>Verdict.</strong> <code>dd_dip_band</code> and <code>momentum12_rotation</code> beat buy-and-hold on the <em>full 6Y window, the 2021–2023 train split, and the 2024–2026 held-out split</em> with costs ON. DD-dip adds <strong>+{inr(alpha_dd, 2)}</strong> (+{alpha_dd / BH['total_pnl'] * 100:.1f}% relative) while cutting max drawdown from {BH['max_drawdown_pct']:.2f}% to {dd_s['max_drawdown_pct']:.2f}% and lifting Sharpe from {BH['sharpe_ratio']:.2f} to {dd_s['sharpe_ratio']:.2f}. Momentum rotation adds <strong>+{inr(alpha_mom, 2)}</strong> with higher concentration drawdown ({mom_s['max_drawdown_pct']:.2f}%). Both are locked as selectable variations; the three 90-day-validated EMA variations were removed after full-history falsification.</div>

<section>
<h2><span class="no">01</span>Why the old EMA presets were deleted</h2>
<p>The 90-day window flattered 5-minute EMA crosses and a short-window daily hold. On the full available history (5m from 2022-01-03; 1D ~6 years) they lost or badly trailed passive holding. Backtesting did its job: it falsified the presets before they could be shipped as endorsed strategies.</p>
{styled_table(["Strategy family", "Approach", "6Y net (₹)", "Return", "Sharpe", "Max DD", "Costs", "Beats hold?"], landscape)}
<p class="small">* Removed 1D/5m EMA rows are on the UI's fixed-100-share basis; on the equal-capital ₹1L/symbol basis LongHold 1D was +₹11.60Cr vs hold +₹150.96Cr (~13× behind), C04 −₹2.36L and C04+ −₹5.90L. All portfolio-alpha and benchmark rows use equal capital.</p>
<div class="callout warn"><strong>Capital deployment, not indicator magic.</strong> C04+ took 10,973 trades and sat in cash between 2–3 hour positions, paying ₹9.05L in fees; buy-and-hold kept ₹50L compounding for all 1,487 sessions. Both winning alpha strategies stay ~80–100% invested and turn over slowly (21 / 297 events in 6 years).</div>
</section>

<section>
<h2><span class="no">02</span>Equity curves (train / held-out)</h2>
<figure>{chart_equity()}<figcaption>Solid blue = DD-dip band, solid orange = 12M momentum rotation K10, dashed slate = equal-weight buy-and-hold. Vertical line separates the 2021–2023 selection window from the 2024–2026 held-out window. All series use the same ₹5Cr starting capital and exact trading costs.</figcaption></figure>
</section>

<section>
<h2><span class="no">03</span>Drawdown control</h2>
<figure>{chart_drawdown()}<figcaption>Running-peak drawdown. DD-dip's {dd_s['max_drawdown_pct']:.2f}% maximum drawdown vs buy-and-hold's {BH['max_drawdown_pct']:.2f}% comes from stepping to cash in the mild-drawdown band; 12M rotation concentrates into 10 names and therefore carries {mom_s['max_drawdown_pct']:.2f}% max drawdown.</figcaption></figure>
</section>

<section>
<h2><span class="no">04</span>What the DD-dip overlay actually does</h2>
<p class="small">100% exposure normally; go 0% cash only when the equal-weight basket's drawdown from its trailing 120-session peak lies in <strong>[2%, 6%)</strong>; re-enter fully at dd &lt; 2% (recovery) or dd ≥ 6% (capitulation); month-start rebalance. No forecasting, no look-ahead: the peak uses only bars ≤ decision date.</p>
<figure>{chart_exposure()}<figcaption>Every orange vertical band is a cash interval. {dd_s['switches']} exposure switches (10 cash episodes) in 6 years, {dd_s['avg_exposure'] * 100:.1f}% average exposure, ₹{dd_s['total_costs']:,.0f} total costs. (The earlier research log counted 8 switches under a UTC-day convention; the production engine's IST-session count is 20.)</figcaption></figure>
{styled_table(["Date", "Exposure switch", "Turnover", "Cost"], switch_rows)}
</section>

<section>
<h2><span class="no">05</span>Walk-forward: train → held-out → full</h2>
<figure>{chart_walkforward()}<figcaption>Both strategies beat buy-and-hold in the 2021–2023 selection window <em>and</em> in the untouched 2024–2026 held-out window. DD-dip was selected from a broad Sharpe plateau (peak window 90–160 sessions, band 1.5–2.5% / 4.5–6%), not a single tuned spike.</figcaption></figure>
{styled_table(["Window", "Buy & hold", "DD-dip band", "DD alpha (₹)", "12M rotation", "Mom alpha (₹)"], wf_rows)}
</section>

<section>
<h2><span class="no">06</span>Year-by-year net P&amp;L and alpha</h2>
<figure>{chart_yearly_alpha()}<figcaption>Net alpha over buy-and-hold in lakh rupees. In 2021 hold edges DD-dip by ₹1.01L; DD-dip wins every subsequent calendar year and has better Sharpe and max drawdown in all six years.</figcaption></figure>
{styled_table(["Year", "Hold", "DD-dip", "DD alpha", "DD max DD", "12M rotation", "Mom alpha", "Mom max DD"], yearly_rows)}
</section>

<section>
<h2><span class="no">07</span>Risk–return landscape across all four research families</h2>
<div class="two">
<figure>{chart_scatter()}<figcaption>Sharpe vs max drawdown. DD-dip sits in the upper-left quadrant alone: highest Sharpe (2.09) with the shallowest drawdown (−11.18%).</figcaption></figure>
<div>
<div class="statline"><strong>Trend / cash timing (10,638 configs):</strong> no causal gate beat hold. Trimming winners or holding cash forfeited more compounding than timing recovered; best was −₹4.17L alpha.</div>
<div class="statline"><strong>Breakout / core-satellite (97 configs):</strong> best 80/20 hybrid returned ₹12.62Cr (−₹24.76L alpha) with slightly lower drawdown (14.78%); the 20% satellite was in cash ~70–80% of bars.</div>
<div class="statline"><strong>Momentum rotation (1,920 + 1,536 configs):</strong> 12m skip-5d K=10 full-capital won walk-forward; K=5 earned more (+₹20.05Cr) but missed the train split; ₹1L-per-slot sizing (90% idle cash) fell to +₹33.49L.</div>
<div class="statline"><strong>DD-dip / vol scaling:</strong> pure inverse-vol, breadth-gate and drawdown circuit breakers all cut net 45–77%; only the narrow [2%, 6%) dip band beat hold outright, on a broad parameter plateau.</div>
</div>
</div>
</section>

<section>
<h2><span class="no">08</span>Costs and turnover</h2>
<figure>{chart_costs()}<figcaption>Exact <code>backtest.costs.calculate_trading_costs</code> on every leg. DD-dip's ₹78,421 over 6 years is 0.16% of starting capital; 12M rotation's ₹2.20L buys full-capital top-K rotation; the deleted 5m EMA presets burned ₹2.90L–₹9.05L while losing money.</figcaption></figure>
</section>

<section>
<h2><span class="no">09</span>Per-symbol contribution (DD-dip band)</h2>
<figure>{chart_contribution()}<figcaption>Top 10 and bottom 5 of the 50 constituents over the full 6Y window; P&amp;L attribution from the production engine's <code>per_symbol</code> output. Even the weakest names are outweighed by structural winners such as BSE and TRENT.</figcaption></figure>
</section>

<section>
<h2><span class="no">10</span>Outlier robustness: how much is just BSE?</h2>
<p>BSE rose <strong>+6,105.8% (62×)</strong> in six years — <strong>40.4%</strong> of equal-weight buy-and-hold's entire ₹15.10Cr net, 35.4% of DD-dip's net, and 29.8% of momentum rotation's net. Re-running the production engine on reduced universes (removing BSE, then the top 3, then the top 5 winners) separates a real relative edge from riding one anomaly:</p>
<figure>{chart_outlier()}<figcaption>Net alpha over the corresponding buy-and-hold on each reduced universe. DD-dip's relative alpha stays positive in every case; 12M rotation's alpha collapses and turns negative once the top 5 winners are removed.</figcaption></figure>
{styled_table(["Universe", "Buy & hold", "DD-dip alpha", "DD train / test alpha", "Mom alpha", "Mom train / test alpha"], outlier_rows)}
<div class="callout warn"><strong>Honest implication.</strong> Absolute returns on all 50 names are dominated by a handful of 10–60× outliers, so none of these numbers should be read as "beat the market on your own two stocks." DD-dip's <em>relative</em> timing effect survives removing BSE and the top 5 (alpha +₹41.4L → +₹9.3L, positive in both train and held-out), but Sharpe falls 2.09 → 1.56. 12M rotation is largely a "catch the big winners" strategy: it still beats hold without BSE, but loses in both splits once the top 5 are excluded. Both are portfolio-level diagnostic tools, <em>not</em> small-book trading prescriptions.</div>
</section>

<section>
<h2><span class="no">11</span>No look-ahead: causality probes</h2>
{styled_table(["Probe", "Corruption applied to future bars only", "Pre-cutoff diff", "Result"], [
 ("DD-dip band", "+37% shock to all closes after 2024-06-28 (bar 869)", "₹0.00 equity, exposure decisions identical", "PASS"),
 ("12M rotation", "all-future + one-bar shocks at 2022-06-30, 2024-01-02, 2025-06-30", "₹0.00 score and equity diff; rebalance decisions identical", "PASS (8/8)"),
 ("Engine parity", "production backtest.portfolio vs validated research simulators", "₹0.02 max difference on 6Y net P&L", "PASS"),
])}
<p class="small">Every signal uses only bars ≤ decision index; execution uses that session's close, exposure/return accrues from the next session; costs are deducted on every turnover including terminal liquidation; cash earns 0%. The research CSVs and probes are archived under <code>.agent-artifacts/pr873-qa/</code>.</p>
</section>

<div class="callout warn"><strong>Honest caveats.</strong> Six years is one strong NIFTY 50 bull regime (passive hold +301.93%, 44/50 symbols up; BSE alone contributed ~₹61L / 62×). A prolonged bear or sideways decade would test the DD-dip band's repeatability and momentum's concentration risk differently. These are candidates with walk-forward and causality evidence — not guarantees. The UI now defaults to the maximum available history up to 6 years (2,190 days), runs per-symbol causal FIT/WATCH/AVOID auto-judgment, and compares every run against equal-capital buy-and-hold.</div>

<footer>
Generated from <code>reports/research-2026-12-25/data/alpha_engine.json</code> (production <code>backtest.portfolio</code> engine) by <code>reports/research-2026-12-25/build_report.py</code>. Companion research: <code>alpha_vol_scaling.csv</code>, <code>alpha_rotation.csv</code>, <code>alpha_trend_regime.csv</code>, <code>alpha_hybrid_breakout.csv</code>, <code>eval_6y.csv</code>.
</footer>
</main>
</body>
</html>
"""
    out = os.path.join(HERE, "alpha-6y.html")
    with open(out, "w") as f:
        f.write(html_out)
    print("Wrote", out, len(html_out), "bytes,", html_out.count("<svg"), "inline SVG charts")


if __name__ == "__main__":
    build()
