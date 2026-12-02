"""LevelBook build + JSON projection for the additive /api/levels endpoint.

Read-only and additive by contract: this module only wraps the existing
``market_levels.build_level_book`` service. It never re-implements S/R or
trendline math, never rewrites the 52W screener columns or the original chart
S/R (``chart_patterns.levels``), and only reads ``stock_52w_range`` as the
source for the optional ``week52`` lane.

Candles come through ``chart_patterns.candles.fetch_for_timeframe`` so the
endpoint shares the same cache/session semantics as the chart instead of
recomputing anything.
"""

from __future__ import annotations

import json
from typing import Any, Optional

from chart_patterns._ist_date import ist_calendar_date
from market_levels import Level, LevelBook, build_level_book, stable_level_key

OHLC_COLUMNS = ("open", "high", "low", "close")
_INTRADAY_TIMEFRAMES = {"1m", "3m", "5m", "10m", "15m", "30m", "1h", "2h", "3h", "4h"}


def _ist_date(value: Any) -> Optional[str]:
    """Format a timestamp's IST calendar date (the URL never leaks UTC dates)."""
    return ist_calendar_date(value)


def serialize_level(level: Level) -> dict[str, Any]:
    """Project one frozen ``Level`` onto a flat, JSON-safe dict.

    Every geometry field is emitted (``None`` when not applicable) so the
    consumer can render horizontal / zone / segment levels uniformly.
    ``evidence`` is copied (never mutated) to keep provenance immutable.
    """
    return {
        "id": level.id,
        "level_key": stable_level_key(level),
        "symbol": level.symbol,
        "timeframe": level.timeframe,
        "as_of": level.as_of,
        "kind": level.kind,
        "source": level.source,
        "geometry": level.geometry,
        "side": level.side,
        "strength": level.strength,
        "touches": level.touches,
        "touch": {
            "count": level.touches,
            "first_as_of": level.evidence.get("first_touch_as_of")
            or level.evidence.get("start_date"),
            "last_as_of": level.evidence.get("last_touch_as_of")
            or level.evidence.get("end_date"),
            "bars_since": level.evidence.get("bars_since_touch"),
            "last_price": level.evidence.get("last_touch_price"),
        },
        "price": level.price,
        "bottom": level.bottom,
        "top": level.top,
        "start_price": level.start_price,
        "end_price": level.end_price,
        "start_as_of": level.start_as_of,
        "end_as_of": level.end_as_of,
        "evidence": dict(level.evidence),
        "detector_version": level.detector_version,
        "schema_version": level.schema_version,
    }


def project_book(book: LevelBook, *, candle_count: int) -> dict[str, Any]:
    """Project a fused ``LevelBook`` onto the public response shape."""
    sources: list[str] = []
    for level in book.levels:
        if level.source not in sources:
            sources.append(level.source)
    return {
        "schema_version": book.schema_version,
        "symbol": book.symbol,
        "timeframe": book.timeframe,
        "as_of": book.as_of,
        "spot": book.spot,
        "candle_count": candle_count,
        "sources": sources,
        "levels": [serialize_level(level) for level in book.levels],
    }


def _as_float(value: Any) -> Optional[float]:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number > 0 else None


def _last_hlc(frame: Any) -> Optional[dict[str, Any]]:
    try:
        row = frame.iloc[-1]
    except Exception:
        return None
    high = _as_float(row.get("high"))
    low = _as_float(row.get("low"))
    close = _as_float(row.get("close"))
    if high is None or low is None or close is None:
        return None
    return {"high": high, "low": low, "close": close}


def _load_week52(symbol: str) -> Optional[dict[str, Any]]:
    """Read the existing 52W snapshot; no recomputation and no network."""
    try:
        from db.database import SessionLocal
        from db.models.stock_52w_touch import Stock52WeekRange

        db = SessionLocal()
        try:
            row = (
                db.query(Stock52WeekRange)
                .filter(Stock52WeekRange.symbol == symbol.upper())
                .first()
            )
            if row is None:
                return None
            return {
                "high": row.high_52w,
                "low": row.low_52w,
                "close": row.close,
                "days_ago": row.days_ago,
            }
        finally:
            db.close()
    except Exception:
        return None


