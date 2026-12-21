#!/usr/bin/env python3
"""Overview figures for MNQ_PATTERN_RESEARCH_report.html.

Reads verified artifacts from /workspaces/test-rag/.agent-artifacts/mnq-pattern-research
(+ the cached MNQ 5m series used by the w-iw lane) and writes dark-theme PNGs to
../../figures/overview/. No repo source files are touched.
"""
from __future__ import annotations

import csv
import json
import math
import statistics
from datetime import datetime
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.dates as mdates
import matplotlib.pyplot as plt
from matplotlib.lines import Line2D
from matplotlib.patches import Patch

# ----------------------------------------------------------------------------
# Paths
# ----------------------------------------------------------------------------
SCRIPT = Path(__file__).resolve()
REPORT = SCRIPT.parents[2]                      # reports/MNQ_PATTERN_RESEARCH
OUT = REPORT / "figures" / "overview"
ART = Path("/workspaces/test-rag/.agent-artifacts/mnq-pattern-research")
BASE = ART / "baseline-qa"
PRICE_5M = Path("/workspaces/Alphashri/stock-screener-ui/reports/MNQ_W_PATTERN/data/MNQ_5m_UTC.csv")

# ----------------------------------------------------------------------------
# Theme
# ----------------------------------------------------------------------------
BG = "#0D1117"
PANEL = "#161B22"
TEXT = "#E6EDF3"
MUTED = "#8B949E"
GRID = "#30363D"
GREEN = "#3FB950"
RED = "#F85149"
YELLOW = "#D29922"
BLUE = "#58A6FF"
PURPLE = "#BC8CFF"
ORANGE = "#DB6D28"

plt.rcParams.update({
    "figure.facecolor": BG,
    "savefig.facecolor": BG,
    "axes.facecolor": PANEL,
    "axes.edgecolor": GRID,
    "axes.labelcolor": TEXT,
    "axes.titlecolor": TEXT,
    "axes.titlesize": 11,
    "axes.titleweight": "bold",
    "axes.labelsize": 9.5,
    "text.color": TEXT,
    "xtick.color": TEXT,
    "ytick.color": TEXT,
    "xtick.labelsize": 8.5,
    "ytick.labelsize": 8.5,
    "grid.color": GRID,
    "grid.linewidth": 0.7,
    "legend.frameon": False,
    "legend.fontsize": 8.5,
    "font.family": "DejaVu Sans",
    "axes.spines.top": False,
    "axes.spines.right": False,
})


def read_csv(path: Path) -> list[dict]:
    with open(path, newline="") as fh:
        return list(csv.DictReader(fh))


def panel(ax, title=None):
    ax.set_facecolor(PANEL)
    ax.grid(True, color=GRID, linewidth=0.6, alpha=0.9)
    ax.set_axisbelow(True)
    if title:
        ax.set_title(title, loc="left", pad=8)


def footnote(fig, text, y=0.005):
    fig.text(0.055, y, text, ha="left", va="bottom", fontsize=7.2, color=MUTED, wrap=True)


# ============================================================================
# 1. baseline_by_tf.png
# ============================================================================
def fig_baseline_by_tf():
    rows = read_csv(BASE / "baseline_by_tf.csv")
    tfs = ["5m", "15m", "30m", "60m"]
    horizons = [5, 10, 20]
    lookup = {(r["timeframe"], int(r["horizon_bars"])): r for r in rows}

    fig, ax = plt.subplots(figsize=(12, 5.8))
    panel(ax, "Unconditional forward return by timeframe and horizon")
    ypos, labels = [], []
    y = 0.0
    for tf in tfs:
        for h in horizons:
            r = lookup[(tf, h)]
            long_pct = float(r["mean_ret_pct"])
            short_pct = -long_pct
            ax.barh(y + 0.19, long_pct, height=0.36, color=RED, alpha=0.92, zorder=3)
            ax.barh(y - 0.19, short_pct, height=0.36, color=GREEN, alpha=0.92, zorder=3)
            ax.text(long_pct - 0.004, y + 0.19, f"{long_pct:+.3f}%", va="center",
                    ha="right", fontsize=7, color=TEXT)
            labels.append(f"{tf}  +{h} bars")
            ypos.append(y)
            y += 1
        y += 0.7
    ax.axvline(0, color=TEXT, linewidth=1.0, alpha=0.8, zorder=4)
    ax.set_yticks(ypos)
    ax.set_yticklabels(labels, fontsize=8)
    ax.set_ylim(-0.7, y - 0.6)
    ax.set_xlim(-0.235, 0.235)
    ax.invert_yaxis()
    ax.set_xlabel("mean forward return, % of price (long baseline; short mirror is its negation)")
    ax.legend(handles=[Patch(color=RED, label="long baseline (bullish patterns)"),
                       Patch(color=GREEN, label="short mirror (bearish patterns)")],
              loc="upper right", ncol=1)
    footnote(fig, "Source: baseline-qa/baseline_by_tf.csv (13,469 5m / 4,514 15m / 2,259 30m / 1,132 60m bars, Oct 9 - Dec 18 2026). "
                  "Long baseline = mean close-to-close return over the next h bars; the short baseline is its exact mirror. "
                  "Win rates are 46-49%, so the drifts are small relative to the 70-516 pt return std.")
    fig.subplots_adjust(left=0.13, right=0.97, top=0.90, bottom=0.17)
    fig.savefig(OUT / "baseline_by_tf.png", dpi=140)
    plt.close(fig)


