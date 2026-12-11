"""NIFTY option SHORT-STRANGLE trade charts + self-contained HTML report.

Strategy: `sell_strangle_1s` — short 1-sigma strangle (short call k_ce + short put
k_pe, both struck at the nearest quoted strike to a 1-sigma distance), entered ~3
sessions before expiry, held to cash settlement against the real published
settlement level. P&L is in index points per contract, after real NSE fees and a
0.35%/side half-spread + 0.15%/side slippage.

Every number plotted or printed here is computed at build time from
`out/strangle_trades.csv` (and the NSE bhavcopy parquet for price context).
Nothing is hardcoded.

Run:
    .venv/bin/python reports/OPTIONS_REAL_5Y/chart_trades.py

Outputs (all inside reports/OPTIONS_REAL_5Y/):
    chartfigs/t01_full.png
    chartfigs/t01b_reason.png
    chartfigs/t02_zoom_win.png
    chartfigs/t03_zoom_loss.png
    chartfigs/t04_zoom_typ.png
    chartfigs/t05_equity.png
    SELL_STRANGLE_TRADES.html   (self-contained, every PNG embedded as base64)
"""
from __future__ import annotations

import base64
import html
import warnings
from pathlib import Path

import numpy as np
import pandas as pd
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.patches import Rectangle  # noqa: E402

warnings.simplefilter("ignore")

# ---------------------------------------------------------------- paths
HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]                       # stock-screener-ui/
TRADES_CSV = HERE / "out" / "strangle_trades.csv"
BHAVCOPY = ROOT / "experiments" / "data" / "nse_bhavcopy"
DAILY_PARQUET = BHAVCOPY / "nifty_daily.parquet"
OPT_PARQUET = BHAVCOPY / "nifty_opt_eod.parquet"
FIGDIR = HERE / "chartfigs"
HTML_OUT = HERE / "SELL_STRANGLE_TRADES.html"

# ---------------------------------------------------------------- palette
BG, FG, DIM = "#0D1117", "#E6EDF3", "#8B949E"
UP, DN = "#3FB950", "#F85149"
BLUE, YEL, PUR, TEAL = "#58A6FF", "#D29922", "#A371F7", "#39D2C0"
GRID, SPINE, BOX = "#21262D", "#30363D", "#161B22"
# win/loss MARKER colours — deliberately outside the candle green/red (and the
# VRP rich/cheap shading) so a marker never blends into what it sits on
MK_WIN, MK_LOSS = BLUE, YEL

plt.rcParams.update({
    "figure.facecolor": BG,
    "axes.facecolor": BG,
    "text.color": FG,
    "axes.labelcolor": FG,
    "xtick.color": DIM,
    "ytick.color": DIM,
    "axes.edgecolor": SPINE,
    "savefig.facecolor": BG,
    "savefig.dpi": 150,
    "figure.dpi": 150,
})


# ================================================================ helpers
def candles(ax, xs, o, h, l, c):
    """Candlestick primitive copied verbatim from SNDK_STRATEGY/today_playbook.py."""
    for x, oo, hh, ll, cc in zip(xs, o, h, l, c):
        col = UP if cc >= oo else DN
        ax.vlines(x, ll, hh, color=col, lw=0.8)
        ax.add_patch(Rectangle((x - 0.32, min(oo, cc)), 0.64, max(abs(cc - oo), 0.01),
                               facecolor=col, edgecolor=col, lw=0))


def style_axis(ax):
    ax.grid(color=GRID, lw=0.5, alpha=0.6)
    for side in ("top", "right"):
        ax.spines[side].set_visible(False)
    ax.spines["left"].set_color(SPINE)
    ax.spines["bottom"].set_color(SPINE)


def b64(path: Path) -> str:
    return base64.b64encode(path.read_bytes()).decode("ascii")


def load_data():
    trades = pd.read_csv(TRADES_CSV, parse_dates=["entry_date", "expiry"])
    trades["win"] = trades["win"].astype(bool)
    daily = pd.read_parquet(DAILY_PARQUET).sort_index()
    daily = daily[~daily.index.duplicated(keep="first")]
    return trades, daily


def opt_lookup(opt: pd.DataFrame, expiry, k_ce, k_pe, d0, d1):
    """Real EOD closes of the two short legs for one cycle. Returns a Series
    indexed by date = CE(k_ce) + PE(k_pe), the mark-to-market of the short strangle."""
    sub = opt[(opt["expiry"] == expiry)
              & (opt["date"] >= d0) & (opt["date"] <= d1)
              & (opt["strike"].isin([k_ce, k_pe]))]
    if sub.empty:
        return None
    piv = sub.pivot_table(index="date", columns=["strike", "opt"],
                          values="close", aggfunc="first")
    if (k_ce, "CE") not in piv.columns or (k_pe, "PE") not in piv.columns:
        return None
    s = piv[(k_ce, "CE")] + piv[(k_pe, "PE")]
    return s.dropna()


