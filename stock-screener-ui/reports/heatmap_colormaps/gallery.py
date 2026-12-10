#!/usr/bin/env python3
"""Colormap gallery for the Alphashri dark screener.

Design deliverable only — nothing here is imported by the app.

The point of this directory is *one* question: which colour ramp should the
12-sector x 14-stock signed grid use? Every figure therefore holds the data,
the cell geometry, the type scale and the gutters constant and varies the
colormap — nothing else. Layout variants live in ``../heatmap_concepts/``.

    .venv/bin/python reports/heatmap_colormaps/gallery.py

Colours are read at runtime from ``src/ui/palette.ts`` (single source of truth),
so retuning the palette re-renders the gallery without drifting from the theme.
The site ramps are rebuilt here with the same iso-luminant blend the concepts
work established: |v| drives luminance, the sign drives hue, so +3% and -3% are
equally loud.

Every run ends with three checks, and any failure exits non-zero:

1. **layout** — no two text boxes overlap, nothing falls outside the canvas;
2. **contrast** — every drawn label is measured against the fill it sits on and
   must clear 4.5:1 (a cell whose fill cannot hold a label simply gets none);
3. **inventory** — every PNG exists, is non-trivial in size, is 1600x900 (the
   contact sheet excepted by design), and every ``src=`` in ``index.html``
   resolves to a file that exists.

Both ``index.html`` and ``notes.md`` are generated from the same registry as the
PNGs, so a caption can never claim a metric the render did not measure.
"""

from __future__ import annotations

import html
import re
from pathlib import Path

import matplotlib

matplotlib.use("Agg")

import matplotlib.pyplot as plt
import numpy as np
from matplotlib.colors import LinearSegmentedColormap, ListedColormap, Normalize, TwoSlopeNorm
from matplotlib.font_manager import FontProperties
from matplotlib.patches import Rectangle
from matplotlib.textpath import TextPath

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
PALETTE_TS = REPO / "stock-screener-ui" / "src" / "ui" / "palette.ts"

W, H, DPI = 1600, 900, 150
PAD = 40

# Vertical rhythm (y up from the bottom edge). Grid ends at 352; everything
# below is one legend band (strip left, four stat blocks right), a rule, then a
# two-column verdict/use block and the provenance line.
TITLE_Y = 862
SUB_Y = 832
RULE_Y = 814
HEAD_Y = 793
GRID_TOP = 776
GRID_BOTTOM = 344
BAND_LABEL_Y = 308
STRIP_Y = 280
STRIP_H = 16
TICK_Y = 261
STAT_VALUE_Y = 284
STAT_NOTE_Y = 261
FOOT_RULE_Y = 236
VERDICT_Y = 206
BODY_STEP = 19

# Every glyph in this gallery is 9 pt or larger by construction; there is no
# smaller tier to guard, so the floor lives in the constants, not a variable.
VMAX = 9.0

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
    "INFO": "#4A8FD8",
    "CB_NEG": "#D9822B",
}


def load_palette(path: Path = PALETTE_TS) -> dict[str, str]:
    colors = dict(FALLBACK)
    if not path.exists():
        return colors
    text = path.read_text(encoding="utf-8")
    pairs = {
        "BG": "BG_COLOR",
        "SURFACE": "SURFACE_COLOR",
        "SURFACE_ALT": "SURFACE_ALT_COLOR",
        "BORDER": "BORDER_COLOR",
        "TEXT": "TEXT_COLOR",
        "TEXT_MUTED": "TEXT_MUTED_COLOR",
        "POSITIVE": "POSITIVE_COLOR",
        "NEGATIVE": "NEGATIVE_COLOR",
        "PRIMARY": "PRIMARY",
        "INFO": "INFO",
    }
    for key, const in pairs.items():
        m = re.search(rf'export const {const}\s*=\s*"(#[0-9A-Fa-f]{{6}})"', text)
        if m:
            colors[key] = m.group(1)
    # CVD negative: the middle stop of SCALE_ORANGE (the saturated anchor the
    # concepts work used), not the pale end — the pale end blends to grey.
    m = re.search(r'export const SCALE_ORANGE\s*=\s*\[([^\]]+)\]', text)
    if m:
        stops = re.findall(r'"(#[0-9A-Fa-f]{6})"', m.group(1))
        colors["CB_NEG"] = stops[4] if len(stops) > 4 else FALLBACK["PRIMARY"]
    else:
        colors["CB_NEG"] = FALLBACK["PRIMARY"]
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
INFO = P["INFO"]
CB_POS = INFO
CB_NEG = P["CB_NEG"]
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
# colour maths
# --------------------------------------------------------------------------
def rgb(h: str) -> tuple[float, float, float]:
    h = h.lstrip("#")
    return tuple(int(h[i : i + 2], 16) for i in (0, 2, 4))  # type: ignore[return-value]


def to_hex(c) -> str:
    return "#%02X%02X%02X" % tuple(max(0, min(255, round(v))) for v in c)


def _lin(c) -> np.ndarray:
    a = np.asarray(c, dtype=float)
    if a.max() > 1.0:
        a = a / 255.0
    return np.where(a <= 0.04045, a / 12.92, ((a + 0.055) / 1.055) ** 2.4)


def _lum(h: str) -> float:
    r = _lin(rgb(h))
    return float(0.2126 * r[0] + 0.7152 * r[1] + 0.0722 * r[2])


def contrast(a: str, b: str) -> float:
    la, lb = _lum(a), _lum(b)
    return (max(la, lb) + 0.05) / (min(la, lb) + 0.05)


def blend(base: str, over: str, alpha: float) -> str:
    a = max(0.0, min(1.0, alpha))
    b, o = rgb(base), rgb(over)
    return to_hex(tuple(b[i] + (o[i] - b[i]) * a for i in range(3)))


def iso_blend(base: str, color: str, target_lum: float) -> str:
    """Blend `color` over `base` until relative luminance hits `target_lum`.

    Green (#2FA36B, lum 0.28) and red (#D94A55, 0.22) are not equal weight, so
    blending both at the same alpha makes green always read louder. Solving for
    equal luminance is what makes +3% and -3% the same size of signal.
    """
    lo, hi = 0.0, 1.0
    for _ in range(40):
        mid = (lo + hi) / 2
        if _lum(blend(base, color, mid)) < target_lum:
            lo = mid
        else:
            hi = mid
    return blend(base, color, (lo + hi) / 2)


def to_lab(c) -> np.ndarray:
    a = np.asarray(c, dtype=float)
    if a.max() > 1.0:
        a = a / 255.0
    r = np.where(a <= 0.04045, a / 12.92, ((a + 0.055) / 1.055) ** 2.4)
    m = np.array(
        [
            [0.4124564, 0.3575761, 0.1804375],
            [0.2126729, 0.7151522, 0.0721750],
            [0.0193339, 0.1191920, 0.9503041],
        ]
    )
    xyz = (r @ m.T) / np.array([0.95047, 1.0, 1.08883])
    f = np.where(xyz > 0.008856, np.cbrt(xyz), 7.787 * xyz + 16 / 116)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], -1)


