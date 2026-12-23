"""Offline restart simulation: the live seed queue across a process restart.

The seed queue's progress lives in two in-memory structures -- the
``RingStore`` rings and the ``seeded_done`` set -- while the only durable
state is the candle disk cache. A restart therefore rebuilds the queue from
the tier universe with an empty store: every already-seeded symbol is queued
again. ``live.seed_from_fetch`` is cache-first, so that re-seed needs no
upstream call -- but the pass used to charge it to the api budget slice
anyway, re-walking the done symbols at slice pace before reaching new work.

These tests drive the real ``live.seed_from_fetch``/``RingStore`` over a
temp candle cache and ``_pattern_live_seed_pass`` with a pinned budget slice,
so the restart is exact: same DB/tier map, same candle cache, fresh store.
"""
from __future__ import annotations

import sys
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pandas as pd
import pytest

_UI_DIR = Path(__file__).resolve().parent.parent
_ROOT = _UI_DIR.parent
for _p in (str(_ROOT), str(_UI_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from chart_patterns import candles as candles_mod  # noqa: E402
from chart_patterns import live as live_mod  # noqa: E402
from chart_patterns.live import RingStore, seed_from_fetch  # noqa: E402

pytestmark = pytest.mark.unit

IST_ZONE = ZoneInfo("Asia/Kolkata")
_NOW = datetime(2026, 12, 16, 10, 0, tzinfo=IST_ZONE)
_UNIVERSE = 200
_SLICE = 50
_TFS = {"T0": ["1D"]}


def _frame(tf: str = "1D", periods: int = 300) -> pd.DataFrame:
    """A completed-history OHLCV frame (daily bars, 300 rows)."""
    idx = pd.date_range(end="2026-12-15", periods=periods, freq="D", tz="UTC")
    closes = [100.0 + i for i in range(periods)]
    return pd.DataFrame(
        {
            "open": closes,
            "high": [c + 1 for c in closes],
            "low": [c - 1 for c in closes],
            "close": closes,
            "volume": [10.0] * periods,
        },
        index=idx,
    )


def _write_cache(symbol: str, tf: str, df: pd.DataFrame) -> None:
    path = candles_mod._cache_path(tf, symbol)
    candles_mod._write_cached(path, df, is_today=True)


class _Fetch:
    """Upstream fetcher stand-in: returns a frame and writes it to the cache.

    Mirrors the real fetcher's write-back, so a drained symbol leaves durable
    candle-cache state behind for the next process.
    """

    def __init__(self):
        self.calls: list[tuple[str, str]] = []

    def __call__(self, symbol, tf, lookback_bars=None):
        self.calls.append((symbol, tf))
        df = _frame(tf)
        _write_cache(symbol, tf, df)
        return df


@pytest.fixture(autouse=True)
def _offline_env(monkeypatch, tmp_path):
    """Isolated candle cache, pinned clocks, no sleeps, no real threads."""
    import api_server_fastapi as srv

    monkeypatch.setattr(candles_mod, "CACHE_DIR", tmp_path / "candles")
    monkeypatch.setattr(live_mod, "_now_ist", lambda: _NOW)
    monkeypatch.setattr(candles_mod, "_now_ist", lambda: _NOW)
    import trading.utils as trading_utils

    monkeypatch.setattr(trading_utils, "is_market_open", lambda *a, **k: False)
    srv._reset_pattern_seed_log_state()

    async def _no_sleep(_seconds):
        return None

    async def _inline_thread(fn, *args, **kwargs):
        return fn(*args, **kwargs)

    monkeypatch.setattr(srv.asyncio, "sleep", _no_sleep)
    monkeypatch.setattr(srv.asyncio, "to_thread", _inline_thread)
    yield
    srv._reset_pattern_seed_log_state()


def _pin_slice(monkeypatch, allowance: int) -> None:
    import api_server_fastapi as srv

    monkeypatch.setattr(
        srv, "_pattern_live_seed_budget_slice", lambda: (allowance, None)
    )


def _universe(n: int = _UNIVERSE) -> dict[str, str]:
    return {f"SYM{i:04d}": "T0" for i in range(n)}


async def _run_pass(store, fetch, tiers, done):
    import api_server_fastapi as srv

    status: dict = {}
    seeded, skipped = await srv._pattern_live_seed_pass(
        live_mod, store, fetch, _TFS, tiers,
        seeded_done=done, status=status,
    )
    assert len(done) + status["queue_depth"] == len(tiers)
    return seeded, skipped, status


async def _drain_first_process(monkeypatch, tiers, fetch, slice_size=_SLICE):
    """One full process: drain ``slice_size`` symbols, then die."""
    _pin_slice(monkeypatch, slice_size)
    store = RingStore()
    done: set[str] = set()
    await _run_pass(store, fetch, tiers, done)
    return store, done


async def test_restart_reseeds_cached_head_without_spending_the_api_slice(monkeypatch):
    """A restart re-walks the done symbols at slice pace before new work.

    The first process drains 50 symbols (their frames land in the candle
    cache). After a restart the store is empty, so the pass queues all 200
    again: the 50 are cache hits (zero upstream calls) but used to consume
    the whole 50-fetch slice, so the remaining 150 made no progress. The
    slice must be charged for upstream fetches only: one restart pass then
    rebuilds the cached 50 and fetches the next 50.
    """
    tiers = _universe()
    fetch = _Fetch()
    order = sorted(tiers)

    store1, done1 = await _drain_first_process(monkeypatch, tiers, fetch)
    assert len(done1) == _SLICE
    assert all(store1.has(sym, "1D") for sym in order[:_SLICE])
    assert len(fetch.calls) == _SLICE

    # Restart: fresh task instance, same tiers and candle cache.
    _pin_slice(monkeypatch, _SLICE)
    store2 = RingStore()
    done2: set[str] = set()
    seeded, _skipped, status = await _run_pass(store2, fetch, tiers, done2)

    # The persisted 50 are rebuilt from cache, not re-fetched upstream.
    assert all(store2.has(sym, "1D") for sym in order[:_SLICE])
    restart_calls = fetch.calls[_SLICE:]
    assert {sym for sym, _tf in restart_calls} == set(order[_SLICE : 2 * _SLICE])
    # ... and they did not eat the slice: 100 symbols resolved in one pass.
    assert len(done2) == 2 * _SLICE
    assert seeded == 2 * _SLICE
    assert status["fetches"] == _SLICE
    assert status["queue_depth"] == _UNIVERSE - 2 * _SLICE

    # Keep draining the restarted process: every symbol resolves, and the
    # persisted 50 are never fetched upstream a second time.
    while len(done2) < _UNIVERSE:
        await _run_pass(store2, fetch, tiers, done2)
    assert done2 == set(tiers)
    fetched = [sym for sym, _tf in fetch.calls]
    assert len(fetched) == _UNIVERSE
    assert len(set(fetched)) == _UNIVERSE  # each symbol fetched exactly once


async def test_fully_warm_restart_rebuilds_every_ring_in_one_pass(monkeypatch):
    """All 200 cached: one restart pass recovers the whole poll gate.

    This is the 3,651-symbol case after a completed warm-up: with cache-hit
    seeds charged to the slice, recovery took one pass per 36 symbols (~102
    minutes at the production reserve). Free cache hits rebuild all 200 rings
    in a single pass with zero upstream calls.
    """
    tiers = _universe()
    fetch = _Fetch()
    order = sorted(tiers)
    store1 = RingStore()
    done1: set[str] = set()
    # Finish the warm-up with an unlimited slice (all fetches are real).
    _pin_slice(monkeypatch, _UNIVERSE)
    await _run_pass(store1, fetch, tiers, done1)
    assert done1 == set(tiers)
    assert len(fetch.calls) == _UNIVERSE

    # Restart with a tight, production-like slice.
    _pin_slice(monkeypatch, _SLICE)
    store2 = RingStore()
    done2: set[str] = set()
    seeded, _skipped, status = await _run_pass(store2, fetch, tiers, done2)

    assert len(fetch.calls) == _UNIVERSE  # no new upstream call
    assert done2 == set(tiers)
    assert seeded == _UNIVERSE
    assert status == {"budget_reason": None, "queue_depth": 0, "fetches": 0}
    assert store2.symbols("1D") == order


def test_seed_from_fetch_reports_cached_and_fetched_units(monkeypatch, tmp_path):
    """The stats out-param separates free cache hits from upstream fetches."""
    monkeypatch.setattr(candles_mod, "CACHE_DIR", tmp_path / "candles")
    monkeypatch.setattr(live_mod, "_now_ist", lambda: _NOW)
    monkeypatch.setattr(candles_mod, "_now_ist", lambda: _NOW)
    import trading.utils as trading_utils

    monkeypatch.setattr(trading_utils, "is_market_open", lambda *a, **k: False)
    _write_cache("AAA", "5m", _frame("5m"))

    calls: list[str] = []

    def fetch(symbol, tf, lookback_bars=None):
        calls.append(tf)
        return _frame(tf)

    stats: dict = {}
    store = RingStore()
    assert seed_from_fetch(store, "AAA", ["5m", "15m"], fetch, stats=stats) is True
    assert calls == ["15m"]  # 5m came from cache
    assert stats == {"cached": 1, "fetched": 1}
    assert store.has("AAA", "5m") and store.has("AAA", "15m")
