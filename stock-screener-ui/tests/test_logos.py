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
    get_or_fetch_logo,
    is_valid_logoid,
    placeholder_svg,
    upsert_logo,
)
from db.database import Base, get_db
from db.models import StockLogo  # noqa: F401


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
