"""Pure 52-week math helpers (extracted from api/screener_api/screener_models.py).

Threshold readers and STALE_52W_BREAKOUT_PCT live in .config. Numeric coercion
comes from the stdlib-only ``common.numbers``; this module has no api/db imports
so it stays cheap for every screener caller.
"""

import math
import re
from datetime import date
from typing import Optional

from common.numbers import to_float as _to_float

from .config import (
    STALE_52W_BREAKOUT_PCT,
    retest_window_days,
    touch_eps_pct,
    touched_52w_gap_threshold_pct,
)

#: Trading bars in the trailing 52-week window for published range snapshots.
WEEK52_WINDOW_BARS = 252

__all__ = [
    "WEEK52_WINDOW_BARS",
    "build_trailing_52w_range",
    "calendar_days_between",
    "is_likely_etf",
    "classify_approach",
    "approach_rank",
    "has_live_data",
    "gap_pct_to_52w_high",
    "signed_gap_pct_to_52w_high",
    "ratio_gap_pct_from_52w_high",
    "pct_from_52w_low",
    "position_pct_in_52w_range",
    "gap_pct_to_52w_high_unrounded",
    "gap_pct_from_price_to_52w_high",
    "rounded_gap_pct_to_52w_high",
    "is_within_52w_touch_gap",
    "is_plausible_52w_gap",
]

# Liquid/overnight fund names that don't match the generic ETF/BEES/LIQUID rules.
_ETF_EXACT_SYMBOLS = frozenset({
    'AONELIQUID',
    'GROWWLIQID',
    'LIQUIDSHRI',
    'LIQUIDCASE',
    'ELIQUID',
    'LIQUIDBETA',
    'LIQUIDSBI',
    'HDFCLIQUID',
    'SBILIQETF',
})


def build_trailing_52w_range(
    highs: list[float],
    lows: list[float],
    closes: list[float],
    *,
    window_bars: int = WEEK52_WINDOW_BARS,
) -> Optional[dict]:
    """Published 52W snapshot over the trailing window, latest bar included.

    ``high``/``low`` are the max intraday high / min intraday low over the last
    ``window_bars`` bars (the latest completed bar included); ``close`` is that
    latest bar's close. Including the latest bar is what keeps the snapshot
    invariant ``low <= close <= high`` true by construction — excluding it
    while still taking its close lets a new-high close exceed the range high.
    Signal/backtest look-aheads keep their own exclude-current helpers; this
    builder is only for the EOD/published range (columns + LevelBook levels).
    """
    if not highs or not lows or not closes or window_bars < 1:
        return None
    high = float(max(float(value) for value in highs[-window_bars:]))
    low = float(min(float(value) for value in lows[-window_bars:]))
    close = float(closes[-1])
    if not all(math.isfinite(value) for value in (high, low, close)):
        return None
    return {"high": high, "low": low, "close": close}


def calendar_days_between(start_as_of: Optional[str], end_as_of: Optional[str]) -> Optional[int]:
    """Whole calendar days from ``start_as_of`` to ``end_as_of``, or None.

    This is the one unit for every 52W ``days_ago`` field: calendar days between
    a touch date and the snapshot as-of date. Trading bars are never substituted
    because the same number is shown beside the touch date and filtered by the
    date-window buckets. Unusable dates return None; a future touch clamps to 0.
    """
    if not start_as_of or not end_as_of:
        return None
    try:
        start = date.fromisoformat(str(start_as_of)[:10])
        end = date.fromisoformat(str(end_as_of)[:10])
    except ValueError:
        return None
    return max(0, (end - start).days)


def is_likely_etf(symbol: Optional[str]) -> bool:
    """Heuristic ETF detection for NSE symbols (liquid funds, BEES, *ETF naming)."""
    s = re.sub(r'[^A-Z0-9]', '', str(symbol or '').upper())
    if not s:
        return False
    if s in _ETF_EXACT_SYMBOLS:
        return True
    if 'ETF' in s:
        return True
    if s.endswith('BEES'):
        return True
    if s.startswith('LIQUID'):
        return True
    return False


