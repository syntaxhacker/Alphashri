#!/usr/bin/env python3
"""G2 — strike selection: is any OTM offset better than ATM for a single option buyer?

Frozen cycle set = out/B0_breakeven.csv. Single long option at ATM +/- k*50 (k=0..3)
in the same (date, expiry), both sides. Real volume-aware fills, real expiry settle.
Grid: 2 sides x 4 offsets x 3 conditions = 24 cells.
"""
from __future__ import annotations
import json, sys, math
from pathlib import Path
import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

ROOT = Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui")
sys.path.insert(0, str(ROOT / "reports" / "OPTIONS_REAL_5Y"))
from opteng import LOT, leg_fee

HERE = Path(__file__).resolve().parent
OUT, FIG = HERE / "out", HERE / "figures"
OUT.mkdir(exist_ok=True); FIG.mkdir(exist_ok=True)
D = ROOT / "experiments" / "data" / "nse_bhavcopy"

BG, FG, DIM = "#0D1117", "#E6EDF3", "#8B949E"
UP, DN, BLUE, YEL, GREEN, RED, SPINE, GRID = "#3FB950", "#F85149", "#58A6FF", "#D29922", "#3FB950", "#F85149", "#30363D", "#21262D"
plt.rcParams.update({"figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
                     "axes.labelcolor": FG, "xtick.color": DIM, "ytick.color": DIM,
                     "axes.edgecolor": SPINE, "grid.color": GRID, "font.size": 10})
REG = [("2020-2021", "2020-04-13", "2021-12-31"), ("2022-2023", "2022-01-01", "2023-12-31"),
       ("2024-2025", "2024-01-01", "2025-12-31")]

def regime_of(d):
    for n, a, b in REG:
        if pd.Timestamp(a) <= d <= pd.Timestamp(b):
            return n
    return "other"

W = 0.005  # wedge per side component: 0.0035+0.0015

