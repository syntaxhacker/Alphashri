"""The single Upstox credential for this app.

``get_upstox_token()`` is the only resolver: it reads ``UPSTOX_ANALYTICS_TOKEN``
from the environment, strips surrounding whitespace and raises
``fastapi.HTTPException(503)`` when the value is unset or blank. The app places
no orders, so there is no second credential source: no OAuth database row, no
token file, no legacy environment variable, no in-process cache and no token
validation call.

The 503 detail is structured (``code``/``message``/``hint``) so clients can
render an action the user can take; the environment variable name goes to the
server log only.

The names at the bottom are deprecated API-compatible shims kept so later
waves can migrate consumers in separate commits; Wave 5 deletes them. They
contain no resolution logic of their own.
"""

import logging
import os

from fastapi import HTTPException

logger = logging.getLogger(__name__)

UPSTOX_ANALYTICS_TOKEN_ENV = "UPSTOX_ANALYTICS_TOKEN"

#: Client-facing shape. Keep in sync with
#: ``api.options.UPSTOX_CREDENTIAL_MISSING_DETAIL``.
_MISSING_TOKEN_DETAIL = {
    "code": "upstox_credential_missing",
    "message": "Upstox isn't connected, so live market data can't load.",
    "hint": "Reconnect Upstox in Settings → Brokers, then retry.",
}


def read_analytics_token() -> str:
    """Pure read for non-HTTP callers (scripts): stripped token, or "" when unset.

    No fallback of any kind: the config snapshot is deliberately not
    consulted, so ``get_upstox_token`` keeps re-reading the environment on
    every call and 503ing when it is blank (pinned by tests).
    """
    return os.environ.get(UPSTOX_ANALYTICS_TOKEN_ENV, "").strip()


def get_upstox_token() -> str:
    """The single Upstox credential: UPSTOX_ANALYTICS_TOKEN, no fallbacks."""
    value = read_analytics_token()
    if not value:
        # Operator detail (the env var name) stays server-side; the response
        # carries only user prose and one action.
        logger.warning(
            "Upstox credential not configured: %s is unset or blank",
            UPSTOX_ANALYTICS_TOKEN_ENV,
        )
        raise HTTPException(status_code=503, detail=dict(_MISSING_TOKEN_DETAIL))
    return value


# Deprecated shims (Wave 5): all paths resolve through the one function above.

resolve_analytics_token = get_upstox_token


def resolve_upstox_token(*, use_env: bool = False, cache_ttl: float = 0.0) -> str:
    """Deprecated shim: legacy options are ignored; delegates to get_upstox_token."""
    return get_upstox_token()


def require_upstox_token(*, use_env: bool = False, cache_ttl: float = 0.0) -> str:
    """Deprecated shim: legacy options are ignored; delegates to get_upstox_token."""
    return get_upstox_token()


def clear_upstox_token_cache() -> None:
    """Deprecated shim: no cache exists any more; kept as a no-op until Wave 5."""
    return None
