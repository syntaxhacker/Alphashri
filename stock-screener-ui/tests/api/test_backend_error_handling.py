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
        from urllib.parse import parse_qs, urlparse

        import config as root_config

        monkeypatch.setattr(root_config, "FYERS_CLIENT_ID", "app-id", raising=False)
        monkeypatch.setattr(root_config, "FYERS_SECRET_ID", "secret", raising=False)
        monkeypatch.setattr(
            "api.brokers._get_fyers_credentials", lambda: ("app-id", "secret")
        )
        auth = client.get("/api/brokers/fyers/auth", follow_redirects=False)
        state = parse_qs(urlparse(auth.headers["location"]).query)["state"][0]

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
        resp = client.get(
            "/api/brokers/fyers/callback",
            params={"auth_code": "abc", "state": state},
        )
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


# ---------------------------------------------------------------------------
# Global exception-handler envelope (unit-level, real handlers)
# ---------------------------------------------------------------------------

def _request(origin=None):
    from starlette.requests import Request

    headers = [(b"origin", origin.encode())] if origin else []
    return Request({
        "type": "http",
        "method": "GET",
        "path": "/api/test",
        "headers": headers,
        "query_string": b"",
        "server": ("testserver", 80),
        "client": ("testclient", 123),
        "scheme": "http",
    })


def _body(response):
    import json

    return json.loads(response.body)


