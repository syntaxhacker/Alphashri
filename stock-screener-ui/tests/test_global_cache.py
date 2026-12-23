"""Behaviour of ``market_data/global_cache.py``.

Each test pins one contract: a value is never older than the caller's
latency, concurrent callers share one fetch, a failed fetch falls back to the
last good value (flagged stale), the cache stays bounded, and a backwards
clock jump cannot invalidate entries.
"""

from __future__ import annotations

import asyncio
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor

import pytest

from market_data.global_cache import (
    GLOBAL_CACHE_MAX_ENTRIES,
    GLOBAL_INDEX_LATENCY_SEC,
    GLOBAL_INDICATOR_LATENCY_SEC,
    GLOBAL_RATE_CAPACITY,
    GLOBAL_SLOW_LATENCY_SEC,
    GlobalTTLCache,
    GlobalValue,
    cached_global,
    clear_global_cache,
    global_rate_guard,
)

pytestmark = pytest.mark.unit


class FakeClock:
    """Injectable ``time.monotonic`` replacement; never sleeps."""

    def __init__(self, now: float = 0.0) -> None:
        self.now = float(now)

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += float(seconds)


def _counting(values: list):
    """Fetch returning ``values`` in order and recording every call."""
    calls: list = []

    def fetch():
        calls.append(len(calls))
        return values[min(len(calls) - 1, len(values) - 1)]

    return fetch, calls


# ---------------------------------------------------------------------------
# TTL, per-call latency
# ---------------------------------------------------------------------------


def test_value_is_reused_within_latency_and_refetched_at_the_boundary():
    clock = FakeClock()
    cache = GlobalTTLCache(clock=clock)
    fetch, calls = _counting(["first", "second"])

    assert cache.get_or_fetch("k", GLOBAL_INDICATOR_LATENCY_SEC, fetch) == GlobalValue(
        "first", False
    )
    clock.advance(GLOBAL_INDICATOR_LATENCY_SEC - 0.001)
    assert cache.get_or_fetch("k", GLOBAL_INDICATOR_LATENCY_SEC, fetch).value == "first"
    assert len(calls) == 1

    # Exactly at the advertised latency the value is no longer "no older than".
    clock.advance(0.001)
    assert cache.get_or_fetch("k", GLOBAL_INDICATOR_LATENCY_SEC, fetch).value == "second"
    assert len(calls) == 2


def test_latency_is_per_read_not_stored_with_the_entry():
    clock = FakeClock()
    cache = GlobalTTLCache(clock=clock)
    fetch, calls = _counting(["index", "indicator"])

    cache.get_or_fetch("k", GLOBAL_INDEX_LATENCY_SEC, fetch)
    clock.advance(30.0)

    # 30 s old: fine for the 120 s index window ...
    assert cache.get_or_fetch("k", GLOBAL_INDEX_LATENCY_SEC, fetch).value == "index"
    assert len(calls) == 1
    # ... but too old for the 20 s indicator window.
    assert cache.get_or_fetch("k", GLOBAL_INDICATOR_LATENCY_SEC, fetch).value == "indicator"
    assert len(calls) == 2


def test_entry_is_stamped_when_the_fetch_completes_not_when_it_starts():
    clock = FakeClock()
    cache = GlobalTTLCache(clock=clock)

    def slow_fetch():
        clock.advance(GLOBAL_SLOW_LATENCY_SEC)  # the fetch itself takes 15 min
        return "payload"

    assert cache.get_or_fetch("k", GLOBAL_INDICATOR_LATENCY_SEC, slow_fetch).value == "payload"

    calls: list = []

    def second_fetch():
        calls.append(1)
        return "newer"

    # Immediately after completion the value is age 0, so it is fresh even
    # under the shortest advertised latency.
    assert cache.get_or_fetch("k", GLOBAL_INDICATOR_LATENCY_SEC, second_fetch).value == "payload"
    assert calls == []


