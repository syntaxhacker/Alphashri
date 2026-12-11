"""Canonical 52W range lookups: bulk Redis cache overlaid with LevelBook rows.

The batch writes one bulk key (``keys.BULK``) only, so a single-symbol lookup
reads that payload rather than a per-symbol key. The bulk snapshot is a cache:
it is refreshed by the ranges batch/sync, but a LevelBook import rewrites the
``*_52w`` DB columns without touching Redis, so ``load_all_52w_ranges`` overlays
DB rows whose stamp is at least the bulk entry's (plus DB-only symbols) on top
of the bulk — the DB is the source of truth and the bulk must never shadow
newer rows. The DB fallback reads the four ``*_52w`` columns on the
``stock_level_book`` ``1D`` row directly.
"""
import math

from db.database import SessionLocal
from db.models.level_book import StockLevelBook

from .keys import BULK


def sanitize_entry(info) -> dict | None:
    """Return {high, low, close[, days_ago][, updated_at]} or None when unusable.

    ``days_ago`` is calendar days since the last touch (one unit end-to-end),
    never trading bars.
    """
    if not isinstance(info, dict):
        return None
    out = {}
    for key in ("high", "low", "close"):
        val = info.get(key)
        if val is None:
            return None
        try:
            fval = float(val)
        except (TypeError, ValueError):
            return None
        if not math.isfinite(fval):
            return None
        out[key] = fval
    days = info.get("days_ago")
    if days is not None:
        try:
            out["days_ago"] = max(0, int(days))
        except (TypeError, ValueError):
            pass
    ts = info.get("updated_at")
    if isinstance(ts, str) and ts:
        out["updated_at"] = ts
    elif hasattr(ts, "isoformat"):
        out["updated_at"] = ts.isoformat()
    return out


def sanitize_bulk(data: dict) -> dict:
    if not isinstance(data, dict):
        return {}
    return {
        symbol: entry
        for symbol, info in data.items()
        if (entry := sanitize_entry(info)) is not None
    }


# Kept as aliases for callers that still use the private names.
_sanitize_52w_range_entry = sanitize_entry
_sanitize_52w_ranges_bulk = sanitize_bulk


def _populated_1d(query):
    """Restrict a ``StockLevelBook`` query to complete 52W ``1D`` rows."""
    return query.filter(
        StockLevelBook.timeframe == "1D",
        StockLevelBook.high_52w.isnot(None),
        StockLevelBook.low_52w.isnot(None),
        StockLevelBook.close_52w.isnot(None),
    )


def _updated_at(computed_at, updated_at):
    """Mirror the old view's COALESCE(computed_at, updated_at) stamp."""
    return computed_at or updated_at


def _sanitize_db_row(row) -> dict | None:
    return sanitize_entry(
        {
            "high": row.high_52w,
            "low": row.low_52w,
            "close": row.close_52w,
            "days_ago": row.days_ago_52w,
            "updated_at": _updated_at(
                getattr(row, "computed_at", None), getattr(row, "updated_at", None)
            ),
        }
    )


def get_52w_range(symbol: str) -> dict | None:
    """Read the bulk cache entry for one symbol, then fall back to its LevelBook row."""
    from cache.redis_client import cache_get

    bulk = cache_get(BULK)
    if isinstance(bulk, dict) and symbol in bulk:
        entry = sanitize_entry(bulk[symbol])
        if entry is not None:
            return entry

    db = SessionLocal()
    try:
        row = _populated_1d(
            db.query(StockLevelBook).filter(StockLevelBook.symbol == symbol)
        ).first()
        if row is None:
            return None
        return _sanitize_db_row(row)
    finally:
        db.close()


def _load_db_ranges() -> dict[str, dict]:
    """Every complete 52W LevelBook ``1D`` row, sanitized."""
    db = SessionLocal()
    try:
        rows = _populated_1d(db.query(StockLevelBook)).all()
        return {
            row.symbol: entry
            for row in rows
            if (entry := _sanitize_db_row(row)) is not None
        }
    finally:
        db.close()


def _stamp(entry: dict) -> str:
    return str(entry.get("updated_at") or "")


def load_all_52w_ranges() -> dict[str, dict]:
    """Bulk Redis key 52w_range:all overlaid with every complete LevelBook row.

    The bulk snapshot alone is not authoritative: a LevelBook import rewrites
    the DB ``*_52w`` columns (stamping every row) without refreshing Redis, so
    returning the bulk wholesale silently drops DB-only symbols and serves
    stale values for refreshed ones — the 52W-high skeleton then misses
    symbols that exist in the DB. The DB is the source of truth: a DB row wins
    whenever its stamp is at least the bulk entry's (or the bulk entry has no
    stamp), DB-only symbols are included, and bulk-only symbols are retained
    (they can carry batch-computed ranges with no complete DB row). If the DB
    read fails and a bulk snapshot exists, the bulk is served as before.
    """
    from cache.redis_client import cache_get

    bulk = cache_get(BULK)
    clean = sanitize_bulk(bulk) if isinstance(bulk, dict) and bulk else {}
    try:
        db_ranges = _load_db_ranges()
    except Exception:
        if clean:
            return clean
        raise
    if not clean:
        return db_ranges

    merged = dict(clean)
    for symbol, entry in db_ranges.items():
        current = merged.get(symbol)
        if current is None or _stamp(entry) >= _stamp(current):
            merged[symbol] = entry
    return merged


__all__ = ["sanitize_entry", "sanitize_bulk", "get_52w_range", "load_all_52w_ranges"]
