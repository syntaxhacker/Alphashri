#!/usr/bin/env python3
"""When does BUYING real NIFTY options pay? A condition search on real premiums.

This is the buyer side of the bhavcopy study: instead of asking "does a buyer
edge exist" (it does not, unconditionally), it asks WHICH observable conditions,
if any, turn a losing long-premium trade into a winning one - on real traded
premiums held to the real settlement level, 2020-2025.

Conditions tested (all observable at entry, no look-ahead):
    iv_level      real ATM implied vol bucket
    iv_rank       that IV vs its own trailing 252-day distribution
    dte           calendar days to expiry
    trend5        index 5-day return sign (momentum)
    rvol_iv       trailing 20-day realised vol vs the ATM IV  (is premium cheap?)
    prev_surprise last cycle's realised |move| minus its implied straddle
    regime        calendar block

Honesty rules:
  * every cell is reported, not just the winners;
  * a cell needs >= MIN_N cycles to be quoted;
  * the multiple-comparison count is disclosed;
  * the "cheap premium" condition is checked against the OPPOSITE condition
    (expensive premium) so a fluke shows up as a fluke.

Writes reports/OPTIONS_REAL_5Y/out/buyer_cond.csv, buyer_cond.json.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from opteng import Panel  # noqa: E402
from run_real import REGIMES, cycles  # noqa: E402

OUT = Path(__file__).resolve().parent / "out"
MIN_N = 30
BUYS = ["buy_call_atm", "buy_put_atm", "buy_straddle", "buy_strangle_1s",
        "buy_strangle_2s"]


def features(P: Panel, C: pd.DataFrame) -> pd.DataFrame:
    sp = P.spot.sort_index()
    lr = np.log(sp / sp.shift(1))
    rv20 = lr.rolling(20).std() * np.sqrt(252)
    # point-in-time IV rank: today's ~5-DTE ATM IV vs its trailing 252-day history
    iv5 = P.iv5
    if iv5 is not None:
        iv_rank = iv5.rolling(252, min_periods=60).apply(
            lambda w: float((w <= w.iloc[-1]).mean()), raw=False)
    else:
        iv_rank = pd.Series(dtype=float)
    rows = []
    prev = {}
    for _, r in C.sort_values(["expiry", "target"]).iterrows():
        d, e = r["date"], r["expiry"]
        iv = P.iv(d, e)
        f = P.fwd(d, e)
        st = P.straddle(d, e)
        s = P.settle.get(e, np.nan)
        if iv is None or f is None or st is None or not np.isfinite(s):
            continue
        k, ce, pe = st
        rank = float(iv_rank.get(d, np.nan)) if len(iv_rank) else np.nan
        px = sp[sp.index <= d]
        t5 = (px.iloc[-1] / px.iloc[-6] - 1) if len(px) >= 6 else np.nan
        rv = rv20.get(d, np.nan)
        surprise = prev.get(e, np.nan)
        rows.append({
            "date": d, "expiry": e, "dte": int(r["dte"]), "target": r["target"],
            "regime": r["regime"], "iv": iv, "iv_rank": rank,
            "trend5": t5, "rvol_iv": (rv / iv if (np.isfinite(rv) and iv) else np.nan),
            "prev_surprise": surprise,
            "implied_straddle": ce + pe, "real_move": abs(s - f),
        })
        prev[e] = abs(s - f) - (ce + pe)
    F = pd.DataFrame(rows)
    F["iv_bucket"] = pd.cut(F.iv, [0, .12, .15, .18, .22, 1],
                            labels=["<12", "12-15", "15-18", "18-22", ">22"])
    F["rank_bucket"] = pd.cut(F.iv_rank, [-.01, .25, .5, .75, 1.01],
                              labels=["q1-low", "q2", "q3", "q4-high"])
    F["cheap"] = np.where(F.rvol_iv.isna(), np.nan, (F.rvol_iv > 1).astype(float))
    F["mom_up"] = (F.trend5 > 0).astype(float)
    return F


def main() -> None:
    P = Panel()
    C = cycles(P)
    C["regime"] = C["date"].map(
        lambda d: next((n for n, a, b in REGIMES if pd.Timestamp(a) <= d <= pd.Timestamp(b)), "?"))
    F = features(P, C)
    print(f"cycles with features: {len(F)}")

    # per-cycle buyer P&L
    pnl = {}
    for _, r in F.iterrows():
        st = P.structures(r["date"], r["expiry"])
        for nm in BUYS:
            legs = st.get(nm)
            if not legs:
                continue
            bl = P.build(r["date"], r["expiry"], legs)
            if bl is None:
                continue
            v = P.settle_pnl(r["expiry"], bl)
            if np.isfinite(v):
                pnl[(r["date"], r["expiry"], r["target"], nm)] = v
    P_ = pd.Series(pnl).rename("pnl").reset_index()
    P_.columns = ["date", "expiry", "target", "structure", "pnl"]
    M = F.merge(P_, on=["date", "expiry", "target"])
    M.to_csv(OUT / "buyer_cycles.csv", index=False)
    print(f"buyer trade rows: {len(M)}")

    dims = ["iv_bucket", "rank_bucket", "dte", "mom_up", "cheap", "regime"]
    rows = []
    for struct, g0 in M.groupby("structure"):
        for dim in dims:
            for val, g in g0.groupby(dim, observed=True):
                if len(g) < MIN_N:
                    continue
                rows.append({"structure": struct, "dim": dim, "bucket": str(val),
                             "n": len(g), "mean": g.pnl.mean(),
                             "median": g.pnl.median(),
                             "win": (g.pnl > 0).mean()})
    R = pd.DataFrame(rows).sort_values(["structure", "dim", "mean"],
                                       ascending=[True, True, False])
    R.to_csv(OUT / "buyer_cond.csv", index=False)

    n_cells = len(R)
    pos = R[R["mean"] > 0]
    print(f"\n=== buyer condition search: {n_cells} cells (n>={MIN_N}), "
          f"{len(pos)} positive ({100*len(pos)/n_cells:.1f}%) ===")
    print("(under a true null of no edge you would expect ~50% positive; "
          f"the best cell is the max of {n_cells} draws)\n")

    for struct in BUYS:
        g = R[R.structure == struct]
        if not len(g):
            continue
        b = g.iloc[0]
        print(f"{struct:18s} best: {b['dim']}={b['bucket']} "
              f"mean {b['mean']:+.1f} (n={int(b['n'])}, win {100*b['win']:.0f}%)  "
              f"| negative in {int((g['mean']<=0).sum())}/{len(g)} cells")

    # the single most decision-relevant cut: cheap vs expensive premium
    print("\n=== the buyer's core condition: is the premium cheap vs recent "
          "realised? ===")
    for struct, g0 in M.groupby("structure"):
        ch = g0[g0.cheap == 1]; ex = g0[g0.cheap == 0]
        if len(ch) >= MIN_N and len(ex) >= MIN_N:
            print(f"  {struct:18s} cheap(rvol>iv): {ch.pnl.mean():+7.1f} "
                  f"(n={len(ch):3d}, win {100*(ch.pnl>0).mean():4.0f}%)   "
                  f"expensive: {ex.pnl.mean():+7.1f} "
                  f"(n={len(ex):3d}, win {100*(ex.pnl>0).mean():4.0f}%)")

    # unconditional baseline + the P(realised > implied)
    print("\n=== unconditional ===")
    for struct, g in M.groupby("structure"):
        print(f"  {struct:18s} mean {g.pnl.mean():+7.1f}  "
              f"win {100*(g.pnl>0).mean():4.0f}%  n={len(g)}")
    print(f"\nP(realised |move| > implied straddle) = "
          f"{100*(M.drop_duplicates(['date','expiry','target']).real_move > M.drop_duplicates(['date','expiry','target']).implied_straddle).mean():.1f}%")

    json.dump({"n_cells": n_cells, "n_positive": int(len(pos)),
               "pct_positive": round(100*len(pos)/n_cells, 1),
               "min_n": MIN_N, "best": R.head(8).to_dict("records")},
              (OUT / "buyer_cond.json").open("w"), indent=2, default=str)
    print(f"\nwrote {OUT/'buyer_cond.csv'} ({n_cells} cells), buyer_conds/{'buyer_cond.json'}")


if __name__ == "__main__":
    sys.exit(main())