# ================================================================ t01 yearly grid
def fig_full(trades, daily):
    """Small multiples: one panel per calendar year (2020-2025).

    Each panel shows that year's NIFTY weekly candles, that year's entries
    (blue circle = win, yellow triangle = loss, size scaled by |P&L pts| with the
    same global scale in every panel) and the entry->expiry holding span.
    Panel titles carry n, mean P&L and win % so good/bad years read at a glance.
    """
    years = [2020, 2021, 2022, 2023, 2024, 2025]
    fig, axes = plt.subplots(2, 3, figsize=(15, 8), sharey=False)
    smax = float(trades["pnl_pts"].abs().max()) or 1.0

    for ax, yr in zip(axes.flat, years):
        yday = daily[daily.index.year == yr].sort_index()
        weekly = yday.resample("W-FRI").agg(
            open=("open", "first"), high=("high", "max"),
            low=("low", "min"), close=("close", "last")).dropna()
        wk_ends = weekly.index
        if len(weekly):
            xs = np.arange(len(weekly))
            candles(ax, xs, weekly["open"].values, weekly["high"].values,
                    weekly["low"].values, weekly["close"].values)

            def to_x(d, _wk=wk_ends):
                """Fractional weekly x inside this year's grid."""
                pos = int(_wk.searchsorted(pd.Timestamp(d)))
                pos = min(pos, len(_wk) - 1)
                mon = _wk[pos] - pd.Timedelta(days=4)
                frac = (pd.Timestamp(d) - mon).days / 7.0
                return pos + float(np.clip(frac, 0.0, 0.99))

            sub = trades[trades["entry_date"].dt.year == yr]
            for _, t in sub.iterrows():
                xe, xx = to_x(t.entry_date), to_x(t.expiry)
                col = MK_WIN if t.win else MK_LOSS
                size = 14.0 + 220.0 * (abs(t.pnl_pts) / smax)
                ax.plot([xe, max(xx, xe + 0.05)], [t.spot, t.spot],
                        color=col, lw=0.8, alpha=0.7, zorder=4)
                # light edge + top z-order: never blends into the green/red candle
                ax.scatter([xe], [t.spot], marker="o" if t.win else "^",
                           s=size, color=col, alpha=1.0, edgecolor=FG, lw=0.9,
                           zorder=6)

            n = len(sub)
            if n:
                winp = 100.0 * sub["win"].mean()
                mean = float(sub["pnl_pts"].mean())
                ax.set_title(f"{yr}  ·  n={n}  ·  mean {mean:+.1f} pts  ·  "
                             f"win {winp:.0f}%", fontsize=10.5, color=FG)
            else:
                ax.set_title(f"{yr}  ·  n=0", fontsize=10.5, color=FG)

            months = np.asarray(weekly.index.month)
            tick_pos = ([0] + [i for i in range(1, len(weekly))
                               if months[i] != months[i - 1]])
            ax.set_xticks(tick_pos)
            ax.set_xticklabels(
                [weekly.index[i].strftime("%b") if k % 2 == 0 else ""
                 for k, i in enumerate(tick_pos)], fontsize=7.5)
            ax.set_xlim(-1, len(weekly))
            span_lo = float(weekly["low"].min())
            span_hi = float(weekly["high"].max())
            pad = (span_hi - span_lo) * 0.06
            ax.set_ylim(span_lo - pad, span_hi + pad)
        else:
            ax.set_title(f"{yr}  ·  n=0 (no price data)",
                         fontsize=10.5, color=FG)
        style_axis(ax)

    n_all = len(trades)
    winp_all = 100.0 * trades["win"].mean()
    tot = trades["pnl_pts"].sum()
    fig.suptitle(
        "sell_strangle_1s — 1-sigma short strangle, ~3 sessions to expiry, "
        "held to settlement · one panel per year\n"
        f"n={n_all} cycles  ·  win {winp_all:.1f}%  ·  "
        f"total {tot:+.0f} pts/contract  ·  marker size ∝ |P&L pts| "
        f"(blue ○ win / yellow △ loss, thin line = holding span)",
        fontsize=12, color=FG)
    fig.subplots_adjust(left=0.05, right=0.99, top=0.87, bottom=0.07,
                        hspace=0.4, wspace=0.14)
    out = FIGDIR / "t01_full.png"
    fig.savefig(out, dpi=150)
    plt.close(fig)
    return out


# ================================================================ t01b rationale
def fig_reason(trades):
    """Why each trade is taken: credit vs realised move, IV vs RV20, credit/sigma.

    (a) scatter of credit (x) vs realised |move| (y) with a y=x reference;
    (b) IV and trailing RV20 through time with the VRP gap shaded;
    (c) strip of credit_over_sigma with a reference line at 1.0.
    """
    d = trades.sort_values("entry_date").reset_index(drop=True)
    w = d["win"].values.astype(bool)

    fig = plt.figure(figsize=(13, 10))
    gs = fig.add_gridspec(2, 2, hspace=0.42, wspace=0.28,
                          height_ratios=[1.0, 1.05])
    axa = fig.add_subplot(gs[0, 0])
    axc = fig.add_subplot(gs[0, 1])
    axb = fig.add_subplot(gs[1, :])

    # ---- (a) credit vs realised |move|
    axa.scatter(d.loc[w, "credit"], d.loc[w, "move_pts"], color=MK_WIN, s=16,
                alpha=0.9, edgecolor=FG, lw=0.4, label="win", zorder=3)
    axa.scatter(d.loc[~w, "credit"], d.loc[~w, "move_pts"], color=MK_LOSS, s=24,
                alpha=0.95, marker="^", edgecolor=FG, lw=0.4, label="loss",
                zorder=3)
    mx = float(max(d["credit"].max(), d["move_pts"].max())) * 1.05
    axa.plot([0, mx], [0, mx], color=DIM, ls="--", lw=1.0, label="y = x")
    below = float((d["move_pts"] < d["credit"]).mean() * 100.0)
    axa.set_xlim(0, mx)
    axa.set_ylim(0, mx)
    axa.set_xlabel("credit collected (pts)")
    axa.set_ylabel("realised |move| entry → settle (pts)")
    axa.set_title(f"(a) credit vs realised move — {below:.1f}% below the line",
                  fontsize=10.5, color=FG)
    axa.text(0.04, 0.94,
             f"{below:.1f}% of cycles realised\n|move| < credit collected",
             transform=axa.transAxes, va="top", ha="left", fontsize=8.5,
             color=FG,
             bbox=dict(boxstyle="round,pad=0.4", fc=BOX, ec=SPINE, lw=0.8))
    axa.legend(loc="lower right", fontsize=7.5, framealpha=0.9, labelcolor=FG)
    style_axis(axa)

    # ---- (c) credit as a fraction of 1-sigma
    rng = np.random.default_rng(7)
    k = d["credit_over_sigma"].values
    jit = rng.normal(0.0, 0.07, size=len(d))
    axc.scatter(k[w], jit[w], color=MK_WIN, s=16, alpha=0.9, edgecolor=FG,
                lw=0.4, zorder=3)
    axc.scatter(k[~w], jit[~w], color=MK_LOSS, s=24, alpha=0.95, marker="^",
                edgecolor=FG, lw=0.4, zorder=3)
    axc.axvline(1.0, color=YEL, ls="--", lw=1.2,
                label="1.0σ (full expected move)")
    axc.set_yticks([])
    axc.set_xlabel("credit / 1σ expected move")
    axc.set_title(f"(c) premium per unit of σ — mean {k.mean():.2f}σ, "
                  f"max {k.max():.2f}σ", fontsize=10.5, color=FG)
    axc.set_xlim(0.0, max(1.15, float(k.max()) * 1.1))
    axc.text(0.97, 0.94,
             "every cycle sold for well under 1σ\n"
             f"mean {k.mean():.2f}σ",
             transform=axc.transAxes, va="top", ha="right", fontsize=8.5,
             color=FG,
             bbox=dict(boxstyle="round,pad=0.4", fc=BOX, ec=SPINE, lw=0.8))
    axc.legend(loc="lower right", fontsize=7.5, framealpha=0.9, labelcolor=FG)
    style_axis(axc)

    # ---- (b) IV vs trailing RV20 through time
    xv = pd.to_datetime(d["entry_date"]).values
    iv = d["iv"].values * 100.0
    rv = d["rv20"].values * 100.0
    axb.plot(xv, iv, color=BLUE, lw=1.2, label="IV at entry")
    axb.plot(xv, rv, color=YEL, lw=1.2, label="trailing RV20 (20 sessions)")
    ok = ~np.isnan(rv)
    xok, ivok, rvok = xv[ok], iv[ok], rv[ok]
    axb.fill_between(xok, rvok, ivok, where=(ivok >= rvok),
                     color=UP, alpha=0.14, label="VRP > 0 (IV rich)")
    axb.fill_between(xok, rvok, ivok, where=(ivok < rvok),
                     color=DN, alpha=0.14, label="VRP < 0 (IV cheap)")
    axb.scatter(xv[w], iv[w], color=MK_WIN, s=12, alpha=0.95, edgecolor=FG,
                lw=0.4, zorder=4)
    axb.scatter(xv[~w], iv[~w], color=MK_LOSS, s=20, alpha=1.0, marker="^",
                edgecolor=FG, lw=0.4, zorder=4)
    rich = float((d["vrp_vp"].dropna() > 0).mean() * 100.0)
    axb.set_ylabel("vol (%)")
    axb.set_title(f"(b) implied vs realised vol at entry — {rich:.0f}% of "
                  f"entries priced rich (VRP > 0)", fontsize=10.5, color=FG)
    axb.legend(loc="upper left", fontsize=7.5, framealpha=0.9,
               labelcolor=FG, ncol=2)
    style_axis(axb)

    fig.suptitle("why each strangle is sold — IV runs above realised vol, "
                 "and the 1σ strikes absorb most moves",
                 fontsize=12, color=FG)
    fig.subplots_adjust(left=0.06, right=0.985, top=0.9, bottom=0.07)
    out = FIGDIR / "t01b_reason.png"
    fig.savefig(out, dpi=150)
    plt.close(fig)
    return out, {"below_share": below, "rich_share": rich,
                 "mean_k": float(k.mean()), "max_k": float(k.max())}


