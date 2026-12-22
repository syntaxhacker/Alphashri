"""Tests for Fyers refresh-token storage and automatic access-token refresh."""

import sys
from pathlib import Path
from datetime import datetime, timedelta, timezone
from unittest.mock import patch, MagicMock
from urllib.parse import parse_qs, urlparse

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

import config
from db.models import save_broker_token, get_shared_broker_token, delete_broker_token
from tests.helpers.shared_session import SharedSession as _SharedSession


# PR tier: these run in the fast shards, not only nightly.
pytestmark = pytest.mark.unit

@pytest.fixture(autouse=True)
def _fyers_refresh_uses_test_db(db, monkeypatch):
    from db import database as db_module

    monkeypatch.setattr(
        db_module,
        "SessionLocal",
        lambda *args, **kwargs: _SharedSession(db),
    )


IST = config.IST


def _make_response(s="ok", access_token="new-access", refresh_token=None, status_code=200):
    resp = MagicMock()
    resp.status_code = status_code
    payload = {"s": s, "access_token": access_token}
    if refresh_token is not None:
        payload["refresh_token"] = refresh_token
    if s != "ok":
        payload["message"] = "token expired" if "expir" in s else s
    resp.json.return_value = payload
    resp.text = str(payload)
    return resp


class TestCallbackStoresRefreshToken:
    def test_fyers_callback_saves_refresh_token(self, client, db, monkeypatch):
        monkeypatch.setenv("FYERS_CLIENT_ID", "cid")
        monkeypatch.setenv("FYERS_SECRET_ID", "sec")
        # Settings are read from config at import, not re-read from env here.
        monkeypatch.setattr(
            "api.brokers._get_fyers_credentials", lambda: ("cid", "sec")
        )
        # patch httpx.AsyncClient used by brokers endpoint
        from unittest.mock import AsyncMock

        async def fake_post(url, json=None, **kw):
            r = MagicMock()
            r.status_code = 200
            r.json.return_value = {
                "s": "ok",
                "access_token": "acc-1",
                "refresh_token": "ref-1",
            }
            r.text = "ok"
            return r

        mock_client = MagicMock()
        mock_client.__aenter__ = AsyncMock(return_value=mock_client)
        mock_client.__aexit__ = AsyncMock(return_value=None)
        mock_client.post = AsyncMock(side_effect=fake_post)
        auth = client.get("/api/brokers/fyers/auth", follow_redirects=False)
        state = parse_qs(urlparse(auth.headers["location"]).query)["state"][0]
        with patch("api.brokers.httpx.AsyncClient", return_value=mock_client):
            resp = client.get(
                f"/api/brokers/fyers/callback?code=abc&state={state}",
                follow_redirects=False,
            )

        assert resp.status_code in (200, 302, 307)
        data = get_shared_broker_token("fyers")
        assert data is not None
        assert data["access_token"] == "acc-1"
        assert data["refresh_token"] == "ref-1"
        delete_broker_token("fyers", user_id=None)


class TestSaveBrokerTokenPreservesRefresh:
    def test_update_access_preserves_refresh(self, db):
        save_broker_token("fyers", "acc-old", user_id=None, refresh_token="ref-old")
        save_broker_token("fyers", "acc-new", user_id=None)
        data = get_shared_broker_token("fyers")
        assert data["access_token"] == "acc-new"
        assert data["refresh_token"] == "ref-old"
        delete_broker_token("fyers", user_id=None)

    def test_update_refresh_when_provided(self, db):
        save_broker_token("fyers", "acc-old", user_id=None, refresh_token="ref-old")
        save_broker_token("fyers", "acc-new", user_id=None, refresh_token="ref-new")
        data = get_shared_broker_token("fyers")
        assert data["access_token"] == "acc-new"
        assert data["refresh_token"] == "ref-new"
        delete_broker_token("fyers", user_id=None)


class TestRefreshSuccess:
    def test_refresh_updates_access_and_preserves_refresh(self, db, monkeypatch):
        monkeypatch.setenv("FYERS_CLIENT_ID", "cid")
        monkeypatch.setenv("FYERS_SECRET_ID", "sec")
        monkeypatch.setenv("FYERS_PIN", "1234")
        save_broker_token("fyers", "acc-old", user_id=None, refresh_token="ref-old")

        import api.fyers_refresh as fr

        with patch.object(fr, "_http_post", return_value=_make_response(access_token="acc-new")):
            new = fr.refresh_fyers_access_token()

        assert new == "acc-new"
        data = get_shared_broker_token("fyers")
        assert data["access_token"] == "acc-new"
        assert data["refresh_token"] == "ref-old"
        delete_broker_token("fyers", user_id=None)

    def test_refresh_updates_refresh_when_returned(self, db, monkeypatch):
        monkeypatch.setenv("FYERS_CLIENT_ID", "cid")
        monkeypatch.setenv("FYERS_SECRET_ID", "sec")
        monkeypatch.setenv("FYERS_PIN", "1234")
        save_broker_token("fyers", "acc-old", user_id=None, refresh_token="ref-old")

        import api.fyers_refresh as fr

        with patch.object(fr, "_http_post", return_value=_make_response(access_token="acc-new", refresh_token="ref-new")):
            fr.refresh_fyers_access_token()

        data = get_shared_broker_token("fyers")
        assert data["refresh_token"] == "ref-new"
        delete_broker_token("fyers", user_id=None)


