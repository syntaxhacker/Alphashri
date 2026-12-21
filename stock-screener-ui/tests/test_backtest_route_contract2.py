"""Route/handler seam contract tests (I1/I3/I4/I5 from backend-diff-review).

Run (from the ui root, repo venv, candle engine):
    CI_MODE=1 BACKTEST_ENGINE=candle \
        .venv/bin/python -m pytest tests/test_backtest_route_contract2.py -q -p no:xdist

Route tests follow the TestWalkForwardRouteContract pattern in
tests/test_walkforward_api.py: a minimal FastAPI appmounting only the
backtest router, `get_current_user` overridden, token + cache patched,
handler spied — in-process TestClient only, no server/network.
"""

import os
import sys
from datetime import date, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

REPO_UI = Path(os.environ.get("WFO_REPO_UI", str(Path(__file__).resolve().parents[1])))
if str(REPO_UI) not in sys.path:
    sys.path.insert(0, str(REPO_UI))
os.chdir(REPO_UI)

import pytest

import backtest.walkforward_api as wfo
from backtest.api import handle_run_backtest

pytestmark = pytest.mark.unit

EMA_BASE = {"ema_fast_period": 9, "ema_slow_period": 21, "stop_loss_pct": 0.5,
            "take_profit_pct": 1.5, "trade_size": 100, "enable_shorts": False,
            "cooldown_bars": 3}


def _route_client():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from api.auth import get_current_user
    from api.backtest_routes import router

    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=7)
    return TestClient(app, raise_server_exceptions=False)


def _wfo_payload(**over):
    body = {"symbols": ["SYNTH"], "params": dict(EMA_BASE),
            "train_bars": 100, "test_bars": 50, "step_bars": 50}
    body.update(over)
    return body


_CACHED_WFO = {
    "strategy": "ema_cross",
    "requested_strategy": "ema_cross",
    "variation_id": None,
    "config": {},
    "per_symbol": {},
    "oos_trades": [],
    "totals": {"oos_net_pnl": 0.0, "oos_gross_pnl": 0.0, "oos_trades": 3,
               "windows": 1, "symbols_tested": 1, "symbols_succeeded": 1,
               "symbols_skipped": 0},
    "skipped_symbols": [],
    "cache_key": "k",
    "run_time": "2026-01-01T00:00:00+05:30",
}


class TestWalkForwardCacheHitBypass:
    """I1: the cache key excludes save/log flags, so a hit must not leak a
    200 past the route-level mirror of the handler's deliberate rejection."""

    @pytest.mark.parametrize("flag", ["save_to_history", "log_to_journal"])
    def test_cache_hit_with_flag_true_is_400_not_200(self, flag):
        handler_calls = []

        def spy_handler(body, progress_state=None):
            handler_calls.append(body)
            return dict(_CACHED_WFO)

        with mock.patch("api.backtest_routes.get_upstox_token",
                        return_value="test-token"), \
                mock.patch("cache.redis_client.is_cache_available",
                           return_value=True), \
                mock.patch("cache.redis_client.cache_get",
                           return_value=dict(_CACHED_WFO)) as mock_get, \
                mock.patch("api.backtest_routes.handle_run_walkforward",
                           side_effect=spy_handler):
            resp = _route_client().post(
                "/api/backtest/walkforward",
                json=_wfo_payload(strategy_id="ema_cross", **{flag: True}))

        assert resp.status_code == 400, resp.text
        assert resp.json()["detail"] == (
            f"{flag}=true is not supported for walk-forward v1 "
            "(re-selected hypothetical trades are not saved/journaled)"
        )
        assert handler_calls == []
        # Pre-cache rejection: the seeded hit is never even read.
        mock_get.assert_not_called()

    def test_cache_hit_without_flags_still_serves_200(self):
        def spy_handler(body, progress_state=None):  # pragma: no cover
            raise AssertionError("handler must not run on a cache hit")

        with mock.patch("api.backtest_routes.get_upstox_token",
                        return_value="test-token"), \
                mock.patch("cache.redis_client.is_cache_available",
                           return_value=True), \
                mock.patch("cache.redis_client.cache_get",
                           return_value=dict(_CACHED_WFO)), \
                mock.patch("api.backtest_routes.handle_run_walkforward",
                           side_effect=spy_handler):
            resp = _route_client().post(
                "/api/backtest/walkforward",
                json=_wfo_payload(strategy_id="ema_cross"))

        assert resp.status_code == 200, resp.text
        assert resp.json().get("from_cache") is True


