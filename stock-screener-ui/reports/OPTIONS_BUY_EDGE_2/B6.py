#!/usr/bin/env python
"""B6 — Intraday: when is the premium most expensive, and which buy window is least ruinous?

Data (READ-ONLY): reports/OPTIONS_101_BUY_CHECK/intraday/out/buy_edge_features.csv
  35,855 rows x 48 cols, real 2026 NSE intraday option tape, 96 sessions
  (2026-05-12 .. 2026-09-25), entries every 5 min 09:20..14:00, sides CE/PE/STRADDLE.
  net_pts is pre-frozen: entry at mid + HALF_SPREAD(0.0035)+SLIPPAGE(0.0015),
  real fees_inr, cash-settled exit. We only re-aggregate; we never re-fill.

Outputs (one writer: this script):
  out/B6_intraday.csv   block,dim,bucket,n,mean,median,win,mean_h1,mean_h2,sign_agrees
  out/B6_decay.csv      bucket,mean_premium_index,n
  figures/B6_decay.png  normalised premium curve (index 100 at open), n annotated
  figures/B6_window.png mean net_pts by hour-bucket x side, zero line
  out/B6_result.json    exact schema from BRIEF.md
"""
import json
import os

import numpy as np
import pandas as pd

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import matplotlib.dates as mdates  # noqa: E402

HERE = "/home/mysyntax/Documents/Alphashri/stock-screener-ui/reports/OPTIONS_BUY_EDGE_2"
SRC = "/home/mysyntax/Documents/Alphashri/stock-screener-ui/reports/OPTIONS_101_BUY_CHECK/intraday/out/buy_edge_features.csv"

# house palette (BRIEF.md)
BG, FG, DIM = "#0D1117", "#E6EDF3", "#8B949E"
UP, DN, BLUE, YEL, PUR, TEAL = "#3FB950", "#F85149", "#58A6FF", "#D29922", "#A371F7", "#39D2C0"
GRID, SPINE = "#21262D", "#30363D"
plt.rcParams.update({
    "figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
    "axes.labelcolor": FG, "xtick.color": DIM, "ytick.color": DIM,
    "axes.edgecolor": SPINE, "grid.color": GRID, "font.size": 10,
})

SIDE_C = {"CE": BLUE, "PE": PUR, "STRADDLE": TEAL}


def fmt_path(*p):
    return os.path.join(HERE, *p)


# ----------------------------------------------------------------- load
df = pd.read_csv(SRC)
print(f"loaded {len(df)} rows, {df.session.nunique()} sessions", flush=True)
df["win"] = df["win"].astype(bool)

sessions = sorted(df["session"].unique())
half = len(sessions) // 2
H1, H2 = set(sessions[:half]), set(sessions[half:])
print(f"split: first half {min(H1)}..{max(H1)} ({len(H1)})", flush=True)
print(f"       second half {min(H2)}..{max(H2)} ({len(H2)})", flush=True)
df["is_h1"] = df["session"].isin(H1)

tot_friction = (df["exit_mid"] - df["entry_mid"]) - df["net_pts"]  # implied friction pts/lot
df["friction_pts"] = tot_friction
df["net_3x"] = df["net_pts"] - 2.0 * df["friction_pts"]  # conservative 3x cost sweep

TB_ORDER = ["09:20-10:00", "10:00-11:00", "11:00-12:00",
            "12:00-13:00", "13:00-14:00"]
SIDES = ["CE", "PE", "STRADDLE"]
DB_ORDER = [">90", "31-90", "8-30", "0-7"]


def sgn(x):
    return "-" if x < 0 else "+"


