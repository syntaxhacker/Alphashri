"""History detail/delete ownership auth tests (G19).

Pins that GET/DELETE /api/backtest/history/{uuid} require a bearer user,
scope the DB query and cache key to that user, and never serve the legacy
shared cache key. Handlers open their own ``SessionLocal`` at call time, so
the factory is redirected to the in-memory test session (SharedSession
proxy, close() is a no-op) — the real DB file is never touched.
"""

import sys
from pathlib import Path

import pytest
from sqlalchemy.orm import Session

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from db import database as db_module
from db.models import BacktestResult, User
from tests.helpers.shared_session import SharedSession as _SharedSession

pytestmark = pytest.mark.unit

OWNER_UUID = "11111111-1111-4111-8111-111111111111"
OTHER_UUID = "22222222-2222-4222-8222-222222222222"
UNKNOWN_UUID = "99999999-9999-4999-8999-999999999999"


def _detail_key(user_id, uuid):
    return f"backtest:{user_id}:history:detail:{uuid}"


def _legacy_key(uuid):
    return f"backtest:detail:{uuid}"


def _list_key(user_id):
    return f"backtest:{user_id}:history:list"


@pytest.fixture(autouse=True)
def _history_helpers_use_test_db(db: Session, monkeypatch):
    monkeypatch.setattr(
        db_module,
        "SessionLocal",
        lambda *args, **kwargs: _SharedSession(db),
    )


class _FakeCache:
    def __init__(self):
        self.store = {}
        self.get_calls = []
        self.set_calls = []
        self.delete_calls = []

    def get(self, key):
        self.get_calls.append(key)
        return self.store.get(key)

    def set(self, key, value, ttl=None):
        self.set_calls.append((key, value, ttl))
        self.store[key] = value
        return True

    def delete(self, key):
        self.delete_calls.append(key)
        self.store.pop(key, None)
        return True


@pytest.fixture
def fake_cache(monkeypatch):
    import cache.redis_client as rc

    fake = _FakeCache()
    monkeypatch.setattr(rc, "cache_get", fake.get)
    monkeypatch.setattr(rc, "cache_set", fake.set)
    monkeypatch.setattr(rc, "cache_delete", fake.delete)
    return fake


@pytest.fixture
def other_client(auth_client, db: Session):
    """Same TestClient as auth_client, but get_current_user returns user 2."""
    from api.auth import get_current_user
    from api_server_fastapi import app

    user2 = db.query(User).filter(User.id == 2).first()
    if user2 is None:
        user2 = User(
            id=2,
            email="other@example.com",
            hashed_password="hashed",
            display_name="Other User",
            is_active=True,
        )
        db.add(user2)
        db.commit()
        db.refresh(user2)

    app.dependency_overrides[get_current_user] = lambda: user2
    return auth_client


def _ensure_user(db: Session, user_id: int, email: str) -> User:
    user = db.query(User).filter(User.id == user_id).first()
    if user is None:
        user = User(
            id=user_id,
            email=email,
            hashed_password="hashed",
            display_name=f"User {user_id}",
            is_active=True,
        )
        db.add(user)
        db.commit()
        db.refresh(user)
    return user


