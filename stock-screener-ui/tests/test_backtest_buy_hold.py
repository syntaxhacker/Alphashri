"""Persistent "vs Buy & Hold" benchmark on backtest run responses.

Pins the additive contract: fixed-qty buy at first eligible close / sell at last
close over the run's own candle frames, using the strategy cost model, never
failing a backtest when the benchmark cannot be computed.
"""

import logging
import os
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

REPO_UI = Path(os.environ.get("WFO_REPO_UI", str(Path(__file__).resolve().parents[1])))
if str(REPO_UI) not in sys.path:
    sys.path.insert(0, str(REPO_UI))

import pandas as pd
import pytest

from backtest.api import handle_run_backtest
from backtest.costs import calculate_trading_costs

pytestmark = pytest.mark.unit

_BODY = {"strategy": "orb", "symbols": ["AAA", "BBB"], "params": {}, "days": 30}


def _closes_payload(closes):
    return {
        "index": [f"2026-01-{i + 1:02d}T09:15:00" for i in range(len(closes))],
        "open": closes,
        "high": closes,
        "low": closes,
        "close": closes,
        "volume": [100] * len(closes),
    }


def _run_with_candles(candles, body=None, run_result=None):
    """Execute handle_run_backtest against a fake strategy with fixed candle frames."""
    result = run_result or {
        "results": [],
        "totals": {"trades": 1, "stocks_tested": len(candles), "net_pnl": 1200.0},
        "skipped_stocks": [],
        "chart_data": {},
        "candles": candles,
        "config": {"symbols": list(candles), "days": 30, "params": {}},
        "run_time": "2026-01-05T00:00:00",
    }
    fake_instance = mock.MagicMock()
    fake_instance.validate_params.return_value = []
    fake_instance.run.return_value = result
    fake_class = mock.MagicMock(return_value=fake_instance)
    with mock.patch("backtest.strategies.get_strategy", return_value=fake_class):
        return handle_run_backtest(dict(body or _BODY))


def _client(user_id=7):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from api.auth import get_current_user
    from api.backtest_routes import router

    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=user_id)
    return TestClient(app, raise_server_exceptions=False)


def _expected_pnl(entry, exit_, qty):
    gross = (exit_ - entry) * qty
    costs = calculate_trading_costs(entry, exit_, qty)["total_costs"]
    return round(gross - costs, 2), costs


class TestBuyHoldBenchmark:
    def test_math_costs_and_response_key(self):
        candles = {
            "AAA": _closes_payload([100.0, 105.0, 110.0]),
            "BBB": _closes_payload([50.0, 48.0, 45.0]),
        }
        out = _run_with_candles(candles)

        assert "error" not in out
        bh = out["buy_hold"]
        assert out["totals"]["buy_hold"] == bh
        assert bh["total_symbols"] == 2
        assert bh["positive_symbols"] == 1
        assert "100" in bh["capital_basis"] or "shares" in bh["capital_basis"]

        pnl_a, cost_a = _expected_pnl(100.0, 110.0, 100)
        pnl_b, cost_b = _expected_pnl(50.0, 45.0, 100)
        assert bh["total_costs"] == pytest.approx(round(cost_a + cost_b, 2))
        assert bh["net_pnl"] == pytest.approx(round(pnl_a + pnl_b, 2))
        notional = 100.0 * 100 + 50.0 * 100
        assert bh["pct_return"] == pytest.approx(round((pnl_a + pnl_b) / notional * 100, 2))
        by_symbol = {row["symbol"]: row for row in bh["per_symbol"]}
        assert set(by_symbol) == {"AAA", "BBB"}
        assert by_symbol["AAA"] == {
            "symbol": "AAA",
            "entry_price": 100.0,
            "exit_price": 110.0,
            "net_pnl": pnl_a,
            "pct_return": round(pnl_a / (100.0 * 100) * 100, 2),
        }
        assert by_symbol["BBB"]["net_pnl"] == pnl_b
        assert by_symbol["BBB"]["pct_return"] == round(pnl_b / (50.0 * 100) * 100, 2)

    def test_include_costs_false_skips_cost_deduction(self):
        candles = {"AAA": _closes_payload([100.0, 105.0, 110.0])}
        with mock.patch("backtest.api.calculate_trading_costs",
                        side_effect=AssertionError("costs must not be called")):
            out = _run_with_candles(candles, body={**_BODY, "symbols": ["AAA"], "include_costs": False})
        bh = out["buy_hold"]
        assert bh["net_pnl"] == pytest.approx(1000.0)
        assert bh["total_costs"] == 0.0
        assert "include_costs=false" in bh["capital_basis"]

    def test_custom_trade_size_scales_pnl_and_is_documented(self):
        candles = {"AAA": _closes_payload([100.0, 105.0, 110.0])}
        out = _run_with_candles(
            candles,
            body={**_BODY, "symbols": ["AAA"], "params": {"trade_size": 25}},
        )
        pnl, _ = _expected_pnl(100.0, 110.0, 25)
        assert out["buy_hold"]["net_pnl"] == pytest.approx(pnl)
        assert "25" in out["buy_hold"]["capital_basis"]

    def test_missing_and_insufficient_candles_are_skipped(self):
        candles = {
            "AAA": _closes_payload([100.0, 105.0, 110.0]),
            "EMPTY": {"index": [], "close": []},
            "ONE": _closes_payload([10.0]),
            "NAN": _closes_payload([float("nan"), 100.0, float("nan"), 120.0]),
            "ZERO": _closes_payload([0.0, -5.0]),
        }
        out = _run_with_candles(candles, body={**_BODY, "symbols": list(candles)})
        bh = out["buy_hold"]
        assert bh["total_symbols"] == 2
        assert [row["symbol"] for row in bh["per_symbol"]] == ["AAA", "NAN"]
        assert bh["per_symbol"][1]["entry_price"] == 100.0
        assert bh["per_symbol"][1]["exit_price"] == 120.0
        assert out["totals"]["buy_hold"] == bh

    def test_dataframe_candle_frames_supported(self):
        df = pd.DataFrame(
            {"open": [10.0, 11.0, 12.0], "high": [10.0, 11.0, 12.0],
             "low": [10.0, 11.0, 12.0], "close": [10.0, 11.0, 12.0],
             "volume": [1, 1, 1]},
            index=pd.date_range("2026-01-01", periods=3, freq="D"),
        )
        out = _run_with_candles({"AAA": df}, body={**_BODY, "symbols": ["AAA"]})
        pnl, _ = _expected_pnl(10.0, 12.0, 100)
        assert out["buy_hold"]["per_symbol"][0]["entry_price"] == 10.0
        assert out["buy_hold"]["per_symbol"][0]["exit_price"] == 12.0
        assert out["buy_hold"]["net_pnl"] == pytest.approx(pnl)

    def test_no_usable_candles_omits_benchmark(self):
        out = _run_with_candles({"AAA": _closes_payload([100.0])})
        assert "buy_hold" not in out
        assert "buy_hold" not in out["totals"]

    def test_benchmark_error_never_fails_backtest(self, caplog):
        candles = {"AAA": _closes_payload([100.0, 105.0, 110.0])}
        with caplog.at_level(logging.ERROR, logger="backtest.api"), \
                mock.patch("backtest.api.calculate_trading_costs",
                           side_effect=RuntimeError("cost engine offline")):
            out = _run_with_candles(candles)
        assert "error" not in out
        assert "buy_hold" not in out
        assert "buy_hold" not in out["totals"]
        assert any("Buy & Hold benchmark" in rec.message for rec in caplog.records)


