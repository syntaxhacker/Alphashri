#!/usr/bin/env python3
"""Six heatmap design concepts for the Alphashri dark screener.

Design deliverable only — nothing here is imported by the app.

Every colour is read at runtime from ``src/ui/palette.ts`` (single source of
truth), so retuning the palette re-renders the mocks without drifting from the
product theme. matplotlib font sizes are points; at dpi=150 one point is
2.083 px, so "9 pt" is ~19 px of em — that is why the grids below budget
~90 px per column for a 6-character ticker.

    .venv/bin/python reports/heatmap_concepts/generate_concepts.py
    .venv/bin/python reports/heatmap_concepts/generate_concepts.py --colorblind

``--colorblind`` additionally renders the diverging variants with a
deuteranopia-safe blue/orange pair into ``colorblind/``.

The run ends with a layout audit: every text pair is measured, overlapping
boxes and out-of-canvas glyphs are reported, and the minimum text/fill
contrast is printed. A retune that breaks the 4.5:1 floor fails loudly.
"""

from __future__ import annotations

import argparse
import re
from pathlib import Path

import matplotlib

matplotlib.use("Agg")

import matplotlib.pyplot as plt
import numpy as np
from matplotlib.patches import Rectangle

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
PALETTE_TS = REPO / "stock-screener-ui" / "src" / "ui" / "palette.ts"

W, H, DPI = 1600, 900, 150
PAD = 40

# Vertical rhythm (y up from the bottom edge).
TITLE_Y = 862
SUB_Y = 830
RULE_Y = 812
HEAD_Y = 792  # ticker header baseline
GRID_TOP = 776
FOOT_Y = 30
NOTE_Y = 56

MIN_PT = 9.0  # hard floor from the brief

# --------------------------------------------------------------------------
# palette
# --------------------------------------------------------------------------
FALLBACK = {
    "BG": "#000000",
    "SURFACE": "#13161C",
    "SURFACE_ALT": "#1F242D",
    "BORDER": "#2C313B",
    "TEXT": "#E8E8E8",
    "TEXT_MUTED": "#9B9B9B",
    "POSITIVE": "#2FA36B",
    "NEGATIVE": "#D94A55",
    "PRIMARY": "#D9902A",
    "WARNING": "#C9912F",
    "INFO": "#4A8FD8",
    "RAMP_STRONG_GREEN": "#0E8A4F",
    "RAMP_GREEN": "#1FA76A",
    "RAMP_NEUTRAL": "#20262E",
    "RAMP_RED": "#D0454C",
    "RAMP_STRONG_RED": "#A82932",
}


def load_palette(path: Path = PALETTE_TS) -> dict[str, str]:
    colors = dict(FALLBACK)
    if not path.exists():
        return colors
    text = path.read_text(encoding="utf-8")
    for name in FALLBACK:
        m = re.search(rf'export const {name}\s*=\s*"(#[0-9A-Fa-f]{{6}})"', text)
        if m:
            colors[name] = m.group(1)
    return colors


P = load_palette()

BG = P["BG"]
SURFACE = P["SURFACE"]
SURFACE_ALT = P["SURFACE_ALT"]
BORDER = P["BORDER"]
TEXT = P["TEXT"]
MUTED = P["TEXT_MUTED"]
POS = P["POSITIVE"]
NEG = P["NEGATIVE"]
PRIMARY = P["PRIMARY"]
WARN = P["WARNING"]
INFO = P["INFO"]

# Deuteranopia-safe stand-ins: blue vs orange, luminance-matched to the pair
# they replace (green 0.28 / red 0.22 relative luminance).
CB_POS = INFO
CB_NEG = "#D9822B"
DARK_INK = "#0B0E12"

plt.rcParams.update(
    {
        "font.family": "DejaVu Sans",
        "text.color": TEXT,
        "axes.edgecolor": BORDER,
        "axes.facecolor": BG,
        "figure.facecolor": BG,
        "savefig.facecolor": BG,
        "savefig.edgecolor": BG,
    }
)


# --------------------------------------------------------------------------
# colour maths — every fill is an alpha blend, so nothing is pure neon
# --------------------------------------------------------------------------
def rgb(h: str) -> tuple[float, float, float]:
    h = h.lstrip("#")
    return tuple(int(h[i : i + 2], 16) for i in (0, 2, 4))  # type: ignore[return-value]


def to_hex(c) -> str:
    return "#%02X%02X%02X" % tuple(max(0, min(255, round(v))) for v in c)


def blend(base: str, over: str, alpha: float) -> str:
    a = max(0.0, min(1.0, alpha))
    b, o = rgb(base), rgb(over)
    return to_hex(tuple(b[i] + (o[i] - b[i]) * a for i in range(3)))


def _lum(h: str) -> float:
    def ch(v: float) -> float:
        v /= 255.0
        return v / 12.92 if v <= 0.03928 else ((v + 0.055) / 1.055) ** 2.4

    r, g, b = rgb(h)
    return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b)


def contrast(a: str, b: str) -> float:
    la, lb = _lum(a), _lum(b)
    return (max(la, lb) + 0.05) / (min(la, lb) + 0.05)


CONTRAST_LOG: list[tuple[str, str, float]] = []


def pair_for(fill: str, ink: str = TEXT) -> tuple[str, str]:
    """Return (fill, ink) clearing 4.5:1, nudging the fill darker if needed."""
    if contrast(ink, fill) >= 4.5:
        CONTRAST_LOG.append((ink, fill, contrast(ink, fill)))
        return fill, ink
    if contrast(DARK_INK, fill) >= 4.5:
        CONTRAST_LOG.append((DARK_INK, fill, contrast(DARK_INK, fill)))
        return fill, DARK_INK
    for step in range(1, 25):
        darker = blend(fill, "#000000", step * 0.05)
        if contrast(TEXT, darker) >= 4.5:
            CONTRAST_LOG.append((TEXT, darker, contrast(TEXT, darker)))
            return darker, TEXT
    CONTRAST_LOG.append((TEXT, fill, contrast(TEXT, fill)))
    return fill, TEXT


