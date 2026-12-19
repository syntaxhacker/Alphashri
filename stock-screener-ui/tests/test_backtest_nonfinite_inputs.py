"""Non-finite numeric inputs and out-of-schema walk-forward params.

Covers the fuzz finding (``Infinity``/``-Infinity``/``NaN``/``1e999`` in
``days``, ``params`` values and walk-forward window fields reached HTTP 500)
at the handler boundary, and the walk-forward soak finding (``or_minutes``
beyond the strategy max and unknown param keys were accepted and ran folds).

Route-level non-finite ``days``/``train_bars`` are already rejected by the
Pydantic models in ``api/backtest_routes.py`` before these handlers run; the
fuzzer's 500 there is FastAPI failing to serialize the non-finite value it
echoes inside the 422 error body. That layer is outside this lane's owned
files, so the handler contract is pinned by direct calls here, plus HTTP
checks for ``params``/``param_grid`` values, which do reach the handlers.

In-process only: fakes at the strategy/adapter/fetch boundary, no network,
no DB, no real Upstox token.
"""

import json
import os
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

REPO_UI = Path(os.environ.get("WFO_REPO_UI", str(Path(__file__).resolve().parents[1])))
if str(REPO_UI) not in sys.path:
    sys.path.insert(0, str(REPO_UI))
os.chdir(REPO_UI)

import pandas as pd
import pytest

from backtest.api import BacktestRequestHandler, handle_run_backtest
from backtest.walkforward_api import _parse_body, handle_run_walkforward

pytestmark = pytest.mark.unit

NONFINITE = [
    pytest.param("Infinity", float("inf"), id="Infinity"),
    pytest.param("-Infinity", float("-inf"), id="-Infinity"),
    pytest.param("NaN", float("nan"), id="NaN"),
    pytest.param("1e999", 1e999, id="1e999-overflow"),
]


def _assert_handler_error(result, *fragments):
    assert isinstance(result, dict), result
    assert result.get("error"), result
    text = " ".join(str(part) for part in [result["error"], result.get("details")])
    for fragment in fragments:
        assert fragment in text, (fragment, result)


def _assert_value_error(call, *fragments):
    with pytest.raises(ValueError) as ctx:
        call()
    text = str(ctx.value)
    for fragment in fragments:
        assert fragment in text, (fragment, text)
    return text


# ---------------------------------------------------------------------------
# /run handler
# ---------------------------------------------------------------------------

class _FakeStrategy:
    def validate_params(self, params):
        return []

    def run(self, symbols, days, params, progress_callback=None):
        return {
            "results": [],
            "totals": {"trades": 0},
            "skipped_stocks": [],
            "chart_data": {},
            "candles": {},
            "config": {"params": dict(params), "symbols": list(symbols), "days": days},
        }


class _FakeStrategyClass:
    def __call__(self):
        return _FakeStrategy()


def _run_body(**over):
    body = {"strategy": "orb", "symbols": ["SYNTH"], "params": {}, "days": 30}
    body.update(over)
    return body


