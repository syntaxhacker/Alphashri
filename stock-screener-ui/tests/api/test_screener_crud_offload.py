"""
Screener CRUD routes do synchronous SQLite I/O.

FastAPI runs `def` endpoints on the anyio worker pool, but an `async def`
endpoint that calls blocking SQLAlchemy directly holds the event loop for the
whole query. This file pins the dispatch: a slow screener query must not delay
an unrelated /health request on the same loop.
"""

import asyncio
import sys
import time
from pathlib import Path

import httpx
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from api.auth import get_current_user
from api_server_fastapi import app
from db.models import User

pytestmark = pytest.mark.unit

# Long enough to stand out from scheduler noise, short enough to keep the suite fast.
BLOCK_MS = 250


class _StubQuery:
    def filter(self, *args, **kwargs):
        return self

    def all(self):
        return []


class _StubSession:
    """Stand-in for SessionLocal(): query() blocks like a held SQLite lock."""

    queried = 0

    def query(self, *args, **kwargs):
        _StubSession.queried += 1
        time.sleep(BLOCK_MS / 1000)
        return _StubQuery()

    def close(self):
        return None


@pytest.fixture
def stubbed_screener(monkeypatch):
    import api_server_fastapi as api

    _StubSession.queried = 0
    # `_lazy` returns the module global when set, so this replaces the real
    # SessionLocal (which would open db/alphashri.db) for the route.
    monkeypatch.setattr(api, "SessionLocal", lambda: _StubSession(), raising=False)
    app.dependency_overrides[get_current_user] = lambda: User(
        id=1, email="threadpool@example.com", hashed_password="x", is_active=True
    )
    try:
        yield
    finally:
        app.dependency_overrides.pop(get_current_user, None)


async def test_slow_screener_query_does_not_block_the_event_loop(stubbed_screener):
    # A 10ms ticker is the event-loop liveness probe: while a request blocks
    # the loop, no tick can run and the gap equals the block length. This does
    # not depend on when the request reaches the blocking call.
    ticks: list[float] = []
    stop = False

    async def tick() -> None:
        while not stop:
            ticks.append(time.perf_counter())
            await asyncio.sleep(0.01)

    ticker = asyncio.create_task(tick())
    transport = httpx.ASGITransport(app=app)
    try:
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            screener = await client.get("/api/screeners")
            await asyncio.sleep(0.02)  # collect a tick after the request settles
    finally:
        stop = True
        ticker.cancel()
        try:
            await ticker
        except asyncio.CancelledError:
            pass

    assert screener.status_code == 200
    assert _StubSession.queried == 1
    gaps = [later - earlier for earlier, later in zip(ticks, ticks[1:])]
    longest = max(gaps) if gaps else 0.0
    assert longest < BLOCK_MS / 2000, (
        f"event loop stalled {longest * 1000:.0f}ms behind a blocking route"
    )


def test_all_screener_crud_routes_are_worker_pool_dispatched():
    """Every screener CRUD handler does sync DB I/O, so none may be `async def`."""
    import inspect

    wanted = {
        ("/api/screeners", "GET"),
        ("/api/screeners", "POST"),
        ("/api/screeners/{screener_id}", "PUT"),
        ("/api/screeners/{screener_id}", "DELETE"),
    }
    seen = set()
    for route in app.routes:
        path = getattr(route, "path", "")
        for method in (getattr(route, "methods", set()) or set()) & {"GET", "POST", "PUT", "DELETE"}:
            if (path, method) not in wanted:
                continue
            endpoint = route.endpoint
            assert not inspect.iscoroutinefunction(endpoint), (
                f"{method} {path} ({endpoint.__name__}) is async but does blocking I/O"
            )
            seen.add((path, method))
    assert seen == wanted


@pytest.fixture
def screener_db(db, monkeypatch):
    """Bind the saved-screeners routes' own SessionLocal to the test database."""
    from sqlalchemy.orm import sessionmaker

    TestSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=db.get_bind())
    monkeypatch.setattr("api_server_fastapi.SessionLocal", TestSessionLocal)
    return db


def test_crud_status_codes_envelope_and_shape_are_unchanged(auth_client, screener_db):
    """Worker-pool dispatch must not change the HTTP contract of the CRUD set."""
    listed = auth_client.get("/api/screeners")
    assert listed.status_code == 200
    assert set(listed.json()) == {"default", "screeners", "legacy_52w_sections"}

    created = auth_client.post(
        "/api/screeners", json={"name": "Parity", "description": "round trip"}
    )
    assert created.status_code == 200
    body = created.json()
    assert body["name"] == "Parity"
    assert body["source"] == "user"
    assert body["label"] == "Parity"
    screener_id = body["id"]

    updated = auth_client.put(
        f"/api/screeners/{screener_id}", json={"name": "Parity 2"}
    )
    assert updated.status_code == 200
    assert updated.json()["name"] == "Parity 2"

    # Missing row: the same 404 envelope as before (legacy string detail).
    missing = auth_client.put("/api/screeners/999999", json={"name": "x"})
    assert missing.status_code == 404
    assert missing.json() == {"detail": "Screener not found"}

    deleted = auth_client.delete(f"/api/screeners/{screener_id}")
    assert deleted.status_code == 200
    assert deleted.json() == {"deleted": True, "id": screener_id}

    missing_delete = auth_client.delete("/api/screeners/999999")
    assert missing_delete.status_code == 404
    assert missing_delete.json() == {"detail": "Screener not found"}


def test_screener_crud_still_requires_auth(client):
    response = client.get("/api/screeners")
    assert response.status_code == 401
    assert response.headers["www-authenticate"].startswith("Bearer")
    assert response.json() == {"detail": "Not authenticated"}
