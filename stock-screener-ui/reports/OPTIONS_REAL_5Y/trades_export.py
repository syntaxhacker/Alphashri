#!/usr/bin/env python3
"""Export the sell-strangle cycles as individual trades, ready to be charted.

The study files (structures.csv) carry only the P&L of each cycle. To draw a trade
on a candlestick chart we need the specifics: the two strikes that were sold, the
premiums received, the settlement level and the payout.

Also pulls the NIFTY daily OHLC (yfinance ^NSEI) once and caches it, so the chart
script never touches the network.

Outputs
-------
reports/OPTIONS_REAL_5Y/out/strangle_trades.csv   one row per cycle
experiments/data/nse_bhavcopy/nifty_daily.parquet open/high/low/close + volume
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from opteng import Panel  # noqa: E402
from run_real import cycles, regime  # noqa: E402

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "out"
DATA = Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui/experiments/data/nse_bhavcopy")
OHLC = DATA / "nifty_daily.parquet"
STRUCT = "sell_strangle_1s"
TARGET = 3


def get_ohlc() -> pd.DataFrame:
    """NIFTY daily OHLC, cached. Only the network call is guarded."""
    if OHLC.exists():
        d = pd.read_parquet(OHLC)
        print(f"ohlc cached: {len(d)} days {d.index.min().date()} -> {d.index.max().date()}")
        return d
    import yfinance as yf
    raw = yf.Ticker("^NSEI").history(start="2020-04-01", end="2025-05-31",
                                     interval="1d", auto_adjust=False)
    if raw is None or not len(raw):
        raise SystemExit("yfinance returned no NIFTY daily data")
    raw = raw.rename(columns={"Open": "open", "High": "high", "Low": "low",
                              "Close": "close", "Volume": "volume"})
    idx = pd.DatetimeIndex(raw.index)
    if idx.tz is not None:
        idx = idx.tz_localize(None)
    d = raw[["open", "high", "low", "close", "volume"]]
    d.index = idx.normalize()
    d = d[~d.index.duplicated()].sort_index()
    d.to_parquet(OHLC)
    print(f"ohlc fetched + cached: {len(d)} days {d.index.min().date()} -> {d.index.max().date()}")
    return d


def main() -> None:
    P = Panel()
    o = get_ohlc()
    # trailing 20-session realised vol, used only as of each entry date (no look-ahead)
    lr = np.log(o["close"] / o["close"].shift(1))
    rv20 = (lr.rolling(20).std() * np.sqrt(252.0)).dropna()
    C = cycles(P)
    C = C[C.target == TARGET]
    rows = []
    for _, r in C.iterrows():
        d, e = r["date"], r["expiry"]
        st = P.structures(d, e)
        legs = st.get(STRUCT)
        if not legs:
            continue
        built = P.build(d, e, legs)
        if built is None:
            continue
        s = P.settle.get(e, np.nan)
        if not np.isfinite(s):
            continue
        pnl = P.settle_pnl(e, built)
        if not np.isfinite(pnl):
            continue
        ce = next(l for l in built if l.opt == "CE")
        pe = next(l for l in built if l.opt == "PE")
        fwd = P.fwd(d, e)
        st_ = P.straddle(d, e)
        iv = P.iv(d, e)
        payoff = max(0.0, s - ce.strike) + max(0.0, pe.strike - s)
        credit = ce.entry + pe.entry
        # ---- the rationale, all as of the entry date (no look-ahead) --------
        rv = (float(rv20.asof(d)) if (len(rv20) and d >= rv20.index[0])
              else float("nan"))
        sig = (fwd * iv * math.sqrt(max(int(r["dte"]), 1) / 365.0)
               if (fwd and iv is not None) else float("nan"))
        have = (iv is not None and np.isfinite(rv) and np.isfinite(sig) and sig > 0)
        reason = (
            f"book {int(round(ce.strike))}C/{int(round(pe.strike))}P with "
            f"{int(r['dte'])}d left: implied {iv*100:.1f}% is "
            f"{'rich' if iv > rv else 'cheap'} vs trailing realised {rv*100:.1f}% "
            f"(VRP {100*(iv-rv):+.1f} vol pts); 1σ move ±{sig:.0f} pts, sold for "
            f"{credit:.0f} pts = {credit/sig:.2f}x σ"
            if have else
            f"book {int(round(ce.strike))}C/{int(round(pe.strike))}P with "
            f"{int(r['dte'])}d left")
        rows.append({
            "entry_date": d, "expiry": e, "dte": int(r["dte"]),
            "regime": regime(d),
            "spot": float(P.spot.get(d, np.nan)), "fwd": fwd, "atm": st_[0] if st_ else np.nan,
            "iv": iv, "k_ce": ce.strike, "k_pe": pe.strike,
            "ce_entry": ce.entry, "pe_entry": pe.entry, "credit": credit,
            "settle": float(s), "payoff": payoff,
            "intrinsic_ce": max(0.0, s - ce.strike),
            "intrinsic_pe": max(0.0, pe.strike - s),
            "pnl_pts": pnl, "win": bool(pnl > 0),
            # the same cycle marked at the settle close (what the equity curve uses)
            "move_pts": abs(s - (fwd if fwd else s)),
            "days_held": int((e - d).days),
            # ---- WHY this trade was taken (all point-in-time) -----------------
            "rv20": rv,
            "vrp_vp": (iv - rv) if (iv is not None and np.isfinite(rv)) else np.nan,
            "sigma_move": sig,
            "credit_over_sigma": (credit / sig) if (sig and np.isfinite(sig)) else np.nan,
            "reason": reason,
        })
    T = pd.DataFrame(rows).sort_values("entry_date").reset_index(drop=True)
    T.to_csv(OUT / "strangle_trades.csv", index=False)
    print(f"wrote {OUT/'strangle_trades.csv'}  {len(T)} trades  "
          f"mean {T.pnl_pts.mean():+.1f} pts  win {100*T.win.mean():.1f}%  "
          f"worst {T.pnl_pts.min():.0f}  best {T.pnl_pts.max():.0f}")
    print(T.groupby("regime").pnl_pts.agg(["count", "mean", "min", "max"]).to_string())

    print(f"ohlc span covers trades: {o.index.min() <= T.entry_date.min()} .. "
          f"{o.index.max() >= T.expiry.max()}")


if __name__ == "__main__":
    sys.exit(main())
