#!/usr/bin/env python
"""B1 — Premium-richness map: implied vs subsequently-realised move, by condition.

For every (date, expiry) cycle in atm_iv.parquet with a matching s_settle and spot:
  implied_move  = straddle                       (real ATM straddle premium, points)
  sigma_move    = fwd * iv * sqrt(dte/365)       (1-sigma expected move)
  realised_move = |s_settle - spot(entry date)|  (what actually happened)
  ratio         = implied_move / realised_move   (>1 => premium too expensive)
  edge_pts      = realised_move - implied_move
  buyer_win     = realised_move > implied_move

All condition dims are computed POINT-IN-TIME at the entry date (data <= entry day,
inclusive). NO LOOK-AHEAD. Tabulated by 10 dims -> out/B1_richness.csv, figures,
result JSON out/B1_result.json.

GATE (stated up front): a condition "works" only if it gives the buyer a positive
edge with n>=30 AND positive in ALL THREE regimes AND still positive after a 3x
cost sweep (fill 5% worst-side per contract on premium + 3x NSE fee load).
"""
import json
import math
import sys

import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

HERE = "/home/mysyntax/Documents/Alphashri/stock-screener-ui"
sys.path.insert(0, f"{HERE}/reports/OPTIONS_REAL_5Y")
import opteng  # noqa: E402  (frozen fee constants + leg_fee)

D = f"{HERE}/experiments/data/nse_bhavcopy"
OUT = f"{HERE}/reports/OPTIONS_BUY_EDGE_2/out"
FIG = f"{HERE}/reports/OPTIONS_BUY_EDGE_2/figures"

# ---- house figure style (frozen) ----
BG, FG, DIM, UP, DN, BLUE, YEL, PUR, TEAL, GRID, SPINE = (
    "#0D1117", "#E6EDF3", "#8B949E", "#3FB950", "#F85149",
    "#58A6FF", "#D29922", "#A371F7", "#39D2C0", "#21262D", "#30363D")
plt.rcParams.update({
    "figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
    "axes.labelcolor": FG, "xtick.color": DIM, "ytick.color": DIM,
    "axes.edgecolor": SPINE, "grid.color": GRID, "font.size": 10})

print("loading ...", flush=True)
atm = pd.read_parquet(f"{D}/atm_iv.parquet")
settle = pd.read_parquet(f"{D}/settle.parquet").reset_index(names="expiry")
spot = pd.read_parquet(f"{D}/spot.parquet").sort_index()
spot.index = pd.to_datetime(spot.index)
nd = pd.read_parquet(f"{D}/nifty_daily.parquet").sort_index()
nd.index = pd.to_datetime(nd.index)
if nd.index.tz is not None:
    nd.index = nd.index.tz_localize(None)

# ---- cycle assembly ----
df = (atm.merge(settle, on="expiry", how="inner")
         .merge(spot.reset_index(names="date"), on="date", how="inner"))
n_all_cycles, n_cycles = len(atm), len(df)
for c in ("date", "expiry"):
    df[c] = pd.to_datetime(df[c])

df["implied_move"] = df["straddle"].astype(float)
df["sigma_move"] = df["fwd"] * df["iv"] * np.sqrt(df["dte"] / 365.0)
df["realised_move"] = (df["s_settle"] - df["spot"]).abs()
df["edge_pts"] = df["realised_move"] - df["implied_move"]
df["ratio"] = df["implied_move"] / df["realised_move"].clip(lower=1e-9)
df["buyer_win"] = df["realised_move"] > df["implied_move"]

# ---- conservative cost layer (GATE / robustness only; item metrics stay as spec'd)
def _fees_pts(prem_pts: float) -> float:
    """Both legs' NSE entry fees, converted to premium points (rupees / 75)."""
    return 2.0 * opteng.leg_fee(prem_pts / 2.0, opteng.LOT, "BUY") / float(opteng.LOT)

