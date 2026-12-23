"""Shared auth/origin policy for WebSocket handshakes.

WebSocket clients cannot set an ``Authorization`` header, so browser clients
pass the app JWT as a ``?token=`` query parameter. :func:`require_ws_auth`
validates it exactly like ``api.auth.get_current_user`` does for REST, for the
parts that are expressible without a request dependency:

- signature/expiry via :func:`api.auth.decode_token`,
- ``type == "access"``,
- the token's ``sid`` (refresh-session id) is still active in
  ``UserSession``, so logout/rotation/replay revocation also closes live
  streams instead of leaving the access token valid for its full lifetime.

A missing/invalid/revoked token raises ``HTTPException(401)`` before
``accept()``, which Starlette turns into a real HTTP 401 handshake denial.

:func:`require_ws_origin` is the browser-side companion: a present ``Origin``
must be one of the app's allowed origins (the same list CORS uses). A missing
``Origin`` is a non-browser client and is allowed; a foreign one is rejected
with 403 before the socket is accepted. It is independent of auth because the
public news/sector fan-out streams carry no token.
"""

from __future__ import annotations

import asyncio
from typing import Optional

import config
from fastapi import HTTPException, WebSocket

__all__ = ["require_ws_auth", "require_ws_origin"]


def _handshake_error(status_code: int, detail: str) -> HTTPException:
    return HTTPException(
        status_code=status_code,
        detail=detail,
        headers={"WWW-Authenticate": "Bearer"},
    )


async def require_ws_auth(token: Optional[str]) -> None:
    """Require a valid, unrevoked access JWT, else raise 401 pre-accept."""
    payload = None
    if token:
        try:
            from api.auth import decode_token

            payload = decode_token(token)
        except Exception:  # noqa: BLE001 - any decode failure is unauthenticated
            payload = None
    if not payload or payload.get("type") != "access":
        raise _handshake_error(401, "Not authenticated")

    session_id = payload.get("sid")
    if session_id:
        from api.auth import session_is_active

        # DB I/O stays off the event loop, like get_current_user's threadpool.
        if not await asyncio.to_thread(session_is_active, str(session_id)):
            raise _handshake_error(401, "Session has been revoked")


def require_ws_origin(websocket: WebSocket) -> None:
    """Reject a foreign browser Origin before accept; allow an absent one.

    Browsers always send ``Origin`` on a WebSocket handshake, so a present but
    disallowed value means a page from another site is driving the socket.
    Native/CLI clients send no Origin and are unaffected.
    """
    origin = websocket.headers.get("origin")
    if origin and not config.is_origin_allowed(origin):
        raise _handshake_error(403, "Origin not allowed")
