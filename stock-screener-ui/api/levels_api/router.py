"""HTTP surface for the additive LevelBook read: ``GET /api/levels/{symbol}``.

Additive by contract: this router only exposes the existing LevelBook service
and never touches or replaces the 52W screener columns, the original chart S/R,
or any other consumer endpoint. It follows the read-only market-endpoint
precedent (open, like ``/api/chart-patterns/symbol/{symbol}``).
"""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, HTTPException, Query

from api.utils import _sanitize_for_json
from .service import (
    Week52ReadError,
    build_levels_payload,
    load_week52_bands,
    load_week52_bulk,
    load_week52_range,
)

ROUTER_PREFIX = "/api/levels"

router = APIRouter(prefix=ROUTER_PREFIX, tags=["levels"])

_WEEK52_UNAVAILABLE = "52W range store unavailable"


@router.get(
    "/week52/bands",
    summary="Rolling 52W band-conversion statistics",
    description=(
        "Latest dated artifact from the nightly band-stats job "
        "(``scripts/compute_band_labels.py``) over the pinned lb500 candle "
        "cache: per distance band below the prior-252 high, the share of "
        "stock-days that touched / closed through a new high within 20 "
        "sessions, median days-to-touch and the fall-10% rate, over a "
        "trailing 252 outcome-complete sessions. ``asOfOutcomesComplete`` "
        "is ~20 sessions behind ``asOfCache`` by construction. Returns 200 "
        "with ``available: false`` when the artifact is missing, unreadable "
        "or stale; it never computes on the request path and never 500s on "
        "artifact problems. Open read-only like its levels siblings."
    ),
)
def week52_band_stats():
    """Return the rolling 52W band-conversion payload (or an honest unavailable shape)."""
    return _sanitize_for_json(load_week52_bands())


@router.get(
    "/bulk/week52",
    summary="Synced 52-week high/low for every symbol",
    description=(
        "Bulk read of the populated 52W fields on the daily LevelBook rows. "
        "``as_of`` and ``source_hash`` come from those same rows rather than a "
        "cache payload, so the response keeps the snapshot metadata."
    ),
)
def week52_bulk():
    """Return every populated 52W LevelBook row with its snapshot metadata."""
    try:
        return _sanitize_for_json(load_week52_bulk())
    except Week52ReadError as exc:
        raise HTTPException(status_code=503, detail=_WEEK52_UNAVAILABLE) from exc


@router.get(
    "/{symbol}/week52",
    summary="Synced 52-week high/low for a symbol",
    description=(
        "Small read of the synced LevelBook 52W fields for chart reference "
        "lines. Returns 404 when the symbol has no populated 52W row; it never "
        "fetches candles and never runs the LevelBook detectors."
    ),
)
def week52_for_symbol(symbol: str):
    symbol = (symbol or "").strip().upper()
    if not symbol:
        raise HTTPException(status_code=400, detail="symbol required")
    try:
        payload = load_week52_range(symbol)
    except Week52ReadError as exc:
        raise HTTPException(status_code=503, detail=_WEEK52_UNAVAILABLE) from exc
    if payload is None:
        raise HTTPException(status_code=404, detail=f"no synced 52W range for '{symbol}'")
    return _sanitize_for_json({"symbol": symbol, **payload})


@router.get(
    "/{symbol}",
    summary="Fused LevelBook levels for a symbol",
    description=(
        "Additive read of the LevelBook for a symbol: fused S/R zones, "
        "pivots, 52W high/low, previous-session levels, VWAP and trendlines "
        "plus the current spot and the latest stored pattern hits for 15m, "
        "1h, 4h, 1D, 1W and 1M. By default the daily precomputed book is "
        "served; ``source=live`` forces a candle fetch and detector run, and "
        "``source=snapshot`` returns 404 when no stored book exists. The "
        "endpoint never mutates or replaces the 52W screener columns, the "
        "original chart S/R, or any other consumer output."
    ),
)
def levels_for_symbol(
    symbol: str,
    timeframe: str = Query(
        default="1D",
        description="Registered timeframe id, e.g. 1D (default), 1h, 15m.",
    ),
    lookback_bars: Optional[int] = Query(
        default=None,
        ge=1,
        description="Limit the candle window passed to the detectors.",
    ),
    source: str = Query(
        default="auto",
        pattern="^(auto|snapshot|live)$",
        description="auto uses the daily precomputed book and falls back live; live forces a fetch.",
    ),
    include_patterns: bool = Query(
        default=True,
        description="Include the six-timeframe pattern matrix; chart overlays can disable it.",
    ),
):
    """Return the additive LevelBook snapshot for ``symbol``."""
    symbol = (symbol or "").strip().upper()
    if not symbol:
        raise HTTPException(status_code=400, detail="symbol required")
    if lookback_bars is not None and lookback_bars < 1:
        raise HTTPException(status_code=400, detail="lookback_bars must be >= 1")

    try:
        payload = build_levels_payload(
            symbol=symbol,
            timeframe=timeframe,
            lookback_bars=lookback_bars,
            source=source,
            include_patterns=include_patterns,
        )
    except Week52ReadError as exc:
        raise HTTPException(status_code=503, detail=_WEEK52_UNAVAILABLE) from exc
    if payload is None:
        detail = (
            f"no stored LevelBook for '{symbol}' at timeframe '{timeframe}'"
            if source == "snapshot"
            else f"no candle data for '{symbol}' at timeframe '{timeframe}'"
        )
        raise HTTPException(status_code=404, detail=detail)
    return _sanitize_for_json(payload)


__all__ = ["ROUTER_PREFIX", "router"]