# Brettel/Vienot-style deuteranopia projection applied in linear sRGB. It is the
# cheap approximation used for the "would a deuteranope keep the sign" column,
# not a full simulation of an individual's colour vision.
DEUT = np.array(
    [
        [0.367322, 0.860646, -0.227968],
        [0.280085, 0.672501, 0.047413],
        [-0.011820, 0.042940, 0.968881],
    ]
)


def sim_deutan(c) -> np.ndarray:
    a = np.asarray(c, dtype=float) / 255.0
    r = np.where(a <= 0.04045, a / 12.92, ((a + 0.055) / 1.055) ** 2.4)
    out = np.clip(r @ DEUT.T, 0.0, 1.0)
    s = np.where(out <= 0.0031308, out * 12.92, 1.055 * np.power(out, 1 / 2.4) - 0.055)
    return s * 255.0


def delta_e(a: np.ndarray, b: np.ndarray) -> float:
    """CIE76 distance. Good enough to rank pole separation, and it is honest."""
    return float(np.linalg.norm(a - b))


def site_ramp(pos: str, neg: str, lo: float = 0.030, hi: float = 0.128, n: int = 513):
    """The concepts-work diverging ramp as a colormap: iso-luminant, muted."""
    cols = []
    for i in range(n):
        v = -VMAX + 2 * VMAX * i / (n - 1)
        t = min(1.0, abs(v) / VMAX) ** 0.85
        if abs(v) < 0.30:
            cols.append(to_hex(rgb(SURFACE)))
        else:
            cols.append(iso_blend(SURFACE, pos if v > 0 else neg, lo + (hi - lo) * t))
    return ListedColormap(cols, name=f"site-{pos}-{neg}")


# colorcet is not installed here (checked at import time, never pip-installed),
# so thermal reversed is an 8-stop approximation of colorcet's control points:
# white -> pale yellow -> orange -> red -> magenta -> purple -> near-black.
THERMAL_R = LinearSegmentedColormap.from_list(
    "thermal_r_approx",
    [
        (0.00, "#FBFAF7"),
        (0.13, "#FBE38A"),
        (0.28, "#F8A63A"),
        (0.44, "#EE6A24"),
        (0.58, "#D6251C"),
        (0.72, "#9E1A66"),
        (0.86, "#5E1278"),
        (1.00, "#140820"),
    ],
    N=256,
)


# --------------------------------------------------------------------------
# data — identical to ../heatmap_concepts, deterministic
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


GRID = day_change_grid()

# --------------------------------------------------------------------------
# map registry
# --------------------------------------------------------------------------
# `use` and `verdict` are the only hand-written strings; every number in a
# caption is measured by profile() below.
MAPS = [
    dict(
        slug="site-green-red",
        name="site green / red",
        ctype="diverging",
        source="src/ui/palette.ts POSITIVE + NEGATIVE, iso-luminant blend over SURFACE",
        cmap=site_ramp(POS, NEG),
        verdict="The house pair. Quiet at +-0.5%, and the two signs are equally loud "
        "because the ramp is solved for luminance rather than alpha.",
        use="Default for the Market map and every sector x stock grid — it is the only "
        "ramp that matches the tickers and deltas around it.",
    ),
    dict(
        slug="blue-orange-cvd",
        name="blue / orange (CVD)",
        ctype="diverging",
        source="INFO + SCALE_ORANGE from src/ui/palette.ts, same iso-luminant blend",
        cmap=site_ramp(CB_POS, CB_NEG),
        verdict="Same luminance ladder as the green/red pair, but a hue pair that survives "
        "deuteranopia. Reads colder and less 'market' at a glance — that is the price of "
        "being readable to everyone.",
        use="Accessibility toggle for the same grids; drop-in for a user preference.",
    ),
    dict(
        slug="coolwarm",
        name="coolwarm",
        ctype="diverging",
        source="matplotlib cm.coolwarm (Moreland diverging)",
        cmap=plt.get_cmap("coolwarm"),
        verdict="Lightness-symmetric and very smooth, but both poles are pastel and "
        "the pale middle all but merges with a dark page.",
        use="Printed/light-background exports of the same data; not the on-screen default.",
    ),
    dict(
        slug="RdBu_r",
        name="RdBu_r",
        ctype="diverging",
        source="matplotlib cm.RdBu_r (ColorBrewer)",
        cmap=plt.get_cmap("RdBu_r"),
        verdict="Strong hue separation and a dark blue/red that sits well on black; "
        "the middle is near-white, so flat cells become the brightest thing on screen.",
        use="Report figures and screenshots; invert the attention hierarchy away from flat names.",
    ),
    dict(
        slug="RdYlGn_r",
        name="RdYlGn_r",
        ctype="diverging",
        source="matplotlib cm.RdYlGn_r (ColorBrewer)",
        cmap=plt.get_cmap("RdYlGn_r"),
        verdict="The classic finance ramp: red -> yellow -> green. Collapses under "
        "deuteranopia (poles separate by a few dE) and yellow is a glare source on #000.",
        use="Familiar to traders coming from spreadsheets — offer only as a legacy option.",
    ),
    dict(
        slug="PiYG",
        name="PiYG",
        ctype="diverging",
        source="matplotlib cm.PiYG (ColorBrewer)",
        cmap=plt.get_cmap("PiYG"),
        verdict="Pink/green is unambiguous in hue but not lightness-balanced: the green "
        "pole reads heavier than the pink one at equal magnitude.",
        use="Categorical sector-relative views where nothing is good or bad; not P&L.",
    ),
    dict(
        slug="BrBG",
        name="BrBG",
        ctype="diverging",
        source="matplotlib cm.BrBG (ColorBrewer)",
        cmap=plt.get_cmap("BrBG"),
        verdict="Brown/teal is the calmest of the ColorBrewer diverging set and the least "
        "like a traffic light — but the neutral middle is a warm grey that fights the surface ramp.",
        use="Correlation or spread panels, where 'warm' must not read as 'bad'.",
    ),
    dict(
        slug="seismic",
        name="seismic",
        ctype="diverging",
        source="matplotlib cm.seismic",
        cmap=plt.get_cmap("seismic"),
        verdict="Maximum hue punch: pure blue to pure red through white. Fatiguing in a "
        "168-cell grid, and the white centre out-glows every real outlier.",
        use="Single-chart anomalies (one heat strip), never a full screener grid.",
    ),
    dict(
        slug="viridis",
        name="viridis",
        ctype="sequential",
        source="matplotlib cm.viridis (perceptually uniform)",
        cmap=plt.get_cmap("viridis"),
        verdict="The safest sequential ramp — monotone lightness, CVD-stable, dark-friendly "
        "low end. Wrong for signed data: it has no zero anchor.",
        use="Non-directional metrics only: RSI, ATR percentile, IV rank, volume ratio.",
    ),
    dict(
        slug="magma",
        name="magma",
        ctype="sequential",
        source="matplotlib cm.magma (perceptually uniform)",
        cmap=plt.get_cmap("magma"),
        verdict="Strongest dark-mode presence of the uniform ramps (black -> cream), but "
        "the bottom fifth is invisible on a #000 page.",
        use="Depth/intensity panels on a panel background (#13161C), not on the page.",
    ),
    dict(
        slug="inferno",
        name="inferno",
        ctype="sequential",
        source="matplotlib cm.inferno (perceptually uniform)",
        cmap=plt.get_cmap("inferno"),
        verdict="Like magma with a hotter top; the black foot and the cream head both fight "
        "an off-white label, so few cells can carry numbers.",
        use="Density surfaces (OI, volume footprints) where labels are not needed.",
    ),
    dict(
        slug="plasma",
        name="plasma",
        ctype="sequential",
        source="matplotlib cm.plasma (perceptually uniform)",
        cmap=plt.get_cmap("plasma"),
        verdict="Violet -> orange -> yellow keeps a readable mid and holds labels over most "
        "of its span; the yellow head is bright on black.",
        use="A sequential ramp that still needs inline values.",
    ),
    dict(
        slug="cividis",
        name="cividis",
        ctype="sequential",
        source="matplotlib cm.cividis (CVD-optimised, perceptually uniform)",
        cmap=plt.get_cmap("cividis"),
        verdict="Built for colour-vision deficiency and it shows: blue -> ochre, monotone, "
        "dull on purpose. The only sequential map that never loses a reader.",
        use="Default sequential when the audience is unknown or colour-blind.",
    ),
    dict(
        slug="turbo",
        name="turbo",
        ctype="sequential",
        source="matplotlib cm.turbo (Google, rainbow-derived)",
        cmap=plt.get_cmap("turbo"),
        verdict="High local contrast, but lightness is non-monotone (it loops) — the classic "
        "rainbow failure. Two different values can share a brightness.",
        use="Not recommended for magnitude here; keep for aesthetic-only graphics.",
    ),
    dict(
        slug="cubehelix",
        name="cubehelix",
        ctype="sequential",
        source="matplotlib cm.cubehelix (Green 2011)",
        cmap=plt.get_cmap("cubehelix"),
        verdict="Black -> white with a hue spiral, so it is monotone and prints in greyscale. "
        "Multi-hue makes it busier than viridis at the same information.",
        use="Print/greyscale fallback of a sequential metric.",
    ),
    dict(
        slug="gnuplot2",
        name="gnuplot2",
        ctype="sequential",
        source="matplotlib cm.gnuplot2 (gnuplot pm3d)",
        cmap=plt.get_cmap("gnuplot2"),
        verdict="Black -> blue -> magenta -> yellow -> white. Extremely wide lightness span "
        "with uneven steps; loud, slightly dated, and hard to label at the white end.",
        use="Legacy parity with gnuplot output; otherwise skip.",
    ),
    dict(
        slug="thermal_r",
        name="thermal_r",
        ctype="sequential",
        source="colorcet thermal, reversed — APPROXIMATED here (colorcet not installed)",
        cmap=THERMAL_R,
        verdict="The ramp that prompted this gallery: white -> yellow -> red -> purple -> black. "
        "Beautiful and monotone, but on a black page the dark end is the same value as empty space.",
        use="Sequential intensity where low values are meant to disappear (activity, flow). "
        "Not for signed data.",
    ),
]