class TestRunLogToJournalPassthrough:
    """I5: BacktestRunRequest carries log_to_journal through to the handler."""

    def test_log_to_journal_reaches_handler_via_http_run(self):
        captured = {}

        def fake_handler(body, progress_state=None):
            captured["body"] = dict(body)
            return {"strategy": "orb", "results": [],
                    "totals": {"trades": 0, "net_pnl": 0, "gross_pnl": 0,
                               "total_costs": 0, "win_rate": 0},
                    "chart_data": {}, "candles": {}, "config": {}}

        with mock.patch("api.backtest_routes.get_upstox_token",
                        return_value="test-token"), \
                mock.patch("api.upstox_token.get_upstox_token",
                           return_value="test-token"), \
                mock.patch("cache.redis_client.is_cache_available",
                           return_value=False), \
                mock.patch("cache.redis_client.cache_get", return_value=None), \
                mock.patch("api.backtest_routes.handle_run_backtest",
                           side_effect=fake_handler):
            resp = _route_client().post(
                "/api/backtest/run",
                json={"strategy": "orb", "symbols": ["SYNTH"], "params": {},
                      "days": 30, "log_to_journal": True})

        assert resp.status_code == 200, resp.text
        assert captured["body"]["log_to_journal"] is True

    def test_log_to_journal_defaults_false_on_route_model(self):
        from api.backtest_routes import BacktestRunRequest

        req = BacktestRunRequest(symbols=["SYNTH"])
        assert req.log_to_journal is False
        assert req.model_dump()["log_to_journal"] is False


class TestPerFamilySpanCap:
    """I3: explicit start/end spans are capped per family in _parse_body."""

    @staticmethod
    def _span_body(strategy_id, span_days, **over):
        start = date(2020, 1, 1)
        body = {"strategy_id": strategy_id, "symbols": ["SYNTH"], "days": 90,
                "params": {}, "param_grid": [{}],
                "start": start.isoformat(),
                "end": (start + timedelta(days=span_days)).isoformat(),
                "train_days": 10, "test_days": 5, "step_days": 5}
        body.update(over)
        return body

    def test_intraday_401d_span_rejected(self):
        with pytest.raises(ValueError, match="exceeds maximum span of 400 days"):
            wfo._parse_body(self._span_body("ema_cross", 401,
                                            params=dict(EMA_BASE)))

    def test_intraday_400d_span_passes(self):
        parsed = wfo._parse_body(self._span_body("ema_cross", 400,
                                                 params=dict(EMA_BASE)))
        assert parsed["daily"] is False

    @pytest.mark.parametrize("params", [{}, {"timeframe": 1440}, {"timeframe": "1D"}])
    def test_daily_1000d_span_passes_span_check(self, params):
        parsed = wfo._parse_body(self._span_body("52w_chaser", 1000, params=params))
        assert parsed["daily"] is True
        assert (parsed["end"] - parsed["start"]).days == 1000

    def test_daily_span_above_daily_cap_rejected(self):
        with pytest.raises(
                ValueError,
                match=f"exceeds maximum span of {wfo.MAX_SPAN_DAYS_DAILY} days"):
            wfo._parse_body(self._span_body("52w_chaser",
                                            wfo.MAX_SPAN_DAYS_DAILY + 1))

    def test_caps_exported(self):
        assert wfo.MAX_SPAN_DAYS == 400
        assert wfo.MAX_SPAN_DAYS_DAILY == 4000


class TestRunBoolTimeframe:
    """I4: timeframe=true for ema_cross must error, not silently run at 1m."""

    def test_ema_cross_bool_timeframe_invalid_parameters_no_run(self):
        fake_instance = mock.MagicMock()
        fake_instance.validate_params.return_value = []
        fake_instance.run.return_value = {"results": [{"symbol": "SYNTH"}]}
        fake_class = mock.MagicMock(return_value=fake_instance)

        with mock.patch("backtest.strategies.get_strategy",
                        return_value=fake_class):
            result = handle_run_backtest({
                "strategy": "ema_cross",
                "symbols": ["SYNTH"],
                "params": {"timeframe": True},
                "days": 90,
            })

        assert result == {"error": "Invalid parameters",
                          "details": ["Invalid timeframe: True"]}
        fake_instance.run.assert_not_called()
        fake_instance.validate_params.assert_not_called()


