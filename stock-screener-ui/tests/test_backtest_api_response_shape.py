"""Response-shape regressions for POST /api/backtest/run.

Pins three audit findings:
* ``save_to_history`` gates persistence (handler and cache-hit route path);
  a false request writes no history row and returns ``saved_uuid=None``.
* A successful zero-trade symbol keeps a ``results`` row instead of
  disappearing while ``totals.stocks_tested`` still counts it.
* 400 envelopes are consistent: parameter/validation failures read
  ``Invalid parameters: ...`` while ``Backtest failed for all symbols`` is
  reserved for runtime/data failures.

In-process only: fake strategies and mocked handler/cache/DB boundaries,
no network, no real DB.
"""

import copy
import os
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

REPO_UI = Path(os.environ.get("WFO_REPO_UI", str(Path(__file__).resolve().parents[1])))
if str(REPO_UI) not in sys.path:
    sys.path.insert(0, str(REPO_UI))

import pytest

from backtest.api import handle_run_backtest

pytestmark = pytest.mark.unit

_RUN_BODY = {"strategy": "orb", "symbols": ["SYNTH"], "params": {}, "days": 30}


@pytest.fixture(autouse=True)
def _preserve_handler_state():
    """Snapshot/restore the router singleton's cache+progress around each test."""
    import api.backtest_routes as routes

    handler = routes._backtest_handler
    cache_snapshot = copy.deepcopy(handler.backtest_cache)
    progress_snapshot = copy.deepcopy(handler.progress_state)
    try:
        yield
    finally:
        handler.backtest_cache.clear()
        handler.backtest_cache.update(cache_snapshot)
        handler.progress_state.clear()
        handler.progress_state.update(progress_snapshot)


def _client(user_id=7):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from api.auth import get_current_user
    from api.backtest_routes import router

    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=user_id)
    return TestClient(app, raise_server_exceptions=False)


def _token_patches():
    return (
        mock.patch("api.backtest_routes.get_upstox_token", return_value="test-token"),
        mock.patch("api.upstox_token.get_upstox_token", return_value="test-token"),
    )


def _run_handler(run_result, body=None, save_return="saved-uuid"):
    """Run handle_run_backtest with a fake strategy and a spied save seam."""
    fake_instance = mock.MagicMock()
    fake_instance.validate_params.return_value = []
    fake_instance.run.return_value = run_result
    fake_class = mock.MagicMock(return_value=fake_instance)
    with mock.patch("backtest.strategies.get_strategy", return_value=fake_class), \
            mock.patch("backtest.api.save_backtest_result",
                       return_value=save_return) as save_mock:
        result = handle_run_backtest(dict(body or _RUN_BODY))
    return result, save_mock


def _zero_trade_run_result(symbol="RELIANCE"):
    return {
        "strategy": "orb",
        "results": [],
        "totals": {"trades": 0, "stocks_tested": 1, "net_pnl": 0.0,
                   "gross_pnl": 0.0, "total_costs": 0.0, "win_rate": 0.0},
        "skipped_stocks": [],
        "chart_data": {},
        "candles": {symbol: {"index": [], "close": []}},
        "config": {"symbols": [symbol], "days": 30, "params": {}},
        "run_time": "2026-01-01T00:00:00",
    }


def _mixed_run_result():
    return {
        "strategy": "orb",
        "results": [{"symbol": "AAA", "trades": 2, "net_pnl": 50.0}],
        "totals": {"trades": 2, "stocks_tested": 2, "net_pnl": 50.0},
        "skipped_stocks": [{"symbol": "BBB", "error": "No data"}],
        "chart_data": {"AAA": {"trades": [{"net_pnl": 25.0}, {"net_pnl": 25.0}]}},
        "candles": {"AAA": {"index": []}},
        "config": {"symbols": ["AAA", "BBB", "CCC"], "days": 30, "params": {}},
        "run_time": "2026-01-01T00:00:00",
    }


