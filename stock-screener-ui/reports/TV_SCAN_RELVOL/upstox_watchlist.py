"""Use the Upstox V3 API (not yfinance) for the watchlist — cleaner + longer NSE history.

Upstox daily bars come back UTC-indexed with the session stamped at 18:30 UTC
(= 00:00 IST of the NEXT calendar day), so we convert to IST before taking dates.

Run: stock-screener-ui/.venv/bin/python reports/TV_SCAN_RELVOL/upstox_watchlist.py
Writes: reports/TV_SCAN_RELVOL/data/upstox_daily_<SYMBOL>.parquet
        reports/TV_SCAN_RELVOL/upstox_watchlist_stats.json
"""
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[2]        # stock-screener-ui
sys.path.insert(0, str(ROOT))
from market_data.market_data import fetch_candles, get_api_client  # noqa: E402

OUT = Path(__file__).resolve().parent
DATA = OUT / "data"
DATA.mkdir(parents=True, exist_ok=True)

WATCH = ["CMLL", "AURUM", "SHRINGARMS", "PNCINFRA", "ADVANCE",
         "UDAYJEW", "LAOPALA", "RBLBANK", "PIXTRANS", "INDIAGLYCO"]

FROM_DATE = "2022-01-01"
TO_DATE = "2026-10-14"

api = get_api_client()
print("upstox client:", type(api).__name__ if api else "NONE")


def get_daily(sym: str) -> pd.DataFrame | None:
    cache = DATA / f"upstox_daily_{sym}.parquet"
    if cache.exists():
        return pd.read_parquet(cache)
    df = fetch_candles(sym, tf=1440, from_date=FROM_DATE, to_date=TO_DATE, api_client=api)
    if df is None or df.empty:
        return None
    df = df.copy()
    df.columns = [c.lower() for c in df.columns]
    df.index = df.index.tz_convert("Asia/Kolkata")
    df["date"] = df.index.normalize().tz_localize(None)
    df = df[["date", "open", "high", "low", "close", "volume"]].reset_index(drop=True)
    df = df.drop_duplicates("date").sort_values("date").reset_index(drop=True)
    df.to_parquet(cache, index=False)
    return df


def study(df: pd.DataFrame) -> pd.DataFrame:
    df = df.sort_values("date").reset_index(drop=True)
    df["prev_close"] = df["close"].shift(1)
    df["avg_vol10"] = df["volume"].rolling(10).mean().shift(1)
    df["relvol"] = df["volume"] / df["avg_vol10"]
    df["gap"] = (df["open"] / df["prev_close"] - 1) * 100
    df["o2c"] = (df["close"] / df["open"] - 1) * 100
    df["n_open"] = df["open"].shift(-1)
    df["n_gap"] = (df["n_open"] / df["close"] - 1) * 100
    df["n_o2c"] = (df["close"].shift(-1) / df["open"].shift(-1) - 1) * 100
    df["n_c2c"] = (df["close"].shift(-1) / df["close"] - 1) * 100
    return df


print(f"\nfetching Upstox daily {FROM_DATE} -> {TO_DATE}\n")
print(f"{'symbol':12}{'bars':>6}{'first':>12}{'last':>12}{'relvol>10':>10}"
      f"{'T+1 gap':>9}{'SHORT T+1':>11}{'win%':>7}")
rows = []
for sym in WATCH:
    try:
        raw = get_daily(sym)
    except Exception as e:
        print(f"  {sym:12} error {e}")
        continue
    if raw is None or len(raw) < 15:
        print(f"  {sym:12} no/insufficient data")
        rows.append({"symbol": sym, "bars": 0 if raw is None else len(raw), "n": 0})
        continue
    d = study(raw)
    sig = d[(d.relvol > 10) & d.n_o2c.notna()]
    n = len(sig)
    rec = {"symbol": sym, "bars": len(raw),
           "first": str(raw.date.min().date()), "last": str(raw.date.max().date()),
           "n": n}
    if n:
        rec.update({
            "t1_gap": round(float(sig.n_gap.mean()), 2),
            "short": round(float((-sig.n_o2c).mean()), 3),
            "win": round(float((-sig.n_o2c > 0).mean() * 100), 1),
            "short_c2c_gap": round(float((-sig.n_c2c).mean()), 3),
        })
        print(f"  {sym:12}{len(raw):>6}{rec['first']:>12}{rec['last']:>12}{n:>10}"
              f"{rec['t1_gap']:>8}%{rec['short']:>10}%{rec['win']:>6}%")
    else:
        print(f"  {sym:12}{len(raw):>6}{rec['first']:>12}{rec['last']:>12}{0:>10}"
              f"        n/a       n/a   n/a")
    rows.append(rec)

# also: how many relvol>10 days exist at ALL (to see if the bar is just short)
print("\n--- relvol distribution (max relvol seen, days over 5 and 10) ---")
for sym in WATCH:
    try:
        raw = get_daily(sym)
    except Exception:
        continue
    if raw is None or len(raw) < 15:
        continue
    d = study(raw)
    v = d.relvol.dropna()
    print(f"  {sym:12} max_relvol={v.max():7.1f}  days>5={int((v>5).sum()):3}  "
          f"days>10={int((v>10).sum()):3}  usable={len(v)}")

(OUT / "upstox_watchlist_stats.json").write_text(json.dumps(rows, indent=2, default=str))
print(f"\nwrote {OUT / 'upstox_watchlist_stats.json'}")
