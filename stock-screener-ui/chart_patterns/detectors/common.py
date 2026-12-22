"""Shared detector primitives: :class:`PatternHit`, level math and registry.

Detectors live in sibling modules (``reversal``, ``continuation``, ``curve_cup``)
and register themselves into :data:`DETECTORS` via :func:`register`.
"""

from __future__ import annotations

import contextvars
import math
import weakref
from collections import OrderedDict
from dataclasses import dataclass, field
from typing import Callable

import numpy as np
import pandas as pd

import config

from .. import features as F

PROXIMITY_PCT = 2.0  # % distance to breakout line treated as "forming"
VOLUME_MULT = 1.2  # end swing volume vs mean(prior 20)
ATR_STOP_K = 1.5  # stop is never wider than k * ATR(14)


@dataclass
class PatternHit:
    """One detected pattern occurrence (CONTRACT §2).

    ``symbol``/``timeframe`` are filled by the engine; detectors leave them
    blank. They are trailer fields so the frozen field order above is intact.
    """

    pattern_id: str
    pattern_name: str
    family: str
    direction: str
    status: str
    quality: str
    confidence: float
    start_date: str
    end_date: str
    start_price: float
    end_price: float
    breakout_level: float
    target: float
    stop: float
    rr: float | None
    bars_ago: int
    volume_confirmed: bool
    trendlines: list[list[dict]] = field(default_factory=list)
    notes: str = ""
    symbol: str = ""
    timeframe: str = ""
    pivots: list[dict] = field(default_factory=list)
    # Trailer fields so the frozen ``PatternHit`` field order above is intact.
    # ``range_pct``/``range_pos`` describe a consolidation box; they stay None
    # for every other pattern. A 0.0 default is indistinguishable from a real
    # base sitting at the bottom of its range. ``base_days`` is CALENDAR days
    # (the scanned window cap is a BAR count, so the two differ on 1D data).
    base_days: int | None = None
    range_pct: float | None = None
    range_pos: float | None = None


PATTERN_CATALOG: dict[str, tuple[str, str, str]] = {
    "falling_wedge": ("Falling Wedge", "reversal", "bullish"),
    "rising_wedge": ("Rising Wedge", "reversal", "bearish"),
    "diamond_bottom": ("Diamond Bottom", "reversal", "bullish"),
    "triple_bottom": ("Triple Bottom", "reversal", "bullish"),
    "double_bottom": ("Double Bottom", "reversal", "bullish"),
    "w_pattern": ("W Pattern", "reversal", "bullish"),
    "inverse_w": ("Inverse W", "reversal", "bearish"),
    "head_shoulders": ("Head & Shoulders", "reversal", "bearish"),
    "inverse_head_shoulders": ("Inverse H&S", "reversal", "bullish"),
    "rounding_bottom": ("Rounding Bottom", "reversal", "bullish"),
    "triple_top": ("Triple Top", "reversal", "bearish"),
    "diamond_top": ("Diamond Top", "reversal", "bearish"),
    "v_bottom": ("V Bottom", "reversal", "bullish"),
    "v_top": ("V Top", "reversal", "bearish"),
    "one_two_three_reversal": ("1-2-3 Reversal", "reversal", "neutral"),
    "broadening_formation": ("Broadening Formation", "reversal", "neutral"),
    "island_reversal": ("Island Reversal", "reversal", "neutral"),
    "exhaustion_gap": ("Exhaustion Gap", "reversal", "neutral"),
    "ascending_channel": ("Ascending Channel", "continuation", "bullish"),
    "descending_channel": ("Descending Channel", "continuation", "bearish"),
    "bull_flag": ("Bull Flag", "continuation", "bullish"),
    "bear_flag": ("Bear Flag", "continuation", "bearish"),
    "pennant": ("Pennant", "continuation", "bullish"),
    "rectangle": ("Rectangle", "continuation", "neutral"),
    "ascending_triangle": ("Ascending Triangle", "continuation", "bullish"),
    "descending_triangle": ("Descending Triangle", "continuation", "bearish"),
    "curve_bearish": ("Curve Pattern (Bearish)", "curve_cup", "bearish"),
    "cup_handle": ("Cup & Handle", "curve_cup", "bullish"),
    "inverse_cup_handle": ("Inverse Cup & Handle", "curve_cup", "bearish"),
    "hammer": ("Hammer", "candlestick", "bullish"),
    "shooting_star": ("Shooting Star", "candlestick", "bearish"),
    "bullish_engulfing": ("Bullish Engulfing", "candlestick", "bullish"),
    "bearish_engulfing": ("Bearish Engulfing", "candlestick", "bearish"),
    "morning_star": ("Morning Star", "candlestick", "bullish"),
    "evening_star": ("Evening Star", "candlestick", "bearish"),
    "bullish_harami": ("Bullish Harami", "candlestick", "bullish"),
    "bearish_harami": ("Bearish Harami", "candlestick", "bearish"),
    "piercing_line": ("Piercing Line", "candlestick", "bullish"),
    "dark_cloud_cover": ("Dark Cloud Cover", "candlestick", "bearish"),
    "three_white_soldiers": ("Three White Soldiers", "candlestick", "bullish"),
    "black_crows": ("Three Black Crows", "candlestick", "bearish"),
    "abcd": ("ABCD", "harmonic", "neutral"),
    "gartley": ("Gartley", "harmonic", "neutral"),
    "bat": ("Bat", "harmonic", "neutral"),
    "butterfly": ("Butterfly", "harmonic", "neutral"),
    "crab": ("Crab", "harmonic", "neutral"),
    "consolidation": ("Consolidation", "continuation", "neutral"),
    "symmetric_triangle": ("Symmetric Triangle", "continuation", "neutral"),
    "breakaway_gap": ("Breakaway Gap", "continuation", "neutral"),
}