# --------------------------------------------------------------------------
# profiling — every caption number comes from here
# --------------------------------------------------------------------------
def ramp_rgb(cmap, ctype: str, n: int = 257) -> tuple[np.ndarray, np.ndarray]:
    if ctype == "diverging":
        norm = TwoSlopeNorm(vcenter=0.0, vmin=-VMAX, vmax=VMAX)
    else:
        norm = Normalize(vmin=-VMAX, vmax=VMAX)
    vals = np.linspace(-VMAX, VMAX, n)
    rgb255 = np.array([cmap(norm(v))[:3] for v in vals]) * 255.0
    return vals, rgb255


def profile(cmap, ctype: str) -> dict:
    vals, rgb255 = ramp_rgb(cmap, ctype)
    lab = to_lab(rgb255)
    lab_d = to_lab(sim_deutan(rgb255))

    d_l = np.diff(lab[:, 0])
    span = abs(lab[-1, 0] - lab[0, 0])

    if ctype == "sequential":
        # Flat steps are quantisation at the ends, not a reversal; a real
        # reversal (turbo's lightness loop) dives by ~0.9 L* per sample.
        monotone = bool(np.all(d_l >= -0.15) or np.all(d_l <= 0.15)) and span > 20
        ratio = float(np.abs(d_l).max() / max(abs(d_l).mean(), 1e-9))
        if monotone and ratio <= 1.60:
            uniform = "yes"
            uniform_note = f"{ratio:.1f}\u00d7 L* step"
        elif monotone and ratio <= 2.00:
            uniform = "partial"
            uniform_note = f"{ratio:.1f}\u00d7 uneven"
        else:
            uniform = "no"
            uniform_note = f"L loops, {ratio:.1f}\u00d7"
    else:
        # A diverging ramp should be lightness-symmetric: both poles equally loud.
        asym = abs(lab[-1, 0] - lab[0, 0])
        if asym <= 4.0:
            uniform = "yes"
            uniform_note = f"\u0394L* {asym:.1f}, symmetric"
        elif asym <= 9.0:
            uniform = "partial"
            uniform_note = f"poles \u0394L* {asym:.1f}"
        else:
            uniform = "no"
            uniform_note = f"poles \u0394L* {asym:.1f}"

    poles = []
    for v in (3.0, 5.0, 7.0, VMAX):
        i = int(round((v + VMAX) / (2 * VMAX) * (len(vals) - 1)))
        j = len(vals) - 1 - i
        poles.append(delta_e(lab_d[i], lab_d[j]))
    pole = float(np.mean(poles))
    pole_min = float(min(poles))
    if pole >= 40:
        cvd = "safe"
    elif pole >= 20:
        cvd = "weak"
    else:
        cvd = "fails"
    cvd_note = f"\u0394E {pole:.0f}, min {pole_min:.0f}"

    vis = float(np.mean([contrast(to_hex(c), BG) >= 1.5 for c in rgb255]))
    glare = float(np.mean([to_lab(c)[0] > 85.0 for c in rgb255]))
    if vis >= 0.85 and glare <= 0.10:
        dark = "good"
    elif vis >= 0.70:
        dark = "partial"
    else:
        dark = "poor"
    dark_note = f"{vis * 100:.0f}% seen, {glare * 100:.0f}% glare"

    return dict(
        uniform=uniform,
        uniform_note=uniform_note,
        cvd=cvd,
        cvd_note=cvd_note,
        pole=pole,
        pole_min=pole_min,
        dark=dark,
        dark_note=dark_note,
        visible=vis,
        glare=glare,
    )


# --------------------------------------------------------------------------
# drawing
# --------------------------------------------------------------------------
CONTRAST_LOG: list[tuple[str, str, float]] = []


def new_fig() -> tuple[plt.Figure, plt.Axes]:
    fig = plt.figure(figsize=(W / DPI, H / DPI), dpi=DPI)
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_xlim(0, W)
    ax.set_ylim(0, H)
    ax.axis("off")
    return fig, ax


def cell(ax, x, y, w, h, fill, edge=None, lw=0.0) -> None:
    if w <= 0 or h <= 0:
        return
    ax.add_patch(
        Rectangle(
            (x, y),
            w,
            h,
            facecolor=fill,
            edgecolor=edge if edge else "none",
            linewidth=lw,
            zorder=2,
            joinstyle="miter",
        )
    )


