"""Live pattern loop wiring tests (``pattern_live_task`` in api_server_fastapi).

``chart_patterns.live`` is stubbed via ``sys.modules`` (it may not exist yet);
universes / the 1m fetcher / hit persistence are faked too -- no network,
no DB, no redis. Seams mirror ``test_chart_patterns_watch_snapshot.py``.
Config accessors in ``chart_patterns/config.py`` are env-read at call time.
"""

from __future__ import annotations

import asyncio
import json
import logging
import sys
import threading
import types
from datetime import datetime as _dt_real
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest

from chart_patterns import config as cp_config

pytestmark = pytest.mark.unit

_LIVE_ENV = (
    "PATTERN_LIVE_ENABLED",
    "PATTERN_LIVE_DETECT_WORKERS",
    "PATTERN_LIVE_POLL_INTERVAL_SEC",
    "PATTERN_LIVE_UNIVERSE",
    "PATTERN_LIVE_WATCHLIST",
    "PATTERN_LIVE_LOG_DIR",
)


@pytest.fixture(autouse=True)
def _clean_live_env(monkeypatch):
    for name in _LIVE_ENV:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("CI_MODE", "1")
    # Hermetic task tests never spawn real detect worker processes.
    monkeypatch.setenv("PATTERN_LIVE_DETECT_WORKERS", "0")
    # Prune/counter state is process-global in the server module; reset it so
    # first-flush-of-day assertions are independent of test order.
    import api_server_fastapi as _srv

    _srv._pattern_live_reset_sink_state()
    # Hermetic sink: never query the real instruments DB from tests.
    monkeypatch.setattr(_srv, "_pattern_live_load_symbol_names", lambda: {})


class _StopSeed(Exception):
    """Test-only abort raised from a fake sleep to end the looping seed task."""


def _install_live_stub(
    monkeypatch, *, poll_errors=(), hits_by_call=None, seed_fail_once=(),
    seed_false_once=(), on_poll=None,
):
    """Stub ``chart_patterns.live`` in sys.modules; returns (stub, calls)."""
    stub = types.ModuleType("chart_patterns.live")
    calls = {"poll": [], "assign": [], "seed": [], "engine": [], "store": []}
    seed_attempts: dict = {}

    class FakeStore:
        def __init__(self, log_dir=None):
            calls["store"].append(log_dir)
            self.log_dir = log_dir
            self.seeded = set()

        def has(self, sym, tf):
            return (sym, tf) in self.seeded

        def seed(self, sym, tf, df):
            self.seeded.add((sym, tf))

        def frame(self, sym, tf):
            return None

    class FakeEngine:
        def __init__(self, store, tiers, detect_fn=None, hit_sink=None):
            self.store = store
            self.tiers = tiers
            self.hit_sink = hit_sink
            calls["engine"].append(self)

    def assign_tiers(custom, fo, priority, core, fallback):
        calls["assign"].append(
            (list(custom), list(fo), list(priority), list(core), list(fallback))
        )
        return {"AAA": "T0", "BBB": "T2", "CCC": "T4"}

    def poll_i1_once(
        engine, symbols, fetch_i1, seen_prev_ts, executor=None, stop_event=None
    ):
        idx = len(calls["poll"])
        calls["poll"].append(
            (engine, list(symbols), fetch_i1, seen_prev_ts, executor, stop_event)
        )
        if on_poll is not None:
            on_poll(idx)
        for hit in (hits_by_call or {}).get(idx, []):
            if engine.hit_sink is not None:
                engine.hit_sink(hit)
        if idx < len(poll_errors) and poll_errors[idx] is not None:
            raise poll_errors[idx]
        return {"appended": len(symbols), "detections": 1, "gaps": 0}

    def seed_from_fetch(store, symbol, tfs, fetch_fn, bars=300):
        calls["seed"].append((symbol, list(tfs), bars, fetch_fn))
        seed_attempts[symbol] = seed_attempts.get(symbol, 0) + 1
        if symbol in seed_fail_once and seed_attempts[symbol] == 1:
            raise RuntimeError("seed boom")
        if symbol in seed_false_once and seed_attempts[symbol] == 1:
            return False  # every TF failed inside live.py; nothing seeded
        for tf in tfs:
            store.seed(symbol, tf, None)
        return True

    stub.RingStore = FakeStore
    stub.LiveEngine = FakeEngine
    stub.assign_tiers = assign_tiers
    stub.poll_i1_once = poll_i1_once
    stub.seed_from_fetch = seed_from_fetch
    stub.TIER_TIMEFRAMES = {"T0": ["15m"], "T2": ["1D"], "T4": ["1D"]}

    def record_health(*, success=False, stall_count=None, ws_last_tick_at=None):
        calls.setdefault("health", []).append((bool(success), stall_count))
        if ws_last_tick_at is not None:
            calls.setdefault("ws_ticks", []).append(ws_last_tick_at)

    stub.record_health = record_health
    monkeypatch.setitem(sys.modules, "chart_patterns.live", stub)
    return stub, calls


_UNIVERSES = {
    "all_equity_tradeable": ["AAA", "BBB", "CCC", "DDD"],
    "all_equity": ["AAA", "BBB", "CCC"],
    "nse_fo": ["BBB"],
    "nifty500": ["BBB"],
}


def _fake_universes(monkeypatch):
    monkeypatch.setattr(
        "chart_patterns.universes.get_universe",
        lambda uid: list(_UNIVERSES[uid]),
    )


def _install_mock_store(monkeypatch, *, prune_error=None):
    """Fake ``chart_patterns.store`` write path; returns (events, jobs, batches, prunes)."""
    events: list = []
    jobs: list = []
    batches: list = []
    prunes: list = []

    def fake_save_job(job):
        events.append("save_job")
        jobs.append(dict(job))
        return dict(job)

    def fake_prune(universe, timeframe, keep_job_id=None):
        events.append("prune")
        prunes.append((universe, timeframe, keep_job_id))
        if prune_error is not None:
            raise prune_error
        return 0

    def fake_batch(entries):
        events.append("batch")
        batches.append(entries)
        return sum(len(h) for _jid, h in entries)

    monkeypatch.setattr("chart_patterns.store.save_job", fake_save_job)
    monkeypatch.setattr("chart_patterns.store.delete_hits_for", fake_prune)
    monkeypatch.setattr("chart_patterns.store.save_hits_batch", fake_batch)
    return events, jobs, batches, prunes


def _hit(sym):
    return {"symbol": sym, "pattern_id": "bull_flag"}


def _fake_seed_task(done_symbols):
    """Stand-in seed task: marks ``done_symbols`` seeded-done, then idles.

    Deterministic under the task tests' mocked sleeps: marking happens
    synchronously in the task's first step, which the loop schedules before
    the first poll's gating. Returns ``(fake_fn, state)``; ``state`` records
    cancellation so tests can assert the finally-block cleanup ran.
    """
    state = {"cancelled": False}

    async def fake_seed_task(
        live_mod, store, tiers, *, seeded_done=None, get_tiers=None, **_kw
    ):
        if seeded_done is not None:
            seeded_done.update(done_symbols)
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            state["cancelled"] = True
            raise

    return fake_seed_task, state


def _noop_sleep():
    """AsyncMock sleep that records durations and returns immediately."""
    sleeps: list = []

    async def fake_sleep(secs):
        sleeps.append(secs)

    mock = AsyncMock(side_effect=fake_sleep)
    return mock, sleeps


# --- config accessors (env read at call time) --------------------------------

