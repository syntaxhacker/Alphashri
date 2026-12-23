"""Auth gates for the optional-token WS streams + news sentiment (sweep L8/L11).

All three optional-token streams are gated: a missing, invalid, or
non-access token is rejected at the handshake with HTTP 401 before any
stream compute/subscription happens. A valid access token (the existing
``?token=`` mechanism the nifty clients already use) is accepted.
``GET /api/news/sentiment/{symbol}`` likewise requires ``get_current_user``:
unauthenticated requests 401 before the aggregator/scraper/LLM path runs.
"""

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import jwt
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.auth import JWT_ALGORITHM, JWT_SECRET_KEY, create_access_token, get_current_user
from api.news import news_ws
from api.reports_api import fyers_ws, nifty_ws

pytestmark = pytest.mark.unit

_ACCESS_TOKEN, _ = create_access_token(1)


def _refresh_type_token() -> str:
    payload = {
        "sub": "1",
        "type": "refresh",
        "exp": datetime.now(timezone.utc) + timedelta(hours=1),
    }
    return jwt.encode(payload, JWT_SECRET_KEY, algorithm=JWT_ALGORITHM)


def _make_client() -> TestClient:
    app = FastAPI()
    app.include_router(news_ws.router)
    app.include_router(nifty_ws.router)
    app.include_router(fyers_ws.router)
    return TestClient(app, raise_server_exceptions=False)


class TestWsHandshakeGate:
    @pytest.mark.parametrize(
        "path",
        [
            "/ws/nifty/report",
            "/ws/nifty/report?token=bad-token",
            f"/ws/nifty/report?token={_refresh_type_token()}",
            "/ws/nifty/bursts",
            "/ws/nifty/bursts?token=bad-token",
            "/ws/fyers/ticks?symbol=NIFTY",
            "/ws/fyers/ticks?symbol=NIFTY&token=bad-token",
        ],
    )
    def test_missing_or_invalid_token_rejected_401_at_handshake(self, path):
        client = _make_client()
        with pytest.raises(Exception) as exc_info:
            with client.websocket_connect(path) as ws:
                ws.receive_json()
        # Pre-accept HTTPException(401) surfaces as a handshake denial.
        assert getattr(exc_info.value, "status_code", None) == 401

    def test_valid_token_accepted_on_nifty_report(self):
        client = _make_client()
        report = {"mode": "live", "spot": 22700.0, "fetched_at": "2026-10-16T10:00:00+05:30"}
        with patch(
            "api.reports_api.nifty._compute_live",
            new=AsyncMock(return_value=report),
        ):
            with client.websocket_connect(f"/ws/nifty/report?token={_ACCESS_TOKEN}") as ws:
                frame = ws.receive_json()
        assert frame == {"type": "report", "data": report}

    def test_valid_token_accepted_on_nifty_bursts(self):
        client = _make_client()
        with client.websocket_connect(f"/ws/nifty/bursts?token={_ACCESS_TOKEN}") as ws:
            frame = ws.receive_json()
        assert frame["type"] == "snapshot"

    def test_valid_token_accepted_on_fyers_ticks(self, monkeypatch):
        async def _resolve():
            return None, "no_token"

        monkeypatch.setattr(fyers_ws, "_resolve_token", _resolve)
        client = _make_client()
        with client.websocket_connect(
            f"/ws/fyers/ticks?symbol=NIFTY&token={_ACCESS_TOKEN}"
        ) as ws:
            frame = ws.receive_json()
        assert frame["type"] == "status"
        assert frame["state"] == "disconnected"


class TestWsSessionRevocation:
    """The WS handshake must honour session revocation like get_current_user.

    Access tokens are tied to a refresh session (``sid``); logout, rotation and
    replay revoke that row. A live stream must not outlive it.
    """

    def test_revoked_session_token_rejected_at_handshake(self, monkeypatch):
        token, _ = create_access_token(1, session_id="revoked-sid")
        seen = []

        def _inactive(sid):
            seen.append(sid)
            return False

        monkeypatch.setattr("api.auth.session_is_active", _inactive)
        client = _make_client()
        with pytest.raises(Exception) as exc_info:
            with client.websocket_connect(f"/ws/nifty/report?token={token}") as ws:
                ws.receive_json()
        assert getattr(exc_info.value, "status_code", None) == 401
        assert seen == ["revoked-sid"]

    def test_active_session_token_accepted(self, monkeypatch):
        token, _ = create_access_token(1, session_id="active-sid")
        monkeypatch.setattr("api.auth.session_is_active", lambda sid: sid == "active-sid")
        client = _make_client()
        with client.websocket_connect(f"/ws/nifty/bursts?token={token}") as ws:
            frame = ws.receive_json()
        assert frame["type"] == "snapshot"

    def test_legacy_token_without_sid_skips_db_lookup(self, monkeypatch):
        token, _ = create_access_token(1)
        monkeypatch.setattr(
            "api.auth.session_is_active",
            lambda sid: pytest.fail("no sid must not touch the session table"),
        )
        client = _make_client()
        with client.websocket_connect(f"/ws/nifty/bursts?token={token}") as ws:
            frame = ws.receive_json()
        assert frame["type"] == "snapshot"


