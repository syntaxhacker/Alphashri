"""Job-lifecycle robustness for the backtest routes.

Scenarios: unexpected worker exception (incl. timeout), client cancellation,
two runs at once, two identical runs at once (dedupe), queue-full backpressure
and rate-limit timeout in the Upstox queue, failed runs not persisted, and the
per-process Upstox queue pool.

In-process only: fakes at the handler/cache/token boundaries, no network,
no DB, no server.
"""

import asyncio
import os
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

REPO_UI = Path(os.environ.get("WFO_REPO_UI", str(Path(__file__).resolve().parents[1])))
if str(REPO_UI) not in sys.path:
    sys.path.insert(0, str(REPO_UI))
os.chdir(REPO_UI)

import pytest

import api.backtest_routes as routes

pytestmark = pytest.mark.unit

_RUN_BODY = {"strategy": "orb", "symbols": ["SYNTH"], "params": {}, "days": 30}

_MIN_RESULT = {
    "strategy": "orb",
    "variation_id": None,
    "config": {},
    "results": [],
    "totals": {"trades": 0},
    "candles": {},
    "chart_data": {},
}


@pytest.fixture(autouse=True)
def _handler_state():
    """Isolate the router singleton's cache, progress state and run counter."""
    handler = routes._backtest_handler
    cache_snapshot = dict(handler.backtest_cache)
    progress_snapshot = dict(handler.progress_state)
    handler.backtest_cache.clear()
    handler.progress_state.clear()
    handler.progress_state.update(
        {"current": 0, "total": 0, "message": "", "updated": None, "running": False}
    )
    handler._active_runs = 0
    if hasattr(routes, "_inflight_runs"):
        with routes._inflight_runs_lock:
            routes._inflight_runs.clear()
    try:
        yield
    finally:
        handler.backtest_cache.clear()
        handler.backtest_cache.update(cache_snapshot)
        handler.progress_state.clear()
        handler.progress_state.update(progress_snapshot)
        handler._active_runs = 0
        if hasattr(routes, "_inflight_runs"):
            with routes._inflight_runs_lock:
                routes._inflight_runs.clear()


@pytest.fixture(autouse=True)
def _analytics_token(monkeypatch):
    monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", "test-analytics-token")


def _cache_off(monkeypatch):
    monkeypatch.setattr("cache.redis_client.is_cache_available", lambda: False)
    monkeypatch.setattr("cache.redis_client.cache_get", lambda key: None)


def _route_coro(body=None, user_id=7):
    req = routes.BacktestRunRequest(**{**_RUN_BODY, **(body or {})})
    return routes.run_backtest(
        req, include_chart_data=False, current_user=SimpleNamespace(id=user_id)
    )


def _client(user_id=7):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from api.auth import get_current_user

    app = FastAPI()
    app.include_router(routes.router)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=user_id)
    return TestClient(app, raise_server_exceptions=False)


def _running():
    return routes._backtest_handler.progress_state["running"]


# ---------------------------------------------------------------------------
# Worker exception / timeout
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "exc", [RuntimeError("boom"), TimeoutError("timed out")],
    ids=["worker-exception", "job-timeout"],
)
def test_unexpected_handler_error_is_structured_500(monkeypatch, exc):
    _cache_off(monkeypatch)
    monkeypatch.setattr(
        routes, "handle_run_backtest", mock.Mock(side_effect=exc)
    )

    resp = _client().post("/api/backtest/run", json=_RUN_BODY)

    assert resp.status_code == 500, resp.text
    detail = resp.json()["detail"]
    assert detail["code"] == "backtest_execution_failed"
    assert isinstance(detail["detail"], str) and detail["detail"]
    assert "boom" not in resp.text and "timed out" not in resp.text
    assert _running() is False


def test_unexpected_walkforward_error_is_structured_500(monkeypatch):
    _cache_off(monkeypatch)
    monkeypatch.setattr(
        routes, "handle_run_walkforward",
        mock.Mock(side_effect=RuntimeError("boom")),
    )
    body = {"symbols": ["SYNTH"], "params": {}, "train_bars": 100,
            "test_bars": 50, "step_bars": 50}

    resp = _client().post("/api/backtest/walkforward", json=body)

    assert resp.status_code == 500, resp.text
    assert resp.json()["detail"]["code"] == "walkforward_execution_failed"
    assert _running() is False


