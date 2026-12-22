"""Event-loop offload contract for backtest routes (perf lane).

The sync handlers were already executed via ``asyncio.to_thread``; these
tests pin that responsiveness property and extend it to the remaining
sync-on-loop work in the routes (chart building, response sanitising,
sync Redis get/set): while a blocking fake runs, a trivial probe
coroutine on the same loop must complete first. Also pins the
/api/backtest/strategies TTL cache and route-vs-handler result parity
for a fake-fetch ORB run. In-process only — no server, no network.

Run (from the ui root, repo venv, candle engine):
    CI_MODE=1 BACKTEST_ENGINE=candle \
        .venv/bin/python -m pytest tests/test_backtest_perf_offload.py -q -p no:xdist
"""

import asyncio
import os
import sys
import time
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

REPO_UI = Path(os.environ.get("WFO_REPO_UI", str(Path(__file__).resolve().parents[1])))
if str(REPO_UI) not in sys.path:
    sys.path.insert(0, str(REPO_UI))
os.chdir(REPO_UI)

import numpy as np
import pandas as pd
import pytest

import api.backtest_routes as routes
import backtest.utils as bt_utils
from backtest.api import handle_run_backtest

pytestmark = pytest.mark.unit


@pytest.fixture(autouse=True)
def _analytics_token(monkeypatch):
    monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", "test-analytics-token")
    monkeypatch.setenv("BACKTEST_ENGINE", "candle")


@pytest.fixture(autouse=True)
def _reset_strategies_cache():
    routes._strategies_cache = None
    routes._strategies_cache_expires_at = 0.0
    yield
    routes._strategies_cache = None
    routes._strategies_cache_expires_at = 0.0


def _route_client():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from api.auth import get_current_user
    from api.backtest_routes import router

    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=7)
    return TestClient(app, raise_server_exceptions=False)


def _patch_cache_off(monkeypatch):
    monkeypatch.setattr("cache.redis_client.is_cache_available", lambda: False)
    monkeypatch.setattr("cache.redis_client.cache_get", lambda key: None)


async def _probe_first(coro_factory, settle_s=0.05):
    """Run `coro_factory()` as a task; a trivial probe coroutine started
    shortly after must finish before the run task does."""
    order = []
    task = asyncio.ensure_future(coro_factory())

    async def _watch():
        res = await task
        order.append("run")
        return res

    watcher = asyncio.ensure_future(_watch())
    await asyncio.sleep(settle_s)
    t0 = time.perf_counter()
    for _ in range(5):
        await asyncio.sleep(0)
    probe_ms = (time.perf_counter() - t0) * 1000
    order.append("probe")
    result = await watcher
    return order, probe_ms, result


_MIN_RUN_RESULT = {"strategy": "orb", "results": [], "totals": {"trades": 0},
                   "chart_data": {}, "candles": {}, "config": {}}

_MIN_WFO_RESULT = {
    "strategy": "ema_cross", "requested_strategy": "ema_cross",
    "variation_id": None, "config": {}, "per_symbol": {}, "oos_trades": [],
    "totals": {"oos_net_pnl": 0.0, "oos_gross_pnl": 0.0, "oos_trades": 0,
               "windows": 0, "symbols_tested": 1, "symbols_succeeded": 0,
               "symbols_skipped": 0},
    "skipped_symbols": [], "cache_key": "k",
    "run_time": "2026-01-01T00:00:00+05:30",
}