class TestWsHandshakeAudit:
    """Origin and token probes across every WS endpoint.

    Public fan-out streams (``/ws/news``, ``/ws/sector``) mirror the public
    REST news/sector feeds: anonymous is accepted by design. The token
    streams carry global market/broker data, not per-user rows, so any valid
    user's token is accepted; missing/expired/revoked is not.
    """

    _TOKEN_PATHS = (
        "/ws/nifty/report",
        "/ws/nifty/bursts",
        "/ws/fyers/ticks?symbol=NIFTY",
    )
    _ALL_PATHS = ("/ws/news", "/ws/sector") + _TOKEN_PATHS

    @staticmethod
    def _with_token(path: str, token: str = _ACCESS_TOKEN) -> str:
        sep = "&" if "?" in path else "?"
        return f"{path}{sep}token={token}"

    @pytest.mark.parametrize("path", ["/ws/news", "/ws/sector"])
    def test_public_streams_accept_anonymous(self, path):
        client = _make_client()
        with client.websocket_connect(path) as ws:
            assert ws.receive_json()["type"] == "connected"

    @pytest.mark.parametrize("path", _TOKEN_PATHS)
    def test_expired_token_rejected(self, path):
        expired, _ = create_access_token(1, expires_delta=timedelta(seconds=-5))
        client = _make_client()
        with pytest.raises(Exception) as exc_info:
            with client.websocket_connect(self._with_token(path, expired)) as ws:
                ws.receive_json()
        assert getattr(exc_info.value, "status_code", None) == 401

    @pytest.mark.parametrize("path", _ALL_PATHS)
    def test_foreign_origin_rejected(self, path):
        url = path if path in ("/ws/news", "/ws/sector") else self._with_token(path)
        client = _make_client()
        with pytest.raises(Exception) as exc_info:
            with client.websocket_connect(
                url, headers={"Origin": "https://evil.example"}
            ) as ws:
                ws.receive_json()
        assert getattr(exc_info.value, "status_code", None) == 403

    @pytest.mark.parametrize("path", ["/ws/news", "/ws/sector", "/ws/nifty/bursts"])
    def test_allowed_origin_accepted(self, path):
        url = path if path in ("/ws/news", "/ws/sector") else self._with_token(path)
        client = _make_client()
        with client.websocket_connect(
            url, headers={"Origin": "http://localhost:5173"}
        ) as ws:
            assert ws.receive_json() is not None

    def test_absent_origin_accepted_for_non_browser_client(self):
        client = _make_client()
        with client.websocket_connect(self._with_token("/ws/nifty/bursts")) as ws:
            assert ws.receive_json()["type"] == "snapshot"

    def test_other_users_token_accepted_on_global_stream(self):
        other, _ = create_access_token(2)
        client = _make_client()
        with client.websocket_connect(
            self._with_token("/ws/nifty/bursts", other)
        ) as ws:
            assert ws.receive_json()["type"] == "snapshot"


class TestNewsSentimentGate:
    @pytest.fixture(autouse=True)
    def _app(self):
        import api_server_fastapi

        api_server_fastapi._news_available = True
        api_server_fastapi._llm_available = True
        yield api_server_fastapi.app

    def test_unauthenticated_sentiment_401_and_no_llm_spend(self, _app):
        cached = {"symbol": "RELIANCE", "status": "SUCCESS"}
        override = _app.dependency_overrides.pop(get_current_user, None)
        try:
            with patch("cache.redis_client.cache_get", return_value=cached) as mock_get, \
                 patch("cache.redis_client.is_cache_available", return_value=True), \
                 patch("api_server_fastapi.article_analyzer") as mock_analyzer, \
                 patch("api_server_fastapi.fetch_article_content") as mock_fetcher:
                response = TestClient(_app, raise_server_exceptions=False).get(
                    "/api/news/sentiment/RELIANCE"
                )
            assert response.status_code == 401
            mock_get.assert_not_called()
            mock_fetcher.assert_not_called()
            mock_analyzer.analyze_article.assert_not_called()
        finally:
            if override is not None:
                _app.dependency_overrides[get_current_user] = override

    def test_authenticated_sentiment_200(self, _app):
        cached = {
            "symbol": "RELIANCE",
            "status": "SUCCESS",
            "sentiment_score": 40.0,
            "sentiment_label": "BULLISH",
            "articles_analyzed": 2,
            "trade_ideas": [],
        }
        _app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(
            id=1, email="test@example.com"
        )
        try:
            with patch("cache.redis_client.cache_get", return_value=cached), \
                 patch("cache.redis_client.is_cache_available", return_value=True):
                response = TestClient(_app, raise_server_exceptions=False).get(
                    "/api/news/sentiment/RELIANCE"
                )
            assert response.status_code == 200
            assert response.json()["sentiment_label"] == "BULLISH"
        finally:
            _app.dependency_overrides.pop(get_current_user, None)
