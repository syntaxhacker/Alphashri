"""Pattern detection engine.

``detect_patterns(df, timeframe, symbol)`` runs every registered detector,
drops exact duplicate hits (same pattern id, span and levels, keeping the
higher confidence one) and returns hits sorted by confidence (descending).
"""

from __future__ import annotations

import logging

import pandas as pd

logger = logging.getLogger(__name__)

# Import the detectors package for its side effect: every detector registers
# itself into ``detectors.common.DETECTORS``.
from . import detectors  # noqa: F401
from .detectors.common import (
    DETECTORS,
    PATTERN_MIN_BARS,
    reset_market,
    set_market,
)
from .features import normalize_ohlcv
from .timeframes import get_timeframe


def _hit_key(hit) -> tuple:
    """Identity of one pattern occurrence: id, direction, span and levels.

    Two hits sharing this key are the *same* occurrence reported twice (e.g.
    from overlapping detector windows), so only one should survive. Hits that
    merely overlap in time but differ in pattern id or span are distinct
    patterns and must both survive: a broad reversal can overlap a narrow
    one without being a duplicate of it.
    """

    def num(value):
        try:
            return round(float(value), 6)
        except (TypeError, ValueError):
            return value

    return (
        hit.pattern_id,
        hit.direction,
        hit.start_date,
        hit.end_date,
        num(hit.start_price),
        num(hit.end_price),
        num(hit.breakout_level),
        num(hit.target),
        num(hit.stop),
    )


def _dedupe(hits: list) -> list:
    kept: list = []
    seen: set = set()
    for hit in hits:  # already sorted confidence desc
        key = _hit_key(hit)
        if key in seen:
            continue
        seen.add(key)
        kept.append(hit)
    return kept


def detect_patterns(
    df: pd.DataFrame | None, timeframe: str, symbol: str = "", market: str = "india"
) -> list:
    """Detect all patterns in ``df`` for ``timeframe`` and ``symbol``.

    ``market`` selects the session clock used by the detectors' display dates
    (``fmt_date``): IST for India (the default, unchanged) and ET for the US.
    Returns ``[]`` when ``df`` is ``None``/empty or has fewer than the
    timeframe's ``min_bars``. Raises ``ValueError`` for an unknown timeframe.
    """
    spec = get_timeframe(timeframe)
    data = normalize_ohlcv(df)
    if data is None or len(data) < spec.min_bars:
        return []

    token = set_market(market)
    try:
        return _detect_all(data, spec, timeframe, symbol)
    finally:
        reset_market(token)


def _detect_all(data, spec, timeframe: str, symbol: str) -> list:
    """Run every detector on a normalized frame (market already bound)."""

    ctx = {
        "symbol": symbol,
        "timeframe": timeframe,
        "min_bars": spec.min_bars,
    }
    # One ``ctx`` is shared by every detector in this call, so the frame-level
    # ``get_swings`` cache is computed once per symbol, not once per detector.
    # Detectors that cannot fire on a frame this short are skipped up front;
    # each threshold mirrors the detector's own early exit (see
    # ``PATTERN_MIN_BARS``), so skipping never changes the hit set. Cache-only
    # ``ctx`` entries are pure functions of the frame, so skipping a detector
    # cannot alter what a later detector computes.
    n_bars = len(data)

    hits: list = []
    for pattern_id, detect in DETECTORS:
        if n_bars < PATTERN_MIN_BARS.get(pattern_id, 0):
            continue
        try:
            produced = detect(data, ctx) or []
        except Exception:
            # Isolate the failure, but never swallow it silently: a crashing
            # detector would otherwise vanish from every scan with no signal.
            logger.exception(
                "chart-pattern detector failed (pattern=%s symbol=%s timeframe=%s)",
                pattern_id, symbol, timeframe,
            )
            continue
        for hit in produced:
            if hit is None:
                continue
            hit.symbol = symbol
            hit.timeframe = timeframe
            hits.append(hit)

    hits.sort(key=lambda h: h.confidence, reverse=True)
    return _dedupe(hits)