def test_config_enabled(monkeypatch):
    assert cp_config.pattern_live_enabled() is True
    for raw in ("0", "false", "no", "off", "FALSE"):
        monkeypatch.setenv("PATTERN_LIVE_ENABLED", raw)
        assert cp_config.pattern_live_enabled() is False, raw
    monkeypatch.setenv("PATTERN_LIVE_ENABLED", "1")
    assert cp_config.pattern_live_enabled() is True
    monkeypatch.setenv("PATTERN_LIVE_ENABLED", "banana")
    assert cp_config.pattern_live_enabled() is True  # fail-open kill switch


def test_config_universe_mode(monkeypatch):
    assert cp_config.pattern_live_universe_mode() == "tradeable"
    monkeypatch.setenv("PATTERN_LIVE_UNIVERSE", "core")
    assert cp_config.pattern_live_universe_mode() == "core"
    monkeypatch.setenv("PATTERN_LIVE_UNIVERSE", "CORE")
    assert cp_config.pattern_live_universe_mode() == "core"
    monkeypatch.setenv("PATTERN_LIVE_UNIVERSE", "bogus")
    assert cp_config.pattern_live_universe_mode() == "tradeable"


def test_config_watchlist(monkeypatch):
    assert cp_config.pattern_live_watchlist() == []
    monkeypatch.setenv("PATTERN_LIVE_WATCHLIST", "aaa, BBB,,aaa ,ccc")
    assert cp_config.pattern_live_watchlist() == ["AAA", "BBB", "CCC"]


def test_config_intervals(monkeypatch):
    assert cp_config.pattern_live_poll_interval_sec() == 60
    monkeypatch.setenv("PATTERN_LIVE_POLL_INTERVAL_SEC", "banana")
    assert cp_config.pattern_live_poll_interval_sec() == 60
    monkeypatch.setenv("PATTERN_LIVE_POLL_INTERVAL_SEC", "0")
    assert cp_config.pattern_live_poll_interval_sec() == 5  # floor clamp

    # Uniform seed-bars env/accessor removed: live.SEED_BARS_BY_TF is
    # authoritative and the seed path always passes bars=None.
    assert not hasattr(cp_config, "pattern_live_seed_bars")
    assert not hasattr(cp_config, "PATTERN_LIVE_SEED_BARS")
    # Import-time PATTERN_LIVE_* constants removed (dead; accessors only).
    for name in (
        "PATTERN_LIVE_ENABLED",
        "PATTERN_LIVE_DETECT_WORKERS",
        "PATTERN_LIVE_POLL_INTERVAL_SEC",
        "PATTERN_LIVE_UNIVERSE",
        "PATTERN_LIVE_WATCHLIST",
        "PATTERN_LIVE_LOG_DIR",
    ):
        assert not hasattr(cp_config, name), name


def test_config_detect_workers(monkeypatch):
    monkeypatch.delenv("PATTERN_LIVE_DETECT_WORKERS", raising=False)
    assert cp_config.pattern_live_detect_workers() == 4
    monkeypatch.setenv("PATTERN_LIVE_DETECT_WORKERS", "2")
    assert cp_config.pattern_live_detect_workers() == 2
    monkeypatch.setenv("PATTERN_LIVE_DETECT_WORKERS", "0")
    assert cp_config.pattern_live_detect_workers() == 0  # inline sequential
    monkeypatch.setenv("PATTERN_LIVE_DETECT_WORKERS", "-3")
    assert cp_config.pattern_live_detect_workers() == 0  # clamped, not negative
    monkeypatch.setenv("PATTERN_LIVE_DETECT_WORKERS", "banana")
    assert cp_config.pattern_live_detect_workers() == 4


def test_config_log_dir(monkeypatch, tmp_path):
    default = cp_config.pattern_live_log_dir()
    assert str(default).endswith(str(Path("pattern_cache") / "live"))
    monkeypatch.setenv("PATTERN_LIVE_LOG_DIR", str(tmp_path))
    assert cp_config.pattern_live_log_dir() == tmp_path


def test_config_log_dir_warns_inside_repo_but_returns_path(monkeypatch, caplog):
    repo_src = Path(cp_config.__file__).resolve().parents[1] / "src"
    monkeypatch.setenv("PATTERN_LIVE_LOG_DIR", str(repo_src))
    with caplog.at_level(logging.WARNING, logger="chart_patterns.config"):
        # Warn-only guard: the operator path is still returned verbatim.
        assert cp_config.pattern_live_log_dir() == repo_src
    mine = [r for r in caplog.records if r.name == "chart_patterns.config"]
    assert len(mine) == 1
    assert "committable" in mine[0].getMessage()


def test_config_log_dir_no_warning_default_allowed_or_outside(monkeypatch, tmp_path, caplog):
    with caplog.at_level(logging.WARNING, logger="chart_patterns.config"):
        monkeypatch.delenv("PATTERN_LIVE_LOG_DIR", raising=False)
        cp_config.pattern_live_log_dir()  # default: never warns
        allowed = (
            Path(cp_config.__file__).resolve().parents[2]
            / "stock-screener-ui" / "experiments" / "data" / "pattern_cache" / "live"
        )
        monkeypatch.setenv("PATTERN_LIVE_LOG_DIR", str(allowed))
        assert cp_config.pattern_live_log_dir() == allowed
        monkeypatch.setenv("PATTERN_LIVE_LOG_DIR", str(tmp_path))  # outside repo
        assert cp_config.pattern_live_log_dir() == tmp_path
    mine = [r for r in caplog.records if r.name == "chart_patterns.config"]
    assert mine == []


# --- task behaviour ------------------------------------------------------------

async def test_disabled_env_returns_without_polling(monkeypatch, tmp_path):
    from api_server_fastapi import pattern_live_task

    monkeypatch.setenv("PATTERN_LIVE_ENABLED", "0")
    monkeypatch.setenv("PATTERN_LIVE_LOG_DIR", str(tmp_path))
    _stub, calls = _install_live_stub(monkeypatch)

    await pattern_live_task()  # returns immediately, live module untouched

    assert calls["poll"] == []
    assert calls["engine"] == []
    assert calls["store"] == []
    assert calls["assign"] == []