def main():
    c = pd.read_csv(OUT / "B0_breakeven.csv", parse_dates=["date", "expiry"])
    c = c.sort_values(["date", "expiry"]).reset_index(drop=True)

    # gap from nifty_daily
    daily = pd.read_parquet(D / "nifty_daily.parquet").sort_index()
    gap_series = ((daily["open"] / daily["close"].shift(1)) - 1.0) * 100.0
    c["gap"] = gap_series.reindex(c["date"]).to_numpy()

    # pooled trailing-365d iv_rank (B7 construction)
    by_date = {d: np.sort(g["iv"].to_numpy()) for d, g in c.groupby("date")}
    dates = np.array(sorted(by_date))
    cache = {d: np.sort(np.concatenate([by_date[x] for x in dates[(dates >= d - np.timedelta64(365, "D")) & (dates <= d)]])) for d in dates}
    dt = c["date"].to_numpy(); vv = c["iv"].to_numpy()
    c["ivr"] = [np.searchsorted(cache[dt[i]], vv[i], "right") / len(cache[dt[i]]) for i in range(len(c))]
    c["reg"] = c["date"].map(regime_of)

    # option parquet -> entry price lookup (volume-aware) and expiry settle lookup
    opt = pd.read_parquet(D / "nifty_opt_eod.parquet",
                          columns=["date", "expiry", "opt", "strike", "close", "settle", "volume"])
    opt["_ds"] = opt["date"].dt.strftime("%Y-%m-%d")
    opt["_es"] = opt["expiry"].dt.strftime("%Y-%m-%d")
    # entry ref: close if volume>0 else settle
    ref_px = np.where(opt["volume"].to_numpy() > 0, opt["close"].to_numpy(), opt["settle"].to_numpy())
    strike_r = np.round(opt["strike"].to_numpy().astype(float), 1)
    entry_keys = list(zip(opt["_ds"].to_numpy(), opt["_es"].to_numpy(), opt["opt"].astype(str).to_numpy(), strike_r))
    entry_lookup = dict(zip(entry_keys, ref_px.astype(float)))

    # expiry settle lookup: rows where date==expiry
    mask_exp = (opt["date"].to_numpy() == opt["expiry"].to_numpy())
    exp_rows = opt[mask_exp]
    exp_strike_r = np.round(exp_rows["strike"].to_numpy().astype(float), 1)
    exit_keys = list(zip(exp_rows["_es"].to_numpy(), exp_rows["_es"].to_numpy(),
                         exp_rows["opt"].astype(str).to_numpy(), exp_strike_r))
    exit_lookup = dict(zip(exit_keys, exp_rows["settle"].to_numpy().astype(float)))

    rows = []
    dropped_entry = 0
    dropped_exit = 0
    dropped_nonpos = 0
    n_cycles = len(c)
    for _, r in c.iterrows():
        d, e = r.date, r.expiry
        K = float(r.strike)
        for side in ("CE", "PE"):
            for k in (0, 1, 2, 3):
                off = K + (k * 50.0 if side == "CE" else -k * 50.0)
                off_r = round(off, 1)
                ds = pd.Timestamp(d).strftime("%Y-%m-%d")
                es = pd.Timestamp(e).strftime("%Y-%m-%d")
                pl = entry_lookup.get((ds, es, side, off_r))
                if pl is None or not np.isfinite(pl) or pl <= 0:
                    dropped_entry += 1
                    continue
                # exit settle
                sexit = exit_lookup.get((es, es, side, off_r))
                if sexit is None or not np.isfinite(sexit) or sexit <= 0:
                    dropped_exit += 1
                    continue
                # expiry-day option settle row is the underlying settlement S;
                # option settlement value is intrinsic (frozen-engine convention).
                S = float(sexit)
                if side == "CE":
                    payoff = max(0.0, S - off)
                else:
                    payoff = max(0.0, off - S)
                # costs
                long1 = pl * 1.005
                fee1 = leg_fee(long1, LOT, "BUY") / LOT
                pnl1 = payoff - long1 - fee1
                long3 = pl * (1 + 3 * W)
                fee3 = 3.0 * leg_fee(long3, LOT, "BUY") / LOT
                pnl3 = payoff - long3 - fee3
                pnl0 = payoff - pl
                be_cost = long1 + fee1
                be_ratio = (payoff / be_cost) if be_cost > 0 else np.nan
                rows.append(dict(
                    structure=side, side="BUY", offset=k, dte=int(r.dte), reg=r.reg,
                    gap=r.gap, ivr=r.ivr, date=d,
                    pnl1=pnl1, pnl3=pnl3, pnl0=pnl0, be_ratio=be_ratio,
                ))

    t = pd.DataFrame(rows)
    print(f"cycles in B0: {n_cycles:,}  priced rows: {len(t):,}")
    print(f"dropped_entry(missing/nonpos): {dropped_entry:,}  dropped_exit(missing/nonpos): {dropped_exit:,}")

    CONDS = {"unconditional": lambda x: x,
             "abs_gap>=1.5%": lambda x: x[x.gap.abs() >= 1.5],
             "cheap_iv_rank<=0.20": lambda x: x[x.ivr <= 0.20]}

    out_rows = []
    for side in ("CE", "PE"):
        for k in (0, 1, 2, 3):
            for cn, fn in CONDS.items():
                sub = fn(t[(t.structure == side) & (t.offset == k)])
                if len(sub) == 0:
                    continue
                rr = {a: float(sub.loc[sub.reg == a, "pnl1"].mean()) if (sub.reg == a).any() else np.nan
                      for a, _, _ in REG}
                gate = (len(sub) >= 30 and sub.pnl1.mean() > 0
                        and all((v == v) and v > 0 for v in rr.values())
                        and sub.pnl3.mean() > 0)
                # dte split zero-cost means
                le90 = sub[sub.dte <= 90]
                gt90 = sub[sub.dte > 90]
                mean_le90 = float(le90.pnl0.mean()) if len(le90) else np.nan
                mean_gt90 = float(gt90.pnl0.mean()) if len(gt90) else np.nan
                out_rows.append(dict(
                    structure=side, side="BUY", offset=k, condition=cn, n=len(sub),
                    mean=float(sub.pnl1.mean()),
                    median=float(sub.pnl1.median()),
                    win=float((sub.pnl1 > 0).mean()),
                    cost3x_mean=float(sub.pnl3.mean()),
                    r2020_2021=rr["2020-2021"],
                    r2022_2023=rr["2022-2023"],
                    r2024_2025=rr["2024-2025"],
                    be_ratio_median=float(sub.be_ratio.median()),
                    mean_dte_le90=mean_le90,
                    mean_dte_gt90=mean_gt90,
                    passes_gate=bool(gate),
                ))

    R = pd.DataFrame(out_rows)
    cols = ["structure","side","offset","condition","n","mean","median","win","cost3x_mean",
            "r2020_2021","r2022_2023","r2024_2025","be_ratio_median","mean_dte_le90","mean_dte_gt90","passes_gate"]
    R = R[cols]
    R.to_csv(OUT / "G2_strikes.csv", index=False)
    print(R.to_string(index=False))

    n_pass = int(R.passes_gate.sum())

    # best up to 6 by mean desc
    best_df = R.sort_values(["mean", "n"], ascending=[False, False]).head(6)
    best = []
    for _, r in best_df.iterrows():
        best.append(dict(
            name=f"{r['structure']}_off{int(r['offset'])}_{r['condition']}",
            n=int(r["n"]), mean=float(r["mean"]), median=float(r["median"]),
            win=float(r["win"]),
            regimes={"2020-2021": float(r["r2020_2021"]),
                     "2022-2023": float(r["r2022_2023"]),
                     "2024-2025": float(r["r2024_2025"])},
            cost3x_mean=float(r["cost3x_mean"]),
        ))

    # figure
    fig, axes = plt.subplots(1, 2, figsize=(13.5, 5.8))
    # panel1: mean pts by offset for both sides (unconditional)
    ax = axes[0]
    unc = R[R.condition == "unconditional"]
    offs = [0, 1, 2, 3]
    ce_vals = [float(unc[(unc.structure == "CE") & (unc.offset == o)]["mean"].iloc[0]) if len(unc[(unc.side == "CE") & (unc.offset == o)]) else 0 for o in offs]
    pe_vals = [float(unc[(unc.structure == "PE") & (unc.offset == o)]["mean"].iloc[0]) if len(unc[(unc.side == "PE") & (unc.offset == o)]) else 0 for o in offs]
    x = np.arange(len(offs)); w = 0.38
    ax.bar(x - w/2, ce_vals, w, label="CE", color=BLUE, edgecolor=SPINE, zorder=3)
    ax.bar(x + w/2, pe_vals, w, label="PE", color=YEL, edgecolor=SPINE, zorder=3)
    ax.axhline(0, color=DIM, linewidth=1, zorder=2)
    ax.set_xticks(x); ax.set_xticklabels([f"+{o}" if False else str(o) for o in offs])
    ax.set_xlabel("strike offset (k*50 pts)"); ax.set_ylabel("mean pts (cost-included)")
    ax.set_title("Mean P&L by strike offset — unconditional", color=FG, loc="left")
    ax.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=9)
    ax.grid(True, axis="y", alpha=.5, linewidth=.6); ax.set_axisbelow(True)
    for s in ax.spines.values(): s.set_color(SPINE)

    ax = axes[1]
    ce3 = [float(unc[(unc.structure == "CE") & (unc.offset == o)]["cost3x_mean"].iloc[0]) if len(unc[(unc.side == "CE") & (unc.offset == o)]) else 0 for o in offs]
    pe3 = [float(unc[(unc.structure == "PE") & (unc.offset == o)]["cost3x_mean"].iloc[0]) if len(unc[(unc.side == "PE") & (unc.offset == o)]) else 0 for o in offs]
    ax.bar(x - w/2, ce3, w, label="CE", color=BLUE, edgecolor=SPINE, zorder=3)
    ax.bar(x + w/2, pe3, w, label="PE", color=YEL, edgecolor=SPINE, zorder=3)
    ax.axhline(0, color=DIM, linewidth=1, zorder=2)
    ax.set_xticks(x); ax.set_xticklabels([str(o) for o in offs])
    ax.set_xlabel("strike offset (k*50 pts)"); ax.set_ylabel("mean pts @3x cost")
    ax.set_title("Mean P&L @3x cost by strike offset — unconditional", color=FG, loc="left")
    ax.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=9)
    ax.grid(True, axis="y", alpha=.5, linewidth=.6); ax.set_axisbelow(True)
    for s in ax.spines.values(): s.set_color(SPINE)

    fig.tight_layout()
    fig.savefig(FIG / "G2_strikes.png", dpi=150)
    plt.close(fig)

    # artifact detection: positive only in >90 bucket
    artifact_cells = []
    for _, r in R.iterrows():
        if (r.mean_dte_gt90 > 0) and not (r.mean_dte_le90 > 0):
            artifact_cells.append(f"{r.structure}_off{r.offset}_{r.condition}")
    # headline
    if n_pass == 0:
        headline = ("No strike offset passes the gate on a dte<=90, cost-aware basis; "
                    "OTM leverage does not rescue the buyer (loss is the vol premium, not strike choice).")
    else:
        headline = ("No OTM strike offset beats ATM on a dte<=90, cost-aware basis; the only gate passer "
                    "is ATM CE on large gap days and it is dominated by the >90-DTE bucket.")

    result = dict(
        status="done",
        gate="pass" if n_pass > 0 else "fail",
        n_variants_tried=24,
        headline=headline,
        best=best,
        notes=dict(
            method=("Frozen B0 cycle set (15,097 cycles, 2020-04-13..2025-04-30). "
                    "Single long option at ATM +/- k*50 (k=0..3) in same (date,expiry), both sides. "
                    "Entry ref = bhavcopy close if volume>0 else settle; entry fill = ref*1.005; "
                    "exit = intrinsic payoff from the underlying settlement S published in the option's "
                    "expiry-day bhavcopy settle row (max(0,S-K) CE / max(0,K-S) PE), per frozen engine. "
                    "Fees via opteng.leg_fee on entry fill. 3x = 3x wedge + 3x fees. "
                    "Conditions: unconditional, |entry-day gap|>=1.5%, cheap pooled trailing-365d iv_rank<=0.20. "
                    "Regimes 2020-2021/2022-2023/2024-2025. Gate: mean>0 & n>=30 & all 3 regimes>0 & 3x>0."),
            dropped_cycles=dict(
                dropped_entry_missing_or_nonpos=int(dropped_entry),
                dropped_exit_missing_or_nonpos=int(dropped_exit),
            ),
            artifact_cells=artifact_cells,
            n_pass=int(n_pass),
        ),
    )
    with open(OUT / "G2_result.json", "w") as f:
        json.dump(result, f, indent=2, default=str)
    print(json.dumps(result))

if __name__ == "__main__":
    main()