class TestRunHandlerNonFinite:
    @pytest.mark.parametrize("token,value", NONFINITE)
    def test_days_nonfinite_rejected(self, token, value):
        result = handle_run_backtest(_run_body(days=value))
        _assert_handler_error(result, "days", "finite", repr(value))

    @pytest.mark.parametrize("token,value", NONFINITE)
    @pytest.mark.parametrize(
        "params_factory,expected_path",
        [
            (lambda v: {"or_minutes": v}, "params.or_minutes"),
            (lambda v: {"nested": {"values": [1, v]}}, "params.nested.values[1]"),
            (lambda v: {"pattern_rules": [{"pattern_id": "hammer", "min_confidence": v}]},
             "params.pattern_rules[0].min_confidence"),
            (lambda v: {"pattern_rules": json.dumps(
                [{"pattern_id": "hammer", "min_confidence": v}])},
             "params.pattern_rules"),
        ],
        ids=["flat", "nested", "pattern-rules-list", "pattern-rules-json-string"],
    )
    def test_params_nonfinite_rejected(self, token, value, params_factory, expected_path):
        result = handle_run_backtest(_run_body(params=params_factory(value)))
        _assert_handler_error(result, expected_path, "finite")

    @pytest.mark.parametrize("params", [[1, 2], "not-an-object"], ids=["list", "string"])
    def test_params_non_object_rejected_not_raised(self, params):
        result = handle_run_backtest(_run_body(params=params))
        _assert_handler_error(result, "params must be an object")

    def test_params_null_defaults_to_empty_object(self):
        with mock.patch("backtest.strategies.get_strategy", return_value=_FakeStrategyClass()):
            result = handle_run_backtest(_run_body(params=None))
        assert "error" not in result, result

    @pytest.mark.parametrize("days", [1, 3650, 3650.0], ids=["min", "max", "max-integral-float"])
    def test_boundary_days_still_accepted(self, days):
        with mock.patch("backtest.strategies.get_strategy", return_value=_FakeStrategyClass()):
            result = handle_run_backtest(_run_body(days=days))
        assert "error" not in result, result
        assert result["config"]["days"] == int(days)

    def test_days_bool_still_rejected(self):
        result = handle_run_backtest(_run_body(days=True))
        _assert_handler_error(result, "days must be between 1 and 3650")

    def test_finite_nested_params_still_accepted(self):
        params = {
            "or_minutes": 15,
            "nested": {"values": [1, 2.5, None, "abc"]},
            "pattern_rules": json.dumps(
                [{"pattern_id": "hammer", "min_confidence": 50.0}]),
        }
        with mock.patch("backtest.strategies.get_strategy", return_value=_FakeStrategyClass()):
            result = handle_run_backtest(_run_body(params=params))
        assert "error" not in result, result

    def test_legacy_handler_days_nonfinite_rejected(self):
        handler = BacktestRequestHandler()
        for token, value in [("Infinity", float("inf")), ("NaN", float("nan"))]:
            result = handler.handle_request(
                "POST", "/api/backtest/run", {}, _run_body(days=value))
            _assert_handler_error(result, "days", "finite")


# ---------------------------------------------------------------------------
# /walkforward handler: non-finite fields
# ---------------------------------------------------------------------------

def _bar_body(**over):
    body = {"strategy_id": "orb", "symbols": ["SYNTH"], "days": 90, "params": {},
            "train_bars": 10, "test_bars": 5, "step_bars": 5}
    body.update(over)
    return body


def _day_body(**over):
    body = {"strategy_id": "orb", "symbols": ["SYNTH"], "days": 90, "params": {},
            "train_days": 10, "test_days": 5, "step_days": 5}
    body.update(over)
    return body


