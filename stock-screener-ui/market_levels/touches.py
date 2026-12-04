"""Shared touch counting for levels that do not carry their own history.

The chart S/R adapter already reads the touch metadata returned by
``compute_sr_zones``. The newer 52W, session and VWAP lanes start with only a
price/zone, so this module gives them one deterministic definition:

* a horizontal level is touched when a bar's high/low range crosses the price
  inside a small tolerance;
* a zone is touched when a bar's range overlaps it.

It is deliberately pandas/numpy-only and never mutates the frame.
"""

from __future__ import annotations

from typing import Any, Optional

import pandas as pd

DEFAULT_LOOKBACK = 250
DEFAULT_TOLERANCE_PCT = 0.002
_IST = "Asia/Kolkata"


def _date_at(index: Any, position: int) -> Optional[str]:
    try:
        stamp = pd.Timestamp(index[position])
        if stamp.tzinfo is None:
            stamp = stamp.tz_localize("UTC")
        return stamp.tz_convert(_IST).date().isoformat()
    except Exception:
        try:
            return str(index[position])[:10]
        except Exception:
            return None


def touch_stats(
    candles: Any,
    *,
    price: Optional[float] = None,
    bottom: Optional[float] = None,
    top: Optional[float] = None,
    lookback: int = DEFAULT_LOOKBACK,
    tolerance_pct: float = DEFAULT_TOLERANCE_PCT,
) -> dict[str, Any]:
    """Return touch count and recency for a price or a zone.

    The returned dict is always JSON-safe:
    ``count``, ``first_as_of``, ``last_as_of``, ``bars_since`` and
    ``last_close``. Missing/unreadable candles yield a zero-touch result.
    """
    empty = {
        "count": 0,
        "first_as_of": None,
        "last_as_of": None,
        "bars_since": None,
        "last_close": None,
    }
    if candles is None or not hasattr(candles, "empty") or candles.empty:
        return empty
    if not {"high", "low"}.issubset(set(candles.columns)):
        return empty
    frame = candles.tail(max(1, int(lookback))) if lookback else candles
    if frame.empty:
        return empty

    high = pd.to_numeric(frame["high"], errors="coerce").to_numpy(dtype=float)
    low = pd.to_numeric(frame["low"], errors="coerce").to_numpy(dtype=float)

    try:
        if price is not None:
            level = float(price)
            if level <= 0:
                return empty
            tolerance = abs(level) * max(0.0, float(tolerance_pct))
            mask = (high >= level - tolerance) & (low <= level + tolerance)
        else:
            if bottom is None or top is None:
                return empty
            low_bound = float(bottom)
            high_bound = float(top)
            if low_bound <= 0 or high_bound <= 0 or high_bound < low_bound:
                return empty
            pad = max(abs(low_bound), abs(high_bound)) * max(0.0, float(tolerance_pct))
            mask = (high >= low_bound - pad) & (low <= high_bound + pad)
    except (TypeError, ValueError):
        return empty

    hits = [i for i, touched in enumerate(mask) if bool(touched)]
    if not hits:
        return empty

    last = hits[-1]
    last_close = None
    try:
        if "close" in frame.columns:
            value = float(pd.to_numeric(frame["close"], errors="coerce").iloc[last])
            if pd.notna(value) and value > 0:
                last_close = value
    except Exception:
        last_close = None

    return {
        "count": len(hits),
        "first_as_of": _date_at(frame.index, hits[0]),
        "last_as_of": _date_at(frame.index, last),
        "bars_since": len(frame) - 1 - last,
        "last_close": last_close,
    }