class TestRunInvalidParamsDetailJoin:
    """E2: /run invalid-params conversion joins `details` cleanly ('; ')
    instead of rendering the Python list repr into the 400 wire string,
    while absent/single-string details keep their previous rendering."""

    def _post_run_with_handler_result(self, handler_result):
        def fake_handler(body, progress_state=None):
            return dict(handler_result)

        with mock.patch("api.backtest_routes.get_upstox_token",
                        return_value="test-token"), \
                mock.patch("api.upstox_token.get_upstox_token",
                           return_value="test-token"), \
                mock.patch("cache.redis_client.is_cache_available",
                           return_value=False), \
                mock.patch("cache.redis_client.cache_get", return_value=None), \
                mock.patch("api.backtest_routes.handle_run_backtest",
                           side_effect=fake_handler):
            return _route_client().post(
                "/api/backtest/run",
                json={"strategy": "orb", "symbols": ["SYNTH"], "params": {},
                      "days": 30})

    def test_details_list_joined_without_list_repr(self):
        resp = self._post_run_with_handler_result({
            "error": "Invalid parameters",
            "details": ["Stop Loss must be less than Take Profit",
                        "Invalid timeframe: True"],
        })
        assert resp.status_code == 400, resp.text
        detail = resp.json()["detail"]
        assert detail == ("Invalid parameters: Stop Loss must be less than "
                          "Take Profit; Invalid timeframe: True")
        assert "['" not in detail
        assert "']" not in detail

    def test_single_string_details_pass_through(self):
        resp = self._post_run_with_handler_result({
            "error": "Invalid parameters",
            "details": "Stop Loss must be less than Take Profit",
        })
        assert resp.status_code == 400, resp.text
        assert resp.json()["detail"] == (
            "Invalid parameters: Stop Loss must be less than Take Profit")

    def test_absent_details_keeps_bare_error(self):
        resp = self._post_run_with_handler_result({
            "error": "Too many symbols (max 100)",
        })
        assert resp.status_code == 400, resp.text
        assert resp.json()["detail"] == "Too many symbols (max 100)"


class TestWalkForwardCacheKeyParity:
    """The route lookup key must match the cache_key the handler computes.

    The handler defaults warmup_bars per strategy/timeframe before hashing
    (5m -> 150), so a route key built from the raw body (warmup None) can
    never identify the stored payload.
    """

    @staticmethod
    def _handler_cache_key(body):
        """Mirror handle_run_walkforward's cache_key construction."""
        spec = wfo._parse_body(dict(body))
        return wfo.build_walkforward_cache_key(
            user_id=spec["user_id"],
            strategy_id=spec["canonical_strategy"],
            symbols=spec["symbols"],
            params=spec["base_params"],
            param_grid=spec["merged_grid"],
            days=spec["days"],
            start=spec["start"].isoformat() if spec["start"] else None,
            end=spec["end"].isoformat() if spec["end"] else None,
            train_bars=spec["windows_spec"].get("train_bars"),
            test_bars=spec["windows_spec"].get("test_bars"),
            step_bars=spec["windows_spec"].get("step_bars"),
            train_days=spec["windows_spec"].get("train_days"),
            test_days=spec["windows_spec"].get("test_days"),
            step_days=spec["windows_spec"].get("step_days"),
            warmup_bars=spec["warmup_bars"],
            warmup_days=spec["warmup_days"],
            include_costs=spec["include_costs"],
            score=spec["score"],
            variation_id=spec["variation_id"],
        )

    def test_omitted_warmup_cache_hit_uses_handler_key(self):
        payload = _wfo_payload(strategy_id="ema_cross")  # 5m -> default 150
        stored_key = self._handler_cache_key({**payload, "user_id": 7})
        cached = {**_CACHED_WFO, "cache_key": stored_key}
        seen = []

        def fake_get(key):
            seen.append(key)
            return cached if key == stored_key else None

        def no_run(body, progress_state=None):  # pragma: no cover
            raise AssertionError("handler ran: route key missed the stored payload")

        with mock.patch("api.backtest_routes.get_upstox_token",
                        return_value="test-token"), \
                mock.patch("cache.redis_client.is_cache_available",
                           return_value=True), \
                mock.patch("cache.redis_client.cache_get", side_effect=fake_get), \
                mock.patch("api.backtest_routes.handle_run_walkforward",
                           side_effect=no_run):
            resp = _route_client().post("/api/backtest/walkforward", json=payload)

        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["from_cache"] is True
        assert body["cache_key"] == stored_key
        assert seen == [stored_key]