DETECTORS: list[tuple[str, Callable]] = []


def register(pattern_id: str, fn: Callable) -> None:
    for i, (pid, _) in enumerate(DETECTORS):
        if pid == pattern_id:
            DETECTORS[i] = (pattern_id, fn)
            return
    DETECTORS.append((pattern_id, fn))


# pattern_id -> minimum bars below which the detector provably returns ``[]``.
#
# Each value mirrors the detector's own early exit, so the engine pre-gate
# (skip when ``len(data) < min``) never changes results — it only skips work
# the detector would discard anyway:
#
# * window scanners (wedges 30, channels 30, rectangle 40, triangles 30,
#   diamond/rounding/H&S 40, double bottom 30, curve 40, cup 60): every window
#   comes from ``window_slice(df, lookback, m)`` which is ``None`` below ``m``
#   bars, and every ``None`` path returns ``[]``/is skipped;
# * flags: ``_find_pole_flag`` needs ``pole + flag >= 11`` bars, otherwise
#   every combo is skipped and it returns ``None``;
# * pennant / consolidation: explicit ``n < 20`` early return.
PATTERN_MIN_BARS: dict[str, int] = {
    "falling_wedge": 30,
    "rising_wedge": 30,
    "diamond_bottom": 40,
    "triple_bottom": 40,
    "double_bottom": 30,
    "w_pattern": 40,
    "inverse_w": 40,
    "head_shoulders": 40,
    "inverse_head_shoulders": 40,
    "rounding_bottom": 40,
    "ascending_channel": 30,
    "descending_channel": 30,
    "bull_flag": 11,
    "bear_flag": 11,
    "pennant": 20,
    "rectangle": 40,
    "ascending_triangle": 30,
    "descending_triangle": 30,
    "curve_bearish": 40,
    "cup_handle": 60,
    "consolidation": 20,
    "triple_top": 40,
    "diamond_top": 40,
    "v_bottom": 30,
    "v_top": 30,
    "one_two_three_reversal": 40,
    "broadening_formation": 40,
    "island_reversal": 30,
    "exhaustion_gap": 30,
    "symmetric_triangle": 30,
    "breakaway_gap": 30,
    "inverse_cup_handle": 60,
    "hammer": 20,
    "shooting_star": 20,
    "bullish_engulfing": 20,
    "bearish_engulfing": 20,
    "morning_star": 20,
    "evening_star": 20,
    "bullish_harami": 20,
    "bearish_harami": 20,
    "piercing_line": 20,
    "dark_cloud_cover": 20,
    "three_white_soldiers": 20,
    "black_crows": 20,
    "abcd": 50,
    "gartley": 50,
    "bat": 50,
    "butterfly": 50,
    "crab": 50,
}




_MARKET = contextvars.ContextVar("chart_patterns_market", default="india")


def current_market() -> str:
    """Market the current detection run belongs to (``"india"``/``"usa"``)."""
    return _MARKET.get()


def set_market(market: str):
    """Bind the detection market for this context; returns a reset token.

    ``engine.detect_patterns`` sets it around a run so every ``fmt_date``
    inside the detectors labels bars in the market's own session clock (ET for
    the US, IST for India). Unknown/empty values keep the India default.
    """
    key = "usa" if str(market or "").strip().lower() in ("usa", "us") else "india"
    return _MARKET.set(key)


def reset_market(token) -> None:
    """Restore the previous market binding (never raises)."""
    try:
        _MARKET.reset(token)
    except Exception:
        pass


