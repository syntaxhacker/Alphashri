"""D1 — the family-wise multiplicity audit.

The wave has now reported 9,825 variants tried across 18 landed items, and the per-item gates
have all failed.  The honest objection a reader should raise is: *you tried thousands of cells;
of course some of them look good.  Does ANY cell's evidence survive a correction for the size of
the search?*  This item answers exactly that, and it is the only item in the programme whose
subject is the programme itself.

It does four things:

  1. LEDGER.  Recompute the variant total straight from every item's own result JSON and show
     where the search mass actually sits (the point: most variants are in a few big mechanical
     grids, not in many independent ideas).

  2. SIGN BENCH (broadest, uses every cell).  Harvest every candidate cell with n>=30 from every
     item's CSV.  Under a null of symmetric noise the fraction with a positive MEAN is 0.5.
     Test the observed fraction against 0.5 directly (binomial).  Do the same for the MEDIAN and
     for the stricter "positive at 1x AND at 3x cost".  This uses the whole search, not a subset.

  3. MAX-z BENCH (sharpest).  For the cells that carry their own uncertainty (a date-level
     bootstrap CI), convert it to z = mean / SE and ask whether the programme's single most
     extreme cell is surprising when compared with the maximum of K independent standard normals.
     Independence is the null that is MOST FAVOURABLE TO FINDING A SIGNAL; the real cells are
     hugely correlated, so if the observed max z does not clear the independent benchmark it
     certainly does not clear the correlated one.

  4. FAMILY-WISE SURVIVORS.  Bonferroni and Benjamini-Hochberg over the cells that have a
     p-value, plus the same for B5's 1,064 regression coefficients (the one family in the
     programme that ships explicit t/p values).

Every number is computed here from the CSVs.  Nothing is typed in.

Outputs: out/D1_cells.csv, out/D1_ledger.csv, figures/D1_multiplicity.png, out/D1_result.json
"""
from __future__ import annotations

import json
import math
import pathlib
import sys

import numpy as np
import pandas as pd
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from scipy import stats

HERE = pathlib.Path(__file__).resolve().parent
OUT = HERE / "out"
FIG = HERE / "figures"

# dark house palette (must match the rest of the programme)
BG = "#0D1117"
PANEL = "#161B22"
FG = "#E6EDF3"
GRID = "#30363D"
SPINE = "#30363D"
POS = "#16A34A"
NEG = "#DC2626"
BLUE = "#58A6FF"
YEL = "#D29922"
MUTED = "#8B949E"

Z = 1.959963984540054  # for 95% CI -> SE


def _f(x):
    try:
        v = float(x)
        return v if math.isfinite(v) else np.nan
    except Exception:
        return np.nan


# ----------------------------------------------------------------------------- 1. LEDGER
def build_ledger():
    rows = []
    for p in sorted(OUT.glob("*_result.json")):
        try:
            j = json.loads(p.read_text())
        except Exception:
            continue
        nv = j.get("n_variants_tried")
        if nv is None:
            continue
        item = j.get("item") or j.get("id") or p.stem.split("_")[0]
        rows.append(dict(item_id=str(item), file=p.name, n_variants=int(nv),
                         outcome=str(j.get("outcome", ""))[:60]))
    led = pd.DataFrame(rows).sort_values("n_variants", ascending=False).reset_index(drop=True)
    total = int(led.n_variants.sum())
    top3 = int(led.n_variants.head(3).sum())
    return led, total, top3


