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

from sqlalchemy import and_, func
from sqlalchemy.orm import defer

from chart_patterns._ist_date import ist_calendar_date
from market_levels import build_level_book
from market_levels.projection import project_book, serialize_level

OHLC_COLUMNS = ("open", "high", "low", "close")
_INTRADAY_TIMEFRAMES = {"1m", "3m", "5m", "10m", "15m", "30m", "1h", "2h", "3h", "4h"}
PATTERN_TIMEFRAMES = ("15m", "1h", "4h", "1D", "1W", "1M")
_MAX_PATTERN_HITS = 10


def _ist_date(value: Any) -> Optional[str]:
    """Format a timestamp's IST calendar date (the URL never leaks UTC dates)."""
    return ist_calendar_date(value)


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


def _serialize_pattern_hit(hit: Any) -> dict[str, Any]:
    """Compact summary for the matrix; full geometry stays in the pattern API.

    ``PatternHit.to_dict`` parses payload_json and ships pivots/trendline
    points — ~19KB per hit, which is the wrong shape for a six-timeframe
    matrix. The matrix only needs the trade/read fields; the existing
    chart-patterns detail endpoint remains the source for drawing geometry.
    """
    return {
        "id": hit.id,
        "uuid": hit.uuid,
        "pattern_id": hit.pattern_id,
        "pattern_name": hit.pattern_name,
        "family": hit.family,
        "direction": hit.direction,
        "status": hit.status,
        "quality": hit.quality,
        "confidence": hit.confidence,
        "start_date": hit.start_date,
        "end_date": hit.end_date,
        "start_price": hit.start_price,
        "end_price": hit.end_price,
        "breakout_level": hit.breakout_level,
        "target": hit.target,
        "stop": hit.stop,
        "rr": hit.rr,
        "bars_ago": hit.bars_ago,
        "volume_confirmed": bool(hit.volume_confirmed),
        "base_days": hit.base_days,
        "range_pct": hit.range_pct,
        "range_pos": hit.range_pos,
        "created_at": hit.created_at.isoformat() if hit.created_at else None,
    }


def load_pattern_matrix(symbol: str) -> dict[str, dict[str, Any]]:
    """Latest stored pattern hits per timeframe, keyed by the six matrix TFs.

    Pattern compute stays in the existing chart-patterns scan; the LevelBook
    only reads its results. A timeframe with no stored hit is still returned
    with an empty ``hits`` list so the matrix has a stable shape.
    """
    empty = {
        timeframe: {
            "job_id": None,
            "universe": None,
            "scanned_at": None,
            "hits": [],
        }
        for timeframe in PATTERN_TIMEFRAMES
    }
    try:
        from db.database import SessionLocal
        from db.models.chart_patterns import PatternComputeJob, PatternHit

        session = SessionLocal()
        try:
            # Latest completed job **that produced a hit for this symbol**, per
            # timeframe. A no-hit scan must not erase the last known pattern;
            # the returned scanned_at tells the UI how old that evidence is.
            latest = (
                session.query(
                    PatternHit.timeframe.label("timeframe"),
                    func.max(PatternComputeJob.finished_at).label("finished_at"),
                )
                .join(PatternComputeJob, PatternHit.job_id == PatternComputeJob.id)
                .filter(
                    PatternHit.symbol == symbol.upper(),
                    PatternHit.timeframe.in_(PATTERN_TIMEFRAMES),
                    PatternComputeJob.status == "completed",
                )
                .group_by(PatternHit.timeframe)
                .subquery()
            )
            jobs = (
                session.query(PatternComputeJob)
                .join(
                    latest,
                    and_(
                        PatternComputeJob.timeframe == latest.c.timeframe,
                        PatternComputeJob.finished_at == latest.c.finished_at,
                    ),
                )
                .all()
            )
            if not jobs:
                return empty
            job_ids = {job.id for job in jobs}
            for job in jobs:
                bucket = empty.get(job.timeframe)
                if bucket is None:
                    continue
                bucket["job_id"] = job.id
                bucket["universe"] = job.universe
                bucket["scanned_at"] = (
                    job.finished_at.isoformat() if job.finished_at else None
                )

            rows = (
                session.query(PatternHit)
                # The matrix never reads payload_json (the ~19KB geometry
                # blob); loading only the summary columns keeps the query and
                # response small without changing any matrix field.
                .options(defer(PatternHit.payload_json))
                .filter(
                    PatternHit.symbol == symbol.upper(),
                    PatternHit.job_id.in_(job_ids),
                )
                .order_by(PatternHit.confidence.desc())
                .all()
            )
            for hit in rows:
                bucket = empty.get(hit.timeframe)
                if bucket is not None and len(bucket["hits"]) < _MAX_PATTERN_HITS:
                    bucket["hits"].append(_serialize_pattern_hit(hit))
            return empty
        finally:
            session.close()
    except Exception:
        return empty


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
    patterns = load_pattern_matrix(symbol)
    if source != "live":
        snapshot = load_snapshot(symbol, timeframe)
        if snapshot is not None:
            snapshot["patterns"] = patterns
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
    payload = project_book(book, candle_count=len(frame))
    payload["patterns"] = patterns
    return payload