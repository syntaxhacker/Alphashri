#!/usr/bin/env python
"""Render the figures for the OPTIONS_REAL_5Y quant report.

Every plotted number is computed at runtime from the files in ``out/``.
Nothing is hardcoded. If an input file or a required panel is missing the
figure is skipped with a printed warning instead of failing the run.

Run:
    /home/mysyntax/Documents/Alphashri/stock-screener-ui/.venv/bin/python figures.py
"""
from __future__ import annotations

import json
import os
import sys
import warnings

import numpy as np
import pandas as pd
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.colors import TwoSlopeNorm, LinearSegmentedColormap
from matplotlib.ticker import MaxNLocator

# --------------------------------------------------------------------------
# paths / theme
# --------------------------------------------------------------------------
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "out")
FIG = os.path.join(HERE, "figures")
os.makedirs(FIG, exist_ok=True)

FACE = "#0b0f14"
GRID = "#1e293b"
TXT = "#e2e8f0"
PRIMARY = "#2563eb"
POSITIVE = "#16a34a"
NEGATIVE = "#dc2626"
WARN = "#f59e0b"
REGIME_COLORS = {"2020-2021": PRIMARY, "2022-2023": WARN, "2024-2025": POSITIVE}

plt.rcParams.update({
    "figure.facecolor": FACE,
    "savefig.facecolor": FACE,
    "axes.facecolor": FACE,
    "axes.edgecolor": GRID,
    "axes.labelcolor": TXT,
    "axes.titlecolor": TXT,
    "axes.grid": True,
    "grid.color": GRID,
    "grid.alpha": 0.5,
    "text.color": TXT,
    "xtick.color": TXT,
    "ytick.color": TXT,
    "xtick.labelsize": 8,
    "ytick.labelsize": 8,
    "axes.labelsize": 9,
    "axes.titlesize": 12,
    "axes.titleweight": "bold",
    "font.size": 9,
    "figure.dpi": 150,
    "savefig.dpi": 150,
    "legend.frameon": False,
    "legend.fontsize": 8,
})

# diverging map: negative -> face, 0 -> dark slate, positive -> primary/positive
DIVERGING = LinearSegmentedColormap.from_list(
    "fin_div", [NEGATIVE, "#3b1f24", "#0b0f14", "#14304f", PRIMARY]
)

REPORT: list[str] = []
SAVED: list[str] = []


def warn(msg: str) -> None:
    print(f"[WARN] {msg}")
    REPORT.append(f"[WARN] {msg}")


def note(msg: str) -> None:
    print(f"[INFO] {msg}")
    REPORT.append(msg)


def finish(fig, name: str, rect=None) -> None:
    path = os.path.join(FIG, name)
    fig.tight_layout(rect=rect)
    fig.savefig(path, facecolor=FACE)
    plt.close(fig)
    size = os.path.getsize(path)
    SAVED.append((name, size))
    print(f"[OK]   {name}  ({size:,} bytes)")


def style_ax(ax) -> None:
    for s in ("top", "right"):
        ax.spines[s].set_visible(False)
    for s in ("left", "bottom"):
        ax.spines[s].set_color(GRID)


def load_csv(name: str, **kw) -> pd.DataFrame | None:
    path = os.path.join(OUT, name)
    if not os.path.exists(path):
        warn(f"{name} not found at {path} - skipping dependent figure(s)")
        return None
    return pd.read_csv(path, **kw)


# --------------------------------------------------------------------------
# inputs
# --------------------------------------------------------------------------
structures = load_csv("structures.csv")
vrp_raw = load_csv("vrp.csv")
robust_csv = load_csv("robust.csv")
buyer = load_csv("buyer_cond.csv")

if vrp_raw is not None:
    n_before = len(vrp_raw)
    vrp = vrp_raw.drop_duplicates().reset_index(drop=True)
    if len(vrp) != n_before:
        note(f"vrp.csv: dropped {n_before - len(vrp)} exact duplicate cycle rows "
             f"({n_before} -> {len(vrp)})")
else:
    vrp = None

robust_json = None
_rj = os.path.join(OUT, "robust.json")
if os.path.exists(_rj):
    with open(_rj) as fh:
        robust_json = json.load(fh)
else:
    warn("robust.json not found - f04/f06 will be skipped")

