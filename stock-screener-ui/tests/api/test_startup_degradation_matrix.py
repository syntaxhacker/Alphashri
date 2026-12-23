"""Startup degradation matrix: the app starts and stays honest when optional
resources are missing.

Every scenario runs the real ``lifespan`` in an isolated instance against the
scratch SQLite database from ``DATABASE_URL`` (CI: ``sqlite:///./test.db`` with
``SKIP_ALEMBIC=1``) and tmp directories, with the optional resources absent:
empty instruments table, no TradingView cookies, no Upstox token, no Fyers
token, no Redis, a read-only data directory and a missing candle-cache dir.

For each resource this module asserts the same invariants:

* startup succeeds (the lifespan enters, no crash),
* ``/api/health`` is 200,
* the affected route answers a structured status -- never a 500 traceback and
  never a hang,
* the live pattern loop reports an honest pause reason when it cannot make
  progress instead of looking healthy,
* nothing is created corrupt (cache writes are atomic and readable, the
  database still passes ``integrity_check``).
"""

import asyncio
import json
import os
import sqlite3
from pathlib import Path
from types import SimpleNamespace

import bcrypt
import pandas as pd
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import api_server_fastapi as mod
from api_server_fastapi import app
from db.database import Base

pytestmark = pytest.mark.unit

_UI_DIR = Path(__file__).resolve().parents[2]
_SHIPPED_DB = _UI_DIR / "db" / "alphashri.db"


def _is_scratch_db() -> bool:
    """Never run the real lifespan against the shipped user database."""
    import db.database as database

    path = database.engine.url.database
    if not path or path == ":memory:":
        return True
    return Path(path).resolve() != _SHIPPED_DB.resolve()


def _fixture_hash(password: str) -> str:
    """Fixture-only bcrypt hash at cost 4 (production hashing is untouched)."""
    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt(rounds=4)).decode("utf-8")


@pytest.fixture
def degraded_runtime(monkeypatch):
    """Real lifespan with every external edge stubbed and optional resources absent."""
    if not _is_scratch_db():
        pytest.skip("needs a scratch DATABASE_URL (CI sets sqlite:///./test.db)")

    monkeypatch.setenv("SKIP_ALEMBIC", "1")
    monkeypatch.delenv("CI_MODE", raising=False)
    monkeypatch.setenv("REDIS_DISABLED", "1")
    monkeypatch.setenv("NOTIFIER_ENABLED", "0")
    monkeypatch.setenv("PATTERN_LIVE_ENABLED", "0")
    monkeypatch.setenv("TOUCH_RECORDER_ENABLED", "0")
    monkeypatch.setenv("DB_BACKUP_ENABLED", "0")
    monkeypatch.setenv("RELEASE_SYNC_ENABLED", "0")
    for name in ("TRADINGVIEW_COOKIES", "TV_COOKIES", "UPSTOX_ANALYTICS_TOKEN", "FYERS_ACCESS_TOKEN"):
        monkeypatch.delenv(name, raising=False)

    import db.models  # noqa: F401 - register every model on the metadata
    import db.database as database
    import trading.utils as trading_utils
    import api.fyers_refresh as fyers_refresh
    import cache.redis_client as redis_client
    import api.news.news_poller as news_poller
    from api.tv.auth import clear_tv_cookie_cache

    try:
        database.Base.metadata.create_all(bind=database.engine)
    except OperationalError:
        # Another xdist worker may have created the shared scratch schema
        # between our existence check and CREATE TABLE; it exists either way.
        pass

    async def _idle():
        await asyncio.sleep(3600)

    # No broker token is stored: the Fyers ensure/refresh path fails fast with a
    # typed error instead of touching the network (or a developer's real token).
    monkeypatch.setattr(db.models, "get_shared_broker_token", lambda *a, **k: None)
    monkeypatch.setattr(fyers_refresh, "get_shared_broker_token", lambda *a, **k: None)
    monkeypatch.setattr(trading_utils, "is_market_open", lambda: False)
    monkeypatch.setattr(trading_utils, "is_derivatives_open", lambda: False)
    monkeypatch.setattr(mod, "_is_market_hours", lambda: False)
    monkeypatch.setattr(mod, "_init_news_runtime", lambda: None)
    monkeypatch.setattr(mod, "_maybe_prebuild_connections", lambda: False)
    monkeypatch.setattr(news_poller, "news_poller_task", _idle)
    monkeypatch.setattr(news_poller, "news_startup_prefetch", _idle)

    # No Redis is running: the real short-circuit must hold, and a stale client
    # from another test must not leak in.
    redis_client.close_redis()
    clear_tv_cookie_cache()
    yield
    redis_client.close_redis()


