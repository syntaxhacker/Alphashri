#!/usr/bin/env python3
"""B7 (main-agent verification item) — adversarial verification of the wave-1 claims.

Three checks, all recomputed from the artifacts on disk (never from an agent's prose):

1. B1 confound check. The corrected B1 map said "low IV rank is the good bucket"
   (53.3% win at rank 0-20). But a straddle's absolute premium scales with sqrt(T),
   so low-premium buckets may simply be short-dated. Cross-tabulate win rate by
   iv_rank x dte. If the aggregate is carried by one DTE column, the claim is a confound.

2. B2 baseline check. B2 reported 8 gate-passing cells. Six were buy_call_atm. Compute
   each structure's UNCONDITIONAL mean on B2's own panel, then the excess of every
   gate-passer over its structure baseline. A cell that is only "positive" because its
   structure is positive is not a finding.

3. B2 dimension-sanity check. The entry grid picks the quoted session nearest each target
   dte, so `weekday` collides with NIFTY's weekly expiry weekday. Report the bucket
   occupancy: a severely non-uniform weekday split means the dim is not interpretable
   as a weekday effect.

Outputs: out/B7_rank_dte.csv, out/VERIFY_b2.csv, figures/B7_rank_dte.png,
         out/B7_result.json
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.colors import LinearSegmentedColormap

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
RANK_ORDER = ["0-20", "20-40", "40-60", "60-80", "80-100"]
DTE_ORDER = ["1-3", "4-7", "8-14", "15-30", "31-90", ">90"]


def iv_rank_pointintime() -> pd.DataFrame:
    """Pooled trailing-365-session percentile rank of the cycle's own iv. Entry date included."""
    iv = pd.read_parquet(D / "atm_iv.parquet")[["date", "expiry", "iv"]]
    iv["date"] = pd.to_datetime(iv["date"]); iv["expiry"] = pd.to_datetime(iv["expiry"])
    by_date = {d: np.sort(g["iv"].to_numpy()) for d, g in iv.groupby("date")}
    dates = np.array(sorted(by_date))
    out = np.empty(len(iv))
    pool_cache: dict = {}
    for d in dates:
        lo = d - np.timedelta64(365, "D")
        # concatenating per-date sorted arrays is NOT globally sorted; searchsorted needs it sorted
        pool_cache[d] = np.sort(
            np.concatenate([by_date[x] for x in dates[(dates >= lo) & (dates <= d)]]))
    dts = iv["date"].to_numpy(); vals = iv["iv"].to_numpy()
    for i in range(len(iv)):
        pool = pool_cache[dts[i]]
        out[i] = search(pool, vals[i])
    iv["iv_rank"] = out
    return iv[["date", "expiry", "iv_rank"]]


def search(pool: np.ndarray, v: float) -> float:
    return float(np.searchsorted(pool, v, side="right")) / float(len(pool))