class TestRefreshFailures:
    def test_missing_pin_raises_typed(self, db, monkeypatch):
        monkeypatch.setenv("FYERS_CLIENT_ID", "cid")
        monkeypatch.setenv("FYERS_SECRET_ID", "sec")
        monkeypatch.delenv("FYERS_PIN", raising=False)
        monkeypatch.setattr(config, "FYERS_PIN", None, raising=False)
        import api.fyers_refresh as _fr
        monkeypatch.setattr(_fr.config, "FYERS_PIN", None, raising=False)
        save_broker_token("fyers", "acc-old", user_id=None, refresh_token="ref-old")

        import api.fyers_refresh as fr

        with pytest.raises(fr.FyersPinMissingError):
            fr.refresh_fyers_access_token()
        delete_broker_token("fyers", user_id=None)

    def test_missing_refresh_raises_typed(self, db, monkeypatch):
        monkeypatch.setenv("FYERS_PIN", "1234")
        save_broker_token("fyers", "acc-old", user_id=None)

        import api.fyers_refresh as fr

        with pytest.raises(fr.FyersRefreshTokenMissingError):
            fr.refresh_fyers_access_token()
        delete_broker_token("fyers", user_id=None)

    def test_expired_refresh_raises_typed(self, db, monkeypatch):
        monkeypatch.setenv("FYERS_CLIENT_ID", "cid")
        monkeypatch.setenv("FYERS_SECRET_ID", "sec")
        monkeypatch.setenv("FYERS_PIN", "1234")
        save_broker_token("fyers", "acc-old", user_id=None, refresh_token="ref-old")
        # make refresh timestamp 20 days ago
        from db.models import get_shared_broker_token as _g
        conn_data = _g("fyers")
        # patch via direct DB not needed; instead set timestamp by re-saving? Use model update
        from db import database as db_module
        # use shared session through db fixture already; update row
        from db.models import BrokerConnection
        row = db.query(BrokerConnection).filter(BrokerConnection.broker_name == "fyers").first()
        row.refresh_token_timestamp = datetime.now(timezone.utc) - timedelta(days=20)
        db.commit()

        import api.fyers_refresh as fr

        resp = _make_response(status_code=200)
        resp.json.return_value = {"s": "error", "message": "refresh token expired"}
        with patch.object(fr, "_http_post", return_value=resp):
            with pytest.raises(fr.FyersRefreshTokenExpiredError):
                fr.refresh_fyers_access_token()
        delete_broker_token("fyers", user_id=None)

    def test_upstream_error_raises_typed(self, db, monkeypatch):
        monkeypatch.setenv("FYERS_CLIENT_ID", "cid")
        monkeypatch.setenv("FYERS_SECRET_ID", "sec")
        monkeypatch.setenv("FYERS_PIN", "1234")
        save_broker_token("fyers", "acc-old", user_id=None, refresh_token="ref-old")

        import api.fyers_refresh as fr

        resp = MagicMock()
        resp.status_code = 500
        resp.text = "server error"
        resp.json.return_value = {}
        with patch.object(fr, "_http_post", return_value=resp):
            with pytest.raises(fr.FyersUpstreamError):
                fr.refresh_fyers_access_token()
        delete_broker_token("fyers", user_id=None)

    def test_secrets_not_logged(self, db, monkeypatch, caplog):
        monkeypatch.setenv("FYERS_CLIENT_ID", "cid")
        monkeypatch.setenv("FYERS_SECRET_ID", "sec")
        monkeypatch.setenv("FYERS_PIN", "super-secret-pin")
        save_broker_token("fyers", "acc-old", user_id=None, refresh_token="ref-secret")

        import api.fyers_refresh as fr

        resp = MagicMock()
        resp.status_code = 500
        resp.text = "err"
        resp.json.return_value = {}
        with patch.object(fr, "_http_post", return_value=resp):
            with pytest.raises(fr.FyersUpstreamError):
                fr.refresh_fyers_access_token()

        assert "super-secret-pin" not in caplog.text
        assert "ref-secret" not in caplog.text
        delete_broker_token("fyers", user_id=None)


