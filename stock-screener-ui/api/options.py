"""
Options API - FastAPI endpoints for options trading

Provides secure proxy to Upstox Options API with caching and error handling.
Includes server-side quantitative analysis (Expected Move, Max Pain, Sentiment).
"""

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel
from typing import Optional, List, Dict, Any
import asyncio
import json
import logging
import httpx
import os
import math
import threading
import time
from datetime import datetime
from pathlib import Path

import config
from api._bounded_cache import BoundedTTLCache
from api.auth import get_current_user
from api.fyers_options import resolve_fyers_option_symbol
from api.options_snapshots import (
    mark_captured,
    record_chain_snapshot,
    should_capture,
    underlying_has_open_paper_position,
)
from api.positioning import compute_positioning
from api.options_underlying import INDEX_ALIASES, INDEX_CONTRACT_META
from api.options_conventions import IV_MAX
from api.options_math import put_call

router = APIRouter(prefix="/api/options", tags=["options"])

logger = logging.getLogger(__name__)

UPSTOX_BASE = "https://api.upstox.com/v2"
#: V3 base for the OHLC quote endpoint. Not guessed: the bundled SDK calls
#: ``/v3/market-quote/ohlc`` (``upstox_client.api.market_quote_v3_api``), and
#: ``market_data.market_data.fetch_ohlc_batch`` already uses it in production.
UPSTOX_BASE_V3 = "https://api.upstox.com/v3"
#: Repo root, used to locate the bundled instruments list for F&O stock keys.
#: Credentials never come from a file on a read path — see api.upstox_token.
PROJECT_ROOT = Path(config.BASE_DIR)


class OptionGreeks(BaseModel):
    delta: float
    gamma: float
    vega: float
    theta: float
    iv: float
    pop: float = 0.0


class MarketData(BaseModel):
    ltp: float
    volume: int
    oi: int
    bid_price: float
    ask_price: float
    prev_oi: int
    close_price: float = 0.0
    bid_qty: int = 0
    ask_qty: int = 0


class OptionContract(BaseModel):
    instrument_key: str
    trading_symbol: str
    strike_price: float
    expiry: str
    instrument_type: str
    lot_size: int
    tick_size: float
    weekly: bool
    market_data: Optional[MarketData] = None
    option_greeks: Optional[OptionGreeks] = None
    sentiment: Optional[Dict[str, str]] = None


# --- Quantitative Utilities ---

def get_option_sentiment(price_change: float, oi_change: int) -> Dict[str, str]:
    """Interpret market sentiment based on price and OI changes."""
    if abs(oi_change) < 100:
        return {"type": "Neutral", "color": "gray", "label": "Neutral"}

    if price_change > 0 and oi_change > 0:
        return {"type": "Long Buildup", "color": "green", "label": "LB"}
    elif price_change < 0 and oi_change > 0:
        return {"type": "Short Buildup", "color": "red", "label": "SB"}
    elif price_change > 0 and oi_change < 0:
        return {"type": "Short Covering", "color": "cyan", "label": "SC"}
    elif price_change < 0 and oi_change < 0:
        return {"type": "Long Unwinding", "color": "orange", "label": "LU"}
    
    return {"type": "Neutral", "color": "gray", "label": "Neutral"}


#: 15-minute floor for the expected-move time fraction: on expiry day
#: ``expiry_ts - now`` is hours (or negative once the expiry-date midnight
#: has passed), and a zero/negative ``T`` would read as a 0 expected move.
EXPECTED_MOVE_MIN_SECONDS = 15 * 60


def fractional_years_until_expiry(expiry_dt: datetime, now_dt: datetime) -> float:
    """Fractional years to expiry: ``(expiry_ts - now) / 365d``, 15-min floor."""
    seconds = (expiry_dt - now_dt).total_seconds()
    return max(seconds, EXPECTED_MOVE_MIN_SECONDS) / (365 * 24 * 3600)


def calculate_expected_move(
    spot: Optional[float], iv: Optional[float], t_years: Optional[float] = None
) -> Optional[Dict[str, float]]:
    """1-sigma expected move ``spot * iv_fraction * sqrt(T)``.

    ``T`` is fractional years from :func:`fractional_years_until_expiry`
    (the integer-day ``dte`` basis is superseded). ``None`` when there is no
    usable spot/IV/T — the caller must not read a 0.0 move out of "unknown".
    ``iv`` is vol points and is expected to already be the canonical,
    capped ATM IV (``0 < iv <= 100``) from ``api.options_iv.atm_iv``.
    """
    if spot is None or iv is None or t_years is None:
        return None
    if any(isinstance(v, bool) for v in (spot, iv, t_years)):
        return None
    try:
        spot_f, iv_f, years = float(spot), float(iv), float(t_years)
    except (TypeError, ValueError, OverflowError):
        return None
    if not all(math.isfinite(v) for v in (spot_f, iv_f, years)):
        return None
    if spot_f <= 0 or iv_f <= 0:
        return None

    min_years = EXPECTED_MOVE_MIN_SECONDS / (365 * 24 * 3600)
    move = spot_f * (iv_f / 100) * math.sqrt(max(years, min_years))

    return {
        "upper": round(spot_f + move, 2),
        "lower": round(spot_f - move, 2),
        "range": round(move, 2)
    }


def calculate_max_pain(strike_matrix: List[Dict[str, Any]]) -> Optional[float]:
    """Calculate Max Pain strike (level where option writers lose the least).

    ``None`` — never ``0`` — when there is no OI anywhere, mirroring
    ``api.options_levels.compute_max_pain``: no OI means no pain level.
    """
    if not strike_matrix:
        return None
    total_oi = 0
    for row in strike_matrix:
        for side in ("ce", "pe"):
            leg = row.get(side) if isinstance(row, dict) else None
            if leg:
                total_oi += _num(
                    (leg.get("market_data") or {}).get("oi")
                    if isinstance(leg, dict) else None
                )
    if total_oi <= 0:
        return None
    
    min_loss = float('inf')
    max_pain_strike = 0
    
    # We'll test strikes within a reasonable range near spot
    strikes = [row["strike"] for row in strike_matrix]
    
    for test_strike in strikes:
        current_loss = 0
        for row in strike_matrix:
            strike = row["strike"]
            ce_oi = row.get("ce", {}).get("market_data", {}).get("oi", 0) if row.get("ce") else 0
            pe_oi = row.get("pe", {}).get("market_data", {}).get("oi", 0) if row.get("pe") else 0
            
            if test_strike > strike:
                current_loss += (test_strike - strike) * ce_oi
            if test_strike < strike:
                current_loss += (strike - test_strike) * pe_oi
                
        if current_loss < min_loss:
            min_loss = current_loss
            max_pain_strike = test_strike
            
    return max_pain_strike


