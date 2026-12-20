"""Index close attribution — points explained by constituent moves.

Endpoint:
  - ``GET /api/reports/close-attribution?index=NIFTY|SENSEX&date=YYYY-MM-DD&window=cas|15m``

Each constituent's reference price (15:29 for ``cas``, 15:15 for ``15m``) is
compared with its 15:39 close from Upstox V3 1-minute candles. NIFTY 50 weights
attribute the index point move to rows; SENSEX has names only (no verified
weights), so its rows carry price/change while point attribution fields stay
null. Upstream failures return a structured 503 with
``code="close_attribution_unavailable"``; successful payloads are cached per
(index, date, window) for 60 s today and 3600 s for past dates.
"""

from __future__ import annotations

import asyncio
import logging
import math
import re
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date as date_cls
from datetime import datetime
from datetime import datetime as _datetime
from datetime import time as dt_time
from typing import Any, Literal, Optional
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

import config
from scripts import upstox_common

logger = logging.getLogger(__name__)

router = APIRouter()

INDEX_KEYS: dict[str, str] = {
    "NIFTY": "NSE_INDEX|Nifty 50",
    "SENSEX": "BSE_INDEX|SENSEX",
}
WINDOWS: dict[str, dict[str, str]] = {
    "cas": {"label": "CAS", "from_time": "15:29", "to_time": "15:39"},
    "15m": {"label": "15M", "from_time": "15:15", "to_time": "15:39"},
}
CLOSE_TIME = dt_time(15, 39)
PENDING_MESSAGE = "Close attribution is available after the final close (15:39 IST)."
CACHE_TTL_TODAY_SEC = 60.0
CACHE_TTL_PAST_SEC = 3600.0
REQUEST_TIMEOUT_SEC = 8.0
MAX_FETCH_WORKERS = 10
BASE_V3 = upstox_common.BASE_V3
_DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}")
_cache: dict[tuple[str, str, str], dict[str, Any]] = {}


def get(*args: Any, **kwargs: Any) -> dict:
    """Delegate so tests can stub either this seam or scripts.upstox_common.get."""
    return upstox_common.get(*args, **kwargs)


class CloseAttributionRow(BaseModel):
    symbol: str
    ref_price: float
    close_price: float
    change_pct: float
    weight_pct: Optional[float] = None
    contribution_points: Optional[float] = None


class CloseAttributionCoverage(BaseModel):
    requested: int
    with_data: int
    missing: list[str]


class CloseAttributionResponse(BaseModel):
    index: Literal["NIFTY", "SENSEX"]
    date: str
    window: Literal["cas", "15m"]
    window_label: str
    from_time: str
    to_time: str
    as_of: str
    status: Literal["available", "pending", "empty"]
    message: Optional[str] = None
    stale: bool
    source: str
    weights_source: Optional[str] = None
    weights_available: bool
    index_ref: Optional[float] = None
    index_close: Optional[float] = None
    index_points: Optional[float] = None
    index_change_pct: Optional[float] = None
    attributed_points: Optional[float] = None
    residual_points: Optional[float] = None
    weight_coverage_pct: Optional[float] = None
    coverage: CloseAttributionCoverage
    rows: list[CloseAttributionRow]


def _safe_float(value: Any) -> Optional[float]:
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(out):
        return None
    return out


def _round(value: float, digits: int) -> float:
    out = round(value, digits)
    return 0.0 if out == 0 else out


def _now_ist() -> datetime:
    return datetime.now(config.IST)


def _to_ist(value: Any) -> Optional[datetime]:
    if isinstance(value, _datetime):
        dt = value
    elif isinstance(value, str):
        raw = value.strip()
        if not raw:
            return None
        if raw.endswith("Z"):
            raw = raw[:-1] + "+00:00"
        try:
            dt = _datetime.fromisoformat(raw)
        except ValueError:
            return None
    else:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=config.IST)
    return dt.astimezone(config.IST)


def _parse_candles(payload: Any, date_str: str) -> dict[str, float]:
    if not isinstance(payload, dict):
        return {}
    data = payload.get("data")
    if not isinstance(data, dict):
        return {}
    rows = data.get("candles")
    if not isinstance(rows, list):
        return {}

    prices: dict[str, float] = {}
    seen_at: dict[str, datetime] = {}
    for row in rows:
        if not isinstance(row, (list, tuple)) or len(row) < 5:
            continue
        close = _safe_float(row[4])
        if close is None or close <= 0:
            continue
        ts = _to_ist(row[0])
        if ts is None or ts.date().isoformat() != date_str:
            continue
        key = ts.strftime("%H:%M")
        prev = seen_at.get(key)
        if prev is None or ts >= prev:
            prices[key] = close
            seen_at[key] = ts
    return prices


