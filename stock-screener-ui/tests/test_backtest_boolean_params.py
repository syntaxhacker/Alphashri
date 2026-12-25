"""Boolean strategy params sent as string tokens must be coerced before the engine.

Adapters and strategies use ``bool(params.get(...))``; without coercion a JSON
string ``"false"`` is truthy and silently enables shorts, trailing stops or
filters. Walk-forward explicitly accepts ``'true'/'false'/'0'/'1'`` tokens in
``_schema_param_errors``, so the route must normalise them to real booleans.
"""

import os
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

REPO_UI = Path(os.environ.get("WFO_REPO_UI", str(Path(__file__).resolve().parents[1])))
if str(REPO_UI) not in sys.path:
    sys.path.insert(0, str(REPO_UI))
os.chdir(REPO_UI)

import pytest

pytestmark = pytest.mark.unit


def _client():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.auth import get_current_user
    from api.backtest_routes import router

    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=7)
    return TestClient(app, raise_server_exceptions=False)


_ROUTE_PATCHES = (
    mock.patch("api.backtest_routes.get_upstox_token", return_value="test-token"),
    mock.patch("cache.redis_client.is_cache_available", return_value=False),
    mock.patch("cache.redis_client.cache_get", return_value=None),
)


def _with_route_patches():
    from contextlib import ExitStack

    stack = ExitStack()
    for patch in _ROUTE_PATCHES:
        stack.enter_context(patch)
    return stack


class TestBooleanParamCoercion:
    @pytest.mark.parametrize("token, expected", [
        ("false", False), ("FALSE", False), (" false ", False), ("0", False),
        ("true", True), ("TRUE", True), ("1", True), (0, False), (1, True),
    ])
    def test_run_normalises_declared_boolean_params(self, token, expected):
        captured = {}

        def fake_handler(body, progress_state=None):
            captured["body"] = dict(body)
            return {"strategy": "orb", "results": [],
                    "totals": {"trades": 0}, "chart_data": {},
                    "candles": {}, "config": {}}

        with _with_route_patches(), \
                mock.patch("api.backtest_routes.handle_run_backtest",
                           side_effect=fake_handler):
            resp = _client().post("/api/backtest/run", json={
                "strategy": "orb", "symbols": ["SYNTH"],
                "params": {"enable_shorts": token, "timeframe": "5"},
                "days": 30,
            })

        assert resp.status_code == 200, resp.text
        assert captured["body"]["params"]["enable_shorts"] is expected
        assert captured["body"]["params"]["timeframe"] == "5"

    def test_walkforward_normalises_boolean_params_and_grid(self):
        captured = {}

        def fake_handler(body, progress_state=None):
            captured["body"] = dict(body)
            return {"strategy": "orb", "totals": {"oos_trades": 1},
                    "per_symbol": {}, "oos_trades": [], "skipped_symbols": []}

        with _with_route_patches(), \
                mock.patch("api.backtest_routes.handle_run_walkforward",
                           side_effect=fake_handler):
            resp = _client().post("/api/backtest/walkforward", json={
                "strategy_id": "orb", "symbols": ["SYNTH"],
                "params": {"enable_shorts": "false"},
                "param_grid": [{"enable_shorts": "false"}, {"enable_shorts": "true"}],
                "train_bars": 100, "test_bars": 50, "step_bars": 50,
            })

        assert resp.status_code == 200, resp.text
        assert captured["body"]["params"]["enable_shorts"] is False
        assert [e["enable_shorts"] for e in captured["body"]["param_grid"]] == [False, True]

    def test_invalid_boolean_token_stays_raw_for_validation(self):
        captured = {}

        def fake_handler(body, progress_state=None):
            captured["body"] = dict(body)
            return {"strategy": "orb", "results": [],
                    "totals": {"trades": 0}, "chart_data": {},
                    "candles": {}, "config": {}}

        with _with_route_patches(), \
                mock.patch("api.backtest_routes.handle_run_backtest",
                           side_effect=fake_handler):
            resp = _client().post("/api/backtest/run", json={
                "strategy": "orb", "symbols": ["SYNTH"],
                "params": {"enable_shorts": "maybe"}, "days": 30,
            })

        assert resp.status_code == 200, resp.text
        assert captured["body"]["params"]["enable_shorts"] == "maybe"