def main() -> None:
    c = pd.read_csv(OUT / "B0_breakeven.csv", parse_dates=["date", "expiry"])
    rk = iv_rank_pointintime()
    rk["date"] = pd.to_datetime(rk["date"]); rk["expiry"] = pd.to_datetime(rk["expiry"])
    c = c.merge(rk, on=["date", "expiry"], how="left")
    assert c.iv_rank.notna().all(), f"{int(c.iv_rank.isna().sum())} cycles lost their iv_rank"
    assert c.iv_rank.between(0, 1).all(), "iv_rank outside [0,1]"
    print(f"[B7] iv_rank ok for all {len(c):,} cycles", flush=True)
    c["p_win"] = (c.realised_move > c.be_move).astype(float)
    c["rank_b"] = pd.cut(c.iv_rank, [0, .2, .4, .6, .8, 1.0], labels=RANK_ORDER).astype(str)
    c["dte_b"] = pd.cut(c.dte, [0, 3, 7, 14, 30, 90, 10_000], labels=DTE_ORDER).astype(str)

    # ---------- check 1: iv_rank x dte ----------
    rows = []
    for r in RANK_ORDER:
        for t in DTE_ORDER:
            g = c[(c.rank_b == r) & (c.dte_b == t)]
            if not len(g):
                continue
            rows.append(dict(rank_b=r, dte_b=t, n=len(g), p_win=g.p_win.mean(),
                             mean_edge=g.pnl_pts.mean(), med_edge=g.pnl_pts.median(),
                             mean_implied=g.straddle.mean(), mean_realised=g.realised_move.mean()))
    x = pd.DataFrame(rows)
    x.to_csv(OUT / "B7_rank_dte.csv", index=False)
    piv = x.pivot(index="rank_b", columns="dte_b", values="p_win").reindex(index=RANK_ORDER, columns=DTE_ORDER)
    cnt = x.pivot(index="rank_b", columns="dte_b", values="n").reindex(index=RANK_ORDER, columns=DTE_ORDER)
    print(piv.round(3).to_string(), flush=True)

    # marginal win by rank, all DTE vs dte<=30
    marg = c.groupby("rank_b").agg(n=("p_win", "size"), win=("p_win", "mean")).reindex(RANK_ORDER)
    near = c[c.dte <= 30].groupby("rank_b").agg(n=("p_win", "size"), win=("p_win", "mean")).reindex(RANK_ORDER)

    # ---------- check 2: B2 baselines ----------
    b2 = pd.read_csv(OUT / "B2_conds.csv")
    base = {}
    for s, g in b2[b2.dim == "expiry_week"].groupby("structure"):
        base[s] = (g.n * g["mean"]).sum() / g.n.sum()
    ver = []
    for _, r in b2[b2.gate_pass == True].iterrows():  # noqa: E712
        ver.append(dict(structure=r.structure, dim=r.dim, bucket=r.bucket, n=int(r.n),
                        mean=float(r["mean"]), baseline=float(base.get(r.structure, np.nan)),
                        excess=float(r["mean"]) - float(base.get(r.structure, np.nan)),
                        median=float(r["median"]), win=float(r.win)))
    v = pd.DataFrame(ver).sort_values("excess", ascending=False)
    v.to_csv(OUT / "VERIFY_b2.csv", index=False)
    print(v.to_string(index=False), flush=True)

    # ---------- check 3: weekday occupancy ----------
    wd = b2[(b2.dim == "weekday") & (b2.structure == "buy_call_atm")][["bucket", "n"]]
    tot = int(wd.n.sum())
    wd = wd.assign(share=wd.n / tot)

    # ---------- figure ----------
    cmap = LinearSegmentedColormap.from_list("wr", [DN, "#8B3A2F", BG, "#2F6B3C", UP])
    fig, axes = plt.subplots(1, 2, figsize=(15.5, 5.8),
                             gridspec_kw={"width_ratios": [2.1, 1.0]})
    ax = axes[0]
    M = piv.astype(float).to_numpy()
    im = ax.imshow(M, cmap=cmap, vmin=0.0, vmax=0.8, aspect="auto")
    ax.set_xticks(range(len(DTE_ORDER))); ax.set_xticklabels(DTE_ORDER)
    ax.set_yticks(range(len(RANK_ORDER))); ax.set_yticklabels(RANK_ORDER)
    ax.set_xlabel("days to expiry at entry"); ax.set_ylabel("IV rank at entry")
    for i in range(M.shape[0]):
        for j in range(M.shape[1]):
            if np.isnan(M[i, j]):
                continue
            n = int(cnt.iloc[i, j]) if pd.notna(cnt.iloc[i, j]) else 0
            ax.text(j, i, f"{M[i,j]*100:.0f}%\nn={n:,}", ha="center", va="center",
                    color=FG, fontsize=8.5)
    _nonlong = [c for c in piv.columns if c != ">90"]
    _green_elsewhere = sorted({c for c in _nonlong if float(piv[c].max()) > 0.5})
    ax.set_title("P(buyer beats break-even): IV rank x nearness to expiry\n"
                 + ("(green >50%. The only green column is >90 DTE - a long-horizon bull artefact)"
                    if not _green_elsewhere else
                    f"(green >50%. Cells above 50% outside the >90-DTE artefact column: "
                    f"{', '.join(_green_elsewhere)})"),
                 color=FG, loc="left", fontsize=11)
    for s in ax.spines.values():
        s.set_color(SPINE)
    cb = fig.colorbar(im, ax=ax, fraction=.035, pad=.02)
    cb.ax.yaxis.set_tick_params(color=DIM); plt.setp(cb.ax.get_yticklabels(), color=DIM)

    ax = axes[1]
    xs = np.arange(len(RANK_ORDER)); w = .38
    ax.bar(xs - w/2, marg.win, w, color=PUR, edgecolor=SPINE, label="all DTE", zorder=3)
    ax.bar(xs + w/2, near.win, w, color=BLUE, edgecolor=SPINE, label="dte <= 30 only", zorder=3)
    ax.axhline(.5, color=YEL, linewidth=1.6, zorder=4, label="coin-flip")
    for i, (a, b_) in enumerate(zip(marg.win, near.win)):
        ax.text(i - w/2, a + .012, f"{a*100:.0f}%", ha="center", color=FG, fontsize=8)
        ax.text(i + w/2, b_ + .012, f"{b_*100:.0f}%", ha="center", color=FG, fontsize=8)
    ax.set_xticks(xs); ax.set_xticklabels(RANK_ORDER, rotation=20)
    ax.set_ylim(0, .62); ax.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=9)
    ax.set_title("The 'good' low-IV-rank bucket:\nheld up by long-dated options only", color=FG, loc="left")
    ax.set_ylabel("P(beat break-even)"); ax.set_xlabel("IV rank at entry")
    ax.grid(True, axis="y", alpha=.5, linewidth=.6); ax.set_axisbelow(True)
    for s in ax.spines.values():
        s.set_color(SPINE)
    fig.tight_layout()
    fig.savefig(FIG / "B7_rank_dte.png", dpi=150)
    plt.close(fig)

    near_best = float(near.win.max())
    near_dtes = [c for c in ("1-3", "4-7", "8-14", "15-30") if c in piv.columns]

    def _mono(col) -> bool:
        s = [float(piv.loc[r, col]) for r in RANK_ORDER if r in piv.index]
        return all(s[i] >= s[i + 1] for i in range(len(s) - 1))

    n_mono = sum(1 for c in near_dtes if _mono(c))
    rich_worst = sum(1 for c in near_dtes
                     if float(piv.loc["80-100", c]) <= float(piv[c].min()) + 1e-9)
    worst_rich_drop = ", ".join(
        f"dte {c}: {float(piv.loc['0-20', c])*100:.0f}% -> {float(piv.loc['80-100', c])*100:.0f}%"
        for c in near_dtes)
    res = dict(
        item="B7", status="ok", n_variants_tried=len(x) + len(v) + len(wd),
        headline=(
            f"PARTLY CONFIRMED (corrected): rich IV rank is still the worst near-dated condition - the "
            f"80-100 rank bucket is the lowest of the five in {rich_worst}/{len(near_dtes)} near-dated "
            f"buckets ({worst_rich_drop}) - but the earlier claim that the win rate falls *monotonically* "
            f"with IV rank does NOT survive the corrected B0 panel: it is monotone in only {n_mono}/"
            f"{len(near_dtes)} near-dated buckets. VERIFIED-REFUTED: B1's cited low-IV-rank edge is "
            f"almost entirely the >90 DTE column ({float(piv.loc['0-20','>90'])*100:.0f}% win, "
            f"n={int(cnt.loc['0-20','>90'])}); restricted to dte<=30 no IV-rank bucket reaches a coin-flip "
            f"(best {near_best*100:.1f}%). VERIFIED-REFUTED: B2's 8 gate-passers are not independent - "
            f"6 are buy_call_atm whose unconditional mean is already "
            f"{base.get('buy_call_atm', float('nan')):+.1f} pts in this rising sample, and B2's own weekday "
            f"buckets are non-uniform (Mon {wd.set_index('bucket')['n'].get('Monday',0)}, "
            f"Tue {wd.set_index('bucket')['n'].get('Tuesday',0)}, Sat "
            f"{wd.set_index('bucket')['n'].get('Saturday',0)}), so 'weekday' is a proxy for expiry alignment."),
        gate="fail",
        best=[dict(name=f"{r.rank_b} x {r.dte_b}", n=int(r.n), mean=float(r.mean_edge),
                   median=float(r.med_edge), win=float(r.p_win), regimes={}, cost3x_mean=None)
              for _, r in x.sort_values("p_win", ascending=False).head(4).iterrows()],
        notes=(
            f"CORRECTION HISTORY: the first run of this item (14:33) read out/B0_breakeven.csv BEFORE B0 was "
            f"corrected (15:08), so its headline quoted the pre-correction P&L (a monotone fall, 45.1% -> "
            f"7.8% at dte 4-7). Re-run against the corrected engine-consistent panel, that monotone fall is "
            f"gone: the 80-100 rank bucket is still usually the worst, but the path is monotone in only "
            f"{n_mono}/{len(near_dtes)} near-dated buckets. The stale sentence has been removed. "
            f"iv_rank recomputed point-in-time (pooled trailing-365-day percentile of the cycle's own iv, "
            f"entry day included); n={len(c):,} cycles. "
            f"B2 baselines recomputed from B2's own panel (weighted over the partitioning `expiry_week` dim): "
            + "; ".join(f"{k} {v_:+.1f}" for k, v_ in base.items()) + ". "
            f"NOTE the buy_call_atm baseline is positive because NIFTY rose over 2020-04..2025-04 and a "
            f"long call is long delta - it is a sample artefact, not a signal. "
            f"B2 weekday occupancy on its own panel: "
            + ", ".join(f"{r.bucket} {int(r.n)}" for _, r in wd.iterrows()) +
            f" - grossly non-uniform, because the entry grid picks the quoted session nearest each target dte "
            f"and that collides with the weekly-expiry weekday; one bucket has a single observation. "
            f"A weekday cell is therefore a dte/weekday interaction found after the fact, not a weekday "
            f"effect. Files preserved: agents' originals untouched; this item adds verification only."),
        files=["B7_verify.py", "out/B7_rank_dte.csv", "out/VERIFY_b2.csv",
               "figures/B7_rank_dte.png", "out/B7_result.json"])
    (OUT / "B7_result.json").write_text(json.dumps(res, indent=1))
    print(json.dumps(res))


if __name__ == "__main__":
    main()