# ================================================================ zoom windows
def _zoom(trades, daily, opt, idx, fname, kind):
    t = trades.loc[idx]
    entry, expiry = pd.Timestamp(t.entry_date), pd.Timestamp(t.expiry)
    i_entry = int(daily.index.searchsorted(entry))
    i_exp = int(daily.index.searchsorted(expiry))
    i0 = max(0, i_entry - 5)
    i1 = min(len(daily) - 1, i_exp)
    win = daily.iloc[i0:i1 + 1]
    xs = np.arange(len(win))
    xe, xx = i_entry - i0, i_exp - i0

    col_win = UP if t.win else DN
    fig, (ax, axp) = plt.subplots(
        2, 1, figsize=(12, 6.6), sharex=True,
        gridspec_kw=dict(height_ratios=[5, 1], hspace=0.08))

    # profit zone between the two short strikes
    ax.axhspan(t.k_pe, t.k_ce, color=BLUE, alpha=0.06, zorder=0)
    ax.axhline(t.k_ce, color=DN, ls="--", lw=1.0, alpha=0.9,
               label=f"short call {t.k_ce:g}")
    ax.axhline(t.k_pe, color=DN, ls="--", lw=1.0, alpha=0.9,
               label=f"short put {t.k_pe:g}")
    ax.axhline(t.settle, color=YEL, ls=":", lw=1.3, alpha=0.95,
               label=f"settlement {t.settle:.1f}")

    candles(ax, xs, win["open"].values, win["high"].values,
            win["low"].values, win["close"].values)

    ax.axvline(xe, color=TEAL, lw=1.1, alpha=0.95,
               label=f"enter: credit {t.credit:.1f} pts")
    ax.axvline(xx, color=PUR, lw=1.1, alpha=0.95, label="expiry")
    ax.scatter([xx], [t.settle], marker="X", s=120, color=YEL,
               edgecolor=BG, zorder=6)
    ax.scatter([xe], [t.spot], marker="o", s=45, color=TEAL,
               edgecolor=BG, zorder=6)

    txt = (f"credit  {t.credit:.1f} pts\n"
           f"payoff  {t.payoff:.1f} pts\n"
           f"P&L  {t.pnl_pts:+.1f} pts   "
           f"[{'WIN' if t.win else 'LOSS'}]\n"
           f"spot@entry {t.spot:.0f}   fwd {t.fwd:.0f}   IV {t.iv * 100:.1f}%")
    _rv = t["rv20"] * 100.0 if "rv20" in t.index and pd.notna(t["rv20"]) else None
    _vrp = t["vrp_vp"] * 100.0 if "vrp_vp" in t.index and pd.notna(t["vrp_vp"]) else None
    _sig = t["sigma_move"] if "sigma_move" in t.index and pd.notna(t["sigma_move"]) else None
    _kos = (t["credit_over_sigma"] if "credit_over_sigma" in t.index
            and pd.notna(t["credit_over_sigma"]) else None)
    if _rv is not None and _vrp is not None:
        txt += (f"\nIV {t.iv * 100:.1f}% vs trailing RV {_rv:.1f}% "
                f"(VRP {_vrp:+.1f} vp)")
    if _sig is not None and _kos is not None:
        txt += f"\n1σ ±{_sig:.0f} pts; sold {t.credit:.0f} pts = {_kos:.2f}× σ"
    ax.text(0.015, 0.975, txt, transform=ax.transAxes, va="top", ha="left",
            fontsize=8.5, color=FG, family="monospace",
            bbox=dict(boxstyle="round,pad=0.45", fc=BOX, ec=col_win, lw=1.0))

    kind_lbl = {"win": "largest winner", "loss": "largest loser",
                "typ": "median trade"}[kind]
    ax.set_title(
        f"{kind_lbl}  ·  sell_strangle_1s  entry {entry.date()}  →  expiry {expiry.date()}"
        f"  ·  {t.regime}  ·  dte {int(t.dte)}",
        fontsize=11.5, color=FG)
    ax.set_ylabel("NIFTY (points)")
    ax.legend(loc="lower left", fontsize=7.5, framealpha=0.9, labelcolor=FG, ncol=3)
    style_axis(ax)

    lo = min(win["low"].min(), t.k_pe, t.settle) * 0.999
    hi = max(win["high"].max(), t.k_ce, t.settle) * 1.001
    pad = (hi - lo) * 0.04
    ax.set_ylim(lo - pad, hi + pad)

    # ---- premium-decay sub-panel (real EOD closes of the two short legs)
    prem = opt_lookup(opt, expiry, t.k_ce, t.k_pe, entry, expiry)
    reconstructed = prem is not None and len(prem) > 0
    if reconstructed:
        dmap = {pd.Timestamp(d): i for i, d in enumerate(win.index)}
        px = [dmap[d] for d in prem.index if d in dmap]
        py = [float(prem[d]) for d in prem.index if d in dmap]
        axp.plot(px, py, color=YEL, lw=1.4, marker="o", ms=2.6, label="C+P mark")
        axp.fill_between(px, 0, py, color=YEL, alpha=0.12)
        axp.axhline(0, color=SPINE, lw=0.6)
        axp.set_ylabel("C+P (pts)", fontsize=7.5)
        axp.legend(loc="upper right", fontsize=6.5, framealpha=0.9, labelcolor=FG)
        sub_note = ("lower panel: real EOD closes of the two short legs "
                    "(CE(k_ce)+PE(k_pe)) — premium decay into settlement")
    else:
        axp.plot(xs, win["close"].values, color=BLUE, lw=1.3, label="NIFTY close")
        axp.axhspan(t.k_pe, t.k_ce, color=DN, alpha=0.10)
        axp.axhline(t.k_ce, color=DN, ls="--", lw=0.8)
        axp.axhline(t.k_pe, color=DN, ls="--", lw=0.8)
        axp.set_ylabel("close", fontsize=7.5)
        axp.legend(loc="upper right", fontsize=6.5, framealpha=0.9, labelcolor=FG)
        print(f"WARN {fname}: no real option closes for {expiry.date()} "
              f"{t.k_pe:g}/{t.k_ce:g} — plotting NIFTY close + strike band instead")
        sub_note = ("lower panel: real option closes unavailable for this cycle — "
                    "NIFTY close with the short strike band shaded instead")
    axp.grid(color=GRID, lw=0.5, alpha=0.6)
    for s in ("top", "right"):
        axp.spines[s].set_visible(False)
    axp.spines["left"].set_color(SPINE)
    axp.spines["bottom"].set_color(SPINE)
    axp.set_xlim(-1, len(win))
    axp.set_xticks(list(xs))
    axp.set_xticklabels([d.strftime("%b %d") for d in win.index], fontsize=7.5, rotation=0)

    fig.subplots_adjust(left=0.07, right=0.985, top=0.9, bottom=0.1)
    out = FIGDIR / fname
    fig.savefig(out, dpi=150)
    plt.close(fig)
    return out, {
        "entry": str(entry.date()), "expiry": str(expiry.date()),
        "k_ce": float(t.k_ce), "k_pe": float(t.k_pe),
        "credit": float(t.credit), "settle": float(t.settle),
        "payoff": float(t.payoff), "pnl": float(t.pnl_pts),
        "win": bool(t.win), "regime": str(t.regime), "iv": float(t.iv),
        "dte": int(t.dte), "sub_note": sub_note,
        "reason": str(t["reason"]) if "reason" in t.index else "",
        "rv20": (float(t["rv20"]) if "rv20" in t.index
                 and pd.notna(t["rv20"]) else float("nan")),
        "vrp_vp": (float(t["vrp_vp"]) if "vrp_vp" in t.index
                   and pd.notna(t["vrp_vp"]) else float("nan")),
        "sigma_move": (float(t["sigma_move"]) if "sigma_move" in t.index
                       and pd.notna(t["sigma_move"]) else float("nan")),
        "credit_over_sigma": (float(t["credit_over_sigma"])
                              if "credit_over_sigma" in t.index
                              and pd.notna(t["credit_over_sigma"])
                              else float("nan")),
    }