def fmt_date(ts) -> str:
    """Human-readable session timestamp (kept short for display fields).

    Candle indexes are UTC: a daily bar stamped 18:30Z belongs to the *next*
    IST session, so formatting the raw index labels the pattern a day early.
    In a US detection run (``set_market("usa")``) the same bar is labeled in
    the ET session clock instead.
    """
    try:
        stamp = pd.Timestamp(ts)
        if stamp.tz is None:
            stamp = stamp.tz_localize("UTC")
        if current_market() == "usa":
            from market_data.providers.sessions import ET

            stamp = stamp.tz_convert(ET)
            daily = (
                stamp.hour == 0 and stamp.minute == 0 and stamp.second == 0
            )
        else:
            # Midnight in either zone marks a daily bar: the feed stamps daily
            # bars at 18:30Z (IST midnight), older frames at 00:00Z.
            daily = (
                stamp.hour == 0 and stamp.minute == 0 and stamp.second == 0
            )
            stamp = stamp.tz_convert(config.IST)
            daily = daily or (stamp.hour == 0 and stamp.minute == 0 and stamp.second == 0)
    except (TypeError, ValueError, AttributeError):
        return str(ts)
    if daily:
        return stamp.strftime("%Y-%m-%d")
    return stamp.strftime("%Y-%m-%d %H:%M")


def iso_ts(ts) -> str:
    """Full ISO timestamp matching ``candles.candles_to_series`` exactly.

    Chart overlays are matched to candles by timestamp, so overlay points must
    use the *same* format as the candle series (``idx.isoformat()``), otherwise
    intraday points would collapse onto the first candle of the day.
    """
    try:
        return ts.isoformat()
    except AttributeError:
        return str(ts)


def pivot_line_points(
    df: pd.DataFrame,
    slope: float,
    intercept: float,
    pivots: list[tuple[int, float]],
    start: int | None = None,
    end: int | None = None,
) -> list[dict]:
    """Trendline drawn **through the pivot points** (first → last pivot of the set).

    Uses the pivots' real ``(position, price)`` so the boundary actually touches
    the swing highs/lows at both ends, instead of a regression line that floats
    off them. Falls back to the fitted line when fewer than two pivots exist.
    """
    index = df.index
    ordered = sorted(pivots, key=lambda t: t[0]) if pivots else []
    if len(ordered) >= 2:
        (x0, q0), (x1, q1) = ordered[0], ordered[-1]
        return [
            {"t": iso_ts(index[int(x0)]), "price": round(float(q0), 4)},
            {"t": iso_ts(index[int(x1)]), "price": round(float(q1), 4)},
        ]
    if ordered:
        x0 = int(ordered[0][0])
        return [
            {"t": iso_ts(index[x0]), "price": round(float(ordered[0][1]), 4)},
            {"t": iso_ts(index[int(end if end is not None else len(df) - 1)]), "price": round(float(ordered[0][1]), 4)},
        ]
    xa = int(start if start is not None else 0)
    xb = int(end if end is not None else len(df) - 1)
    return [
        {"t": iso_ts(index[xa]), "price": round(F.line_value(slope, intercept, xa), 4)},
        {"t": iso_ts(index[xb]), "price": round(F.line_value(slope, intercept, xb), 4)},
    ]


def envelope_pair(
    df: pd.DataFrame,
    highs: list[tuple[int, float]],
    lows: list[tuple[int, float]],
    atr_val: float,
    tol_mult: float = 0.25,
):
    tol = tol_mult * atr_val
    return (
        F.envelope_line(df, highs, "upper", tol),
        F.envelope_line(df, lows, "lower", tol),
    )


def envelope_tolerance(atr_val: float) -> float:
    return 0.25 * float(atr_val)


def envelope_value(env: dict, x: float) -> float:
    """Value at ``x`` anchored on the fit's pivot, so it stays on the drawn edge.

    Reconstructing from ``q0``/``x0`` avoids depending on a separately stored
    intercept that could drift away from the boundary the detector actually drew.
    """
    return float(env["q0"]) + float(env["slope"]) * (float(x) - float(env["x0"]))


def envelope_common_span(
    upper: dict, lower: dict, min_span: int = 10
) -> tuple[int, int] | None:
    """Common x-range where both envelope boundaries are drawn.

    A boundary extending past its pair is drawn into empty air, so overlaps
    shorter than ``min_span`` are rejected instead of being clipped silently.
    """
    x0 = max(int(upper["x0"]), int(lower["x0"]))
    x1 = min(int(upper["x1"]), int(lower["x1"]))
    if x1 - x0 < min_span:
        return None
    return x0, x1


def pivots_in(
    pivots, start: int, end: int | None = None
) -> list[tuple[int, float]]:
    """Pivots within ``[start, end]`` in their original input order.

    Callers use the first/last entry as the pattern ends, so reordering the
    filtered tuples would change which pivots anchor the line.
    """
    out = []
    for p, q in pivots:
        if p < start:
            continue
        if end is not None and p > end:
            continue
        out.append((p, q))
    return out


