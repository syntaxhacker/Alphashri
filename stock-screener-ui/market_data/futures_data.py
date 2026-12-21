"""Generic futures candle data for backtests (Yahoo Finance + disk cache).

This module is deliberately India-agnostic: it imports no Upstox/config module
and keeps only a local ``IST`` zone for calendar-date filtering and freshness.

Layout::

    experiments/data/futures_cache/{tf_id}/{SAFE_SYMBOL}.pkl
    experiments/data/futures_cache/{tf_id}/{SAFE_SYMBOL}.meta.json

``SAFE_SYMBOL`` upper-cases the symbol and replaces every character outside
``[A-Z0-9._-]`` with ``_`` (so ``MNQ=F`` becomes ``MNQ_F``).

Freshness: while the cached last bar is *today* (IST) the entry follows a
300 s TTL because Yahoo keeps mutating the live bar. Once the last bar is an
older, completed session the entry is pinned and reusable indefinitely.
Writes are atomic (same-directory temp file + ``os.replace``) under a per-key
lock, and an empty/partial frame is never written.

Provenance: Yahoo futures are delayed. :func:`source_meta` / :func:`frame_meta`
return the canonical ``source`` / ``as_of`` / ``delayed`` labels; consumers must
surface them instead of rendering the feed as real-time.
"""
from __future__ import annotations

import json
import logging
import os
import pickle
import re
import tempfile
import threading
import time
from datetime import date, datetime
from pathlib import Path
from typing import Optional
from zoneinfo import ZoneInfo

import pandas as pd
import yfinance as yf

logger = logging.getLogger(__name__)

IST = ZoneInfo("Asia/Kolkata")

CACHE_ROOT = (
    Path(__file__).resolve().parent.parent / "experiments" / "data" / "futures_cache"
)

#: Timeframe ids accepted by :func:`fetch_futures_frame`.
FUTURES_TIMEFRAMES = ("5m", "15m", "30m", "60m", "1D")

#: tf_id -> (Yahoo interval, Yahoo period).
PROVIDER_INTERVALS = {
    "5m": ("5m", "5d"),
    "15m": ("15m", "1mo"),
    "30m": ("30m", "1mo"),
    "60m": ("60m", "3mo"),
    "1D": ("1d", "1y"),
}
#: Explicit alias so callers can name the map by what it is.
FUTURES_PROVIDER_MAP = PROVIDER_INTERVALS

#: TTL for a cache whose last bar is still today's (IST) live bar.
TTL_SECONDS = 300.0

#: Canonical provenance for US futures: Yahoo Finance, not a real-time feed.
#: Consumers must surface :data:`DELAYED` instead of claiming live prices.
SOURCE = "yahoo"
DELAYED = True

_OHLCV = ("open", "high", "low", "close", "volume")
_SYMBOL_CLEAN_RE = re.compile(r"[^A-Z0-9._-]")

_LOCKS: dict[tuple, threading.Lock] = {}
_LOCKS_GUARD = threading.Lock()


def is_futures_symbol(symbol: str) -> bool:
    """True when the normalised symbol ends with ``=F`` (``MNQ=F``, ``NQ=F``)."""
    text = str(symbol or "").strip().upper()
    return text.endswith("=F")


def _normalise_tf(tf_id: str) -> str:
    text = str(tf_id).strip()
    if text.lower() == "1d":
        text = "1D"
    if text not in PROVIDER_INTERVALS:
        raise ValueError(
            f"unsupported futures timeframe {tf_id!r}; "
            f"expected one of {FUTURES_TIMEFRAMES}"
        )
    return text


def _safe_symbol(symbol: str) -> str:
    text = str(symbol).strip().upper()
    if not text:
        raise ValueError("futures symbol is required")
    return _SYMBOL_CLEAN_RE.sub("_", text)


def _cache_paths(symbol: str, tf_id: str) -> tuple[Path, Path]:
    safe = _safe_symbol(symbol)
    root = Path(CACHE_ROOT) / _normalise_tf(tf_id)
    return root / f"{safe}.pkl", root / f"{safe}.meta.json"


def _lock_for(key: tuple) -> threading.Lock:
    with _LOCKS_GUARD:
        lock = _LOCKS.get(key)
        if lock is None:
            lock = _LOCKS[key] = threading.Lock()
        return lock