def test_cache_not_written_when_handler_raises(monkeypatch):
    monkeypatch.setattr("cache.redis_client.is_cache_available", lambda: True)
    monkeypatch.setattr("cache.redis_client.cache_get", lambda key: None)
    mock_set = mock.Mock()
    monkeypatch.setattr("cache.redis_client.cache_set", mock_set)
    monkeypatch.setattr(
        routes, "handle_run_backtest", mock.Mock(side_effect=RuntimeError("boom"))
    )

    resp = _client().post("/api/backtest/run", json=_RUN_BODY)

    assert resp.status_code == 500
    mock_set.assert_not_called()
    assert _running() is False


# ---------------------------------------------------------------------------
# Client cancellation / shutdown mid-run
# ---------------------------------------------------------------------------


def test_cancelled_request_clears_progress_when_run_ends(monkeypatch):
    _cache_off(monkeypatch)
    started = threading.Event()
    release = threading.Event()

    def blocking_handler(body, progress_state=None):
        started.set()
        release.wait(5)
        return dict(_MIN_RESULT)

    monkeypatch.setattr(routes, "handle_run_backtest", blocking_handler)

    async def go():
        task = asyncio.ensure_future(_route_coro())
        await asyncio.to_thread(started.wait, 2)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        running_right_after_cancel = _running()
        release.set()
        # The worker thread cannot be killed; progress must clear once it ends.
        for _ in range(500):
            if not _running():
                break
            await asyncio.sleep(0.01)
        return running_right_after_cancel, _running()

    try:
        right_after, final = asyncio.run(go())
    finally:
        release.set()

    assert right_after is True
    assert final is False


# ---------------------------------------------------------------------------
# Two runs at once
# ---------------------------------------------------------------------------


def test_progress_stays_running_until_last_concurrent_run_finishes(monkeypatch):
    _cache_off(monkeypatch)
    release_a = threading.Event()
    started = []

    def handler(body, progress_state=None):
        started.append(body["symbols"][0])
        if body["symbols"] == ["AAA"]:
            release_a.wait(5)
        return dict(_MIN_RESULT)

    monkeypatch.setattr(routes, "handle_run_backtest", handler)

    async def go():
        task_a = asyncio.ensure_future(_route_coro({"symbols": ["AAA"]}))
        task_b = asyncio.ensure_future(_route_coro({"symbols": ["BBB"]}))
        for _ in range(500):
            if len(started) == 2:
                break
            await asyncio.sleep(0.01)
        await task_b
        running_after_b = _running()
        release_a.set()
        await task_a
        return running_after_b, _running()

    try:
        after_b, after_a = asyncio.run(go())
    finally:
        release_a.set()

    assert after_b is True
    assert after_a is False


# ---------------------------------------------------------------------------
# Two identical runs at once (dedupe)
# ---------------------------------------------------------------------------


def test_identical_concurrent_runs_share_one_execution(monkeypatch):
    _cache_off(monkeypatch)
    calls = []

    def handler(body, progress_state=None):
        calls.append(body["symbols"])
        time.sleep(0.3)  # window for the identical request to join
        return dict(_MIN_RESULT)

    monkeypatch.setattr(routes, "handle_run_backtest", handler)

    async def go():
        task_a = asyncio.ensure_future(_route_coro())
        while not calls:
            await asyncio.sleep(0.005)
        task_b = asyncio.ensure_future(_route_coro())
        return await asyncio.gather(task_a, task_b)

    first, second = asyncio.run(go())

    assert len(calls) == 1
    assert first["strategy"] == second["strategy"] == "orb"
    assert _running() is False


# ---------------------------------------------------------------------------
# Error result / failed run persistence
# ---------------------------------------------------------------------------


def test_error_result_is_400_and_progress_done(monkeypatch):
    _cache_off(monkeypatch)
    monkeypatch.setattr(
        routes, "handle_run_backtest",
        lambda body, ps=None: {
            "error": "Backtest failed for all symbols: SYNTH: No data",
            "skipped_stocks": [{"symbol": "SYNTH", "error": "No data"}],
        },
    )

    resp = _client().post("/api/backtest/run", json=_RUN_BODY)

    assert resp.status_code == 400, resp.text
    assert "No data" in resp.json()["detail"]
    assert _running() is False