def segment_points(df: pd.DataFrame, x0: int, q0: float, x1: int, q1: float) -> list[dict]:
    index = df.index
    return [
        {"t": iso_ts(index[int(x0)]), "price": round(float(q0), 4)},
        {"t": iso_ts(index[int(x1)]), "price": round(float(q1), 4)},
    ]


def pivot_markers(
    df: pd.DataFrame,
    highs: list[tuple[int, float]],
    lows: list[tuple[int, float]],
    x0: int | None = None,
    x1: int | None = None,
    limit: int = 80,
) -> list[dict]:
    out: list[dict] = []
    index = df.index
    for kind, pivots in (("high", highs), ("low", lows)):
        for p, q in pivots:
            if x0 is not None and p < x0:
                continue
            if x1 is not None and p > x1:
                continue
            out.append({"t": iso_ts(index[int(p)]), "price": round(float(q), 4), "kind": kind})
    out.sort(key=lambda d: d["t"])
    return out[:limit]


def flat_line_points(df: pd.DataFrame, price: float, start: int, end: int) -> list[dict]:
    p = round(float(price), 4)
    index = df.index
    return [
        {"t": iso_ts(index[int(start)]), "price": p},
        {"t": iso_ts(index[int(end)]), "price": p},
    ]


def curve_points(df: pd.DataFrame, start: int, fitted) -> list[dict]:
    index = df.index
    return [
        {"t": iso_ts(index[start + i]), "price": round(float(y), 4)}
        for i, y in enumerate(fitted)
    ]




def get_swings(
    df: pd.DataFrame, ctx: dict | None = None, left: int = 2, right: int = 2
) -> tuple[list[tuple[int, float]], list[tuple[int, float]]]:
    key = (left, right)
    if ctx is not None:
        cache = ctx.setdefault("_swings", {})
        if key in cache:
            return cache[key]
    high = df["high"]
    low = df["low"]
    high_v = high.to_numpy(dtype=float, copy=False)
    low_v = low.to_numpy(dtype=float, copy=False)
    highs = [(i, float(high_v[i])) for i in F.find_swing_highs(high, left, right)]
    lows = [(i, float(low_v[i])) for i in F.find_swing_lows(low, left, right)]
    result = (highs, lows)
    if ctx is not None:
        ctx["_swings"][key] = result
    return result


def window_bounds(df: pd.DataFrame, lookback: int) -> tuple[int, int]:
    n = len(df)
    if n == 0:
        return 0, 0
    start = max(0, n - max(1, int(lookback)))
    return start, n - 1


def window_slice(
    df: pd.DataFrame, lookback: int, min_bars: int
) -> tuple[int, int] | None:
    start, end = window_bounds(df, lookback)
    if end - start + 1 < min_bars:
        return None
    return start, end


def mean_price(df: pd.DataFrame, start: int, end: int) -> float:
    return F.window_mean(df, start, end)


def fit_window_pair(
    df: pd.DataFrame,
    ctx: dict,
    start: int,
    max_pivots: int | None = 5,
) -> tuple[
    list[tuple[int, float]],
    list[tuple[int, float]],
    tuple[float, float, float],
    tuple[float, float, float],
] | None:
    """Fit swing-high and swing-low lines to the trailing pivots in window.

    ``max_pivots`` limits the fit to the most recent N pivots on each side
    (default 5, tuned for wedges/flags). Pass ``None`` to fit *all* pivots in the
    window, which channels / rectangles / triangles need to capture the full
    structure rather than a recent local leg.

    Returns ``(highs, lows, upper_fit, lower_fit)`` or ``None`` when there are
    fewer than two pivots of either kind.
    """
    # Channels, rectangles and triangles scan the same trailing windows; the
    # pivot fit is a pure function of (frame, start, max_pivots), so the shared
    # ``ctx`` can serve all three detectors from one OLS pass.
    cache = ctx.setdefault("_fit_pairs", {})
    cache_key = (int(start), max_pivots)
    if cache_key in cache:
        return cache[cache_key]
    highs, lows = get_swings(df, ctx)
    H = [(p, q) for p, q in highs if p >= start]
    L = [(p, q) for p, q in lows if p >= start]
    if len(H) < 2 or len(L) < 2:
        result = None
    else:
        Hf = F.last_n(H, max_pivots) if max_pivots else H
        Lf = F.last_n(L, max_pivots) if max_pivots else L
        upper = F.fit_pivot_line(Hf)
        lower = F.fit_pivot_line(Lf)
        result = None if upper is None or lower is None else (H, L, upper, lower)
    cache[cache_key] = result
    return result