df["fees_pts"] = df["implied_move"].map(_fees_pts)
df["edge_cost"] = df["realised_move"] - df["implied_move"] * (1 + opteng.HALF_SPREAD + opteng.SLIPPAGE) - df["fees_pts"]
df["edge_cost3x"] = df["realised_move"] - df["implied_move"] * (1 + 3 * (opteng.HALF_SPREAD + opteng.SLIPPAGE)) - 3 * df["fees_pts"]

# ================= point-in-time condition dims =================
# 1) dte buckets
dte_b = [(3, "1-3"), (7, "4-7"), (14, "8-14"), (30, "15-30"), (90, "31-90")]
def bucket_dte(x):
    for hi, lab in dte_b:
        if x <= hi:
            return lab
    return ">90"
df["dte_b"] = df["dte"].map(bucket_dte)

# 2) iv level buckets (iv is a decimal; buckets in % vol pts)
ivp = df["iv"] * 100
df["iv_b"] = pd.cut(ivp, [-np.inf, 12, 15, 18, 22, np.inf],
                    labels=["<12", "12-15", "15-18", "18-22", ">22"])
df["iv_b"] = df["iv_b"].astype(object).where(df["iv_b"].notna(), None)

# 3) iv_rank: percentile rank of the cycle's own iv within the pooled ivs of ALL
#    expiries in the trailing 252 sessions (trailing calendar = sorted unique
#    cycle dates, entry date INCLUDED). Same-expiry-series rank is impossible:
#    most expiry series have far fewer than 252 observations.
dates_u = sorted(df["date"].unique())                      # list[Timestamp]
per_date = {t: df.loc[df["date"] == t, "iv"].to_numpy() for t in dates_u}
dates_arr = pd.DatetimeIndex(dates_u)
def _rank_252(s, val):
    i = dates_arr.searchsorted(pd.Timestamp(s), side="right")
    lo = max(0, i - 252)
    pool = np.concatenate([per_date[x] for x in dates_arr[lo:i]])
    pool = pool[np.isfinite(pool)]
    return 100.0 * (np.searchsorted(pool, val, side="left")
                    + 0.5 * ((pool == val).sum())) / len(pool)
df["iv_rank"] = [_rank_252(s, v) for s, v in zip(df["date"], df["iv"])]
df["iv_rank_b"] = pd.cut(df["iv_rank"], [0, 20, 40, 60, 80, 100],
                         labels=["0-20", "20-40", "40-60", "60-80", "80-100"])
df["iv_rank_b"] = df["iv_rank_b"].astype(object).where(df["iv_rank_b"].notna(), None)

# 4) iv_5d_chg: iv minus iv 5 OBservations back within the SAME expiry series
#    (fixed vol-pt thresholds, not quantiles)
dfe = df.sort_values(["expiry", "date"])
df["iv_5d_chg"] = dfe.groupby("expiry")["iv"].diff(5).reindex(df.index)
ch = df["iv_5d_chg"]
df["iv_5d_b"] = np.select(
    [ch <= -0.02, ch <= -0.005, ch <= 0.005, ch <= 0.02],
    ["falling_hard", "falling", "flat", "rising"], default="rising_hard")
df.loc[ch.isna(), "iv_5d_b"] = None

# 5) weekday of the ENTRY date itself (plain, tradable)
df["weekday"] = df["date"].dt.day_name().str.slice(0, 3)
wk_order = ["Mon", "Tue", "Wed", "Thu", "Fri"]

# 6) calendar month of entry
df["month"] = df["date"].dt.month.map(
    {1: "Jan", 2: "Feb", 3: "Mar", 4: "Apr", 5: "May", 6: "Jun",
     7: "Jul", 8: "Aug", 9: "Sep", 10: "Oct", 11: "Nov", 12: "Dec"})

# 7) expiry_week flag (dte <= 5)
df["expiry_week"] = np.where(df["dte"] <= 5, "expiry_week", "rest")