class TestWalkForwardHandlerNonFinite:
    @pytest.mark.parametrize("token,value", NONFINITE)
    @pytest.mark.parametrize(
        "field,body_factory",
        [
            ("days", _bar_body),
            ("train_bars", _bar_body),
            ("test_bars", _bar_body),
            ("step_bars", _bar_body),
            ("warmup_bars", _bar_body),
            ("train_days", _day_body),
            ("test_days", _day_body),
            ("step_days", _day_body),
            ("warmup_days", _day_body),
        ],
        ids=["days", "train_bars", "test_bars", "step_bars", "warmup_bars",
             "train_days", "test_days", "step_days", "warmup_days"],
    )
    def test_window_fields_nonfinite_rejected(self, token, value, field, body_factory):
        _assert_value_error(
            lambda: handle_run_walkforward(body_factory(**{field: value})),
            field, "finite",
        )

    @pytest.mark.parametrize("token,value", NONFINITE)
    def test_params_nonfinite_rejected(self, token, value):
        _assert_value_error(
            lambda: handle_run_walkforward(_bar_body(params={"or_minutes": value})),
            "params.or_minutes", "finite",
        )

    @pytest.mark.parametrize("token,value", NONFINITE)
    def test_param_grid_nonfinite_rejected(self, token, value):
        _assert_value_error(
            lambda: handle_run_walkforward(
                _bar_body(param_grid=[{"or_minutes": value}])),
            "param_grid[0].or_minutes", "finite",
        )

    @pytest.mark.parametrize("token,value", NONFINITE)
    def test_timeframe_nonfinite_rejected(self, token, value):
        _assert_value_error(
            lambda: handle_run_walkforward(_bar_body(params={"timeframe": value})),
            "params.timeframe", "finite",
        )

    @pytest.mark.parametrize("token,value", NONFINITE)
    def test_pattern_rules_json_string_nonfinite_rejected(self, token, value):
        rules = json.dumps([{"pattern_id": "hammer", "min_confidence": value}])
        _assert_value_error(
            lambda: handle_run_walkforward(_bar_body(params={"pattern_rules": rules})),
            "params.pattern_rules", "finite",
        )

    def test_huge_int_days_rejected_cleanly_not_overflow(self):
        _assert_value_error(
            lambda: handle_run_walkforward(_bar_body(days=10 ** 400)),
            "days", "between 1 and 365",
        )

    @pytest.mark.parametrize(
        "body",
        [
            _bar_body(days=1, train_bars=1, test_bars=1, step_bars=1, warmup_bars=0),
            _bar_body(days=365, train_bars=10, test_bars=5, step_bars=5),
            _bar_body(params={"timeframe": 10080}),
            _day_body(warmup_days=0),
        ],
        ids=["min-window", "max-days", "max-timeframe", "warmup-days-zero"],
    )
    def test_boundary_values_still_accepted_by_parse_body(self, body):
        spec = _parse_body(body)
        assert spec["days"] == body.get("days", 90)
        assert spec["windows_spec"]
        assert spec["warmup_bars"] >= 0


# ---------------------------------------------------------------------------
# /walkforward handler: strategy-schema validation of the grid
# ---------------------------------------------------------------------------

def _frame(bars=8):
    return pd.DataFrame(
        {
            "open": [100.0 + i for i in range(bars)],
            "high": [101.0 + i for i in range(bars)],
            "low": [99.5 + i for i in range(bars)],
            "close": [100.5 + i for i in range(bars)],
            "volume": [1000 + 100 * i for i in range(bars)],
        },
        index=pd.date_range(
            "2024-01-15 09:15:00", periods=bars, freq="5min", tz="Asia/Kolkata"),
    )


class _NoopAdapter:
    def run_on_candles(self, candles, params, symbol):
        return []


class TestWalkForwardSchemaValidation:
    def test_or_minutes_beyond_max_rejected_before_fetch(self):
        with mock.patch(
                "backtest.walkforward_api._fetch_frame",
                side_effect=AssertionError("must not fetch for an invalid grid")):
            text = _assert_value_error(
                lambda: handle_run_walkforward(
                    _bar_body(param_grid=[{"or_minutes": 9999}])),
                "orb", "or_minutes", "9999", "maximum 120",
            )
        assert "Invalid parameters" in text

    def test_unknown_param_key_rejected(self):
        text = _assert_value_error(
            lambda: handle_run_walkforward(
                _bar_body(param_grid=[{"not_a_real_param": 1}])),
            "orb", "not_a_real_param",
        )
        assert "Invalid parameters" in text

    def test_unknown_param_key_in_base_params_rejected(self):
        _assert_value_error(
            lambda: handle_run_walkforward(_bar_body(params={"not_a_real_param": 1})),
            "orb", "not_a_real_param",
        )

    def test_ema_period_above_schema_max_rejected(self):
        _assert_value_error(
            lambda: handle_run_walkforward(
                _bar_body(strategy_id="ema_cross",
                          params={"ema_fast_period": 999,
                                 "ema_slow_period": 1000})),
            "ema_cross", "ema_fast_period", "maximum 50",
        )

    @pytest.mark.parametrize("or_minutes", [15, 120], ids=["min", "max"])
    def test_valid_boundary_grid_accepted(self, or_minutes):
        body = _bar_body(
            params={"or_minutes": or_minutes, "timeframe": 5},
            train_bars=1, test_bars=1, step_bars=1, warmup_bars=0,
        )
        with mock.patch("backtest.walkforward_api._fetch_frame",
                        lambda *a, **k: _frame()), \
                mock.patch("backtest.walkforward_api._resolve_adapter",
                           lambda _sid: _NoopAdapter()):
            result = handle_run_walkforward(body)
        assert result["totals"]["windows"] >= 1
        assert result["config"]["param_grid"][0]["or_minutes"] == or_minutes


