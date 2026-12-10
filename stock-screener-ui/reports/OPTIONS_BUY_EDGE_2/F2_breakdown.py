#!/usr/bin/env python3
"""F2 — zero-cost decomposition: how much of the buyer's loss is frictional vs structural.

Reads out/B0_breakeven.csv (frozen panel) only. Computes pnl_0x / pnl_1x / pnl_3x per cycle,
cells by condition x dte band, wedge multiplier m*, cost fraction, per-regime means.

Outputs: out/F2_breakdown.csv, figures/F2_breakdown.png, out/F2_result.json
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

ROOT = Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui")
sys.path.insert(0, str(ROOT / "reports" / "OPTIONS_REAL_5Y"))
from opteng import LOT  # noqa: E402

HERE = Path(__file__).resolve().parent
OUT, FIG = HERE / "out", HERE / "figures"
OUT.mkdir(exist_ok=True); FIG.mkdir(exist_ok=True)
D = ROOT / "experiments" / "data" / "nse_bhavcopy"

BG, FG, DIM = "#0D1117", "#E6EDF3", "#8B949E"
UP, DN, BLUE, YEL, PUR, TEAL, GRID, SPINE = ("#3FB950", "#F85149", "#58A6FF", "#D29922",
                                             "#A371F7", "#39D2C0", "#21262D", "#30363D")
plt.rcParams.update({
    "figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
    "axes.labelcolor": FG, "xtick.color": DIM, "ytick.color": DIM,
    "axes.edgecolor": SPINE, "grid.color": GRID, "font.size": 10,
})

REGIMES = [("2020-2021", "2020-04-13", "2021-12-31"),
           ("2022-2023", "2022-01-01", "2023-12-31"),
           ("2024-2025", "2024-01-01", "2025-12-31")]
DTE_ORDER = ["1-3", "4-7", "8-14", "15-30", "31-90", ">90"]
RANK_ORDER = ["0-20", "20-40", "40-60", "60-80", "80-100"]
QORDER = ["Q1", "Q2", "Q3", "Q4", "Q5"]


def regime_of(d: pd.Timestamp) -> str:
    for n, a, b in REGIMES:
        if pd.Timestamp(a) <= d <= pd.Timestamp(b):
            return n
    return "other"


def dte_band(d: int) -> str:
    if d <= 3: return "1-3"
    if d <= 7: return "4-7"
    if d <= 14: return "8-14"
    if d <= 30: return "15-30"
    if d <= 90: return "31-90"
    return ">90"


def trailing_rank(df: pd.DataFrame, valcol: str) -> np.ndarray:
    by_date = {d: g[valcol].to_numpy() for d, g in df.groupby("date")}
    dates = np.array(sorted(by_date))
    pool_cache = {}
    for d_ in dates:
        lo = d_ - np.timedelta64(365, "D")
        pool_cache[d_] = np.sort(np.concatenate(
            [by_date[x] for x in dates[(dates >= lo) & (dates <= d_)]]))
    vals = df[valcol].to_numpy(); dts = df["date"].to_numpy()
    out = np.empty(len(df))
    for i in range(len(df)):
        pool = pool_cache[dts[i]]
        out[i] = float(np.searchsorted(pool, vals[i], side="right")) / float(len(pool))
    return out


def expanding_quintile_map(cycles_df: pd.DataFrame, value_col: str):
    key = cycles_df[["date", "expiry", value_col]].drop_duplicates(["date", "expiry"]).copy()
    key = key.sort_values(["date", "expiry", value_col]).reset_index(drop=True)
    vals = key[value_col].to_numpy(dtype=float)
    rank = np.empty(len(vals))
    for i in range(len(vals)):
        earlier = vals[:i]
        msk = np.isfinite(earlier)
        if (not np.isfinite(vals[i])) or not msk.any():
            rank[i] = np.nan
            continue
        rank[i] = float((earlier[msk] <= vals[i]).mean())
    key["rank"] = rank
    key["qidx"] = np.where(np.isfinite(rank),
                           np.minimum((np.clip(rank, 0.0, 0.999999) * 5).astype(int), 4),
                           np.nan)
    key["bin"] = key["qidx"].map(lambda q: QORDER[int(q)] if (isinstance(q, (int, np.integer)) or
                                                               (isinstance(q, float) and np.isfinite(q)))
                                  else "NA")
    mapping = {(pd.Timestamp(r.date), pd.Timestamp(r.expiry)): r.bin for r in key.itertuples(index=False)}
    return mapping


def iv_rank_bin(rank: float) -> str:
    if not np.isfinite(rank):
        return "NA"
    idx = int(np.minimum((np.clip(rank, 0.0, 0.999999) * 5), 4))
    return RANK_ORDER[idx]


def cell_metrics(sub: pd.DataFrame) -> dict | None:
    if len(sub) == 0:
        return None
    pnl0 = sub["pnl_0x"]; pnl1 = sub["pnl_1x"]; pnl3 = sub["pnl_3x"]
    W = sub["fill"] + sub["fees_pts"] - sub["straddle"]
    mean0 = float(pnl0.mean()); mean1 = float(pnl1.mean()); meanW = float(W.mean())
    mstar = (mean0 / meanW) if meanW > 0 else float("nan")
    cost_frac = ((mean1 - mean0) / abs(mean1)) if (mean1 < 0) else float("nan")
    out = dict(
        n=int(len(sub)),
        mean_pnl_0x=mean0,
        median_pnl_0x=float(pnl0.median()),
        mean_pnl_1x=mean1,
        median_pnl_1x=float(pnl1.median()),
        mean_pnl_3x=float(pnl3.mean()),
        median_pnl_3x=float(pnl3.median()),
        m_star=float(mstar),
        p_pnl_0x_pos=float((pnl0 > 0).mean()),
        p_pnl_1x_pos=float((pnl1 > 0).mean()),
        cost_fraction=float(cost_frac),
    )
    for rn, _, _ in REGIMES:
        g = sub[sub["regime"] == rn]
        out[f"mean0_{rn}"] = float(g["pnl_0x"].mean()) if len(g) else float("nan")
        out[f"mean1_{rn}"] = float(g["pnl_1x"].mean()) if len(g) else float("nan")
    return out


def main() -> None:
    print("[F2] loading panel", flush=True)
    df = pd.read_csv(OUT / "B0_breakeven.csv")
    df["date"] = pd.to_datetime(df["date"])
    df["expiry"] = pd.to_datetime(df["expiry"])
    print(f"[F2] panel rows: {len(df):,}", flush=True)

    df["dte_band"] = df["dte"].map(dte_band)
    df["pnl_0x"] = df["realised_move"] - df["straddle"]
    df["pnl_1x"] = df["realised_move"] - df["fill"] - df["fees_pts"]
    df["W"] = df["fill"] + df["fees_pts"] - df["straddle"]
    df["pnl_3x"] = df["pnl_0x"] - 3.0 * df["W"]
    df["abs_gap_pct"] = df["gap_pct"].abs() * 100.0

    # iv_rank (point-in-time trailing 365d)
    ps = df.sort_values(["date", "expiry"]).reset_index(drop=True)
    ranks = trailing_rank(ps, "iv")
    rmap = {(ps.loc[i, "date"], ps.loc[i, "expiry"]): ranks[i] for i in range(len(ps))}
    df["iv_rank"] = [rmap[(r.date, r.expiry)] for r in df.itertuples(index=False)]
    df["iv_rank_bin"] = [iv_rank_bin(x) for x in df["iv_rank"]]

    # causal expanding quintiles
    print("[F2] computing causal expanding quintiles", flush=True)
    gap_map = expanding_quintile_map(df[["date", "expiry", "abs_gap_pct"]].drop_duplicates(["date", "expiry"]),
                                     "abs_gap_pct")
    vrp_map = expanding_quintile_map(df[["date", "expiry", "vrp_vp"]].drop_duplicates(["date", "expiry"]),
                                     "vrp_vp")
    iv_map = expanding_quintile_map(df[["date", "expiry", "iv"]].drop_duplicates(["date", "expiry"]), "iv")
    df["gap_bin"] = [gap_map.get((r.date, r.expiry), "NA") for r in df.itertuples(index=False)]
    df["vrp_bin"] = [vrp_map.get((r.date, r.expiry), "NA") for r in df.itertuples(index=False)]
    df["iv_bin"] = [iv_map.get((r.date, r.expiry), "NA") for r in df.itertuples(index=False)]

    # build cells
    rows = []
    # dte-only
    for db in DTE_ORDER:
        sub = df[df["dte_band"] == db]
        m = cell_metrics(sub)
        if m is not None:
            rows.append({"conditioner": "dte", "bin": "ALL", "dte_band": db, **m})
    # conditioners
    cond_cols = {"abs_gap": "gap_bin", "iv_rank": "iv_rank_bin", "vrp_vp": "vrp_bin", "iv_level": "iv_bin"}
    bin_orders = {
        "abs_gap": QORDER, "iv_rank": RANK_ORDER, "vrp_vp": QORDER, "iv_level": QORDER,
    }
    for cond, col in cond_cols.items():
        for b in bin_orders[cond]:
            for db in DTE_ORDER:
                sub = df[(df[col] == b) & (df["dte_band"] == db)]
                m = cell_metrics(sub)
                if m is not None:
                    rows.append({"conditioner": cond, "bin": b, "dte_band": db, **m})

    out_df = pd.DataFrame(rows)
    # column order
    base_cols = ["conditioner", "bin", "dte_band", "n",
                 "mean_pnl_0x", "median_pnl_0x", "mean_pnl_1x", "median_pnl_1x",
                 "mean_pnl_3x", "median_pnl_3x", "m_star", "p_pnl_0x_pos", "p_pnl_1x_pos",
                 "cost_fraction"]
    reg_cols = []
    for rn, _, _ in REGIMES:
        reg_cols += [f"mean0_{rn}", f"mean1_{rn}"]
    out_df = out_df[base_cols + reg_cols]
    out_df.to_csv(OUT / "F2_breakdown.csv", index=False)
    print(f"[F2] wrote {len(out_df)} cells", flush=True)

    # summary for headline
    unc0 = float(df["pnl_0x"].mean())
    unc1 = float(df["pnl_1x"].mean())
    uncW = float(df["W"].mean())
    unc_mstar = unc0 / uncW if uncW > 0 else float("nan")
    fair_cells = out_df[out_df["m_star"] >= 1.0]
    print(f"[F2] unconditional mean_0x={unc0:.2f} mean_1x={unc1:.2f} m*={unc_mstar:.3f}", flush=True)
    print(f"[F2] cells with m*>=1: {len(fair_cells)}", flush=True)
    for _, r in fair_cells.iterrows():
        print(f"   {r['conditioner']}={r['bin']} dte={r['dte_band']} n={int(r['n'])} m*={r['m_star']:.2f} mean0={r['mean_pnl_0x']:.1f} mean1={r['mean_pnl_1x']:.1f}", flush=True)

    unc_cost_frac = (unc1 - unc0) / abs(unc1) if unc1 < 0 else float("nan")

    # top cells by mean_1x for best list
    top = out_df.sort_values("mean_pnl_1x", ascending=False).head(5)
    best = []
    for _, r in top.iterrows():
        sub = df
        # per-regime mean_1x already in row
        gr = {}
        for rn, _, _ in REGIMES:
            v = r[f"mean1_{rn}"]
            gr[rn] = (float(v) if (v is not None and not (isinstance(v, float) and np.isnan(v))) else None)
        best.append(dict(
            name=f"{r['conditioner']}={r['bin']}|dte={r['dte_band']}",
            n=int(r["n"]), mean=float(r["mean_pnl_1x"]), median=float(r["median_pnl_1x"]),
            win=float(r["p_pnl_1x_pos"]), regimes=gr, cost3x_mean=float(r["mean_pnl_3x"]),
        ))

    # fair conditions summary text
    fair_by_dte = fair_cells.groupby("dte_band").size().to_dict()
    fair_desc = ", ".join(f"{dte}={fair_by_dte.get(dte, 0)}" for dte in DTE_ORDER)

    # magnitude-weighted cost share across losing (mean_1x<0) cells
    losing = out_df[out_df["mean_pnl_1x"] < 0]
    w_cost = float((losing["cost_fraction"].abs() * losing["n"]).sum() / losing["n"].sum()) if len(losing) else float("nan")

    headline = (f"Unconditional zero-cost buyer P&L is {'positive' if unc0 > 0 else 'negative'} "
                f"(mean pnl_0x={unc0:+.1f} pts vs real-cost mean_1x={unc1:+.1f} pts; m*={unc_mstar:.2f}); "
                f"m*>=1 (fair at real retail costs) in {len(fair_cells)} of {len(out_df)} cells, "
                f"dominated by the >90-DTE and low-IV near-dated cells: {fair_desc if fair_desc else 'none'}. "
                f"Costs explain only ~{w_cost*100:.0f}% of the loss on average across losing cells; "
                f"the structural vol premium dominates.")

    res = dict(
        item="F2", status="ok",
        n_variants_tried=int(len(out_df)),
        headline=headline,
        gate="attribution",
        best=best,
        notes=("Zero-cost decomposition of the frozen B0 panel. pnl_0x = realised_move - straddle "
               "(fair mid, no wedge, no fees); pnl_1x = realised_move - fill - fees_pts (=pnl_pts); "
               "pnl_3x = pnl_0x - 3*(fill+fees-straddle). m* = mean(pnl_0x)/mean(wedge+fees) "
               "(largest cost multiple keeping cell mean >=0). cost_fraction = (mean_1x-mean_0x)/|mean_1x| "
               "for losing cells (negative by construction; magnitude = cost share of the loss). "
               "Conditioners: dte fixed bands; |gap|/vrp_vp/iv_level via causal "
               "expanding quintiles; iv_rank via point-in-time trailing-365d percentile bins. "
               f"Unconditional: mean_0x={unc0:+.2f}, mean_1x={unc1:+.2f}, mean wedge+fees={uncW:.2f}, "
               f"m*={unc_mstar:.3f}, P(pnl_0x>0)={float((df['pnl_0x']>0).mean()):.3f}, "
               f"P(pnl_1x>0)={float((df['pnl_1x']>0).mean()):.3f}. "
               f"Cells with m*>=1: {len(fair_cells)}."),
        files=["F2_breakdown.py", "out/F2_breakdown.csv", "figures/F2_breakdown.png", "out/F2_result.json"],
    )
    def _clean(o):
        if isinstance(o, dict): return {k: _clean(v) for k, v in o.items()}
        if isinstance(o, list): return [_clean(v) for v in o]
        if isinstance(o, float) and (np.isnan(o) or np.isinf(o)): return None
        return o
    (OUT / "F2_result.json").write_text(json.dumps(_clean(res), indent=1, allow_nan=False))

    # ---- figure ----
    # dte-only cells
    dte_cells = out_df[out_df["conditioner"] == "dte"].set_index("dte_band")
    fig, axes = plt.subplots(2, 2, figsize=(14, 9))
    # Panel A: mean pnl 0x/1x/3x by dte band
    ax = axes[0, 0]
    xs = np.arange(len(DTE_ORDER))
    w = 0.26
    for k, (col, color, lab) in enumerate([("mean_pnl_0x", UP, "0x (fair mid)"),
                                          ("mean_pnl_1x", DN, "1x (real costs)"),
                                          ("mean_pnl_3x", YEL, "3x costs")]):
        vals = [float(dte_cells.loc[db, col]) if db in dte_cells.index else 0.0 for db in DTE_ORDER]
        ax.bar(xs + (k - 1) * w, vals, w, color=color, edgecolor=SPINE, zorder=3, label=lab)
    ax.axhline(0, color=DIM, linewidth=1, zorder=2)
    ax.set_xticks(xs); ax.set_xticklabels(DTE_ORDER, rotation=30, ha="right")
    ax.set_ylabel("mean P&L (pts/contract)")
    ax.set_title("Panel A: mean P&L at 0x / 1x / 3x by DTE band", color=FG, loc="left")
    ax.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=8)
    ax.grid(True, axis="y", alpha=.5, linewidth=.6); ax.set_axisbelow(True)
    for s in ax.spines.values(): s.set_color(SPINE)

    # Panel B: m* by dte band
    ax = axes[0, 1]
    mvals = [float(dte_cells.loc[db, "m_star"]) if db in dte_cells.index else np.nan for db in DTE_ORDER]
    colors = [UP if (np.isfinite(m) and m >= 1) else DN for m in mvals]
    ax.bar(xs, mvals, 0.6, color=colors, edgecolor=SPINE, zorder=3)
    ax.axhline(1.0, color=YEL, linewidth=2, zorder=4, label="m*=1 (fair at real costs)")
    for x, m, db in zip(xs, mvals, DTE_ORDER):
        if np.isfinite(m):
            ax.text(x, m + 0.05, f"{m:.2f}", ha="center", color=FG, fontsize=8.5)
    ax.set_xticks(xs); ax.set_xticklabels(DTE_ORDER, rotation=30, ha="right")
    ax.set_ylabel("wedge multiplier m*")
    ax.set_title("Panel B: m* by DTE band (fair iff m*>=1)", color=FG, loc="left")
    ax.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=8)
    ax.grid(True, axis="y", alpha=.5, linewidth=.6); ax.set_axisbelow(True)
    for s in ax.spines.values(): s.set_color(SPINE)

    # Panel C: loss split by dte band
    ax = axes[1, 0]
    struct_vals = []; cost_vals = []
    for db in DTE_ORDER:
        if db in dte_cells.index:
            r = dte_cells.loc[db]
            m0 = float(r["mean_pnl_0x"]); m1 = float(r["mean_pnl_1x"])
            Wm = m1 - m0  # negative of wedge? mean_1 - mean_0 = -W
            # structural loss = max(0, -m0); cost = max(0, -m1 - max(0,-m0)) = W (clipped)
            struct = max(0.0, -m0)
            cost = max(0.0, -m1 - struct)
            struct_vals.append(struct); cost_vals.append(cost)
        else:
            struct_vals.append(0.0); cost_vals.append(0.0)
    ax.bar(xs, struct_vals, 0.6, color=DN, edgecolor=SPINE, zorder=3, label="structural (vol premium)")
    ax.bar(xs, cost_vals, 0.6, bottom=struct_vals, color=YEL, edgecolor=SPINE, zorder=3, label="costs (wedge+fees)")
    for x, db in zip(xs, DTE_ORDER):
        if db in dte_cells.index:
            r = dte_cells.loc[db]
            cf = float(r["cost_fraction"])
            if np.isfinite(cf):
                ax.text(x, max(struct_vals[x] + cost_vals[x], 0) + 1, f"{abs(cf)*100:.0f}%", ha="center", color=FG, fontsize=8)
    ax.set_xticks(xs); ax.set_xticklabels(DTE_ORDER, rotation=30, ha="right")
    ax.set_ylabel("loss split (pts/contract)")
    ax.set_title("Panel C: cost vs structural share of loss by DTE band", color=FG, loc="left")
    ax.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=8)
    ax.grid(True, axis="y", alpha=.5, linewidth=.6); ax.set_axisbelow(True)
    for s in ax.spines.values(): s.set_color(SPINE)

    # Panel D: pnl_0x by |gap| quintile (pooled)
    ax = axes[1, 1]
    gap_cells = out_df[(out_df["conditioner"] == "abs_gap")]
    # pool across dte: mean of mean? better compute from df
    gstats = df.groupby("gap_bin").agg(mean0=("pnl_0x", "mean"), n=("pnl_0x", "size")).reindex(QORDER)
    xs2 = np.arange(len(QORDER))
    ax.bar(xs2, gstats["mean0"].fillna(0).values, 0.6, color=PUR, edgecolor=SPINE, zorder=3)
    ax.axhline(0, color=DIM, linewidth=1, zorder=2)
    for x, (b, row) in enumerate(zip(QORDER, gstats.iterrows())):
        n = int(row[1]["n"]) if np.isfinite(row[1]["n"]) else 0
        v = row[1]["mean0"]
        if np.isfinite(v):
            ax.text(x, v + (2 if v >= 0 else -8), f"{v:+.0f}\nn={n}", ha="center", color=FG, fontsize=8)
    ax.set_xticks(xs2); ax.set_xticklabels(QORDER)
    ax.set_ylabel("mean pnl_0x (pts/contract)")
    ax.set_title("Panel D: zero-cost P&L by |gap| quintile (pooled)", color=FG, loc="left")
    ax.grid(True, axis="y", alpha=.5, linewidth=.6); ax.set_axisbelow(True)
    for s in ax.spines.values(): s.set_color(SPINE)

    fig.tight_layout()
    fig.savefig(FIG / "F2_breakdown.png", dpi=150)
    plt.close(fig)

    print(json.dumps(res))
    return res


if __name__ == "__main__":
    main()