def classify_approach(touched_now: bool, days_since_touch: Optional[int], window_days: Optional[int] = None) -> str:
    """Bucket a near-high row as 'touched' | 'retest' | 'fresh'.

    days_since_touch None means no touch found in the bar lookback => fresh
    (callers omit the field entirely when no bar check was performed).
    """
    if touched_now:
        return 'touched'
    w = window_days if window_days is not None else retest_window_days()
    if days_since_touch is not None and days_since_touch <= w:
        return 'retest'
    return 'fresh'


#: Sort ranks for the approaching section (lower first). Single source for the
#: `approach_rank` stamped on screener rows: fresh approaches lead, retests
#: trail, and everything else — 'touched', missing, unknown — sits between,
#: matching the else branch of the former frontend-only ordering.
APPROACH_RANKS = {'fresh': 0, 'retest': 2}
APPROACH_RANK_DEFAULT = 1


def approach_rank(approach_type: Optional[str]) -> int:
    """Rank of an approach bucket for approaching-section ordering."""
    return APPROACH_RANKS.get(approach_type, APPROACH_RANK_DEFAULT)


def has_live_data(stock: dict) -> bool:
    """False when TV enrichment missed entirely (RSI/ADX/volume all zero)."""
    if _to_float(stock.get('volume_m'), 0) > 0:
        return True
    if _to_float(stock.get('rsi'), 0) > 0:
        return True
    if _to_float(stock.get('adx'), 0) > 0:
        return True
    return False


def gap_pct_to_52w_high(high: float, price: float) -> Optional[float]:
    """Percent below 52W high (negative = price above high). None if inputs invalid."""
    if high <= 0 or price <= 0:
        return None
    return round(((high - price) / high) * 100, 2)


# Alternate sign / denominator / rounding contracts. Historical call sites
# depended on these exact numbers (scores, sort keys, signal gates), so the
# operand order and the presence or absence of round() are part of the contract.
# All variants are RAW arithmetic: the caller keeps its own None/zero guard.
# Reordering operands or adding a round() changes the last ULP (e.g. (100, 95)
# is -5.0 signed but -5.000000000000004 ratio-form).

def signed_gap_pct_to_52w_high(high: float, price: float) -> float:
    """(price - high) / high * 100 — positive ABOVE the high (inverse of canonical sign)."""
    return (price - high) / high * 100.0


def ratio_gap_pct_from_52w_high(high: float, price: float) -> float:
    """(price / high - 1.0) * 100 — divide-first form used by value scoring.

    Deliberately distinct from ``signed_gap_pct_to_52w_high``: the division
    happens before the subtraction, which changes the float result.
    """
    return (price / high - 1.0) * 100.0


def pct_from_52w_low(low: float, price: float) -> float:
    """(price - low) / low * 100 — percent above the 52W low."""
    return (price - low) / low * 100.0


def position_pct_in_52w_range(low: float, high: float, price: float) -> float:
    """(price - low) / (high - low) * 100 — position inside the 52W range."""
    return (price - low) / (high - low) * 100.0


def gap_pct_to_52w_high_unrounded(high: float, price: float) -> float:
    """((high - price) / high) * 100 — canonical sign, no rounding (signal gates)."""
    return ((high - price) / high) * 100.0


def gap_pct_from_price_to_52w_high(high: float, price: float) -> float:
    """(high - price) / price * 100 — canonical sign, PRICE denominator.

    Drives the days-to-high estimate and the debug distance readout; it is not
    the canonical high-denominator gap and diverges whenever price != high.
    """
    return (high - price) / price * 100.0


def rounded_gap_pct_to_52w_high(high: float, price: float) -> float:
    """round(((high - price) / high) * 100, 2) — canonical arithmetic, no input guard."""
    return round(((high - price) / high) * 100, 2)


def is_within_52w_touch_gap(gap_pct: float, threshold_pct: Optional[float] = None) -> bool:
    th = threshold_pct if threshold_pct is not None else touched_52w_gap_threshold_pct()
    return gap_pct < th


def is_plausible_52w_gap(gap_pct: Optional[float]) -> bool:
    """False for stale-high rows (gap far negative) or invalid input."""
    if gap_pct is None:
        return False
    try:
        gap = float(gap_pct)
    except (TypeError, ValueError):
        return False
    if not math.isfinite(gap):
        return False
    return gap >= -STALE_52W_BREAKOUT_PCT
