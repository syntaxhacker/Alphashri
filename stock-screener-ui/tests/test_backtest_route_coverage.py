"""Route-level coverage for backtest contract gaps G01-G19.

In-process TestClient only (minimal app mounting just the backtest router,
following tests/test_backtest_route_contract2.py / tests/test_walkforward_api.py
route patterns): fakes at the handler/cache/token/DB-helper boundaries, no
network, no real Upstox token, no real DB.

History detail/delete auth cases (G16/G17/G19) encode the FIX-NOW-IN-PR
semantics from the history-auth triage: detail requires auth, handler is
user-scoped, detail cache key is per-user. See the history-auth-fix report
in /tmp/opencode/alphashri-artifacts/ before changing those expectations.
"""

import copy
import os
import sys
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest import mock

REPO_UI = Path(os.environ.get("WFO_REPO_UI", str(Path(__file__).resolve().parents[1])))
if str(REPO_UI) not in sys.path:
    sys.path.insert(0, str(REPO_UI))
os.chdir(REPO_UI)

import pandas as pd
import pytest

pytestmark = pytest.mark.unit

_RUN_BODY = {"strategy": "orb", "symbols": ["SYNTH"], "params": {}, "days": 30}
_WFO_BODY = {
    "symbols": ["SYNTH"], "params": {},
    "train_bars": 100, "test_bars": 50, "step_bars": 50,
}
_MC_BODY = {
    "trade_pnl": [120.0, -45.0, 80.0, -210.0, 35.0],
    "n_sims": 40,
    "method": "bootstrap",
    "seed": 7,
    "initial_equity": 100_000.0,
    "ruin_threshold": 0.5,
}
_TRADE = {
    "entry_price": 100.0, "exit_price": 102.0,
    "entry_time": "2024-01-15T09:15:00", "exit_time": "2024-01-15T09:30:00",
    "quantity": 100, "gross_pnl": 200.0, "trading_costs": 15.0,
    "net_pnl": 185.0, "net_pnl_pct": 1.85, "exit_reason": "TP",
    "date": "2024-01-15",
}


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
    """Bare app with only the backtest router; user_id=None means no auth override."""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from api.auth import get_current_user
    from api.backtest_routes import router

    app = FastAPI()
    app.include_router(router)
    if user_id is not None:
        app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=user_id)
    return TestClient(app, raise_server_exceptions=False)


def _candles_dict():
    idx = [f"2024-01-15T09:{15 + 5 * i:02d}:00" for i in range(5)]
    return {
        "index": idx,
        "open": [100.0, 101.0, 102.0, 103.0, 104.0],
        "high": [101.0, 102.0, 103.0, 104.0, 105.0],
        "low": [99.5, 100.5, 101.5, 102.5, 103.5],
        "close": [100.5, 101.5, 102.5, 103.5, 104.5],
        "volume": [1000, 1100, 1200, 1300, 1400],
    }


def _candles_df(periods=5):
    return pd.DataFrame(
        {
            "open": [100.0 + i for i in range(periods)],
            "high": [101.0 + i for i in range(periods)],
            "low": [99.5 + i for i in range(periods)],
            "close": [100.5 + i for i in range(periods)],
            "volume": [1000 + 100 * i for i in range(periods)],
        },
        index=pd.date_range("2024-01-15 09:15:00", periods=periods, freq="5min"),
    )


def _run_result(**over):
    result = {
        "strategy": "orb",
        "variation_id": None,
        "config": {"params": {"or_minutes": 15}, "symbols": ["SYNTH"], "days": 30},
        "results": [{"symbol": "SYNTH", "trades": 1, "net_pnl": 185.0}],
        "totals": {"trades": 1, "net_pnl": 185.0, "gross_pnl": 200.0,
                   "total_costs": 15.0, "win_rate": 100.0},
        "candles": {"SYNTH": _candles_dict()},
        "chart_data": {"SYNTH": {"trades": [dict(_TRADE)]}},
    }
    result.update(over)
    return result


def _wfo_result(oos_trades=3):
    return {
        "strategy": "orb",
        "requested_strategy": "orb",
        "variation_id": None,
        "config": {},
        "per_symbol": {},
        "oos_trades": [],
        "totals": {"oos_net_pnl": 0.0, "oos_gross_pnl": 0.0,
                   "oos_trades": oos_trades, "windows": 1, "symbols_tested": 1,
                   "symbols_succeeded": 1, "symbols_skipped": 0},
        "skipped_symbols": [],
        "cache_key": "k",
        "run_time": "2026-01-01T00:00:00+05:30",
    }


class _FakeCache:
    """Dict-backed stand-in for cache.redis_client get/set/delete."""

    def __init__(self, initial=None):
        self.store = dict(initial or {})
        self.set_calls = []
        self.delete_calls = []
        self.get_calls = []

    def get(self, key):
        self.get_calls.append(key)
        return self.store.get(key)

    def set(self, key, value, ttl=None):
        self.set_calls.append((key, value, ttl))
        self.store[key] = value

    def delete(self, key):
        self.delete_calls.append(key)
        self.store.pop(key, None)


def _token_patches():
    """Patch both token bindings the /run route uses (module + re-import)."""
    return (
        mock.patch("api.backtest_routes.get_upstox_token", return_value="test-token"),
        mock.patch("api.upstox_token.get_upstox_token", return_value="test-token"),
    )