FOCUS = {}
if robust_json and "focus" in robust_json:
    for k, v in robust_json["focus"].items():
        if isinstance(v, dict) and "mean" in v:
            FOCUS[k] = v

REGIMES = sorted(structures["regime"].unique()) if structures is not None else []
TARGETS = sorted(structures["target"].unique()) if structures is not None else []


# ==========================================================================
# f01 - variance risk premium
# ==========================================================================
def f01() -> None:
    if vrp is None or vrp.empty:
        warn("f01 skipped: vrp.csv missing/empty")
        return
    need = {"regime", "straddle_pts", "real_move_pts", "iv", "realised_sigma"}
    if not need.issubset(vrp.columns):
        warn(f"f01 skipped: vrp.csv missing columns {need - set(vrp.columns)}")
        return

    g = vrp.groupby("regime")
    means = pd.DataFrame({
        "straddle": g["straddle_pts"].mean(),
        "real": g["real_move_pts"].mean(),
        "iv": g["iv"].mean(),
        "rsig": g["realised_sigma"].mean(),
    }).reindex([r for r in REGIMES if r in g.groups] if REGIMES else None)

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(11, 4.4))
    x = np.arange(len(means))
    w = 0.38
    b1 = ax1.bar(x - w / 2, means["straddle"], w, color=PRIMARY,
                 label="mean implied straddle (pts)")
    b2 = ax1.bar(x + w / 2, means["real"], w, color=WARN,
                 label="mean realised move (pts)")
    for bars in (b1, b2):
        ax1.bar_label(bars, fmt="%.0f", fontsize=7, padding=2)
    ax1.set_xticks(x, means.index, fontsize=8)
    ax1.set_ylabel("points")
    ax1.set_ylim(0, float(max(means["straddle"].max(), means["real"].max())) * 1.28)
    ax1.set_title("Implied straddle price vs realised move by regime")
    ax1.legend(loc="upper left")
    style_ax(ax1)

    b3 = ax2.bar(x - w / 2, means["iv"] * 100, w, color=PRIMARY,
                 label="mean IV (annualised, vol pts)")
    b4 = ax2.bar(x + w / 2, means["rsig"] * 100, w, color=POSITIVE,
                 label="mean realised sigma (vol pts)")
    for bars in (b3, b4):
        ax2.bar_label(bars, fmt="%.1f", fontsize=7, padding=2)
    vrp_pts = (means["iv"] - means["rsig"]) * 100
    maxall = float(max(means["iv"].max(), means["rsig"].max())) * 100
    ax2.set_ylim(0, maxall * 1.46)
    for xi, val in zip(x, vrp_pts):
        pair_top = float(max(means["iv"].iloc[xi], means["rsig"].iloc[xi])) * 100
        ax2.annotate(f"VRP {val:+.1f}", (xi, pair_top * 1.14), ha="center",
                     fontsize=8, fontweight="bold", color=WARN)
    ax2.set_xticks(x, means.index, fontsize=8)
    ax2.set_ylabel("vol points")
    ax2.set_title("Implied vs realised vol by regime (VRP annotated)")
    ax2.legend(loc="upper left")
    style_ax(ax2)

    fig.suptitle("f01 - Short-vol edge: implied straddle/sigma above realised move in every regime",
                 fontsize=12, fontweight="bold", y=0.99)
    finish(fig, "f01_vrp.png", rect=[0, 0, 1, 0.92])

    for r in means.index:
        note(f"f01 {r}: straddle={means.loc[r,'straddle']:.1f} real={means.loc[r,'real']:.1f} "
             f"iv={means.loc[r,'iv']*100:.2f} rsig={means.loc[r,'rsig']*100:.2f} "
             f"VRP={(means.loc[r,'iv']-means.loc[r,'rsig'])*100:+.2f} vol pts")
    note(f"f01 overall: straddle={vrp['straddle_pts'].mean():.1f} real={vrp['real_move_pts'].mean():.1f} "
         f"VRP={(vrp['iv'].mean()-vrp['realised_sigma'].mean())*100:+.2f} vol pts")


