"""Stored-logo helpers: DB access, in-process LRU, single-flight fetch."""

from __future__ import annotations

import hashlib
import logging
import re
import threading
from typing import Any, Callable, Iterable, Optional, Tuple

import requests
from sqlalchemy.orm import Session

from db.database import SessionLocal
from db.models.stock_logo import StockLogo
from db.models.stock_symbol_logo import StockSymbolLogo

LOGO_SLUG_RE = re.compile(r"^[A-Za-z0-9-]+$")
TRADINGVIEW_LOGO_URL = "https://s3-symbol-logo.tradingview.com/{logoid}.svg"

logger = logging.getLogger(__name__)

# In-process LRU for hot logos: logoid -> (content_type, bytes).
LRU_MAX = 512
_logo_cache: dict[str, Tuple[str, bytes]] = {}
_cache_lock = threading.RLock()
_cache_order: list[str] = []

# Single-flight guards per logoid, bounded: a flood of distinct logoids must
# not grow this map forever. Evicting a held lock only loses single-flight for
# that logoid (a duplicate fetch), never correctness.
FETCH_LOCKS_MAX = 512
_fetch_locks: dict[str, threading.Lock] = {}
_fetch_locks_order: list[str] = []
_fetch_locks_guard = threading.Lock()

# Request-path failed/placeholder rows are cheap but unbounded: one row per
# distinct logoid a caller asks for. Keep the newest and evict the rest.
PLACEHOLDER_MAX_ROWS = 1000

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
    clear_symbol_logo_cache()


def _get_fetch_lock(logoid: str) -> threading.Lock:
    with _fetch_locks_guard:
        lock = _fetch_locks.get(logoid)
        if lock is None:
            lock = threading.Lock()
            _fetch_locks[logoid] = lock
        try:
            _fetch_locks_order.remove(logoid)
        except ValueError:
            pass
        _fetch_locks_order.append(logoid)
        while len(_fetch_locks) > FETCH_LOCKS_MAX and _fetch_locks_order:
            _fetch_locks.pop(_fetch_locks_order.pop(0), None)
        return lock


def get_db_logo(db: Session, logoid: str) -> Optional[StockLogo]:
    return db.query(StockLogo).filter(StockLogo.logoid == logoid).first()


def _cached_logo_from_row(logoid: str, row: Optional[StockLogo]) -> Optional[Tuple[str, bytes]]:
    """Normalize a stored logo row and promote it into the hot cache."""
    if row is None or not row.bytes:
        return None
    content_type = row.content_type or "image/svg+xml"
    if not content_type.lower().startswith("image/"):
        content_type = "image/svg+xml"
    result = (content_type, row.bytes)
    put_cached(logoid, content_type, row.bytes)
    return result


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


def fetch_remote_logo(logoid: str, *, max_attempts: int = 1) -> Optional[Tuple[str, bytes]]:
    """Fetch from TradingView; return None on 404/timeout/error.

    Defaults to a single attempt with no inter-attempt sleep so request-path
    misses do not block on long retry loops. Callers that need resilience can
    opt in via max_attempts.
    """
    url = TRADINGVIEW_LOGO_URL.format(logoid=logoid)
    for attempt in range(max(1, max_attempts)):
        try:
            resp = requests.get(url, timeout=(2.0, 3.0), headers={"User-Agent": "alphashri-logo-sync/1.0"})
            if resp.status_code == 404:
                return None
            resp.raise_for_status()
            content_type = (resp.headers.get("content-type") or "image/svg+xml").split(";")[0].strip()
            if not content_type:
                content_type = "image/svg+xml"
            return content_type, resp.content
        except Exception:
            if attempt + 1 >= max(1, max_attempts):
                return None
    return None


# Alternate names.
fetch_logo = fetch_remote_logo
fetch_logo_bytes = fetch_remote_logo
download_logo = fetch_remote_logo
_fetch_remote = fetch_remote_logo
fetch_remote = fetch_remote_logo
fetch_from_tradingview = fetch_remote_logo


