"""Actionable intraday test: does an EARLY volume surge predict the rest of the day?

Daily data can only compute relvol AFTER the close (look-ahead). The tradeable
version is: at 10:15 IST, how much volume has the stock already done versus a
normal FULL day? If it is running hot, does the rest of the session continue up?

Signal  (known at 10:15):  fh = first_hour_volume / avg_daily_volume_10d
Trade   : enter at the 10:15 open, exit at the 15:15 close (last hourly bar)
Also    : MFE/MAE from the 10:15 open, to see stop placement.

Run: stock-screener-ui/.venv/bin/python reports/TV_SCAN_RELVOL/intraday_surge.py
"""
import time
from pathlib import Path

import numpy as np
import pandas as pd
import yfinance as yf

OUT = Path(__file__).resolve().parent
DATA = OUT / "data"
DATA.mkdir(parents=True, exist_ok=True)
CACHE = DATA / "universe_hourly.parquet"
BATCH = 60


def fetch_hourly() -> pd.DataFrame:
    if CACHE.exists():
        print(f"using cache {CACHE}")
        return pd.read_parquet(CACHE)
    uni = pd.read_csv(DATA / "universe.csv")
    syms = [f"{n}.NS" for n in uni["name"].tolist()]
    frames = []
    for i in range(0, len(syms), BATCH):
        chunk = syms[i:i + BATCH]
        try:
            df = yf.download(chunk, period="1y", interval="1h", auto_adjust=False,
                             progress=False, threads=True, prepost=False, group_by="ticker")
        except Exception as e:
            print("  err", e)
            continue
        for s in chunk:
            if s not in df.columns.get_level_values(0):
                continue
            sub = df[s].dropna(subset=["Close"]).reset_index()
            sub = sub.rename(columns={sub.columns[0]: "dt"})[["dt", "Open", "High", "Low", "Close", "Volume"]]
            sub["symbol"] = s.replace(".NS", "")
            frames.append(sub)
        print(f"  batch {i//BATCH+1}/{(len(syms)+BATCH-1)//BATCH}")
        time.sleep(0.3)
    out = pd.concat(frames, ignore_index=True)
    out.to_parquet(CACHE, index=False)
    return out


h = fetch_hourly()
h["dt"] = pd.to_datetime(h["dt"])
if getattr(h["dt"].dt, "tz", None) is not None:
    h["dt"] = h["dt"].dt.tz_convert("Asia/Kolkata").dt.tz_localize(None)
h["date"] = h["dt"].dt.normalize()
h["t"] = h["dt"].dt.time
h = h.sort_values(["symbol", "dt"]).reset_index(drop=True)

# identify the first RTH hour (09:15) and the entry hour (10:15)
first = h[h["t"] == pd.Timestamp("09:15").time()]
entry = h[h["t"] == pd.Timestamp("10:15").time()]
last = h.groupby(["symbol", "date"]).tail(1)[["symbol", "date", "Close"]].rename(columns={"Close": "day_close"})

d = first[["symbol", "date", "Open", "High", "Low", "Close", "Volume"]].rename(
    columns={"Open": "fh_open", "High": "fh_high", "Low": "fh_low",
             "Close": "fh_close", "Volume": "fh_vol"})
d = d.merge(entry[["symbol", "date", "Open", "High", "Low", "Close"]].rename(
    columns={"Open": "e_open", "High": "e_high", "Low": "e_low", "Close": "e_close"}),
    on=["symbol", "date"], how="inner")
d = d.merge(last, on=["symbol", "date"], how="inner")
d = d.sort_values(["symbol", "date"]).reset_index(drop=True)

g = d.groupby("symbol", group_keys=False)
# baseline: 10-day average FULL-day volume, from the same hourly sample (sum per day)
dayvol = h.groupby(["symbol", "date"], as_index=False)["Volume"].sum().rename(columns={"Volume": "day_vol"})
d = d.merge(dayvol, on=["symbol", "date"], how="left")
d = d.sort_values(["symbol", "date"]).reset_index(drop=True)
g = d.groupby("symbol", group_keys=False)
d["avg_day_vol10"] = g["day_vol"].transform(lambda s: s.rolling(10).mean().shift(1))
d["fh"] = d["fh_vol"] / d["avg_day_vol10"]          # first-hour surge ratio
d["r_open_close"] = (d["day_close"] / d["e_open"] - 1) * 100    # 10:15 -> close
d["r_mfe"] = (d["e_high"] / d["e_open"] - 1) * 100
d["r_mae"] = (d["e_low"] / d["e_open"] - 1) * 100
d["fh_ret"] = (d["fh_close"] / d["fh_open"] - 1) * 100          # 09:15 -> 10:15
d["gap"] = (d["fh_open"] / g["fh_close"].shift(1) - 1) * 100