# ==========================================================================
# f02 - mean pnl heatmap structure x target
# ==========================================================================
def f02() -> None:
    if structures is None:
        return
    piv = structures.pivot_table(index="structure", columns="target",
                                 values="pnl_pts", aggfunc="mean")
    cnt = structures.pivot_table(index="structure", columns="target",
                                 values="pnl_pts", aggfunc="count")
    order = piv.mean(axis=1).sort_values(ascending=False).index
    piv, cnt = piv.loc[order], cnt.loc[order]
    vmax = float(np.nanmax(np.abs(piv.values)))
    norm = TwoSlopeNorm(vmin=-vmax, vcenter=0.0, vmax=vmax)

    fig, ax = plt.subplots(figsize=(8.8, 6.2))
    im = ax.imshow(piv.values, cmap=DIVERGING, norm=norm, aspect="auto")
    ax.set_xticks(range(piv.shape[1]), [int(c) for c in piv.columns])
    ax.set_yticks(range(piv.shape[0]), piv.index, fontsize=8)
    ax.set_xlabel("target (DTE at entry)")
    for i in range(piv.shape[0]):
        for j in range(piv.shape[1]):
            v = piv.values[i, j]
            n = cnt.values[i, j]
            if np.isnan(v):
                txt = "n/a"
            else:
                txt = f"{v:+.0f}\nn={int(n)}"
            ax.text(j, i, txt, ha="center", va="center", fontsize=7,
                    color=TXT, fontweight="bold" if not np.isnan(v) and v > 0 else "normal")
    ax.set_title("f02 - Mean pnl (pts/cycle) by structure x target; warm = positive edge")
    ax.grid(False)
    cb = fig.colorbar(im, ax=ax, shrink=0.8)
    cb.set_label("mean pnl (pts)", color=TXT)
    cb.ax.tick_params(labelsize=8, colors=TXT)
    cb.outline.set_edgecolor(GRID)
    finish(fig, "f02_structure_heatmap.png")

    note("f02 structure ranks by mean pnl:")
    for s in order:
        note("   " + " ".join(f"t{int(t)}={piv.loc[s,t]:+.2f}" for t in piv.columns) + f"   [{s}]")


# ==========================================================================
# f03 - regime stability of the all-regime-positive structures
# ==========================================================================
def f03() -> None:
    if structures is None:
        return
    per = structures.groupby(["structure", "regime"])["pnl_pts"].mean().unstack("regime")
    present = [r for r in REGIMES if r in per.columns]
    stable = per[per[present].gt(0).all(axis=1)].dropna(subset=present)
    if stable.empty:
        warn("f03 skipped: no structure is positive in all regimes")
        return
    stable = stable.loc[stable.mean(axis=1).sort_values(ascending=False).index]

    fig, ax = plt.subplots(figsize=(10, 4.6))
    x = np.arange(len(stable))
    w = 0.8 / len(present)
    for k, r in enumerate(present):
        bars = ax.bar(x + k * w - 0.4 + w / 2, stable[r], w,
                      color=REGIME_COLORS.get(r, PRIMARY), label=r)
        ax.bar_label(bars, fmt="%.1f", fontsize=6.5, padding=1)
    ax.axhline(0, color=TXT, lw=0.8, alpha=0.6)
    ax.set_xticks(x, stable.index, fontsize=8, rotation=20, ha="right")
    ax.set_ylabel("mean pnl (pts/cycle)")
    ax.set_title("f03 - Structures positive in ALL three regimes (mean pnl per regime)")
    ax.legend(ncols=len(present), loc="upper right")
    style_ax(ax)
    finish(fig, "f03_regime_stability.png")

    note(f"f03 all-regime-positive structures ({len(stable)}): {list(stable.index)}")
    for s in stable.index:
        note("   " + s + ": " + " ".join(f"{r}={stable.loc[s,r]:+.2f}" for r in present))
    note("f03 excluded (not positive in every regime): " +
         ", ".join(sorted(set(per.index) - set(stable.index))))