# Derived from the single index registry so symbols, instrument keys and
# lot/tick sizes cannot drift between the two tables (name/lot/tick live in
# options_underlying.INDEX_CONTRACT_META; keys/exchange in INDEX_ALIASES).
AVAILABLE_UNDERLYINGS = [
    {
        "symbol": symbol,
        "name": INDEX_CONTRACT_META[symbol]["name"],
        "instrument_key": INDEX_ALIASES[symbol][0],
        "lot_size": INDEX_CONTRACT_META[symbol]["lot_size"],
        "tick_size": INDEX_CONTRACT_META[symbol]["tick_size"],
    }
    for symbol in INDEX_ALIASES
]


def get_instrument_key(underlying: str) -> str:
    up = str(underlying or "").upper()
    for u in AVAILABLE_UNDERLYINGS:
        if u["symbol"] == up:
            return u["instrument_key"]
    # F&O stocks: the option chain takes the UNDERLYING equity key
    # (NSE_EQ|ISIN), not a synthetic NSE_INDEX|RELIANCE.
    stock = _stock_instrument_map().get(up)
    if stock:
        return stock
    return f"NSE_INDEX|{underlying}"


#: ``trading_symbol``/company name -> NSE_EQ instrument key (shared master view).
def _build_stock_instrument_map(data) -> dict:
    mapping: dict[str, str] = {}
    for item in data:
        if item.get("segment") != "NSE_EQ" or item.get("instrument_type") != "EQ":
            continue
        key = item.get("instrument_key")
        if not key:
            continue
        sym = str(item.get("trading_symbol") or "").upper()
        if sym:
            mapping[sym] = key
        name = str(item.get("name") or "").upper()
        if name:
            mapping.setdefault(name, key)
    return mapping


def _stock_instrument_map() -> dict:
    from utils import instrument_master

    path = PROJECT_ROOT.parent / "upstox_trader" / "config_and_utils" / "nse_instruments.json"
    try:
        mapping = instrument_master.get_view(
            path, "options.stock_instrument_map", _build_stock_instrument_map
        )
    except Exception:
        return {}
    return mapping or {}


#: All read paths use the single Analytics Token. There is no OAuth row, token
#: file, legacy env var or in-process cache left here: :mod:`api.upstox_token`
#: owns resolution and raises HTTPException(503) when the token is unset.
def clear_upstox_token_cache() -> None:
    """Deprecated no-op shim: no token cache exists (Wave 5 removes it)."""
    from api.upstox_token import clear_upstox_token_cache as _clear

    _clear()


def get_upstox_token() -> str:
    """Get the single read-only Upstox credential (Analytics Token)."""
    from api.upstox_token import get_upstox_token

    return get_upstox_token()


#: Hard ceiling for a single Upstox REST call. The chain/contract endpoints
#: normally answer in 0.1-0.5s; anything near this means the upstream (or the
#: network) is wedged and the tick must move on instead of stalling the loop.
UPSTOX_TIMEOUT_SEC = 12.0

#: Where the 1-second report SPOT poll reads from.
#:
#: ``v2`` is the deprecated ``/v2/market-quote/ohlc`` path — at 1 Hz that was
#: ~1800 calls per 30 min of a 2000/30min budget, i.e. 90% of the allowance
#: spent on the one number every other block already derives from.
#: ``v3`` is the current endpoint (verified above). ``ws`` prefers the pooled
#: ``nifty_md`` ``ltpc`` feed when it is live; :mod:`api.reports_api.nifty_ws`
#: resolves that and falls back to the REST path here.
SPOT_SOURCE_ENV = "NIFTY_SPOT_SOURCE"
SPOT_SOURCES: tuple[str, ...] = ("ws", "v3", "v2")
DEFAULT_SPOT_SOURCE = "v3"

#: ``source -> (base, endpoint)``. Only REST sources have an entry.
_SPOT_ENDPOINTS: dict[str, tuple[str, str]] = {
    "v2": (UPSTOX_BASE, "/market-quote/ohlc"),
    "v3": (UPSTOX_BASE_V3, "/v3/market-quote/ohlc"),
}
_spot_source_logged: Optional[str] = None


def spot_source() -> str:
    """Configured SPOT source: ``ws`` | ``v3`` | ``v2`` (default ``v3``).

    An unknown value is not silently coerced: it warns and falls back to the
    default so a typo cannot quietly re-enable the deprecated 1 Hz path.
    """
    raw = str(os.getenv(SPOT_SOURCE_ENV) or "").strip().lower()
    if not raw:
        return DEFAULT_SPOT_SOURCE
    if raw not in SPOT_SOURCES:
        logger.warning(
            "%s=%r is not one of %s; using %s",
            SPOT_SOURCE_ENV, raw, "/".join(SPOT_SOURCES), DEFAULT_SPOT_SOURCE,
        )
        return DEFAULT_SPOT_SOURCE
    return raw


def spot_request(source: str) -> tuple[str, str]:
    """``(base, endpoint)`` for a REST spot read; ``ws`` maps to the default."""
    return _SPOT_ENDPOINTS.get(source, _SPOT_ENDPOINTS[DEFAULT_SPOT_SOURCE])


def _log_spot_source(source: str) -> None:
    """Log the active spot source once per change (never raises)."""
    global _spot_source_logged
    if _spot_source_logged == source:
        return
    _spot_source_logged = source
    if source == "v2":
        logger.warning("nifty spot source: v2 (/v2/market-quote/ohlc is deprecated)")
    else:
        logger.info("nifty spot source: %s", source)


#: Negative-cache TTL for a v3 SPOT 404/not-found response. The 1 Hz report
#: poller retried ``/v3/market-quote/ohlc`` on every tick, logging an identical
#: 404 warning and burning a second REST call on the deprecated v2 fallback.
#: After one such failure, v3 is skipped until the TTL expires so the tick
#: costs a single v2 read instead of two calls; the cache is shared by the
#: poller and the direct ``GET /api/options/spot/{underlying}`` route.
SPOT_V3_UNAVAILABLE_TTL_ENV = "NIFTY_SPOT_V3_UNAVAILABLE_TTL_SEC"
SPOT_V3_UNAVAILABLE_TTL_DEFAULT = 300.0
_spot_v3_unavailable_until: float = 0.0
_spot_v3_lock = threading.Lock()