# ---------------------------------------------------------------------------
# HTTP: params / param_grid values reach the handlers, so the route must be 4xx
# ---------------------------------------------------------------------------

def _client(user_id=7):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from api.auth import get_current_user
    from api.backtest_routes import router

    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=user_id)
    return TestClient(app, raise_server_exceptions=False)


def _post_raw(client, path, payload):
    return client.post(
        path, content=json.dumps(payload),
        headers={"Content-Type": "application/json"})


class TestRoutesNonFinite:
    @pytest.fixture(autouse=True)
    def _no_network_no_cache(self, monkeypatch):
        # The /run endpoint re-imports get_upstox_token from api.upstox_token
        # inside the function, so patching api.backtest_routes alone misses it
        # (CI has no token and no .env). Satisfy the real resolver instead;
        # this is only the pre-handler credential check, not the assertion.
        monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", "test-token")
        with mock.patch("cache.redis_client.is_cache_available", return_value=False):
            yield

    @pytest.mark.parametrize("token,value", NONFINITE)
    def test_run_params_nonfinite_is_4xx_not_500(self, token, value):
        resp = _post_raw(_client(), "/api/backtest/run", {
            "strategy": "orb", "symbols": ["SYNTH"], "days": 30,
            "params": {"or_minutes": value},
        })
        assert resp.status_code == 400, resp.text
        assert "Invalid parameters" in resp.json()["detail"]
        assert "or_minutes" in resp.json()["detail"]

    @pytest.mark.parametrize("token,value", NONFINITE)
    def test_run_nested_pattern_rules_nonfinite_is_4xx_not_500(self, token, value):
        resp = _post_raw(_client(), "/api/backtest/run", {
            "strategy": "orb", "symbols": ["SYNTH"], "days": 30,
            "params": {"pattern_rules": [
                {"pattern_id": "hammer", "min_confidence": value}]},
        })
        assert resp.status_code == 400, resp.text
        assert "min_confidence" in resp.json()["detail"]

    @pytest.mark.parametrize("token,value", NONFINITE)
    def test_walkforward_params_nonfinite_is_4xx_not_500(self, token, value):
        resp = _post_raw(_client(), "/api/backtest/walkforward", {
            "symbols": ["SYNTH"], "params": {"or_minutes": value},
            "train_bars": 10, "test_bars": 5, "step_bars": 5,
        })
        assert resp.status_code == 400, resp.text
        assert "or_minutes" in resp.json()["detail"]

    @pytest.mark.parametrize("token,value", NONFINITE)
    def test_walkforward_param_grid_nonfinite_is_4xx_not_500(self, token, value):
        resp = _post_raw(_client(), "/api/backtest/walkforward", {
            "symbols": ["SYNTH"], "param_grid": [{"or_minutes": value}],
            "train_bars": 10, "test_bars": 5, "step_bars": 5,
        })
        assert resp.status_code == 400, resp.text
        assert "param_grid[0].or_minutes" in resp.json()["detail"]

    def test_run_raw_1e999_token_is_4xx_not_500(self):
        resp = _client().post(
            "/api/backtest/run",
            content='{"strategy": "orb", "symbols": ["SYNTH"], "days": 30, '
                    '"params": {"or_minutes": 1e999}}',
            headers={"Content-Type": "application/json"},
        )
        assert resp.status_code == 400, resp.text
        assert "or_minutes" in resp.json()["detail"]
