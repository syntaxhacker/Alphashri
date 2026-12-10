"""Edge study: what happens on / after a high relative-volume day (NSE).

Two questions:
  (A) SAME DAY  — on a relvol>10 day, how does price behave from the open?
  (B) NEXT DAY  — if the scanner flags a stock today (relvol>10), what does
                  TOMORROW do? (gap, open->close, gap fill)

Run: stock-screener-ui/.venv/bin/python reports/TV_SCAN_RELVOL/edge_study.py
Writes edge_stats.json + prints tables.
"""
import json
from pathlib import Path

import numpy as np
import pandas as pd

OUT = Path(__file__).resolve().parent
DATA = OUT / "data" / "universe_daily.parquet"

MIN_PRICE = 100
MIN_AVG_VOL = 200_000
RELVOL_MIN = 10.0

df = pd.read_parquet(DATA)
df["date"] = pd.to_datetime(df["date"]).dt.tz_localize(None)
df = df.sort_values(["symbol", "date"]).reset_index(drop=True)

g = df.groupby("symbol", group_keys=False)
df["prev_close"] = g["Close"].shift(1)
df["avg_vol10"] = g["Volume"].transform(lambda s: s.rolling(10).mean().shift(1))
df["relvol"] = df["Volume"] / df["avg_vol10"]

# features on the signal day T
df["gap"] = (df["Open"] / df["prev_close"] - 1) * 100
df["o2c"] = (df["Close"] / df["Open"] - 1) * 100            # open -> close
df["mfe"] = (df["High"] / df["Open"] - 1) * 100             # best case from open
df["mae"] = (df["Low"] / df["Open"] - 1) * 100              # worst case from open
df["c2c"] = (df["Close"] / df["prev_close"] - 1) * 100
rng = (df["High"] - df["Low"]).replace(0, np.nan)
df["close_pos"] = (df["Close"] - df["Low"]) / rng           # 1 = closed on high

# next day
df["n_open"] = g["Open"].shift(-1)
df["n_close"] = g["Close"].shift(-1)
df["n_high"] = g["High"].shift(-1)
df["n_low"] = g["Low"].shift(-1)
df["n_gap"] = (df["n_open"] / df["Close"] - 1) * 100
df["n_o2c"] = (df["n_close"] / df["n_open"] - 1) * 100
df["n_c2c"] = (df["n_close"] / df["Close"] - 1) * 100
df["n_c2o"] = (df["n_close"] / df["n_open"] - 1) * 100

base_ok = (df["Close"] > MIN_PRICE) & (df["avg_vol10"] > MIN_AVG_VOL) & df["prev_close"].notna()
sig = df[base_ok & (df["relvol"] > RELVOL_MIN) & df["n_close"].notna()].copy()

print(f"signal rows (relvol>{RELVOL_MIN}, price>{MIN_PRICE}, avgvol>{MIN_AVG_VOL:,}): {len(sig):,}")
print(f"unique symbols: {sig.symbol.nunique()} | date range: {sig.date.min().date()} -> {sig.date.max().date()}")


def desc(s, name):
    s = pd.Series(s).dropna()
    if len(s) == 0:
        return {}
    return {"n": int(len(s)), "mean": round(float(s.mean()), 2),
            "median": round(float(s.median()), 2), "sd": round(float(s.std()), 2),
            "win%": round(float((s > 0).mean() * 100), 1),
            "p10": round(float(s.quantile(.10)), 2), "p90": round(float(s.quantile(.90)), 2)}


# ---------------- (A) SAME DAY ----------------
print("\n=== (A) SAME DAY: gap and open->close on relvol>10 days ===")
same = {
    "gap": desc(sig.gap, "gap"),
    "o2c": desc(sig.o2c, "o2c"),
    "mfe": desc(sig.mfe, "mfe"),
    "mae": desc(sig.mae, "mae"),
}
for k, v in same.items():
    print(f"  {k:4} n={v['n']:5} mean={v['mean']:7} median={v['median']:7} sd={v['sd']:7} p10={v['p10']:7} p90={v['p90']:7}")

print("\n  -- by gap bucket (same day, open->close) --")
sig["gap_b"] = pd.cut(sig["gap"], [-100, -5, -2, -0.5, 0.5, 2, 5, 100],
                      labels=["<-5%", "-5..-2", "-2..-0.5", "flat", "+0.5..2", "+2..5", ">+5%"])
for lab, sub in sig.groupby("gap_b", observed=True):
    d = desc(sub.o2c, "o2c")
    print(f"  gap {lab:10} n={d['n']:5} o2c mean={d['mean']:6}% win%={d['win%']:5} "
          f"c2c mean={desc(sub.c2c,'x')['mean']:6}%")

