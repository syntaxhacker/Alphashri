import json
import pickle
import shutil
import time
from datetime import datetime, timedelta
from pathlib import Path

import pandas as pd

CACHE_DIR = Path(__file__).parent.parent.parent / "experiments" / "data" / "chart_cache"
TODAY_TTL_SECONDS = 60
CACHE_RETENTION_DAYS = 7


def _is_today(date: str) -> bool:
    import config
    return date == datetime.now(config.IST).strftime('%Y-%m-%d')


def _get_meta_path(path: Path) -> Path:
    return path.with_suffix('.meta')


def _read_meta(path: Path) -> dict:
    try:
        with open(_get_meta_path(path), "r") as f:
            return json.load(f)
    except Exception:
        return {}


def _write_meta(path: Path) -> None:
    try:
        with open(_get_meta_path(path), "w") as f:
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


def get_cached_candles(symbol: str, date: str, timeframe: str = None, from_date: str = None) -> tuple[pd.DataFrame | None, bool]:
    if timeframe and from_date:
        path = CACHE_DIR / date / f"{from_date}_{symbol.upper()}_{timeframe}.pkl"
    elif timeframe:
        path = CACHE_DIR / date / f"{symbol.upper()}_{timeframe}.pkl"
    elif from_date:
        path = CACHE_DIR / date / f"{from_date}_{symbol.upper()}.pkl"
    else:
        path = CACHE_DIR / date / f"{symbol.upper()}.pkl"
    if not path.exists():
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


def save_cached_candles(symbol: str, date: str, df: pd.DataFrame, timeframe: str = None, from_date: str = None) -> None:
    if df is None or df.empty:
        return
    if timeframe and from_date:
        path = CACHE_DIR / date / f"{from_date}_{symbol.upper()}_{timeframe}.pkl"
    elif timeframe:
        path = CACHE_DIR / date / f"{symbol.upper()}_{timeframe}.pkl"
    elif from_date:
        path = CACHE_DIR / date / f"{from_date}_{symbol.upper()}.pkl"
    else:
        path = CACHE_DIR / date / f"{symbol.upper()}.pkl"
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "wb") as f:
        pickle.dump(df, f)
    if _is_today(date):
        _write_meta(path)
    _prune_old_cache_dirs(keep_date=date)
