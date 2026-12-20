"""Premium candles for a single option contract, from real prints only.

The chart is keyed by ``underlying/expiry/strike/side`` (``instrument_key`` is
kept for compatibility/identity). The recorded 10-second chain tape
(``FileChainProvider`` over the latest recorded sessions) is consulted first
— the same tape the replay uses — aggregating only real priced prints into
OHLC and skipping gaps. DB chain snapshots are deliberately not consulted:
their stale flat rows on closed days hid the real tape. Contracts with no
recorded tape at all (e.g. ULTRACEMCO) fall back to their real Upstox
contract OHLC — still candles, never a line — via the V3 helpers below, which
also serve ``options_paper.replay_data``'s feature-flagged seam. No prints
anywhere means an honest empty series (``empty_reason: "no_chain_data"``).
"""

import asyncio
import logging
import math
import re
import threading
import time
from dataclasses import dataclass
from datetime import date, datetime, time as dt_time, timedelta
from pathlib import Path
from typing import Any, Optional, Union
from urllib.parse import quote

import httpx
from fastapi import APIRouter, HTTPException, Query, status
from pydantic import BaseModel, Field

import config
from api._bounded_cache import BoundedTTLCache, prune_locks
from api.options import get_upstox_token
from options_paper.replay_data import FileChainProvider, safe_underlying
from trading.utils import is_market_open

router = APIRouter(prefix="/api/options", tags=["options"])
log = logging.getLogger(__name__)

#: V3 is where the minute-candle endpoints live; ``api.options`` owns the v2
#: base used by the chain, so this module cannot borrow that constant.
UPSTOX_V3_BASE = "https://api.upstox.com/v3"

UPSTOX_TIMEOUT_SEC = 12.0
UPSTREAM_429_RETRY_AFTER_SEC = 5

INTERVAL_UNITS: dict[str, str] = {"1m": "1", "5m": "5", "15m": "15"}
DEFAULT_INTERVAL = "1m"
DEFAULT_DAYS = 2
MIN_DAYS = 1
MAX_DAYS = 3

#: Bound the recorded-session scan so a contract that never printed cannot
#: walk every historical tape file on every request.
FILE_SESSION_SCAN_MAX = 62

#: One calendar week of Upstox history comfortably covers ``days`` sessions
#: across a long weekend plus a holiday; the merge trims to the newest
#: ``days`` sessions actually present, and always fetching it is what lets
#: ``days=1`` return the latest session when intraday is empty (weekends).
HISTORY_LOOKBACK_DAYS = 7

#: Contract keys are exchange-scoped: only an NSE F&O key is a listed contract,
#: and anything else (index keys, equities, path characters) is a caller error.
INSTRUMENT_KEY_PATTERN = re.compile(r"^NSE_FO\|[A-Za-z0-9]+$")
EXPIRY_PATTERN = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _detail(code: str, message: str) -> dict[str, str]:
    """Structured error detail: stable machine code plus actionable copy."""
    return {"code": code, "message": message}


AUTH_REQUIRED_DETAIL = _detail(
    "upstox_auth_required",
    "Upstox isn't connected. Connect Upstox in Settings -> Brokers, then retry.",
)
UNAVAILABLE_DETAIL = _detail(
    "options_contract_chart_unavailable",
    "Option chart data is unavailable right now. Retry shortly.",
)
TIMEOUT_DETAIL = _detail(
    "options_contract_chart_timeout",
    "Option chart data is unavailable right now. Retry shortly.",
)
RATE_LIMITED_DETAIL = _detail(
    "upstox_rate_limited",
    "Option chart data is unavailable right now. Retry shortly.",
)