# ---------------------------------------------------------------------------
# G01/G02/G03 — strategies / costs / progress route happy paths (public ops)
# ---------------------------------------------------------------------------

class TestPublicRouteHappyPaths:
    def test_g01_strategies_route_happy(self):
        resp = _client(user_id=None).get("/api/backtest/strategies")
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["default"] == "orb"
        ids = [s["id"] for s in body["strategies"]]
        assert "orb" in ids

    def test_g02_costs_route_happy(self):
        resp = _client(user_id=None).get("/api/backtest/costs")
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["costs"]
        assert body["updated"]

    def test_g03_progress_route_happy(self):
        import api.backtest_routes as routes

        routes._backtest_handler.progress_state.update(
            {"current": 2, "total": 5, "message": "halfway", "running": True}
        )
        # Merged behavior: /progress requires auth (develop hardened it;
        # pinned by test_auth_low_tail.TestBacktestProgressAuth unauth->401),
        # so the happy path uses the authenticated client (user_id=7),
        # unlike the public G01/G02 routes above.
        resp = _client(user_id=7).get("/api/backtest/progress")
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["current"] == 2
        assert body["total"] == 5
        assert body["message"] == "halfway"
        assert body["running"] is True


# ---------------------------------------------------------------------------
# G04 — /run cache-hit return (incl. from_cache + cached chart_data branch)
# ---------------------------------------------------------------------------

class TestRunCacheHit:
    def _post_cached(self, cached, **query):
        calls = []

        def spy_handler(body, progress_state=None):
            calls.append(body)
            return _run_result(totals={"trades": 99})

        token1, token2 = _token_patches()
        with token1, token2, \
                mock.patch("cache.redis_client.is_cache_available", return_value=True), \
                mock.patch("cache.redis_client.cache_get", return_value=cached), \
                mock.patch("cache.redis_client.cache_set") as mock_set, \
                mock.patch("api.backtest_routes.save_backtest_result", return_value=None), \
                mock.patch("api.backtest_routes.handle_run_backtest", side_effect=spy_handler):
            resp = _client().post("/api/backtest/run", json=_RUN_BODY, params=query)
        return resp, calls, mock_set

    def test_g04_cache_hit_returns_from_cache_handler_not_called(self):
        resp, calls, mock_set = self._post_cached(_run_result())
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["from_cache"] is True
        assert body["totals"]["trades"] == 1
        assert body["results"][0]["symbol"] == "SYNTH"
        assert calls == []
        mock_set.assert_not_called()

    def test_g04_cache_hit_include_chart_data_populates_chart_data(self):
        resp, calls, _ = self._post_cached(_run_result(), include_chart_data="true")
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["from_cache"] is True
        assert body["candles"]["SYNTH"]["close"] == _candles_dict()["close"]
        chart = body["chart_data"]["SYNTH"]
        assert chart["symbol"] == "SYNTH"
        assert chart["total_trades"] == 1
        assert chart["total_candles"] == 5
        assert calls == []

    def test_g04_cache_hit_needs_no_upstox_token(self, monkeypatch):
        monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN", raising=False)
        with mock.patch("cache.redis_client.is_cache_available", return_value=True), \
                mock.patch("cache.redis_client.cache_get", return_value=_run_result()), \
                mock.patch("api.backtest_routes.handle_run_backtest") as spy_handler:
            resp = _client().post("/api/backtest/run", json=_RUN_BODY)
        assert resp.status_code == 200, resp.text
        assert resp.json()["from_cache"] is True
        spy_handler.assert_not_called()


# ---------------------------------------------------------------------------
# G05 — /run include_chart_data=true fresh branch
# ---------------------------------------------------------------------------

class TestRunIncludeChartDataFresh:
    def _post_fresh(self, **query):
        def fake_handler(body, progress_state=None):
            return _run_result()

        token1, token2 = _token_patches()
        with token1, token2, \
                mock.patch("cache.redis_client.is_cache_available", return_value=False), \
                mock.patch("cache.redis_client.cache_get", return_value=None), \
                mock.patch("api.backtest_routes.handle_run_backtest", side_effect=fake_handler):
            return _client().post("/api/backtest/run", json=_RUN_BODY, params=query)

    def test_g05_fresh_include_chart_data_true_populates_chart_data(self):
        resp = self._post_fresh(include_chart_data="true")
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert "from_cache" not in body
        chart = body["chart_data"]["SYNTH"]
        assert chart["total_trades"] == 1
        assert chart["total_candles"] == 5
        assert len(chart["trades"]) == 2  # entry + exit markers
        assert body["candles"]["SYNTH"]["open"] == _candles_dict()["open"]

    def test_g05_fresh_without_flag_omits_chart_data(self):
        resp = self._post_fresh()
        assert resp.status_code == 200, resp.text
        assert "chart_data" not in resp.json()
        assert "candles" not in resp.json()


# ---------------------------------------------------------------------------
# G06 — /run save_to_history=true end-to-end
# ---------------------------------------------------------------------------

