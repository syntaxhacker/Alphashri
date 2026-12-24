"""Admin 52W range routes: auth, concurrency guards, validation and cache clear.

The happy paths live in ``tests/api/test_admin.py``. This file pins the
protected-route edges (401/403/409/422), the stale-job reset and what
``clear_db=true`` actually wipes.
"""

from __future__ import annotations

from datetime import datetime, timedelta

import pytest
from sqlalchemy.orm import sessionmaker

from api.auth import create_access_token
from config import IST
from db.models import User
from db.models.level_book import StockLevelBook

pytestmark = pytest.mark.unit

ROUTES = (
    ("get", "/api/admin/levels/status"),
    ("post", "/api/admin/levels/run"),
    ("delete", "/api/admin/levels/cache"),
    ("post", "/api/admin/release-sync"),
)


@pytest.fixture
def admin_headers(db):
    admin = User(
        email="admin52w@example.com",
        hashed_password="not-used-by-token-auth",
        display_name="52W Admin",
        is_active=True,
        is_admin=True,
    )
    db.add(admin)
    db.commit()
    db.refresh(admin)
    token, _ = create_access_token(admin.id)
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def user_headers(db):
    user = User(
        email="user52w@example.com",
        hashed_password="not-used-by-token-auth",
        display_name="52W User",
        is_active=True,
        is_admin=False,
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    token, _ = create_access_token(user.id)
    return {"Authorization": f"Bearer {token}"}


def _running_job(age: timedelta = timedelta(seconds=5)) -> dict:
    return {
        "status": "running",
        "updated_at": (datetime.now(IST) - age).isoformat(),
        "message": "Processing",
    }


@pytest.mark.parametrize("method, path", ROUTES)
def test_52w_admin_routes_require_authentication(client, method, path):
    response = getattr(client, method)(path)
    assert response.status_code == 401


@pytest.mark.parametrize(
    "method, path",
    [
        ("post", "/api/admin/levels/run"),
        ("delete", "/api/admin/levels/cache"),
    ],
)
def test_52w_mutating_routes_reject_non_admin(client, user_headers, method, path):
    response = getattr(client, method)(path, headers=user_headers)
    assert response.status_code == 403


def test_run_is_409_while_a_fresh_job_is_running(client, admin_headers, monkeypatch):
    monkeypatch.setattr("trading.week52.job.get_job_status", lambda: _running_job())
    monkeypatch.setattr(
        "api.admin_routes._run_52w_batch_subprocess",
        lambda *a, **k: (_ for _ in ()).throw(AssertionError("must not start")),
    )

    response = client.post("/api/admin/levels/run", headers=admin_headers, json={})

    assert response.status_code == 409
    assert "already running" in response.json()["detail"]


def test_cache_clear_is_409_while_a_fresh_job_is_running(client, admin_headers, monkeypatch):
    monkeypatch.setattr("trading.week52.job.get_job_status", lambda: _running_job())
    monkeypatch.setattr(
        "api.admin_routes.clear_52w_range_data",
        lambda **k: (_ for _ in ()).throw(AssertionError("must not clear")),
    )

    response = client.delete("/api/admin/levels/cache", headers=admin_headers)

    assert response.status_code == 409


def test_stale_running_job_is_reset_instead_of_blocking(client, admin_headers, monkeypatch):
    reset: list[str] = []
    started: list[tuple] = []
    monkeypatch.setattr(
        "trading.week52.job.get_job_status",
        lambda: _running_job(age=timedelta(days=2)),
    )
    monkeypatch.setattr("trading.week52.job.fail_job", lambda message: reset.append(message))
    monkeypatch.setattr(
        "api.admin_routes._run_52w_batch_subprocess",
        lambda *args: started.append(args),
    )

    response = client.post("/api/admin/levels/run", headers=admin_headers, json={})

    assert response.status_code == 200
    assert reset and "stale" in reset[0]
    assert started == [(True, True, 0)]


def test_full_refresh_disables_skip_existing(client, admin_headers, monkeypatch):
    calls: list[tuple] = []
    monkeypatch.setattr("trading.week52.job.get_job_status", lambda: None)
    monkeypatch.setattr(
        "api.admin_routes._run_52w_batch_subprocess",
        lambda *args: calls.append(args),
    )

    response = client.post(
        "/api/admin/levels/run",
        headers=admin_headers,
        json={"full_refresh": True, "skip_existing": True, "redis": False, "limit": 5},
    )

    assert response.status_code == 200
    assert calls == [(False, False, 5)]
    assert response.json()["options"]["full_refresh"] is True


def test_run_body_rejects_a_non_integer_limit(client, admin_headers):
    response = client.post(
        "/api/admin/levels/run", headers=admin_headers, json={"limit": "many"}
    )
    assert response.status_code == 422


def test_cache_clear_with_clear_db_reports_the_full_refresh(client, admin_headers, monkeypatch):
    calls: list[bool] = []
    monkeypatch.setattr("trading.week52.job.get_job_status", lambda: None)
    monkeypatch.setattr(
        "api.admin_routes.clear_52w_range_data",
        lambda *, clear_db: calls.append(clear_db)
        or {
            "redis_keys_deleted": 1,
            "db_rows_deleted": 2,
            "screener_cache_keys_deleted": 0,
            "clear_db": clear_db,
        },
    )

    response = client.delete(
        "/api/admin/levels/cache?clear_db=true", headers=admin_headers
    )

    assert response.status_code == 200
    assert calls == [True]
    assert "Full refresh" in response.json()["message"]


def test_clear_db_nulls_the_range_columns_and_counts_rows(test_engine, monkeypatch):
    from api.admin_routes import clear_52w_range_data

    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_engine)
    monkeypatch.setattr("db.database.SessionLocal", factory)
    monkeypatch.setattr("cache.redis_client.invalidate_52w_range_cache", lambda: 3)
    monkeypatch.setattr("cache.redis_client.invalidate_screener_cache", lambda: 1)
    monkeypatch.setattr("cache.redis_client.cache_delete", lambda key: True)

    session = factory()
    try:
        session.add_all(
            [
                StockLevelBook(
                    symbol="AAA", timeframe="1D", as_of="2026-12-04",
                    high_52w=120.0, low_52w=80.0, close_52w=100.0,
                    days_ago_52w=3, high_touches_52w=4,
                    high_last_touch_52w="2026-11-28", source_hash="h1",
                ),
                StockLevelBook(symbol="BBB", timeframe="1D", as_of="2026-12-04"),
            ]
        )
        session.commit()
    finally:
        session.close()

    result = clear_52w_range_data(clear_db=True)

    assert result == {
        "redis_keys_deleted": 3,
        "db_rows_deleted": 1,
        "screener_cache_keys_deleted": 1,
        "clear_db": True,
    }
    session = factory()
    try:
        row = session.query(StockLevelBook).filter_by(symbol="AAA").one()
        assert row.high_52w is None
        assert row.low_52w is None
        assert row.close_52w is None
        assert row.days_ago_52w is None
        # Documented scope: only the four range columns are cleared. Touch
        # history is owned by the LevelBook snapshot import, which rewrites it.
        assert row.high_touches_52w == 4
        assert row.high_last_touch_52w == "2026-11-28"
    finally:
        session.close()