INVALID_INSTRUMENT_KEY_DETAIL = _detail(
    "invalid_instrument_key",
    "That contract key isn't valid. Pick a contract from the option chain and retry.",
)
INVALID_INTERVAL_DETAIL = _detail(
    "invalid_interval",
    "That interval isn't supported. Use 1m, 5m or 15m.",
)
INVALID_DAYS_DETAIL = _detail(
    "invalid_days",
    "That history window isn't supported. Use 1 to 3 sessions.",
)
INVALID_UNDERLYING_DETAIL = _detail(
    "invalid_underlying",
    "That underlying isn't valid. Use a listed F&O underlying.",
)
INVALID_EXPIRY_DETAIL = _detail(
    "invalid_expiry",
    "That expiry isn't valid. Use YYYY-MM-DD.",
)
INVALID_STRIKE_DETAIL = _detail(
    "invalid_strike",
    "That strike isn't valid. Use a positive strike from the option chain.",
)
INVALID_SIDE_DETAIL = _detail(
    "invalid_side",
    "That side isn't valid. Use CE or PE.",
)

EMPTY_REASON_NO_CHAIN_DATA = "no_chain_data"
SOURCE_CHAIN10S = "chain10s"
SOURCE_UPSTOX = "upstox"

CACHE_TTL_OPEN_SEC = 30.0
CACHE_TTL_CLOSED_SEC = 300.0
CACHE_MAX = 512


class ContractCandle(BaseModel):
    t: str = Field(description="Bar open time, IST ISO-8601.")
    o: float
    h: float
    l: float
    c: float
    v: Union[int, float] = Field(default=0, description="Traded quantity in the minute.")
    oi: Optional[Union[int, float]] = Field(default=None, description="Open interest after the bar.")


class ContractChartResponse(BaseModel):
    instrument_key: str
    interval: str
    candles: list[ContractCandle] = Field(default_factory=list)
    source: str = SOURCE_CHAIN10S
    cached: bool = False
    empty_reason: Optional[str] = Field(
        default=None,
        description="`no_chain_data` when the recorded chain has no prints for the contract.",
    )


def _now() -> datetime:
    """IST now — module-level so tests can freeze the session clock."""
    return datetime.now(config.IST)


def _session_open() -> bool:
    return is_market_open(_now())


_locks: dict[tuple, asyncio.Lock] = {}
_locks_guard = threading.Lock()


def _drop_lock(key: tuple) -> None:
    """Release the guard for a cache key that was evicted/cleared."""
    lock = _locks.get(key)
    if lock is not None and not lock.locked():
        _locks.pop(key, None)


_cache = BoundedTTLCache(
    CACHE_MAX,
    ttl_getter=lambda value: value["ttl"],
    on_evict=_drop_lock,
)


def _lock_for(key: tuple) -> asyncio.Lock:
    with _locks_guard:
        lock = _locks.setdefault(key, asyncio.Lock())
        prune_locks(_locks, CACHE_MAX, keep=(key,))
        return lock


def _number(value: Any) -> Optional[Union[int, float]]:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number):
        return None
    return int(number) if number.is_integer() else number


# ---------------------------------------------------------------------------
# Upstox V3 helpers — used by this endpoint's tape-less fallback below and by
# options_paper.replay_data's feature-flagged UpstoxChainProvider seam.
# ---------------------------------------------------------------------------
def _parse_candle(row: Any) -> Optional[tuple[datetime, str, dict]]:
    """``(bar time, session date, wire candle)`` or ``None`` for a bad row.

    Upstox sends ``[ts, o, h, l, c, volume, oi]``; volume/OI are optional so a
    provider change drops one field instead of the whole series.
    """
    if not isinstance(row, (list, tuple)) or len(row) < 5:
        return None
    try:
        ts = datetime.fromisoformat(str(row[0]))
    except ValueError:
        return None
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=config.IST)
    ts = ts.astimezone(config.IST)

    try:
        o, h, l, c = (float(row[i]) for i in range(1, 5))
    except (TypeError, ValueError):
        return None
    if not all(math.isfinite(value) for value in (o, h, l, c)):
        return None

    volume = _number(row[5]) if len(row) > 5 else 0
    oi = _number(row[6]) if len(row) > 6 else None
    return ts, ts.date().isoformat(), {
        "t": ts.isoformat(),
        "o": o,
        "h": h,
        "l": l,
        "c": c,
        "v": volume if volume is not None else 0,
        "oi": oi,
    }


