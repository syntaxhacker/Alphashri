#!/usr/bin/env python3
"""Ingest NSE F&O UDIFF bhavcopy into a per-symbol futures OI dataset.

Downloads BhavCopy_NSE_FO_0_0_0_{YYYYMMDD}_F_0000.csv.zip (UDIFF schema,
~1.2MB/day) from nsearchives, keeps stock-futures rows only
(FinInstrmTp == 'STF'; IDF = index futures, STO/IDO = options) and aggregates
per (date, symbol):

  fut_oi        sum of OpnIntrst over all expiries
  fut_oi_near   OpnIntrst of the nearest expiry contract
  fut_vol       sum of TtlTradgVol over all expiries
  fut_settle_near  SttlmPric of the nearest expiry contract
  n_contracts   number of STF rows (expiries) for the symbol that day

Second pass (default on): oi_chg_pct vs the previous trading day for the
symbol in the dataset, and a quadrant label from the same-day cache close
change (price direction x OI direction):
  price up   OI up    long-buildup
  price up   OI down  short-covering
  price down OI up    short-buildup
  price down OI down  long-unwinding
  either flat / missing  neutral

Raw zips are parsed in memory and discarded (never stored). Cache closes are
read-only. Output is written atomically (tmp + os.replace); re-running a
range replaces rows for that range and keeps other rows.

Usage:
  python scripts/ingest_fo_oi.py --start 2025-01-01 --end 2026-12-14 --pause 0.4
  python scripts/ingest_fo_oi.py --start 2026-12-11 --end 2026-12-14 --dry-run
"""
from __future__ import annotations

import argparse
import io
import os
import pickle
import sys
import time
import zipfile
from datetime import date, timedelta
from pathlib import Path

import pandas as pd

ARCHIVE_URL = (
    "https://nsearchives.nseindia.com/content/fo/"
    "BhavCopy_NSE_FO_0_0_0_{day:%Y%m%d}_F_0000.csv.zip"
)
HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
    ),
    "Accept": "application/zip,*/*",
}
REQUIRED_COLS = {"FinInstrmTp", "TckrSymb", "XpryDt", "OpnIntrst", "TtlTradgVol", "SttlmPric"}
OUT_COLS = [
    "date", "symbol", "fut_oi", "fut_oi_near", "fut_vol",
    "fut_settle_near", "n_contracts", "oi_chg_pct", "price_chg_pct", "quadrant",
]
DEFAULT_CACHE_DIR = (
    Path(__file__).resolve().parents[1]
    / "experiments" / "data" / "pattern_cache" / "candles" / "1D"
)
DEFAULT_OUT = (
    Path(__file__).resolve().parents[1]
    / "experiments" / "data" / "features" / "fo_oi_daily.csv"
)


def download_day(day: date, retries: int = 3, timeout: int = 30) -> bytes | None:
    """Return raw zip bytes for a session date, or None on 404."""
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