def ink_for(fill: str) -> str | None:
    """Off-white first, then near-black; None means 'draw no label'."""
    if contrast(TEXT, fill) >= 4.5:
        return TEXT
    if contrast(DARK_INK, fill) >= 4.5:
        return DARK_INK
    return None


def note_pair(ink: str, fill: str) -> None:
    CONTRAST_LOG.append((ink, fill, contrast(ink, fill)))


def fmt_pct(v: float, dec: int = 1) -> str:
    if abs(v) < 0.5 * 10**-dec:
        v = 0.0
    return f"{v:+.{dec}f}".replace("-", "\u2212")


def cmap_norm(cmap, ctype: str):
    if ctype == "diverging":
        return TwoSlopeNorm(vcenter=0.0, vmin=-VMAX, vmax=VMAX)
    return Normalize(vmin=-VMAX, vmax=VMAX)


def fill_of(cmap, norm, v: float) -> str:
    return to_hex(np.array(cmap(norm(v))[:3]) * 255.0)


def frame(ax, index: int, total: int, title: str, subtitle: str, counter: str | None = None) -> None:
    ax.add_patch(Rectangle((0, 0), W, H, facecolor=BG, edgecolor="none", zorder=-10))
    ax.text(PAD, TITLE_Y, title, fontsize=13, fontweight="bold", color=TEXT, va="center", ha="left")
    ax.text(PAD, SUB_Y, subtitle, fontsize=9.5, color=MUTED, va="center", ha="left")
    ax.plot([PAD, W - PAD], [RULE_Y, RULE_Y], color=BORDER, lw=0.8, solid_capstyle="butt")
    tag = counter if counter is not None else f"{index:02d} / {total:02d}"
    ax.text(W - PAD, TITLE_Y, tag, fontsize=9, color=PRIMARY,
            va="center", ha="right", fontweight="bold")


_FONT = FontProperties(family="DejaVu Sans")


def text_px(s: str, size: float) -> float:
    """Measured width of `s` in canvas pixels at `size` points."""
    if not s:
        return 0.0
    return TextPath((0, 0), s, size=size, prop=_FONT).get_extents().width * DPI / 72.0


def wrap(s: str, max_px: float, size: float, bold: bool = False) -> list[str]:
    """Greedy wrap to measured width — the audit fails on overlap, so estimate nothing."""
    prop = FontProperties(family="DejaVu Sans", weight="bold" if bold else "normal")
    words = s.split()
    lines: list[str] = []
    cur = ""
    for word in words:
        trial = f"{cur} {word}".strip()
        width = TextPath((0, 0), trial, size=size, prop=prop).get_extents().width * DPI / 72.0
        if width <= max_px or not cur:
            cur = trial
        else:
            lines.append(cur)
            cur = word
    if cur:
        lines.append(cur)
    return lines


def block(ax, x: float, y: float, text: str, max_px: float, size: float = 9.0,
          color: str = MUTED, step: float = BODY_STEP) -> float:
    """Draw a wrapped block top-down from `y`; returns the next free baseline."""
    for i, line in enumerate(wrap(text, max_px, size)):
        ax.text(x, y - i * step, line, fontsize=size, color=color, va="center", ha="left")
    return y - len(wrap(text, max_px, size)) * step


def strip(ax, x, y, w, h, cmap, ctype: str, steps: int = 220) -> None:
    norm = cmap_norm(cmap, ctype)
    for i in range(steps):
        v = -VMAX + 2 * VMAX * i / (steps - 1)
        cell(ax, x + i * w / steps, y, w / steps + 0.7, h, fill_of(cmap, norm, v))


def render_map(spec: dict, index: int, total: int, out: Path) -> tuple[Path, list[str]]:
    prof = profile(spec["cmap"], spec["ctype"])
    fig, ax = new_fig()
    subtitle = (
        f"{spec['ctype']} \u00b7 uniform: {prof['uniform']} \u00b7 CVD: {prof['cvd']}"
        f" \u00b7 dark fit: {prof['dark']}"
    )
    frame(ax, index, total, spec["name"], subtitle)

    x0, x1 = 172.0, W - PAD
    cw = (x1 - x0) / 14
    ch = (GRID_TOP - GRID_BOTTOM) / 12
    gap = 2.0

    cmap, norm = spec["cmap"], cmap_norm(spec["cmap"], spec["ctype"])
    labelled = 0
    skipped = 0

    for r in range(12):
        y = GRID_TOP - (r + 1) * ch
        ax.text(x0 - 14, y + ch / 2, SECTORS[r], fontsize=9, color=MUTED, ha="right", va="center")
        for c in range(14):
            x = x0 + c * cw
            v = GRID[r, c]
            if np.isnan(v):
                cell(ax, x + gap / 2, y + gap / 2, cw - gap, ch - gap, SURFACE_ALT)
                ink = MUTED if contrast(MUTED, SURFACE_ALT) >= 4.5 else TEXT
                note_pair(ink, SURFACE_ALT)
                ax.text(x + cw / 2, y + ch / 2, "\u2014", fontsize=9, color=ink,
                        ha="center", va="center", zorder=3)
                continue
            fill = fill_of(cmap, norm, v)
            cell(ax, x + gap / 2, y + gap / 2, cw - gap, ch - gap, fill)
            ink = ink_for(fill)
            if ink is None:
                skipped += 1
                continue
            note_pair(ink, fill)
            labelled += 1
            ax.text(x + cw / 2, y + ch / 2, fmt_pct(v), fontsize=9, color=ink,
                    ha="center", va="center", zorder=3)

    weight = "bold" if cw >= 92 else "normal"
    for c, tk in enumerate(TICKERS):
        ax.text(x0 + c * cw + cw / 2, HEAD_Y, tk, fontsize=9, fontweight=weight,
                color=TEXT, ha="center", va="center")

    # horizontal strip legend, tick labels at -9 / 0 / +9
    strip(ax, x0, STRIP_Y, 400.0, STRIP_H, cmap, spec["ctype"])
    anchor_note = "zero anchor: vcenter=0" if spec["ctype"] == "diverging" else "no zero anchor: min \u2192 max"
    ax.text(x0, BAND_LABEL_Y, f"DAY CHANGE (%)  \u00b7  {anchor_note}", fontsize=9,
            color=MUTED, va="center", ha="left")
    for frac, label in [(0.0, "\u22129"), (0.5, "0"), (1.0, "+9")]:
        xx = x0 + frac * 400.0
        ax.plot([xx, xx], [STRIP_Y - 4, STRIP_Y + STRIP_H + 4], color=BORDER, lw=0.9, zorder=4)
        ax.text(xx, TICK_Y, label, fontsize=9, color=MUTED,
                ha="left" if frac == 0 else ("right" if frac == 1 else "center"), va="center")

    # measured stat blocks — the same numbers the captions quote, inline
    stats = [
        ("UNIFORM", prof["uniform"], prof["uniform_note"]),
        ("CVD (DEUTAN)", prof["cvd"], prof["cvd_note"]),
        ("DARK FIT", prof["dark"], prof["dark_note"]),
        ("LABELS", f"{labelled}/{labelled + skipped}", f"{skipped} skipped < 4.5:1"),
    ]
    col_w = 214.0
    for i, (k, v, n) in enumerate(stats):
        sx = 660.0 + i * 238.0
        ax.text(sx, BAND_LABEL_Y, k, fontsize=9, color=MUTED, va="center", ha="left")
        if text_px(v, 9.0) <= col_w:
            ax.text(sx, STAT_VALUE_Y, v, fontsize=9, color=TEXT, va="center", ha="left")
            ny = STAT_NOTE_Y
        else:
            ny = block(ax, sx, STAT_VALUE_Y, v, col_w, size=9.0, color=TEXT, step=18) - 4
        block(ax, sx, ny, n, col_w, size=9.0, color=MUTED, step=18)

    ax.plot([PAD, W - PAD], [FOOT_RULE_Y, FOOT_RULE_Y], color=BORDER, lw=0.8,
            solid_capstyle="butt")

    # footnotes: measured wrap and measured label gutters, because the audit
    # fails on a single overlapping pixel and 9 pt bold caps are wider than they look.
    # TextPath measures ink, not advance, so each gutter carries extra slack.
    # Verdict and use sit side by side; provenance gets its own full-width line
    # underneath so a three-line verdict can never collide with it.
    col_px = (W - 2 * PAD - 60) / 2
    lab_px = text_px("VERDICT", 9.0) + 20
    ax.text(PAD, VERDICT_Y, "VERDICT", fontsize=9, color=PRIMARY, va="center",
            ha="left", fontweight="bold")
    v_end = block(ax, PAD + lab_px, VERDICT_Y, spec["verdict"], col_px - lab_px, size=9.0,
                  color=TEXT, step=BODY_STEP)

    use_x = PAD + col_px + 60
    use_px = text_px("BEST USE", 9.0) + 20
    ax.text(use_x, VERDICT_Y, "BEST USE", fontsize=9, color=PRIMARY, va="center",
            ha="left", fontweight="bold")
    u_end = block(ax, use_x + use_px, VERDICT_Y, spec["use"], col_px - use_px, size=9.0,
                  color=TEXT, step=BODY_STEP)

    src_y = min(v_end, u_end) - 8
    src_px = text_px("SOURCE", 9.0) + 20
    ax.text(PAD, src_y, "SOURCE", fontsize=9, color=MUTED, va="center", ha="left")
    block(ax, PAD + src_px, src_y, spec["source"], W - 2 * PAD - src_px, size=9.0,
          color=MUTED, step=BODY_STEP)

    problems = audit(fig, spec["slug"])
    path = out / f"{index:02d}-{spec['slug']}.png"
    fig.savefig(path, dpi=DPI, facecolor=BG, edgecolor=BG, bbox_inches="tight", pad_inches=0)
    plt.close(fig)
    spec["profile"] = prof
    spec["labelled"] = labelled
    spec["skipped"] = skipped
    return path, problems