def test_db_stats_never_reports_more_than_full_coverage(test_engine, monkeypatch):
    from api.admin_routes import _52w_range_db_stats

    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_engine)
    monkeypatch.setattr("db.database.SessionLocal", factory)
    monkeypatch.setattr("api.admin_routes._EXPECTED_NSE_EQ", 1)

    session = factory()
    try:
        session.add_all(
            [
                StockLevelBook(
                    symbol="AAA", timeframe="1D", as_of="2026-12-04",
                    high_52w=120.0, low_52w=80.0, close_52w=100.0,
                ),
                StockLevelBook(
                    symbol="BBB", timeframe="1D", as_of="2026-12-04",
                    high_52w=220.0, low_52w=180.0, close_52w=200.0,
                ),
            ]
        )
        session.commit()
    finally:
        session.close()

    stats = _52w_range_db_stats()

    assert stats["db_row_count"] == 2
    assert stats["expected_universe"] == 2
    assert stats["coverage_pct"] == 100.0


def test_db_stats_empty_table_is_zero_not_a_fake_percentage(test_engine, monkeypatch):
    from api.admin_routes import _52w_range_db_stats

    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_engine)
    monkeypatch.setattr("db.database.SessionLocal", factory)

    stats = _52w_range_db_stats()

    assert stats == {
        "db_row_count": 0,
        "db_latest_updated_at": None,
        "expected_universe": 2466,
        "coverage_pct": 0.0,
    }


def test_run_is_single_flight_under_concurrency(monkeypatch):
    """Two concurrent starts must not both pass the idle check.

    The child writes the "running" status only after Popen, so the check and
    the spawn are serialised by ``_52W_START_LOCK``: while the first request is
    inside the (blocked) spawn, the second must not even re-check, and once the
    lock is released it sees the running job and gets a 409.
    """
    import asyncio
    import threading
    from types import SimpleNamespace

    from fastapi import HTTPException

    from api.admin_routes import Run52wRangeRequest, run_52w_range_batch

    entered = threading.Event()
    release = threading.Event()
    state = {"running": False, "starts": 0, "checks": 0}

    def fake_blocking():
        state["checks"] += 1
        return {"status": "running"} if state["running"] else None

    def fake_run(*args, **kwargs):
        state["starts"] += 1
        state["running"] = True
        entered.set()
        assert release.wait(5), "test never released the fake batch"

    monkeypatch.setattr("api.admin_routes._blocking_52w_job", fake_blocking)
    monkeypatch.setattr("api.admin_routes._run_52w_batch_subprocess", fake_run)

    async def scenario():
        admin = SimpleNamespace(is_admin=True)
        first = asyncio.create_task(run_52w_range_batch(Run52wRangeRequest(), admin))
        while not entered.is_set():
            await asyncio.sleep(0.01)
        second = asyncio.create_task(run_52w_range_batch(Run52wRangeRequest(), admin))
        await asyncio.sleep(0.1)
        # The second request is waiting on the lock: it has not checked yet.
        assert state["checks"] == 1
        release.set()
        return await asyncio.gather(first, second, return_exceptions=True)

    results = asyncio.run(scenario())

    assert state["starts"] == 1
    assert results[0]["status"] == "started"
    assert isinstance(results[1], HTTPException)
    assert results[1].status_code == 409
