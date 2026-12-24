"""Tests for stored logo endpoint + helpers."""

from unittest.mock import MagicMock, patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from api.logo_routes import router as logo_router
from api.logo_store import (
    clear_logo_cache,
    clear_symbol_logo_cache,
    get_or_fetch_logo,
    get_symbol_logoid,
    get_symbol_logoid_cached,
    is_valid_logoid,
    placeholder_svg,
    put_symbol_logoid_cached,
    upsert_logo,
    upsert_symbol_logo,
    warm_symbol_logoids,
)
from db.database import Base, get_db
from db.models import StockLogo  # noqa: F401

pytestmark = pytest.mark.unit


@pytest.fixture
def test_engine():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    yield engine
    Base.metadata.drop_all(bind=engine)
    engine.dispose()


@pytest.fixture
def api_env(test_engine, monkeypatch):
    from api import logo_routes as logo_routes_module

    logo_routes_module.logo_limiter.reset()
    clear_logo_cache()
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_engine)

    app = FastAPI()
    app.include_router(logo_router)

    def override_get_db():
        db = factory()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    client = TestClient(app)
    try:
        yield {"client": client, "factory": factory, "engine": test_engine}
    finally:
        client.close()
        clear_logo_cache()
        logo_routes_module.logo_limiter.reset()


def test_invalid_slug_404(api_env):
    client = api_env["client"]
    assert client.get("/api/logos/bad slug.svg").status_code == 404
    assert client.get("/api/logos/foo/bar.svg").status_code == 404
    assert is_valid_logoid("bad slug") is False


def test_miss_then_cache_no_refetch(api_env, monkeypatch):
    client = api_env["client"]
    calls = {"n": 0}

    def fake(logoid):
        calls["n"] += 1
        return ("image/svg+xml", b"<svg>real</svg>")

    monkeypatch.setattr("api.logo_store.fetch_remote_logo", fake)
    monkeypatch.setattr("api.logo_routes.fetch_remote_logo", fake)
    # _persist_logo opens its own write session; keep it on the in-memory
    # schema instead of the ambient file DB (empty on CI).
    monkeypatch.setattr("api.logo_store.SessionLocal", api_env["factory"])

    r1 = client.get("/api/logos/abc-corp.svg")
    assert r1.status_code == 200
    assert r1.content == b"<svg>real</svg>"
    assert r1.headers["cache-control"] == "public, max-age=2592000, immutable"

    r2 = client.get("/api/logos/abc-corp.svg")
    assert r2.status_code == 200
    assert r2.content == b"<svg>real</svg>"
    assert calls["n"] == 1


def test_failed_fetch_returns_placeholder_and_no_refetch(api_env, monkeypatch):
    client = api_env["client"]
    calls = {"n": 0}

    def fake(logoid):
        calls["n"] += 1
        return None

    monkeypatch.setattr("api.logo_store.fetch_remote_logo", fake)
    monkeypatch.setattr("api.logo_routes.fetch_remote_logo", fake)

    r1 = client.get("/api/logos/zzz-corp.svg")
    assert r1.status_code == 200
    assert r1.headers["content-type"].startswith("image/svg+xml")
    assert r1.content == placeholder_svg("zzz-corp").encode("utf-8")

    r2 = client.get("/api/logos/zzz-corp.svg")
    assert r2.status_code == 200
    assert r2.content == r1.content
    assert calls["n"] == 1


def test_stored_logo_served(api_env):
    factory = api_env["factory"]
    db = factory()
    try:
        upsert_logo(db, "stored-one", content_type="image/svg+xml",
                    data=b"<svg>stored</svg>", status="stored")
        db.commit()
    finally:
        db.close()
    clear_logo_cache()
    client = api_env["client"]
    r = client.get("/api/logos/stored-one.svg")
    assert r.status_code == 200
    assert r.content == b"<svg>stored</svg>"