# ---------------------------------------------------------------------------
# save_to_history gate
# ---------------------------------------------------------------------------

class TestSaveToHistoryGate:
    def test_handler_false_does_not_persist_and_returns_no_uuid(self):
        result, save_mock = _run_handler(_zero_trade_run_result())

        assert "error" not in result
        save_mock.assert_not_called()
        assert result.get("saved_uuid") is None

    def test_handler_true_persists_exactly_once(self):
        result, save_mock = _run_handler(
            _zero_trade_run_result(),
            body={**_RUN_BODY, "symbols": ["RELIANCE"], "save_to_history": True},
        )

        assert "error" not in result
        save_mock.assert_called_once()
        assert save_mock.call_args.args[0] == 1  # default user
        assert result["saved_uuid"] == "saved-uuid"

    def _post_cached(self, cached, body):
        token1, token2 = _token_patches()
        with token1, token2, \
                mock.patch("cache.redis_client.is_cache_available", return_value=True), \
                mock.patch("cache.redis_client.cache_get", return_value=cached), \
                mock.patch("api.backtest_routes.save_backtest_result",
                           return_value="fresh-uuid") as save_mock, \
                mock.patch("cache.redis_client.cache_delete_pattern") as delete_mock, \
                mock.patch("api.backtest_routes.handle_run_backtest",
                           side_effect=AssertionError("handler must not run on cache hit")):
            resp = _client().post("/api/backtest/run", json=body)
        return resp, save_mock, delete_mock

    def test_route_cache_hit_false_does_not_persist_or_leak_cached_uuid(self):
        cached = {**_zero_trade_run_result(), "saved_uuid": "old-uuid"}

        resp, save_mock, delete_mock = self._post_cached(cached, dict(_RUN_BODY))

        assert resp.status_code == 200, resp.text
        assert resp.json()["from_cache"] is True
        assert resp.json()["saved_uuid"] is None
        save_mock.assert_not_called()
        delete_mock.assert_not_called()

    def test_route_cache_hit_true_persists_once_and_invalidates_list(self):
        cached = {**_zero_trade_run_result(), "saved_uuid": "old-uuid"}

        resp, save_mock, delete_mock = self._post_cached(
            cached, {**_RUN_BODY, "save_to_history": True})

        assert resp.status_code == 200, resp.text
        assert resp.json()["saved_uuid"] == "fresh-uuid"
        save_mock.assert_called_once()
        assert save_mock.call_args.args[0] == 7
        delete_mock.assert_called_once_with("backtest:7:history:list")


# ---------------------------------------------------------------------------
# zero-trade symbols keep a results row
# ---------------------------------------------------------------------------

class TestZeroTradeResultRows:
    def test_zero_trade_symbol_keeps_row_and_totals(self):
        run_result = _zero_trade_run_result()

        result, _ = _run_handler(
            run_result, body={**_RUN_BODY, "symbols": ["RELIANCE"]})

        rows = result["results"]
        assert len(rows) == 1
        row = rows[0]
        assert row["symbol"] == "RELIANCE"
        assert row["trades"] == 0
        assert row["success"] is True
        assert row["result"] is None
        assert row["trade_list"] == []
        assert row["net_pnl"] == 0.0
        assert row["win_rate"] == 0.0
        # Aggregate stats keep their existing semantics.
        assert result["totals"] == run_result["totals"]

    def test_mixed_run_keeps_traded_skipped_and_zero_trade_symbols_distinct(self):
        run_result = _mixed_run_result()

        result, _ = _run_handler(
            run_result, body={**_RUN_BODY, "symbols": ["AAA", "BBB", "CCC"]})

        by_symbol = {row["symbol"]: row for row in result["results"]}
        assert set(by_symbol) == {"AAA", "CCC"}
        assert by_symbol["AAA"] == {"symbol": "AAA", "trades": 2, "net_pnl": 50.0}
        assert by_symbol["CCC"]["trades"] == 0
        assert by_symbol["CCC"]["success"] is True
        assert by_symbol["CCC"]["result"] is None
        assert by_symbol["CCC"]["trade_list"] == []
        # Skipped symbols stay in skipped_stocks with their error, not results.
        assert "BBB" not in by_symbol
        assert result["skipped_stocks"] == [{"symbol": "BBB", "error": "No data"}]
        assert result["totals"] == run_result["totals"]


