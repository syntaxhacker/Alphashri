#!/usr/bin/env python3
"""Ingest NSE bhavcopy delivery data into the lb500 daily candle cache.

Downloads sec_bhavdata_full_{DDMMYYYY}.csv (official NSE end-of-day file with
DELIV_QTY / DELIV_PER) from nsearchives and merges `deliv_qty` / `deliv_per`
columns into the undated *.lb500.v3.pkl candle frames under
experiments/data/pattern_cache/candles/1D/.

Cache index convention (verified): IST session date D is stored as the
timestamp (D - 1 day) 18:30 UTC. Bhavcopy DATE1 is the IST session date.

Existing OHLCV columns are never modified; close-price mismatches vs the
bhavcopy are counted and reported (tolerance 0.5%) as a data-quality signal.
Files are written atomically (tmp + os.replace). Idempotent: re-running a
date range overwrites the same delivery values.

Usage:
  python scripts/ingest_bhavcopy_delivery.py --start 2026-12-11 --end 2026-12-14
  python scripts/ingest_bhavcopy_delivery.py --start 2025-01-01 --end 2026-12-14 --pause 0.4
  python scripts/ingest_bhavcopy_delivery.py --start 2026-12-11 --end 2026-12-14 --dry-run
"""
from __future__ import annotations

import argparse
import csv
import io
import os
import pickle
import re
import sys
import time
from datetime import date, timedelta
from pathlib import Path

import pandas as pd

ARCHIVE_URL = (
    "https://nsearchives.nseindia.com/products/content/"
    "sec_bhavdata_full_{day:%d%m%Y}.csv"
)
HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
    ),
    "Accept": "text/csv,*/*",
}
DEFAULT_CACHE_DIR = (
    Path(__file__).resolve().parents[1]
    / "experiments" / "data" / "pattern_cache" / "candles" / "1D"
)
UNDATED_LB500 = re.compile(r"^[^.]+\.lb500\.v3\.pkl$")


def session_ts(day: date) -> pd.Timestamp:
    """IST session date -> cache index timestamp ((D-1) 18:30 UTC)."""
    base = pd.Timestamp(day) - pd.Timedelta(days=1)
    return (base.normalize() + pd.Timedelta(hours=18, minutes=30)).tz_localize("UTC")


def download_day(day: date, retries: int = 3, timeout: int = 30) -> bytes | None:
    """Return raw CSV bytes for a session date, or None on 404 (non-trading
    day / not yet published). Retries transient errors with backoff."""
    import httpx

    url = ARCHIVE_URL.format(day=day)
    last_exc: Exception | None = None
    for attempt in range(retries):
        try:
            with httpx.Client(headers=HEADERS, timeout=timeout, follow_redirects=True) as client:
                resp = client.get(url)
            if resp.status_code == 404:
                return None
            resp.raise_for_status()
            return resp.content
        except Exception as exc:  # noqa: BLE001 - retry wrapper
            last_exc = exc
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"download failed for {day}: {last_exc}")


def parse_delivery_csv(raw: bytes) -> dict[str, dict[pd.Timestamp, tuple[float, float]]]:
    """Parse sec_bhavdata_full CSV -> {symbol: {session_ts: (deliv_qty, deliv_per)}}.

    Prefers SERIES=EQ rows when a symbol appears twice. '-' entries -> NaN.
    """
    text = raw.decode("utf-8", errors="replace")
    reader = csv.DictReader(io.StringIO(text))
    if reader.fieldnames:
        reader.fieldnames = [name.strip() for name in reader.fieldnames]
    out: dict[str, dict[pd.Timestamp, tuple[float, float]]] = {}
    closemap: dict[str, dict[pd.Timestamp, float]] = {}
    for row in reader:
        symbol = (row.get("SYMBOL") or "").strip()
        if not symbol:
            continue
        series = (row.get("SERIES") or "").strip()
        try:
            day = pd.to_datetime(row["DATE1"].strip(), format="%d-%b-%Y").date()
        except Exception:
            continue
        ts = session_ts(day)

        def _f(key: str) -> float:
            v = (row.get(key) or "").strip().replace(",", "")
            if v in ("", "-"):
                return float("nan")
            try:
                return float(v)
            except ValueError:
                return float("nan")

        entry = (_f("DELIV_QTY"), _f("DELIV_PER"))
        close = _f("CLOSE_PRICE")
        prev = out.get(symbol, {}).get(ts)
        # Prefer EQ row on duplicates.
        if prev is not None and series != "EQ":
            continue
        out.setdefault(symbol, {})[ts] = entry
        closemap.setdefault(symbol, {})[ts] = close
    return out, closemap