def muted_on(surface: str) -> tuple[str, str]:
    """Muted label on a surface: falls back to TEXT if muted would fail."""
    ink = MUTED if contrast(MUTED, surface) >= 4.5 else TEXT
    CONTRAST_LOG.append((ink, surface, contrast(ink, surface)))
    return surface, ink


def diverging_fill(v: float, vmax: float, pos: str, neg: str, peak: float = 0.50) -> str:
    """Muted blend toward the pole; gamma-damped so small moves stay quiet."""
    t = min(1.0, abs(v) / vmax) ** 0.85
    return blend(SURFACE, pos if v >= 0 else neg, 0.10 + peak * t)


def iso_blend(base: str, color: str, target_lum: float) -> str:
    """Blend `color` over `base` until relative luminance hits `target_lum`.

    Green (#2FA36B, lum 0.28) and red (#D94A55, lum 0.22) are not equal
    weight: at the same alpha green always comes out lighter, so a diverging
    scale built by alpha alone reads "green matters more". Solving for equal
    luminance is what makes +3% and −3% look equally loud.
    """
    lo, hi = 0.0, 1.0
    for _ in range(40):
        mid = (lo + hi) / 2
        if _lum(blend(base, color, mid)) < target_lum:
            lo = mid
        else:
            hi = mid
    return blend(base, color, (lo + hi) / 2)


def diverging_iso(v: float, vmax: float, pos: str, neg: str,
                  lo_lum: float = 0.030, hi_lum: float = 0.128) -> str:
    """Iso-luminant diverging fill: |v| drives luminance, sign drives hue.

    hi_lum is capped so the extreme tile still holds 4.5:1 against off-white
    text; pushing it higher makes the biggest movers the hardest to label.
    """
    t = min(1.0, abs(v) / vmax) ** 0.85
    target = lo_lum + (hi_lum - lo_lum) * t
    return iso_blend(SURFACE, pos if v >= 0 else neg, target)


# --------------------------------------------------------------------------
# datasets — deterministic, identical in every variant
# --------------------------------------------------------------------------
SECTORS = [
    "BANKS",
    "IT",
    "AUTOS",
    "PHARMA",
    "FMCG",
    "METALS",
    "ENERGY",
    "CEMENT",
    "REALTY",
    "CAP GOODS",
    "CHEMICALS",
    "TELECOM",
]
TICKERS = [
    "HDFCBK",
    "ICICIB",
    "SBIN",
    "AXIS",
    "KOTAK",
    "INFY",
    "TCS",
    "WIPRO",
    "HCLT",
    "TATAMT",
    "MARUTI",
    "SUNPH",
    "CIPLA",
    "RIL",
]

CORR_NAMES = [
    "HDFCBK",
    "ICICIB",
    "SBIN",
    "KOTAK",
    "INFY",
    "TCS",
    "WIPRO",
    "HCLT",
    "MARUTI",
    "TATAMT",
    "BAJAJ",
    "M&M",
]
CORR_CLUSTERS = ["BANKS", "IT", "AUTO"]
CORR_CLUSTER_OF = [0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2]


def day_change_grid() -> np.ndarray:
    rng = np.random.default_rng(7)
    v = (
        rng.normal(0.0, 1.35, (12, 1))
        + rng.normal(0.0, 0.75, (1, 14))
        + rng.normal(0.0, 1.35, (12, 14))
    )
    for r, c, val in [
        (2, 5, 9.1),
        (4, 9, -8.6),
        (7, 1, 8.8),
        (9, 12, -9.2),
        (1, 3, 7.9),
        (10, 7, -8.1),
        (0, 11, 6.9),
    ]:
        v[r, c] = val
    grid = np.round(v, 1)
    for r, c in [(3, 4), (6, 10), (8, 2), (11, 11), (5, 0), (2, 13)]:
        grid[r, c] = np.nan
    return grid


def correlation_matrix() -> np.ndarray:
    """Symmetric 12×12 with a unit diagonal and three correlated clusters."""
    rng = np.random.default_rng(11)
    n = len(CORR_NAMES)
    lower = np.zeros((n, n))
    for i in range(n):
        for j in range(i):
            if CORR_CLUSTER_OF[i] == CORR_CLUSTER_OF[j]:
                lower[i, j] = 0.72 + rng.normal(0.0, 0.10)
            else:
                lower[i, j] = 0.02 + rng.normal(0.0, 0.20)
    lower = np.clip(lower, -0.40, 0.88)
    sym = lower + lower.T          # mirror without touching the diagonal
    np.fill_diagonal(sym, 1.0)     # the clip would otherwise flatten it to 0.88
    sym[np.abs(sym) < 0.005] = 0.0  # avoids rendering "-0.00"
    return np.round(sym, 2)


def rsi_grid() -> np.ndarray:
    rng = np.random.default_rng(23)
    base = np.clip(50.0 + 21.0 * rng.normal(0.0, 1.0, (12, 14)), 8, 96)
    g = np.round(base)
    for r, c in [(2, 4), (7, 9), (9, 1), (4, 12), (11, 6)]:
        g[r, c] = np.nan
    return g


GRID = day_change_grid()
CORR = correlation_matrix()
RSI = rsi_grid()

# The amber ramp is capped at a 0.56 blend: past that point an off-white 9 pt
# label drops under 4.5:1 (4.58 at 0.60) and dark ink only becomes legal again
# near 0.80, so a longer ramp would need two inks and show a seam.
RSI_TOP = 0.56