async def _get_json(url: str) -> Any:
    try:
        token = await asyncio.to_thread(get_upstox_token)
    except HTTPException as exc:
        if exc.status_code == status.HTTP_401_UNAUTHORIZED:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=AUTH_REQUIRED_DETAIL)
        raise

    timeout = httpx.Timeout(UPSTOX_TIMEOUT_SEC, connect=5.0)
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}

    async def _get() -> httpx.Response:
        async with httpx.AsyncClient(timeout=timeout) as client:
            return await client.get(url, headers=headers)

    try:
        response = await asyncio.wait_for(_get(), timeout=UPSTOX_TIMEOUT_SEC + 1.0)
    except (asyncio.TimeoutError, httpx.TimeoutException):
        log.warning("contract chart timed out: %s", url)
        raise HTTPException(status_code=status.HTTP_504_GATEWAY_TIMEOUT, detail=TIMEOUT_DETAIL)
    except httpx.HTTPError as exc:
        log.warning("contract chart transport failure: %s", exc)
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=UNAVAILABLE_DETAIL)

    if response.status_code == status.HTTP_401_UNAUTHORIZED:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=AUTH_REQUIRED_DETAIL)
    if response.status_code == status.HTTP_429_TOO_MANY_REQUESTS:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=RATE_LIMITED_DETAIL,
            headers={"Retry-After": str(UPSTREAM_429_RETRY_AFTER_SEC)},
        )
    if response.status_code != status.HTTP_200_OK:
        log.warning("contract chart upstream %s: %s", response.status_code, response.text[:200])
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=UNAVAILABLE_DETAIL)

    try:
        payload = response.json()
    except ValueError:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=UNAVAILABLE_DETAIL)

    if isinstance(payload, dict) and payload.get("status") not in (None, "success"):
        log.warning("contract chart upstream status=%s", payload.get("status"))
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=UNAVAILABLE_DETAIL)
    return payload


async def _fetch_candles(url: str) -> list:
    payload = await _get_json(url)
    data = payload.get("data") if isinstance(payload, dict) else None
    candles = data.get("candles") if isinstance(data, dict) else None
    if not isinstance(candles, list):
        log.warning("contract chart payload had no candle list: %s", url)
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=UNAVAILABLE_DETAIL)
    return candles


def _intraday_url(instrument_key: str, unit: str) -> str:
    return f"{UPSTOX_V3_BASE}/historical-candle/intraday/{quote(instrument_key, safe='')}/minutes/{unit}"


def _historical_url(instrument_key: str, unit: str, to_date: str, from_date: str) -> str:
    encoded = quote(instrument_key, safe="")
    return f"{UPSTOX_V3_BASE}/historical-candle/{encoded}/minutes/{unit}/{to_date}/{from_date}"


# ---------------------------------------------------------------------------
# Premium candles: recorded 10s tape first, real Upstox OHLC as fallback.
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class _ChainIdentity:
    underlying: str
    expiry: str
    strike: float
    side: str