def test_failed_run_is_not_saved_to_history(monkeypatch):
    from backtest.api import handle_run_backtest

    fake_instance = mock.MagicMock()
    fake_instance.validate_params.return_value = []
    fake_instance.run.side_effect = RuntimeError("bad strategy config")
    fake_class = mock.MagicMock(return_value=fake_instance)
    mock_save = mock.Mock(return_value="uuid-1")

    with mock.patch("backtest.strategies.get_strategy", return_value=fake_class), \
            mock.patch("backtest.api.save_backtest_result", mock_save):
        result = handle_run_backtest({
            "strategy": "orb", "symbols": ["SYNTH"], "params": {}, "days": 30,
            "save_to_history": True, "user_id": 7,
        })

    assert result.get("error")
    mock_save.assert_not_called()


# ---------------------------------------------------------------------------
# Walk-forward path: same handler, same lifecycle guarantees as /run
# ---------------------------------------------------------------------------

_WFO_BODY = {
    "symbols": ["SYNTH"], "params": {}, "train_bars": 100,
    "test_bars": 50, "step_bars": 50,
}
_MIN_WFO_RESULT = {"strategy": "orb", "config": {}, "totals": {"oos_trades": 0}}


def _wfo_coro(body=None, user_id=7):
    req = routes.WalkForwardRequest(**{**_WFO_BODY, **(body or {})})
    return routes.run_walkforward(
        req, current_user=SimpleNamespace(id=user_id)
    )


def test_cancelled_walkforward_clears_progress_when_run_ends(monkeypatch):
    _cache_off(monkeypatch)
    started = threading.Event()
    release = threading.Event()

    def blocking_handler(body, progress_state=None):
        started.set()
        release.wait(5)
        return dict(_MIN_WFO_RESULT)

    monkeypatch.setattr(routes, "handle_run_walkforward", blocking_handler)

    async def go():
        task = asyncio.ensure_future(_wfo_coro())
        await asyncio.to_thread(started.wait, 2)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        running_right_after_cancel = _running()
        release.set()
        # The worker thread cannot be killed; progress must clear once it ends.
        for _ in range(500):
            if not _running():
                break
            await asyncio.sleep(0.01)
        return running_right_after_cancel, _running()

    try:
        right_after, final = asyncio.run(go())
    finally:
        release.set()

    assert right_after is True
    assert final is False


def test_walkforward_progress_stays_running_until_last_concurrent_run_finishes(
    monkeypatch,
):
    _cache_off(monkeypatch)
    release_a = threading.Event()
    started = []

    def handler(body, progress_state=None):
        started.append(body["symbols"][0])
        if body["symbols"] == ["AAA"]:
            release_a.wait(5)
        return dict(_MIN_WFO_RESULT)

    monkeypatch.setattr(routes, "handle_run_walkforward", handler)

    async def go():
        task_a = asyncio.ensure_future(_wfo_coro({"symbols": ["AAA"]}))
        task_b = asyncio.ensure_future(_wfo_coro({"symbols": ["BBB"]}))
        for _ in range(500):
            if len(started) == 2:
                break
            await asyncio.sleep(0.01)
        await task_b
        running_after_b = _running()
        release_a.set()
        await task_a
        return running_after_b, _running()

    try:
        after_b, after_a = asyncio.run(go())
    finally:
        release_a.set()

    assert after_b is True
    assert after_a is False


def test_identical_concurrent_walkforward_requests_share_one_execution(monkeypatch):
    _cache_off(monkeypatch)
    calls = []

    def handler(body, progress_state=None):
        calls.append(body["symbols"])
        time.sleep(0.3)  # window for the identical request to join
        return dict(_MIN_WFO_RESULT)

    monkeypatch.setattr(routes, "handle_run_walkforward", handler)

    async def go():
        task_a = asyncio.ensure_future(_wfo_coro())
        while not calls:
            await asyncio.sleep(0.005)
        task_b = asyncio.ensure_future(_wfo_coro())
        return await asyncio.gather(task_a, task_b)

    first, second = asyncio.run(go())

    assert len(calls) == 1
    assert first == second
    assert _running() is False