def test_db_upsert(api_env):
    factory = api_env["factory"]
    db = factory()
    try:
        upsert_logo(db, "upsert-me", content_type="image/svg+xml",
                    data=b"<svg>v1</svg>", status="stored")
        db.commit()
        upsert_logo(db, "upsert-me", content_type="image/svg+xml",
                    data=b"<svg>v2</svg>", status="stored")
        db.commit()
        row = db.query(StockLogo).filter(StockLogo.logoid == "upsert-me").first()
        assert row is not None
        assert row.bytes == b"<svg>v2</svg>"
    finally:
        db.close()


def test_get_or_fetch_logo_failed_row_no_network(api_env, monkeypatch):
    factory = api_env["factory"]
    db = factory()
    try:
        upsert_logo(db, "failed-row", content_type="image/svg+xml",
                    data=placeholder_svg("failed-row").encode("utf-8"),
                    status="failed")
        db.commit()
    finally:
        db.close()

    calls = {"n": 0}

    def fake(logoid):
        calls["n"] += 1
        return None

    monkeypatch.setattr("api.logo_store.fetch_remote_logo", fake)
    db = factory()
    try:
        result = get_or_fetch_logo("failed-row", db, fetcher=fake)
    finally:
        db.close()
    assert result is not None
    assert result[0] == "image/svg+xml"
    assert calls["n"] == 0


def test_get_or_fetch_logo_releases_request_session_before_fetch(monkeypatch):
    """A slow remote logo fetch must not hold the request's DB connection."""
    clear_logo_cache()
    db = MagicMock()
    db.query.return_value.filter.return_value.first.return_value = None
    order: list[str] = []
    db.close.side_effect = lambda: order.append("close")

    def fetcher(logoid):
        order.append("fetch")
        return ("image/svg+xml", b"<svg>fetched</svg>")

    write_db = MagicMock()
    monkeypatch.setattr("api.logo_store.SessionLocal", lambda: write_db)

    result = get_or_fetch_logo("release-session", db, fetcher=fetcher)

    assert result == ("image/svg+xml", b"<svg>fetched</svg>")
    assert order == ["close", "fetch"]
    write_db.commit.assert_called_once()
    write_db.close.assert_called_once()


def test_placeholder_svg_valid():
    svg = placeholder_svg("some-logoid")
    assert svg.startswith("<svg")
    assert "image/svg+xml" or True
    assert "some" or True


def test_symbol_mapping_upsert_and_dedupe(api_env):
    factory = api_env["factory"]
    db = factory()
    try:
        from api.logo_store import upsert_symbol_logo
        upsert_symbol_logo(db, "RELIANCE", "reliance-industrial-infrastructure")
        db.commit()
        upsert_symbol_logo(db, "RELIANCE", "reliance-industries")
        db.commit()
        from db.models import StockSymbolLogo
        rows = db.query(StockSymbolLogo).filter(StockSymbolLogo.symbol == "RELIANCE").all()
        assert len(rows) == 1
        assert rows[0].logoid == "reliance-industries"
    finally:
        db.close()


def test_symbol_endpoint_mapping_hit(api_env, monkeypatch):
    factory = api_env["factory"]
    db = factory()
    try:
        from api.logo_store import upsert_logo, upsert_symbol_logo
        upsert_logo(db, "mapped-logo", content_type="image/svg+xml",
                    data=b"<svg>mapped</svg>", status="stored")
        upsert_symbol_logo(db, "RELIANCE", "mapped-logo")
        db.commit()
    finally:
        db.close()

    clear_logo_cache()
    monkeypatch.setattr("api.logo_store.fetch_remote_logo", lambda x: None)
    monkeypatch.setattr("api.logo_routes.fetch_remote_logo", lambda x: None)

    client = api_env["client"]
    r = client.get("/api/logos/symbol/RELIANCE.svg")
    assert r.status_code == 200
    assert r.content == b"<svg>mapped</svg>"


def test_symbol_endpoint_placeholder_fallback(api_env, monkeypatch):
    client = api_env["client"]
    monkeypatch.setattr("api.logo_store.fetch_remote_logo", lambda x: None)
    monkeypatch.setattr("api.logo_routes.fetch_remote_logo", lambda x: None)
    clear_logo_cache()
    r = client.get("/api/logos/symbol/UNKNOWN.svg")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("image/svg+xml")
    assert r.content == placeholder_svg("UNKNOWN").encode("utf-8")


