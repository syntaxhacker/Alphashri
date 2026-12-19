"""Generate the MNQ pattern-research analysis figures (visualization lane 2).

Reads only lane artifacts under the mnq-pattern-research artifact directory and
writes PNGs + manifest.json under reports/MNQ_PATTERN_RESEARCH/figures/analysis/.

Units are labelled explicitly in every figure: "%" is percent of entry price for
a single trade, "pp" is percentage points of edge (pattern minus baseline), and
"bp" is basis points of edge (100 bp = 1 pp = 0.01%).
"""
from __future__ import annotations

import json
import os
from pathlib import Path

import numpy as np
import pandas as pd
import matplotlib.pyplot as plt
from matplotlib.gridspec import GridSpec
from matplotlib.lines import Line2D
from matplotlib.ticker import FuncFormatter

from fig_style import (
    apply_style, style_ax, zero_line, sign_color, pretty, footnote,
    BG, PANEL, GRID, TEXT, MUTED, GREEN, RED, AMBER, TEAL, BLUE, PURPLE,
    ORANGE, PINK, GRAY, TF_COLORS,
)

ART = Path(os.environ.get(
    "MNQ_ARTIFACTS", "/workspaces/test-rag/.agent-artifacts/mnq-pattern-research"))
ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "figures" / "analysis"
OUT.mkdir(parents=True, exist_ok=True)

MANIFEST: list[dict] = []


def read(rel: str, **kw) -> pd.DataFrame:
    return pd.read_csv(ART / rel, **kw)


def save(fig, name: str) -> None:
    path = OUT / name
    fig.savefig(path, dpi=170, bbox_inches="tight", facecolor=fig.get_facecolor())
    plt.close(fig)
    print(f"wrote {path}")


def entry(file: str, title: str, caption: str, alt: str, section: str) -> None:
    MANIFEST.append({
        "file": f"figures/analysis/{file}",
        "title": title,
        "caption": caption,
        "alt": alt,
        "section": section,
    })


def ci95(std: pd.Series, n: pd.Series) -> pd.Series:
    return 1.96 * std / np.sqrt(n.clip(lower=1))


def pfmt(p) -> str:
    if p is None or not np.isfinite(p):
        return "p=n/a"
    if p < 0.0001:
        return "p<1e-4"
    return f"p={p:.3f}"


def qfmt(q) -> str:
    if q is None or not np.isfinite(q):
        return "q=n/a"
    if q < 0.001:
        return "q<0.001"
    return f"q={q:.3f}"


# =====================================================================
# 1. candlestick edges
# =====================================================================
def fig_candlestick_edges() -> None:
    d = read("candlestick-intraday/summary.csv")
    d = d[d.horizon == 10].copy()
    d["ci"] = ci95(d.std_signed_pct, d.n)
    keep = (d.n >= 10) | ((d.tf == "5m") & (d.pattern == "bullish_harami")) | \
           ((d.tf == "15m") & (d.pattern == "evening_star"))
    d = d[keep]
    tfs = ["5m", "15m", "30m", "60m"]
    fig, axes = plt.subplots(2, 2, figsize=(14, 10.6), constrained_layout=False)
    fig.subplots_adjust(hspace=0.42, wspace=0.33, top=0.9, bottom=0.1)
    for ax, tf in zip(axes.ravel(), tfs):
        s = d[d.tf == tf].sort_values("edge_vs_baseline_pct").reset_index(drop=True)
        y = np.arange(len(s))
        colors = [sign_color(v) for v in s.edge_vs_baseline_pct]
        ax.barh(y, s.edge_vs_baseline_pct, height=0.66, color=colors, alpha=0.82,
                edgecolor="none", zorder=2)
        ax.errorbar(s.edge_vs_baseline_pct, y, xerr=s.ci, fmt="none",
                    ecolor=MUTED, elinewidth=1.0, capsize=2, zorder=3)
        for i, r in s.iterrows():
            if r.perm_p_one_sided < 0.05:
                ax.text(r.edge_vs_baseline_pct + r.ci + 0.012 * np.sign(r.edge_vs_baseline_pct or 1),
                        i, "★", va="center",
                        ha="left" if r.edge_vs_baseline_pct >= 0 else "right",
                        color=AMBER, fontsize=9, zorder=4)
            if (tf == "5m" and r.pattern == "bullish_harami") or \
               (tf == "15m" and r.pattern == "evening_star"):
                ax.axhspan(i - 0.45, i + 0.45, color=AMBER, alpha=0.16, zorder=0)
                top = i == len(s) - 1
                ax.text(0.012, i - 0.40 if top else i + 0.40, "highlighted lead",
                        transform=ax.get_yaxis_transform(),
                        color=AMBER, fontsize=6.8,
                        va="top" if top else "bottom", ha="left")
        ax.set_yticks(y)
        ax.set_yticklabels([f"{pretty(p)}  n={n}" for p, n in zip(s.pattern, s.n)],
                           fontsize=7.3)
        zero_line(ax)
        nsig = int((s.perm_p_one_sided < 0.05).sum())
        ax.set_title(f"{tf}   ·   {nsig}/{len(s)} uncorrected p<0.05", loc="left")
        style_ax(ax)
        lim = float(np.nanmax(np.abs(s.edge_vs_baseline_pct) + s.ci)) * 1.32
        ax.set_xlim(-lim, lim)
    for ax in axes[1]:
        ax.set_xlabel("edge vs direction-matched baseline (pp, 10-bar hold)")
    fig.suptitle("Candlestick edges vs baseline cluster near zero",
                 fontsize=15, fontweight="bold", x=0.06, ha="left")
    fig.text(0.06, 0.945, "Per timeframe and pattern · 10-bar horizon · 1 pp = 0.01% of entry price",
             color=MUTED, fontsize=9.5, ha="left")
    footnote(fig, "Edge = pattern mean − direction-matched baseline mean (pp). "
                  "Error bars ≈ 95% CI from pattern σ/√n (baseline SE treated as negligible). "
                  "★ = uncorrected one-sided permutation p<0.05. With 12 patterns × 4 TFs × 3 horizons = 144 tests, "
                  "≈7 stars are expected by chance. Source: candlestick-intraday/summary.csv.", y=0.012)
    save(fig, "candlestick_edges.png")
    entry("candlestick_edges.png",
          "Candlestick edges vs baseline by timeframe",
          "Edge (pp, 10-bar hold) for candlestick patterns with n≥10 across 5m/15m/30m/60m, with approximate 95% "
          "CIs and uncorrected significance stars. Most edges sit within noise of zero; the highlighted "
          "5m bullish harami and 15m evening star are among the few uncorrected hits, and none survive "
          "Bonferroni across 144 tests. 1 pp = 0.01% of entry price. Source: candlestick-intraday/summary.csv.",
          "Four-panel horizontal bar chart of candlestick pattern edge versus baseline per timeframe, "
          "centered on zero with CI whiskers and amber significance stars; only a handful of bars have stars.",
          "Candlestick intraday")


