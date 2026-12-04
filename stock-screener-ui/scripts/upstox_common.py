#!/usr/bin/env python3
"""Shared Upstox access for the desk/tooling layer.

Token resolution lives in ``api.upstox_token.get_upstox_token()`` — the one
analytics-token source shared with the app. Scripts are CLI apps, so the
resolver's HTTP failure is translated to ``RuntimeError`` here; no other
credential source is consulted. The read-only helpers below pass the resolved
value to the Upstox REST endpoints.
"""

from __future__ import annotations

import pathlib
import sys

# Direct script launches put scripts/ on sys.path, not the project root.
_PROJECT_ROOT = pathlib.Path(__file__).resolve().parents[1]
if str(_PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(_PROJECT_ROOT))

from fastapi import HTTPException

from api import upstox_token as _upstox_token

BASE_V2 = "https://api.upstox.com/v2"
BASE_V3 = "https://api.upstox.com/v3"
NIFTY_KEY = "NSE_INDEX|Nifty 50"


def token() -> str:
    try:
        return _upstox_token.get_upstox_token()
    except HTTPException as exc:
        raise RuntimeError(str(exc.detail)) from exc


def token_with_source() -> tuple[str, str]:
    return token(), "UPSTOX_ANALYTICS_TOKEN"


def _resolve(tok: str = "") -> str:
    """Keep an explicitly supplied token; otherwise use the one resolver."""
    return tok or token()


def as_float(value):
    """Finite float or None — never raises, never returns NaN/inf."""
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    if out != out or out in (float("inf"), float("-inf")):
        return None
    return out


def data(payload):
    if isinstance(payload, dict) and "data" in payload:
        return payload["data"]
    return payload


def get(path: str, params: dict | None = None, timeout: float = 10.0,
        base: str = BASE_V2, rate_limit: bool = True, token: str = "") -> dict:
    import requests

    from scripts.upstox_rate import get_limiter

    tok = _resolve(token)
    if not tok:
        raise RuntimeError("no Upstox token")
    headers = {"Authorization": f"Bearer {tok}", "Accept": "application/json"}
    if rate_limit:
        get_limiter().acquire()
    resp = requests.get(f"{base}{path}", params=params, headers=headers, timeout=timeout)
    resp.raise_for_status()
    return resp.json()


def rest_spot(instrument_key: str = NIFTY_KEY, token: str = "", timeout: float = 8.0,
               base: str = BASE_V2, rate_limit: bool = True) -> float | None:
    """Last traded price for one instrument key. None when unavailable.

    Never raises: a missing token or a failed call is "no live price".
    """
    import requests

    from scripts.upstox_rate import get_limiter

    tok = _resolve(token)
    if not tok:
        return None
    try:
        if rate_limit:
            get_limiter().acquire()
        resp = requests.get(
            f"{base}/market-quote/ltp",
            params={"instrument_key": instrument_key},
            headers={"Authorization": f"Bearer {tok}", "Accept": "application/json"},
            timeout=timeout,
        )
        resp.raise_for_status()
        for row in (resp.json().get("data") or {}).values():
            px = row.get("last_price")
            if px:
                return float(px)
    except Exception:
        return None
    return None


def chain(token: str = "", expiry: str = "", underlying: str = NIFTY_KEY,
          timeout: float = 10.0, rate_limit: bool = False) -> dict:
    """``GET /option/chain`` -> ``{"spot": float, "rows": [...]}``.

    ``rate_limit`` defaults to False: the desk manager polls this every 10 s
    from its own process, well inside the budget, and must never block.
    """
    tok = _resolve(token)
    if not tok:
        raise RuntimeError("no Upstox token")
    payload = get(
        "/option/chain",
        {"instrument_key": underlying, "expiry_date": expiry},
        timeout,
        rate_limit=rate_limit,
        token=tok,
    )
    rows = payload["data"]
    return {"spot": rows[0]["underlying_spot_price"], "rows": rows}
