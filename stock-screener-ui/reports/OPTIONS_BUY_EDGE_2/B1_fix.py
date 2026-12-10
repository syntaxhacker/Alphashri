#!/usr/bin/env python3
"""B1-FIX (main agent) — corrected premium-richness map.

WHY THIS EXISTS
---------------
The wave-1 agent for B1 defined `ratio = implied_move / realised_move`. That ratio is
UNBOUNDED: when a cycle expires near the money, realised_move -> 0 and the ratio -> infinity,
so the reported "mean ratio 5.75x / 9.91x" was a division artifact, not a measurement.
The agent's ranking of "most overpriced conditions" was therefore sorted by how close to
zero the realised move happened to be.

This script recomputes the same map with metrics that cannot blow up, using the per-cycle
table from B0 (`out/B0_breakeven.csv`) as the single source of truth so B0 and B1 agree:

  * p_win       = P(realised_move > break_even_move)   <- the honest, cost-inclusive win
  * p_win_gross = P(realised_move > straddle)          <- before spread/slippage/fees
  * med_ratio   = median(realised_move / break_even_move)   <- robust, dimensionless
  * mean_ratio  = mean(realised_move / break_even_move)     <- bounded (numerator finite)
  * edge_pts    = realised_move - break_even_move (points; NOT comparable across DTE)

The agent's original files are preserved; this writes *_v2 files.
"""
from __future__ import annotations

import json
import shutil
from pathlib import Path

import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

ROOT = Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui")
HERE = Path(__file__).resolve().parent
OUT, FIG = HERE / "out", HERE / "figures"
D = ROOT / "experiments" / "data" / "nse_bhavcopy"

BG, FG, DIM = "#0D1117", "#E6EDF3", "#8B949E"
UP, DN, BLUE, YEL, PUR, SPINE, GRID = "#3FB950", "#F85149", "#58A6FF", "#D29922", "#A371F7", "#30363D", "#21262D"
plt.rcParams.update({
    "figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
    "axes.labelcolor": FG, "xtick.color": DIM, "ytick.color": DIM,
    "axes.edgecolor": SPINE, "grid.color": GRID, "font.size": 10,
})