# =====================================================================
# 2. broad 5m effects
# =====================================================================
def fig_broad_5m_effects() -> None:
    b = read("mnq-5m-broad/summary.csv")
    b = b.dropna(subset=["delta_mean_20"]).sort_values("n", ascending=False)
    b = b.drop_duplicates("pattern_id")
    top = pd.concat([b.nsmallest(8, "delta_mean_20"), b.nlargest(8, "delta_mean_20")])
    top = top.drop_duplicates("pattern_id").sort_values("delta_mean_20").reset_index(drop=True)

    v = read("mnq-5m-broad/followup_verdict.csv")
    v = v.sort_values("n", ascending=False).drop_duplicates("pattern_id")
    picks = ["bullish_harami", "head_shoulders", "one_two_three_reversal",
             "triple_bottom", "double_bottom"]
    v = v[v.pattern_id.isin(picks)].copy()
    v["order"] = v.pattern_id.map({p: i for i, p in enumerate(picks)})
    v = v.sort_values("order")

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(15, 8.4),
                                  gridspec_kw={"width_ratios": [1.05, 1]})
    fig.subplots_adjust(left=0.17, right=0.98, top=0.86, bottom=0.14, wspace=0.52)

    # ---- left: top +/- effects with CI
    y = np.arange(len(top))
    colors = [sign_color(x) for x in top.delta_mean_20]
    lo = (top.delta_mean_20 - top.delta_ci_lo_20).clip(lower=0)
    hi = (top.delta_ci_hi_20 - top.delta_mean_20).clip(lower=0)
    ax1.barh(y, top.delta_mean_20, height=0.66, color=colors, alpha=0.82, edgecolor="none", zorder=2)
    ax1.errorbar(top.delta_mean_20, y, xerr=[lo, hi], fmt="none",
                 ecolor=MUTED, elinewidth=1.0, capsize=2, zorder=3)
    for i, r in top.iterrows():
        q = qfmt(r.q_bh)
        ax1.text(r.delta_mean_20 + (hi.iloc[i] if r.delta_mean_20 >= 0 else -lo.iloc[i]) +
                 (0.015 if r.delta_mean_20 >= 0 else -0.015), i,
                 f"{q} · n={int(r.n)}", va="center",
                 ha="left" if r.delta_mean_20 >= 0 else "right", fontsize=6.6, color=MUTED)
    ax1.set_yticks(y)
    ax1.set_yticklabels([pretty(p) for p in top.pattern_id], fontsize=8)
    zero_line(ax1)
    ax1.set_xlabel("20-bar edge vs direction-matched baseline (pp)")
    ax1.set_title("Top positive / negative 5m patterns", loc="left")
    style_ax(ax1)
    lim = float(np.nanmax(np.abs(top.delta_mean_20) + top.delta_ci_hi_20.fillna(0))) * 1.5
    ax1.set_xlim(-lim, lim)

    # ---- right: all-hit vs clean
    x0 = np.arange(len(v))
    wbar = 0.36
    ax2.bar(x0 - wbar / 2, v.delta_mean_20, width=wbar, color=MUTED, alpha=0.55,
            label="all hits", zorder=2)
    ax2.bar(x0 + wbar / 2, v.clean_delta_20, width=wbar,
            color=[sign_color(x) for x in v.clean_delta_20], alpha=0.92,
            label="clean subset", zorder=2)
    for i, r in v.reset_index(drop=True).iterrows():
        ax2.text(i, max(r.delta_mean_20, r.clean_delta_20) + 0.03,
                 f"n={int(r.n)} / {int(r.clean_n)}", ha="center", fontsize=6.6, color=MUTED)
        col = {"robust lead": GREEN}.get(r.verdict, AMBER if "promising" in r.verdict else RED)
        short = {"bullish_harami": "robust", "head_shoulders": "small n",
                 "one_two_three_reversal": "unproven", "triple_bottom": "artifact",
                 "double_bottom": "artifact"}.get(r.pattern_id, "")
        ax2.text(i, -0.33, short, ha="center", va="top", fontsize=7.2, color=col)
    ax2.set_xticks(x0)
    ax2.set_xticklabels([pretty(p) for p in v.pattern_id], fontsize=7.6, rotation=18, ha="right")
    zero_line(ax2, "y")
    ax2.set_ylabel("20-bar edge (pp)")
    ax2.set_title("Follow-up: all hits vs clean subset", loc="left")
    ax2.legend(loc="upper right", fontsize=7.5)
    ax2.set_ylim(-0.52, 0.42)
    style_ax(ax2, grid_axis="y")

    fig.suptitle("5m broad lane: harami survives follow-up, most edges do not",
                 fontsize=15, fontweight="bold", x=0.02, ha="left")
    fig.text(0.02, 0.915, "20-bar horizon · pp edge vs direction-matched baseline · q = Benjamini–Hochberg",
             color=MUTED, fontsize=9.5, ha="left")
    footnote(fig, "Left: top and bottom patterns ranked by 20-bar edge with 95% bootstrap CI and BH q. "
                  "Right: follow-up verdict for five patterns; clean = de-overlapped/non-degenerate subset. "
                  "Head & shoulders has n=26 (6 clean) and triple/double bottom lose their edge when degenerate "
                  "levels are removed. Source: mnq-5m-broad/summary.csv, followup_verdict.csv.", y=0.012)
    save(fig, "broad_5m_effects.png")
    entry("broad_5m_effects.png",
          "5m broad lane effects and follow-up verdicts",
          "Left: top positive and negative 20-bar edges from the 5m broad scan with bootstrap CIs and BH q. "
          "Right: all-hit versus clean-subset edge for five followed-up patterns, coloured by verdict. Only "
          "bullish harami is a robust lead; head & shoulders is small-n and triple/double bottom are "
          "degenerate-level artifacts. Units are pp (1 pp = 0.01%). "
          "Source: mnq-5m-broad/summary.csv, mnq-5m-broad/followup_verdict.csv.",
          "Two-panel chart: ranked 5m pattern edges with confidence intervals, and paired bars comparing "
          "all hits with clean subsets for five patterns; harami stays positive, triple bottom collapses.",
          "5m broad scan")