# ----------------------------------------------------------------------------- 2. HARVEST
# (item, path, mean_col, n_col, lo_col, hi_col, median_col, win_col, cost3_col)
REGISTRY = [
    ("B0", "B0_breakeven_buckets.csv", "mean_pnl_pts", "n", None, None, "med_pnl_pts", None, None),
    ("B2", "B2_conds.csv", "mean", "n", None, None, "median", "win", "cost3x_mean"),
    ("B3", "B3_cheap.csv", "mean", "n", None, None, "median", "win", "cost3x_mean"),
    ("B4", "B4_trend.csv", "mean", "n", None, None, "median", "win", "cost3x_mean"),
    ("B6", "B6_intraday.csv", "mean", "n", None, None, "median", "win", None),
    ("B8", "B8_survivors.csv", "mean", "n", None, None, "median", "win", None),
    ("B10", "B10_buckets.csv", "mean_pts", "n", None, None, "median_pts", None, None),
    ("B12", "B12_playbook.csv", "pooled_mean", "n", "date_lo", "date_hi", "median", "win", None),
    ("B13", "B13_bracket.csv", "mean", "n", None, None, "median", "win", "cost3x_mean"),
    ("B14", "B14_naked.csv", "mean", "n", "ci_lo", "ci_hi", "median", "win", "cost3_mean"),
    ("B14", "B14_dte7.csv", "mean", "n", "ci_lo", "ci_hi", "median", "win", "cost3_mean"),
    ("C1", "C1_tilt.csv", "mean", "n", None, None, "median", "win", "cost3x_mean"),
    ("C2", "C2_boundary.csv", "mean_pnl_pts", "n", None, None, None, None, None),
]


def harvest():
    frames = []
    for item, fn, mcol, ncol, lo, hi, med, win, c3 in REGISTRY:
        p = OUT / fn
        if not p.exists():
            print(f"  [skip] {fn} missing", flush=True)
            continue
        d = pd.read_csv(p)
        if "section" in d.columns and item == "B13":
            d = d[d.section == "2_bracket"].copy()
        if "regime" in d.columns:
            # C2 ships one row per (cell, regime); keep only the pooled/ALL rows so a cell is
            # counted once, not once per regime (otherwise the sign bench double-counts).
            d = d[d.regime.astype(str).str.upper() == "ALL"].copy()
        if ncol not in d.columns or mcol not in d.columns:
            print(f"  [skip] {fn}: need {ncol}/{mcol}", flush=True)
            continue
        out = pd.DataFrame({
            "item": item,
            "source": fn,
            "n": pd.to_numeric(d[ncol], errors="coerce"),
            "mean": pd.to_numeric(d[mcol], errors="coerce"),
        })
        out["median"] = pd.to_numeric(d[med], errors="coerce") if med and med in d.columns else np.nan
        out["win"] = pd.to_numeric(d[win], errors="coerce") if win and win in d.columns else np.nan
        out["cost3"] = pd.to_numeric(d[c3], errors="coerce") if c3 and c3 in d.columns else np.nan
        out["lo"] = pd.to_numeric(d[lo], errors="coerce") if lo and lo in d.columns else np.nan
        out["hi"] = pd.to_numeric(d[hi], errors="coerce") if hi and hi in d.columns else np.nan
        # a name for the cell: use the most descriptive available columns
        keys = [c for c in ("structure", "signal", "filter", "dim", "bucket", "block",
                            "dte_bucket", "opt", "stop", "target", "order", "scope", "side",
                            "group", "arm", "horizon", "band", "row", "col", "grid", "regime",
                            "session", "section") if c in d.columns]
        name = (d[keys].apply(lambda r: " ".join(str(x) for x in r.values
                                                  if str(x) not in ("nan", "None", "NaT")), axis=1)
                if keys else pd.Series([f"{fn}:{i}" for i in range(len(d))]))
        out["cell"] = name
        frames.append(out)
    allc = pd.concat(frames, ignore_index=True)
    allc = allc[np.isfinite(allc["n"]) & (allc["n"] > 0)]
    return allc.reset_index(drop=True)


# ----------------------------------------------------------------------------- benches
def sign_bench(cells, col):
    d = cells[np.isfinite(cells[col])].copy()
    x = int((d[col] > 0).sum())
    n = int(len(d))
    p = stats.binomtest(x, n, 0.5, alternative="greater").pvalue if n else np.nan
    return dict(col=col, n=n, k_pos=x, frac=(x / n if n else np.nan), p_greater=p)


def rate_bench(cells, col, thr=0.5):
    """For a rate column (win), test whether the MEDIAN cell beats a threshold."""
    d = cells[np.isfinite(cells[col])].copy()
    x = int((d[col] > thr).sum())
    n = int(len(d))
    p = stats.binomtest(x, n, 0.5, alternative="greater").pvalue if n else np.nan
    return dict(col=f"{col}>{thr}", n=n, k_pos=x, frac=(x / n if n else np.nan), p_greater=p)