def test_negative_latency_is_rejected():
    cache = GlobalTTLCache()
    with pytest.raises(ValueError, match="latency_seconds"):
        cache.get_or_fetch("k", -1, lambda: "v")


# ---------------------------------------------------------------------------
# Single-flight
# ---------------------------------------------------------------------------


def test_concurrent_callers_share_one_fetch():
    cache = GlobalTTLCache()
    workers = 6
    start = threading.Barrier(workers)
    entered = threading.Event()
    release = threading.Event()
    guard = threading.Lock()
    calls: list = []
    results: list = []
    errors: list = []

    def fetch():
        with guard:
            calls.append(threading.get_ident())
        entered.set()
        if not release.wait(5):
            raise TimeoutError("test fetch was never released")
        return "payload"

    def worker():
        try:
            start.wait(5)
            result = cache.get_or_fetch("k", 60, fetch)
            with guard:
                results.append(result)
        except BaseException as exc:  # surfaced on the main thread below
            with guard:
                errors.append(exc)

    threads = [threading.Thread(target=worker) for _ in range(workers)]
    for thread in threads:
        thread.start()

    assert entered.wait(5)
    # The one fetch is still blocked: a second caller must not have started
    # another one (this can only fail if single-flight is broken).
    with guard:
        assert len(calls) == 1
    release.set()

    for thread in threads:
        thread.join(5)
        assert not thread.is_alive()

    assert errors == []
    assert results == [GlobalValue("payload", False)] * workers
    assert len(calls) == 1


def test_async_followers_do_not_pin_the_default_executor():
    """N followers + a slow leader must not starve an unrelated to_thread call.

    Sync followers block the thread they run on; when that thread is a shared
    ``to_thread`` worker, enough followers pin the whole default executor.
    ``aget_or_fetch`` joins the flight with an asyncio future instead.
    """

    async def _scenario():
        loop = asyncio.get_running_loop()
        loop.set_default_executor(ThreadPoolExecutor(max_workers=2))
        cache = GlobalTTLCache()
        entered = threading.Event()
        release = threading.Event()
        calls: list = []

        def fetch():
            calls.append(threading.get_ident())
            entered.set()
            if not release.wait(5):
                raise TimeoutError("test fetch was never released")
            return "payload"

        leader = asyncio.create_task(cache.aget_or_fetch("k", 60, fetch))
        while not entered.is_set():
            await asyncio.sleep(0.01)
        followers = [
            asyncio.create_task(cache.aget_or_fetch("k", 60, fetch)) for _ in range(4)
        ]
        await asyncio.sleep(0.05)  # let followers register on the flight
        try:
            # One worker is busy with the leader; with followers parked on
            # workers this queued call would never run.
            assert await asyncio.wait_for(
                asyncio.to_thread(lambda: "free"), timeout=1.0
            ) == "free"
        finally:
            release.set()
            results = await asyncio.gather(leader, *followers)

        assert results == [GlobalValue("payload", False)] * 5
        assert len(calls) == 1, "followers must join the one fetch"

    asyncio.run(_scenario())


# ---------------------------------------------------------------------------
# Stale-while-error
# ---------------------------------------------------------------------------


def test_failed_fetch_returns_last_value_flagged_stale():
    clock = FakeClock()
    cache = GlobalTTLCache(clock=clock)
    cache.get_or_fetch("k", GLOBAL_INDICATOR_LATENCY_SEC, lambda: {"spot": 22500.0})
    clock.advance(GLOBAL_INDICATOR_LATENCY_SEC + 1)

    def upstream_down():
        raise RuntimeError("upstream down")

    assert cache.get_or_fetch("k", GLOBAL_INDICATOR_LATENCY_SEC, upstream_down) == GlobalValue(
        {"spot": 22500.0}, True
    )


