"""Runtime lifecycle hygiene: the real API lifespan starts its background
tasks, then shuts them down leaving no task, timer, thread or warning behind,
twice in a row (reload-safe).

The full task fan-out is only reachable outside ``CI_MODE``, so this module
drives the real ``lifespan`` with the market forced closed and the
network-backed edges stubbed (Redis, Fyers, news). Anything the stubs replace
is named in ``_lifespan_sandbox``; the rest runs for real.
"""

import asyncio
import gc
import threading
import time
import warnings
from pathlib import Path

import pytest

import api_server_fastapi as mod

pytestmark = pytest.mark.unit

_UI_DIR = Path(__file__).resolve().parents[2]
_SHIPPED_DB = _UI_DIR / "db" / "alphashri.db"


def _is_scratch_db() -> bool:
    """Never run the real lifespan against the shipped user database."""
    import db.database as database

    path = database.engine.url.database
    if not path or path == ":memory:":
        return True
    return Path(path).resolve() != _SHIPPED_DB.resolve()


@pytest.fixture
def _lifespan_sandbox(monkeypatch):
    """Real lifespan, market closed, external edges stubbed out.

    Replaced (network / credentials / repo writes): Redis, the Fyers token
    ensure, the news stack (its poller writes a log file and fetches sites),
    the market-connections prebuild (network), the notifier (network tick),
    the touch recorder (time-dependent heavy thread), the DB backup (writes
    ``backups/``), and the live-pattern loop (seeds thousands of symbols).
    Everything else - screener prewarm, release sync, bot recovery, pattern
    bootstrap, watch/dashboard/market prewarms, Nifty tape/snapshot/burst
    tasks, futures/sensex recorders, options recorder, chain10s, tick tape,
    Nifty spot, orderflow auto-start, Fyers refresh, resource monitor - runs
    as the lifespan starts it.
    """
    if not _is_scratch_db():
        pytest.skip("needs a scratch DATABASE_URL (CI sets sqlite:///./test.db)")

    monkeypatch.setenv("SKIP_ALEMBIC", "1")
    monkeypatch.delenv("CI_MODE", raising=False)
    monkeypatch.setenv("NOTIFIER_ENABLED", "0")
    monkeypatch.setenv("PATTERN_LIVE_ENABLED", "0")
    monkeypatch.setenv("TOUCH_RECORDER_ENABLED", "0")
    monkeypatch.setenv("DB_BACKUP_ENABLED", "0")

    import db.models  # noqa: F401 - register every model on the metadata
    import db.database as database

    database.Base.metadata.create_all(bind=database.engine)

    import trading.utils as trading_utils

    monkeypatch.setattr(trading_utils, "is_market_open", lambda: False)
    monkeypatch.setattr(trading_utils, "is_derivatives_open", lambda: False)

    import api.fyers_refresh as fyers_refresh

    async def _no_token_work():
        return None

    monkeypatch.setattr(fyers_refresh, "ensure_fyers_access_token_async", _no_token_work)

    import cache.redis_client as redis_client

    monkeypatch.setattr(redis_client, "get_redis_client", lambda: None)
    monkeypatch.setattr(redis_client, "is_cache_available", lambda: False)
    monkeypatch.setattr(redis_client, "_load_stats_from_redis", lambda: None)

    monkeypatch.setattr(mod, "_is_market_hours", lambda: False)
    monkeypatch.setattr(mod, "_init_news_runtime", lambda: None)
    monkeypatch.setattr(mod, "_maybe_prebuild_connections", lambda: False)

    import api.news.news_poller as news_poller

    async def _news_idle():
        await asyncio.sleep(3600)

    monkeypatch.setattr(news_poller, "news_poller_task", _news_idle)
    monkeypatch.setattr(news_poller, "news_startup_prefetch", _news_idle)

    yield mod


def _run_lifespan_cycle(app):
    """One start/stop cycle; returns what the cycle started and left behind."""

    async def cycle():
        before = asyncio.all_tasks()
        loop = asyncio.get_running_loop()
        loop_errors = []
        loop.set_exception_handler(lambda _loop, ctx: loop_errors.append(ctx))
        async with mod.lifespan(app):
            await asyncio.sleep(1.5)
            running = asyncio.all_tasks() - before - {asyncio.current_task()}
        await asyncio.sleep(0.1)
        gc.collect()
        leftover = [t for t in asyncio.all_tasks() - before if t is not asyncio.current_task()]
        timers = [h for h in getattr(loop, "_scheduled", []) if not h.cancelled()]
        return running, leftover, timers, loop_errors

    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        running, leftover, timers, loop_errors = asyncio.run(cycle())
        gc.collect()
    return running, leftover, timers, loop_errors, caught


