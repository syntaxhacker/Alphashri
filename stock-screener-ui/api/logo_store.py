"""Stored-logo helpers: DB access, in-process LRU, single-flight fetch."""

from __future__ import annotations

import hashlib
import re
import threading
import time
from typing import Any, Callable, Optional, Tuple

import requests
from sqlalchemy.orm import Session, sessionmaker

from db.models.stock_logo import StockLogo
from db.models.stock_symbol_logo import StockSymbolLogo

LOGO_SLUG_RE = re.compile(r"^[A-Za-z0-9-]+$")
TRADINGVIEW_LOGO_URL = "https://s3-symbol-logo.tradingview.com/{logoid}.svg"

# In-process LRU for hot logos: logoid -> (content_type, bytes).
LRU_MAX = 512
_logo_cache: dict[str, Tuple[str, bytes]] = {}
_cache_lock = threading.RLock()
_cache_order: list[str] = []

# Single-flight guards per logoid.
_fetch_locks: dict[str, threading.Lock] = {}
_fetch_locks_guard = threading.Lock()

# Bounded symbol -> logoid LRU (negative mappings cached as None).
SYMBOL_LOGO_CACHE_MAX = 2048
_symbol_logo_cache: dict[str, Optional[str]] = {}
_symbol_logo_order: list[str] = []
_symbol_logo_lock = threading.RLock()


def _touch_symbol_lru(key: str) -> None:
    try:
        _symbol_logo_order.remove(key)
    except ValueError:
        pass
    _symbol_logo_order.append(key)


def _evict_symbol_lru() -> None:
    while len(_symbol_logo_cache) > SYMBOL_LOGO_CACHE_MAX and _symbol_logo_order:
        old_key = _symbol_logo_order.pop(0)
        _symbol_logo_cache.pop(old_key, None)


def get_symbol_logoid_cached(symbol: str) -> tuple[bool, Optional[str]]:
    """Return (found_in_cache, logoid_or_None)."""
    with _symbol_logo_lock:
        if symbol in _symbol_logo_cache:
            _touch_symbol_lru(symbol)
            return True, _symbol_logo_cache[symbol]
        return False, None


def put_symbol_logoid_cached(symbol: str, logoid: Optional[str]) -> None:
    with _symbol_logo_lock:
        _symbol_logo_cache[symbol] = logoid
        _touch_symbol_lru(symbol)
        _evict_symbol_lru()


def clear_symbol_logo_cache() -> None:
    with _symbol_logo_lock:
        _symbol_logo_cache.clear()
        _symbol_logo_order.clear()


_pending_logoids: set[str] = set()
_pending_guard = threading.Lock()


def _mark_pending(logoid: str) -> None:
    with _pending_guard:
        _pending_logoids.add(logoid)


def _unmark_pending(logoid: str) -> None:
    with _pending_guard:
        _pending_logoids.discard(logoid)


def is_pending(logoid: Any) -> bool:
    if not isinstance(logoid, str):
        return False
    with _pending_guard:
        return logoid in _pending_logoids


def is_valid_logoid(logoid: Any) -> bool:
    return isinstance(logoid, str) and bool(LOGO_SLUG_RE.fullmatch(logoid))


def placeholder_svg(logoid: str) -> str:
    """Deterministic neutral SVG placeholder for a failed/unknown valid logoid."""
    slug = str(logoid).strip()
    parts = [p for p in slug.split("-") if p]
    if parts:
        initials = "".join(p[0] for p in parts[:2]).upper()
    else:
        initials = slug[:2].upper()
    if not initials:
        initials = "?"
    # Keep initials alphanumeric only.
    initials = "".join(ch for ch in initials if ch.isalnum()) or "?"
    hue = int(__import__("hashlib").sha256(slug.encode("utf-8")).hexdigest(), 16) % 360
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" '
        f'viewBox="0 0 64 64" role="img" aria-label="{initials}">'
        f'<rect width="64" height="64" rx="8" fill="hsl({hue}, 18%, 82%)" />'
        f'<text x="32" y="40" text-anchor="middle" font-family="sans-serif" '
        f'font-size="24" font-weight="600" fill="hsl({hue}, 18%, 32%)">{initials}</text>'
        f'</svg>'
    )


def _touch_lru(key: str) -> None:
    try:
        _cache_order.remove(key)
    except ValueError:
        pass
    _cache_order.append(key)


def _evict_lru() -> None:
    while len(_logo_cache) > LRU_MAX and _cache_order:
        old = _cache_order.pop(0)
        _logo_cache.pop(old, None)


