"""
Supporting tables for the MTF + hedge report (READ-ONLY).

1) Empirical NIFTY option cost curve — IV and BS-equivalent premium as a
   percentage of spot, by moneyness and by period. This is the *real* market
   reading (IVs are backed out of NSE F&O bhavcopy EOD closes in
   experiments/data/nse_bhavcopy/nifty_opt_eod.parquet), not a textbook guess.

2) Carry budget — monthly and annual cost of MTF interest + a rolling 1-month
   put, as a percentage of the trader's own capital, per leverage step.

3) Buy-and-hold MTF stress on the 65-name 2025 panel: buy on the first session
   of 2025, hold to the last, honour the Zerodha 20%-of-funded square-off.
"""
from __future__ import annotations

import os
import sys

import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import backtest_mtf_hedge as bt  # noqa: E402

OUT_OPT = os.path.join(HERE, "data_option_cost_curve.csv")
OUT_CARRY = os.path.join(HERE, "data_carry_budget.csv")
OUT_STRESS = os.path.join(HERE, "data_buyhold_stress_2025.csv")


def option_cost_curve() -> pd.DataFrame:
    surf = bt.get_surface()
    surf = surf.copy()
    surf["dte"] = (surf["expiry"] - surf["date"]).dt.days
    surf = surf[surf["dte"].between(20, 45)]
    surf["mny"] = surf["strike"] / surf["spot"]
    surf["T"] = surf["dte"] / 365.0

    rows = []
    buckets = {"2020-21": ("2020-04-01", "2021-12-31"),
               "2022": ("2022-01-01", "2022-12-31"),
               "2023-24": ("2023-01-01", "2024-12-31"),
               "2025": ("2025-01-01", "2025-12-31")}
    for label, (a, b) in buckets.items():
        sub = surf[(surf["date"] >= a) & (surf["date"] <= b)]
        for kind, otm_sign in (("PE", -1), ("CE", 1)):
            for otm in (0.02, 0.03, 0.05, 0.07, 0.08, 0.10):
                target = 1 + otm_sign * otm
                band = sub[(sub["mny"] - target).abs() < 0.004]
                if band.empty:
                    continue
                iv = float(band.groupby(["date", "expiry"])["iv"].median().median())
                prem = bt.bs_price(1.0, target, 0.0822, iv, bt.R_FREE,
                                   bt.DIV_YIELD, kind)
                rows.append(dict(period=label, kind=kind, otm=otm,
                                 iv=round(iv, 4), prem_pct=round(prem * 100, 3),
                                 n_obs=len(band)))
    return pd.DataFrame(rows)


def carry_budget() -> pd.DataFrame:
    cc = pd.read_csv(OUT_OPT)
    # use the 2023-24 + 2025 readings (calm regime) as the planning number
    calm = cc[(cc.period.isin(["2023-24", "2025"])) & (cc.kind == "PE")]
    put5 = float(calm[calm.otm == 0.05].prem_pct.mean()) / 100
    put8 = float(calm[calm.otm == 0.08].prem_pct.mean()) / 100
    put3 = float(calm[calm.otm == 0.03].prem_pct.mean()) / 100
    call5 = float(calm[calm.otm == 0.05].prem_pct.mean()) / 100  # call side ~ symmetric

    rows = []
    for lev in (1.0, 1.5, 2.0, 2.5, 3.0, 4.0):
        D = (lev - 1) * 1.0            # funded, per ₹1 of capital
        interest_m = D * bt.RATE_PER_DAY * 30.42 / 1.0
        for label, prem in (("put3", put3), ("put5", put5), ("put8", put8)):
            hedge_m = prem * lev
            rows.append(dict(lev=lev, structure=label,
                             interest_pm_pct=round(interest_m * 100, 2),
                             hedge_pm_pct=round(hedge_m * 100, 2),
                             total_pm_pct=round((interest_m + hedge_m) * 100, 2),
                             total_yr_pct=round((interest_m + hedge_m) * 12 * 100, 1),
                             trigger_drop_pct=round(20 * (lev - 1) / lev, 2)))
        hedge_m = (put5 - call5) * lev
        rows.append(dict(lev=lev, structure="collar5",
                         interest_pm_pct=round(interest_m * 100, 2),
                         hedge_pm_pct=round(hedge_m * 100, 2),
                         total_pm_pct=round((interest_m + hedge_m) * 100, 2),
                         total_yr_pct=round((interest_m + hedge_m) * 12 * 100, 1),
                         trigger_drop_pct=round(20 * (lev - 1) / lev, 2)))
    return pd.DataFrame(rows)


def buyhold_stress() -> pd.DataFrame:
    daily = bt.load_stock_daily()
    rows = []
    for lev in (1.0, 1.5, 2.0, 3.0, 4.0):
        for sym, s in daily.items():
            if len(s) < 50:
                continue
            t0, t1 = s.index[0], s.index[-1]
            S0, S1 = float(s.iloc[0]), float(s.iloc[-1])
            N = lev * bt.CAPITAL
            D = (lev - 1) * bt.CAPITAL
            days = (t1 - t0).days
            forced = False
            for d, Sd in s.items():
                if D > 0 and (S0 - Sd) * N / S0 > bt.TRIGGER_FRAC * D:
                    S1, forced = float(Sd), True
                    break
            eq = (S1 / S0 - 1) * N
            interest = D * bt.RATE_PER_DAY * days
            costs = bt.equity_costs(N, N + eq, True) + (bt.SQ_OFF_FEE if forced else 0)
            pnl = eq - interest - costs
            rows.append(dict(lev=lev, sym=sym, ret_pct=eq / bt.CAPITAL * 100,
                             pnl_pct=pnl / bt.CAPITAL * 100,
                             forced=forced, mdd_pct=(S1 / S0 - 1) * 100))
    df = pd.DataFrame(rows)
    return df


def main() -> None:
    oc = option_cost_curve()
    oc.to_csv(OUT_OPT, index=False)
    print("=== NIFTY option cost curve (1M, % of spot) ===")
    print(oc.pivot_table(index=["period", "kind"], columns="otm",
                         values="prem_pct").round(2).to_string())
    print(oc.pivot_table(index=["period", "kind"], columns="otm",
                         values="iv").round(3).to_string())

    cb = carry_budget()
    cb.to_csv(OUT_CARRY, index=False)
    print("\n=== Carry budget, % of own capital ===")
    print(cb.to_string(index=False))

    st = buyhold_stress()
    st.to_csv(OUT_STRESS, index=False)
    print("\n=== Buy & hold MTF stress, 2025 panel (n=%d names) ==="
          % st[st.lev == 1.0].shape[0])
    g = st.groupby("lev").agg(
        median_net_pct=("pnl_pct", "median"),
        mean_net_pct=("pnl_pct", "mean"),
        pct_negative=("pnl_pct", lambda x: (x < 0).mean() * 100),
        pct_forced=("forced", lambda x: x.mean() * 100),
        pct_lost_half=("pnl_pct", lambda x: (x <= -50).mean() * 100),
        worst=("pnl_pct", "min"), best=("pnl_pct", "max")).round(1)
    print(g.to_string())


if __name__ == "__main__":
    main()