async def test_one_poll_cycle_calls_poll_i1_once_with_tier_symbols(monkeypatch, tmp_path):
    from api_server_fastapi import pattern_live_task

    monkeypatch.setenv("PATTERN_LIVE_LOG_DIR", str(tmp_path))
    monkeypatch.setenv("PATTERN_LIVE_WATCHLIST", "AAA")
    _fake_universes(monkeypatch)
    hit = {"symbol": "AAA", "timeframe": "15m", "pattern_id": "bull_flag"}
    _stub, calls = _install_live_stub(
        monkeypatch,
        poll_errors=(None, asyncio.CancelledError()),
        hits_by_call={0: [hit]},
    )

    def fake_fetch(symbols):
        return {s: {"live": None, "prev": None} for s in symbols}

    monkeypatch.setattr(
        "market_data.market_data.fetch_ohlc_batch_i1", fake_fetch, raising=False
    )
    saved_jobs: list = []
    saved_batches: list = []
    prunes: list = []

    def fake_prune(universe, timeframe, keep_job_id=None):
        prunes.append((universe, timeframe, keep_job_id))
        return 0

    mock_sleep, _sleeps = _noop_sleep()
    fake_seed, _seed_state = _fake_seed_task(("AAA", "BBB", "CCC"))

    with patch("api_server_fastapi._pattern_live_poll_allowed", return_value=True), patch(
        "api_server_fastapi.asyncio.sleep", mock_sleep
    ), patch(
        "api_server_fastapi._pattern_live_seed_task", fake_seed
    ), patch(
        "chart_patterns.store.save_job",
        lambda job: saved_jobs.append(job) or dict(job),
    ), patch(
        "chart_patterns.store.delete_hits_for", fake_prune
    ), patch(
        "chart_patterns.store.save_hits_batch",
        lambda entries: saved_batches.append(entries)
        or sum(len(h) for _jid, h in entries),
    ):
        await pattern_live_task()

    # One successful poll, then the stubbed CancelledError ends the loop.
    assert len(calls["poll"]) == 2
    engine, symbols, fetch_i1, seen, executor, stop_event = calls["poll"][0]
    assert executor is None  # workers=0 fixture: sequential detection
    assert isinstance(stop_event, threading.Event)  # always created + passed
    assert symbols == ["AAA", "BBB", "CCC"]
    assert fetch_i1 is fake_fetch
    assert isinstance(seen, dict)
    assert calls["poll"][1][3] is seen  # same seen_prev_ts threaded through
    assert engine is calls["engine"][0]
    assert calls["store"] == [str(tmp_path)]

    # Tier mapping: custom / fo / priority(nifty500) / core(all_equity) /
    # fallback(tradeable minus core).
    custom, fo, priority, core, fallback = calls["assign"][0]
    assert custom == ["AAA"]
    assert fo == ["BBB"]
    assert priority == ["BBB"]
    assert core == ["AAA", "BBB", "CCC"]
    assert fallback == ["DDD"]

    # Emitted hit persisted under the daily live job for its timeframe.
    assert len(saved_jobs) == 1
    job = saved_jobs[0]
    assert job["universe"] == "live"
    assert job["timeframe"] == "15m"
    assert job["status"] == "completed"
    assert job["job_id"].startswith("cpj_live_")
    assert job["job_id"].endswith("_15m")
    assert (job["total"], job["done"]) == (1, 1)
    assert "scan_signature" not in job["params"]
    # First flush of the day prunes prior days' hits, keeping today's job.
    assert prunes == [("live", "15m", job["job_id"])]
    assert len(saved_batches) == 1
    batch_job_id, batch_hits = saved_batches[0][0]
    assert batch_job_id == job["job_id"]
    assert batch_hits[0]["symbol"] == "AAA"
    assert batch_hits[0]["timeframe"] == "15m"


async def test_poll_exception_is_caught_and_loop_continues(monkeypatch, tmp_path):
    from api_server_fastapi import pattern_live_task

    monkeypatch.setenv("PATTERN_LIVE_LOG_DIR", str(tmp_path))
    _fake_universes(monkeypatch)
    _stub, calls = _install_live_stub(
        monkeypatch,
        poll_errors=(RuntimeError("boom"), asyncio.CancelledError()),
    )
    monkeypatch.setattr(
        "market_data.market_data.fetch_ohlc_batch_i1",
        lambda symbols: {},
        raising=False,
    )
    mock_sleep, sleeps = _noop_sleep()
    fake_seed, _seed_state = _fake_seed_task(("AAA", "BBB", "CCC"))

    with patch("api_server_fastapi._pattern_live_poll_allowed", return_value=True), patch(
        "api_server_fastapi.asyncio.sleep", mock_sleep
    ), patch(
        "api_server_fastapi._pattern_live_seed_task", fake_seed
    ):
        await pattern_live_task()  # RuntimeError swallowed, CancelledError breaks

    assert len(calls["poll"]) == 2
    # No failure-branch sleep: first sleep(5), then only the loop-top aligned
    # sleep before the second poll (the old code added a full interval here).
    assert len(sleeps) == 2
    assert sleeps[0] == 5


async def test_poll_exception_still_flushes_sunk_hits(monkeypatch, tmp_path):
    """A poll that sinks hits then raises must not leave them buffered forever:
    the per-cycle flush runs even on failure (no alert for the failed cycle)."""
    from api_server_fastapi import pattern_live_task

    monkeypatch.setenv("PATTERN_LIVE_LOG_DIR", str(tmp_path))
    _fake_universes(monkeypatch)
    hit = {"symbol": "AAA", "timeframe": "15m", "pattern_id": "bull_flag"}
    _stub, calls = _install_live_stub(
        monkeypatch,
        poll_errors=(RuntimeError("boom"), asyncio.CancelledError()),
        hits_by_call={0: [hit]},
    )
    monkeypatch.setattr(
        "market_data.market_data.fetch_ohlc_batch_i1",
        lambda symbols: {},
        raising=False,
    )
    events, _jobs, batches, _prunes = _install_mock_store(monkeypatch)
    mock_sleep, _sleeps = _noop_sleep()
    fake_seed, _seed_state = _fake_seed_task(("AAA",))

    with patch("api_server_fastapi._pattern_live_poll_allowed", return_value=True), patch(
        "api_server_fastapi.asyncio.sleep", mock_sleep
    ), patch("api_server_fastapi._pattern_live_seed_task", fake_seed):
        await pattern_live_task()

    assert len(calls["poll"]) == 2
    # The failed cycle's hit reached the store on that same cycle.
    assert [h["symbol"] for _jid, hits in batches[0] for h in hits] == ["AAA"]
    assert "batch" in events


async def test_dead_ws_handle_is_reconnected(monkeypatch, tmp_path):
    """A WS whose streamer thread died is stopped and started again (one warn)."""
    from api_server_fastapi import pattern_live_task

    monkeypatch.setenv("PATTERN_LIVE_LOG_DIR", str(tmp_path))
    _fake_universes(monkeypatch)

    class FakeWS:
        def __init__(self):
            self.running = True

        def is_running(self):
            return self.running

    handles = [FakeWS(), FakeWS()]
    started: list = []
    stopped: list = []

    def fake_start(tiers, store, sink):
        handle = handles[len(started)]
        started.append(handle)
        return handle

    def fake_stop(handle):
        stopped.append(handle)
        handle.running = False

    def on_poll(idx):
        if idx == 0:
            handles[0].running = False  # streamer thread dies after cycle 1

    _stub, calls = _install_live_stub(
        monkeypatch,
        poll_errors=(None, asyncio.CancelledError()),
        on_poll=on_poll,
    )
    monkeypatch.setattr(
        "market_data.market_data.fetch_ohlc_batch_i1",
        lambda symbols: {},
        raising=False,
    )
    _install_mock_store(monkeypatch)
    mock_sleep, _sleeps = _noop_sleep()
    fake_seed, _seed_state = _fake_seed_task(("AAA",))

    with patch("api_server_fastapi._pattern_live_poll_allowed", return_value=True), patch(
        "api_server_fastapi.asyncio.sleep", mock_sleep
    ), patch("api_server_fastapi._pattern_live_seed_task", fake_seed), patch(
        "api_server_fastapi._pattern_live_start_ws", fake_start
    ), patch("api_server_fastapi._pattern_live_stop_ws", fake_stop):
        await pattern_live_task()

    assert started == [handles[0], handles[1]]
    assert stopped[0] is handles[0]
    assert stopped[-1] is handles[1]  # finally stops the live handle