def get_cached(logoid: str) -> Optional[Tuple[str, bytes]]:
    with _cache_lock:
        value = _logo_cache.get(logoid)
        if value is not None:
            _touch_lru(logoid)
        return value


def put_cached(logoid: str, content_type: str, data: bytes) -> None:
    if not isinstance(content_type, str) or not content_type.lower().startswith("image/"):
        return
    with _cache_lock:
        _logo_cache[logoid] = (content_type, data)
        _touch_lru(logoid)
        _evict_lru()


def clear_logo_cache() -> None:
    with _cache_lock:
        _logo_cache.clear()
        _cache_order.clear()
    with _pending_guard:
        _pending_logoids.clear()
    clear_symbol_logo_cache()


def _get_fetch_lock(logoid: str) -> threading.Lock:
    with _fetch_locks_guard:
        lock = _fetch_locks.get(logoid)
        if lock is None:
            lock = threading.Lock()
            _fetch_locks[logoid] = lock
        return lock


def get_db_logo(db: Session, logoid: str) -> Optional[StockLogo]:
    return db.query(StockLogo).filter(StockLogo.logoid == logoid).first()


def upsert_logo(
    db: Session,
    logoid: str,
    *,
    symbol: Optional[str] = None,
    content_type: Optional[str] = None,
    data: Optional[bytes] = None,
    logo_bytes: Optional[bytes] = None,
    bytes: Optional[bytes] = None,  # noqa: A002 (intentional alias)
    source_url: Optional[str] = None,
    status: Optional[str] = None,
) -> StockLogo:
    payload = data
    if payload is None:
        payload = logo_bytes
    if payload is None:
        payload = bytes
    if content_type is None:
        content_type = "image/svg+xml"
    if status is None:
        status = "stored"

    row = get_db_logo(db, logoid)
    if row is None:
        row = StockLogo(logoid=logoid)
        db.add(row)
    if symbol is not None:
        row.symbol = symbol
    row.content_type = content_type
    if payload is not None:
        row.bytes = payload
    if source_url is not None:
        row.source_url = source_url
    row.status = status
    db.flush()
    return row


# Aliases for alternate naming used by callers/tests.
store_logo = upsert_logo
save_logo = upsert_logo
put_logo = upsert_logo


def fetch_remote_logo(logoid: str) -> Optional[Tuple[str, bytes]]:
    """Fetch from TradingView; return None on 404/timeout/exhausted retries."""
    url = TRADINGVIEW_LOGO_URL.format(logoid=logoid)
    last_exc: Optional[Exception] = None
    for attempt in range(3):
        try:
            resp = requests.get(url, timeout=(3.0, 5.0), headers={"User-Agent": "alphashri-logo-sync/1.0"})
            if resp.status_code == 404:
                return None
            resp.raise_for_status()
            content_type = (resp.headers.get("content-type") or "image/svg+xml").split(";")[0].strip()
            if not content_type:
                content_type = "image/svg+xml"
            return content_type, resp.content
        except Exception as exc:  # bounded retry
            last_exc = exc
            time.sleep(0.05 * (attempt + 1))
    return None


# Alternate names.
fetch_logo = fetch_remote_logo
fetch_logo_bytes = fetch_remote_logo
download_logo = fetch_remote_logo
_fetch_remote = fetch_remote_logo
fetch_remote = fetch_remote_logo
fetch_from_tradingview = fetch_remote_logo