def _validate_identity(
    underlying: Optional[str],
    expiry: Optional[str],
    strike: Optional[float],
    side: Optional[str],
) -> Optional[_ChainIdentity]:
    """Validate the optional chain identity; ``None`` when it is incomplete.

    A present-but-invalid field is a 400 (the caller named a contract the
    chain cannot hold); a missing field simply means there is no chain
    identity to chart, which the endpoint answers honestly as empty.
    """
    clean_underlying: Optional[str] = None
    clean_expiry: Optional[str] = None
    clean_strike: Optional[float] = None
    clean_side: Optional[str] = None

    if underlying is not None:
        try:
            clean_underlying = safe_underlying(underlying)
        except ValueError:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=INVALID_UNDERLYING_DETAIL)
    if expiry is not None:
        text = str(expiry).strip()
        try:
            if not EXPIRY_PATTERN.match(text):
                raise ValueError(text)
            clean_expiry = date.fromisoformat(text).isoformat()
        except ValueError:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=INVALID_EXPIRY_DETAIL)
    if strike is not None:
        clean_strike = _number(strike)
        if clean_strike is None or clean_strike <= 0:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=INVALID_STRIKE_DETAIL)
        clean_strike = float(clean_strike)
    if side is not None:
        clean_side = str(side).strip().upper()
        if clean_side not in ("CE", "PE"):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=INVALID_SIDE_DETAIL)

    if clean_underlying is None or clean_expiry is None or clean_strike is None or clean_side is None:
        return None
    return _ChainIdentity(clean_underlying, clean_expiry, clean_strike, clean_side)


def _wire_candle(row: Any) -> Optional[tuple[datetime, dict]]:
    """Normalise one provider candle into ``(bar time, wire candle)``.

    Providers return ``{"t", "o", "h", "l", "c"}`` dicts (sequence rows are
    tolerated for injected fakes). A row without a positive finite OHLC is
    dropped — never zero-filled into a fake bar. Premium candles from the
    chain carry no volume/OI, so ``v`` is 0 and ``oi`` stays ``None`` unless
    a provider actually publishes them.
    """
    ts: Optional[datetime] = None
    values: Any = None
    if isinstance(row, dict):
        raw_t = row.get("t")
        if isinstance(raw_t, datetime):
            ts = raw_t
        elif raw_t is not None:
            try:
                ts = datetime.fromisoformat(str(raw_t))
            except ValueError:
                return None
        values = [row.get(k) for k in ("o", "h", "l", "c")]
        volume = _number(row.get("v"))
        oi = _number(row.get("oi"))
    elif isinstance(row, (list, tuple)) and len(row) >= 5:
        if isinstance(row[0], datetime):
            ts = row[0]
        else:
            try:
                ts = datetime.fromisoformat(str(row[0]))
            except ValueError:
                return None
        values = list(row[1:5])
        volume = _number(row[5]) if len(row) > 5 else 0
        oi = _number(row[6]) if len(row) > 6 else None
    else:
        return None
    if ts is None:
        return None
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=config.IST)
    ts = ts.astimezone(config.IST)
    try:
        o, h, l, c = (float(v) for v in values)
    except (TypeError, ValueError):
        return None
    if not all(math.isfinite(v) and v > 0 for v in (o, h, l, c)) or h < l:
        return None
    return ts, {
        "t": ts.isoformat(),
        "o": o,
        "h": h,
        "l": l,
        "c": c,
        "v": volume if volume is not None else 0,
        "oi": oi,
    }


def _normalized_candles(rows: Any) -> list[dict]:
    by_ts: dict[datetime, dict] = {}
    for row in rows or []:
        parsed = _wire_candle(row)
        if parsed is not None:
            by_ts[parsed[0]] = parsed[1]
    return [by_ts[key] for key in sorted(by_ts)]


def _provider_candles(provider: Any, identity: _ChainIdentity,
                      from_ts: datetime, to_ts: datetime, interval_min: int) -> list[dict]:
    rows = provider.premium_candles(
        identity.underlying, identity.expiry, identity.strike, identity.side,
        from_ts, to_ts, interval_min,
    )
    return _normalized_candles(rows)


def _trim_to_sessions(candles: list[dict], days: int) -> list[dict]:
    """Keep only the newest ``days`` session dates actually present."""
    sessions = sorted({candle["t"][:10] for candle in candles})
    keep = set(sessions[-days:])
    return [candle for candle in candles if candle["t"][:10] in keep]