def _pick_price(minutes: dict[str, float], target: str) -> Optional[float]:
    if not minutes:
        return None
    if target in minutes:
        return minutes[target]
    earlier = [minute for minute in minutes if minute <= target]
    if not earlier:
        return None
    return minutes[max(earlier)]


def _compute_change_pct(ref_price: float, close_price: float) -> tuple[float, float]:
    raw = (close_price - ref_price) / ref_price * 100.0
    return _round(raw, 2), raw


def _compute_points(index_ref: float, index_close: float) -> tuple[float, float]:
    points = _round(index_close - index_ref, 2)
    change_pct = _round((index_close - index_ref) / index_ref * 100.0, 2)
    return points, change_pct


def _compute_contribution_points(
    index_ref: float, weight_pct: float, raw_change_pct: float
) -> float:
    return _round(index_ref * (weight_pct / 100.0) * (raw_change_pct / 100.0), 2)


def _compute_attribution(
    index_points: float, rows: list[dict[str, Any]]
) -> tuple[float, float]:
    attributed = _round(sum(row["contribution_points"] for row in rows), 2)
    residual = _round(index_points - attributed, 2)
    return attributed, residual


def _weight_coverage_pct(
    symbols: list[str], weights: dict[str, float], included: list[str]
) -> Optional[float]:
    total = sum(float(weights.get(symbol, 0.0)) for symbol in symbols)
    if total <= 0:
        return None
    covered = sum(float(weights.get(symbol, 0.0)) for symbol in included)
    return _round(100.0 * covered / total, 1)


def _coverage_ok(with_data: int, requested: int) -> bool:
    return requested > 0 and with_data > 0 and with_data * 2 >= requested


def _candle_path(instrument_key: str, date_str: str, is_today: bool) -> str:
    encoded = quote(instrument_key, safe="")
    if is_today:
        return f"/historical-candle/intraday/{encoded}/minutes/1"
    return f"/historical-candle/{encoded}/minutes/1/{date_str}/{date_str}"


def _fetch_minute_map(
    instrument_key: str, date_str: str, is_today: bool
) -> dict[str, float]:
    payload = get(
        _candle_path(instrument_key, date_str, is_today),
        timeout=REQUEST_TIMEOUT_SEC,
        base=BASE_V3,
        rate_limit=True,
    )
    return _parse_candles(payload, date_str)


def _select_index_constituents(index: str) -> tuple[list[str], dict[str, float], str]:
    from api.reports_api.movers import _select_index_constituents as _impl

    return _impl(index)


def _resolve_instrument_keys(symbols: list[str]) -> dict[str, str]:
    from api.reports_api.movers import _resolve_instrument_keys as _impl

    return _impl(symbols)


def _fetch_constituent_minutes(
    symbols: list[str],
    key_by_symbol: dict[str, str],
    date_str: str,
    is_today: bool,
) -> dict[str, dict[str, float]]:
    def fetch_one(symbol: str) -> tuple[str, dict[str, float]]:
        key = key_by_symbol.get(symbol)
        if not key:
            return symbol, {}
        try:
            return symbol, _fetch_minute_map(key, date_str, is_today)
        except Exception as exc:
            logger.warning(
                "close-attribution: constituent candles failed symbol=%s date=%s: %s",
                symbol,
                date_str,
                exc,
            )
            return symbol, {}

    results: dict[str, dict[str, float]] = {}
    if not symbols:
        return results
    workers = min(MAX_FETCH_WORKERS, len(symbols))
    with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="close-attr") as pool:
        for symbol, minutes in pool.map(fetch_one, symbols):
            results[symbol] = minutes
    return results


def _before_close(now: datetime) -> bool:
    return now.time() < CLOSE_TIME


def _source_label(index: str, weights_source_label: str) -> str:
    if index == "NIFTY":
        return (
            "Upstox V3 minutes/1 (constituents + NIFTY 50) · "
            f"{weights_source_label}"
        )
    return (
        "Upstox V3 minutes/1 (constituents + SENSEX 30) · "
        "SENSEX 30 names only (no verified weights)"
    )


def _base_payload(
    index: str,
    date_str: str,
    window: str,
    now: datetime,
    symbols: list[str],
    weights: dict[str, float],
    weights_source_label: str,
) -> dict[str, Any]:
    spec = WINDOWS[window]
    weights_available = bool(weights)
    weights_source = weights_source_label if weights_available else None
    return {
        "index": index,
        "date": date_str,
        "window": window,
        "window_label": spec["label"],
        "from_time": spec["from_time"],
        "to_time": spec["to_time"],
        "as_of": now.isoformat(),
        "status": "pending",
        "message": None,
        "stale": False,
        "source": _source_label(index, weights_source_label),
        "weights_source": weights_source,
        "weights_available": weights_available,
        "index_ref": None,
        "index_close": None,
        "index_points": None,
        "index_change_pct": None,
        "attributed_points": None,
        "residual_points": None,
        "weight_coverage_pct": None,
        "coverage": {"requested": len(symbols), "with_data": 0, "missing": []},
        "rows": [],
    }


