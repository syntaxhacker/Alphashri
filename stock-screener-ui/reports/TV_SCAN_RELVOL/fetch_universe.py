"""Fetch + cache daily history for the NSE rel-vol universe.

Universe = NSE, close > 100, avg vol 10d > 200k  (~850 names).
Downloads ~2y of daily bars via yfinance in batches and caches to parquet
so the edge study can be re-run without refetching.

Run: stock-screener-ui/.venv/bin/python reports/TV_SCAN_RELVOL/fetch_universe.py
"""
import sys
import time
from pathlib import Path

import pandas as pd
import yfinance as yf
from tradingview_screener import Column, Query

_REPO_ROOT = Path(__file__).resolve().parents[2]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from api.tv import get_scanner_data  # noqa: E402

OUT = Path(__file__).resolve().parent
DATA = OUT / "data"
DATA.mkdir(parents=True, exist_ok=True)

MIN_PRICE = 100
MIN_AVG_VOL_10D = 200_000
BATCH = 80


def universe() -> pd.DataFrame:
    q = (Query().set_markets("india")
         .select("name", "close", "average_volume_10d_calc", "market_cap_basic", "sector")
         .where(Column("exchange") == "NSE",
                Column("close") > MIN_PRICE,
                Column("average_volume_10d_calc") > MIN_AVG_VOL_10D)
         .order_by("average_volume_10d_calc", ascending=False)
         .limit(1000))
    _, df = get_scanner_data(q)
    return df


def main() -> None:
    uni = universe()
    uni.to_csv(DATA / "universe.csv", index=False)
    syms = [f"{n}.NS" for n in uni["name"].tolist()]
    print(f"universe: {len(syms)} symbols")

    frames = []
    for i in range(0, len(syms), BATCH):
        chunk = syms[i:i + BATCH]
        try:
            df = yf.download(chunk, period="2y", interval="1d", auto_adjust=False,
                             progress=False, threads=True, group_by="ticker")
        except Exception as e:
            print(f"  batch {i//BATCH}: error {e}")
            continue
        for s in chunk:
            if s not in df.columns.get_level_values(0):
                continue
            sub = df[s].dropna(subset=["Close"])
            if len(sub) < 60:
                continue
            sub = sub.reset_index().rename(columns={"Date": "date"})
            sub["symbol"] = s.replace(".NS", "")
            frames.append(sub[["symbol", "date", "Open", "High", "Low", "Close", "Volume"]])
        print(f"  batch {i//BATCH+1}/{(len(syms)+BATCH-1)//BATCH}: +{len(frames)} frames")
        time.sleep(0.4)

    allb = pd.concat(frames, ignore_index=True)
    allb.to_parquet(DATA / "universe_daily.parquet", index=False)
    print(f"saved {len(allb):,} rows / {allb.symbol.nunique()} symbols -> "
          f"{DATA / 'universe_daily.parquet'}")


if __name__ == "__main__":
    main()