def test_walkforward_waits_for_full_upstox_queue_then_completes(monkeypatch):
    _cache_off(monkeypatch)
    release = threading.Event()

    class _BlockingSession:
        def request(self, method, url, **kwargs):
            release.wait(5)
            return SimpleNamespace(status_code=200)

    limiter = _queued_limiter(max_workers=1, max_pending=1)
    first = None
    try:
        monkeypatch.setattr(limiter, "_thread_rl", lambda: _AcquiringRL())
        monkeypatch.setattr(limiter, "_thread_session", lambda: _BlockingSession())
        first = threading.Thread(target=limiter.execute, args=("GET", "http://x/1"))
        first.start()
        deadline = time.time() + 5
        while limiter._pending_count < 1 and time.time() < deadline:
            time.sleep(0.01)

        entered = threading.Event()
        finished = threading.Event()

        def handler(body, progress_state=None):
            entered.set()
            # Queue full: the fetch waits for a slot instead of being dropped.
            limiter.execute("GET", "http://x/2")
            finished.set()
            return dict(_MIN_WFO_RESULT)

        monkeypatch.setattr(routes, "handle_run_walkforward", handler)

        async def go():
            task = asyncio.ensure_future(_wfo_coro())
            await asyncio.to_thread(entered.wait, 2)
            waited_while_full = not finished.is_set()
            release.set()
            return waited_while_full, await task

        waited, result = asyncio.run(go())
        assert waited is True
        assert finished.is_set()
        assert result["strategy"] == "orb"
        assert limiter._pending_count == 0
    finally:
        release.set()
        if first is not None:
            first.join(5)
        limiter.shutdown(wait=True)


# ---------------------------------------------------------------------------
# Monte Carlo path: pure analytics, dedupe + structured failure only
# ---------------------------------------------------------------------------

_MC_BODY = {
    "trade_pnl": [10.0, -5.0, 2.0], "n_sims": 50, "method": "bootstrap",
    "seed": 7, "initial_equity": 10000.0, "ruin_threshold": 0.5,
}


def _mc_coro(body=None, user_id=7):
    req = routes.MonteCarloRequest(**{**_MC_BODY, **(body or {})})
    return routes.run_monte_carlo(req, current_user=SimpleNamespace(id=user_id))


def test_unexpected_monte_carlo_error_is_structured_500(monkeypatch):
    monkeypatch.setattr(
        routes, "simulate_monte_carlo", mock.Mock(side_effect=RuntimeError("boom"))
    )

    resp = _client().post("/api/backtest/montecarlo", json=_MC_BODY)

    assert resp.status_code == 500, resp.text
    detail = resp.json()["detail"]
    assert detail["code"] == "montecarlo_execution_failed"
    assert isinstance(detail["detail"], str) and detail["detail"]
    assert "boom" not in resp.text


def test_cancelled_monte_carlo_request_keeps_shared_run_for_next_caller(monkeypatch):
    started = threading.Event()
    release = threading.Event()
    calls = []

    def blocking_sim(*args, **kwargs):
        calls.append(1)
        started.set()
        release.wait(5)
        return {"ok": True}

    monkeypatch.setattr(routes, "simulate_monte_carlo", blocking_sim)

    async def go():
        task_a = asyncio.ensure_future(_mc_coro())
        await asyncio.to_thread(started.wait, 2)
        task_a.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task_a
        # The worker cannot be stopped; the next identical caller joins it.
        task_b = asyncio.ensure_future(_mc_coro())
        release.set()
        return await task_b

    try:
        result = asyncio.run(go())
    finally:
        release.set()

    assert result == {"ok": True}
    assert len(calls) == 1


def test_concurrent_monte_carlo_requests_are_independent(monkeypatch):
    calls = []

    def fake_sim(trade_pnl, **kwargs):
        calls.append(tuple(trade_pnl))
        return {"total": sum(trade_pnl)}

    monkeypatch.setattr(routes, "simulate_monte_carlo", fake_sim)

    async def go():
        return await asyncio.gather(
            _mc_coro({"trade_pnl": [1.0, 2.0]}),
            _mc_coro({"trade_pnl": [3.0]}),
        )

    first, second = asyncio.run(go())

    assert first == {"total": 3.0}
    assert second == {"total": 3.0}
    assert sorted(calls) == [(1.0, 2.0), (3.0,)]