def _recorded_sessions(root: Path, underlying: str) -> list[date]:
    """Newest-first recorded session dates for one underlying."""
    folders = [root / "options_chain10s" / underlying]
    if underlying == "NIFTY":
        folders.append(root / "nifty_chain10s")
    days: set[date] = set()
    for folder in folders:
        if not folder.is_dir():
            continue
        for path in folder.glob("*.jsonl"):
            try:
                days.add(date.fromisoformat(path.stem))
            except ValueError:
                continue
    return sorted(days, reverse=True)


def _file_candles(identity: _ChainIdentity, interval_min: int, days: int) -> list[dict]:
    """Newest ``days`` recorded sessions that carry prints for this leg.

    Scanning newest-first and stopping once ``days`` sessions with prints are
    collected is what makes a closed/weekend ``days=1`` request fall back to
    the latest recorded session instead of today's empty window.
    """
    provider = FileChainProvider(root=Path(config.BASE_DIR) / "experiments" / "data")
    root = Path(getattr(provider, "root", Path(config.BASE_DIR) / "experiments" / "data"))
    collected: list[dict] = []
    sessions_with_prints = 0
    for day in _recorded_sessions(root, identity.underlying)[:FILE_SESSION_SCAN_MAX]:
        from_ts = datetime.combine(day, dt_time(9, 15), tzinfo=config.IST)
        to_ts = datetime.combine(day, dt_time(15, 30), tzinfo=config.IST)
        rows = _provider_candles(provider, identity, from_ts, to_ts, interval_min)
        if not rows:
            continue
        collected.extend(rows)
        sessions_with_prints += 1
        if sessions_with_prints >= days:
            break
    collected.sort(key=lambda candle: candle["t"])
    return _trim_to_sessions(collected, days)


def _chain_candles(identity: Optional[_ChainIdentity], interval: str, days: int) -> tuple[list[dict], str]:
    """Recorded-tape prints only; empty means the tape has no data for the leg."""
    if identity is None:
        return [], SOURCE_CHAIN10S
    interval_min = int(INTERVAL_UNITS[interval])
    try:
        return _file_candles(identity, interval_min, days), SOURCE_CHAIN10S
    except Exception as exc:
        log.warning("contract chart recorded-chain provider unavailable: %s: %s", type(exc).__name__, exc)
        return [], SOURCE_CHAIN10S


async def _collect(instrument_key: str, interval: str, days: int) -> list[dict]:
    """Real Upstox OHLC for one contract: 7 days of history plus intraday.

    Both responses are newest-first and overlap on the running session, so
    bars are deduplicated by timestamp (the later/intraday copy wins), sorted
    ascending, and trimmed to the newest ``days`` sessions. History is always
    fetched — even for ``days=1`` — so a closed/weekend day with an empty
    intraday series still returns the latest session instead of nothing.
    """
    unit = INTERVAL_UNITS[interval]
    today = _now().date()
    from_date = (today - timedelta(days=HISTORY_LOOKBACK_DAYS)).isoformat()
    rows: list[Any] = []
    rows.extend(await _fetch_candles(_historical_url(instrument_key, unit, today.isoformat(), from_date)))
    rows.extend(await _fetch_candles(_intraday_url(instrument_key, unit)))

    by_ts: dict[datetime, dict] = {}
    for row in rows:
        parsed = _parse_candle(row)
        if parsed is not None:
            by_ts[parsed[0]] = parsed[2]
    ordered = [by_ts[key] for key in sorted(by_ts)]
    return _trim_to_sessions(ordered, days)


def _response(
    instrument_key: str,
    interval: str,
    candles: list[dict],
    *,
    cached: bool,
    empty_reason: Optional[str],
    source: str,
) -> ContractChartResponse:
    return ContractChartResponse(
        instrument_key=instrument_key,
        interval=interval,
        candles=candles,
        source=source,
        cached=cached,
        empty_reason=empty_reason,
    )


