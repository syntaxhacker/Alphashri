from __future__ import annotations

import hashlib
import logging
import secrets
import threading
import time
from datetime import datetime, timedelta
from typing import Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import RedirectResponse
from fastapi.security import HTTPAuthorizationCredentials

from api.auth import decode_token, get_current_user, security
from api.upstox_token import UPSTOX_ANALYTICS_TOKEN_ENV, get_upstox_token
import config

router = APIRouter(prefix="/api/brokers", tags=["brokers"])

logger = logging.getLogger(__name__)

FYERS_BASE = "https://api-t1.fyers.in/api/v3"


def _get_upstox_status() -> dict:
    """The analytics token is the only Upstox credential; no OAuth state exists."""
    try:
        get_upstox_token()
        configured = True
    except HTTPException:
        configured = False

    return {
        "connected": configured,
        "broker": "upstox",
        "expires_in_hours": None,
        "expires_at": None,
        "source": UPSTOX_ANALYTICS_TOKEN_ENV,
    }


@router.get("/status")
async def get_broker_status(broker: str = Query("upstox")):
    """Broker connection status. ``?broker=upstox`` (default) or ``fyers``."""
    if (broker or "").strip().lower() == "fyers":
        return _get_fyers_status()
    return _get_upstox_status()


# ---------------------------------------------------------------------------
# Fyers (API v3)
# ---------------------------------------------------------------------------

# One-time OAuth states. The callback is a browser redirect from Fyers, so it
# carries no bearer token: the state is what proves this browser started the
# flow. It is random, server-side, short-lived, single-use, and mirrored into
# an HttpOnly cookie so a state minted for one browser cannot be replayed in
# another (login CSRF: an attacker's Fyers account replacing the shared one).
FYERS_OAUTH_STATE_TTL_SECONDS = 600
FYERS_OAUTH_STATE_MAX = 1024
FYERS_OAUTH_STATE_COOKIE = "fyers_oauth_state"
FYERS_OAUTH_COOKIE_PATH = "/api/brokers/fyers"

# state -> (user_id or None, monotonic expiry).
_oauth_states: dict[str, tuple[Optional[int], float]] = {}
_oauth_states_lock = threading.Lock()


def _prune_oauth_states_locked(now: float) -> None:
    for key, (_, expires_at) in list(_oauth_states.items()):
        if expires_at <= now:
            _oauth_states.pop(key, None)
    while len(_oauth_states) > FYERS_OAUTH_STATE_MAX:
        oldest = min(_oauth_states, key=lambda key: _oauth_states[key][1])
        _oauth_states.pop(oldest, None)


def _issue_oauth_state(user_id: Optional[int] = None) -> str:
    state = secrets.token_urlsafe(32)
    now = time.monotonic()
    with _oauth_states_lock:
        _oauth_states[state] = (user_id, now + FYERS_OAUTH_STATE_TTL_SECONDS)
        _prune_oauth_states_locked(now)
    return state


def _consume_oauth_state(state: Optional[str]) -> Optional[tuple[Optional[int], float]]:
    """Redeem a state exactly once; None for absent, unknown, expired or reused."""
    if not state or len(state) > 256:
        return None
    with _oauth_states_lock:
        record = _oauth_states.pop(state, None)
        if record is None or record[1] <= time.monotonic():
            return None
        return record


def clear_oauth_states() -> None:
    with _oauth_states_lock:
        _oauth_states.clear()


def _invalid_state_error() -> HTTPException:
    return HTTPException(
        status_code=403,
        detail={
            "code": "fyers_invalid_state",
            "message": (
                "Invalid or expired Fyers connect state. "
                "Reconnect Fyers from Settings."
            ),
        },
    )


def _optional_user_id(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(security),
) -> Optional[int]:
    """Bind the state to a user when the caller is authenticated.

    The popup flow cannot send a bearer token, so this is optional: the cookie
    binding still protects unauthenticated browser initiations.
    """
    if credentials is None:
        return None
    payload = decode_token(credentials.credentials)
    if not payload or payload.get("type") != "access":
        return None
    try:
        return int(payload.get("sub"))
    except (TypeError, ValueError):
        return None


def _get_fyers_credentials():
    """Fyers app credentials from centralized config."""
    return config.FYERS_CLIENT_ID, config.FYERS_SECRET_ID