# --------------------------------------------------------------------------
# drawing helpers
# --------------------------------------------------------------------------
def new_fig() -> tuple[plt.Figure, plt.Axes]:
    fig = plt.figure(figsize=(W / DPI, H / DPI), dpi=DPI)
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_xlim(0, W)
    ax.set_ylim(0, H)
    ax.axis("off")
    return fig, ax


def frame(ax: plt.Axes, index: int, title: str, subtitle: str) -> None:
    ax.add_patch(Rectangle((0, 0), W, H, facecolor=BG, edgecolor="none", zorder=-10))
    ax.text(PAD, TITLE_Y, title, fontsize=13, fontweight="bold", color=TEXT,
            va="center", ha="left")
    ax.text(PAD, SUB_Y, subtitle, fontsize=9.5, color=MUTED, va="center", ha="left")
    ax.plot([PAD, W - PAD], [RULE_Y, RULE_Y], color=BORDER, lw=0.8,
            solid_capstyle="butt")
    ax.text(W - PAD, TITLE_Y, f"{index:02d} / 06", fontsize=9, color=PRIMARY,
            va="center", ha="right", fontweight="bold")


def footer(ax: plt.Axes, note: str, second: str | None = None) -> None:
    # Reading order matters: the first argument is the primary line, so it sits
    # above the detail line rather than below it.
    if second:
        ax.text(PAD, NOTE_Y, note, fontsize=9, color=MUTED, va="center", ha="left")
        ax.text(PAD, FOOT_Y, second, fontsize=9, color=MUTED, va="center", ha="left")
    else:
        ax.text(PAD, FOOT_Y, note, fontsize=9, color=MUTED, va="center", ha="left")


def cell(ax, x, y, w, h, fill, edge=None, lw=0.0) -> None:
    if w <= 0 or h <= 0:
        return
    ax.add_patch(
        Rectangle((x, y), w, h, facecolor=fill,
                  edgecolor=edge if edge else "none", linewidth=lw,
                  zorder=2, joinstyle="miter")
    )


def fmt_pct(v: float, dec: int = 1) -> str:
    """Signed percentage with a typographic minus, matching the legends."""
    if abs(v) < 0.5 * 10**-dec:
        v = 0.0  # never render "-0.0" in a financial grid
    return f"{v:+.{dec}f}".replace("-", "\u2212")


def fmt_plain(v: float, dec: int = 2) -> str:
    return f"{v:.{dec}f}".replace("-", "\u2212")


def hgrad(ax, x, y, w, h, stops: list[str], steps: int = 64) -> None:
    for i in range(steps):
        t = i / (steps - 1) * (len(stops) - 1)
        i0 = min(int(t), len(stops) - 2)
        local = t - i0
        a, b = rgb(stops[i0]), rgb(stops[i0 + 1])
        cell(ax, x + i * w / steps, y, w / steps + 0.6, h,
             to_hex(tuple(a[k] + (b[k] - a[k]) * local for k in range(3))))


def vgrad(ax, x, y, w, h, stops: list[str], steps: int = 64) -> None:
    for i in range(steps):
        t = i / (steps - 1) * (len(stops) - 1)
        i0 = min(int(t), len(stops) - 2)
        local = t - i0
        a, b = rgb(stops[i0]), rgb(stops[i0 + 1])
        cell(ax, x, y + i * h / steps, w, h / steps + 0.6,
             to_hex(tuple(a[k] + (b[k] - a[k]) * local for k in range(3))))


def row_bottom(top: float, r: int, h: float) -> float:
    return top - (r + 1) * h


def ticker_header(ax, x0: float, cw: float, tickers: list[str], y: float = HEAD_Y) -> None:
    # A bold 6-character ticker measures 88 px at 9 pt versus 78 px regular, so
    # bold is only used where the column is wide enough to hold it.
    weight = "bold" if cw >= 92 else "normal"
    for c, tk in enumerate(tickers):
        ax.text(x0 + c * cw + cw / 2, y, tk, fontsize=9, fontweight=weight,
                color=TEXT, ha="center", va="center")


def sector_labels(ax, x0: float, top: float, ch: float) -> None:
    for r, name in enumerate(SECTORS):
        ax.text(x0 - 14, row_bottom(top, r, ch) + ch / 2, name, fontsize=9,
                color=MUTED, ha="right", va="center")


def _seq_stops(pos: str, neg: str) -> list[str]:
    """Legend stops sampled from the same iso-luminant scale as the tiles.

    Hand-picked alphas here used to drift from `diverging_iso`, so the legend
    ends were lighter than the most extreme cells they claimed to describe.
    """
    samples = [diverging_iso(-9.0, 9.0, pos, neg), diverging_iso(-3.0, 9.0, pos, neg),
               SURFACE_ALT,
               diverging_iso(3.0, 9.0, pos, neg), diverging_iso(9.0, 9.0, pos, neg)]
    return samples


