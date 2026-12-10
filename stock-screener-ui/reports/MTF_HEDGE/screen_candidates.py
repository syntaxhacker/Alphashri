"""
Candidate screen + per-lot economics for a ~₹1L MTF account (READ-ONLY).

The binding constraint on a ₹1L account is not the screen — it is the F&O lot
size. One option lot is the smallest hedge you can buy, and one lot of a liquid
large cap is ₹4.5-9 lakh of notional. So "size the hedge to the position" and
"keep leverage sane" cannot both be true. This script quantifies that.

Inputs
    reports/MTF_HEDGE/data_universe_nse.csv            (TradingView live NSE)
    reports/MTF_HEDGE/data_zerodha_mtf_approved.json   (margin % / leverage)
    reports/MTF_HEDGE/data_nse_fo_lots_2026-11.csv     (NSE F&O market lots)

Output
    reports/MTF_HEDGE/data_candidates.csv
"""
from __future__ import annotations

import json
import os

import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
CAPITAL = 100_000.0
PUT_OTM = 0.05
PUT_IV = 0.30          # large-cap single-stock 1M 5% OTM put, IV ~30%
R_FREE, Q, T = 0.065, 0.012, 30 / 365


def bs_put(S, K, T, sigma, r, q):
    from scipy.stats import norm
    sq = sigma * np.sqrt(T)
    d1 = (np.log(S / K) + (r - q + 0.5 * sigma ** 2) * T) / sq
    d2 = d1 - sq
    return K * np.exp(-r * T) * norm.cdf(-d2) - S * np.exp(-q * T) * norm.cdf(-d1)


def main() -> None:
    uni = pd.read_csv(os.path.join(HERE, "data_universe_nse.csv"))
    uni = uni.drop(columns=[c for c in ("category", "margin", "leverage", "isin")
                            if c in uni.columns])
    mtf = pd.DataFrame(json.load(open(os.path.join(HERE,
                                                   "data_zerodha_mtf_approved.json"))))
    mtf = mtf.rename(columns={"tradingsymbol": "symbol"})
    mtf["symbol"] = mtf["symbol"].str.replace("&", "_", regex=False)

    lots = pd.read_csv(os.path.join(HERE, "data_nse_fo_lots_2026-11.csv"))
    lots.columns = [c.strip() for c in lots.columns]
    lots = lots.rename(columns={"UNDERLYING": "name", "SYMBOL": "symbol",
                                "NOV-26": "lot"})
    lots["symbol"] = lots["symbol"].str.strip().str.replace("&", "_", regex=False)
    lots["lot"] = pd.to_numeric(lots["lot"], errors="coerce")
    lots = lots.dropna(subset=["lot"])[["symbol", "lot"]]

    d = (uni.merge(mtf[["symbol", "category", "margin", "leverage"]],
                   on="symbol", how="inner")
            .merge(lots, on="symbol", how="inner"))
    d = d[(d["leverage"] > 1) & (d["close"] > 0) & (d["lot"] > 0)]

    d["lot_notional"] = d["lot"] * d["close"]
    d["margin_for_one_lot"] = d["lot_notional"] / d["leverage"]
    d["max_notional_1L"] = d["leverage"] * CAPITAL
    d["lots_affordable"] = (d["max_notional_1L"] / d["lot_notional"]).round(2)
    d["put_prem_unit"] = bs_put(d["close"], d["close"] * (1 - PUT_OTM), T,
                                PUT_IV, R_FREE, Q)
    d["put_cost_per_lot"] = d["put_prem_unit"] * d["lot"]
    d["put_cost_pct_capital"] = d["put_cost_per_lot"] / CAPITAL * 100
    # notch: smallest leverage at which you can hold exactly 1 lot
    d["lev_for_1lot"] = d["lot_notional"] / CAPITAL
    d["over_hedge_x"] = d["lot_notional"] / d["max_notional_1L"]

    # ---- quality + tradeability gates (deliberately simple and explicit)
    # FCF is NOT used: free_cash_flow_ttm coverage on the India market is 3.7%
    # (measured, and consistent with the note in AGENTS.md ~3.5%). A FCF gate
    # empties the list. NaN ROE / D/E are treated as "unknown -> allowed" and
    # flagged, rather than silently excluding banks and ITC-type names.
    d["above_sma200"] = d["close"] > d["SMA200"]
    d = d[d["market_cap_basic"] >= 2e11]                      # >= ₹20,000 cr
    d = d[d["turnover_cr"] >= 100]                            # >= ₹100 cr/day
    d = d[d["price_earnings_ttm"].between(5, 30)]
    d = d[d["return_on_equity"].isna() | (d["return_on_equity"] > 12)]
    d = d[d["debt_to_equity"].isna() | (d["debt_to_equity"] < 1.5)]
    d = d[d["close"] > 0.80 * d["SMA200"]]                    # not in freefall
    d["quality_unknown"] = d["return_on_equity"].isna() | d["debt_to_equity"].isna()
    d["hedge_ratio_at_max"] = d["lot_notional"] / d["max_notional_1L"]
    d["put_cost_pct_capital_2x"] = (
        d["put_cost_per_lot"] / (2 * CAPITAL) * 100)

    d = d.sort_values("hedge_ratio_at_max")
    d.to_csv(os.path.join(HERE, "data_candidates.csv"), index=False)

    cols = ["symbol", "close", "lot", "leverage", "lot_notional",
            "margin_for_one_lot", "lots_affordable", "over_hedge_x",
            "put_cost_per_lot", "put_cost_pct_capital", "price_earnings_ttm",
            "return_on_equity", "turnover_cr", "above_sma200", "Perf.Y"]
    pd.set_option("display.width", 250)
    print(f"candidates: {len(d)}")
    print(d[cols].to_string(index=False,
                            formatters={"lot_notional": "{:,.0f}".format,
                                        "margin_for_one_lot": "{:,.0f}".format,
                                        "put_cost_per_lot": "{:,.0f}".format,
                                        "put_cost_pct_capital": "{:.2f}".format,
                                        "over_hedge_x": "{:.2f}".format,
                                        "price_earnings_ttm": "{:.1f}".format,
                                        "return_on_equity": "{:.1f}".format,
                                        "turnover_cr": "{:.0f}".format}))
    print("\nwhole F&O + MTF universe: lot notional distribution")
    allf = (uni.merge(mtf[["symbol", "leverage"]], on="symbol")
               .merge(lots, on="symbol"))
    allf["lot_notional"] = allf["lot"] * allf["close"]
    print(allf["lot_notional"].describe().round(0).to_string())
    print("share of F&O names whose 1 lot needs <= 4.5x on ₹1L: "
          f"{(allf.lot_notional <= 4.5 * CAPITAL).mean():.1%}")


if __name__ == "__main__":
    main()