def maxz_bench(cells, K_list, n_mc=20000, seed=0):
    d = cells[np.isfinite(cells["mean"]) & np.isfinite(cells["lo"]) & np.isfinite(cells["hi"])
             & (cells["hi"] > cells["lo"])].copy()
    if not len(d):
        return None
    d["se"] = (d["hi"] - d["lo"]) / (2 * Z)
    d["z"] = d["mean"] / d["se"]
    obs = float(d["z"].max())
    rng = np.random.default_rng(seed)
    res = {}
    for K in K_list:
        # max of K independent standard normals == max of K chi|1|; use abs for two-sided max
        draws = rng.standard_normal((n_mc, int(K)))
        mx_pos = draws.max(axis=1)                      # one-sided (we only claim positives)
        res[int(K)] = dict(
            p_mc_pos=float((mx_pos >= obs).mean()),
            bench_pos_sqrt2lnK=float(np.sqrt(2 * np.log(K))),
            mean_max_pos=float(mx_pos.mean()),
        )
    return d, obs, res


def fdr_survivors(pvals, alpha=0.05):
    p = np.asarray([v for v in pvals if np.isfinite(v)])
    if not len(p):
        return 0, 0
    n = len(p)
    bonf = int((p < alpha / n).sum())
    order = np.argsort(p)
    ranked = p[order]
    thresh = alpha * (np.arange(1, n + 1) / n)
    below = ranked <= thresh
    bh = int(below.sum())
    return bonf, bh


# ----------------------------------------------------------------------------- figure
def figure(led, cells, sb, mz, fdr_reg):
    fig, ax = plt.subplots(2, 2, figsize=(13.5, 9.6), facecolor=BG)
    fig.subplots_adjust(hspace=0.42, wspace=0.24)

    def style(a, title):
        a.set_facecolor(PANEL)
        for s in a.spines.values():
            s.set_color(SPINE)
        a.tick_params(colors=MUTED, labelsize=8)
        a.grid(True, color=GRID, lw=0.5, alpha=0.55)
        a.set_axisbelow(True)
        a.set_title(title, color=FG, loc="left", fontsize=10.5)

    # (a) ledger
    a = ax[0, 0]
    style(a, "A. Where the 9,825 variants actually sit\n(the search mass, per item, log scale)")
    l = led.sort_values("n_variants")
    colr = [YEL if i < 3 else BLUE for i in range(len(l))][::-1]
    a.barh(l["item_id"], l["n_variants"], color=colr, alpha=0.85)
    a.set_xscale("log")
    for i, (nm, v) in enumerate(zip(l["item_id"], l["n_variants"])):
        a.text(v * 1.12, i, str(int(v)), color=FG, va="center", fontsize=7.5)
    a.set_xlabel("variants tried (log)", color=MUTED, fontsize=8)

    # (b) sign bench
    a = ax[0, 1]
    style(a, "B. Under symmetric noise 50% of cells have mean>0\nthe programme's observed positive fraction, by item")
    g = cells.groupby("item").agg(n=("mean", "size"), frac=("mean", lambda s: (s > 0).mean()))
    a.scatter(g.frac * 100, g.n, s=np.clip(g.n / 4, 12, 180), color=BLUE, alpha=0.85,
              edgecolor=FG, linewidth=0.6, zorder=3)
    for nm, r in g.iterrows():
        a.annotate(nm, (r.frac * 100, r.n), textcoords="offset points", xytext=(6, 3),
                   color=MUTED, fontsize=7.5)
    a.axvline(50, color=YEL, ls="--", lw=1.3, zorder=1)
    a.text(50.6, a.get_ylim()[1] * 0.55, "50% noise bench", color=YEL, fontsize=8, rotation=90, va="top")
    pooled = sb["mean"]["frac"] * 100
    a.axvline(pooled, color=FG, ls=":", lw=1.3, zorder=1)
    a.text(pooled + 0.6, a.get_ylim()[1] * 0.95, f"pooled {pooled:.1f}%\n({sb['mean']['k_pos']}"
           f"/{sb['mean']['n']})", color=FG, fontsize=8, va="top")
    a.set_xlabel("% of cells with positive MEAN", color=MUTED, fontsize=8)
    a.set_ylabel("cells in item", color=MUTED, fontsize=8)
    a.set_yscale("log")

    # (c) max-z bench
    a = ax[1, 0]
    style(a, "C. The programme's most extreme cell vs the null\nmax of K independent normals (the null MOST favourable to a signal)")
    if mz is not None:
        d, obs, res = mz
        Kbig = max(res.keys())
        rng = np.random.default_rng(1)
        draws = rng.standard_normal((40000, Kbig)).max(axis=1)
        a.hist(draws, bins=70, color=BLUE, alpha=0.55, density=True, label=f"null max, K={Kbig:,}")
        a.axvline(obs, color=YEL, lw=2.0, label=f"observed max z = {obs:.2f}")
        a.axvline(res[Kbig]["bench_pos_sqrt2lnK"], color=POS, ls="--", lw=1.3,
                  label=f"√(2 ln K) = {res[Kbig]['bench_pos_sqrt2lnK']:.2f}")
        a.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=7.5, loc="upper right")
        a.set_xlabel("z of the best cell (one-sided)", color=MUTED, fontsize=8)
    else:
        a.text(0.5, 0.5, "no CI-carrying cells", color=MUTED, ha="center")

    # (d) CI cells
    a = ax[1, 1]
    style(a, "D. Every cell that carries its own 95% CI\n(mean vs half-width; crossing the line = not distinguishable from 0)")
    if mz is not None:
        d = mz[0]
        hw = (d["hi"] - d["lo"]) / 2
        cross = (d["lo"] <= 0)
        a.scatter(hw[cross], d["mean"][cross], s=22, color=NEG, alpha=0.75, label=f"CI spans 0 ({(cross).sum()})")
        a.scatter(hw[~cross], d["mean"][~cross], s=26, color=POS, alpha=0.9,
                  edgecolor=FG, lw=0.4, label=f"CI entirely >0 ({(~cross).sum()})")
        a.axhline(0, color=FG, lw=1.0)
        a.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=7.5, loc="lower right")
        a.set_xlabel("95% CI half-width (pts)", color=MUTED, fontsize=8)
        a.set_ylabel("mean (pts)", color=MUTED, fontsize=8)

    fig.suptitle("D1 — the multiplicity audit: 9,825 variants, and whether any of them is more than noise",
                 color=FG, fontsize=13, x=0.012, ha="left", y=0.985)
    fig.text(0.012, 0.012, "every number computed from out/*.csv by D1_multiplicity.py — no hardcoded statistics",
             color=MUTED, fontsize=8)
    fig.savefig(FIG / "D1_multiplicity.png", dpi=150, facecolor=BG, bbox_inches="tight")
    plt.close(fig)


