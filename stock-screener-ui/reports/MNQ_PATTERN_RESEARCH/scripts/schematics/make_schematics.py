#!/usr/bin/env python3
"""Stylized pattern schematics for MNQ_PATTERN_RESEARCH_report.html.

Draws dark-theme reference diagrams for the 49 entries of
``chart_patterns.detectors.common.PATTERN_CATALOG``:

* five family contact sheets (candlestick, reversal, continuation,
  curve/cup, harmonic), and
* a catalog overview index grouped by family with direction colouring.

These are *stylized schematics* - hand-drawn shapes that illustrate the
pattern geometry. They are explicitly NOT market data, not a backtest and
not a claim about any symbol or timeframe.

Outputs (all under reports/MNQ_PATTERN_RESEARCH/figures/schematics/):
    family_candlestick.png
    family_reversal.png
    family_continuation.png
    family_curve_cup.png
    family_harmonics.png
    pattern_catalog_overview.png
    manifest.json

Run from anywhere:
    python reports/MNQ_PATTERN_RESEARCH/scripts/schematics/make_schematics.py
"""

from __future__ import annotations

import csv
import json
import sys
from pathlib import Path

import matplotlib

matplotlib.use("Agg")

import matplotlib.pyplot as plt
import numpy as np
from matplotlib.patches import FancyBboxPatch, Rectangle

REPORT_ROOT = Path(__file__).resolve().parents[2]
REPO_ROOT = REPORT_ROOT.parents[1]
OUT_DIR = REPORT_ROOT / "figures" / "schematics"

# Read-only import of the catalog so names/families never drift.
sys.path.insert(0, str(REPO_ROOT))
from chart_patterns.detectors.common import PATTERN_CATALOG  # noqa: E402

# ---------------------------------------------------------------------------
# Palette
# ---------------------------------------------------------------------------
BG = "#0D1117"
PANEL = "#161B22"
TEXT = "#E6EDF3"
MUTED = "#8B949E"
GRID = "#30363D"
BULL = "#3FB950"
BEAR = "#F85149"
NEUTRAL = "#D29922"
DIR_COLOR = {"bullish": BULL, "bearish": BEAR, "neutral": NEUTRAL}

FAMILY_TITLE = {
    "candlestick": "Candlestick Patterns",
    "reversal": "Reversal Patterns",
    "continuation": "Continuation Patterns",
    "curve_cup": "Curve & Cup Patterns",
    "harmonic": "Harmonic Patterns",
}
FAMILY_ORDER = ["candlestick", "reversal", "continuation", "curve_cup", "harmonic"]

plt.rcParams.update(
    {
        "font.family": "DejaVu Sans",
        "text.color": TEXT,
        "axes.edgecolor": GRID,
        "axes.labelcolor": TEXT,
        "xtick.color": MUTED,
        "ytick.color": MUTED,
        "figure.facecolor": BG,
        "savefig.facecolor": BG,
    }
)

DISCLAIMER = "Stylized schematic - shape reference only, NOT market data."