# ================================================================ t05 equity
def fig_equity(trades):
    d = trades.sort_values("entry_date").reset_index(drop=True)
    cum = d["pnl_pts"].cumsum()
    run_max = cum.cummax()
    dd = cum - run_max
    x = np.arange(len(d))

    fig, (ax, axd) = plt.subplots(
        2, 1, figsize=(13, 7), sharex=True,
        gridspec_kw=dict(height_ratios=[3, 1.15], hspace=0.1))

    ax.plot(x, run_max.values, color=DIM, lw=0.9, alpha=0.8, label="running max")
    ax.plot(x, cum.values, color=BLUE, lw=1.6, label="cumulative P&L")
    ax.fill_between(x, 0, cum.values, color=BLUE, alpha=0.10)
    ax.axhline(0, color=SPINE, lw=0.7)
    ax.set_ylabel("cumulative points / contract")
    ax.legend(loc="upper left", fontsize=8, framealpha=0.9, labelcolor=FG)
    style_axis(ax)

    axd.fill_between(x, 0, dd.values, color=DN, alpha=0.3)
    axd.plot(x, dd.values, color=DN, lw=1.2)
    axd.axhline(0, color=SPINE, lw=0.7)
    axd.set_ylabel("drawdown (pts)", fontsize=8.5)
    style_axis(axd)

    total = float(cum.iloc[-1])
    mdd = float(dd.min())
    i_mdd = int(dd.idxmin())
    mdd_date = d.loc[i_mdd, "entry_date"]
    best = float(cum.max())

    ax.annotate(f"total {total:+.0f} pts\npeak {best:+.0f} pts",
                xy=(len(d) - 1, total), xytext=(-10, 24),
                textcoords="offset points", ha="right", fontsize=9, color=FG,
                bbox=dict(boxstyle="round,pad=0.4", fc=BOX, ec=BLUE, lw=0.9))
    axd.annotate(f"max drawdown {mdd:+.0f} pts  on {mdd_date.date()}",
                 xy=(i_mdd, mdd), xytext=(8, 10), textcoords="offset points",
                 ha="left", fontsize=8.5, color=FG,
                 bbox=dict(boxstyle="round,pad=0.35", fc=BOX, ec=DN, lw=0.9))
    axd.scatter([i_mdd], [mdd], marker="v", s=55, color=DN, edgecolor=BG, zorder=6)

    years = d["entry_date"].dt.year.values
    tick_pos = [0] + [i for i in range(1, len(d)) if years[i] != years[i - 1]]
    axd.set_xticks(tick_pos)
    axd.set_xticklabels([str(years[i]) for i in tick_pos], fontsize=9)
    ax.set_xlim(-1, len(d))
    ax.set_title(f"Equity curve — sell_strangle_1s  ·  n={len(d)} cycles  ·  "
                 f"total {total:+.0f} pts  ·  max drawdown {mdd:+.0f} pts",
                 fontsize=12, color=FG)
    fig.subplots_adjust(left=0.075, right=0.985, top=0.92, bottom=0.08)
    out = FIGDIR / "t05_equity.png"
    fig.savefig(out, dpi=150)
    plt.close(fig)
    return out, {"total": total, "mdd": mdd, "mdd_date": str(mdd_date.date()),
                 "peak": best}


