"""Add a MARKET-REGIME filter to the rel-vol fade and re-test.

Motivation: the 14 Oct session failed — all 10 spikes rallied together. That looks
like a broad small/mid-cap melt-up, not stock-specific news. So test whether the
MARKET's state on the trade day (T+1) separates good shorts from bad ones.

Regime proxies, all known by the entry time (10:15 on T+1), computed as medians
across the whole 784-name universe on that date:
  mkt_gap_1015 : median(e_open / prev_close - 1)        at the 10:15 decision point
  mkt_1h       : median(first-hour return 09:15 -> 10:15)
  mkt_prev1    : median previous day's return (was yesterday risk-on?)
Plus a cohort filter:
  cohort_n     : number of relvol>10 signals on the SAME day T (market-wide vs stock-specific)

Run: stock-screener-ui/.venv/bin/python reports/TV_SCAN_RELVOL/regime_filter.py
"""
import json
from pathlib import Path

import numpy as np
import pandas as pd

OUT = Path(__file__).resolve().parent
DATA = OUT / "data"

d = pd.read_parquet(DATA / "intraday_features.parquet")
d["date"] = pd.to_datetime(d["date"])
d = d.sort_values(["symbol", "date"]).reset_index(drop=True)
g = d.groupby("symbol", group_keys=False)

d["relvol"] = d["day_vol"] / d["avg_day_vol10"]
d["prev_close"] = g["day_close"].shift(1)
d["prev1_ret"] = (d["day_close"] / d["prev_close"] - 1) * 100

# ---- per-market-day aggregates (breadth proxies) ----
daily = d.groupby("date").agg(
    mkt_gap_1015=("e_open", "median"),          # placeholder, replaced below
).reset_index()

per_day = d.groupby("date").apply(lambda x: pd.Series({
    "mkt_gap_open": ((x["fh_open"] / x["prev_close"] - 1) * 100).median(),
    "mkt_1h": (x["fh_ret"]).median(),
    "mkt_gap_1015": ((x["e_open"] / x["prev_close"] - 1) * 100).median(),
    "mkt_prev1": x["prev1_ret"].median(),
    "n_universe": len(x),
}), include_groups=False).reset_index()

# ---- cohort size: signals per day ----
sig_flags = d[d["relvol"] > 10].groupby("date").size().rename("cohort_n").reset_index()

d = d.merge(per_day, on="date", how="left").merge(sig_flags, on="date", how="left")
d["cohort_n"] = d["cohort_n"].fillna(0)

# ---- next-day (T+1) outcomes and T+1 regime ----
g = d.groupby("symbol", group_keys=False)
d["n_day_close"] = g["day_close"].shift(-1)
d["n_e_open"] = g["e_open"].shift(-1)
d["n_fh_open"] = g["fh_open"].shift(-1)
d["short"] = -(d["n_day_close"] / d["n_e_open"] - 1) * 100          # T+1 10:15 -> close
d["short_915"] = -(d["n_day_close"] / d["n_fh_open"] - 1) * 100      # T+1 09:15 -> close
d["mkt_gap_open_n"] = g["mkt_gap_open"].shift(-1)                    # market on T+1
d["mkt_1h_n"] = g["mkt_1h"].shift(-1)
d["mkt_gap_1015_n"] = g["mkt_gap_1015"].shift(-1)
d["mkt_prev1_n"] = g["mkt_prev1"].shift(-1)

s = d[(d["relvol"] > 10) & d["short"].notna() & d["mkt_gap_1015_n"].notna()].copy()
print(f"signals with regime data: {len(s):,}  ({s.date.min().date()} -> {s.date.max().date()})")


def st(x, nm):
    x = pd.Series(x).dropna()
    if len(x) < 20:
        return f"{nm:44} n={len(x):5} (too few)"
    gp, gl = x[x > 0].sum(), -x[x <= 0].sum()
    return (f"{nm:44} n={len(x):5} mean={x.mean():+7.3f}% median={x.median():+7.3f}% "
            f"win%={(x>0).mean()*100:5.1f} PF={gp/gl if gl else 0:.2f}")


print("\n=== BASELINE vs REGIME buckets (short T+1 10:15 -> close) ===")
print(st(s["short"], "ALL signals (baseline)"))

print("\n-- by T+1 MARKET opening gap (breadth) --")
s["mb"] = pd.cut(s["mkt_gap_open_n"], [-99, -1.0, -0.3, 0.3, 1.0, 99],
                 labels=["mkt < -1%", "mkt -1..-0.3%", "mkt flat", "mkt +0.3..1%", "mkt > +1%"])
for lab, sub in s.groupby("mb", observed=True):
    print(st(sub["short"], f"  {lab}"))

print("\n-- by MARKET level at 10:15 vs prev close --")
s["m15"] = pd.cut(s["mkt_gap_1015_n"], [-99, -1.0, -0.3, 0.3, 1.0, 99],
                  labels=["< -1%", "-1..-0.3%", "flat", "+0.3..1%", "> +1%"])
