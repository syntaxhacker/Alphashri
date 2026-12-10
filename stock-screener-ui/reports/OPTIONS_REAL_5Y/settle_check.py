#!/usr/bin/env python3
"""Validate the settlement convention and build a real forward/spot series.

Put-call parity on the SAME strike and day is exact for European NIFTY options:
    C - P = (F - K) * df          so   F = K + C - P   (df ~ 1 intraday)
On expiry day the settlement level is therefore recoverable exactly from the
expiring contracts' published settlement prices:
    S_settle = K + CE_settle - PE_settle
That gives a settlement price we can trust without any pricing model.

Writes experiments/data/nse_bhavcopy/spot.parquet   (date, spot, n_expiries)
       experiments/data/nse_bhavcopy/settle.parquet (expiry, s_settle)
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd

D = Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui/experiments/data/nse_bhavcopy")


def parity(df: pd.DataFrame, ccol: str, pcol: str) -> pd.DataFrame:
    """Per (date, expiry, strike): forward = K + CE - PE using the given columns."""
    ce = df[df.opt == "CE"][["date", "expiry", "strike", ccol]].rename(
        columns={ccol: "c"})
    pe = df[df.opt == "PE"][["date", "expiry", "strike", pcol]].rename(
        columns={pcol: "p"})
    j = ce.merge(pe, on=["date", "expiry", "strike"])
    j = j[(j.c > 0) & (j.p > 0)]
    j["fwd"] = j.strike + j.c - j.p
    return j[j.fwd > 0]


def main() -> None:
    O = pd.read_parquet(D / "nifty_opt_eod.parquet")
    O["opt"] = O["opt"].astype(str)
    F = pd.read_parquet(D / "nifty_fut_eod.parquet")
    fut = F.groupby("date")["settle"].max().rename("fut_settle")

    # ---------------- forward per (date, expiry) from parity ----------------
    j = parity(O, "close", "close")
    print(f"parity pairs (both CE and PE traded): {len(j):,}")
    m = j.merge(fut, left_on="date", right_index=True, how="left")
    m = m[m.fut_settle > 0]
    m["dk"] = (m.strike - m.fut_settle).abs()
    idx = m.groupby(["date", "expiry"])["dk"].idxmin()
    near = m.loc[idx, ["date", "expiry", "strike", "fwd", "fut_settle"]].copy()
    near["dte"] = (near.expiry - near.date).dt.days
    err = (near["fwd"] - near["fut_settle"])
    print(f"parity forward vs futures settle: n={len(near):,}  "
          f"median {err.median():+.2f}  p10 {err.quantile(.1):+.1f} "
          f"p90 {err.quantile(.9):+.1f}")

    # daily spot = the forward of the nearest expiry
    nearest = near.sort_values("dte").groupby("date").first()
    spot = nearest["fwd"].rename("spot")
    print(f"daily spot: {len(spot)} days  {spot.index.min().date()} -> "
          f"{spot.index.max().date()}  {spot.min():.0f}..{spot.max():.0f}")

    # ---------------- settlement level per expiry ---------------------------
    # NSE quirk: on expiry day the bhavcopy SETTLE_PR of the EXPIRING index
    # options is the UNDERLYING settlement level (identical on every strike),
    # while CLOSE is that option's last traded premium. So the settlement level
    # is read straight off the expiring rows - authoritative, no model needed.
    exp = O[O.date == O.expiry]
    print(f"\nexpiring rows quoted on their expiry day: {len(exp):,} "
          f"({exp.expiry.nunique()} expiries)")
    g = exp.groupby("expiry")["settle"]
    spread = (g.max() - g.min())
    print(f"within-expiry spread of that settle column: median "
          f"{spread.median():.2f}  p90 {spread.quantile(.9):.2f}  "
          f"(0 = a clean single underlying level)")
    s_settle = g.median().rename("s_settle")
    print(f"settlement level recovered for {len(s_settle)} expiries  "
          f"e.g. {s_settle.head(3).round(1).to_dict()}")

    # direct intrinsic test on expiring calls & puts using CLOSE
    for ot, intr in (("CE", lambda s, k: (s - k).clip(lower=0)),
                     ("PE", lambda s, k: (k - s).clip(lower=0))):
        e = exp[(exp.opt == ot) & (exp.volume > 0)].copy()
        e["S"] = e["expiry"].map(s_settle)
        e["intrin"] = intr(e["S"], e["strike"])
        e["err"] = (e["close"] - e["intrin"]).abs()
        itm = e[e["intrin"] > 5]
        otm = e[e["intrin"] <= 0.5]
        print(f"  {ot} last-close vs intrinsic: ITM n={len(itm):,} "
              f"median|err| {itm['err'].median():.2f} p90 "
              f"{itm['err'].quantile(.9):.2f}   OTM n={len(otm):,} "
              f"median close {otm['close'].median():.2f}")

    pd.DataFrame({"spot": spot}).to_parquet(D / "spot.parquet")
    s_settle.to_frame().to_parquet(D / "settle.parquet")
    print(f"\nwrote {D/'spot.parquet'} and {D/'settle.parquet'}")


if __name__ == "__main__":
    sys.exit(main())
