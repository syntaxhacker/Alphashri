"""Upstox V3 batch quote fetcher and normalizer for abnormal-radar.

The rest of the app collapses quotes to LTP/volume and drops Level-2 depth,
circuit limits and aggregate buy/sell quantities — the exact fields needed to
tell a circuit-locked queue from an ordinary volatile move. This module is the
single read boundary for those snapshots.

``latency_seconds`` is never the HTTP round-trip time: the honesty contract
requires a feed-declared delay, so an undeclared latency stays ``None``.
"""

from __future__ import annotations

import logging
import math
import threading
import time
from typing import Any, Iterable

import requests

from api._bounded_cache import BoundedTTLCache, TrackedLock, prune_locks
from api.upstox_token import get_upstox_token
from trading import utils as trading_utils

logger = logging.getLogger(__name__)

QUOTES_URL = "https://api.upstox.com/v3/market-quote/quotes"
SOURCE = "upstox_v3_quotes"
MAX_BATCH_SIZE = 50
UPSTOX_TIMEOUT_SEC = 10
RATE_LIMIT_CONSUMER = "abnormal"
RATE_ACQUIRE_TIMEOUT_SEC = 2.0
CACHE_TTL_OPEN_SEC = 5.0
CACHE_TTL_CLOSED_SEC = 60.0
_CACHE_MAX = 256
_DEPTH_LEVELS = 5


class AbnormalQuoteError(RuntimeError):
    """Base typed failure for the abnormal-radar quote path."""


