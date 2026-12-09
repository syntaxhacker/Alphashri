"""Tests for notifications_api — surge POST/GET, auth, no leaked errors."""
import sys
from datetime import datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch, MagicMock

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

import config
from fastapi.testclient import TestClient
from api_server_fastapi import app
from api.auth import get_current_user

pytestmark = pytest.mark.unit


@pytest.fixture(autouse=True)
def _market_open():
    # The surge gate reads the real session clock; pin it open so payload
    # tests are not hostage to the wall clock. Closed-session tests patch
    # it back to False locally.
    with patch("api.notifications_api.is_market_open", return_value=True):
        yield


@pytest.fixture
def client():
    with TestClient(app) as c:
        yield c


@pytest.fixture
def auth_client():
    user = MagicMock()
    user.id = 1
    user.email = "qa@test.com"
    app.dependency_overrides[get_current_user] = lambda: user
    try:
        with TestClient(app) as c:
            yield c
    finally:
        app.dependency_overrides.clear()


class _FakeDedupeQuery:
    """Query fake whose first() honours the dedupe filter expressions.

    The stock MagicMock chain returns a row regardless of the filter args,
    so it cannot prove symbol/direction/cutoff construction. This fake
    evaluates each captured SQLAlchemy expression (left.key / right.value /
    operator) against the seeded rows, like the real WHERE clause would.
    """

    def __init__(self, rows):
        self._rows = rows
        self.captured_exprs = []

    def filter(self, *exprs):
        self.captured_exprs = list(exprs)
        for expr in self.captured_exprs:
            key = getattr(expr.left, "key", None)
            if key not in {"symbol", "direction", "created_at"}:
                raise AssertionError(f"fake dedupe query cannot evaluate column {key!r}")
        return self

    def _matches(self, row):
        for expr in self.captured_exprs:
            key = getattr(expr.left, "key", None)
            if key not in {"symbol", "direction", "created_at"}:
                raise AssertionError(f"fake dedupe query cannot evaluate column {key!r}")
            value = getattr(expr.right, "value", None)
            actual = getattr(row, key, None)
            op = getattr(expr.operator, "__name__", "")
            if op == "eq":
                if actual != value:
                    return False
            elif op == "ge":
                if actual is None or value is None or actual < value:
                    return False
            else:  # pragma: no cover - fail loud on an unhandled filter shape
                raise AssertionError(f"fake dedupe query cannot evaluate operator {op!r}")
        return True

    def first(self):
        for row in self._rows:
            if self._matches(row):
                return row
        return None


def _dedupe_mock_db(rows, new_id=42):
    """MagicMock DB backed by _FakeDedupeQuery; add() assigns `new_id`."""
    mock_db = MagicMock()
    query = _FakeDedupeQuery(rows)
    mock_db.query.return_value = query

    def fake_add(obj):
        obj.id = new_id

    mock_db.add.side_effect = fake_add
    return mock_db, query