def get_or_fetch_logo(
    logoid: str,
    db: Session,
    *,
    symbol: Optional[str] = None,
    fetcher: Optional[Callable[[str], Optional[Tuple[str, bytes]]]] = None,
) -> Optional[Tuple[str, bytes]]:
    """Return (content_type, bytes) from LRU/DB/fetch, single-flight on miss."""
    if not is_valid_logoid(logoid):
        return None

    # Hot cache.
    cached = get_cached(logoid)
    if cached is not None:
        return cached

    # DB.
    row = get_db_logo(db, logoid)
    if row is not None and row.bytes:
        content_type = row.content_type or "image/svg+xml"
        if not content_type.lower().startswith("image/"):
            content_type = "image/svg+xml"
        result = (content_type, row.bytes)
        put_cached(logoid, content_type, row.bytes)
        return result

    lock = _get_fetch_lock(logoid)
    with lock:
        # Re-check under lock.
        cached = get_cached(logoid)
        if cached is not None:
            return cached
        row = get_db_logo(db, logoid)
        if row is not None and row.bytes:
            content_type = row.content_type or "image/svg+xml"
            if not content_type.lower().startswith("image/"):
                content_type = "image/svg+xml"
            result = (content_type, row.bytes)
            put_cached(logoid, content_type, row.bytes)
            return result

        # Failed rows never hit the network again.
        if row is not None and getattr(row, "status", None) == "failed":
            placeholder = row.bytes if row.bytes else placeholder_svg(logoid).encode("utf-8")
            put_cached(logoid, "image/svg+xml", placeholder)
            return "image/svg+xml", placeholder

        # Pending rows: a fetch is already in flight; return placeholder now.
        if row is not None and getattr(row, "status", None) == "pending":
            placeholder = row.bytes if row.bytes else placeholder_svg(logoid).encode("utf-8")
            put_cached(logoid, "image/svg+xml", placeholder)
            _mark_pending(logoid)
            return "image/svg+xml", placeholder

        fetch = fetcher if fetcher is not None else fetch_remote_logo

        # Cold miss: store a placeholder immediately and fetch in the background
        # so the request thread (and the API threadpool) is not blocked on the
        # remote fetch.
        placeholder = placeholder_svg(logoid).encode("utf-8")
        try:
            upsert_logo(
                db,
                logoid,
                symbol=symbol,
                content_type="image/svg+xml",
                data=placeholder,
                source_url=TRADINGVIEW_LOGO_URL.format(logoid=logoid),
                status="pending",
            )
            db.commit()
        except Exception:
            db.rollback()
        put_cached(logoid, "image/svg+xml", placeholder)
        _mark_pending(logoid)

        engine = db.get_bind()
        session_factory = sessionmaker(bind=engine)

        def _worker():
            session = session_factory()
            try:
                try:
                    fetched = fetch(logoid)
                except Exception:
                    fetched = None
                if fetched:
                    content_type, data = fetched
                    if not isinstance(content_type, str) or not content_type.lower().startswith("image/"):
                        fetched = None
                    else:
                        try:
                            upsert_logo(
                                session,
                                logoid,
                                symbol=symbol,
                                content_type=content_type,
                                data=data,
                                source_url=TRADINGVIEW_LOGO_URL.format(logoid=logoid),
                                status="stored",
                            )
                            session.commit()
                        except Exception:
                            session.rollback()
                            fetched = None
                        if fetched:
                            put_cached(logoid, content_type, data)
                            _unmark_pending(logoid)
                            return
                # Failed/unknown: cache a placeholder so we never retry.
                failed_placeholder = placeholder_svg(logoid).encode("utf-8")
                try:
                    upsert_logo(
                        session,
                        logoid,
                        symbol=symbol,
                        content_type="image/svg+xml",
                        data=failed_placeholder,
                        source_url=TRADINGVIEW_LOGO_URL.format(logoid=logoid),
                        status="failed",
                    )
                    session.commit()
                except Exception:
                    session.rollback()
                put_cached(logoid, "image/svg+xml", failed_placeholder)
            except Exception:
                try:
                    session.rollback()
                except Exception:
                    pass
            finally:
                _unmark_pending(logoid)
                session.close()

        threading.Thread(target=_worker, daemon=True, name="logo-fetch-" + str(logoid)).start()
        return "image/svg+xml", placeholder


def upsert_symbol_logo(db: Session, symbol: str, logoid: Optional[str] = None) -> StockSymbolLogo:
    """Create or update a symbol -> logoid mapping."""
    row = db.query(StockSymbolLogo).filter(StockSymbolLogo.symbol == symbol).first()
    if row is None:
        row = StockSymbolLogo(symbol=symbol)
        db.add(row)
    row.logoid = logoid
    db.flush()
    return row


# Aliases for alternate naming used by callers/tests.
store_symbol_logo = upsert_symbol_logo
save_symbol_logo = upsert_symbol_logo

def get_symbol_logoid(db: Session, symbol: str, *, refresh: bool = False) -> Optional[str]:
    """Return cached/DB logoid for symbol (None for negative mapping)."""
    if not refresh:
        found, cached = get_symbol_logoid_cached(symbol)
        if found:
            return cached
    try:
        row = db.query(StockSymbolLogo).filter(StockSymbolLogo.symbol == symbol).first()
    except Exception:
        row = None
    logoid = getattr(row, "logoid", None) if row is not None else None
    if not isinstance(logoid, str) or not logoid.strip():
        logoid = None
    put_symbol_logoid_cached(symbol, logoid)
    return logoid


def put_symbol_logoid(db: Session, symbol: str, logoid: Optional[str] = None) -> StockSymbolLogo:
    return upsert_symbol_logo(db, symbol, logoid)

def etag_for(data: bytes) -> str:
    return '"' + hashlib.sha256(data).hexdigest()[:16] + '"'