# ============================================================================
# 2. regime_path.png
# ============================================================================
def fig_regime_path():
    rows = read_csv(PRICE_5M)
    ts = [datetime.fromisoformat(r["datetime"]) for r in rows]
    close = [float(r["Close"]) for r in rows]
    n = len(close)
    fig, (ax, axd) = plt.subplots(2, 1, figsize=(12, 6.4), sharex=True,
                                 gridspec_kw={"height_ratios": [3.0, 1.0], "hspace": 0.08})
    panel(ax)
    panel(axd)
    ax.plot(ts, close, color=BLUE, linewidth=1.0)
    axd.fill_between(ts, 0, [0] * n, color=BG)
    peak, dd_series = close[0], []
    for v in close:
        peak = max(peak, v)
        dd_series.append(v - peak)
    axd.fill_between(ts, dd_series, 0, color=RED, alpha=0.45, linewidth=0)
    axd.plot(ts, dd_series, color=RED, linewidth=0.8)
    axd.set_ylabel("drawdown, pts", fontsize=9)
    axd.yaxis.set_major_formatter(matplotlib.ticker.FormatStrFormatter("%d"))

    bounds = [0, n // 3, 2 * n // 3, n]
    seg_names = ["first third", "middle third", "last third"]
    seg_cols = [RED, RED, GREEN]
    for i in range(3):
        a, b = bounds[i], bounds[i + 1] - 1
        ret = close[b] - close[a]
        shade = "#1C2129" if i % 2 == 0 else "#12171E"
        ax.axvspan(ts[a], ts[b], color=shade, zorder=0)
        axd.axvspan(ts[a], ts[b], color=shade, zorder=0)
        ax.annotate(f"{seg_names[i]}\n{ret:+,.0f} pts", xy=(ts[(a + b) // 2], close[(a + b) // 2]),
                    xytext=(0, 34), textcoords="offset points", ha="center", fontsize=9,
                    fontweight="bold", color=seg_cols[i])
        if i:
            ax.axvline(ts[a], color=GRID, linestyle="--", linewidth=0.9)
            axd.axvline(ts[a], color=GRID, linestyle="--", linewidth=0.9)
    # max drawdown marker
    pk_i = max(range(n), key=lambda i: close[i] if i < n // 2 else -1e18)
    tr_i = min(range(n), key=lambda i: close[i])
    ax.annotate(f"max drawdown {close[tr_i] - close[pk_i]:,.0f} pts\n"
                f"{close[pk_i]:,.0f} -> {close[tr_i]:,.0f}",
                xy=(ts[tr_i], close[tr_i]), xytext=(-120, -55), textcoords="offset points",
                fontsize=8.5, color=RED, arrowprops=dict(arrowstyle="->", color=RED, lw=1.0))
    ax.set_title("MNQ 5m path, cached Oct 9 - Dec 18 2026: V-shaped but only partly retraced", loc="left")
    ax.set_ylabel("MNQ price, pts")
    axd.set_xlabel("date (UTC)")
    axd.xaxis.set_major_locator(mdates.WeekdayLocator(byweekday=mdates.MO, interval=2))
    axd.xaxis.set_major_formatter(mdates.DateFormatter("%b %d"))
    footnote(fig, "Source: MNQ_W_PATTERN/data/MNQ_5m_UTC.csv (13,469 bars, 2026-10-09 04:05 to 2026-12-18 20:30 UTC; the w-iw/baseline lanes' cached window). "
                  "Thirds are equal bar counts: -2,406 / -2,462 / +1,815 pts, total -3,055 pts (-9.8%). The final third retraces ~48% of the -6,219-pt peak-to-trough drawdown, "
                  "so 'V-shaped' describes the path, not a full recovery: the sample is still a net bear regime.", y=0.008)
    fig.subplots_adjust(left=0.08, right=0.98, top=0.92, bottom=0.17)
    fig.savefig(OUT / "regime_path.png", dpi=140)
    plt.close(fig)


# ============================================================================
# 3. evidence_forest.png
# ============================================================================
def fig_evidence_forest():
    # Verified values and their artifacts (CI = lane bootstrap interval, % return):
    harami = next(r for r in read_csv(ART / "candlestick-intraday/followup_checks.csv")
                  if r["lead"] == "5m_bullish_harami" and r["variant"] == "base_h20")
    even = next(r for r in read_csv(ART / "mnq-15m-30m/followup_bootstrap.csv")
                if r["tf"] == "15m" and r["pattern_id"] == "evening_star")
    ihs = next(r for r in read_csv(ART / "reversal-core-intraday/summary.csv")
               if r["pattern_id"] == "inverse_head_shoulders" and r["timeframe"] == "30m")
    wiw = next(r for r in read_csv(ART / "w-iw-validation/summary.csv")
               if r["group"] == "all_confirmed" and r["bucket"] == "all")
    abcd = next(r for r in read_csv(ART / "mnq-60m-daily/followup_deoverlap.csv")
                if r["lead"] == "abcd_bull" and r["deoverlap"] == "cool20" and r["horizon"] == "20")

    intraday = [
        ("W/IW confirmed h20", float(wiw["edge_fwd20"]),
         float(wiw["edge_ci_lo"]), float(wiw["edge_ci_hi"]), "795 ev / 517 cl"),
        ("5m bullish harami h20", float(harami["edge_pct"]),
         float(harami["boot_ci_lo"]), float(harami["boot_ci_hi"]), "n=620"),
        ("15m evening star h10", float(even["mean_s10"]),
         float(even["ci95_lo"]), float(even["ci95_hi"]), "n=47"),
        ("30m inverse H&S h20", float(ihs["edge_mean20_pct"]),
         float(ihs["boot_ci_lo20"]), float(ihs["boot_ci_hi20"]), "n=75"),
    ]
    daily = [("daily bullish ABCD +20d", 100 * float(abcd["mean"]),
              100 * float(abcd["ci_lo"]), 100 * float(abcd["ci_hi"]), "n=16, cool20")]

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(12, 5.2), gridspec_kw={"width_ratios": [2.15, 1.0], "wspace": 0.30})
    panel(ax1, "Intraday candidates (mean excess return, %)")
    panel(ax2, "Daily (raw 20-day mean, %)")

    def draw(ax, items, xlim, inside_text=False):
        ys = list(range(len(items)))[::-1]
        for y, (label, val, lo, hi, nlab) in zip(ys, items):
            col = GREEN if lo > 0 else (RED if hi < 0 else YELLOW)
            ax.errorbar(val, y, xerr=[[val - lo], [hi - val]], fmt="o", color=col,
                        ecolor=col, elinewidth=1.6, capsize=4, markersize=7, zorder=3)
            if inside_text:
                ax.text(0.05, y - 0.55, f"{val:+.3f}  [{lo:+.3f}, {hi:+.3f}]\n{nlab}",
                        va="top", ha="left", fontsize=8.2, color=TEXT)
            else:
                ax.text(hi + (xlim[1] - xlim[0]) * 0.018, y,
                        f"{val:+.3f} [{lo:+.3f}, {hi:+.3f}]  {nlab}", va="center",
                        fontsize=7.2, color=TEXT)
        ax.axvline(0, color=TEXT, linewidth=1.0, alpha=0.8, zorder=2)
        ax.set_yticks(ys)
        ax.set_yticklabels([it[0] for it in items], fontsize=8.6)
        ax.set_ylim(-1.15, len(items) - 0.3)
        ax.set_xlim(*xlim)
        ax.grid(axis="y", visible=False)

    draw(ax1, intraday, (-0.22, 1.10))
    ax1.set_xlabel("percentage points of forward return (0 = no edge)")
    draw(ax2, daily, (-0.6, 8.8), inside_text=True)
    ax2.axvline(100 * 0.0105, color=MUTED, linestyle="--", linewidth=1.0)
    ax2.text(100 * 0.0105 + 0.15, 0.45, "5y long baseline +1.05%", color=MUTED, fontsize=7.5)
    ax2.set_xlabel("percent return over +20 days")

    handles = [Line2D([], [], marker="o", color=YELLOW, linestyle="none", label="95% CI spans 0"),
               Line2D([], [], marker="o", color=GREEN, linestyle="none", label="95% CI excludes 0"),
               Line2D([], [], marker="o", color=RED, linestyle="none", label="95% CI below 0")]
    ax1.legend(handles=handles, loc="upper right", ncol=1)
    footnote(fig, "Units are percentage points of forward price return. Harami, 30m IHS and W/IW are excess vs a direction-matched baseline; 15m evening star is mean return at +10 bars "
                  "(baseline ~0); daily ABCD is the raw +20-day mean. Sources: candlestick-intraday/followup_checks.csv, mnq-15m-30m/followup_bootstrap.csv, "
                  "reversal-core-intraday/summary.csv, w-iw-validation/summary.csv, mnq-60m-daily/followup_deoverlap.csv. None survives multiplicity correction: harami Bonferroni 1.0, "
                  "evening star BH q=.315, IHS p=.102 / BH rejects nothing, W/IW p=.51, daily ABCD BH q=1.0 despite its CI excluding 0.", y=0.012)
    fig.subplots_adjust(left=0.16, right=0.985, top=0.88, bottom=0.24)
    fig.savefig(OUT / "evidence_forest.png", dpi=140)
    plt.close(fig)


# ============================================================================
# 4. cost_hurdle.png
# ============================================================================
def fig_cost_hurdle():
    cost_rows = [r for r in read_csv(BASE / "cost_vs_baseline.csv") if r["horizon_bars"] == "5"]
    tfs = [r["timeframe"] for r in cost_rows]
    atr = [float(r["atr14_median_pts"]) for r in cost_rows]
    cost_pct_atr = [float(r["cost_pct_of_atr"]) for r in cost_rows]  # at base 1.25 pts
    base_cost = 1.25

    be = read_csv(BASE / "breakeven_winrate.csv")
    risks = [10, 20, 35, 63, 94, 141]
    costs = [0.62, 1.25, 2.0]  # the cost levels actually tabulated in breakeven_winrate.csv

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(12, 5.5), gridspec_kw={"wspace": 0.24})
    panel(ax1, "Round-turn cost as % of median ATR14")
    x = range(len(tfs))
    lo = [c * 0.5 / base_cost for c in cost_pct_atr]
    hi = [c * 2.0 / base_cost for c in cost_pct_atr]
    ax1.bar(x, cost_pct_atr, color=BLUE, width=0.55, zorder=3)
    ax1.errorbar(x, cost_pct_atr, yerr=[[c - l for c, l in zip(cost_pct_atr, lo)],
                                       [h - c for c, h in zip(cost_pct_atr, hi)]],
                 fmt="none", ecolor=TEXT, elinewidth=1.3, capsize=5, zorder=4)
    for xi, c in zip(x, cost_pct_atr):
        ax1.text(xi, c + 0.12, f"{c:.2f}%", ha="center", fontsize=8.5, fontweight="bold")
    ax1.set_xticks(list(x))
    ax1.set_xticklabels([f"{tf}\nATR {a:.0f} pts" for tf, a in zip(tfs, atr)], fontsize=8)
    ax1.set_ylabel("cost / median ATR14, %")
    ax1.set_ylim(0, 8.2)
    ax1.legend(handles=[Patch(color=BLUE, label="base 1.25 pts"),
                        Line2D([], [], color=TEXT, marker="_", markersize=10, linestyle="none",
                               label="range 0.5 - 2.5 pts")], loc="upper right")

    panel(ax2, "Break-even win rate at 1R (cost 0.62 / 1.25 / 2.0 pts)")
    xs = list(range(len(risks)))
    colors = {0.62: GREEN, 1.25: YELLOW, 2.0: RED}
    for cost in costs:
        vals = []
        for risk in risks:
            row = next(r for r in be if abs(float(r["cost_pts"]) - cost) < 1e-9
                       and float(r["risk_pts"]) == risk and float(r["reward_r"]) == 1.0)
            vals.append(100 * float(row["breakeven_win_rate"]))
        ax2.plot(xs, vals, marker="o", markersize=4.5, color=colors[cost], linewidth=1.6,
                 label=f"{cost:g} pts cost")
    ax2.axhline(50, color=MUTED, linestyle="--", linewidth=1.0)
    ax2.text(0.05, 50.35, "50% = no cost", ha="left", fontsize=7.5, color=MUTED)
    ax2.text(0.40, 0.80, "At base cost (1.25 pts), 1R break-even:\n10-pt risk 56.2%  ·  35-pt risk 51.8%",
             transform=ax2.transAxes, ha="left", va="top", fontsize=8, color=TEXT,
             bbox=dict(boxstyle="round,pad=0.35", facecolor=BG, edgecolor=GRID))
    ax2.set_xticks(xs)
    ax2.set_xticklabels([str(r) for r in risks])
    ax2.set_xlabel("1R risk, pts")
    ax2.set_ylabel("break-even win rate, %")
    ax2.set_ylim(48, 62)
    ax2.legend(loc="upper right")
    footnote(fig, "Source: baseline-qa/cost_vs_baseline.csv and breakeven_winrate.csv. MNQ = $2/point, tick 0.25 pt. Base round turn 1.25 pts ($2.50: $1.50 commission + 2 ticks slippage); "
                  "practical range 0.5-2.5 pts. A 5m 35-pt 1R stop needs 51.8% wins at base cost, a 10-pt stop 56.2%; at 2R those fall to 34.5% / 37.5%. "
                  "Cost is first-order for 5m/channel-scale edges (1-15 pts) and second-order for ~80-pt 30m IHS-scale effects.", y=0.012)
    fig.subplots_adjust(left=0.075, right=0.98, top=0.90, bottom=0.20, wspace=0.25)
    fig.savefig(OUT / "cost_hurdle.png", dpi=140)
    plt.close(fig)


# ============================================================================
# 5. detector_coverage.png
# ============================================================================
def fig_detector_coverage():
    rows = read_csv(BASE / "detector_summary.csv")
    rows.sort(key=lambda r: -int(r["total_episodes"]))
    silent = [r for r in rows if int(r["total_hits"]) == 0]
    rare = [r for r in rows if 0 < int(r["total_episodes"]) < 5]
    active = [r for r in rows if int(r["total_episodes"]) >= 5]
    assert len(rows) == 49 and len(silent) == 8 and len(rare) == 7 and len(active) == 34

    fig, (axl, axr) = plt.subplots(1, 2, figsize=(12, 8.4), gridspec_kw={"width_ratios": [1.0, 2.9], "wspace": 0.22})
    panel(axl, "49 registered detectors")
    cats = [("Active (>=5 episodes)", len(active), BLUE),
            ("Rare (1-4 episodes)", len(rare), YELLOW),
            ("Silent (never fired)", len(silent), MUTED)]
    for i, (lab, v, col) in enumerate(cats):
        axl.barh(2 - i, v, color=col, height=0.6)
        axl.text(v + 0.6, 2 - i, str(v), va="center", fontsize=12, fontweight="bold")
    axl.set_yticks([2, 1, 0])
    axl.set_yticklabels([c[0] for c in cats], fontsize=8.5)
    axl.set_xlim(0, 40)
    axl.set_ylim(-0.6, 2.6)
    axl.set_xlabel("detectors")

    panel(axr, "Episodes per detector (sorted; 49 detectors, 363 evaluation points)")
    ys = list(range(len(rows)))[::-1]
    for y, r in zip(ys, rows):
        ep = int(r["total_episodes"])
        hits = int(r["total_hits"])
        col = MUTED if hits == 0 else (YELLOW if ep < 5 else BLUE)
        axr.barh(y, ep, color=col, height=0.72)
        axr.text(ep + 6, y, f"{ep}" + ("" if ep == hits else f" ({hits} hits)"),
                 va="center", fontsize=5.8, color=TEXT if ep else MUTED)
    axr.set_yticks(ys)
    axr.set_yticklabels([r["pattern_id"] for r in rows], fontsize=6.4)
    axr.set_xlim(0, 820)
    axr.set_xlabel("episodes")
    axr.grid(axis="y", visible=False)
    handles = [Patch(color=BLUE, label="active (>=5 episodes)"),
               Patch(color=YELLOW, label="rare (1-4 episodes)"),
               Patch(color=MUTED, label="never fired")]
    axr.legend(handles=handles, loc="lower right")
    footnote(fig, "Source: baseline-qa/detector_summary.csv and detector_coverage.csv (400-bar window, subsampled strides; counts are lower bounds on a full-bar scan). "
                  "Silent detectors: broadening_formation, crab, exhaustion_gap, gartley, island_reversal, symmetric_triangle, v_bottom, v_top. "
                  "v_bottom/v_top cannot fire by construction (they require an >=8% leg in <=20 bars; the max observed 20-bar leg is 5.4-8.0%).", y=0.006)
    fig.subplots_adjust(left=0.175, right=0.985, top=0.93, bottom=0.10, wspace=0.40)
    fig.savefig(OUT / "detector_coverage.png", dpi=140)
    plt.close(fig)


# ============================================================================
# 6. detector_status.png
# ============================================================================
def fig_detector_status():
    eps = read_csv(BASE / "detector_episodes_qa.csv")
    status = {k: sum(1 for r in eps if r["status"] == k) for k in ("confirmed", "forming", "failed")}
    total = sum(status.values())
    targets = sorted(float(r["target_atr_ratio"]) for r in eps
                     if r["target_atr_ratio"] not in ("", "nan", "NaN")
                     and math.isfinite(float(r["target_atr_ratio"])))
    n = len(targets)
    share5 = sum(v > 5 for v in targets) / n
    med = statistics.median(targets)
    p90 = targets[int(0.9 * (n - 1))]
    post = [r for r in read_csv(BASE / "detector_qa_posthoc.csv")
            if int(float(r["episodes"])) >= 10]
    post.sort(key=lambda r: -float(r["target_gt5atr_share"]))
    top = post[:6]

    fig, (ax1, ax2, ax3) = plt.subplots(1, 3, figsize=(12, 5.4),
                                       gridspec_kw={"width_ratios": [1.0, 1.25, 1.05], "wspace": 0.3})
    # donut
    vals = [status["confirmed"], status["forming"], status["failed"]]
    cols = [GREEN, YELLOW, RED]
    wedges, _ = ax1.pie(vals, colors=cols, startangle=90, counterclock=False,
                       wedgeprops=dict(width=0.40, edgecolor=BG, linewidth=1.5))
    ax1.set_title("Episode QA status (n=4,049)", loc="center", fontsize=10.5)
    ax1.text(0, 0.08, "25.7%", ha="center", fontsize=17, fontweight="bold", color=RED)
    ax1.text(0, -0.14, "failed", ha="center", fontsize=8.5, color=MUTED)
    ax1.legend(handles=[Patch(color=c, label=f"{k.capitalize()}  {v:,}  ({100 * v / total:.1f}%)")
                        for k, v, c in zip(("confirmed", "forming", "failed"), vals, cols)],
               loc="lower center", bbox_to_anchor=(0.5, -0.14), ncol=1)

    # target ATR histogram (clipped)
    panel(ax2, "Target distance in ATR (29.0% > 5 ATR)")
    clipped = [min(v, 15) for v in targets]
    ax2.hist(clipped, bins=[i * 0.5 for i in range(31)], color=BLUE, alpha=0.9, zorder=3)
    ax2.axvline(5, color=YELLOW, linestyle="--", linewidth=1.3)
    ax2.axvline(med, color=GREEN, linestyle="-", linewidth=1.3)
    ax2.text(5.2, ax2.get_ylim()[1] * 0.92, "5 ATR", color=YELLOW, fontsize=8)
    ax2.text(med + 0.2, ax2.get_ylim()[1] * 0.78, f"median {med:.2f}", color=GREEN, fontsize=8)
    ax2.set_xlabel("target / ATR14 (clipped at 15)")
    ax2.set_ylabel("episodes")
    ax2.text(0.98, 0.62, f"29.0% > 5 ATR\np90 {p90:.2f} ATR\nmax 81.4 ATR",
             transform=ax2.transAxes, ha="right", fontsize=8.5, color=TEXT,
             bbox=dict(boxstyle="round,pad=0.35", facecolor=BG, edgecolor=GRID))

    # worst patterns
    panel(ax3, "Worst >5-ATR share (n >= 10)")
    ys = list(range(len(top)))[::-1]
    for y, r in zip(ys, top):
        v = 100 * float(r["target_gt5atr_share"])
        ax3.barh(y, v, color=RED, height=0.62)
        ax3.text(v + 1.5, y, f"{v:.0f}%  (n={int(float(r['episodes']))})", va="center", fontsize=7.5)
    ax3.set_yticks(ys)
    ax3.set_yticklabels([r["pattern_id"] for r in top], fontsize=8)
    ax3.set_xlim(0, 128)
    ax3.set_xlabel("% of episodes with target > 5 ATR")
    ax3.grid(axis="y", visible=False)
    footnote(fig, "Source: baseline-qa/detector_episodes_qa.csv (target_atr_ratio), detector_summary.csv and detector_qa_posthoc.csv. Status is detector metadata, not an outcome: "
                  "'failed' is 25.7% of episodes and must not be traded as confirmed. Measured-move targets are often unreachable; cup_handle and rounding_bottom are >5 ATR in 100% of episodes; "
                  "across the 33 patterns with n>=10 the median >5-ATR share is 36.5%.", y=0.012)
    fig.subplots_adjust(left=0.06, right=0.985, top=0.89, bottom=0.18, wspace=0.32)
    fig.savefig(OUT / "detector_status.png", dpi=140)
    plt.close(fig)


# ============================================================================
# 7. event_counts_by_lane.png
# ============================================================================
def fig_event_counts_by_lane():
    # (lane, {tf: count}) - counts as analysed by each lane (see footnote)
    lanes = {
        "reversal-core-intraday": {"5m": 4623, "15m": 1386, "30m": 617, "60m": 326},
        "candlestick-intraday": {"5m": 3329, "15m": 1182, "30m": 579, "60m": 295},
        "mnq-5m-broad": {"5m": 4355},
        "mnq-15m-30m": {"15m": 1584, "30m": 1036},
        "continuation-intraday": {"5m": 1064, "15m": 449, "30m": 296, "60m": 159},
        "w-iw-validation": {"5m": 336, "15m": 101, "30m": 54, "60m": 27, "60m ext": 261, "1d": 16},
        "mnq-60m-daily": {"60m": 403, "1d": 468},
        "cup-gaps-harmonics": {"5m": 423, "15m": 204, "30m": 92, "60m": 43},
        "reversal-patterns": {"5m": 179, "15m": 81, "30m": 36, "60m": 18},
    }
    order = ["5m", "15m", "30m", "60m", "60m ext", "1d"]
    colors = {"5m": BLUE, "15m": GREEN, "30m": YELLOW, "60m": RED, "60m ext": MUTED, "1d": PURPLE}
    items = sorted(lanes.items(), key=lambda kv: -sum(kv[1].values()))
    fig, ax = plt.subplots(figsize=(12, 6.0))
    panel(ax, "Events analysed per research lane, by timeframe")

    for y, (lane, counts) in enumerate(items[::-1]):
        left = 0
        for tf in order:
            v = counts.get(tf, 0)
            if not v:
                continue
            ax.barh(y, v, left=left, color=colors[tf], height=0.66,
                    edgecolor=BG, linewidth=0.6)
            if v >= 260:
                ax.text(left + v / 2, y, f"{v:,}", ha="center", va="center", fontsize=6.8,
                        color="#0D1117", fontweight="bold")
            left += v
        ax.text(left + 40, y, f"{left:,}", va="center", fontsize=8.5, fontweight="bold")
    ax.set_yticks(range(len(items)))
    ax.set_yticklabels([kv[0] for kv in items[::-1]], fontsize=8.5)
    ax.set_xlim(0, 7900)
    ax.set_xlabel("events (as analysed; overlapping, not independent)")
    ax.grid(axis="y", visible=False)
    handles = [Patch(color=colors[tf], label=tf) for tf in order]
    ax.legend(handles=handles, loc="lower right", ncol=2, title="timeframe", title_fontsize=8)
    footnote(fig, "Counts are the event sets each lane analysed, from its events file or documented headline: reversal-core 6,952 and candlestick 5,385 events (events.csv by timeframe); "
                  "mnq-5m-broad 4,355 (34/49 detectors, 3,637 entry bars); mnq-15m-30m 2,620 deduped fresh hits (1,584 15m + 1,036 30m); continuation 1,968; w-iw 795 confirmed (517 clusters); "
                  "60m/daily 871 (403 + 468); cup/gaps/harmonics 762; reversal-patterns 314. The QA scan (baseline-qa, 4,049 episodes) is a detector sweep, not a lane event set. "
                  "Lanes share the same price sample and overlapping windows, so bars must not be summed as independent evidence.", y=0.006)
    fig.tight_layout(rect=(0, 0.075, 1, 1))
    fig.savefig(OUT / "event_counts_by_lane.png", dpi=140)
    plt.close(fig)


# ============================================================================
# 8. mfee_mae_positioning.png
# ============================================================================
def fig_mfe_mae():
    rows = [r for r in read_csv(BASE / "pattern_screen_summary.csv")
            if int(r["n_clusters"]) >= 20]
    rows.sort(key=lambda r: float(r["med_mfe20_R"]))
    fig, ax = plt.subplots(figsize=(12, 6.6))
    panel(ax, "Median MFE vs MAE at +20 bars, in R (clusters, n >= 20)")
    for y, r in enumerate(rows):
        mfe = float(r["med_mfe20_R"])
        mae = -abs(float(r["med_mae20_R"]))
        ax.plot([mae, mfe], [y, y], color=GRID, linewidth=1.4, zorder=1)
        ax.scatter([mfe], [y], color=GREEN, s=26, zorder=3)
        ax.scatter([mae], [y], color=RED, s=26, zorder=3)
        ax.text(max(mfe, 0) + 0.18, y, f"{mfe:.2f} / {abs(mae):.2f}  (n={r['n_clusters']})",
                va="center", fontsize=6.6, color=MUTED)
    ax.axvline(0, color=TEXT, linewidth=1.0)
    ax.set_yticks(range(len(rows)))
    ax.set_yticklabels([r["pattern_id"] for r in rows], fontsize=7.4)
    ax.set_xlabel("R multiples (0 = entry; MAE plotted negative)")
    ax.set_xlim(-5.2, 7.6)
    ax.grid(axis="y", visible=False)
    ax.legend(handles=[Line2D([], [], marker="o", color=GREEN, linestyle="none", label="median MFE"),
                       Line2D([], [], marker="o", color=RED, linestyle="none", label="median MAE (magnitude)")],
              loc="lower right")
    footnote(fig, "Source: baseline-qa/pattern_screen_summary.csv (clusters with valid risk; fixed-R screen using each hit's stop as risk, entry next open, +1R/+2R before -1R within 100 bars). "
                  "This is a descriptive geometry panel, not evidence: MFE/MAE are in R units and MAE is stored as a magnitude, plotted negative here. "
                  "Patterns with n<20 clusters are omitted. The screen does not correct for regime timing (H&S and inverse H&S cluster in opposite regimes).", y=0.006)
    fig.tight_layout(rect=(0, 0.055, 1, 1))
    fig.savefig(OUT / "mfee_mae_positioning.png", dpi=140)
    plt.close(fig)


MANIFEST = [
    {
        "file": "figures/overview/baseline_by_tf.png",
        "title": "Unconditional forward return by timeframe and horizon",
        "caption": "Mean close-to-close forward return at +5/+10/+20 bars for 5m/15m/30m/60m. The long baseline is negative at every timeframe and horizon (-1.14 to -63.11 pts), so bearish patterns get a drift tailwind and bullish patterns fight one. Direction-matched baselines are mandatory.",
        "alt": "Horizontal diverging bar chart with 12 rows (four timeframes by three horizons). Long baselines are red bars to the left of zero, at every row; green short-mirror bars extend to the right by the same amount. Values range from -0.0035% at 5m +5 to -0.197% at 60m +20.",
        "section": "Methodology, baselines and costs",
    },
    {
        "file": "figures/overview/regime_path.png",
        "title": "MNQ 5m price path, Oct 9 - Dec 18 2026",
        "caption": "The cached 5m sample fell -3,055 pts (-9.8%) from 31,122 to 28,067. Equal thirds returned -2,406 / -2,462 / +1,815 pts: a V-shaped path, but the final third retraces only ~48% of the -6,219-pt peak-to-trough drawdown, so the sample remains a net bear regime.",
        "alt": "Top panel: blue 5m close line falling from about 31,100 to a low near 25,065 in late November, then recovering to about 28,067. Shaded thirds are annotated -2,406, -2,462 and +1,815 pts. Bottom panel: red drawdown from the running peak, reaching about -6,219 pts.",
        "section": "Methodology, baselines and costs",
    },
    {
        "file": "figures/overview/evidence_forest.png",
        "title": "Candidate effects with 95% bootstrap CIs",
        "caption": "Key intraday candidates (left) and daily ABCD (right) in percentage points of return, with the lanes' 95% bootstrap CIs and a zero line. Every intraday CI spans zero; daily ABCD's CI excludes zero but it has BH q=1.0. Nothing here survives multiplicity correction.",
        "alt": "Forest plot. Left panel: W/IW +0.001 [-0.093, 0.092], 5m harami +0.045 [-0.007, 0.067], 15m evening star +0.215 [0.051, 0.381], 30m inverse H&S +0.383 [-0.055, 0.631], all yellow except evening star which is green. Right panel: daily ABCD +3.05 [0.18, 5.77], green, with a dashed line at the +1.05% long baseline.",
        "section": "Evidence tiers",
    },
    {
        "file": "figures/overview/cost_hurdle.png",
        "title": "Round-turn cost hurdle: ATR share and break-even win rate",
        "caption": "Left: base 1.25-pt round-turn cost is 3.55% of 5m median ATR, falling to 0.89% at 60m; whiskers span the 0.5-2.5 pt range. Right: break-even win rate at 1R by risk, at 0.5/1.25/2.0 pts cost. At base cost a 10-pt stop needs 56.2% wins and a 35-pt stop 51.8%.",
        "alt": "Left: blue bars of cost as percent of ATR14, 3.55, 1.98, 1.33 and 0.89 for 5m to 60m, with vertical range whiskers 1.4-7.1, 0.8-4.0, 0.5-2.7 and 0.4-1.8. Right: three declining lines of break-even win rate versus 1R risk from 10 to 141 points, between about 50.4 and 60 percent, with a dashed 50 percent no-cost line.",
        "section": "Methodology, baselines and costs",
    },
    {
        "file": "figures/overview/detector_coverage.png",
        "title": "Detector coverage across 49 registered patterns",
        "caption": "41/49 detectors fired (5,488 raw hits to 4,049 episodes), 8 never fired and 7 have fewer than 5 episodes. The right panel sorts every detector by episodes; the left splits the registry into active, rare and silent.",
        "alt": "Left: three horizontal bars - 34 active (at least 5 episodes), 7 rare (1-4 episodes), 8 silent. Right: 49 sorted horizontal episode bars, with one_two_three_reversal highest at 580 and the silent detectors at zero, colored blue, yellow and gray.",
        "section": "Detector QA and action items",
    },
    {
        "file": "figures/overview/detector_status.png",
        "title": "Episode status and target realism",
        "caption": "Of 4,049 QA episodes, 42.4% are confirmed, 32.0% forming and 25.7% failed. Measured-move targets are often extreme: 29.0% exceed 5 ATR, median 2.48, p90 10.15, max 81.4; cup_handle and rounding_bottom are 100% above 5 ATR.",
        "alt": "Three panels: a donut with 1,715 confirmed (green), 1,294 forming (yellow), 1,040 failed (red); a histogram of target/ATR clipped at 15 with median 2.48 and a 5-ATR line, annotated 29.0% above 5 ATR; and horizontal bars of the worst above-5-ATR shares, led by cup_handle and rounding_bottom at 100%.",
        "section": "Detector QA and action items",
    },
    {
        "file": "figures/overview/event_counts_by_lane.png",
        "title": "Events analysed per lane, by timeframe",
        "caption": "Event-set sizes across the nine research lanes (2,620 to 6,952 for the multi-timeframe lanes; 795 confirmed W/IW). Bars stack by timeframe but the lanes share one price sample and overlapping windows, so they are not independent evidence and must not be summed.",
        "alt": "Horizontal stacked bars sorted by total: reversal-core 6,952, candlestick 5,385, 5m-broad 4,355, 15m-30m 2,620, continuation 1,968, daily/60m 871, W/IW 795, cup/gaps/harmonics 762, reversal-patterns 314; segments colored by timeframe with totals labeled.",
        "section": "Findings by lane",
    },
    {
        "file": "figures/overview/mfee_mae_positioning.png",
        "title": "Median MFE vs MAE at +20 bars (R units)",
        "caption": "Descriptive fixed-R geometry for the 26 patterns with at least 20 clusters: median favourable excursion (green) and median adverse excursion (red, plotted negative) in R. Many patterns have median MAE larger than median MFE; this is not evidence of edge.",
        "alt": "Dumbbell chart with one row per pattern, red dot on the negative MAE side and green dot on the MFE side connected by a gray line, sorted by MFE. Bullish_harami and bearish_harami have the widest MFE near 4R while one_two_three_reversal has the smallest near 1R; MAE is often larger than MFE.",
        "section": "Findings by pattern group",
    },
]


def write_manifest():
    with open(OUT / "manifest.json", "w") as fh:
        json.dump(MANIFEST, fh, indent=2)
        fh.write("\n")


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    fig_baseline_by_tf()
    fig_regime_path()
    fig_evidence_forest()
    fig_cost_hurdle()
    fig_detector_coverage()
    fig_detector_status()
    fig_event_counts_by_lane()
    fig_mfe_mae()
    write_manifest()
    print("wrote figures to", OUT)