# ---------------------------------------------------------------------------
# 400 envelope: parameter errors vs runtime/data failures
# ---------------------------------------------------------------------------

def _post_handler_error(handler_result):
    token1, token2 = _token_patches()
    with token1, token2, \
            mock.patch("cache.redis_client.is_cache_available", return_value=False), \
            mock.patch("cache.redis_client.cache_get", return_value=None), \
            mock.patch("api.backtest_routes.handle_run_backtest",
                       return_value=dict(handler_result)):
        return _client().post("/api/backtest/run", json=_RUN_BODY)


class TestRunErrorEnvelope:
    def test_per_symbol_param_error_uses_invalid_parameters(self):
        message = "cooldown_bars must be >= 0, got -3"

        resp = _post_handler_error({
            "error": f"Backtest failed for all symbols: RELIANCE: {message}",
            "skipped_stocks": [{"symbol": "RELIANCE", "error": message}],
        })

        assert resp.status_code == 400, resp.text
        assert resp.json() == {"detail": f"Invalid parameters: RELIANCE: {message}"}

    def test_daily_timeframe_guard_uses_invalid_parameters(self):
        message = "daily timeframe '1day' is not supported for intraday strategy 'orb'"

        resp = _post_handler_error({
            "error": f"Backtest failed for all symbols: RELIANCE: {message}",
            "skipped_stocks": [{"symbol": "RELIANCE", "error": message}],
        })

        assert resp.status_code == 400, resp.text
        assert resp.json() == {"detail": f"Invalid parameters: RELIANCE: {message}"}

    def test_runtime_data_failure_keeps_all_symbols_failed(self):
        resp = _post_handler_error({
            "error": "Backtest failed for all symbols: RELIANCE: No data",
            "skipped_stocks": [{"symbol": "RELIANCE", "error": "No data"}],
        })

        assert resp.status_code == 400, resp.text
        assert resp.json() == {
            "detail": "Backtest failed for all symbols: RELIANCE: No data"}

    def test_mixed_param_and_runtime_keeps_runtime_envelope(self):
        resp = _post_handler_error({
            "error": ("Backtest failed for all symbols: AAA: cooldown_bars must be "
                      ">= 0, got -3; BBB: No data"),
            "skipped_stocks": [
                {"symbol": "AAA", "error": "cooldown_bars must be >= 0, got -3"},
                {"symbol": "BBB", "error": "No data"},
            ],
        })

        assert resp.status_code == 400, resp.text
        assert resp.json()["detail"].startswith("Backtest failed for all symbols:")

    def test_bare_param_error_is_prefixed(self):
        resp = _post_handler_error({"error": "Unknown strategy: nope_strategy"})

        assert resp.status_code == 400, resp.text
        assert resp.json() == {
            "detail": "Invalid parameters: Unknown strategy: nope_strategy"}

    def test_bare_runtime_error_is_unchanged(self):
        resp = _post_handler_error({"error": "Backtest execution failed"})

        assert resp.status_code == 400, resp.text
        assert resp.json() == {"detail": "Backtest execution failed"}

    def test_validate_params_details_join_is_unchanged(self):
        resp = _post_handler_error({
            "error": "Invalid parameters",
            "details": ["Stop Loss must be less than Take Profit",
                        "Invalid timeframe: True"],
        })

        assert resp.status_code == 400, resp.text
        assert resp.json()["detail"] == (
            "Invalid parameters: Stop Loss must be less than Take Profit; "
            "Invalid timeframe: True")
