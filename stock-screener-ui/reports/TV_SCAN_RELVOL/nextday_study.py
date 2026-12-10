"""Part 2 — next-day playbook after a CONFIRMED relvol>10 day, + per-stock history.

Uses the cached hourly set (1y, NSE universe) to build a fully actionable study:
  signal at T close : relvol(T) = day_volume / avg_day_volume_10d  > 10
  next day T+1      : gap, first-hour move, 10:15 -> close
  plus per-stock: how the 10 current scanner names behaved historically.

Run: stock-screener-ui/.venv/bin/python reports/TV_SCAN_RELVOL/nextday_study.py
"""
import json
from pathlib import Path

import numpy as np
import pandas as pd

OUT = Path(__file__).resolve().parent
DATA = OUT / "data"
LIVE = ["CMLL", "AURUM", "SHRINGARMS", "PNCINFRA", "ADVANCE",
        "UDAYJEW", "LAOPALA", "RBLBANK", "PIXTRANS", "INDIAGLYCO"]

d = pd.read_parquet(DATA / "intraday_features.parquet")
d["date"] = pd.to_datetime(d["date"])
d = d.sort_values(["symbol", "date"]).reset_index(drop=True)
g = d.groupby("symbol", group_keys=False)
d["relvol"] = d["day_vol"] / d["avg_day_vol10"]
d["gap_next"] = (g["fh_open"].shift(-1) / d["day_close"] - 1) * 100
d["fhr_next"] = g["fh_ret"].shift(-1)
d["o2c_next"] = (g["day_close"].shift(-1) / g["e_open"].shift(-1) - 1) * 100
d["n_high"] = g["e_high"].shift(-1)
d["n_low"] = g["e_low"].shift(-1)
d["c2c_next"] = (g["day_close"].shift(-1) / d["day_close"] - 1) * 100


def desc(s, name):
    s = pd.Series(s).dropna()
    if len(s) == 0:
        return None
    gp, gl = s[s > 0].sum(), -s[s <= 0].sum()
    return {"name": name, "n": int(len(s)), "mean%": round(float(s.mean()), 3),
            "median%": round(float(s.median()), 3), "win%": round(float((s > 0).mean() * 100), 1),
            "PF": round(float(gp / gl), 2) if gl else None,
            "p10": round(float(s.quantile(.1)), 2), "p90": round(float(s.quantile(.9)), 2)}


sig = d[(d.relvol > 10) & d.o2c_next.notna()].copy()
print(f"confirmed relvol>10 days with a next day: {len(sig):,} "
      f"({sig.symbol.nunique()} symbols, {sig.date.min().date()} -> {sig.date.max().date()})")

print("\n=== NEXT DAY after a confirmed relvol>10 close ===")
for col, lab in [("gap_next", "T+1 gap%"), ("fhr_next", "T+1 first-hour%"),
                 ("o2c_next", "T+1 10:15->close%"), ("c2c_next", "T+1 close->close%")]:
    r = desc(sig[col], lab)
    print(f"  {lab:22} n={r['n']:5} mean={r['mean%']:7}% median={r['median%']:7}% "
          f"win%={r['win%']:5} PF={r['PF']}")

print("\n=== T+1 by T's gap regime ===")
sig["t_gap_b"] = pd.cut(sig["gap"], [-100, -2, -0.5, 0.5, 2, 100],
                        labels=["T gap<-2%", "T gap -2..-.5", "T flat", "T gap .5..2", "T gap>2%"])
for lab, sub in sig.groupby("t_gap_b", observed=True):
    r = desc(sub.o2c_next, "o2c")
    if r:
        print(f"  {lab:14} n={r['n']:5} T+1 gap={desc(sub.gap_next,'g')['mean%']:6}% "
              f"T+1 o2c={r['mean%']:6}% win%={r['win%']:5} PF={r['PF']}")

print("\n=== T+1 directional trades (enter 10:15, exit close) ===")
tests = [
    ("next-day LONG all", sig.o2c_next),
    ("next-day SHORT all", -sig.o2c_next),
    ("T closed up -> LONG T+1", sig[sig.r_open_close > 0].o2c_next),
    ("T closed down -> LONG T+1", sig[sig.r_open_close < 0].o2c_next),
    ("T closed up -> SHORT T+1", -sig[sig.r_open_close > 0].o2c_next),
    ("T closed down -> SHORT T+1", -sig[sig.r_open_close < 0].o2c_next),
    ("T+1 gap-up -> SHORT", -sig[sig.gap_next > 0].o2c_next),
    ("T+1 gap-down -> LONG", sig[sig.gap_next < 0].o2c_next),
    ("T gap flat -> SHORT T+1", -sig[sig.t_gap_b == "T flat"].o2c_next),
    ("T gap flat -> LONG T+1", sig[sig.t_gap_b == "T flat"].o2c_next),
    ("relvol>40 -> SHORT T+1", -sig[sig.relvol > 40].o2c_next),
]
out = []
for name, s in tests:
    r = desc(s, name)
    if r:
        out.append(r)
        print(f"  {name:28} n={r['n']:5} mean={r['mean%']:7}% median={r['median%']:7}% "
              f"win%={r['win%']:5} PF={r['PF']}")

print("\n=== per-stock history for today's 10 names ===")
print(f"{'symbol':12}{'days':>6}{'relvol>10':>10}{'T+1 o2c mean':>14}{'T+1 win%':>10}")
per = []
for s in LIVE:
    sub = d[d.symbol == s]
    if sub.empty:
        print(f"  {s:12}  no hourly data")
        continue
    ss = sub[(sub.relvol > 10) & sub.o2c_next.notna()]
    r = desc(ss.o2c_next, s)
    if r:
        per.append({"symbol": s, "days": int(len(sub)), "signals": r["n"],
                    "t1_o2c": r["mean%"], "win": r["win%"]})
        print(f"  {s:12}{len(sub):>6}{r['n']:>10}{r['mean%']:>13}%{r['win%']:>9}")
    else:
        per.append({"symbol": s, "days": int(len(sub)), "signals": 0, "t1_o2c": None, "win": None})
        print(f"  {s:12}{len(sub):>6}{0:>10}          n/a      n/a")

(OUT / "nextday_stats.json").write_text(json.dumps(
    {"n_signal": int(len(sig)), "descs": out, "per_stock": per}, indent=2, default=str))
print(f"\nwrote {OUT / 'nextday_stats.json'}")