def spot_v3_unavailable_ttl() -> float:
    """Negative-cache TTL in seconds; ``0`` disables the cache."""
    raw = str(os.getenv(SPOT_V3_UNAVAILABLE_TTL_ENV) or "").strip()
    if not raw:
        return SPOT_V3_UNAVAILABLE_TTL_DEFAULT
    try:
        return max(0.0, float(raw))
    except (TypeError, ValueError):
        return SPOT_V3_UNAVAILABLE_TTL_DEFAULT


def spot_v3_unavailable() -> bool:
    """True while the process-wide v3 SPOT negative cache is active."""
    global _spot_v3_unavailable_until
    now = time.monotonic()
    with _spot_v3_lock:
        until = _spot_v3_unavailable_until
        if until <= 0.0:
            return False
        if now < until:
            return True
        _spot_v3_unavailable_until = 0.0
        return False


def mark_spot_v3_unavailable(reason: str = "HTTP 404") -> bool:
    """Record a v3 SPOT failure; return True when this call logged the warning.

    The warning is emitted at most once per active TTL window, not per poll.
    """
    global _spot_v3_unavailable_until
    ttl = spot_v3_unavailable_ttl()
    now = time.monotonic()
    with _spot_v3_lock:
        already_active = now < _spot_v3_unavailable_until
        _spot_v3_unavailable_until = (now + ttl) if ttl > 0.0 else 0.0
    if not already_active:
        logger.warning(
            "nifty spot: v3 unavailable (%s); skipping v3 for %.0fs "
            "(falling back to v2; override with %s)",
            reason, ttl, SPOT_V3_UNAVAILABLE_TTL_ENV,
        )
    return not already_active


def clear_spot_v3_negative_cache() -> bool:
    """Clear the v3 SPOT negative cache; return True if it was active."""
    global _spot_v3_unavailable_until
    now = time.monotonic()
    with _spot_v3_lock:
        was_active = now < _spot_v3_unavailable_until
        _spot_v3_unavailable_until = 0.0
    return was_active


def reset_spot_v3_negative_cache() -> None:
    """Reset the v3 SPOT negative cache (tests and explicit recovery)."""
    clear_spot_v3_negative_cache()


#: Fixed human text for structured Upstox failures. Upstream bodies are
#: logged server-side only — they must never reach a response (they can carry
#: internal URLs and token-shaped strings).
UPSTOX_CREDENTIAL_MISSING_DETAIL = {
    "code": "upstox_credential_missing",
    "message": "Upstox isn't connected, so live market data can't load.",
    "hint": "Reconnect Upstox in Settings → Brokers, then retry.",
}
UPSTOX_AUTH_REQUIRED_DETAIL = {
    "code": "upstox_auth_required",
    "detail": "Upstox token expired or invalid. Reconnect Upstox in Settings.",
}
UPSTOX_RATE_LIMITED_DETAIL = {
    "code": "rate_limited",
    "detail": "Upstox rate limit reached, retry shortly.",
}
UPSTOX_UPSTREAM_UNAVAILABLE_DETAIL = {
    "code": "upstream_unavailable",
    "detail": "Upstox data is temporarily unavailable. Retry shortly.",
}
UPSTOX_UPSTREAM_TIMEOUT_DETAIL = {
    "code": "upstream_timeout",
    "detail": "Upstox request timed out. Retry shortly.",
}
UPSTOX_429_RETRY_AFTER_SEC = 5


def is_upstox_credential_missing(exc: BaseException) -> bool:
    """True when ``exc`` is the resolver's missing-credential 503.

    Accepts the structured ``{"code": "upstox_credential_missing", ...}``
    detail (the current contract) and the legacy plain-string detail so older
    callers and fixtures keep working.
    """
    if not isinstance(exc, HTTPException) or exc.status_code != 503:
        return False
    detail = exc.detail
    if isinstance(detail, dict):
        return detail.get("code") == "upstox_credential_missing"
    text = str(detail).lower()
    return "credential not configured" in text or "isn't connected" in text


async def fetch_upstox(
    endpoint: str, params: Optional[dict] = None, base: Optional[str] = None
) -> dict:
    # Resolution is a plain env read and stays off the event loop so callers
    # keep one await shape (and HTTPException(503) when it is unset).
    from api.options import get_upstox_token as _get_token
    try:
        token = await asyncio.to_thread(_get_token)
    except HTTPException as exc:
        if is_upstox_credential_missing(exc):
            raise HTTPException(status_code=503, detail=dict(UPSTOX_CREDENTIAL_MISSING_DETAIL))
        raise
    url = f"{base or UPSTOX_BASE}{endpoint}"

    # Two layers on purpose:
    #  - httpx's timeout bounds connect/read per phase;
    #  - ``asyncio.wait_for`` bounds the WHOLE call (DNS + pool + retries), so
    #    a wedged connection can never outlive the caller's budget.
    timeout = httpx.Timeout(UPSTOX_TIMEOUT_SEC, connect=5.0)

    async def _get() -> dict:
        async with httpx.AsyncClient(timeout=timeout) as client:
            headers = {
                "Authorization": f"Bearer {token}",
                "Accept": "application/json",
            }
            response = await client.get(url, headers=headers, params=params or {})

            if response.status_code == 401:
                raise HTTPException(status_code=401, detail=dict(UPSTOX_AUTH_REQUIRED_DETAIL))
            if response.status_code == 429:
                raise HTTPException(
                    status_code=429,
                    detail=dict(UPSTOX_RATE_LIMITED_DETAIL),
                    headers={"Retry-After": str(UPSTOX_429_RETRY_AFTER_SEC)},
                )
            if response.status_code != 200:
                logger.warning(
                    "upstox %s failed: HTTP %s", endpoint, response.status_code
                )
                status = 502 if response.status_code >= 500 else response.status_code
                raise HTTPException(
                    status_code=status,
                    detail=dict(UPSTOX_UPSTREAM_UNAVAILABLE_DETAIL),
                )

            try:
                return response.json()
            except ValueError:
                logger.warning("upstox %s returned non-JSON body", endpoint)
                raise HTTPException(
                    status_code=502, detail=dict(UPSTOX_UPSTREAM_UNAVAILABLE_DETAIL)
                )

    try:
        return await asyncio.wait_for(_get(), timeout=UPSTOX_TIMEOUT_SEC + 1.0)
    except asyncio.TimeoutError:
        logger.warning("upstox %s timed out after %.0fs", endpoint, UPSTOX_TIMEOUT_SEC)
        raise HTTPException(status_code=504, detail=dict(UPSTOX_UPSTREAM_TIMEOUT_DETAIL))
    except httpx.TimeoutException:
        logger.warning("upstox %s timed out after %.0fs", endpoint, UPSTOX_TIMEOUT_SEC)
        raise HTTPException(status_code=504, detail=dict(UPSTOX_UPSTREAM_TIMEOUT_DETAIL))
    except httpx.HTTPError as exc:
        logger.warning("upstox %s transport failure: %s", endpoint, exc)
        raise HTTPException(status_code=503, detail=dict(UPSTOX_UPSTREAM_UNAVAILABLE_DETAIL))