def _fit_pair(
    df: pd.DataFrame,
    ctx: dict,
    start: int,
    max_pivots: int | None = None,
) -> tuple[
    list[tuple[int, float]],
    list[tuple[int, float]],
    tuple[float, float, float],
    tuple[float, float, float],
] | None:
    """Fit swing-high and swing-low lines to the trailing pivots in a window.

    Single source for the pivot-window fit previously duplicated as
    ``detectors/reversal._fit_pair`` (always ``max_pivots=None``) and
    ``detectors/continuation._fit_pair`` (default 5, but every call site passes
    ``max_pivots=None``). Delegates to :func:`fit_window_pair`.
    """
    return fit_window_pair(df, ctx, start, max_pivots=max_pivots)


def shift_line_to_bound(
    df: pd.DataFrame,
    slope: float,
    intercept: float,
    x0: int,
    x1: int,
    side: str,
    margin: float = 0.0,
) -> tuple[float, float]:
    """Translate a line's intercept so it bounds every candle in ``[x0, x1]``.

    The slope is preserved and the line is moved by the smallest amount needed,
    so an upper line ends at/above every high and a lower line at/below every low.

    ``margin`` is a deliberate per-caller constant, not a tunable: reversal
    patterns pass ``1e-4`` because their overlays are serialised at 4 decimals
    and a reconstructed line must still be a true envelope, while continuation
    patterns pass ``0.0``. Both values are load-bearing — changing either one
    moves emitted prices.
    """
    x0, x1 = int(x0), int(x1)
    if x1 < x0:
        return float(slope), float(intercept)
    xs = np.arange(x0, x1 + 1, dtype=float)
    line = slope * xs + intercept
    if side == "upper":
        boundary = df["high"].to_numpy(dtype=float, copy=False)[x0 : x1 + 1]
        delta = float(np.max(boundary - line))
        intercept += max(delta, 0.0) + margin
    else:
        boundary = df["low"].to_numpy(dtype=float, copy=False)[x0 : x1 + 1]
        delta = float(np.max(line - boundary))
        intercept -= max(delta, 0.0) + margin
    return float(slope), float(intercept)


def calendar_day_gap(df: pd.DataFrame, x0: int, x1: int) -> float:
    """Calendar-day distance between two bar positions (bar count as fallback).

    Cheaper and more meaningful than bar counts when comparing pivots across
    holidays: an earlier date can be fewer bars away than a later one.
    """
    try:
        return abs(float((df.index[int(x0)] - df.index[int(x1)]).days))
    except (AttributeError, TypeError, IndexError, ValueError):
        return float(abs(int(x0) - int(x1)))


def scan_windows(
    df: pd.DataFrame,
    ctx: dict,
    min_bars: int,
    once: Callable,
    lookbacks: tuple[int, ...],
    **once_kwargs,
) -> list:
    """Run ``once`` over each trailing window, keeping the first hit per span.

    Detectors scan several lookbacks so a recent structure is not masked by a
    longer trend. The dedupe key is the hit's ``(start_date, end_date)``, and
    the first window to produce a span wins, so ordering is significant.
    """
    hits: list = []
    seen: set = set()
    for lookback in lookbacks:
        win = window_slice(df, lookback, min_bars)
        if win is None:
            continue
        start, end = win
        hit = once(df, ctx, start, end, **once_kwargs)
        if hit is not None and (hit.start_date, hit.end_date) not in seen:
            seen.add((hit.start_date, hit.end_date))
            hits.append(hit)
    return hits


def compute_levels(
    direction: str,
    breakout_level: float,
    pattern_height: float,
    opposite_extreme: float,
    atr_val: float,
    k: float = ATR_STOP_K,
) -> tuple[float, float, float | None]:
    """Measured-move target, ATR-capped stop and reward:risk.

    * target = breakout +/- pattern height (measured move),
    * stop = opposite pattern extreme, capped so its distance from entry never
      exceeds ``k * ATR``,
    * rr = reward / risk (``None`` when reward or risk is non-positive —
      a fabricated 0.0 would read as a real, tradeable ratio).

    For ``neutral`` the breakout is treated as the upper edge (long geometry).
    """
    entry = float(breakout_level)
    height = max(float(pattern_height), 0.0)
    k = max(float(k), 0.0)
    cap = k * max(float(atr_val), 0.0)

    # A measured move must land on a real, positive price. A pattern taller
    # than its own breakout level would project the bearish target through
    # zero (a spike frame can do this), so cap the height and keep a small
    # positive floor under the target -- the same documented floor idea as
    # ``curve_cup``. The reward uses the capped height, so ``rr`` stays
    # consistent with the target actually emitted.
    floor = max(1e-2, 1e-3 * abs(entry))

    if direction == "bearish":
        height = min(height, max(entry - floor, 0.0))
        target = entry - height
        raw_stop = float(opposite_extreme)
        stop = min(raw_stop, entry + cap) if cap > 0 else raw_stop
        risk = stop - entry
        reward = entry - target
    else:
        target = entry + height
        raw_stop = float(opposite_extreme)
        stop = max(raw_stop, entry - cap) if cap > 0 else raw_stop
        risk = entry - stop
        reward = target - entry

    if risk <= 0 or reward <= 0:
        return float(target), float(stop), None
    return float(target), float(stop), float(reward / risk)