def _atomic_write_bytes(path: Path, data: bytes) -> None:
    """Write ``data`` to ``path`` via a same-directory temp file + replace."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(
        dir=str(path.parent), prefix=".tmp-", suffix=".part"
    )
    tmp = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(str(tmp), str(path))
    except BaseException:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def _flatten_columns(columns) -> list[str]:
    """Flatten a yfinance MultiIndex to plain price-field names."""
    out: list[str] = []
    for col in columns:
        if isinstance(col, tuple):
            parts = [
                str(part).strip()
                for part in col
                if part is not None and str(part).strip()
            ]
            chosen = ""
            for part in parts:
                if part.lower() in _OHLCV:
                    chosen = part
                    break
            if not chosen:
                chosen = parts[0] if parts else ""
            out.append(chosen)
        else:
            out.append(str(col).strip())
    return out


def _normalise_frame(raw) -> Optional[pd.DataFrame]:
    """Return a clean OHLCV frame indexed by UTC timestamps, or ``None``."""
    if not isinstance(raw, pd.DataFrame) or raw.empty:
        return None
    try:
        frame = raw.copy()
        frame.columns = _flatten_columns(frame.columns)
        frame.columns = [str(col).strip().lower() for col in frame.columns]
        frame = frame.loc[:, ~pd.Index(frame.columns).duplicated()]

        for field in _OHLCV:
            if field not in frame.columns:
                frame[field] = pd.NA
        frame = frame.loc[:, list(_OHLCV)]

        for field in _OHLCV:
            frame[field] = pd.to_numeric(frame[field], errors="coerce")

        index = pd.to_datetime(frame.index, utc=True, errors="coerce")
        frame.index = pd.DatetimeIndex(index, name="timestamp")
        frame = frame.loc[~frame.index.isna()]

        frame = frame.dropna(subset=["open", "high", "low", "close"])
        if frame.empty:
            return None
        frame = frame.loc[~frame.index.duplicated(keep="last")].sort_index()
        return frame if not frame.empty else None
    except Exception:
        return None


def _last_bar_iso(frame: pd.DataFrame) -> str:
    return frame.index[-1].isoformat()


def _iso_utc(value) -> Optional[str]:
    """UTC ISO-8601 text for a timestamp-like value (``None`` when unusable)."""
    if value is None:
        return None
    try:
        stamp = pd.Timestamp(value)
        if stamp.tzinfo is None:
            stamp = stamp.tz_localize("UTC")
        else:
            stamp = stamp.tz_convert("UTC")
        return stamp.isoformat()
    except Exception:
        return None


def source_meta(as_of=None, *, delayed: bool = DELAYED) -> dict:
    """Provenance block for a futures payload.

    ``as_of`` is the newest data timestamp (UTC ISO-8601) and ``delayed`` says
    whether the feed is delayed. Yahoo futures are delayed, so callers must not
    render them as real-time.
    """
    return {"source": SOURCE, "as_of": _iso_utc(as_of), "delayed": bool(delayed)}


def frame_meta(frame: Optional[pd.DataFrame]) -> dict:
    """Provenance block for an OHLCV frame (``as_of`` = its last bar)."""
    as_of = None
    try:
        if frame is not None and len(frame.index):
            as_of = frame.index[-1]
    except Exception:
        as_of = None
    return source_meta(as_of)


def _meta_is_fresh(meta: dict, now: float) -> bool:
    """TTL for a live (today) last bar; pinned forever once a session completed."""
    last_bar = meta.get("last_bar")
    if not last_bar:
        return False
    try:
        stamp = pd.Timestamp(last_bar)
        if stamp.tzinfo is None:
            stamp = stamp.tz_localize("UTC")
        last_day = stamp.tz_convert(IST).date()
    except Exception:
        return False

    today = datetime.fromtimestamp(now, tz=IST).date()
    if last_day != today:
        # Completed session (or older): pinned, reusable.
        return True
    try:
        fetched_at = float(meta.get("fetched_at"))
    except (TypeError, ValueError):
        return False
    return (now - fetched_at) <= TTL_SECONDS


def _read_cache(symbol: str, tf_id: str, now: float) -> Optional[pd.DataFrame]:
    pkl_path, meta_path = _cache_paths(symbol, tf_id)
    try:
        if not pkl_path.exists() or not meta_path.exists():
            return None
        with open(meta_path, "r") as handle:
            meta = json.load(handle)
        if not isinstance(meta, dict) or not _meta_is_fresh(meta, now):
            return None
        with open(pkl_path, "rb") as handle:
            frame = pickle.load(handle)
        if not isinstance(frame, pd.DataFrame) or frame.empty:
            return None
        return frame
    except Exception as exc:
        logger.debug("futures cache read failed symbol=%s tf=%s: %s", symbol, tf_id, exc)
        return None


def _write_cache(
    symbol: str, tf_id: str, frame: pd.DataFrame, now: float
) -> None:
    """Atomically persist a non-empty frame plus its metadata sidecar."""
    if frame is None or frame.empty:
        return
    pkl_path, meta_path = _cache_paths(symbol, tf_id)
    last_bar = _last_bar_iso(frame)
    meta = {
        "fetched_at": now,
        "last_bar": last_bar,
        "as_of": last_bar,
        "rows": int(len(frame)),
        "source": SOURCE,
        "delayed": DELAYED,
        "symbol": str(symbol).strip().upper(),
        "tf_id": tf_id,
    }
    try:
        _atomic_write_bytes(
            pkl_path, pickle.dumps(frame, protocol=pickle.HIGHEST_PROTOCOL)
        )
        _atomic_write_bytes(meta_path, json.dumps(meta).encode())
    except Exception as exc:
        logger.warning(
            "futures cache write failed symbol=%s tf=%s: %s", symbol, tf_id, exc
        )


def _download(symbol: str, tf_id: str) -> Optional[pd.DataFrame]:
    interval, period = PROVIDER_INTERVALS[tf_id]
    try:
        raw = yf.download(
            symbol,
            period=period,
            interval=interval,
            progress=False,
            auto_adjust=False,
            prepost=False,
            threads=False,
        )
    except Exception as exc:
        logger.warning(
            "futures download failed symbol=%s tf=%s interval=%s period=%s: %s",
            symbol, tf_id, interval, period, exc,
        )
        return None
    frame = _normalise_frame(raw)
    if frame is None:
        logger.warning(
            "futures download returned no usable bars symbol=%s tf=%s "
            "interval=%s period=%s",
            symbol, tf_id, interval, period,
        )
    return frame


def _parse_date(value) -> date:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    return date.fromisoformat(str(value).strip())


def _filter_dates(
    frame: pd.DataFrame, from_day: Optional[date], to_day: Optional[date]
) -> pd.DataFrame:
    """Inclusive IST calendar-date slice; never invents a bar."""
    if from_day is None and to_day is None:
        return frame
    try:
        index = frame.index
        if not isinstance(index, pd.DatetimeIndex):
            index = pd.to_datetime(index, utc=True)
        if index.tz is None:
            index = index.tz_localize("UTC")
        else:
            index = index.tz_convert("UTC")
        days = index.tz_convert(IST).date
    except Exception:
        return frame

    mask = []
    for day in days:
        if from_day is not None and day < from_day:
            mask.append(False)
        elif to_day is not None and day > to_day:
            mask.append(False)
        else:
            mask.append(True)
    return frame.loc[mask]


def fetch_futures_frame(
    symbol: str,
    tf_id: str,
    *,
    from_date=None,
    to_date=None,
    force_refresh: bool = False,
) -> Optional[pd.DataFrame]:
    """Fetch (or load) a futures OHLCV frame for ``symbol`` / ``tf_id``.

    ``from_date`` / ``to_date`` are inclusive ``YYYY-MM-DD`` IST calendar dates
    applied to the returned frame. Returns ``None`` on provider failure or an
    empty result; a different symbol is never substituted.
    """
    tf = _normalise_tf(tf_id)
    sym = str(symbol).strip().upper()
    if not sym:
        raise ValueError("futures symbol is required")
    from_day = _parse_date(from_date) if from_date is not None else None
    to_day = _parse_date(to_date) if to_date is not None else None

    lock = _lock_for((sym, tf))
    with lock:
        now = time.time()
        if not force_refresh:
            cached = _read_cache(sym, tf, now)
            if cached is not None:
                return _filter_dates(cached, from_day, to_day)

        frame = _download(sym, tf)
        if frame is None:
            return None
        _write_cache(sym, tf, frame, now)
    return _filter_dates(frame, from_day, to_day)


def clear_futures_cache(symbol=None, tf_id=None) -> int:
    """Delete matching cache files (``.pkl`` + ``.meta.json``); return the count."""
    root = Path(CACHE_ROOT)
    try:
        if not root.exists():
            return 0
    except OSError:
        return 0

    sym_filter = None
    if symbol is not None:
        try:
            sym_filter = _safe_symbol(symbol)
        except ValueError:
            return 0

    if tf_id is None:
        tf_dirs = [path for path in root.iterdir() if path.is_dir()]
    else:
        try:
            tf_dirs = [root / _normalise_tf(tf_id)]
        except ValueError:
            return 0

    removed = 0
    for tf_dir in tf_dirs:
        try:
            if not tf_dir.is_dir():
                continue
            entries = list(tf_dir.glob("*.pkl")) + list(tf_dir.glob("*.meta.json"))
        except OSError:
            continue
        for path in entries:
            if not path.is_file():
                continue
            if sym_filter is not None:
                name = path.name
                if name.endswith(".meta.json"):
                    head = name[: -len(".meta.json")]
                else:
                    head = name[: -len(".pkl")]
                if head != sym_filter:
                    continue
            try:
                path.unlink()
                removed += 1
            except OSError:
                continue
    return removed


__all__ = [
    "IST",
    "CACHE_ROOT",
    "FUTURES_TIMEFRAMES",
    "PROVIDER_INTERVALS",
    "FUTURES_PROVIDER_MAP",
    "TTL_SECONDS",
    "SOURCE",
    "DELAYED",
    "is_futures_symbol",
    "fetch_futures_frame",
    "source_meta",
    "frame_meta",
    "clear_futures_cache",
]
