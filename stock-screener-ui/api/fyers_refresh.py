"""Fyers access-token refresh helpers.

Fyers access tokens expire daily at 06:00 IST. A refresh token (~15 days) can be
exchanged for a new access token without a full OAuth login, provided the user's
``FYERS_PIN`` is configured. Refresh tokens are NOT renewed automatically — once
the 15-day window lapses a full OAuth login is required.
"""

import hashlib
import os
import logging
import threading
from datetime import datetime, timedelta
from typing import Optional

import httpx

import config
from db.models import get_shared_broker_token, save_broker_token

logger = logging.getLogger(__name__)

FYERS_REFRESH_URL = "https://api-t1.fyers.in/api/v3/validate-refresh-token"
FYERS_REFRESH_INTERVAL_SEC = 300
REFRESH_TOKEN_TTL_DAYS = 15
# Bounded timeout: fail fast on connect issues, but allow enough time for the
# refresh endpoint. Used by the sync refresh path (which may run in a worker
# thread via ensure_fyers_access_token_async / fyers_refresh_task).
FYERS_REFRESH_HTTP_TIMEOUT = httpx.Timeout(15.0, connect=5.0)

_lock = threading.Lock()


class FyersRefreshError(Exception):
    """Base class for Fyers refresh failures."""


class FyersPinMissingError(FyersRefreshError):
    """FYERS_PIN is not configured."""


class FyersRefreshTokenMissingError(FyersRefreshError):
    """No refresh token is stored."""


class FyersRefreshTokenExpiredError(FyersRefreshError):
    """The stored refresh token is expired or invalid."""


class FyersUpstreamError(FyersRefreshError):
    """The Fyers refresh endpoint returned an error."""


def _fyers_app_hash(app_id: str, secret: str) -> str:
    return hashlib.sha256(f"{app_id}:{secret}".encode()).hexdigest()


def _http_post(url, *, json, timeout):
    """Thin wrapper so tests can patch the transport."""
    return httpx.post(url, json=json, timeout=timeout)


def _parse_ts(value):
    if value is None:
        return None
    if isinstance(value, str):
        value = value.replace("Z", "+00:00")
        value = datetime.fromisoformat(value)
    if isinstance(value, datetime) and value.tzinfo is None:
        value = value.replace(tzinfo=config.IST)
    return value


def _refresh_token_valid(token_data: Optional[dict]) -> bool:
    if not token_data or not token_data.get("refresh_token"):
        return False
    ts = token_data.get("refresh_token_timestamp")
    if ts is None:
        # No timestamp recorded: assume still valid (legacy rows).
        return True
    try:
        expiry = _parse_ts(ts).astimezone(config.IST) + timedelta(days=REFRESH_TOKEN_TTL_DAYS)
        return expiry > datetime.now(config.IST)
    except Exception:
        return False


def _refresh_token_valid_at(token_data: Optional[dict], now_ist: datetime) -> bool:
    if not token_data or not token_data.get("refresh_token"):
        return False
    ts = token_data.get("refresh_token_timestamp")
    if ts is None:
        return True
    try:
        expiry = _parse_ts(ts).astimezone(config.IST) + timedelta(days=REFRESH_TOKEN_TTL_DAYS)
        return expiry > now_ist
    except Exception:
        return False


def _access_token_expired(token_data: dict, now_ist: datetime) -> bool:
    access = token_data.get("access_token")
    if not access:
        return True
    ts = token_data.get("token_timestamp")
    if ts is None:
        return False
    try:
        t = _parse_ts(ts).astimezone(config.IST)
        expires = t.replace(hour=6, minute=0, second=0, microsecond=0)
        if expires <= t:
            expires = expires + timedelta(days=1)
        return expires <= now_ist
    except Exception:
        return True


def should_refresh_access_token(token_data: Optional[dict], now_ist: Optional[datetime] = None) -> bool:
    """Pure scheduler decision: should we attempt a refresh right now?"""
    if now_ist is None:
        now_ist = datetime.now(config.IST)
    if not token_data or not token_data.get("refresh_token"):
        return False
    if not _refresh_token_valid_at(token_data, now_ist):
        return False
    return _access_token_expired(token_data, now_ist)


def is_refresh_due(*args, **kwargs) -> bool:
    """Accepts (now_ist, token_data) or (token_data, now_ist=None)."""
    if "token_data" in kwargs:
        td = kwargs["token_data"]
        now = kwargs.get("now_ist", None)
        return should_refresh_access_token(td, now)
    if len(args) == 2:
        # Heuristic: if first arg is datetime, treat as (now, token_data)
        if isinstance(args[0], datetime):
            return should_refresh_access_token(args[1], args[0])
        return should_refresh_access_token(args[0], args[1])
    if len(args) == 1:
        return should_refresh_access_token(args[0])
    return False