class TestRunSaveToHistory:
    def test_g06_route_save_to_history_surfaces_uuid_and_invalidates_list(self):
        captured = {}

        def fake_handler(body, progress_state=None):
            captured["body"] = dict(body)
            return _run_result(saved_uuid="route-uuid-1")

        token1, token2 = _token_patches()
        with token1, token2, \
                mock.patch("cache.redis_client.is_cache_available", return_value=False), \
                mock.patch("cache.redis_client.cache_get", return_value=None), \
                mock.patch("cache.redis_client.cache_delete_pattern") as mock_delete_pattern, \
                mock.patch("api.backtest_routes.handle_run_backtest", side_effect=fake_handler):
            resp = _client().post(
                "/api/backtest/run",
                json={**_RUN_BODY, "save_to_history": True},
            )
        assert resp.status_code == 200, resp.text
        assert resp.json()["saved_uuid"] == "route-uuid-1"
        assert captured["body"]["save_to_history"] is True
        assert captured["body"]["user_id"] == 7
        mock_delete_pattern.assert_called_once_with("backtest:7:history:list")

    def _handler_save(self, body):
        from backtest.api import handle_run_backtest

        fake_instance = mock.MagicMock()
        fake_instance.validate_params.return_value = []
        fake_instance.run.return_value = {
            "results": [{"symbol": "SYNTH", "trades": 1}],
            "totals": {"trades": 1, "net_pnl": 185.0, "gross_pnl": 200.0,
                       "total_costs": 15.0, "win_rate": 100.0},
            "skipped_stocks": [],
            "chart_data": {"SYNTH": {"trades": [dict(_TRADE)]}},
            "candles": {"SYNTH": _candles_dict()},
            "config": {"params": {"or_minutes": 15}, "symbols": ["SYNTH"], "days": 30},
        }
        fake_class = mock.MagicMock(return_value=fake_instance)
        save_calls = []

        def fake_save(user_id, result):
            save_calls.append((user_id, result))
            return "handler-uuid-9"

        with mock.patch("backtest.strategies.get_strategy", return_value=fake_class), \
                mock.patch("backtest.api.save_backtest_result", side_effect=fake_save):
            result = handle_run_backtest(body)
        return result, save_calls

    def test_g06_handler_save_to_history_sets_saved_uuid_via_fake_save(self):
        result, save_calls = self._handler_save({
            "strategy": "orb", "symbols": ["SYNTH"], "params": {}, "days": 30,
            "save_to_history": True, "user_id": 7,
        })

        assert "error" not in result
        assert result["saved_uuid"] == "handler-uuid-9"
        assert len(save_calls) == 1
        assert save_calls[0][0] == 7

    @pytest.mark.parametrize("save_flag", [
        {"save_to_history": False},
        {},
    ], ids=["explicit-false", "absent"])
    def test_g06_handler_without_save_flag_does_not_persist(self, save_flag):
        result, save_calls = self._handler_save({
            "strategy": "orb", "symbols": ["SYNTH"], "params": {}, "days": 30,
            "user_id": 7, **save_flag,
        })

        assert "error" not in result
        assert result.get("saved_uuid") is None
        assert save_calls == []

    def _post_cache_hit(self, cached, **body_over):
        token1, token2 = _token_patches()
        with token1, token2, \
                mock.patch("cache.redis_client.is_cache_available", return_value=True), \
                mock.patch("cache.redis_client.cache_get", return_value=cached), \
                mock.patch("cache.redis_client.cache_delete_pattern") as mock_delete_pattern, \
                mock.patch("api.backtest_routes.save_backtest_result",
                           return_value="cache-uuid-2") as mock_save, \
                mock.patch("api.backtest_routes.handle_run_backtest",
                           side_effect=AssertionError("handler must not run on cache hit")):
            resp = _client().post(
                "/api/backtest/run", json={**_RUN_BODY, **body_over})
        return resp, mock_save, mock_delete_pattern

    def test_g06_cache_hit_without_save_flag_returns_no_uuid_and_writes_no_history(self):
        resp, mock_save, mock_delete_pattern = self._post_cache_hit(
            _run_result(saved_uuid="old-uuid"))

        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["from_cache"] is True
        assert body["saved_uuid"] is None
        mock_save.assert_not_called()
        mock_delete_pattern.assert_not_called()

    def test_g06_cache_hit_with_save_flag_persists_once(self):
        resp, mock_save, mock_delete_pattern = self._post_cache_hit(
            _run_result(saved_uuid="old-uuid"), save_to_history=True)

        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["from_cache"] is True
        assert body["saved_uuid"] == "cache-uuid-2"
        mock_save.assert_called_once()
        assert mock_save.call_args.args[0] == 7
        mock_delete_pattern.assert_called_once_with("backtest:7:history:list")


# ---------------------------------------------------------------------------
# G07 — /run missing symbols -> 422 in-process
# ---------------------------------------------------------------------------

def test_g07_run_missing_symbols_422():
    resp = _client().post("/api/backtest/run", json={"strategy": "orb", "days": 30})
    assert resp.status_code == 422, resp.text
    assert "symbols" in resp.text


# ---------------------------------------------------------------------------
# G08/G09/G10/G11 — /walkforward route branches
# ---------------------------------------------------------------------------