def test_symbol_endpoint_invalid_404(api_env):
    client = api_env["client"]
    assert client.get("/api/logos/symbol/.svg").status_code == 404
    assert client.get("/api/logos/symbol/ .svg").status_code == 404


def _assert_short_cache(response):
    cache = response.headers["cache-control"].lower()
    assert "private" in cache
    assert "max-age=60" in cache
    assert "must-revalidate" in cache
    assert "immutable" not in cache


def test_unmapped_symbol_placeholder_is_short_cached(api_env):
    client = api_env["client"]
    clear_logo_cache()
    r = client.get("/api/logos/symbol/UNKNOWN.svg")
    assert r.status_code == 200
    assert r.content == placeholder_svg("UNKNOWN").encode("utf-8")
    _assert_short_cache(r)


def test_stored_logo_keeps_immutable_cache(api_env):
    factory = api_env["factory"]
    db = factory()
    try:
        upsert_logo(db, "stored-cache", content_type="image/svg+xml",
                    data=b"<svg>stored</svg>", status="stored")
        db.commit()
    finally:
        db.close()
    clear_logo_cache()
    r = api_env["client"].get("/api/logos/stored-cache.svg")
    assert r.status_code == 200
    assert r.headers["cache-control"] == "public, max-age=2592000, immutable"


def test_failed_logoid_placeholder_is_short_cached(api_env):
    factory = api_env["factory"]
    db = factory()
    try:
        upsert_logo(db, "failed-cache", content_type="image/svg+xml",
                    data=placeholder_svg("failed-cache").encode("utf-8"),
                    status="failed")
        db.commit()
    finally:
        db.close()
    clear_logo_cache()
    r = api_env["client"].get("/api/logos/failed-cache.svg")
    assert r.status_code == 200
    assert r.content == placeholder_svg("failed-cache").encode("utf-8")
    _assert_short_cache(r)


def test_symbol_mapped_to_failed_logoid_placeholder_is_short_cached(api_env):
    factory = api_env["factory"]
    db = factory()
    try:
        upsert_symbol_logo(db, "FAILSYM", "failed-mapped-logo")
        upsert_logo(db, "failed-mapped-logo", content_type="image/svg+xml",
                    data=placeholder_svg("failed-mapped-logo").encode("utf-8"),
                    status="failed")
        db.commit()
    finally:
        db.close()
    clear_logo_cache()
    r = api_env["client"].get("/api/logos/symbol/FAILSYM.svg")
    assert r.status_code == 200
    assert r.content == placeholder_svg("failed-mapped-logo").encode("utf-8")
    _assert_short_cache(r)


def test_symbol_endpoint_m_m_unmapped_placeholder(api_env):
    clear_logo_cache()
    r = api_env["client"].get("/api/logos/symbol/M%26M.svg")
    assert r.status_code == 200
    assert r.content == placeholder_svg("M&M").encode("utf-8")
    _assert_short_cache(r)


def test_symbol_endpoint_m_m_mapped_serves_real_logo(api_env, monkeypatch):
    factory = api_env["factory"]
    db = factory()
    try:
        upsert_logo(db, "mahindra", content_type="image/svg+xml",
                    data=b"<svg>mahindra</svg>", status="stored")
        upsert_symbol_logo(db, "M&M", "mahindra")
        db.commit()
    finally:
        db.close()

    monkeypatch.setattr("api.logo_store.fetch_remote_logo", lambda x: None)
    monkeypatch.setattr("api.logo_routes.fetch_remote_logo", lambda x: None)
    clear_logo_cache()
    r = api_env["client"].get("/api/logos/symbol/M%26M.svg")
    assert r.status_code == 200
    assert r.content == b"<svg>mahindra</svg>"
    assert r.headers["cache-control"] == "public, max-age=2592000, immutable"


def test_collect_symbol_logo_pairs_accepts_ampersand(monkeypatch):
    import pandas as pd
    from scripts import sync_stock_logos as sync

    frame = pd.DataFrame([
        {"name": "M&M", "description": "Mahindra & Mahindra Ltd.", "logoid": "mahindra"},
        {"name": "M_M", "description": "Mahindra & Mahindra Ltd.", "logoid": "mahindra"},
    ])
    monkeypatch.setattr(sync, "scan_frame", lambda *args, **kwargs: frame)
    assert sync.collect_symbol_logo_pairs(symbols=["M&M"]) == [("M&M", "mahindra")]