# =====================================================================
# 3. reversal effects
# =====================================================================
def fig_reversal_effects() -> None:
    core = read("reversal-core-intraday/summary.csv")
    pats = ["head_shoulders", "inverse_head_shoulders", "double_bottom",
            "triple_bottom", "triple_top", "double_top_probe"]
    core = core[core.pattern_id.isin(pats)].copy()
    tfs = ["5m", "15m", "30m", "60m"]

    slices = read("reversal-core-intraday/followup_ihs_slices.csv")
    order = ["cd5", "cd10", "cd20", "cd30", "confirmed", "not_confirmed",
             "clean_entry_between_stop_target", "degenerate", "ist_cash",
             "us_cash", "other", "first_half", "second_half"]
    sl = slices[slices.slice.isin(order)].copy()
    sl["ord"] = sl.slice.map({s: i for i, s in enumerate(order)})
    sl = sl.sort_values("ord", ascending=False)

    pooled = read("reversal-patterns-intraday/pooled_by_pattern.csv")
    ppats = ["falling_wedge", "rising_wedge", "diamond_bottom", "diamond_top",
             "one_two_three_reversal", "rounding_bottom"]
    pooled = pooled[pooled.pattern_id.isin(ppats)].copy()
    pooled["ci"] = ci95(pooled.std_20, pooled.n)

    fig = plt.figure(figsize=(14.5, 11.6))
    gs = GridSpec(2, 2, figure=fig, height_ratios=[1.1, 1],
                  hspace=0.36, wspace=0.34, left=0.14, right=0.98, top=0.9, bottom=0.09)
    ax1 = fig.add_subplot(gs[0, :])
    ax2 = fig.add_subplot(gs[1, 0])
    ax3 = fig.add_subplot(gs[1, 1])

    # ---- A: core forest
    ypos = {p: i for i, p in enumerate(pats[::-1])}
    for tf in tfs:
        s = core[core.timeframe == tf]
        off = (tfs.index(tf) - 1.5) * 0.16
        for _, r in s.iterrows():
            ms = 4.0 + 3.6 * np.sqrt(r.n_events) / np.sqrt(1100)
            ax1.errorbar(r.edge_mean20_pct, ypos[r.pattern_id] + off,
                         xerr=[[r.edge_mean20_pct - r.boot_ci_lo20],
                               [r.boot_ci_hi20 - r.edge_mean20_pct]],
                         fmt="o", ms=ms, color=TF_COLORS[tf], ecolor=TF_COLORS[tf],
                         elinewidth=1.0, capsize=2, alpha=0.9, zorder=3)
    zero_line(ax1)
    ax1.set_yticks(list(ypos.values()))
    ax1.set_yticklabels([pretty(p) for p in ypos], fontsize=9)
    ax1.set_xlabel("20-bar edge vs direction-matched baseline (pp), boot 95% CI")
    ax1.set_title("Reversal-core patterns: edge by timeframe (marker area ∝ n)", loc="left")
    handles = [Line2D([0], [0], marker="o", color="none", markerfacecolor=TF_COLORS[t],
                      markeredgecolor="none", markersize=7, label=t) for t in tfs]
    ax1.legend(handles=handles, ncol=4, loc="upper right", fontsize=8,
               handletextpad=0.4, columnspacing=1.1)
    for _, r in core[core.timeframe == "60m"].iterrows():
        ax1.text(r.edge_mean20_pct + 0.03, ypos[r.pattern_id] + 0.33,
                 f"n={int(r.n_events)}", fontsize=6.2, color=TF_COLORS["60m"],
                 va="center", ha="left")
    style_ax(ax1)

    # ---- B: IHS robustness slices
    yb = np.arange(len(sl))
    for i, r in enumerate(sl.itertuples()):
        col = TEAL if (np.isfinite(r.p_one_sided) and r.p_one_sided < 0.05) else MUTED
        ax2.errorbar(r.mean20_pct, i,
                     xerr=[[r.mean20_pct - r.ci_lo20], [r.ci_hi20 - r.mean20_pct]],
                     fmt="o", ms=6, color=col, ecolor=col, elinewidth=1.1,
                     capsize=2, zorder=3)
        ax2.plot([r.base20_pct], [i], marker="|", ms=9, color=AMBER, mew=1.6, zorder=4)
        ax2.text(r.ci_hi20 + 0.06, i, f"Δ{r.delta20_pct:+.2f}  {pfmt(r.p_one_sided)}  n={int(r.n)}",
                 va="center", fontsize=6.2, color=MUTED)
    zero_line(ax2)
    ax2.set_yticks(yb)
    ax2.set_yticklabels([s.replace("_", " ").replace("between stop target", "") for s in sl.slice],
                        fontsize=7.4)
    ax2.set_xlabel("30m inverse H&S 20-bar mean (pp) with boot 95% CI")
    ax2.set_title("30m IHS robustness slices", loc="left")
    ax2.set_xlim(-1.3, 2.75)
    style_ax(ax2)

    # ---- C: pooled wedge / diamond / 123
    yc = np.arange(len(pooled))
    colors = [sign_color(v) for v in pooled.edge_20]
    ax3.barh(yc, pooled.edge_20, height=0.6, color=colors, alpha=0.82, edgecolor="none", zorder=2)
    ax3.errorbar(pooled.edge_20, yc, xerr=pooled.ci, fmt="none", ecolor=MUTED,
                 elinewidth=1.0, capsize=2, zorder=3)
    for i, r in enumerate(pooled.itertuples()):
        ax3.text(r.edge_20 + r.ci + 0.03, i, f"n={int(r.n)}", va="center",
                 fontsize=6.6, color=MUTED)
    zero_line(ax3)
    ax3.set_yticks(yc)
    ax3.set_yticklabels([pretty(p) for p in pooled.pattern_id], fontsize=8)
    ax3.set_xlabel("pooled 20-bar edge vs baseline (pp)")
    ax3.set_title("Wedge / diamond / 1-2-3 / rounding", loc="left")
    style_ax(ax3)

    fig.suptitle("Reversal patterns: pooled edges are small and CIs mostly straddle zero",
                 fontsize=15, fontweight="bold", x=0.02, ha="left")
    fig.text(0.02, 0.935, "pp edge vs direction-matched baseline · marker area ∝ event count · amber tick = 30m baseline",
             color=MUTED, fontsize=9.5, ha="left")
    footnote(fig, "Top: reversal-core 20-bar edge with bootstrap CI per pattern × timeframe. "
                  "Bottom-left: 30m inverse head & shoulders robustness slices (Δ = slice mean − baseline, "
                  "p one-sided, n); only the clean/IST-cash slices push above zero and CIs remain wide. "
                  "Bottom-right: pooled wedge/diamond/1-2-3/rounding 20-bar edges with σ-based CI. "
                  "Sources: reversal-core-intraday/summary.csv, followup_ihs_slices.csv, "
                  "reversal-patterns-intraday/pooled_by_pattern.csv, v_variants_summary.csv.", y=0.012)
    save(fig, "reversal_effects.png")
    entry("reversal_effects.png",
          "Reversal pattern effects and 30m IHS robustness",
          "Top: 20-bar edge versus baseline for six reversal-core patterns across four timeframes with "
          "bootstrap CIs and marker area proportional to n. Bottom-left: 30m inverse head & shoulders "
          "robustness slices (mean with CI, amber baseline tick, Δ and p). Bottom-right: pooled wedge, "
          "diamond, 1-2-3 and rounding edges with σ-based CIs. V-variant pooled 10-bar edges (not drawn): "
          "3%→20b +0.10% (n=18), 3%→40b +0.32% (n=32), 4%→40b +0.41% (n=16). All units are pp. Sources: "
          "reversal-core-intraday/summary.csv and followup_ihs_slices.csv; "
          "reversal-patterns-intraday/pooled_by_pattern.csv and v_variants_summary.csv.",
          "Three-panel dark chart: a dot-and-CI forest by reversal pattern and timeframe, a set of IHS "
          "robustness slices around a baseline tick, and pooled family bars; most intervals cross zero.",
          "Reversal patterns")


# =====================================================================
# 4. continuation effects
# =====================================================================
def fig_continuation_effects() -> None:
    d = read("continuation-intraday/summary.csv")
    d = d[(d.n_episodes50.fillna(0) >= 5) & (d.pattern != "consolidation")].copy()
    d["bp"] = d.excess_10 * 100.0
    d = d.sort_values("bp").reset_index(drop=True)
    mt = read("continuation-intraday/followup_multiple_testing.csv")
    qmap = {(r.pattern, r.tf): r.q_bh for r in mt.itertuples()}

    highlight = {"rectangle", "ascending_triangle", "descending_triangle",
                 "ascending_channel", "descending_channel", "pennant"}
    fig, ax = plt.subplots(figsize=(12.5, 8.6))
    fig.subplots_adjust(left=0.22, right=0.97, top=0.86, bottom=0.14)
    y = np.arange(len(d))
    colors = [sign_color(v) for v in d.bp]
    ax.barh(y, d.bp, height=0.66, color=colors, alpha=0.8, edgecolor="none", zorder=2)
    for i, r in d.iterrows():
        q = qmap.get((r.pattern, r.tf), np.nan)
        ax.text(r.bp + (0.03 if r.bp >= 0 else -0.03), i,
                f"n={int(r.n_episodes50)} · {qfmt(q)}", va="center",
                ha="left" if r.bp >= 0 else "right", fontsize=6.6, color=MUTED)
    ax.set_yticks(y)
    labels = [f"{r.tf}  {pretty(r.pattern)}" for r in d.itertuples()]
    ax.set_yticklabels(labels, fontsize=7.6)
    for lab, pat in zip(ax.get_yticklabels(), d.pattern):
        if pat in highlight:
            lab.set_color(AMBER)
            lab.set_fontweight("bold")
    zero_line(ax)
    ax.set_xlabel("10-bar excess vs direction-matched baseline (bp; 100 bp = 1 pp = 0.01%)")
    ax.set_title("Continuation lane: pattern × timeframe 10-bar edge", loc="left")
    style_ax(ax)
    lim = float(np.nanmax(np.abs(d.bp))) * 1.55
    ax.set_xlim(-lim, lim)
    ax.text(0.985, 0.03,
            "No pattern survives BH FDR (min q ≈ 0.71 across 23 tests).",
            transform=ax.transAxes, ha="right", va="bottom", fontsize=8.4, color=AMBER)
    fig.suptitle("Continuation patterns: no edge survives multiplicity control",
                 fontsize=15, fontweight="bold", x=0.03, ha="left")
    fig.text(0.03, 0.91, "Groups with ≥5 50-bar episodes · amber labels = rectangles / triangles / channels",
             color=MUTED, fontsize=9.5, ha="left")
    footnote(fig, "Excess is the 10-bar mean minus the direction-matched baseline (bp). q from "
                  "followup_multiple_testing.csv (BH over 23 tests); every q is ≥0.71. Largest raw "
                  "excess is the 30m rectangle (+0.42 bp, n=11 episodes), far inside noise. Neutral "
                  "consolidation groups are omitted. Sources: continuation-intraday/summary.csv, "
                  "followup_multiple_testing.csv.", y=0.012)
    save(fig, "continuation_effects.png")
    entry("continuation_effects.png",
          "Continuation pattern edges by timeframe",
          "Ten-bar excess return in bp for continuation patterns with at least five 50-bar episodes, "
          "coloured by sign with amber labels for rectangles, triangles and channels. The largest edge is "
          "the 30m rectangle at +0.42 bp; every BH q is ≥0.71, so nothing survives FDR. Units: bp of edge "
          "(100 bp = 1 pp). Source: continuation-intraday/summary.csv, followup_multiple_testing.csv.",
          "Horizontal bar chart of continuation pattern edges in basis points, nearly all within a "
          "fraction of a basis point of zero, with q-values above 0.7 annotated.",
          "Continuation patterns")