class TestWalkForwardRouteBranches:
    @pytest.mark.parametrize("oos_trades,expect_write", [(3, True), (0, False)])
    def test_g08_cache_write_only_when_oos_trades_positive(self, oos_trades, expect_write):
        def fake_handler(body, progress_state=None):
            return _wfo_result(oos_trades=oos_trades)

        with mock.patch("api.backtest_routes.get_upstox_token", return_value="test-token"), \
                mock.patch("cache.redis_client.is_cache_available", return_value=True), \
                mock.patch("cache.redis_client.cache_get", return_value=None), \
                mock.patch("cache.redis_client.cache_set") as mock_set, \
                mock.patch("api.backtest_routes.handle_run_walkforward", side_effect=fake_handler):
            resp = _client().post("/api/backtest/walkforward", json=_WFO_BODY)

        assert resp.status_code == 200, resp.text
        if expect_write:
            mock_set.assert_called_once()
            assert mock_set.call_args.kwargs["ttl"] == 86400
        else:
            mock_set.assert_not_called()

    def test_g09_handler_value_error_becomes_400(self):
        def fake_handler(body, progress_state=None):
            raise ValueError("unknown strategy in grid: bogus_xyz")

        with mock.patch("api.backtest_routes.get_upstox_token", return_value="test-token"), \
                mock.patch("cache.redis_client.is_cache_available", return_value=False), \
                mock.patch("api.backtest_routes.handle_run_walkforward", side_effect=fake_handler):
            resp = _client().post("/api/backtest/walkforward", json=_WFO_BODY)

        assert resp.status_code == 400, resp.text
        assert "bogus_xyz" in resp.json()["detail"]

    @pytest.mark.parametrize(
        "payload,field",
        [
            ({**_WFO_BODY, "days": 366}, "days"),
            ({**_WFO_BODY, "days": 0}, "days"),
            ({**_WFO_BODY, "train_bars": 0}, "train_bars"),
            ({k: v for k, v in _WFO_BODY.items() if k != "symbols"}, "symbols"),
        ],
        ids=["days-above-range", "days-below-range", "train_bars-zero", "missing-symbols"],
    )
    def test_g10_walkforward_pydantic_422(self, payload, field):
        resp = _client().post("/api/backtest/walkforward", json=payload)
        assert resp.status_code == 422, resp.text
        assert field in resp.text

    def test_g11_walkforward_missing_token_503(self, monkeypatch):
        monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN", raising=False)
        handler_calls = []

        def spy_handler(body, progress_state=None):
            handler_calls.append(body)
            return _wfo_result()

        with mock.patch("api.backtest_routes.handle_run_walkforward", side_effect=spy_handler):
            resp = _client().post("/api/backtest/walkforward", json=_WFO_BODY)

        assert resp.status_code == 503, resp.text
        detail = resp.json()["detail"]
        assert detail["code"] == "upstox_credential_missing"
        assert detail["message"]
        assert "UPSTOX_ANALYTICS_TOKEN" not in resp.text
        assert handler_calls == []


# ---------------------------------------------------------------------------
# Monte Carlo route — pure analytics; engine validation stays authoritative
# ---------------------------------------------------------------------------

class TestMonteCarloRoute:
    def test_happy_path_matches_engine_output(self):
        from backtest.monte_carlo import simulate_monte_carlo

        resp = _client().post("/api/backtest/montecarlo", json=_MC_BODY)

        assert resp.status_code == 200, resp.text
        expected = simulate_monte_carlo(
            _MC_BODY["trade_pnl"],
            n_sims=_MC_BODY["n_sims"],
            method=_MC_BODY["method"],
            seed=_MC_BODY["seed"],
            initial_equity=_MC_BODY["initial_equity"],
            ruin_threshold=_MC_BODY["ruin_threshold"],
        )
        assert resp.json() == expected

    def test_trade_pnl_reaches_engine_as_plain_list(self):
        seen = {}

        def spy(trade_pnl, **kwargs):
            seen["trade_pnl"] = trade_pnl
            seen["kwargs"] = kwargs
            return {"ok": True}

        with mock.patch("api.backtest_routes.simulate_monte_carlo", side_effect=spy):
            resp = _client().post("/api/backtest/montecarlo", json=_MC_BODY)

        assert resp.status_code == 200, resp.text
        assert isinstance(seen["trade_pnl"], list)
        assert seen["trade_pnl"] == _MC_BODY["trade_pnl"]
        assert seen["kwargs"]["n_sims"] == _MC_BODY["n_sims"]
        assert seen["kwargs"]["horizon"] is None

    def test_engine_value_error_becomes_readable_400(self):
        resp = _client().post(
            "/api/backtest/montecarlo",
            json={
                **_MC_BODY,
                "method": "permutation",
                "horizon": len(_MC_BODY["trade_pnl"]) + 1,
            },
        )

        assert resp.status_code == 400, resp.text
        assert "permutation horizon" in resp.json()["detail"]

    @pytest.mark.parametrize(
        "bad", [[True, 1.0], ["10"]], ids=["boolean", "string"])
    def test_invalid_trade_values_reach_engine_validation(self, bad):
        # The route must not coerce these into floats before the engine runs.
        resp = _client().post(
            "/api/backtest/montecarlo", json={**_MC_BODY, "trade_pnl": bad})

        assert resp.status_code == 400, resp.text
        assert "trade_pnl" in resp.json()["detail"]

    def test_route_bounds_trade_list_sims_and_horizon(self):
        import api.backtest_routes as routes

        cases = [
            ({"trade_pnl": []}, "trade_pnl"),
            ({"trade_pnl": [0.0] * (routes.MAX_MONTE_CARLO_TRADES + 1)}, "trade_pnl"),
            ({"n_sims": routes.MAX_MONTE_CARLO_SIMS + 1}, "n_sims"),
            ({"horizon": routes.MAX_MONTE_CARLO_HORIZON + 1}, "horizon"),
        ]
        for over, field in cases:
            resp = _client().post("/api/backtest/montecarlo", json={**_MC_BODY, **over})
            assert resp.status_code == 422, (field, resp.text)
            assert field in resp.text