@router.get(
    "/contract-chart",
    response_model=ContractChartResponse,
    summary="Minute premium candles for one option contract",
    description=(
        "Read-only OHLCV + open-interest series for the contract identified by "
        "`underlying`/`expiry`/`strike`/`side` (`instrument_key` is kept for "
        "compatibility). Bars aggregate real prints only — from the latest "
        "recorded 10-second chain sessions when the leg was recorded, "
        "otherwise from the contract's own Upstox OHLC (`source: \"upstox\"`) — "
        "deduplicated and sorted ascending. No prints anywhere is a "
        "successful empty answer with `empty_reason: \"no_chain_data\"`."
    ),
    responses={
        400: {"description": "Malformed instrument key, contract identity, interval or `days`."},
    },
)
async def get_contract_chart(
    instrument_key: str = Query(..., description="NSE F&O contract key from the option chain."),
    interval: str = Query(DEFAULT_INTERVAL, description="Bar size: `1m`, `5m` or `15m`."),
    days: int = Query(DEFAULT_DAYS, description="Sessions to return, today included (1-3)."),
    underlying: Optional[str] = Query(None, description="Chain underlying, e.g. `NIFTY`."),
    expiry: Optional[str] = Query(None, description="Contract expiry as `YYYY-MM-DD`."),
    strike: Optional[float] = Query(None, description="Contract strike (finite, positive)."),
    side: Optional[str] = Query(None, description="Contract side: `CE` or `PE`."),
):
    if not INSTRUMENT_KEY_PATTERN.match(instrument_key):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=INVALID_INSTRUMENT_KEY_DETAIL)
    if interval not in INTERVAL_UNITS:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=INVALID_INTERVAL_DETAIL)
    if not MIN_DAYS <= days <= MAX_DAYS:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=INVALID_DAYS_DETAIL)
    identity = _validate_identity(underlying, expiry, strike, side)

    # The session date is part of the key: a cache entry built just before the
    # 15:30 rollover must not serve the next session's first request. Identity
    # and ``days`` are part of it too — different legs/sessions are different
    # series.
    key = (
        instrument_key,
        interval,
        str(days),
        identity.underlying if identity else "",
        identity.expiry if identity else "",
        repr(identity.strike) if identity else "",
        identity.side if identity else "",
        _now().date().isoformat(),
    )

    cached = _cache.get(key)
    if cached is not None and time.monotonic() - cached["ts"] < cached["ttl"]:
        return _response(
            instrument_key,
            interval,
            cached["candles"],
            cached=True,
            empty_reason=cached["empty_reason"],
            source=cached["source"],
        )

    async with _lock_for(key):
        cached = _cache.get(key)
        if cached is not None and time.monotonic() - cached["ts"] < cached["ttl"]:
            return _response(
                instrument_key,
                interval,
                cached["candles"],
                cached=True,
                empty_reason=cached["empty_reason"],
                source=cached["source"],
            )

        candles, source = await asyncio.to_thread(_chain_candles, identity, interval, days)
        if not candles and identity is not None:
            # No recorded tape for this leg (most underlyings are never
            # recorded): fall back to the contract's real Upstox OHLC. Any
            # failure there falls through to the honest empty answer below.
            try:
                upstox_candles = await _collect(instrument_key, interval, days)
            except Exception as exc:
                log.warning("contract chart upstox fallback unavailable: %s: %s", type(exc).__name__, exc)
                upstox_candles = []
            if upstox_candles:
                candles, source = upstox_candles, SOURCE_UPSTOX
        ttl = CACHE_TTL_OPEN_SEC if await asyncio.to_thread(_session_open) else CACHE_TTL_CLOSED_SEC
        empty_reason = None if candles else EMPTY_REASON_NO_CHAIN_DATA
        _cache[key] = {
            "ts": time.monotonic(),
            "ttl": ttl,
            "candles": candles,
            "empty_reason": empty_reason,
            "source": source,
        }
        return _response(
            instrument_key,
            interval,
            candles,
            cached=False,
            empty_reason=empty_reason,
            source=source,
        )