def _assert_clean(cycle_no, running, leftover, timers, loop_errors, caught):
    assert len(running) >= 10, f"cycle {cycle_no}: only {len(running)} tasks started"
    assert leftover == [], f"cycle {cycle_no}: tasks left pending: {leftover}"
    assert timers == [], f"cycle {cycle_no}: timers left pending: {timers}"
    assert loop_errors == [], f"cycle {cycle_no}: loop errors: {loop_errors}"
    bad = [
        w
        for w in caught
        if issubclass(w.category, (ResourceWarning, RuntimeWarning))
    ]
    assert bad == [], f"cycle {cycle_no}: warnings: {[str(w.message) for w in bad]}"


def test_lifespan_start_stop_is_clean_twice(_lifespan_sandbox):
    from api_server_fastapi import app

    baseline_threads = set(threading.enumerate())
    for cycle_no in range(2):
        result = _run_lifespan_cycle(app)
        _assert_clean(cycle_no, *result)
        assert set(threading.enumerate()) == baseline_threads, (
            f"cycle {cycle_no}: threads left alive: "
            f"{[t.name for t in set(threading.enumerate()) - baseline_threads]}"
        )


def test_shutdown_awaits_nifty_md_task(_lifespan_sandbox, monkeypatch):
    """The Nifty MD task is cancelled *and awaited* so its finally runs."""
    import api.reports_api.nifty_md as nifty_md

    cleaned = []

    async def _slow_cleanup():
        try:
            await asyncio.sleep(3600)
        except asyncio.CancelledError:
            await asyncio.sleep(0.2)
            cleaned.append(True)
            raise

    started = []

    def _start():
        task = asyncio.create_task(_slow_cleanup())
        started.append(task)
        return task

    monkeypatch.setenv("NIFTY_MD_WS", "1")
    monkeypatch.setattr(nifty_md, "start_nifty_md_task", _start)
    monkeypatch.setattr(nifty_md, "stop_nifty_md_task", lambda: None)

    from api_server_fastapi import app

    async def scenario():
        async with mod.lifespan(app):
            await asyncio.sleep(0.05)
        await asyncio.sleep(0)
        return started[0]

    task = asyncio.run(scenario())
    assert cleaned == [True]
    assert task.done()


def test_shutdown_cancels_request_spawned_screener_warm_tasks(_lifespan_sandbox, monkeypatch):
    """A warm started by a request must not outlive the lifespan."""
    releases = []

    async def _slow_warm(*_args, **_kwargs):
        try:
            await asyncio.sleep(3600)
        finally:
            await asyncio.sleep(0.1)
            releases.append(True)

    monkeypatch.setattr(mod, "_warm_screener_cache", _slow_warm)

    from api_server_fastapi import app

    async def scenario():
        async with mod.lifespan(app):
            assert mod._ensure_screener_warm("hygiene:key", "upstox", "intraday", "trending", {})
            await asyncio.sleep(0.05)
            warm = next(iter(mod._WARM_TASKS))
        await asyncio.sleep(0)
        # Checked before asyncio.run() closes the loop, which would cancel the
        # warm anyway: only the lifespan's own shutdown may have stopped it.
        return warm.done(), list(releases)

    try:
        warm_done, released = asyncio.run(scenario())
    finally:
        mod._WARM_TASKS.clear()
        mod._WARMING_SCREENERS.clear()
    assert released == [True]
    assert warm_done


def test_shutdown_closes_redis_even_when_connected_after_startup(_lifespan_sandbox, monkeypatch):
    """Redis can connect lazily mid-run; shutdown must close it either way."""
    import cache.redis_client as redis_client

    closed = []
    monkeypatch.setattr(redis_client, "close_redis", lambda: closed.append(True))

    from api_server_fastapi import app

    async def scenario():
        async with mod.lifespan(app):
            await asyncio.sleep(0.05)

    asyncio.run(scenario())
    assert closed == [True]


def test_shutdown_joins_market_connections_prebuild(_lifespan_sandbox, monkeypatch):
    """The daemon prebuild thread is joined (bounded) before the engine disposes."""
    import api.market_connections as market_connections

    finished = threading.Event()

    def _slow_prebuild():
        time.sleep(0.5)
        finished.set()

    monkeypatch.setattr(market_connections, "_prebuild_thread", None)
    monkeypatch.setenv("MARKET_CONNECTIONS_PREBUILD", "1")
    monkeypatch.setattr(market_connections, "_prebuild_connections_bg", _slow_prebuild)
    monkeypatch.setattr(
        mod, "_maybe_prebuild_connections", market_connections._maybe_prebuild_connections
    )

    from api_server_fastapi import app

    async def scenario():
        async with mod.lifespan(app):
            await asyncio.sleep(0.05)

    asyncio.run(scenario())
    assert finished.is_set()
    assert market_connections._prebuild_thread is None
