"""Shared dark-theme matplotlib styling for the MNQ pattern-research analysis figures."""
from __future__ import annotations

import matplotlib as mpl
import matplotlib.pyplot as plt

# ---------------------------------------------------------------- palette
BG = "#0d1117"
PANEL = "#151b24"
GRID = "#2b3442"
TEXT = "#e6e9ef"
MUTED = "#9aa4b2"

GREEN = "#48bb78"
RED = "#f56565"
AMBER = "#ecc94b"
TEAL = "#4fd1c5"
BLUE = "#63b3ed"
PURPLE = "#b794f4"
ORANGE = "#ed8936"
PINK = "#f687b3"
GRAY = "#718096"

TF_COLORS = {"5m": TEAL, "15m": BLUE, "30m": PURPLE, "60m": ORANGE,
             "1h": ORANGE, "1D": PINK, "60m_ext": AMBER}


def apply_style() -> None:
    mpl.rcParams.update({
        "figure.facecolor": BG,
        "savefig.facecolor": BG,
        "axes.facecolor": PANEL,
        "text.color": TEXT,
        "axes.labelcolor": TEXT,
        "axes.titlecolor": TEXT,
        "xtick.color": MUTED,
        "ytick.color": TEXT,
        "axes.edgecolor": GRID,
        "axes.linewidth": 0.8,
        "grid.color": GRID,
        "grid.alpha": 0.55,
        "grid.linewidth": 0.7,
        "font.family": "DejaVu Sans",
        "font.size": 9.5,
        "axes.titlesize": 11,
        "axes.titleweight": "bold",
        "axes.titlepad": 9,
        "axes.labelsize": 9.5,
        "legend.frameon": False,
        "legend.fontsize": 8.5,
        "xtick.labelsize": 8.5,
        "ytick.labelsize": 8.5,
        "figure.dpi": 120,
    })


def style_ax(ax, grid_axis: str = "x") -> None:
    """Hide top/right spines and draw a subtle grid."""
    for side in ("top", "right"):
        ax.spines[side].set_visible(False)
    for side in ("left", "bottom"):
        ax.spines[side].set_color(GRID)
    ax.grid(True, axis=grid_axis, linestyle="-", linewidth=0.6, alpha=0.45, zorder=0)
    ax.set_axisbelow(True)
    ax.tick_params(length=3, width=0.8)


def zero_line(ax, axis: str = "x") -> None:
    if axis == "x":
        ax.axvline(0, color=TEXT, lw=0.9, alpha=0.55, zorder=1)
    else:
        ax.axhline(0, color=TEXT, lw=0.9, alpha=0.55, zorder=1)


def sign_color(value: float, pos=GREEN, neg=RED, neutral=GRAY) -> str:
    if value is None:
        return neutral
    if value > 0:
        return pos
    if value < 0:
        return neg
    return neutral


def pretty(name: str) -> str:
    """Human label for snake_case pattern ids."""
    return str(name).replace("_", " ").strip().title()


def footnote(fig, text: str, y: float = 0.005) -> None:
    fig.text(0.01, y, text, ha="left", va="bottom", color=MUTED, fontsize=7.6, wrap=True)