# ---------------------------------------------------------------------------
# Shape specs (normalised 0..1, y = price)
# ---------------------------------------------------------------------------
# y-lists for the structural families; x is spread evenly.
SHAPES: dict[str, dict] = {
    # -- reversal, bullish -------------------------------------------------
    "falling_wedge": dict(y=[0.88, 0.72, 0.78, 0.60, 0.66, 0.46, 0.52, 0.36, 0.44, 0.58, 0.72],
                          trend="converge"),
    "diamond_bottom": dict(y=[0.78, 0.58, 0.66, 0.42, 0.55, 0.24, 0.16, 0.30, 0.42, 0.60, 0.76],
                           trend="converge"),
    "triple_bottom": dict(y=[0.72, 0.45, 0.24, 0.52, 0.74, 0.26, 0.54, 0.73, 0.28, 0.55, 0.82],
                          neck=True),
    "double_bottom": dict(y=[0.76, 0.50, 0.26, 0.56, 0.79, 0.30, 0.56, 0.80, 0.90], neck=True),
    "w_pattern": dict(y=[0.70, 0.46, 0.30, 0.54, 0.72, 0.34, 0.58, 0.80], neck=True),
    "inverse_head_shoulders": dict(
        y=[0.60, 0.42, 0.52, 0.25, 0.45, 0.15, 0.42, 0.30, 0.55, 0.70], neck=True),
    "rounding_bottom": dict(
        y=[0.78, 0.66, 0.52, 0.40, 0.31, 0.26, 0.24, 0.26, 0.31, 0.40, 0.52, 0.66, 0.78]),
    "v_bottom": dict(y=[0.82, 0.62, 0.42, 0.20, 0.34, 0.56, 0.78]),
    # -- reversal, bearish -------------------------------------------------
    "rising_wedge": dict(y=[0.20, 0.38, 0.32, 0.50, 0.44, 0.62, 0.56, 0.72, 0.64, 0.50, 0.34],
                         trend="converge"),
    "inverse_w": dict(y=[0.32, 0.56, 0.72, 0.48, 0.28, 0.66, 0.42, 0.20], neck=True),
    "head_shoulders": dict(
        y=[0.34, 0.55, 0.45, 0.72, 0.50, 0.84, 0.48, 0.68, 0.42, 0.55, 0.30], neck=True),
    "triple_top": dict(y=[0.28, 0.55, 0.76, 0.48, 0.26, 0.74, 0.46, 0.27, 0.72, 0.45, 0.18],
                       neck=True),
    "diamond_top": dict(y=[0.22, 0.42, 0.34, 0.58, 0.45, 0.76, 0.84, 0.70, 0.58, 0.40, 0.24],
                        trend="converge"),
    "v_top": dict(y=[0.18, 0.38, 0.58, 0.80, 0.66, 0.44, 0.22]),
    # -- reversal, neutral -------------------------------------------------
    "one_two_three_reversal": dict(y=[0.80, 0.62, 0.70, 0.50, 0.60, 0.42, 0.52, 0.34, 0.30],
                                  trend="converge"),
    "broadening_formation": dict(y=[0.50, 0.66, 0.38, 0.74, 0.30, 0.84, 0.22, 0.90],
                                 trend="diverge"),
    # -- continuation ------------------------------------------------------
    "ascending_channel": dict(y=[0.22, 0.38, 0.30, 0.48, 0.40, 0.58, 0.50, 0.68, 0.60, 0.78, 0.70],
                              trend="parallel"),
    "descending_channel": dict(
        y=[0.78, 0.62, 0.70, 0.52, 0.60, 0.42, 0.50, 0.32, 0.40, 0.22, 0.30], trend="parallel"),
    "bull_flag": dict(y=[0.20, 0.44, 0.60, 0.74, 0.78, 0.70, 0.66, 0.68, 0.62, 0.70, 0.84],
                      flag=True),
    "bear_flag": dict(y=[0.80, 0.56, 0.40, 0.26, 0.22, 0.30, 0.34, 0.32, 0.38, 0.30, 0.16],
                      flag=True),
    "pennant": dict(y=[0.20, 0.44, 0.62, 0.76, 0.70, 0.74, 0.66, 0.72, 0.64, 0.76, 0.88],
                    flag=True),
    "rectangle": dict(y=[0.35, 0.65, 0.38, 0.62, 0.36, 0.64, 0.40, 0.60, 0.42, 0.58, 0.70],
                      trend="box"),
    "ascending_triangle": dict(
        y=[0.50, 0.64, 0.40, 0.62, 0.32, 0.64, 0.24, 0.62, 0.36, 0.66, 0.80], trend="converge"),
    "descending_triangle": dict(
        y=[0.50, 0.36, 0.60, 0.38, 0.68, 0.36, 0.76, 0.38, 0.65, 0.34, 0.20], trend="converge"),
    "consolidation": dict(y=[0.50, 0.55, 0.48, 0.56, 0.50, 0.54, 0.49, 0.55, 0.52, 0.56, 0.62],
                          trend="box"),
    "symmetric_triangle": dict(
        y=[0.50, 0.66, 0.34, 0.62, 0.38, 0.58, 0.42, 0.56, 0.46, 0.54, 0.62], trend="converge"),
    # -- curve / cup -------------------------------------------------------
    "curve_bearish": dict(
        y=[0.24, 0.30, 0.42, 0.56, 0.68, 0.76, 0.80, 0.78, 0.70, 0.58, 0.42, 0.26]),
    "cup_handle": dict(
        y=[0.72, 0.58, 0.44, 0.34, 0.27, 0.25, 0.28, 0.36, 0.48, 0.62, 0.70, 0.64, 0.60, 0.66, 0.78],
        rim=True, handle=True),
    "inverse_cup_handle": dict(
        y=[0.28, 0.42, 0.56, 0.66, 0.73, 0.75, 0.72, 0.64, 0.52, 0.38, 0.30, 0.36, 0.40, 0.34, 0.22],
        rim=True, handle=True),
}