@pytest.fixture
def client(degraded_runtime):
    """TestClient that runs the real lifespan (startup + shutdown) once."""
    with TestClient(app, raise_server_exceptions=False) as test_client:
        yield test_client


@pytest.fixture
def auth_override():
    """Authenticated user for routes that require one (never real credentials)."""
    from api.auth import get_current_user

    fake_user = SimpleNamespace(
        id=1,
        email="matrix@test.com",
        display_name="Matrix",
        is_active=True,
        is_admin=True,
    )
    app.dependency_overrides[get_current_user] = lambda: fake_user
    try:
        yield fake_user
    finally:
        app.dependency_overrides.pop(get_current_user, None)


@pytest.fixture
def empty_instruments(monkeypatch, tmp_path):
    """An instruments table with no rows and no instruments JSON to fall back to."""
    import api.symbols as symbols
    from db.models import Instrument

    empty_engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Instrument.__table__.create(bind=empty_engine)
    monkeypatch.setattr(symbols, "SessionLocal", sessionmaker(bind=empty_engine))
    monkeypatch.setattr(symbols, "_instruments_json_path", lambda: tmp_path / "no-instruments.json")
    monkeypatch.setattr(symbols, "_instruments_cache", [])
    monkeypatch.setattr(symbols, "_instruments_loaded", False)
    monkeypatch.setattr(symbols, "_local_index", {"source": None, "rows": []})
    monkeypatch.setattr(symbols, "_FNO_CACHE", {"source": None, "ts": 0.0, "symbols": frozenset()})
    monkeypatch.setattr(mod, "_instruments_cache", [])
    monkeypatch.setattr(mod, "_instruments_loaded", False)
    yield empty_engine
    empty_engine.dispose()


@pytest.fixture
def read_only_data_dir(monkeypatch, tmp_path):
    """Point the app's SessionLocal at a database in a read-only directory.

    A private database is used on purpose: chmod'ing the shared scratch DB would
    break every other xdist worker. ``get_db`` resolves ``SessionLocal`` from
    ``db.database`` at call time, so patching the module global covers the
    routes (the same failure the real data dir produces).
    """
    if os.geteuid() == 0:
        pytest.skip("file permission checks do not apply to root")

    import db.database as database
    from db.models import User
    from db.database import _attach_sqlite_pragmas

    data_dir = tmp_path / "data"
    data_dir.mkdir()
    db_path = data_dir / "app.db"
    engine = create_engine(f"sqlite:///{db_path}", connect_args={"check_same_thread": False})
    _attach_sqlite_pragmas(engine)
    Base.metadata.create_all(bind=engine)
    Session = sessionmaker(bind=engine)
    with Session() as session:
        session.add(
            User(
                email="readonly@test.com",
                hashed_password=_fixture_hash("pw123456"),
                display_name="Read Only",
                is_active=True,
            )
        )
        session.commit()
    engine.dispose()

    db_path.chmod(0o444)
    for suffix in ("-wal", "-shm"):
        extra = Path(str(db_path) + suffix)
        if extra.exists():
            extra.chmod(0o444)
    data_dir.chmod(0o555)
    monkeypatch.setattr(database, "SessionLocal", Session)
    try:
        yield db_path
    finally:
        data_dir.chmod(0o755)
        db_path.chmod(0o644)
        for suffix in ("-wal", "-shm"):
            extra = Path(str(db_path) + suffix)
            if extra.exists():
                extra.chmod(0o644)
        engine.dispose()


def _sse_lines(test_client, url, count=2):
    with test_client.stream("GET", url) as response:
        lines = []
        for line in response.iter_lines():
            if line:
                lines.append(line)
            if len(lines) >= count:
                break
        return lines


# ---------------------------------------------------------------------------
# Startup + health: every optional resource missing at once
# ---------------------------------------------------------------------------

def test_startup_and_health_with_optional_resources_missing(client):
    # Entering the `client` fixture already ran the lifespan: reaching here
    # means startup did not crash. Liveness must not depend on any resource.
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json()["status"] == "ok"


def test_lifespan_survives_read_only_data_dir(read_only_data_dir, client):
    # The read-only SessionLocal is active while the lifespan runs (fixture
    # order): startup must still complete, and liveness stays 200.
    assert client.get("/api/health").status_code == 200