async def test_ws_silence_with_live_thread_restarts_once_and_window_resets(
    monkeypatch, tmp_path, capsys
):
    """A WS thread that stays alive but delivers no frame for N min is
    restarted exactly once; a resumed frame resets the stall window."""
    from api_server_fastapi import pattern_live_task

    monkeypatch.setenv("PATTERN_LIVE_LOG_DIR", str(tmp_path))
    monkeypatch.setenv("PATTERN_LIVE_WATCHDOG_MINUTES", "5")
    _fake_universes(monkeypatch)

    clock = [1000.0]
    monkeypatch.setattr(
        "api_server_fastapi._pattern_live_monotonic", lambda: clock[0]
    )
    import chart_patterns.live_ws as live_ws

    handles: list = []

    class FakeWS:
        """WS whose liveness is the real heartbeat: junk frames don't count."""

        def __init__(self):
            self.running = True
            self.heartbeat = live_ws._StreamerHandle(None, None, [], {}, 10)
            self.heartbeat._closed.clear()
            self.heartbeat._started_mono = clock[0]

        def is_running(self):
            return self.running

        def last_tick_at(self):
            return self.heartbeat.last_tick_at()

        def seconds_since_last_tick(self, now=None):
            return self.heartbeat.seconds_since_last_tick(
                clock[0] if now is None else now
            )

        def feed(self, frame):
            self.heartbeat._on_message(frame, now=clock[0])

    def fake_start(tiers, store, sink):
        handle = FakeWS()
        handles.append(handle)
        return handle

    def fake_stop(handle):
        handle.running = False

    def on_poll(idx):
        if idx == 0:
            # Junk-only frames never refresh the heartbeat; 5m01s after the
            # connection start the socket must be treated as stalled.
            handles[0].feed({"junk": 1})
            handles[0].feed({"symbol": "AAA"})  # no ltp
            clock[0] = 1301.0
        elif idx == 1:
            clock[0] = 1350.0
            handles[1].feed({"junk": 2})  # still silent on the new socket
        elif idx == 2:
            clock[0] = 1640.0
            handles[1].feed({"symbol": "AAA", "ltp": 100.0})  # one real tick

    _stub, calls = _install_live_stub(
        monkeypatch,
        poll_errors=(None, None, None, asyncio.CancelledError()),
        on_poll=on_poll,
    )
    monkeypatch.setattr(
        "market_data.market_data.fetch_ohlc_batch_i1",
        lambda symbols: {},
        raising=False,
    )
    _install_mock_store(monkeypatch)
    mock_sleep, _sleeps = _noop_sleep()
    fake_seed, _seed_state = _fake_seed_task(("AAA",))

    with patch("api_server_fastapi._pattern_live_poll_allowed", return_value=True), patch(
        "api_server_fastapi.asyncio.sleep", mock_sleep
    ), patch("api_server_fastapi._pattern_live_seed_task", fake_seed), patch(
        "api_server_fastapi._pattern_live_start_ws", fake_start
    ), patch("api_server_fastapi._pattern_live_stop_ws", fake_stop):
        await pattern_live_task()

    out = capsys.readouterr().out
    assert out.count("no WS frame") == 1
    assert len(handles) == 2  # startup + exactly one stall restart
    assert [
        c for c in calls["health"] if c[0] is False and c[1] is not None
    ] == [(False, 1)]
    assert handles[1].last_tick_at() in calls["ws_ticks"]


async def test_watchdog_forces_ws_reconnect_and_reseed_after_stall(
    monkeypatch, tmp_path, capsys
):
    """No successful cycle for N min -> one warning, WS reconnect, seed restart,
    stall_count/last_success_at health recorded."""
    from api_server_fastapi import pattern_live_task

    monkeypatch.setenv("PATTERN_LIVE_LOG_DIR", str(tmp_path))
    monkeypatch.setenv("PATTERN_LIVE_WATCHDOG_MINUTES", "5")
    _fake_universes(monkeypatch)

    clock = [1000.0]
    monkeypatch.setattr(
        "api_server_fastapi._pattern_live_monotonic", lambda: clock[0]
    )
    real_sleep = asyncio.sleep
    seed_starts: list = []

    async def looping_seed_task(
        live_mod, store, tiers, *, seeded_done=None, get_tiers=None, **_kw
    ):
        seed_starts.append(True)
        while True:
            if seeded_done is not None:
                seeded_done.update({"AAA", "BBB", "CCC"})
            await real_sleep(0)

    started: list = []

    def fake_start(tiers, store, sink):
        started.append(True)
        return None

    def on_poll(idx):
        if idx == 1:
            clock[0] = 1301.0  # > 5 min after the only success

    _stub, calls = _install_live_stub(
        monkeypatch,
        poll_errors=(None, RuntimeError("boom"), asyncio.CancelledError()),
        on_poll=on_poll,
    )
    monkeypatch.setattr(
        "market_data.market_data.fetch_ohlc_batch_i1",
        lambda symbols: {},
        raising=False,
    )
    _install_mock_store(monkeypatch)
    mock_sleep, _sleeps = _noop_sleep()

    with patch("api_server_fastapi._pattern_live_poll_allowed", return_value=True), patch(
        "api_server_fastapi.asyncio.sleep", mock_sleep
    ), patch(
        "api_server_fastapi._pattern_live_seed_task", looping_seed_task
    ), patch("api_server_fastapi._pattern_live_start_ws", fake_start):
        await pattern_live_task()

    out = capsys.readouterr().out
    assert out.count("WATCHDOG: no successful cycle") == 1
    assert (True, 0) in calls["health"]
    assert (False, 1) in calls["health"]
    assert len(started) == 2  # startup + watchdog reconnect
    assert len(seed_starts) == 2  # watchdog replaced the seed task


async def test_lost_seed_task_is_restarted(monkeypatch, tmp_path, capsys):
    """A seed task that dies is noticed, logged once and replaced."""
    from api_server_fastapi import pattern_live_task

    monkeypatch.setenv("PATTERN_LIVE_LOG_DIR", str(tmp_path))
    _fake_universes(monkeypatch)
    starts: list = []

    async def dying_once_seed_task(
        live_mod, store, tiers, *, seeded_done=None, get_tiers=None, **_kw
    ):
        starts.append(True)
        if seeded_done is not None:
            seeded_done.update({"AAA", "BBB", "CCC"})
        if len(starts) == 1:
            raise RuntimeError("seed died")
        await asyncio.Event().wait()

    _stub, calls = _install_live_stub(
        monkeypatch, poll_errors=(None, asyncio.CancelledError())
    )
    monkeypatch.setattr(
        "market_data.market_data.fetch_ohlc_batch_i1",
        lambda symbols: {},
        raising=False,
    )
    _install_mock_store(monkeypatch)
    mock_sleep, _sleeps = _noop_sleep()

    with patch("api_server_fastapi._pattern_live_poll_allowed", return_value=True), patch(
        "api_server_fastapi.asyncio.sleep", mock_sleep
    ), patch(
        "api_server_fastapi._pattern_live_seed_task", dying_once_seed_task
    ):
        await pattern_live_task()

    assert len(starts) == 2  # dead task replaced
    out = capsys.readouterr().out
    assert out.count("seed task exited") == 1
    assert len(calls["poll"]) == 2  # polling continued


def test_pattern_live_state_pruned_to_current_tiers():
    from api_server_fastapi import _pattern_live_prune_state

    seen = {"AAA": 1, "GONE": 2}
    done = {"AAA", "GONE"}
    _pattern_live_prune_state(seen, done, {"AAA": "T0"})
    assert seen == {"AAA": 1}
    assert done == {"AAA"}


def test_hit_sink_buffer_is_capped():
    from api_server_fastapi import (
        _PATTERN_LIVE_HIT_BUFFER_MAX,
        _pattern_live_make_hit_sink,
    )

    buffer: list = []
    sink = _pattern_live_make_hit_sink(buffer)
    total = _PATTERN_LIVE_HIT_BUFFER_MAX + 50
    sink([{"i": i} for i in range(total)])
    assert len(buffer) == _PATTERN_LIVE_HIT_BUFFER_MAX
    assert buffer[-1] == {"i": total - 1}  # newest kept, oldest dropped