def _prune_placeholder_rows(db: Session) -> None:
    """Evict the oldest failed/placeholder rows beyond PLACEHOLDER_MAX_ROWS.

    Symbol mappings are deleted in the same transaction: without a FK they
    outlive their logo row, the API keeps serving the mapping and the image
    404s. Both deletes are one statement each (no per-row round trips).
    """
    try:
        total = db.query(StockLogo).filter(StockLogo.status == "failed").count()
        excess = total - PLACEHOLDER_MAX_ROWS
        if excess <= 0:
            return
        stale = [
            logoid
            for (logoid,) in (
                db.query(StockLogo.logoid)
                .filter(StockLogo.status == "failed")
                .order_by(StockLogo.updated_at.asc(), StockLogo.logoid.asc())
                .limit(excess)
                .all()
            )
        ]
        if not stale:
            return
        db.query(StockSymbolLogo).filter(StockSymbolLogo.logoid.in_(stale)).delete(
            synchronize_session=False
        )
        db.query(StockLogo).filter(StockLogo.logoid.in_(stale)).delete(
            synchronize_session=False
        )
    except Exception:
        # Pruning is best-effort: never lose the logo write because of it.
        logger.debug("placeholder row prune skipped", exc_info=True)


def _persist_logo(
    logoid: str,
    *,
    symbol: Optional[str],
    content_type: str,
    data: bytes,
    status: str,
) -> bool:
    """Store a fetched/placeholder logo on a short-lived write session."""
    write_db = SessionLocal()
    try:
        upsert_logo(
            write_db,
            logoid,
            symbol=symbol,
            content_type=content_type,
            data=data,
            source_url=TRADINGVIEW_LOGO_URL.format(logoid=logoid),
            status=status,
        )
        if status == "failed":
            _prune_placeholder_rows(write_db)
        write_db.commit()
        return True
    except Exception:
        write_db.rollback()
        return False
    finally:
        write_db.close()


def get_or_fetch_logo(
    logoid: str,
    db: Session,
    *,
    symbol: Optional[str] = None,
    fetcher: Optional[Callable[[str], Optional[Tuple[str, bytes]]]] = None,
) -> Optional[Tuple[str, bytes]]:
    """Return (content_type, bytes) from LRU/DB/fetch, single-flight on miss.

    Cache/DB hits return immediately. On a miss, the first request performs a
    single short network attempt (no retry sleeps) and stores the result.
    Concurrent miss requests for the same logoid do not block on the in-flight
    fetch; they return a placeholder quickly and the next request sees the
    cached/stored logo.
    """
    if not is_valid_logoid(logoid):
        return None

    # Hot cache.
    cached = get_cached(logoid)
    if cached is not None:
        return cached

    # DB.
    result = _cached_logo_from_row(logoid, get_db_logo(db, logoid))
    if result is not None:
        return result

    lock = _get_fetch_lock(logoid)
    acquired = lock.acquire(blocking=False)
    if not acquired:
        # Another request is already fetching this logo. Don't block the
        # request; serve a short-lived placeholder and let the in-flight
        # fetch populate the cache for subsequent requests.
        try:
            db.close()
        except Exception:
            pass
        return "image/svg+xml", placeholder_svg(logoid).encode("utf-8")

    try:
        # Re-check under lock.
        cached = get_cached(logoid)
        if cached is not None:
            return cached
        result = _cached_logo_from_row(logoid, get_db_logo(db, logoid))
        if result is not None:
            return result

        # Release the request's pooled connection before the slow remote fetch.
        # Logo HTML pages issue many of these at once; holding a session for
        # 5–25 s each exhausted the QueuePool and stalled every other endpoint.
        try:
            db.close()
        except Exception:
            pass

        fetch = fetcher if fetcher is not None else fetch_remote_logo
        try:
            fetched = fetch(logoid)
        except Exception:
            fetched = None
        if fetched:
            content_type, data = fetched
            if not isinstance(content_type, str) or not content_type.lower().startswith("image/"):
                content_type = "image/svg+xml"
                # Non-image response: do not cache or store.
                return None
            if not _persist_logo(
                logoid,
                symbol=symbol,
                content_type=content_type,
                data=data,
                status="stored",
            ):
                return None
            put_cached(logoid, content_type, data)
            return content_type, data

        # Failed/unknown (404 or None): cache a placeholder so we never retry.
        placeholder = placeholder_svg(logoid).encode("utf-8")
        _persist_logo(
            logoid,
            symbol=symbol,
            content_type="image/svg+xml",
            data=placeholder,
            status="failed",
        )
        # Still return the placeholder in-memory even if the DB write failed.
        put_cached(logoid, "image/svg+xml", placeholder)
        return "image/svg+xml", placeholder
    finally:
        lock.release()


