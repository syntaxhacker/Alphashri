"""Small TTL cache for global-market payloads (indices, indicators).

Upstox advertises a different freshness window per global-market family, so an
entry is not "expired" on its own: freshness is judged against the
``latency_seconds`` the caller passes for *this* read. The same key can be read
with the 20 s indicator latency and the 120 s index latency without either
caller having to know what the other used.

Three properties matter for a desk UI polling these endpoints:

* **single-flight** - concurrent callers for one key share one upstream fetch
  instead of stampeding it.
* **stale-while-error** - when the fetch raises, the last good value is still
  returned, flagged ``stale=True``; only a key that never succeeded re-raises.
* **bounded** - at most :data:`GLOBAL_CACHE_MAX_ENTRIES` keys are kept, evicting
  the least-recently-used one, so caller-supplied keys cannot grow the dict
  forever.

Freshness is measured with :func:`time.monotonic` (injectable for tests) and an
entry is stamped when its fetch *completes*, not when it starts: a slow fetch is
not already stale on write. A backward clock jump is clamped to age zero rather
than making every entry look expired.

Usage::

    from market_data.global_cache import (
        GLOBAL_INDEX_LATENCY_SEC, cached_global,
    )

    result = cached_global("global:index:us", GLOBAL_INDEX_LATENCY_SEC, fetch_us)
    if result.stale:
        log.warning("serving stale global index data")
    render(result.value)
"""

from __future__ import annotations

import asyncio
import threading
import time
from collections import OrderedDict
from typing import Any, Callable, NamedTuple, Optional

__all__ = [
    "GLOBAL_CACHE_MAX_ENTRIES",
    "GLOBAL_INDEX_LATENCY_SEC",
    "GLOBAL_INDICATOR_LATENCY_SEC",
    "GLOBAL_RATE_CAPACITY",
    "GLOBAL_RATE_WINDOW_SEC",
    "GLOBAL_SLOW_LATENCY_SEC",
    "GlobalTTLCache",
    "GlobalValue",
    "cached_global",
    "clear_global_cache",
    "global_rate_guard",
]

#: Upstox-advertised freshness windows for the global-market families.
#: A cache value older than the family's window is worthless: upstream has
#: already moved on. The 900 s window covers the slowest global payloads.
GLOBAL_INDEX_LATENCY_SEC = 120.0
GLOBAL_INDICATOR_LATENCY_SEC = 20.0
GLOBAL_SLOW_LATENCY_SEC = 900.0

#: Hard cap on distinct keys held by the default cache.
GLOBAL_CACHE_MAX_ENTRIES = 64

#: Global-market calls share the app's public-read budget style
#: (``api.rate_limit``): 30 calls per rolling minute, per process.
GLOBAL_RATE_CAPACITY = 30
GLOBAL_RATE_WINDOW_SEC = 60.0


class GlobalValue(NamedTuple):
    """A cached global-market value and whether it came from a failed fetch.

    ``stale`` is ``True`` only when the upstream fetch raised and the returned
    ``value`` is the last known good one. It is a tuple, so callers may write
    ``value, stale = cached_global(...)``.
    """

    value: Any
    stale: bool = False


class _Entry(NamedTuple):
    value: Any
    fetched_at: float


class _Flight:
    """One in-progress fetch for a key; followers wait without a worker.

    Sync waiters block on ``lock``, which the leader holds for the whole fetch.
    Async waiters (:meth:`GlobalTTLCache.aget_or_fetch`) register an
    ``asyncio.Future`` instead; :meth:`resolve` wakes them from the leader's
    thread via ``call_soon_threadsafe``, so joining a flight never parks a
    ``to_thread`` worker. ``value``/``error`` are written by the leader before
    it resolves, which publishes them to every follower.
    """

    __slots__ = ("lock", "value", "error", "_waiters", "_waiters_lock", "_done")

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.value: Any = None
        self.error: Optional[Exception] = None
        self._waiters: list = []
        self._waiters_lock = threading.Lock()
        self._done = False

    def add_waiter(self, loop: asyncio.AbstractEventLoop, future: asyncio.Future) -> None:
        with self._waiters_lock:
            if not self._done:
                self._waiters.append((loop, future))
                return
        try:
            loop.call_soon_threadsafe(future.set_result, None)
        except RuntimeError:
            pass  # loop closed during teardown

    def resolve(self) -> None:
        with self._waiters_lock:
            self._done = True
            waiters, self._waiters = self._waiters, []
        for loop, future in waiters:
            try:
                loop.call_soon_threadsafe(future.set_result, None)
            except RuntimeError:
                pass