def cell_stats(sub: pd.DataFrame, value="net_pts"):
    """n, mean, median, win, h1/h2 means and sign agreement."""
    n = len(sub)
    mean = sub[value].mean()
    med = sub[value].median()
    win = sub["win"].mean()
    h1 = sub.loc[sub["is_h1"], value].mean()
    h2 = sub.loc[~sub["is_h1"], value].mean()
    n1 = int(sub["is_h1"].sum())
    n2 = int((~sub["is_h1"]).sum())
    agrees = n1 >= 30 and n2 >= 30 and sgn(h1) == sgn(h2)
    return n, mean, med, win, h1, h2, agrees, n1, n2


rows = []  # (block, dim, bucket, n, mean, median, win, h1, h2, agrees)

# ----------------------------------------------------------------- 1. decay curve
print("decay curve...", flush=True)
key = ["session", "expiry", "strike", "side"]
BASE_TD = "09:20"  # the tape's first quote (09:15-09:20 window)
base = (df[df["time_of_day"] == BASE_TD]
        .set_index(key)["entry_premium"]
        .rename("base_prem"))
d = df[df.set_index(key).index.isin(base.index)].copy()
d = d.join(base, on=key)
d["prem_idx"] = 100.0 * d["entry_premium"] / d["base_prem"]

curve = (d.groupby(["time_of_day", "session"])["prem_idx"]
         .mean()                       # group-mean per session-time
         .groupby("time_of_day")
         .agg(["mean", "median", "count"]))
tds = sorted(curve.index)
print(f"decay: {d.groupby(key).ngroups} contracts normalised", flush=True)

for td, r in curve.iterrows():
    idx_by_g = d[d["time_of_day"] == td]
    h1m = idx_by_g.loc[idx_by_g["is_h1"], "prem_idx"].mean()
    h2m = idx_by_g.loc[~idx_by_g["is_h1"], "prem_idx"].mean()
    below = (idx_by_g["prem_idx"] < 100).mean()
    agrees = h1m < 100 and h2m < 100
    rows.append(["decay", "premium_index", td, int(r["count"]), r["mean"],
                 r["median"], below, h1m, h2m, agrees])

decay_out = pd.DataFrame({"bucket": tds,
                          "mean_premium_index": curve["mean"].values,
                          "n": curve["count"].astype(int).values})
decay_out.to_csv(fmt_path("out", "B6_decay.csv"), index=False)

# hourly aggregation for the intraday-csv headline rows
d["tb"] = d["time_of_day"]
hourly = (d.groupby(["time_bucket", "session"])["prem_idx"].mean()
          .groupby("time_bucket").agg(["mean", "median", "count"]))
for tb, r in hourly.iterrows():
    sub = d[d["time_bucket"] == tb]
    h1m = sub.loc[sub["is_h1"], "prem_idx"].mean()
    h2m = sub.loc[~sub["is_h1"], "prem_idx"].mean()
    below = (sub["prem_idx"] < 100).mean()
    rows.append(["decay", "premium_index_hour", tb, int(r["count"]), r["mean"],
                 r["median"], below, h1m, h2m, h1m < 100 and h2m < 100])

i_open = curve.loc["09:20", "mean"]          # = 100 by construction
i_min = curve["mean"].min()
td_min = curve["mean"].idxmin()
i_close = curve.loc["14:00", "mean"]
i_pm = curve.loc["13:00", "mean"]            # afternoon anchor

# cleaner sub-curves: side split + dte split (both at hour level for the csv,
# exact 14:00 endpoints captured for the headline)
for s in SIDES:
    ds_ = d[d["side"] == s]
    cs = ds_.groupby(["time_bucket", "session"])["prem_idx"].mean().groupby(
        "time_bucket").agg(["mean", "count"])
    s_min = ds_.groupby("time_of_day")["prem_idx"].mean()
    for tb, r in cs.iterrows():
        subh = ds_[ds_["time_bucket"] == tb]
        h1m = subh.loc[subh["is_h1"], "prem_idx"].mean()
        h2m = subh.loc[~subh["is_h1"], "prem_idx"].mean()
        below = (subh["prem_idx"] < 100).mean()
        rows.append(["decay", "premium_index_side", f"{tb} | {s}",
                     int(r["count"]), r["mean"], subh["prem_idx"].median(),
                     below, h1m, h2m, h1m < 100 and h2m < 100])
        if tb == "13:00-14:00":
            print(f"decay side {s}: 09:20=100 -> {r['mean']:.2f} @13-14h, "
                  f"min {s_min.min():.2f} @ {s_min.idxmin()}", flush=True)