async def test_poll_gated_to_seeded_symbols_and_logs_duration(monkeypatch, tmp_path, capsys):
    """Seed/poll race gate: only seeded-done symbols are polled (tiers stay
    full on the engine), and the cycle log line carries a duration."""
    from api_server_fastapi import pattern_live_task

    monkeypatch.setenv("PATTERN_LIVE_LOG_DIR", str(tmp_path))
    _fake_universes(monkeypatch)
    _stub, calls = _install_live_stub(
        monkeypatch,
        poll_errors=(None, asyncio.CancelledError()),
    )
    monkeypatch.setattr(
        "market_data.market_data.fetch_ohlc_batch_i1",
        lambda symbols: {},
        raising=False,
    )
    mock_sleep, _sleeps = _noop_sleep()
    fake_seed, _seed_state = _fake_seed_task(("AAA",))  # BBB/CCC never resolve

    with patch("api_server_fastapi._pattern_live_poll_allowed", return_value=True), patch(
        "api_server_fastapi.asyncio.sleep", mock_sleep
    ), patch(
        "api_server_fastapi._pattern_live_seed_task", fake_seed
    ):
        await pattern_live_task()

    assert calls["poll"][0][1] == ["AAA"]
    assert calls["engine"][0].tiers == {"AAA": "T0", "BBB": "T2", "CCC": "T4"}
    out = capsys.readouterr().out
    assert "symbols=1" in out
    assert "duration=" in out


async def test_detect_pool_owned_by_engine_and_shutdown(monkeypatch, tmp_path):
    """workers>=1 (mocked factory): the engine owns the pool (no poll override)
    and the finally shuts it down gracefully (bounded, queued futures cancelled)."""
    from api_server_fastapi import pattern_live_task

    monkeypatch.setenv("PATTERN_LIVE_LOG_DIR", str(tmp_path))
    monkeypatch.setenv("PATTERN_LIVE_DETECT_WORKERS", "2")
    _fake_universes(monkeypatch)
    _stub, calls = _install_live_stub(
        monkeypatch,
        poll_errors=(None, asyncio.CancelledError()),
    )
    monkeypatch.setattr(
        "market_data.market_data.fetch_ohlc_batch_i1",
        lambda symbols: {},
        raising=False,
    )

    class FakePool:
        def __init__(self):
            self.shutdown_calls: list = []

        def shutdown(self, wait=True, cancel_futures=False):
            self.shutdown_calls.append((wait, cancel_futures))

    pool = FakePool()
    factory_calls: list = []

    def fake_make(workers):
        factory_calls.append(workers)
        return pool

    mock_sleep, _sleeps = _noop_sleep()
    fake_seed, _seed_state = _fake_seed_task(("AAA", "BBB", "CCC"))

    with patch("api_server_fastapi._pattern_live_poll_allowed", return_value=True), patch(
        "api_server_fastapi.asyncio.sleep", mock_sleep
    ), patch(
        "api_server_fastapi._pattern_live_seed_task", fake_seed
    ), patch(
        "api_server_fastapi._pattern_live_make_executor", fake_make
    ):
        await pattern_live_task()

    assert factory_calls == [2]
    # The pool is handed to the engine, not re-passed as a poll override, so a
    # rebuilt pool can replace it transparently.
    assert calls["poll"][0][4] is None
    assert calls["engine"][0].executor is pool
    # Bounded graceful shutdown via to_thread: wait=True, cancel queued work.
    assert pool.shutdown_calls == [(True, True)]


async def test_stop_event_set_before_finally_flush_and_shutdown_budgets(
    monkeypatch, tmp_path
):
    """Finally order/budgets: stop_event set first, then shielded flush
    (timeout 2s), then bounded pool shutdown (timeout 1s), then seed cancel."""
    from api_server_fastapi import pattern_live_task

    monkeypatch.setenv("PATTERN_LIVE_LOG_DIR", str(tmp_path))
    monkeypatch.setenv("PATTERN_LIVE_DETECT_WORKERS", "2")
    _fake_universes(monkeypatch)
    _stub, calls = _install_live_stub(
        monkeypatch,
        poll_errors=(None, asyncio.CancelledError()),
    )
    monkeypatch.setattr(
        "market_data.market_data.fetch_ohlc_batch_i1",
        lambda symbols: {},
        raising=False,
    )

    class FakePool:
        def __init__(self):
            self.shutdown_calls: list = []

        def shutdown(self, wait=True, cancel_futures=False):
            self.shutdown_calls.append((wait, cancel_futures))

    pool = FakePool()

    def fake_make(_workers):
        return pool

    flush_seen: list = []

    async def fake_flush(buffer, *, log_dir):
        ev = calls["poll"][0][5] if calls["poll"] else None
        flush_seen.append(ev.is_set() if ev is not None else None)
        return 0

    real_wait_for = asyncio.wait_for
    wait_timeouts: list = []

    async def recording_wait_for(awaitable, timeout=None, **kw):
        wait_timeouts.append(timeout)
        return await real_wait_for(awaitable, timeout=timeout, **kw)

    mock_sleep, _sleeps = _noop_sleep()
    fake_seed, seed_state = _fake_seed_task(("AAA", "BBB", "CCC"))

    with patch("api_server_fastapi._pattern_live_poll_allowed", return_value=True), patch(
        "api_server_fastapi.asyncio.sleep", mock_sleep
    ), patch(
        "api_server_fastapi._pattern_live_seed_task", fake_seed
    ), patch(
        "api_server_fastapi._pattern_live_make_executor", fake_make
    ), patch(
        "api_server_fastapi._flush_pattern_live_hits", fake_flush
    ), patch(
        "api_server_fastapi.asyncio.wait_for", recording_wait_for
    ):
        await pattern_live_task()

    stop_event = calls["poll"][0][5]
    assert isinstance(stop_event, threading.Event)
    assert stop_event.is_set() is True
    # Cycle flush runs unset; finally flush runs after stop_event.set().
    assert flush_seen == [False, True]
    assert wait_timeouts == [2, 1]  # finally flush bound, pool shutdown bound
    assert pool.shutdown_calls == [(True, True)]
    assert seed_state["cancelled"] is True


async def test_cancellation_after_sink_flushes_buffered_hits(monkeypatch, tmp_path):
    """A hit sunk by a poll that then raises CancelledError must still reach
    the DB sink via the finally flush (regression: the buffered hit was
    previously dropped on cancellation)."""
    from api_server_fastapi import pattern_live_task

    monkeypatch.setenv("PATTERN_LIVE_LOG_DIR", str(tmp_path))
    _fake_universes(monkeypatch)
    hit = {**_hit("AAA"), "timeframe": "15m"}
    _stub, calls = _install_live_stub(
        monkeypatch,
        poll_errors=(asyncio.CancelledError(),),
        hits_by_call={0: [hit]},
    )
    _events, _jobs, batches, _prunes = _install_mock_store(monkeypatch)
    mock_sleep, _sleeps = _noop_sleep()
    fake_seed, _seed_state = _fake_seed_task(("AAA", "BBB", "CCC"))

    with patch("api_server_fastapi._pattern_live_poll_allowed", return_value=True), patch(
        "api_server_fastapi.asyncio.sleep", mock_sleep
    ), patch(
        "api_server_fastapi._pattern_live_seed_task", fake_seed
    ):
        await pattern_live_task()

    assert len(calls["poll"]) == 1
    assert batches, "finally flush must persist the sunk hit"
    assert batches[0][0][1][0]["symbol"] == "AAA"
    assert batches[0][0][1][0]["timeframe"] == "15m"