# ==========================================================================
# f04 - cost sweep for the focus pairs
# ==========================================================================
def f04() -> None:
    if robust_csv is None:
        return
    if not FOCUS:
        warn("f04 skipped: robust.json focus set unavailable")
        return
    pairs = set()
    for k in FOCUS:
        if "@" in k and not k.startswith("equity_"):
            s, t = k.rsplit("@", 1)
            try:
                pairs.add((s, int(t)))
            except ValueError:
                pass
    df = robust_csv.copy()
    df["_key"] = df["structure"] + "@" + df["target"].astype(int).astype(str)
    df = df[df.apply(lambda r: (r["structure"], int(r["target"])) in pairs, axis=1)]
    if df.empty:
        warn("f04 skipped: no robust.csv rows match the focus pairs")
        return

    fig, ax = plt.subplots(figsize=(8.4, 5.0))
    above3 = []
    for key, sub in df.groupby("_key"):
        sub = sub.sort_values("cost_mult")
        is_sell = sub["structure"].iloc[0].startswith("sell")
        col = PRIMARY if is_sell else NEGATIVE
        ax.plot(sub["cost_mult"], sub["mean"], "-o", color=col, lw=1.6, ms=4,
                label=key, alpha=0.9)
        last = sub.sort_values("cost_mult")["mean"].iloc[-1]
        if last > 0:
            above3.append(key)
    ax.axhline(0, color=TXT, lw=1.0, ls="--", alpha=0.8)
    ax.text(ax.get_xlim()[0], 0, " breakeven", va="bottom", ha="left",
            fontsize=7, color=TXT)
    ax.set_xticks(sorted(df["cost_mult"].unique()))
    ax.set_xlabel("cost multiplier (x base spread+slippage)")
    ax.set_ylabel("mean pnl (pts/cycle)")
    ax.set_title("f04 - Cost sensitivity: which seller edges survive 3x costs (blue=sell, red=buy)")
    ax.legend(loc="center left", ncols=2)
    style_ax(ax)
    finish(fig, "f04_cost_sweep.png")

    for key, sub in df.groupby("_key"):
        sub = sub.sort_values("cost_mult")
        note(f"f04 {key}: " + " ".join(
            f"x{int(r.cost_mult)}={r.mean:+.2f}" for r in sub.itertuples()))
    note(f"f04 stay above zero at 3x cost: {above3 if above3 else 'NONE'}")


# ==========================================================================
# f05 - equity curve + drawdown for sell_strangle_1s@3
# ==========================================================================
def f05() -> None:
    if structures is None:
        return
    target_key = "sell_strangle_1s"
    tgt = 3
    d = structures[(structures["structure"] == target_key) &
                   (structures["target"] == tgt)].copy()
    if d.empty:
        warn(f"f05 skipped: no rows for {target_key}@{tgt}")
        return
    d["date"] = pd.to_datetime(d["date"])
    d = d.sort_values("date")
    cum = d["pnl_pts"].cumsum().to_numpy()
    peak = np.maximum.accumulate(cum)
    dd = cum - peak
    max_dd = float(dd.min())
    max_dd_idx = int(np.argmin(dd))

    fig, ax = plt.subplots(figsize=(10, 4.4))
    ax.plot(d["date"], cum, color=PRIMARY, lw=1.8, label="cumulative pnl (pts)")
    ax.fill_between(d["date"], cum, peak, color=NEGATIVE, alpha=0.28,
                    label="drawdown region")
    ax.scatter([d["date"].iloc[max_dd_idx]], [cum[max_dd_idx]], color=NEGATIVE,
               zorder=5, s=30)
    ax.annotate(f"max DD {max_dd:,.1f} pts", (d["date"].iloc[max_dd_idx], cum[max_dd_idx]),
                textcoords="offset points", xytext=(10, -18), fontsize=8,
                color=NEGATIVE, fontweight="bold")
    ax.axhline(0, color=TXT, lw=0.8, alpha=0.4)
    ax.set_ylabel("cumulative points")
    ax.set_title(f"f05 - Equity curve {target_key}@{tgt} (n={len(d)} cycles, held to expiry)")
    ax.legend(loc="upper left")
    style_ax(ax)
    finish(fig, "f05_equity.png")

    note(f"f05 {target_key}@{tgt}: n={len(d)} total={cum[-1]:.1f} pts "
         f"maxDD={max_dd:.1f} pts at {d['date'].iloc[max_dd_idx].date()}")