def _vwap_config(timeframe: str) -> Optional[dict[str, Any]]:
    if timeframe in _INTRADAY_TIMEFRAMES:
        return {"basis": "session"}
    if timeframe == "1D":
        return {"basis": "daily", "window": 20}
    return None


def load_snapshot(symbol: str, timeframe: str) -> Optional[dict[str, Any]]:
    """Read the precomputed daily book; no candles and no detector work.

    The stored payload is already projected (``level_key`` + ``touch`` are in
    every level), so this is a single row read plus two JSON decodes.
    """
    try:
        from db.database import SessionLocal
        from db.models.level_book import StockLevelBook

        session = SessionLocal()
        try:
            row = (
                session.query(StockLevelBook)
                .filter(
                    StockLevelBook.symbol == symbol.upper(),
                    StockLevelBook.timeframe == timeframe,
                )
                .first()
            )
            if row is None:
                return None
            payload = {
                "schema_version": row.schema_version,
                "symbol": row.symbol,
                "timeframe": row.timeframe,
                "as_of": row.as_of,
                "spot": row.spot,
                "candle_count": row.candle_count,
                "sources": json.loads(row.sources_json or "[]"),
                "levels": json.loads(row.levels_json or "[]"),
            }
            payload["snapshot"] = {
                "as_of": row.as_of,
                "computed_at": row.computed_at.isoformat() if row.computed_at else None,
                "source": "precomputed",
                "source_hash": row.source_hash,
            }
            return payload
        finally:
            session.close()
    except Exception:
        return None


def build_levels_payload(
    symbol: str,
    timeframe: str = "1D",
    *,
    lookback_bars: Optional[int] = None,
    api_client=None,
    source: str = "auto",
) -> Optional[dict[str, Any]]:
    """Build and project a LevelBook for ``symbol``, or ``None`` on no data.

    ``lookback_bars`` limits the candle window passed to the detectors (the
    S/R and trendline lanes default to their own 400-bar lookback when unset).
    Returns a JSON-safe dict; ``None`` means candles could not be fetched or
    the frame lacked OHLC columns.
    """
    if source != "live":
        snapshot = load_snapshot(symbol, timeframe)
        if snapshot is not None:
            return snapshot
        if source == "snapshot":
            return None

    from chart_patterns.candles import fetch_for_timeframe

    df = fetch_for_timeframe(
        symbol=symbol,
        tf_id=timeframe,
        lookback_bars=lookback_bars,
        api_client=api_client,
        include_partial_today=False,
    )
    if df is None or df.empty:
        return None
    frame = df.tail(lookback_bars) if lookback_bars else df
    if not set(OHLC_COLUMNS).issubset(set(frame.columns)):
        return None

    spot = float(frame["close"].iloc[-1])
    as_of = _ist_date(frame.index[-1]) or str(frame.index[-1])[:10]

    ctx: dict[str, Any] = {}
    pivot_hlc = None
    if timeframe == "1D":
        hlc = _last_hlc(frame)
        if hlc is not None:
            pivot_hlc = hlc
            ctx["session_hlc"] = {**hlc, "as_of": as_of}
    vwap_config = _vwap_config(timeframe)
    if vwap_config is not None:
        ctx["vwap_config"] = vwap_config
    week52 = _load_week52(symbol)
    if week52 is not None:
        ctx["week52"] = week52

    book = build_level_book(
        symbol=symbol,
        timeframe=timeframe,
        as_of=as_of,
        candles=frame,
        pivot_hlc=pivot_hlc,
        spot=spot,
        ctx=ctx or None,
    )
    return project_book(book, candle_count=len(frame))