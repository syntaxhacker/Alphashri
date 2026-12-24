"""Fetch NIFTY (^NSEI) and SENSEX (^BSESN) intraday bars from yfinance.

5m for the max available window (~60 days), 1h for the max available window
(~730 days). Polite retry/backoff; records the exact date ranges and bar counts
actually returned. Writes pickles + coverage.json under ./data/.
"""
import json
import os
import time
import traceback

import pandas as pd
import yfinance as yf

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")
os.makedirs(OUT, exist_ok=True)

TARGETS = [
    ("^NSEI", "nsei", "5m", "60d"),
    ("^NSEI", "nsei", "1h", "730d"),
    ("^BSESN", "bsesn", "5m", "60d"),
    ("^BSESN", "bsesn", "1h", "730d"),
]

coverage = []


def fetch_with_retry(ticker, interval, period, attempts=5):
    last_err = None
    for i in range(attempts):
        try:
            t = yf.Ticker(ticker)
            df = t.history(period=period, interval=interval, auto_adjust=False)
            if df is not None and len(df) > 0:
                return df
            last_err = RuntimeError(f"empty frame (attempt {i + 1})")
        except Exception as exc:  # noqa: BLE001 - record and retry
            last_err = exc
            print(f"  attempt {i + 1} failed: {exc}")
            traceback.print_exc(limit=1)
        wait = min(60, 5 * (2 ** i))
        print(f"  backing off {wait}s ...")
        time.sleep(wait)
    raise RuntimeError(f"{ticker} {interval} failed after {attempts} attempts: {last_err}")


for ticker, slug, interval, period in TARGETS:
    print(f"fetching {ticker} {interval} period={period}")
    df = fetch_with_retry(ticker, interval, period)
    path = os.path.join(OUT, f"{slug}_{interval}.pkl")
    df.to_pickle(path)

    idx = df.index
    vol = df["Volume"] if "Volume" in df.columns else pd.Series(dtype=float)
    rec = {
        "ticker": ticker,
        "slug": slug,
        "interval": interval,
        "requested_period": period,
        "bars": int(len(df)),
        "first": str(idx[0]),
        "last": str(idx[-1]),
        "days_covered": int(pd.Series(idx.normalize()).nunique()),
        "volume_sum": float(vol.sum()) if len(vol) else None,
        "volume_nonzero_frac": float((vol > 0).mean()) if len(vol) else None,
        "saved": path,
    }
    coverage.append(rec)
    print("  ->", json.dumps({k: rec[k] for k in ("bars", "first", "last", "days_covered", "volume_sum", "volume_nonzero_frac")}))
    # be polite between requests
    time.sleep(8)

with open(os.path.join(OUT, "coverage.json"), "w") as fh:
    json.dump(coverage, fh, indent=2)
print("coverage written:", os.path.join(OUT, "coverage.json"))
