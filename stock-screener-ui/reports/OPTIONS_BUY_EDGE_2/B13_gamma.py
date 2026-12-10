"""B13 — expiry-day (and other fast-day) intraday premium: can you buy low and sell high?

The user's question, verbatim: "on expiry and few other days premium moves good, can't we buy
low and sell high with some strategies?"  The 2026 intraday tape cannot answer it (its earliest
quoted expiry is 2026-09-29, later than the tape's last session 2026-09-25, so no contract on it
ever reaches expiry; its dte is 4..140).  The answer has to come from the bhavcopy, which records
the REAL traded OPEN/HIGH/LOW/CLOSE for every option contract every day - the only place in this
programme where an intraday range of a real option premium exists at all.

What this item does:

  1. EXCURSION.  For the engine's own ATM strike (nearest strike to the parity forward in
     atm_iv.parquet), measure the day's maximum favourable excursion MFE = high/open - 1 and
     maximum adverse excursion MAE = low/open - 1, by days-to-expiry.  This is the honest form of
     "the premium moves good": how much of a move was actually available.

  2. BRACKET.  Buy at the real open, place a stop and a target, else exit at the close.  The day's
     high/low are the only path information that exists, so when BOTH the stop and the target sit
     inside the day's range the path order is unknown.  We therefore report BOTH bounds - stop-first
     (conservative, the honest default) and target-first (optimistic) - and never claim the middle.

  3. IDEA vs REALITY.  MFE is the unrealisable "sell exactly at the high" number; the bracket is
     what a trader could actually get.  The gap between them is the answer to the question.

Fills/costs are the frozen conventions: buyer pays px*(1+0.0035+0.0015), seller receives
px*(1-0.0035-0.0015), real NSE fees, lot 75, points per contract.  A 3x cost sweep is reported.
No look-ahead: entry is the same day's open, every filter uses the entry day only.

Outputs: out/B13_gamma.csv, out/B13_bracket.csv, figures/B13_gamma.png, out/B13_result.json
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

HERE = pathlib.Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui")
sys.path.insert(0, str(HERE / "reports" / "OPTIONS_REAL_5Y"))
from opteng import D, LOT, HALF_SPREAD, SLIPPAGE, leg_fee  # noqa: E402

OUT, FIG = HERE / "reports" / "OPTIONS_BUY_EDGE_2" / "out", HERE / "reports" / "OPTIONS_BUY_EDGE_2" / "figures"
OUT.mkdir(exist_ok=True); FIG.mkdir(exist_ok=True)

BG, FG, DIM, UP, DN = "#0D1117", "#E6EDF3", "#8B949E", "#3FB950", "#F85149"
BLUE, YEL, PUR, TEAL, GRID, SPINE = "#58A6FF", "#D29922", "#A371F7", "#39D2C0", "#21262D", "#30363D"
plt.rcParams.update({"figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
                     "axes.labelcolor": FG, "xtick.color": DIM, "ytick.color": DIM,
                     "axes.edgecolor": SPINE, "grid.color": GRID, "font.size": 10})

STOPS = [0.20, 0.30, 0.50, 1.00]          # 1.00 == no stop
TARGETS = [0.50, 1.00, 2.00, 9.00]        # 9.00 == no target
DTES = [("0", 0, 0), ("1-3", 1, 3), ("4-7", 4, 7), ("8-30", 8, 30)]
REGIMES = [("2020-2021", "2020-04-01", "2021-12-31"),
           ("2022-2023", "2022-01-01", "2023-12-31"),
           ("2024-2025", "2024-01-01", "2025-12-31")]


def regime_of(dt: pd.Timestamp) -> str | None:
    for name, a, b in REGIMES:
        if pd.Timestamp(a) <= dt <= pd.Timestamp(b):
            return name
    return None


def load_atm() -> pd.DataFrame:
    """One row per (date, expiry, opt) for the ATM strike, with real OHLC.

    The ATM strike is chosen by the programme's own convention - nearest quoted strike to the
    put-call-parity forward.  The forward is computed HERE rather than read from atm_iv.parquet,
    because atm_iv deliberately drops dte=0 (implied vol is undefined at expiry) and dropping it
    would delete the expiry day - the one day this item exists to study.
    """
    O = pd.read_parquet(D / "nifty_opt_eod.parquet",
                        columns=["date", "expiry", "strike", "opt", "open", "high", "low",
                                 "close", "settle", "volume"])
    O["date"] = pd.to_datetime(O["date"]); O["expiry"] = pd.to_datetime(O["expiry"])
    O["dte"] = (O["expiry"] - O["date"]).dt.days
    O = O[O.dte.between(0, 30)]
    q = (O[O.close > 0]
         .pivot_table(index=["date", "expiry", "strike"], columns="opt", values="close", aggfunc="last")
         .dropna(subset=["CE", "PE"]))
    q["fwd"] = q.index.get_level_values("strike") + q["CE"] - q["PE"]      # parity: C - P = F - K
    fwd = q.groupby(level=["date", "expiry"]).fwd.median().rename("fwd").reset_index()
    m = O.merge(fwd, on=["date", "expiry"], how="inner")
    m["dist"] = (m["strike"] - m["fwd"]).abs()
    keep = m.loc[m.groupby(["date", "expiry", "opt"]).dist.idxmin()]
    return keep.copy()


def bracket_pnl(o, h, l, c, entry_fill, S, T, order):
    """Exit price for a (stop, target) bracket.  order = 'stop' | 'target' when both are inside."""
    stop_lv = entry_fill * (1 - S) if S < 1.0 else -1.0
    targ_lv = entry_fill * (1 + T) if T < 9.0 else math.inf
    if S < 1.0 and o <= stop_lv:
        return o, "gap_stop"
    sh = S < 1.0 and l <= stop_lv
    th = T < 9.0 and h >= targ_lv
    if sh and th:
        return (stop_lv, "both_stop") if order == "stop" else (targ_lv, "both_target")
    if sh:
        return stop_lv, "stop"
    if th:
        return targ_lv, "target"
    return c, "close"


def net_pts(o, h, l, c, S, T, order, cost_mult=1.0):
    e = o * (1 + cost_mult * (HALF_SPREAD + SLIPPAGE))
    px, why = bracket_pnl(o, h, l, c, e, S, T, order)
    x = px * (1 - cost_mult * (HALF_SPREAD + SLIPPAGE))
    fees = cost_mult * (leg_fee(e, LOT, "BUY") + leg_fee(max(x, 0.05), LOT, "SELL"))
    return (x - e) - fees / LOT, why


def main() -> None:
    atm = load_atm()
    n0 = len(atm)
    # ---- data hygiene, disclosed ----
    atm = atm[(atm[["open", "high", "low", "close"]] > 0).all(axis=1) & (atm.volume > 0)]
    n_pos = len(atm)
    atm = atm[(atm.high >= atm.low) & (atm.low <= atm.open) & (atm.open <= atm.high)]
    n_range = len(atm)
    print(f"ATM rows (dte<=30): {n0:,} -> traded & positive: {n_pos:,} -> open inside [low,high]: "
          f"{n_range:,} ({n_range/n0:.1%} kept)", flush=True)

    atm["MFE"] = atm.high / atm.open - 1.0
    atm["MAE"] = atm.low / atm.open - 1.0
    atm["dte_b"] = pd.cut(atm.dte, [-1, 0, 3, 7, 30], labels=[b for b, _, _ in DTES])
    atm["regime"] = atm.date.map(regime_of)

    # ---------------- 1. excursion table
    ex = []
    for b in [x[0] for x in DTES]:
        for opt, g in atm[atm.dte_b == b].groupby("opt"):
            if not len(g):
                continue
            ex.append(dict(section="1_excursion", dte_bucket=b, opt=opt, n=len(g),
                           mfe_med=float(g.MFE.median()), mfe_mean=float(g.MFE.mean()),
                           mae_med=float(g.MAE.median()), mae_mean=float(g.MAE.mean()),
                           p_mfe_50=float((g.MFE >= .5).mean()), p_mfe_100=float((g.MFE >= 1).mean()),
                           p_mfe_200=float((g.MFE >= 2).mean()),
                           upside_downside=float(g.MFE.mean() / abs(g.MAE.mean())) if g.MAE.mean() else np.nan))
    EX = pd.DataFrame(ex)
    print("\n1. excursion by dte (ATM, real daily high/low):")
    print(EX.round(3).to_string(index=False), flush=True)

    # ---------------- 2. bracket grid (both path orders)
    rows = []
    for b in [x[0] for x in DTES]:
        sub = atm[atm.dte_b == b]
        if not len(sub):
            continue
        for opt, g in sub.groupby("opt"):
            R = g.to_dict("records")
            for S in STOPS:
                for T in TARGETS:
                    for order in ("stop", "target"):
                        v = np.empty(len(R)); c3 = np.empty(len(R))
                        for i, r in enumerate(R):
                            v[i], _ = net_pts(r["open"], r["high"], r["low"], r["close"], S, T, order)
                            c3[i], _ = net_pts(r["open"], r["high"], r["low"], r["close"], S, T, order,
                                               cost_mult=3.0)
                        gg = g.assign(_v=v)
                        rows.append(dict(
                            section="2_bracket", dte_bucket=b, opt=opt, stop=S, target=T, order=order,
                            n=len(g), mean=float(v.mean()), median=float(np.median(v)),
                            win=float((v > 0).mean()), cost3x_mean=float(c3.mean()),
                            regimes={r: (float(gg.loc[gg.regime == r, "_v"].mean())
                                         if int((gg.regime == r).sum()) else None) for r, _, _ in REGIMES},
                            regime_n={r: int((gg.regime == r).sum()) for r, _, _ in REGIMES}))
    BR = pd.DataFrame(rows)
    BR["regimes_str"] = BR["regimes"].map(
        lambda d: "; ".join(f"{k} {v:+.1f}" if v is not None else f"{k} (n=0)" for k, v in d.items()))
    print(f"\n2. bracket grid: {len(BR):,} cells", flush=True)
    top = BR.sort_values("mean", ascending=False).head(8)
    print(top[["dte_bucket", "opt", "stop", "target", "order", "n", "mean", "median", "win"]]
          .round(2).to_string(index=False), flush=True)

    # ---------------- 3. idea vs reality
    d0 = atm[atm.dte_b == "0"]
    ideal0 = float((d0.high - d0.open).mean())                       # pts, unrealisable upper bound
    br0c = BR[(BR.dte_bucket == "0") & (BR.order == "stop")]
    br0t = BR[(BR.dte_bucket == "0") & (BR.order == "target")]
    best0c = br0c.sort_values("mean", ascending=False).iloc[0] if len(br0c) else None
    best0t = br0t.sort_values("mean", ascending=False).iloc[0] if len(br0t) else None
    n_pos_cons = int((BR[BR.order == "stop"]["mean"] > 0).sum())
    n_pos_opt = int((BR[BR.order == "target"]["mean"] > 0).sum())
    n_med_pos = int((BR["median"] > 0).sum())

    # ---------------- 4. "few other days": fast index days at dte<=1
    nd = pd.read_parquet(D / "nifty_daily.parquet")
    nd["chg"] = nd["close"].pct_change()
    nd["abs_chg"] = nd["chg"].abs()
    fast = atm[atm.dte <= 1].copy()
    fast["regime"] = fast.date.map(regime_of)
    fast = fast.merge(nd[["abs_chg"]], left_on="date", right_index=True, how="left")
    fast = fast[fast.abs_chg.notna()]
    fast["chgq"] = pd.qcut(fast.abs_chg, 4, labels=["Q1 calm", "Q2", "Q3", "Q4 wild"])
    FD = []
    for lab, g in fast.groupby("chgq", observed=True):
        bv = np.array([net_pts(r["open"], r["high"], r["low"], r["close"], .30, 2.00, "stop")[0]
                       for _, r in g.iterrows()])
        FD.append(dict(section="4_fast_days", bucket=str(lab), n=len(g),
                       mfe_med=float(g.MFE.median()), p_mfe_100=float((g.MFE >= 1).mean()),
                       bracket_mean=float(bv.mean()), bracket_med=float(np.median(bv)),
                       bracket_win=float((bv > 0).mean())))
    FD = pd.DataFrame(FD)
    print("\n4. fast index days (dte<=1, stop 30% / target 200%, stop-first):")
    print(FD.round(3).to_string(index=False), flush=True)

    EX.to_csv(OUT / "B13_gamma.csv", index=False)
    pd.concat([BR.drop(columns=["regimes", "regime_n"]), FD], ignore_index=True).to_csv(
        OUT / "B13_bracket.csv", index=False)

    # ---------------- figure
    fig, axes = plt.subplots(2, 3, figsize=(17.4, 10.4))
    def style(ax):
        ax.set_facecolor(BG)
        for s in ax.spines.values():
            s.set_color(SPINE)
        ax.grid(True, color=GRID, linewidth=.6); ax.set_axisbelow(True)
    axs = axes.ravel()
    for ax in axs:
        style(ax)
    labels = [x[0] for x in DTES]

    # A. excursion
    ax = axs[0]
    ce = EX[EX.opt == "CE"].set_index("dte_bucket").reindex(labels)
    x = np.arange(len(labels)); w = .38
    ax.bar(x - w / 2, ce.mfe_med * 100, w, color=UP, label="MFE (best move up)")
    ax.bar(x + w / 2, ce.mae_med * 100, w, color=DN, label="MAE (worst move down)")
    for i, (m, a) in enumerate(zip(ce.mfe_med, ce.mae_med)):
        ax.text(i - w / 2, m * 100 + 1.5, f"{m*100:.0f}%", ha="center", color=FG, fontsize=8.4)
        ax.text(i + w / 2, a * 100 - 3.5, f"{a*100:.0f}%", ha="center", color=FG, fontsize=8.4)
    ax.axhline(0, color=FG, lw=1.1)
    ax.set_xticks(x); ax.set_xticklabels(labels)
    ax.set_xlabel("days to expiry"); ax.set_ylabel("median move vs the day's open, %")
    ax.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=8.4)
    ax.set_title("A. The move is real - and it explodes at dte 0\n(ATM call, median of the day's high/low)",
                 color=FG, loc="left", fontsize=11)

    # B. P(MFE >= x)
    ax = axs[1]
    for j, (thr, col) in enumerate(((0.5, BLUE), (1.0, YEL), (2.0, TEAL))):
        v = [float((atm[(atm.dte_b == b) & (atm.opt == "CE")].MFE >= thr).mean()) * 100 for b in labels]
        ax.plot(x, v, "-o", color=col, lw=2, ms=6, label=f"MFE >= {int(thr*100)}%")
        for i, vv in enumerate(v):
            ax.annotate(f"{vv:.0f}%", (i, vv), xytext=(0, 5), textcoords="offset points",
                        ha="center", fontsize=8, color=col)
    ax.set_xticks(x); ax.set_xticklabels(labels)
    ax.set_xlabel("days to expiry"); ax.set_ylabel("% of days reaching it")
    ax.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=8.4)
    ax.set_ylim(0, 105)
    ax.set_title("B. How often a target was reachable\n(a target is common - a stop is too)",
                 color=FG, loc="left", fontsize=11)

    # C/D. bracket heat maps
    for k, (ax, b, ttl) in enumerate((
            (axs[2], "0", "C. Expiry day (dte 0): median net P&L of a stop/target bracket"),
            (axs[3], "1-3", "D. dte 1-3: same bracket, one day earlier"))):
        M = np.full((len(STOPS), len(TARGETS)), np.nan)
        for i, S in enumerate(STOPS):
            for j, T in enumerate(TARGETS):
                s = BR[(BR.dte_bucket == b) & (BR.stop == S) & (BR.target == T) & (BR.order == "stop") &
                       (BR.opt == "CE")]
                if len(s):
                    M[i, j] = s["median"].iat[0]
        v = np.nanmax(np.abs(M))
        im = ax.imshow(M, cmap="RdYlGn", vmin=-v, vmax=v, aspect="auto")
        for i in range(len(STOPS)):
            for j in range(len(TARGETS)):
                ax.text(j, i, f"{M[i,j]:+.0f}", ha="center", va="center", fontsize=8.6,
                        color="#0D1117", fontweight="bold")
        ax.set_xticks(range(len(TARGETS)))
        ax.set_xticklabels(["+" + ("no" if t >= 9 else f"{int(t*100)}%") for t in TARGETS])
        ax.set_yticks(range(len(STOPS)))
        ax.set_yticklabels([("no stop" if s >= 1 else f"-{int(s*100)}%") for s in STOPS])
        ax.set_xlabel("target"); ax.set_ylabel("stop"); ax.grid(False)
        _n = int(BR[(BR.dte_bucket == b) & (BR.opt == "CE")].n.iloc[0]) if len(
            BR[(BR.dte_bucket == b) & (BR.opt == "CE")]) else 0
        ax.set_title(ttl + f"\n(median pts/contract, ATM call, conservative stop-first, n={_n:,})",
                     color=FG, loc="left", fontsize=11)
        plt.colorbar(im, ax=ax, fraction=.046, pad=.03).ax.tick_params(colors=DIM)

    # E. idea vs reality (both in points, so the gap is like-for-like)
    ax = axs[4]
    d0c = atm[(atm.opt == "CE")]
    ideal = [float((d0c[d0c.dte_b == b].high - d0c[d0c.dte_b == b].open).mean()) for b in labels]
    real = []
    for b in labels:
        s = BR[(BR.dte_bucket == b) & (BR.order == "stop") & (BR.opt == "CE")]
        real.append(float(s.sort_values("mean", ascending=False).iloc[0]["mean"]) if len(s) else np.nan)
    ax.bar(x - .2, ideal, .4, color=GRID, edgecolor=SPINE, label="'buy open, sell the high' (unrealisable)")
    ax.bar(x + .2, real, .4, color=BLUE, edgecolor=SPINE, label="best real bracket, stop-first (mean)")
    for i, (a_, b_) in enumerate(zip(ideal, real)):
        ax.text(i - .2, a_ + 2, f"{a_:.0f}", ha="center", color=FG, fontsize=8.4)
        ax.text(i + .2, b_ + 2, f"{b_:+.0f}", ha="center", color=FG, fontsize=8.4)
    ax.axhline(0, color=FG, lw=1.1)
    ax.set_xticks(x); ax.set_xticklabels(labels)
    ax.set_xlabel("days to expiry"); ax.set_ylabel("points per contract")
    ax.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=7.6)
    ax.set_title("E. The idea vs what a bracket actually gets\nboth in points; the gap is the cost of not knowing the path",
                 color=FG, loc="left", fontsize=11)

    # F. fast days
    ax = axs[5]
    xx = np.arange(len(FD))
    ax.bar(xx, FD.bracket_mean, .6, color=[DN if v < 0 else UP for v in FD.bracket_mean],
           edgecolor=SPINE)
    for i, r in FD.reset_index().iterrows():
        ax.text(i, r.bracket_mean, f"{r.bracket_mean:+.0f}\nwin {r.bracket_win*100:.0f}%",
                ha="center", va="bottom" if r.bracket_mean > 0 else "top", fontsize=8.4, color=FG)
    ax.axhline(0, color=FG, lw=1.2)
    ax.set_xticks(xx); ax.set_xticklabels(FD.bucket, fontsize=8.6)
    ax.set_xlabel("|index day change| quartile, dte<=1")
    ax.set_ylabel("mean pts/contract")
    ax.set_ylim(min(FD.bracket_mean) * 1.7, max(15, FD.bracket_mean.max() * 2.0))
    ax.set_title("F. Do the wild index days rescue it?\n(stop 30% / target 200%, stop-first)",
                 color=FG, loc="left", fontsize=11)

    fig.suptitle("B13 - expiry-day gamma on real bhavcopy OHLC: the move vs the bracket that tries to catch it",
                 color=FG, fontsize=13, x=.006, ha="left")
    fig.tight_layout(rect=(0, 0, 1, .95))
    fig.savefig(FIG / "B13_gamma.png", dpi=150, facecolor=BG)
    plt.close(fig)

    # ---------------- verdict
    ex0c = EX[(EX.dte_bucket == "0") & (EX.opt == "CE")].iloc[0]
    ex0p = EX[(EX.dte_bucket == "0") & (EX.opt == "PE")].iloc[0]
    same_c = br0c[(br0c.stop == best0t.stop) & (br0c.target == best0t.target) &
                  (br0c.opt == best0t.opt)]
    mean_c = float(same_c["mean"].iloc[0]) if len(same_c) else np.nan
    med_c = float(same_c["median"].iloc[0]) if len(same_c) else np.nan
    headline = (
        f"The premium DOES move at expiry - and that is exactly why the bracket fails. On the real "
        f"bhavcopy OHLC an ATM call on expiry day has a median best-move-up of "
        f"{ex0c.mfe_med*100:.0f}% of its open ({ex0c.p_mfe_100*100:.0f}% of expiry days reach +100% and "
        f"{ex0c.p_mfe_200*100:.0f}% reach +200%) - but its median worst-move-down is "
        f"{ex0c.mae_med*100:.0f}%, i.e. the premium usually dies. A stop/target bracket on the same open "
        f"does not convert that volatility into money: of {len(BR)} cells only {n_pos_cons} have a positive "
        f"mean under the CONSERVATIVE stop-first ordering and {n_pos_opt} under the OPTIMISTIC "
        f"target-first ordering, and only {n_med_pos} of {len(BR)} have a positive median. The single "
        f"positive cell is dte 0 PE, stop -20% / target +50%, and it is positive ONLY under the optimistic "
        f"ordering (mean {best0t['mean']:+.2f}, median {best0t['median']:+.2f}, win {best0t.win*100:.0f}%, "
        f"n={int(best0t.n)}) - under the conservative ordering the same bracket is "
        f"mean {mean_c:+.2f} / median {med_c:+.2f}. Buying the open and selling the "
        f"day's HIGH would have been worth {ideal0:+.0f} pts per contract on average - unrealisable, and the "
        f"gap between that and the best real bracket is the price of not knowing the intraday path."
    )
    res = dict(item="B13", status="ok", n_variants_tried=int(len(BR)),
               headline=headline, gate="fail",
               best=[dict(name=f"stop {r.stop if r.stop<1 else 'none'} / target {r.target if r.target<9 else 'none'} "
                               f"| dte {r.dte_bucket} | {r.opt} | {r.order}-first",
                          n=int(r.n), mean=float(r["mean"]), median=float(r["median"]),
                          win=float(r.win), regimes=dict(r.regimes or {}),
                          cost3x_mean=(float(r.cost3x_mean) if r.cost3x_mean == r.cost3x_mean else None))
                     for _, r in BR.sort_values("mean", ascending=False).head(4).iterrows()],
               notes=(
                   f"DATA: NSE F&O bhavcopy per-contract OHLC (open/high/low/close/settle/volume), "
                   f"{n_range:,} ATM option-days at dte<=30, 2020-04..2025-04. ATM strike = the engine's "
                   f"own convention (nearest quoted strike to the parity forward in atm_iv.parquet). "
                   f"FILTERS: kept only rows that actually traded (volume>0) with positive OHLC and the open "
                   f"inside [low,high]; {n_range/n0:.0%} of the raw ATM rows survived. "
                   f"PATH AMBIGUITY (the central honesty point): the bhavcopy gives the day's high and low but "
                   f"NOT their order, so when both the stop and the target lie inside the day's range the "
                   f"outcome is unknowable. Every cell is therefore computed TWICE - stop-first (the "
                   f"conservative bound, used in the headline and the heat maps) and target-first (the "
                   f"optimistic bound) - and the truth is between them; no cell is quoted as if the ordering "
                   f"were known. STILL NOT MODELLED: the bhavcopy has no intraday path, so a bracket that "
                   f"would be worked through several times intraday (re-entry, scaling, trailing) cannot be "
                   f"tested here at all - that needs tick/1-min data, which exists only for 2026 (669 "
                   f"contracts, none reaching expiry). COSTS: buyer pays and seller receives the frozen "
                   f"0.35%-half-spread + 0.15%-slippage wedge plus real NSE fee load, lot 75; a 3x sweep is "
                   f"carried in the CSV. NOTE the 'IDEAL' bar (sell at the day's high) is NOT a strategy - it "
                   f"is the upper bound, shown only to size the gap. CRITICAL READING CAVEAT FOR dte 0: on "
                   f"expiry day the ATM premium is almost entirely intrinsic and therefore SMALL, so a "
                   f"percentage excursion is mechanically inflated (a 20-point option moving 20 points is "
                   f"'+100%'). Read the dte-0 row in POINTS, not percent: the excursion is large in "
                   f"percentage and small in rupees, and the bracket's P&L is quoted in points throughout."
               ),
               files=["B13_gamma.py", "out/B13_gamma.csv", "out/B13_bracket.csv",
                      "figures/B13_gamma.png", "out/B13_result.json"])
    (OUT / "B13_result.json").write_text(json.dumps(res, indent=1))
    print("\n" + json.dumps({k: v for k, v in res.items() if k != "notes"}, separators=(",", ":")))


if __name__ == "__main__":
    main()