# --------------------------------------------------------------------------
# 01 — muted diverging (default candidate)
# --------------------------------------------------------------------------
def draw_01(ax, pos: str = POS, neg: str = NEG, tag: str = "") -> None:
    frame(ax, 1, "Muted diverging" + (" · deuteranopia" if tag else ""),
          "Sector × stock day change · green/red centred at zero · no gridlines, 2 px gutters")
    x0, x1 = 172, W - PAD
    bottom = 238
    cw = (x1 - x0) / 14
    ch = (GRID_TOP - bottom) / 12
    gap = 2.0
    vmax = 9.0

    sector_labels(ax, x0, GRID_TOP, ch)
    for r in range(12):
        y = row_bottom(GRID_TOP, r, ch)
        for c in range(14):
            x = x0 + c * cw
            v = GRID[r, c]
            if np.isnan(v):
                _, ink = muted_on(SURFACE_ALT)
                cell(ax, x + gap / 2, y + gap / 2, cw - gap, ch - gap, SURFACE_ALT)
                ax.text(x + cw / 2, y + ch / 2, "—", fontsize=9, color=ink,
                        ha="center", va="center", zorder=3)
                continue
            fill, ink = pair_for(diverging_iso(v, vmax, pos, neg))
            cell(ax, x + gap / 2, y + gap / 2, cw - gap, ch - gap, fill)
            ax.text(x + cw / 2, y + ch / 2, fmt_pct(v), fontsize=9, color=ink,
                    ha="center", va="center", zorder=3)

    ticker_header(ax, x0, cw, TICKERS)
    # legend: gradient strip, no boxed colorbar
    lx, ly, lw_, lh = x0, 160, 360, 14
    ax.text(lx, ly + lh + 12, "DAY CHANGE", fontsize=9, color=MUTED, va="center")
    hgrad(ax, lx, ly, lw_, lh, _seq_stops(pos, neg))
    for frac, label in [(0, "−9%"), (0.5, "0"), (1, "+9%")]:
        ax.text(lx + frac * lw_, ly - 15, label, fontsize=9, color=MUTED,
                ha="left" if frac == 0 else ("right" if frac == 1 else "center"),
                va="center")
    sx = lx + lw_ + 60
    cell(ax, sx, ly, 16, lh, SURFACE_ALT)
    ax.text(sx + 26, ly + lh / 2, "no data", fontsize=9, color=MUTED,
            va="center", ha="left")

    footer(
        ax,
        "House convention: green up / red down. Nothing is a saturated fill — every tile is "
        "an alpha blend over surface, so magnitude reads as luminance.",
        f"Deuteranopia fallback: blue {CB_POS} / orange {CB_NEG} (--colorblind). Same luminance "
        "as the pair it replaces, so the scale does not get louder.",
    )


# --------------------------------------------------------------------------
# 02 — banded traffic-light
# --------------------------------------------------------------------------
def draw_02(ax, pos: str = POS, neg: str = NEG, tag: str = "") -> None:
    frame(ax, 2, "Banded traffic-light" + (" · deuteranopia" if tag else ""),
          "Five flat bands · no gradient · 6 px gutters · numbers only on outliers (≥ ±5%)")
    x0, x1 = 172, W - PAD
    bottom = 250
    cw = (x1 - x0) / 14
    ch = (GRID_TOP - bottom) / 12
    gap = 6.0

    # Five bands, each iso-luminant across the sign: a −8% tile and a +8% tile
    # sit at the same lightness, so neither direction looks "louder".
    bands = [
        (lambda v: v <= -5, iso_blend(SURFACE, neg, 0.0950), "≤ −5"),
        (lambda v: -5 < v <= -1, iso_blend(SURFACE, neg, 0.0480), "−5 … −1"),
        (lambda v: -1 < v < 1, SURFACE_ALT, "−1 … +1"),
        (lambda v: 1 <= v < 5, iso_blend(SURFACE, pos, 0.0480), "+1 … +5"),
        (lambda v: v >= 5, iso_blend(SURFACE, pos, 0.0950), "≥ +5"),
    ]

    sector_labels(ax, x0, GRID_TOP, ch)
    for r in range(12):
        y = row_bottom(GRID_TOP, r, ch)
        for c in range(14):
            x = x0 + c * cw
            v = GRID[r, c]
            if np.isnan(v):
                # Hatched-free "no data": a dot glyph on near-black reads as a
                # gap even next to the neutral band, which is the whole point.
                _, ink = muted_on(blend(BG, SURFACE, 0.55))
                cell(ax, x + gap / 2, y + gap / 2, cw - gap, ch - gap,
                     blend(BG, SURFACE, 0.55), edge=BORDER, lw=0.7)
                ax.text(x + cw / 2, y + ch / 2, "·", fontsize=9, color=ink,
                        ha="center", va="center", zorder=3)
                continue
            fill = next(col for test, col, _ in bands if test(v))
            fill, ink = pair_for(fill)
            cell(ax, x + gap / 2, y + gap / 2, cw - gap, ch - gap, fill)
            if abs(v) >= 5:
                ax.text(x + cw / 2, y + ch / 2, fmt_pct(v), fontsize=9, color=ink,
                        fontweight="bold", ha="center", va="center", zorder=3)

    ticker_header(ax, x0, cw, TICKERS)

    lx, ly, sw, sh = x0, 168, 78, 20
    ax.text(lx, ly + sh + 14, "BANDS (% DAY CHANGE)", fontsize=9, color=MUTED, va="center")
    for i, (_, col, label) in enumerate(bands):
        bx = lx + i * (sw + 36)
        cell(ax, bx, ly, sw, sh, col)
        ax.text(bx + sw / 2, ly - 17, label, fontsize=9, color=MUTED,
                ha="center", va="center")

    footer(
        ax,
        "Reads from across a desk; the cost is magnitude — −1.2% and −4.8% share a colour. "
        "Only the ±5 outliers carry a number, which is where attention should go.",
        f"Deuteranopia: band lightness alone survives, but blue {CB_POS} / orange {CB_NEG} "
        "makes the sign unambiguous (--colorblind).",
    )


