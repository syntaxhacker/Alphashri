"""Baseline HTTP security headers for every API response.

Deliberately a pure ASGI middleware: it only edits the ``http.response.start``
message, so streamed bodies (SSE included) pass through untouched and
unbuffered, and there is no per-request body work.

The CSP is the conservative, document-agnostic subset: it locks down framing,
plugin content and ``<base>`` hijacking but leaves script/style/connect/img
sources alone. That keeps the Swagger (``/docs``) and ReDoc (``/redoc``) HTML
pages loading their CDN assets, and it cannot break the SPA because the SPA is
served by its own host (Vite in dev, Cloudflare Pages in production), not by
this API. A full ``default-src`` policy belongs to that SPA host, where it can
be tested against ECharts inline styles, blob workers, ``data:`` images and the
dev websocket.
"""

from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

#: Conservative CSP for API-served documents (JSON, SSE, images, docs HTML).
CONTENT_SECURITY_POLICY = "frame-ancestors 'none'; object-src 'none'; base-uri 'self'"

#: Headers that are always safe on an API response (no document capabilities).
BASE_SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "Content-Security-Policy": CONTENT_SECURITY_POLICY,
}

#: One year, no ``includeSubDomains``: the API may share a parent domain with
#: HTTP-only services, and pinning subdomains is a deployment decision.
HSTS_VALUE = "max-age=31536000"

#: Auth endpoints mint credentials, so their JSON is never cacheable even
#: though the request itself carries no ``Authorization`` header yet.
_PRIVATE_PATH_PREFIXES = ("/api/auth/",)


def _is_https(scope: Scope, request_headers: Headers) -> bool:
    """True when the client spoke HTTPS, directly or through a proxy."""
    if scope.get("scheme") == "https":
        return True
    # A TLS-terminating proxy that does not rewrite the scheme still forwards
    # this. HSTS from a plain-HTTP response is ignored by browsers, so trusting
    # a client-supplied value cannot weaken anything.
    proto = request_headers.get("x-forwarded-proto", "")
    return proto.split(",")[0].strip().lower() == "https"


class SecurityHeadersMiddleware:
    """Append baseline security headers to every HTTP response.

    Route-set headers always win (``setdefault`` semantics): conditional-GET
    routes keep their ``ETag``/``Cache-Control``, SSE keeps ``no-cache`` and
    logo responses keep their immutable caching.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        request_headers = Headers(scope=scope)
        send_hsts = _is_https(scope, request_headers)
        path = scope.get("path", "")
        # Credentialed JSON must not land in a browser/shared cache. Requests
        # with a bearer token, plus the auth endpoints that mint one.
        no_store = bool(request_headers.get("authorization")) or path.startswith(
            _PRIVATE_PATH_PREFIXES
        )

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                for name, value in BASE_SECURITY_HEADERS.items():
                    if name not in headers:
                        headers[name] = value
                if send_hsts and "strict-transport-security" not in headers:
                    headers["Strict-Transport-Security"] = HSTS_VALUE
                if (
                    no_store
                    and "cache-control" not in headers
                    and headers.get("content-type", "").startswith("application/json")
                ):
                    headers["Cache-Control"] = "no-store"
            await send(message)

        await self.app(scope, receive, send_with_headers)
