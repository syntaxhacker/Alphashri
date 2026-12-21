"""
Heatmap API — P/E Forward heatmap for Indian stocks (NSE/BSE).
"""

import asyncio
import logging
import math
from typing import List, Optional
from datetime import datetime

import config
from api.tv.cache import FrameDescriptor, invalidate, scan_frame_cached

from fastapi import APIRouter, Depends, Query, HTTPException

from api.auth import get_current_user

logger = logging.getLogger(__name__)
router = APIRouter(tags=["heatmap"])

_heatmap_cache = {"data": None, "timestamp": None}
CACHE_TTL_SECONDS = 15 * 60

#: The P/E heatmap is a genuinely different scan (positive P/E filter, valuation
#: columns, no market-cap floor), so it stays a separate descriptor in the
#: shared gateway rather than being folded into the sector/rotation frame.
HEATMAP_COLUMNS = (
    'name', 'close', 'change', 'sector', 'market_cap_basic',
    'price_earnings_ttm', 'price_book_ratio', 'dividend_yield_recent',
    'Perf.Y', 'return_on_equity', 'price_52_week_high', 'price_52_week_low',
    # Same TradingView logo slug the market snapshot emits per row, so
    # heatmap tiles can render the real logo without a placeholder request.
    'logoid',
)
HEATMAP_FRAME = FrameDescriptor(
    market="india",
    columns=HEATMAP_COLUMNS,
    filters=(
        {"left": "sector", "operation": "nequal", "right": ""},
        {"left": "price_earnings_ttm", "operation": "greater", "right": 0},
    ),
    sort="market_cap_basic",
    order="desc",
    limit=1000,
)


from requests.exceptions import RequestException, HTTPError, ConnectionError as RequestsConnectionError, Timeout
import time


def _finite_or_none(value) -> Optional[float]:
    """Return a JSON-safe float, or None for a NaN/inf/absent frame cell.

    TradingView pads a short row with ``float('nan')`` (api/tv/client.py) and
    Starlette's JSON encoder rejects NaN, so every numeric field must pass
    through here before it reaches a response.
    """
    if value is None:
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _rounded_or_none(value) -> Optional[float]:
    number = _finite_or_none(value)
    return round(number, 2) if number is not None else None


def _text_or_empty(value) -> str:
    """Non-string frame cells (e.g. the NaN pad) become an empty string."""
    return value if isinstance(value, str) else ""


def _get_cached_stocks(force: bool = False) -> List[dict]:
    max_retries = 3
    last_error = None

    for attempt in range(max_retries):
        try:
            df = scan_frame_cached(
                HEATMAP_FRAME, ttl_seconds=CACHE_TTL_SECONDS, force=force
            )

            # The library used to prepend a `ticker` column; scan_frame returns
            # only the requested fields, so derive it from TV's exchange-tagged
            # `name` to keep the NSE-only de-dup below unchanged.
            if "ticker" not in df.columns and "name" in df.columns:
                df = df.assign(ticker=df["name"].astype(str))

            if df.empty:
                logger.warning("TradingView screener returned empty result")
                return _get_fallback_data()

            if "logoid" not in df.columns:
                # Stale frame shape (pre-logoid cache entry): serve rows with
                # logoid=null rather than failing the whole heatmap.
                logger.warning("heatmap frame has no logoid column; rows carry logoid=null")

            # Deduplicate - keep NSE only, drop BSE duplicates
            df = df[~df['ticker'].str.contains('BSE:')].drop_duplicates(subset=['name'])

            stocks = []
            for _, row in df.iterrows():
                _logoid = row.get("logoid")
                stocks.append({
                    "symbol": _text_or_empty(row.get("ticker")).replace("NSE:", ""),
                    "logoid": _logoid.strip() if isinstance(_logoid, str) and _logoid.strip() else None,
                    "name": _text_or_empty(row.get("name")),
                    "sector": _text_or_empty(row.get("sector")),
                    "market_cap": _finite_or_none(row.get("market_cap_basic")),
                    "pe_ratio": _rounded_or_none(row.get("price_earnings_ttm")),
                    "pb_ratio": _rounded_or_none(row.get("price_book_ratio")),
                    "dividend_yield": _rounded_or_none(row.get("dividend_yield_recent")),
                    "perf_1y": _rounded_or_none(row.get("Perf.Y")),
                    "roe": _rounded_or_none(row.get("return_on_equity")),
                    "high_52w": _finite_or_none(row.get("price_52_week_high")),
                    "low_52w": _finite_or_none(row.get("price_52_week_low")),
                    "price": _finite_or_none(row.get("close")),
                    "change_pct": _finite_or_none(row.get("change")),
                })

            # Store successful response for fallback
            global _heatmap_cache
            _heatmap_cache["fallback"] = stocks

            logger.info(f"Fetched {len(stocks)} stocks with valid P/E data from TradingView")
            return stocks

        except HTTPError as e:
            logger.error(f"TradingView API HTTP error (attempt {attempt + 1}/{max_retries}): {e}")
            last_error = f"TradingView API error: {e.response.status_code if e.response else 'unknown'}"
        except RequestsConnectionError as e:
            logger.warning(f"Connection error (attempt {attempt + 1}/{max_retries}): {e}")
            last_error = "TradingView server unreachable"
        except Timeout as e:
            logger.warning(f"Timeout (attempt {attempt + 1}/{max_retries}): {e}")
            last_error = "TradingView API timeout"
        except RequestException as e:
            logger.error(f"Request error (attempt {attempt + 1}/{max_retries}): {e}")
            last_error = f"Request failed: {str(e)}"
        except ValueError as e:
            logger.error(f"Data parsing error (attempt {attempt + 1}/{max_retries}): {e}")
            last_error = f"Data parsing error: {str(e)}"
        except Exception as e:
            logger.exception(f"Unexpected error (attempt {attempt + 1}/{max_retries}): {e}")
            last_error = f"Internal error: {str(e)}"

        if attempt < max_retries - 1:
            time.sleep(1 * (attempt + 1))  # Exponential backoff

    # All retries failed - try fallback data
    fallback = _get_fallback_data()
    if fallback:
        logger.warning(f"Using fallback data ({len(fallback)} stocks) after {max_retries} failed attempts")
        return fallback

    raise HTTPException(status_code=503, detail=f"Failed to fetch stock data: {last_error}")