# ---------------------------------------------------------------------------
# Empty instruments table
# ---------------------------------------------------------------------------

def test_empty_instruments_search_degrades_to_empty(client, empty_instruments):
    assert client.get("/api/health").status_code == 200
    response = client.get("/api/symbols/search", params={"q": "REL"})
    assert response.status_code == 200
    assert response.json() == {"results": [], "query": "REL", "total": 0, "source": "local"}
    # The F&O filter must not fall back to non-F&O rows when nothing is known.
    response = client.get("/api/symbols/search", params={"q": "REL", "fno": "true"})
    assert response.status_code == 200
    assert response.json()["results"] == []


def test_empty_instruments_tier_build_degrades_to_static_universes(client, empty_instruments, monkeypatch):
    from chart_patterns import universes

    # Universe file unavailable too: tier building must degrade to the static
    # constituents (nifty500 etc.), never raise.
    monkeypatch.setattr(universes, "_INSTRUMENTS_PATH_OVERRIDE", Path("/nonexistent/instruments.json"))
    universes.clear_cache()
    try:
        import chart_patterns.config as cp_config
        from chart_patterns import live as live_mod

        tiers = mod._pattern_live_build_tiers(live_mod, cp_config)
        assert isinstance(tiers, dict)
    finally:
        universes.clear_cache()


# ---------------------------------------------------------------------------
# Missing TradingView cookies
# ---------------------------------------------------------------------------

def test_missing_tv_cookies_is_503_not_502(client):
    from api import rotation

    rotation.clear_cache()
    response = client.get("/api/rotation/overview")
    assert response.status_code == 503
    detail = response.json()["detail"]
    assert detail["code"] == "tradingview_unavailable"
    assert detail["retryable"] is True
    # Documented degrade: symbol search with an explicit tv source answers an
    # empty 200 rather than a traceback.
    response = client.get("/api/symbols/search", params={"q": "REL", "source": "tv"})
    assert response.status_code == 200
    assert response.json()["results"] == []


# ---------------------------------------------------------------------------
# Missing Upstox token
# ---------------------------------------------------------------------------

def test_missing_upstox_token_is_structured(client, auth_override, monkeypatch, tmp_path):
    import chart_patterns.candles as candles

    monkeypatch.setattr(candles, "CACHE_DIR", tmp_path / "no-cache")
    # SSE endpoint: one explicit error event, then the stream closes (no hang).
    lines = _sse_lines(client, "/api/paper/live/stream")
    assert lines[0] == "event: error"
    payload = json.loads(lines[1].removeprefix("data: "))
    assert payload["code"] == "upstox_credential_missing"

    # Candles-backed route: bounded empty payload, not a 500.
    response = client.post(
        "/api/chart-patterns/detect", json={"symbol": "RELIANCE", "timeframe": "15m"}
    )
    assert response.status_code == 200
    assert response.json()["data_through"] is None
    assert response.json()["hits"] == []


# ---------------------------------------------------------------------------
# Missing Fyers token
# ---------------------------------------------------------------------------

def test_missing_fyers_token_is_structured(client, auth_override):
    response = client.get("/api/brokers/status", params={"broker": "fyers"})
    assert response.status_code == 200
    body = response.json()
    assert body["connected"] is False
    assert body["reauth_required"] is True

    # Refresh without a stored refresh token: structured 400, not a 500.
    response = client.post("/api/brokers/fyers/refresh")
    assert response.status_code == 400
    assert response.json()["detail"]["code"] == "fyers_refresh_failed"


# ---------------------------------------------------------------------------
# No Redis
# ---------------------------------------------------------------------------

def test_no_redis_routes_still_answer(client):
    import cache.redis_client as redis_client

    assert redis_client.get_redis_client() is None
    assert redis_client.is_cache_available() is False
    assert redis_client.cache_get("screener:any") is None
    assert redis_client.cache_set("screener:any", {"a": 1}) is False

    assert client.get("/api/health").status_code == 200
    # A cache-backed read still computes and answers.
    response = client.get("/api/chart/preview/RELIANCE")
    assert response.status_code == 200
    assert response.json()["symbol"] == "RELIANCE"


# ---------------------------------------------------------------------------
# Missing candle cache dir
# ---------------------------------------------------------------------------

