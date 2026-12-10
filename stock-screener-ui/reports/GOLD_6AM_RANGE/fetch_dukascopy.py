"""Download XAUUSD 1-minute bars from Dukascopy into a local cache (reports/ is gitignored).

Usage:
    .venv/bin/python reports/GOLD_6AM_RANGE/fetch_dukascopy.py [start] [end]

Dukascopy datetimes are UTC. The library treats NAIVE datetimes as LOCAL time, so
always pass tz-aware UTC or the window shifts by the local offset.
"""
import datetime as dt
import sys
from pathlib import Path

import pandas as pd
from dukascopy_python import INTERVAL_MIN_1, OFFER_SIDE_BID, fetch

HERE = Path(__file__).resolve().parent
CACHE = HERE / "data"
CACHE.mkdir(parents=True, exist_ok=True)
ALL = CACHE / "xauusd_1m_all.parquet"
UTC = dt.timezone.utc
SYMBOL = "XAU/USD"


def months(start, end):
    cur = start.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    while cur < end:
        nxt = (cur + dt.timedelta(days=32)).replace(day=1)
        yield max(cur, start), min(nxt, end)
        cur = nxt


def main(start, end):
    frames, fetched = [], 0
    for a, b in months(start, end):
        f = CACHE / f"{SYMBOL.replace('/', '')}_1m_{a:%Y-%m}.parquet"
        if f.exists():
            frames.append(pd.read_parquet(f))
            continue
        df = fetch(SYMBOL, INTERVAL_MIN_1, OFFER_SIDE_BID, a, b)
        df = df[~df.index.duplicated(keep="first")].sort_index()
        df.to_parquet(f)
        frames.append(df)
        fetched += 1
        print(f"  {a:%Y-%m}  {len(df):6d} rows", flush=True)

    all_ = pd.concat(frames)
    all_ = all_[~all_.index.duplicated(keep="first")].sort_index()
    all_.to_parquet(ALL)
    print(f"\n{len(all_)} bars | {all_.index[0]} -> {all_.index[-1]} | months fetched now: {fetched}")
    return all_


if __name__ == "__main__":
    s = dt.datetime.fromisoformat(sys.argv[1]).replace(tzinfo=UTC) if len(sys.argv) > 1 \
        else dt.datetime(2023, 1, 1, tzinfo=UTC)
    e = dt.datetime.fromisoformat(sys.argv[2]).replace(tzinfo=UTC) if len(sys.argv) > 2 \
        else dt.datetime(2026, 10, 18, tzinfo=UTC)
    print(f"XAUUSD 1m {s:%Y-%m-%d} -> {e:%Y-%m-%d}")
    main(s, e)