# ---------------------------------------------------------------------------
# G12/G13 — /chart/{symbol} FastAPI route (incl. tf Upstox-fetch branch, mocked)
# ---------------------------------------------------------------------------

def _seed_chart_cache(user_id=7, candles=None, chart_data=None, config=None, strategy=None):
    import api.backtest_routes as routes

    routes._backtest_handler.backtest_cache[user_id] = {
        "candles": candles if candles is not None else {"SYNTH": _candles_df()},
        "chart_data": chart_data if chart_data is not None else {"SYNTH": {"trades": [dict(_TRADE)]}},
        "config": config if config is not None else {"params": {"or_minutes": 15}, "strategy": "orb"},
        "results": [],
        "strategy": strategy or "",
    }


class TestChartRoute:
    def test_g12_chart_route_happy(self):
        _seed_chart_cache()
        resp = _client().get("/api/backtest/chart/SYNTH")
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["symbol"] == "SYNTH"
        assert body["total_candles"] == 5
        assert body["total_trades"] == 1

    def test_g12_chart_route_404_without_candles(self):
        _seed_chart_cache(candles={}, chart_data={})
        resp = _client().get("/api/backtest/chart/SYNTH")
        assert resp.status_code == 404, resp.text
        assert "No chart data for SYNTH" in resp.json()["detail"]

    def test_g12_chart_route_404_without_trade_data(self):
        _seed_chart_cache(chart_data={})
        resp = _client().get("/api/backtest/chart/SYNTH")
        assert resp.status_code == 404, resp.text
        assert "No trade data for SYNTH" in resp.json()["detail"]

    def test_g12_chart_route_500_on_malformed_trade(self):
        _seed_chart_cache(chart_data={"SYNTH": {"trades": [{}]}})
        resp = _client().get("/api/backtest/chart/SYNTH")
        assert resp.status_code == 500, resp.text
        detail = resp.json()["detail"]
        # Stable code + readable guidance; the internal exception text never
        # reaches the client.
        assert detail["code"] == "chart_data_build_failed"
        assert detail["detail"] == (
            "Chart data for SYNTH could not be built. "
            "Retry once; if it persists, choose another timeframe or symbol."
        )
        assert not detail["detail"].startswith(("{", "["))

    def test_g12_chart_route_reads_strategy_from_cache_root(self, monkeypatch):
        import backtest.chart_data as chart_data_mod

        seen = {}
        real = chart_data_mod.build_chart_data_for_symbol

        def capture(*args, **kwargs):
            seen.update(kwargs)
            return real(*args, **kwargs)

        monkeypatch.setattr(
            chart_data_mod, "build_chart_data_for_symbol", capture)
        # The config's strategy is stale/irrelevant; the cache root is
        # authoritative (same source /run uses).
        _seed_chart_cache(
            config={"params": {"or_minutes": 15}, "strategy": "orb"},
            strategy="52w_chaser",
        )

        resp = _client().get("/api/backtest/chart/SYNTH")

        assert resp.status_code == 200, resp.text
        assert seen["include_52w_line"] is True


