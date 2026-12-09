#!/usr/bin/env python3
"""Upstox read-only credential access for the bot package.

The bot only reads market data, so its single credential is the Analytics Token
resolved by ``stock-screener-ui/api/upstox_token.py:get_upstox_token()``. The
resolver is loaded from that file (rather than reimplemented here) so both
processes share exactly one source. There is no OAuth exchange, token file,
database row, legacy env alias or validation call: validation would hit a
User-category endpoint that requires a whitelisted static IP.
"""

import importlib.util
from pathlib import Path
from typing import Dict, Optional

from fastapi import HTTPException

_RESOLVER_PATH = (
    Path(__file__).resolve().parents[2]
    / "stock-screener-ui"
    / "api"
    / "upstox_token.py"
)
_MISSING_TOKEN_MESSAGE = (
    "Upstox credential unavailable. Set UPSTOX_ANALYTICS_TOKEN in the environment."
)


def _load_resolver():
    """Load the app's resolver without importing the whole API package."""
    if not _RESOLVER_PATH.is_file():
        raise RuntimeError(_MISSING_TOKEN_MESSAGE)
    spec = importlib.util.spec_from_file_location(
        "_alphashri_upstox_token_resolver", _RESOLVER_PATH
    )
    if spec is None or spec.loader is None:
        raise RuntimeError(_MISSING_TOKEN_MESSAGE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.get_upstox_token


get_upstox_token = _load_resolver()


class UpstoxAuthHandler:
    """Read-only Upstox client credential holder.

    Kept as a class so existing callers can keep passing an ``auth_handler``
    around; every credential-bearing method delegates to the single resolver.
    """

    def __init__(self, api_key: str, api_secret: str, quiet: bool = False):
        self.api_key = api_key
        self.api_secret = api_secret
        self.access_token: Optional[str] = None
        self.quiet = quiet

        if not self.quiet:
            print("🔐 Upstox read-only credential holder initialized")

    def load_token(self) -> bool:
        """Resolve the single Analytics Token; no DB, file or env-alias lookup."""
        try:
            self.access_token = get_upstox_token()
        except HTTPException as exc:
            raise RuntimeError(_MISSING_TOKEN_MESSAGE) from exc
        return True

    def authenticate(self) -> bool:
        """Deprecated shim: resolve the read-only credential, no OAuth flow."""
        if self.access_token:
            return True
        try:
            return self.load_token()
        except RuntimeError:
            if not self.quiet:
                print(f"❌ {_MISSING_TOKEN_MESSAGE}")
            return False

    def validate_token(self) -> Optional[str]:
        """Deprecated no-op: Analytics Tokens must never hit the User endpoint.

        Returns the resolved token without making a network call.
        """
        if not self.access_token:
            self.load_token()
        return self.access_token

    def refresh_token(self) -> bool:
        """Deprecated shim: re-resolve the credential; nothing is refreshed."""
        self.access_token = None
        return self.authenticate()

    def handle_websocket_token_refresh(self) -> bool:
        """Deprecated shim kept for the WebSocket callers; re-resolves."""
        return self.refresh_token()

    def save_token(self) -> bool:
        """Deprecated no-op: the bot never persists a credential."""
        return False

    def get_headers(self) -> Dict[str, str]:
        """Construct the required headers for read-only API calls."""
        return {
            'Accept': 'application/json',
            'Api-Version': '2.0',
            'Authorization': f'Bearer {self.access_token}'
        }


def create_upstox_auth(api_key: str, api_secret: str, quiet: bool = False,
                       validate: bool = False) -> UpstoxAuthHandler:
    """Factory kept for callers; ``validate`` is ignored (no validation call)."""
    auth_handler = UpstoxAuthHandler(api_key, api_secret, quiet)
    auth_handler.load_token()
    return auth_handler


def get_authenticated_upstox(api_key: str, api_secret: str, quiet: bool = False) -> UpstoxAuthHandler:
    """Deprecated shim: return a read-only handler with the resolved token."""
    auth = create_upstox_auth(api_key, api_secret, quiet)
    if not auth.access_token:
        auth.authenticate()
    return auth
