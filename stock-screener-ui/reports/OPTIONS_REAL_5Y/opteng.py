#!/usr/bin/env python3
"""Real-premium NIFTY option engine on NSE bhavcopy (2020-2025).

Everything here prices off REAL recorded premiums and settles at the REAL
published underlying settlement level - no Black-Scholes premium is ever
invented. The only model is a 1-line ATM implied vol used to place strangles at
a sigma distance, and even that is inverted from the real straddle price.

Conventions
-----------
* entry reference price = the option's real last traded CLOSE on the entry day
* entry fill           = ref * (1 -/+ half_spread -/+ slippage)   (sell = worse)
* exit                 = cash settlement at intrinsic against the REAL
                         settlement level of the expiry (bhavcopy SETTLE_PR of
                         the expiring rows = the underlying settlement price)
* P&L is in PREMIUM POINTS per contract; fees are divided by the lot size
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pandas as pd

D = Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui/experiments/data/nse_bhavcopy")
LOT = 75

# NSE index-option charges (premium based), mirroring
# experiments/research/nifty_options/costs.py
BROKERAGE_PCT, MIN_BROKERAGE = 0.0003, 20.0
STT_SELL_PCT = 0.001
EXCHANGE_PCT = 0.0003503
SEBI_PCT = 0.000001
STAMP_BUY_PCT = 0.00003
GST_PCT = 0.18
HALF_SPREAD = 0.0035
SLIPPAGE = 0.0015


def leg_fee(price: float, lot: int, side: str) -> float:
    val = max(price, 0.0) * lot
    brk = min(MIN_BROKERAGE, val * BROKERAGE_PCT)
    exch = val * EXCHANGE_PCT
    sebi = val * SEBI_PCT
    if side == "BUY":
        return brk + val * STAMP_BUY_PCT + exch + sebi + GST_PCT * (brk + exch + sebi)
    return brk + val * STT_SELL_PCT + exch + sebi + GST_PCT * (brk + exch + sebi)


@dataclass
class Leg:
    opt: str          # 'CE' | 'PE'
    strike: float
    sign: int         # +1 long, -1 short
    qty: int = 1
    entry: float = 0.0     # real fill
    fees: float = 0.0      # rupees per lot


class Panel:
    """Indexed real option panel with strike lookup."""

    def __init__(self, lot: int = LOT, half: float = HALF_SPREAD,
                 slip: float = SLIPPAGE):
        O = pd.read_parquet(D / "nifty_opt_eod.parquet")
        O["opt"] = O["opt"].astype(str)
        self.O = O.set_index(["date", "expiry"]).sort_index()
        self.spot = pd.read_parquet(D / "spot.parquet")["spot"]
        self.settle = pd.read_parquet(D / "settle.parquet")["s_settle"]
        self.lot, self.half, self.slip = lot, half, slip
        self._dayc: dict = {}
        self._strc: dict = {}
        rv = D / "iv5.parquet"
        self.iv5 = pd.read_parquet(rv)["iv5"] if rv.exists() else None

    # ---- accessors -------------------------------------------------------
    def day(self, d: pd.Timestamp, e: pd.Timestamp) -> pd.DataFrame:
        """The real quotes for one (date, expiry); columns CE/PE of close/settle.

        Returns an EMPTY frame when that contract was not quoted on that day
        (the expiry may not have been listed yet, or the day is a holiday), so
        callers can skip the entry instead of crashing.
        """
        key = (d, e)
        c = self._dayc.get(key)
        if c is not None:
            return c
        try:
            g = self.O.loc[key]
        except KeyError:
            self._dayc[key] = self.O.iloc[0:0]
            return self._dayc[key]
        if isinstance(g, pd.Series):
            g = g.to_frame().T
        self._dayc[key] = g
        return g

    def straddle(self, d, e) -> tuple[float, float, float] | None:
        """(strike, ce_close, pe_close) of the ATM strike by real parity forward."""
        g = self.day(d, e)
        g = g[(g.close > 0)]
        if not len(g):
            return None
        piv = g.pivot_table(index="strike", columns="opt", values="close",
                            aggfunc="last")
        if not {"CE", "PE"} <= set(piv.columns):
            return None
        piv = piv.dropna()
        if not len(piv):
            return None
        f = self.fwd(d, e, piv)
        if f is None:
            return None
        k = piv.index[int(np.abs(np.asarray(piv.index, dtype=float) - f).argmin())]
        return float(k), float(piv.loc[k, "CE"]), float(piv.loc[k, "PE"])

    def fwd(self, d, e, piv: pd.DataFrame | None = None) -> float | None:
        """Real forward from put-call parity at the strike nearest the future."""
        if piv is None:
            g = self.day(d, e)
            piv = g[g.close > 0].pivot_table(index="strike", columns="opt",
                                             values="close", aggfunc="last")
            if not {"CE", "PE"} <= set(piv.columns):
                return None
        sp = self.spot.get(d, np.nan)
        if not np.isfinite(sp):
            piv2 = piv.dropna()
            return float((piv2.index + piv2["CE"] - piv2["PE"]).median())
        piv2 = piv.dropna()
        k = piv2.index[int(np.abs(np.asarray(piv2.index, dtype=float) - sp).argmin())]
        return float(k + piv2.loc[k, "CE"] - piv2.loc[k, "PE"])

    def iv(self, d, e) -> float | None:
        """ATM implied vol inverted from the REAL straddle price (Black-76, r=0)."""
        s = self.straddle(d, e)
        if s is None:
            return None
        k, ce, pe = s
        f = self.fwd(d, e)
        if not f or f <= 0:
            return None
        t = (e - d).days / 365.0
        if t <= 0:
            return None
        return (ce + pe) / (0.7979 * f * math.sqrt(t))

    def pick(self, d, e, target_strike: float, opt: str) -> float | None:
        """Real close of the quoted strike nearest target_strike."""
        g = self.day(d, e)
        g = g[(g.opt == opt) & (g.close > 0)]
        if not len(g):
            return None
        k = g["strike"].iloc[int((g["strike"] - target_strike).abs().argmin())]
        return float(g.loc[g["strike"] == k, "close"].iloc[-1])

    def nearest_strike(self, d, e, target: float) -> float | None:
        g = self.day(d, e)
        g = g[g.close > 0]
        if not len(g):
            return None
        return float(g["strike"].iloc[int((g["strike"] - target).abs().argmin())])

    # ---- fills -----------------------------------------------------------
    def fill(self, ref: float, sign: int) -> float:
        """Sell (sign=-1) receives bid; buy (sign=+1) pays ask; both lose impact."""
        imp = self.half + self.slip
        return max(0.05, ref * (1 - imp)) if sign < 0 else ref * (1 + imp)

    def build(self, d, e, legs: list[tuple[str, float, int]]) -> list[Leg] | None:
        """Turn (opt, strike, sign) into filled legs, real prices only."""
        out = []
        for opt, k, sign in legs:
            ref = self.pick(d, e, k, opt)
            if ref is None or ref <= 0:
                return None
            fill = self.fill(ref, sign)
            side = "SELL" if sign < 0 else "BUY"
            out.append(Leg(opt, k, sign, entry=fill,
                           fees=leg_fee(fill, self.lot, side)))
        return out

    def settle_pnl(self, e: pd.Timestamp, legs: list[Leg]) -> float:
        """Premium points per contract, held to expiry, after entry fees."""
        s = self.settle.get(e, np.nan)
        if not np.isfinite(s):
            return np.nan
        pts = 0.0
        for l in legs:
            intrin = max(0.0, s - l.strike) if l.opt == "CE" else max(0.0, l.strike - s)
            # long:  payoff - premium paid      (sign +1)
            # short: premium received - payoff (sign -1)
            pts += l.sign * l.qty * (intrin - l.entry)
            pts -= l.fees * l.qty / self.lot             # fees -> points
        return float(pts)

    # ---- structure library ----------------------------------------------
    def structures(self, d, e) -> dict[str, list[tuple[str, float, int]] | None]:
        """Named structures at one (date, expiry), sized by the real ATM vol."""
        key = (d, e)
        if key in self._strc:
            return self._strc[key]
        s = self.straddle(d, e)
        if s is None:
            self._strc[key] = {}
            return {}
        k, _, _ = s
        f = self.fwd(d, e)
        iv = self.iv(d, e)
        t = max((e - d).days / 365.0, 1e-6)
        sd = (f or k) * (iv or 0.0) * math.sqrt(t)      # 1-sigma expected move
        step = max(50.0, round(sd / 50.0) * 50.0)

        def p(mult):                                     # OTM strike
            return k + mult * step

        out: dict[str, list | None] = {}
        out["sell_straddle"] = [("CE", k, -1), ("PE", k, -1)]
        out["sell_strangle_1s"] = [("CE", p(1), -1), ("PE", p(-1), -1)]
        out["sell_strangle_2s"] = [("CE", p(2), -1), ("PE", p(-2), -1)]
        out["sell_condor_1_2"] = [("CE", p(1), -1), ("CE", p(2), +1),
                                  ("PE", p(-1), -1), ("PE", p(-2), +1)]
        out["sell_put_spread"] = [("PE", k - step, -1), ("PE", k - 2 * step, +1)]
        out["sell_call_spread"] = [("CE", k + step, -1), ("CE", k + 2 * step, +1)]
        out["buy_straddle"] = [("CE", k, +1), ("PE", k, +1)]
        out["buy_strangle_1s"] = [("CE", p(1), +1), ("PE", p(-1), +1)]
        out["buy_call_atm"] = [("CE", k, +1)]
        out["buy_put_atm"] = [("PE", k, +1)]
        self._strc[key] = out
        return out