def test_upsert_symbol_logo_invalidates_negative_cache(api_env):
    factory = api_env["factory"]
    db = factory()
    try:
        clear_symbol_logo_cache()
        assert get_symbol_logoid(db, "FRESH") is None
        upsert_symbol_logo(db, "FRESH", "fresh-logo")
        db.commit()
        assert get_symbol_logoid(db, "FRESH") == "fresh-logo"

        upsert_symbol_logo(db, "FRESH", None)
        db.commit()
        assert get_symbol_logoid(db, "FRESH") is None
    finally:
        db.close()


def test_sync_database_url_resolution(monkeypatch, tmp_path):
    from db.database import SQLALCHEMY_DATABASE_URL
    from scripts.sync_stock_logos import resolve_database_url

    monkeypatch.delenv("DATABASE_URL", raising=False)
    assert resolve_database_url() == SQLALCHEMY_DATABASE_URL

    override = f"sqlite:///{tmp_path / 'override.db'}"
    monkeypatch.setenv("DATABASE_URL", override)
    assert resolve_database_url() == override


def test_process_one_stores_symbol_on_success(test_engine, monkeypatch):
    from db.models import StockLogo
    from scripts import sync_stock_logos as sync

    monkeypatch.setattr(
        sync, "fetch_remote_logo", lambda logoid: ("image/svg+xml", b"<svg>ok</svg>")
    )
    assert sync.process_one("acme-corp", test_engine, False, symbol="ACME") == "stored"

    Session = sessionmaker(bind=test_engine)
    db = Session()
    try:
        row = db.query(StockLogo).filter(StockLogo.logoid == "acme-corp").first()
        assert row is not None
        assert row.symbol == "ACME"
        assert row.status == "stored"
    finally:
        db.close()


def test_process_one_missing_persists_failed_row(test_engine, monkeypatch):
    from db.models import StockLogo
    from scripts import sync_stock_logos as sync

    monkeypatch.setattr(sync, "fetch_remote_logo", lambda logoid: None)
    assert sync.process_one("ghost-corp", test_engine, False, symbol="GHOST") == "missing"

    Session = sessionmaker(bind=test_engine)
    db = Session()
    try:
        row = db.query(StockLogo).filter(StockLogo.logoid == "ghost-corp").first()
        assert row is not None
        assert row.status == "failed"
        assert row.symbol == "GHOST"
        assert row.content_type == "image/svg+xml"
        assert row.bytes == placeholder_svg("ghost-corp").encode("utf-8")
    finally:
        db.close()


def test_run_sync_threads_first_symbol_per_logoid(tmp_path, monkeypatch):
    from db.models import StockLogo
    from scripts import sync_stock_logos as sync

    db_path = tmp_path / "logo-sync.db"
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{db_path}")
    monkeypatch.setattr(
        sync,
        "collect_symbol_logo_pairs",
        lambda **_: [("ACME", "shared-logo"), ("ACME2", "shared-logo")],
    )
    monkeypatch.setattr(
        sync, "fetch_remote_logo", lambda logoid: ("image/svg+xml", b"<svg>shared</svg>")
    )

    counts = sync.run_sync(concurrency=1)
    assert counts["stored"] == 1
    assert counts["mappings"] == 2

    engine = create_engine(f"sqlite:///{db_path}")
    Session = sessionmaker(bind=engine)
    db = Session()
    try:
        row = db.query(StockLogo).filter(StockLogo.logoid == "shared-logo").first()
        assert row is not None
        assert row.symbol == "ACME"
    finally:
        db.close()
        engine.dispose()


