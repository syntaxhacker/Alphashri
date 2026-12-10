"""
Empirical hedge statistics for the MTF report (READ-ONLY).

1. How often does a rolled 1-month NIFTY put finish in the money, and what does
   it pay? Measured on the real IV surface (bhavcopy implied vols), 60 monthly
   cycles 2020-04..2025-04 and the calm sub-sample.
2. How often does a single large cap move enough for a 3/5/8/10/15% OTM put to
   pay, and how often does it clear the break-even move implied by structure A?
   Measured on the 65-name 2025 panel.
"""
from __future__ import annotations

import os
import sys

import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import backtest_mtf_hedge as bt  # noqa: E402

OUT = os.path.join(HERE, "data_hedge_statistics.csv")


def nifty_put_cycles() -> pd.DataFrame:
    surf = bt.get_surface()
    spot = pd.read_parquet(os.path.join(bt.BHAV, "nifty_daily.parquet"))
    spot.index = pd.to_datetime(spot.index)
    spot = spot.sort_index()["close"]

    dates = spot.index
    entries = pd.DatetimeIndex(
        pd.Series(dates, index=dates).groupby([dates.year, dates.month])
        .first().sort_values().values)

    rows = []
    for t in entries:
        ch = surf[surf["date"] == t]
        if ch.empty:
            continue
        cands = [pd.Timestamp(e) for e in ch["expiry"].unique()
                 if 20 <= (pd.Timestamp(e) - t).days <= 45]
        if not cands:
            continue
        exp = min(cands)
        S0 = float(spot.loc[t])
        win = dates[(dates > t) & (dates <= exp)]
        if len(win) == 0:
            continue
        S1 = float(spot.loc[win[-1]])
        T = (exp - t).days / 365.0
        rec = {"date": t, "ret": S1 / S0 - 1}
        for otm in (0.03, 0.05, 0.08, 0.10):
            K = round(S0 * (1 - otm) / 50) * 50
            iv = bt.iv_for_strike(t, exp, K, "PE")
            if iv is None:
                rec[f"prem_{int(otm*100)}"] = np.nan
                rec[f"pay_{int(otm*100)}"] = np.nan
                continue
            rec[f"prem_{int(otm*100)}"] = bt.bs_price(S0, K, T, iv, bt.R_FREE,
                                                     bt.DIV_YIELD, "PE") / S0
            rec[f"pay_{int(otm*100)}"] = max(0.0, K - S1) / S0
        rows.append(rec)
    return pd.DataFrame(rows)


def main() -> None:
    cyc = nifty_put_cycles()
    out = []
    for label, sub in (("2020-04..2025-04", cyc),
                       ("2023-01..2025-04", cyc[cyc.date >= "2023-01-01"])):
        for otm in (3, 5, 8, 10):
            prem = sub[f"prem_{otm}"].dropna()
            pay = sub[f"pay_{otm}"].dropna()
            out.append(dict(sample=label, otm_pct=otm, n_cycles=len(prem),
                            prem_pct_notional=round(prem.mean() * 100, 2),
                            pay_pct_notional=round(pay.mean() * 100, 2),
                            net_pct_notional=round((pay - prem).mean() * 100, 2),
                            hit_rate=round(float((pay > 0).mean()) * 100, 1),
                            worst_cycle=round(float((pay - prem).min()) * 100, 2),
                            best_cycle=round(float((pay - prem).max()) * 100, 2)))
    stats = pd.DataFrame(out)
    print("=== rolled 1-month NIFTY put (premium & payoff as % of NOTIONAL) ===")
    print(stats.to_string(index=False))

    # ---- single-stock behaviour, 65-name 2025 panel
    daily = bt.load_stock_daily()
    rows = []
    for sym, s in daily.items():
        entries = pd.DatetimeIndex(
            pd.Series(s.index, index=s.index).groupby([s.index.year, s.index.month])
            .first().sort_values().values)
        for i, t in enumerate(entries[:-1]):
            if t not in s.index:
                continue
            w = s[(s.index >= t) & (s.index <= entries[i + 1])]
            if len(w) < 5:
                continue
            S0 = float(w.iloc[0])
            rows.append(dict(sym=sym, entry=t,
                             ret=float(w.iloc[-1]) / S0 - 1,
                             mdd=float(w.min()) / S0 - 1,
                             up=float(w.max()) / S0 - 1))
    m = pd.DataFrame(rows)
    print(f"\n=== 65 large caps, {len(m)} stock-months, 2025 ===")
    print(f"month-end return  mean {m.ret.mean():.2%}  median {m.ret.median():.2%}"
          f"  sd {m.ret.std():.2%}")
    print(f"intra-month max drawdown  median {m.mdd.median():.2%}"
          f"  p10 {m.mdd.quantile(0.10):.2%}  p05 {m.mdd.quantile(0.05):.2%}"
          f"  min {m.mdd.min():.2%}")
    for k in (0.03, 0.05, 0.08, 0.10, 0.15):
        print(f"  P(any close {k:.0%} below entry)          "
              f"{float((m.mdd <= -k).mean()):.1%}")
    print(f"  P(month-end return <= -5%)            "
          f"{float((m.ret <= -0.05).mean()):.1%}")
    print(f"  P(month-end return >= +2.4%)          "
          f"{float((m.ret >= 0.024).mean()):.1%}")
    print(f"  P(month-end return >= +0.9%)          "
          f"{float((m.ret >= 0.009).mean()):.1%}")
    print(f"  P(month-end return >= +3.7%)          "
          f"{float((m.ret >= 0.037).mean()):.1%}")
    print(f"  mean return of a stock-month          {m.ret.mean():.2%}"
          f"   (median {m.ret.median():.2%})")

    m.to_csv(os.path.join(HERE, "data_stock_months_2025.csv"), index=False)
    stats.to_csv(OUT, index=False)


if __name__ == "__main__":
    main()
