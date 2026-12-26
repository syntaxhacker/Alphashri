"""Timeframe-switch EMA visual alignment for GET /api/backtest/chart/{symbol}?tf."""

import copy
import os
import sys
from pathlib import Path
from types import ModuleType, SimpleNamespace

REPO_UI = Path(os.environ.get("WFO_REPO_UI", str(Path(__file__).resolve().parents[1])))
if str(REPO_UI) not in sys.path:
    sys.path.insert(0, str(REPO_UI))
os.chdir(REPO_UI)

import pandas as pd
import pytest

pytestmark = pytest.mark.unit

SYMBOL = "EMAVIS"
TRADE = {
    "entry_price": 100.0, "exit_price": 102.0,
    "entry_time": "2024-01-15T09:30:00", "exit_time": "2024-01-15T10:00:00",
    "quantity": 10, "gross_pnl": 20.0, "trading_costs": 2.0,
    "net_pnl": 18.0, "net_pnl_pct": 1.8, "exit_reason": "TP",
    "date": "2024-01-15",
}


@pytest.fixture(autouse=True)
def _preserve_handler_state():
    import api.backtest_routes as routes

    handler = routes._backtest_handler
    snapshot = copy.deepcopy(handler.backtest_cache)
    routes._chart_tf_cache.clear()
    try:
        yield
    finally:
        handler.backtest_cache.clear()
        handler.backtest_cache.update(snapshot)
        routes._chart_tf_cache.clear()


def _client():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.auth import get_current_user
    from api.backtest_routes import router

    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=7)
    return TestClient(app, raise_server_exceptions=False)


def _native_candles():
    return {
        "index": [
            "2024-01-15T09:15:00", "2024-01-15T09:20:00", "2024-01-15T09:25:00",
            "2024-01-16T09:15:00", "2024-01-16T09:20:00", "2024-01-16T09:25:00",
        ],
        "open": [100.0, 101.0, 102.0, 103.0, 104.0, 105.0],
        "high": [101.0, 102.0, 103.0, 104.0, 105.0, 106.0],
        "low": [99.0, 100.0, 101.0, 102.0, 103.0, 104.0],
        "close": [100.5, 101.5, 102.5, 103.5, 104.5, 105.5],
        "volume": [100, 110, 120, 130, 140, 150],
    }


def _cached_visuals(length=6):
    return {
        "ema_series": [
            {"label": "EMA 9", "color": "#10ac84", "data": [100.0] * length},
            {"label": "EMA 21", "color": "#ee5253", "data": [99.0] * length},
        ]
    }


def _seed(visuals=None, params=None):
    import api.backtest_routes as routes

    routes._backtest_handler.backtest_cache[7] = {
        "candles": {SYMBOL: _native_candles()},
        "chart_data": {SYMBOL: {"trades": [dict(TRADE)], "visuals": visuals if visuals is not None else _cached_visuals()}},
        "config": {"params": params or {"or_minutes": 15, "ema_fast_period": 9, "ema_slow_period": 21}},
        "results": [],
        "strategy": "ema_cross",
    }


def _fake_upstox(monkeypatch, fetched):
    class _FakeAuth:
        access_token = None

    class _FakeUpstoxAPI:
        def __init__(self, **kwargs):
            self.auth_handler = _FakeAuth()

        def fetch_historical_data_v3(self, symbol=None, **kwargs):
            return fetched

        def fetch_intraday_data_v3(self, symbol=None, **kwargs):
            return fetched

    stub = ModuleType("upstox_trader.config_and_utils.upstox_api")
    stub.UpstoxAPI = _FakeUpstoxAPI
    monkeypatch.setitem(sys.modules, "upstox_trader.config_and_utils.upstox_api", stub)
    monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", "test-token")


def test_daily_tf_recomputes_ema_on_resampled_candles(monkeypatch):
    from trading.indicators import ema_sma_seed

    _seed()
    resp = _client().get(f"/api/backtest/chart/{SYMBOL}", params={"tf": "1440"})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    closes = [c["close"] for c in body["candles"]]
    assert len(closes) == 2
    assert body["visuals"]["ema_series"][0]["data"] == ema_sma_seed(closes, 9, full=True)
    assert body["visuals"]["ema_series"][1]["data"] == ema_sma_seed(closes, 21, full=True)
    assert all(len(s["data"]) == body["total_candles"] for s in body["visuals"]["ema_series"])
    assert body.get("visuals_incompatible_tf") is not True


def test_intraday_tf_recomputes_session_aware_ema(monkeypatch):
    from backtest.strategies.ema_cross import _session_ema_values
    import config

    fetched = pd.DataFrame(
        {
            "open": [100.0, 101.0, 102.0, 103.0],
            "high": [101.0, 102.0, 103.0, 104.0],
            "low": [99.0, 100.0, 101.0, 102.0],
            "close": [100.5, 101.5, 102.5, 103.5],
            "volume": [100, 110, 120, 130],
        },
        index=pd.to_datetime([
            "2024-01-15T09:00:00", "2024-01-15T09:15:00",
            "2024-01-15T09:30:00", "2024-01-15T15:30:00",
        ]),
    )
    _fake_upstox(monkeypatch, fetched)
    _seed()
    resp = _client().get(f"/api/backtest/chart/{SYMBOL}", params={"tf": "15"})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    closes = [c["close"] for c in body["candles"]]
    assert len(closes) == 4
    ist_index = pd.DatetimeIndex([c["time"] for c in body["candles"]], tz=config.IST)
    expected = _session_ema_values(closes, ist_index, 9)
    assert body["visuals"]["ema_series"][0]["data"] == expected
    assert expected[0] is None and expected[-1] is None
    assert all(len(s["data"]) == body["total_candles"] for s in body["visuals"]["ema_series"])


def test_native_chart_preserves_cached_visuals():
    cached = _cached_visuals()
    _seed(visuals=cached)
    resp = _client().get(f"/api/backtest/chart/{SYMBOL}")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["visuals"] == cached
    assert body.get("visuals_incompatible_tf") is not True


def test_unrecomputable_visuals_are_omitted_with_honest_flag():
    _seed(visuals={"ema_series": [{"label": "EMA 0", "color": "", "data": [1.0] * 6}]})
    resp = _client().get(f"/api/backtest/chart/{SYMBOL}", params={"tf": "1440"})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body.get("visuals") is None
    assert body.get("visuals_incompatible_tf") is True
