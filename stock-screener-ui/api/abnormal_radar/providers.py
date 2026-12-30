"""Read-only default Tier 2 evidence providers for the abnormal radar.

Every provider stamps source/as_of/delayed provenance and fails soft to
``None`` on upstream or storage errors so the service emits an honest
``unavailable_reason`` instead of fabricated values.
"""

from __future__ import annotations

import asyncio
import gzip
import io
import json
import logging
import math
import threading
import time
from datetime import date, datetime, timedelta
from typing import Any, Callable, Optional
from urllib.parse import quote

import config
import requests
from trading import utils as trading_utils

from .quotes import SOURCE, fetch_quote_snapshots

logger = logging.getLogger(__name__)

INSTRUMENTS_URL = "https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz"
CANDLES_URL_TEMPLATE = "https://api.upstox.com/v3/historical-candle/intraday/{key}/minutes/1"
USER_AGENT = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)
REQUEST_TIMEOUT_SEC = 10
MASTER_TTL_SEC = 6 * 3600
CHAIN_TTL_SEC = 5.0
NEWS_WINDOW_HOURS = 48
NEWS_LIMIT = 10
LINKED_LIMIT = 20
BENCHMARK_KEY = "NSE_INDEX|Nifty 50"

_MASTER_LOCK = threading.Lock()
_MASTER_CACHE: Optional[tuple[float, list[dict]]] = None
_CHAIN_LOCK = threading.Lock()
_CHAIN_CACHE: dict[tuple[str, str], tuple[float, dict]] = {}

__all__ = [
    "candles_fn",
    "chain_fn",
    "positioning_fn",
    "futures_fn",
    "news_fn",
    "linked_fn",
    "levels_fn",
    "benchmark_fn",
    "DEFAULT_PROVIDERS",
    "clear_provider_caches",
]


