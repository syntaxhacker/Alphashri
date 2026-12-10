"""Main-agent fix: the worker's G2 figure plotted an empty flat line (no bars).
Rebuilt here from out/G2_strikes.csv, adding the honest dte<=90 split so a reader
can see the >90-DTE artifact that the raw means are dominated by. Churn-proof:
renders purely from the CSV, never from the worker's plotting code.
"""
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT, FIG = HERE / "out", HERE / "figures"

BG, FG, DIM, SPINE = "#0D1117", "#E6EDF3", "#8B949E", "#30363D"
CE_C, PE_C = "#58A6FF", "#D29922"

d = pd.read_csv(OUT / "G2_strikes.csv")
u = d[d.condition == "unconditional"].copy()
offs = [0, 1, 2, 3]

panels = [("mean", "Mean P&L by strike offset\n(1x cost, all maturities)"),
          ("cost3x_mean", "Mean P&L @3x cost\n(1x cost + 3x wedge & fees)"),
          ("mean_dte_le90", "Mean P&L, dte <= 90 only\n(zero-cost; the honest scale)")]

fig, axes = plt.subplots(1, 3, figsize=(19.5, 6.2))
fig.patch.set_facecolor(BG)
x = np.arange(len(offs)); w = 0.38
for ax, (col, title) in zip(axes, panels):
    ax.set_facecolor(BG)
    for i, (side, c) in enumerate((("CE", CE_C), ("PE", PE_C))):
        s = u[u.structure == side].set_index("offset")
        vals = [float(s.loc[o, col]) if o in s.index else np.nan for o in offs]
        bars = ax.bar(x + (i - 0.5) * w, vals, w, label=side, color=c, edgecolor=BG, linewidth=0.6)
        for b, v in zip(bars, vals):
            if not np.isnan(v):
                ax.annotate(f"{v:+.0f}", (b.get_x() + b.get_width() / 2, v),
                            ha="center", va="bottom" if v >= 0 else "top",
                            fontsize=10, color=FG, xytext=(0, 3 if v >= 0 else -3),
                            textcoords="offset points")
    ax.axhline(0, color=SPINE, lw=1)
    ax.set_title(title, color=FG, fontsize=13)
    ax.set_xticks(x); ax.set_xticklabels([f"{o}\n({'ATM' if o == 0 else f'{o} OTM'})" for o in offs], color=DIM)
    ax.set_xlabel("strike offset (steps of 50 pts)", color=DIM)
    ax.tick_params(colors=DIM)
    for sp in ax.spines.values():
        sp.set_color(SPINE)
    ax.grid(axis="y", color=SPINE, alpha=0.35, lw=0.6)
    ax.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, loc="best")

fig.suptitle("G2 — strike selection: buying ATM vs OTM (NIFTY options, unconditional)",
             color=FG, fontsize=15, y=0.99)
fig.tight_layout(rect=(0, 0, 1, 0.96))
fig.savefig(FIG / "G2_strikes.png", dpi=100, facecolor=BG)
print("wrote", FIG / "G2_strikes.png")
