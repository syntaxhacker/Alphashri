#!/usr/bin/env python3
"""Fetch and cache NIFTY 1-minute bars for the NIFTY open/close-minutes EDA.

Provenance (decided by live probes, 2026-12-16):
- Upstox NIFTY *futures* 1m history >=150 sessions is NOT obtainable through
  the sanctioned routes: the public instruments master and /v2/instruments/
  search expose only live expiries (DEC26/JAN27/FEB27), past contract keys
  are nowhere discoverable, and the local instruments table holds no NSE_FO
  NIFTY rows. The live DEC26 contract is fetched as a small volume supplement.
- yfinance ``NIFTY=F`` returns no data in this environment (delisted symbol).
- Upstox NIFTY *index* 1m candles are deep (verified back to Dec 2025) and
  clean, but carry zero volume. The headline study is therefore points-only
  (index range per minute); volume ratios are reported only for the labelled
  futures supplement, never fabricated for the index.

Token: read from /workspaces/openai-cookbook/ana.txt (override with
UPSTOX_TOKEN_FILE) into the process environment only. It is never printed,
logged, written to disk, or included in any artifact.

Outputs (reports/NIFTY_OPEN_CLOSE_EDA/data/):
  minute_1m.parquet   session-pinned IST 1m index bars + derived fields
  bars_1h.parquet     session-aligned hourly candles (09:15-aligned buckets)
  futures_1m.parquet  live-contract futures 1m bars (volume supplement)
  manifest.json       source / window / stitching / counts (no secrets)

Session pinning: bars are grouped by IST session date and restricted to
09:15 <= t < 15:30 IST (after-hours/pre-open bars excluded). Hourly buckets
align to 09:15 (09:15, 10:15, 11:15, 12:15, 13:15, 14:15 full hours, plus the
15:15 partial 15-minute bucket, flagged).
"""

import gzip
import io
import json
import os
import re
import urllib.parse
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pandas as pd
import requests

ROOT = Path(__file__).resolve().parents[2]
OUT_DIR = ROOT / "reports" / "NIFTY_OPEN_CLOSE_EDA" / "data"
IST = "Asia/Kolkata"
SESSION_START_MIN = 9 * 60 + 15   # 09:15 IST
SESSION_END_MIN = 15 * 60 + 30    # 15:30 IST (exclusive)
WINDOW_END = "2026-12-16"
WINDOW_DAYS = 380                 # ~240 trading sessions after holidays/gaps


def load_token() -> str:
    """Read the analytics token in-process only; never log or return it to disk."""
    env = os.environ.get("UPSTOX_ANALYTICS_TOKEN", "").strip()
    if env:
        return env
    path = Path(os.environ.get("UPSTOX_TOKEN_FILE", "/workspaces/openai-cookbook/ana.txt"))
    text = path.read_text(encoding="utf-8")
    chunks = re.findall(r"[A-Za-z0-9_\-\.]{20,}", text)
    token = max(chunks, key=len) if chunks else text.strip().split()[0]
    os.environ["UPSTOX_ANALYTICS_TOKEN"] = token
    return token


def fetch_candles(token: str, instrument_key: str, to_date: str, from_date: str) -> pd.DataFrame:
    """One Upstox V3 historical-candle call (<=30 calendar days for 1m)."""
    enc = urllib.parse.quote(instrument_key, safe="")
    url = f"https://api.upstox.com/v3/historical-candle/{enc}/minutes/1/{to_date}/{from_date}"
    resp = requests.get(url, headers={"Authorization": f"Bearer {token}", "Accept": "application/json"}, timeout=90)
    resp.raise_for_status()
    payload = resp.json()
    candles = ((payload.get("data") or {}).get("candles") or [])
    if not candles:
        return pd.DataFrame(columns=["open", "high", "low", "close", "volume", "oi"])
    df = pd.DataFrame(candles, columns=["ts", "open", "high", "low", "close", "volume", "oi"])
    df["ts"] = pd.to_datetime(df["ts"], utc=True)
    df = df.set_index("ts").sort_index()
    for col in ("open", "high", "low", "close", "volume", "oi"):
        df[col] = pd.to_numeric(df[col], errors="coerce")
    return df


def fetch_intraday_today(token: str, instrument_key: str) -> pd.DataFrame:
    """Today's intraday candles (historical endpoint lags the current session)."""
    enc = urllib.parse.quote(instrument_key, safe="")
    url = f"https://api.upstox.com/v3/historical-candle/intraday/{enc}/minutes/1"
    resp = requests.get(url, headers={"Authorization": f"Bearer {token}", "Accept": "application/json"}, timeout=90)
    resp.raise_for_status()
    candles = ((resp.json().get("data") or {}).get("candles") or [])
    if not candles:
        return pd.DataFrame(columns=["open", "high", "low", "close", "volume", "oi"])
    df = pd.DataFrame(candles, columns=["ts", "open", "high", "low", "close", "volume", "oi"])
    df["ts"] = pd.to_datetime(df["ts"], utc=True)
    df = df.set_index("ts").sort_index()
    for col in ("open", "high", "low", "close", "volume", "oi"):
        df[col] = pd.to_numeric(df[col], errors="coerce")
    return df