# =====================================================================
# 5. W / Inverse W
# =====================================================================
def fig_wiw_edges() -> None:
    w = read("w-iw-validation/summary.csv")

    def pick(group, bucket):
        r = w[(w.group == group) & (w.bucket == bucket)]
        return r.iloc[0] if len(r) else None

    verdict_color = {"robust": GREEN, "negative": RED, "inconclusive": BLUE}

    fig = plt.figure(figsize=(14.5, 12))
    gs = GridSpec(2, 2, figure=fig, height_ratios=[0.85, 1.3],
                  hspace=0.34, wspace=0.42, left=0.16, right=0.98, top=0.9, bottom=0.08)
    ax1 = fig.add_subplot(gs[0, 0])
    ax2 = fig.add_subplot(gs[0, 1])
    ax3 = fig.add_subplot(gs[1, :])

    # ---- A: overall / W / IW
    rows = [("All confirmed", pick("all_confirmed", "all")),
            ("W pattern", pick("pattern", "W")),
            ("Inverse W", pick("pattern", "IW")),
            ("W · 60m_ext", pick("tf|pattern", "60m_ext|W"))]
    rows = [(lab, r) for lab, r in rows if r is not None]
    for i, (lab, r) in enumerate(rows[::-1]):
        col = verdict_color.get(r.verdict, BLUE)
        ax1.barh(i, r.edge_fwd20, height=0.55, color=col, alpha=0.85, zorder=2)
        ax1.errorbar(r.edge_fwd20, i,
                     xerr=[[r.edge_fwd20 - r.edge_ci_lo], [r.edge_ci_hi - r.edge_fwd20]],
                     fmt="none", ecolor=MUTED, elinewidth=1.1, capsize=3, zorder=3)
        ax1.text(r.edge_ci_hi + 0.02, i, f"n={int(r.n)} · {pfmt(r.p_random)}",
                 va="center", fontsize=7, color=MUTED)
    zero_line(ax1)
    ax1.set_yticks(range(len(rows)))
    ax1.set_yticklabels([lab for lab, _ in rows[::-1]], fontsize=8.4)
    ax1.set_xlabel("20-bar edge vs same-TF baseline (pp)")
    ax1.set_title("(a) Overall and W / IW", loc="left")
    ax1.set_xlim(-0.55, 0.65)
    style_ax(ax1)

    # ---- C: rr geometry
    rr = w[w.group == "rr_bucket"].copy()
    x = np.arange(len(rr))
    wd = 0.34
    ax2.bar(x - wd / 2, rr.target_rate * 100, width=wd, color=GREEN, alpha=0.85,
            label="target first", zorder=2)
    ax2.bar(x + wd / 2, rr.stop_rate * 100, width=wd, color=RED, alpha=0.85,
            label="stop first", zorder=2)
    for i, r in enumerate(rr.itertuples()):
        ax2.text(i, max(r.target_rate, r.stop_rate) * 100 + 2.5,
                 f"mean R={r.mean_R:+.2f}", ha="center", fontsize=7, color=MUTED)
    ax2.set_xticks(x)
    ax2.set_xticklabels([f"{b}\nn={n}" for b, n in zip(rr.bucket, rr.n)], fontsize=7.4)
    for lab, n in zip(ax2.get_xticklabels(), rr.n):
        if n < 30:
            lab.set_color(AMBER)
    ax2.set_ylabel("rate first-touched (%)")
    ax2.set_xlabel("reward:risk bucket (amber label = n<30)")
    ax2.set_title("(c) Geometry buckets: target vs stop", loc="left")
    ax2.legend(loc="upper right", fontsize=7.5)
    style_ax(ax2, grid_axis="y")

    # ---- B: sessions
    ses = w[w.group == "session|pattern"].copy()
    daily_off = ses[ses.bucket.str.startswith("daily")]
    ses = ses[~ses.bucket.str.startswith("daily")]
    ses["pnl"] = ses.bucket.str.split("|").str[0]
    ses["pat"] = ses.bucket.str.split("|").str[1]
    ses = ses.sort_values("edge_fwd20").reset_index(drop=True)
    for i, r in ses.iterrows():
        col = verdict_color.get(r.verdict, BLUE)
        ax3.errorbar(r.edge_fwd20, i,
                     xerr=[[r.edge_fwd20 - r.edge_ci_lo], [r.edge_ci_hi - r.edge_fwd20]],
                     fmt="o", ms=6, color=col, ecolor=col, elinewidth=1.1,
                     capsize=2, zorder=3)
        ax3.text(0.80, i, f"n={int(r.n):>3d} · {pfmt(r.p_random):<10s} {r.verdict}",
                 va="center", fontsize=6.6, color=MUTED)
    zero_line(ax3)
    ax3.set_yticks(range(len(ses)))
    ax3.set_yticklabels([f"{s} · {p}" for s, p in zip(ses.pnl, ses.pat)], fontsize=7.6)
    ax3.set_xlabel("20-bar edge vs same-TF baseline (pp) with 95% CI")
    ax3.set_title("(b) Session edges: wide CIs, two lower-tail negatives", loc="left")
    ax3.set_xlim(-1.0, 1.35)
    style_ax(ax3)
    handles = [Line2D([0], [0], marker="o", color="none", markerfacecolor=c,
                      markeredgecolor="none", markersize=7, label=v)
               for v, c in verdict_color.items()]
    ax3.legend(handles=handles, ncol=3, loc="upper left", fontsize=7.2)
    if len(daily_off):
        ax3.set_xlabel("20-bar edge vs same-TF baseline (pp) with 95% CI · "
                       f"daily W/IW omitted (n={int(daily_off.n.min())}–{int(daily_off.n.max())}, off-scale)")

    fig.suptitle("W / Inverse W validation: robust only in isolated slices",
                 fontsize=15, fontweight="bold", x=0.02, ha="left")
    fig.text(0.02, 0.93, "fwd20 edge vs same-timeframe baseline · pp of price return · CI = artifact 95% interval",
             color=MUTED, fontsize=9.5, ha="left")
    footnote(fig, "All rows come from w-iw-validation/summary.csv. (a) Overall/W/IW 20-bar edges with CI; "
                  "only the 60m-extended W slice is labelled robust. (b) Session × pattern slices, sorted; "
                  "premarket W and RTH-midday IW are the only positive robust slices, overnight W and RTH-afternoon "
                  "IW are negative, and most CIs are very wide. (c) Reward:risk geometry buckets: target/stop "
                  "first-touch rates with mean R; rr<0.5 (n=23) and rr 1–2 (n=12) are small-n.", y=0.012)
    save(fig, "wiw_edges.png")
    entry("wiw_edges.png",
          "W / Inverse W validation across slices",
          "Three panels from the W/Inverse-W validation lane: (a) overall, W, IW and 60m-extended W 20-bar "
          "edges with CIs; (b) session × pattern edges with CI and verdicts; (c) reward:risk geometry "
          "buckets showing target-first versus stop-first rates and mean R. Edges and forward means are in pp "
          "of price return; mean R is a ratio and target/stop are first-touch rates. CIs are wide and only "
          "isolated slices are robust. Source: w-iw-validation/summary.csv.",
          "Three-panel dark figure: bars with CI for overall W and IW, a long forest of session slices, "
          "and paired target/stop bars by reward-risk bucket.",
          "W / Inverse W validation")


