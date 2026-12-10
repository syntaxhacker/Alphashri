"""
Rupee maths for concrete MTF + hedge structures on a ~₹1,00,000 account.

Arithmetic only: live prices (TradingView NSE scan), the real Zerodha MTF margin
file (data_zerodha_mtf_approved.json) and the real NSE F&O market-lot file
(data_nse_fo_lots_2026-11.csv). No orders, no broker calls.

Output: reports/MTF_HEDGE/data_structure_math.csv
"""
from __future__ import annotations

import json
import os

import numpy as np
import pandas as pd
from scipy.stats import norm

HERE = os.path.dirname(os.path.abspath(__file__))
CAP = 100_000.0
RATE = 0.0004
R, Q = 0.065, 0.012
NIFTY = 23053.1
NIFTY_LOT = 65

pd.set_option("display.width", 250)
pd.set_option("display.max_columns", 50)


def bs(S, K, T, sig, kind):
    sq = sig * np.sqrt(T)
    d1 = (np.log(S / K) + (R - Q + 0.5 * sig ** 2) * T) / sq
    d2 = d1 - sq
    if kind == "PE":
        return K * np.exp(-R * T) * norm.cdf(-d2) - S * np.exp(-Q * T) * norm.cdf(-d1)
    return S * np.exp(-Q * T) * norm.cdf(d1) - K * np.exp(-R * T) * norm.cdf(d2)


def build(name, S, lev, lot, hedge="put", put_otm=0.05, call_otm=None,
          iv=0.30, iv_call=0.28, days=30, shares=None, stop_pct=None,
          capital=CAP, note=""):
    T = days / 365.0
    if shares is None:
        shares = lot
    N = shares * S
    own = N / lev
    funded = N - own
    interest = funded * RATE * days

    put_cost = call_credit = 0.0
    Kp = Kc = None
    hedge_units = lot
    if hedge in ("put", "collar"):
        Kp = S * (1 - put_otm)
        put_cost = bs(S, Kp, T, iv, "PE") * hedge_units
    if hedge == "collar":
        Kc = S * (1 + call_otm)
        call_credit = bs(S, Kc, T, iv_call, "CE") * hedge_units

    friction = (40 + N * 0.00015 + N * 0.001 + 2 * 17.70 + 15.93
                + (2 * 20 + 0.00125 * put_cost + 0.00035 * put_cost if hedge != "none" else 0))
    carry = interest + put_cost - call_credit + friction

    hedge_notional = hedge_units * S if hedge != "none" else 0.0
    # Zerodha: square-off when the position's loss > 20% of the funded amount
    trigger = -0.20 * funded / N if funded > 0 else 0.0
    trig_loss = trigger * N
    payoff_trig = 0.0
    if Kp:
        payoff_trig += max(0.0, Kp - S * (1 + trigger)) * hedge_units
    if Kc:
        payoff_trig -= max(0.0, S * (1 + trigger) - Kc) * hedge_units
    pnl_trigger = trig_loss + payoff_trig - carry

    if hedge == "none":
        floor_move = stop_pct if stop_pct is not None else trigger
        worst = floor_move * N - carry
    else:
        worst = -put_otm * N - carry
        if stop_pct is not None:
            worst = max(worst, stop_pct * N - carry)

    return dict(
        structure=name, symbol=note, price=round(S, 2), shares=int(shares),
        notional=round(N), leverage=round(N / capital, 2),
        own_capital=round(own), funded=round(funded),
        interest_30d=round(interest),
        put_strike=(round(Kp, 1) if Kp else None),
        put_cost=round(put_cost),
        call_strike=(round(Kc, 1) if Kc else None),
        call_credit=round(call_credit),
        hedge_notional=round(hedge_notional),
        hedge_ratio=round(hedge_notional / N, 2) if N else None,
        total_carry=round(carry),
        carry_pct_cap=round(carry / capital * 100, 2),
        carry_annualised_pct_cap=round(carry / capital * 100 * 365 / days, 0),
        breakeven_move_pct=round(carry / N * 100, 2),
        rms_trigger_move_pct=round(trigger * 100, 2),
        pnl_at_trigger_pct_cap=round(pnl_trigger / capital * 100, 1),
        max_loss_pct_cap=round(worst / capital * 100, 1),
        max_loss_rupees=round(worst),
    )