print("\n  -- by relvol magnitude (same day) --")
sig["rv_b"] = pd.cut(sig["relvol"], [10, 20, 40, 80, 1e9], labels=["10-20", "20-40", "40-80", "80+"])
for lab, sub in sig.groupby("rv_b", observed=True):
    d = desc(sub.o2c, "o2c")
    print(f"  relvol {lab:6} n={d['n']:5} gap mean={desc(sub.gap,'g')['mean']:6}% "
          f"o2c mean={d['mean']:6}% win%={d['win%']:5} mfe={desc(sub.mfe,'m')['mean']:6}% mae={desc(sub.mae,'m')['mean']:6}%")

# ---------------- (B) NEXT DAY ----------------
print("\n=== (B) NEXT DAY after a relvol>10 day ===")
nd = {
    "n_gap": desc(sig.n_gap, "n_gap"),
    "n_o2c": desc(sig.n_o2c, "n_o2c"),
    "n_c2c": desc(sig.n_c2c, "n_c2c"),
}
for k, v in nd.items():
    print(f"  {k:6} n={v['n']:5} mean={v['mean']:7} median={v['median']:7} win%={v['win%']:5} "
          f"p10={v['p10']:7} p90={v['p90']:7}")

print("\n  -- next day by TODAY's close position in range --")
sig["cp_b"] = pd.cut(sig["close_pos"], [-0.01, 0.25, 0.5, 0.75, 1.01],
                     labels=["closed low", "lower half", "upper half", "closed high"])
for lab, sub in sig.groupby("cp_b", observed=True):
    dg, do, dc = desc(sub.n_gap, "g"), desc(sub.n_o2c, "o"), desc(sub.n_c2c, "c")
    print(f"  {lab:12} n={dg['n']:5} n_gap={dg['mean']:6}% n_o2c={do['mean']:6}% "
          f"n_c2c={dc['mean']:6}% win%={dc['win%']:5}")

print("\n  -- next day by TODAY's direction --")
sig["dir"] = np.where(sig.o2c > 0, "T up", "T down")
for lab, sub in sig.groupby("dir"):
    dg, dc = desc(sub.n_gap, "g"), desc(sub.n_c2c, "c")
    print(f"  {lab:8} n={dg['n']:5} n_gap={dg['mean']:6}% n_c2c={dc['mean']:6}% win%={dc['win%']:5}")

print("\n  -- next-day gap fill rate (did T+1 trade back through T close?) --")
up = sig[sig.n_gap > 0]
dn = sig[sig.n_gap < 0]
if len(up):
    print(f"  gap-up   n={len(up):5} filled={(up.n_low <= up.Close).mean()*100:5.1f}%")
if len(dn):
    print(f"  gap-down n={len(dn):5} filled={(dn.n_high >= dn.Close).mean()*100:5.1f}%")

# ---------------- concrete strategies ----------------
print("\n=== Concrete next-day playbook tests (equal weight, no costs) ===")
def stat(r, name):
    r = pd.Series(r).dropna()
    if len(r) == 0:
        print(f"  {name:38} n=0")
        return {}
    win = (r > 0).mean() * 100
    gp, gl = r[r > 0].sum(), -r[r <= 0].sum()
    return {"name": name, "n": int(len(r)), "avg%": round(float(r.mean()), 3),
            "win%": round(float(win), 1), "total%": round(float(r.sum()), 1),
            "PF": round(float(gp / gl), 2) if gl else None}

res = []
buy = sig[sig.n_gap > 0]
res.append(stat(-buy.n_o2c, "fade gap-up: short open->close"))
res.append(stat(sig[sig.n_gap < 0].n_o2c, "buy gap-down: long open->close"))
res.append(stat(sig[sig.n_gap > 0].n_o2c, "chase gap-up: long open->close"))
res.append(stat(sig[sig.n_gap < 0].n_o2c * -1, "fade gap-down: short open->close"))
hl = sig[sig.close_pos > 0.75]
res.append(stat(hl.n_o2c, "prev closed HIGH -> long o2c"))
res.append(stat(sig[sig.close_pos < 0.25].n_o2c, "prev closed LOW -> long o2c"))
res.append(stat(sig.n_o2c, "always long next day o2c"))
res.append(stat(-sig.n_o2c, "always short next day o2c"))
# combined: high relvol + prev closed high + next-day gap down (buy the dip)
combo = hl[hl.n_gap < 0]
res.append(stat(combo.n_o2c, "prevHigh + next gap-down -> long"))
res.append(stat(hl[hl.n_gap > 0].n_o2c, "prevHigh + next gap-up -> long"))
for r in res:
    if r:
        print(f"  {r['name']:38} n={r['n']:5} win%={r['win%']:5} avg={r['avg%']:6}% total={r['total%']:8}% PF={r['PF']}")

(OUT / "edge_stats.json").write_text(json.dumps(
    {"n_signal": int(len(sig)), "same_day": same,
     "strategies": [r for r in res if r]}, indent=2, default=str))
print(f"\nwrote {OUT / 'edge_stats.json'}")