def _build_rows(
    symbols: list[str],
    weights: dict[str, float],
    weights_available: bool,
    minutes_by_symbol: dict[str, dict[str, float]],
    index_ref: float,
    from_time: str,
    to_time: str,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    missing: list[str] = []
    for symbol in symbols:
        minutes = minutes_by_symbol.get(symbol) or {}
        ref_price = _pick_price(minutes, from_time)
        close_price = _pick_price(minutes, to_time)
        if (
            ref_price is None
            or close_price is None
            or ref_price <= 0
            or close_price <= 0
        ):
            missing.append(symbol)
            continue
        change_pct, raw_change_pct = _compute_change_pct(ref_price, close_price)
        row: dict[str, Any] = {
            "symbol": symbol,
            "ref_price": ref_price,
            "close_price": close_price,
            "change_pct": change_pct,
            "weight_pct": None,
            "contribution_points": None,
        }
        if weights_available:
            raw_weight = _safe_float(weights.get(symbol))
            weight_pct = _round(raw_weight if raw_weight is not None else 0.0, 2)
            row["weight_pct"] = weight_pct
            row["contribution_points"] = _compute_contribution_points(
                index_ref, weight_pct, raw_change_pct
            )
        rows.append(row)

    if weights_available:
        rows.sort(
            key=lambda row: row["contribution_points"]
            if row["contribution_points"] is not None
            else 0.0
        )
    else:
        rows.sort(key=lambda row: row["change_pct"])
    coverage = {"requested": len(symbols), "with_data": len(rows), "missing": missing}
    return rows, coverage


def _unavailable_error(message: str) -> HTTPException:
    return HTTPException(
        status_code=503,
        detail={"code": "close_attribution_unavailable", "message": message},
    )


async def _build_payload(
    index: str,
    date_str: str,
    window: str,
    now: datetime,
    is_today: bool,
) -> dict[str, Any]:
    symbols, weights, weights_source_label = _select_index_constituents(index)
    spec = WINDOWS[window]
    weights_available = bool(weights)
    base = _base_payload(
        index, date_str, window, now, symbols, weights, weights_source_label
    )

    try:
        index_minutes = await asyncio.to_thread(
            _fetch_minute_map, INDEX_KEYS[index], date_str, is_today
        )
    except Exception as exc:
        logger.warning(
            "close-attribution: index candle fetch failed index=%s date=%s window=%s: %s",
            index,
            date_str,
            window,
            exc,
        )
        raise _unavailable_error(
            f"Index candles unavailable for {index} on {date_str}. Retry in a moment."
        )

    # The picker falls back to the latest minute <= target, so before the
    # final close it would reuse the newest intraday minute as a provisional
    # close; attribution only exists once 15:39 IST has passed.
    if is_today and _before_close(now):
        base["status"] = "pending"
        base["message"] = PENDING_MESSAGE
        return base

    if not index_minutes:
        if is_today and _before_close(now):
            base["status"] = "pending"
            base["message"] = PENDING_MESSAGE
            return base
        base["status"] = "empty"
        base["message"] = f"No session data for {date_str}."
        return base

    index_ref = _pick_price(index_minutes, spec["from_time"])
    index_close = _pick_price(index_minutes, spec["to_time"])
    if (
        index_ref is None
        or index_close is None
        or index_ref <= 0
        or index_close <= 0
    ):
        if is_today and _before_close(now):
            base["status"] = "pending"
            base["message"] = PENDING_MESSAGE
            return base
        logger.warning(
            "close-attribution: index reference/close missing index=%s date=%s window=%s ref=%s close=%s",
            index,
            date_str,
            window,
            index_ref,
            index_close,
        )
        raise _unavailable_error(
            f"Index reference or close price unavailable for {index} on {date_str}. "
            "Retry in a moment."
        )

    try:
        key_by_symbol = _resolve_instrument_keys(symbols)
    except Exception as exc:
        logger.warning(
            "close-attribution: instrument key resolution failed index=%s date=%s: %s",
            index,
            date_str,
            exc,
        )
        key_by_symbol = {}
    if not key_by_symbol:
        logger.warning(
            "close-attribution: no instrument keys resolved index=%s date=%s symbols=%s",
            index,
            date_str,
            symbols[:5],
        )

    minutes_by_symbol = await asyncio.to_thread(
        _fetch_constituent_minutes, symbols, key_by_symbol, date_str, is_today
    )
    rows, coverage = _build_rows(
        symbols,
        weights,
        weights_available,
        minutes_by_symbol,
        index_ref,
        spec["from_time"],
        spec["to_time"],
    )
    if not _coverage_ok(coverage["with_data"], coverage["requested"]):
        logger.warning(
            "close-attribution: insufficient constituent coverage index=%s date=%s window=%s with_data=%s requested=%s missing=%s",
            index,
            date_str,
            window,
            coverage["with_data"],
            coverage["requested"],
            coverage["missing"][:10],
        )
        raise _unavailable_error(
            f"Insufficient constituent coverage for {index} on {date_str} "
            f"({coverage['with_data']}/{coverage['requested']} symbols). "
            "Retry in a moment."
        )

    index_points, index_change_pct = _compute_points(index_ref, index_close)
    payload = dict(base)
    payload["status"] = "available"
    payload["message"] = None
    payload["index_ref"] = index_ref
    payload["index_close"] = index_close
    payload["index_points"] = index_points
    payload["index_change_pct"] = index_change_pct
    payload["coverage"] = coverage
    if weights_available:
        payload["attributed_points"], payload["residual_points"] = _compute_attribution(
            index_points, rows
        )
        payload["weight_coverage_pct"] = _weight_coverage_pct(
            symbols, weights, [row["symbol"] for row in rows]
        )
    payload["rows"] = rows
    return payload


def _cache_get(key: tuple[str, str, str]) -> Optional[dict[str, Any]]:
    entry = _cache.get(key)
    if entry is None:
        return None
    if time.time() - entry["ts"] >= entry["ttl"]:
        return None
    return entry["data"]


def _cache_put(
    key: tuple[str, str, str], data: dict[str, Any], ttl: float
) -> None:
    _cache[key] = {"ts": time.time(), "ttl": ttl, "data": data}


def _clear_cache() -> None:
    _cache.clear()


@router.get(
    "/close-attribution",
    response_model=CloseAttributionResponse,
    summary="Close attribution for NIFTY or SENSEX",
)
async def get_close_attribution(
    index: str = Query(..., description="Index: NIFTY or SENSEX"),
    date: Optional[str] = Query(
        None, description="Session date YYYY-MM-DD (default: today IST)"
    ),
    window: str = Query(
        "cas", description="Window: cas (15:29-15:39) or 15m (15:15-15:39)"
    ),
):
    idx = index.strip().upper()
    if idx not in INDEX_KEYS:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid index: {index}. Use NIFTY or SENSEX.",
        )

    now = _now_ist()
    today = now.date()
    if date is None:
        date_str = today.isoformat()
    else:
        if not _DATE_RE.fullmatch(date):
            raise HTTPException(
                status_code=400,
                detail=f"Invalid date: {date}. Use YYYY-MM-DD.",
            )
        try:
            parsed = date_cls.fromisoformat(date)
        except ValueError:
            raise HTTPException(
                status_code=400,
                detail=f"Invalid date: {date}. Use YYYY-MM-DD.",
            )
        if parsed > today:
            raise HTTPException(
                status_code=400,
                detail=f"Invalid date: {date} is in the future.",
            )
        date_str = parsed.isoformat()

    window_norm = window.strip().lower()
    if window_norm not in WINDOWS:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid window: {window}. Use cas or 15m.",
        )

    is_today = date_str == today.isoformat()
    cache_key = (idx, date_str, window_norm)
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    try:
        payload = await _build_payload(idx, date_str, window_norm, now, is_today)
    except HTTPException:
        raise
    except Exception as exc:
        logger.warning(
            "close-attribution: upstream failure index=%s date=%s window=%s: %s",
            idx,
            date_str,
            window,
            exc,
        )
        raise _unavailable_error(
            f"Close attribution unavailable for {idx} on {date_str}. Retry in a moment."
        )

    _cache_put(
        cache_key,
        payload,
        CACHE_TTL_TODAY_SEC if is_today else CACHE_TTL_PAST_SEC,
    )
    return payload


__all__ = [
    "router",
    "CloseAttributionCoverage",
    "CloseAttributionResponse",
    "CloseAttributionRow",
    "_candle_path",
    "_clear_cache",
    "_compute_attribution",
    "_compute_change_pct",
    "_compute_contribution_points",
    "_compute_points",
    "_fetch_minute_map",
    "_now_ist",
    "_parse_candles",
    "_pick_price",
    "_safe_float",
    "_weight_coverage_pct",
]