def _fyers_app_hash(app_id: str, secret: str) -> str:
    return hashlib.sha256(f"{app_id}:{secret}".encode()).hexdigest()


def _get_fyers_status() -> dict:
    from db.models import get_shared_broker_token

    token_data = get_shared_broker_token("fyers")
    if not token_data or not token_data.get("access_token"):
        return {
            "connected": False,
            "broker": "fyers",
            "expires_in_hours": None,
            "expires_at": None,
            "source": None,
            "refresh_available": False,
            "refresh_expires_at": None,
            "reauth_required": True,
        }

    expires_in_hours = None
    expires_at = None
    ts = token_data.get("token_timestamp")
    if ts:
        try:
            token_time = datetime.fromisoformat(ts.replace("Z", "+00:00")) if isinstance(ts, str) else ts
            # `token_timestamp` is written as a naive IST wall clock, so a
            # missing tzinfo means IST — not UTC. Assuming UTC shifted the wall
            # clock 5h30m and mis-reported the expiry in both directions.
            if token_time.tzinfo is None:
                token_time = token_time.replace(tzinfo=config.IST)
            # Fyers access tokens expire at 06:00 IST (the next occurrence).
            token_ist = token_time.astimezone(config.IST)
            expires = token_ist.replace(hour=6, minute=0, second=0, microsecond=0)
            if expires <= token_ist:
                expires = expires + timedelta(days=1)
            now = datetime.now(config.IST)
            expires_in_hours = round((expires - now).total_seconds() / 3600, 2)
            expires_at = expires.isoformat()
        except Exception:
            pass

    # Refresh-token (15-day) bookkeeping. Never expose the token itself.
    refresh_token = token_data.get("refresh_token")
    refresh_token_ts = token_data.get("refresh_token_timestamp")
    refresh_expires_at = None
    refresh_available = bool(refresh_token)
    if refresh_token and refresh_token_ts:
        try:
            rtime = datetime.fromisoformat(refresh_token_ts.replace("Z", "+00:00")) if isinstance(refresh_token_ts, str) else refresh_token_ts
            if rtime.tzinfo is None:
                rtime = rtime.replace(tzinfo=config.IST)
            refresh_expiry = rtime.astimezone(config.IST) + timedelta(days=15)
            refresh_expires_at = refresh_expiry.isoformat()
            if refresh_expiry <= datetime.now(config.IST):
                refresh_available = False
        except Exception:
            pass
    reauth_required = not refresh_available

    if expires_in_hours is not None and expires_in_hours <= 0:
        return {
            "connected": False,
            "broker": "fyers",
            "expires_in_hours": 0,
            "expires_at": expires_at,
            "source": "database",
            "refresh_available": refresh_available,
            "refresh_expires_at": refresh_expires_at,
            "reauth_required": reauth_required,
        }

    return {
        "connected": True,
        "broker": "fyers",
        "expires_in_hours": expires_in_hours,
        "expires_at": expires_at,
        "source": "database",
        "refresh_available": refresh_available,
        "refresh_expires_at": refresh_expires_at,
        "reauth_required": reauth_required,
    }


@router.get("/fyers/auth")
async def fyers_auth(
    request: Request,
    user_id: Optional[int] = Depends(_optional_user_id),
):
    """Redirect to the Fyers v3 OAuth authorization URL."""
    app_id, secret = _get_fyers_credentials()
    if not app_id or not secret:
        logger.error(
            "Fyers OAuth is not configured: FYERS_CLIENT_ID and FYERS_SECRET_ID must be set"
        )
        raise HTTPException(
            status_code=500,
            detail="Fyers is not configured. Contact your administrator.",
        )

    state = _issue_oauth_state(user_id)
    redirect_uri = f"{config.API_BASE_URL}/api/brokers/fyers/callback"
    auth_url = (
        f"{FYERS_BASE}/generate-authcode?client_id={app_id}"
        f"&redirect_uri={redirect_uri}&response_type=code&state={state}"
    )
    response = RedirectResponse(url=auth_url)
    # SameSite=Lax: the cookie must survive Fyers' top-level redirect back.
    response.set_cookie(
        FYERS_OAUTH_STATE_COOKIE,
        state,
        max_age=FYERS_OAUTH_STATE_TTL_SECONDS,
        httponly=True,
        samesite="lax",
        secure=request.url.scheme == "https",
        path=FYERS_OAUTH_COOKIE_PATH,
    )
    return response


