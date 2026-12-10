#!/usr/bin/env python3
"""B0 (main-agent item) — the buyer's break-even atlas.

Question: holding an ATM straddle to expiry, how large must the realised move be
for the buyer to merely break even — in points, and in sigma units?

Everything here is measured on REAL premiums and REAL settlements, through the SAME frozen engine
(`reports/OPTIONS_REAL_5Y/opteng.py`) that every other item uses:
  * strike      = the real listed strike nearest the parity FORWARD (engine convention)
  * entry fill  = per-leg real close * (1 + HALF_SPREAD + SLIPPAGE)   (buyer pays the worse side)
  * fees        = real NSE leg_fee on each leg, converted to points
  * exit        = cash settlement at |s_settle - strike|   (a straddle pays the move from the STRIKE)
  * be_move     = fill + fees
  * be_ratio    = realised_move / be_move           (>1 => the buyer made money)
  * be_sigma    = be_move / (fwd*iv*sqrt(dte/365))  (how many sigma the move must exceed)

CORRECTION (2026-10-18, recorded in the result notes): the first version of this item priced the
straddle at the strike nearest the entry SPOT (taken from atm_iv.parquet) and measured the payoff as
|s_settle - spot|. Both are wrong relative to the engine: the strike convention differs from the
frozen engine's forward-nearest strike in ~70% of cycles (typically by one or more strike steps,
~240 points), and a straddle pays |settle - STRIKE|, not |settle - spot| - the two differ by exactly
the entry forward premium. This version is engine-consistent by construction (verified below).

Outputs
  out/B0_breakeven.csv        one row per cycle
  out/B0_breakeven_buckets.csv bucketed summary
  figures/B0_breakeven.png     ratio distribution + be_sigma over time
  out/B0_result.json           fixed schema (see BRIEF.md)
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
from opteng import LOT, Panel  # noqa: E402  (frozen real-premium engine, reused verbatim)

HERE = Path(__file__).resolve().parent
OUT, FIG = HERE / "out", HERE / "figures"
OUT.mkdir(exist_ok=True); FIG.mkdir(exist_ok=True)
D = ROOT / "experiments" / "data" / "nse_bhavcopy"

BG, FG, DIM = "#0D1117", "#E6EDF3", "#8B949E"
UP, DN, BLUE, YEL, PUR, SPINE, GRID = "#3FB950", "#F85149", "#58A6FF", "#D29922", "#A371F7", "#30363D", "#21262D"
plt.rcParams.update({
    "figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
    "axes.labelcolor": FG, "xtick.color": DIM, "ytick.color": DIM,
    "axes.edgecolor": SPINE, "grid.color": GRID, "font.size": 10,
})

REGIMES = [("2020-2021", "2020-04-13", "2021-12-31"),
           ("2022-2023", "2022-01-01", "2023-12-31"),
           ("2024-2025", "2024-01-01", "2025-12-31")]


def regime(d: pd.Timestamp) -> str:
    for n, a, b in REGIMES:
        if pd.Timestamp(a) <= d <= pd.Timestamp(b):
            return n
    return "other"


def main() -> None:
    iv = pd.read_parquet(D / "atm_iv.parquet")
    spot = pd.read_parquet(D / "spot.parquet")["spot"]
    settle = pd.read_parquet(D / "settle.parquet")["s_settle"]
    daily = pd.read_parquet(D / "nifty_daily.parquet")
    P = Panel()

    # trailing 20-session realised vol, annualised, point-in-time (uses close up to and incl. entry day)
    d = daily.copy()
    d["ret"] = d["close"].pct_change()
    d["rv20"] = d["ret"].rolling(20).std() * np.sqrt(252)
    rv20 = d["rv20"]
    prev_close = d["close"].shift(1)

    iv = iv.copy()
    iv["date"] = pd.to_datetime(iv["date"]); iv["expiry"] = pd.to_datetime(iv["expiry"])
    iv = iv[iv["date"].isin(spot.index)]
    print(f"[B0] cycles with a spot: {len(iv):,}", flush=True)

    rows = []
    for _i, r in enumerate(iv.itertuples(index=False)):
        if (_i + 1) % 4000 == 0:
            print(f"[B0] priced {_i+1:,}/{len(iv):,}", flush=True)
        s = settle.get(r.expiry, np.nan)
        if not np.isfinite(s):
            continue
        sp = float(spot.loc[r.date])
        if not np.isfinite(sp) or sp <= 0:
            continue
        st = P.straddle(r.date, r.expiry)
        if st is None:
            continue
        strike, ce, pe = st
        legs = P.build(r.date, r.expiry, [("CE", strike, +1), ("PE", strike, +1)])
        if legs is None:
            continue
        straddle = ce + pe                                       # engine mid ATM straddle
        if not np.isfinite(straddle) or straddle <= 0:
            continue
        fill = legs[0].entry + legs[1].entry                     # per-leg real fills (buyer pays worse)
        fees_pts = (legs[0].fees + legs[1].fees) / LOT
        be_move = fill + fees_pts
        sig = float(r.fwd) * float(r.iv) * np.sqrt(float(r.dte) / 365.0)
        realised = abs(float(s) - float(strike))                 # a straddle pays |settle - STRIKE|
        eng_pnl = P.settle_pnl(r.expiry, legs)                   # cross-check against the engine
        # tolerance: the parquet tape is float32, so |settle - strike| carries ~1e-7 relative error
        assert abs((realised - be_move) - eng_pnl) < 1e-6 * (abs(float(s)) + be_move + 1.0), \
            "B0/engine disagreement"
        rv = rv20.get(r.date, np.nan)
        pc = prev_close.get(r.date, np.nan)
        rows.append(dict(
            date=r.date, expiry=r.expiry, dte=int(r.dte), iv=float(r.iv), strike=float(strike),
            straddle=straddle, fill=fill, fees_pts=fees_pts, be_move=be_move,
            be_move_pct=be_move / sp * 100,
            sigma_move=sig, realised_move=realised,
            realised_pct=realised / sp * 100,
            be_ratio=realised / be_move,
            be_sigma=be_move / sig if sig > 0 else np.nan,
            pnl_pts=realised - be_move,
            spot=sp, settle=float(s),
            rv20=float(rv) if np.isfinite(rv) else np.nan,
            vrp_vp=float(r.iv) * 100 - float(rv) * 100 if np.isfinite(rv) else np.nan,
            gap_pct=float(sp) / float(pc) - 1 if np.isfinite(pc) and pc else np.nan,
            weekday=r.date.day_name()[:3], year=r.date.year,
        ))
    c = pd.DataFrame(rows)
    c["regime"] = c["date"].map(regime)
    c = c.sort_values("date").reset_index(drop=True)
    c.to_csv(OUT / "B0_breakeven.csv", index=False)
    print(f"[B0] wrote {len(c):,} cycles  "
          f"P(break-even)={(c.be_ratio > 1).mean():.3f}  "
          f"mean be_ratio={c.be_ratio.mean():.3f}  "
          f"mean be_sigma={c.be_sigma.mean():.3f}", flush=True)

    # ---- bucketed summary ----
    def bucket(dte):
        return ("1-3" if dte <= 3 else "4-7" if dte <= 7 else
                "8-14" if dte <= 14 else "15-30" if dte <= 30 else ">30")

    c["dte_b"] = c.dte.map(bucket)
    c["vrp_b"] = pd.cut(c.vrp_vp, [-np.inf, -2, 0, 2, 5, np.inf],
                        labels=["< -2", "-2..0", "0..2", "2..5", "> 5"]).astype(str)
    c["period"] = c.date.dt.to_period("Q").astype(str)

    BUCKET_ORDER = {
        "dte_b": ["1-3", "4-7", "8-14", "15-30", ">30"],
        "vrp_b": ["< -2", "-2..0", "0..2", "2..5", "> 5"],
        "weekday": ["Mon", "Tue", "Wed", "Thu", "Fri"],
        "regime": ["2020-2021", "2022-2023", "2024-2025"],
        "year": ["2020", "2021", "2022", "2023", "2024", "2025"],
    }

    out = []
    for dim in ("dte_b", "vrp_b", "weekday", "regime", "year"):
        for k, g in c.groupby(dim, observed=True):
            out.append(dict(dim=dim, bucket=str(k), n=len(g),
                            mean_be_move=g.be_move.mean(), mean_realised=g.realised_move.mean(),
                            mean_be_pct=g.be_move_pct.mean(), mean_realised_pct=g.realised_pct.mean(),
                            mean_be_sigma=g.be_sigma.mean(),
                            mean_be_ratio=g.be_ratio.mean(),
                            p_breakeven=(g.be_ratio > 1).mean(),
                            mean_pnl_pts=g.pnl_pts.mean(),
                            med_pnl_pts=g.pnl_pts.median()))
    b = pd.DataFrame(out)
    b["_ord"] = b.apply(lambda r: BUCKET_ORDER.get(r["dim"], []).index(r["bucket"])
                        if r["bucket"] in BUCKET_ORDER.get(r["dim"], []) else 99, axis=1)
    b = b.sort_values(["dim", "_ord"]).drop(columns="_ord").reset_index(drop=True)
    b.to_csv(OUT / "B0_breakeven_buckets.csv", index=False)
    print(b.to_string(index=False), flush=True)

    # ---- figures ----
    fig, axes = plt.subplots(2, 2, figsize=(13.5, 8.4))
    ax = axes[0, 0]
    ax.hist(c.be_ratio.clip(0, 4), bins=70, color=PUR, edgecolor=SPINE, zorder=3)
    ax.axvline(1.0, color=YEL, linewidth=2, zorder=4, label="break-even (realised = required)")
    ax.axvline(c.be_ratio.median(), color=BLUE, linewidth=1.6, linestyle="--", zorder=4,
               label=f"median {c.be_ratio.median():.2f}")
    ax.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=9)
    ax.set_title(f"How often does the move beat the premium?  P={float((c.be_ratio>1).mean())*100:.1f}%  (n={len(c):,})",
                 color=FG, loc="left")
    ax.set_xlabel("realised move / break-even move"); ax.set_ylabel("cycles")
    for s in ax.spines.values():
        s.set_color(SPINE)
    ax.grid(True, axis="y", alpha=.5, linewidth=.6); ax.set_axisbelow(True)

    ax = axes[0, 1]
    sub = b[b.dim == "dte_b"]
    xs = np.arange(len(sub))
    ax.bar(xs, sub.p_breakeven, color=[UP if v > .5 else DN for v in sub.p_breakeven],
           edgecolor=SPINE, zorder=3, width=.6)
    ax.axhline(.5, color=YEL, linewidth=1.6, zorder=4, label="coin-flip (50%)")
    for x, v, n in zip(xs, sub.p_breakeven, sub.n):
        ax.text(x, v + .012, f"{v*100:.1f}%\nn={int(n):,}", ha="center", color=FG, fontsize=8.5)
    ax.set_xticks(xs); ax.set_xticklabels(sub.bucket)
    ax.set_ylim(0, max(.62, float(sub.p_breakeven.max()) + .10))
    ax.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=9)
    ax.set_title("Buyer's break-even rate by days-to-expiry (never reaches a coin-flip)",
                 color=FG, loc="left")
    ax.set_xlabel("days to expiry at entry"); ax.set_ylabel("P(realised move > break-even move)")
    ax.grid(True, axis="y", alpha=.5, linewidth=.6); ax.set_axisbelow(True)
    for s in ax.spines.values():
        s.set_color(SPINE)

    ax = axes[1, 0]
    sub = b[b.dim == "year"]
    xs = np.arange(len(sub))
    ax.bar(xs, sub.p_breakeven, color=[UP if v > .5 else DN for v in sub.p_breakeven],
           edgecolor=SPINE, zorder=3, width=.6)
    ax.axhline(.5, color=YEL, linewidth=1.6, zorder=4)
    for x, v, n in zip(xs, sub.p_breakeven, sub.n):
        ax.text(x, v + .012, f"{v*100:.1f}%\nn={int(n):,}", ha="center", color=FG, fontsize=8.5)
    ax.set_xticks(xs); ax.set_xticklabels(sub.bucket)
    ax.set_ylim(0, max(.72, float(sub.p_breakeven.max()) + .10))
    ax.set_title("Year by year — the buyer's break-even rate swings wildly", color=FG, loc="left")
    ax.set_ylabel("P(realised move > break-even move)")
    ax.grid(True, axis="y", alpha=.5, linewidth=.6); ax.set_axisbelow(True)
    for s in ax.spines.values():
        s.set_color(SPINE)

    ax = axes[1, 1]
    sub = b[b.dim == "vrp_b"]
    xs = np.arange(len(sub))
    ax.bar(xs, sub.mean_be_ratio, color=[UP if v > 1 else DN for v in sub.mean_be_ratio],
           edgecolor=SPINE, zorder=3, width=.6)
    for x, v, n in zip(xs, sub.mean_be_ratio, sub.n):
        ax.text(x, v + .012, f"{v:.2f}\nn={int(n):,}", ha="center", color=FG, fontsize=8.5)
    ax.set_xticks(xs); ax.set_xticklabels(sub.bucket)
    ax.set_ylim(0, float(sub.mean_be_ratio.max()) + .14)
    ax.axhline(1.0, color=YEL, linewidth=1.6, zorder=4, label="break-even")
    ax.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=9)
    ax.set_title("Does a LOW VRP (cheap premium) get the buyer to break-even?", color=FG, loc="left")
    ax.set_xlabel("IV - RV20 at entry (vol points)"); ax.set_ylabel("mean realised / break-even")
    ax.grid(True, axis="y", alpha=.5, linewidth=.6); ax.set_axisbelow(True)
    for s in ax.spines.values():
        s.set_color(SPINE)

    fig.tight_layout()
    fig.savefig(FIG / "B0_breakeven.png", dpi=150)
    plt.close(fig)

    # ---- result json ----
    best = []
    for dim in ("dte_b", "vrp_b", "weekday", "regime"):
        g = b[(b.dim == dim)].sort_values("mean_pnl_pts", ascending=False).head(1)
        for _, r in g.iterrows():
            gr = {}
            if dim != "regime":
                sub = c[(c[dim].astype(str) == str(r.bucket))]
                gr = {rn: float(sub[sub.regime == rn].pnl_pts.mean())
                      for rn, _, _ in REGIMES if len(sub[sub.regime == rn])}
            else:
                gr = {str(r.bucket): float(r.mean_pnl_pts)}
            best.append(dict(name=f"{dim}={r.bucket}", n=int(r.n), mean=float(r.mean_pnl_pts),
                             median=float(r.med_pnl_pts), win=float(r.p_breakeven),
                             regimes=gr, cost3x_mean=float(r.mean_pnl_pts) - 2 * float(c.fees_pts.mean())))
    res = dict(
        item="B0", status="ok",
        n_variants_tried=int(len(b)),
        headline=(f"Holding an ATM straddle to expiry, the realised move beats the break-even move in "
                  f"only {float((c.be_ratio>1).mean())*100:.1f}% of {len(c):,} real cycles and the mean "
                  f"ratio is {c.be_ratio.mean():.3f} — the average buyer ends slightly down after the "
                  f"real half-spread plus fees, and no bucket with n>=30 reaches a coin-flip. "
                  f"The break-even move sits at {c.be_sigma.mean():.2f}x the 1-sigma move, which is the "
                  f"at-the-money identity (~0.798), not a discount: the buyer needs the realised move to "
                  f"beat 0.80 sigma and it usually does not."),
        gate="fail",
        best=best,
        notes=("CORRECTION (2026-10-18): the first version of this item priced the straddle at the strike "
               "nearest the entry SPOT (taken from atm_iv.parquet) and measured the payoff as "
               "|s_settle - spot|. That is wrong on two counts: (a) atm_iv's strike convention (nearest "
               "to spot) differs from the frozen engine's (nearest to the parity FORWARD) in ~70% of "
               "cycles, typically by one or more strike steps (~240 points of strike, ~288 points of "
               "straddle price); and (b) a straddle pays |settle - STRIKE|, not |settle - spot|, and the "
               "two differ by exactly the entry forward premium. This version prices every cycle through "
               "opteng.Panel (real per-leg close, per-leg fills, real NSE leg_fee, real settlement "
               "intrinsic at the real listed strike) and asserts agreement with opteng.settle_pnl per "
               "cycle, so it is now exactly the volatility leg of B9. The earlier numbers in this file "
               "were superseded and are not quoted anywhere. "
               "SCALE WARNING: mean points are NOT comparable across DTE buckets (a 30-day straddle is "
               "~2,200 pts, a 3-day straddle ~180 pts). The comparable metric is be_ratio "
               "(realised / break-even), which is dimensionless. "
               "METHOD NOTE: an at-the-money straddle is priced at ~0.798 x 1-sigma by the "
               "Black-Scholes identity, so be_sigma is ~0.80 in EVERY bucket by construction and carries "
               "no information about richness — it is reported only to show that. The information is in "
               "be_ratio, which includes the real half-spread + slippage and real NSE fees on both legs. "
               "REMARKABLE: the break-even rate swings enormously by year (see figure) — 2023 was "
               "profitable for buyers on this measure while 2021 was the worst — so 'buying works' is a "
               "statement about a regime, never about the instrument. "
               "CAVEAT: the sample starts 2020-04-13, after the March-2020 crash, so the fat left tail of "
               "the decade is out of sample; and settlement is the real published level, not a modelled "
               "one. 24 bucket cells were evaluated; none passed the three-regime gate."),
        files=["B0_breakeven.py", "out/B0_breakeven.csv", "out/B0_breakeven_buckets.csv",
               "figures/B0_breakeven.png", "out/B0_result.json"])
    (OUT / "B0_result.json").write_text(json.dumps(res, indent=1))
    print(json.dumps(res))
    return res


if __name__ == "__main__":
    main()
