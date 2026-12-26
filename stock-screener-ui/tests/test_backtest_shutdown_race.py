"""Backtest routes must survive default-executor shutdown during teardown.

``asyncio.Runner.close`` (which a ``TestClient`` portal runs when its last
thread leaves it) cancels the tasks it can see, then shuts the loop's default
executor down. A request task created from another thread during that sweep is
not in the cancellation snapshot and keeps running; the handler's next
``asyncio.to_thread`` then raises ``RuntimeError`` ("cannot schedule new
futures after shutdown" / "Executor shutdown has been called") and the
in-flight request dies during app teardown.

The test drives the real ``/api/backtest/run`` route through ``TestClient``,
forces the executor into that shutdown state while the request is between
awaits, and asserts the request still completes. In-process only: the range
handler and cache are faked at the router boundary.
"""

import asyncio
import os
import sys
import threading
from pathlib import Path
from types import SimpleNamespace

REPO_UI = Path(os.environ.get("WFO_REPO_UI", str(Path(__file__).resolve().parents[1])))
if str(REPO_UI) not in sys.path:
    sys.path.insert(0, str(REPO_UI))
os.chdir(REPO_UI)

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import api.backtest_routes as routes
from api.auth import get_current_user

pytestmark = pytest.mark.unit

_RUN_BODY = {"strategy": "orb", "symbols": ["SYNTH"], "params": {}, "days": 30}
_RESULT = {
    "strategy": "orb",
    "variation_id": None,
    "config": {},
    "results": [],
    "totals": {"trades": 0, "net_pnl": 0.0},
    "candles": {},
    "chart_data": {},
}


@pytest.fixture(autouse=True)
def _isolated_router_state(monkeypatch):
    """Fresh handler state, no cache, no broker credential resolution."""
    handler = routes._backtest_handler
    cache_snapshot = dict(handler.backtest_cache)
    progress_snapshot = dict(handler.progress_state)
    handler.backtest_cache.clear()
    handler.progress_state.clear()
    try:
        from cache.redis_client import is_cache_available

        monkeypatch.setattr("cache.redis_client.is_cache_available", lambda: False)
    except Exception:  # pragma: no cover - redis module unavailable
        pass
    # backtest_routes imports get_upstox_token by value, so patch the router binding.
    monkeypatch.setattr(routes, "get_upstox_token", lambda: "test-token")
    yield
    handler.backtest_cache.clear()
    handler.backtest_cache.update(cache_snapshot)
    handler.progress_state.clear()
    handler.progress_state.update(progress_snapshot)


@pytest.fixture()
def app():
    application = FastAPI()
    application.include_router(routes.router)
    application.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=7)
    yield application
    application.dependency_overrides.clear()


def _run(client):
    return client.post("/api/backtest/run", json=_RUN_BODY)


def test_normal_request_still_runs_off_loop(app, monkeypatch):
    """Control: with the loop healthy the same request is a plain 200."""
    calls = []

    async def fake_execute(dedupe_key, body, run_fn):
        calls.append(dedupe_key)
        return dict(_RESULT)

    monkeypatch.setattr(routes, "_execute_deduped", fake_execute)
    with TestClient(app) as client:
        response = _run(client)

    assert response.status_code == 200
    assert response.json()["strategy"] == "orb"
    assert calls


def test_request_survives_executor_shutdown_between_awaits(app, monkeypatch):
    """A request still running when the loop executor shuts down must finish."""
    entered = threading.Event()
    gate = asyncio.Event()
    outcome = {}

    async def fake_execute(dedupe_key, body, run_fn):
        entered.set()
        await gate.wait()
        return dict(_RESULT)

    monkeypatch.setattr(routes, "_execute_deduped", fake_execute)

    with TestClient(app) as client:
        def request():
            try:
                outcome["response"] = _run(client)
            except BaseException as exc:  # noqa: BLE001 - asserted below
                outcome["error"] = exc

        thread = threading.Thread(target=request, daemon=True)
        thread.start()
        try:
            assert entered.wait(10), "request never reached the handler"
            # Exactly what Runner.close does after cancelling the tasks it
            # saw: the request task below is not in that snapshot.
            loop = client.portal.call(asyncio.get_running_loop)
            client.portal.call(loop.shutdown_default_executor)
        finally:
            try:
                client.portal.call(gate.set)
            except Exception:  # pragma: no cover - portal already torn down
                pass
            thread.join(timeout=10)
            assert not thread.is_alive(), "request wedged"

    error = outcome.get("error")
    if error is not None:
        raise AssertionError(
            f"in-flight request died during executor shutdown: {error!r}"
        ) from error
    assert outcome["response"].status_code == 200
    assert outcome["response"].json()["strategy"] == "orb"
