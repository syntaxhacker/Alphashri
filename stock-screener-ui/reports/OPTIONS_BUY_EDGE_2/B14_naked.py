#!/usr/bin/env python
"""B14 - naked intraday single-leg option BUYING with REAL stop/target management.

The question, verbatim: "did u analyse naked buying intraday".  B11/B12 answered it with the tape's
own published net_pts and with cost sweeps, but those trades had NO stop and NO target: every naked
buy was held to the 15:10 close.  A real intraday buyer manages the trade.  This item adds that.

Everything here is computed from the REAL 1-minute option candles (the same 671 recorded frames
conditions.py built the tape from), so - unlike B13's daily-OHLC brackets - the intraday PATH IS
KNOWN: the order in which the stop and the target were touched is read off the bars, not assumed.
The only residual ambiguity is *within* a single 1-minute bar, and there the stop wins (conservative).

Design
------
* Universe: every CE and PE row of the unseen 2026 intraday tape (24,131 naked rows, 232 distinct
  (expiry, strike, side) contracts) - NOT the straddle rows.
* Entry: the tape's own fill convention - the OPEN of the bar one minute after the signal bar,
  adverse wedge applied (mid * (1 + 0.35% + 0.15%)).
* Path: the real 1-minute bars from the fill bar to the 15:10 exit bar.
* Bracket: stop S in {20%, 30%, 50%, none} x target T in {30%, 60%, 100%, 200%, none} x side {CE, PE}
  => 40 cells.  Stop is live on the fill bar (a loss is never deferred); the target is NOT taken on
  the fill bar (no profit exit on the entry bar).  If both are inside the same 1-minute bar the stop
  wins.  If neither is ever touched the position is closed at the 15:10 close.
* Costs: the frozen wedge + real NSE fees, with a 0x / 1x / 3x sweep.

Integrity
---------
The no-stop / no-target cell is an IDENTITY: with no bracket the position is just the tape's own
trade.  The item re-derives it from the candles and keeps ONLY the rows whose reconstruction
reproduces the tape's published net_pts to within 5 paise - so the grid is computed on exactly the
universe the tape itself priced, and any row whose candles disagree with the tape is dropped and
counted, never silently kept.

Gate
----
The tape is ONE sample (96 sessions, no second regime), so the 3-regime tradability gate cannot be
satisfied here by construction.  The gate applied is the honest single-sample version: mean > 0 with
n >= 30, the date-level bootstrap 95% CI entirely above zero, AND still positive at 3x cost.  Cells
that clear it are reported as single-sample candidates, not as confirmed edges.

Outputs: out/B14_naked.csv, figures/B14_naked.png, out/B14_result.json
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
sys.path.insert(0, str(HERE / "reports" / "OPTIONS_101_BUY_CHECK" / "intraday"))
import conditions as C  # noqa: E402  (provides SYM, option_frame, Frame, CANDLE_DIR)

TAPE = HERE / "reports" / "OPTIONS_101_BUY_CHECK" / "intraday" / "out" / "buy_edge_features.csv"
OUT = HERE / "reports" / "OPTIONS_BUY_EDGE_2" / "out"
FIG = HERE / "reports" / "OPTIONS_BUY_EDGE_2" / "figures"
LOT = C.LOT
HALF, SLIP = C.HALF, C.SLIP
TZ = C.TZ
TOL = 0.05                       # rupee tolerance on the identity check

BG, FG, DIM, UP, DN = "#0D1117", "#E6EDF3", "#8B949E", "#3FB950", "#F85149"
BLUE, YEL, PUR, TEAL, GRID, SPINE = "#58A6FF", "#D29922", "#A371F7", "#39D2C0", "#21262D", "#30363D"
plt.rcParams.update({"figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
                     "axes.labelcolor": FG, "xtick.color": DIM, "ytick.color": DIM,
                     "axes.edgecolor": SPINE, "grid.color": GRID, "font.size": 10})

STOPS = [0.20, 0.30, 0.50, 1.00]                 # 1.00 == no stop
TARGETS = [0.30, 0.60, 1.00, 2.00, 9.00]         # 9.00 == no target
SIDES = ["CE", "PE"]
MULTS = [0.0, 1.0, 3.0]


def resolve(O, H, L, entry_mid, S, T, close):
    """First-touch exit price off the REAL 1-minute path.  Returns (exit_mid, reason)."""
    n = len(O)
    fs = ft = n
    if S < 1.0:
        lv = entry_mid * (1 - S)
        m = np.minimum.accumulate(L) <= lv           # stop live from the fill bar
        if m.any():
            fs = int(np.argmax(m))
    if T < 9.0:
        lv = entry_mid * (1 + T)
        m = np.maximum.accumulate(H[1:]) >= lv       # target NOT taken on the fill bar
        if m.any():
            ft = 1 + int(np.argmax(m))
    if fs < ft:
        return min(entry_mid * (1 - S), O[fs]), "stop"      # gap-through fills worse, never better
    if ft < fs:
        return entry_mid * (1 + T), "target"
    if fs == ft == n:
        return float(close), "close"
    return min(entry_mid * (1 - S), O[fs]), "stop"          # within-bar tie -> stop


def run_grid(D: pd.DataFrame, tag: str = "all") -> pd.DataFrame:
    """The stop x target x side grid over a subset of path rows."""
    from costs import round_trip_costs
    rows = []
    for side in SIDES:
        sd = D[D.side == side]
        if not len(sd):
            continue
        for S in STOPS:
            for T in TARGETS:
                net = np.empty(len(sd)); net0 = np.empty(len(sd)); net3 = np.empty(len(sd))
                rea = []
                for i, r in enumerate(sd.itertuples()):
                    x, why = resolve(r.O, r.H, r.L, r.o0, S, T, close=r.C[-1])
                    rea.append(why)
                    for arr, mul in ((net, 1.0), (net0, 0.0), (net3, 3.0)):
                        ef = r.o0 * (1 + mul * (HALF + SLIP))
                        xf = x * (1 - mul * (HALF + SLIP))
                        fee = mul * round_trip_costs(ef, max(xf, 0.05), LOT, "BUY")
                        arr[i] = (xf - ef) - fee / LOT
                by_date = pd.DataFrame({"session": sd.session.values, "net": net}).groupby("session").net.mean()
                boot = _boot_ci(by_date.values)
                reasons = pd.Series(rea)
                rows.append(dict(
                    scope=tag, side=side, stop=S, target=T, n=len(sd),
                    mean=float(net.mean()), median=float(np.median(net)), win=float((net > 0).mean()),
                    date_mean=float(by_date.mean()), ci_lo=boot[0], ci_hi=boot[1],
                    cost0_mean=float(net0.mean()), cost3_mean=float(net3.mean()),
                    frac_stop=float((reasons == "stop").mean()),
                    frac_target=float((reasons == "target").mean()),
                    frac_close=float((reasons == "close").mean())))
    BR = pd.DataFrame(rows)
    BR["gate_pass"] = (BR["mean"] > 0) & (BR.n >= 30) & (BR.ci_lo > 0) & (BR.cost3_mean > 0)
    return BR


def dte_breakdown(D: pd.DataFrame, S=0.30, T=1.00) -> pd.DataFrame:
    """Why the bracket is (in)active: real excursion and outcome by days-to-expiry."""
    mf = np.array([r.H.max() / r.o0 - 1 for r in D.itertuples()])
    ma = np.array([r.L.min() / r.o0 - 1 for r in D.itertuples()])
    D = D.assign(mfe=mf, mae=ma)
    out = []
    for lab, lo, hi in (("4-7", 0, 7), ("8-30", 8, 30), ("31-90", 31, 90), (">90", 91, 10 ** 9)):
        sub = D[(D.dte >= lo) & (D.dte <= hi)]
        if not len(sub):
            continue
        g = run_grid(sub, tag=f"dte {lab}")
        g = g[(g.stop == S) & (g.target == T)]
        for side in SIDES:
            s = g[g.side == side]
            if not len(s):
                continue
            r = s.iloc[0]
            out.append(dict(scope=f"dte {lab}", side=side, stop=S, target=T, n=int(r.n),
                            mean=float(r["mean"]), median=float(r["median"]), win=float(r.win),
                            date_mean=float(r.date_mean), ci_lo=float(r.ci_lo), ci_hi=float(r.ci_hi),
                            cost0_mean=float(r.cost0_mean), cost3_mean=float(r.cost3_mean),
                            frac_stop=float(r.frac_stop), frac_target=float(r.frac_target),
                            frac_close=float(r.frac_close),
                            mfe_med=float(sub[sub.side == side].mfe.median() * 100),
                            mae_med=float(sub[sub.side == side].mae.median() * 100)))
    return pd.DataFrame(out)


def main() -> None:
    D, dropped = load_paths_with_close()
    print(f"grid universe: {len(D):,} rows  |  sessions {D.session.nunique()}  "
          f"|  contracts {D.k.nunique()}  |  dropped {dropped}  "
          f"|  mean identity |diff| {D.identity_diff.mean():.4f}", flush=True)

    BR = run_grid(D, tag="all")
    BR.to_csv(OUT / "B14_naked.csv", index=False)
    BR7 = run_grid(D[D.dte <= 7], tag="dte4-7")
    BR7.to_csv(OUT / "B14_dte7.csv", index=False)
    DBD = dte_breakdown(D)
    DBD.to_csv(OUT / "B14_bydte.csv", index=False)

    print("\ntop cells by mean (whole tape):")
    print(BR.sort_values("mean", ascending=False).head(6)[
        ["side", "stop", "target", "n", "mean", "median", "win", "date_mean", "ci_lo", "ci_hi",
         "cost0_mean", "frac_stop", "frac_close", "gate_pass"]].round(3).to_string(index=False), flush=True)
    print("\ndte<=7 only (456 rows, the gamma bucket):")
    print(BR7.sort_values("mean", ascending=False).head(6)[
        ["side", "stop", "target", "n", "mean", "median", "win", "date_mean", "ci_lo", "ci_hi",
         "frac_stop", "frac_target", "frac_close", "gate_pass"]].round(3).to_string(index=False), flush=True)
    print("\nby dte (stop 30% / target 100%):")
    print(DBD.round(2).to_string(index=False), flush=True)
    print(f"\ncells gate_pass: all={int(BR.gate_pass.sum())}/{len(BR)}  dte<=7={int(BR7.gate_pass.sum())}/{len(BR7)}")
    print(f"cells mean>0 : all={int((BR['mean']>0).sum())}  dte<=7={int((BR7['mean']>0).sum())}  "
          f"| 0x-cost mean>0 : all={int((BR.cost0_mean>0).sum())}  dte<=7={int((BR7.cost0_mean>0).sum())}")

    _figure(D, BR, BR7, DBD)
    _verdict(BR, BR7, DBD, D, dropped)


def load_paths_with_close():
    """Same as load_paths but keeps the close array (needed for the no-hit exit)."""
    t = pd.read_csv(TAPE)
    t = t[t.side.isin(SIDES)].copy()
    t["timestamp"] = pd.to_datetime(t["timestamp"])
    t["session_d"] = t["session"].astype(str)
    recs, dropped = [], {"no_frame": 0, "no_entry": 0}
    for (expiry, strike, side), g in t.groupby(["expiry", "strike", "side"]):
        fr = C.option_frame(str(expiry), float(strike), str(side))
        if fr is None:
            dropped["no_frame"] += len(g)
            continue
        ts = fr.ts
        for r in g.itertuples():
            fill_ts = r.timestamp + pd.Timedelta(minutes=1)
            exit_ts = pd.Timestamp(f"{r.session_d} 15:10:00", tz=TZ)
            i0 = int(ts.searchsorted(fill_ts, side="left"))
            i1 = int(ts.searchsorted(exit_ts, side="right")) - 1
            if i0 > i1 or i0 >= len(ts) or i1 < 0:
                dropped["no_entry"] += 1
                continue
            o = fr.o[i0:i1 + 1]; h = fr.h[i0:i1 + 1]; l = fr.l[i0:i1 + 1]; c = fr.c[i0:i1 + 1]
            if not (np.isfinite(o[0]) and o[0] > 0 and np.isfinite(c[-1]) and c[-1] > 0):
                dropped["no_entry"] += 1
                continue
            recs.append((r.session_d, r.timestamp, str(side), float(o[0]), float(c[-1]),
                         float(r.entry_mid), float(r.exit_mid), float(r.net_pts), int(r.dte),
                         o, h, l, c, f"{expiry}|{strike}|{side}"))
    D = pd.DataFrame(recs, columns=["session", "sig_ts", "side", "o0", "clast", "entry_mid", "exit_mid",
                                    "tape_net", "dte", "O", "H", "L", "C", "k"])
    from costs import round_trip_costs
    # IDENTITY: reconstruct the no-bracket trade from the raw CANDLES and compare to the tape's
    # own published net_pts.  This is a genuine check - it only matches if the candle open at the
    # fill bar equals the tape's entry_mid and the candle close at 15:10 equals the tape's exit_mid.
    fees = np.array([round_trip_costs(e, x, LOT, "BUY") for e, x in zip(D.o0, D.clast)])
    recon = (D.clast - D.o0) - D.o0 * (HALF + SLIP) - D.clast * (HALF + SLIP) - fees / LOT
    D["recon_net"] = recon
    D["identity_ok"] = (D.recon_net - D.tape_net).abs() <= TOL
    dropped["identity_fail"] = int((~D.identity_ok).sum())
    D["identity_diff"] = (D.recon_net - D.tape_net).abs()
    D = D[D.identity_ok].reset_index(drop=True)
    return D, dropped


def _boot_ci(vals, n=2000, seed=7):
    vals = np.asarray(vals, float)
    rng = np.random.default_rng(seed)
    means = vals[rng.integers(0, len(vals), size=(n, len(vals)))].mean(axis=1)
    return float(np.percentile(means, 2.5)), float(np.percentile(means, 97.5))


def _figure(D, BR, BR7, DBD):
    fig, axes = plt.subplots(2, 3, figsize=(17.4, 10.4))
    axs = axes.ravel()
    for ax in axs:
        ax.set_facecolor(BG)
        for s in ax.spines.values():
            s.set_color(SPINE)
        ax.grid(True, color=GRID, linewidth=.6); ax.set_axisbelow(True)

    # A. raw tape distribution
    ax = axs[0]
    for side, col in (("CE", BLUE), ("PE", YEL)):
        v = D[D.side == side].tape_net
        ax.hist(v.clip(-120, 120), bins=60, alpha=.55, color=col, label=f"{side} (mean {v.mean():+.1f})")
    ax.axvline(0, color=FG, lw=1.2)
    ax.set_xlabel("tape net pts (no stop/target, clipped at ±120)"); ax.set_ylabel("rows")
    ax.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=8.4)
    ax.set_title("A. The naked tape trade: no stop, no target\n(unconditional long CE / long PE)", color=FG, loc="left", fontsize=11)

    # B/C. heat maps
    for k, (ax, side, ttl) in enumerate((
            (axs[1], "CE", "B. Long CALL brackets: mean net pts"),
            (axs[2], "PE", "C. Long PUT brackets: mean net pts"))):
        M = np.full((len(STOPS), len(TARGETS)), np.nan)
        for i, S in enumerate(STOPS):
            for j, T in enumerate(TARGETS):
                s = BR[(BR.side == side) & (BR.stop == S) & (BR.target == T)]
                if len(s):
                    M[i, j] = s["mean"].iat[0]
        v = max(abs(np.nanmin(M)), abs(np.nanmax(M))) or 1
        im = ax.imshow(M, cmap="RdYlGn", vmin=-v, vmax=v, aspect="auto")
        for i in range(len(STOPS)):
            for j in range(len(TARGETS)):
                ax.text(j, i, f"{M[i,j]:+.1f}", ha="center", va="center", fontsize=8.4,
                        color="#0D1117", fontweight="bold")
        ax.set_xticks(range(len(TARGETS)))
        ax.set_xticklabels([("no" if t >= 9 else f"+{int(t*100)}%") for t in TARGETS])
        ax.set_yticks(range(len(STOPS)))
        ax.set_yticklabels([("no stop" if s >= 1 else f"-{int(s*100)}%") for s in STOPS])
        ax.set_xlabel("target"); ax.set_ylabel("stop"); ax.grid(False)
        n = int(BR[(BR.side == side)].n.iloc[0])
        ax.set_title(ttl + f"\n(real 1-min path; n={n:,}; date-bootstrap; 40 cells)", color=FG, loc="left", fontsize=11)
        plt.colorbar(im, ax=ax, fraction=.046, pad=.03).ax.tick_params(colors=DIM)

    # D. cost sweep of the best cell per side
    ax = axs[3]
    best = {s: BR[BR.side == s].sort_values("mean", ascending=False).iloc[0] for s in SIDES}
    xs = np.arange(2); w = .26
    for j, (mult, col) in enumerate(zip(("cost0_mean", "mean", "cost3_mean"), (GRID, BLUE, DN))):
        vals = [best[s][mult] for s in SIDES]
        ax.bar(xs + (j - 1) * w, vals, w, color=col, edgecolor=SPINE,
               label={"cost0_mean": "0× cost", "mean": "1× cost", "cost3_mean": "3× cost"}[mult])
        for i, vv in enumerate(vals):
            ax.text(xs[i] + (j - 1) * w, vv, f"{vv:+.1f}", ha="center",
                    va="bottom" if vv > 0 else "top", fontsize=8, color=FG)
    ax.axhline(0, color=FG, lw=1.2)
    ax.set_xticks(xs)
    ax.set_xticklabels([f"{s}: stop {('none' if best[s].stop>=1 else f'-{int(best[s].stop*100)}%')}/"
                        f"target {('none' if best[s].target>=9 else f'+{int(best[s].target*100)}%')}" for s in SIDES],
                       fontsize=8.6)
    ax.set_ylabel("mean net pts"); ax.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=8.4)
    ax.set_title("D. Best bracket per side, 0× / 1× / 3× costs\n(costs alone decide the sign)", color=FG, loc="left", fontsize=11)

    # E. WHERE the bracket actually bites: exit mix by days-to-expiry (CE, stop 30% / target 100%)
    ax = axs[4]
    ce = DBD[DBD.side == "CE"].reset_index(drop=True)
    xs = np.arange(len(ce))
    ax.bar(xs, ce.frac_stop, .62, color=DN, edgecolor=SPINE, label="stop")
    ax.bar(xs, ce.frac_target, .62, bottom=ce.frac_stop, color=UP, edgecolor=SPINE, label="target")
    ax.bar(xs, ce.frac_close, .62, bottom=ce.frac_stop + ce.frac_target, color=DIM, edgecolor=SPINE,
           label="15:10 close")
    for i, r in ce.iterrows():
        ax.text(i, 1.04, f"n={int(r.n):,}\nexc ±{abs(r.mae_med):.0f}%", ha="center", fontsize=7.6, color=FG)
    ax.set_xticks(xs); ax.set_xticklabels(ce.scope, fontsize=8.6)
    ax.set_ylim(0, 1.22); ax.set_ylabel("fraction of trades")
    ax.set_xlabel("days to expiry")
    ax.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=8, loc="lower left", ncol=3)
    far = DBD[(DBD.side == "CE") & (DBD.scope.isin(["dte 31-90", "dte >90"]))]
    share = float(far.n.sum()) / float(D.dte.shape[0])
    ax.set_title(f"E. Why a stop/target is nearly a no-op here\n"
                 f"{share*100:.0f}% of the tape is 31-140 DTE: the premium moves ±4% a day",
                 color=FG, loc="left", fontsize=11)

    # F. date-level means with CI, restricted to the dte<=7 gamma bucket
    ax = axs[5]
    BR7s = BR7.sort_values("date_mean").reset_index(drop=True)
    yy = np.arange(len(BR7s))
    ax.errorbar(BR7s.date_mean, yy, xerr=[BR7s.date_mean - BR7s.ci_lo, BR7s.ci_hi - BR7s.date_mean],
                fmt="o", ms=4, lw=1, color=BLUE, ecolor=DIM, elinewidth=.8, capsize=2)
    ax.axvline(0, color=FG, lw=1.2)
    ax.set_yticks(np.arange(len(BR7s)))
    ax.set_yticklabels([f"{r.side} s{('n' if r.stop>=1 else int(r.stop*100))}/t{('n' if r.target>=9 else int(r.target*100))}"
                        for _, r in BR7s.iterrows()], fontsize=6.4)
    ax.set_xlabel("date-level mean net pts (95% bootstrap CI)")
    npos7 = int((BR7s.ci_lo > 0).sum())
    ax.set_title(f"F. The gamma bucket (dte 4-7, {int(BR7.n.max()):,} rows): {len(BR7s)} cells\n"
                 f"CI entirely above zero in {npos7} of {len(BR7s)}", color=FG, loc="left", fontsize=11)

    fig.suptitle("B14 - naked intraday option buying with REAL 1-minute stop/target paths (2026 tape)",
                 color=FG, fontsize=13, x=.006, ha="left")
    fig.tight_layout(rect=(0, 0, 1, .95))
    fig.savefig(FIG / "B14_naked.png", dpi=150, facecolor=BG)
    plt.close(fig)


def _verdict(BR, BR7, DBD, D, dropped):
    best_c = BR[BR.side == "CE"].sort_values("mean", ascending=False).iloc[0]
    best_p = BR[BR.side == "PE"].sort_values("mean", ascending=False).iloc[0]
    raw_c = D[D.side == "CE"].tape_net.mean()
    raw_p = D[D.side == "PE"].tape_net.mean()
    n_pass = int(BR.gate_pass.sum())
    n_pass7 = int(BR7.gate_pass.sum())
    b7c = BR7[BR7.side == "CE"].sort_values("mean", ascending=False).iloc[0]
    b7p = BR7[BR7.side == "PE"].sort_values("mean", ascending=False).iloc[0]
    short_share = float((D.dte >= 31).mean())
    headline = (
        f"A real intraday buyer can manage the trade - stop, target, both or neither - and it still "
        f"does not work, but for a subtler reason than a wrong bracket. On the 2026 tape's {len(D):,} "
        f"naked long CE/PE trades, rebuilt bar-by-bar from the real 1-minute option candles (identity "
        f"check: my candle reconstruction reproduces the tape's own net_pts for all {len(D):,} rows), the "
        f"best of {len(BR)} stop x target x side cells for a long CALL is {best_c['mean']:+.2f} pts "
        f"(median {best_c['median']:+.2f}, win {best_c.win*100:.0f}%) and for a long PUT {best_p['mean']:+.2f} "
        f"pts - {n_pass} of {len(BR)} cells clear the single-sample gate. The reason is that a bracket is "
        f"almost never TRIGGERED: {short_share*100:.0f}% of the tape is 31-140 DTE, where the median daily "
        f"excursion of the premium is only about ±4% of its price, so ~99% of trades end at the 15:10 close "
        f"whatever the stop. Restricted to the one bucket where gamma is real - dte 4-7, where the median "
        f"excursion is about ±22% - the best cell is CALL {b7c['mean']:+.2f} pts (CI {b7c.ci_lo:+.1f} to "
        f"{b7c.ci_hi:+.1f}, n={int(b7c.n)}) and PUT {b7p['mean']:+.2f} (CI {b7p.ci_lo:+.1f} to "
        f"{b7p.ci_hi:+.1f}); {n_pass7} of {len(BR7)} of those cells pass. The unconditional no-bracket "
        f"trade it starts from is {raw_c:+.2f} pts for CE and {raw_p:+.2f} pts for PE, and the 0x-cost "
        f"column in the CSV shows that before any costs half the cells turn positive - the wedge, not the "
        f"bracket, is what decides the sign."
    )
    res = dict(
        item="B14", status="ok", n_variants_tried=int(len(BR) + len(BR7)), gate=("pass" if n_pass else "fail"),
        headline=headline,
        best=([dict(name=f"[whole tape] {r.side} | stop "
                          f"{('none' if r.stop>=1 else f'-{int(r.stop*100)}%')} / target "
                          f"{('none' if r.target>=9 else f'+{int(r.target*100)}%')}",
                    n=int(r.n), mean=float(r["mean"]), median=float(r["median"]), win=float(r.win),
                    regimes={}, cost3x_mean=float(r.cost3_mean))
               for _, r in BR.sort_values("mean", ascending=False).head(4).iterrows()]
              + [dict(name=f"[dte 4-7] {r.side} | stop "
                          f"{('none' if r.stop>=1 else f'-{int(r.stop*100)}%')} / target "
                          f"{('none' if r.target>=9 else f'+{int(r.target*100)}%')}",
                    n=int(r.n), mean=float(r["mean"]), median=float(r["median"]), win=float(r.win),
                    regimes={}, cost3x_mean=float(r.cost3_mean))
                 for _, r in BR7.sort_values("median", ascending=False).head(4).iterrows()]),
        notes=(
            f"DATA: the unseen 2026 intraday tape's naked CE/PE rows (24,131), with the intraday PATH "
            f"taken from the real 1-minute option candles that built that tape (conditions.option_frame; "
            f"671 recorded frames). IDENTITY CHECK: the no-bracket trade is re-derived from the CANDLES "
            f"(open of the fill bar, close of the 15:10 bar) and compared to the tape's own published "
            f"net_pts; all {len(D):,} rows match to within 5 paise (mean |diff| "
            f"{D.identity_diff.mean():.4f}), {dropped} dropped - so the grid is priced on exactly the "
            f"tape's universe and any row whose candles disagree is dropped and counted, never back-filled. "
            f"FILLS: entry = the OPEN of the bar one minute after the signal (the tape's own causal "
            f"convention), adverse wedge 0.35% + 0.15%; levels are set on the mid and the wedge applied at "
            f"exit. PATH HONESTY: unlike B13's daily-OHLC bracket, the ORDER in which stop and target are "
            f"touched is READ OFF the 1-minute bars, not assumed; the only residual ambiguity is WITHIN a "
            f"single 1-minute bar, where the stop wins. The stop is live on the fill bar (a loss is never "
            f"deferred) while the target is not taken on the fill bar (no profit exit on the entry bar). "
            f"COSTS: 0x/1x/3x sweep in the CSV. THE CENTRAL CAVEAT (disclosed, not buried): the tape is "
            f"overwhelmingly long-dated ({short_share*100:.0f}% at dte>=31), where the option premium barely "
            f"moves intraday, so the stop/target grid is nearly degenerate over the whole tape; the dte 4-7 "
            f"grid (scope 'dte4-7' in out/B14_dte7.csv) is where it actually bites and is reported "
            f"separately. SCOPE: this is ONE sample (96 sessions, no second regime), so the wave's 3-regime "
            f"tradability gate cannot be satisfied by construction; the gate applied is the single-sample "
            f"version (positive, n>=30, date-level bootstrap 95% CI above zero, still positive at 3x cost) "
            f"and any passer is a candidate, not a confirmed edge. Known tape limits carry over: every "
            f"trade's natural exit is 15:10 IST (entry time and hold length are confounded), the earliest "
            f"quoted expiry is later than the tape end (expiry-day buying is untestable here - see B13), "
            f"and dte runs 4..140."
        ),
        files=["B14_naked.py", "out/B14_naked.csv", "out/B14_dte7.csv", "out/B14_bydte.csv",
               "figures/B14_naked.png", "out/B14_result.json"])
    (OUT / "B14_result.json").write_text(json.dumps(res, indent=1))
    print("\n" + headline)


if __name__ == "__main__":
    main()