# Gap-style panels: explicit candles (x, open, close, low, high, colour)
GAPS: dict[str, dict] = {
    "breakaway_gap": dict(
        kind="up",
        candles=[(0.12, 0.34, 0.40, 0.31, 0.43, "g"), (0.23, 0.40, 0.36, 0.33, 0.44, "r"),
                 (0.34, 0.36, 0.44, 0.34, 0.47, "g"), (0.45, 0.56, 0.64, 0.54, 0.67, "g"),
                 (0.56, 0.64, 0.60, 0.57, 0.68, "r"), (0.67, 0.60, 0.70, 0.58, 0.73, "g"),
                 (0.78, 0.70, 0.78, 0.68, 0.81, "g")],
        bands=[(0.36, 0.47, 0.10, 0.07)]),
    "exhaustion_gap": dict(
        kind="down",
        candles=[(0.12, 0.30, 0.36, 0.28, 0.38, "g"), (0.23, 0.36, 0.42, 0.34, 0.44, "g"),
                 (0.34, 0.42, 0.50, 0.40, 0.52, "g"), (0.45, 0.50, 0.58, 0.48, 0.60, "g"),
                 (0.56, 0.58, 0.66, 0.56, 0.68, "g"), (0.67, 0.76, 0.70, 0.74, 0.82, "r"),
                 (0.78, 0.64, 0.56, 0.54, 0.66, "r"), (0.89, 0.56, 0.48, 0.46, 0.58, "r")],
        bands=[(0.60, 0.68, 0.10, 0.06)]),
    "island_reversal": dict(
        kind="island",
        candles=[(0.10, 0.34, 0.40, 0.32, 0.42, "g"), (0.20, 0.40, 0.36, 0.34, 0.43, "r"),
                 (0.30, 0.36, 0.44, 0.35, 0.46, "g"), (0.42, 0.54, 0.58, 0.52, 0.60, "g"),
                 (0.52, 0.58, 0.55, 0.55, 0.61, "r"), (0.64, 0.46, 0.50, 0.44, 0.48, "r"),
                 (0.74, 0.50, 0.44, 0.42, 0.52, "r"), (0.84, 0.44, 0.38, 0.36, 0.46, "r")],
        bands=[(0.32, 0.46, 0.09, 0.06), (0.56, 0.48, 0.09, 0.07)]),
}

# Harmonic XABCD vertices and the conceptual ratio tag (definitional, not data).
HARMONICS: dict[str, dict] = {
    "abcd": dict(points=[(0.08, 0.30), (0.30, 0.78), (0.46, 0.52), (0.68, 0.70), (0.92, 0.34)],
                 tag="AB \u2248 CD"),
    "gartley": dict(points=[(0.08, 0.30), (0.30, 0.78), (0.46, 0.52), (0.68, 0.70), (0.92, 0.34)],
                    tag="D \u2248 0.618 XA"),
    "bat": dict(points=[(0.08, 0.28), (0.30, 0.80), (0.48, 0.56), (0.70, 0.72), (0.92, 0.30)],
                tag="D \u2248 0.886 XA"),
    "butterfly": dict(points=[(0.08, 0.34), (0.30, 0.76), (0.48, 0.50), (0.68, 0.64), (0.92, 0.20)],
                      tag="D \u2248 1.27 XA"),
    "crab": dict(points=[(0.08, 0.36), (0.30, 0.74), (0.48, 0.48), (0.68, 0.62), (0.92, 0.14)],
                 tag="D \u2248 1.618 XA"),
}

