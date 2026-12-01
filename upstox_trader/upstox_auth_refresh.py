#!/usr/bin/env python3
"""Deprecated Upstox token refresher shim.

There is nothing to refresh: the bot resolves the single read-only Analytics
Token through ``upstox_auth.get_upstox_token`` on every client construction.
No OAuth row, token file, legacy env var or validation call is involved.
"""

try:
    from upstox_trader.config_and_utils.upstox_auth import get_upstox_token
except ImportError:
    from config_and_utils.upstox_auth import get_upstox_token


def check_token_status():
    """Return ``(configured, message)`` without exposing the token value."""
    try:
        get_upstox_token()
    except RuntimeError:
        return False, "UPSTOX_ANALYTICS_TOKEN is not configured."
    return True, "Upstox Analytics Token resolved from UPSTOX_ANALYTICS_TOKEN."


def main() -> bool:
    """Script entry point, kept for anyone still invoking this module."""
    configured, message = check_token_status()
    print(("✅ " if configured else "❌ ") + message)
    if configured:
        print("No refresh is needed or possible for a read-only Analytics Token.")
    return configured


def quick_test() -> bool:
    """Deprecated shim: a presence check instead of an OAuth/API round-trip."""
    return check_token_status()[0]


if __name__ == "__main__":
    main()