def _first_cross(
    df: pd.DataFrame,
    x_from: int,
    direction: str,
    level_at: Callable[[int], float],
) -> int | None:
    """First bar at/after ``x_from`` whose close crosses the level from ``level_at``.

    One scan keeps both crossover helpers identical on index bounds and strict
    comparison, so a breakout bar cannot be off by one in only one of them.
    """
    # Positional block read: no Series per call. Direction is hoisted out of
    # the loop; the level is still evaluated once per bar, in the same order.
    close = F.column_values(df, "close")
    start = max(0, int(x_from))
    n = len(close)
    if direction == "bearish":
        for x in range(start, n):
            if close[x] < level_at(x):
                return x
    else:
        for x in range(start, n):
            if close[x] > level_at(x):
                return x
    return None


def breakout_pos(
    df: pd.DataFrame, x_from: int, level: float, direction: str
) -> int | None:
    """First close past a constant breakout level, else ``None``.

    A non-positive level is not a tradeable boundary, so it never counts as a
    cross even when prices themselves are negative.
    """
    if df is None or df.empty or level <= 0:
        return None
    return _first_cross(df, x_from, direction, lambda _: level)


def line_breakout_pos(
    df: pd.DataFrame, x_from: int, slope: float, intercept: float, direction: str
) -> int | None:
    """First close past a sloped boundary, else ``None``.

    The level is evaluated at each bar; a rising or falling boundary must be
    crossed where it actually sits. There is no positive-level guard here --
    a crossing below zero is still a crossing.
    """
    return _first_cross(
        df, x_from, direction, lambda x: F.line_value(slope, intercept, x)
    )


def _status_from_close(
    close: np.ndarray,
    breakout_level: float,
    direction: str,
    end_pos: int,
    tol: float,
    *,
    as_of: int | None = None,
) -> str:
    """Status from the close at ``as_of`` (default: the frame's last bar).

    ``as_of`` is the causal hook: a hit built at its pattern end passes
    ``as_of=end_pos`` so neither the deciding close nor the cross-back scan can
    see bars that arrived later. Omitted, the historical frame-end behaviour is
    kept for callers that genuinely want the current status.
    """
    if close.size == 0:
        return "forming"
    last_idx = (
        close.size - 1
        if as_of is None
        else int(max(0, min(int(as_of), close.size - 1)))
    )
    last = float(close[last_idx])
    line = float(breakout_level)
    if line <= 0:
        return "forming"

    prior = close[int(end_pos) : last_idx]
    if direction == "bearish":
        crossed = last < line
        distance = (line - last) / line * 100.0
        returned = bool((prior < line).any()) if prior.size else False
    else:
        crossed = last > line
        distance = (last - line) / line * 100.0
        returned = bool((prior > line).any()) if prior.size else False

    if crossed:
        return "confirmed"
    if returned:
        return "failed"
    if distance >= -tol:
        return "forming"
    # Never crossed, never broke out, and price has drifted far past the line
    # on the wrong side: a stale/unconfirmed setup, not a live formation.
    return "failed"


def _base_status_from_close(
    close: np.ndarray,
    upper: float,
    lower: float,
    end_pos: int,
    *,
    as_of: int | None = None,
) -> str:
    """Status for a base hit, from its position in the box (not proximity).

    ``PROXIMITY_PCT`` is the wrong question for a consolidation base: a close
    2% under the upper edge is *inside* the box (armed), not a failed pattern.
    A base is confirmed only above the upper edge, failed only below the lower
    edge or after a genuine breakout/breakdown that came back inside, and
    forming while it stays in the box.

    ``as_of`` mirrors :func:`_status_from_close`: callers that need the verdict
    at the base end pass ``as_of=end_pos`` so it cannot depend on bars after
    the base. Omitted, the historical frame-end behaviour is kept.
    """
    if close.size == 0:
        return "forming"
    last_idx = (
        close.size - 1
        if as_of is None
        else int(max(0, min(int(as_of), close.size - 1)))
    )
    last = float(close[last_idx])
    upper = float(upper)
    lower = float(lower)
    if not (upper > lower) or upper <= 0:
        return _status_from_close(
            close, upper, "neutral", end_pos, PROXIMITY_PCT, as_of=as_of
        )
    # Bars after the base ended (a trimmed breakout/breakdown leg lives here).
    prior = close[int(end_pos) + 1 : last_idx]
    left_box = bool(prior.size) and bool(((prior > upper) | (prior < lower)).any())
    if last > upper:
        return "confirmed"
    if last < lower:
        return "failed"
    if left_box:
        return "failed"
    return "forming"