@router.get("/health")
async def options_health():
    """Health check for options API."""
    return {"status": "ok", "service": "options-api"}


@router.get("/underlyings")
async def get_underlyings():
    """Get list of available underlying instruments for options trading."""
    return {"underlyings": AVAILABLE_UNDERLYINGS}


#: A real ``/option/contract`` listing only changes when the exchange rolls an
#: expiry, so it is cached for a few minutes. The previous implementation made
#: this call on EVERY report build (and again for Sensex) and, on any failure,
#: silently invented "next Thursday" dates. Those synthetic expiries do not
#: exist upstream: ``/option/chain`` answers ``status:success, data:[]`` for
#: them, which is exactly how an empty chain (strikes=[], net_gex=0,
#: regime="flat", max_pain=0) got persisted to the snapshot log.
_EXPIRIES_TTL_SEC = 300.0
#: Public route keyed by a caller-supplied underlying; bound it and sweep stale
#: listings so repeated symbol keys cannot grow the cache without limit.
_EXPIRIES_CACHE_MAX = 512
_expiries_cache = BoundedTTLCache(_EXPIRIES_CACHE_MAX, ttl_getter=_EXPIRIES_TTL_SEC)


@router.get("/expiries/{underlying}")
async def get_expiries(underlying: str):
    """Get available expiry dates for an underlying instrument.

    Returns ``{"underlying", "expiries"}`` with the real exchange listing,
    cached for ``_EXPIRIES_TTL_SEC``. A failure returns the last good listing
    (stale but real) and never fabricates dates — a synthetic expiry makes the
    option chain come back empty, which callers cannot distinguish from a
    genuinely empty market.
    """
    now = time.monotonic()
    cached = _expiries_cache.get(underlying)
    if cached and now - cached["ts"] < _EXPIRIES_TTL_SEC:
        return {"underlying": underlying, "expiries": cached["expiries"]}

    today = datetime.now(config.IST)
    expiries = []

    try:
        # The stock-level lookup may decode the ~48 MB instrument master; keep
        # it off the event loop.
        instrument_key = await asyncio.to_thread(get_instrument_key, underlying)
        data = await fetch_upstox("/option/contract", {"instrument_key": instrument_key})

        if data.get("status") == "success" and data.get("data"):
            seen_dates = set()
            for contract in data["data"]:
                expiry_str = contract.get("expiry")
                if expiry_str and expiry_str not in seen_dates:
                    seen_dates.add(expiry_str)
                    # Calendar days via date arithmetic: subtracting a tz-aware
                    # `today` from a midnight expiry truncates the partial day
                    # (3 instead of 4), and a naive expiry would raise TypeError.
                    expiry_date = datetime.strptime(expiry_str, "%Y-%m-%d").date()
                    days = (expiry_date - today.date()).days
                    if days >= 0:
                        expiries.append({
                            "date": expiry_str,
                            "weekly": contract.get("weekly", False),
                            "days_to_expiry": days
                        })

            expiries.sort(key=lambda x: x["date"])
    except Exception as exc:
        # Never silent: a missing credential must be visible in the log even
        # though the rows below still serve the last real listing (or []).
        logger.warning("options expiries fetch failed for %s: %s", underlying, exc)
        if is_upstox_credential_missing(exc) and not cached:
            raise HTTPException(status_code=503, detail=dict(UPSTOX_CREDENTIAL_MISSING_DETAIL))
        expiries = []

    if expiries:
        _expiries_cache[underlying] = {"ts": now, "expiries": expiries}
        return {"underlying": underlying, "expiries": expiries}

    # Upstream failed/empty: serve the last real listing when we have one.
    # Never invent a date — an invented expiry yields an empty chain.
    if cached:
        return {"underlying": underlying, "expiries": cached["expiries"]}

    return {"underlying": underlying, "expiries": []}


@router.get("/fyers-symbol")
async def get_fyers_symbol(
    underlying: str = Query(..., description="Underlying symbol, e.g. NIFTY"),
    expiry: str = Query(..., description="Expiry date in YYYY-MM-DD format"),
    strike: float = Query(..., description="Strike price"),
    option_type: str = Query(..., description="CE or PE"),
):
    """Resolve the Fyers-native contract symbol for an option leg.

    The option chain served here is Upstox-native (``NSE_FO|...`` keys) which
    the Fyers feeds cannot resolve, so Order Flow Options mode asks for the
    Fyers symbol (``NSE:NIFTY26SEP23400CE``) before subscribing. Returns
    ``{"symbol", "fyToken", "oi", "oich"}`` or 404 when the contract is not
    on the Fyers chain. Never changes the ``/chain`` response shape.

    Malformed inputs are structured 400s (validated here, before any Fyers
    call); a well-formed request with no matching contract is a structured
    404. ``resolve_fyers_option_symbol`` logs upstream failures itself.
    """
    from api.fyers_options import fyers_underlying_symbol

    if not fyers_underlying_symbol(underlying):
        raise HTTPException(
            status_code=400,
            detail={"code": "invalid_underlying", "detail": f"Unknown underlying '{underlying}'. Use an F&O symbol such as NIFTY."},
        )
    expiry = _validate_expiry(expiry)
    if not math.isfinite(strike) or strike <= 0:
        raise HTTPException(
            status_code=400,
            detail={"code": "invalid_strike", "detail": "Strike must be a positive number."},
        )
    if (option_type or "").strip().upper() not in ("CE", "PE"):
        raise HTTPException(
            status_code=400,
            detail={"code": "invalid_option_type", "detail": "Option type must be CE or PE."},
        )
    result = await asyncio.to_thread(
        resolve_fyers_option_symbol, underlying, expiry, strike, option_type
    )
    if result is None:
        raise HTTPException(
            status_code=404,
            detail={
                "code": "fyers_contract_not_found",
                "detail": f"No Fyers contract for {underlying} {strike:g} "
                          f"{(option_type or '').upper()} @ {expiry}",
            },
        )
    return result