def _seed_result(db: Session, user_id: int, uuid: str, marker: str) -> BacktestResult:
    row = BacktestResult(
        uuid=uuid,
        user_id=user_id,
        strategy_id="orb",
        strategy_name="ORB",
        parameters='{"days": 90}',
        symbols=f'["{marker}"]',
        results_json=f'{{"marker": "{marker}"}}',
        totals_json='{"trades": 1}',
        chart_data_json='{"marker_chart": true}',
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return row


@pytest.fixture
def seeded(db: Session):
    """Owner (id=1) and other (id=2) users, each with one saved backtest."""
    _ensure_user(db, 1, "test@example.com")
    _ensure_user(db, 2, "other@example.com")
    _seed_result(db, 1, OWNER_UUID, "owner-symbol")
    _seed_result(db, 2, OTHER_UUID, "other-symbol")
    return {"owner_uuid": OWNER_UUID, "other_uuid": OTHER_UUID}


class TestHistoryDetailAuth:
    def test_t1_no_token_cold_cache_401_before_cache(self, client, seeded, fake_cache):
        resp = client.get(f"/api/backtest/history/{OWNER_UUID}")
        assert resp.status_code == 401
        assert fake_cache.get_calls == []

        resp = client.get(
            f"/api/backtest/history/{OWNER_UUID}",
            headers={"Authorization": "Bearer invalid.token.string"},
        )
        assert resp.status_code == 401
        assert fake_cache.get_calls == []

    def test_t2_no_token_warm_legacy_key_401_before_cache(self, client, seeded, fake_cache):
        fake_cache.store[_legacy_key(OWNER_UUID)] = {
            "id": OWNER_UUID,
            "user_id": 1,
            "results": {"marker": "legacy-secret"},
        }
        resp = client.get(f"/api/backtest/history/{OWNER_UUID}")
        assert resp.status_code == 401
        assert "legacy-secret" not in resp.text
        # 401 comes from the dependency, before the body ever reads cache.
        assert fake_cache.get_calls == []

    def test_t3_non_owner_cold_cache_404(self, other_client, seeded, fake_cache):
        resp = other_client.get(f"/api/backtest/history/{OWNER_UUID}")
        assert resp.status_code == 404
        assert resp.json() == {"detail": "Backtest not found"}
        assert "owner-symbol" not in resp.text

        unknown = other_client.get(f"/api/backtest/history/{UNKNOWN_UUID}")
        assert unknown.status_code == 404
        assert unknown.json() == resp.json()

    def test_t4_non_owner_warm_owner_key_404(self, other_client, seeded, fake_cache):
        fake_cache.store[_detail_key(1, OWNER_UUID)] = {
            "id": OWNER_UUID,
            "user_id": 1,
            "results": {"marker": "owner-secret"},
        }
        resp = other_client.get(f"/api/backtest/history/{OWNER_UUID}")
        assert resp.status_code == 404
        assert resp.json() == {"detail": "Backtest not found"}
        assert "owner-secret" not in resp.text
        # Only the caller's own namespace is consulted — never owner's or legacy.
        assert fake_cache.get_calls == [_detail_key(2, OWNER_UUID)]

    def test_t5_owner_cold_cache_200_and_per_user_cache_set(self, auth_client, seeded, fake_cache):
        resp = auth_client.get(f"/api/backtest/history/{OWNER_UUID}")
        assert resp.status_code == 200
        body = resp.json()
        assert body["id"] == OWNER_UUID
        assert body["user_id"] == 1
        assert body["results"] == {"marker": "owner-symbol"}
        assert fake_cache.set_calls == [
            (_detail_key(1, OWNER_UUID), body, 300)
        ]

    def test_t6_owner_warm_own_key_served_without_handler(self, auth_client, seeded, fake_cache, monkeypatch):
        cached = {"id": OWNER_UUID, "user_id": 1, "results": {"marker": "cached"}}
        fake_cache.store[_detail_key(1, OWNER_UUID)] = cached

        import api.backtest_routes as routes

        calls = []

        def _exploding_handler(uuid, user_id):
            calls.append((uuid, user_id))
            raise AssertionError("DB handler must not run on a warm-cache hit")

        monkeypatch.setattr(routes, "get_backtest_history_details", _exploding_handler)

        resp = auth_client.get(f"/api/backtest/history/{OWNER_UUID}")
        assert resp.status_code == 200
        assert resp.json() == cached
        assert calls == []

    def test_t7_handler_scopes_by_user(self, seeded, db: Session):
        from backtest.api import get_backtest_history_details

        owner = get_backtest_history_details(OWNER_UUID, 1)
        assert owner is not None
        assert owner["id"] == OWNER_UUID
        assert owner["user_id"] == 1
        assert owner["results"] == {"marker": "owner-symbol"}

        assert get_backtest_history_details(OWNER_UUID, 2) is None
        assert get_backtest_history_details(UNKNOWN_UUID, 1) is None

    def test_t8_delete_non_owner_404_row_survives(self, other_client, seeded, fake_cache, db: Session):
        resp = other_client.delete(f"/api/backtest/history/{OWNER_UUID}")
        assert resp.status_code == 404
        assert resp.json() == {"detail": "Backtest not found or could not be deleted"}
        assert fake_cache.delete_calls == []

        row = db.query(BacktestResult).filter(BacktestResult.uuid == OWNER_UUID).first()
        assert row is not None
        assert row.user_id == 1

    def test_t9_delete_owner_200_row_gone_and_keys_invalidated(
        self, auth_client, seeded, fake_cache, db: Session
    ):
        fake_cache.store[_detail_key(1, OWNER_UUID)] = {"id": OWNER_UUID}
        fake_cache.store[_legacy_key(OWNER_UUID)] = {"id": OWNER_UUID}
        fake_cache.store[_list_key(1)] = {"history": []}

        resp = auth_client.delete(f"/api/backtest/history/{OWNER_UUID}")
        assert resp.status_code == 200
        assert resp.json() == {"status": "success"}

        assert db.query(BacktestResult).filter(BacktestResult.uuid == OWNER_UUID).first() is None
        assert set(fake_cache.delete_calls) == {
            _detail_key(1, OWNER_UUID),
            _legacy_key(OWNER_UUID),
            _list_key(1),
        }
        assert _detail_key(1, OWNER_UUID) not in fake_cache.store
        assert _legacy_key(OWNER_UUID) not in fake_cache.store
        assert _list_key(1) not in fake_cache.store

    def test_t10_list_user_scoped_and_unknown_uuid_404(self, auth_client, seeded, fake_cache):
        resp = auth_client.get("/api/backtest/history")
        assert resp.status_code == 200
        ids = [item["id"] for item in resp.json()["history"]]
        assert ids == [OWNER_UUID]

        unknown = auth_client.get(f"/api/backtest/history/{UNKNOWN_UUID}")
        assert unknown.status_code == 404
        assert unknown.json() == {"detail": "Backtest not found"}