# ==========================================================================
# f06 - bootstrap CI bars
# ==========================================================================
def f06() -> None:
    rows = [(k, v["mean"], v["boot95"]) for k, v in FOCUS.items()
            if isinstance(v.get("boot95"), (list, tuple)) and len(v["boot95"]) == 2]
    if not rows:
        warn("f06 skipped: no focus entries with boot95 in robust.json")
        return
    df = pd.DataFrame(rows, columns=["key", "mean", "ci"]).sort_values("mean")
    lo = df["ci"].apply(lambda c: c[0]).to_numpy(dtype=float)
    hi = df["ci"].apply(lambda c: c[1]).to_numpy(dtype=float)
    mean = df["mean"].to_numpy(dtype=float)
    colors = [POSITIVE if l > 0 else NEGATIVE for l in lo]

    fig, ax = plt.subplots(figsize=(8.6, 5.2))
    y = np.arange(len(df))
    err = np.vstack([mean - lo, hi - mean])
    ax.barh(y, mean, color=colors, alpha=0.85, height=0.6)
    ax.errorbar(mean, y, xerr=err, fmt="none", ecolor=TXT, elinewidth=1.3,
                capsize=4, alpha=0.9)
    ax.axvline(0, color=TXT, lw=1.0, ls="--", alpha=0.8)
    ax.set_yticks(y, df["key"], fontsize=8)
    for yi, m, l in zip(y, mean, lo):
        ax.annotate(f"{m:+.1f} [{l:+.1f}]", (m, yi), textcoords="offset points",
                    xytext=(6, 7), fontsize=7, color=TXT)
    ax.set_xlabel("mean pnl (pts/cycle) with 95% bootstrap CI")
    ax.set_title("f06 - Bootstrap 95% CI of mean edge (green = CI lower bound > 0)")
    style_ax(ax)
    finish(fig, "f06_bootstrap.png")

    for r in df.itertuples():
        note(f"f06 {r.key}: mean={r.mean:+.2f} CI=[{r.ci[0]:+.2f},{r.ci[1]:+.2f}] "
             f"{'POSITIVE' if r.ci[0] > 0 else 'includes/below 0'}")


# ==========================================================================
# f07 - buyer conditions heatmap (optional input)
# ==========================================================================
def f07() -> None:
    if buyer is None or buyer.empty:
        warn("f07 skipped: out/buyer_cond.csv absent or empty")
        return
    need = {"structure", "dim", "bucket", "mean"}
    if not need.issubset(buyer.columns):
        warn(f"f07 skipped: buyer_cond.csv missing {need - set(buyer.columns)}")
        return

    dim_order = list(dict.fromkeys(buyer["dim"]))          # first-appearance order
    row_labels, row_keys = [], []
    for dim in dim_order:
        sub = buyer[buyer["dim"] == dim]
        for b in dict.fromkeys(sub["bucket"].astype(str)):
            row_keys.append((dim, b))
            row_labels.append(f"{dim}:{b}")
    cols = list(dict.fromkeys(buyer["structure"]))
    mat = np.full((len(row_keys), len(cols)), np.nan)
    for i, (dim, b) in enumerate(row_keys):
        for j, s in enumerate(cols):
            m = buyer[(buyer["dim"] == dim) & (buyer["bucket"].astype(str) == b) &
                      (buyer["structure"] == s)]
            if not m.empty:
                mat[i, j] = m["mean"].mean()

    vmax = float(np.nanmax(np.abs(mat))) if np.isfinite(mat).any() else 1.0
    norm = TwoSlopeNorm(vmin=-vmax, vcenter=0.0, vmax=vmax)
    fig, ax = plt.subplots(figsize=(8.2, 7.4))
    im = ax.imshow(mat, cmap=DIVERGING, norm=norm, aspect="auto")
    ax.set_xticks(range(len(cols)), cols, rotation=20, ha="right", fontsize=8)
    ax.set_yticks(range(len(row_labels)), row_labels, fontsize=7.5)
    for i in range(mat.shape[0]):
        for j in range(mat.shape[1]):
            v = mat[i, j]
            ax.text(j, i, "-" if np.isnan(v) else f"{v:+.0f}", ha="center",
                    va="center", fontsize=7, color=TXT,
                    fontweight="bold" if np.isfinite(v) and v > 0 else "normal")
    ax.set_title("f07 - Buyer edge conditions: mean pnl (pts) by bucket x structure")
    ax.grid(False)
    cb = fig.colorbar(im, ax=ax, shrink=0.75)
    cb.set_label("mean pnl (pts)", color=TXT)
    cb.ax.tick_params(labelsize=8, colors=TXT)
    cb.outline.set_edgecolor(GRID)
    finish(fig, "f07_buyer_conditions.png")

    note(f"f07 buyer_cond dims={dim_order} structures={cols}")
    best = buyer.loc[buyer["mean"].idxmax()]
    note(f"f07 best buyer bucket: {best['structure']} {best['dim']}={best['bucket']} "
         f"mean={best['mean']:+.2f} n={int(best['n'])} win={best['win']*100:.1f}%")


