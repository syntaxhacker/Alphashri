"""Backend error-handling contract: missing Upstox credential, upstream
failures and bad input must produce structured JSON errors with a stable
``code`` (never a bare 500 / leaked upstream text), and documented fail-soft
surfaces (sector groups) must log instead of silently swallowing.

Model: ``GET /api/options/underlying/{symbol}`` in api/options_underlying.py.
"""

from types import SimpleNamespace

import httpx
import pandas as pd
import pytest
import requests
from fastapi import HTTPException
from fastapi.testclient import TestClient

import api.options as options_module
import api.sector as sector_module
import api.sector_history as sector_history_module
import api.news_charts as news_charts_module
import db.models as db_models
import importlib

pytestmark = pytest.mark.unit

market_router = importlib.import_module("api.market_screen.router")
from api.reports_api import options_report

SECRET = "upstream-secret-do-not-leak"


def _code(resp):
    detail = resp.json().get("detail")
    assert isinstance(detail, dict), f"expected structured detail dict, got {detail!r}"
    return detail["code"]


# ---------------------------------------------------------------------------
# Missing UPSTOX_ANALYTICS_TOKEN -> structured 503 on every Upstox surface
# ---------------------------------------------------------------------------

class TestCredentialMissing:
    def test_chain(self, client, monkeypatch):
        monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN", raising=False)
        resp = client.get("/api/options/chain/NIFTY", params={"expiry": "2099-01-07"})
        assert resp.status_code == 503
        assert _code(resp) == "upstox_credential_missing"

    def test_spot(self, client, monkeypatch):
        # Was: credential 503 swallowed by the v3->v2 retry loop -> bare 500.
        monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN", raising=False)
        resp = client.get("/api/options/spot/RELIANCE")
        assert resp.status_code == 503
        assert _code(resp) == "upstox_credential_missing"

    def test_expiries(self, client, monkeypatch):
        # Was: swallowed -> 200 {"expiries": []} with no error signal at all.
        monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN", raising=False)
        options_module._expiries_cache.clear()
        resp = client.get("/api/options/expiries/NIFTY")
        assert resp.status_code == 503
        assert _code(resp) == "upstox_credential_missing"

    def test_positions(self, auth_client, monkeypatch):
        monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN", raising=False)
        resp = auth_client.get("/api/options/positions")
        assert resp.status_code == 503
        assert _code(resp) == "upstox_credential_missing"

    def test_correlation_via_global_handler(self, auth_client, monkeypatch):
        # api/correlation.py calls the resolver directly (plain-string 503);
        # the app-level handler must structure it.
        monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN", raising=False)
        resp = auth_client.post("/api/correlation/", json={"symbols": ["RELIANCE"]})
        assert resp.status_code == 503
        assert _code(resp) == "upstox_credential_missing"

    def test_news_chart_fails_before_upstream(self, client, monkeypatch):
        monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN", raising=False)
        calls = []
        monkeypatch.setattr(
            news_charts_module, "_sync_fetch_chart",
            lambda *a, **k: calls.append(a) or {"status": "success", "data": {"candles": []}},
        )
        monkeypatch.setattr(news_charts_module, "get_mapper", lambda: SimpleNamespace(
            map_symbol=lambda s: SimpleNamespace(
                is_mapped=True, instrument_key="NSE_EQ|INE0", trading_symbol="RELIANCE",
                company_name="Reliance", confidence=1.0, method="test")))
        resp = client.get("/api/news/symbols/RELIANCE/chart")
        assert resp.status_code == 503
        assert _code(resp) == "upstox_credential_missing"
        assert calls == []


# ---------------------------------------------------------------------------
# fetch_upstox upstream mapping (401 / 429 / 5xx / transport) — no text leak
# ---------------------------------------------------------------------------

class _FakeResponse:
    def __init__(self, status_code=200, payload=None):
        self.status_code = status_code
        self._payload = payload or {"status": "success", "data": {}}
        self.text = SECRET

    def json(self):
        return self._payload


