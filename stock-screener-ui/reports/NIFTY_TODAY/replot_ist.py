"""Replot NIFTY_TODAY positioning charts with naive-IST x-axis (UTC bugfix)."""
import json
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.dates as mdates
import pandas as pd

OUT = Path(__file__).resolve().parent
FIG = OUT / "figures"
BG, FG, GRID, UP, DN = "#0D1117", "#E6EDF3", "#30363D", "#3FB950", "#F85149"
plt.rcParams.update({"figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
                     "axes.labelcolor": FG, "xtick.color": FG, "ytick.color": FG,
                     "axes.edgecolor": GRID, "grid.color": GRID, "font.size": 9})

d = json.load(open(OUT / "positioning_stats.json"))
tr = d["trajectories"]
t = pd.to_datetime(tr["t"]).tz_convert("Asia/Kolkata").tz_localize(None)
fmt = mdates.DateFormatter("%H:%M")


def save(fig, name):
    fig.autofmt_xdate(rotation=30)
    fig.savefig(FIG / f"{name}.png", dpi=110, bbox_inches="tight")
    plt.close(fig)


fig, ax = plt.subplots(figsize=(9, 3.4))
ax.plot(t, tr["pcr_oi"], color="#58A6FF", label=f"PCR-OI ({tr['pcr_oi'][0]:.2f}→{tr['pcr_oi'][-1]:.2f})")
ax.plot(t, tr["pcr_vol"], color="#E3B341", label=f"PCR-Vol ({tr['pcr_vol'][0]:.2f}→{tr['pcr_vol'][-1]:.2f})")
ax.xaxis.set_major_formatter(fmt)
ax.set_title("NIFTY expiry — PCR-OI vs PCR-Vol (tape, IST)")
ax.legend(fontsize=8)
ax.grid(True, alpha=0.3)
save(fig, "pcr_trajectories")

fig, ax = plt.subplots(figsize=(9, 3.4))
ax.plot(t, tr["net_doi"], color=UP)
ax.axhline(0, color=FG, lw=1)
ax.xaxis.set_major_formatter(fmt)
ax.set_title("Cumulative net ΔOI flow vs 12:04 baseline (put−call, contracts)")
ax.grid(True, alpha=0.3)
save(fig, "net_doi_flow")

fig, ax = plt.subplots(figsize=(9, 3.4))
ax.plot(t, tr["spot"], color=FG, lw=1.2, label="spot")
ax.plot(t, tr["max_pain"], color="#58A6FF", label="max pain")
ax.plot(t, tr["flip"], color="#E3B341", label="flip")
ax.xaxis.set_major_formatter(fmt)
ax.set_title("Spot vs max-pain vs flip (IST)")
ax.legend(fontsize=8)
ax.grid(True, alpha=0.3)
save(fig, "pain_flip_spot")

s = d["summary"]
wc = s["wall_changes_all_strikes_seen"]
labels = [f"{w['side'][0].upper()}{int(w['strike'])}" for w in wc]
vals = [w["doi"] / 1e6 for w in wc]
fig, ax = plt.subplots(figsize=(9, 3.6))
ax.barh(labels, vals, color=[UP if v > 0 else DN for v in vals])
ax.axvline(0, color=FG, lw=1)
ax.set_xlabel("OI change since first sighting (M contracts)")
ax.set_title("Wall-strike OI change over tape window")
save(fig, "wall_oi_change")
print("replot ok")