def fetch_window(token: str, instrument_key: str, start: str, end: str) -> pd.DataFrame:
    """Fetch [start, end] in 30-day chunks and concatenate (deduped, sorted)."""
    parts = []
    cur = datetime.strptime(start, "%Y-%m-%d").date()
    end_d = datetime.strptime(end, "%Y-%m-%d").date()
    while cur <= end_d:
        chunk_end = min(cur + timedelta(days=29), end_d)
        part = fetch_candles(token, instrument_key, chunk_end.isoformat(), cur.isoformat())
        if not part.empty:
            parts.append(part)
        cur = chunk_end + timedelta(days=1)
    if not parts:
        return pd.DataFrame(columns=["open", "high", "low", "close", "volume", "oi"])
    out = pd.concat(parts)
    out = out[~out.index.duplicated(keep="last")].sort_index()
    return out


def session_pin(df: pd.DataFrame) -> pd.DataFrame:
    """Restrict to 09:15 <= IST < 15:30 and add session/minute-of-hour fields."""
    if df.empty:
        return df
    ist = df.index.tz_convert(IST)
    mins = ist.hour * 60 + ist.minute
    keep = (mins >= SESSION_START_MIN) & (mins < SESSION_END_MIN)
    out = df.loc[keep].copy()
    ist = out.index.tz_convert(IST)
    out["session"] = ist.date
    out["ist_min"] = ist.hour * 60 + ist.minute
    out["m"] = out["ist_min"] - SESSION_START_MIN          # minutes since 09:15
    out["bucket"] = out["m"] // 60                           # 0..6 (6 = 15:15 partial)
    out["minute_of_hour"] = out["m"] % 60
    out["range_pts"] = out["high"] - out["low"]
    return out


def build_hourly(minute: pd.DataFrame) -> pd.DataFrame:
    """Canonical hourly candles aligned to 09:15, with next-bar fields."""
    g = minute.groupby(["session", "bucket"])
    bars = g.agg(
        o=("open", "first"), h=("high", "max"), l=("low", "min"), c=("close", "last"),
        volume=("volume", "sum"), range_sum=("range_pts", "sum"), n1m=("close", "size"),
    ).reset_index()
    bars["bucket_start"] = bars["bucket"].map(lambda b: f"{9 + b:02d}:15" if b < 6 else "15:15")
    bars["is_partial"] = (bars["bucket"] == 6).astype(int)
    bars["range_bp"] = (bars["h"] / bars["l"]).pipe(lambda s: (s.round(10) - 1) * 10000) if False else \
        bars.apply(lambda r: (r["h"] / r["l"] - 1) * 10000, axis=1)
    bars["body_bp"] = bars.apply(lambda r: (r["c"] / r["o"] - 1) * 10000, axis=1)
    bars = bars.sort_values(["session", "bucket"]).reset_index(drop=True)
    bars["has_next"] = 0
    m = (bars["session"].astype(str) == bars["session"].shift(-1).astype(str)) & \
        (bars["bucket"] == bars["bucket"].shift(-1) - 1)
    bars.loc[m, "has_next"] = 1
    return bars


