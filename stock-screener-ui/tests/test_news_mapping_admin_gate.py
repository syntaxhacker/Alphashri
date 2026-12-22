"""Global news symbol-mapping writes are admin-only.

The mapping file is shared by every user (and drives symbol resolution for the
whole app), so an authenticated-but-unprivileged account must not be able to
rewrite it. Reads stay available to any authenticated user.
"""

import asyncio
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

import api.news_charts as news_charts
from api.auth import get_current_user, require_admin

pytestmark = pytest.mark.unit


def _user(admin: bool):
    return SimpleNamespace(id=1, email="user@example.com", is_admin=admin)


def _app(user):
    app = FastAPI()
    app.include_router(news_charts.router)
    app.dependency_overrides[get_current_user] = lambda: user
    return TestClient(app)


WRITE_REQUESTS = [
    ("post", "/api/news/mappings", {"code": "TM03", "trading_symbol": "TATAMOTORS"}),
    ("delete", "/api/news/mappings/TM03", {}),
    ("post", "/api/news/mappings/blacklist/TM03", {}),
]


def test_require_admin_rejects_non_admin():
    with pytest.raises(HTTPException) as exc:
        require_admin(user=_user(False))
    assert exc.value.status_code == 403

    assert require_admin(user=_user(True)).is_admin is True


@pytest.mark.parametrize(
    "method,path,params", WRITE_REQUESTS, ids=[r[1] for r in WRITE_REQUESTS]
)
def test_non_admin_cannot_write_global_mappings(method, path, params, mapping_store):
    mapper, config_data = mapping_store
    # Pre-populate so a missing gate rewrites the fake config instead of
    # succeeding on a 404 or touching the real mapping file.
    mapper.manual_mappings["TM03"] = "SOMETHING"
    config_data["mappings"]["TM03"] = "SOMETHING"

    client = _app(_user(False))
    try:
        response = getattr(client, method)(path, params=params)
    finally:
        client.close()

    assert response.status_code == 403


def test_write_routes_depend_on_require_admin_not_plain_auth():
    write_routes = [
        route for route in news_charts.router.routes
        if getattr(route, "path", "").startswith("/api/news/mappings")
        and (getattr(route, "methods", set()) or set()) - {"GET", "HEAD", "OPTIONS"}
    ]
    assert len(write_routes) == 3

    for route in write_routes:
        dependency_names = {
            getattr(dep.call, "__name__", None)
            for dep in route.dependant.dependencies
        }
        assert "require_admin" in dependency_names, route.path
        assert "get_current_user" not in dependency_names, route.path


@pytest.fixture
def mapping_store(monkeypatch):
    """Fake mapper + config file so the admin path never touches real files."""
    mapper = SimpleNamespace(manual_mappings={}, blacklist=set())
    config_data = {"mappings": {}, "blacklist": []}

    monkeypatch.setattr(news_charts, "get_mapper", lambda: mapper)
    monkeypatch.setattr(
        news_charts,
        "_sync_read_config",
        lambda path: {
            "mappings": dict(config_data["mappings"]),
            "blacklist": list(config_data["blacklist"]),
        },
    )

    def _write(path, config):
        config_data.clear()
        config_data.update(config)

    monkeypatch.setattr(news_charts, "_sync_write_config", _write)

    import cache.redis_client as redis_client

    monkeypatch.setattr(redis_client, "invalidate_news_cache", lambda: None)
    return mapper, config_data


def test_admin_can_add_and_remove_a_mapping(mapping_store):
    mapper, config_data = mapping_store
    client = _app(_user(True))
    try:
        added = client.post(
            "/api/news/mappings", params={"code": "tm03", "trading_symbol": "tatamotors"}
        )
        assert added.status_code == 200, added.text
        assert mapper.manual_mappings["TM03"] == "TATAMOTORS"
        assert config_data["mappings"]["TM03"] == "TATAMOTORS"

        removed = client.delete("/api/news/mappings/tm03")
        assert removed.status_code == 200, removed.text
        assert "TM03" not in mapper.manual_mappings
        assert "TM03" not in config_data["mappings"]
    finally:
        client.close()


def test_admin_can_blacklist_a_symbol(mapping_store):
    mapper, config_data = mapping_store
    client = _app(_user(True))
    try:
        result = client.post("/api/news/mappings/blacklist/tm03")
    finally:
        client.close()

    assert result.status_code == 200, result.text
    assert "TM03" in mapper.blacklist
    assert "TM03" in config_data["blacklist"]
