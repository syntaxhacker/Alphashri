#!/usr/bin/env python3
"""B8 (main-agent item) — the wave-level null: how many "passing" cells does NOISE produce,
and is each survivor an independent finding?

The wave evaluates hundreds of condition cells and gates them (bucket n>=30 AND bucket mean > 0
AND mean > 0 in all three regimes). Reporting survivors begs: how many would survive if the
condition labels carried NO information?

Placebo design: keep the real per-cycle P&L series and randomly PERMUTE the bucket labels of a
dimension (destroying exactly the information the dimension carries, preserving bucket sizes and
the regime composition), recount gate passers, repeat 400x -> the null distribution of "passers".

Second question, the one that actually matters: each survivor is then STRESS-TESTED by removing the
>90-DTE cycles. The absolute P&L in points is dominated by long-dated contracts (a 90-day ATM
straddle costs ~3,200 pts against ~180 for a 3-day one), so any bucket that accidentally
over-weights long-dated cycles shows a large positive MEAN with a negative MEDIAN. If a survivor
goes negative once >90 DTE cycles are removed, it is not an edge - it is the sample's point scale.

Outputs: out/B8_placebo.csv, out/B8_survivors.csv, figures/B8_placebo.png, out/B8_result.json
"""
from __future__ import annotations

import json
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
REGIMES = ["2020-2021", "2022-2023", "2024-2025"]
N_PERM = 400
MIN_N = 30
DIMS = ["dte_b", "iv_b", "rank_b", "ivchg_b", "trend_b", "gap_b", "weekday", "month"]
DTE_LABELS = ["1-3", "4-7", "8-14", "15-30", "31-90", ">90"]


def load_panel() -> pd.DataFrame:
    c = pd.read_csv(OUT / "B0_breakeven.csv", parse_dates=["date", "expiry"])
    iv = pd.read_parquet(D / "atm_iv.parquet")[["date", "expiry", "iv"]]
    iv["date"] = pd.to_datetime(iv["date"]); iv["expiry"] = pd.to_datetime(iv["expiry"])
    by_date = {d: np.sort(g["iv"].to_numpy()) for d, g in iv.groupby("date")}
    dates = np.array(sorted(by_date))
    pool = {d: np.sort(np.concatenate(
        [by_date[x] for x in dates[(dates >= d - np.timedelta64(365, "D")) & (dates <= d)]]))
        for d in dates}
    iv["iv_rank"] = [np.searchsorted(pool[d], v, side="right") / len(pool[d])
                     for d, v in zip(iv["date"].to_numpy(), iv["iv"].to_numpy())]
    c = c.merge(iv[["date", "expiry", "iv_rank"]], on=["date", "expiry"], how="left")
    assert c.iv_rank.notna().all(), "cycles lost their iv_rank"

    iv2 = pd.read_parquet(D / "atm_iv.parquet")[["date", "expiry", "iv"]]
    iv2["date"] = pd.to_datetime(iv2["date"]); iv2["expiry"] = pd.to_datetime(iv2["expiry"])
    iv2 = iv2.sort_values(["expiry", "date"])
    iv2["iv_chg5"] = iv2.groupby("expiry")["iv"].diff(5)
    c = c.merge(iv2[["date", "expiry", "iv_chg5"]], on=["date", "expiry"], how="left")

    daily = pd.read_parquet(D / "nifty_daily.parquet")
    daily["sma20"] = daily["close"].rolling(20).mean()
    trend = (daily["close"] / daily["sma20"] - 1).abs()

    c["dte_b"] = pd.cut(c.dte, [0, 3, 7, 14, 30, 90, 10_000], labels=DTE_LABELS).astype(str)
    c["iv_b"] = pd.cut(c.iv * 100, [0, 12, 15, 18, 22, 100],
                       labels=["<12", "12-15", "15-18", "18-22", ">22"]).astype(str)
    c["rank_b"] = pd.cut(c.iv_rank, [0, .2, .4, .6, .8, 1.0],
                         labels=["0-20", "20-40", "40-60", "60-80", "80-100"]).astype(str)
    c["ivchg_b"] = pd.cut(c.iv_chg5 * 100, [-999, -2, -.5, .5, 2, 999],
                          labels=["fall hard", "fall", "flat", "rise", "rise hard"]).astype(str)
    c["trend_b"] = pd.cut(c.date.map(trend) * 100, [0, 1, 2, 4, 8, 999],
                          labels=["0-1%", "1-2%", "2-4%", "4-8%", ">8%"]).astype(str)
    c["gap_b"] = pd.cut(c.gap_pct * 100, [-999, -.75, -.25, .25, .75, 999],
                        labels=["gap dn hard", "gap dn", "flat", "gap up", "gap up hard"]).astype(str)
    c["weekday"] = c.weekday.astype(str)
    c["month"] = c.date.dt.month_name().str[:3]
    c["win"] = (c.realised_move > c.be_move).astype(float)
    return c