class TestChartTfRoute:
    def _install_fake_upstox(self, monkeypatch, fetch_result):
        calls = {"historical": [], "intraday": []}

        class _FakeAuth:
            access_token = None

        class _FakeUpstoxAPI:
            def __init__(self, **kwargs):
                self.auth_handler = _FakeAuth()

            def fetch_historical_data_v3(self, symbol=None, **kwargs):
                calls["historical"].append((symbol, kwargs))
                return fetch_result

            def fetch_intraday_data_v3(self, symbol=None, **kwargs):
                calls["intraday"].append((symbol, kwargs))
                return fetch_result

        stub = ModuleType("upstox_trader.config_and_utils.upstox_api")
        stub.UpstoxAPI = _FakeUpstoxAPI
        monkeypatch.setitem(
            sys.modules, "upstox_trader.config_and_utils.upstox_api", stub)
        monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", "test-token")
        return calls

    def test_g13_tf_fetch_historical_populates_candles(self, monkeypatch):
        fetched = pd.DataFrame(
            {"open": [200.0, 201.0, 202.0], "high": [202.0, 203.0, 204.0],
             "low": [199.0, 200.0, 201.0], "close": [201.0, 202.0, 203.0],
             "volume": [5000, 5100, 5200]},
            index=pd.date_range("2024-01-15 04:00:00", periods=3, freq="5min", tz="UTC"),
        )
        calls = self._install_fake_upstox(monkeypatch, fetched)
        _seed_chart_cache()

        resp = _client().get("/api/backtest/chart/SYNTH", params={"tf": "60"})

        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["total_candles"] == 3
        assert body["timeframe"] == 60
        assert calls["intraday"] == []
        assert len(calls["historical"]) == 1
        symbol, kwargs = calls["historical"][0]
        assert symbol == "SYNTH"
        assert kwargs["unit"] == "hours"
        assert kwargs["interval"] == 1
        assert kwargs["from_date"] == "2024-01-13"
        assert kwargs["to_date"] == "2024-01-17"

    def test_g13_tf_fetch_is_clipped_to_backtest_window(self, monkeypatch):
        index = pd.date_range(
            "2024-01-13", "2024-01-17", freq="15min", tz="UTC")
        values = [200.0 + i for i in range(len(index))]
        padded = pd.DataFrame(
            {"open": values,
             "high": [v + 2.0 for v in values],
             "low": [v - 1.0 for v in values],
             "close": [v + 1.0 for v in values],
             "volume": [5000] * len(index)},
            index=index,
        )
        self._install_fake_upstox(monkeypatch, padded)
        _seed_chart_cache(config={"params": {"or_minutes": 45}})

        resp = _client().get("/api/backtest/chart/SYNTH", params={"tf": "15"})

        assert resp.status_code == 200, resp.text
        body = resp.json()
        # The ±2-day provider padding is dropped: only the backtest's
        # session survives in candles, zones and the reported date range.
        assert {c["date"] for c in body["candles"]} == {"2024-01-15"}
        assert body["date_range"] == {"start": "2024-01-15", "end": "2024-01-15"}
        assert {z["date"] for z in body["orb_zones"]} == {"2024-01-15"}

    def test_g13_chart_tf_cache_is_keyed_by_trades(self):
        import api.backtest_routes as routes

        symbol = "TTLKEY"
        candles = {
            "index": ["2024-01-15T09:15:00", "2024-01-15T09:20:00"],
            "open": [100.0, 101.0], "high": [101.0, 102.0],
            "low": [99.0, 100.0], "close": [100.5, 101.5],
            "volume": [10, 20],
        }
        _seed_chart_cache(
            candles={symbol: candles},
            chart_data={symbol: {"trades": [dict(_TRADE)]}},
        )

        first = _client().get(
            f"/api/backtest/chart/{symbol}", params={"tf": "1440"}).json()

        # Rerun with different trades inside the 60s TTL: the old markers
        # must not be replayed from _chart_tf_cache.
        routes._backtest_handler.backtest_cache[7]["chart_data"][symbol]["trades"] = [
            dict(_TRADE, net_pnl=999.0)
        ]
        second = _client().get(
            f"/api/backtest/chart/{symbol}", params={"tf": "1440"}).json()

        assert first["trades"][0]["trade"]["net_pnl"] == 185.0
        assert second["trades"][0]["trade"]["net_pnl"] == 999.0

    def test_g13_tf_empty_fetch_does_not_silently_serve_native_candles(self, monkeypatch):
        empty = pd.DataFrame(columns=["open", "high", "low", "close", "volume"])
        self._install_fake_upstox(monkeypatch, empty)
        import api.backtest_routes as routes

        monkeypatch.setattr(routes, "_fallback_tf_candles", lambda *a, **k: None)
        _seed_chart_cache()

        resp = _client().get("/api/backtest/chart/SYNTH", params={"tf": "15"})

        assert resp.status_code == 503, resp.text
        assert "15m" in resp.json()["detail"]

    def test_g13_tf_fetch_failure_falls_back_to_provider(self, monkeypatch):
        class _BrokenUpstoxAPI:
            def __init__(self, **kwargs):
                raise ValueError("corrupt instruments cache")

        stub = ModuleType("upstox_trader.config_and_utils.upstox_api")
        stub.UpstoxAPI = _BrokenUpstoxAPI
        monkeypatch.setitem(
            sys.modules, "upstox_trader.config_and_utils.upstox_api", stub)
        monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", "test-token")
        fallback = pd.DataFrame(
            {"open": [200.0, 201.0], "high": [202.0, 203.0],
             "low": [199.0, 200.0], "close": [201.0, 202.0],
             "volume": [5000, 5100]},
            index=pd.date_range("2024-01-15 09:15:00", periods=2, freq="15min"),
        )
        import api.backtest_routes as routes

        seen = {}
        def _fake_fallback(symbol, tf_id, tf_minutes=None):
            seen.update(symbol=symbol, tf_id=tf_id, tf_minutes=tf_minutes)
            return fallback

        monkeypatch.setattr(routes, "_fallback_tf_candles", _fake_fallback)
        _seed_chart_cache()

        resp = _client().get("/api/backtest/chart/SYNTH", params={"tf": "15"})

        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["total_candles"] == 2
        assert body["timeframe"] == 15
        assert seen == {"symbol": "SYNTH", "tf_id": "15m", "tf_minutes": 15}

    def test_g13_invalid_tf_is_422(self, monkeypatch):
        self._install_fake_upstox(monkeypatch, _candles_df())
        _seed_chart_cache()

        resp = _client().get("/api/backtest/chart/SYNTH", params={"tf": "banana"})

        assert resp.status_code == 422, resp.text
        assert "Invalid timeframe" in resp.json()["detail"]

    def test_g13_unsupported_numeric_tf_is_422(self, monkeypatch):
        self._install_fake_upstox(monkeypatch, _candles_df())
        _seed_chart_cache()

        resp = _client().get("/api/backtest/chart/SYNTH", params={"tf": "999"})

        assert resp.status_code == 422, resp.text
        assert "Unsupported timeframe" in resp.json()["detail"]