async def test_enabled_flip_mid_run_stops_loop_and_cancels_seed(monkeypatch, tmp_path):
    """PATTERN_LIVE_ENABLED flipped off mid-run: loop-top recheck breaks the
    loop (no further polls) and the finally cancels the seed task."""
    from api_server_fastapi import pattern_live_task

    monkeypatch.setenv("PATTERN_LIVE_LOG_DIR", str(tmp_path))
    _fake_universes(monkeypatch)

    def flip_off(idx):
        if idx == 0:
            monkeypatch.setenv("PATTERN_LIVE_ENABLED", "0")

    _stub, calls = _install_live_stub(
        monkeypatch,
        poll_errors=(None, None, asyncio.CancelledError()),  # backstop
        on_poll=flip_off,
    )
    monkeypatch.setattr(
        "market_data.market_data.fetch_ohlc_batch_i1",
        lambda symbols: {},
        raising=False,
    )
    mock_sleep, _sleeps = _noop_sleep()
    fake_seed, seed_state = _fake_seed_task(("AAA", "BBB", "CCC"))

    with patch("api_server_fastapi._pattern_live_poll_allowed", return_value=True), patch(
        "api_server_fastapi.asyncio.sleep", mock_sleep
    ), patch(
        "api_server_fastapi._pattern_live_seed_task", fake_seed
    ):
        await asyncio.wait_for(pattern_live_task(), timeout=10)

    assert len(calls["poll"]) == 1
    assert seed_state["cancelled"] is True


async def test_missing_live_module_idles_without_crashing(monkeypatch):
    from api_server_fastapi import pattern_live_task

    monkeypatch.setitem(sys.modules, "chart_patterns.live", None)
    sleeps: list = []

    async def fake_sleep(secs):
        sleeps.append(secs)
        raise asyncio.CancelledError()

    with patch("api_server_fastapi.asyncio.sleep", new_callable=AsyncMock) as mock_sleep:
        mock_sleep.side_effect = fake_sleep
        await pattern_live_task()

    assert sleeps == [60]


# --- helpers -------------------------------------------------------------------

def test_pattern_live_make_executor_degrades(monkeypatch):
    from api_server_fastapi import _pattern_live_make_executor

    assert _pattern_live_make_executor(0) is None
    assert _pattern_live_make_executor(-2) is None
    assert _pattern_live_make_executor("banana") is None
    assert _pattern_live_make_executor(None) is None

    def boom(*_a, **_k):
        raise RuntimeError("no forkserver")

    monkeypatch.setattr("concurrent.futures.ProcessPoolExecutor", boom)
    assert _pattern_live_make_executor(2) is None  # degraded, never raises

    # Forkserver unavailable -> sequential degrade, never fork fallback.
    def _no_forkserver(name=None):
        raise ValueError("forkserver unsupported")

    monkeypatch.setattr("multiprocessing.get_context", _no_forkserver)
    assert _pattern_live_make_executor(2) is None


def test_pattern_live_make_executor_forkserver_clamp_initializer(monkeypatch):
    from api_server_fastapi import _pattern_live_make_executor

    ctx_names: list = []
    sentinel_ctx = object()

    def fake_get_context(name=None):
        ctx_names.append(name)
        return sentinel_ctx

    captured: dict = {}
    sentinel_pool = object()

    def fake_pool(*_a, **kwargs):
        captured.update(kwargs)
        return sentinel_pool

    def fake_init():
        pass

    monkeypatch.setattr("multiprocessing.get_context", fake_get_context)
    monkeypatch.setattr("concurrent.futures.ProcessPoolExecutor", fake_pool)
    monkeypatch.setattr("chart_patterns.parallel.max_workers", lambda *a, **k: 2)
    monkeypatch.setattr(
        "chart_patterns.live._worker_init_pdeathsig", fake_init, raising=False
    )

    # Requested 16 clamps to parallel.max_workers() (=2 mocked here).
    assert _pattern_live_make_executor(16) is sentinel_pool
    assert ctx_names == ["forkserver"]
    assert captured["max_workers"] == 2
    assert captured["mp_context"] is sentinel_ctx
    assert captured["initializer"] is fake_init

    # Below the cap passes through; missing initializer -> kwarg omitted.
    captured.clear()
    ctx_names.clear()
    monkeypatch.delattr("chart_patterns.live._worker_init_pdeathsig", raising=False)
    assert _pattern_live_make_executor(1) is sentinel_pool
    assert captured["max_workers"] == 1
    assert "initializer" not in captured


def test_pattern_live_poll_allowed_grace_truth_table(monkeypatch):
    """Trading-day grace window 15:30-15:38 polls; 15:39+, weekends, holidays don't."""
    import api_server_fastapi as srv
    import config as app_config

    class FakeDateTime:
        fixed = None

        @classmethod
        def now(cls, tz=None):
            return cls.fixed

    monkeypatch.setattr(srv, "datetime", FakeDateTime)
    state = {"open": False, "holiday": False}
    monkeypatch.setattr(
        "trading.utils.is_market_open", lambda dt=None: state["open"]
    )
    monkeypatch.setattr(
        "trading.utils.is_trading_holiday", lambda dt=None: state["holiday"]
    )

    def at(y, m, d, hh, mm, ss=0):
        FakeDateTime.fixed = _dt_real(y, m, d, hh, mm, ss, tzinfo=app_config.IST)

    # 2026-12-14 is a Monday; 2026-12-12 is a Saturday.
    state.update(open=False, holiday=False)
    at(2026, 12, 14, 15, 30, 30)
    assert srv._pattern_live_poll_allowed() is True  # grace window start
    at(2026, 12, 14, 15, 35, 0)
    assert srv._pattern_live_poll_allowed() is True  # retry after overrun/denial
    at(2026, 12, 14, 15, 38, 59)
    assert srv._pattern_live_poll_allowed() is True  # grace window end
    at(2026, 12, 14, 15, 39, 0)
    assert srv._pattern_live_poll_allowed() is False

    state["open"] = True
    at(2026, 12, 14, 15, 29, 30)
    assert srv._pattern_live_poll_allowed() is True  # via market-open

    state.update(open=False, holiday=False)
    at(2026, 12, 12, 15, 35, 0)
    assert srv._pattern_live_poll_allowed() is False  # weekend

    state.update(open=False, holiday=True)
    at(2026, 12, 14, 15, 35, 0)
    assert srv._pattern_live_poll_allowed() is False  # holiday


async def test_seed_pass_false_result_not_marked_and_rescan_retries(monkeypatch):
    """seed_from_fetch returning False (all TFs failed) must NOT mark the
    symbol seeded-done: polls exclude it and a rescan pass retries it."""
    from api_server_fastapi import _pattern_live_poll_symbols, _pattern_live_seed_task

    stub, calls = _install_live_stub(monkeypatch, seed_false_once=("AAA",))
    store = stub.RingStore()
    seeded_done: set = set()
    tiers = {"AAA": "T0"}

    await _pattern_live_seed_task(stub, store, tiers, seeded_done=seeded_done)
    assert seeded_done == set()
    assert _pattern_live_poll_symbols(tiers, seeded_done) == []
    assert store.has("AAA", "15m") is False

    await _pattern_live_seed_task(stub, store, tiers, seeded_done=seeded_done)
    assert seeded_done == {"AAA"}
    assert [c[0] for c in calls["seed"]] == ["AAA", "AAA"]