class TestBuyHoldRouteFlow:
    def test_sync_run_response_carries_buy_hold(self):
        from api.backtest_routes import _base_backtest_response
        from backtest.api import handle_run_backtest as real_handler

        candles = {"AAA": _closes_payload([100.0, 105.0, 110.0])}
        fake_instance = mock.MagicMock()
        fake_instance.validate_params.return_value = []
        fake_instance.run.return_value = {
            "results": [], "totals": {"trades": 1, "net_pnl": 1200.0},
            "skipped_stocks": [], "chart_data": {}, "candles": candles,
            "config": {"symbols": ["AAA"], "days": 30, "params": {}},
            "run_time": "2026-01-05T00:00:00",
        }
        fake_class = mock.MagicMock(return_value=fake_instance)
        token1 = mock.patch("api.backtest_routes.get_upstox_token", return_value="test-token")
        token2 = mock.patch("api.upstox_token.get_upstox_token", return_value="test-token")
        with token1, token2, \
                mock.patch("cache.redis_client.is_cache_available", return_value=False), \
                mock.patch("backtest.strategies.get_strategy", return_value=fake_class), \
                mock.patch("api.backtest_routes.handle_run_backtest", side_effect=real_handler):
            resp = _client().post("/api/backtest/run", json={**_BODY, "symbols": ["AAA"]})

        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["totals"]["buy_hold"]["total_symbols"] == 1
        assert body["totals"]["buy_hold"]["net_pnl"] == pytest.approx(
            _expected_pnl(100.0, 110.0, 100)[0])
        # Route's _base_backtest_response whitelists keys; totals is the carrier
        # that preserves the benchmark for both sync /run and /jobs/{id}.
        assert _base_backtest_response(body)["totals"]["buy_hold"] == body["totals"]["buy_hold"]

    def test_queued_job_response_carries_buy_hold(self):
        from api.backtest_routes import _complete_queued_response
        from backtest.api import handle_run_backtest as real_handler

        candles = {"AAA": _closes_payload([100.0, 105.0, 110.0])}
        fake_instance = mock.MagicMock()
        fake_instance.validate_params.return_value = []
        fake_instance.run.return_value = {
            "results": [], "totals": {"trades": 1, "net_pnl": 1200.0},
            "skipped_stocks": [], "chart_data": {}, "candles": candles,
            "config": {"symbols": ["AAA"], "days": 30, "params": {}},
            "run_time": "2026-01-05T00:00:00",
        }
        fake_class = mock.MagicMock(return_value=fake_instance)
        with mock.patch("backtest.strategies.get_strategy", return_value=fake_class), \
                mock.patch("cache.redis_client.is_cache_available", return_value=False):
            handler_result = real_handler(dict(_BODY))
            queued = _complete_queued_response(
                handler_result, include_chart_data=False, save_to_history=False, user_id=7)

        assert queued["totals"]["buy_hold"] == handler_result["totals"]["buy_hold"]