# ---------------------------------------------------------------------------
# G14 — /results route happy path + per-user isolation
# ---------------------------------------------------------------------------

class TestResultsRoute:
    def _seed_two_users(self):
        import api.backtest_routes as routes

        routes._backtest_handler.backtest_cache.update({
            7: {"results": [{"symbol": "AAA", "trades": 7}],
                "config": {"strategy": "orb", "symbols": ["AAA"]}},
            8: {"results": [{"symbol": "BBB", "trades": 8}],
                "config": {"strategy": "ema_cross", "symbols": ["BBB"]}},
        })

    def test_g14_results_route_per_user_isolation(self):
        self._seed_two_users()

        resp7 = _client(user_id=7).get("/api/backtest/results")
        assert resp7.status_code == 200, resp7.text
        assert resp7.json()["results"] == [{"symbol": "AAA", "trades": 7}]
        assert resp7.json()["config"]["symbols"] == ["AAA"]

        resp8 = _client(user_id=8).get("/api/backtest/results")
        assert resp8.status_code == 200, resp8.text
        assert resp8.json()["results"] == [{"symbol": "BBB", "trades": 8}]
        assert resp8.json()["config"]["symbols"] == ["BBB"]

    def test_g14_results_route_empty_for_unknown_user(self):
        self._seed_two_users()
        resp = _client(user_id=99).get("/api/backtest/results")
        assert resp.status_code == 200, resp.text
        assert resp.json() == {"results": [], "config": {}}


# ---------------------------------------------------------------------------
# G15/G16/G17 — history list/detail/delete backend (auth-fix semantics)
# ---------------------------------------------------------------------------

class TestHistoryListRoute:
    def test_g15_list_cache_miss_calls_handler_and_caches(self):
        fake = _FakeCache()
        calls = []

        def fake_list(user_id):
            calls.append(user_id)
            return [{"uuid": "u-1", "strategy": "orb"}]

        with mock.patch("cache.redis_client.cache_get", side_effect=fake.get), \
                mock.patch("cache.redis_client.cache_set", side_effect=fake.set), \
                mock.patch("api.backtest_routes.list_backtest_history", side_effect=fake_list):
            resp = _client(user_id=7).get("/api/backtest/history")

        assert resp.status_code == 200, resp.text
        assert resp.json() == {"history": [{"uuid": "u-1", "strategy": "orb"}]}
        assert calls == [7]
        assert len(fake.set_calls) == 1
        key, _value, ttl = fake.set_calls[0]
        assert key == "backtest:7:history:list"
        assert ttl == 30

    def test_g15_list_cache_hit_skips_handler(self):
        cached = {"history": [{"uuid": "cached-1"}]}
        fake = _FakeCache({"backtest:7:history:list": cached})

        def exploding_list(user_id):  # pragma: no cover - must not run
            raise AssertionError("handler must not run on a list cache hit")

        with mock.patch("cache.redis_client.cache_get", side_effect=fake.get), \
                mock.patch("cache.redis_client.cache_set", side_effect=fake.set), \
                mock.patch("api.backtest_routes.list_backtest_history", side_effect=exploding_list):
            resp = _client(user_id=7).get("/api/backtest/history")

        assert resp.status_code == 200, resp.text
        assert resp.json() == cached
        assert fake.set_calls == []