class GlobalTTLCache:
    """Thread-safe, bounded, single-flight cache with per-read latency.

    ``clock`` defaults to :func:`time.monotonic`; inject a fake in tests. A
    ``fetch`` callable must not call back into this cache for the same key
    (that would block on its own flight); different keys are fine.
    """

    def __init__(
        self,
        max_entries: int = GLOBAL_CACHE_MAX_ENTRIES,
        *,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        if int(max_entries) <= 0:
            raise ValueError("max_entries must be positive")
        self.max_entries = int(max_entries)
        self._clock = clock
        # Insertion order is LRU order: oldest first, most recently used last.
        self._entries: "OrderedDict[Any, _Entry]" = OrderedDict()
        self._flights: dict[Any, _Flight] = {}
        self._lock = threading.Lock()

    # -- inspection -----------------------------------------------------

    def __len__(self) -> int:
        with self._lock:
            return len(self._entries)

    def __contains__(self, key: Any) -> bool:
        with self._lock:
            return key in self._entries

    def keys(self) -> list:
        """Keys in LRU order (oldest first), as a snapshot."""
        with self._lock:
            return list(self._entries)

    def clear(self) -> None:
        """Drop every cached value. Does not disturb in-flight fetches."""
        with self._lock:
            self._entries.clear()

    # -- internals ------------------------------------------------------

    def _fresh(self, entry: Optional[_Entry], now: float, latency: float) -> bool:
        if entry is None:
            return False
        # Clamp: a clock that jumps backwards must not invalidate everything.
        age = max(0.0, now - entry.fetched_at)
        return age < latency

    def _store_locked(self, key: Any, value: Any) -> None:
        self._entries[key] = _Entry(value, self._clock())
        self._entries.move_to_end(key)
        while len(self._entries) > self.max_entries:
            self._entries.popitem(last=False)

    def _take_locked(self, key: Any) -> Optional[_Entry]:
        """Look a key up and mark it most-recently-used (LRU touch)."""
        entry = self._entries.get(key)
        if entry is not None:
            self._entries.move_to_end(key)
        return entry

    # -- public API -----------------------------------------------------

    def get_or_fetch(
        self,
        key: Any,
        latency_seconds: float,
        fetch: Callable[[], Any],
    ) -> GlobalValue:
        """Return a value no older than ``latency_seconds`` for ``key``.

        A fresh entry is returned as ``GlobalValue(value, False)``. On a miss,
        exactly one caller runs ``fetch`` while the rest wait for its outcome.
        If ``fetch`` raises and a previous value exists, that value is returned
        with ``stale=True``; otherwise the exception propagates to every waiter.
        """
        latency = float(latency_seconds)
        if latency < 0:
            raise ValueError("latency_seconds must be non-negative")

        while True:
            with self._lock:
                entry = self._take_locked(key)
                if self._fresh(entry, self._clock(), latency):
                    return GlobalValue(entry.value, False)
                flight = self._flights.get(key)
                if flight is None:
                    flight = _Flight()
                    self._flights[key] = flight
                    leader = True
                else:
                    leader = False

            if leader:
                return self._lead(key, flight, fetch)

            # A fetch is already running: wait for it, then decide again with
            # *our* latency (the leader may have used a different one).
            with flight.lock:
                pass
            if flight.error is not None:
                with self._lock:
                    entry = self._take_locked(key)
                    now = self._clock()
                if entry is not None:
                    return GlobalValue(entry.value, not self._fresh(entry, now, latency))
                raise flight.error
            # The leader succeeded; loop so our own latency is re-checked.

    def _lead(self, key: Any, flight: _Flight, fetch: Callable[[], Any]) -> GlobalValue:
        """Run one fetch while holding the flight lock, then publish it."""
        flight.lock.acquire()
        try:
            try:
                value = fetch()
            except Exception as exc:
                with self._lock:
                    stale = self._take_locked(key)
                    self._flights.pop(key, None)
                flight.error = exc
                if stale is not None:
                    return GlobalValue(stale.value, True)
                raise
            except BaseException:
                # Never leave a flight behind for a KeyboardInterrupt/exit.
                with self._lock:
                    self._flights.pop(key, None)
                raise
            with self._lock:
                self._store_locked(key, value)
                self._flights.pop(key, None)
            flight.value = value
            return GlobalValue(value, False)
        finally:
            flight.lock.release()
            flight.resolve()

    async def aget_or_fetch(
        self,
        key: Any,
        latency_seconds: float,
        fetch: Callable[[], Any],
    ) -> GlobalValue:
        """Async twin of :meth:`get_or_fetch`: followers await, never block.

        A leader's ``fetch`` still runs in an executor worker (it is blocking
        work), but followers join the flight through an ``asyncio.Future``
        instead of blocking a second worker on the leader's lock. That keeps a
        slow upstream fetch from pinning every ``asyncio.to_thread`` worker in
        the process (C1).
        """
        latency = float(latency_seconds)
        if latency < 0:
            raise ValueError("latency_seconds must be non-negative")
        loop = asyncio.get_running_loop()
        while True:
            with self._lock:
                entry = self._take_locked(key)
                if self._fresh(entry, self._clock(), latency):
                    return GlobalValue(entry.value, False)
                flight = self._flights.get(key)
                if flight is None:
                    flight = _Flight()
                    self._flights[key] = flight
                    leader = True
                else:
                    leader = False
            if leader:
                return await loop.run_in_executor(None, self._lead, key, flight, fetch)
            waiter = loop.create_future()
            flight.add_waiter(loop, waiter)
            await waiter
            if flight.error is not None:
                with self._lock:
                    entry = self._take_locked(key)
                    now = self._clock()
                if entry is not None:
                    return GlobalValue(entry.value, not self._fresh(entry, now, latency))
                raise flight.error
            # The leader succeeded; loop so our own latency is re-checked.


#: Process-wide cache behind :func:`cached_global`.
_CACHE = GlobalTTLCache()


def cached_global(
    key: Any,
    latency_seconds: float,
    fetch: Callable[[], Any],
) -> GlobalValue:
    """Cached global-market read; see :meth:`GlobalTTLCache.get_or_fetch`."""
    return _CACHE.get_or_fetch(key, latency_seconds, fetch)


def clear_global_cache() -> None:
    """Drop the process-wide cache (tests / configuration reload)."""
    _CACHE.clear()


_RATE_LIMITER: Any = None
_RATE_LIMITER_LOCK = threading.Lock()


def global_rate_guard(
    key: str = "global",
    *,
    now: Optional[float] = None,
    cost: float = 1.0,
) -> tuple[bool, int]:
    """Spend from the process-wide 30/min global-market budget.

    Mirrors the app's existing public-read limiter (``api.rate_limit``): one
    token bucket per key, 30 tokens per rolling minute, refilling continuously.
    Returns ``(allowed, retry_after_seconds)``; ``retry_after`` is 0 when the
    call is allowed. ``key`` separates independent callers (e.g. one per
    upstream family); ``now`` is injectable for deterministic tests.
    """
    global _RATE_LIMITER
    with _RATE_LIMITER_LOCK:
        limiter = _RATE_LIMITER
        if limiter is None:
            # Imported lazily so this module stays importable on its own and
            # never drags the API package in at module load.
            from api.rate_limit import TokenBucketLimiter

            limiter = TokenBucketLimiter(GLOBAL_RATE_CAPACITY, GLOBAL_RATE_WINDOW_SEC)
            _RATE_LIMITER = limiter
    return limiter.check(key, now=now, cost=cost)