class TestRunOffloadResponsiveness:
    def test_blocking_handler_does_not_starve_loop(self, monkeypatch):
        _patch_cache_off(monkeypatch)

        def blocking_handler(body, progress_state=None):
            time.sleep(0.8)
            return dict(_MIN_RUN_RESULT)

        monkeypatch.setattr(routes, "handle_run_backtest", blocking_handler)
        req = routes.BacktestRunRequest(strategy="orb", symbols=["SYNTH"], days=30)

        async def go():
            return await routes.run_backtest(
                req, include_chart_data=False, current_user=SimpleNamespace(id=7))

        order, probe_ms, result = asyncio.run(_probe_first(go))
        assert order == ["probe", "run"]
        assert probe_ms < 400  # generous bound; ordering is the real pin
        assert result["strategy"] == "orb"

    def test_blocking_chart_build_does_not_starve_loop(self, monkeypatch):
        _patch_cache_off(monkeypatch)
        monkeypatch.setattr(routes, "handle_run_backtest",
                            lambda body, progress_state=None: dict(_MIN_RUN_RESULT))

        def blocking_build(*args, **kwargs):
            time.sleep(0.8)
            return {"SYNTH": {"trades": []}}

        monkeypatch.setattr(routes, "_build_full_chart_data", blocking_build)
        req = routes.BacktestRunRequest(strategy="orb", symbols=["SYNTH"], days=30)

        async def go():
            return await routes.run_backtest(
                req, include_chart_data=True, current_user=SimpleNamespace(id=7))

        order, _probe_ms, result = asyncio.run(_probe_first(go))
        assert order == ["probe", "run"]
        assert result["chart_data"] == {"SYNTH": {"trades": []}}

    def test_blocking_cache_get_does_not_starve_loop(self, monkeypatch):
        def blocking_get(key):
            time.sleep(0.6)
            return None

        monkeypatch.setattr("cache.redis_client.is_cache_available", lambda: True)
        monkeypatch.setattr("cache.redis_client.cache_get", blocking_get)
        monkeypatch.setattr("cache.redis_client.cache_set", lambda *a, **k: True)
        monkeypatch.setattr(routes, "handle_run_backtest",
                            lambda body, progress_state=None: dict(_MIN_RUN_RESULT))
        req = routes.BacktestRunRequest(strategy="orb", symbols=["SYNTH"], days=30)

        async def go():
            return await routes.run_backtest(
                req, include_chart_data=False, current_user=SimpleNamespace(id=7))

        order, _probe_ms, _result = asyncio.run(_probe_first(go))
        assert order == ["probe", "run"]


class TestChartDataOffloadResponsiveness:
    """GET /api/backtest/chart/{symbol}: provider fetch, chart build and
    response sanitising are all blocking and must run off the loop."""

    def _seed_cache(self):
        candles = pd.DataFrame(
            {"close": [1.0, 2.0]},
            index=pd.to_datetime(["2026-01-01", "2026-01-02"]),
        )
        routes._backtest_handler.backtest_cache[7] = {
            "candles": {"SYNTH": candles},
            "chart_data": {"SYNTH": {"trades": [], "visuals": None}},
            "config": {"params": {}},
            "strategy": "orb",
        }

    def _drop_cache(self):
        routes._backtest_handler.backtest_cache.pop(7, None)

    def test_blocking_chart_build_does_not_starve_loop(self, monkeypatch):
        def blocking_build(*args, **kwargs):
            time.sleep(0.8)
            return {"SYNTH": {"trades": []}}

        monkeypatch.setattr(
            "backtest.chart_data.build_chart_data_for_symbol", blocking_build)
        self._seed_cache()
        try:
            async def go():
                return await routes.get_chart_data(
                    "SYNTH", None, SimpleNamespace(id=7))

            order, _probe_ms, result = asyncio.run(_probe_first(go))
        finally:
            self._drop_cache()
        assert order == ["probe", "run"]
        assert result == {"SYNTH": {"trades": []}}

    def test_blocking_provider_fetch_does_not_starve_loop(self, monkeypatch):
        from upstox_trader.config_and_utils import upstox_api as upstox_mod

        class SlowClient:
            def __init__(self, *args, **kwargs):
                self.auth_handler = SimpleNamespace(access_token=None)

            def fetch_historical_data_v3(self, *args, **kwargs):
                time.sleep(0.8)
                return None

            def fetch_intraday_data_v3(self, *args, **kwargs):
                time.sleep(0.8)
                return None

        monkeypatch.setattr(upstox_mod, "UpstoxAPI", SlowClient)
        monkeypatch.setattr(routes, "get_upstox_token", lambda: "test-token")
        monkeypatch.setattr(
            routes, "_fallback_tf_candles",
            lambda *a, **k: pd.DataFrame(
                {"close": [1.0]},
                index=pd.to_datetime(["2026-01-02"]),
            ),
        )
        monkeypatch.setattr(
            "backtest.chart_data.build_chart_data_for_symbol",
            lambda *a, **k: {"SYNTH": {"trades": []}},
        )
        self._seed_cache()
        try:
            async def go():
                return await routes.get_chart_data(
                    "SYNTH", "5", SimpleNamespace(id=7))

            order, _probe_ms, result = asyncio.run(_probe_first(go))
        finally:
            self._drop_cache()
        assert order == ["probe", "run"]
        assert result == {"SYNTH": {"trades": []}}