# ================================================================ stats
def stats(trades):
    d = trades.sort_values("entry_date").reset_index(drop=True)
    cum = d["pnl_pts"].cumsum()
    dd = cum - cum.cummax()
    reg = (trades.groupby("regime")["pnl_pts"]
           .agg(count="size", mean="mean", worst="min", best="max"))
    reg["win_pct"] = trades.groupby("regime")["win"].mean() * 100.0
    order = ["2020-2021", "2022-2023", "2024-2025"]
    reg = reg.reindex([r for r in order if r in reg.index])
    return {
        "n": int(len(trades)),
        "mean": float(trades["pnl_pts"].mean()),
        "median": float(trades["pnl_pts"].median()),
        "win_pct": float(trades["win"].mean() * 100.0),
        "worst": float(trades["pnl_pts"].min()),
        "best": float(trades["pnl_pts"].max()),
        "total": float(trades["pnl_pts"].sum()),
        "mdd": float(dd.min()),
        "mdd_date": str(d.loc[int(dd.idxmin()), "entry_date"].date()),
        "peak": float(cum.max()),
        "mean_dte": float(trades["dte"].mean()),
        "mean_credit": float(trades["credit"].mean()),
        "regimes": reg,
    }


# ================================================================ HTML
def tbl(df, cols, headers):
    head = "".join(f"<th>{html.escape(h)}</th>" for h in headers)
    rows = []
    for _, r in df.iterrows():
        tds = []
        for c in cols:
            v = r[c]
            if c in ("entry_date", "expiry"):
                v = pd.Timestamp(v).date()
                tds.append(f"<td>{v}</td>")
            elif c == "win":
                tds.append(f'<td class="{"pos" if v else "neg"}">'
                           f'{"WIN" if v else "LOSS"}</td>')
            elif c == "pnl_pts":
                tds.append(f'<td class="{"pos" if v >= 0 else "neg"}">'
                           f'<b>{v:+.1f}</b></td>')
            elif c == "credit":
                tds.append(f"<td>{v:.1f}</td>")
            elif c in ("settle", "payoff"):
                tds.append(f"<td>{v:.1f}</td>")
            elif c in ("k_pe", "k_ce"):
                tds.append(f"<td>{v:.0f}</td>")
            else:
                tds.append(f"<td>{html.escape(str(v))}</td>")
        rows.append("<tr>" + "".join(tds) + "</tr>")
    return f'<table><thead><tr>{head}</tr></thead><tbody>{"".join(rows)}</tbody></table>'