def test_missing_candle_cache_dir_self_heals(client, monkeypatch, tmp_path):
    import chart_patterns.candles as candles
    from chart_patterns import live as live_mod

    missing = tmp_path / "no-cache"
    monkeypatch.setattr(candles, "CACHE_DIR", missing)

    # Reads treat a missing dir as an empty cache, never an error.
    assert live_mod.candle_cache_paths("RELIANCE", "15m") == []
    assert live_mod.seed_frame_from_cache("RELIANCE", "15m") is None

    # A write creates the dir and leaves one complete, readable pickle.
    frame = pd.DataFrame(
        {
            "open": [1.0, 2.0],
            "high": [2.0, 3.0],
            "low": [0.5, 1.5],
            "close": [1.5, 2.5],
            "volume": [10, 20],
        },
        index=pd.date_range("2026-12-01", periods=2, freq="15min", tz="UTC"),
    )
    path = candles._cache_path("15m", "RELIANCE")
    candles._write_cached(path, frame, is_today=False)
    assert path.exists()
    back = candles._read_pickle_any(path)
    assert back is not None and list(back["close"]) == [1.5, 2.5]
    assert list(path.parent.glob(".*.tmp")) == []


# ---------------------------------------------------------------------------
# Read-only data directory: 503, never a 500
# ---------------------------------------------------------------------------

def test_read_only_data_dir_returns_503_not_500(client, read_only_data_dir):
    response = client.post(
        "/api/auth/login",
        json={"email": "readonly@test.com", "password": "pw123456"},
    )
    assert response.status_code == 503
    detail = response.json()["detail"]
    assert detail["code"] == "database_unavailable"
    assert detail["retryable"] is True
    assert response.headers["Retry-After"] == "5"
    assert "readonly" not in response.text.lower()

    # Liveness never depends on the database, and the file is not corrupted.
    assert client.get("/api/health").status_code == 200
    read_only_data_dir.chmod(0o644)
    read_only_data_dir.parent.chmod(0o755)
    with sqlite3.connect(read_only_data_dir) as conn:
        assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"


# ---------------------------------------------------------------------------
# Live loop: honest pause reason instead of a healthy-looking queue
# ---------------------------------------------------------------------------

def test_live_seed_reports_pause_reason_when_every_seed_fails(
    degraded_runtime, monkeypatch, tmp_path
):
    import chart_patterns.candles as candles
    from chart_patterns import live as live_mod

    monkeypatch.setattr(candles, "CACHE_DIR", tmp_path / "no-cache")
    mod._reset_pattern_seed_log_state()

    async def _run():
        store = live_mod.RingStore()
        await mod._pattern_live_seed_task(live_mod, store, {"RELIANCE": "T0"})

    try:
        # No Upstox token: every fetch fails, so the pass must say so.
        asyncio.run(_run())

        snapshot = live_mod.live_status_snapshot()
        assert snapshot["seed_queue_depth"] == 1
        assert snapshot["seed_pause_reason"] == "seed_failed"
        assert snapshot["seeded_symbols"] == 0
    finally:
        mod._reset_pattern_seed_log_state()
        # Leave the process-global registry as the next test expects it.
        live_mod.record_seed_stats(0, 0, pause_reason=None, queue_depth=0)


# ---------------------------------------------------------------------------
# Handler envelope (unit level)
# ---------------------------------------------------------------------------

def _request():
    from starlette.requests import Request

    return Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/api/test",
            "headers": [],
            "query_string": b"",
            "server": ("testserver", 80),
            "client": ("testclient", 123),
            "scheme": "http",
        }
    )


def test_db_unavailable_handler_envelope():
    from sqlalchemy.exc import OperationalError

    from api_server_fastapi import _unhandled_exception_handler

    exc = OperationalError("SELECT 1", {}, Exception("attempt to write a readonly database"))
    response = asyncio.run(_unhandled_exception_handler(_request(), exc))
    assert response.status_code == 503
    assert response.headers["Retry-After"] == "5"
    detail = json.loads(response.body)["detail"]
    assert detail["code"] == "database_unavailable"
    assert detail["retryable"] is True


def test_non_db_exception_keeps_structured_500():
    from api_server_fastapi import _unhandled_exception_handler

    response = asyncio.run(_unhandled_exception_handler(_request(), RuntimeError("boom")))
    assert response.status_code == 500
    detail = json.loads(response.body)["detail"]
    assert detail["code"] == "internal_error"
    assert "boom" not in response.body.decode()