# =====================================================================
# 6. daily ABCD / hammer
# =====================================================================
def fig_daily_abcd() -> None:
    s = read("mnq-60m-daily/summary.csv")
    s = s[(s.timeframe == "1D") & (s.pattern_id.isin(["abcd", "hammer"])) &
          (s.direction == "bullish") & (s.status_group == "confirmed")].copy()

    fig = plt.figure(figsize=(14, 10.4))
    gs = GridSpec(2, 2, figure=fig, height_ratios=[1, 1], hspace=0.38, wspace=0.3,
                  left=0.09, right=0.98, top=0.88, bottom=0.1)
    ax1 = fig.add_subplot(gs[0, :])
    ax2 = fig.add_subplot(gs[1, 0])
    ax3 = fig.add_subplot(gs[1, 1])

    # ---- A: mean vs baseline by horizon
    hs = np.array([5, 10, 20])
    colors = {"abcd": PINK, "hammer": TEAL}
    for _, r in s.iterrows():
        means = [r.mean_5, r.mean_10, r.mean_20]
        bases = [r.base_mean_5, r.base_mean_10, r.base_mean_20]
        col = colors[r.pattern_id]
        ax1.plot(hs, means, "-o", color=col, lw=2, ms=6,
                 label=f"{'ABCD' if r.pattern_id == 'abcd' else 'Hammer'} bull (n={int(r.n_events)})")
        ax1.plot(hs, bases, "--", color=col, lw=1.2, alpha=0.65)
        for h, m, b in zip(hs, means, bases):
            ax1.text(h, m + 0.0035, f"{(m - b) * 100:+.2f} pp", ha="center",
                     fontsize=7, color=col)
    ax1.axhline(0, color=TEXT, lw=0.8, alpha=0.5)
    ax1.set_xticks(hs)
    ax1.set_xticklabels(["+5 bars", "+10 bars", "+20 bars"])
    ax1.set_xlim(3.5, 22.0)
    ax1.set_ylabel("mean forward return (%)")
    ax1.set_title("(a) Mean return vs same-TF baseline (solid = pattern, dashed = baseline)", loc="left")
    ax1.legend(loc="upper left", fontsize=8)
    style_ax(ax1, grid_axis="y")

    # ---- B: de-overlap +20 CI
    dd = read("mnq-60m-daily/followup_deoverlap.csv")
    dd = dd[(dd.deoverlap.isin(["none", "cool5", "cool10", "cool20"])) & (dd.horizon == 20)]
    cats = ["none", "cool5", "cool10", "cool20"]
    for j, lead in enumerate(["abcd_bull", "hammer_bull"]):
        sub = dd[dd.lead == lead].set_index("deoverlap").loc[cats]
        x = np.arange(len(cats)) + (j - 0.5) * 0.18
        col = PINK if lead.startswith("abcd") else TEAL
        ax2.errorbar(x, sub["mean"],
                     yerr=[sub["mean"] - sub.ci_lo, sub.ci_hi - sub["mean"]],
                     fmt="o", ms=6, color=col, ecolor=col, capsize=3, lw=1.6,
                     label=f"{pretty(lead.replace('_bull', ''))} bull")
        for xi, (_, r) in zip(x, sub.iterrows()):
            ax2.text(xi, r.ci_hi + 0.002, f"n={int(r.n_eval)}", ha="center",
                     fontsize=6.5, color=MUTED)
    ax2.axhline(0, color=TEXT, lw=0.8, alpha=0.5)
    ax2.set_xticks(range(len(cats)))
    ax2.set_xticklabels(["none", "cool 5", "cool 10", "cool 20"])
    ax2.set_ylabel("+20-bar mean return (%)")
    ax2.set_title("(b) De-overlap sensitivity: ABCD (pink) vs hammer (teal)", loc="left")
    style_ax(ax2, grid_axis="y")

    # ---- C: OOS year split for ABCD bull +20
    oo = read("mnq-60m-daily/followup_oos.csv")
    oo = oo[(oo.lead == "abcd_bull") & (oo.split_type == "year") &
            (oo.horizon == 20) & (oo.n_eval > 0)].copy()
    xx = np.arange(len(oo))
    cols = [sign_color(v) for v in (oo["mean"] - oo.baseline_mean)]
    ax3.bar(xx, oo["mean"] - oo.baseline_mean, color=cols, alpha=0.85, width=0.6, zorder=2)
    ax3.errorbar(xx, oo["mean"], yerr=[oo["mean"] - oo.ci_lo, oo.ci_hi - oo["mean"]],
                 fmt="none", ecolor=MUTED, elinewidth=1, capsize=2, zorder=3)
    for i, r in oo.reset_index(drop=True).iterrows():
        ax3.text(i, r["mean"] + 0.008, f"n={int(r.n_eval)}", ha="center",
                 fontsize=6.4, color=MUTED)
    ax3.axhline(0, color=TEXT, lw=0.8, alpha=0.5)
    ax3.set_xticks(xx)
    ax3.set_xticklabels(oo.subset.astype(int), fontsize=7.5)
    ax3.set_ylabel("+20-bar mean return (%)")
    ax3.set_title("(c) ABCD bull +20 by year (95% CI, n small)", loc="left")
    style_ax(ax3, grid_axis="y")
    ax3.text(0.02, 0.02, "bars = mean − baseline; whiskers = mean CI",
             transform=ax3.transAxes, fontsize=6.6, color=MUTED)

    fig.suptitle("Daily ABCD and hammer: positive but small-sample edges",
                 fontsize=15, fontweight="bold", x=0.02, ha="left")
    fig.text(0.02, 0.915, "1D confirmed bullish setups · % of entry price · pp = percentage-point delta",
             color=MUTED, fontsize=9.5, ha="left")
    footnote(fig, "ABCD bull has n=19 events, hammer bull n=18; single-year splits are n=2–4 and are "
                  "descriptive only. (a) Pattern mean (solid) versus the same-timeframe baseline (dashed) "
                  "at +5/+10/+20 bars, with the pp delta annotated. (b) +20-bar mean with 95% CI under "
                  "none/5/10/20-bar de-overlap. (c) +20-bar mean by year (bars = mean − baseline). "
                  "Sources: mnq-60m-daily/summary.csv, followup_deoverlap.csv, followup_oos.csv.", y=0.012)
    save(fig, "daily_abcd.png")
    entry("daily_abcd.png",
          "Daily ABCD and hammer horizon effects",
          "Daily bullish ABCD (n=19) and hammer (n=18) confirmed setups. Panel (a) shows +5/+10/+20 mean "
          "returns against the same-timeframe baseline, panel (b) the +20 CI under de-overlap, and panel "
          "(c) the ABCD +20 mean by year with small-n warnings. Units are % of entry price; pp deltas are "
          "percentage points. Sources: mnq-60m-daily/summary.csv, followup_deoverlap.csv, followup_oos.csv.",
          "Three-panel chart: horizon curves for ABCD and hammer versus dashed baselines, de-overlap "
          "error bars, and per-year ABCD bars with whiskers.",
          "Daily patterns")