def test_stale_value_does_not_refresh_the_timestamp():
    clock = FakeClock()
    cache = GlobalTTLCache(clock=clock)
    cache.get_or_fetch("k", GLOBAL_INDICATOR_LATENCY_SEC, lambda: "old")
    clock.advance(GLOBAL_INDICATOR_LATENCY_SEC + 1)
    attempts: list = []

    def upstream_down():
        attempts.append(1)
        raise RuntimeError("upstream down")

    cache.get_or_fetch("k", GLOBAL_INDICATOR_LATENCY_SEC, upstream_down)
    cache.get_or_fetch("k", GLOBAL_INDICATOR_LATENCY_SEC, upstream_down)
    assert len(attempts) == 2


def test_failed_fetch_without_a_previous_value_raises():
    cache = GlobalTTLCache()

    def upstream_down():
        raise RuntimeError("upstream down")

    with pytest.raises(RuntimeError, match="upstream down"):
        cache.get_or_fetch("k", GLOBAL_INDICATOR_LATENCY_SEC, upstream_down)


# ---------------------------------------------------------------------------
# Bounded LRU
# ---------------------------------------------------------------------------


def test_lru_evicts_least_recently_used_at_capacity():
    cache = GlobalTTLCache(max_entries=2)
    cache.get_or_fetch("a", 1000, lambda: "a")
    cache.get_or_fetch("b", 1000, lambda: "b")
    cache.get_or_fetch("a", 1000, lambda: "a")  # touch a
    cache.get_or_fetch("c", 1000, lambda: "c")  # b is now the coldest

    assert cache.keys() == ["a", "c"]
    assert "b" not in cache


def test_default_cache_is_bounded_at_64_distinct_keys():
    cache = GlobalTTLCache()
    assert GLOBAL_CACHE_MAX_ENTRIES == 64
    assert cache.max_entries == GLOBAL_CACHE_MAX_ENTRIES

    for i in range(GLOBAL_CACHE_MAX_ENTRIES + 6):
        cache.get_or_fetch(i, 1000, lambda i=i: i)

    assert len(cache) == GLOBAL_CACHE_MAX_ENTRIES
    assert 0 not in cache  # the six oldest were evicted
    assert GLOBAL_CACHE_MAX_ENTRIES + 5 in cache


# ---------------------------------------------------------------------------
# Monotonic clock
# ---------------------------------------------------------------------------


def test_default_clock_is_monotonic():
    assert GlobalTTLCache()._clock is time.monotonic


def test_backward_clock_jump_does_not_expire_entries():
    clock = FakeClock(1000.0)
    cache = GlobalTTLCache(clock=clock)
    fetch, calls = _counting(["v"])

    cache.get_or_fetch("k", GLOBAL_INDICATOR_LATENCY_SEC, fetch)
    clock.now = 10.0  # wall clock would jump backwards; monotonic must not
    assert cache.get_or_fetch("k", GLOBAL_INDICATOR_LATENCY_SEC, fetch) == GlobalValue(
        "v", False
    )
    assert len(calls) == 1


# ---------------------------------------------------------------------------
# Module-level helpers
# ---------------------------------------------------------------------------


@pytest.fixture()
def _clean_module_cache():
    clear_global_cache()
    yield
    clear_global_cache()


def test_module_level_cached_global_round_trip(_clean_module_cache):
    fetch, calls = _counting(["v"])
    assert cached_global("k", GLOBAL_INDEX_LATENCY_SEC, fetch) == GlobalValue("v", False)
    assert cached_global("k", GLOBAL_INDEX_LATENCY_SEC, fetch).value == "v"
    assert len(calls) == 1


def test_rate_guard_allows_30_per_minute_then_refills():
    # A unique key keeps this test independent of other limiter users.
    key = f"test-{uuid.uuid4()}"
    allowed = [global_rate_guard(key, now=0.0)[0] for _ in range(GLOBAL_RATE_CAPACITY)]
    assert allowed == [True] * GLOBAL_RATE_CAPACITY

    ok, retry_after = global_rate_guard(key, now=0.0)
    assert ok is False
    assert retry_after >= 1

    # 30/min = 0.5 token/s, so two seconds buy exactly one more call.
    assert global_rate_guard(key, now=2.0)[0] is True