# ==========================================================================
# f08 - seller vs buyer pnl distributions
# ==========================================================================
def f08() -> None:
    if structures is None:
        return
    fig, axes = plt.subplots(1, 2, figsize=(10.6, 4.2))
    for ax, (struct, tgt, col, side) in zip(
            axes,
            [("sell_strangle_1s", 3, POSITIVE, "seller"),
             ("buy_straddle", 3, NEGATIVE, "buyer")]):
        d = structures[(structures["structure"] == struct) &
                       (structures["target"] == tgt)]["pnl_pts"].to_numpy(dtype=float)
        if d.size == 0:
            ax.set_title(f"{struct}@{tgt}: NO DATA", fontsize=10)
            warn(f"f08 panel {struct}@{tgt} empty")
            style_ax(ax)
            continue
        m = float(np.mean(d))
        zero_share = float(np.mean(d > 0))
        ax.hist(d, bins=45, color=col, alpha=0.75, edgecolor=FACE, linewidth=0.3)
        ax.axvline(0, color=TXT, lw=1.0, ls="--", alpha=0.8)
        ax.axvline(m, color=WARN, lw=1.6, ls="-", alpha=0.95)
        ax.annotate(f"mean {m:+.1f}", (m, ax.get_ylim()[1] * 0.92),
                    textcoords="offset points", xytext=(4, 0), fontsize=8,
                    color=WARN, fontweight="bold")
        ax.set_title(f"{struct}@{tgt} ({side})  win {zero_share*100:.1f}%", fontsize=10)
        ax.set_xlabel("pnl (pts/cycle)")
        ax.set_ylabel("cycles")
        style_ax(ax)
        note(f"f08 {struct}@{tgt}: n={d.size} mean={m:+.2f} median={np.median(d):+.2f} "
             f"win(>0)={zero_share*100:.1f}% min={d.min():+.2f} max={d.max():+.2f} "
             f"skew={pd.Series(d).skew():+.2f}")
    fig.suptitle("f08 - Same DTE, opposite payoffs: seller (left, positive mean) vs buyer (right, negative mean)",
                 fontsize=12, fontweight="bold", y=0.99)
    finish(fig, "f08_distribution.png", rect=[0, 0, 1, 0.90])


# ==========================================================================
# f09 - realised move vs implied straddle
# ==========================================================================
def f09() -> None:
    if vrp is None:
        return
    xcol = "straddle_pts"
    if "implied_straddle" in vrp.columns:
        xcol = "implied_straddle"
    else:
        warn("f09: column 'implied_straddle' absent from vrp.csv; "
             "using 'straddle_pts' as the implied-straddle (implied move) proxy")
    if not {xcol, "real_move_pts", "regime"}.issubset(vrp.columns):
        warn("f09 skipped: required columns unavailable")
        return

    x = vrp[xcol].to_numpy(dtype=float)
    y = vrp["real_move_pts"].to_numpy(dtype=float)
    lim = float(max(np.nanmax(x), np.nanmax(y))) * 1.02
    below = float(np.mean(y < x) * 100)

    fig, ax = plt.subplots(figsize=(8.4, 6.2))
    for r in sorted(vrp["regime"].unique()):
        m = vrp["regime"] == r
        ax.scatter(x[m], y[m], s=16, alpha=0.6, color=REGIME_COLORS.get(r, PRIMARY),
                   label=r, edgecolors="none")
    ax.plot([0, lim], [0, lim], color=TXT, lw=1.2, ls="--", alpha=0.9,
            label="y = x (realised = implied)")
    ax.set_xlim(0, lim)
    ax.set_ylim(0, lim)
    ax.set_xlabel("implied straddle price (pts)")
    ax.set_ylabel("realised move to expiry (pts)")
    ax.set_title("f09 - Realised move vs implied straddle (below y=x = seller wins)")
    ax.annotate(f"seller win rate (below line): {below:.1f}%\nn={len(vrp)}",
                (0.03, 0.95), xycoords="axes fraction", va="top", fontsize=9,
                fontweight="bold", color=POSITIVE)
    leg = ax.legend(loc="lower right")
    style_ax(ax)
    finish(fig, "f09_real_move_vs_implied.png")

    by_reg = vrp.assign(below=y < x).groupby("regime")["below"].mean() * 100
    note(f"f09 overall seller win rate (realised < implied): {below:.1f}%  n={len(vrp)}")
    for r, v in by_reg.items():
        note(f"f09   {r}: {v:.1f}%")