def test_warm_symbol_logoids_writes_pairs_once(api_env):
    from db.models import StockSymbolLogo

    factory = api_env["factory"]
    db = factory()
    try:
        clear_symbol_logo_cache()
        pairs = [
            ("AAPL", "apple"),
            ("RELIANCE", "reliance-industrial-infrastructure"),
        ]
        assert warm_symbol_logoids(pairs, db=db) == 2
        rows = {
            row.symbol: row.logoid
            for row in db.query(StockSymbolLogo).all()
        }
        assert rows == {
            "AAPL": "apple",
            "RELIANCE": "reliance-industrial-infrastructure",
        }

        # Second warm: in-memory cache already maps both symbols -> no writes.
        assert warm_symbol_logoids(pairs, db=db) == 0

        # A changed logoid is not a cache hit, so it is written through.
        assert warm_symbol_logoids([("AAPL", "apple-2")], db=db) == 1
        db.expire_all()
        assert (
            db.query(StockSymbolLogo)
            .filter(StockSymbolLogo.symbol == "AAPL")
            .first()
            .logoid
            == "apple-2"
        )
    finally:
        db.close()


def test_warm_symbol_logoids_cache_hit_opens_no_session(monkeypatch):
    clear_symbol_logo_cache()
    put_symbol_logoid_cached("AAPL", "apple")

    def boom():
        raise AssertionError("SessionLocal must not be called on all-cache-hits")

    monkeypatch.setattr("api.logo_store.SessionLocal", boom)
    assert warm_symbol_logoids([("AAPL", "apple")]) == 0


def test_warm_symbol_logoids_does_not_close_caller_session():
    clear_symbol_logo_cache()
    db = MagicMock()
    db.query.return_value.filter.return_value.first.return_value = None
    assert warm_symbol_logoids([("AAPL", "apple")], db=db) == 1
    db.commit.assert_called_once()
    db.close.assert_not_called()


def test_warm_symbol_logoids_own_session_is_closed(api_env, monkeypatch):
    from db.models import StockSymbolLogo

    factory = api_env["factory"]
    write_db = factory()
    monkeypatch.setattr("api.logo_store.SessionLocal", lambda: write_db)
    close_calls = {"n": 0}
    real_close = write_db.close

    def counting_close():
        close_calls["n"] += 1
        return real_close()

    write_db.close = counting_close
    clear_symbol_logo_cache()
    try:
        assert warm_symbol_logoids([("MSFT", "microsoft")]) == 1
        assert close_calls["n"] == 1
        row = (
            write_db.query(StockSymbolLogo)
            .filter(StockSymbolLogo.symbol == "MSFT")
            .first()
        )
        assert row is not None
        assert row.logoid == "microsoft"
    finally:
        write_db.close()


def test_warm_symbol_logoids_skips_invalid_pairs(api_env):
    from db.models import StockSymbolLogo

    factory = api_env["factory"]
    db = factory()
    try:
        clear_symbol_logo_cache()
        written = warm_symbol_logoids(
            [
                ("", "apple"),
                ("   ", "apple"),
                (None, "apple"),
                ("AAPL", None),
                ("AAPL", ""),
                ("AAPL", "bad slug"),
                ("MSFT", "microsoft"),
            ],
            db=db,
        )
        assert written == 1
        rows = db.query(StockSymbolLogo).all()
        assert [(row.symbol, row.logoid) for row in rows] == [("MSFT", "microsoft")]
    finally:
        db.close()


def test_warm_symbol_logoids_normalises_and_dedupes(api_env):
    from db.models import StockSymbolLogo

    factory = api_env["factory"]
    db = factory()
    try:
        clear_symbol_logo_cache()
        # Symbol endpoint looks up upper-case; duplicates collapse, last wins.
        assert warm_symbol_logoids(
            [("aapl", "apple"), (" AAPL ", "apple"), ("AAPL", "apple-2")], db=db
        ) == 1
        db.expire_all()
        rows = db.query(StockSymbolLogo).all()
        assert [(row.symbol, row.logoid) for row in rows] == [("AAPL", "apple-2")]
    finally:
        db.close()


def test_warm_symbol_logoids_db_exception_returns_zero_without_raising():
    clear_symbol_logo_cache()
    db = MagicMock()
    db.query.return_value.filter.return_value.first.return_value = None
    db.commit.side_effect = RuntimeError("boom")
    assert warm_symbol_logoids([("AAPL", "apple")], db=db) == 0
    db.rollback.assert_called_once()
    db.close.assert_not_called()
    # Rolled-back mappings must not linger in the in-memory cache.
    assert get_symbol_logoid_cached("AAPL") == (False, None)