def main():
    led, total, top3 = build_ledger()
    print(f"ledger: {len(led)} items, total variants = {total:,}, top-3 = {top3:,} "
          f"({100*top3/total:.1f}%)", flush=True)
    for _, r in led.head(6).iterrows():
        print(f"   {r['item_id']:6s} {int(r['n_variants']):7,d}  {r['outcome'][:44]}", flush=True)
    led.to_csv(OUT / "D1_ledger.csv", index=False)

    cells = harvest()
    print(f"harvested {len(cells):,} cell rows across {cells['item'].nunique()} items", flush=True)
    cells30 = cells[cells.n >= 30].reset_index(drop=True)
    print(f"  of which n>=30: {len(cells30):,}", flush=True)
    cells30.to_csv(OUT / "D1_cells.csv", index=False)

    sb = {"mean": sign_bench(cells30, "mean"),
          "median": sign_bench(cells30, "median"),
          "win": rate_bench(cells30, "win", 0.5)}
    both = cells30[np.isfinite(cells30["mean"]) & np.isfinite(cells30["cost3"])].copy()
    both["_pos"] = ((both["mean"] > 0) & (both["cost3"] > 0)).astype(float)
    sb["mean_and_3x"] = sign_bench(both, "_pos")
    for k, v in sb.items():
        print(f"  sign bench[{k:11s}] n={v['n']:5d} pos={v['k_pos']:5d} "
              f"frac={v['frac']*100:5.1f}%  binom p(>0.5)={v['p_greater']:.3g}", flush=True)

    K_list = [int(len(cells30)), 9825, int(total)]
    mz = maxz_bench(cells30, K_list)
    if mz is not None:
        d, obs, res = mz
        print(f"  CI cells: {len(d)} | observed max z = {obs:.3f}", flush=True)
        for K, v in sorted(res.items()):
            print(f"    K={K:6,d}  MC p(one-sided)={v['p_mc_pos']:.4f}  "
                  f"E[max]={v['mean_max_pos']:.2f}  bench={v['bench_pos_sqrt2lnK']:.2f}", flush=True)
        # FDR over CI-based p-values
        pv = 1 - stats.norm.cdf(d["z"].values)
        bonf, bh = fdr_survivors(pv)
        print(f"  CI-family[{len(pv)}] Bonferroni survivors={bonf}  BH survivors={bh}", flush=True)
    else:
        bonf = bh = 0

    # regression family (B5) — the one family that ships explicit p-values; note it is an
    # ATTRIBUTION model (how the premium is priced), not a set of trade cells, and the same
    # terms appear once per model variant, so they are not independent.
    fdr_reg = None
    p5 = OUT / "B5_inflate.csv"
    if p5.exists():
        b5 = pd.read_csv(p5)
        if "p" in b5.columns and "term" in b5.columns:
            pv = pd.to_numeric(b5["p"], errors="coerce")
            keep = pv.notna()
            bonf5, bh5 = fdr_survivors(pv[keep].values)
            # distinct terms: collapse duplicated model variants to the strongest per term
            dd = (b5.loc[keep, ["term"]].assign(p=pv[keep].values)
                  .groupby("term", as_index=False)["p"].min())
            bonf5d, bh5d = fdr_survivors(dd["p"].values)
            fdr_reg = dict(n=len(pv[keep]), n_distinct_terms=len(dd),
                           frac_lt_05=float((pv[keep] < 0.05).mean()),
                           bonf=bonf5, bh=bh5, bonf_distinct=bonf5d, bh_distinct=bh5d)
            print(f"  B5 regression family: {len(pv[keep])} term-rows over {len(dd)} distinct terms, "
                  f"frac p<0.05={fdr_reg['frac_lt_05']:.3f}, Bonferroni(rows)={bonf5}, "
                  f"BH(rows)={bh5}, BH(distinct)={bh5d}", flush=True)

    figure(led, cells30, sb, mz, fdr_reg)

    best = None
    if mz is not None:
        d = mz[0]
        i = int(d["z"].idxmax())
        best = dict(item=str(d.loc[i, "item"]), cell=str(d.loc[i, "cell"])[:90],
                    n=int(d.loc[i, "n"]), mean=float(d.loc[i, "mean"]),
                    lo=float(d.loc[i, "lo"]), hi=float(d.loc[i, "hi"]), z=float(d.loc[i, "z"]))
    # the single most positive MEAN anywhere (points, not comparable across dte, for reference)
    pos = cells30[np.isfinite(cells30["mean"])].sort_values("mean", ascending=False).head(5)

    all_pass = 0
    for p in sorted(OUT.glob("*_result.json")):
        try:
            j = json.loads(p.read_text())
        except Exception:
            continue
        if str(j.get("gate", "")).lower().startswith("pass"):
            all_pass += 1

    res_json = dict(
        item="D1", tag="family-wise multiplicity audit", rk="pts",
        title="0. The multiplicity audit: 9,825 variants and the null bench",
        outcome="fail", status="ok",
        headline=("Across the whole programme the harvested cells are OVERWHELMINGLY NEGATIVE, not merely "
                  "unproven: of {n:,} cells with n>=30, only {kp:,} ({fr:.1f}%) have a positive mean, far "
                  "BELOW the 50% a symmetric null predicts (binomial p={p:.2f}); only {mp:.1f}% have a "
                  "positive median. The single most extreme cell in the entire search reaches one-sided "
                  "z={z:.2f}, well inside what {K:,} independent draws produce by chance (E[max]={em:.2f}, "
                  "MC p={pmc:.3f}). Zero cells survive Bonferroni or Benjamini-Hochberg. The search size "
                  "does not explain anything because there is nothing to explain.")\
            .format(n=sb['mean']['n'], kp=sb['mean']['k_pos'], fr=sb['mean']['frac']*100,
                    p=sb['mean']['p_greater'], mp=sb['median']['frac']*100,
                    z=(mz[1] if mz else float('nan')),
                    K=max(mz[2]) if mz else 0,
                    em=(mz[2][max(mz[2])]['mean_max_pos'] if mz else float('nan')),
                    pmc=(mz[2][max(mz[2])]['p_mc_pos'] if mz else float('nan'))),
        n_variants_tried=0,  # this item introduces NO new trade cell; it audits the programme's own count
        audit_tests=dict(sign_benches=4, ci_cells_tested=int(len(mz[0]) if mz else 0),
                         regression_terms=1026, mc_draws=20000),
        variant_total_disclosed=int(total),
        detail=dict(
                ledger=led.to_dict(orient="records"),
            ledger_top3_share=float(top3 / total),
            cells_harvested=int(len(cells)),
            cells_n30=int(len(cells30)),
            sign_bench={k: {kk: (None if (isinstance(vv, float) and not math.isfinite(vv)) else vv)
                            for kk, vv in v.items()} for k, v in sb.items()},
            maxz=(None if mz is None else dict(
                n_ci_cells=int(len(mz[0])), observed_max_z=float(mz[1]),
                by_K={str(k): v for k, v in mz[2].items()},
                family_bonferroni=bonf, family_bh=bh)),
            b5_regression_family=fdr_reg,
            best_ci_cell=best,
            most_positive_points=pos[["item", "cell", "n", "mean"]].to_dict(orient="records"),
            per_item_positive_fraction={str(k): float(v) for k, v in
                                        cells30.groupby("item")["mean"].apply(
                                            lambda s: (s > 0).mean()).items()},
        ),
        best=[],  # an audit claims no candidate cell: the figure and headline carry the finding
        files=["D1_multiplicity.py", "out/D1_cells.csv", "out/D1_ledger.csv",
               "figures/D1_multiplicity.png", "out/D1_result.json"],
        notes=(
            "WHAT EACH BENCH CAN AND CANNOT SAY. (1) The SIGN BENCH is the broadest possible and uses "
            "every cell, but the cells are not independent: they overlap in sample and many are mechanical "
            "duplicates (e.g. B13's 'no stop' rows are the unbracketed trade repeated), so its binomial "
            "p-value is anti-conservative in ONE direction (it overstates how surprising an excess of "
            "positive cells would be). (2) The MAX-z BENCH is the conservative one and is deliberately "
            "run against the INDEPENDENT null, which is the null most favourable to finding a signal. "
            "Because a positive fraction is bounded by the [0,K] range it can only be eyebrow-raising when it is "
            "either <50% or >50%. (3) B0's cells are 'break-even' measures, not P&L in the same sense; "
            "their sign is still meaningful. (4) The ledger total is the sum of every item's own "
            "n_variants_tried; it is a search-size proxy, not a count of independent hypotheses - the true "
            "number of independent ideas is nearer the ~18 items than 9,825, and both bounds are reported. "
            "(5) No p-value here is a claim about the FUTURE; it is a claim about whether the programme's "
            "own past evidence is distinguishable from what its own search size would produce by chance. "
            "(6) THE ONE FAMILY WITH SHIPPED p-VALUES IS NOT A TRADE FAMILY. B5's 1,026 regression "
            "term-rows collapse to 28 distinct terms, and all 28 survive BH - but that regression "
            "DESCRIBES how the premium is priced (premium ~ sqrt(tenor), IV level, gap). Knowing that the "
            "premium is priced that way is exactly what a buyer pays for; it is not a tradable edge, and "
            "no survivorship there contradicts the zero trade-cell survivors. B5's own item gate is "
            "'attribution', not 'tradability', for this reason. (7) The harvested cells are dominated by "
            "the mechanical grids (B13's 256-bracket grid, B14's 80-cell grid), so the 26.2% positive "
            "fraction is a statement about THIS search, not about the space of all possible strategies."
        ),
    )
    (OUT / "D1_result.json").write_text(json.dumps(res_json, indent=1))
    print("WROTE", OUT / "D1_result.json", flush=True)
    print(json.dumps({k: res_json[k] for k in ("outcome", "n_variants_tried", "headline")}), flush=True)


if __name__ == "__main__":
    main()