# --------------------------------------------------------------------------
# 03 — annotated correlation
# --------------------------------------------------------------------------
def draw_03(ax, pos: str = POS, neg: str = NEG, tag: str = "") -> None:
    frame(ax, 3, "Annotated correlation" + (" · deuteranopia" if tag else ""),
          "Lower triangle only · every ρ labelled · white cluster dividers · no gridlines")
    cellw, cellh = 76.0, 46.0
    gx, gtop = 306.0, 682.0
    n = 12

    for r in range(n):
        y = row_bottom(gtop, r, cellh)
        ax.text(gx - 16, y + cellh / 2, CORR_NAMES[r], fontsize=9, color=MUTED,
                ha="right", va="center")
        for c in range(r + 1):
            v = CORR[r, c]
            if r == c:
                fill, ink = SURFACE_ALT, TEXT
            else:
                t = min(1.0, abs(v) / 0.9) ** 0.8
                fill, ink = pair_for(blend(SURFACE, pos if v >= 0 else neg, 0.10 + 0.50 * t))
            cell(ax, gx + c * cellw, y, cellw, cellh, fill)
            ax.text(gx + c * cellw + cellw / 2, y + cellh / 2, fmt_plain(v), fontsize=9,
                    color=ink, fontweight="bold" if r == c else "normal",
                    ha="center", va="center", zorder=3)

    # Column labels rotate: a 76 px cell cannot hold a 6-character ticker at
    # the 9 pt floor horizontally, and rotated headers are the convention for a
    # correlation matrix anyway.
    for c in range(n):
        ax.text(gx + c * cellw + cellw / 2, gtop + 10, CORR_NAMES[c], fontsize=9,
                fontweight="bold", color=TEXT, rotation=90, ha="center", va="bottom")

    for k in (4, 8):
        ax.plot([gx + k * cellw] * 2, [gtop - n * cellh, gtop + 6], color=TEXT,
                lw=1.3, alpha=0.8, zorder=6)
        ax.plot([gx, gx + n * cellw], [gtop - k * cellh] * 2, color=TEXT,
                lw=1.3, alpha=0.8, zorder=6)

    # compact vertical colorbar
    cbx, cby, cbw, cbh = gx + n * cellw + 40, 150, 12, 300
    ax.text(cbx, cby + cbh + 18, "ρ", fontsize=9, color=MUTED, va="center", ha="center")
    vgrad(ax, cbx, cby, cbw, cbh, _seq_stops(pos, neg))
    for val, lab in [(0.9, "+0.9"), (0.0, "0"), (-0.4, "−0.4")]:
        yy = cby + (val + 0.4) / 1.3 * cbh
        ax.plot([cbx + cbw, cbx + cbw + 5], [yy, yy], color=MUTED, lw=0.8)
        ax.text(cbx + cbw + 10, yy, lab, fontsize=9, color=MUTED, va="center", ha="left")

    tx = cbx + 100
    ax.text(tx, gtop - 16, "CLUSTERS", fontsize=9, color=MUTED, va="top", ha="left")
    for i, name in enumerate(CORR_CLUSTERS):
        yy = gtop - 54 - i * 24
        ax.plot([tx, tx + 14], [yy, yy], color=PRIMARY if i == 0 else MUTED, lw=2.0)
        ax.text(tx + 24, yy, f"{name} · 4 names", fontsize=9, color=TEXT,
                va="center", ha="left")
    ax.text(tx, gtop - 152, "60-session daily", fontsize=9, color=MUTED, va="center")
    ax.text(tx, gtop - 176, "returns, NSE close", fontsize=9, color=MUTED, va="center")
    ax.text(tx, gtop - 214, "Diagonal = 1.00 (self)", fontsize=9, color=MUTED, va="center")

    footer(
        ax,
        "Masking the upper triangle halves the ink for the same information, so this belongs "
        "in a drill-down panel rather than on a wall-board.",
        f"Green/red → blue/orange keeps the sign readable for deuteranopes "
        f"({CB_POS} / {CB_NEG}); the numbers carry the value either way.",
    )


# --------------------------------------------------------------------------
# 04 — sequential metric (RSI)
# --------------------------------------------------------------------------
def draw_04(ax, fig, tag: str = "") -> None:
    frame(ax, 4, "Sequential metric (RSI)" + (" · deuteranopia" if tag else ""),
          "Non-directional 0–100 · amber ramp surface → primary · no red/green anywhere")
    # Full-width grid: 14 columns × 84 px is the minimum that lets a 6-character
    # ticker breathe at 9 pt (measured 78 px). The histogram therefore goes to
    # the band under the ramp legend, not a right rail that would squeeze it.
    x0 = 172.0
    cw = (W - PAD - x0) / 14
    bottom = 352
    ch = (GRID_TOP - bottom) / 12
    gap = 2.0

    sector_labels(ax, x0, GRID_TOP, ch)
    for r in range(12):
        y = row_bottom(GRID_TOP, r, ch)
        for c in range(14):
            x = x0 + c * cw
            v = RSI[r, c]
            if np.isnan(v):
                _, ink = muted_on(SURFACE_ALT)
                cell(ax, x + gap / 2, y + gap / 2, cw - gap, ch - gap, SURFACE_ALT)
                ax.text(x + cw / 2, y + ch / 2, "—", fontsize=9, color=ink,
                        ha="center", va="center", zorder=3)
                continue
            fill, ink = pair_for(blend(SURFACE, PRIMARY, 0.05 + RSI_TOP * (v / 100.0)))
            cell(ax, x + gap / 2, y + gap / 2, cw - gap, ch - gap, fill)
            ax.text(x + cw / 2, y + ch / 2, f"{v:.0f}", fontsize=9, color=ink,
                    ha="center", va="center", zorder=3)

    ticker_header(ax, x0, cw, TICKERS)

    # ramp legend with the 30/70 guide marks
    lx, ly, lw_, lh = x0, 244, 330, 14
    ax.text(lx, ly + lh + 14, "RSI (14)  ·  low muted, high amber", fontsize=9,
            color=MUTED, va="center")
    hgrad(ax, lx, ly, lw_, lh,
          [SURFACE, blend(SURFACE, PRIMARY, RSI_TOP * 0.5), blend(SURFACE, PRIMARY, RSI_TOP)])
    for val in (30, 50, 70):
        xx = lx + val / 100 * lw_
        ax.plot([xx, xx], [ly - 5, ly + lh + 5], color=BORDER, lw=0.9, zorder=4)
        ax.text(xx, ly - 17, str(val), fontsize=9, color=MUTED, ha="center", va="center")
    ax.text(lx + lw_ + 28, ly + lh / 2 + 11, "70+ stretched", fontsize=9,
            color=MUTED, va="center")
    ax.text(lx + lw_ + 28, ly + lh / 2 - 11, "30− washed out", fontsize=9,
            color=MUTED, va="center")
    ax.text(lx + lw_ + 196, ly + lh / 2 + 11, "NaN → raised surface, never a colour",
            fontsize=9, color=MUTED, va="center")
    ax.text(lx + lw_ + 196, ly + lh / 2 - 11, "missing ≠ neutral",
            fontsize=9, color=MUTED, va="center")

    # distribution histogram, in the empty band to the right of the legend
    hx, hy, hw, hh = 1120, 132, 432, 132
    hax = fig.add_axes([hx / W, hy / H, hw / W, hh / H])
    hax.set_facecolor(BG)
    vals = RSI[~np.isnan(RSI)]
    counts, edges = np.histogram(vals, bins=np.arange(0, 101, 10))
    centers = (edges[:-1] + edges[1:]) / 2
    hax.bar(centers, counts, width=8.4, color=blend(SURFACE, PRIMARY, 0.72), linewidth=0)
    for side in ("top", "right", "left"):
        hax.spines[side].set_visible(False)
    hax.spines["bottom"].set_color(BORDER)
    hax.tick_params(axis="both", colors=MUTED, labelsize=9, length=0, pad=5)
    hax.set_xticks([0, 30, 50, 70, 100])
    hax.set_yticks([])
    hax.set_xlim(0, 100)
    hax.set_ylim(0, counts.max() * 1.30)
    for xv in (30, 70):
        hax.axvline(xv, color=BORDER, lw=0.9, zorder=0)
    ax.text(hx, 290,
            f"value distribution · {vals.size} cells · median {np.median(vals):.0f}",
            fontsize=9, color=MUTED, va="center")

    footer(
        ax,
        "A green/red scale would lie here — high RSI is not 'good'. Amber is "
        "colourblind-neutral, and the histogram answers 'is the market stretched?' in one look.",
        f"Ramp stops at a {RSI_TOP:.2f} blend so 9 pt labels hold ≥4.5:1; the numbers and the "
        "histogram carry the precision the ramp cannot.",
    )