def _num(value: Any, default: float = 0.0) -> float:
    """``float(value)`` or ``default`` — upstream may send ``None``/garbage."""
    if value is None or isinstance(value, bool):
        return default
    try:
        out = float(value)
    except (TypeError, ValueError):
        return default
    return out if math.isfinite(out) else default


def transform_option_contract(option_data: dict, strike: float, option_type: str) -> Optional[dict]:
    """Transform Upstox option data to flat contract structure with sentiment."""
    if not option_data:
        return None

    market_data = option_data.get("market_data") or {}
    greeks = option_data.get("option_greeks") or {}

    ltp = _num(market_data.get("ltp"))
    oi = _num(market_data.get("oi"))
    prev_oi = _num(market_data.get("prev_oi"))
    bid = _num(market_data.get("bid_price"))
    close_price = _num(market_data.get("close_price"))

    oi_change = int(oi - prev_oi)

    # Published per-leg OI change: both are ``None`` when prev_oi was not
    # served at all (missing/None/garbage is unknown, not a 0 baseline);
    # the pct is also ``None`` for a served prev_oi <= 0 (no usable base).
    # The sentiment read below keeps the legacy 0-baseline input.
    raw_prev_oi = market_data.get("prev_oi")
    prev_oi_value: Optional[float] = None
    if raw_prev_oi is not None and not isinstance(raw_prev_oi, bool):
        try:
            parsed_prev = float(raw_prev_oi)
        except (TypeError, ValueError, OverflowError):
            parsed_prev = None
        if parsed_prev is not None and math.isfinite(parsed_prev):
            prev_oi_value = parsed_prev
    published_oi_change = (
        int(oi - prev_oi_value) if prev_oi_value is not None else None
    )
    published_oi_change_pct = (
        (oi - prev_oi_value) / prev_oi_value * 100
        if prev_oi_value is not None and prev_oi_value > 0
        else None
    )
    # Price change is measured against the PREVIOUS CLOSE, not the bid.
    # ``ltp - bid`` is the bid-ask spread (>= 0 almost always), so the Short
    # Buildup / Long Unwinding quadrants could never fire and every leg read
    # as Long Buildup or Short Covering. The Nifty report
    # (``reports_api/nifty.build_leg``) has always used ``ltp - close_price``;
    # this keeps both paths on ONE convention. With no previous close the
    # direction is unknown, so the old bid-relative read is kept rather than
    # inventing one.
    price_change = (ltp - close_price) if close_price else (ltp - bid)

    sentiment = get_option_sentiment(price_change, oi_change)

    # Upstox sometimes sends a non-finite/absurd IV (117) with a tradable LTP,
    # and omits it entirely on other legs. Keep the raw value for display, but
    # publish a validity flag so consumers never chart or annualise a bad IV.
    # The 100-point cap is shared with analytics (api.options_conventions);
    # a 60-point cap silently invalidated genuine 79-83 prints on high-vol stocks.
    raw_iv = greeks.get("iv")
    try:
        iv_number = float(raw_iv)
        iv_valid = math.isfinite(iv_number) and 0 < iv_number <= IV_MAX
    except (TypeError, ValueError):
        iv_valid = False

    return {
        "instrument_key": option_data.get("instrument_key", ""),
        "trading_symbol": option_data.get("trading_symbol", ""),
        "strike_price": strike,
        "expiry": option_data.get("expiry", ""),
        "instrument_type": option_type,
        "market_data": {
            "ltp": market_data.get("ltp", 0),
            "volume": market_data.get("volume", 0),
            "oi": market_data.get("oi", 0),
            "bid_price": market_data.get("bid_price", 0),
            "ask_price": market_data.get("ask_price", 0),
            "prev_oi": market_data.get("prev_oi", 0),
            "close_price": market_data.get("close_price", 0),
            "bid_qty": market_data.get("bid_qty", 0),
            "ask_qty": market_data.get("ask_qty", 0),
            "oi_change": published_oi_change,
            "oi_change_pct": published_oi_change_pct,
        },
        "oi_change": published_oi_change,
        "oi_change_pct": published_oi_change_pct,
        "iv_valid": iv_valid,
        "option_greeks": {
            "delta": greeks.get("delta", 0),
            "gamma": greeks.get("gamma", 0),
            "vega": greeks.get("vega", 0),
            "theta": greeks.get("theta", 0),
            "iv": greeks.get("iv", 0),
            "iv_valid": iv_valid,
            "pop": greeks.get("pop", 0),
        } if greeks else None,
        "sentiment": sentiment
    }


async def _fetch_chain_rows(underlying: str, expiry: str):
    """Fetch Upstox chain and return (rows, spot).

    Shared by /chain and /positioning so both see identical rows/spot.
    """
    instrument_key = get_instrument_key(underlying)
    data = await fetch_upstox("/option/chain", {
        "instrument_key": instrument_key,
        "expiry_date": expiry
    })

    contracts = data.get("data", [])
    # Reliability fix: Fallback for spot price
    spot_price = data.get("underlying_spot_price", 0)
    if not spot_price:
        spot_price = contracts[0].get("underlying_spot_price", 0) if contracts else 0

    # Third-level fallback: Fetch from OHLC if still 0
    if not spot_price:
        try:
            spot_data = await get_spot_price(underlying)
            spot_price = spot_data.get("spot", 0)
        except Exception as exc:
            logger.debug("spot fallback failed for %s: %s", underlying, exc)

    strike_map = {}
    for item in contracts:
        strike = item.get("strike_price")
        if strike not in strike_map:
            strike_map[strike] = {"strike": strike, "ce": None, "pe": None, "pcr": item.get("pcr")}

        if item.get("call_options"):
            # Reliability fix: some fields might be at parent level in some API versions
            call_data = item["call_options"]
            if not call_data.get("trading_symbol"):
                call_data["trading_symbol"] = f"{underlying}{expiry.replace('-','')}{strike}CE"
            if not call_data.get("expiry"):
                call_data["expiry"] = expiry

            ce_contract = transform_option_contract(call_data, strike, "CE")
            strike_map[strike]["ce"] = ce_contract

        if item.get("put_options"):
            put_data = item["put_options"]
            if not put_data.get("trading_symbol"):
                put_data["trading_symbol"] = f"{underlying}{expiry.replace('-','')}{strike}PE"
            if not put_data.get("expiry"):
                put_data["expiry"] = expiry

            pe_contract = transform_option_contract(put_data, strike, "PE")
            strike_map[strike]["pe"] = pe_contract

    chain = sorted(strike_map.values(), key=lambda x: x["strike"])
    return chain, spot_price


