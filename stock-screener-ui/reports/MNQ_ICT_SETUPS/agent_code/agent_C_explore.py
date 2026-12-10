#!/usr/bin/env python
"""Conditional-edge explorer for the 1m VWAP/EMA9 pullback prototype.

For a base signal, bucket trades by time-of-day, volatility, day-of-week and
report GROSS avg R / win% / PF so we can see whether ANY conditioning lane has
a real edge (gross avgR comfortably > cost ~0.05R).
"""
import numpy as np
import pandas as pd
import agent_C_vwap1m as C

DATA = "/tmp/opencode/duka_nq_1m.pkl"


def buckets(df, key, bins=None, labels=None):
    if bins is not None:
        df = df.copy()
        df["_b"] = pd.cut(df[key], bins=bins, labels=labels)
        g = df.groupby("_b", observed=True)
    else:
        g = df.groupby(key)
    rows = []
    for k, sub in g:
        R = sub["grossR"].values
        w = R[R > 0].sum(); l = -R[R < 0].sum()
        rows.append(dict(bucket=str(k), n=len(R),
                         win=round(100 * (R > 0).mean(), 1),
                         avgR=round(float(R.mean()), 4),
                         PF=round(float(w / l), 3) if l else np.inf))
    return pd.DataFrame(rows)


def main():
    df = C.load(DATA)
    # base signal: vwap touch entry, 2R, no cost, no daily bias
    cfg = dict(C.BASE)
    cfg.update(dict(pull_level="vwap", entry_mode="touch", cost_r=0.0))
    d = C.session_features(df, cfg)
    trades = C.simulate(d, cfg)
    t = pd.DataFrame(trades)
    t["date"] = pd.to_datetime(t["date"])
    t["dow"] = t["date"].dt.dayofweek
    t["hour"] = t["minute"] // 60
    print(f"total trades {len(t)}  gross avgR {t['grossR'].mean():.4f}  "
          f"win% {100*(t['grossR']>0).mean():.1f}")
    print(f"median atr_pct {t['atr_pct'].median():.5f}")

    print("\n-- by minute-of-day bin (30m) --")
    print(buckets(t, "minute", bins=[570, 600, 630, 660, 690, 720, 750, 780,
                                     810, 840, 870, 900, 930, 960],
                  labels=["09:30", "10:00", "10:30", "11:00", "11:30", "12:00",
                          "12:30", "13:00", "13:30", "14:00", "14:30", "15:00",
                          "15:30"]).to_string(index=False))

    print("\n-- by volatility quartile (atr_pct) --")
    q = t["atr_pct"].quantile([0, .25, .5, .75, 1.0]).values
    print(buckets(t, "atr_pct", bins=q, labels=["Q1low", "Q2", "Q3", "Q4high"]).to_string(index=False))

    print("\n-- by day of week --")
    print(buckets(t, "dow").to_string(index=False))

    print("\n-- by side --")
    print(buckets(t, "side").to_string(index=False))

    print("\n-- by session bucket (open / midday / power) --")
    def ses(m):
        if m < 660:  return "1_open(09:30-11:00)"
        if m < 840:  return "2_midday(11:00-14:00)"
        return "3_power(14:00-16:00)"
    t["ses"] = t["minute"].apply(ses)
    print(buckets(t, "ses").to_string(index=False))


if __name__ == "__main__":
    main()