def test_sink_enriches_hit_name_from_loader(monkeypatch, tmp_path):
    from api_server_fastapi import _pattern_live_save_hits_sync

    _events, _jobs, batches, _prunes = _install_mock_store(monkeypatch)
    load_calls: list = []

    def fake_load():
        load_calls.append(1)
        return {"AAA": "Acme Corp"}

    monkeypatch.setattr("api_server_fastapi._pattern_live_load_symbol_names", fake_load)

    assert _pattern_live_save_hits_sync("15m", [_hit("AAA")], tmp_path) == 1
    assert batches[0][0][1][0]["name"] == "Acme Corp"

    # An existing name is preserved; the loader ran once (map cached).
    _pattern_live_save_hits_sync(
        "15m", [{"symbol": "AAA", "name": "Keep Me"}], tmp_path
    )
    assert batches[1][0][1][0]["name"] == "Keep Me"
    assert len(load_calls) == 1


def test_sink_name_loader_failure_saves_without_name(monkeypatch, tmp_path):
    from api_server_fastapi import _pattern_live_save_hits_sync

    _events, _jobs, batches, _prunes = _install_mock_store(monkeypatch)

    def boom():
        raise RuntimeError("db down")

    monkeypatch.setattr("api_server_fastapi._pattern_live_load_symbol_names", boom)

    assert _pattern_live_save_hits_sync("15m", [_hit("AAA")], tmp_path) == 1
    assert not batches[0][0][1][0].get("name")


def test_pattern_live_poll_symbols_intersects_in_shared_tier_order():
    from api_server_fastapi import _pattern_live_poll_symbols

    # Insertion order is deliberately different from the shared tier/name order.
    tiers = {"CCC": "T4", "AAA": "T0", "BBB": "T2"}
    assert _pattern_live_poll_symbols(tiers, {"CCC", "AAA"}) == ["AAA", "CCC"]
    assert _pattern_live_poll_symbols(tiers, set()) == []
    assert _pattern_live_poll_symbols(tiers, None) == []
    assert _pattern_live_poll_symbols({}, {"AAA"}) == []


async def test_seed_task_rescan_retries_failed_and_new_symbols(monkeypatch):
    """Looping seed task: a failed seed and a symbol entering the tiers
    mid-session are both seeded on the rescan pass."""
    from api_server_fastapi import _pattern_live_seed_task

    stub, calls = _install_live_stub(monkeypatch, seed_fail_once=("BBB",))
    store = stub.RingStore()
    seeded_done: set = set()
    tier_reads = {"n": 0}

    def get_tiers():
        tier_reads["n"] += 1
        base = {"AAA": "T0", "BBB": "T2"}
        if tier_reads["n"] > 1:
            base["CCC"] = "T4"  # enters tiers after the first pass
        return base

    sleeps: list = []

    async def fake_sleep(secs):
        sleeps.append(secs)
        # pacing(AAA)=1, pacing(BBB fail)=2, rescan=3, pacing(BBB)=4,
        # pacing(CCC)=5 -> stop after CCC is marked seeded-done.
        if len(sleeps) >= 5:
            raise _StopSeed()

    with patch("api_server_fastapi.asyncio.sleep", new_callable=AsyncMock) as mock_sleep:
        mock_sleep.side_effect = fake_sleep
        with pytest.raises(_StopSeed):
            await _pattern_live_seed_task(
                stub, store, {"AAA": "T0", "BBB": "T2"},
                seeded_done=seeded_done, get_tiers=get_tiers, rescan_sleep_sec=0,
            )

    assert [c[0] for c in calls["seed"]] == ["AAA", "BBB", "BBB", "CCC"]
    assert [c[2] for c in calls["seed"]] == [None, None, None, None]
    assert seeded_done == {"AAA", "BBB", "CCC"}


async def test_seed_task_reports_budget_pause_and_resumes_queue(monkeypatch):
    """A budget-limited seed task records the pause reason; the next pass
    resumes the T0-first queue instead of restarting from a dead pause."""
    from api_server_fastapi import _pattern_live_seed_task

    import api_server_fastapi as srv

    srv._reset_pattern_seed_log_state()
    stub, calls = _install_live_stub(monkeypatch)
    recorded: list = []
    stub.record_seed_stats = (
        lambda seeded, total, pause_reason=None, queue_depth=0: recorded.append(
            (seeded, total, pause_reason, queue_depth)
        )
    )
    slices = iter([(1, "api_budget_reserve"), (1, "api_budget_reserve"), (None, None)])
    monkeypatch.setattr(srv, "_pattern_live_seed_budget_slice", lambda: next(slices))
    store = stub.RingStore()
    seeded_done: set = set()
    sleeps: list = []

    async def fake_sleep(secs):
        sleeps.append(secs)
        # Two passes: pacing(AAA) + rescan + pacing(BBB) + rescan -> stop.
        if len(sleeps) >= 4:
            raise _StopSeed()

    tiers = {"AAA": "T0", "BBB": "T2"}
    with patch("api_server_fastapi.asyncio.sleep", new_callable=AsyncMock) as mock_sleep:
        mock_sleep.side_effect = fake_sleep
        with pytest.raises(_StopSeed):
            await _pattern_live_seed_task(
                stub, store, tiers, seeded_done=seeded_done,
                get_tiers=lambda: tiers, rescan_sleep_sec=0,
            )

    # One fetch per limited pass, T0 first, then the next tier.
    assert [c[0] for c in calls["seed"]] == ["AAA", "BBB"]
    assert seeded_done == {"AAA", "BBB"}
    assert recorded[0] == (1, 2, "api_budget_reserve", 1)
    assert recorded[1] == (2, 2, None, 0)


def test_pattern_live_sleep_sec_aligns_to_minute_plus_two(monkeypatch):
    from api_server_fastapi import _pattern_live_sleep_sec

    base = 60 * 28_333_333 + 10  # wall clock at :10 of a minute
    monkeypatch.setattr("time.time", lambda: float(base))
    assert _pattern_live_sleep_sec(60) == pytest.approx(52.0)
    monkeypatch.setattr("time.time", lambda: float(base + 49))  # :59
    assert _pattern_live_sleep_sec(60) == pytest.approx(3.0)
    # A slower operator interval wins over alignment.
    assert _pattern_live_sleep_sec(120) == pytest.approx(120.0)


def test_hit_sink_collects_dicts_and_ignores_garbage():
    from api_server_fastapi import _pattern_live_make_hit_sink

    buffer: list = []
    sink = _pattern_live_make_hit_sink(buffer)
    sink({"symbol": "A"})
    sink([{"symbol": "B"}, "junk"])
    sink("AAA", "15m", {"symbol": "C"})
    sink(hit={"symbol": "D"})
    sink(None)
    assert [h["symbol"] for h in buffer] == ["A", "B", "C", "D"]


async def test_seed_task_skips_seeded_and_seeds_pending(monkeypatch):
    from api_server_fastapi import _pattern_live_seed_task

    stub, calls = _install_live_stub(monkeypatch)
    store = stub.RingStore()
    store.seeded.add(("BBB", "1D"))  # already seeded -> skipped
    seeded_done: set = set()

    await _pattern_live_seed_task(
        stub, store, {"BBB": "T2", "AAA": "T0"},
        seeded_done=seeded_done,
    )

    assert len(calls["seed"]) == 1
    sym, tfs, bars, fetch_fn = calls["seed"][0]
    assert (sym, tfs) == ("AAA", ["15m"])
    assert bars is None  # per-TF SEED_BARS_BY_TF map in live.py applies
    assert callable(fetch_fn)
    # BBB needed no fetch (ring present) and AAA seeded: both resolved.
    assert seeded_done == {"AAA", "BBB"}


