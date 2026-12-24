"""Size-aware gzip level for the API's JSON responses.

Gzip is the last big CPU cost on the multi-MB read endpoints (market snapshot,
chart-pattern results): level 5 spends 200-400 ms deflating a ~7-9 MB JSON body
that the client re-fetches every few seconds. Level 1 produces 10-30% more
bytes but 3-4x faster (measured on the real wire payloads, see the lane
report), and for a >1 MB body that trade is a clear latency win. Small
responses keep the configured level exactly -- they compress in
sub-millisecond time, so there is nothing to win and their wire size would
only grow.

The middleware is a drop-in ``GZipMiddleware``: same constructor knobs, same
``minimum_size``/``exclude_content_types`` behaviour, same ``Vary`` handling.
Only the level used for one-shot bodies at or above ``LARGE_BODY_MIN_BYTES``
changes.
"""

from __future__ import annotations

from starlette.datastructures import Headers
from starlette.middleware.gzip import (
    GZipMiddleware,
    GZipResponder,
    IdentityResponder,
)
from starlette.types import ASGIApp, Receive, Scope, Send

#: Bodies at or above this size are compressed at ``LARGE_BODY_COMPRESSLEVEL``.
#: 1 MiB is well above every small read endpoint and below the multi-MB ones.
LARGE_BODY_MIN_BYTES = 1024 * 1024
#: Level for large bodies: ~3-4x faster than 5 for ~10-30% more bytes.
LARGE_BODY_COMPRESSLEVEL = 1
#: Bodies below this are not compressed at all (Starlette's ``minimum_size``).
MIN_GZIP_BYTES = 1024


def compresslevel_for_size(size: int, default: int = 5) -> int:
    """Gzip level for a one-shot body of ``size`` bytes.

    Small bodies keep ``default``; large ones drop to
    ``LARGE_BODY_COMPRESSLEVEL``. Deterministic, so the middleware and a
    endpoint that caches pre-compressed bytes always agree on the level.
    """
    if size >= LARGE_BODY_MIN_BYTES:
        return LARGE_BODY_COMPRESSLEVEL
    return default


class SizeAwareGZipMiddleware(GZipMiddleware):
    """``GZipMiddleware`` that lowers the level for large one-shot bodies.

    Streaming responses (``more_body``) keep the configured level: their size
    is unknown up front and SSE is excluded anyway.
    """

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":  # pragma: no cover - mirrors Starlette
            await self.app(scope, receive, send)
            return
        headers = Headers(scope=scope)
        responder: ASGIApp
        if "gzip" in headers.get("Accept-Encoding", ""):
            responder = _SizeAwareGZipResponder(
                self.app,
                self.minimum_size,
                compresslevel=self.compresslevel,
                thread_minimum_size=self.thread_minimum_size,
                exclude_content_types=self.exclude_content_types,
            )
        else:
            responder = IdentityResponder(
                self.app,
                self.minimum_size,
                exclude_content_types=self.exclude_content_types,
            )
        await responder(scope, receive, send)


class _SizeAwareGZipResponder(GZipResponder):
    def _compress_body(self, body: bytes, more_body: bool) -> bytes:
        # The compressor is created lazily on first use, so the level can be
        # chosen from the actual body size before it exists. A one-shot body
        # is the whole response; a streaming one keeps the configured level.
        if self._compressor is None and not more_body:
            self.compresslevel = compresslevel_for_size(
                len(body), self.compresslevel
            )
        return super()._compress_body(body, more_body)