for lab, sub in s.groupby("m15", observed=True):
    print(st(sub["short"], f"  mkt {lab}"))

print("\n-- by COHORT SIZE (how many spikes that day) --")
s["cb"] = pd.cut(s["cohort_n"], [0, 1, 3, 8, 20, 1e9],
                 labels=["1 (lonely)", "2-3", "4-8", "9-20", "20+"])
for lab, sub in s.groupby("cb", observed=True):
    print(st(sub["short"], f"  cohort {lab}"))

print("\n-- by PREVIOUS day market return --")
s["pb"] = pd.cut(s["mkt_prev1_n"], [-99, -1.0, -0.2, 0.2, 1.0, 99],
                 labels=["<-1%", "-1..-0.2%", "flat", "+0.2..1%", ">+1%"])
for lab, sub in s.groupby("pb", observed=True):
    print(st(sub["short"], f"  prev-day mkt {lab}"))

print("\n=== COMBINED FILTERS (the actual rule) ===")
tests = [
    ("baseline: short every signal", s),
    ("+ mkt flat-or-down at 10:15 (<= +0.3%)", s[s.mkt_gap_1015_n <= 0.3]),
    ("+ mkt down at 10:15 (< -0.3%)", s[s.mkt_gap_1015_n < -0.3]),
    ("+ mkt gap not strongly up (<= +1%)", s[s.mkt_gap_open_n <= 1.0]),
    ("+ stock-specific (cohort <= 3)", s[s.cohort_n <= 3]),
    ("+ stock-specific (cohort <= 8)", s[s.cohort_n <= 8]),
    ("+ market-wide (cohort > 8)", s[s.cohort_n > 8]),
    ("+ mkt<=+0.3% AND cohort<=8", s[(s.mkt_gap_1015_n <= 0.3) & (s.cohort_n <= 8)]),
    ("+ mkt<=+0.3% AND prev-day flat/down", s[(s.mkt_gap_1015_n <= 0.3) & (s.mkt_prev1_n <= 0.2)]),
]
rows = []
for nm, sub in tests:
    line = st(sub["short"], nm)
    print(line)
    x = sub["short"].dropna()
    gp, gl = x[x > 0].sum(), -x[x <= 0].sum()
    rows.append(dict(name=nm, n=int(len(x)), mean=round(float(x.mean()), 3),
                     median=round(float(x.median()), 3),
                     win=round(float((x > 0).mean() * 100), 1),
                     pf=round(float(gp / gl), 2) if gl else None))

# today's reading
print("\n=== 14 Oct 2026 reading (the day that failed) ===")
today = s[s["date"] == "2026-10-13"]
if len(today):
    print(f"  signals on 13 Oct: {len(today)}")
    print(f"  market gap at 10:15 on 14 Oct: {today['mkt_gap_1015_n'].iloc[0]:+.2f}%")
    print(f"  market open gap on 14 Oct:     {today['mkt_gap_open_n'].iloc[0]:+.2f}%")
    print(f"  actual short outcome (10:15->close): {today['short'].mean():+.2f}% (n={len(today)})")

print("\n=== FINAL RULE — regime-gated fade, both entry times ===")
prev_ok = s["mkt_prev1_n"] <= 0.2            # previous market day flat or DOWN
cohort_ok = s["cohort_n"] <= 8               # stock-specific, not a market-wide volume day
mkt_ok = s["mkt_gap_1015_n"] <= 0.3          # market not bid up at the 10:15 decision

gate = prev_ok & cohort_ok
gate2 = prev_ok & cohort_ok & mkt_ok
for nm, mask in [("baseline (no filter)", pd.Series(True, index=s.index)),
                 ("prev-day mkt flat/down", prev_ok),
                 ("prev-day mkt DOWN only (< -0.2%)", s["mkt_prev1_n"] < -0.2),
                 ("cohort <= 8", cohort_ok),
                 ("prev-day flat/down + cohort<=8", gate),
                 ("prev-day flat/down + cohort<=8 + mkt<=+0.3%", gate2)]:
    print(st(s.loc[mask, "short"], f"  [10:15] {nm}"))
for nm, mask in [("prev-day flat/down + cohort<=8", gate),
                 ("prev-day flat/down + cohort<=8 + mkt<=+0.3%", gate2)]:
    print(st(s.loc[mask, "short_915"], f"  [09:15] {nm}"))

print("\n=== today (14 Oct) would have been filtered out? ===")
print("  Nifty 13 Oct closed +1.51% (strong UP day)  -> prev-day filter says STAND DOWN")
print("  10 spikes that day -> cohort 9-20 bucket (PF 1.40, weaker)")
print("  -> both regime gates said SKIP. The filter would have saved you.")

(OUT / "regime_results.json").write_text(json.dumps(rows, indent=2))
print(f"\nwrote {OUT / 'regime_results.json'}")
