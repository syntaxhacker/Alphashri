"""Broker API tests for the single Upstox analytics token.

Covers:
- GET /api/brokers/status (6 cases: configured/blank/legacy sources)
- removed Upstox OAuth routes (11 cases: auth/callback/disconnect are gone)
- shared broker-token DB helpers still used by Fyers (4 cases)

The OAuth cases are re-pinned as "route gone, no side effects" assertions: the
app places no orders, so no connect/disconnect surface remains for Upstox.
"""

import sys
from pathlib import Path
from datetime import datetime
from unittest.mock import patch, AsyncMock
from urllib.parse import parse_qs, urlparse

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

pytestmark = pytest.mark.unit

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from db.models import delete_broker_token, get_shared_broker_token, save_broker_token
from tests.helpers.shared_session import SharedSession as _SharedSession


@pytest.fixture(autouse=True)
def _broker_helpers_use_test_db(db: Session, monkeypatch):
    """Broker token helpers open their own db.database.SessionLocal.

    Point that factory at the schema-initialized test session so the helpers
    never touch the file-backed DB (empty under SKIP_ALEMBIC in CI).
    """
    from db import database as db_module

    monkeypatch.setattr(
        db_module,
        "SessionLocal",
        lambda *args, **kwargs: _SharedSession(db),
    )


class TestGetBrokerStatus:
    """The Upstox branch reflects only UPSTOX_ANALYTICS_TOKEN."""

    def test_status_returns_disconnected_when_token_not_configured(
        self, client: TestClient, db: Session, monkeypatch
    ):
        monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN", raising=False)
        delete_broker_token("upstox", user_id=None)

        response = client.get("/api/brokers/status")

        assert response.status_code == 200
        data = response.json()
        assert data["connected"] is False
        assert data["broker"] == "upstox"
        assert data["expires_in_hours"] is None
        assert data["expires_at"] is None
        assert data["source"] == "UPSTOX_ANALYTICS_TOKEN"

    def test_status_returns_connected_with_analytics_token(
        self, client: TestClient, db: Session, monkeypatch
    ):
        monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", "analytics-token-123")
        delete_broker_token("upstox", user_id=None)

        response = client.get("/api/brokers/status")

        assert response.status_code == 200
        data = response.json()
        assert data["connected"] is True
        assert data["broker"] == "upstox"
        assert data["expires_in_hours"] is None
        assert data["expires_at"] is None
        assert data["source"] == "UPSTOX_ANALYTICS_TOKEN"

    def test_status_ignores_legacy_db_token(self, client: TestClient, db: Session, monkeypatch):
        monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN", raising=False)
        delete_broker_token("upstox", user_id=None)
        save_broker_token("upstox", "legacy_oauth_token", user_id=None)

        response = client.get("/api/brokers/status")

        assert response.json()["connected"] is False
        delete_broker_token("upstox", user_id=None)

    def test_status_ignores_legacy_token_file(
        self, client: TestClient, db: Session, monkeypatch, tmp_path: Path
    ):
        monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN", raising=False)
        token_file = tmp_path / ".upstox_token.json"
        token_file.write_text(
            '{"access_token": "legacy_file_token", "timestamp": "%s"}'
            % datetime.utcnow().isoformat(),
            encoding="utf-8",
        )
        delete_broker_token("upstox", user_id=None)

        with patch("api.brokers.config.BASE_DIR", tmp_path):
            response = client.get("/api/brokers/status")

        assert response.json()["connected"] is False
        assert token_file.exists()

    def test_status_ignores_legacy_access_token_env(
        self, client: TestClient, db: Session, monkeypatch
    ):
        monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN", raising=False)
        monkeypatch.setenv("UPSTOX_ACCESS_TOKEN", "legacy_env_token")
        delete_broker_token("upstox", user_id=None)

        response = client.get("/api/brokers/status")

        assert response.json()["connected"] is False

    def test_status_treats_blank_analytics_token_as_not_configured(
        self, client: TestClient, db: Session, monkeypatch
    ):
        monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", "   ")

        response = client.get("/api/brokers/status")

        assert response.json()["connected"] is False