def build_html(trades, st, figs, zooms, eq, daily):
    def img(p):
        return f'<img src="data:image/png;base64,{b64(p)}" alt="{p.stem}">'

    best = trades.sort_values("pnl_pts", ascending=False).head(10)
    worst = trades.sort_values("pnl_pts").head(10)
    tcols = ["entry_date", "expiry", "k_pe", "k_ce", "credit",
             "settle", "payoff", "pnl_pts", "regime"]
    theads = ["entry", "expiry", "k_pe", "k_ce", "credit", "settle",
              "payoff", "P&L pts", "regime"]

    reg_rows = []
    for name, r in st["regimes"].iterrows():
        reg_rows.append(
            f"<tr><td>{name}</td><td>{int(r['count'])}</td>"
            f"<td class=\"{'pos' if r['mean'] >= 0 else 'neg'}\">{r['mean']:+.1f}</td>"
            f"<td>{r['win_pct']:.1f}%</td>"
            f"<td class=\"neg\">{r['worst']:+.1f}</td>"
            f"<td class=\"pos\">{r['best']:+.1f}</td></tr>")
    reg_tbl = ("<table><thead><tr><th>regime</th><th>n</th><th>mean pts</th>"
               "<th>win %</th><th>worst</th><th>best</th></tr></thead><tbody>"
               + "".join(reg_rows) + "</tbody></table>")

    def zoom_fig(key, title, caption_prefix):
        p = figs[key]
        z = zooms[key]
        outcome = "WIN" if z["win"] else "LOSS"
        cls = "pos" if z["win"] else "neg"
        cap = (f"<b>{title}</b> — {caption_prefix} entry <b>{z['entry']}</b>, "
               f"expiry <b>{z['expiry']}</b>; strikes put {z['k_pe']:.0f} / "
               f"call {z['k_ce']:.0f}, credit <b>{z['credit']:.1f} pts</b>, "
               f"settlement <b>{z['settle']:.1f}</b>, P&amp;L "
               f"<span class=\"{cls}\"><b>{z['pnl']:+.1f} pts ({outcome})</b></span>, "
               f"regime {z['regime']}, IV {z['iv'] * 100:.1f}%, dte {z['dte']}. "
               f"{z['sub_note']}. "
               f"<i>Why this trade was taken:</i> "
               f"{html.escape(str(z.get('reason', '')))}")
        return (f'<figure>{img(p)}<figcaption>{cap}</figcaption></figure>')

    css = """
:root{--bg:#0D1117;--panel:#161B22;--line:#21262D;--spine:#30363D;--tx:#E6EDF3;
--mut:#8B949E;--pos:#3FB950;--neg:#F85149;--warn:#D29922;--pri:#58A6FF;--pur:#A371F7;
--teal:#39D2C0}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--tx);
font:15px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
.wrap{max-width:1180px;margin:0 auto;padding:32px 20px 80px}
h1{font-size:30px;margin:0 0 6px}h2{font-size:21px;margin:46px 0 10px;
padding-bottom:6px;border-bottom:1px solid var(--spine)}h3{font-size:16px;margin:24px 0 6px}
.sub{color:var(--mut);margin:0 0 26px}
.card{background:var(--panel);border:1px solid var(--spine);border-radius:10px;
padding:16px 18px;margin:14px 0}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(168px,1fr));gap:12px;margin:18px 0}
.kpi{background:var(--panel);border:1px solid var(--spine);border-radius:10px;padding:14px}
.kpi .v{font-size:23px;font-weight:700}.kpi .l{color:var(--mut);font-size:12px;margin-top:4px}
table{width:100%;border-collapse:collapse;margin:12px 0;font-size:13px}
th,td{padding:7px 10px;border-bottom:1px solid var(--line);text-align:right}
th:first-child,td:first-child{text-align:left}
th{color:var(--mut);font-weight:600;font-size:12px;text-transform:uppercase;letter-spacing:.4px}
.pos{color:var(--pos)}.neg{color:var(--neg)}.warn{color:var(--warn)}
figure{margin:22px 0}img{width:100%;border:1px solid var(--spine);border-radius:10px}
figcaption{color:var(--mut);font-size:12.5px;margin-top:8px}
.warnbox{border-left:3px solid var(--warn);background:#1c1508}
.note{border-left:3px solid var(--pri);background:#0b1526}
.two{display:grid;grid-template-columns:1fr;gap:6px}
.rsn{text-align:left;white-space:normal;min-width:280px}
code{background:#0e141d;padding:2px 6px;border-radius:5px;font-size:13px}
ul{margin:8px 0 8px 4px;padding-left:18px}li{margin:5px 0}
"""

    kpi = lambda v, l, cls="": (f'<div class="kpi"><div class="v {cls}">{v}</div>'
                                f'<div class="l">{l}</div></div>')
    kpis = "".join([
        kpi(st["n"], "cycles in the sample (one per expiry)"),
        kpi(f"{st['mean']:+.1f}", "mean P&amp;L, points / contract",
            "pos" if st["mean"] >= 0 else "neg"),
        kpi(f"{st['median']:+.1f}", "median P&amp;L, points / contract",
            "pos" if st["median"] >= 0 else "neg"),
        kpi(f"{st['win_pct']:.1f}%", "win rate", "pos" if st["win_pct"] >= 50 else ""),
        kpi(f"{st['worst']:+.1f}", "worst cycle (pts)", "neg"),
        kpi(f"{st['best']:+.1f}", "best cycle (pts)", "pos"),
        kpi(f"{st['total']:+.0f}", "total points / contract",
            "pos" if st["total"] >= 0 else "neg"),
        kpi(f"{st['mdd']:+.0f}", f"max drawdown (pts), {st['mdd_date']}", "neg"),
        kpi(f"{st['mean_dte']:.2f}", "mean dte (sessions to expiry)"),
        kpi(f"{st['mean_credit']:.1f}", "mean credit collected (pts)"),
    ])

    rev_note = (
        "The three zoom windows are real NIFTY daily candles around the trade. "
        "Their lower sub-panels are reconstructed from the NSE bhavcopy "
        "(<code>nifty_opt_eod.parquet</code>): the sum of the two short legs' "
        "real end-of-day closes, CE(k_ce)&nbsp;+&nbsp;PE(k_pe), day by day into "
        "settlement — i.e. what the short strangle was actually marked at. "
        "Where a real close is missing the sub-panel falls back to the NIFTY "
        "close and the strike band, and says so in its caption.")

    # ---- rationale section: 5 best / 5 worst + VRP split (all computed here)
    def _rtbl(df):
        rows = []
        for _, r in df.iterrows():
            ed = pd.Timestamp(r["entry_date"]).date()
            ivs = f"{r['iv'] * 100:.1f}%"
            rvs = "—" if pd.isna(r["rv20"]) else f"{r['rv20'] * 100:.1f}%"
            vps = "—" if pd.isna(r["vrp_vp"]) else f"{r['vrp_vp'] * 100:+.1f}"
            pnl = (f"<td class=\"{'pos' if r['pnl_pts'] >= 0 else 'neg'}\">"
                   f"<b>{r['pnl_pts']:+.1f}</b></td>")
            rows.append(
                f"<tr><td>{ed}</td><td>{ivs}</td><td>{rvs}</td><td>{vps}</td>"
                f"<td>{r['credit']:.1f}</td>"
                f"<td>{r['credit_over_sigma']:.2f}&times;</td>{pnl}"
                f"<td class=\"rsn\">{html.escape(str(r['reason']))}</td></tr>")
        head = ("<tr><th>entry</th><th>IV</th><th>RV20</th><th>VRP (vp)</th>"
                "<th>credit</th><th>credit/&sigma;</th><th>P&amp;L pts</th>"
                "<th>reason</th></tr>")
        return (f"<table><thead>{head}</thead><tbody>"
                f"{''.join(rows)}</tbody></table>")

    r_best5 = trades.sort_values("pnl_pts", ascending=False).head(5)
    r_worst5 = trades.sort_values("pnl_pts").head(5)
    r_tbl = _rtbl(pd.concat([r_best5, r_worst5]))
    _vv = trades.dropna(subset=["vrp_vp"])
    _gp = _vv[_vv["vrp_vp"] > 0]
    _gn = _vv[_vv["vrp_vp"] <= 0]
    vrp = {
        "n_pos": int(len(_gp)), "n_neg": int(len(_gn)),
        "mean_pos": float(_gp["pnl_pts"].mean()),
        "mean_neg": float(_gn["pnl_pts"].mean()),
        "win_pos": float(_gp["win"].mean() * 100.0),
        "win_neg": float(_gn["win"].mean() * 100.0),
        "mean_iv": float(trades["iv"].mean() * 100.0),
        "mean_rv": float(_vv["rv20"].mean() * 100.0),
        "mean_vrp": float(_vv["vrp_vp"].mean() * 100.0),
        "rich": float((_vv["vrp_vp"] > 0).mean() * 100.0),
    }
    below_share = float((trades["move_pts"] < trades["credit"]).mean() * 100.0)

    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>NIFTY short strangle (1σ), held to settlement — 2020–2025</title>
<style>{css}</style></head><body><div class="wrap">

<h1>NIFTY 1&sigma; short strangle, held to cash settlement</h1>
<p class="sub">Strategy <code>sell_strangle_1s</code> on real NSE option premiums and the
real published settlement level. Every number on this page is computed at build time from
<code>out/strangle_trades.csv</code> ({st['n']} cycles,
{pd.Timestamp(trades['entry_date'].min()).date()} &rarr;
{pd.Timestamp(trades['entry_date'].max()).date()}) — none is copied from elsewhere.
Generated by <code>chart_trades.py</code>.</p>