def _install_fake_upstox(monkeypatch, result):
    class FakeClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def get(self, url, headers=None, params=None):
            if isinstance(result, Exception):
                raise result
            return result

    monkeypatch.setattr(httpx, "AsyncClient", FakeClient)
    monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", "test-token")


async def test_fetch_upstox_401_is_structured_auth_required(monkeypatch):
    _install_fake_upstox(monkeypatch, _FakeResponse(401))
    with pytest.raises(HTTPException) as exc:
        await options_module.fetch_upstox("/option/chain", {})
    assert exc.value.status_code == 401
    assert exc.value.detail["code"] == "upstox_auth_required"
    assert SECRET not in str(exc.value.detail)


async def test_fetch_upstox_429_is_rate_limited_with_retry_after(monkeypatch):
    _install_fake_upstox(monkeypatch, _FakeResponse(429))
    with pytest.raises(HTTPException) as exc:
        await options_module.fetch_upstox("/option/chain", {})
    assert exc.value.status_code == 429
    assert exc.value.detail["code"] == "rate_limited"
    assert exc.value.headers == {"Retry-After": "5"}
    assert SECRET not in str(exc.value.detail)


async def test_fetch_upstox_500_is_502_upstream_unavailable(monkeypatch):
    _install_fake_upstox(monkeypatch, _FakeResponse(500))
    with pytest.raises(HTTPException) as exc:
        await options_module.fetch_upstox("/option/chain", {})
    assert exc.value.status_code == 502
    assert exc.value.detail["code"] == "upstream_unavailable"
    assert SECRET not in str(exc.value.detail)


async def test_fetch_upstox_transport_error_is_503_not_raw(monkeypatch):
    _install_fake_upstox(monkeypatch, httpx.ConnectError(SECRET))
    with pytest.raises(HTTPException) as exc:
        await options_module.fetch_upstox("/option/chain", {})
    assert exc.value.status_code == 503
    assert exc.value.detail["code"] == "upstream_unavailable"
    assert SECRET not in str(exc.value.detail)


async def test_fetch_upstox_missing_credential_is_structured(monkeypatch):
    monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN", raising=False)
    with pytest.raises(HTTPException) as exc:
        await options_module.fetch_upstox("/option/chain", {})
    assert exc.value.status_code == 503
    assert exc.value.detail["code"] == "upstox_credential_missing"


# ---------------------------------------------------------------------------
# Upstream failures on routes -> structured 502/503, no leak
# ---------------------------------------------------------------------------