# --------------------------------------------------------------------------
# 05 — compact ticker tiles
# --------------------------------------------------------------------------
def draw_05(ax, tag: str = "") -> None:
    frame(ax, 5, "Compact ticker tiles" + (" · deuteranopia" if tag else ""),
          "No axes · sorted by change descending · 1 px separators · weakest values dimmed")
    x0, x1 = 24, W - 24
    top, bottom = GRID_TOP, 140
    n_cols = 14
    tw = (x1 - x0) / n_cols
    th = (top - bottom) / 12
    vmax = 9.0

    flat = sorted(
        [(v, TICKERS[c]) for r in range(12) for c, v in enumerate(GRID[r])],
        key=lambda p: (np.isnan(p[0]), -(p[0] if not np.isnan(p[0]) else 0.0)),
    )
    dimmed = 0
    for i, (v, ticker) in enumerate(flat):
        r, c = divmod(i, n_cols)
        x = x0 + c * tw
        y = top - (r + 1) * th
        if np.isnan(v):
            _, ink = muted_on(blend(BG, SURFACE, 0.7))
            cell(ax, x, y, tw, th, blend(BG, SURFACE, 0.7), edge=BORDER, lw=0.6)
            ax.text(x + tw / 2, y + th / 2 + 10, ticker, fontsize=9, color=ink,
                    ha="center", va="center", zorder=3)
            ax.text(x + tw / 2, y + th / 2 - 11, "n/a", fontsize=9,
                    color=blend(ink, BG, 0.45), ha="center", va="center", zorder=3)
            continue
        fill, ink = pair_for(diverging_iso(v, vmax, POS, NEG))
        cell(ax, x, y, tw, th, fill, edge=BORDER, lw=0.6)
        # Near-flat tiles recede: muted label only while it still clears 4.5:1.
        flat_tile = abs(v) < 0.8
        label_ink = MUTED if flat_tile and contrast(MUTED, fill) >= 4.5 else TEXT
        if flat_tile:
            dimmed += 1
            CONTRAST_LOG.append((label_ink, fill, contrast(label_ink, fill)))
        ax.text(x + tw / 2, y + th / 2 + 10, ticker, fontsize=9, fontweight="bold",
                color=label_ink, ha="center", va="center", zorder=3)
        ax.text(x + tw / 2, y + th / 2 - 11, fmt_pct(v) + "%", fontsize=9,
                color=ink, ha="center", va="center", zorder=3)

    ax.text(x0, 108, "STRONGEST  ↓", fontsize=9, color=MUTED, va="center", ha="left")
    ax.text(x1, 108, "WEAKEST (no-data tiles last)", fontsize=9, color=MUTED,
            va="center", ha="right")

    footer(
        ax,
        "Ranked, axis-free: the eye starts top-left and stops when it has seen enough — "
        "good for a phone, where a 14-column table would not fit at all.",
        f"{dimmed} near-flat tiles use muted text only where it clears 4.5:1. Swap to blue "
        f"{CB_POS} / orange {CB_NEG} if the pair must survive deuteranopia.",
    )