# =====================================================================
# 7. MFE / MAE by lane
# =====================================================================
def fig_mfe_mae_by_lane() -> None:
    lanes: dict[str, tuple[list, str]] = {}

    def add(lane, mfe, mae, color, n=None):
        df = pd.DataFrame({"mfe": mfe, "mae": mae})
        if n is not None:
            df["n"] = n
        df = df.dropna()
        # Some artifacts store MAE as a positive magnitude, others signed negative.
        df["mfe"] = df.mfe.abs()
        df["mae"] = -df.mae.abs()
        df = df[(df.mfe > 0) & (df.mae < 0)]
        lanes.setdefault(lane, (df, color))

    cb = read("candlestick-intraday/summary.csv").drop_duplicates(["tf", "pattern"])
    add("Candlestick intraday", cb.mean_mfe_20_pct, cb.mean_mae_20_pct, TEAL, cb.n)

    br = read("mnq-5m-broad/summary.csv").drop_duplicates("pattern_id")
    add("5m broad", br.mfe_20, br.mae_20, GREEN, br.n)

    rc = read("reversal-core-intraday/summary.csv")
    add("Reversal core", rc.mfe20_pct, rc.mae20_pct, PURPLE, rc.n_events)

    rp = read("reversal-patterns-intraday/summary.csv")
    add("Reversal patterns", rp.mfe_20_mean, rp.mae_20_mean, PINK, rp.n)

    m15 = read("mnq-15m-30m/summary.csv")
    add("15m/30m", m15.mean_mfe20, m15.mean_mae20, BLUE, m15.n)

    co = read("continuation-intraday/summary.csv")
    add("Continuation", co.mfe_20_mean, co.mae_20_mean, ORANGE, co.n_events)

    wi = read("w-iw-validation/summary.csv")
    add("W/IW", wi.mean_mfe, wi.mean_mae, AMBER, wi.n)

    dy = read("mnq-60m-daily/summary.csv")
    add("60m/daily", dy.mean_mfe_20, dy.mean_mae_20, RED, dy.n_events)

    fig, (ax, ax2) = plt.subplots(1, 2, figsize=(14.5, 8.6),
                                 gridspec_kw={"width_ratios": [1.55, 1]})
    fig.subplots_adjust(left=0.07, right=0.98, top=0.86, bottom=0.13, wspace=0.32)

    for lane, (df, col) in lanes.items():
        ax.scatter(df.mfe, df.mae, s=30, color=col, alpha=0.72, label=f"{lane} ({len(df)})",
                   edgecolor=BG, linewidth=0.3, zorder=3)
    xmax = max(df.mfe.max() for df, _ in lanes.values()) * 1.05
    ymin = min(df.mae.min() for df, _ in lanes.values()) * 1.05
    xs = np.linspace(0, xmax, 200)
    ax.plot(xs, -xs, ls="--", color=TEXT, lw=1.1, alpha=0.7, zorder=2)
    ax.fill_between(xs, -xs, ymin, color=RED, alpha=0.055, zorder=1)
    ax.text(xmax * 0.52, ymin * 0.32, "stop-dominated\n|MAE| > MFE", color=RED,
            fontsize=8.5, ha="center", alpha=0.85)
    ax.text(xmax * 0.62, -xmax * 0.62 + 0.08, "MFE = |MAE|", color=MUTED,
            fontsize=8, rotation=-16)
    ax.set_xlim(0, xmax)
    ax.set_ylim(ymin, 0)
    ax.set_xlabel("mean MFE (% of entry price)")
    ax.set_ylabel("mean MAE (% of entry price, negative)")
    ax.set_title("(a) Excursion geometry by lane", loc="left")
    ax.legend(fontsize=6.8, ncol=2, loc="lower left", handletextpad=0.3)
    style_ax(ax)

    ratios = []
    for lane, (df, col) in lanes.items():
        ratio = (df.mfe / -df.mae).median()
        ratios.append((lane, ratio, len(df), col))
    ratios.sort(key=lambda t: t[1])
    y = np.arange(len(ratios))
    ax2.barh(y, [r[1] for r in ratios], color=[r[3] for r in ratios], alpha=0.85, height=0.62, zorder=2)
    ax2.axvline(1, color=TEXT, lw=1, ls="--", alpha=0.7)
    for i, (lane, ratio, n, _) in enumerate(ratios):
        ax2.text(ratio + 0.07, i, f"{ratio:.2f}  (n={n})", va="center", fontsize=7.2,
                 color=TEXT, zorder=5)
    ax2.set_yticks(y)
    ax2.set_yticklabels([r[0] for r in ratios], fontsize=8)
    ax2.set_xlabel("median MFE / |MAE|")
    ax2.set_title("(b) Median reward:risk of excursions", loc="left")
    ax2.set_xlim(0, max(r[1] for r in ratios) * 1.45)
    style_ax(ax2)

    fig.suptitle("Excursions are roughly symmetric, usually stop-dominated",
                 fontsize=15, fontweight="bold", x=0.02, ha="left")
    fig.text(0.02, 0.915, "Each point is a pattern × timeframe row from a lane summary CSV · units are % of entry price",
             color=MUTED, fontsize=9.5, ha="left")
    footnote(fig, "MFE/MAE are the mean favourable/adverse excursion over each lane's documented window "
                  "(mostly 20 bars; values differ by timeframe and pattern so cross-lane comparison is "
                  "indicative only). Median MFE/|MAE| below 1 means the average excursion is adverse-first. "
                  "Sources: candlestick-intraday, mnq-5m-broad, reversal-core, reversal-patterns, mnq-15m-30m, "
                  "continuation-intraday, w-iw-validation, mnq-60m-daily summary CSVs.", y=0.012)
    save(fig, "mfe_mae_by_lane.png")
    entry("mfe_mae_by_lane.png",
          "MFE / MAE excursion geometry by lane",
          "Scatter of mean maximum favourable excursion versus mean maximum adverse excursion for every "
          "pattern × timeframe row across eight lanes, plus median MFE/|MAE| per lane. Points cluster on "
          "or below the MFE=|MAE| diagonal, i.e. excursions are roughly symmetric and mostly "
          "stop-dominated. Units are % of entry price (MAE sign normalised to negative); lanes use different "
          "timeframes and windows so the comparison is indicative.",
          "Left: scatter of MFE against negative MAE coloured by lane with a dashed equality diagonal and "
          "a shaded stop-dominated region. Right: horizontal bars of median MFE over absolute MAE by lane.",
          "Excursion geometry")


