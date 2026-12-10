#!/usr/bin/env python3
"""Does premium SELLING survive on real expired-contract prices? (bhavcopy 2020-25)

For every real NIFTY expiry, enter a structure at a fixed days-to-expiry and hold
it to cash settlement at the REAL published settlement level. P&L is premium
points per contract, after real NSE fees and a conservative half-spread+slippage.

Also measures the raw volatility risk premium: the REAL straddle price you pay
(or collect) versus the REAL move the index delivered, in the same points.

Outputs reports/OPTIONS_REAL_5Y/out/*.csv and a printed regime table.
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from opteng import Panel  # noqa: E402

OUT = Path(__file__).resolve().parent / "out"
DTES = [5, 3, 1]

REGIMES = [("2020-2021", "2020-04-13", "2021-12-31"),
           ("2022-2023", "2022-01-01", "2023-12-31"),
           ("2024-2025", "2024-01-01", "2025-04-30")]


def regime(d) -> str:
    for name, a, b in REGIMES:
        if pd.Timestamp(a) <= d <= pd.Timestamp(b):
            return name
    return "?"


def cycles(P: Panel) -> pd.DataFrame:
    """One row per (expiry, entry day chosen for each DTE target)."""
    exp = sorted(P.settle.index)
    dates = sorted(P.O.index.get_level_values("date").unique())
    dts = pd.Series(dates)
    rows = []
    for e in exp:
        prior = dts[(dts < e) & (dts >= e - pd.Timedelta(days=12))]
        if not len(prior):
            continue
        dte = (e - prior).dt.days
        for target in DTES:
            ok = prior[dte > 0]
            if not len(ok):
                continue
            dday = ok.iloc[int((ok - (e - pd.Timedelta(days=target))).abs().argmin())]
            rows.append({"expiry": e, "date": dday,
                         "dte": int((e - dday).days), "target": target})
    return pd.DataFrame(rows).drop_duplicates(["expiry", "target"])


def main() -> None:
    P = Panel()
    C = cycles(P)
    C["regime"] = C["date"].map(regime)
    print(f"cycles: {len(C)} entries over {C.expiry.nunique()} expiries "
          f"{C.date.min().date()} -> {C.date.max().date()}")
    print(C.groupby("target")["dte"].describe()[["count", "mean", "min", "max"]].to_string())

    tr, vrp = [], []
    for _, r in C.iterrows():
        d, e = r["date"], r["expiry"]
        st = P.structures(d, e)
        if not st:
            continue
        f = P.fwd(d, e)
        s = P.settle.get(e, np.nan)
        strd = P.straddle(d, e)
        if strd and np.isfinite(s) and f:
            k, ce, pe = strd
            real_move = abs(s - f)
            vrp.append({"date": d, "expiry": e, "dte": int(r["dte"]),
                        "regime": r["regime"], "fwd": f, "settle": s,
                        "straddle_pts": ce + pe, "real_move_pts": real_move,
                        "sold_minus_realised": (ce + pe) - real_move,
                        "iv": P.iv(d, e),
                        "realised_sigma": real_move / (f * np.sqrt(max((e - d).days, 1) / 365.0)),
                        "win": (ce + pe) > real_move})
        for name, legs in st.items():
            if legs is None:
                continue
            bl = P.build(d, e, legs)
            if bl is None:
                continue
            pnl = P.settle_pnl(e, bl)
            if not np.isfinite(pnl):
                continue
            tr.append({"date": d, "expiry": e, "dte": int(r["dte"]),
                       "target": r["target"], "regime": r["regime"],
                       "structure": name, "pnl_pts": pnl})
    T = pd.DataFrame(tr)
    V = pd.DataFrame(vrp)
    OUT.mkdir(parents=True, exist_ok=True)
    T.to_csv(OUT / "structures.csv", index=False)
    V.to_csv(OUT / "vrp.csv", index=False)

    # ---------------- VRP summary ----------------------------------------
    print("\n=== REAL volatility risk premium (straddle sold at close, held to "
          "settlement) ===")
    print(f"cycles with a real straddle + settlement: {len(V)}")
    for name, g in V.groupby("regime"):
        print(f"  {name}: n={len(g):3d}  mean sold {g.straddle_pts.mean():6.1f} pts  "
              f"mean realised |move| {g.real_move_pts.mean():6.1f}  "
              f"edge {g.sold_minus_realised.mean():+6.1f} pts/cycle  "
              f"win {100*g.win.mean():4.1f}%")
    print(f"  ALL   : n={len(V):3d}  mean sold {V.straddle_pts.mean():6.1f} pts  "
          f"mean realised |move| {V.real_move_pts.mean():6.1f}  "
          f"edge {V.sold_minus_realised.mean():+6.1f} pts/cycle  "
          f"win {100*V.win.mean():4.1f}%")
    print(f"  mean real ATM IV {V.iv.mean()*100:.2f}%   mean realised sigma "
          f"{V.realised_sigma.mean()*100:.2f}%   "
          f"VRP {(V.iv - V.realised_sigma).mean()*100:+.2f} vol pts")

    # ---------------- structure table ------------------------------------
    print("\n=== structure P&L, premium points per contract, net of fees ===")
    hdr = f"{'structure':22s} {'dte':>3s} " + " ".join(f"{r[0]:>26s}" for r in REGIMES) \
          + f" {'ALL mean':>9s} {'win':>5s} {'worst':>8s}"
    print(hdr)
    for name in sorted(T.structure.unique()):
        for tgt in DTES:
            sub = T[(T.structure == name) & (T.target == tgt)]
            if not len(sub):
                continue
            cells = []
            for rn, _, _ in REGIMES:
                g = sub[sub.regime == rn]
                cells.append(f"{g.pnl_pts.mean():+8.1f} (n={len(g):2d})"
                             if len(g) else f"{'--':>13s}" + "    ")
            print(f"{name:22s} {tgt:3d} " + " ".join(f"{c:>26s}" for c in cells)
                  + f" {sub.pnl_pts.mean():+9.1f} {100*(sub.pnl_pts>0).mean():5.1f}"
                  + f" {sub.pnl_pts.min():8.1f}")

    print(f"\nwrote {OUT/'structures.csv'} ({len(T)} rows), {OUT/'vrp.csv'} ({len(V)} rows)")


if __name__ == "__main__":
    sys.exit(main())