class TestUpstreamFailures:
    def test_chain_generic_failure_is_502_not_500_leak(self, client, monkeypatch):
        async def boom(endpoint, params=None, base=None):
            raise RuntimeError(SECRET)

        monkeypatch.setattr(options_module, "fetch_upstox", boom)
        resp = client.get("/api/options/chain/NIFTY", params={"expiry": "2099-01-07"})
        assert resp.status_code == 502
        assert _code(resp) == "upstream_unavailable"
        assert SECRET not in resp.text

    def test_sector_performance_upstream_failure_is_502(self, client, monkeypatch):
        sector_module.clear_sector_cache()

        async def boom(market, limit, force=False):
            raise RuntimeError(SECRET)

        monkeypatch.setattr(sector_module, "_fetch_sector_response", boom)
        resp = client.get("/api/sector", params={"market": "india"})
        assert resp.status_code == 502
        assert _code(resp) == "sector_unavailable"
        assert SECRET not in resp.text

    def test_market_snapshot_upstream_failure_is_structured_502(self, auth_client, monkeypatch):
        def boom(*a, **k):
            raise RuntimeError(SECRET)

        monkeypatch.setattr(market_router, "build_snapshot", boom)
        resp = auth_client.get("/api/market/snapshot", params={"limit": 10})
        assert resp.status_code == 502
        assert _code(resp) == "market_source_unavailable"
        assert SECRET not in resp.text

    def test_news_chart_upstream_failure_is_structured_502(self, client, monkeypatch):
        def boom(url, headers):
            raise requests.ConnectionError(SECRET)

        monkeypatch.setattr(news_charts_module, "_sync_fetch_chart", boom)
        monkeypatch.setattr(news_charts_module, "get_mapper", lambda: SimpleNamespace(
            map_symbol=lambda s: SimpleNamespace(
                is_mapped=True, instrument_key="NSE_EQ|INE0", trading_symbol="RELIANCE",
                company_name="Reliance", confidence=1.0, method="test")))
        monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", "test-token")
        resp = client.get("/api/news/symbols/RELIANCE/chart")
        assert resp.status_code == 502
        assert _code(resp) == "news_chart_unavailable"
        assert SECRET not in resp.text

    def test_fyers_token_exchange_transport_failure_is_502(self, client, monkeypatch):
        import config as root_config

        monkeypatch.setattr(root_config, "FYERS_CLIENT_ID", "app-id", raising=False)
        monkeypatch.setattr(root_config, "FYERS_SECRET_ID", "secret", raising=False)

        class FakeClient:
            def __init__(self, *a, **k):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *a):
                return False

            async def post(self, url, json=None):
                raise httpx.ConnectError(SECRET)

        monkeypatch.setattr(httpx, "AsyncClient", FakeClient)
        resp = client.get("/api/brokers/fyers/callback", params={"auth_code": "abc"})
        assert resp.status_code == 502
        assert _code(resp) == "fyers_unavailable"
        assert SECRET not in resp.text

    async def test_options_report_nearest_expiry_failure_is_structured(self, monkeypatch):
        async def boom(symbol):
            raise RuntimeError(SECRET)

        async def acquire():
            return True

        monkeypatch.setattr(options_report, "get_expiries", boom)
        monkeypatch.setattr(options_report, "_acquire_upstream", acquire)
        with pytest.raises(HTTPException) as exc:
            await options_report._nearest_expiry("RELIANCE")
        assert exc.value.status_code == 502
        assert exc.value.detail["code"] == "upstream_unavailable"
        assert SECRET not in str(exc.value.detail)


# ---------------------------------------------------------------------------
# Bad input -> structured 4xx with code
# ---------------------------------------------------------------------------

class TestBadInput:
    def test_chain_bad_expiry(self, client):
        resp = client.get("/api/options/chain/NIFTY", params={"expiry": "26-11-2026"})
        assert resp.status_code == 400
        assert _code(resp) == "invalid_expiry"

    def test_underlying_unknown_symbol_is_not_fno(self, auth_client):
        resp = auth_client.get("/api/options/underlying/ZZZUNKNOWN")
        assert resp.status_code == 404
        assert _code(resp) == "not_fno"

    def test_fyers_symbol_bad_option_type(self, client, monkeypatch):
        called = []
        monkeypatch.setattr(options_module, "resolve_fyers_option_symbol",
                            lambda *a: called.append(a) or None)
        resp = client.get("/api/options/fyers-symbol", params={
            "underlying": "NIFTY", "expiry": "2026-12-31", "strike": 100, "option_type": "XX"})
        assert resp.status_code == 400
        assert _code(resp) == "invalid_option_type"
        assert called == []

    def test_fyers_symbol_bad_strike(self, client, monkeypatch):
        called = []
        monkeypatch.setattr(options_module, "resolve_fyers_option_symbol",
                            lambda *a: called.append(a) or None)
        resp = client.get("/api/options/fyers-symbol", params={
            "underlying": "NIFTY", "expiry": "2026-12-31", "strike": -5, "option_type": "CE"})
        assert resp.status_code == 400
        assert _code(resp) == "invalid_strike"
        assert called == []

    def test_fyers_symbol_bad_expiry(self, client, monkeypatch):
        called = []
        monkeypatch.setattr(options_module, "resolve_fyers_option_symbol",
                            lambda *a: called.append(a) or None)
        resp = client.get("/api/options/fyers-symbol", params={
            "underlying": "NIFTY", "expiry": "31-12-2026", "strike": 100, "option_type": "CE"})
        assert resp.status_code == 400
        assert _code(resp) == "invalid_expiry"
        assert called == []

    def test_fyers_symbol_unknown_underlying(self, client, monkeypatch):
        called = []
        monkeypatch.setattr(options_module, "resolve_fyers_option_symbol",
                            lambda *a: called.append(a) or None)
        resp = client.get("/api/options/fyers-symbol", params={
            "underlying": "ZZZUNKNOWN", "expiry": "2026-12-31", "strike": 100, "option_type": "CE"})
        assert resp.status_code == 400
        assert _code(resp) == "invalid_underlying"
        assert called == []

    def test_fyers_symbol_missing_contract_is_structured_404(self, client, monkeypatch):
        monkeypatch.setattr(options_module, "resolve_fyers_option_symbol", lambda *a: None)
        resp = client.get("/api/options/fyers-symbol", params={
            "underlying": "NIFTY", "expiry": "2026-12-31", "strike": 1, "option_type": "CE"})
        assert resp.status_code == 404
        assert _code(resp) == "fyers_contract_not_found"