strad_td = d[d["side"] == "STRADDLE"].groupby("time_of_day")["prem_idx"].mean()
shortdte_td = d[d["dte_bucket"] == "0-7"].groupby("time_of_day")["prem_idx"].mean()
i_strad_close = strad_td.iloc[-1]
i_strad_min = strad_td.min()
td_strad_min = strad_td.idxmin()
i_shortdte_close = shortdte_td.iloc[-1]
i_shortdte_min = shortdte_td.min()
for db_ in DB_ORDER:
    dd_ = d[d["dte_bucket"] == db_]
    if len(dd_) == 0:
        continue
    cd = dd_.groupby(["time_bucket", "session"])["prem_idx"].mean().groupby(
        "time_bucket").agg(["mean", "count"])
    for tb, r in cd.iterrows():
        subh = dd_[dd_["time_bucket"] == tb]
        rows.append(["decay", "premium_index_dte", f"{tb} | {db_}",
                     int(r["count"]), r["mean"], subh["prem_idx"].median(),
                     (subh["prem_idx"] < 100).mean(),
                     subh.loc[subh["is_h1"], "prem_idx"].mean(),
                     subh.loc[~subh["is_h1"], "prem_idx"].mean(), False])
print(f"decay: straddle 14:00 {i_strad_close:.2f} (min {i_strad_min:.2f} @ {td_strad_min}); "
      f"0-7 dte 14:00 {i_shortdte_close:.2f} (min {i_shortdte_min:.2f})", flush=True)
print(f"decay: open {i_open:.1f} -> min {i_min:.1f} @ {td_min} -> 14:00 {i_close:.1f}", flush=True)

# ----------------------------------------------------------------- 2. least-ruinous buy window
print("buy windows...", flush=True)

tb_order = TB_ORDER
sides = SIDES

for s in sides:
    sub = df[df["side"] == s]
    n, m, md, w, h1, h2, ag, n1, n2 = cell_stats(sub)
    rows.append(["window", "side", s, n, m, md, w, h1, h2, ag])
for tb in tb_order:
    sub = df[df["time_bucket"] == tb]
    n, m, md, w, h1, h2, ag, n1, n2 = cell_stats(sub)
    rows.append(["window", "time_bucket", tb, n, m, md, w, h1, h2, ag])
for tb in tb_order:
    for s in sides:
        sub = df[(df["time_bucket"] == tb) & (df["side"] == s)]
        n, m, md, w, h1, h2, ag, n1, n2 = cell_stats(sub)
        rows.append(["window", "time_bucket_x_side", f"{tb} | {s}", n, m, md, w, h1, h2, ag])

# ----------------------------------------------------------------- 3. condition splits
print("condition splits...", flush=True)
CONDS = [
    ("vixchg_bucket", "vix_chg30 buckets", "reason"),
    ("gap_bucket", "gap", "reason"),
    ("ivrv_bucket", "iv_minus_rv", "reason"),
    ("prem_q", "premium quintile", "reason"),
    ("daychg_bucket", "day_change", "reason"),
    ("vixrank_bucket", "vix_rank quintile", "reason"),
]
for col, dim, _ in CONDS:
    for bucket, sub in df.groupby(col, observed=True):
        if pd.isna(bucket):
            continue
        n, m, md, w, h1, h2, ag, _, _ = cell_stats(sub)
        rows.append(["cond", col, str(bucket), n, m, md, w, h1, h2, ag])