# --------------------------------------------------------------------------
# 06 — hybrid financial grid
# --------------------------------------------------------------------------
def draw_06(ax, pos: str = POS, neg: str = NEG, tag: str = "") -> None:
    frame(ax, 6, "Hybrid financial grid" + (" · deuteranopia" if tag else ""),
          "Diverging tiles + NET bar column · sector names left · raised header row")
    net_w = 190.0
    label_x = PAD
    x0 = 200.0
    x1 = W - PAD - net_w - 16
    nbx = x1 + 16
    cw = (x1 - x0) / 14
    hdr_h = 30.0
    body_top = GRID_TOP - hdr_h - 6
    row_h = (body_top - 176) / 12  # 176 leaves the COLUMN AVG row + footer clear
    gap = 2.0
    vmax = 9.0

    # Header row on the raised surface. The label column is 160 px wide, which
    # is what "COLUMN AVG" (128 px at 9 pt) needs — the label and the grid must
    # not share a coordinate or every row label lands on its first value.
    cell(ax, label_x, GRID_TOP - hdr_h, x1 - label_x + 4, hdr_h, SURFACE_ALT)
    cell(ax, nbx, GRID_TOP - hdr_h, net_w, hdr_h, SURFACE_ALT)
    ax.text(label_x + 4, GRID_TOP - hdr_h / 2, "SECTOR", fontsize=9, color=MUTED,
            va="center", ha="left")
    ticker_header(ax, x0, cw, TICKERS, y=GRID_TOP - hdr_h / 2)
    ax.text(nbx + net_w / 2, GRID_TOP - hdr_h / 2, "NET", fontsize=9,
            fontweight="bold", color=PRIMARY, ha="center", va="center")

    net_vals = [float(np.nanmean(GRID[r])) for r in range(12)]
    max_abs_net = max(abs(v) for v in net_vals) or 1.0

    for r in range(12):
        y = row_bottom(body_top, r, row_h)
        ax.text(label_x + 4, y + row_h / 2, SECTORS[r], fontsize=9, color=MUTED,
                va="center", ha="left")
        for c in range(14):
            x = x0 + c * cw
            v = GRID[r, c]
            if np.isnan(v):
                cell(ax, x + gap / 2, y + gap / 2, cw - gap, row_h - gap,
                     blend(BG, SURFACE, 0.8), edge=BORDER, lw=0.6)
                continue
            fill, ink = pair_for(diverging_iso(v, vmax, pos, neg))
            cell(ax, x + gap / 2, y + gap / 2, cw - gap, row_h - gap, fill)
            ax.text(x + cw / 2, y + row_h / 2, fmt_pct(v), fontsize=9, color=ink,
                    ha="center", va="center", zorder=3)

        # NET: zero-centred bar, length ∝ magnitude, value right-aligned.
        # Scaled to the largest row so the biggest mover uses the whole half —
        # a fixed /5 divisor left every bar a few pixels long.
        # Diverging bar centred in the strip left of the value label, so a
        # +ve and a −ve of equal size are the same length in opposite
        # directions (a left-anchored zero would clip the negative bars).
        bar_lo, bar_hi = nbx + 12.0, nbx + net_w - 74.0
        mid = (bar_lo + bar_hi) / 2
        half = (bar_hi - bar_lo) / 2
        ax.plot([mid, mid], [y + 10, y + row_h - 10], color=BORDER, lw=0.8, zorder=3)
        length = (abs(net_vals[r]) / max_abs_net) * half if max_abs_net else 0.0
        bar, _ = pair_for(blend(SURFACE, pos if net_vals[r] >= 0 else neg, 0.8))
        if net_vals[r] >= 0:
            cell(ax, mid, y + 13, length, row_h - 26, bar)
        else:
            cell(ax, mid - length, y + 13, length, row_h - 26, bar)
        ax.text(nbx + net_w - 8, y + row_h / 2, fmt_pct(net_vals[r]), fontsize=9,
                color=TEXT, ha="right", va="center", zorder=4)

    # column aggregate row
    agg_top = body_top - 12 * row_h - 6
    cell(ax, label_x, agg_top - row_h, x1 - label_x + 4, row_h, SURFACE_ALT)
    cell(ax, nbx, agg_top - row_h, net_w, row_h, SURFACE_ALT)
    ax.text(label_x + 4, agg_top - row_h / 2, "COLUMN AVG", fontsize=9, color=PRIMARY,
            va="center", ha="left")
    for c in range(14):
        v = float(np.nanmean(GRID[:, c]))
        ax.text(x0 + c * cw + cw / 2, agg_top - row_h / 2, fmt_pct(v), fontsize=9,
                color=TEXT, ha="center", va="center")
    ax.text(nbx + net_w - 8, agg_top - row_h / 2, fmt_pct(float(np.nanmean(GRID))),
            fontsize=9, fontweight="bold", color=PRIMARY, ha="right", va="center")

    footer(
        ax,
        "Closest to a real screener: sortable columns, a verdict per row on the right, "
        "column averages underneath — and it still carries magnitude, unlike the bands.",
        f"Deuteranopia: the NET bar alone can be blue {CB_POS} / orange {CB_NEG} without "
        "touching the tiles' luminance scale.",
    )


# --------------------------------------------------------------------------
# layout + contrast audit
# --------------------------------------------------------------------------
def audit(fig: plt.Figure, label: str) -> list[str]:
    """Measure every glyph box: overlaps, out-of-canvas, contrast floor."""
    fig.canvas.draw()
    r = fig.canvas.get_renderer()
    boxes = []
    for t in fig.findobj(matplotlib.text.Text):
        s = t.get_text().strip()
        if not s or not t.get_visible():
            continue
        bb = t.get_window_extent(r)
        boxes.append((s, bb))

    problems: list[str] = []
    for s, bb in boxes:
        if bb.x0 < -1 or bb.x1 > W + 1 or bb.y0 < -1 or bb.y1 > H + 1:
            problems.append(f"{label}: '{s}' outside canvas {tuple(round(v) for v in bb.bounds)}")
    for i in range(len(boxes)):
        for j in range(i + 1, len(boxes)):
            a, b = boxes[i][1], boxes[j][1]
            ox = min(a.x1, b.x1) - max(a.x0, b.x0)
            oy = min(a.y1, b.y1) - max(a.y0, b.y0)
            if ox > 2 and oy > 2:
                problems.append(
                    f"{label}: '{boxes[i][0][:26]}' overlaps '{boxes[j][0][:26]}' "
                    f"({ox:.0f}×{oy:.0f} px)"
                )
    return problems