def target_files(cache_dir: Path) -> dict[str, Path]:
    """Map symbol -> undated lb500 pkl path."""
    result: dict[str, Path] = {}
    for path in sorted(cache_dir.glob("*.lb500.v3.pkl")):
        if UNDATED_LB500.match(path.name):
            result[path.name[: -len(".lb500.v3.pkl")]] = path
    return result


def merge_delivery(
    cache_dir: Path,
    delivery: dict[str, dict[pd.Timestamp, tuple[float, float]]],
    closemap: dict[str, dict[pd.Timestamp, float]],
    dry_run: bool = False,
) -> dict:
    """Merge delivery values into cache frames. Returns stats dict."""
    stats = {
        "files_seen": 0, "files_written": 0, "rows_matched": 0,
        "close_mismatch": 0, "symbols_missing_file": 0,
    }
    files = target_files(cache_dir)
    stats["symbols_missing_file"] = sum(1 for s in delivery if s not in files)
    for symbol, series in delivery.items():
        path = files.get(symbol)
        if path is None:
            continue
        stats["files_seen"] += 1
        with open(path, "rb") as fh:
            frame = pickle.load(fh)
        if "deliv_qty" not in frame.columns:
            frame["deliv_qty"] = float("nan")
            frame["deliv_per"] = float("nan")
        changed = False
        for ts, (qty, per) in series.items():
            if ts not in frame.index:
                continue
            frame.at[ts, "deliv_qty"] = qty
            frame.at[ts, "deliv_per"] = per
            changed = True
            stats["rows_matched"] += 1
            bhav_close = closemap.get(symbol, {}).get(ts, float("nan"))
            cache_close = frame.at[ts, "close"]
            if bhav_close == bhav_close and cache_close == cache_close and bhav_close > 0:
                if abs(cache_close - bhav_close) / bhav_close > 0.005:
                    stats["close_mismatch"] += 1
        if changed and not dry_run:
            tmp = path.with_suffix(".tmp.pkl")
            with open(tmp, "wb") as fh:
                pickle.dump(frame, fh)
            os.replace(tmp, path)
            stats["files_written"] += 1
    return stats


def weekday_range(start: date, end: date):
    day = start
    while day <= end:
        if day.weekday() < 5:
            yield day
        day += timedelta(days=1)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--start", required=True, help="YYYY-MM-DD")
    ap.add_argument("--end", required=True, help="YYYY-MM-DD")
    ap.add_argument("--cache-dir", default=str(DEFAULT_CACHE_DIR))
    ap.add_argument("--pause", type=float, default=0.5, help="seconds between downloads")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args(argv)

    start = date.fromisoformat(args.start)
    end = date.fromisoformat(args.end)
    cache_dir = Path(args.cache_dir)
    totals = {"days_ok": 0, "days_404": 0, "files_written": 0, "rows_matched": 0, "close_mismatch": 0}
    for day in weekday_range(start, end):
        raw = download_day(day)
        if raw is None:
            totals["days_404"] += 1
            print(f"{day} 404 (holiday/weekend/not-yet-published)", flush=True)
            time.sleep(args.pause)
            continue
        delivery, closemap = parse_delivery_csv(raw)
        stats = merge_delivery(cache_dir, delivery, closemap, dry_run=args.dry_run)
        totals["days_ok"] += 1
        totals["files_written"] += stats["files_written"]
        totals["rows_matched"] += stats["rows_matched"]
        totals["close_mismatch"] += stats["close_mismatch"]
        print(
            f"{day} ok symbols={len(delivery)} files_written={stats['files_written']} "
            f"rows={stats['rows_matched']} close_mismatch={stats['close_mismatch']} "
            f"missing_file={stats['symbols_missing_file']}",
            flush=True,
        )
        time.sleep(args.pause)
    print("TOTALS", totals, "dry_run" if args.dry_run else "")
    return 0


if __name__ == "__main__":
    sys.exit(main())