class TestEnsure:
    def test_does_not_call_upstream_when_access_valid(self, db, monkeypatch):
        monkeypatch.setenv("FYERS_CLIENT_ID", "cid")
        monkeypatch.setenv("FYERS_SECRET_ID", "sec")
        monkeypatch.setenv("FYERS_PIN", "1234")
        save_broker_token("fyers", "acc-valid", user_id=None, refresh_token="ref-old")
        # make access token not expired: token_timestamp now, expiry tomorrow 06:00
        from db.models import BrokerConnection
        row = db.query(BrokerConnection).filter(BrokerConnection.broker_name == "fyers").first()
        row.token_timestamp = datetime.now(timezone.utc)
        db.commit()

        import api.fyers_refresh as fr

        with patch.object(fr, "refresh_fyers_access_token") as mock_refresh:
            # patch status to connected
            with patch("api.brokers._get_fyers_status", return_value={"connected": True}):
                tok = fr.ensure_fyers_access_token()
            assert tok == "acc-valid"
            mock_refresh.assert_not_called()
        delete_broker_token("fyers", user_id=None)

    def test_concurrent_ensure_refreshes_once(self, db, monkeypatch):
        monkeypatch.setenv("FYERS_CLIENT_ID", "cid")
        monkeypatch.setenv("FYERS_SECRET_ID", "sec")
        monkeypatch.setenv("FYERS_PIN", "1234")
        save_broker_token("fyers", "acc-old", user_id=None, refresh_token="ref-old")
        from db.models import BrokerConnection
        row = db.query(BrokerConnection).filter(BrokerConnection.broker_name == "fyers").first()
        row.token_timestamp = datetime.now(timezone.utc) - timedelta(days=2)
        db.commit()

        import api.fyers_refresh as fr

        call_count = {"n": 0}

        def fake_refresh():
            call_count["n"] += 1
            # simulate save
            save_broker_token("fyers", "acc-new", user_id=None, refresh_token="ref-old")
            return "acc-new"

        with patch.object(fr, "refresh_fyers_access_token", side_effect=fake_refresh):
            import threading

            results = []

            def worker():
                try:
                    results.append(fr.ensure_fyers_access_token())
                except Exception as e:
                    results.append(e)

            threads = [threading.Thread(target=worker) for _ in range(5)]
            for t in threads:
                t.start()
            for t in threads:
                t.join()
        assert call_count["n"] == 1
        delete_broker_token("fyers", user_id=None)


class TestStatusRefreshFields:
    def test_status_reports_refresh_expiry(self, db, monkeypatch):
        monkeypatch.setenv("FYERS_CLIENT_ID", "cid")
        save_broker_token("fyers", "acc", user_id=None, refresh_token="ref")
        from db.models import BrokerConnection
        row = db.query(BrokerConnection).filter(BrokerConnection.broker_name == "fyers").first()
        row.refresh_token_timestamp = datetime.now(timezone.utc)
        db.commit()

        from api.brokers import _get_fyers_status

        status = _get_fyers_status()

        assert status["refresh_available"] is True
        assert status["refresh_expires_at"] is not None
        delete_broker_token("fyers", user_id=None)

    def test_status_reauth_required_when_refresh_expired(self, db, monkeypatch):
        save_broker_token("fyers", "acc", user_id=None, refresh_token="ref")
        from db.models import BrokerConnection
        row = db.query(BrokerConnection).filter(BrokerConnection.broker_name == "fyers").first()
        row.refresh_token_timestamp = datetime.now(timezone.utc) - timedelta(days=20)
        db.commit()

        from api.brokers import _get_fyers_status

        status = _get_fyers_status()
        assert status["refresh_available"] is False
        delete_broker_token("fyers", user_id=None)


class TestSchedulerDecision:
    def test_should_refresh_when_access_expired(self):
        from api.fyers_refresh import should_refresh_access_token

        now = datetime(2026, 12, 5, 7, 0, tzinfo=IST)
        td = {
            "access_token": "acc",
            "token_timestamp": "2026-12-04T08:00:00",
            "refresh_token": "ref",
            "refresh_token_timestamp": datetime.now(timezone.utc).isoformat(),
        }
        # token_timestamp naive treated as IST by _parse_ts? _parse_ts replaces tzinfo IST if naive
        assert should_refresh_access_token(td, now) is True

    def test_should_not_refresh_when_access_valid(self):
        from api.fyers_refresh import should_refresh_access_token

        now = datetime(2026, 12, 4, 10, 0, tzinfo=IST)
        td = {
            "access_token": "acc",
            "token_timestamp": "2026-12-04T08:00:00",
            "refresh_token": "ref",
            "refresh_token_timestamp": datetime.now(timezone.utc).isoformat(),
        }
        assert should_refresh_access_token(td, now) is False


class TestMigrationValidation:
    def test_validate_migrations(self):
        import subprocess, sys
        r = subprocess.run(
            [sys.executable, "scripts/validate_migrations.py"],
            capture_output=True,
            text=True,
        )
        assert r.returncode == 0, r.stdout + r.stderr