class TestWalkForwardOffloadResponsiveness:
    def test_blocking_handler_does_not_starve_loop(self, monkeypatch):
        _patch_cache_off(monkeypatch)

        def blocking_handler(body, progress_state=None):
            time.sleep(0.6)
            return dict(_MIN_WFO_RESULT)

        monkeypatch.setattr(routes, "handle_run_walkforward", blocking_handler)
        req = routes.WalkForwardRequest(
            strategy_id="ema_cross", symbols=["SYNTH"],
            train_bars=100, test_bars=50, step_bars=50)

        async def go():
            return await routes.run_walkforward(
                req, current_user=SimpleNamespace(id=7))

        order, _probe_ms, result = asyncio.run(_probe_first(go))
        assert order == ["probe", "run"]
        assert result["strategy"] == "ema_cross"


class TestStrategiesCache:
    def test_second_call_within_ttl_does_not_recompute(self, monkeypatch):
        calls = {"n": 0}

        def counting_handler():
            calls["n"] += 1
            return {"strategies": [{"id": "orb"}], "default": "orb"}

        monkeypatch.setattr(routes, "handle_get_strategies", counting_handler)
        client = _route_client()
        r1 = client.get("/api/backtest/strategies")
        r2 = client.get("/api/backtest/strategies")
        assert r1.status_code == 200, r1.text
        assert r2.json() == r1.json() == {"strategies": [{"id": "orb"}], "default": "orb"}
        assert calls["n"] == 1

        # Expired TTL (forced) recomputes exactly once more.
        monkeypatch.setattr(routes, "_strategies_cache_expires_at", 0.0)
        r3 = client.get("/api/backtest/strategies")
        assert r3.status_code == 200, r3.text
        assert calls["n"] == 2


def _synthetic_intraday() -> pd.DataFrame:
    rng = np.random.default_rng(7)
    frames = []
    for day in ("2026-12-10", "2026-12-11", "2026-12-14"):
        n = 75
        idx = pd.date_range(f"{day} 09:15", periods=n, freq="5min", tz="Asia/Kolkata")
        close = 1000.0 * np.exp(np.cumsum(rng.normal(0.0002, 0.0015, n)))
        open_ = np.empty(n)
        open_[0] = close[0] * 0.999
        open_[1:] = close[:-1]
        frames.append(pd.DataFrame(
            {"open": open_, "high": np.maximum(open_, close) * 1.001,
             "low": np.minimum(open_, close) * 0.999, "close": close,
             "volume": rng.uniform(50_000, 150_000, n)}, index=idx))
    return pd.concat(frames).sort_index().tz_convert("UTC")


class _FakeClient:
    def __init__(self, frame):
        self._frame = frame

    def fetch_historical_data_v3(self, symbol=None, **kw):
        return self._frame.copy()

    def fetch_intraday_data_v3(self, symbol=None, **kw):
        return None


class TestOrbRouteParity:
    """Offloading must not change results: route totals == handler totals
    for the same fake-fetch ORB 2-symbol run."""

    def test_route_totals_match_handler_totals(self, monkeypatch):
        fake = _FakeClient(_synthetic_intraday())
        monkeypatch.setattr(bt_utils, "get_upstox_client_from_db",
                            lambda *a, **k: (fake, None))
        monkeypatch.setattr(bt_utils, "get_upstox_client_with_token",
                            lambda *a, **k: (fake, None))
        _patch_cache_off(monkeypatch)

        body = {"strategy": "orb", "symbols": ["RELIANCE", "INFY"],
                "params": {}, "days": 30}
        direct = handle_run_backtest(
            {"strategy": "orb", "symbols": list(body["symbols"]),
             "params": {}, "days": 30})
        assert "error" not in direct

        with mock.patch("api.backtest_routes.get_upstox_token",
                        return_value="test-token"):
            resp = _route_client().post("/api/backtest/run", json=body)
        assert resp.status_code == 200, resp.text
        route_totals = resp.json()["totals"]
        assert route_totals["trades"] == direct["totals"]["trades"]
        assert route_totals["net_pnl"] == direct["totals"]["net_pnl"]
        assert route_totals["gross_pnl"] == direct["totals"]["gross_pnl"]