def _get_fallback_data() -> List[dict]:
    global _heatmap_cache
    return _heatmap_cache.get("fallback", [])


def _get_cached_data(force: bool = False) -> List[dict]:
    now = datetime.now(config.IST)
    if (
        not force
        and _heatmap_cache["data"] is not None
        and _heatmap_cache["timestamp"] is not None
        and (now - _heatmap_cache["timestamp"]).total_seconds() < CACHE_TTL_SECONDS
    ):
        return _heatmap_cache["data"]

    data = _get_cached_stocks(force=force)
    _heatmap_cache["data"] = data
    _heatmap_cache["timestamp"] = now
    return data


@router.get("/api/heatmap/pe")
async def get_pe_heatmap(
    min_pe: Optional[float] = Query(None, description="Minimum P/E ratio filter"),
    max_pe: Optional[float] = Query(None, description="Maximum P/E ratio filter"),
    sector: Optional[str] = Query(None, description="Filter by sector"),
    limit: int = Query(500, ge=1, le=1000, description="Number of stocks to return"),
) -> dict:
    stocks = await asyncio.to_thread(_get_cached_data)

    if min_pe is not None:
        stocks = [s for s in stocks if s["pe_ratio"] is not None and s["pe_ratio"] >= min_pe]
    if max_pe is not None:
        stocks = [s for s in stocks if s["pe_ratio"] is not None and s["pe_ratio"] <= max_pe]
    if sector:
        stocks = [s for s in stocks if s["sector"] and sector.lower() in s["sector"].lower()]

    stocks = stocks[:limit]

    return {
        "stocks": stocks,
        "count": len(stocks),
        "cached": _heatmap_cache["timestamp"] is not None,
    }


@router.get("/api/heatmap/sectors")
async def get_sectors():
    stocks = await asyncio.to_thread(_get_cached_data)

    sector_data = {}
    for s in stocks:
        sect = s.get("sector") or "Unknown"
        if sect not in sector_data:
            sector_data[sect] = {"count": 0, "total_pe": 0.0, "pe_count": 0}

        sector_data[sect]["count"] += 1
        pe = s.get("pe_ratio")
        if pe is not None:
            sector_data[sect]["total_pe"] += pe
            sector_data[sect]["pe_count"] += 1

    sectors = []
    for name, data in sector_data.items():
        avg_pe = (
            round(data["total_pe"] / data["pe_count"], 2)
            if data["pe_count"] > 0
            else 0
        )
        sectors.append({
            "name": name,
            "count": data["count"],
            "avg_pe": avg_pe,
        })

    sectors.sort(key=lambda x: x["count"], reverse=True)

    return {"sectors": sectors}


@router.post("/api/heatmap/refresh")
async def refresh_cache(user=Depends(get_current_user)):
    global _heatmap_cache
    _heatmap_cache = {"data": None, "timestamp": None}
    invalidate(HEATMAP_FRAME)
    data = await asyncio.to_thread(_get_cached_data, force=True)
    return {"status": "refreshed", "count": len(data)}