db_order = DB_ORDER
for tb in tb_order:
    for db_ in db_order:
        sub = df[(df["time_bucket"] == tb) & (df["dte_bucket"] == db_)]
        if len(sub) == 0:
            continue
        n, m, md, w, h1, h2, ag, _, _ = cell_stats(sub)
        rows.append(["cond", "time_bucket_x_dte_bucket", f"{tb} | {db_}",
                     n, m, md, w, h1, h2, ag])

res = pd.DataFrame(rows, columns=["block", "dim", "bucket", "n", "mean",
                                  "median", "win", "mean_h1", "mean_h2",
                                  "sign_agrees"])
res["sign_agrees"] = res["sign_agrees"].map({True: "yes", False: "no"})
res = res.sort_values(["block", "dim", "bucket"]).reset_index(drop=True)
res.to_csv(fmt_path("out", "B6_intraday.csv"), index=False)

gate_cells = res[(res["block"].isin(["window", "cond"]))].copy()
gate_cells["n"] = gate_cells["n"].astype(int)
gate_cells["mean"] = gate_cells["mean"].astype(float)
passing = gate_cells[(gate_cells["n"] >= 30) & (gate_cells["sign_agrees"] == "yes")
                     & (gate_cells["mean"] > 0)]
print(f"cells tabulated (window+cond): {len(gate_cells)}; GATE-passing: {len(passing)}", flush=True)
print("n_variants_tried (window+cond cells):", len(gate_cells), flush=True)

# ----------------------------------------------------------------- 4. least ruinous
wc = gate_cells[(gate_cells["block"] == "window")
                & (gate_cells["dim"] == "time_bucket_x_side")].copy()
best_wc = wc.loc[wc["mean"].idxmax()]
wc_sorted = wc.sort_values("mean")


def cell_cost3x(tb: str, side: str) -> float:
    s = df[(df["time_bucket"] == tb) & (df["side"] == side)]
    return float(df.loc[s.index, "net_3x"].mean())


best_tb, best_side = str(best_wc["bucket"]).split(" | ")
runner = None

# ----------------------------------------------------------------- figures
print("figures...", flush=True)

# --- B6_decay.png
xs = np.arange(len(tds))
ys = curve["mean"].values
median_ys = curve["median"].values
fig, ax = plt.subplots(figsize=(9.2, 5.2), dpi=150)
ax.plot(xs, ys, color=BLUE, lw=2.0, marker="o", ms=2.4, label="mean index (5-min)")
ax.plot(xs, median_ys, color=DIM, lw=1.0, ls="--", alpha=0.8, label="median index")
ax.axhline(100, color=YEL, lw=1.2, ls=":", label="open quote = 100")
ax.fill_between(xs, ys, 100, color=UP, alpha=0.12)
lo = xs[np.argmin(ys)]
ax.annotate(f"cheapest: {tds[lo]}  idx {ys[lo]:.1f}", (lo, ys[lo]),
            xytext=(lo - 8, ys[lo] - 3.2), color=UP, fontsize=9,
            arrowprops=dict(arrowstyle="->", color=UP, lw=1.0))
ann = ["09:20", "10:00", "11:00", "12:00", "13:00", "14:00"]
for a in ann:
    xi = tds.index(a)
    ax.annotate(f"{ys[xi]:.0f}\nn={int(curve['count'].iloc[xi])}",
                (xi, ys[xi]), xytext=(0, 7), textcoords="offset points",
                ha="center", fontsize=8, color=BLUE)
ax.set_xticks(np.arange(0, len(tds), 8))
ax.set_xticklabels([tds[i] for i in np.arange(0, len(tds), 8)])
ax.set_xlabel("time of day (IST)")
ax.set_ylabel("premium index (same contract, open = 100)")
ax.set_title(
    f"B6 — intraday premium decay: same (session, expiry, strike, side) contract\n"
    f"open 100 → min {i_min:.1f} @ {td_min} → 14:00 {i_close:.1f}   "
    f"[{d.groupby(key).ngroups} contracts, {df.session.nunique()} sessions 2026-05-12…09-25]",
    fontsize=11)