def _validate_expiry(expiry: str) -> str:
    """``YYYY-MM-DD`` or a 400 — a malformed expiry must not reach Upstox
    (it used to come back as a 500 from ``strptime`` deep inside the route)."""
    text = str(expiry or "").strip()
    try:
        parsed = datetime.strptime(text, "%Y-%m-%d")
    except (TypeError, ValueError):
        raise HTTPException(
            status_code=400,
            detail={"code": "invalid_expiry", "detail": "Expiry must be a date like 2026-03-27."},
        )
    # Canonical ISO: Upstox is given "2026-03-07", never "2026-3-7".
    return parsed.strftime("%Y-%m-%d")


#: The chain is a quote-level payload with two consumers: the dock (15s poll)
#: and the options recorder, which writes a 10s chain series. The window must
#: stay below the recorder's cadence or it would duplicate a tick, so 5s — long
#: enough to collapse concurrent tabs, an expiry switch and the report route onto
#: one upstream call, and well inside the UI's 30s STALE threshold
#: (``CHAIN_STALE_AFTER_MS``). Closed, nothing changes until the next session, so
#: the window is wider — but not hours, so a reconnect still surfaces the last
#: prints promptly.
CHAIN_TTL_OPEN_SEC = 5.0
CHAIN_TTL_CLOSED_SEC = 60.0

#: Every key the chain cache owns; keeps ``clear_option_chain_cache`` from
#: touching the contract-listing entries that share the same store.
_CHAIN_KEY_PREFIX = "option-chain:"


def _chain_cache_key(underlying: str, expiry: str, session_state: str) -> str:
    """Session state belongs in the key: a chain fetched while open carries
    live LTPs and live greeks, one fetched after the close carries the last
    session's prints. Replaying the former after the close would mislabel it.
    """
    return f"{_CHAIN_KEY_PREFIX}{underlying.strip().upper()}:{expiry}:{session_state}"


def clear_option_chain_cache() -> None:
    """Drop cached chains only (tests / after a broker reconnect)."""
    from api.options_underlying import _cache

    _cache.pop_where(lambda k: k.startswith(_CHAIN_KEY_PREFIX))


def _chain_now() -> datetime:
    """IST clock for the chain's freshness fields.

    Delegates to the same (test-freezable) clock the cache key's session state
    uses, so a cached frame's freshness fields always agree with the session it
    was fetched under.
    """
    from api.options_underlying import _now

    return _now()


def _prints_session_date(now: datetime, market_state: str) -> str:
    """IST date of the session the chain's prints belong to.

    Live prints belong to the current session; pre-open and closed chains carry
    the last completed session's prints (Friday on a weekend, the previous
    trading day on a holiday).
    """
    if market_state == "open":
        return now.date().isoformat()
    from chart_patterns.candles import _last_completed_session

    return _last_completed_session(now).isoformat()


def _canonical_atm_iv(chain: Any, spot_price: Any, step: Any = None) -> Optional[float]:
    """Canonical ATM IV via ``api.options_iv`` (read-only import).

    The chain DTO nests legs (``market_data``/``option_greeks``) while
    ``options_iv.leg_points``/``atm_iv`` take flat legs, so flatten here —
    the same adapter ``options_analytics._chain_view`` uses. The helper
    averages the ATM strike's CE+PE prints (or interpolates between
    bracketing strikes) and only accepts ``0 < iv <= 100``; a leg with no
    usable LTP/IV/delta never contributes. ``None`` when nothing usable.
    """
    from api.options_iv import atm_iv as _shared_atm_iv
    from api.options_iv import leg_points

    iv_rows: list[dict] = []
    for row in chain or []:
        if not isinstance(row, dict):
            continue
        flat: dict[str, dict] = {}
        for side in ("ce", "pe"):
            leg = row.get(side)
            if not isinstance(leg, dict):
                flat[side] = {"ltp": None, "iv": None, "delta": None, "oi": None}
                continue
            greeks = leg.get("option_greeks")
            greeks = greeks if isinstance(greeks, dict) else {}
            md = leg.get("market_data")
            md = md if isinstance(md, dict) else {}
            flat[side] = {
                "ltp": md.get("ltp"),
                "iv": greeks.get("iv"),
                "delta": greeks.get("delta"),
                "oi": md.get("oi"),
            }
        iv_rows.append({"strike": row.get("strike"), "ce": flat["ce"], "pe": flat["pe"]})
    return _shared_atm_iv(leg_points(iv_rows), spot_price, step=step)


async def _build_chain_response(underlying: str, expiry: str, market_state: str) -> dict:
    """Upstream rows + the derived analytics, as the route returns them.

    Cached whole (not just the rows) so the analysis is not recomputed on every
    poll, ``levels`` travel inside the frame, and ``timestamp``/``data_as_of``
    describe the fetch, not the time a later hit was served.
    """
    chain, spot_price = await _fetch_chain_rows(underlying, expiry)

    from api.options_levels import build_levels

    levels = build_levels(chain, spot_price)

    total_ce_oi = 0
    total_pe_oi = 0

    for row in chain:
        ce_contract = row.get("ce") if isinstance(row, dict) else None
        if ce_contract:
            total_ce_oi += int(_num((ce_contract.get("market_data") or {}).get("oi")))
        pe_contract = row.get("pe") if isinstance(row, dict) else None
        if pe_contract:
            total_pe_oi += int(_num((pe_contract.get("market_data") or {}).get("oi")))

    atm_iv = _canonical_atm_iv(chain, spot_price, step=levels.get("step"))

    now = _chain_now()
    expiry_date = datetime.strptime(expiry, "%Y-%m-%d").replace(tzinfo=config.IST)
    dte = (expiry_date - now).days + 1
    t_years = fractional_years_until_expiry(expiry_date, now)

    expected_move = calculate_expected_move(spot_price, atm_iv, t_years)
    # Sentinels are null, never 0: no CE OI -> no PCR (put_call), no OI ->
    # no max pain (levels already nulls it), no usable IV -> no ATM IV.
    pain = levels.get("max_pain")
    max_pain = pain["strike"] if pain else None
    pcr_raw = put_call(total_ce_oi, total_pe_oi)
    pcr = round(pcr_raw, 2) if pcr_raw is not None else None
    quotes_live = market_state == "open"
    session_date = _prints_session_date(now, market_state)
    data_as_of = (
        now.isoformat() if quotes_live else
        f"{session_date} — last completed session; quotes are not live "
        f"(market_state={market_state})"
    )

    return {
        "status": "ok",
        "underlying": underlying,
        "expiry": expiry,
        "spot": spot_price,
        # No underlying prev close in this payload context (chain rows +
        # spot only) and no new upstream fetch is allowed here, so the
        # change vs prev close is explicitly unknown, never fabricated.
        "spot_change_pct": None,
        "timestamp": now.isoformat(),
        "market_state": market_state,
        "quotes_live": quotes_live,
        "session_date": session_date,
        "data_as_of": data_as_of,
        "levels": levels,
        "chain": chain,
        "summary": {
            "pcr": pcr,
            "max_pain": max_pain,
            "expected_move": expected_move,
            "total_ce_oi": total_ce_oi,
            "total_pe_oi": total_pe_oi,
            "dte": dte,
            "atm_iv": atm_iv
        }
    }