class TestRemovedUpstoxOAuthRoutes:
    """Connect/callback/disconnect no longer exist and cannot mutate state."""

    def test_auth_route_is_gone(self, client: TestClient):
        response = client.get("/api/brokers/upstox/auth", follow_redirects=False)

        assert response.status_code == 404
        assert "location" not in response.headers

    def test_auth_route_stays_gone_with_credentials(self, client: TestClient, monkeypatch):
        monkeypatch.setenv("UPSTOX_API_KEY", "test_api_key")
        monkeypatch.setenv("UPSTOX_API_SECRET", "test_secret")

        response = client.get("/api/brokers/upstox/auth", follow_redirects=False)

        assert response.status_code == 404

    def test_auth_route_cannot_change_analytics_token_status(
        self, client: TestClient, monkeypatch
    ):
        monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", "analytics-token-123")

        response = client.get("/api/brokers/upstox/auth", follow_redirects=False)

        assert response.status_code == 404
        assert client.get("/api/brokers/status").json()["connected"] is True

    def test_callback_route_is_gone_with_code(self, client: TestClient):
        response = client.get(
            "/api/brokers/upstox/callback?code=test_code", follow_redirects=False
        )

        assert response.status_code == 404
        assert "location" not in response.headers

    def test_callback_route_is_gone_without_code(self, client: TestClient):
        response = client.get("/api/brokers/upstox/callback", follow_redirects=False)

        assert response.status_code == 404

    @pytest.mark.asyncio
    async def test_callback_route_does_not_exchange_a_code(self, client: TestClient):
        with patch("api.brokers.httpx.AsyncClient") as mock_client:
            mock_client.return_value.__aenter__.return_value.post = AsyncMock()

            response = client.get("/api/brokers/upstox/callback?code=test_code")

        assert response.status_code == 404
        mock_client.assert_not_called()

    @pytest.mark.asyncio
    async def test_callback_route_does_not_store_a_token(
        self, client: TestClient, db: Session
    ):
        delete_broker_token("upstox", user_id=None)

        response = client.get("/api/brokers/upstox/callback?code=test_code")

        assert response.status_code == 404
        assert get_shared_broker_token("upstox") is None

    def test_disconnect_route_is_gone(self, auth_client: TestClient):
        response = auth_client.post("/api/brokers/upstox/disconnect")

        assert response.status_code == 404

    def test_disconnect_route_does_not_delete_a_db_token(
        self, auth_client: TestClient, db: Session
    ):
        save_broker_token("upstox", "token_that_must_remain", user_id=None)

        response = auth_client.post("/api/brokers/upstox/disconnect")

        assert response.status_code == 404
        assert get_shared_broker_token("upstox")["access_token"] == "token_that_must_remain"
        delete_broker_token("upstox", user_id=None)

    def test_disconnect_route_does_not_change_token_status(
        self, auth_client: TestClient, db: Session, monkeypatch
    ):
        monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", "analytics-token-123")

        response = auth_client.post("/api/brokers/upstox/disconnect")

        assert response.status_code == 404
        assert auth_client.get("/api/brokers/status").json()["connected"] is True


def _start_fyers_flow(client: TestClient, monkeypatch, creds=("cid", "sec")) -> str:
    """Mint a state through the real auth redirect and return it."""
    monkeypatch.setattr("api.brokers._get_fyers_credentials", lambda: creds)
    auth = client.get("/api/brokers/fyers/auth", follow_redirects=False)
    assert auth.status_code in (302, 307)
    return parse_qs(urlparse(auth.headers["location"]).query)["state"][0]


class TestFyersErrorDetails:
    """Client-facing broker errors: no env names, stable codes, ``message`` key."""

    def test_auth_without_credentials_does_not_expose_env_names(self, client: TestClient, monkeypatch):
        monkeypatch.setattr("api.brokers._get_fyers_credentials", lambda: ("", ""))

        response = client.get("/api/brokers/fyers/auth", follow_redirects=False)

        assert response.status_code == 500
        assert "FYERS_CLIENT_ID" not in response.text
        assert "FYERS_SECRET_ID" not in response.text

    def test_callback_without_credentials_does_not_expose_env_names(
        self, client: TestClient, monkeypatch
    ):
        state = _start_fyers_flow(client, monkeypatch)
        monkeypatch.setattr("api.brokers._get_fyers_credentials", lambda: ("", ""))

        response = client.get(
            "/api/brokers/fyers/callback",
            params={"auth_code": "abc", "state": state},
        )

        assert response.status_code == 500
        assert "FYERS_CLIENT_ID" not in response.text
        assert "FYERS_SECRET_ID" not in response.text

    def test_token_exchange_failure_keeps_code_and_uses_message(
        self, client: TestClient, monkeypatch
    ):
        state = _start_fyers_flow(client, monkeypatch)

        class FakeResponse:
            status_code = 500
            text = "upstream-secret-do-not-leak"

        class FakeClient:
            def __init__(self, *args, **kwargs):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *args):
                return False

            async def post(self, url, json=None):
                return FakeResponse()

        monkeypatch.setattr("api.brokers.httpx.AsyncClient", FakeClient)

        response = client.get(
            "/api/brokers/fyers/callback",
            params={"auth_code": "abc", "state": state},
        )

        assert response.status_code == 502
        detail = response.json()["detail"]
        assert detail["code"] == "fyers_token_exchange_failed"
        assert "message" in detail and "detail" not in detail
        assert "upstream-secret-do-not-leak" not in response.text

    def test_refresh_failure_keeps_code_and_uses_message(
        self, auth_client: TestClient, monkeypatch
    ):
        async def boom():
            raise RuntimeError("upstream-secret-do-not-leak")

        monkeypatch.setattr("api.fyers_refresh.ensure_fyers_access_token_async", boom)

        response = auth_client.post("/api/brokers/fyers/refresh")

        assert response.status_code == 400
        detail = response.json()["detail"]
        assert detail["code"] == "fyers_refresh_failed"
        assert "message" in detail and "detail" not in detail
        assert "upstream-secret-do-not-leak" not in response.text


class TestBrokerConnectionModel:
    """The shared token DB helpers stay because Fyers still uses them."""

    def test_save_broker_token_creates_new(self, db: Session):
        conn = save_broker_token("upstox", "new_token", user_id=None)

        assert conn.id is not None
        assert conn.broker_name == "upstox"
        assert conn.access_token == "new_token"
        assert conn.user_id is None

        delete_broker_token("upstox", user_id=None)

    def test_save_broker_token_updates_existing(self, db: Session):
        save_broker_token("upstox", "first_token", user_id=None)
        conn = save_broker_token("upstox", "updated_token", user_id=None)

        assert conn.access_token == "updated_token"

        delete_broker_token("upstox", user_id=None)

    def test_get_shared_broker_token_returns_none_if_not_exists(self, db: Session):
        assert get_shared_broker_token("nonexistent_broker") is None

    def test_delete_broker_token_returns_false_if_not_exists(self, db: Session):
        assert delete_broker_token("nonexistent_broker", user_id=None) is False