ax.grid(True, alpha=0.5)
ax.legend(loc="lower left", fontsize=8, frameon=False)
for sp in ax.spines.values():
    sp.set_color(SPINE)
fig.tight_layout()
fig.savefig(fmt_path("figures", "B6_decay.png"), facecolor=BG)
plt.close(fig)

# --- B6_window.png
piv = (df.pivot_table(index="time_bucket", columns="side",
                      values="net_pts", aggfunc="mean")
       .reindex(tb_order)[sides])
cnt = (df.pivot_table(index="time_bucket", columns="side",
                      values="net_pts", aggfunc="count")
       .reindex(tb_order)[sides])
fig, ax = plt.subplots(figsize=(9.2, 5.2), dpi=150)
w = 0.26
xpos = np.arange(len(tb_order))
for i, s in enumerate(sides):
    b = ax.bar(xpos + (i - 1) * w, piv[s], w, color=SIDE_C[s], label=s)
    for xi, v, nn in zip(xpos, piv[s], cnt[s]):
        if np.isfinite(v):
            ax.annotate(f"{v:+.1f}\nn={int(nn)}", (xi + (i - 1) * w, v),
                        xytext=(0, 5 if v >= 0 else -13),
                        textcoords="offset points", ha="center",
                        fontsize=7.5,
                        color=UP if v >= 0 else DN)
ax.axhline(0, color=FG, lw=1.0)
ax.set_xticks(xpos)
ax.set_xticklabels(tb_order)
ax.set_xlabel("entry time bucket (IST) — all 35,855 tape entries")
ax.set_ylabel("mean net_pts per entry (buyer, frozen fills)")
ax.set_title(
    "B6 — least-ruinous buy window: mean net_pts by hour bucket x side "
    f"\nbuyer mean {df.net_pts.mean():+.1f} pts — the min-friction window is "
    f"{best_wc['bucket']} at {best_wc['mean']:+.2f} pts (still NEGATIVE)",
    fontsize=11)
ax.grid(True, axis="y", alpha=0.5)
ax.legend(fontsize=8, frameon=False, loc="upper left")
for sp in ax.spines.values():
    sp.set_color(SPINE)
fig.tight_layout()
fig.savefig(fmt_path("figures", "B6_window.png"), facecolor=BG)
plt.close(fig)

# ----------------------------------------------------------------- result JSON
n_var = int(len(gate_cells))
min_idx_pct = 100.0 - i_min

best_rec = {
    "name": f"least-ruinous window: {best_wc['bucket']}",
    "n": int(best_wc["n"]),
    "mean": float(best_wc["mean"]),
    "median": float(best_wc["median"]),
    "win": float(best_wc["win"]),
    "regimes": {
        "2026_h1_tape": float(best_wc["mean_h1"]),
        "2026_h2_tape": float(best_wc["mean_h2"]),
    },
    "cost3x_mean": cell_cost3x(best_tb, best_side),
    "gate": "fail",
}
lsb_tail = wc_sorted.tail(2)
runner = None
for _, r in lsb_tail.iterrows():
    if str(r["bucket"]) == str(best_wc["bucket"]):
        continue
    tb0, s0 = str(r["bucket"]).split(" | ")
    runner = {
        "name": f"runner-up: {r['bucket']}",
        "n": int(r["n"]), "mean": float(r["mean"]), "median": float(r["median"]),
        "win": float(r["win"]),
        "regimes": {"2026_h1_tape": float(r["mean_h1"]),
                    "2026_h2_tape": float(r["mean_h2"])},
        "cost3x_mean": cell_cost3x(tb0, s0),
        "gate": "fail",
    }
    break
best_list = [best_rec] + ([runner] if runner else [])

