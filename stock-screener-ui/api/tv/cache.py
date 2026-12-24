"""Reusable, bounded TTL cache for TradingView frames.

One scan per distinct :class:`FrameDescriptor` per TTL window, with a
singleflight lock so N concurrent misses (or ``force`` requests) collapse into
one upstream :func:`api.tv.scan_frame` call. Deliberately independent of any
consumer: dashboards, reports and screens can share frames without each
growing its own private cache and lock.

Failures are never cached -- a descriptor that failed once is retried on the
next call. Auth (401/403) and delayed-feed failures self-heal once inside the
singleflight winner, so concurrent waiters share the refresh/retry. A frame
returned by :func:`scan_frame_cached` is owned by the cache;
treat it as **read-only** (or copy it before editing). Mutating it in place
corrupts every later hit for that descriptor.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Mapping as _Mapping
from dataclasses import dataclass, field
from typing import Any

import requests

from .auth import get_tv_cookies, refresh_tv_cookies
from .client import scan_frame
from .status import tv_feed_status  # noqa: F401 -- kept as a patch point; the heal no longer reads shared status

#: Hard safety bounds on cached frames. Entry count alone is not enough: each
#: frame can be thousands of rows by dozens of columns, so also cap total
#: retained memory and rows (LRU eviction applies to all three budgets).
MAX_CACHE_ENTRIES = 64
MAX_CACHE_BYTES = 128 * 1024 * 1024
MAX_CACHE_ROWS = 250_000
#: A delayed feed frame is cached only briefly so recovery does not require a
#: second upstream scan when refreshing cookies did not change the jar.
DELAYED_FRAME_TTL_SECONDS = 15.0
#: Short failure backoff per descriptor to prevent retry storms during an
#: upstream outage. Generic failures need consecutive failures; transport
#: failures arm the backoff immediately.
FAILURE_BACKOFF_SECONDS = 10.0
FAILURE_BACKOFF_THRESHOLD = 2
#: How long a waiter blocks for the singleflight winner's result.
_SINGLEFLIGHT_WAIT_SEC = 60.0
#: Monotonic clock, kept as a module attribute so tests can advance it without
#: sleeping (and so wall-clock adjustments cannot extend a cache window).
_monotonic = time.monotonic


def _freeze(value: Any) -> Any:
    """Recursively turn a value into a hashable, order-stable structure.

    Mappings become ``((key, value), ...)`` sorted by key: two dicts with the
    same items in a different insertion order therefore produce one key. Sets
    sort by ``repr`` (elements are not necessarily mutually comparable).
    Sequences keep their order -- column and filter order is part of the query.
    """
    if isinstance(value, _Mapping):
        items = [(str(key), _freeze(val)) for key, val in value.items()]
        items.sort(key=lambda item: item[0])
        return tuple(items)
    if isinstance(value, (set, frozenset)):
        items = [_freeze(val) for val in value]
        items.sort(key=repr)
        return tuple(items)
    if isinstance(value, (list, tuple)):
        return tuple(_freeze(val) for val in value)
    return value


@dataclass(frozen=True)
class FrameDescriptor:
    """The complete input to one :func:`api.tv.scan_frame` call.

    Constructor arguments mirror ``scan_frame``. Lists/dicts/sets are accepted
    and normalised to hashable tuples in ``__post_init__``; the frozen instance
    is therefore safe to use directly as a cache key.
    """

    market: str
    columns: tuple = ()
    filters: tuple = ()
    limit: int = 500
    sort: str | None = None
    order: str = "desc"
    tickers: tuple = ()
    markets: tuple = ()
    body_extra: tuple = ()

    def __post_init__(self) -> None:
        set_ = object.__setattr__
        set_(self, "market", str(self.market).strip().lower())
        set_(self, "columns", _freeze(self.columns))
        set_(self, "filters", _freeze(self.filters))
        set_(self, "limit", int(self.limit))
        set_(self, "sort", str(self.sort) if self.sort else None)
        set_(self, "order", str(self.order) if self.order else "desc")
        set_(self, "tickers", _freeze(self.tickers))
        set_(self, "markets", _freeze(self.markets))
        set_(self, "body_extra", _freeze(self.body_extra))

    @property
    def cache_key(self) -> tuple:
        """Stable, hashable key -- no dict ordering assumptions."""
        return (
            self.market,
            self.columns,
            self.filters,
            self.limit,
            self.sort,
            self.order,
            self.tickers,
            self.markets,
            self.body_extra,
        )

    def to_scan_kwargs(self) -> dict[str, Any]:
        """Reconstruct the natural ``scan_frame`` arguments from the key form."""
        return {
            "market": self.market,
            "columns": list(self.columns) if self.columns else None,
            "filters": [dict(flt) for flt in self.filters] if self.filters else None,
            "sort": self.sort,
            "order": self.order,
            "limit": self.limit,
            "tickers": list(self.tickers) if self.tickers else None,
            "markets": list(self.markets) if self.markets else None,
            "body_extra": dict(self.body_extra) if self.body_extra else None,
        }


class _BoundedCache(dict):
    """LRU dict bounded by entry count, retained bytes and retained rows."""

    def __init__(self) -> None:
        super().__init__()
        self.nbytes = 0
        self.nrows = 0

    @staticmethod
    def _size(entry: Any) -> tuple[int, int]:
        return (
            int(getattr(entry, "nbytes", 0) or 0),
            int(getattr(entry, "nrows", 0) or 0),
        )

    def _touch(self, key) -> None:
        value = super().pop(key)
        super().__setitem__(key, value)

    def __setitem__(self, key, value) -> None:
        nbytes, nrows = self._size(value)
        if key in self:
            old = super().pop(key)
            old_bytes, old_rows = self._size(old)
            self.nbytes -= old_bytes
            self.nrows -= old_rows
        # Never retain an entry that alone exceeds a configured budget.
        if (
            MAX_CACHE_ENTRIES <= 0
            or nbytes > MAX_CACHE_BYTES
            or nrows > MAX_CACHE_ROWS
        ):
            return
        while self and (
            len(self) >= MAX_CACHE_ENTRIES
            or self.nbytes + nbytes > MAX_CACHE_BYTES
            or self.nrows + nrows > MAX_CACHE_ROWS
        ):
            old_key = next(iter(self))
            old = super().pop(old_key)
            old_bytes, old_rows = self._size(old)
            self.nbytes -= old_bytes
            self.nrows -= old_rows
        super().__setitem__(key, value)
        self.nbytes += nbytes
        self.nrows += nrows

    def __delitem__(self, key) -> None:
        value = super().pop(key)
        nbytes, nrows = self._size(value)
        self.nbytes -= nbytes
        self.nrows -= nrows

    def pop(self, key, *default) -> Any:
        if key not in self:
            if default:
                return default[0]
            raise KeyError(key)
        value = super().pop(key)
        nbytes, nrows = self._size(value)
        self.nbytes -= nbytes
        self.nrows -= nrows
        return value

    def clear(self) -> None:
        super().clear()
        self.nbytes = 0
        self.nrows = 0

    def __getitem__(self, key):
        value = super().__getitem__(key)
        self._touch(key)
        return value

    def get(self, key, default=None):
        if key not in self:
            return default
        value = super().get(key)
        self._touch(key)
        return value


@dataclass
class _Entry:
    stored_at: float
    frame: Any
    ttl_cap: float | None = None
    nbytes: int = 0
    nrows: int = 0


@dataclass
class _FailureMarker:
    error: BaseException
    until: float


@dataclass
class _Inflight:
    event: threading.Event = field(default_factory=threading.Event)
    frame: Any = None
    exc: BaseException | None = None


#: ``descriptor.cache_key -> _Entry``
_cache: _BoundedCache = _BoundedCache()
_cache_lock = threading.RLock()
#: ``descriptor.cache_key -> _Inflight``
_inflight: dict[tuple, _Inflight] = {}
_inflight_lock = threading.Lock()
#: Bounded per-descriptor failure backoff state (never caches a frame).
_failure_lock = threading.Lock()
_failures: dict[tuple, _FailureMarker] = {}
_failure_streak: dict[tuple, int] = {}


def _fresh(entry: _Entry, ttl_seconds: float, now: float) -> bool:
    ttl = ttl_seconds
    if entry.ttl_cap is not None:
        ttl = min(ttl, entry.ttl_cap)
    return now < entry.stored_at + ttl


def _frame_stats(frame: Any) -> tuple[int, int]:
    """Best-effort (bytes, rows) estimate for a cached frame."""
    try:
        nrows = max(0, int(len(frame)))
    except Exception:
        nrows = 0
    nbytes = 0
    memory_usage = getattr(frame, "memory_usage", None)
    if callable(memory_usage):
        try:
            nbytes = max(0, int(memory_usage(deep=True).sum()))
        except Exception:
            try:
                nbytes = max(0, int(memory_usage(deep=False).sum()))
            except Exception:
                nbytes = 0
    return nbytes, nrows


def _clear_failure(key: tuple) -> None:
    with _failure_lock:
        _failures.pop(key, None)
        _failure_streak.pop(key, None)


def _active_failure(key: tuple, now: float) -> _FailureMarker | None:
    with _failure_lock:
        marker = _failures.get(key)
        if marker is None:
            return None
        if now < marker.until:
            return marker
        _failures.pop(key, None)
        return None


def _record_failure(key: tuple, exc: BaseException, now: float) -> None:
    with _failure_lock:
        streak = _failure_streak.get(key, 0) + 1
        _failure_streak[key] = streak
        transport_error = isinstance(exc, requests.RequestException)
        if streak >= FAILURE_BACKOFF_THRESHOLD or transport_error:
            _failures[key] = _FailureMarker(
                exc, now + max(0.0, float(FAILURE_BACKOFF_SECONDS))
            )
        limit = max(1, int(MAX_CACHE_ENTRIES))
        while len(_failures) > limit:
            _failures.pop(next(iter(_failures)))
        while len(_failure_streak) > limit:
            _failure_streak.pop(next(iter(_failure_streak)))


def _dead(inf: _Inflight) -> bool:
    """A signalled failed slot must not poison later calls for the same key."""
    return inf.exc is not None and inf.event.is_set()


def _claim(key: tuple) -> tuple[_Inflight, bool]:
    """Return ``(slot, am_winner)``; discard a finished-with-error slot."""
    with _inflight_lock:
        inf = _inflight.get(key)
        if inf is not None and not _dead(inf):
            return inf, False
        _inflight.pop(key, None)
        inf = _Inflight()
        _inflight[key] = inf
        return inf, True


def _complete(key: tuple, inf: _Inflight) -> None:
    """Publish the winner's result and clear the slot.

    Pop before signalling: a caller arriving just after the pop sees the fresh
    cache entry and returns without starting a second scan.
    """
    with _inflight_lock:
        if _inflight.get(key) is inf:
            _inflight.pop(key, None)
    inf.event.set()


def _auth_failure(exc: BaseException) -> bool:
    response = getattr(exc, "response", None)
    return getattr(response, "status_code", None) in (401, 403)


def _first_update_mode(frame: Any) -> str | None:
    try:
        if len(frame) and "update_mode" in frame.columns:
            for value in frame["update_mode"].tolist():
                if value is None or (isinstance(value, float) and value != value):
                    continue
                return str(value)
    except Exception:
        return None
    return None


def _is_delayed_mode(mode: Any) -> bool:
    return isinstance(mode, str) and mode.startswith("delayed")


def _cookies_changed(before: Any, after: Any) -> bool:
    """True when a refresh yielded a different usable cookie jar."""
    if after is None:
        # A refresh that returned no jar cannot have improved the feed. Keep
        # the historical single retry when no baseline was observable at all
        # (e.g. a caller/test seam that stubs only refresh_tv_cookies).
        return before is None
    if before is None:
        return True
    try:
        return after != before
    except Exception:
        return after is not before


#: Public seams for other TV consumers (market_screen.snapshot). Sharing the
#: predicates keeps auth/delayed-feed heal policy in one owner instead of a
#: second copy that can drift (double refresh/retry on the same failure).
is_auth_failure = _auth_failure
cookies_changed = _cookies_changed


def _scan_with_heal(scan_kwargs: dict[str, Any]):
    """One scan plus at most one auth refresh and one delayed-feed retry.

    Runs entirely inside the singleflight winner's try block, so waiters see
    either the healed frame or the final exception -- never a failed frame.
    Auth retry belongs to the transport layer (`scan_raw`); an HTTPError
    already marked as transport-retried is surfaced rather than refreshed and
    retried a second time here.
    """
    try:
        frame = scan_frame(**scan_kwargs)
    except requests.HTTPError as exc:
        if not _auth_failure(exc) or getattr(exc, "_tv_auth_retried", False):
            raise
        refresh_tv_cookies()
        frame = scan_frame(**scan_kwargs)
    # Only this frame's own mode may trigger the delayed retry. The shared
    # feed status is global last-write-wins state: it can be a stale delayed
    # mode from a different feed/scan (or an earlier test), and frames whose
    # descriptor never requested ``update_mode`` carry no mode at all --
    # neither may spend a second upstream scan inside this call.
    mode = _first_update_mode(frame)
    if _is_delayed_mode(mode):
        before = get_tv_cookies()
        after = refresh_tv_cookies()
        if _cookies_changed(before, after):
            frame = scan_frame(**scan_kwargs)
    return frame


def scan_frame_cached(
    descriptor: FrameDescriptor,
    ttl_seconds: float = 60.0,
    force: bool = False,
):
    """Return the frame for ``descriptor``, scanning at most once per TTL window.

    ``force`` bypasses the freshness check (not the singleflight, so concurrent
    forces still share one scan, and not the failure backoff: a forced call
    during an upstream outage raises the stored error instead of adding one
    more scan to a retry storm). Exceptions are propagated to every waiter
    but never stored in the cache; repeated failures arm a short per-descriptor
    backoff marker to prevent retry storms. The returned DataFrame is
    cache-owned and must be treated as read-only.
    """
    key = descriptor.cache_key
    now = _monotonic()
    if not force:
        with _cache_lock:
            entry = _cache.get(key)
        if entry is not None and _fresh(entry, ttl_seconds, now):
            return entry.frame
    marker = _active_failure(key, now)
    if marker is not None:
        raise marker.error

    inf, am_winner = _claim(key)
    if not am_winner:
        if not inf.event.wait(_SINGLEFLIGHT_WAIT_SEC):
            raise TimeoutError(f"TV frame singleflight timed out for {key}")
        if inf.exc is not None:
            raise inf.exc
        return inf.frame

    try:
        frame = _scan_with_heal(descriptor.to_scan_kwargs())
        with _cache_lock:
            delayed = _is_delayed_mode(_first_update_mode(frame))
            nbytes, nrows = _frame_stats(frame)
            _cache[key] = _Entry(
                _monotonic(),
                frame,
                ttl_cap=DELAYED_FRAME_TTL_SECONDS if delayed else None,
                nbytes=nbytes,
                nrows=nrows,
            )
        _clear_failure(key)
        inf.frame = frame
    except BaseException as exc:  # surface the failure, never cache a frame
        inf.exc = exc
        _record_failure(key, exc, _monotonic())
        raise
    finally:
        _complete(key, inf)
    return inf.frame


def invalidate(descriptor: FrameDescriptor) -> None:
    """Drop the cached frame for one descriptor (in-flight scans are untouched)."""
    key = descriptor.cache_key
    with _cache_lock:
        _cache.pop(key, None)
    _clear_failure(key)


def clear() -> None:
    """Drop every cached frame and failure-backoff marker."""
    with _cache_lock:
        _cache.clear()
    with _failure_lock:
        _failures.clear()
        _failure_streak.clear()


def cache_stats() -> dict:
    """Retained entries/bytes/rows of the frame cache (read by the memory valve)."""
    with _cache_lock:
        return {
            "entries": len(_cache),
            "bytes": int(_cache.nbytes),
            "rows": int(_cache.nrows),
        }