class TestHistoryDetailRoute:
    _DETAIL = {"id": "uuid-1", "user_id": 7, "strategy": "orb", "results": []}

    def test_g16_detail_cache_miss_owner_caches_per_user_key(self):
        fake = _FakeCache()
        calls = []

        def fake_details(uuid, user_id):
            calls.append((uuid, user_id))
            return dict(self._DETAIL) if user_id == 7 else None

        with mock.patch("cache.redis_client.cache_get", side_effect=fake.get), \
                mock.patch("cache.redis_client.cache_set", side_effect=fake.set), \
                mock.patch("api.backtest_routes.get_backtest_history_details", side_effect=fake_details):
            resp = _client(user_id=7).get("/api/backtest/history/uuid-1")

        assert resp.status_code == 200, resp.text
        assert resp.json()["id"] == "uuid-1"
        assert calls == [("uuid-1", 7)]
        assert len(fake.set_calls) == 1
        key, _value, ttl = fake.set_calls[0]
        assert key == "backtest:7:history:detail:uuid-1"
        assert ttl == 300

    def test_g16_detail_cache_hit_skips_handler(self):
        fake = _FakeCache({"backtest:7:history:detail:uuid-1": dict(self._DETAIL)})

        def exploding_details(uuid, user_id):  # pragma: no cover - must not run
            raise AssertionError("handler must not run on a detail cache hit")

        with mock.patch("cache.redis_client.cache_get", side_effect=fake.get), \
                mock.patch("cache.redis_client.cache_set", side_effect=fake.set), \
                mock.patch("api.backtest_routes.get_backtest_history_details", side_effect=exploding_details):
            resp = _client(user_id=7).get("/api/backtest/history/uuid-1")

        assert resp.status_code == 200, resp.text
        assert resp.json()["id"] == "uuid-1"
        assert fake.get_calls == ["backtest:7:history:detail:uuid-1"]
        assert fake.set_calls == []

    def test_g16_detail_non_owner_cold_cache_404(self):
        fake = _FakeCache()

        def fake_details(uuid, user_id):
            return dict(self._DETAIL) if user_id == 7 else None

        with mock.patch("cache.redis_client.cache_get", side_effect=fake.get), \
                mock.patch("cache.redis_client.cache_set", side_effect=fake.set), \
                mock.patch("api.backtest_routes.get_backtest_history_details", side_effect=fake_details):
            resp = _client(user_id=8).get("/api/backtest/history/uuid-1")

        assert resp.status_code == 404, resp.text
        assert resp.json()["detail"] == "Backtest not found"
        assert fake.set_calls == []

    def test_g16_detail_non_owner_warm_owner_key_never_served(self):
        # Owner's payload sits under the owner's per-user key; the non-owner's
        # own-namespace key misses, the scoped handler returns None -> 404.
        fake = _FakeCache({"backtest:7:history:detail:uuid-1": dict(self._DETAIL)})

        def fake_details(uuid, user_id):
            return dict(self._DETAIL) if user_id == 7 else None

        with mock.patch("cache.redis_client.cache_get", side_effect=fake.get), \
                mock.patch("cache.redis_client.cache_set", side_effect=fake.set), \
                mock.patch("api.backtest_routes.get_backtest_history_details", side_effect=fake_details):
            resp = _client(user_id=8).get("/api/backtest/history/uuid-1")

        assert resp.status_code == 404, resp.text
        assert fake.get_calls == ["backtest:8:history:detail:uuid-1"]

    def test_g16_detail_unknown_uuid_404(self):
        fake = _FakeCache()
        with mock.patch("cache.redis_client.cache_get", side_effect=fake.get), \
                mock.patch("cache.redis_client.cache_set", side_effect=fake.set), \
                mock.patch("api.backtest_routes.get_backtest_history_details", return_value=None):
            resp = _client(user_id=7).get("/api/backtest/history/nope")

        assert resp.status_code == 404, resp.text
        assert resp.json()["detail"] == "Backtest not found"


class TestHistoryDeleteRoute:
    def test_g17_delete_owner_success_invalidates_caches(self):
        fake = _FakeCache()
        calls = []

        def fake_delete(uuid, user_id):
            calls.append((uuid, user_id))
            return user_id == 7

        with mock.patch("cache.redis_client.cache_delete", side_effect=fake.delete), \
                mock.patch("api.backtest_routes.delete_backtest_history", side_effect=fake_delete):
            resp = _client(user_id=7).delete("/api/backtest/history/uuid-1")

        assert resp.status_code == 200, resp.text
        assert resp.json() == {"status": "success"}
        assert calls == [("uuid-1", 7)]
        assert set(fake.delete_calls) == {
            "backtest:7:history:detail:uuid-1",
            "backtest:detail:uuid-1",
            "backtest:7:history:list",
        }

    def test_g17_delete_non_owner_404_no_invalidation(self):
        fake = _FakeCache()

        def fake_delete(uuid, user_id):
            return user_id == 7

        with mock.patch("cache.redis_client.cache_delete", side_effect=fake.delete), \
                mock.patch("api.backtest_routes.delete_backtest_history", side_effect=fake_delete):
            resp = _client(user_id=8).delete("/api/backtest/history/uuid-1")

        assert resp.status_code == 404, resp.text
        assert fake.delete_calls == []


# ---------------------------------------------------------------------------
# G18 — unauthenticated 401 across the six bearer-protected ops (no override)
# G19 — history detail auth anomaly: post-fix, unauthenticated -> 401 even
#       with a warm legacy shared-cache entry (Depends runs before the body).
# ---------------------------------------------------------------------------

_UNAUTH_OPS = [
    pytest.param(
        lambda c: c.post("/api/backtest/run", json=_RUN_BODY),
        id="run"),
    pytest.param(
        lambda c: c.post("/api/backtest/walkforward", json=_WFO_BODY),
        id="walkforward"),
    pytest.param(
        lambda c: c.post("/api/backtest/montecarlo", json=_MC_BODY),
        id="montecarlo"),
    pytest.param(
        lambda c: c.get("/api/backtest/chart/SYNTH"),
        id="chart"),
    pytest.param(
        lambda c: c.get("/api/backtest/results"),
        id="results"),
    pytest.param(
        lambda c: c.get("/api/backtest/history"),
        id="history-list"),
    pytest.param(
        lambda c: c.delete("/api/backtest/history/uuid-1"),
        id="history-delete"),
]


@pytest.mark.parametrize("make_request", _UNAUTH_OPS)
def test_g18_unauthenticated_401(make_request):
    resp = make_request(_client(user_id=None))
    assert resp.status_code == 401, resp.text


def test_g19_detail_unauthenticated_401_even_with_warm_legacy_cache():
    fake = _FakeCache({"backtest:detail:uuid-1": {"id": "uuid-1"}})
    with mock.patch("cache.redis_client.cache_get", side_effect=fake.get), \
            mock.patch("cache.redis_client.cache_set", side_effect=fake.set):
        resp = _client(user_id=None).get("/api/backtest/history/uuid-1")

    assert resp.status_code == 401, resp.text
    # Auth dependency resolves before the endpoint body touches the cache.
    assert fake.get_calls == []