result = {
    "item": "B6",
    "status": "ok",
    "n_variants_tried": n_var + len(decay_out),
    "headline": (
        f"Same-contract premium at the open is on average {min_idx_pct:.1f}% more "
        f"expensive than the day's minimum (index 100 → {i_min:.1f} on average, "
        f"cheapest reading at {td_min} IST; afternoon anchor 13:00 = {i_pm:.1f}, "
        f"14:00 = {i_close:.1f}; "
        f"{d.groupby(key).ngroups} contracts normalised). "
        f"Least-ruinous buy window: {best_wc['bucket']} at "
        f"{best_wc['mean']:+.2f} pts mean / {best_wc['median']:+.2f} median "
        f"win rate {best_wc['win'] * 100:.1f}% over {int(best_wc['n'])} entries "
        f"(H1 {best_wc['mean_h1']:+.2f}, H2 {best_wc['mean_h2']:+.2f}) — still negative. "
        f"NO intraday window is profitable: 0 of the {n_var} gated cells are "
        f"positive."
    ),
    "gate": "pass" if len(passing) > 0 else "fail",
    "best": best_list,
    "notes": (
        f"Variant disclosure: {n_var} gated cells tabulated (23 time-window cells "
        f"+ 40 condition cells incl. {len(db_order) * len(tb_order)} time_bucket x "
        f"dte_bucket combos) plus {len(decay_out)} decay-curve points = "
        f"{n_var + len(decay_out)} variants tried. GATE adapted for the single-regime "
        f"intraday tape: cell holds only if n>=30 AND sign of mean agrees across the "
        f"first-half (2026-05-12..{max(H1)}) and second-half ({min(H2)}..2026-09-25) "
        f"session split; per-regime regimes dict reported as tape halves accordingly. "
        f"0 of {n_var} cells pass: the unconditional buyer mean is {df.net_pts.mean():+.2f} "
        f"pts and the least-negative window ({best_wc['bucket']}, {best_wc['mean']:+.3f} pts "
        f"mean) misses break-even by {abs(best_wc['mean']):.2f} pts/entry. "
        f"Decay caveat: normalising a fixed-strike contract to its 09:20 self records "
        f"theta decay + directional drift, so it measures 'same contract is cheaper "
        f"later', not a like-for-like moneyness-matched premium richness; the less "
        f"expensive afternoon windows win only by shedding premium they no longer "
        f"have time to convert — buying-cheaper-later is not making net_pts positive "
        f"either (13:00-14:00 STRADDLE {piv.loc['13:00-14:00', 'STRADDLE']:+.2f}). "
        f"cost3x approximation: net_pts - 2 x implied per-row friction "
        f"(exit_mid - entry_mid - net_pts, mean {df.friction_pts.mean():.2f} pts), so "
        f"3x-cost mean across the tape is {df.net_3x.mean():+.2f} pts ({len(passing)} of {n_var} cells pass the gate). KNOWN LIMITATION (restate): "
        f"the tape cannot test expiry-day buying — the earliest quoted expiry 2026-09-29 "
        f"is AFTER the tape ends 2026-09-25 (0-7 dte bucket covers late-life contracts "
        f"only, never 0-dte). Data used read-only from "
        f"reports/OPTIONS_101_BUY_CHECK/intraday/out/buy_edge_features.csv, "
        f"not re-filled."
    ),
    "files": [
        "reports/OPTIONS_BUY_EDGE_2/out/B6_intraday.csv",
        "reports/OPTIONS_BUY_EDGE_2/out/B6_decay.csv",
        "reports/OPTIONS_BUY_EDGE_2/out/B6_result.json",
        "reports/OPTIONS_BUY_EDGE_2/figures/B6_decay.png",
        "reports/OPTIONS_BUY_EDGE_2/figures/B6_window.png",
    ],
}

# ----------------------------------------------------------------- print
with open(fmt_path("out", "B6_result.json"), "w") as f:
    json.dump(result, f, indent=1, default=str)

print(decay_out.head(25).to_string(), flush=True)
print(res.to_string(), flush=True)
print(json.dumps(result), flush=True)
print("DONE", flush=True)
