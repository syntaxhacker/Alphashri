"""Size-aware gzip level: small bodies keep level 5, large ones drop to 1.

Drives the ASGI app directly (TestClient decodes gzip, so it cannot see the
wire bytes) and compares the wire output with the exact zlib streaming call
Starlette's ``GZipResponder`` makes, at each level.
"""
from __future__ import annotations

import asyncio
import zlib
from sys import path as sys_path
from pathlib import Path

import pytest
from fastapi import FastAPI
from starlette.responses import Response

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys_path:
    sys_path.insert(0, str(ROOT))

pytestmark = pytest.mark.unit

from api.gzip_middleware import (  # noqa: E402
    LARGE_BODY_COMPRESSLEVEL,
    LARGE_BODY_MIN_BYTES,
    SizeAwareGZipMiddleware,
    compresslevel_for_size,
)

BODY = b"".join(
    b'{"symbol":"SYM%05d","close":%d.5,"sector":"Technology","rsi":%d.2},'
    % (i, 100 + i % 4000, 20 + i % 70)
    for i in range(40_000)
)


def _gz(body: bytes, level: int) -> bytes:
    comp = zlib.compressobj(level, zlib.DEFLATED, 16 + zlib.MAX_WBITS)
    return comp.compress(body) + comp.flush()


async def _raw_get(app, accept_encoding: str):
    sent = []
    scope = {
        "type": "http",
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": "/",
        "raw_path": b"/",
        "query_string": b"",
        "root_path": "",
        "headers": [
            (b"accept-encoding", accept_encoding.encode()),
            (b"host", b"testserver"),
        ],
        "state": {},
        "client": ("testclient", 50000),
        "server": ("testserver", 80),
    }

    async def receive():
        return {"type": "http.request", "body": b""}

    async def send(message):
        sent.append(message)

    await app(scope, receive, send)
    start = next(m for m in sent if m["type"] == "http.response.start")
    body = b"".join(
        m.get("body", b"") for m in sent if m["type"] == "http.response.body"
    )
    return start["status"], dict(start["headers"]), body


def _app(body: bytes) -> FastAPI:
    app = FastAPI()

    @app.get("/")
    def get():
        return Response(content=body, media_type="application/json")

    app.add_middleware(
        SizeAwareGZipMiddleware, minimum_size=1024, compresslevel=5
    )
    return app


def test_compresslevel_for_size_policy():
    assert LARGE_BODY_COMPRESSLEVEL == 1
    assert compresslevel_for_size(0) == 5
    assert compresslevel_for_size(LARGE_BODY_MIN_BYTES - 1) == 5
    assert compresslevel_for_size(LARGE_BODY_MIN_BYTES) == 1
    assert compresslevel_for_size(50 * LARGE_BODY_MIN_BYTES) == 1
    # A caller with a different base level keeps it for small bodies.
    assert compresslevel_for_size(2048, default=9) == 9


def test_large_body_uses_low_level_and_roundtrips():
    assert len(BODY) > LARGE_BODY_MIN_BYTES
    status, headers, wire = asyncio.run(_raw_get(_app(BODY), "gzip"))

    assert status == 200
    assert headers[b"content-encoding"] == b"gzip"
    assert b"accept-encoding" in headers[b"vary"].lower()
    assert wire == _gz(BODY, 1)
    assert wire != _gz(BODY, 5)
    assert zlib.decompress(wire, 16 + zlib.MAX_WBITS) == BODY


def test_small_body_keeps_the_configured_level():
    small = BODY[:2048]
    assert 1024 <= len(small) < LARGE_BODY_MIN_BYTES
    status, headers, wire = asyncio.run(_raw_get(_app(small), "gzip"))

    assert status == 200
    assert headers[b"content-encoding"] == b"gzip"
    assert wire == _gz(small, 5)
    assert zlib.decompress(wire, 16 + zlib.MAX_WBITS) == small


def test_tiny_body_is_not_compressed():
    tiny = b"{}"
    status, headers, wire = asyncio.run(_raw_get(_app(tiny), "gzip"))

    assert status == 200
    assert b"content-encoding" not in headers
    assert wire == tiny


def test_identity_when_client_does_not_accept_gzip():
    status, headers, wire = asyncio.run(_raw_get(_app(BODY), "identity"))

    assert status == 200
    assert b"content-encoding" not in headers
    assert wire == BODY