def _num(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    try:
        out = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return out if math.isfinite(out) else None


def _provenance(
    source: str, *, as_of: Optional[str] = None, delayed: Optional[bool] = None
) -> dict:
    return {
        "source": source,
        "as_of": as_of or datetime.now(config.IST).isoformat(),
        "delayed": (not trading_utils.is_market_open()) if delayed is None else bool(delayed),
    }


def _soft(name: str) -> Callable:
    def decorate(fn: Callable) -> Callable:
        def inner(*args: Any, **kwargs: Any) -> Any:
            try:
                return fn(*args, **kwargs)
            except Exception as exc:
                logger.warning("abnormal radar %s provider failed: %s", name, exc)
                return None

        inner.__name__ = fn.__name__
        inner.__doc__ = fn.__doc__
        return inner

    return decorate


def clear_provider_caches() -> None:
    """Drop in-process instrument master and chain caches."""
    global _MASTER_CACHE
    with _MASTER_LOCK:
        _MASTER_CACHE = None
    with _CHAIN_LOCK:
        _CHAIN_CACHE.clear()


def _token() -> str:
    from api.upstox_token import get_upstox_token

    return get_upstox_token()


def _equity_key(symbol: str) -> Optional[str]:
    try:
        from db.database import SessionLocal
        from db.models.broker import Instrument

        with SessionLocal() as db:
            row = (
                db.query(Instrument.instrument_key)
                .filter(Instrument.segment == "NSE_EQ", Instrument.trading_symbol == str(symbol).upper())
                .first()
            )
        key = str(row[0]) if row else None
        return key if key and key.startswith("NSE_EQ|") else None
    except Exception:
        return None


def _instrument_master() -> list[dict]:
    global _MASTER_CACHE
    with _MASTER_LOCK:
        if _MASTER_CACHE is not None and time.monotonic() - _MASTER_CACHE[0] < MASTER_TTL_SEC:
            return _MASTER_CACHE[1]
    response = requests.get(
        INSTRUMENTS_URL,
        headers={"User-Agent": USER_AGENT},
        timeout=REQUEST_TIMEOUT_SEC,
    )
    if response.status_code != 200:
        raise RuntimeError(f"instrument master HTTP {response.status_code}")
    raw = gzip.decompress(response.content) if response.content[:2] == b"\x1f\x8b" else response.content
    rows = json.loads(io.BytesIO(raw).read())
    if not isinstance(rows, list):
        raise ValueError("instrument master payload is not a list")
    with _MASTER_LOCK:
        _MASTER_CACHE = (time.monotonic(), rows)
    return rows


def _master_rows_for(symbol: str, segment: str) -> list[dict]:
    sym = str(symbol or "").strip().upper()
    return [
        row for row in _instrument_master()
        if isinstance(row, dict)
        and row.get("segment") == segment
        and (str(row.get("underlying_symbol") or "").upper() == sym
             or str(row.get("trading_symbol") or "").upper().startswith(sym))
    ]


def _future_expiry_iso(row: dict) -> str:
    raw = row.get("expiry") if isinstance(row, dict) else None
    if raw is None or isinstance(raw, bool):
        return ""
    if isinstance(raw, (int, float)):
        value = float(raw)
        if not math.isfinite(value) or value <= 0:
            return ""
        divisor = 1000.0 if value >= 1e11 else 1.0
        try:
            return datetime.fromtimestamp(value / divisor, tz=config.IST).date().isoformat()
        except (OverflowError, OSError, ValueError):
            return ""
    if isinstance(raw, datetime):
        return raw.astimezone(config.IST).date().isoformat() if raw.tzinfo else raw.date().isoformat()
    text = str(raw).strip()
    if not text:
        return ""
    if text.isdigit():
        return _future_expiry_iso({"expiry": int(text)})
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00")).date().isoformat()
    except ValueError:
        return ""


def _futures_key(symbol: str) -> Optional[str]:
    sym = str(symbol or "").strip().upper()
    today = date.today().isoformat()
    try:
        candidates = [
            row for row in _master_rows_for(sym, "NSE_FO")
            if str(row.get("instrument_type") or "FUT").upper() == "FUT"
            and not _num(row.get("strike_price"))
            and _future_expiry_iso(row) >= today
            and row.get("instrument_key")
        ]
        candidates.sort(key=_future_expiry_iso)
        if candidates:
            return str(candidates[0]["instrument_key"])
    except Exception as exc:
        logger.debug("instrument master futures lookup failed for %s: %s", sym, exc)
    try:
        from db.database import SessionLocal
        from db.models.broker import Instrument

        with SessionLocal() as db:
            row = (
                db.query(Instrument.instrument_key)
                .filter(
                    Instrument.segment == "NSE_FO",
                    Instrument.trading_symbol.like(f"{sym}%"),
                    Instrument.expiry >= date.today(),
                )
                .order_by(Instrument.expiry.asc())
                .first()
            )
        return str(row[0]) if row else None
    except Exception:
        return None


def _nearest_expiry(symbol: str) -> str:
    today = date.today().isoformat()
    try:
        expiries = sorted({
            _future_expiry_iso(row) for row in _master_rows_for(symbol, "NSE_FO")
            if _future_expiry_iso(row) >= today
        })
        if expiries:
            return expiries[0]
    except Exception:
        pass
    today_date = date.today()
    days_ahead = (3 - today_date.weekday()) % 7  # Thursday weekly expiry
    return (today_date + timedelta(days=days_ahead)).isoformat()


def _flatten_leg(contract: Any) -> Optional[dict]:
    if not isinstance(contract, dict):
        return None
    md = contract.get("market_data") or {}
    if not isinstance(md, dict):
        md = {}
    return {
        "ltp": _num(md.get("ltp")),
        "close_price": _num(md.get("close_price")),
        "oi": _num(md.get("oi")),
        "prev_oi": _num(md.get("prev_oi")),
        "volume": _num(md.get("volume")),
        "bid_qty": _num(md.get("bid_qty")),
        "ask_qty": _num(md.get("ask_qty")),
        "bid_price": _num(md.get("bid_price")),
        "ask_price": _num(md.get("ask_price")),
    }


def _fetch_chain(symbol: str, expiry: Optional[str] = None) -> Optional[dict]:
    sym = str(symbol or "").strip().upper()
    exp = str(expiry or "").strip() or _nearest_expiry(sym)
    cache_key = (sym, exp)
    with _CHAIN_LOCK:
        cached = _CHAIN_CACHE.get(cache_key)
    if cached is not None and time.monotonic() - cached[0] < CHAIN_TTL_SEC:
        return cached[1]

    from api.options import fetch_upstox, get_instrument_key

    key = _equity_key(sym) or get_instrument_key(sym)
    payload = asyncio.run(fetch_upstox("/option/chain", {
        "instrument_key": key,
        "expiry_date": exp,
    }))
    contracts = payload.get("data") or []
    if not isinstance(contracts, list) or not contracts:
        return None
    spot = _num(payload.get("underlying_spot_price")) or _num(contracts[0].get("underlying_spot_price"))
    strike_map: dict[Any, dict] = {}
    for item in contracts:
        if not isinstance(item, dict):
            continue
        strike = item.get("strike_price")
        if strike not in strike_map:
            strike_map[strike] = {"strike": strike, "ce": None, "pe": None}
        call = item.get("call_options")
        put = item.get("put_options")
        if isinstance(call, dict):
            strike_map[strike]["ce"] = call
        if isinstance(put, dict):
            strike_map[strike]["pe"] = put
    raw_contracts = sorted(strike_map.values(), key=lambda row: _num(row["strike"]) or 0.0)
    chain_rows = [
        {
            "strike": _num(row["strike"]),
            "ce": _flatten_leg(row["ce"]),
            "pe": _flatten_leg(row["pe"]),
        }
        for row in raw_contracts
        if row["ce"] is not None or row["pe"] is not None
    ]
    if not chain_rows:
        return None
    result = {
        "chain_rows": chain_rows,
        "raw_contracts": raw_contracts,
        "expiry": exp,
        "spot": spot or 0.0,
        "provenance": _provenance("upstox_v3_option_chain"),
    }
    with _CHAIN_LOCK:
        _CHAIN_CACHE[cache_key] = (time.monotonic(), result)
    return result


@_soft("candles")
def candles_fn(symbol: str, instrument_key: Optional[str] = None, **kwargs: Any) -> Optional[dict]:
    """Return sorted 1-minute Upstox V3 candles with provenance."""
    key = str(instrument_key or _equity_key(str(symbol).upper()) or "").strip()
    if not key:
        return None
    response = requests.get(
        CANDLES_URL_TEMPLATE.format(key=quote(key, safe="")),
        headers={"Authorization": f"Bearer {_token()}", "Accept": "application/json"},
        timeout=REQUEST_TIMEOUT_SEC,
    )
    if response.status_code != 200:
        raise RuntimeError(f"V3 candles HTTP {response.status_code}")
    payload = response.json()
    data = payload.get("data") if isinstance(payload, dict) else None
    raw = (data or {}).get("candles") if isinstance(data, dict) else None
    rows: list[list[Any]] = []
    for candle in raw or []:
        if isinstance(candle, (list, tuple)) and len(candle) >= 6:
            row = [candle[i] for i in range(6)]
            row.append(candle[6] if len(candle) > 6 else 0)
            rows.append(row)
    if not rows:
        return None
    rows.sort(key=lambda row: str(row[0]))
    return {"candles_1m": rows, "avg_minute_volume": None, **_provenance("upstox_v3_candles")}


@_soft("chain")
def chain_fn(symbol: str, expiry: Optional[str] = None, **kwargs: Any) -> Optional[dict]:
    """Return detector-shaped option chain rows with provenance."""
    chain = _fetch_chain(symbol, expiry)
    if chain is None:
        return None
    return {
        "chain_rows": chain["chain_rows"],
        "expiry": chain["expiry"],
        "spot": chain["spot"],
        **chain["provenance"],
    }


@_soft("positioning")
def positioning_fn(symbol: str, expiry: Optional[str] = None, **kwargs: Any) -> Optional[dict]:
    """Return aggregate options positioning computed from the same chain rows."""
    from api.options import AVAILABLE_UNDERLYINGS
    from api.positioning import compute_positioning

    chain = _fetch_chain(symbol, expiry)
    if chain is None:
        return None
    sym = str(symbol or "").strip().upper()
    lot_size = next(
        (int(entry["lot_size"]) for entry in AVAILABLE_UNDERLYINGS
         if str(entry.get("symbol") or "").upper() == sym and entry.get("lot_size")),
        1,
    )
    pos = compute_positioning(chain["raw_contracts"], chain["spot"] or 0.0, lot_size)
    return {
        "verdict": pos.get("verdict"),
        "initiated_cr": pos.get("initiated_cr"),
        "lean_pct": pos.get("lean_pct"),
        "biggest_move": pos.get("biggest_move"),
        "expiry": chain["expiry"],
        "source": "upstox_v3_positioning",
        **_provenance("upstox_v3_positioning", as_of=chain["provenance"]["as_of"],
                      delayed=chain["provenance"]["delayed"]),
    }


@_soft("futures")
def futures_fn(symbol: str, **kwargs: Any) -> Optional[dict]:
    """Return the normalized near-month NSE_FO quote for ``symbol``."""
    key = _futures_key(str(symbol).upper())
    if not key:
        return None
    quotes = fetch_quote_snapshots([key])
    return quotes.get(key)


@_soft("news")
def news_fn(symbol: str, **kwargs: Any) -> Optional[dict]:
    """Return recent news articles mentioning ``symbol`` from the local DB."""
    from db.database import SessionLocal
    from db.models.news import NewsArticle, NewsSymbolMention
    from sqlalchemy import or_

    sym = str(symbol or "").strip().upper()
    cutoff = (datetime.now(config.IST) - timedelta(hours=NEWS_WINDOW_HOURS)).replace(tzinfo=None)
    with SessionLocal() as db:
        rows = (
            db.query(NewsArticle)
            .join(NewsSymbolMention, NewsSymbolMention.article_id == NewsArticle.id)
            .filter(
                or_(NewsSymbolMention.trading_symbol == sym, NewsSymbolMention.symbol_code == sym),
                NewsArticle.published_at >= cutoff,
            )
            .order_by(NewsArticle.published_at.desc())
            .limit(NEWS_LIMIT)
            .all()
        )
        items = [
            {
                "headline": row.headline,
                "published_at": row.published_at.isoformat() if row.published_at else None,
                "source": "news_db",
                "url": row.url,
            }
            for row in rows
        ]
    if not items:
        return None
    return {"items": items, **_provenance("news_db")}


@_soft("linked")
def linked_fn(symbol: str, **kwargs: Any) -> Optional[dict]:
    """Return stored holding-company links for ``symbol`` from the local DB."""
    from db.database import SessionLocal
    from db.models.abnormal_radar import LinkedHoldingEdge

    sym = str(symbol or "").strip().upper()
    prov = _provenance("linked_holding_edges")
    with SessionLocal() as db:
        rows = (
            db.query(LinkedHoldingEdge)
            .filter(LinkedHoldingEdge.source_symbol == sym)
            .limit(LINKED_LIMIT)
            .all()
        )
        items = [
            {
                "symbol": row.linked_symbol,
                "linked_symbol": row.linked_symbol,
                "relation": row.relation,
                "detail": row.detail,
                "source": "linked_holding_edges",
                "as_of": prov["as_of"],
                "delayed": prov["delayed"],
            }
            for row in rows
        ]
    if not items:
        return None
    return {"items": items, **prov}


@_soft("levels")
def levels_fn(symbol: str, **kwargs: Any) -> Optional[dict]:
    """Return the stored 1D level-book summary for ``symbol``."""
    from db.database import SessionLocal
    from db.models.level_book import StockLevelBook

    sym = str(symbol or "").strip().upper()
    with SessionLocal() as db:
        row = (
            db.query(StockLevelBook)
            .filter(StockLevelBook.symbol == sym, StockLevelBook.timeframe == "1D")
            .first()
        )
    if row is None:
        return None
    try:
        levels = json.loads(row.levels_json or "[]")
    except ValueError:
        levels = []
    return {
        "spot": row.spot,
        "high_52w": row.high_52w,
        "low_52w": row.low_52w,
        "levels": levels,
        "source": "stock_level_book",
        **_provenance("stock_level_book", as_of=row.as_of),
    }


@_soft("benchmark")
def benchmark_fn(**kwargs: Any) -> Optional[dict]:
    """Return the Nifty 50 change percentage for market-context isolation."""
    quotes = fetch_quote_snapshots([BENCHMARK_KEY])
    row = quotes.get(BENCHMARK_KEY)
    change = _num(row.get("change_pct")) if isinstance(row, dict) else None
    if row is None or change is None:
        return None
    return {
        "benchmark_change_pct": change,
        "label": "NIFTY 50",
        "source": row.get("source") or SOURCE,
        "as_of": row.get("as_of"),
        "delayed": row.get("delayed"),
    }


DEFAULT_PROVIDERS: dict[str, Callable] = {
    "candles": candles_fn,
    "chain": chain_fn,
    "positioning": positioning_fn,
    "futures": futures_fn,
    "news": news_fn,
    "linked": linked_fn,
    "levels": levels_fn,
    "benchmark": benchmark_fn,
}