# =====================================================================
# 8. multiplicity
# =====================================================================
def fig_fdr_multiplicity() -> None:
    cb = read("candlestick-intraday/summary.csv")
    cb = cb[cb.horizon == 10]
    br = read("mnq-5m-broad/summary.csv")
    m15 = read("mnq-15m-30m/followup_multiplicity.csv")
    rc = read("reversal-core-intraday/followup_multiplicity.csv")
    co = read("continuation-intraday/followup_multiple_testing.csv")
    dy = read("mnq-60m-daily/followup_multiple_testing.csv")
    wi = read("w-iw-validation/summary.csv")

    lanes = [
        ("Candlestick (10b)", cb.perm_p_one_sided.dropna().values, TEAL),
        ("5m broad", br.p_one.dropna().values, GREEN),
        ("15m/30m", m15.p_10bar.dropna().values, BLUE),
        ("Reversal core", rc.p_two_sided.dropna().values, PURPLE),
        ("Continuation", co.p.dropna().values, ORANGE),
        ("60m/daily", dy.p_perm.dropna().values, PINK),
        ("W/IW buckets*", wi.p_random.dropna().values, GRAY),
    ]

    fig, (ax, ax2) = plt.subplots(1, 2, figsize=(14.5, 8.2),
                                 gridspec_kw={"width_ratios": [1.15, 1]})
    fig.subplots_adjust(left=0.08, right=0.97, top=0.85, bottom=0.14, wspace=0.3)

    grid = np.linspace(0, 1, 200)
    ax.plot(grid, grid, ls="--", color=TEXT, lw=1, alpha=0.6, label="uniform")
    for lane, p, col in lanes:
        p = np.sort(np.asarray(p, float))
        y = np.arange(1, len(p) + 1) / len(p)
        ax.step(p, y, where="post", color=col, lw=1.6, alpha=0.9,
                label=f"{lane} (m={len(p)})")
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)
    ax.set_xlabel("p-value")
    ax.set_ylabel("empirical CDF")
    ax.set_title("(a) p-value distributions vs uniform", loc="left")
    ax.legend(fontsize=6.8, loc="lower right")
    style_ax(ax)
    ax.text(0.03, 0.93, "above the diagonal = more small p than chance",
            transform=ax.transAxes, fontsize=7, color=MUTED)

    # ---- B: smallest p vs BH / Bonferroni thresholds
    rows = []
    for lane, p, col in lanes:
        p = np.asarray(p, float)
        p = p[np.isfinite(p)]
        m = len(p)
        rows.append((lane, max(p.min(), 1e-4), m, col))
    rows.sort(key=lambda r: r[1])
    y = np.arange(len(rows))
    for i, (lane, pmin, m, col) in enumerate(rows):
        bh = 0.10 / m
        bonf = 0.05 / m
        ax2.hlines(i, pmin, bh, color=GRID, lw=6, alpha=0.8, zorder=1)
        ax2.plot([bh], [i], marker="|", ms=10, color=AMBER, mew=2, zorder=3)
        ax2.plot([bonf], [i], marker="|", ms=10, color=RED, mew=2, zorder=3)
        passes = pmin <= bh
        ax2.scatter([pmin], [i], s=60, color=col if passes else MUTED,
                    edgecolor=GREEN if passes else col, linewidth=1.5, zorder=4)
    ax2.set_xscale("log")
    ax2.set_yticks(y)
    ax2.set_yticklabels([f"{r[0]}  (m={r[2]})" for r in rows], fontsize=8)
    ax2.set_xlabel("smallest p in lane (log scale; clipped at 1e-4)")
    ax2.set_title("(b) Best candidate vs multiplicity thresholds", loc="left")
    ax2.set_xlim(8e-5, 0.6)
    style_ax(ax2, grid_axis="x")
    handles = [
        Line2D([0], [0], marker="o", color="none", markerfacecolor=MUTED,
               markeredgecolor=GREEN, markersize=7, label="smallest p"),
        Line2D([0], [0], marker="|", color=AMBER, ms=10, mew=2, lw=0, label="BH q=0.10 threshold"),
        Line2D([0], [0], marker="|", color=RED, ms=10, mew=2, lw=0, label="Bonferroni 0.05"),
    ]
    ax2.legend(handles=handles, fontsize=7, loc="upper right")

    total_m = sum(len(p) for _, p, _ in lanes)
    total_sig = sum(int((np.asarray(p) < 0.05).sum()) for _, p, _ in lanes)
    fig.suptitle("Multiplicity: hundreds of tests, a handful of small p-values",
                 fontsize=15, fontweight="bold", x=0.02, ha="left")
    fig.text(0.02, 0.905,
             f"m≈{total_m} tests across lanes · {total_sig} uncorrected p<0.05 · "
             f"≈{0.05 * total_m:.0f} false positives expected at α=0.05",
             color=MUTED, fontsize=9.5, ha="left")
    footnote(fig, "Each p-value is one row of a lane artifact, so tests are correlated (patterns share bars, "
                  "W/IW buckets overlap). At α=0.05 and m tests, 0.05·m hits are expected by chance; BH "
                  "controls the false-discovery rate only under independence or positive dependence. "
                  "Only the 5m broad bullish harami clears BH (q<0.001); no other lane's best candidate clears "
                  "its BH threshold. * W/IW buckets are highly dependent. Sources: candlestick-intraday/summary.csv, "
                  "mnq-5m-broad/summary.csv, mnq-15m-30m/followup_multiplicity.csv, "
                  "reversal-core-intraday/followup_multiplicity.csv, continuation-intraday/followup_multiple_testing.csv, "
                  "mnq-60m-daily/followup_multiple_testing.csv, w-iw-validation/summary.csv.", y=0.012)
    save(fig, "fdr_multiplicity.png")
    entry("fdr_multiplicity.png",
          "p-value and multiplicity overview across lanes",
          "Left: empirical CDFs of p-values per lane against the uniform diagonal; several lanes sit above "
          "the diagonal, i.e. have more small p-values than chance. Right: each lane's smallest p versus its "
          "BH q=0.10 and Bonferroni 0.05 thresholds on a log scale. "
          f"Across {total_m} tests, {total_sig} uncorrected p<0.05 hits were observed versus "
          f"~{0.05 * total_m:.0f} expected by chance; only the 5m broad harami clears BH. Sources: the p-value "
          "columns of each lane's summary/multiplicity CSV.",
          "Two-panel dark figure: stepped p-value CDFs by lane against a uniform diagonal, and a dot plot "
          "of each lane's minimum p with BH and Bonferroni threshold ticks.",
          "Multiple testing")


# =====================================================================
# 9. cross-TF leaders
# =====================================================================
def fig_cross_tf_leaders() -> None:
    s = read("mnq-15m-30m/summary.csv")
    mult = read("mnq-15m-30m/followup_multiplicity.csv")
    boot = read("mnq-15m-30m/followup_bootstrap.csv")

    sel = [
        ("15m", "evening_star", "bearish"),
        ("30m", "evening_star", "bearish"),
        ("15m", "one_two_three_reversal", "bearish"),
        ("30m", "one_two_three_reversal", "bearish"),
        ("15m", "inverse_w", "bearish"),
        ("30m", "inverse_w", "bearish"),
        ("15m", "descending_channel", "bearish"),
        ("30m", "descending_channel", "bearish"),
        ("15m", "bullish_engulfing", "bullish"),
        ("30m", "bullish_engulfing", "bullish"),
        ("15m", "hammer", "bullish"),
        ("30m", "hammer", "bullish"),
        ("30m", "rising_wedge", "bearish"),
        ("30m", "double_bottom", "bullish"),
    ]
    rows = []
    for tf, pat, direction in sel:
        r = s[(s.tf == tf) & (s.pattern_id == pat) & (s.direction == direction)]
        if not len(r):
            continue
        r = r.iloc[0]
        m = mult[(mult.tf == tf) & (mult.pattern_id == pat) & (mult.n == r.n)]
        se = (r.mean_s10 / m.iloc[0].t_stat) if len(m) and m.iloc[0].t_stat not in (0, np.nan) else np.nan
        b = boot[(boot.tf == tf) & (boot.pattern_id == pat)]
        rows.append({
            "tf": tf, "pattern": pat, "dir": direction, "n": int(r.n),
            "edge": r.excess_mean10, "mean": r.mean_s10,
            "ci": 1.96 * abs(se) if np.isfinite(se) else np.nan,
            "boot_lo": b.iloc[0].ci95_lo if len(b) else np.nan,
            "boot_hi": b.iloc[0].ci95_hi if len(b) else np.nan,
            "stop": r.stop_rate,
        })
    d = pd.DataFrame(rows)
    d["rank"] = np.arange(len(d))[::-1]

    notes = {
        ("15m", "evening_star"): "keeps sign under thinning",
        ("30m", "inverse_w"): "flips at 60 bars",
        ("30m", "rising_wedge"): "flips at 60 bars; 45% overlap",
        ("30m", "bullish_engulfing"): "flips at 60 bars; 36% overlap",
        ("15m", "one_two_three_reversal"): "62.5% degenerate levels",
        ("30m", "double_bottom"): "n=18, weak",
    }

    fig, ax = plt.subplots(figsize=(13.6, 9.2))
    fig.subplots_adjust(left=0.27, right=0.86, top=0.85, bottom=0.12)
    for _, r in d.iterrows():
        y = r["rank"]
        col = sign_color(r.edge)
        ax.hlines(y, 0, r.edge, color=col, lw=2.4, alpha=0.5, zorder=2)
        ax.errorbar(r.edge, y, xerr=r.ci, fmt="o", ms=7, color=col,
                    ecolor=col, elinewidth=1.3, capsize=2, zorder=3)
        if np.isfinite(r.boot_lo):
            ax.hlines(y + 0.22, r.boot_lo, r.boot_hi, color=TEXT, lw=1.2, alpha=0.85, zorder=4)
            ax.plot([r.boot_lo, r.boot_hi], [y + 0.22] * 2, "|", color=TEXT, ms=6, zorder=4)
        ax.text(max(r.edge + (r.ci if np.isfinite(r.ci) else 0),
                    r.boot_hi if np.isfinite(r.boot_hi) else -9) + 0.03,
                y, f"n={r.n}", va="center", fontsize=7, color=MUTED)
        note = notes.get((r.tf, r.pattern))
        if note:
            ax.text(0.995, y - 0.26, note, transform=ax.get_yaxis_transform(), ha="right",
                    va="center", fontsize=6.4, color=AMBER, alpha=0.95)
    zero_line(ax)
    ax.set_yticks(d["rank"])
    ax.set_yticklabels([f"{r.tf} · {pretty(r.pattern)} · {'bear' if r.dir == 'bearish' else 'bull'}"
                        for _, r in d.iterrows()], fontsize=8)
    ax.set_xlabel("10-bar edge vs direction-matched baseline (pp)")
    ax.set_title("15m / 30m leaders and losers: edge with 95% CI", loc="left")
    ax.set_ylim(-0.7, len(d) - 0.3)
    style_ax(ax)
    lim = float(np.nanmax(np.abs(d.edge) + d.ci.fillna(0))) * 1.35
    ax.set_xlim(-lim, lim)
    ax.text(0.005, 0.985, "white = day-block bootstrap 95% CI (where published)",
            transform=ax.transAxes, ha="left", va="top", fontsize=6.6, color=MUTED)
    fig.suptitle("Cross-TF leaders: strong signs, none FDR-significant",
                 fontsize=15, fontweight="bold", x=0.02, ha="left")
    fig.text(0.02, 0.905,
             "10-bar signed mean · pp edge vs same-TF baseline · all 23 tests fail BH q=0.05 (min q≈0.34)",
             color=MUTED, fontsize=9.5, ha="left")
    footnote(fig, "CIs are ±1.96·SE derived from the lane's t-statistic; the white overlay is the "
                  "day-block bootstrap CI where the lane published one (evening star and 1-2-3 only). "
                  "Stop-rate and degeneracy context: 1-2-3 has ~62% degenerate level geometry and the 30m "
                  "inverse-W, rising-wedge and bullish-engulfing groups flip sign at a 60-bar cooldown. "
                  "Sources: mnq-15m-30m/summary.csv, followup_multiplicity.csv, followup_bootstrap.csv.", y=0.012)
    save(fig, "cross_tf_leaders.png")
    entry("cross_tf_leaders.png",
          "Cross-timeframe leaders with confidence intervals",
          "Forest plot of 15m/30m leaders and losers: evening star, 1-2-3, inverse W, descending channel, "
          "bullish engulfing, hammer, rising wedge and double bottom, showing the 10-bar edge versus "
          "baseline in pp with t-based 95% CIs (bootstrap CI overlaid where available) and n. Every "
          "candidate fails BH FDR; several flip sign under a 60-bar cooldown. Sources: "
          "mnq-15m-30m/summary.csv, followup_multiplicity.csv, followup_bootstrap.csv.",
          "Horizontal lollipop forest of 15m and 30m pattern edges with red/green CI whiskers, white "
          "bootstrap intervals for a few rows, and amber robustness notes on the right.",
          "Cross-timeframe leaders")