def extract_csv_text(zip_bytes: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as zf:
        names = [n for n in zf.namelist() if n.lower().endswith(".csv")]
        if not names:
            raise ValueError(f"no CSV inside zip: {zf.namelist()}")
        return zf.read(names[0]).decode("utf-8", errors="replace")


def parse_futures_csv(text: str, trade_date: date) -> pd.DataFrame:
    """Parse one UDIFF bhavcopy CSV into per-symbol STF aggregates."""
    frame = pd.read_csv(io.StringIO(text), usecols=lambda c: True)
    missing = REQUIRED_COLS - set(frame.columns)
    if missing:
        raise ValueError(f"{trade_date}: missing UDIFF columns {sorted(missing)}")
    fut = frame.loc[frame["FinInstrmTp"] == "STF"].copy()
    if fut.empty:
        return pd.DataFrame(columns=OUT_COLS)
    for col in ("OpnIntrst", "TtlTradgVol", "SttlmPric"):
        fut[col] = pd.to_numeric(fut[col], errors="coerce").fillna(0.0)
    fut["XpryDt"] = pd.to_datetime(fut["XpryDt"], errors="coerce")

    rows = []
    for symbol, grp in fut.groupby("TckrSymb", sort=True):
        near_idx = grp["XpryDt"].idxmin()
        near = grp.loc[near_idx]
        rows.append(
            {
                "date": trade_date.isoformat(),
                "symbol": symbol,
                "fut_oi": float(grp["OpnIntrst"].sum()),
                "fut_oi_near": float(near["OpnIntrst"]),
                "fut_vol": float(grp["TtlTradgVol"].sum()),
                "fut_settle_near": float(near["SttlmPric"]),
                "n_contracts": int(len(grp)),
            }
        )
    return pd.DataFrame(rows)


def quadrant(price_chg_pct: float, oi_chg_pct: float) -> str:
    """Long/short buildup quadrant from same-day price and OI changes."""
    if price_chg_pct is None or oi_chg_pct is None:
        return "neutral"
    if pd.isna(price_chg_pct) or pd.isna(oi_chg_pct):
        return "neutral"
    if price_chg_pct > 0 and oi_chg_pct > 0:
        return "long-buildup"
    if price_chg_pct > 0 and oi_chg_pct < 0:
        return "short-covering"
    if price_chg_pct < 0 and oi_chg_pct > 0:
        return "short-buildup"
    if price_chg_pct < 0 and oi_chg_pct < 0:
        return "long-unwinding"
    return "neutral"


def load_cache_closes(cache_dir: Path, symbols) -> dict[str, pd.Series]:
    """Read-only: symbol -> close series indexed by IST session date.

    Cache index convention (verified): IST session date D is stored as
    timestamp (D - 1 day) 18:30 UTC, so session date = index date + 1 day.
    """
    out: dict[str, pd.Series] = {}
    for symbol in symbols:
        path = Path(cache_dir) / f"{symbol}.lb500.v3.pkl"
        if not path.exists():
            continue
        try:
            with open(path, "rb") as fh:
                frame = pickle.load(fh)
            closes = frame["close"].copy()
            closes.index = (closes.index.normalize() + pd.Timedelta(days=1)).date
            out[symbol] = closes
        except Exception:  # noqa: BLE001 - skip unreadable frames
            continue
    return out


def add_derived(df: pd.DataFrame, closes_by_symbol: dict[str, pd.Series]) -> pd.DataFrame:
    """Add oi_chg_pct, price_chg_pct (cache) and quadrant columns."""
    df = df.sort_values(["symbol", "date"]).reset_index(drop=True)
    df["oi_chg_pct"] = (
        df.groupby("symbol")["fut_oi"].pct_change(fill_method=None) * 100.0
    ).round(4)
    price_chg = []
    for row in df.itertuples():
        series = closes_by_symbol.get(row.symbol)
        if series is None:
            price_chg.append(float("nan"))
            continue
        day = date.fromisoformat(row.date)
        if day not in series.index:
            price_chg.append(float("nan"))
            continue
        pos = series.index.get_loc(day)
        if pos == 0 or pd.isna(series.iloc[pos - 1]) or series.iloc[pos - 1] == 0:
            price_chg.append(float("nan"))
        else:
            price_chg.append((series.iloc[pos] / series.iloc[pos - 1] - 1.0) * 100.0)
    df["price_chg_pct"] = pd.Series(price_chg, dtype=float).round(4)
    df["quadrant"] = [
        quadrant(p, o) for p, o in zip(df["price_chg_pct"], df["oi_chg_pct"])
    ]
    return df


def weekdays(start: date, end: date):
    day = start
    while day <= end:
        if day.weekday() < 5:
            yield day
        day += timedelta(days=1)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--start", required=True, help="YYYY-MM-DD")
    ap.add_argument("--end", required=True, help="YYYY-MM-DD")
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    ap.add_argument("--cache-dir", default=str(DEFAULT_CACHE_DIR))
    ap.add_argument("--pause", type=float, default=0.4)
    ap.add_argument("--no-quadrant", action="store_true", help="skip cache-close quadrant pass")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args(argv)

    start = date.fromisoformat(args.start)
    end = date.fromisoformat(args.end)
    out_path = Path(args.out)

    frames: list[pd.DataFrame] = []
    total_bytes = 0
    got_days = skipped_404 = 0
    for day in weekdays(start, end):
        zip_bytes = download_day(day)
        if zip_bytes is None:
            skipped_404 += 1
            print(f"{day} 404 (holiday/not published)", file=sys.stderr)
            continue
        total_bytes += len(zip_bytes)
        text = extract_csv_text(zip_bytes)
        frames.append(parse_futures_csv(text, day))
        got_days += 1
        print(f"{day} ok ({len(zip_bytes)/1e6:.2f} MB)", file=sys.stderr)
        time.sleep(args.pause)

    if not frames:
        print("no days downloaded; nothing to do", file=sys.stderr)
        return 1
    fresh = pd.concat(frames, ignore_index=True)

    if out_path.exists():
        existing = pd.read_csv(out_path, dtype={"date": str, "symbol": str})
        keep = existing.loc[
            ~existing["date"].between(start.isoformat(), end.isoformat())
        ]
        combined = pd.concat([keep, fresh], ignore_index=True)
    else:
        combined = fresh
    combined = combined.sort_values(["date", "symbol"]).reset_index(drop=True)

    closes: dict[str, pd.Series] = {}
    if not args.no_quadrant:
        closes = load_cache_closes(Path(args.cache_dir), combined["symbol"].unique())
        print(f"cache closes loaded for {len(closes)} symbols", file=sys.stderr)
    combined = add_derived(combined, closes)
    for col in OUT_COLS:
        if col not in combined.columns:
            combined[col] = pd.NA
    combined = combined[OUT_COLS]

    coverage = (
        f"days={got_days} skipped404={skipped_404} rows={len(combined)} "
        f"symbols={combined['symbol'].nunique()} "
        f"date_range={combined['date'].min()}..{combined['date'].max()} "
        f"downloaded~{total_bytes/1e6:.1f}MB"
    )
    print(coverage)
    if args.dry_run:
        print(combined.head(10).to_string())
        return 0

    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = out_path.with_suffix(".csv.tmp")
    combined.to_csv(tmp, index=False)
    os.replace(tmp, out_path)
    print(f"wrote {out_path} ({len(combined)} rows)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