def passing(labels: np.ndarray, pnl: np.ndarray, regime: np.ndarray) -> list[str]:
    d = pd.DataFrame({"b": labels, "p": pnl, "r": regime})
    g = d.groupby("b")["p"]
    ok = (g.size() >= MIN_N) & (g.mean() > 0)
    rm = d.pivot_table(index="b", columns="r", values="p", aggfunc="mean")
    for rg in REGIMES:
        ok = ok & ((rm[rg] > 0) if rg in rm.columns else pd.Series(False, index=ok.index))
    return [str(b) for b in ok.index[ok.fillna(False)]]


def main() -> None:
    c = load_panel()
    pnl = c.pnl_pts.to_numpy()
    regime = c.regime.to_numpy()
    rng = np.random.default_rng(20261018)

    uncond_mean = float(c.pnl_pts.mean())
    uncond_med = float(c.pnl_pts.median())
    dte_prof = c.groupby("dte_b", observed=True).pnl_pts.agg(["size", "mean"]).reindex(DTE_LABELS)

    rows, nulls, surv = [], {}, []
    for dim in DIMS:
        real_labels = c[dim].astype(str).to_numpy()
        pbs = passing(real_labels, pnl, regime)
        sims = np.array([len(passing(rng.permutation(real_labels), pnl, regime))
                         for _ in range(N_PERM)])
        nulls[dim] = sims
        rows.append(dict(dim=dim, n_buckets=len(set(real_labels)), real_passers=len(pbs),
                         passing_buckets=", ".join(pbs), null_mean=sims.mean(),
                         null_p95=float(np.percentile(sims, 95)), null_max=int(sims.max()),
                         p_exceed=float((sims >= len(pbs)).mean())))
        for bk in pbs:
            g = c[c[dim].astype(str) == bk]
            ex = g[g.dte_b != ">90"]
            surv.append(dict(dim=dim, bucket=bk, n=len(g), mean=g.pnl_pts.mean(),
                             median=g.pnl_pts.median(), win=g.win.mean(),
                             share_gt90=float((g.dte_b == ">90").mean()),
                             n_excl_gt90=len(ex),
                             mean_excl_gt90=float(ex.pnl_pts.mean()) if len(ex) else np.nan,
                             median_excl_gt90=float(ex.pnl_pts.median()) if len(ex) else np.nan,
                             r2020_2021=float(g[g.regime == "2020-2021"].pnl_pts.mean()),
                             r2022_2023=float(g[g.regime == "2022-2023"].pnl_pts.mean()),
                             r2024_2025=float(g[g.regime == "2024-2025"].pnl_pts.mean())))
        print(f"{dim:9s} buckets={len(set(real_labels)):2d} real={len(pbs)} [{', '.join(pbs)}] "
              f"null mean={sims.mean():.2f} p95={np.percentile(sims,95):.0f} "
              f"p(exceed)={float((sims>=len(pbs)).mean()):.3f}", flush=True)

    b = pd.DataFrame(rows)
    b.to_csv(OUT / "B8_placebo.csv", index=False)
    sv = pd.DataFrame(surv).sort_values("mean_excl_gt90", ascending=False)
    sv.to_csv(OUT / "B8_survivors.csv", index=False)

    tot_real = int(b.real_passers.sum())
    tot_null_dist = np.sum([nulls[d] for d in DIMS], axis=0)
    p_total = float((tot_null_dist >= tot_real).mean())
    tot_null_mean = float(tot_null_dist.mean())
    n_sv, n_sv_ex = len(sv), int((sv.mean_excl_gt90 > 0).sum())

    fig, axes = plt.subplots(1, 2, figsize=(14.8, 5.5), gridspec_kw={"width_ratios": [1.25, 1]})
    ax = axes[0]
    xs = np.arange(len(b))
    ax.bar(xs - .2, b.real_passers, .4, color=YEL, edgecolor=SPINE, zorder=3, label="observed passers")
    ax.bar(xs + .2, b.null_mean, .4, color=DIM, edgecolor=SPINE, zorder=3, label="null mean passers")
    ax.errorbar(xs + .2, b.null_mean, yerr=np.clip(b.null_p95 - b.null_mean, 0, None),
                fmt="none", ecolor=FG, elinewidth=1.2, capsize=3, zorder=4)
    for x, r_, nm in zip(xs, b.real_passers, b.null_mean):
        ax.text(x - .2, r_ + .08, str(r_), ha="center", color=FG, fontsize=9)
        ax.text(x + .2, nm + .08, f"{nm:.2f}", ha="center", color=FG, fontsize=8.5)
    ax.set_xticks(xs); ax.set_xticklabels(b.dim, rotation=25, ha="right")
    ax.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=9)
    ax.set_title(f"Gate passers: observed vs label-permuted null ({N_PERM} perms)\n"
                 f"observed {tot_real} vs null mean {tot_null_mean:.2f}  ->  they are NOT noise",
                 color=FG, loc="left", fontsize=11)
    ax.set_ylabel("cells passing (mean>0, all 3 regimes>0, n>=30)")
    ax.grid(True, axis="y", alpha=.5, linewidth=.6); ax.set_axisbelow(True)
    for s in ax.spines.values():
        s.set_color(SPINE)

    ax = axes[1]
    lbl = [f"{r.dim}={r.bucket}" for _, r in sv.iterrows()]
    yy = np.arange(len(sv))
    ax.barh(yy, sv['mean'], .38, color=YEL, edgecolor=SPINE, zorder=3, label="mean pts, all cycles")
    ax.barh(yy - .42, sv.mean_excl_gt90, .38, color=BLUE, edgecolor=SPINE, zorder=3,
            label="mean pts, >90 DTE removed")
    ax.axvline(0, color=FG, linewidth=1.2, zorder=4)
    ax.set_yticks(yy - .21); ax.set_yticklabels(lbl, fontsize=8.5)
    ax.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=8.5, loc="lower right")
    ax.set_title(f"Each survivor stress-tested: drop the >90 DTE cycles\n"
                 f"{n_sv} distinct survivors, only {n_sv_ex} stay positive", color=FG, loc="left",
                 fontsize=10.5)
    ax.set_xlabel("mean P&L, points per cycle")
    ax.grid(True, axis="x", alpha=.5, linewidth=.6); ax.set_axisbelow(True)
    for s in ax.spines.values():
        s.set_color(SPINE)
    fig.tight_layout()
    fig.savefig(FIG / "B8_placebo.png", dpi=150)
    plt.close(fig)

    wave_variants = 0
    for f in sorted(OUT.glob("*_result*.json")):
        try:
            wave_variants += int(json.loads(f.read_text()).get("n_variants_tried") or 0)
        except Exception:
            pass

    keep = sv[sv.mean_excl_gt90 > 0]
    res = dict(
        item="B8", status="ok", n_variants_tried=N_PERM * len(DIMS),
        headline=(
            f"Few survivors and they are not independent. Across 8 dimensions the gate passes "
            f"{tot_real} cells while permuted labels pass {tot_null_mean:.2f} on average "
            f"(p(total)={p_total:.3f}), so the dimensions do separate cycles - but of the {n_sv} "
            f"distinct surviving buckets only {n_sv_ex} stay positive once the >90-DTE cycles are "
            f"removed ({', '.join(f'{r.dim}={r.bucket} {r.mean_excl_gt90:+.0f}' for _, r in keep.iterrows())}). "
            f"The reason is the point scale: the unconditional straddle AVERAGES {uncond_mean:+.1f} pts/cycle "
            f"while its MEDIAN is {uncond_med:+.1f}, because a >90-DTE contract costs ~3,200 pts against "
            f"~180 for a 3-day one and that slice averages {dte_prof.loc['>90','mean']:+.0f}. Any bucket "
            f"that over-samples long-dated cycles shows a big positive mean and a negative median. "
            f"Against the wave's {wave_variants:,} tried cells the count of INDEPENDENT confirmed buyer "
            f"edges remains ZERO."),
        gate="fail",
        best=[dict(name=f"{r.dim}={r.bucket}  [>90 DTE removed: {r.mean_excl_gt90:+.0f}]", n=int(r.n),
                   mean=float(r["mean"]), median=float(r["median"]), win=float(r["win"]), regimes={},
                   cost3x_mean=None) for _, r in sv.iterrows()],
        notes=(
            "PLACEBO: the real per-cycle P&L series is kept and only the DIMENSION LABELS are permuted, "
            "so bucket sizes, regime composition and the P&L distribution are unchanged; the permutation "
            "destroys exactly the information the dimension is supposed to carry. Gate counted: bucket "
            "n>=30 AND mean>0 AND mean>0 in all three regimes. "
            f"THE STRESS TEST IS THE POINT: absolute P&L in points is DTE-dominated, so a survivor is only "
            f"interesting if it survives removing the >90-DTE cycles. Survivors that do not: "
            + "; ".join(f"{r.dim}={r.bucket} {r['mean']:+.0f} -> {r.mean_excl_gt90:+.0f} (median {r['median']:+.0f})"
                        for _, r in sv[sv.mean_excl_gt90 <= 0].iterrows()) +
            f". Survivors that DO stay positive: "
            + ("; ".join(f"{r.dim}={r.bucket} {r['mean']:+.0f} -> {r.mean_excl_gt90:+.0f} (n_excl={int(r.n_excl_gt90)})"
                         for _, r in keep.iterrows()) if len(keep) else "none") +
            f". Those are {n_sv_ex} of the {n_sv} survivors and of the wave's {wave_variants:,} tried cells "
            "overall, and they were selected after the fact from a dimension sweep, so they are hypotheses "
            "for the wave-2 adversarial re-test, not findings. "
            f"DTE profile of the unconditional straddle (mean pts per cycle): "
            + "; ".join(f"{t} {dte_prof.loc[t,'mean']:+.0f} (n={int(dte_prof.loc[t,'size'])})"
                        for t in DTE_LABELS) +
            f". NOTE the divergence between the two honest summaries of the SAME cycles: the mean "
            f"{uncond_mean:+.1f} pts against a median of {uncond_med:+.1f} pts, and the scale-free "
            f"after-cost break-even rate of {(c.be_ratio > 1).mean()*100:.1f}% - the mean POINTS are positive "
            "only because the long-dated contracts carry a ~20x larger point scale, while the typical trade "
            "still loses. Use the ratio, not points. "
            "CAVEAT: this tests separation vs chance, not tradability; 2020-2021 is a large share of cycles "
            "and the sample starts after March 2020."),
        files=["B8_placebo.py", "out/B8_placebo.csv", "out/B8_survivors.csv",
               "figures/B8_placebo.png", "out/B8_result.json"])
    (OUT / "B8_result.json").write_text(json.dumps(res, indent=1))
    print(json.dumps(res))


if __name__ == "__main__":
    main()