class TestNotificationsApi:
    def test_post_surge_ok(self, auth_client):
        mock_db = MagicMock()
        mock_db.add.return_value = None
        mock_db.commit.return_value = None
        mock_db.close.return_value = None
        mock_db.query.return_value.filter.return_value.first.return_value = None

        def fake_add(obj):
            obj.id = 42

        mock_db.add.side_effect = fake_add
        with patch("api.notifications_api.SessionLocal", return_value=mock_db):
            r = auth_client.post("/api/notifications/surge", json={
                "symbol": "RELIANCE",
                "move_pct": 5.0,
                "direction": "up",
                "price": 100.0,
                "screener_id": "test",
                "screen_label": "Test"
            })
            assert r.status_code == 200
            data = r.json()
            assert data["status"] == "ok"
            assert data["id"] == 42
            assert data["accepted"] is True
            assert data["duplicate"] is False

    def test_post_surge_symbol_uppercase(self, auth_client):
        captured = {}
        mock_db = MagicMock()
        mock_db.query.return_value.filter.return_value.first.return_value = None

        def fake_add(obj):
            captured["symbol"] = obj.symbol
            obj.id = 1

        mock_db.add.side_effect = fake_add
        with patch("api.notifications_api.SessionLocal", return_value=mock_db):
            r = auth_client.post("/api/notifications/surge", json={
                "symbol": "tcs",
                "move_pct": 2.0,
                "direction": "up",
                "screener_id": "s1",
                "screen_label": "L1"
            })
            assert r.status_code == 200
            assert captured["symbol"] == "TCS"

    @pytest.mark.parametrize("payload", [
        # missing move_pct
        {"symbol": "INFY", "direction": "up", "screener_id": "s1", "screen_label": "L1"},
        # non-numeric move_pct
        {"symbol": "INFY", "move_pct": "not-a-number", "direction": "up", "screener_id": "s1", "screen_label": "L1"},
        # non-finite move_pct (string form; a JSON-number inf is covered by
        # the raw-body test below — httpx refuses to encode float("inf"))
        {"symbol": "INFY", "move_pct": "inf", "direction": "up", "screener_id": "s1", "screen_label": "L1"},
        # blank / missing symbol
        {"symbol": "  ", "move_pct": 3.0, "direction": "up", "screener_id": "s1", "screen_label": "L1"},
        {"move_pct": 3.0, "direction": "up", "screener_id": "s1", "screen_label": "L1"},
    ])
    def test_post_surge_invalid_payload_is_400(self, auth_client, payload):
        mock_db = MagicMock()
        with patch("api.notifications_api.SessionLocal", return_value=mock_db):
            r = auth_client.post("/api/notifications/surge", json=payload)
        assert r.status_code == 400
        mock_db.add.assert_not_called()

    def test_post_surge_nonfinite_raw_body_is_400(self, auth_client):
        # 1e999 is plain JSON text client-side but parses to inf server-side,
        # so this exercises the handler's finite check (unlike float("inf")
        # in a json= payload, which httpx rejects before sending).
        mock_db = MagicMock()
        with patch("api.notifications_api.SessionLocal", return_value=mock_db):
            r = auth_client.post(
                "/api/notifications/surge",
                content='{"symbol":"INFY","move_pct":1e999,"direction":"up","screener_id":"s1","screen_label":"L1"}',
                headers={"Content-Type": "application/json"},
            )
        assert r.status_code == 400
        assert "move_pct" in r.json()["detail"]
        mock_db.add.assert_not_called()

    def test_post_surge_market_closed_is_400(self, auth_client):
        mock_db = MagicMock()
        with patch("api.notifications_api.is_market_open", return_value=False), \
                patch("api.notifications_api.SessionLocal", return_value=mock_db):
            r = auth_client.post("/api/notifications/surge", json={
                "symbol": "INFY", "move_pct": 3.0, "direction": "up",
                "screener_id": "s1", "screen_label": "L1",
            })
        assert r.status_code == 400
        assert r.json() == {"detail": "market closed"}
        mock_db.add.assert_not_called()

    def test_post_surge_duplicate_within_5_minutes(self, auth_client):
        existing = SimpleNamespace(
            id=7, symbol="RELIANCE", direction="up",
            created_at=datetime.now(config.IST) - timedelta(minutes=1),
        )
        mock_db, query = _dedupe_mock_db([existing])
        with patch("api.notifications_api.SessionLocal", return_value=mock_db):
            r = auth_client.post("/api/notifications/surge", json={
                "symbol": "reliance", "move_pct": 5.0, "direction": "up",
                "screener_id": "s1", "screen_label": "L1",
            })
        assert r.status_code == 200
        data = r.json()
        assert data["status"] == "ok"
        assert data["accepted"] is False
        assert data["duplicate"] is True
        assert data["id"] == 7
        mock_db.add.assert_not_called()
        # The dedupe lookup is the indexed created_at window, not in-memory state.
        exprs = query.captured_exprs
        assert {getattr(e.left, "key", None) for e in exprs} == {"symbol", "direction", "created_at"}
        by_key = {getattr(e.left, "key", None): getattr(e.right, "value", None)
                  for e in query.captured_exprs}
        assert by_key["symbol"] == "RELIANCE"
        assert by_key["direction"] == "up"
        assert existing.created_at >= by_key["created_at"]

    def test_post_surge_different_symbol_is_not_duplicate(self, auth_client):
        # Existing RELIANCE/up inside the window must not dedupe a TCS/up POST:
        # the fake query only returns the row when every filter expr matches.
        existing = SimpleNamespace(
            id=7, symbol="RELIANCE", direction="up",
            created_at=datetime.now(config.IST) - timedelta(minutes=1),
        )
        mock_db, query = _dedupe_mock_db([existing])
        with patch("api.notifications_api.SessionLocal", return_value=mock_db):
            r = auth_client.post("/api/notifications/surge", json={
                "symbol": "TCS", "move_pct": 5.0, "direction": "up",
                "screener_id": "s1", "screen_label": "L1",
            })
        assert r.status_code == 200
        data = r.json()
        assert data["status"] == "ok"
        assert data["accepted"] is True
        assert data["duplicate"] is False
        assert data["id"] == 42
        mock_db.add.assert_called_once()
        by_key = {getattr(e.left, "key", None): getattr(e.right, "value", None)
                  for e in query.captured_exprs}
        assert by_key["symbol"] == "TCS"
        assert by_key["direction"] == "up"
        assert existing.created_at >= by_key["created_at"]

    def test_post_surge_different_direction_is_not_duplicate(self, auth_client):
        # Existing RELIANCE/up inside the window must not dedupe RELIANCE/down.
        existing = SimpleNamespace(
            id=7, symbol="RELIANCE", direction="up",
            created_at=datetime.now(config.IST) - timedelta(minutes=1),
        )
        mock_db, query = _dedupe_mock_db([existing])
        with patch("api.notifications_api.SessionLocal", return_value=mock_db):
            r = auth_client.post("/api/notifications/surge", json={
                "symbol": "RELIANCE", "move_pct": 5.0, "direction": "down",
                "screener_id": "s1", "screen_label": "L1",
            })
        assert r.status_code == 200
        data = r.json()
        assert data["status"] == "ok"
        assert data["accepted"] is True
        assert data["duplicate"] is False
        assert data["id"] == 42
        mock_db.add.assert_called_once()
        by_key = {getattr(e.left, "key", None): getattr(e.right, "value", None)
                  for e in query.captured_exprs}
        assert by_key["symbol"] == "RELIANCE"
        assert by_key["direction"] == "down"
        assert existing.created_at >= by_key["created_at"]

    def test_post_surge_same_symbol_direction_after_window_is_accepted(self, auth_client):
        # Same symbol+direction but created 6 min ago (past the 5-min cutoff):
        # the fake returns the row only when created_at >= the cutoff expr.
        existing = SimpleNamespace(
            id=7, symbol="RELIANCE", direction="up",
            created_at=datetime.now(config.IST) - timedelta(minutes=6),
        )
        mock_db, query = _dedupe_mock_db([existing])
        with patch("api.notifications_api.SessionLocal", return_value=mock_db):
            r = auth_client.post("/api/notifications/surge", json={
                "symbol": "reliance", "move_pct": 5.0, "direction": "up",
                "screener_id": "s1", "screen_label": "L1",
            })
        assert r.status_code == 200
        data = r.json()
        assert data["status"] == "ok"
        assert data["accepted"] is True
        assert data["duplicate"] is False
        assert data["id"] == 42
        mock_db.add.assert_called_once()
        by_key = {getattr(e.left, "key", None): getattr(e.right, "value", None)
                  for e in query.captured_exprs}
        assert by_key["symbol"] == "RELIANCE"
        assert by_key["direction"] == "up"
        # The seeded row really is outside the handler's captured window.
        assert existing.created_at < by_key["created_at"]

    def test_get_surges_pagination(self, auth_client):
        e1 = MagicMock()
        e1.to_dict.return_value = {"symbol": "A", "id": 1}
        e2 = MagicMock()
        e2.to_dict.return_value = {"symbol": "B", "id": 2}
        mock_db = MagicMock()
        mock_query = MagicMock()
        mock_db.query.return_value = mock_query
        mock_query.count.return_value = 2
        mock_query.filter.return_value.count.return_value = 2
        mock_query.order_by.return_value.offset.return_value.limit.return_value.all.return_value = [e1, e2]
        with patch("api.notifications_api.SessionLocal", return_value=mock_db):
            r = auth_client.get("/api/notifications/surge?limit=10&offset=0")
            assert r.status_code == 200
            data = r.json()
            assert data["total"] == 2
            assert data["today_count"] == 2
            assert len(data["events"]) == 2
            assert data["limit"] == 10

    def test_get_surges_bounded_today_count(self, auth_client):
        """The bell must receive today's count, never the 7094 all-time rows."""
        mock_db = MagicMock()
        mock_query = MagicMock()
        mock_db.query.return_value = mock_query
        mock_query.count.return_value = 7094
        mock_query.filter.return_value.count.return_value = 3
        mock_query.order_by.return_value.offset.return_value.limit.return_value.all.return_value = []
        with patch("api.notifications_api.SessionLocal", return_value=mock_db):
            r = auth_client.get("/api/notifications/surge?limit=1&offset=0")
            assert r.status_code == 200
            data = r.json()
            assert data["total"] == 7094
            assert data["today_count"] == 3
            # A bounded query was actually issued against created_at.
            assert mock_query.filter.called
            expr = mock_query.filter.call_args.args[0]
            assert getattr(expr.left, "key", None) == "created_at"

    def test_post_surge_requires_auth(self, client):
        r = client.post("/api/notifications/surge", json={
            "symbol": "INFY",
            "move_pct": 3.0,
            "direction": "up",
            "screener_id": "s1",
            "screen_label": "L1",
        })
        assert r.status_code == 401

    def test_get_surges_requires_auth(self, client):
        assert client.get("/api/notifications/surge").status_code == 401

    def test_post_surge_does_not_leak_exception_detail(self, auth_client):
        mock_db = MagicMock()
        mock_db.query.return_value.filter.return_value.first.return_value = None
        mock_db.commit.side_effect = RuntimeError("disk I/O error: /srv/secret/path.db")
        with patch("api.notifications_api.SessionLocal", return_value=mock_db):
            r = auth_client.post("/api/notifications/surge", json={
                "symbol": "INFY",
                "move_pct": 3.0,
                "direction": "up",
                "screener_id": "s1",
                "screen_label": "L1",
            })
        assert r.status_code == 200
        data = r.json()
        assert data["status"] == "error"
        assert "secret" not in data["detail"]
        assert "disk I/O error" not in data["detail"]
        assert mock_db.rollback.called
        assert mock_db.close.called

    def test_handlers_are_sync_so_fastapi_uses_the_worker_pool(self):
        from api import notifications_api

        assert not __import__("inspect").iscoroutinefunction(notifications_api.record_surge)
        assert not __import__("inspect").iscoroutinefunction(notifications_api.get_surges)

    def test_no_hardcoded_secrets(self):
        text = Path(ROOT / "api" / "notifications_api.py").read_text()
        assert "sk-" not in text.lower()
