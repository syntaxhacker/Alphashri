"""Shared-secret gate for the TradingView webhook receivers.

TradingView can only POST a body to the configured URL (it cannot set custom
headers), so the secret is accepted from either the ``X-Webhook-Secret``
header (curl/tests) or a ``secret`` / ``webhook_secret`` field in the JSON
body. Set ``TV_WEBHOOK_SECRET`` to require it; when unset the receivers keep
their legacy open behaviour and the caller logs a warning. Independent of the
secret, the receivers bind to loopback only and ``/shutdown`` additionally
checks the peer address.

Kept dependency-free so the receivers and their tests can import it whether
they run as package modules or as plain scripts.
"""

from __future__ import annotations

import hmac
import ipaddress
import os

SECRET_ENV = "TV_WEBHOOK_SECRET"
SECRET_HEADER = "X-Webhook-Secret"

__all__ = ["SECRET_ENV", "SECRET_HEADER", "is_loopback", "webhook_authorized", "webhook_secret"]


def webhook_secret() -> str:
    """Configured shared secret; empty means the legacy open mode."""
    return (os.environ.get(SECRET_ENV) or "").strip()


def webhook_authorized(headers, data) -> bool:
    """Whether a webhook request carries the configured secret.

    ``headers`` is any mapping with ``.get`` (the Flask request headers);
    ``data`` the parsed JSON body. Constant-time comparison, and an unset
    secret keeps the receiver open (local bind is the guard then).
    """
    expected = webhook_secret()
    if not expected:
        return True
    supplied = ""
    try:
        supplied = headers.get(SECRET_HEADER) or ""
    except Exception:  # noqa: BLE001 - a broken header mapping is "no secret"
        supplied = ""
    if not supplied and isinstance(data, dict):
        supplied = str(data.get("secret") or data.get("webhook_secret") or "")
    return bool(supplied) and hmac.compare_digest(str(supplied), expected)


def is_loopback(addr) -> bool:
    """True for a loopback peer; ``None`` means an in-process test client."""
    if not addr:
        return True
    try:
        return ipaddress.ip_address(str(addr)).is_loopback
    except ValueError:
        return False
