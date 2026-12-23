import json
import pickle
import re
import shutil
import time
from datetime import datetime, timedelta
from pathlib import Path

CACHE_DIR = Path(__file__).parent.parent.parent / "experiments" / "data" / "chart_cache"
TODAY_TTL_SECONDS = 60
CACHE_RETENTION_DAYS = 7

# ASCII-only on purpose: `\d` would also accept unicode digits, and the symbol
# charset must not smuggle separators, NULs or non-ASCII lookalikes into a path.
_DATE_SEGMENT_RE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
_NAME_SEGMENT_RE = re.compile(r"[A-Za-z0-9._-]+")


def validate_date_param(value: str, field: str = "date") -> str:
    """Return ``value`` if it is a strict ``YYYY-MM-DD`` calendar date.

    Raises ``ValueError`` otherwise. Shared with the chart route so neither the
    endpoint nor the cache ever builds a path from a malformed date.
    """
    if not isinstance(value, str) or not _DATE_SEGMENT_RE.fullmatch(value):
        raise ValueError(f"invalid {field}: expected YYYY-MM-DD")
    try:
        datetime.strptime(value, "%Y-%m-%d")
    except ValueError as exc:
        raise ValueError(f"invalid {field}: expected YYYY-MM-DD") from exc
    return value


def _validate_name_segment(value: str, field: str) -> str:
    """Validate a symbol/timeframe path segment.

    Only ASCII letters, digits, ``.``, ``_`` and ``-`` are allowed, and ``..``
    is rejected outright so a segment can never act as a traversal.
    """
    if not isinstance(value, str) or not _NAME_SEGMENT_RE.fullmatch(value):
        raise ValueError(f"invalid {field}")
    if ".." in value or not value.strip("."):
        raise ValueError(f"invalid {field}")
    return value


def _cache_path(symbol: str, date: str, timeframe: str = None, from_date: str = None) -> Path:
    """Build the validated path for one candle cache file.

    Every user-controlled segment is validated first, then the final path is
    resolved and required to stay under ``CACHE_DIR``. Traversal payloads
    (``../``, absolute paths, NUL, unicode, ...) raise ``ValueError`` before any
    file is opened.
    """
    date = validate_date_param(date, "date")
    from_date = (from_date or None)
    if from_date is not None:
        from_date = validate_date_param(from_date, "from_date")
    timeframe = (timeframe or None)
    if timeframe is not None:
        timeframe = _validate_name_segment(timeframe, "timeframe")
    symbol = _validate_name_segment(symbol, "symbol")

    parts = [part for part in (from_date, symbol.upper(), timeframe) if part]
    root = CACHE_DIR.resolve()
    path = (CACHE_DIR / date / ("_".join(parts) + ".pkl")).resolve()
    if not path.is_relative_to(root):
        raise ValueError("cache path escapes the chart cache directory")
    return path


def _is_today(date: str) -> bool:
    import config
    return date == datetime.now(config.IST).strftime('%Y-%m-%d')


def _get_meta_path(path: Path) -> Path:
    return path.with_suffix('.meta')


def _meta_path(path: Path) -> Path | None:
    """Meta path for a cache file, or None when it would escape CACHE_DIR.

    The meta sidecar is opened separately from the pickle, so it gets the same
    containment guarantee (a symlinked ``.meta`` must not read/write outside).
    """
    try:
        meta = _get_meta_path(path).resolve()
        if not meta.is_relative_to(CACHE_DIR.resolve()):
            return None
        return meta
    except Exception:
        return None


def _read_meta(path: Path) -> dict:
    meta = _meta_path(path)
    if meta is None:
        return {}
    try:
        with open(meta, "r") as f:
            return json.load(f)
    except Exception:
        return {}


def _write_meta(path: Path) -> None:
    meta = _meta_path(path)
    if meta is None:
        return
    try:
        with open(meta, "w") as f:
            json.dump({"ts": time.time()}, f)
    except Exception:
        pass


def _prune_old_cache_dirs(keep_date: str | None = None) -> None:
    """Best-effort eviction of chart cache date dirs older than CACHE_RETENTION_DAYS.

    Never deletes today's dir. Only removes directories whose names parse as
    YYYY-MM-DD and are strictly older than the retention window.
    """
    try:
        import config
        today = datetime.now(config.IST).date()
        cutoff = today - timedelta(days=CACHE_RETENTION_DAYS)
    except Exception:
        return

    try:
        entries = list(CACHE_DIR.iterdir())
    except Exception:
        return

    for entry in entries:
        if not entry.is_dir():
            continue
        if keep_date and entry.name == keep_date:
            continue
        try:
            entry_date = datetime.strptime(entry.name, "%Y-%m-%d").date()
        except ValueError:
            continue
        if entry_date >= today:
            # Never delete today's dir (or future-dated dirs).
            continue
        if entry_date < cutoff:
            try:
                shutil.rmtree(entry)
            except Exception:
                pass


def get_cached_candles(symbol: str, date: str, timeframe: str = None, from_date: str = None) -> "tuple[pd.DataFrame | None, bool]":
    import pandas as pd

    try:
        path = _cache_path(symbol, date, timeframe, from_date)
    except ValueError:
        # Invalid key: treat as a miss, never touch the filesystem.
        return None, False
    if not path.is_file():
        return None, False
    try:
        with open(path, "rb") as f:
            df = pickle.load(f)
        if not isinstance(df, pd.DataFrame) or df.empty:
            return None, False
        if _is_today(date):
            meta = _read_meta(path)
            if time.time() - meta.get("ts", 0) > TODAY_TTL_SECONDS:
                return None, False
        return df, True
    except Exception:
        return None, False


def save_cached_candles(symbol: str, date: str, df: "pd.DataFrame", timeframe: str = None, from_date: str = None) -> None:
    if df is None or df.empty:
        return
    try:
        path = _cache_path(symbol, date, timeframe, from_date)
    except ValueError:
        # Invalid key: refuse to write anywhere.
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    # Re-check after mkdir: an existing symlinked date dir must not redirect
    # the write outside the cache root.
    root = CACHE_DIR.resolve()
    path = path.resolve()
    if not path.is_relative_to(root):
        return
    with open(path, "wb") as f:
        pickle.dump(df, f)
    if _is_today(date):
        _write_meta(path)
    _prune_old_cache_dirs(keep_date=date)