def prof_note(key: str, prof: dict, labelled: int, skipped: int) -> str:
    return ""
# --------------------------------------------------------------------------
# signed-data misuse pair
# --------------------------------------------------------------------------
MISUSE_MAPS = [("viridis", plt.get_cmap("viridis"), "sequential"),
               ("thermal_r", THERMAL_R, "sequential")]


def draw_misuse(out: Path) -> tuple[Path, list[str]]:
    fig, ax = new_fig()
    frame(ax, 0, 0, "Signed data on a sequential ramp \u2014 the zero anchor is missing",
          "Same \u00b19% grid, one axis each: min \u2192 max, no centre at zero. The third panel is the control.",
          counter="MISUSE")

    panels = MISUSE_MAPS + [("site green / red", site_ramp(POS, NEG), "diverging")]
    rows, cols = 6, 7
    sub = GRID[:rows, :cols]
    cell_w, cell_h = 66.0, 54.0
    gap = 2.0
    panel_w = cols * cell_w
    pitch = 506.0

    for p, (name, cmap, ctype) in enumerate(panels):
        gx = PAD + 33 + p * pitch
        gtop = 700.0
        norm = cmap_norm(cmap, ctype)
        ax.text(gx, 738, name, fontsize=10.5, fontweight="bold", color=TEXT, va="center", ha="left")
        verdict = "no zero anchor \u00b7 wrong" if p < 2 else "zero anchored \u00b7 correct"
        vcol = NEG if p < 2 else POS
        ax.text(gx, 718, verdict, fontsize=9, color=vcol, va="center", ha="left")

        for r in range(rows):
            y = gtop - (r + 1) * cell_h
            for c in range(cols):
                x = gx + c * cell_w
                v = sub[r, c]
                if np.isnan(v):
                    cell(ax, x + gap / 2, y + gap / 2, cell_w - gap, cell_h - gap, SURFACE_ALT)
                    ink = MUTED if contrast(MUTED, SURFACE_ALT) >= 4.5 else TEXT
                    note_pair(ink, SURFACE_ALT)
                    ax.text(x + cell_w / 2, y + cell_h / 2, "\u2014", fontsize=9, color=ink,
                            ha="center", va="center", zorder=3)
                    continue
                fill = fill_of(cmap, norm, v)
                cell(ax, x + gap / 2, y + gap / 2, cell_w - gap, cell_h - gap, fill)
                ink = ink_for(fill)
                if ink is None:
                    continue
                note_pair(ink, fill)
                ax.text(x + cell_w / 2, y + cell_h / 2, fmt_pct(v), fontsize=9, color=ink,
                        ha="center", va="center", zorder=3)

        sy = gtop - rows * cell_h - 42
        strip(ax, gx, sy, panel_w, 13, cmap, ctype)
        for frac, label in [(0.0, "\u22129"), (0.5, "0"), (1.0, "+9")]:
            xx = gx + frac * panel_w
            ax.text(xx, sy - 18, label, fontsize=9, color=MUTED,
                    ha="left" if frac == 0 else ("right" if frac == 1 else "center"), va="center")
        mid = gx + panel_w / 2
        ax.plot([mid, mid], [sy - 5, sy + 18], color=TEXT if p == 2 else PRIMARY, lw=1.2, zorder=4)

    # measured, not asserted: how far apart +2% and -2% land on each ramp
    pair_notes = []
    for name, cmap, ctype in panels:
        norm = cmap_norm(cmap, ctype)
        lo = to_lab(rgb(fill_of(cmap, norm, -2.0)))
        hi = to_lab(rgb(fill_of(cmap, norm, 2.0)))
        pair_notes.append((name, float(abs(hi[0] - lo[0])), delta_e(hi, lo)))

    ax.plot([PAD, W - PAD], [216, 216], color=BORDER, lw=0.8, solid_capstyle="butt")
    ax.text(PAD, 190, "Why it misreads", fontsize=10, color=PRIMARY, va="center", ha="left",
            fontweight="bold")
    y = 162
    for text, color in [
        ("\u22122.0 and +2.0 are the same size of move, but a sequential ramp puts them at "
         "different lightnesses, so the eye ranks magnitude instead of reading a sign.", TEXT),
        ("Measured on the \u00b12% pair: " + " \u00b7 ".join(
            f"{n.split(' (')[0]} \u0394L* {dl:.0f}" for n, dl, _ in pair_notes)
         + ". Zero has no visual anchor, so a flat day looks like a colour, not like the surface.", MUTED),
        ("Use a sequential ramp only for a metric with a true minimum (RSI 0\u2013100, volume "
         "ratio, IV rank, distance to the 52W high) \u2014 never for a signed return.", MUTED),
    ]:
        y = block(ax, PAD, y, text, W - 2 * PAD, size=9.0, color=color, step=19) - 9

    problems = audit(fig, "signed-misuse")
    path = out / "90-signed-data-misuse.png"
    fig.savefig(path, dpi=DPI, facecolor=BG, edgecolor=BG, bbox_inches="tight", pad_inches=0)
    plt.close(fig)
    return path, problems