d = d[d["avg_day_vol10"].notna() & (d["avg_day_vol10"] > 0)]
print(f"rows: {len(d):,} | symbols: {d.symbol.nunique()} | "
      f"{d.date.min().date()} -> {d.date.max().date()}")


def stat(s, name):
    s = pd.Series(s).dropna()
    if len(s) == 0:
        return None
    gp, gl = s[s > 0].sum(), -s[s <= 0].sum()
    return {"name": name, "n": int(len(s)), "mean%": round(float(s.mean()), 3),
            "median%": round(float(s.median()), 3), "win%": round(float((s > 0).mean() * 100), 1),
            "PF": round(float(gp / gl), 2) if gl else None}


print("\n=== DOES A FIRST-HOUR VOLUME SURGE PREDICT THE REST OF THE DAY? ===")
print("   fh = first-hour volume / avg full-day volume (10d)")
print(f"{'bucket':14}{'n':>7}{'r(10:15->close)':>17}{'median':>9}{'win%':>7}{'MFE':>8}{'MAE':>8}")
bins = [0, .25, .5, .75, 1, 1.5, 2, 3, 1e9]
labels = ["<0.25", "0.25-0.5", "0.5-0.75", "0.75-1", "1-1.5", "1.5-2", "2-3", "3+"]
d["bin"] = pd.cut(d["fh"], bins, labels=labels)
rows = []
for lab in labels:
    s = d[d["bin"] == lab]
    if len(s) == 0:
        continue
    rows.append((lab, len(s), s["r_open_close"].mean(), s["r_open_close"].median(),
                 (s["r_open_close"] > 0).mean() * 100, s["r_mfe"].mean(), s["r_mae"].mean()))
    print(f"{lab:14}{len(s):>7}{s['r_open_close'].mean():>16.2f}%{s['r_open_close'].median():>8.2f}%"
          f"{(s['r_open_close']>0).mean()*100:>6.1f}%{s['r_mfe'].mean():>7.2f}%{s['r_mae'].mean():>7.2f}%")

print("\n=== tradeable variants (long at 10:15 open, exit at close) ===")
tests = [
    ("fh>1  (first hour > a normal day)", d[d.fh > 1]),
    ("fh>1.5", d[d.fh > 1.5]),
    ("fh>2", d[d.fh > 2]),
    ("fh>1 & up in first hour", d[(d.fh > 1) & (d.fh_ret > 0)]),
    ("fh>1 & down in first hour", d[(d.fh > 1) & (d.fh_ret < 0)]),
    ("fh>2 & up in first hour", d[(d.fh > 2) & (d.fh_ret > 0)]),
    ("fh>1 & gap up", d[(d.fh > 1) & (d.gap > 0)]),
    ("fh>1 & gap down", d[(d.fh > 1) & (d.gap < 0)]),
    ("ALL rows (baseline)", d),
]
res = []
for name, sub in tests:
    r = stat(sub["r_open_close"], name)
    if r:
        res.append(r)
        print(f"  {name:38} n={r['n']:7} mean={r['mean%']:7}% median={r['median%']:7}% "
              f"win%={r['win%']:5} PF={r['PF']}")

print("\n=== shorts (fade the surge) ===")
for name, sub in [("fh>1 short", d[d.fh > 1]), ("fh>2 short", d[d.fh > 2]),
                  ("fh>1 & gap up short", d[(d.fh > 1) & (d.gap > 0)])]:
    r = stat(-sub["r_open_close"], name)
    if r:
        print(f"  {name:38} n={r['n']:7} mean={r['mean%']:7}% win%={r['win%']:5} PF={r['PF']}")

print("\ncosts note: NSE intraday equity round trip ≈ 0.08-0.20% of turnover "
      "(brokerage + STT 0.025% sell + txn + GST + stamp).")
d.to_parquet(DATA / "intraday_features.parquet", index=False)
print(f"\nsaved {DATA / 'intraday_features.parquet'}")
