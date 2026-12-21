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

Incremental by design: an existing cache is loaded first and only the missing
ranges are fetched (30-day chunks, paced), so a refresh extends the window
instead of refetching it. Fetched data is validated (dedupe/sort, session pin,
>=360-bar completeness rule) and written atomically; on a fetch failure or when
no new complete session arrives the existing cache is left untouched.
"""

import gzip
import io
import json
import os
import re
import time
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
# Earliest history to keep in the cache. Upstox serves NIFTY index 1m bars at
# least back to 2023; 2024-01-01 bounds the crawl (~25 paced 30-day requests)
# while tripling the sample. Override with NIFTY_HISTORY_START.
HISTORY_START = os.environ.get("NIFTY_HISTORY_START", "2024-01-01")
# Latest date to request. The historical endpoint lags the live session; the
# intraday endpoint covers today, and incomplete sessions are dropped below.
WINDOW_END = os.environ.get("NIFTY_WINDOW_END") or date.today().isoformat()
CHUNK_DAYS = 30
MIN_SESSION_BARS = 360            # 09:15-15:30 has 375 one-minute bars
REQUEST_PAUSE_SEC = float(os.environ.get("NIFTY_FETCH_PAUSE_SEC", "1.0"))
MAX_EMPTY_WINDOWS = 2             # consecutive empty chunks = start of history
RAW_COLS = ["open", "high", "low", "close", "volume", "oi"]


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
    for col in RAW_COLS:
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
    for col in RAW_COLS:
        df[col] = pd.to_numeric(df[col], errors="coerce")
    return df


def fetch_range(token: str, instrument_key: str, start: date, end: date) -> tuple[pd.DataFrame, dict]:
    """Fetch [start, end] in 30-day chunks, paced, stopping on fatal API errors.

    Returns the concatenated raw candles plus a small fetch log for the
    manifest (no secrets). Consecutive empty chunks mean the history boundary
    was reached. A 400 on a wide window is retried as two halves (Upstox
    rejects some exact ranges while their sub-ranges serve fine); auth, rate
    limit and server errors stop the crawl and keep what succeeded.
    """
    parts: list[pd.DataFrame] = []
    log = {"requested_from": start.isoformat(), "requested_to": end.isoformat(),
           "chunks": 0, "chunks_with_data": 0, "empty_chunks": 0, "split_retries": 0,
           "failed_windows": [], "stopped_reason": None}
    queue = [(start, end)]
    consecutive_empty = 0
    while queue:
        win_start, win_end = queue.pop(0)
        try:
            part = fetch_candles(token, instrument_key, win_end.isoformat(), win_start.isoformat())
        except requests.HTTPError as exc:
            status = getattr(exc.response, "status_code", "?")
            span = (win_end - win_start).days
            if status == 400 and span > 7:
                mid = win_start + timedelta(days=span // 2)
                queue[:0] = [(win_start, mid), (mid + timedelta(days=1), win_end)]
                log["split_retries"] += 1
                time.sleep(REQUEST_PAUSE_SEC)
                continue
            log["failed_windows"].append({"from": win_start.isoformat(), "to": win_end.isoformat(), "status": status})
            if status in (401, 403, 429) or (isinstance(status, int) and status >= 500):
                log["stopped_reason"] = f"http_{status}"
                break
            continue
        except requests.RequestException as exc:
            log["stopped_reason"] = f"request_error_{type(exc).__name__}"
            break
        log["chunks"] += 1
        if part.empty:
            consecutive_empty += 1
            log["empty_chunks"] += 1
            if consecutive_empty >= MAX_EMPTY_WINDOWS:
                log["stopped_reason"] = "history_boundary"
                break
        else:
            consecutive_empty = 0
            log["chunks_with_data"] += 1
            parts.append(part)
        if queue:
            time.sleep(REQUEST_PAUSE_SEC)
    if not parts:
        return pd.DataFrame(columns=RAW_COLS), log
    out = pd.concat(parts)
    out = out[~out.index.duplicated(keep="last")].sort_index()
    return out, log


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


def complete_sessions(pinned: pd.DataFrame) -> tuple[pd.DataFrame, dict]:
    """Keep sessions with >=360 in-session bars; return the frame and drops."""
    if pinned.empty:
        return pinned, {}
    counts = pinned.groupby("session").size()
    keep = counts[counts >= MIN_SESSION_BARS].index
    dropped = {str(d): int(n) for d, n in counts[counts < MIN_SESSION_BARS].items()}
    return pinned[pinned["session"].isin(keep)].copy(), dropped


def build_hourly(minute: pd.DataFrame) -> pd.DataFrame:
    """Canonical hourly candles aligned to 09:15, with next-bar fields."""
    g = minute.groupby(["session", "bucket"])
    bars = g.agg(
        o=("open", "first"), h=("high", "max"), l=("low", "min"), c=("close", "last"),
        volume=("volume", "sum"), range_sum=("range_pts", "sum"), n1m=("close", "size"),
    ).reset_index()
    bars["bucket_start"] = bars["bucket"].map(lambda b: f"{9 + b:02d}:15" if b < 6 else "15:15")
    bars["is_partial"] = (bars["bucket"] == 6).astype(int)
    bars["range_bp"] = (bars["h"] / bars["l"] - 1) * 10000
    bars["body_bp"] = (bars["c"] / bars["o"] - 1) * 10000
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


def missing_segments(session_dates: list[date], history_start: date, end: date,
                     gap_days: int = 7) -> list[tuple[date, date]]:
    """Ranges to fetch: the requested edges plus any suspicious interior gap.

    A gap of more than ``gap_days`` calendar days between consecutive cached
    sessions is treated as missing data (NSE never closes for a full week).
    Segments overlap the known sessions on both sides; dedupe keeps the fresh
    bars.
    """
    if not session_dates:
        return [(history_start, end)]
    dates = sorted(session_dates)
    segments: list[tuple[date, date]] = []
    if history_start < dates[0]:
        segments.append((history_start, dates[0]))
    for prev, nxt in zip(dates, dates[1:]):
        if (nxt - prev).days > gap_days:
            segments.append((prev, nxt))
    if dates[-1] < end:
        segments.append((dates[-1], end))
    return segments


def load_cache(stem: str) -> pd.DataFrame:
    for ext, reader in [("parquet", pd.read_parquet), ("pkl", pd.read_pickle)]:
        path = OUT_DIR / f"{stem}.{ext}"
        if path.exists():
            return reader(path)
    return pd.DataFrame()


def atomic_write(df: pd.DataFrame, path: Path, fmt: str) -> None:
    tmp = path.with_name(path.name + ".tmp")
    if fmt == "parquet":
        df.to_parquet(tmp)
    else:
        df.to_pickle(tmp)
    os.replace(tmp, path)


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    token = load_token()
    end_d = datetime.strptime(WINDOW_END, "%Y-%m-%d").date()
    history_start = datetime.strptime(HISTORY_START, "%Y-%m-%d").date()
    today_ist = datetime.now(tz=timezone.utc).astimezone().date()

    # NIFTY index key via the repo's static map (public identifier, not a secret).
    import sys
    sys.path.insert(0, str(ROOT))
    from chart_patterns.indices import INDEX_KEYS
    index_key = INDEX_KEYS["NIFTY"]

    existing = load_cache("minute_1m")
    if not existing.empty:
        existing = existing[~existing.index.duplicated(keep="last")].sort_index()
        existing_sessions = sorted(pd.to_datetime(existing["session"]).dt.date.unique().tolist())
    else:
        existing_sessions = []

    # Only fetch the missing ranges (edges + interior gaps); overlap the known
    # sessions so a partial last session is refreshed into a complete one.
    segments = missing_segments(existing_sessions, history_start, end_d)

    parts: list[pd.DataFrame] = []
    fetch_logs = []
    for seg_start, seg_end in segments:
        part, log = fetch_range(token, index_key, seg_start, seg_end)
        fetch_logs.append(log)
        if not part.empty:
            parts.append(part)

    # Historical candles lag the current session; merge today's intraday bars
    # so a same-day rebuild includes the (complete) current session. Incomplete
    # sessions are dropped by the completeness rule below either way.
    intraday_note = None
    if end_d >= today_ist:
        try:
            intra = fetch_intraday_today(token, index_key)
            if not intra.empty:
                parts.append(intra)
                intraday_note = {"bars": int(len(intra)), "merged": True}
            else:
                intraday_note = {"bars": 0, "merged": False}
        except Exception as exc:  # keep historical-only dataset on failure
            intraday_note = {"bars": 0, "merged": False, "error": type(exc).__name__}

    if not parts and existing.empty:
        print("no data fetched and no existing cache; nothing written")
        return

    frames = ([existing[RAW_COLS]] if not existing.empty else []) + parts
    raw = pd.concat(frames)
    raw = raw[~raw.index.duplicated(keep="last")].sort_index()
    raw = raw.dropna(subset=["open", "high", "low", "close"])
    pinned = session_pin(raw)
    minute, dropped = complete_sessions(pinned)

    if minute.empty:
        print("no complete sessions after validation; existing cache preserved")
        return
    minute = minute.reset_index().rename(columns={"index": "ts"}).set_index("ts")

    old_complete = set()
    if not existing.empty:
        old_pinned, _ = complete_sessions(existing)
        old_complete = set(pd.to_datetime(old_pinned["session"]).dt.date.unique().tolist())
    new_complete = set(pd.to_datetime(minute["session"]).dt.date.unique().tolist())
    added = sorted(new_complete - old_complete)
    if old_complete and not added:
        print(f"no new complete sessions (have {len(old_complete)}); existing cache preserved")
        return

    hourly = build_hourly(minute.reset_index())

    # Live futures contract supplement (true volume; short history by construction).
    fut_info = None
    fut_error = None
    fut_file = None
    try:
        fut = live_futures_contract()
        if fut:
            fut_start = (datetime.strptime(fut["expiry"], "%Y-%m-%d").date() - timedelta(days=45)).isoformat()
            fut_start = max(fut_start, history_start.isoformat())
            fut_raw, _ = fetch_range(token, fut["instrument_key"], datetime.strptime(fut_start, "%Y-%m-%d").date(), min(end_d, today_ist))
            if end_d >= today_ist:
                try:
                    fut_intra = fetch_intraday_today(token, fut["instrument_key"])
                    if not fut_intra.empty:
                        fut_raw = pd.concat([fut_raw, fut_intra]) if not fut_raw.empty else fut_intra
                except Exception:
                    pass
            if not fut_raw.empty:
                fut_raw = fut_raw[~fut_raw.index.duplicated(keep="last")].sort_index()
                fut_minute = session_pin(fut_raw)
                fut_minute, fut_dropped = complete_sessions(fut_minute)
                prev = load_cache("futures_1m")
                prev_info = json.loads((OUT_DIR / "manifest.json").read_text()).get("futures_supplement") or {}
                if not prev.empty and prev_info.get("trading_symbol") == fut["trading_symbol"]:
                    prev_raw = prev[RAW_COLS] if set(RAW_COLS) <= set(prev.columns) else prev[[c for c in RAW_COLS if c in prev.columns]]
                    merged = pd.concat([prev_raw, fut_minute[RAW_COLS]])
                    merged = merged[~merged.index.duplicated(keep="last")].sort_index()
                    fut_minute = session_pin(merged)
                    fut_minute, fut_dropped = complete_sessions(fut_minute)
                fut_file = fut_minute.reset_index().rename(columns={"index": "ts"}).set_index("ts")
                fut_info = {"trading_symbol": fut["trading_symbol"], "expiry": fut["expiry"],
                            "fetch_from": fut_start, "fetch_to": min(end_d, today_ist).isoformat(),
                            "bars": int(len(fut_minute)),
                            "sessions": int(fut_minute["session"].nunique()) if len(fut_minute) else 0,
                            "dropped_incomplete_sessions": fut_dropped}
    except Exception as exc:
        fut_error = f"{type(exc).__name__}"
        fut_info = json.loads((OUT_DIR / "manifest.json").read_text()).get("futures_supplement")

    # Cache as parquet when an engine exists, else pickle (this venv has no
    # pyarrow/fastparquet and PyPI is unreachable from here). The builder
    # reads either; the format actually written is recorded in the manifest.
    existing_fmt = "parquet" if (OUT_DIR / "minute_1m.parquet").exists() else "pickle"
    cache_fmt = "pickle"
    try:
        if existing_fmt == "parquet":
            atomic_write(minute, OUT_DIR / "minute_1m.parquet", "parquet")
            if fut_file is not None and len(fut_file):
                atomic_write(fut_file, OUT_DIR / "futures_1m.parquet", "parquet")
            atomic_write(hourly, OUT_DIR / "bars_1h.parquet", "parquet")
            cache_fmt = "parquet"
        else:
            raise ImportError
    except ImportError:
        atomic_write(minute, OUT_DIR / "minute_1m.pkl", "pickle")
        if fut_file is not None and len(fut_file):
            atomic_write(fut_file, OUT_DIR / "futures_1m.pkl", "pickle")
        atomic_write(hourly, OUT_DIR / "bars_1h.pkl", "pickle")

    sessions = sorted(minute["session"].unique().tolist())
    manifest = {
        "source": "Upstox V3 historical-candle minutes/1 — NIFTY index (headline, points-only; volume=0 on index candles)",
        "futures_note": "Upstox futures 1m history for past expiries is not obtainable: the public instruments master "
                        "and /v2/instruments/search expose only live expiries and past contract keys are not "
                        "discoverable; yfinance NIFTY=F returns no data in this environment. The live contract "
                        "is cached separately as a labelled volume supplement.",
        "instrument": "NIFTY index (NSE_INDEX) for the headline; nearest live NIFTY FUT contract for the supplement",
        "window_requested": [history_start.isoformat(), WINDOW_END],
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
        "dropped_incomplete_sessions": dropped,
        "fetch_log": fetch_logs,
        "fetch_segments": [{"from": s.isoformat(), "to": e.isoformat()} for s, e in segments],
        "intraday_today": intraday_note,
        "new_complete_sessions": [str(s) for s in added],
        "bars_1h": int(len(hourly)),
        "futures_supplement": fut_info,
        "futures_refresh_error": fut_error,
    }
    tmp = OUT_DIR / "manifest.json.tmp"
    tmp.write_text(json.dumps(manifest, indent=2))
    os.replace(tmp, OUT_DIR / "manifest.json")
    print(json.dumps({k: v for k, v in manifest.items() if k not in ("session_dates", "fetch_log", "fetch_segments")}, indent=2))
    print(f"sessions detail: n={len(sessions)} first={sessions[0] if sessions else None} last={sessions[-1] if sessions else None}")


if __name__ == "__main__":
    main()