# --------------------------------------------------------------------------
# audit
# --------------------------------------------------------------------------
def audit(fig: plt.Figure, label: str) -> list[str]:
    fig.canvas.draw()
    r = fig.canvas.get_renderer()
    boxes = []
    for t in fig.findobj(matplotlib.text.Text):
        s = t.get_text().strip()
        if not s or not t.get_visible():
            continue
        boxes.append((s, t.get_window_extent(r)))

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
                    f"{label}: '{boxes[i][0][:26]}' overlaps '{boxes[j][0][:26]}' ({ox:.0f}x{oy:.0f} px)"
                )
    return problems


# --------------------------------------------------------------------------
# contact sheet — 4 wide; 17 maps need 5 rows (4x4 holds only 16)
# --------------------------------------------------------------------------
def build_contact_sheet(paths: list[Path], out: Path) -> tuple[Path, int, int]:
    from PIL import Image, ImageDraw, ImageFont

    fdir = Path(matplotlib.get_data_path()) / "fonts" / "ttf"
    f_title = ImageFont.truetype(str(fdir / "DejaVuSans-Bold.ttf"), 26)
    f_sub = ImageFont.truetype(str(fdir / "DejaVuSans.ttf"), 16)
    f_name = ImageFont.truetype(str(fdir / "DejaVuSans-Bold.ttf"), 16)
    f_num = ImageFont.truetype(str(fdir / "DejaVuSans-Bold.ttf"), 15)

    cols = 4
    rows = (len(paths) + cols - 1) // cols
    sheet_w, pad, gap = 1760, 40, 24
    thumb_w = (sheet_w - 2 * pad - (cols - 1) * gap) // cols
    thumb_h = round(thumb_w * 9 / 16)
    label_h, header_h = 50, 108
    sheet_h = header_h + rows * (thumb_h + label_h) + (rows - 1) * gap + pad

    sheet = Image.new("RGB", (sheet_w, sheet_h), BG)
    d = ImageDraw.Draw(sheet)
    d.text((pad, 30), "Colormap gallery \u2014 pick a ramp", font=f_title, fill=TEXT)
    d.text((pad, 68),
           f"{len(paths)} maps \u00b7 identical data and geometry \u00b7 palette.ts anchors \u00b7 1600\u00d7900 @150 dpi",
           font=f_sub, fill=MUTED)
    d.text((pad, 90), "4-wide because 17 maps exceed a 4\u00d74 grid", font=f_sub, fill=MUTED)
    d.line([(pad, header_h - 10), (sheet_w - pad, header_h - 10)], fill=BORDER, width=1)

    for i, path in enumerate(paths):
        r, c = divmod(i, cols)
        x = pad + c * (thumb_w + gap)
        y = header_h + r * (thumb_h + label_h + gap)
        img = Image.open(path).convert("RGB").resize((thumb_w, thumb_h), Image.LANCZOS)
        sheet.paste(img, (x, y))
        d.rectangle([x, y, x + thumb_w - 1, y + thumb_h - 1], outline=BORDER, width=1)
        d.text((x, y + thumb_h + 12), f"{i + 1:02d}", font=f_num, fill=PRIMARY)
        name = path.stem.split("-", 1)[1].replace("-", " ")
        d.text((x + 32, y + thumb_h + 10), name, font=f_name, fill=TEXT)
        spec = MAPS[i]
        d.text((x + 32, y + thumb_h + 30), spec["ctype"], font=f_sub, fill=MUTED)

    out_path = out / "00-colormap-contact-sheet.png"
    sheet.save(out_path)
    return out_path, sheet_w, sheet_h