# Candlestick glyphs: (x, open, close, low, high); green = up, red = down.
CANDLES: dict[str, list[tuple[float, float, float, float, float]]] = {
    "hammer": [(0.50, 0.64, 0.68, 0.18, 0.72)],
    "shooting_star": [(0.50, 0.26, 0.30, 0.24, 0.80)],
    "bullish_engulfing": [(0.44, 0.48, 0.60, 0.45, 0.62), (0.56, 0.38, 0.66, 0.35, 0.68)],
    "bearish_engulfing": [(0.44, 0.58, 0.46, 0.44, 0.60), (0.56, 0.66, 0.36, 0.34, 0.68)],
    "morning_star": [(0.38, 0.62, 0.48, 0.45, 0.64), (0.50, 0.44, 0.45, 0.40, 0.47),
                     (0.62, 0.46, 0.66, 0.44, 0.68)],
    "evening_star": [(0.38, 0.36, 0.50, 0.34, 0.52), (0.50, 0.54, 0.53, 0.51, 0.56),
                     (0.62, 0.52, 0.34, 0.32, 0.54)],
    "bullish_harami": [(0.44, 0.62, 0.38, 0.35, 0.64), (0.56, 0.46, 0.55, 0.44, 0.57)],
    "bearish_harami": [(0.44, 0.38, 0.62, 0.36, 0.64), (0.56, 0.55, 0.46, 0.44, 0.57)],
    "piercing_line": [(0.44, 0.62, 0.44, 0.42, 0.64), (0.56, 0.38, 0.55, 0.36, 0.57)],
    "dark_cloud_cover": [(0.44, 0.38, 0.56, 0.36, 0.58), (0.56, 0.60, 0.45, 0.43, 0.62)],
    "three_white_soldiers": [(0.36, 0.30, 0.40, 0.28, 0.42), (0.50, 0.38, 0.50, 0.36, 0.52),
                             (0.64, 0.48, 0.60, 0.46, 0.62)],
    "black_crows": [(0.36, 0.62, 0.50, 0.48, 0.64), (0.50, 0.52, 0.40, 0.38, 0.54),
                    (0.64, 0.42, 0.30, 0.28, 0.44)],
}


# ---------------------------------------------------------------------------
# Small drawing helpers
# ---------------------------------------------------------------------------
def style_panel(ax, title: str, direction: str) -> None:
    ax.set_facecolor(PANEL)
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)
    ax.set_xticks([])
    ax.set_yticks([])
    for spine in ax.spines.values():
        spine.set_color(GRID)
        spine.set_linewidth(0.8)
    ax.set_title(title, fontsize=9.5, color=TEXT, pad=4, fontweight="bold")
    ax.text(0.5, 0.965, direction.upper(), transform=ax.transAxes, ha="center", va="top",
            fontsize=7.6, color=DIR_COLOR[direction], fontweight="bold")


def draw_candle(ax, x: float, o: float, c: float, lo: float, hi: float, w: float = 0.14) -> None:
    col = BULL if c > o else BEAR if c < o else NEUTRAL
    ax.plot([x, x], [lo, hi], color=col, lw=1.0, zorder=3, solid_capstyle="round")
    height = max(abs(c - o), 0.012)
    ax.add_patch(Rectangle((x - w / 2, min(o, c)), w, height, facecolor=col, edgecolor=col,
                           lw=0.7, zorder=4))


def draw_arrow(ax, x: float, y: float, direction: str, color: str) -> None:
    if direction == "bullish":
        dy = 0.20
    elif direction == "bearish":
        dy = -0.20
    else:
        dy = 0.0
    if dy == 0.0:
        ax.annotate("", xy=(min(x + 0.12, 0.98), y), xytext=(x, y),
                    arrowprops=dict(arrowstyle="-|>", color=color, lw=1.3))
    else:
        ax.annotate("", xy=(x, min(max(y + dy, 0.08), 0.92)), xytext=(x, y),
                    arrowprops=dict(arrowstyle="-|>", color=color, lw=1.3))