def classify_status(
    df: pd.DataFrame,
    breakout_level: float,
    direction: str,
    end_pos: int,
    tol: float = PROXIMITY_PCT,
    *,
    as_of: int | None = None,
) -> str:
    """``confirmed | forming | failed`` per CONTRACT §2.

    ``failed`` requires a prior close beyond the line that has since crossed
    back. ``marginal`` is applied later from the quality score.

    ``as_of`` defaults to the frame's last bar (historical behaviour). Pass the
    pattern end when the verdict must not read bars after it.
    """
    if df is None or df.empty:
        return "forming"
    return _status_from_close(
        df["close"].to_numpy(dtype=float, copy=False),
        breakout_level,
        direction,
        end_pos,
        tol,
        as_of=as_of,
    )




def quality_from_score(score: float) -> str:
    if score >= 80:
        return "textbook"
    if score >= 65:
        return "strong"
    if score >= 45:
        return "fair"
    return "marginal"


def score_quality(
    touches: int,
    r2: float,
    volume_confirmed: bool,
    bonus: float = 0.0,
) -> tuple[str, float]:
    """Map touches + trendline R² + volume into ``(quality, confidence)``.

    Weights: touches 40, R² 35, volume 15, base geometry 10. Confidence is the
    same 0..100 score.
    """
    score = 0.0
    score += 40.0 * min(max(int(touches), 0), 4) / 4.0
    score += 35.0 * min(max(float(r2), 0.0), 1.0)
    score += 15.0 if volume_confirmed else 0.0
    score += 10.0
    score += max(0.0, float(bonus))
    score = float(max(0.0, min(100.0, score)))
    return quality_from_score(score), score




def _optional_float(value) -> float | None:
    """float(value), or None for None/garbage — never a fabricated 0.0."""
    if value is None:
        return None
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    return out if math.isfinite(out) else None


# ``atr_value_at`` asks for the ATR at many different pattern ends of the same
# frame. Wilder smoothing is causal, so the value at bar ``pos`` of the full
# series is exactly the last value of ``df.iloc[: pos + 1]``; caching the full
# series per frame turns each query from a fresh ~2ms EMA into an index. The
# store is identity-keyed (weakref to the frame, bounded LRU) like the frame
# memo in ``features``, so entries die with their frame and a recycled ``id``
# can never serve the wrong series.
_ATR_SERIES_MAX = 32
_ATR_SERIES_CACHE: "OrderedDict[int, tuple]" = OrderedDict()


def _drop_atr_series(key: int, ref) -> None:
    entry = _ATR_SERIES_CACHE.get(key)
    if entry is not None and entry[0] is ref:
        _ATR_SERIES_CACHE.pop(key, None)


def _atr_series(df: pd.DataFrame, period: int) -> np.ndarray | None:
    """Full ATR(period) values for ``df``, or ``None`` when uncacheable.

    Shared across detector threads: each operation is a single dict call and a
    lost race only costs a recompute, never a wrong value (weakref identity
    still gates reuse).
    """
    key = id(df)
    entry = _ATR_SERIES_CACHE.get(key)
    if entry is not None:
        ref, cached_period, values = entry
        if ref() is df and cached_period == period:
            try:
                _ATR_SERIES_CACHE.move_to_end(key)
            except KeyError:  # evicted by another thread between get and move
                pass
            return values
    try:
        ref = weakref.ref(df, lambda r, k=key: _drop_atr_series(k, r))
    except TypeError:
        return None
    series = F.atr(df, period)
    values = series.to_numpy(dtype=float, copy=False) if not series.empty else None
    _ATR_SERIES_CACHE[key] = (ref, period, values)
    while len(_ATR_SERIES_CACHE) > _ATR_SERIES_MAX:
        try:
            _ATR_SERIES_CACHE.popitem(last=False)
        except KeyError:  # another thread emptied it first
            break
    return values


def atr_value_at(df: pd.DataFrame, pos: int, period: int = 14) -> float:
    """ATR as of bar ``pos`` (inclusive), never as of the frame's last bar.

    A hit is decided at its pattern end, so the ATR that caps its stop must be
    the one known then; otherwise a decided hit mutates as later bars arrive.
    ``F.atr_value`` is evaluated on ``df.iloc[: pos + 1]`` so the arithmetic and
    the short-frame fallbacks are exactly the same as the frame-end call. When
    ``pos`` is the last bar this is the plain, memoised frame-end value.
    """
    if df is None or df.empty:
        return 0.0
    pos = int(max(0, min(int(pos), len(df) - 1)))
    if pos == len(df) - 1:
        return F.atr_value(df, period)
    values = _atr_series(df, period)
    if values is not None and pos < len(values):
        value = float(values[pos])
        if math.isfinite(value) and value > 0:
            return value
    return F.atr_value(df.iloc[: pos + 1], period)


