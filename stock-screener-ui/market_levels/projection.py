"""JSON projection for a fused LevelBook (no API layer, no I/O).

The daily batch and the HTTP endpoint share this exact projection. Keeping it
in ``market_levels`` means the compute-only batch never imports ``api`` (which
would pull every router and pandas-ta/numba for no reason).
"""

from __future__ import annotations

from typing import Any

from .models import Level, LevelBook, stable_level_key


def _rounded_price(value: Any) -> Any:
    """Trim display prices to paise; keep None/non-finite values untouched."""
    if value is None:
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return value
    if number != number or number in (float("inf"), float("-inf")):
        return value
    return round(number, 2)


_EVIDENCE_PRICE_KEYS = {
    "last_touch_price",
    "last_price",
    "price",
    "bottom",
    "top",
    "start_price",
    "end_price",
    "close",
    "spot",
}


def _rounded_evidence(evidence: dict[str, Any]) -> dict[str, Any]:
    """Round known price fields so one payload never mixes precision."""
    out = dict(evidence)
    for key in _EVIDENCE_PRICE_KEYS:
        if key in out:
            out[key] = _rounded_price(out[key])
    return out


def serialize_level(level: Level) -> dict[str, Any]:
    """Project one frozen ``Level`` onto a flat, JSON-safe dict."""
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
            "last_price": _rounded_price(level.evidence.get("last_touch_price")),
        },
        "price": _rounded_price(level.price),
        "bottom": _rounded_price(level.bottom),
        "top": _rounded_price(level.top),
        "start_price": _rounded_price(level.start_price),
        "end_price": _rounded_price(level.end_price),
        "start_as_of": level.start_as_of,
        "end_as_of": level.end_as_of,
        "evidence": _rounded_evidence(level.evidence),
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
        "spot": _rounded_price(book.spot),
        "candle_count": candle_count,
        "sources": sources,
        "levels": [serialize_level(level) for level in book.levels],
    }
