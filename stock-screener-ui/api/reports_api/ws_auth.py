"""Shared auth for the report WebSocket handshakes.

Both the nifty and fyers streams accept the app JWT as a ``?token=`` query
parameter (browsers cannot set an ``Authorization`` header on ``WebSocket``).
This module validates it exactly like ``api.auth.get_current_user`` does for
REST, for the parts that are expressible without a request dependency:

- signature/expiry via :func:`api.auth.decode_token`,
- ``type == "access"``,
- the token's ``sid`` (refresh-session id) is still active in
  ``UserSession``, so logout/rotation/replay revocation also closes live
  streams instead of leaving the access token valid for its full lifetime.

A missing/invalid/revoked token raises ``HTTPException(401)`` before
``accept()``, which Starlette turns into a real HTTP 401 handshake denial.
"""

from __future__ import annotations

import asyncio
from typing import Optional

from fastapi import HTTPException

__all__ = ["require_ws_auth"]


def _handshake_401(detail: str = "Not authenticated") -> HTTPException:
    return HTTPException(
        status_code=401,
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
        raise _handshake_401()

    session_id = payload.get("sid")
    if session_id:
        from api.auth import session_is_active

        # DB I/O stays off the event loop, like get_current_user's threadpool.
        if not await asyncio.to_thread(session_is_active, str(session_id)):
            raise _handshake_401("Session has been revoked")
