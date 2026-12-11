"""JSON projection for a fused LevelBook (no API layer, no I/O).

The daily batch and the HTTP endpoint share this exact projection. Keeping it
in ``market_levels`` means the compute-only batch never imports ``api`` (which
would pull every router and pandas-ta/numba for no reason).
"""

from __future__ import annotations

import math
import re
from typing import Any, Optional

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


def _rounded_distance_pct(value: Any) -> Optional[float]:
    if value is None:
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number):
        return None
    rounded = round(number, 4)
    return 0.0 if rounded == 0 else rounded


# Display labels for the kinds that carry no detector role in evidence. The
# generic humaniser covers the rest (``max_pain`` -> ``Max Pain``).
_KIND_LABELS = {
    "support": "Support",
    "resistance": "Resistance",
    "pivot": "Pivot",
    "vwap": "VWAP",
    "sr": "S/R",
    "wall": "Wall",
    "max_pain": "Max Pain",
    "fuel": "Fuel",
    "trendline": "Trendline",
    "pdc": "PDC",
}

_ROLE_LABELS = {
    "52w_high": "52W High",
    "52w_low": "52W Low",
    "vwap": "VWAP",
    "pp": "PP",
}


def _humanize(text: str) -> str:
    words: list[str] = []
    for word in text.replace("_", " ").split():
        if word.lower() == "52w":
            words.append("52W")
        elif word.isupper():
            words.append(word)
        elif re.fullmatch(r"[rs]\d+", word):
            words.append(word.upper())
        else:
            words.append(word[:1].upper() + word[1:].lower())
    return " ".join(words)


def _level_role(level: Level) -> Optional[str]:
    """Promote evidence ``role`` (else ``pivot_key``) to a top-level field."""
    evidence = level.evidence or {}
    for key in ("role", "pivot_key"):
        value = evidence.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return None


def _level_label(level: Level, role: Optional[str]) -> str:
    if role is not None:
        return _ROLE_LABELS.get(role, _humanize(role))
    return _KIND_LABELS.get(level.kind, _humanize(level.kind))


def _display_rank(level: dict[str, Any]) -> tuple:
    strength = level.get("strength")
    strength_key = (
        -float(strength)
        if isinstance(strength, (int, float))
        and not isinstance(strength, bool)
        and math.isfinite(float(strength))
        else float("inf")
    )
    distance = level.get("distance_pct")
    distance_key = (
        abs(float(distance))
        if isinstance(distance, (int, float))
        and not isinstance(distance, bool)
        and math.isfinite(float(distance))
        else float("inf")
    )
    return (strength_key, distance_key, str(level.get("id") or ""))


def select_display_zones(levels: Any) -> list[dict[str, Any]]:
    """Strongest zone per display kind (backend ``select_display_zones``).

    Only ``geometry="zone"`` levels compete: horizontal levels (week52,
    session, pivots) are drawn straight from ``levels`` upstream, so letting
    one win here would suppress the zone that should actually display. One
    support and one resistance win by strength, then absolute
    ``distance_pct``, then id (the fusion tie-break order); an ``sr`` zone
    stands in only when neither sided kind is present. A missing strength
    ranks last instead of masquerading as the strongest.
    """
    best: dict[str, dict[str, Any]] = {}
    for kind in ("support", "resistance", "sr"):
        candidates = [
            level
            for level in levels or ()
            if isinstance(level, dict)
            and level.get("kind") == kind
            and level.get("geometry") == "zone"
        ]
        if candidates:
            best[kind] = min(candidates, key=_display_rank)
    shown = [best[kind] for kind in ("support", "resistance") if kind in best]
    if not shown and "sr" in best:
        shown.append(best["sr"])
    return shown


def serialize_level(level: Level) -> dict[str, Any]:
    """Project one frozen ``Level`` onto a flat, JSON-safe dict."""
    role = _level_role(level)
    return {
        "id": level.id,
        "level_key": stable_level_key(level),
        "symbol": level.symbol,
        "timeframe": level.timeframe,
        "as_of": level.as_of,
        "kind": level.kind,
        "role": role,
        "label": _level_label(level, role),
        "source": level.source,
        "geometry": level.geometry,
        "side": level.side,
        "strength": level.strength,
        "distance_pct": _rounded_distance_pct(level.distance_pct),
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
    levels = [serialize_level(level) for level in book.levels]
    return {
        "schema_version": book.schema_version,
        "symbol": book.symbol,
        "timeframe": book.timeframe,
        "as_of": book.as_of,
        "spot": _rounded_price(book.spot),
        "candle_count": candle_count,
        "sources": sources,
        "levels": levels,
        "display_zones": select_display_zones(levels),
    }