def test_identical_concurrent_monte_carlo_requests_share_one_execution(monkeypatch):
    calls = []

    def fake_sim(trade_pnl, **kwargs):
        calls.append(tuple(trade_pnl))
        time.sleep(0.3)  # window for the identical request to join
        return {"ok": True}

    monkeypatch.setattr(routes, "simulate_monte_carlo", fake_sim)

    async def go():
        task_a = asyncio.ensure_future(_mc_coro())
        while not calls:
            await asyncio.sleep(0.005)
        task_b = asyncio.ensure_future(_mc_coro())
        return await asyncio.gather(task_a, task_b)

    first, second = asyncio.run(go())

    assert len(calls) == 1
    assert first == second == {"ok": True}


# ---------------------------------------------------------------------------
# Upstox queue slot: full queue backpressure + rate-limit timeout
# ---------------------------------------------------------------------------


def _queued_limiter(**kwargs):
    from upstox_trader.queued_rate_limiter import QueuedRateLimiter

    return QueuedRateLimiter(**kwargs)


class _AcquiringRL:
    def acquire(self, timeout=None):
        return True

    def circuit_seconds_to_wait(self):
        return 0

    def record_success(self):
        pass

    def record_failure(self):
        pass

    def cancel_last(self):
        pass


class _DeniedRL:
    def acquire(self, timeout=None):
        return False

    def circuit_seconds_to_wait(self):
        return 0


def test_full_queue_applies_backpressure_then_drains(monkeypatch):
    release = threading.Event()

    class _BlockingSession:
        def request(self, method, url, **kwargs):
            release.wait(5)
            return SimpleNamespace(status_code=200)

    limiter = _queued_limiter(max_workers=1, max_pending=1)
    try:
        monkeypatch.setattr(limiter, "_thread_rl", lambda: _AcquiringRL())
        monkeypatch.setattr(limiter, "_thread_session", lambda: _BlockingSession())
        first = threading.Thread(target=limiter.execute, args=("GET", "http://x/1"))
        first.start()
        deadline = time.time() + 5
        while limiter._pending_count < 1 and time.time() < deadline:
            time.sleep(0.01)

        second_done = threading.Event()

        def second():
            limiter.execute("GET", "http://x/2")
            second_done.set()

        second = threading.Thread(target=second)
        second.start()
        # Queue is full: the second caller waits instead of being dropped.
        assert not second_done.wait(0.2)
        release.set()
        first.join(5)
        second.join(5)

        assert second_done.is_set()
        assert limiter._pending_count == 0
    finally:
        release.set()
        limiter.shutdown(wait=True)


def test_rate_limit_timeout_releases_queue_slot(monkeypatch):
    from upstox_trader.queued_rate_limiter import LocalRateLimitTimeout

    limiter = _queued_limiter(max_workers=1, max_wait_time=0.1)
    try:
        monkeypatch.setattr(limiter, "_thread_rl", lambda: _DeniedRL())
        with pytest.raises(LocalRateLimitTimeout):
            limiter.execute("GET", "http://x/denied")
        assert limiter._pending_count == 0
    finally:
        limiter.shutdown(wait=True)


class _DenyOnceRL(_AcquiringRL):
    def __init__(self):
        self.calls = 0

    def acquire(self, timeout=None):
        self.calls += 1
        return self.calls > 1


def test_zero_max_wait_means_no_timeout(monkeypatch):
    # The constructor documents 0 as "no limit"; it must not read as an
    # immediate timeout after the first denied acquire.
    limiter = _queued_limiter(max_workers=1, max_wait_time=0)
    try:
        monkeypatch.setattr(limiter, "_thread_rl", lambda: _DenyOnceRL())
        monkeypatch.setattr(
            limiter, "_thread_session",
            lambda: SimpleNamespace(request=lambda *a, **k: SimpleNamespace(status_code=200)),
        )
        resp = limiter.execute("GET", "http://x/allowed")
        assert resp.status_code == 200
        assert limiter._pending_count == 0
    finally:
        limiter.shutdown(wait=True)


# ---------------------------------------------------------------------------
# Leaked worker threads: one Upstox queue pool per process, not per client
# ---------------------------------------------------------------------------


def test_upstox_clients_share_one_queue_pool():
    from upstox_trader.config_and_utils.upstox_api import UpstoxAPI

    clients = []
    for _ in range(3):
        client = UpstoxAPI.__new__(UpstoxAPI)
        client.queued_rl = None
        client._init_queued_rl()
        clients.append(client)

    assert clients[0].queued_rl is clients[1].queued_rl is clients[2].queued_rl