# ==========================================================================
# f10 - DTE decay: seller vs buyer
# ==========================================================================
def f10() -> None:
    if structures is None:
        return
    structs = sorted({k.rsplit("@", 1)[0] for k in FOCUS if "@" in k and not k.startswith("equity_")})
    sell = [s for s in structs if s.startswith("sell")]
    buy = [s for s in structs if s.startswith("buy")]
    if not sell and not buy:
        warn("f10 skipped: focus set gives no seller/buyer structures")
        return

    fig, axes = plt.subplots(1, 2, figsize=(11, 4.4), sharey=True)
    for ax, group, base, side in ((axes[0], sell, PRIMARY, "SELLER (short vol)"),
                                  (axes[1], buy, NEGATIVE, "BUYER (long vol)")):
        if not group:
            ax.set_title(f"{side}: no structures", fontsize=10)
            style_ax(ax)
            continue
        piv = (structures[structures["structure"].isin(group)]
               .pivot_table(index="target", columns="structure", values="pnl_pts", aggfunc="mean"))
        x = np.arange(len(piv.index))
        w = 0.8 / len(group)
        for k, s in enumerate(piv.columns):
            bars = ax.bar(x + k * w - 0.4 + w / 2, piv[s].to_numpy(), w,
                          color=base, alpha=1.0 - 0.16 * k, label=s)
            ax.bar_label(bars, fmt="%.0f", fontsize=6.5, padding=1)
        ax.axhline(0, color=TXT, lw=0.8, alpha=0.6)
        ax.set_xticks(x, [int(t) for t in piv.index], fontsize=9)
        ax.set_xlabel("target (DTE at entry)")
        ax.set_title(side, fontsize=11)
        ax.legend(loc="best")
        style_ax(ax)
    axes[0].set_ylabel("mean pnl (pts/cycle)")
    fig.suptitle("f10 - DTE effect on mean pnl: sellers (left) vs buyers (right)",
                 fontsize=12, fontweight="bold", y=0.99)
    finish(fig, "f10_dte_decay.png", rect=[0, 0, 1, 0.90])

    for grp, name in ((sell, "seller"), (buy, "buyer")):
        piv = (structures[structures["structure"].isin(grp)]
               .pivot_table(index="target", columns="structure", values="pnl_pts", aggfunc="mean"))
        for s in piv.columns:
            note("f10 " + name + " " + s + ": " +
                 " ".join(f"t{int(t)}={piv.loc[t,s]:+.2f}" for t in piv.index))


# ==========================================================================
for fn in (f01, f02, f03, f04, f05, f06, f07, f08, f09, f10):
    try:
        fn()
    except Exception as exc:  # keep rendering remaining figures
        warn(f"{fn.__name__} failed: {type(exc).__name__}: {exc}")

print("\n================ SUMMARY ================")
for name, size in SAVED:
    print(f"{name:<34} {size:>10,} bytes")
missing = [f"{i}.png" for i in [
    "f01_vrp", "f02_structure_heatmap", "f03_regime_stability", "f04_cost_sweep",
    "f05_equity", "f06_bootstrap", "f07_buyer_conditions", "f08_distribution",
    "f09_real_move_vs_implied", "f10_dte_decay"] if f"{i}.png" not in {n for n, _ in SAVED}]
if missing:
    print("MISSING:", missing)
print(f"total figures: {len(SAVED)}")