class TestGlobalErrorEnvelope:
    async def test_legacy_dict_detail_is_normalized_to_message(self):
        from api_server_fastapi import _structured_http_exception_handler

        resp = await _structured_http_exception_handler(
            _request(),
            HTTPException(status_code=400, detail={"code": "legacy", "detail": "text"}),
        )
        assert resp.status_code == 400
        assert _body(resp) == {"detail": {"code": "legacy", "message": "text"}}

    async def test_4xx_dict_detail_keeps_client_context_fields(self):
        # reportNifty.ts reads detail.is_trading_day/detail.date to classify a
        # "no snapshot" 404; the normalizer must not strip them.
        from api_server_fastapi import _structured_http_exception_handler

        resp = await _structured_http_exception_handler(
            _request(),
            HTTPException(
                status_code=404,
                detail={
                    "is_trading_day": False,
                    "date": "2026-12-23",
                    "message": "no NIFTY snapshot for 2026-12-23",
                },
            ),
        )
        detail = _body(resp)["detail"]
        assert detail["code"] == "http_error"
        assert detail["message"] == "no NIFTY snapshot for 2026-12-23"
        assert detail["is_trading_day"] is False
        assert detail["date"] == "2026-12-23"

    async def test_5xx_dict_detail_drops_context_fields(self):
        from api_server_fastapi import _structured_http_exception_handler

        resp = await _structured_http_exception_handler(
            _request(),
            HTTPException(
                status_code=502,
                detail={"code": "upstream_unavailable", "detail": SECRET, "debug": SECRET},
            ),
        )
        assert SECRET not in resp.body.decode()
        detail = _body(resp)["detail"]
        assert detail["code"] == "upstream_unavailable"
        assert "debug" not in detail

    async def test_options_history_missing_envelope_survives_handler(self):
        from api.reports_api.options_history import _missing
        from api_server_fastapi import _structured_http_exception_handler

        resp = await _structured_http_exception_handler(
            _request(), _missing("2026-12-23", "no NIFTY snapshot for 2026-12-23")
        )
        assert resp.status_code == 404
        detail = _body(resp)["detail"]
        assert detail["is_trading_day"] is False
        assert detail["date"] == "2026-12-23"
        assert detail["message"] == "no NIFTY snapshot for 2026-12-23"

    async def test_plain_string_detail_is_preserved_below_500(self):
        from api_server_fastapi import _structured_http_exception_handler

        resp = await _structured_http_exception_handler(
            _request(), HTTPException(status_code=404, detail="Not found")
        )
        assert resp.status_code == 404
        assert _body(resp) == {"detail": "Not found"}

    async def test_5xx_string_detail_never_echoes_exception_text(self):
        from api_server_fastapi import _structured_http_exception_handler

        resp = await _structured_http_exception_handler(
            _request(), HTTPException(status_code=500, detail=SECRET)
        )
        assert resp.status_code == 500
        assert SECRET not in resp.body.decode()
        assert _body(resp)["detail"]["code"] == "internal_error"

    async def test_5xx_dict_detail_keeps_code_but_hides_text(self):
        from api_server_fastapi import _structured_http_exception_handler

        resp = await _structured_http_exception_handler(
            _request(),
            HTTPException(status_code=500, detail={"code": "boom", "detail": SECRET}),
        )
        assert resp.status_code == 500
        assert SECRET not in resp.body.decode()
        assert _body(resp)["detail"]["code"] == "boom"

    async def test_503_credential_string_keeps_structured_code(self):
        from api_server_fastapi import _structured_http_exception_handler

        resp = await _structured_http_exception_handler(
            _request(),
            HTTPException(
                status_code=503,
                detail="Upstox credential not configured. Set UPSTOX_ANALYTICS_TOKEN.",
            ),
        )
        assert resp.status_code == 503
        assert _body(resp)["detail"]["code"] == "upstox_credential_missing"

    async def test_detail_without_message_never_renders_null(self):
        from api_server_fastapi import _structured_http_exception_handler

        resp = await _structured_http_exception_handler(
            _request(), HTTPException(status_code=400, detail={"code": "only_code"})
        )
        detail = _body(resp)["detail"]
        assert detail["message"]
        assert detail["message"] != "None"

    async def test_unserializable_detail_falls_back_to_generic_body(self):
        from api_server_fastapi import _structured_http_exception_handler

        class Unserializable:
            def __str__(self):
                raise ValueError("cannot render")

        resp = await _structured_http_exception_handler(
            _request(),
            HTTPException(status_code=400, detail={"code": "x", "details": Unserializable()}),
        )
        assert resp.status_code == 400
        assert _body(resp)["detail"]["code"] == "internal_error"

    async def test_validation_error_strips_input_url_and_ctx(self):
        from fastapi.exceptions import RequestValidationError

        from api_server_fastapi import _request_validation_exception_handler

        exc = RequestValidationError([{
            "type": "string_type",
            "loc": ("body", "password"),
            "msg": "Input should be a valid string",
            "input": "hunter2-secret",
            "ctx": {"error": "hunter2-secret"},
            "url": "https://internal.example/validate",
        }])
        resp = await _request_validation_exception_handler(_request(), exc)
        assert resp.status_code == 422
        text = resp.body.decode()
        assert "hunter2-secret" not in text
        assert "internal.example" not in text
        detail = _body(resp)["detail"]
        assert detail["code"] == "validation_error"
        assert detail["message"]
        assert detail["details"] == [
            {"field": "body.password", "message": "Input should be a valid string"}
        ]

    async def test_timeout_is_504_with_retry_after(self):
        from api_server_fastapi import _unhandled_exception_handler

        resp = await _unhandled_exception_handler(_request(), TimeoutError(SECRET))
        assert resp.status_code == 504
        assert resp.headers["Retry-After"] == "5"
        assert SECRET not in resp.body.decode()
        detail = _body(resp)["detail"]
        assert detail["code"] == "upstream_timeout"
        assert detail["retryable"] is True
        assert detail["hint"]

    async def test_timeout_carries_cors_for_allowed_origin(self):
        import config
        from api_server_fastapi import _unhandled_exception_handler

        origin = config.ALLOWED_ORIGINS[0]
        resp = await _unhandled_exception_handler(_request(origin), TimeoutError())
        assert resp.headers["Access-Control-Allow-Origin"] == origin

    async def test_tv_cookies_unavailable_is_normalized(self):
        from api.tv.client import TvCookiesUnavailable
        from api_server_fastapi import _tv_cookies_unavailable_handler

        resp = await _tv_cookies_unavailable_handler(
            _request(), TvCookiesUnavailable(SECRET)
        )
        assert resp.status_code == 503
        assert SECRET not in resp.body.decode()
        detail = _body(resp)["detail"]
        assert detail["code"] == "tradingview_unavailable"
        assert detail["message"]
        assert detail["hint"]
        assert detail["retryable"] is True


