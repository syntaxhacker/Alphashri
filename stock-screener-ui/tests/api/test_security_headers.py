"""Baseline HTTP security headers (``api/security_headers.py``).

Two layers:
- isolated middleware tests on a tiny app (HSTS scheme handling, SSE must
  stream unbuffered, route-set headers must win), and
- representative routes on the real ``api_server_fastapi`` app (JSON, authed
  JSON, login, docs HTML, CORS preflight/simple) so a header cannot silently
  break a content type or the CORS contract.

Run: pytest tests/api/test_security_headers.py -q
"""

import asyncio
import threading

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse, Response, StreamingResponse
from fastapi.testclient import TestClient

from api.security_headers import (
    BASE_SECURITY_HEADERS,
    HSTS_VALUE,
    SecurityHeadersMiddleware,
)

pytestmark = pytest.mark.unit


def _build_app() -> FastAPI:
    """Tiny app exercising every response shape the middleware must not break."""
    app = FastAPI()
    gate = threading.Event()
    released: dict[str, bool] = {}
    app.state.sse_gate = gate
    app.state.sse_released = released

    @app.get("/json")
    async def json_route():
        return {"ok": True}

    @app.get("/cached-json")
    async def cached_json():
        return JSONResponse(
            {"ok": True}, headers={"Cache-Control": "private, max-age=60"}
        )

    @app.get("/missing")
    async def missing():
        raise HTTPException(status_code=404, detail="nope")

    @app.get("/image.svg")
    async def image():
        return Response(
            content=b"<svg xmlns='http://www.w3.org/2000/svg'/>",
            media_type="image/svg+xml",
            headers={"Cache-Control": "public, max-age=2592000, immutable"},
        )

    @app.post("/api/auth/login")
    async def login():
        return {"access_token": "minted"}

    @app.get("/events")
    async def events():
        async def gen():
            yield b"data: one\n\n"
            # Only a streaming middleware delivers the first event before this
            # wait resolves; a buffering layer would time out here.
            released["before_second"] = await asyncio.to_thread(gate.wait, 5)
            yield b"data: two\n\n"

        return StreamingResponse(
            gen(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache"},
        )

    app.add_middleware(SecurityHeadersMiddleware)
    return app


# ---------------------------------------------------------------------------
# Isolated middleware behaviour
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("path,status", [("/json", 200), ("/missing", 404)])
def test_baseline_headers_on_every_http_response(path, status):
    response = TestClient(_build_app()).get(path)

    assert response.status_code == status
    for name, value in BASE_SECURITY_HEADERS.items():
        assert response.headers[name] == value
    # Conservative CSP: only framing/plugins/base are locked down, so the
    # docs HTML can keep loading its CDN assets.
    csp = response.headers["content-security-policy"]
    assert "frame-ancestors 'none'" in csp
    assert "object-src 'none'" in csp
    assert "base-uri 'self'" in csp


def test_hsts_absent_over_plain_http():
    response = TestClient(_build_app()).get("/json")

    assert "strict-transport-security" not in response.headers


def test_hsts_sent_over_https():
    response = TestClient(_build_app(), base_url="https://testserver").get("/json")

    assert response.headers["strict-transport-security"] == HSTS_VALUE


def test_hsts_honours_forwarded_proto_from_tls_proxy():
    response = TestClient(_build_app()).get(
        "/json", headers={"X-Forwarded-Proto": "https"}
    )

    assert response.headers["strict-transport-security"] == HSTS_VALUE


def test_authed_json_gets_no_store():
    response = TestClient(_build_app()).get(
        "/json", headers={"Authorization": "Bearer token"}
    )

    assert response.headers["cache-control"] == "no-store"
    assert response.headers["content-type"].startswith("application/json")


def test_public_json_is_not_forced_no_store():
    response = TestClient(_build_app()).get("/json")

    assert "cache-control" not in response.headers


def test_auth_endpoint_json_is_no_store_without_bearer():
    response = TestClient(_build_app()).post("/api/auth/login")

    assert response.headers["cache-control"] == "no-store"


def test_route_cache_control_is_not_overridden():
    response = TestClient(_build_app()).get(
        "/image.svg", headers={"Authorization": "Bearer token"}
    )

    assert response.headers["cache-control"] == "public, max-age=2592000, immutable"
    assert response.headers["content-type"] == "image/svg+xml"
    assert response.headers["x-content-type-options"] == "nosniff"


def test_cached_json_keeps_its_own_cache_control():
    response = TestClient(_build_app()).get(
        "/cached-json", headers={"Authorization": "Bearer token"}
    )

    assert response.headers["cache-control"] == "private, max-age=60"


def test_sse_streams_unbuffered_with_headers_intact():
    app = _build_app()
    client = TestClient(app)

    with client.stream("GET", "/events") as response:
        assert response.headers["content-type"].startswith("text/event-stream")
        assert response.headers["cache-control"] == "no-cache"
        assert response.headers["x-content-type-options"] == "nosniff"

        events = []
        for line in response.iter_lines():
            if not line:
                continue
            events.append(line)
            if len(events) == 1:
                app.state.sse_gate.set()
            if len(events) == 2:
                break

    assert events == ["data: one", "data: two"]
    # Proves the first event reached the client before the generator resumed.
    assert app.state.sse_released == {"before_second": True}


# ---------------------------------------------------------------------------
# Representative routes on the real app
# ---------------------------------------------------------------------------


class TestRealApp:
    def test_health_json_keeps_content_type(self, client):
        response = client.get("/api/health")

        assert response.status_code == 200
        assert response.headers["content-type"].startswith("application/json")
        for name, value in BASE_SECURITY_HEADERS.items():
            assert response.headers[name] == value
        assert "strict-transport-security" not in response.headers

    def test_authed_json_keeps_content_type_and_is_no_store(self, client, auth_headers):
        response = client.get("/api/auth/me", headers=auth_headers)

        assert response.status_code == 200
        assert response.headers["content-type"].startswith("application/json")
        assert response.headers["cache-control"] == "no-store"

    def test_login_json_keeps_content_type_and_is_no_store(
        self, client, test_user, test_password
    ):
        response = client.post(
            "/api/auth/login",
            json={"email": test_user.email, "password": test_password},
        )

        assert response.status_code == 200
        assert response.headers["content-type"].startswith("application/json")
        assert response.headers["cache-control"] == "no-store"

    def test_docs_html_keeps_content_type(self, client):
        response = client.get("/docs")

        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/html")
        assert response.headers["x-frame-options"] == "DENY"

    def test_cors_preflight_keeps_cors_and_gains_headers(self, client):
        response = client.options(
            "/api/auth/me",
            headers={
                "Origin": "https://alphashri.pages.dev",
                "Access-Control-Request-Method": "GET",
            },
        )

        assert response.status_code == 204
        assert (
            response.headers["access-control-allow-origin"]
            == "https://alphashri.pages.dev"
        )
        assert response.headers["x-content-type-options"] == "nosniff"

    def test_cors_simple_request_keeps_cors_and_gains_headers(self, client):
        response = client.get(
            "/api/health", headers={"Origin": "https://alphashri.pages.dev"}
        )

        assert response.status_code == 200
        assert (
            response.headers["access-control-allow-origin"]
            == "https://alphashri.pages.dev"
        )
        assert response.headers["x-content-type-options"] == "nosniff"
