"""Run the 6-7am ET sweep -> midpoint rule on Dukascopy XAUUSD 1-minute bars.

Compares against the yfinance GC=F 5m result. Reuses the exact backtest from
generate_report.py so the two are directly comparable.

    .venv/bin/python reports/GOLD_6AM_RANGE/dukascopy_check.py
"""
import datetime as dt
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
import generate_report as g  # noqa: E402

HERE = Path(__file__).resolve().parent
CACHE = HERE / "data" / "xauusd_1m_all.parquet"
NY = "America/New_York"
KIND = dict(close="Close", open="Open", high="High", low="Low", volume="Volume")


def load_duka(path=CACHE):
    if not path.exists():
        sys.exit(f"missing {path} — run fetch_dukascopy.py first")
    df = pd.read_parquet(path)
    df = df.rename(columns={k: v for k, v in KIND.items() if k in df.columns})
    if not isinstance(df.index, pd.DatetimeIndex):
        df.index = pd.to_datetime(df.index, utc=True)
    if df.index.tz is None:
        df.index = df.index.tz_localize("UTC")
    df.index = df.index.tz_convert(NY)
    df = df[~df.index.duplicated(keep="first")].sort_index()
    return df[["Open", "High", "Low", "Close", "Volume"]].astype(float).dropna()


def pf_boot(rs, n=20000, seed=7):
    rng = np.random.default_rng(seed)
    rs = np.asarray(rs)
    o = []
    for _ in range(n):
        s = rng.choice(rs, size=len(rs), replace=True)
        gl = -s[s <= 0].sum()
        if gl > 0:
            o.append(s[s > 0].sum() / gl)
    o = np.array(o)
    return np.percentile(o, [5, 95]), float((o > 1).mean())


def line(tag, s, tot_extra=""):
    print(f"  {tag:26} n={s['n']:4d}  win={s['win']:5.1f}%  PF(R)={s['pfr']:5.2f}  "
          f"totR={s['totr']:+8.1f}  avgR={s['avgr']:+.2f}{tot_extra}")


if __name__ == "__main__":
    df = load_duka()
    print(f"XAUUSD 1m (Dukascopy) {len(df):,} bars | {df.index[0]} -> {df.index[-1]}")

    # ---------------- data quality ----------------
    print("\n--- data check ---")
    per_day = df.groupby(df.index.date).size()
    print(f"  sessions: {len(per_day)}  |  bars/day median {per_day.median():.0f} "
          f"(min {per_day.min()}, max {per_day.max()})")
    rng_ok = df[(df.index.time >= g.T(6, 0)) & (df.index.time < g.T(7, 0))]
    print(f"  sessions with 06:00-07:00 bars: {rng_ok.groupby(rng_ok.index.date).ngroups}")
    d = sorted(set(df.index.date))[-1]
    print(f"  last session {d} last bar {df[df.index.date == d].index[-1]:%H:%M} ET")

    # ---------------- the rule ----------------
    print("\n--- your rule (first test decides, reclaim >=10%), target = midpoint ---")
    t = g.backtest(df, "NONE", None, "mid")
    s = g.stats(t)
    ci, p1 = pf_boot([x["r"] for x in t])
    line("ALL", s)
    print(f"    PF(R) 90% CI {ci[0]:.2f}-{ci[1]:.2f}   P(PF>1) = {p1*100:.1f}%")

    print("\n  by year:")
    for y in sorted({x["date"][:4] for x in t}):
        line(y, g.stats([x for x in t if x["date"].startswith(y)]))

    print("\n  last 14 months with trades:")
    for ym in sorted({x["date"][:7] for x in t})[-14:]:
        line(ym, g.stats([x for x in t if x["date"].startswith(ym)]))

    print("\n  variants on the same 1m data:")
    for lbl, kw in [("any reclaim (>=0%)", dict(min_reclaim_R=0.0)),
                    ("your rule (>=10%)", dict()),
                    (">=15%", dict(min_reclaim_R=0.15))]:
        line(lbl, g.stats(g.backtest(df, "NONE", None, "mid", **kw)))

    # ---------------- October 2026 side by side ----------------
    print("\n--- October 2026 on Dukascopy 1m (compare with the GC=F 5m list) ---")
    oct_d = df[(df.index >= "2026-10-01") & (df.index < "2026-11-01")]
    for x in g.backtest(oct_d, "NONE", None, "mid"):
        print(f"  {x['date']} {x['side']:5s} @{x['entry_ts']:%H:%M} entry {x['entry']:8.2f} "
              f"stop {x['stop']:8.2f} mid {x['mid']:8.2f} -> {x['why']:6s} {x['r']:+.2f}R")