# ---------------------------------------------------------------------------
# 4xx details forwarded from upstream/auth failures carry no credentials
# ---------------------------------------------------------------------------

# Assembled at runtime: a contiguous JWT-shaped literal trips the
# tests/test_no_committed_secrets.py credential guard. This token is fake.
JWT = ".".join(
    (
        "eyJhbGciOiJIUzI1NiJ9",
        "eyJzdWIiOiIxIn0",
        "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
    )
)


class TestClientErrorDetailRedaction:
    """Routes forward upstream exception text into 4xx details; the handler
    must scrub credentials while leaving clean details byte-for-byte."""

    async def test_4xx_string_detail_bearer_and_jwt_are_redacted(self):
        from api_server_fastapi import _structured_http_exception_handler

        resp = await _structured_http_exception_handler(
            _request(),
            HTTPException(
                status_code=401,
                detail=f"upstream rejected Authorization: Bearer {JWT}",
            ),
        )
        body = resp.body.decode()
        assert resp.status_code == 401
        assert JWT not in body
        assert "[redacted]" in body

    async def test_4xx_dict_detail_message_context_and_details_are_redacted(self):
        from api_server_fastapi import _structured_http_exception_handler

        resp = await _structured_http_exception_handler(
            _request(),
            HTTPException(
                status_code=400,
                detail={
                    "code": "bad_upstream",
                    "message": "token exchange failed: refresh_token=FAKEREFRESH123",
                    "debug": {
                        "authorization": "Bearer FAKEJWT123",
                        "cookie": "sessionid=FAKECOOKIE",
                    },
                    "details": ["UPSTOX_ANALYTICS_TOKEN=FAKEUPSTOX123"],
                },
            ),
        )
        body = resp.body.decode()
        for secret in ("FAKEREFRESH123", "FAKEJWT123", "FAKECOOKIE", "FAKEUPSTOX123"):
            assert secret not in body, secret
        detail = _body(resp)["detail"]
        assert detail["code"] == "bad_upstream"
        assert detail["debug"]["authorization"] == "Bearer [redacted]"
        assert detail["debug"]["cookie"] == "sessionid=[redacted]"

    async def test_4xx_upstream_url_query_token_is_redacted(self):
        from api_server_fastapi import _structured_http_exception_handler

        resp = await _structured_http_exception_handler(
            _request(),
            HTTPException(
                status_code=401,
                detail=(
                    "upstream 401 for "
                    "https://api.example/v2/quote?access_token=FAKEQUERY123&symbol=SBIN"
                ),
            ),
        )
        body = resp.body.decode()
        assert "FAKEQUERY123" not in body
        assert "symbol=SBIN" in body  # legitimate parameter kept

    async def test_4xx_clean_multiline_detail_is_not_reformatted(self):
        from api_server_fastapi import _structured_http_exception_handler

        detail = "line one\n  line two: SBIN 812.35"
        resp = await _structured_http_exception_handler(
            _request(), HTTPException(status_code=400, detail=detail)
        )
        assert _body(resp) == {"detail": detail}

    async def test_5xx_credential_detail_is_never_echoed(self):
        from api_server_fastapi import _structured_http_exception_handler

        resp = await _structured_http_exception_handler(
            _request(),
            HTTPException(
                status_code=502,
                detail={"code": "upstream_unavailable", "message": f"Bearer {JWT}"},
            ),
        )
        assert JWT not in resp.body.decode()
        assert _body(resp)["detail"]["code"] == "upstream_unavailable"