def upsert_symbol_logo(db: Session, symbol: str, logoid: Optional[str] = None) -> StockSymbolLogo:
    """Create or update a symbol -> logoid mapping."""
    row = db.query(StockSymbolLogo).filter(StockSymbolLogo.symbol == symbol).first()
    if row is None:
        row = StockSymbolLogo(symbol=symbol)
        db.add(row)
    row.logoid = logoid
    db.flush()
    # Keep the per-symbol LRU in step with the write; otherwise a cached
    # negative mapping keeps the endpoint on its placeholder until restart.
    put_symbol_logoid_cached(
        symbol, logoid if isinstance(logoid, str) and logoid.strip() else None
    )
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
        logger.exception("Failed to read stock_symbol_logo mapping for symbol=%s", symbol)
        row = None
    logoid = getattr(row, "logoid", None) if row is not None else None
    if not isinstance(logoid, str) or not logoid.strip():
        logoid = None
    put_symbol_logoid_cached(symbol, logoid)
    return logoid


def put_symbol_logoid(db: Session, symbol: str, logoid: Optional[str] = None) -> StockSymbolLogo:
    return upsert_symbol_logo(db, symbol, logoid)


def warm_symbol_logoids(
    pairs: Iterable[tuple[str, Optional[str]]],
    db: Optional[Session] = None,
) -> int:
    """Best-effort batch-persist symbol -> logoid mappings; never raises.

    Symbols are normalised to stripped upper-case (the form the symbol
    endpoint looks up). Pairs with an empty symbol or a logoid failing
    ``is_valid_logoid`` are skipped, as are pairs the in-memory cache
    already maps to the same logoid -- when every pair is skipped no
    session is opened at all. The rest are upserted via
    ``put_symbol_logoid`` on one session with one commit. With ``db=None``
    a short-lived session is created and closed here; a caller-owned
    ``db`` is committed once but never closed. Returns the number of
    mappings written (0 when the batch was rolled back).
    """
    pending: dict[str, str] = {}
    session = db
    own_session = False
    try:
        for pair in pairs or []:
            try:
                symbol, logoid = pair
            except Exception:
                continue
            if not isinstance(symbol, str) or not isinstance(logoid, str):
                continue
            symbol = symbol.strip().upper()
            logoid = logoid.strip()
            if not symbol or not is_valid_logoid(logoid):
                continue
            found, cached = get_symbol_logoid_cached(symbol)
            if found and cached == logoid:
                continue
            pending[symbol] = logoid
        if not pending:
            return 0
        if session is None:
            session = SessionLocal()
            own_session = True
        for symbol, logoid in pending.items():
            put_symbol_logoid(session, symbol, logoid)
        session.commit()
        return len(pending)
    except Exception as exc:
        if session is not None:
            try:
                session.rollback()
            except Exception:
                pass
        # upsert_symbol_logo promotes mappings into the cache on flush;
        # evict the uncommitted pending ones so a rolled-back batch
        # cannot serve a mapping the DB does not have.
        if pending:
            with _symbol_logo_lock:
                for symbol in pending:
                    _symbol_logo_cache.pop(symbol, None)
                    try:
                        _symbol_logo_order.remove(symbol)
                    except ValueError:
                        pass
        logger.warning(
            "warm_symbol_logoids failed (%s): %s", type(exc).__name__, exc
        )
        return 0
    finally:
        if own_session and session is not None:
            try:
                session.close()
            except Exception:
                pass


def etag_for(data: bytes) -> str:
    return '"' + hashlib.sha256(data).hexdigest()[:16] + '"'
