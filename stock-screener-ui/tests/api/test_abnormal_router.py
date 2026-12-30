"""Auth, error and OpenAPI contract for the abnormal-radar HTTP surface."""

from __future__ import annotations

import importlib
import sys
import types

import pytest
from fastapi import HTTPException

pytestmark = pytest.mark.unit

from api.abnormal_radar.quotes import AbnormalQuoteFetchError
from api_server_fastapi import app

SCAN_PATH = "/api/abnormal/scan"
EVENTS_PATH = "/api/abnormal/events"
PLAYBOOK_PATH = "/api/abnormal/playbook/{symbol}"

SCAN_PAYLOAD = {
    "universe": "all_equity",
    "source": "upstox_v3_quotes",
    "events": [{"symbol": "CUPID", "severity": "critical"}],
}
EVENTS_PAYLOAD = {"events": [{"symbol": "CUPID"}], "total": 1, "limit": 100, "offset": 0}
PLAYBOOK_PAYLOAD = {"symbol": "CUPID", "source": "upstox_v3_quotes", "caveats": []}


def _load_service():
    """Return the real service, or an in-memory stub until lane E lands it."""
    try:
        return importlib.import_module("api.abnormal_radar.service")
    except ModuleNotFoundError:
        stub = types.ModuleType("api.abnormal_radar.service")
        stub.scan_abnormal = lambda *a, **k: {}
        stub.get_events = lambda *a, **k: {}
        stub.get_playbook = lambda *a, **k: {}
        sys.modules["api.abnormal_radar.service"] = stub
        setattr(importlib.import_module("api.abnormal_radar"), "service", stub)
        return stub


_SERVICE = _load_service()


@pytest.fixture(autouse=True)
def _mount_abnormal_router():
    # Forces deferred router registration after any temporary service stub is in place.
    app.openapi()


@pytest.fixture
def stub_service(monkeypatch):
    calls = {"scan": [], "events": [], "playbook": []}

    def scan_abnormal(universe="all_equity", *, severity=None, state=None, now=None, deps=None):
        calls["scan"].append((universe, severity, state))
        return SCAN_PAYLOAD

    def get_events(symbol=None, severity=None, limit=100, offset=0):
        calls["events"].append((symbol, severity, limit, offset))
        return EVENTS_PAYLOAD

    def get_playbook(symbol, *, now=None, deps=None):
        calls["playbook"].append(symbol)
        return PLAYBOOK_PAYLOAD

    monkeypatch.setattr(_SERVICE, "scan_abnormal", scan_abnormal)
    monkeypatch.setattr(_SERVICE, "get_events", get_events)
    monkeypatch.setattr(_SERVICE, "get_playbook", get_playbook)
    return calls


@pytest.mark.parametrize(
    "path",
    [SCAN_PATH, EVENTS_PATH, "/api/abnormal/playbook/CUPID"],
)
def test_unauthenticated_requests_return_401(client, path):
    assert client.get(path).status_code == 401


def test_scan_returns_service_payload_and_filters(auth_client, stub_service):
    response = auth_client.get(
        SCAN_PATH, params={"universe": "all_equity", "severity": "critical", "state": "new"}
    )
    assert response.status_code == 200
    assert response.json() == SCAN_PAYLOAD
    assert stub_service["scan"] == [("all_equity", "critical", "new")]


def test_events_returns_service_payload_and_upcases_symbol(auth_client, stub_service):
    response = auth_client.get(
        EVENTS_PATH,
        params={"symbol": "cupid", "severity": "critical", "limit": 25, "offset": 5},
    )
    assert response.status_code == 200
    assert response.json() == EVENTS_PAYLOAD
    assert stub_service["events"] == [("CUPID", "critical", 25, 5)]


def test_events_rejects_out_of_range_pagination(auth_client):
    assert auth_client.get(EVENTS_PATH, params={"limit": 0}).status_code == 422
    assert auth_client.get(EVENTS_PATH, params={"limit": 501}).status_code == 422
    assert auth_client.get(EVENTS_PATH, params={"offset": -1}).status_code == 422


def test_playbook_returns_payload_and_upcases_symbol(auth_client, stub_service):
    response = auth_client.get("/api/abnormal/playbook/cupid")
    assert response.status_code == 200
    assert response.json() == PLAYBOOK_PAYLOAD
    assert stub_service["playbook"] == ["CUPID"]


@pytest.mark.parametrize(
    "path,service_attr",
    [
        (SCAN_PATH, "scan_abnormal"),
        (EVENTS_PATH, "get_events"),
        ("/api/abnormal/playbook/CUPID", "get_playbook"),
    ],
)
def test_upstream_failure_returns_503_typed_detail(auth_client, stub_service, monkeypatch, path, service_attr):
    def fail(*args, **kwargs):
        raise AbnormalQuoteFetchError("upstream 503", status_code=503)

    monkeypatch.setattr(_SERVICE, service_attr, fail)
    response = auth_client.get(path)
    assert response.status_code == 503
    detail = response.json()["detail"]
    assert isinstance(detail, dict)
    assert detail["code"] == "abnormal_upstream_unavailable"


def test_upstream_http_exception_keeps_structured_detail(auth_client, stub_service, monkeypatch):
    detail = {"code": "upstox_credential_missing", "message": "Upstox isn't connected"}

    def fail(*args, **kwargs):
        raise HTTPException(status_code=503, detail=detail)

    monkeypatch.setattr(_SERVICE, "scan_abnormal", fail)
    response = auth_client.get(SCAN_PATH)
    assert response.status_code == 503
    assert response.json()["detail"] == detail


def test_unexpected_service_failure_returns_500_typed_detail(auth_client, stub_service, monkeypatch):
    def fail(*args, **kwargs):
        raise RuntimeError("service bug")

    monkeypatch.setattr(_SERVICE, "get_playbook", fail)
    response = auth_client.get("/api/abnormal/playbook/CUPID")
    assert response.status_code == 500
    detail = response.json()["detail"]
    assert isinstance(detail, dict)
    assert detail["code"] == "abnormal_internal_error"


def test_openapi_tags_summaries_and_error_responses():
    schema = app.openapi()
    paths = schema["paths"]
    for path in (SCAN_PATH, EVENTS_PATH, PLAYBOOK_PATH):
        operation = paths[path]["get"]
        assert operation["tags"] == ["Abnormal Radar"]
        assert operation["summary"].strip()
        assert "503" in operation["responses"]
        assert "500" in operation["responses"]
    tags = {tag["name"]: tag for tag in schema["tags"]}
    assert "Abnormal Radar" in tags