# ---------------------------------------------------------------------------
# Fail-soft contract preserved, but logged (sector groups)
# ---------------------------------------------------------------------------

class TestSectorGroupsFailSoftLogging:
    def test_groups_route_logs_upstream_exception(self, client, monkeypatch, caplog):
        sector_module._group_cache.clear()

        def boom(market, limit):
            raise RuntimeError(SECRET)

        monkeypatch.setattr(sector_module, "_fetch_group_data", boom)
        with caplog.at_level("WARNING", logger="api.sector"):
            resp = client.get("/api/sector/groups", params={
                "classify": "industry", "period": "1W", "market": "america", "limit": 100})
        assert resp.status_code == 200
        assert resp.json()["groups"] == []
        assert SECRET in caplog.text

    def test_aggregate_theme_groups_logs_and_returns_empty(self, caplog):
        # A non-dict membership map raises inside the try (``.items()``) —
        # the fail-soft path must log, not silently return [].
        df = pd.DataFrame({"name": ["X"], "change": [1.0], "market_cap_basic": [1e9]})
        with caplog.at_level("WARNING", logger="api.sector"):
            out = sector_module._aggregate_theme_groups(df, "change", "not-a-dict", {})
        assert out == []
        assert "theme group aggregation failed" in caplog.text


# ---------------------------------------------------------------------------
# Structured 503 for sector history; global catch-all for unhandled errors
# ---------------------------------------------------------------------------

class TestSectorHistoryStructured503:
    def test_unavailable_is_structured(self, client, monkeypatch):
        async def boom(*a, **k):
            raise RuntimeError(SECRET)

        monkeypatch.setattr(sector_history_module, "_fetch_history_data", boom)
        monkeypatch.setattr(sector_history_module, "_load_cached_payload", lambda *a, **k: None)
        resp = client.get("/api/sector/history",
                          params={"market": "india", "years": 5, "force": "true"})
        assert resp.status_code == 503
        assert _code(resp) == "sector_history_unavailable"
        assert SECRET not in resp.text


class TestGlobalCatchAll:
    def test_unhandled_exception_is_structured_500(self, client, monkeypatch, caplog):
        def boom(*a, **k):
            raise RuntimeError(SECRET)

        # _get_fyers_status() imports get_shared_broker_token from db.models
        # at call time, so that is the seam actually resolved by the handler.
        monkeypatch.setattr(db_models, "get_shared_broker_token", boom)
        # raise_server_exceptions=False mirrors production: Starlette's
        # ServerErrorMiddleware re-raises after the handler responds, which
        # the default TestClient surfaces as a raised exception instead.
        from api_server_fastapi import app

        prod_client = TestClient(app, raise_server_exceptions=False)
        with caplog.at_level("ERROR"):
            resp = prod_client.get("/api/brokers/status", params={"broker": "fyers"})
        assert resp.status_code == 500
        assert _code(resp) == "internal_error"
        assert SECRET not in resp.text