def make_hit(
    pattern_id: str,
    df: pd.DataFrame,
    *,
    start_pos: int,
    end_pos: int,
    breakout_level: float,
    opposite_extreme: float,
    pattern_height: float,
    touches: int,
    r2: float,
    trendlines: list[list[dict]] | None = None,
    notes: str = "",
    pivots: list[dict] | None = None,
    volume_confirmed: bool | None = None,
    quality_bonus: float = 0.0,
    direction: str | None = None,
    status: str | None = None,
    base_days: int | None = None,
    range_pct: float | None = None,
    range_pos: float | None = None,
) -> PatternHit:
    name, family, catalog_direction = PATTERN_CATALOG[pattern_id]
    direction = direction or catalog_direction

    # Consolidation trailer metrics stay None for every non-consolidation hit;
    # only the consolidation detector passes real box values.
    try:
        base_days = int(base_days) if base_days is not None else None
    except (TypeError, ValueError):
        base_days = None

    range_pct = _optional_float(range_pct)
    range_pos = _optional_float(range_pos)

    start_pos = int(max(0, min(start_pos, len(df) - 1)))
    end_pos = int(max(0, min(end_pos, len(df) - 1)))

    if volume_confirmed is None:
        volume_confirmed = F.is_volume_confirmed(df, end_pos, mult=VOLUME_MULT)

    # Anchor every frame-derived input to the pattern end: a hit decided here
    # must not change when bars after ``end_pos`` arrive.
    atr_val = atr_value_at(df, end_pos)
    target, stop, rr = compute_levels(
        direction, breakout_level, pattern_height, opposite_extreme, atr_val
    )
    # A non-positive or non-finite target is not a price: keep the hit but
    # clamp it to a small positive floor and drop the (meaningless) rr.
    if not math.isfinite(float(target)) or float(target) <= 0:
        target = max(1e-2, 1e-3 * abs(float(breakout_level)))
        rr = None
    close = df["close"].to_numpy(dtype=float, copy=False)
    if status is None:
        if base_days is not None:
            # Base hits (consolidation) are graded against their box edges,
            # not PROXIMITY_PCT: ``breakout_level`` is the box top and
            # ``opposite_extreme`` the box bottom.
            status = _base_status_from_close(
                close, breakout_level, opposite_extreme, end_pos, as_of=end_pos
            )
        else:
            status = _status_from_close(
                close,
                breakout_level,
                direction,
                end_pos,
                PROXIMITY_PCT,
                as_of=end_pos,
            )
    if status == "confirmed":
        # Confirmation must be decidable inside the pattern itself: a
        # breakout level outside the span [start, end] cannot have been
        # crossed by a bar of the pattern, so a "confirmed" verdict could
        # only come from a later bar (or a level the pattern never reached).
        span_high = df["high"].to_numpy(dtype=float, copy=False)[
            start_pos : end_pos + 1
        ]
        span_low = df["low"].to_numpy(dtype=float, copy=False)[
            start_pos : end_pos + 1
        ]
        if span_high.size and span_low.size:
            hi = float(np.nanmax(span_high))
            lo = float(np.nanmin(span_low))
            level = float(breakout_level)
            if not (math.isfinite(hi) and math.isfinite(lo) and lo <= level <= hi):
                status = "forming"

    quality, confidence = score_quality(touches, r2, volume_confirmed, quality_bonus)
    if quality == "marginal" and status == "forming":
        status = "marginal"

    index = df.index

    return PatternHit(
        pattern_id=pattern_id,
        pattern_name=name,
        family=family,
        direction=direction,
        status=status,
        quality=quality,
        confidence=round(float(confidence), 1),
        start_date=fmt_date(index[start_pos]),
        end_date=fmt_date(index[end_pos]),
        start_price=round(float(close[start_pos]), 4),
        end_price=round(float(close[end_pos]), 4),
        breakout_level=round(float(breakout_level), 4),
        target=round(float(target), 4),
        stop=round(float(stop), 4),
        rr=round(float(rr), 3) if rr is not None else None,
        bars_ago=int(len(df) - 1 - end_pos),
        volume_confirmed=bool(volume_confirmed),
        trendlines=trendlines or [],
        notes=notes,
        pivots=pivots or [],
        base_days=base_days,
        range_pct=round(range_pct, 3) if range_pct is not None else None,
        range_pos=round(range_pos, 3) if range_pos is not None else None,
    )