def _extrema(y: np.ndarray):
    maxima = [i for i in range(1, len(y) - 1) if y[i] >= y[i - 1] and y[i] >= y[i + 1]]
    minima = [i for i in range(1, len(y) - 1) if y[i] <= y[i - 1] and y[i] <= y[i + 1]]
    return maxima, minima


def draw_trend(ax, x: np.ndarray, y: np.ndarray, mode: str) -> None:
    maxima, minima = _extrema(y)
    xx = np.array([0.04, 0.96])

    def line(px, py):
        if len(px) < 2:
            return
        coef = np.polyfit(x[px], y[py], 1)
        yy = np.polyval(coef, xx)
        ax.plot(xx, np.clip(yy, 0.04, 0.94), color=MUTED, lw=0.9, ls=(0, (4, 3)),
                alpha=0.85, zorder=1)

    if mode == "box":
        if maxima and minima:
            hi, lo = np.mean(y[maxima]), np.mean(y[minima])
            ax.plot(xx, [hi, hi], color=MUTED, lw=0.9, ls=(0, (4, 3)), alpha=0.85, zorder=1)
            ax.plot(xx, [lo, lo], color=MUTED, lw=0.9, ls=(0, (4, 3)), alpha=0.85, zorder=1)
    elif mode == "parallel":
        resid = y - np.polyval(np.polyfit(x, y, 1), x)
        off_hi, off_lo = resid.max(), resid.min()
        ax.plot(xx, np.clip(np.polyval(np.polyfit(x, y, 1), xx) + off_hi, 0.04, 0.94),
                color=MUTED, lw=0.9, ls=(0, (4, 3)), alpha=0.85, zorder=1)
        ax.plot(xx, np.clip(np.polyval(np.polyfit(x, y, 1), xx) + off_lo, 0.04, 0.94),
                color=MUTED, lw=0.9, ls=(0, (4, 3)), alpha=0.85, zorder=1)
    else:
        line(maxima, maxima)
        line(minima, minima)


def draw_polyline(ax, pid: str, direction: str) -> None:
    spec = SHAPES[pid]
    y = np.asarray(spec["y"], dtype=float)
    x = np.linspace(0.08, 0.92, len(y))
    color = DIR_COLOR[direction]

    ax.fill_between(x, 0.06, y, color=color, alpha=0.10, zorder=1)
    ax.plot(x, y, color=color, lw=1.8, solid_joinstyle="round", zorder=3)

    if spec.get("trend"):
        draw_trend(ax, x, y, spec["trend"])

    if spec.get("neck"):
        level = y[1:-1].max() if direction == "bullish" else y[1:-1].min()
        ax.plot([0.05, 0.95], [level, level], color=MUTED, lw=0.9, ls=(0, (3, 2)),
                alpha=0.9, zorder=2)
        ax.text(0.06, level + 0.02, "neckline", fontsize=7.0, color=MUTED, va="bottom")

    if spec.get("flag"):
        seg = y[(x >= 0.55) & (x <= 0.82)]
        lo, hi = float(seg.min()) - 0.05, float(seg.max()) + 0.05
        ax.add_patch(Rectangle((0.56, lo), 0.24, hi - lo, fill=False, edgecolor=MUTED,
                               lw=0.9, ls=(0, (3, 2)), zorder=2))
        ax.text(0.68, lo - 0.02, "flag", fontsize=7.0, color=MUTED, ha="center", va="top")

    if spec.get("rim"):
        rim = max(y[0], y[10] if len(y) > 10 else y[0])
        ax.plot([0.05, 0.70], [rim, rim], color=MUTED, lw=0.9, ls=(0, (3, 2)), zorder=2)
        ax.text(0.06, rim + 0.02, "rim", fontsize=7.0, color=MUTED, va="bottom")
    if spec.get("handle"):
        ax.text(0.68, 0.44, "handle", fontsize=7.0, color=MUTED, ha="center", va="top")

    draw_arrow(ax, 0.93, float(y[-1]), direction, color)