def live_futures_contract() -> dict | None:
    """Nearest live NIFTY FUT contract from the public instruments master."""
    url = "https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz"
    resp = requests.get(url, timeout=90)
    resp.raise_for_status()
    data = json.loads(gzip.GzipFile(fileobj=io.BytesIO(resp.content)).read())
    today = date.today().isoformat()
    rows = []
    for d in data:
        if d.get("segment") == "NSE_FO" and d.get("instrument_type") == "FUT" and d.get("name") == "NIFTY":
            exp = datetime.fromtimestamp(d["expiry"] / 1000, tz=timezone.utc).strftime("%Y-%m-%d")
            rows.append({"expiry": exp, "trading_symbol": d.get("trading_symbol"), "instrument_key": d.get("instrument_key")})
    future_rows = sorted([r for r in rows if r["expiry"] >= today], key=lambda r: r["expiry"])
    return future_rows[0] if future_rows else None


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    token = load_token()
    end_d = datetime.strptime(WINDOW_END, "%Y-%m-%d").date()
    start_d = end_d - timedelta(days=WINDOW_DAYS)

    # NIFTY index key via the repo's static map (public identifier, not a secret).
    import sys
    sys.path.insert(0, str(ROOT))
    from chart_patterns.indices import INDEX_KEYS
    index_key = INDEX_KEYS["NIFTY"]

    raw = fetch_window(token, index_key, start_d.isoformat(), WINDOW_END)
    # Historical candles lag the current session; merge today's intraday bars
    # so a same-day rebuild includes the (complete) current session.
    today_ist = datetime.now(tz=timezone.utc).astimezone().date().isoformat()
    if WINDOW_END >= today_ist:
        try:
            intra = fetch_intraday_today(token, index_key)
            if not intra.empty:
                raw = pd.concat([raw, intra])
                raw = raw[~raw.index.duplicated(keep="last")].sort_index()
        except Exception as exc:  # keep historical-only dataset on failure
            print(f"WARNING intraday fetch failed: {type(exc).__name__}")
    minute = session_pin(raw)
    minute = minute.reset_index().rename(columns={"index": "ts"}).set_index("ts")

    # Live futures contract supplement (true volume; short history by construction).
    fut = live_futures_contract()
    fut_minute = pd.DataFrame()
    fut_info = None
    if fut:
        fut_start = (datetime.strptime(fut["expiry"], "%Y-%m-%d").date() - timedelta(days=45)).isoformat()
        fut_start = max(fut_start, start_d.isoformat())
        fut_raw = fetch_window(token, fut["instrument_key"], fut_start, WINDOW_END)
        if WINDOW_END >= today_ist:
            try:
                fut_intra = fetch_intraday_today(token, fut["instrument_key"])
                if not fut_intra.empty:
                    fut_raw = pd.concat([fut_raw, fut_intra])
                    fut_raw = fut_raw[~fut_raw.index.duplicated(keep="last")].sort_index()
            except Exception as exc:
                print(f"WARNING futures intraday fetch failed: {type(exc).__name__}")
        if not fut_raw.empty:
            fut_minute = session_pin(fut_raw)
            fut_info = {"trading_symbol": fut["trading_symbol"], "expiry": fut["expiry"],
                        "fetch_from": fut_start, "fetch_to": WINDOW_END,
                        "bars": int(len(fut_minute)),
                        "sessions": int(fut_minute["session"].nunique()) if len(fut_minute) else 0}

    hourly = build_hourly(minute.reset_index()) if len(minute) else pd.DataFrame()

    # Cache as parquet when an engine exists, else pickle (this venv has no
    # pyarrow/fastparquet and PyPI is unreachable from here). The builder
    # reads either; the format actually written is recorded in the manifest.
    cache_fmt = "pickle"
    try:
        minute.to_parquet(OUT_DIR / "minute_1m.parquet")
        if len(fut_minute):
            fut_minute.reset_index().rename(columns={"index": "ts"}).set_index("ts").to_parquet(OUT_DIR / "futures_1m.parquet")
        hourly.to_parquet(OUT_DIR / "bars_1h.parquet")
        cache_fmt = "parquet"
    except ImportError:
        minute.to_pickle(OUT_DIR / "minute_1m.pkl")
        if len(fut_minute):
            fut_minute.reset_index().rename(columns={"index": "ts"}).set_index("ts").to_pickle(OUT_DIR / "futures_1m.pkl")
        hourly.to_pickle(OUT_DIR / "bars_1h.pkl")

    sessions = sorted(minute["session"].unique().tolist()) if len(minute) else []
    manifest = {
        "source": "Upstox V3 historical-candle minutes/1 — NIFTY index (headline, points-only; volume=0 on index candles)",
        "futures_note": "Upstox futures 1m history for past expiries is not obtainable: the public instruments master "
                        "and /v2/instruments/search expose only live expiries and past contract keys are not "
                        "discoverable; yfinance NIFTY=F returns no data in this environment. The live contract "
                        "is cached separately as a labelled volume supplement.",
        "instrument": "NIFTY index (NSE_INDEX) for the headline; nearest live NIFTY FUT contract for the supplement",
        "window_requested": [start_d.isoformat(), WINDOW_END],
        "window_actual": [str(minute.index.min()) if len(minute) else None, str(minute.index.max()) if len(minute) else None],
        "timezone": IST,
        "session_definition": "IST session date; bars restricted to 09:15 <= t < 15:30 IST",
        "hourly_buckets_ist": ["09:15", "10:15", "11:15", "12:15", "13:15", "14:15", "15:15 (partial, 15 min)"],
        "futures_stitching": "No stitching in the headline (single index series). Futures supplement is a single "
                             "live contract with no roll; its history starts at listing after the prior expiry.",
        "cache_format": cache_fmt,
        "minute_bars": int(len(minute)),
        "sessions": int(minute["session"].nunique()) if len(minute) else 0,
        "session_dates": [str(s) for s in sessions],
        "bars_1h": int(len(hourly)),
        "futures_supplement": fut_info,
    }
    (OUT_DIR / "manifest.json").write_text(json.dumps(manifest, indent=2))
    print(json.dumps({k: v for k, v in manifest.items() if k != "session_dates"}, indent=2))
    print(f"sessions detail: n={len(sessions)} first={sessions[0] if sessions else None} last={sessions[-1] if sessions else None}")


if __name__ == "__main__":
    main()