def test_real_live_module_contract_when_present():
    """Guard the wiring against the real ``chart_patterns.live`` contract."""
    live = pytest.importorskip("chart_patterns.live")

    tiers = live.assign_tiers(
        ["AAA"], ["AAA", "BBB"], ["BBB", "CCC"], ["CCC", "DDD"], ["DDD", "EEE"]
    )
    assert tiers == {"AAA": "T0", "BBB": "T1", "CCC": "T2", "DDD": "T3", "EEE": "T4"}

    store = live.RingStore(log_dir=None)
    assert store.has("AAA", "5m") is False
    assert set(live.TIER_TIMEFRAMES) == {"T0", "T1", "T2", "T3", "T4"}


def test_retention_prune_once_per_day_per_timeframe(monkeypatch, tmp_path):
    """Prune runs on the first flush of a new day per tf (save_job -> prune ->
    batch), never on later polls the same day."""
    from api_server_fastapi import _pattern_live_save_hits_sync

    events, jobs, _batches, prunes = _install_mock_store(monkeypatch)

    assert _pattern_live_save_hits_sync("15m", [_hit("AAA")], tmp_path) == 1
    assert _pattern_live_save_hits_sync("15m", [_hit("BBB")], tmp_path) == 1
    # A different timeframe gets its own first-flush prune.
    assert _pattern_live_save_hits_sync("1D", [_hit("AAA")], tmp_path) == 1
    assert _pattern_live_save_hits_sync("15m", [_hit("CCC")], tmp_path) == 1

    assert events == [
        "save_job", "prune", "batch",
        "save_job", "batch",
        "save_job", "prune", "batch",
        "save_job", "batch",
    ]
    assert prunes[0][0:2] == ("live", "15m")
    assert prunes[0][2] == jobs[0]["job_id"]
    assert prunes[0][2].startswith("cpj_live_") and prunes[0][2].endswith("_15m")
    assert prunes[1][0:2] == ("live", "1D")
    assert prunes[1][2] == jobs[2]["job_id"]
    assert all("scan_signature" not in job["params"] for job in jobs)


def test_prune_failure_still_saves_hits(monkeypatch, tmp_path):
    """A raising prune logs and continues: hits are saved via DB (no JSONL),
    and the prune date is not marked, so the next flush retries it."""
    from api_server_fastapi import _pattern_live_save_hits_sync

    _events, _jobs, batches, prunes = _install_mock_store(
        monkeypatch, prune_error=RuntimeError("db down")
    )

    assert _pattern_live_save_hits_sync("15m", [_hit("AAA")], tmp_path) == 1
    assert batches[0][0][1][0]["symbol"] == "AAA"
    assert list(tmp_path.glob("hits-*.jsonl")) == []

    assert _pattern_live_save_hits_sync("15m", [_hit("BBB")], tmp_path) == 1
    assert len(prunes) == 2  # retried: failure did not mark the day pruned
    assert len(batches) == 2


def test_db_persist_failure_jsonl_fallback_is_bounded(monkeypatch, tmp_path, capsys):
    """A broken DB for many flushes rotates the fallback instead of filling disk."""
    from api_server_fastapi import _pattern_live_save_hits_sync

    def _boom(job):
        raise RuntimeError("db down")

    monkeypatch.setattr("chart_patterns.store.save_job", _boom)
    monkeypatch.setattr("api_server_fastapi._PATTERN_LIVE_JSONL_MAX_BYTES", 1024)

    for index in range(40):
        hits = [
            {"symbol": f"S{index:03d}{part}", "pattern_id": "bull_flag", "note": "x" * 120}
            for part in range(3)
        ]
        assert _pattern_live_save_hits_sync("15m", hits, tmp_path) == 0

    segments = list(tmp_path.glob("hits-*.jsonl*"))
    assert 1 < len(segments) <= 3  # active + at most two backups
    assert all(path.stat().st_size <= 1024 for path in segments)
    active = next(path for path in segments if path.name.endswith(".jsonl"))
    assert "S0392" in active.read_text()  # newest batch retained
    assert capsys.readouterr().out.count("DB hit persist failed") == 1


def test_bounded_jsonl_oversized_batch_keeps_newest(tmp_path):
    from api_server_fastapi import _pattern_live_append_bounded_jsonl

    path = tmp_path / "hits.jsonl"
    records = [{"i": index, "pad": "x" * 100} for index in range(50)]

    written = _pattern_live_append_bounded_jsonl(path, records, max_bytes=500, keep=2)

    assert 0 < written < len(records)
    lines = [json.loads(line) for line in path.read_text().splitlines()]
    assert lines[-1]["i"] == 49  # newest kept
    assert path.stat().st_size <= 500


def test_jsonl_fallback_warns_once_per_episode(monkeypatch, tmp_path, capsys):
    from api_server_fastapi import _pattern_live_save_hits_sync

    state = {"fail": True}

    def save_job(job):
        if state["fail"]:
            raise RuntimeError("db down")
        return dict(job)

    monkeypatch.setattr("chart_patterns.store.save_job", save_job)
    monkeypatch.setattr("chart_patterns.store.delete_hits_for", lambda *a, **k: 0)
    monkeypatch.setattr(
        "chart_patterns.store.save_hits_batch",
        lambda entries: sum(len(hits) for _job, hits in entries),
    )

    for _ in range(5):
        _pattern_live_save_hits_sync("15m", [_hit("AAA")], tmp_path)
    assert capsys.readouterr().out.count("DB hit persist failed") == 1

    state["fail"] = False
    _pattern_live_save_hits_sync("15m", [_hit("BBB")], tmp_path)  # success ends episode
    state["fail"] = True
    _pattern_live_save_hits_sync("15m", [_hit("CCC")], tmp_path)
    assert capsys.readouterr().out.count("DB hit persist failed") == 1


def test_live_job_counters_track_distinct_symbols_today(monkeypatch, tmp_path):
    """total/done on the daily job = distinct symbols flushed today per tf."""
    from api_server_fastapi import _pattern_live_save_hits_sync

    _events, jobs, _batches, _prunes = _install_mock_store(monkeypatch)

    _pattern_live_save_hits_sync(
        "15m", [_hit("AAA"), _hit("AAA"), _hit("BBB"), {"pattern_id": "x"}], tmp_path
    )
    assert (jobs[-1]["total"], jobs[-1]["done"]) == (2, 2)  # symbol-less hit not counted

    _pattern_live_save_hits_sync("15m", [_hit("BBB"), _hit("CCC")], tmp_path)
    assert (jobs[-1]["total"], jobs[-1]["done"]) == (3, 3)

    _pattern_live_save_hits_sync("1D", [_hit("AAA")], tmp_path)
    assert (jobs[-1]["total"], jobs[-1]["done"]) == (1, 1)

    assert all("scan_signature" not in job["params"] for job in jobs)


def test_db_persist_failure_falls_back_to_jsonl(monkeypatch, tmp_path):
    from api_server_fastapi import _pattern_live_save_hits_sync

    def _boom(job):
        raise RuntimeError("db down")

    monkeypatch.setattr("chart_patterns.store.save_job", _boom)

    saved = _pattern_live_save_hits_sync(
        "15m", [{"symbol": "AAA", "pattern_id": "bull_flag"}], tmp_path
    )

    assert saved == 0
    files = list(tmp_path.glob("hits-*.jsonl"))
    assert len(files) == 1
    rows = [json.loads(line) for line in files[0].read_text().splitlines()]
    assert rows[0]["symbol"] == "AAA"
    assert rows[0]["timeframe"] == "15m"