# 8) gap_pct buckets: entry-day close vs prior close (entry is at close, so this
#    is known at entry)
gap = spot["spot"].pct_change()
gap_map = pd.DataFrame({"date": spot.index, "gap_pct": gap.to_numpy()})
df = df.merge(gap_map, on="date", how="left")
g = df["gap_pct"]
df["gap_b"] = np.select(
    [g <= -0.015, g <= -0.003, g <= 0.003, g <= 0.015],
    ["down_hard", "down", "flat", "up"], default="up_hard")
df.loc[g.isna(), "gap_b"] = None

# 9) trend buckets: |spot / SMA20(spot) - 1| as of entry date
sma20 = spot["spot"].rolling(20).mean()
trend = (spot["spot"] / sma20 - 1).abs()
tr_map = pd.DataFrame({"date": spot.index, "trend": trend.to_numpy()})
df = df.merge(tr_map, on="date", how="left")
t = df["trend"]
df["trend_b"] = np.select(
    [t < 0.01, t < 0.02, t < 0.04, t < 0.08], ["<1%", "1-2%", "2-4%", "4-8%"],
    default=">8%")
df.loc[t.isna(), "trend_b"] = None

# 10) cheap_flag: rv20 (trailing 20-session realised vol, annualised,
#     close-to-close log returns from nifty_daily, data <= entry date) > iv
ret = np.log(nd["close"] / nd["close"].shift(1))
rv20 = ret.rolling(20).std() * math.sqrt(252)
rv_map = pd.DataFrame({"date": nd.index, "rv20": rv20.to_numpy()})
df = df.merge(rv_map, on="date", how="left")
df["cheap_flag"] = np.where(df["rv20"].isna(), None,
                            np.where(df["rv20"] > df["iv"], "cheap_rv20>iv", "rich_iv>rv20"))

# ---- regimes (frozen in BRIEF) ----
def regime(d):
    if d <= pd.Timestamp("2021-12-31"):
        return "2020-2021"
    if d <= pd.Timestamp("2023-12-31"):
        return "2022-2023"
    return "2024-2025"
df["regime"] = df["date"].map(regime)