def main() -> None:
    uni = pd.read_csv(os.path.join(HERE, "data_universe_nse.csv"))
    px = dict(zip(uni["symbol"], uni["close"]))
    mtf = pd.DataFrame(json.load(open(os.path.join(HERE,
                                                   "data_zerodha_mtf_approved.json"))))
    mtf = mtf.rename(columns={"tradingsymbol": "symbol"})
    mtf["symbol"] = mtf["symbol"].str.replace("&", "_", regex=False)
    lev = dict(zip(mtf["symbol"], mtf["leverage"]))

    lots = pd.read_csv(os.path.join(HERE, "data_nse_fo_lots_2026-11.csv"))
    lots.columns = [c.strip() for c in lots.columns]
    lots = lots.rename(columns={"SYMBOL": "symbol", "NOV-26": "lot"})
    lots["symbol"] = lots["symbol"].str.strip().str.replace("&", "_", regex=False)
    lots["lot"] = pd.to_numeric(lots["lot"], errors="coerce")
    lot = dict(zip(lots["symbol"], lots["lot"]))

    H, I = px["HDFCBANK"], px["INFY"]
    rows = [
        build("A  HDFCBANK 1 lot, max MTF (4.42x) + 5% put", H, lev["HDFCBANK"],
              lot["HDFCBANK"], note="HDFCBANK"),
        build("A' HDFCBANK 642 sh (fits ₹1L), 4.42x + 5% put", H,
              lev["HDFCBANK"], lot["HDFCBANK"], shares=642, note="HDFCBANK"),
        build("B  HDFCBANK 1 lot, max MTF + 5%/5% collar", H, lev["HDFCBANK"],
              lot["HDFCBANK"], hedge="collar", call_otm=0.05, note="HDFCBANK"),
        build("C  HDFCBANK 2x, no option, -10% hard stop", H, 2.0,
              lot["HDFCBANK"], hedge="none", shares=288, stop_pct=-0.10,
              note="HDFCBANK"),
        build("D  HDFCBANK 2x + 1 lot put (2.26x over-hedged)", H, 2.0,
              lot["HDFCBANK"], shares=288, note="HDFCBANK"),
        build("E  INFY 1 lot, max MTF (3.94x, needs ₹1.20L)", I, lev["INFY"],
              lot["INFY"], note="INFY"),
    ]
    # index variant: NIFTYBEES at 5x MTF + one NIFTY put, built explicitly
    nb = 262.89
    nb_sh = int(5 * CAP / nb)
    N = nb_sh * nb
    funded = N * 0.8
    interest = funded * RATE * 30
    strike = round(NIFTY * 0.95 / 50) * 50
    prem = bs(NIFTY, strike, 30 / 365, 0.13, "PE") * NIFTY_LOT
    hedge_notional = NIFTY_LOT * NIFTY
    friction = 40 + N * 0.00015 + N * 0.001 + 2 * 17.70 + 15.93 + 40
    carry = interest + prem + friction
    trigger = -0.20 * funded / N
    eq_loss = trigger * N
    payoff = max(0.0, strike - NIFTY * (1 + trigger)) * NIFTY_LOT
    rows.append(dict(
        structure="F  NIFTYBEES 5x MTF + 1 NIFTY 5% put (3x OVER-hedged)",
        symbol="NIFTYBEES", price=round(nb, 2), shares=nb_sh,
        notional=round(N), leverage=round(N / CAP, 2),
        own_capital=round(N / 5), funded=round(funded),
        interest_30d=round(interest), put_strike=strike, put_cost=round(prem),
        call_strike=None, call_credit=0, hedge_notional=round(hedge_notional),
        hedge_ratio=round(hedge_notional / N, 2), total_carry=round(carry),
        carry_pct_cap=round(carry / CAP * 100, 2),
        carry_annualised_pct_cap=round(carry / CAP * 100 * 12, 0),
        breakeven_move_pct=round(carry / N * 100, 2),
        rms_trigger_move_pct=round(trigger * 100, 2),
        pnl_at_trigger_pct_cap=round((eq_loss + payoff - carry) / CAP * 100, 1),
        # worst path = index parks just under the 5% strike (put worthless),
        # position still healthy -> you eat the strike distance + carry
        max_loss_pct_cap=round((-0.05 * N - carry) / CAP * 100, 1),
        max_loss_rupees=round(-0.05 * N - carry)))
    df = pd.DataFrame(rows)
    df.to_csv(os.path.join(HERE, "data_structure_math.csv"), index=False)
    print(df.T.to_string())


if __name__ == "__main__":
    main()