#: Process-local capture throttle. The chain cache serves the same payload for
#: seconds, so without a per-minute (or per-session) key every poll would
#: schedule a redundant write. The DB's natural key makes a duplicate harmless;
#: this map exists to avoid the write, not to guarantee correctness. Held
#: underlyings (open options paper positions) bypass it via ``force=True`` —
#: same-minute dedupe still applies — so a booked position's bars are recorded
#: on every viewed minute even if the session was captured before booking.
_snapshot_last: dict = {}
_SNAPSHOT_LOG = logging.getLogger(__name__)


def _write_snapshot_safely(payload: dict) -> None:
    """Background writer: a DB failure must never reach the HTTP response.

    Starlette runs this sync callable in a threadpool after the response has
    been sent, so neither the SQLite write nor its latency is on the request
    path.
    """
    try:
        record_chain_snapshot(payload)
    except Exception:
        _SNAPSHOT_LOG.warning("option chain snapshot write failed", exc_info=True)


def _queue_snapshot(payload: Any, background_tasks: Optional[BackgroundTasks]) -> None:
    """Throttle and schedule one fire-and-forget snapshot for a fresh chain.

    An underlying with an open options paper position bypasses the throttle
    (``force=True``: same-minute dedupe kept, DB natural key absorbs the
    rest). The held check runs only when the throttle already blocked, so
    the common live path pays no extra query.
    """
    # Direct coroutine calls (tests, in-process callers) have no request scope.
    if background_tasks is None:
        return
    try:
        capture = should_capture(payload, _snapshot_last)
        if not capture:
            underlying = (
                str(payload.get("underlying") or "").strip().upper()
                if isinstance(payload, dict)
                else ""
            )
            capture = (
                bool(underlying)
                and underlying_has_open_paper_position(underlying)
                and should_capture(payload, _snapshot_last, force=True)
            )
        if capture:
            mark_captured(payload, _snapshot_last)
            background_tasks.add_task(_write_snapshot_safely, payload)
    except Exception:
        _SNAPSHOT_LOG.warning("option chain snapshot scheduling failed", exc_info=True)


def _pre_encoded_json(payload: Any):
    """Return ``payload`` as the exact bytes ``JSONResponse`` would render.

    The chain payload is plain dict/list/scalar data, so FastAPI's
    ``jsonable_encoder`` pass is an identity traversal that costs far more
    than the ``json.dumps`` it feeds (54 ms vs 5.5 ms on the 228 KB chain).
    Returning a Response skips it. Anything the encoder would actually
    transform -- datetime, numpy scalar, Decimal, NaN/Inf -- makes
    ``json.dumps`` raise here, and the payload is handed back so FastAPI's
    slow, safe path keeps its behaviour.
    """
    try:
        body = json.dumps(
            payload, ensure_ascii=False, allow_nan=False, separators=(",", ":"),
        ).encode("utf-8")
    except (TypeError, ValueError):
        return payload
    return Response(content=body, media_type="application/json")


@router.get("/chain/{underlying}")
async def get_option_chain(
    underlying: str,
    expiry: str = Query(..., description="Expiry date in YYYY-MM-DD format"),
    refresh: bool = Query(False, description="Bypass the short-TTL chain cache"),
    background_tasks: BackgroundTasks = None,
):
    """Get complete option chain with server-side analysis.

    Served from a single-flight short-TTL cache keyed on underlying + expiry +
    session state. Upstream failures are never cached — the loader raises before
    anything is written, so a 401/429 is retried on the next request.

    A cache hit returns the cached ``timestamp``, not a refreshed one: the field
    describes when the quotes were actually read, and the UI's LIVE/STALE badge
    derives from it. Restamping a served-stale chain would claim a freshness the
    prices do not have.
    """
    expiry = _validate_expiry(expiry)
    # Canonical case here, not only in the key: the payload echoes the symbol,
    # so a lowercase request served from an uppercase entry (or vice versa)
    # would report a different ``underlying`` than the one it was cached under.
    symbol = str(underlying or "").strip().upper()
    # options_underlying owns the chain cache and session clock; these private
    # helpers are pulled in at call time, like the other late imports here.
    from api.options_underlying import _cached, _session_state_now

    # A direct call (tests, in-process callers) skips FastAPI's dependency
    # resolution, so ``refresh`` can still be the ``Query`` default object.
    bypass = refresh is True

    session_state = await _session_state_now()
    try:
        payload = await _cached(
            _chain_cache_key(symbol, expiry, session_state),
            lambda: _build_chain_response(symbol, expiry, session_state),
            ttl_open=CHAIN_TTL_OPEN_SEC,
            ttl_closed=CHAIN_TTL_CLOSED_SEC,
            bypass=bypass,
            session_state=session_state,
        )
    except HTTPException:
        raise
    except Exception:
        logger.exception("option chain build failed for %s %s", symbol, expiry)
        raise HTTPException(status_code=502, detail=dict(UPSTOX_UPSTREAM_UNAVAILABLE_DETAIL))

    # Fire-and-forget: the response and its cache entry are already decided.
    # Errors here (throttle or writer) are swallowed inside the helpers.
    _queue_snapshot(payload, background_tasks)
    return _pre_encoded_json(payload)