def refresh_fyers_access_token() -> str:
    """Exchange the stored refresh token for a new access token.

    Returns the new access token. Raises a typed :class:`FyersRefreshError`
    subclass on failure. Never logs secrets.
    """
    token_data = get_shared_broker_token("fyers")
    refresh_token = (token_data or {}).get("refresh_token")
    if not refresh_token:
        raise FyersRefreshTokenMissingError(
            "No Fyers refresh token stored; complete one OAuth login to enable refresh."
        )

    pin = os.getenv("FYERS_PIN") or getattr(config, "FYERS_PIN", None)
    if not pin:
        raise FyersPinMissingError(
            "FYERS_PIN is not set; add it to .env to enable automatic Fyers refresh."
        )

    client_id = os.getenv("FYERS_CLIENT_ID") or getattr(config, "FYERS_CLIENT_ID", None)
    secret_id = os.getenv("FYERS_SECRET_ID") or getattr(config, "FYERS_SECRET_ID", None)
    if not client_id or not secret_id:
        raise FyersRefreshError("FYERS_CLIENT_ID and FYERS_SECRET_ID must be set.")

    app_hash = _fyers_app_hash(client_id, secret_id)
    payload = {
        "grant_type": "refresh_token",
        "appIdHash": app_hash,
        "refresh_token": refresh_token,
        "pin": pin,
    }

    try:
        response = _http_post(FYERS_REFRESH_URL, json=payload, timeout=FYERS_REFRESH_HTTP_TIMEOUT)
    except Exception as exc:  # noqa: BLE001
        raise FyersUpstreamError(f"Fyers refresh request failed: {exc}") from exc

    if response.status_code != 200:
        raise FyersUpstreamError(
            f"Fyers refresh failed (HTTP {response.status_code})."
        )

    try:
        data = response.json()
    except Exception as exc:  # noqa: BLE001
        raise FyersUpstreamError("Fyers refresh returned a non-JSON response.") from exc

    if data.get("s") != "ok":
        msg = data.get("message") or data.get("msg") or "unknown error"
        low = str(msg).lower()
        if "expir" in low or "invalid" in low:
            raise FyersRefreshTokenExpiredError(
                f"Fyers refresh token is expired or invalid: {msg}"
            )
        raise FyersUpstreamError(f"Fyers refresh failed: {msg}")

    access_token = data.get("access_token")
    if not access_token:
        raise FyersUpstreamError("No access_token in Fyers refresh response.")

    new_refresh = data.get("refresh_token")
    save_broker_token(
        "fyers",
        access_token,
        user_id=None,
        refresh_token=new_refresh if new_refresh else None,
    )
    logger.info("Fyers access token refreshed successfully.")
    return access_token


def ensure_fyers_access_token() -> str:
    """Return a valid Fyers access token, refreshing when necessary.

    Refreshes only when the current access token is expired/absent AND a
    (still valid) refresh token exists. A lock prevents concurrent refreshes.
    Raises a typed error when refresh is not possible.
    """
    with _lock:
        token_data = get_shared_broker_token("fyers")
        access_token = (token_data or {}).get("access_token")

        # Determine whether the access token is still valid.
        access_valid = False
        if access_token:
            try:
                from api.brokers import _get_fyers_status

                status = _get_fyers_status()
                access_valid = bool(status.get("connected"))
            except Exception:  # noqa: BLE001
                access_valid = True

        if access_token and access_valid:
            return access_token

        refresh_token = (token_data or {}).get("refresh_token")
        if not refresh_token:
            raise FyersRefreshTokenMissingError(
                "No Fyers refresh token stored; complete one OAuth login to enable refresh."
            )
        if not _refresh_token_valid(token_data):
            raise FyersRefreshTokenExpiredError(
                "Fyers refresh token expired (15-day limit); re-authenticate via OAuth."
            )

        return refresh_fyers_access_token()


async def ensure_fyers_access_token_async() -> str:
    """Async wrapper: run the blocking ensure/refresh path in a worker thread.

    Keeps the event loop free when callers are in async context. The underlying
    refresh uses a bounded HTTP timeout.
    """
    import asyncio

    return await asyncio.to_thread(ensure_fyers_access_token)


async def fyers_refresh_task():
    """Background loop: keep the Fyers access token valid (skip in CI_MODE)."""
    import asyncio

    while True:
        try:
            await ensure_fyers_access_token_async()
        except FyersRefreshError as exc:
            logger.warning("Fyers refresh skipped: %s", exc)
        except Exception as exc:  # noqa: BLE001
            logger.warning("Fyers refresh error: %s", exc)
        try:
            await asyncio.sleep(FYERS_REFRESH_INTERVAL_SEC)
        except asyncio.CancelledError:
            raise