def draw_gap(ax, pid: str, direction: str) -> None:
    spec = GAPS[pid]
    for (x, o, c, lo, hi, _col) in spec["candles"]:
        draw_candle(ax, x, o, c, lo, hi, w=0.055)
    for (x, y, w, h) in spec["bands"]:
        ax.add_patch(Rectangle((x, y), w, h, facecolor=GRID, edgecolor=MUTED, lw=0.7,
                               alpha=0.55, hatch="///", zorder=2))
    ax.text(0.95, 0.90, "gap", fontsize=7.2, color=MUTED, ha="right")
    draw_arrow(ax, 0.90, 0.55 if spec["kind"] != "down" else 0.45, direction,
               DIR_COLOR[direction])


def draw_candles(ax, pid: str, direction: str) -> None:
    for (x, o, c, lo, hi) in CANDLES[pid]:
        draw_candle(ax, x, o, c, lo, hi)
    draw_arrow(ax, 0.82, 0.45, direction, DIR_COLOR[direction])


def draw_harmonic(ax, pid: str) -> None:
    spec = HARMONICS[pid]
    pts = np.asarray(spec["points"], dtype=float)
    ax.plot(pts[:, 0], pts[:, 1], color=NEUTRAL, lw=1.5, zorder=3)
    ax.scatter(pts[:, 0], pts[:, 1], s=16, color=TEXT, zorder=4)
    labels = ["X", "A", "B", "C", "D"]
    offsets = [(0, -0.055), (0, 0.045), (0, 0.045), (0, 0.045), (0, -0.06)]
    for (px, py), lab, (ox, oy) in zip(pts, labels, offsets):
        ax.text(px + ox, min(max(py + oy, 0.04), 0.93), lab, fontsize=8.0, color=TEXT,
                ha="center", va="center", fontweight="bold")
    for i, leg in enumerate(["XA", "AB", "BC", "CD"]):
        mx = (pts[i, 0] + pts[i + 1, 0]) / 2
        my = (pts[i, 1] + pts[i + 1, 1]) / 2
        dx, dy = pts[i + 1] - pts[i]
        norm = np.hypot(dx, dy) or 1.0
        nx, ny = -dy / norm, dx / norm
        if nx * (mx - 0.5) + ny * (my - 0.5) < 0:
            nx, ny = -nx, -ny
        ax.text(mx + nx * 0.045, my + ny * 0.045, leg, fontsize=6.8, color=MUTED,
                ha="center", va="center",
                bbox=dict(boxstyle="round,pad=0.12", fc=PANEL, ec="none", alpha=0.85))
    ax.text(0.5, 0.06, spec["tag"] + "  (conceptual)", fontsize=7.0, color=MUTED,
            ha="center", va="center")


def panel_for(ax, pid: str, name: str, family: str, direction: str) -> None:
    style_panel(ax, name, direction)
    if pid in CANDLES:
        draw_candles(ax, pid, direction)
    elif pid in GAPS:
        draw_gap(ax, pid, direction)
    elif pid in HARMONICS:
        draw_harmonic(ax, pid)
    elif pid in SHAPES:
        draw_polyline(ax, pid, direction)
    else:  # pragma: no cover - catalog and specs should stay in sync
        ax.text(0.5, 0.5, "no schematic", ha="center", va="center", color=MUTED)