@router.get("/positioning/{underlying}")
async def get_positioning(
    underlying: str,
    expiry: str = Query(..., description="Expiry date in YYYY-MM-DD format"),
    mode: str = Query("since_open", description="Baseline mode (v1: only 'since_open')"),
):
    """Delta-weighted positioning: who initiated today (writers vs buyers).

    v1 note: ``mode`` is echoed back but does not change the numbers —
    Upstox ``prev_oi`` is the prior-session close OI, so "since open"
    ≈ "vs prev close". A second baseline mode may arrive in v2.
    """
    expiry = _validate_expiry(expiry)
    try:
        chain, spot_price = await _fetch_chain_rows(underlying, expiry)
        lot_size = next(
            (u["lot_size"] for u in AVAILABLE_UNDERLYINGS if u["symbol"] == underlying),
            1,
        )
        pos = compute_positioning(chain, spot_price, lot_size)
        return {
            "status": "ok",
            "underlying": underlying,
            "expiry": expiry,
            "mode": mode,
            "spot": spot_price,
            "lot_size": lot_size,
            "timestamp": datetime.now(config.IST).isoformat(),
            "baseline": "prev_close_oi",
            "baseline_note": "Upstox prev_oi is prior-session close OI; 'since open' ≈ 'vs prev close'.",
            **pos,
        }
    except HTTPException:
        raise
    except Exception:
        logger.exception("option positioning build failed for %s %s", underlying, expiry)
        raise HTTPException(status_code=502, detail=dict(UPSTOX_UPSTREAM_UNAVAILABLE_DETAIL))


def _fetch_spot_history_sync(underlying: str):
    """Synchronous helper for fetching spot history via yfinance."""
    import yfinance as yf

    symbol_map = {
        "NIFTY": "^NSEI",
        "BANKNIFTY": "^NSEBANK",
        "FINNIFTY": "NIFTY_FIN_SERVICE.NS",
        "MIDCPNIFTY": "^NSEMDCP50"
    }

    yf_symbol = symbol_map.get(underlying, f"{underlying}.NS")

    ticker = yf.Ticker(yf_symbol)
    hist = ticker.history(period="1d", interval="5m")

    if hist.empty:
        return None

    candles = [{"time": ts.isoformat(), "price": round(float(row["Close"]), 2)}
               for ts, row in hist.iterrows()]

    return {
        "status": "ok",
        "underlying": underlying,
        "history": candles[-50:]
    }


@router.get("/spot-history/{underlying}")
async def get_spot_history(underlying: str):
    """Get intraday historical spot price for charting."""
    try:
        payload = await asyncio.to_thread(_fetch_spot_history_sync, underlying)
    except Exception:
        logger.exception("spot history fetch failed for %s", underlying)
        raise HTTPException(status_code=502, detail=dict(UPSTOX_UPSTREAM_UNAVAILABLE_DETAIL))
    if payload is None:
        raise HTTPException(
            status_code=404,
            detail={
                "code": "spot_history_unavailable",
                "message": f"No intraday spot history available for {underlying}.",
            },
        )
    return payload


@router.get("/positions")
async def get_option_positions(_user=Depends(get_current_user)):
    """Get user's open option positions from portfolio."""
    try:
        data = await fetch_upstox("/portfolio/short-term-positions")
        positions = data.get("data", [])
        option_positions = [p for p in positions if p.get("instrument_type") in ["CE", "PE"]]
        return {"status": "ok", "positions": option_positions}
    except HTTPException:
        raise
    except Exception:
        logger.exception("option positions fetch failed")
        raise HTTPException(status_code=502, detail=dict(UPSTOX_UPSTREAM_UNAVAILABLE_DETAIL))


def _spot_from_payload(data: Any) -> float:
    """``last_price`` out of a v2/v3 OHLC payload (``0.0`` when absent)."""
    try:
        if isinstance(data, dict) and data.get("status") == "success" and data.get("data"):
            row = next(iter(data["data"].values()))
            return float(row.get("last_price") or 0)
    except (AttributeError, TypeError, ValueError):
        pass
    return 0.0


@router.get("/spot/{underlying}")
async def get_spot_price(underlying: str):
    """Get current spot price for underlying."""
    # Path is chosen by ``NIFTY_SPOT_SOURCE`` (default ``v3``); a failure on the
    # preferred REST version falls through to the other so a single bad
    # endpoint cannot blank the report's ticker. ``ws`` is resolved by
    # :mod:`api.reports_api.nifty_ws` — a direct caller here gets the REST path.
    # The key lookup can touch the ~48 MB instrument master, so resolve it off
    # the event loop.
    instrument_key = await asyncio.to_thread(get_instrument_key, underlying)
    source = spot_source()
    if source == "v2":
        rest_sources = ["v2"]
    elif spot_v3_unavailable():
        rest_sources = ["v2"]
    else:
        rest_sources = ["v3", "v2"]
    last_error: Optional[Exception] = None
    for index, src in enumerate(rest_sources):
        base, endpoint = spot_request(src)
        try:
            data = await fetch_upstox(
                endpoint,
                {"instrument_key": instrument_key, "interval": "1d"},
                base=base,
            )
        except HTTPException as e:
            if e.status_code in (401, 429) or is_upstox_credential_missing(e):
                # The token is process-wide; retrying the other version cannot
                # help and would mask an expired connection as a 500.
                raise
            if src == "v3" and e.status_code == 404:
                # Remember the missing v3 route across polls instead of
                # retrying (and re-logging the 404) at 1 Hz.
                mark_spot_v3_unavailable(f"HTTP {e.status_code}")
            last_error = e
        except Exception as e:  # network / schema
            last_error = e
        else:
            spot = _spot_from_payload(data)
            if src == "v3":
                clear_spot_v3_negative_cache()
            _log_spot_source(src)
            return {
                "status": "ok",
                "underlying": underlying,
                "spot": spot,
                "source": src,
            }
        if index + 1 < len(rest_sources):
            # Per-call: the 1 Hz poller would make a warning here a flood. The
            # active-source change is logged once by ``_log_spot_source``.
            logger.debug(
                "spot %s via %s failed (%s); trying %s",
                underlying, src, last_error, rest_sources[index + 1],
            )
    _log_spot_source(rest_sources[0])
    logger.warning("spot fetch failed for %s on all sources: %s", underlying, last_error)
    raise HTTPException(status_code=502, detail=dict(UPSTOX_UPSTREAM_UNAVAILABLE_DETAIL))