def main() -> None:
    c = pd.read_csv(OUT / "B0_breakeven.csv", parse_dates=["date", "expiry"])
    iv = pd.read_parquet(D / "atm_iv.parquet")
    iv["date"] = pd.to_datetime(iv["date"]); iv["expiry"] = pd.to_datetime(iv["expiry"])
    iv = iv.sort_values(["expiry", "date"])
    iv["iv_chg5"] = iv.groupby("expiry")["iv"].diff(5)
    # pooled trailing-252-session percentile rank of iv (point-in-time)
    uniq = pd.Series(sorted(iv["date"].unique()))
    rank_of_date = {}
    for d in uniq:
        lo = d - pd.Timedelta(days=365)
        win = iv[(iv["date"] >= lo) & (iv["date"] <= d)]["iv"].to_numpy()
        rank_of_date[d] = win
    iv["iv_rank"] = [float((rank_of_date[d] <= v).mean()) for d, v in zip(iv["date"], iv["iv"])]
    # trend strength: |spot/SMA20-1| from the B0 daily series
    daily = pd.read_parquet(D / "nifty_daily.parquet")
    daily["sma20"] = daily["close"].rolling(20).mean()
    daily["trend"] = (daily["close"] / daily["sma20"] - 1).abs()
    trend = daily["trend"]

    c = c.merge(iv[["date", "expiry", "iv_chg5", "iv_rank"]], on=["date", "expiry"], how="left")
    c["trend"] = c["date"].map(trend)
    c["month"] = c["date"].dt.month_name().str[:3]

    c["dte_b"] = pd.cut(c.dte, [0, 3, 7, 14, 30, 90, 10_000],
                        labels=["1-3", "4-7", "8-14", "15-30", "31-90", ">90"]).astype(str)
    c["iv_b"] = pd.cut(c.iv * 100, [0, 12, 15, 18, 22, 100],
                       labels=["<12", "12-15", "15-18", "18-22", ">22"]).astype(str)
    c["rank_b"] = pd.cut(c.iv_rank, [0, .2, .4, .6, .8, 1.0],
                         labels=["0-20", "20-40", "40-60", "60-80", "80-100"]).astype(str)
    c["ivchg_b"] = pd.cut(c.iv_chg5 * 100, [-999, -2, -0.5, 0.5, 2, 999],
                          labels=["fall hard", "fall", "flat", "rise", "rise hard"]).astype(str)
    c["trend_b"] = pd.cut(c.trend * 100, [0, 1, 2, 4, 8, 999],
                          labels=["0-1%", "1-2%", "2-4%", "4-8%", ">8%"]).astype(str)
    c["gap_b"] = pd.cut(c.gap_pct * 100, [-999, -0.75, -0.25, 0.25, 0.75, 999],
                        labels=["gap dn hard", "gap dn", "flat", "gap up", "gap up hard"]).astype(str)
    c["cheap"] = np.where(c.rv20 > c.iv, "RV>IV (cheap)", "IV>RV (rich)")

    DIMS = {"dte_b": ["1-3", "4-7", "8-14", "15-30", "31-90", ">90"],
            "iv_b": ["<12", "12-15", "15-18", "18-22", ">22"],
            "rank_b": ["0-20", "20-40", "40-60", "60-80", "80-100"],
            "ivchg_b": ["fall hard", "fall", "flat", "rise", "rise hard"],
            "trend_b": ["0-1%", "1-2%", "2-4%", "4-8%", ">8%"],
            "gap_b": ["gap dn hard", "gap dn", "flat", "gap up", "gap up hard"],
            "weekday": ["Mon", "Tue", "Wed", "Thu", "Fri"],
            "month": None, "cheap": None, "regime": ["2020-2021", "2022-2023", "2024-2025"]}

    c["p_win"] = (c.realised_move > c.be_move).astype(float)
    c["p_win_gross"] = (c.realised_move > c.straddle).astype(float)
    c["ratio"] = c.realised_move / c.be_move
    c["edge_pts"] = c.realised_move - c.be_move

    rows = []
    for dim, order in DIMS.items():
        for k, g in c.groupby(dim, observed=True):
            if not order or k not in order:
                if order:
                    continue
            rows.append(dict(
                dim=dim, bucket=str(k), n=len(g),
                p_win=g.p_win.mean(), p_win_gross=g.p_win_gross.mean(),
                med_ratio=g.ratio.median(), mean_ratio=g.ratio.mean(),
                med_edge_pts=g.edge_pts.median(), mean_edge_pts=g.edge_pts.mean(),
                mean_implied=g.straddle.mean(), mean_realised=g.realised_move.mean(),
                win_2020_2021=g[g.regime == "2020-2021"].p_win.mean(),
                win_2022_2023=g[g.regime == "2022-2023"].p_win.mean(),
                win_2024_2025=g[g.regime == "2024-2025"].p_win.mean()))
    b = pd.DataFrame(rows)
    b.to_csv(OUT / "B1_richness_v2.csv", index=False)
    print(b.to_string(index=False), flush=True)

    # ---- figures: 2x3 grid of P(win) per dim, reference 50% ----
    show = ["dte_b", "iv_b", "rank_b", "ivchg_b", "trend_b", "gap_b"]
    fig, axes = plt.subplots(2, 3, figsize=(16, 8.6))
    for ax, dim in zip(axes.ravel(), show):
        sub = b[b.dim == dim]
        if sub.empty:
            continue
        xs = np.arange(len(sub))
        ax.bar(xs, sub.p_win, color=[UP if v > .5 else DN for v in sub.p_win],
               edgecolor=SPINE, zorder=3, width=.68)
        ax.axhline(.5, color=YEL, linewidth=1.5, zorder=4)
        for x, v, n in zip(xs, sub.p_win, sub.n):
            ax.text(x, v + .012, f"{v*100:.0f}%\nn={int(n):,}", ha="center", color=FG, fontsize=7.5)
        ax.set_xticks(xs); ax.set_xticklabels(sub.bucket, rotation=30, ha="right", fontsize=8)
        ax.set_ylim(0, max(.62, float(sub.p_win.max()) + .10))
        ax.set_title(dim, color=FG, loc="left", fontsize=11)
        ax.grid(True, axis="y", alpha=.5, linewidth=.6); ax.set_axisbelow(True)
        for s in ax.spines.values():
            s.set_color(SPINE)
    fig.suptitle(f"Corrected richness map - P(realised move > break-even move), yellow = 50%   "
                 f"(n={len(c):,} real cycles; the original B1 'mean ratio' was unbounded)",
                 color=FG, fontsize=12, x=0.01, ha="left")
    fig.tight_layout(rect=[0, 0, 1, 0.955])
    fig.savefig(FIG / "B1_richness_v2.png", dpi=150)
    plt.close(fig)

    over = b[(b.dim.isin(show)) & (b.n >= 100)].sort_values("p_win")
    worst = over.head(3); best = over.tail(3)
    res = dict(
        item="B1", status="ok",
        n_variants_tried=int(len(b)),
        headline=(f"Corrected: across {len(c):,} real cycles the buyer beats the break-even move in "
                  f"{c.p_win.mean()*100:.1f}% of cases ({c.p_win_gross.mean()*100:.1f}% before costs). "
                  f"No condition with n>=100 reaches a coin-flip: the best is "
                  f"{best.iloc[-1]['dim']}={best.iloc[-1]['bucket']} at {best.iloc[-1]['p_win']*100:.1f}% "
                  f"(n={int(best.iloc[-1]['n'])}), the worst is {worst.iloc[0]['dim']}={worst.iloc[0]['bucket']} "
                  f"at {worst.iloc[0]['p_win']*100:.1f}%."),
        gate="fail",
        best=[dict(name=f"{r.dim}={r.bucket}", n=int(r.n), mean=float(r.mean_edge_pts),
                   median=float(r.med_edge_pts), win=float(r.p_win),
                   regimes={k: float(r[f"win_{k.replace('-', '_')}"]) for k in
                            ("2020-2021", "2022-2023", "2024-2025")},
                   cost3x_mean=None) for _, r in pd.concat([best, worst]).iterrows()],
        notes=("CORRECTION: the wave-1 agent computed ratio = implied/realised, which is unbounded "
               "(realised -> 0 at a near-the-money expiry), so its headline 'mean ratio 5.75x' and its "
               "'most overpriced' ranking were division artifacts. Also its top-level gate said 'pass' "
               "while its own notes said 'RESULT: FAIL' - the gate here is FAIL, and the agent's original "
               "files are preserved (out/B1_result_agent.json). All numbers above are recomputed from the "
               "per-cycle table in out/B0_breakeven.csv so B0 and B1 agree by construction. "
               "Points are NOT comparable across DTE buckets; ratios and win rates are. "
               "The richness itself is regime-dependent: see win_2020_2021 / 2022-2023 / 2024-2025 columns."),
        files=["B1_fix.py", "out/B1_richness_v2.csv", "figures/B1_richness_v2.png",
               "out/B1_result.json", "out/B1_result_agent.json"])
    if (OUT / "B1_result.json").exists() and not (OUT / "B1_result_agent.json").exists():
        shutil.copy(OUT / "B1_result.json", OUT / "B1_result_agent.json")
    (OUT / "B1_result.json").write_text(json.dumps(res, indent=1))
    print(json.dumps(res))


if __name__ == "__main__":
    main()