class AbnormalQuoteFetchError(AbnormalQuoteError):
    """Upstream HTTP/protocol failure; never collapsed into an empty snapshot."""

    def __init__(self, message: str, *, status_code: int | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code


def _num(value: Any, default: float = 0.0) -> float:
    if value is None or isinstance(value, bool):
        return default
    try:
        out = float(value)
    except (TypeError, ValueError, OverflowError):
        return default
    return out if math.isfinite(out) else default


def _opt_num(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        out = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return out if math.isfinite(out) else None


def _int(value: Any) -> int:
    return int(_num(value))


def _bool(value: Any) -> bool:
    if isinstance(value, str):
        return value.strip().lower() in ("1", "true", "yes", "y")
    return bool(value)


def _depth_levels(rows: Any) -> list[dict]:
    """Exactly 5 ordered levels, zero-padded when the exchange sends fewer."""
    levels: list[dict] = []
    if isinstance(rows, (list, tuple)):
        for row in rows[:_DEPTH_LEVELS]:
            if not isinstance(row, dict):
                continue
            levels.append({
                "price": _num(row.get("price")),
                "quantity": _int(row.get("quantity")),
                "orders": _int(row.get("orders")),
            })
    while len(levels) < _DEPTH_LEVELS:
        levels.append({"price": 0.0, "quantity": 0, "orders": 0})
    return levels


_CIRCUIT_TOLERANCE_ABS = 0.01
_CIRCUIT_TOLERANCE_REL = 1e-6
_CIRCUIT_TOLERANCE_CAP = 0.02  # below half a ₹0.05 NSE cash tick


def _circuit_tolerance(limit: float) -> float:
    return min(_CIRCUIT_TOLERANCE_CAP, max(_CIRCUIT_TOLERANCE_ABS, limit * _CIRCUIT_TOLERANCE_REL))


def _circuit_status(ltp: float, lower: float | None, upper: float | None) -> str:
    if lower is None and upper is None:
        return "unknown"
    # A single served limit can still confirm a lock (F&O often sends only one);
    # a 0.0 limit means "not applicable", not a lockable price.
    # Upstox sends float32-rounded limits, so allow sub-tick slack on both sides.
    if ltp > 0 and lower is not None and lower > 0 and ltp <= lower + _circuit_tolerance(lower):
        return "lower"
    if ltp > 0 and upper is not None and upper > 0 and ltp >= upper - _circuit_tolerance(upper):
        return "upper"
    if lower is None or upper is None:
        return "unknown"
    return "none"


def normalize_quote_entry(
    instrument_key: str,
    raw: dict,
    *,
    delayed: bool | None = None,
    latency_seconds: float | None = None,
) -> dict:
    """Normalize one Upstox V3 quote into the canonical abnormal-radar row.

    ``delayed`` defaults to the canonical market clock (closed => delayed);
    batch fetches pass the session flag once so holiday lookups are not repeated
    per instrument.
    """
    if not isinstance(raw, dict):
        raise AbnormalQuoteError("quote entry must be a dict")
    key = str(instrument_key or raw.get("instrument_token") or "")
    ohlc = raw.get("ohlc") if isinstance(raw.get("ohlc"), dict) else {}
    depth = raw.get("depth") if isinstance(raw.get("depth"), dict) else {}

    ltp = _num(raw["last_price"] if raw.get("last_price") is not None else ohlc.get("close"))
    prev_close = _num(raw.get("prev_close_price"))
    net_change = _opt_num(raw.get("net_change"))
    if net_change is None:
        net_change = (ltp - prev_close) if prev_close > 0 else 0.0
    change_pct = _opt_num(raw.get("change_pct"))
    if change_pct is None and prev_close > 0:
        change_pct = (ltp - prev_close) / prev_close * 100.0

    lower = _opt_num(raw.get("lower_circuit_limit"))
    upper = _opt_num(raw.get("upper_circuit_limit"))
    buy_levels = _depth_levels(depth.get("buy"))
    sell_levels = _depth_levels(depth.get("sell"))

    symbol = raw.get("symbol")
    if not symbol:
        symbol = key.split("|")[-1].split(":")[-1]

    return {
        "instrument_key": key,
        "symbol": symbol,
        "ltp": ltp,
        "prev_close": prev_close,
        "open": _num(ohlc.get("open")),
        "high": _num(ohlc.get("high")),
        "low": _num(ohlc.get("low")),
        "close": _num(ohlc.get("close")),
        "volume": _num(raw["volume"] if raw.get("volume") is not None else ohlc.get("volume")),
        "vwap": _num(raw.get("average_price")),
        "net_change": net_change,
        "change_pct": change_pct if change_pct is not None else 0.0,
        "lower_circuit_limit": lower,
        "upper_circuit_limit": upper,
        "circuit_status": _circuit_status(ltp, lower, upper),
        "total_buy_quantity": _num(raw.get("total_buy_quantity")),
        "total_sell_quantity": _num(raw.get("total_sell_quantity")),
        "buy_levels": buy_levels,
        "sell_levels": sell_levels,
        "best_bid_qty": buy_levels[0]["quantity"],
        "best_ask_qty": sell_levels[0]["quantity"],
        "oi": _num(raw.get("oi")),
        "previous_oi": _num(raw.get("previous_oi")),
        "year_high": _num(raw.get("year_high")),
        "year_low": _num(raw.get("year_low")),
        "cas_eligible": _bool(raw.get("cas_eligible")),
        "indicative_imbalance_quantity_total": _num(
            raw.get("indicative_imbalance_quantity_total")
        ),
        "as_of": raw.get("timestamp"),
        "source": SOURCE,
        "latency_seconds": _opt_num(latency_seconds),
        "delayed": (not trading_utils.is_market_open()) if delayed is None else bool(delayed),
    }


def batch_keys(keys: Iterable[str], size: int = MAX_BATCH_SIZE) -> list[list[str]]:
    """Dedupe and split instrument keys into chunks of at most ``size``."""
    if not isinstance(size, int) or isinstance(size, bool) or size < 1:
        raise ValueError("size must be a positive integer")
    seen: set[str] = set()
    ordered: list[str] = []
    for item in keys or ():
        if item is None:
            continue
        text = str(item).strip()
        if not text or text in seen:
            continue
        seen.add(text)
        ordered.append(text)
    return [ordered[i:i + size] for i in range(0, len(ordered), size)]


_UNSET = object()
_rate_limiter: Any = _UNSET
_rate_limiter_lock = threading.Lock()
_consumer_rate_limiters: dict[str, Any] = {}


def _make_rate_limiter(consumer: str) -> Any:
    try:
        from upstox_trader.rate_limiter import UpstoxRateLimiter

        return UpstoxRateLimiter(consumer=consumer)
    except Exception as exc:
        logger.debug("%s quote rate limiter unavailable (fail-open): %s", consumer, exc)
        return None


def _get_rate_limiter(consumer: str = RATE_LIMIT_CONSUMER) -> Any:
    """Lazy shared limiter for the caller's consumer slice."""
    global _rate_limiter
    if consumer == RATE_LIMIT_CONSUMER:
        if _rate_limiter is _UNSET:
            with _rate_limiter_lock:
                if _rate_limiter is _UNSET:
                    _rate_limiter = _make_rate_limiter(consumer)
        return _rate_limiter
    with _rate_limiter_lock:
        limiter = _consumer_rate_limiters.get(consumer, _UNSET)
        if limiter is _UNSET:
            limiter = _make_rate_limiter(consumer)
            _consumer_rate_limiters[consumer] = limiter
        return limiter


def _acquire_rate_limit(consumer: str = RATE_LIMIT_CONSUMER) -> None:
    try:
        limiter = _get_rate_limiter(consumer)
        if limiter is None:
            return
        if not limiter.acquire(1, RATE_ACQUIRE_TIMEOUT_SEC):
            raise AbnormalQuoteFetchError(
                f"Upstox rate limiter denied {consumer} quote request",
                status_code=429,
            )
    except AbnormalQuoteFetchError:
        raise
    except Exception as exc:
        logger.debug("%s quote rate limiter failed (fail-open): %s", consumer, exc)


_locks: dict[str, TrackedLock] = {}


def _drop_lock(key: str) -> None:
    lock = _locks.get(key)
    if lock is not None and not lock.locked():
        _locks.pop(key, None)


_cache = BoundedTTLCache(
    _CACHE_MAX,
    ttl_getter=lambda value: value["ttl"],
    on_evict=_drop_lock,
)


def _cache_key(
    sorted_keys: list[str], market_open: bool, consumer: str = RATE_LIMIT_CONSUMER
) -> str:
    state = "open" if market_open else "closed"
    return f"abnormal-quotes:{state}:{consumer}:" + ",".join(sorted_keys)


def clear_quote_cache() -> None:
    """Drop cached snapshots and idle single-flight locks (tests / reconnect)."""
    _cache.clear()
    for key in list(_locks):
        if not _locks[key].locked():
            _locks.pop(key, None)


def _normalize_batch(
    data: dict, chunk: list[str], *, delayed: bool
) -> dict[str, dict]:
    """Map upstream ``NSE_EQ:SYMBOL`` keys back onto requested instrument keys."""
    if not data:
        return {}
    by_key = {k: k for k in chunk}
    by_key.update({k.replace("|", ":"): k for k in chunk})
    by_symbol: dict[str, list[str]] = {}
    for key in chunk:
        tail = key.split("|")[-1].split(":")[-1].strip().upper()
        if tail:
            by_symbol.setdefault(tail, []).append(key)

    resolved: dict[str, dict] = {}
    for resp_key, raw in data.items():
        if not isinstance(raw, dict):
            continue
        requested: str | None = None
        token = raw.get("instrument_token")
        if isinstance(token, str):
            requested = by_key.get(token) or by_key.get(token.replace("|", ":"))
        if requested is None:
            requested = by_key.get(resp_key) or by_key.get(resp_key.replace(":", "|"))
        if requested is None:
            sym = str(raw.get("symbol") or resp_key.split(":")[-1]).strip().upper()
            matches = by_symbol.get(sym) or []
            if len(matches) == 1:
                requested = matches[0]
        if requested is None and len(chunk) == 1 and len(data) == 1:
            requested = chunk[0]
        if requested is None:
            requested = resp_key
        resolved[requested] = normalize_quote_entry(requested, raw, delayed=delayed)
    return resolved


def _fetch_chunks(
    chunks: list[list[str]], token: str, *, delayed: bool,
    consumer: str = RATE_LIMIT_CONSUMER,
) -> dict[str, dict]:
    snapshots: dict[str, dict] = {}
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}
    for chunk in chunks:
        _acquire_rate_limit(consumer)
        try:
            response = requests.get(
                QUOTES_URL,
                headers=headers,
                params={"instrument_key": ",".join(chunk)},
                timeout=UPSTOX_TIMEOUT_SEC,
            )
        except requests.RequestException as exc:
            raise AbnormalQuoteFetchError("Upstox V3 quotes request failed") from exc
        if response.status_code != 200:
            raise AbnormalQuoteFetchError(
                f"Upstox V3 quotes returned HTTP {response.status_code}",
                status_code=response.status_code,
            )
        try:
            payload = response.json()
        except ValueError as exc:
            raise AbnormalQuoteFetchError("Upstox V3 quotes returned invalid JSON") from exc
        if not isinstance(payload, dict):
            raise AbnormalQuoteFetchError("Upstox V3 quotes returned a non-object payload")
        if payload.get("status") != "success":
            logger.warning(
                "abnormal V3 quotes upstream failure: status=%r",
                payload.get("status"),
            )
            raise AbnormalQuoteFetchError("Upstox V3 quotes reported upstream failure")
        if "data" not in payload:
            raise AbnormalQuoteFetchError("Upstox V3 quotes response missing data")
        data = payload["data"]
        if data is None:
            data = {}
        if not isinstance(data, dict):
            raise AbnormalQuoteFetchError("Upstox V3 quotes returned malformed data")
        snapshots.update(_normalize_batch(data, chunk, delayed=delayed))
    return snapshots


def fetch_quote_snapshots(
    instrument_keys: list[str], *, token: str | None = None,
    consumer: str = RATE_LIMIT_CONSUMER,
) -> dict[str, dict]:
    """Fetch and normalize V3 quotes for ``instrument_keys`` in <=50-key batches.

    Single-flight, short-TTL cache (5s while the market is open, 60s closed)
    keyed on sorted instrument keys + session state + rate-limit consumer.
    Upstream failures raise :class:`AbnormalQuoteFetchError` and are never
    cached or turned into ``{}``.
    """
    chunks = batch_keys(instrument_keys)
    if not chunks:
        return {}
    consumer = str(consumer or RATE_LIMIT_CONSUMER).strip().lower() or RATE_LIMIT_CONSUMER
    market_open = bool(trading_utils.is_market_open())
    delayed = not market_open
    ttl = CACHE_TTL_OPEN_SEC if market_open else CACHE_TTL_CLOSED_SEC
    keys = [key for chunk in chunks for key in chunk]
    cache_key = _cache_key(sorted(keys), market_open, consumer)

    lock = _locks.setdefault(cache_key, TrackedLock())
    prune_locks(_locks, _CACHE_MAX, keep=(cache_key,))
    with lock:
        entry = _cache.get(cache_key)
        if entry is not None and time.monotonic() - entry["ts"] < entry["ttl"]:
            return dict(entry["data"])
        resolved_token = token if token is not None else get_upstox_token()
        snapshots = _fetch_chunks(chunks, resolved_token, delayed=delayed, consumer=consumer)
        _cache[cache_key] = {"ts": time.monotonic(), "ttl": ttl, "data": snapshots}
        return dict(snapshots)