# =====================================================================
# 10. horizon curves
# =====================================================================
def fig_horizon_curves() -> None:
    cb = read("candlestick-intraday/summary.csv")
    dy = read("mnq-60m-daily/summary.csv")
    wi = read("w-iw-validation/summary.csv")

    curves = []

    def cb_curve(tf, pattern):
        r = cb[(cb.tf == tf) & (cb.pattern == pattern)].sort_values("horizon")
        if len(r) == 3:
            curves.append((f"{tf} {pretty(pattern)}", r.horizon.values,
                           r.edge_vs_baseline_pct.values, TF_COLORS.get(tf, BLUE), "-"))

    cb_curve("5m", "bullish_harami")
    cb_curve("15m", "evening_star")
    cb_curve("15m", "hammer")

    for pat, col in (("abcd", PINK), ("hammer", TEAL)):
        r = dy[(dy.timeframe == "1D") & (dy.pattern_id == pat) &
               (dy.direction == "bullish") & (dy.status_group == "confirmed")]
        if len(r):
            r = r.iloc[0]
            curves.append((f"1D {'ABCD' if pat == 'abcd' else 'Hammer'} bull", np.array([5, 10, 20]),
                           np.array([r.delta_mean_5, r.delta_mean_10, r.delta_mean_20]),
                           col, "--"))

    fig, (ax, ax2) = plt.subplots(1, 2, figsize=(14.2, 7.8),
                                 gridspec_kw={"width_ratios": [1.25, 1]})
    fig.subplots_adjust(left=0.07, right=0.98, top=0.85, bottom=0.14, wspace=0.26)

    for name, h, e, col, ls in curves:
        ax.plot(h, e, marker="o", ls=ls, color=col, lw=1.9, ms=6, label=name)
        ax.text(h[-1] + 0.5, e[-1], f"{e[-1]:+.2f}", color=col, fontsize=7.4, va="center")
    ax.axhline(0, color=TEXT, lw=0.9, alpha=0.55)
    ax.set_xticks([5, 10, 20])
    ax.set_xlabel("bars after signal")
    ax.set_ylabel("edge vs baseline (pp)")
    ax.set_title("(a) Edge curves: harami, evening star, hammer, daily ABCD", loc="left")
    ax.legend(fontsize=7.4, loc="upper left")
    ax.set_xlim(3.5, 22.5)
    style_ax(ax, grid_axis="y")

    tfp = wi[wi.group == "tf|pattern"].copy()
    for pat, col in (("W", BLUE), ("IW", PURPLE)):
        sub = tfp[tfp.bucket.str.endswith(f"|{pat}")]
        # aggregate over timeframes weighted by n for a single curve
        vals = []
        for h in ("mean_fwd5", "mean_fwd10", "mean_fwd20"):
            vals.append(np.average(sub[h].dropna(), weights=sub.loc[sub[h].notna(), "n"]))
        base = np.average(sub.base_fwd20.dropna(), weights=sub.loc[sub.base_fwd20.notna(), "n"])
        n_tot = int(sub.n.sum())
        ax2.plot([5, 10, 20], vals, "-o", color=col, lw=1.9, ms=6, label=f"{pat} (n={n_tot})")
        ax2.plot([20], [base], "X", color=col, ms=8, mew=1.5)
        ax2.text(20.6, base, f"base {base:+.2f}", color=col, fontsize=7, va="center")
    ax2.axhline(0, color=TEXT, lw=0.9, alpha=0.55)
    ax2.set_xticks([5, 10, 20])
    ax2.set_xlabel("bars after signal")
    ax2.set_ylabel("raw mean forward return (%)")
    ax2.set_title("(b) W / IW raw mean curves (20-bar baseline = ×)", loc="left")
    ax2.legend(fontsize=7.6, loc="upper left")
    style_ax(ax2, grid_axis="y")

    fig.suptitle("Horizon curves: no consistent decay across candidates",
                 fontsize=15, fontweight="bold", x=0.02, ha="left")
    fig.text(0.02, 0.905, "Panel (a) pp edge vs baseline · panel (b) raw % mean, n-weighted across timeframes",
             color=MUTED, fontsize=9.5, ha="left")
    footnote(fig, "(a) Candlestick edges are pattern mean − baseline at 5/10/20 bars; daily ABCD/hammer are "
                  "delta_mean_5/10/20 from the 1D summary. Curves are noisy with no clean decay or growth "
                  "shape, consistent with small-sample noise. (b) W/IW forward mean at 5/10/20 bars, "
                  "n-weighted over timeframes; the artifact publishes only a 20-bar baseline, shown as ×. "
                  "Sources: candlestick-intraday/summary.csv, mnq-60m-daily/summary.csv, w-iw-validation/summary.csv.",
             y=0.012)
    save(fig, "horizon_curves.png")
    entry("horizon_curves.png",
          "Horizon curves for watch-list candidates",
          "Left: edge versus baseline at +5/+10/+20 bars for 5m bullish harami, 15m evening star, 15m "
          "hammer, and daily ABCD/hammer bulls; curves are flat or noisy rather than decaying smoothly. "
          "Right: W and IW raw mean forward returns across horizons (n-weighted over timeframes) with the "
          "published 20-bar baseline marked ×. Units are pp for edge and % for raw mean. Sources: "
          "candlestick-intraday/summary.csv, mnq-60m-daily/summary.csv, w-iw-validation/summary.csv.",
          "Two-panel line chart: several flat edge curves across 5, 10 and 20 bars on the left; W and "
          "inverse-W raw mean curves with baseline crosses on the right.",
          "Horizon decay")


# =====================================================================
def main() -> None:
    apply_style()
    fig_candlestick_edges()
    fig_broad_5m_effects()
    fig_reversal_effects()
    fig_continuation_effects()
    fig_wiw_edges()
    fig_daily_abcd()
    fig_mfe_mae_by_lane()
    fig_fdr_multiplicity()
    fig_cross_tf_leaders()
    fig_horizon_curves()
    with open(OUT / "manifest.json", "w") as fh:
        json.dump(MANIFEST, fh, indent=2)
    print(f"wrote {OUT / 'manifest.json'} ({len(MANIFEST)} entries)")


if __name__ == "__main__":
    main()