# ---------------------------------------------------------------------------
# Family contact sheets
# ---------------------------------------------------------------------------
def family_sheet(family: str, pids: list[str], filename: str, section: str) -> dict:
    n = len(pids)
    ncols = min(6, n)
    nrows = int(np.ceil(n / ncols))
    panel_w, panel_h = 3.25, 2.30
    fig_w = ncols * panel_w + 0.5
    fig_h = nrows * panel_h + 1.45
    # Header space is reserved in inches so one-row sheets don't collide with
    # the section title / subtitle.
    top = 1 - 1.10 / fig_h
    fig = plt.figure(figsize=(fig_w, fig_h), dpi=160)
    gs = fig.add_gridspec(nrows, ncols, left=0.03, right=0.985, top=top, bottom=0.05,
                          hspace=0.52, wspace=0.16)
    fig.text(0.03, 0.965, f"{FAMILY_TITLE[family]} \u00b7 stylized schematics", fontsize=14,
             color=TEXT, fontweight="bold", ha="left", va="top")
    fig.text(0.03, 0.965 - 0.34 / fig_h,
             f"{n} patterns \u00b7 shape reference only \u00b7 {DISCLAIMER.lower()}",
             fontsize=8, color=MUTED, ha="left", va="top")
    for i, pid in enumerate(pids):
        ax = fig.add_subplot(gs[i // ncols, i % ncols])
        name, _fam, direction = PATTERN_CATALOG[pid]
        panel_for(ax, pid, name, family, direction)
    for j in range(n, nrows * ncols):
        ax = fig.add_subplot(gs[j // ncols, j % ncols])
        ax.axis("off")
        ax.set_facecolor(BG)
    path = OUT_DIR / filename
    fig.savefig(path, facecolor=BG, bbox_inches="tight", pad_inches=0.15)
    plt.close(fig)
    return {
        "file": f"figures/schematics/{filename}",
        "title": f"{FAMILY_TITLE[family]} - stylized schematic contact sheet",
        "caption": (f"Stylized reference schematics for the {n} {FAMILY_TITLE[family].lower()} "
                    f"in PATTERN_CATALOG. Shapes are hand-drawn illustrations of pattern "
                    f"geometry, not market data."),
        "alt": (f"Dark-theme contact sheet of {n} {FAMILY_TITLE[family].lower()}, each panel "
                f"titled with the pattern name, direction and a simple schematic."),
        "section": section,
    }


# ---------------------------------------------------------------------------
# Catalog overview index
# ---------------------------------------------------------------------------
def load_studied_ids() -> set[str]:
    """Pattern ids/names that appear in pattern_verdicts.csv (best-effort join)."""
    path = REPORT_ROOT / "pattern_verdicts.csv"
    studied: set[str] = set()
    if not path.exists():
        return studied
    with path.open(newline="") as fh:
        for row in csv.DictReader(fh):
            raw = (row.get("pattern") or "").strip()
            for token in raw.replace("+", " ").split():
                studied.add(token)
    return studied


def overview_sheet(filename: str = "pattern_catalog_overview.png") -> dict:
    studied = load_studied_ids()
    fig = plt.figure(figsize=(16.5, 12.2), dpi=160)
    ax = fig.add_axes([0.0, 0.0, 1.0, 1.0])
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)
    ax.axis("off")

    ax.text(0.025, 0.972, "Pattern Catalog Overview \u00b7 49 stylized schematics",
            fontsize=17, color=TEXT, fontweight="bold", va="top")
    ax.text(0.025, 0.941,
            "Grouped by detector family \u00b7 colour = pattern direction \u00b7 dot = appears in "
            "pattern_verdicts.csv \u00b7 " + DISCLAIMER,
            fontsize=8.5, color=MUTED, va="top")

    col_x = [0.025 + i * 0.195 for i in range(5)]
    col_w = 0.180
    top = 0.905
    box_h = 0.036
    max_rows = max(sum(1 for _p, (_n, fam, _d) in PATTERN_CATALOG.items() if fam == f)
                   for f in FAMILY_ORDER)
    # Fit the tallest family above the legend instead of letting it collide.
    row_h = (top - 0.075 - 0.032 - box_h) / (max_rows - 1)

    for col, family in enumerate(FAMILY_ORDER):
        pids = [pid for pid, (_n, fam, _d) in PATTERN_CATALOG.items() if fam == family]
        x0 = col_x[col]
        accent = {"candlestick": "#58A6FF", "reversal": "#BC8CFF", "continuation": "#39C5CF",
                  "curve_cup": "#F778BA", "harmonic": "#FFA657"}[family]
        ax.add_patch(Rectangle((x0, top - 0.006), 0.004, 0.034, facecolor=accent, edgecolor="none"))
        ax.text(x0 + 0.012, top, f"{FAMILY_TITLE[family].upper()}", fontsize=10.2,
                color=TEXT, fontweight="bold", va="top")
        ax.text(x0 + col_w, top, str(len(pids)), fontsize=10.2, color=accent,
                fontweight="bold", ha="right", va="top")
        ax.plot([x0, x0 + col_w], [top - 0.012, top - 0.012], color=GRID, lw=0.8)

        for row, pid in enumerate(pids):
            name, _fam, direction = PATTERN_CATALOG[pid]
            y = top - 0.032 - row * row_h
            color = DIR_COLOR[direction]
            ax.add_patch(FancyBboxPatch((x0, y - box_h), col_w, box_h,
                                        boxstyle="round,pad=0,rounding_size=0.004",
                                        facecolor=PANEL, edgecolor=GRID, lw=0.7))
            ax.add_patch(Rectangle((x0, y - box_h), 0.005, box_h, facecolor=color,
                                   edgecolor="none"))
            ax.text(x0 + 0.014, y - box_h / 2, name, fontsize=8.8, color=TEXT, va="center")
            ax.text(x0 + col_w - 0.008, y - box_h / 2, direction[:3].upper(), fontsize=6.8,
                    color=color, va="center", ha="right")
            alias = "W" if pid == "w_pattern" else pid
            if alias in studied or name in studied:
                ax.scatter([x0 + col_w - 0.042], [y - box_h / 2], s=9, color=MUTED, zorder=5)

    # Legend
    ly = 0.030
    ax.text(0.025, ly + 0.018, "LEGEND", fontsize=8, color=MUTED, fontweight="bold")
    items = [("bullish", BULL), ("bearish", BEAR), ("neutral", NEUTRAL)]
    for i, (label, color) in enumerate(items):
        x = 0.025 + i * 0.16
        ax.add_patch(Rectangle((x, ly - 0.004), 0.012, 0.010, facecolor=color, edgecolor="none"))
        ax.text(x + 0.018, ly, label, fontsize=8.2, color=TEXT, va="center")
    ax.scatter([0.52], [ly + 0.001], s=12, color=MUTED)
    ax.text(0.53, ly, "studied in pattern_verdicts.csv", fontsize=8.2, color=TEXT, va="center")
    ax.text(0.025, 0.012, DISCLAIMER, fontsize=7.5, color=MUTED, style="italic")

    path = OUT_DIR / filename
    fig.savefig(path, facecolor=BG, pad_inches=0.1)
    plt.close(fig)
    return {
        "file": f"figures/schematics/{filename}",
        "title": "Pattern catalog overview - all 49 patterns by family and direction",
        "caption": ("Index of all 49 PATTERN_CATALOG entries grouped by detector family. "
                    "Border colour shows direction (green bullish, red bearish, amber "
                    "neutral); a grey dot marks patterns that appear in "
                    "pattern_verdicts.csv. Stylized reference, not market data."),
        "alt": ("Dark-theme five-column index of 49 chart-pattern names grouped by family "
                "(candlestick, reversal, continuation, curve & cup, harmonic), colour-coded "
                "by direction."),
        "section": "Catalog overview",
    }


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------
def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    entries = []

    sheets = [
        ("candlestick", "family_candlestick.png", "Candlestick schematics"),
        ("reversal", "family_reversal.png", "Reversal schematics"),
        ("continuation", "family_continuation.png", "Continuation schematics"),
        ("curve_cup", "family_curve_cup.png", "Curve & cup schematics"),
        ("harmonic", "family_harmonics.png", "Harmonic schematics"),
    ]
    covered = 0
    for family, filename, section in sheets:
        pids = [pid for pid, (_n, fam, _d) in PATTERN_CATALOG.items() if fam == family]
        entries.append(family_sheet(family, pids, filename, section))
        covered += len(pids)

    entries.append(overview_sheet())
    (OUT_DIR / "manifest.json").write_text(json.dumps(entries, indent=2) + "\n")

    print(f"wrote {len(entries)} figures ({covered} pattern panels + 1 overview) to {OUT_DIR}")


if __name__ == "__main__":
    main()