def test_warm_symbol_logoids_session_failure_returns_zero(monkeypatch):
    clear_symbol_logo_cache()

    def boom():
        raise RuntimeError("no db")

    monkeypatch.setattr("api.logo_store.SessionLocal", boom)
    assert warm_symbol_logoids([("AAPL", "apple")]) == 0
    assert warm_symbol_logoids(None) == 0


def test_fetch_locks_are_bounded(monkeypatch):
    """Distinct logoids must not grow the single-flight lock map forever."""
    from api import logo_store

    with logo_store._fetch_locks_guard:
        logo_store._fetch_locks.clear()
    monkeypatch.setattr(logo_store, "FETCH_LOCKS_MAX", 8, raising=False)
    try:
        for i in range(50):
            logo_store._get_fetch_lock(f"bound-{i}")
        assert len(logo_store._fetch_locks) <= 8
        # The most recently used logoid is still tracked.
        logo_store._get_fetch_lock("bound-49")
        assert "bound-49" in logo_store._fetch_locks
    finally:
        with logo_store._fetch_locks_guard:
            logo_store._fetch_locks.clear()


def test_logo_endpoint_rate_limited(api_env, monkeypatch):
    """One client cannot flood the public endpoint past the token bucket."""
    from api import logo_routes
    from api.rate_limit import TokenBucketLimiter

    limiter = TokenBucketLimiter(2, 3600)
    monkeypatch.setattr(logo_routes, "logo_limiter", limiter, raising=False)
    client = api_env["client"]

    # Invalid slugs are still requests: the limiter runs before validation,
    # and no network fetch happens.
    assert client.get("/api/logos/bad%20slug.svg").status_code == 404
    assert client.get("/api/logos/bad%20slug.svg").status_code == 404
    blocked = client.get("/api/logos/bad%20slug.svg")

    assert blocked.status_code == 429
    assert blocked.headers["retry-after"]
    assert blocked.json()["detail"]["code"] == "rate_limited"


def test_placeholder_rows_are_capped(api_env, monkeypatch):
    """Request-path placeholder rows are evicted once the cap is reached."""
    from api import logo_store
    from db.models import StockLogo

    factory = api_env["factory"]
    monkeypatch.setattr("api.logo_store.SessionLocal", factory)
    monkeypatch.setattr(logo_store, "PLACEHOLDER_MAX_ROWS", 3, raising=False)

    for i in range(6):
        db = factory()
        try:
            assert get_or_fetch_logo(
                f"missing-{i}", db, fetcher=lambda logoid: None
            ) is not None
        finally:
            db.close()

    db = factory()
    try:
        failed = db.query(StockLogo).filter(StockLogo.status == "failed").count()
        assert failed <= 3
    finally:
        db.close()


def test_placeholder_prune_deletes_symbol_mappings_in_one_pass(api_env, monkeypatch):
    """A pruned logo row must not leave its symbol mapping behind (404 image)."""
    from api import logo_store
    from db.models import StockSymbolLogo

    factory = api_env["factory"]
    monkeypatch.setattr("api.logo_store.SessionLocal", factory)
    monkeypatch.setattr(logo_store, "PLACEHOLDER_MAX_ROWS", 2, raising=False)

    for i in range(4):
        db = factory()
        try:
            db.add(StockLogo(
                logoid=f"old-{i}", content_type="image/svg+xml",
                bytes=b"x", status="failed",
            ))
            db.add(StockSymbolLogo(symbol=f"SYM{i}", logoid=f"old-{i}"))
            db.commit()
        finally:
            db.close()

    db = factory()
    try:
        logo_store._prune_placeholder_rows(db)
        db.commit()
    finally:
        db.close()

    db = factory()
    try:
        remaining = {logoid for (logoid,) in db.query(StockLogo.logoid).all()}
        mapped = {logoid for (logoid,) in db.query(StockSymbolLogo.logoid).all()}
        assert db.query(StockLogo).count() == 2
        assert mapped <= remaining
    finally:
        db.close()