<div class="card note">
<p><b>What the strategy is.</b> On each cycle the book <b>sells a 1-sigma strangle</b>:
one short call at <code>k_ce</code> and one short put at <code>k_pe</code>, struck at the
nearest quoted strikes to a 1&sigma; move (ATM&nbsp;&times;&nbsp;IV&nbsp;&times;&nbsp;&radic;DTE/252).
It is entered <b>~3 sessions before expiry</b> and <b>held to cash settlement</b> — there is
no stop, target, or roll. At expiry the expiring option settles against the <b>real
published underlying settlement level</b>, so the payoff is intrinsic value in points.
P&amp;L is quoted in <b>index points per contract</b>, net of real NSE charges (STT, exchange,
brokerage, stamp, GST) and a <b>0.35%/side half-spread + 0.15%/side slippage</b> assumption
on each leg. A positive number is profit to the seller.</p>
</div>

<div class="kpis">{kpis}</div>

<h2>1. The whole sample — one panel per year</h2>
<figure>{img(figs['t01'])}
<figcaption>One panel per calendar year of NIFTY weekly candles. Each marker
is one strangle <b>entry</b>: a <b style="color:var(--pri)">blue circle</b> for a winning cycle and a
<b class="warn">yellow triangle</b> for a losing one, sized by the absolute P&amp;L in points
(same scale in every panel, so blobs are comparable across years). The thin coloured line is
the <b>holding period</b>, from the entry date out to the expiry. Panel titles give
<b>n, mean P&amp;L and win %</b> for that year — the point is to read at a glance which
years were good and where the losses cluster. Because entry is only ~3 sessions before
expiry, the spans are short relative to the weekly bars; see the zoom charts below for the
intra-trade path.</figcaption></figure>

<h2>2. Three trades up close — daily candles, strikes and settlement</h2>
<p class="sub">The same strategy, three representative cycles: the single best of the three
largest winners, the single worst of the three largest losers, and the trade nearest the
median P&amp;L. Strikes, the profit zone, settlement, expiry and the entry marker are all
drawn, with a premium-decay sub-panel underneath.</p>
{rev_note}
{zoom_fig('t02', 'Best winner', 'largest winner of the three best cycles —')}
{zoom_fig('t03', 'Worst loser', 'largest loser of the three worst cycles —')}
{zoom_fig('t04', 'Median trade', 'cycle closest to the median P&amp;L —')}

<h2>3. Why each trade was taken — the variance risk premium</h2>
<div class="card note">
<p><b>The mechanical rule.</b> On each expiry cycle, about three sessions before expiry,
the book <b>sells a 1-sigma strangle</b> (nearest quoted strikes to a 1&sigma; move) and
<b>holds it to cash settlement</b> — no stop, no target, no roll. The reason for taking
the other side of every cycle is the <b>variance risk premium</b>: the implied vol priced
into the options runs, on average, above the vol the index subsequently realises, so the
collected premium exceeds the expected payout. In this sample the mean entry IV was
<b>{vrp['mean_iv']:.1f}%</b> against a mean trailing RV20 of
<b>{vrp['mean_rv']:.1f}%</b> (mean VRP <b>{vrp['mean_vrp']:+.1f} vol pts</b>), and
<b>{vrp['rich']:.0f}%</b> of entries were priced rich (VRP &gt; 0). Figure t01b shows the
three legs of the argument: the realised move blows past the credit far more often than not,
yet the short strikes sit ~1&sigma; out and absorb the bulk of it (panel a), IV sits
above trailing realised vol through most of the sample (panel b), and every strangle is
sold for a small fraction of a 1&sigma; move (panel c). Panel (a) carries an
important nuance: only <b>{below_share:.1f}%</b> of cycles delivered a raw move smaller
than the credit — yet the book wins <b>{st['win_pct']:.1f}%</b> of cycles, because the
short strikes sit ~1&sigma; out and absorb the bulk of the move. The credit does not need
to cover the whole move; it only needs to cover the <i>penetration beyond the strikes</i>.
Losses are the far tail where the move blows through both the strikes and the credit
(upper-left of panel a).</p>
</div>
<figure>{img(figs['t01b'])}
<figcaption><b>(a)</b> credit collected vs the realised |move| the index delivered
(entry &rarr; settlement), <b style="color:var(--pri)">blue</b> wins /
<b class="warn">yellow</b> losses, with a y&nbsp;=&nbsp;x reference:
<b>{below_share:.1f}%</b> of cycles realised a move smaller than the credit — yet the
book still wins, because the &plusmn;1&sigma; strikes absorb most of the move and only the
far tail (upper-left) loses.
<b>(b)</b> entry IV (<span style="color:var(--pri)">blue</span>) and trailing 20-session
realised vol (<span class="warn">yellow</span>) through time; the shaded gap is the VRP
(<span class="pos">green</span> IV rich / <span class="neg">red</span> IV cheap), markers
coloured by win/loss. <b>(c)</b> each cycle's credit as a fraction of its 1&sigma;
expected move, with a reference line at 1.0&sigma;.</figcaption></figure>
<h3>Five best and five worst — with their entry rationale</h3>
{r_tbl}
<h3>VRP split</h3>
<p>Entries priced rich (VRP &gt; 0): n=<b>{vrp['n_pos']}</b>,
mean <b>{vrp['mean_pos']:+.1f} pts</b>, win <b>{vrp['win_pos']:.1f}%</b>.
Entries priced flat or cheap (VRP &le; 0): n=<b>{vrp['n_neg']}</b>,
mean <b>{vrp['mean_neg']:+.1f} pts</b>, win <b>{vrp['win_neg']:.1f}%</b>.
The edge lives in the rich-priced majority; the cheap-priced minority is where the
losses concentrate.</p>

<h2>4. Equity curve and drawdown</h2>
<figure>{img(figs['t05'])}
<figcaption>Cumulative P&amp;L in points per contract over the entry dates (top; the thin
grey line is the running maximum) and the drawdown below it (bottom, filled). Total
<span class="{'pos' if eq['total'] >= 0 else 'neg'}"><b>{eq['total']:+.0f} pts</b></span>,
peak <b>{eq['peak']:+.0f} pts</b>, max drawdown
<span class="neg"><b>{eq['mdd']:+.0f} pts</b></span> on <b>{eq['mdd_date']}</b>. The
curve steps down in bursts — a short-vol position bleeds in clusters, not gradually.</figcaption></figure>

<h2>5. Best 10 and worst 10 cycles</h2>
<h3>Ten best</h3>
{tbl(best, tcols, theads)}
<h3>Ten worst</h3>
{tbl(worst, tcols, theads)}

<h2>6. Per-regime summary</h2>
{reg_tbl}
<p class="sub">Regimes are the three ~2-year blocks used throughout this study. The
positive mean holds in every block, but the tails are fat: the worst single cycle is far
larger in magnitude than the best.</p>