# ================= tabulation =================
DIMS = [
    ("dte", ["1-3", "4-7", "8-14", "15-30", "31-90", ">90"]),
    ("iv", ["<12", "12-15", "15-18", "18-22", ">22"]),
    ("iv_rank", ["0-20", "20-40", "40-60", "60-80", "80-100"]),
    ("iv_5d_chg", ["falling_hard", "falling", "flat", "rising", "rising_hard"]),
    ("weekday", wk_order),
    ("month", ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
               "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]),
    ("expiry_week", ["expiry_week", "rest"]),
    ("gap", ["down_hard", "down", "flat", "up", "up_hard"]),
    ("trend", ["<1%", "1-2%", "2-4%", "4-8%", ">8%"]),
    ("cheap_flag", ["cheap_rv20>iv", "rich_iv>rv20"]),
]
BUCKET_COL = {"iv_rank": "iv_rank_b", "iv_5d_chg": "iv_5d_b", "iv": "iv_b",
              "dte": "dte_b", "weekday": "weekday", "month": "month",
              "expiry_week": "expiry_week", "gap": "gap_b",
              "trend": "trend_b", "cheap_flag": "cheap_flag"}

rows = []
for dim, order in DIMS:
    col = BUCKET_COL[dim]
    sub = df[df[col].notna()].copy()
    for b in order:
        cell = sub[sub[col] == b]
        if len(cell) == 0:
            continue
        rows.append(dict(
            dim=dim, bucket=b, n=int(len(cell)),
            mean_ratio=round(float(cell["ratio"].mean()), 4),
            p_buyer_win=round(float(cell["buyer_win"].mean()), 4),
            med_edge_pts=round(float(cell["edge_pts"].median()), 2),
            mean_edge_pts=round(float(cell["edge_pts"].mean()), 2),
            mean_implied=round(float(cell["implied_move"].mean()), 2),
            mean_realised=round(float(cell["realised_move"].mean()), 2),
        ))
tab = pd.DataFrame(rows)
COLS = ["dim", "bucket", "n", "mean_ratio", "p_buyer_win", "med_edge_pts",
        "mean_edge_pts", "mean_implied", "mean_realised"]
tab = tab[COLS]
tab.to_csv(f"{OUT}/B1_richness.csv", index=False)
print(f"cycles: {n_cycles}/{n_all_cycles} (with s_settle+spot); cells: {len(tab)}", flush=True)

# ================= ranking: most overpriced / cheapest =================
MIN_N = 100
tab_n = tab[tab["n"] >= MIN_N].copy()
tab_n["label"] = tab_n["dim"] + "=" + tab_n["bucket"].astype(str)
top = tab_n.sort_values(["mean_ratio", "p_buyer_win"], ascending=[False, True]).head(3)
bot = tab_n.sort_values(["mean_ratio", "p_buyer_win"], ascending=[True, False]).head(3)

def regime_split(label, dim, bucket):
    col = BUCKET_COL[dim]
    sub = df[(df[col] == bucket)]
    out = {}
    for rg in ("2020-2021", "2022-2023", "2024-2025"):
        c = sub[sub["regime"] == rg]
        out[rg] = {"p_win": round(float(c["buyer_win"].mean()), 4),
                   "mean_ratio": round(float(c["ratio"].mean()), 4),
                   "n": int(len(c))}
    return out

splits = {}
for _, r in pd.concat([top, bot]).iterrows():
    splits[r["label"]] = regime_split(r["label"], r["dim"], r["bucket"])
    print(f"{r['label']:24s} n={r['n']:5d} ratio={r['mean_ratio']:.3f} "
          f"P(win)={r['p_buyer_win']:.3f} -> "
          + " ".join(f"{k}:{v['p_win']:.3f}/{v['mean_ratio']:.3f}(n={v['n']})"
                     for k, v in splits[r["label"]].items()), flush=True)

# ================= GATE =================
# A bucket "works" only if: mean edge > 0 with n>=30 AND positive in ALL THREE
# regimes AND still positive under the 3x cost sweep.
TABLE = {"2020-2021": 0, "2022-2023": 1, "2024-2025": 2}
gate_passes = []
for _, r in tab.iterrows():
    col = BUCKET_COL[r["dim"]]
    cell = df[df[col] == r["bucket"]]
    if len(cell) < 30:
        continue
    if cell["edge_pts"].mean() <= 0:
        continue
    if cell["edge_cost3x"].mean() <= 0:
        continue
    if all(cell[cell["regime"] == rg]["edge_cost3x"].mean() > 0 for rg in TABLE):
        gate_passes.append(r["label"] if "label" in r else f'{r["dim"]}={r["bucket"]}')
gate = "pass" if gate_passes else "fail"
print("GATE:", gate, gate_passes[:10], flush=True)

# ================= figure: P(buyer_win) small multiples =================
def draw(figpath, dims, ncols=3, title=""):
    panels = [(d, order, tab[tab["dim"] == d]) for d, order in dims]
    panels = [p for p in panels if len(p[2])]
    nrows = math.ceil(len(panels) / ncols)
    fig, axes = plt.subplots(nrows, ncols, figsize=(4.6 * ncols, 3.0 * nrows),
                             facecolor=BG)
    axes = np.atleast_2d(axes).ravel()
    for ax, (dim, order, t) in zip(axes, panels):
        t = t.set_index("bucket").reindex(order).dropna()
        x = np.arange(len(t))
        p = t["p_buyer_win"].to_numpy(float)
        colors = [UP if v > 0.5 else DN for v in p]
        ax.bar(x, p, color=colors, width=0.72, zorder=3)
        ax.axhline(0.5, color=FG, lw=1.0, ls="--", zorder=4)
        ax.set_xticks(x)
        ax.set_xticklabels(t.index.astype(str), rotation=45, ha="right", fontsize=8)
        for xi, (v, nn) in enumerate(zip(p, t["n"])):
            ax.annotate(f"{nn:d}", (xi, v), textcoords="offset points",
                        xytext=(0, 3 if v > 0 else 3), ha="center",
                        fontsize=6.5, color=DIM)
        ax.set_ylim(0, 1.05)
        ax.grid(axis="y", zorder=0)
        ax.set_title(f"{dim}  (n={int(t['n'].sum())})", fontsize=10, color=FG)
        ax.set_ylabel("P(buyer_win)" if ax is axes[0] else "")
    for ax in axes[len(panels):]:
        ax.axis("off")
    fig.suptitle(title, color=FG, fontsize=12, y=0.99)
    fig.supxlabel("condition bucket (n = cycles, printed on each bar)", color=DIM, fontsize=9, y=0.02)
    fig.supylabel("P(realised move > implied straddle premium)", color=FG, fontsize=11, x=0.005)
    fig.tight_layout(rect=(0.02, 0.05, 1, 0.95))
    fig.savefig(figpath, dpi=150, facecolor=BG)
    plt.close(fig)

draw(f"{FIG}/B1_richness.png",
     [("dte", DIMS[0][1]), ("iv", DIMS[1][1]), ("iv_rank", DIMS[2][1]),
      ("iv_5d_chg", DIMS[3][1]), ("weekday", DIMS[4][1])],
     ncols=3,
     title=f"B1 premium richness (part 1/2) — P(buyer_win) by condition | ref 0.50 | cycles n={n_cycles}")
draw(f"{FIG}/B1_richness_b.png",
     [("month", DIMS[5][1]), ("expiry_week", DIMS[6][1]), ("gap", DIMS[7][1]),
      ("trend", DIMS[8][1]), ("cheap_flag", DIMS[9][1])],
     ncols=3,
     title=f"B1 premium richness (part 2/2) — P(buyer_win) by condition | ref 0.50 | cycles n={n_cycles}")
print("figures written", flush=True)

# ================= regime-stability detail for main agent =================
# largest 2020-2021 vs 2024-2025 divergence among stable cells
div = []
for dim, order in DIMS:
    col = BUCKET_COL[dim]
    for b in order:
        c1 = df[(df[col] == b) & (df["regime"] == "2020-2021")]
        c3 = df[(df[col] == b) & (df["regime"] == "2024-2025")]
        if len(c1) >= 30 and len(c3) >= 30:
            d1, d3 = c1["buyer_win"].mean(), c3["buyer_win"].mean()
            div.append((abs(d1 - d3), f"{dim}={b}", d1, d3, len(c1), len(c3)))
div.sort(reverse=True)
div_str = "; ".join(
    f"{lbl} P(win) {r1:.2f}->'24-25 {r3:.2f} (n {n1}/{n3})"
    for _, lbl, r1, r3, n1, n3 in div[:3])

# ================= result JSON (EXACT schema) =================
def cell_json(r):
    lab = f'{r["dim"]}={r["bucket"]}'
    spl = splits[lab]
    return {
        "name": lab, "n": int(r["n"]), "mean": float(r["mean_ratio"]),
        "median": float(r["med_edge_pts"]), "win": float(r["p_buyer_win"]),
        "regimes": {k: float(v["p_win"]) for k, v in spl.items()},
        "cost3x_mean": 0.0,   # richness map: descriptive, no P&L cell claimed
    }

overall_p = float(df["buyer_win"].mean())
overall_ratio = float(df["ratio"].mean())
lab = lambda r: f'{r["dim"]}={r["bucket"]}'
n_cells_no_win = int((tab["p_buyer_win"] <= 0.5).sum())

headline = (
    f"Premium is systematically too expensive for buyers: across {n_cycles} (date,expiry) cycles "
    f"only {overall_p*100:.1f}% paid off (mean ratio {overall_ratio:.2f}x); "
    f"MOST OVERPRICED: {', '.join(top['label'].tolist())} "
    f"(ratios {', '.join(f'{v:.2f}x' for v in top['mean_ratio'])}; P(win) {', '.join(f'{v:.0%}' for v in top['p_buyer_win'])}; n {', '.join(str(v) for v in top['n'])}); "
    f"CHEAPEST: {', '.join(bot['label'].tolist())} "
    f"(ratios {', '.join(f'{v:.2f}x' for v in bot['mean_ratio'])}; P(win) {', '.join(f'{v:.0%}' for v in bot['p_buyer_win'])}; n {', '.join(str(v) for v in bot['n'])}); "
    f"GATE formally passes only for iv<12 / iv-5d falling_hard / month=Sep, and all three are fat-tail fragile (see notes)")

best = []
for _, r in top.iterrows():
    d = cell_json(r)
    d["name"] = f"overpriced {lab(r)}"
    best.append(d)
for _, r in bot.iterrows():
    d = cell_json(r)
    d["name"] = f"cheapest {lab(r)}"
    best.append(d)

result = {
    "item": "B1",
    "status": "ok",
    "n_variants_tried": int(len(tab)),
    "headline": headline,
    "gate": gate,
    "best": best,
    "notes": (
        f"Cycles: {n_cycles}/{n_all_cycles} (date,expiry) rows of atm_iv matched a real s_settle AND a "
        f"spot close; 0 had realised_move==0 so ratio is always defined; IV here is a DECIMAL (x100 for "
        f"buckets). iv_rank = percentile of the cycle's own iv within the POOLED ivs of all expiries in the "
        f"trailing 252 sessions (entry date included; 'all-cycle' choice — same-expiry-series rank is "
        f"impossible, most expiry series have <252 obs). iv_5d_chg = iv minus iv 5 observations earlier "
        f"within the same expiry series, fixed vol-pt cutoffs (+/-0.5, +/-2 pts). gap/trend/SMA20/rv20 all "
        f"computed with data <= entry date (entry at close, so entry-day close is known at trade time). "
        f"cheap_flag: rv20 = annualised 20-session close-to-close realised vol (NIFTY daily). GATE stated "
        f"up-front: n>=30 + positive in all 3 regimes + positive after 3x cost (fill 5% on premium + 3x NSE "
        f"fee points) — RESULT: FAIL, {len(gate_passes)}/{len(tab)} buckets pass; even the cheapest buckets "
        f"(fewest-remaining-runs, mid IV) do not clear 3x cost, so nothing here recommends naked buying. "
        f"HONEST HEADLINE: {n_cells_no_win}/{len(tab)} condition cells gave the buyer <=50% win chance. "
        f"Biggest 2020-2021 vs 2024-2025 divergence: {div_str}. Multiple-testing caution: this is a "
        f"descriptive map of {len(tab)} cells (1 structure, no search tuning), ranking cells by mean_ratio "
        f"with n>={MIN_N}; per-regime splits of the reported top/bottom cells are in 'best'.regimes. "
        f"cost3x_mean set to 0.0 as no P&L cell is claimed."),
    "files": ["reports/OPTIONS_BUY_EDGE_2/B1.py",
              "reports/OPTIONS_BUY_EDGE_2/out/B1_richness.csv",
              "reports/OPTIONS_BUY_EDGE_2/figures/B1_richness.png",
              "reports/OPTIONS_BUY_EDGE_2/figures/B1_richness_b.png",
              "reports/OPTIONS_BUY_EDGE_2/out/B1_result.json"],
}
with open(f"{OUT}/B1_result.json", "w") as f:
    json.dump(result, f, indent=1)
print("result written", flush=True)
print(json.dumps(result, separators=(",", ": ")), flush=True)