@router.get("/fyers/callback")
async def fyers_callback(
    request: Request,
    auth_code: str = Query(None),
    code: str = Query(None),
    state: str = Query(None),
):
    """Exchange the Fyers auth_code for an access token and store it."""
    if request.cookies.get(FYERS_OAUTH_STATE_COOKIE) != state:
        raise _invalid_state_error()
    state_record = _consume_oauth_state(state)
    if state_record is None:
        raise _invalid_state_error()
    initiating_user_id = state_record[0]

    token_code = auth_code or code
    if not token_code:
        raise HTTPException(status_code=400, detail="Missing auth_code")

    app_id, secret = _get_fyers_credentials()
    if not app_id or not secret:
        logger.error(
            "Fyers OAuth is not configured: FYERS_CLIENT_ID and FYERS_SECRET_ID must be set"
        )
        raise HTTPException(
            status_code=500,
            detail="Fyers is not configured. Contact your administrator.",
        )

    payload = {
        "grant_type": "authorization_code",
        "appIdHash": _fyers_app_hash(app_id, secret),
        "code": token_code,
    }

    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            response = await client.post(
                f"{FYERS_BASE}/validate-authcode", json=payload
            )
    except httpx.RequestError:
        logger.warning("fyers auth-code exchange transport failure", exc_info=True)
        raise HTTPException(
            status_code=502,
            detail={
                "code": "fyers_unavailable",
                "message": "Fyers is temporarily unavailable. Retry shortly.",
            },
        )

    if response.status_code != 200:
        logger.warning(
            "fyers auth-code exchange HTTP %s: %s",
            response.status_code, response.text[:200],
        )
        raise HTTPException(
            status_code=502,
            detail={
                "code": "fyers_token_exchange_failed",
                "message": "Fyers rejected the auth code exchange. Reconnect Fyers in Settings.",
            },
        )

    data = response.json()
    access_token = data.get("access_token")
    if not access_token:
        logger.warning("fyers auth-code exchange returned no access_token")
        raise HTTPException(
            status_code=502,
            detail={
                "code": "fyers_token_exchange_failed",
                "message": "Fyers did not return an access token. Reconnect Fyers in Settings.",
            },
        )

    from db.models import save_broker_token

    # The Fyers connection is shared (read back with user_id NULL); the state
    # only authorises who may replace it.
    save_broker_token("fyers", access_token, user_id=None, refresh_token=data.get("refresh_token"))
    if initiating_user_id is not None:
        logger.info("fyers OAuth completed for user_id=%s", initiating_user_id)
    response = RedirectResponse(url=f"{config.FRONTEND_URL}/settings?fyers=connected")
    response.delete_cookie(FYERS_OAUTH_STATE_COOKIE, path=FYERS_OAUTH_COOKIE_PATH)
    return response


@router.post("/fyers/refresh")
async def fyers_refresh(user=Depends(get_current_user)):
    """Refresh the stored Fyers access token using the stored refresh token."""
    try:
        from api.fyers_refresh import ensure_fyers_access_token_async

        # The refresh POST is bounded HTTP; await the thread-offloaded variant
        # so this async route never blocks the event loop.
        await ensure_fyers_access_token_async()
    except Exception:
        logger.warning("fyers token refresh failed", exc_info=True)
        raise HTTPException(
            status_code=400,
            detail={
                "code": "fyers_refresh_failed",
                "message": "Fyers token refresh failed. Reconnect Fyers in Settings.",
            },
        )

    status = _get_fyers_status()
    return {
        "success": True,
        "connected": status.get("connected"),
        "expires_in_hours": status.get("expires_in_hours"),
        "expires_at": status.get("expires_at"),
        "refresh_available": status.get("refresh_available"),
        "refresh_expires_at": status.get("refresh_expires_at"),
    }


@router.post("/fyers/disconnect")
async def fyers_disconnect(user=Depends(get_current_user)):
    """Clear the stored Fyers token."""
    from db.models import delete_broker_token

    delete_broker_token("fyers", user_id=None)
    return {"success": True}