VARIANTS = [
    ("01-muted-diverging", draw_01),
    ("02-banded-traffic-light", draw_02),
    ("03-annotated-correlation", draw_03),
    ("04-sequential-rsi", draw_04),
    ("05-compact-tiles", draw_05),
    ("06-hybrid-grid", draw_06),
]

TAGLINES = {
    "01-muted-diverging": "default: quiet tone, full magnitude",
    "02-banded-traffic-light": "instant buckets, weakest magnitude read",
    "03-annotated-correlation": "drill-down panel, every ρ readable",
    "04-sequential-rsi": "non-directional metric, no false good/bad",
    "05-compact-tiles": "no axes, ranked list, phone-friendly",
    "06-hybrid-grid": "screener table with a row verdict",
}


def render(name: str, fn, out: Path, check: bool = True, **kwargs) -> tuple[Path, list[str]]:
    fig, ax = new_fig()
    if fn is draw_04:
        fn(ax, fig, **kwargs)
    else:
        fn(ax, **kwargs)
    problems = audit(fig, name) if check else []
    path = out / f"{name}.png"
    fig.savefig(path, dpi=DPI, facecolor=BG, edgecolor=BG,
                bbox_inches="tight", pad_inches=0)
    plt.close(fig)
    return path, problems


def build_contact_sheet(paths: list[Path], out: Path) -> Path:
    from PIL import Image, ImageDraw, ImageFont

    fdir = Path(matplotlib.get_data_path()) / "fonts" / "ttf"
    f_title = ImageFont.truetype(str(fdir / "DejaVuSans-Bold.ttf"), 26)
    f_sub = ImageFont.truetype(str(fdir / "DejaVuSans.ttf"), 16)
    f_name = ImageFont.truetype(str(fdir / "DejaVuSans-Bold.ttf"), 16)
    f_num = ImageFont.truetype(str(fdir / "DejaVuSans-Bold.ttf"), 15)

    sheet_w, pad, gap = 1720, 30, 22
    thumb_w = (sheet_w - 2 * pad - gap) // 2
    thumb_h = round(thumb_w * 9 / 16)
    label_h, header_h = 48, 100
    sheet_h = header_h + 3 * (thumb_h + label_h) + 2 * gap + pad

    sheet = Image.new("RGB", (sheet_w, sheet_h), BG)
    d = ImageDraw.Draw(sheet)
    d.text((pad, 28), "Heatmap concepts — pick one", font=f_title, fill=TEXT)
    d.text((pad, 64), "Identical data in every variant · palette.ts anchors · 1600×900 @ 150 dpi",
           font=f_sub, fill=MUTED)
    d.line([(pad, header_h - 12), (sheet_w - pad, header_h - 12)], fill=BORDER, width=1)

    for i, path in enumerate(paths):
        r, c = divmod(i, 2)
        x = pad + c * (thumb_w + gap)
        y = header_h + r * (thumb_h + label_h + gap)
        img = Image.open(path).convert("RGB").resize((thumb_w, thumb_h), Image.LANCZOS)
        sheet.paste(img, (x, y))
        d.rectangle([x, y, x + thumb_w - 1, y + thumb_h - 1], outline=BORDER, width=1)
        d.text((x, y + thumb_h + 12), f"{i + 1:02d}", font=f_num, fill=PRIMARY)
        d.text((x + 32, y + thumb_h + 10),
               path.stem.split("-", 1)[1].replace("-", " "), font=f_name, fill=TEXT)
        d.text((x + 32, y + thumb_h + 30), TAGLINES.get(path.stem, ""), font=f_sub, fill=MUTED)

    out_path = out / "00-contact-sheet.png"
    sheet.save(out_path)
    return out_path


def main() -> None:
    ap = argparse.ArgumentParser(description="Render heatmap design concepts.")
    ap.add_argument("--colorblind", action="store_true",
                    help="also write blue/orange versions to colorblind/")
    args = ap.parse_args()

    out = HERE
    problems: list[str] = []
    rendered = []
    for name, fn in VARIANTS:
        path, probs = render(name, fn, out)
        rendered.append(path)
        problems += probs
    sheet = build_contact_sheet(rendered, out)

    if args.colorblind:
        cbdir = out / "colorblind"
        cbdir.mkdir(exist_ok=True)
        for name, fn in [VARIANTS[0], VARIANTS[1], VARIANTS[5]]:
            render(name, fn, cbdir, pos=CB_POS, neg=CB_NEG, tag="-cb")

    from PIL import Image

    ok = True
    for p in rendered + [sheet]:
        with Image.open(p) as im:
            dims = im.size
        size = p.stat().st_size
        bad = size <= 10_000 or (p != sheet and dims != (W, H))
        ok = ok and not bad
        print(f"{'CHECK' if bad else 'ok':5} {p.name:28} {dims[0]}x{dims[1]}  {size / 1024:8.1f} KB")

    if problems:
        print("\nlayout audit FAILED:")
        for msg in problems:
            print("  " + msg)
        ok = False
    else:
        print("\nlayout audit: no overlapping or out-of-canvas text")

    worst = min(CONTRAST_LOG, key=lambda t: t[2]) if CONTRAST_LOG else (TEXT, BG, 21.0)
    print(f"contrast: {len(CONTRAST_LOG)} text/fill pairs, min {worst[2]:.2f}:1 "
          f"({worst[0]} on {worst[1]})")
    if worst[2] < 4.5:
        ok = False

    print("palette:", ", ".join(f"{k}={P[k]}" for k in
          ("BG", "SURFACE", "SURFACE_ALT", "BORDER", "TEXT", "POSITIVE", "NEGATIVE", "PRIMARY")))
    if not ok:
        raise SystemExit("audit failed — see messages above")


if __name__ == "__main__":
    main()
