#!/usr/bin/env python3
"""Quality-check the bhavcopy NIFTY option panel before any use."""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd

D = Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui/experiments/data/nse_bhavcopy")
pd.set_option("display.width", 200)


def main() -> None:
    O = pd.read_parquet(D / "nifty_opt_eod.parquet")
    F = pd.read_parquet(D / "nifty_fut_eod.parquet")
    O["opt"] = O["opt"].astype(str)

    print(f"rows            {len(O):,}")
    print(f"days            {O.date.nunique()}  {O.date.min().date()} -> {O.date.max().date()}")
    print(f"expiries        {O.expiry.nunique()}")
    print(f"strikes         {int(O.strike.min())} .. {int(O.strike.max())}")

    # trades vs marks
    traded = (O.volume > 0) & (O.close > 0)
    print(f"\ntraded rows     {traded.sum():,}  ({100*traded.mean():.1f}%)")
    bad_hl = traded & ((O.high < O.low) | (O.high <= 0))
    print(f"traded w/ bad hi<lo   {bad_hl.sum():,}")
    zero_close = O.close <= 0
    print(f"zero/NaN close  {zero_close.sum():,}  ({100*zero_close.mean():.1f}%)")
    print(f"NaN settle      {O.settle.isna().sum():,}")

    # expiry weekday -> confirms the real weekly calendar
    e = O.drop_duplicates("expiry")[["expiry"]].copy()
    e["dow"] = e["expiry"].dt.day_name()
    print("\nexpiry weekday counts:")
    print(e["dow"].value_counts().to_string())

    # expiries per year, and weeklies vs monthlies (monthly = last expiry of month)
    O["ym"] = O["expiry"].dt.to_period("M")
    per_year = O.groupby(O.date.dt.year)["expiry"].nunique()
    print("\ndistinct expiries by year (of the day's file):")
    print(per_year.to_string())

    # how far before expiry does each expiry have quotes? (DTE coverage)
    first_last = O.groupby("expiry")["date"].agg(["min", "max"])
    first_last["dte_first"] = (first_last.index.to_series()
                               - first_last["min"]).dt.days
    first_last["dte_last"] = (first_last.index.to_series()
                              - first_last["max"]).dt.days
    print(f"\nDTE at first quote  median {first_last.dte_first.median():.0f} "
          f"p90 {first_last.dte_first.quantile(.9):.0f} max {first_last.dte_first.max()}")
    print(f"DTE at last  quote  median {first_last.dte_last.median():.0f} "
          f"min {first_last.dte_last.min()}  (0 = quoted on expiry day)")

    # liquidity by moneyness on a sample of days
    spot = F.groupby("date")["settle"].last()
    print(f"\nfutures settle  {len(spot)} days, "
          f"{spot.index.min().date()} -> {spot.index.max().date()}")
    print(spot.describe()[["min", "50%", "max"]].to_string())

    # ATM strike presence: for each (date, expiry) with DTE 0..7, is there a
    # strike within 0.5% of the futures settle?
    m = O.merge(spot.rename("spot"), left_on="date", right_index=True, how="left")
    m = m[(m.spot > 0)]
    m["dte"] = (m["expiry"] - m["date"]).dt.days
    m["mny"] = (m["strike"] - m["spot"]).abs() / m["spot"]
    near = m[m.mny <= 0.005]
    g = near.groupby(["date", "expiry"]).size()
    print(f"\n(date,expiry) pairs with a <=0.5%-moneyness quote: {len(g):,}")

    # volume concentration: share of rows carrying most of the traded volume
    v = O.loc[traded, "volume"].sort_values(ascending=False)
    if len(v):
        print(f"\nvolume: p50 {v.median():,.0f}  p90 {v.quantile(.9):,.0f}  max {v.max():,.0f}")

    print("\nsample: nearest expiry, 2024-09-02")
    s = O[(O.date == "2024-09-02") & (O.expiry == "2024-09-05")]
    s = s[(s.strike >= 24800) & (s.strike <= 26000)].sort_values(["strike", "opt"])
    print(s[["strike", "opt", "open", "high", "low", "close", "settle",
             "volume", "oi"]].head(12).to_string(index=False))


if __name__ == "__main__":
    sys.exit(main())