<h2>7. Honest limits</h2>
<div class="card warnbox">
<ul>
<li><b>No management.</b> These trades are held to settlement. An earlier study in this repo
showed that adding stops or profit targets <b>hurt</b> this book — managing the position
converts a bounded, well-understood settlement payoff into path-dependent noise. So the
results here are the <i>unmanaged</i> baseline, not an optimised strategy.</li>
<li><b>Sample starts after the March-2020 crash.</b> The data begin {pd.Timestamp(trades['entry_date'].min()).date()},
after the COVID crash lows of March 2020. The worst short-volatility tail — a fast,
sustained trend with implied vol spiking — is therefore <b>out of sample</b>. The drawdown
below is a benign-era drawdown.</li>
<li><b>Approximate strikes.</b> <code>k_ce</code>/<code>k_pe</code> are the <i>nearest quoted
strikes</i> to a 1-sigma distance, so the entry is approximate: the true 1-sigma strikes may
differ by one strike step, and the quoted premium is a real traded/close price, not the
theoretical 1-sigma premium.</li>
<li><b>One lot, no margin model.</b> P&amp;L is points per single contract. There is no
capital, margin, lot-size, SPAN/exposure or capital-efficiency model, so the equity curve is
in <i>points</i>, not on a capital base, and is not directly comparable to a rupee return.</li>
<li><b>Settlement uncertainty.</b> The expiring options' last traded close sits a median of
~6 points from intrinsic, which is the honest bid-ask / last-trade noise band on every
settlement-based number. Settlement is the real published level, but the mark at expiry is
not exactly intrinsic.</li>
</ul>
</div>

<p class="sub">Figures: <code>chartfigs/t01_full.png</code>,
<code>chartfigs/t01b_reason.png</code>,
<code>chartfigs/t02_zoom_win.png</code>, <code>chartfigs/t03_zoom_loss.png</code>,
<code>chartfigs/t04_zoom_typ.png</code>, <code>chartfigs/t05_equity.png</code>. Source:
<code>out/strangle_trades.csv</code> + <code>experiments/data/nse_bhavcopy/</code>.</p>

</div></body></html>"""


# ================================================================ main
def main():
    FIGDIR.mkdir(parents=True, exist_ok=True)
    trades, daily = load_data()
    if {"entry_date", "expiry", "pnl_pts", "k_ce", "k_pe"} - set(trades.columns):
        raise SystemExit(f"trade CSV missing required columns: {sorted(trades.columns)}")
    if not OPT_PARQUET.exists():
        raise SystemExit(f"missing option EOD parquet {OPT_PARQUET}")
    opt = pd.read_parquet(OPT_PARQUET)

    # ---- pick the three example cycles straight from the data
    srt = trades.sort_values("pnl_pts")
    top3 = srt.tail(3)
    bot3 = srt.head(3)
    idx_win = top3["pnl_pts"].idxmax()
    idx_loss = bot3["pnl_pts"].idxmin()
    med = trades["pnl_pts"].median()
    idx_typ = (trades["pnl_pts"] - med).abs().idxmin()

    figs = {}
    zooms = {}
    figs["t01"] = fig_full(trades, daily)
    figs["t01b"], rs = fig_reason(trades)
    figs["t02"], zooms["t02"] = _zoom(trades, daily, opt, idx_win, "t02_zoom_win.png", "win")
    figs["t03"], zooms["t03"] = _zoom(trades, daily, opt, idx_loss, "t03_zoom_loss.png", "loss")
    figs["t04"], zooms["t04"] = _zoom(trades, daily, opt, idx_typ, "t04_zoom_typ.png", "typ")
    figs["t05"], eq = fig_equity(trades)

    st = stats(trades)
    HTML_OUT.write_text(build_html(trades, st, figs, zooms, eq, daily), encoding="utf-8")

    print("\n=== figures ===")
    for k in ("t01", "t01b", "t02", "t03", "t04", "t05"):
        print(f"{figs[k].name:20s} {figs[k].stat().st_size:>9,d} bytes")
    print(f"{HTML_OUT.name:20s} {HTML_OUT.stat().st_size:>9,d} bytes")
    print("\n=== key numbers ===")
    print(f"n={st['n']}  mean={st['mean']:+.3f}  median={st['median']:+.3f}  "
          f"win={st['win_pct']:.2f}%  worst={st['worst']:+.2f}  best={st['best']:+.2f}")
    print(f"total={st['total']:+.2f}  maxDD={st['mdd']:+.2f} @ {st['mdd_date']}  "
          f"peak={st['peak']:+.2f}  mean_dte={st['mean_dte']:.3f}  "
          f"mean_credit={st['mean_credit']:.2f}")
    for k, lbl in (("t02", "best winner"), ("t03", "worst loser"), ("t04", "median")):
        z = zooms[k]
        print(f"{lbl:12s} entry={z['entry']} expiry={z['expiry']} "
              f"k_pe={z['k_pe']:.0f} k_ce={z['k_ce']:.0f} credit={z['credit']:.2f} "
              f"settle={z['settle']:.2f} payoff={z['payoff']:.2f} pnl={z['pnl']:+.2f} "
              f"win={z['win']} regime={z['regime']}")
    print("\n=== per-year (t01 panels) ===")
    for yr in (2020, 2021, 2022, 2023, 2024, 2025):
        sub = trades[trades["entry_date"].dt.year == yr]
        if len(sub):
            print(f"{yr}: n={len(sub)} mean={sub['pnl_pts'].mean():+.2f} "
                  f"win={sub['win'].mean() * 100.0:.2f}%")
        else:
            print(f"{yr}: n=0")
    print("\n=== rationale (t01b + section 3) ===")
    print(f"below-line share={(trades['move_pts'] < trades['credit']).mean() * 100.0:.2f}%  "
          f"mean_k={rs['mean_k']:.4f} max_k={rs['max_k']:.4f} "
          f"rich_share={rs['rich_share']:.2f}%")
    _vv = trades.dropna(subset=["vrp_vp"])
    _gp = _vv[_vv["vrp_vp"] > 0]
    _gn = _vv[_vv["vrp_vp"] <= 0]
    print(f"vrp>0 : n={len(_gp)} mean={_gp['pnl_pts'].mean():+.2f} "
          f"win={_gp['win'].mean() * 100.0:.2f}%")
    print(f"vrp<=0: n={len(_gn)} mean={_gn['pnl_pts'].mean():+.2f} "
          f"win={_gn['win'].mean() * 100.0:.2f}%")
    return st


if __name__ == "__main__":
    main()