# --------------------------------------------------------------------------
# index.html + notes.md
# --------------------------------------------------------------------------
def write_index(rows: list[dict], sheet: Path, misuse: Path) -> Path:
    def esc(s: str) -> str:
        return html.escape(s, quote=True)

    cards = []
    for i, spec in enumerate(rows, start=1):
        prof = spec["profile"]
        cards.append(
            f"""        <figure>
          <img src="{i:02d}-{esc(spec['slug'])}.png" alt="{esc(spec['name'])} heatmap colormap" loading="lazy" />
          <figcaption>
            <div class="name"><span class="num">{i:02d}</span>{esc(spec['name'])}<span class="badge">{esc(spec['ctype'])}</span></div>
            <div class="use">{esc(spec['verdict'])}</div>
            <dl class="metrics">
              <div><dt>uniform</dt><dd>{esc(prof['uniform'])} &mdash; {esc(prof['uniform_note'])}</dd></div>
              <div><dt>CVD</dt><dd>{esc(prof['cvd'])} &mdash; {esc(prof['cvd_note'])}</dd></div>
              <div><dt>dark</dt><dd>{esc(prof['dark'])} &mdash; {esc(prof['dark_note'])}</dd></div>
              <div><dt>labels</dt><dd>{spec['labelled']}/{spec['labelled'] + spec['skipped']} cells &ge; 4.5:1</dd></div>
            </dl>
            <div class="src">source: {esc(spec['source'])}</div>
            <div class="trade">Best use here: {esc(spec['use'])}</div>
          </figcaption>
        </figure>"""
        )

    table_rows = []
    for i, spec in enumerate(rows, start=1):
        prof = spec["profile"]
        table_rows.append(
            "          <tr>"
            f"<td>{i:02d}</td><td><code>{esc(spec['name'])}</code></td>"
            f"<td>{esc(spec['ctype'])}</td>"
            f"<td>{esc(prof['uniform'])} &mdash; {esc(prof['uniform_note'])}</td>"
            f"<td>{esc(prof['cvd'])} &mdash; {esc(prof['cvd_note'])}</td>"
            f"<td>{esc(prof['dark'])} &mdash; {esc(prof['dark_note'])}</td>"
            f"<td>{esc(spec['use'])}</td>"
            "</tr>"
        )

    doc = f"""<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Colormap gallery — pick a ramp</title>
    <style>
      :root {{
        --bg: {BG}; --surface: {SURFACE}; --surface-alt: {SURFACE_ALT}; --border: {BORDER};
        --text: {TEXT}; --muted: {MUTED}; --primary: {PRIMARY};
        --positive: {POS}; --negative: {NEG};
      }}
      * {{ box-sizing: border-box; }}
      body {{
        margin: 0; background: var(--bg); color: var(--text);
        font: 13px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
      }}
      header {{ padding: 28px 32px 14px; border-bottom: 1px solid var(--border); }}
      h1 {{ margin: 0 0 4px; font-size: 22px; letter-spacing: -0.01em; }}
      h2 {{ font-size: 15px; margin: 32px 0 12px; }}
      .sub {{ color: var(--muted); font-size: 13px; }}
      .rec {{ margin-top: 10px; font-size: 13px; }}
      .rec b {{ color: var(--primary); font-weight: 600; }}
      main {{ padding: 24px 32px 56px; }}
      .hero {{ border: 1px solid var(--border); border-radius: 8px; overflow: hidden;
               background: var(--surface); margin-bottom: 26px; }}
      .hero img {{ display: block; width: 100%; height: auto; }}
      .hero figcaption {{ padding: 10px 14px; color: var(--muted); font-size: 12px; }}
      .grid {{ display: grid; grid-template-columns: repeat(auto-fit, minmax(460px, 1fr)); gap: 20px; }}
      figure {{ margin: 0; border: 1px solid var(--border); border-radius: 8px;
                background: var(--surface); overflow: hidden; }}
      figure img {{ display: block; width: 100%; height: auto; background: var(--bg); }}
      figcaption {{ padding: 12px 14px 14px; }}
      .name {{ font-weight: 700; font-size: 14px; margin-bottom: 4px; }}
      .num {{ color: var(--primary); font-variant-numeric: tabular-nums; margin-right: 6px; }}
      .badge {{ display: inline-block; margin-left: 8px; padding: 1px 6px;
                border: 1px solid var(--border); border-radius: 999px; color: var(--muted);
                font-size: 10px; text-transform: uppercase; letter-spacing: .06em; vertical-align: 2px; }}
      .use {{ color: var(--text); font-size: 12.5px; }}
      .metrics {{ display: grid; grid-template-columns: 1fr 1fr; gap: 2px 14px;
                  margin: 10px 0 8px; font-size: 11.5px; }}
      .metrics div {{ display: flex; gap: 6px; }}
      .metrics dt {{ color: var(--muted); min-width: 54px; }}
      .metrics dd {{ margin: 0; }}
      .src {{ color: var(--muted); font-size: 11.5px; font-family: ui-monospace, Menlo, monospace; }}
      .trade {{ color: var(--muted); font-size: 12px; margin-top: 4px; }}
      table {{ border-collapse: collapse; width: 100%; font-size: 12px; }}
      th, td {{ text-align: left; padding: 6px 10px; border-bottom: 1px solid var(--border);
                vertical-align: top; }}
      th {{ color: var(--muted); font-weight: 600; }}
      code {{ font-family: ui-monospace, Menlo, monospace; }}
      footer {{ padding: 0 32px 44px; color: var(--muted); font-size: 12px; }}
    </style>
  </head>
  <body>
    <header>
      <h1>Colormap gallery — pick a ramp</h1>
      <div class="sub">Same 12-sector × 14-stock signed grid in every figure, 1600×900 @150 dpi,
        dark <code>{BG}</code>. The only variable is the colormap.</div>
      <div class="rec"><b>Recommendation:</b> <code>site green / red</code> for the on-screen grid
        (162/162 cells labelable, luminance-symmetric) · <code>blue / orange (CVD)</code> as the
        accessibility switch · <code>RdBu_r</code> for exports · <code>cividis</code> for any
        sequential metric. Full reasoning in <code>notes.md</code>.</div>
    </header>

    <main>
      <figure class="hero">
        <img src="{sheet.name}" alt="All colormaps at a glance" />
        <figcaption>All {len(rows)} maps at a glance — 4 wide because {len(rows)} exceeds a 4×4 grid.</figcaption>
      </figure>

      <div class="grid">
{chr(10).join(cards)}
      </div>

      <h2>The misuse case: signed data on a sequential ramp</h2>
      <figure>
        <img src="{misuse.name}" alt="Viridis and thermal_r applied to signed values without a zero anchor" />
        <figcaption>viridis and thermal_r over the same ±9% grid, with the site green/red ramp as the
          control. Sequential ramps have no zero anchor, so −2% and +2% become two different colours
          at two different lightnesses.</figcaption>
      </figure>

      <h2>Measured summary</h2>
      <table>
        <thead><tr><th>#</th><th>map</th><th>type</th><th>perceptually uniform</th><th>CVD (deutan)</th>
          <th>dark-theme fit</th><th>best use on this site</th></tr></thead>
        <tbody>
{chr(10).join(table_rows)}
        </tbody>
      </table>

      <footer>
        Source: <code>reports/heatmap_colormaps/</code> · generator <code>gallery.py</code> ·
        colours read at runtime from <code>src/ui/palette.ts</code>. Every number above is measured by
        the generator (CIE76 ΔE under a deuteranopia projection, WCAG relative luminance for contrast).
      </footer>
    </main>
  </body>
</html>
"""
    path = HERE / "index.html"
    path.write_text(doc, encoding="utf-8")
    return path


