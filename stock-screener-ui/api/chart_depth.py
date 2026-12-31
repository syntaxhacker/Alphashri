"""Authenticated 5-level NSE cash-equity order-book depth for the chart UI.

Reads the merged Upstox V3 quote normalizer under the ``api`` rate-limit slice.
Provider failures return structured 503s; an empty book is never invented.
"""

from __future__ import annotations

import logging
import re
import time

from fastapi import APIRouter, Depends, HTTPException

from api.abnormal_radar import quotes as quote_source
from api.abnormal_radar.quotes import AbnormalQuoteFetchError
from api.auth import get_current_user
from market_data import market_data
from trading import utils as trading_utils

logger = logging.getLogger(__name__)

router = APIRouter(tags=["chart"])

DEPTH_LEVELS = 5
CONSUMER = "api"
_NSE_SYMBOL_RE = re.compile(r"^[A-Z0-9][A-Z0-9&.\-]{0,23}$")


def _fail(status_code: int, code: str, message: str) -> None:
    raise HTTPException(status_code=status_code, detail={"code": code, "message": message})


def _normalize_symbol(symbol: str) -> str:
    sym = (symbol or "").strip().upper()
    if not _NSE_SYMBOL_RE.fullmatch(sym):
        _fail(400, "invalid_symbol", "Provide a plain NSE equity trading symbol.")
    return sym


def _resolve_instrument_key(sym: str) -> str:
    try:
        keys = market_data._ohlc_instrument_keys([sym]) or {}
    except Exception:
        keys = {}
    key = keys.get(sym)
    if not isinstance(key, str) or not key.startswith("NSE_EQ|"):
        _fail(
            404,
            "instrument_key_unresolved",
            f"No NSE_EQ instrument key found for {sym}.",
        )
    return key


def _cache_freshness(cache_key: str, prior: dict | None) -> tuple[bool, float]:
    entry = quote_source._cache.get(cache_key)
    if entry is None:
        return False, 0.0
    age = max(0.0, time.monotonic() - entry["ts"])
    # The entry timestamp only stays unchanged when this call was served from cache.
    if prior is None or prior["ts"] != entry["ts"] or age >= entry["ttl"]:
        return False, 0.0
    return True, round(age, 6)


def _classify_quote_error(exc: Exception) -> tuple[str, str]:
    if isinstance(exc, AbnormalQuoteFetchError) and (
        exc.status_code == 429 or "rate limiter denied" in str(exc).lower()
    ):
        return "upstox_rate_limited", "Upstox quote rate limit reached; retry shortly."
    return "upstream_unavailable", "Live order-book depth is unavailable right now."


@router.get(
    "/api/chart/depth/{symbol}",
    summary="Live 5-level NSE order-book depth for a symbol",
    responses={
        400: {"description": "Invalid or non-NSE symbol."},
        401: {"description": "Authentication required."},
        404: {"description": "NSE_EQ instrument key unresolved."},
        503: {"description": "Upstream market data unavailable."},
    },
)
def get_chart_depth(symbol: str, _user=Depends(get_current_user)) -> dict:
    sym = _normalize_symbol(symbol)
    key = _resolve_instrument_key(sym)
    market_open = bool(trading_utils.is_market_open())
    cache_key = quote_source._cache_key(sorted([key]), market_open, CONSUMER)
    prior = quote_source._cache.get(cache_key)

    try:
        snapshots = quote_source.fetch_quote_snapshots([key], consumer=CONSUMER)
    except HTTPException:
        raise
    except Exception as exc:
        code, message = _classify_quote_error(exc)
        logger.warning("chart depth %s quote fetch failed: %s", sym, exc)
        _fail(503, code, message)

    row = snapshots.get(key)
    if not isinstance(row, dict):
        _fail(503, "depth_unavailable", f"No order-book depth returned for {sym}.")

    market_state = "open" if market_open else "closed"
    delayed = not market_open
    delay_label = "closed" if not market_open else ("live" if not delayed else "delayed")
    cached, cache_age_seconds = _cache_freshness(cache_key, prior)

    return {
        "symbol": sym,
        "instrument_key": key,
        "source": row["source"],
        "as_of": row["as_of"],
        "latency_seconds": None,
        "delayed": delayed,
        "delay_label": delay_label,
        "market_state": market_state,
        "depth_levels": DEPTH_LEVELS,
        "bids": row["buy_levels"],
        "asks": row["sell_levels"],
        "ltp": row["ltp"],
        "prev_close": row["prev_close"],
        "total_buy_quantity": row["total_buy_quantity"],
        "total_sell_quantity": row["total_sell_quantity"],
        "circuit_status": row["circuit_status"],
        "cached": cached,
        "cache_age_seconds": cache_age_seconds,
    }
