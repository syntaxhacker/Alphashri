#!/usr/bin/env python3
"""Figure: does stop/target management help a long or a short premium position?

Reads out/manage.csv only. Dark theme matching the rest of the report.
"""
from __future__ import annotations

from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402

ROOT = Path(__file__).resolve().parent
FIG = ROOT / "figures"
BG, TX, GRID = "#0b0f14", "#e2e8f0", "#1e293b"
POS, NEG, PRI, WARN = "#16a34a", "#dc2626", "#2563eb", "#f59e0b"
REG = ["2020-2021", "2022-2023", "2024-2025"]


def main() -> None:
    T = pd.read_csv(ROOT / "out" / "manage.csv")
    agg = (T.groupby(["structure", "mgmt"])
             .agg(mean=("pnl", "mean"), worst=("pnl", "min"), n=("pnl", "size"))
             .reset_index())
    order = ["none"]
    labels = []
    for _, r in agg.iterrows():
        if r["mgmt"] != "none":
            labels.append(f"{r['structure']}\n{r['mgmt']}")
        else:
            labels.append(f"{r['structure']}\nnone")
    fig, ax = plt.subplots(1, 2, figsize=(14, 6))
    for a in ax:
        a.set_facecolor(BG)
        for s in ("top", "right"):
            a.spines[s].set_visible(False)
        for s in ("left", "bottom"):
            a.spines[s].set_color(GRID)
        a.tick_params(colors=TX, labelsize=8)
        a.grid(axis="y", color=GRID, alpha=.5, linewidth=.6)

    x = np.arange(len(agg))
    col = [POS if m > 0 else NEG for m in agg["mean"]]
    ax[0].bar(x, agg["mean"], color=col, width=.68)
    ax[0].axhline(0, color=TX, lw=1)
    ax[0].set_title("mean P&L by structure and management (pts/cycle)",
                    color=TX, fontsize=12, fontweight="bold")
    ax[0].set_ylabel("premium points per contract", color=TX, fontsize=9)
    ax[0].set_xticks(x)
    ax[0].set_xticklabels(labels, color=TX, fontsize=6.5, rotation=90)

    ax[1].bar(x, agg["worst"], color=WARN, width=.68)
    ax[1].set_title("worst single cycle (tail)", color=TX, fontsize=12,
                    fontweight="bold")
    ax[1].set_ylabel("premium points per contract", color=TX, fontsize=9)
    ax[1].set_xticks(x)
    ax[1].set_xticklabels(labels, color=TX, fontsize=6.5, rotation=90)

    fig.suptitle("Does managing the position help? Stop/target on real daily option "
                 "highs & lows, eod 2020-2025", color=TX, fontsize=12.5,
                 fontweight="bold")
    fig.patch.set_facecolor(BG)
    fig.tight_layout(rect=[0, 0, 1, 0.96])
    FIG.mkdir(exist_ok=True)
    p = FIG / "f11_management.png"
    fig.savefig(p, dpi=150, facecolor=BG)
    print(f"wrote {p} ({p.stat().st_size:,} bytes)")
    print(agg.to_string(index=False))


if __name__ == "__main__":
    main()