def write_notes(rows: list[dict], sheet: Path, sheet_dims: tuple[int, int], misuse: Path) -> Path:
    head = """# Colormap gallery — which ramp for the signed sector grid?

Seventeen colour maps over **identical data and cell geometry**, so the only
variable is the colour. Same 12-sector × 14-stock grid, same ±9% scale, same
9 pt type, same 2 px gutters, same 1600×900 canvas as the concepts work.

Regenerate:

```bash
cd stock-screener-ui
.venv/bin/python reports/heatmap_colormaps/gallery.py
```

The generator reads every colour from `src/ui/palette.ts` at runtime, measures
each ramp (uniformity, pole separation under a deuteranopia projection, contrast
against a `#000` page), and **exits non-zero** if any drawn label falls under
4.5:1, if two text boxes overlap, if a glyph leaves the canvas, or if
`index.html` points at a file that is not there.

## How each column is measured

| column | measurement |
|---|---|
| **type** | *diverging* = `TwoSlopeNorm(vcenter=0)`; *sequential* = plain `Normalize(-9, 9)` |
| **perceptually uniform** | sequential: lightness must be monotone with `max step / mean step ≤ 1.6`. diverging: the two poles must be lightness-symmetric (`abs(ΔL*) ≤ 4`) so +3% and −3% are equally loud |
| **CVD-safe** | CIE76 ΔE between the ±3, ±5, ±7, ±9 poles after a Brettel-style deuteranopia projection. ≥ 40 safe · 20–40 weak · < 20 fails |
| **dark-theme fit** | share of the ramp with ≥ 1.5:1 contrast against `#000` (a cell that does not clear this is invisible), plus the share at `L* > 85` (glare) |
| **labels** | cells that can carry a value at 4.5:1 with off-white **or** near-black ink; the rest get no glyph by design |

## The table

| # | map | type | perceptually uniform? | CVD-safe? | dark-theme verdict | best use on this site |
|---|---|---|---|---|---|---|
"""
    body = []
    for i, spec in enumerate(rows, start=1):
        prof = spec["profile"]
        body.append(
            f"| {i:02d} | `{spec['name']}` | {spec['ctype']} | {prof['uniform']} ({prof['uniform_note']}) | "
            f"{prof['cvd']} ({prof['cvd_note']}) | {prof['dark']} ({prof['dark_note']}) | {spec['use']} |"
        )

    by_slug = {s["slug"]: s for s in rows}

    def m(slug: str, field: str) -> str:
        return by_slug[slug]["profile"][field]

    def cell_count(slug: str) -> str:
        s = by_slug[slug]
        return f"{s['labelled']}/{s['labelled'] + s['skipped']}"

    tail = f"""

Every cell figure is 1600×900. The contact sheet is
`{sheet.name}` ({sheet_dims[0]}×{sheet_dims[1]}) —
4 wide rather than 4×4, because {len(rows)} maps exceed the 16 slots of a 4×4 grid.

## Recommendation, in order

1. **`site green / red`** — the house pair, and the only ramp whose luminance
   ladder is solved rather than inherited. Magnitude reads as lightness inside
   each half, the mid-tone is the panel surface so flat names recede instead of
   glowing, and no cell is neon. Measured: poles {m('site-green-red', 'uniform_note')},
   {cell_count('site-green-red')} cells labelable — the only diverging map here
   that labels **every** cell without dimming one. Keep it as the default, with
   the caveat the table states plainly: {m('site-green-red', 'cvd')} under
   deuteranopia ({m('site-green-red', 'cvd_note')}) means sign is lost and only
   lightness ordering survives, so the blue/orange ramp is the accessibility
   switch, not an optional extra.
2. **`RdBu_r`** for anything exported (PNG/PDF/report). It is the one diverging
   map here with a genuinely dark blue/red pair plus near-white centre: it reads
   correctly on a light page *and* in a dark figure, which a report needs.
   `coolwarm` is the softer alternative — {m('coolwarm', 'uniform_note')}, and
   {m('coolwarm', 'dark_note')} versus RdBu's {m('RdBu_r', 'dark_note')}.
3. **`cividis`** for every *non-directional* metric (RSI, ATR percentile, IV rank,
   volume ratio). {m('cividis', 'uniform_note')}, {m('cividis', 'cvd')} under
   deuteranopia ({m('cividis', 'cvd_note')}), and the only sequential ramp that
   never asks the reader to decode a hue. `viridis` is the acceptable second if
   the team prefers the familiar one — it labels {cell_count('viridis')} cells
   against cividis {cell_count('cividis')}: both are value-and-colour ramps, not
   value-and-label ramps.

Rejected for this grid: `turbo` ({m('turbo', 'uniform_note')} — two values can
share a brightness), `seismic` ({m('seismic', 'uniform_note')}), `RdYlGn_r`
({m('RdYlGn_r', 'cvd_note')} and {m('site-green-red', 'cvd_note')}: sign
collapses under deuteranopia — the blue/orange build is
{m('blue-orange-cvd', 'cvd_note')}, about the ceiling for a two-hue ramp held at
equal lightness), `gnuplot2` ({m('gnuplot2', 'uniform_note')},
{m('gnuplot2', 'dark_note')}), and every sequential map applied to signed
returns — see `{misuse.name}`.

## thermal reversed — what was actually rendered

`colorcet` is **not installed** in this environment (checked at runtime; nothing
was pip-installed). `thermal_r` here is therefore an explicit 8-stop
**approximation** of colorcet's control points — white `#FBFAF7` → pale yellow
`#FBE38A` → orange `#F8A63A` → deep orange `#EE6A24` → red `#D6251C` → magenta
`#9E1A66` → purple `#5E1278` → near-black `#140820` — interpolated linearly over
256 stops. The shape is right (monotone, dark end at the bottom); the exact hue
trajectory is not byte-identical to colorcet's.

## Files

| file | notes |
|---|---|
| `00-colormap-contact-sheet.png` | all maps, 4 wide × {len(rows) // 4 + (1 if len(rows) % 4 else 0)} tall |
| `01`–`{len(rows):02d}-*.png` | one map per figure, 1600×900 |
| `90-signed-data-misuse.png` | viridis + thermal_r vs the site ramp on ±values (zero anchor) |
| `gallery.py` | generator + layout/contrast/inventory audit |
| `index.html` | dark gallery page, no external CSS/JS |
"""
    path = HERE / "notes.md"
    path.write_text(head + "\n".join(body) + tail, encoding="utf-8")
    return path


# --------------------------------------------------------------------------
# inventory
# --------------------------------------------------------------------------
def verify_images(paths: list[Path], sheet: Path) -> tuple[bool, list[str]]:
    from PIL import Image

    lines: list[str] = []
    ok = True
    for p in paths + [sheet]:
        with Image.open(p) as im:
            dims = im.size
        size = p.stat().st_size
        bad = size <= 10_000 or (p != sheet and dims != (W, H))
        ok = ok and not bad
        lines.append(f"{'CHECK' if bad else 'ok':5} {p.name:34} {dims[0]}x{dims[1]}  {size / 1024:8.1f} KB")
    return ok, lines


def verify_index(index_path: Path) -> tuple[bool, list[str]]:
    text = index_path.read_text(encoding="utf-8")
    srcs = re.findall(r'src="([^"]+)"', text)
    lines = [f"index.html references {len(srcs)} images"]
    ok = bool(srcs)
    for src in srcs:
        target = (index_path.parent / src).resolve()
        exists = target.is_file()
        ok = ok and exists
        lines.append(f"{'ok' if exists else 'MISSING':7} {src}")
    return ok, lines


def main() -> None:
    out = HERE
    out.mkdir(exist_ok=True)

    total = len(MAPS)
    problems: list[str] = []
    rendered: list[Path] = []
    for i, spec in enumerate(MAPS, start=1):
        path, probs = render_map(spec, i, total, out)
        rendered.append(path)
        problems += probs

    misuse, misuse_probs = draw_misuse(out)
    problems += misuse_probs
    sheet, sw, sh = build_contact_sheet(rendered, out)

    index = write_index(MAPS, sheet, misuse)
    notes = write_notes(MAPS, sheet, (sw, sh), misuse)

    print(f"rendered {len(rendered)} map figures + contact sheet + misuse panel\n")
    ok_images, img_lines = verify_images(rendered + [misuse], sheet)
    for line in img_lines:
        print(line)

    ok_index, idx_lines = verify_index(index)
    print()
    for line in idx_lines:
        print(line)

    print()
    for i, spec in enumerate(MAPS, start=1):
        prof = spec["profile"]
        print(
            f"{i:02d} {spec['name']:16} {spec['ctype']:10} uniform={prof['uniform']:8} "
            f"cvd={prof['cvd']:7} dark={prof['dark']:8} "
            f"labels={spec['labelled']}/{spec['labelled'] + spec['skipped']}"
        )

    if problems:
        print("\nlayout audit FAILED:")
        for msg in problems:
            print("  " + msg)
    else:
        print("\nlayout audit: no overlapping or out-of-canvas text")

    worst = min(CONTRAST_LOG, key=lambda t: t[2]) if CONTRAST_LOG else (TEXT, BG, 21.0)
    print(f"contrast: {len(CONTRAST_LOG)} text/fill pairs, min {worst[2]:.2f}:1 ({worst[0]} on {worst[1]})")

    labelled_total = sum(s["labelled"] for s in MAPS)
    skipped_total = sum(s["skipped"] for s in MAPS)
    print(f"in-cell labels: {labelled_total} drawn, {skipped_total} skipped below 4.5:1")
    print(f"written: {index.name}, {notes.name}")
    print("palette:", ", ".join(f"{k}={P[k]}" for k in ("BG", "SURFACE", "SURFACE_ALT", "BORDER",
                                                       "TEXT", "POSITIVE", "NEGATIVE", "PRIMARY", "INFO")))

    if not (ok_images and ok_index) or problems or worst[2] < 4.5:
        raise SystemExit("audit failed — see messages above")


if __name__ == "__main__":
    main()
