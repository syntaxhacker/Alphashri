"""Candlestick pattern detectors (12 single- to three-bar patterns).

Every detector is a pure ``detect(df, ctx) -> list[PatternHit]`` function over a
normalised OHLCV frame.  The trailing window is scanned bar by bar; in line
with the engine's latest-structure convention only the most recent occurrence
per pattern is returned.  Hit geometry follows the shared
helper conventions in :mod:`chart_patterns.detectors.common`:

* ``start_pos``/``end_pos`` span exactly the pattern's 1-3 candles,
* ``breakout_level`` is the candle extreme that confirms continuation in the
  pattern direction (high for bullish, low for bearish),
* ``target``/``stop`` come from :func:`make_hit` (measured move / ATR-capped
  opposite pattern extreme, no manual buffering),
* ``trendlines`` are the horizontal support/resistance levels at the pattern
  span's low/high, so they bound every candle in the span,
* ``pivots`` mark each involved bar's actual high and low.
"""

from __future__ import annotations

import pandas as pd

from .common import flat_line_points, iso_ts, make_hit, register

MIN_BARS = 20
LOOKBACK = 120

# Prior-move filter for hammer / shooting star: the 5 bars before the candle
# must show a net move of at least this fraction in the reversal direction.
TREND_MIN_PCT = 0.002

# Shadow geometry: dominant tail is >= 2x body, minor shadow <= body (5% slack).
SHADOW_MULT = 2.0
SHADOW_TOL = 1.05

# Star / harami / strong-bar proportions.
STAR_MAX_BODY_FRAC = 0.40  # middle star body <= 40% of first bar's body
HARAMI_MAX_BODY_RATIO = 0.60  # inside body <= 60% of mother bar's body
STRONG_BODY_FRAC = 0.50  # long/strong bar body >= 50% of its range
NEAR_EXTREME_FRAC = 0.20  # soldier/crow close shadow <= 20% of range

# Modest fixed geometry inputs for the shared quality score: a two-level
# horizontal envelope (support/resistance) with no fitted trendline R2.
TOUCHES = 2
R2 = 0.50

EPS = 1e-9


def _arrays(df: pd.DataFrame):
    return (
        df["open"].to_numpy(dtype=float, copy=False),
        df["high"].to_numpy(dtype=float, copy=False),
        df["low"].to_numpy(dtype=float, copy=False),
        df["close"].to_numpy(dtype=float, copy=False),
    )


def _ready(df: pd.DataFrame | None) -> bool:
    return df is not None and not df.empty and len(df) >= MIN_BARS


def _body_stats(o: float, h: float, l: float, c: float):
    """Return ``(body, range, upper_shadow, lower_shadow)`` for one candle."""
    return abs(c - o), h - l, h - max(o, c), min(o, c) - l


def _prior_move(c, i: int, bars: int = 5) -> float | None:
    """Net fractional move over the ``bars`` bars immediately before ``i``."""
    if i < bars + 1:
        return None
    base = float(c[i - bars - 1])
    if base <= 0:
        return None
    return (float(c[i - 1]) - base) / base


def _tol(price: float) -> float:
    return max(abs(float(price)), 1.0) * 1e-9


def _pivots_for_span(df: pd.DataFrame, start: int, end: int) -> list[dict]:
    high = df["high"].to_numpy(dtype=float, copy=False)
    low = df["low"].to_numpy(dtype=float, copy=False)
    index = df.index
    pivots: list[dict] = []
    for p in range(int(start), int(end) + 1):
        pivots.append(
            {"t": iso_ts(index[p]), "price": round(float(high[p]), 4), "kind": "high"}
        )
        pivots.append(
            {"t": iso_ts(index[p]), "price": round(float(low[p]), 4), "kind": "low"}
        )
    return pivots


def _emit(
    df: pd.DataFrame,
    pattern_id: str,
    start: int,
    end: int,
    breakout_level: float,
    direction: str,
    notes: str,
):
    """Build one hit with span-wide horizontal levels and bar-extreme pivots."""
    high = df["high"].to_numpy(dtype=float, copy=False)
    low = df["low"].to_numpy(dtype=float, copy=False)
    pattern_high = float(high[int(start) : int(end) + 1].max())
    pattern_low = float(low[int(start) : int(end) + 1].min())
    pattern_height = max(pattern_high - pattern_low, 0.0)
    opposite = pattern_low if direction == "bullish" else pattern_high

    trendlines = [
        flat_line_points(df, pattern_high, start, end),
        flat_line_points(df, pattern_low, start, end),
    ]
    return make_hit(
        pattern_id,
        df,
        start_pos=start,
        end_pos=end,
        breakout_level=float(breakout_level),
        opposite_extreme=float(opposite),
        pattern_height=float(pattern_height),
        touches=TOUCHES,
        r2=R2,
        trendlines=trendlines,
        notes=notes,
        pivots=_pivots_for_span(df, start, end),
        direction=direction,
    )


def _scan_bounds(n: int) -> range:
    return range(max(0, n - LOOKBACK), n)


def _latest(df: pd.DataFrame, match: tuple | None) -> list:
    """Build the hit for the most recent match only, or ``[]`` if none.

    Detectors keep just the latest match's ``_emit`` arguments while scanning so
    earlier occurrences never construct a full :class:`PatternHit`.
    """
    if match is None:
        return []
    return [_emit(df, *match)]


def detect_hammer(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Hammer (bullish reversal).

    A candle after a net 5-bar decline with a long lower shadow (>= 2x body),
    a minor upper shadow (<= body) and a small body near the top of its range.
    Breakout is the hammer high; stop anchor is the long-tail low; measured
    move is the hammer's high-low range.
    """
    if not _ready(df):
        return []
    o, h, l, c = _arrays(df)
    n = len(df)
    latest = None
    for i in _scan_bounds(n):
        if i < 6:
            continue
        move = _prior_move(c, i)
        if move is None or move > -TREND_MIN_PCT:
            continue
        body, rng, upper, lower = _body_stats(o[i], h[i], l[i], c[i])
        if rng <= 0 or body <= EPS:
            continue
        if lower < SHADOW_MULT * body:
            continue
        if upper > SHADOW_TOL * body:
            continue
        notes = (
            f"hammer; tail {lower / body:.1f}x body after "
            f"5-bar decline ({move * 100:.1f}%)"
        )
        latest = ("hammer", i, i, h[i], "bullish", notes)
    return _latest(df, latest)


def detect_shooting_star(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Shooting Star (bearish reversal).

    Mirror of the hammer after a net 5-bar advance: long upper shadow
    (>= 2x body), minor lower shadow (<= body), small body near the low.
    Breakout is the star low; stop anchor is the upper-tail high.
    """
    if not _ready(df):
        return []
    o, h, l, c = _arrays(df)
    n = len(df)
    latest = None
    for i in _scan_bounds(n):
        if i < 6:
            continue
        move = _prior_move(c, i)
        if move is None or move < TREND_MIN_PCT:
            continue
        body, rng, upper, lower = _body_stats(o[i], h[i], l[i], c[i])
        if rng <= 0 or body <= EPS:
            continue
        if upper < SHADOW_MULT * body:
            continue
        if lower > SHADOW_TOL * body:
            continue
        notes = (
            f"shooting star; upper tail {upper / body:.1f}x body after "
            f"5-bar advance ({move * 100:.1f}%)"
        )
        latest = ("shooting_star", i, i, l[i], "bearish", notes)
    return _latest(df, latest)


def detect_bullish_engulfing(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Bullish Engulfing (bullish reversal).

    A down bar followed by an up bar whose real body fully engulfs the prior
    bearish body: opens at/below the prior close and closes at/above the prior
    open. Breakout is the engulfing bar high; stop anchor is the span low.
    """
    if not _ready(df):
        return []
    o, h, l, c = _arrays(df)
    n = len(df)
    latest = None
    for i in _scan_bounds(n):
        if i < 1:
            continue
        j = i - 1
        body_j, _, _, _ = _body_stats(o[j], h[j], l[j], c[j])
        body_i, rng_i, _, _ = _body_stats(o[i], h[i], l[i], c[i])
        if body_j <= EPS or body_i <= EPS or rng_i <= 0:
            continue
        if not (c[j] < o[j] and c[i] > o[i]):
            continue
        tol = _tol(o[j])
        if not (o[i] <= c[j] + tol and c[i] >= o[j] - tol):
            continue
        notes = (
            f"bullish engulfing; up body {body_i:.4g} engulfs prior "
            f"down body {body_j:.4g}"
        )
        latest = ("bullish_engulfing", j, i, h[i], "bullish", notes)
    return _latest(df, latest)


def detect_bearish_engulfing(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Bearish Engulfing (bearish reversal).

    An up bar followed by a down bar whose real body fully engulfs the prior
    bullish body: opens at/above the prior close and closes at/below the prior
    open. Breakout is the engulfing bar low; stop anchor is the span high.
    """
    if not _ready(df):
        return []
    o, h, l, c = _arrays(df)
    n = len(df)
    latest = None
    for i in _scan_bounds(n):
        if i < 1:
            continue
        j = i - 1
        body_j, _, _, _ = _body_stats(o[j], h[j], l[j], c[j])
        body_i, rng_i, _, _ = _body_stats(o[i], h[i], l[i], c[i])
        if body_j <= EPS or body_i <= EPS or rng_i <= 0:
            continue
        if not (c[j] > o[j] and c[i] < o[i]):
            continue
        tol = _tol(o[j])
        if not (o[i] >= c[j] - tol and c[i] <= o[j] + tol):
            continue
        notes = (
            f"bearish engulfing; down body {body_i:.4g} engulfs prior "
            f"up body {body_j:.4g}"
        )
        latest = ("bearish_engulfing", j, i, l[i], "bearish", notes)
    return _latest(df, latest)


def detect_morning_star(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Morning Star (bullish reversal, 3 bars).

    Long down bar, small star body positioned in the lower half/below the
    first body near its lows (gap down or low overlap), then a long up bar
    closing at/above the first body's midpoint (>= 50% retracement). Breakout
    is the third bar high; stop anchor is the 3-bar span low.
    """
    if not _ready(df):
        return []
    o, h, l, c = _arrays(df)
    n = len(df)
    latest = None
    for i in _scan_bounds(n):
        if i < 2:
            continue
        a, s, b = i - 2, i - 1, i
        b1, r1, _, _ = _body_stats(o[a], h[a], l[a], c[a])
        b2, r2, _, _ = _body_stats(o[s], h[s], l[s], c[s])
        b3, r3, _, _ = _body_stats(o[b], h[b], l[b], c[b])
        if r1 <= 0 or r2 <= 0 or r3 <= 0:
            continue
        if not (c[a] < o[a] and c[b] > o[b]):
            continue
        if b1 < STRONG_BODY_FRAC * r1 or b3 < STRONG_BODY_FRAC * r3:
            continue
        if b2 > STAR_MAX_BODY_FRAC * b1:
            continue
        if b3 < 0.5 * b1:
            continue
        mid1 = (o[a] + c[a]) / 2.0
        if max(o[s], c[s]) > mid1 + _tol(mid1):
            continue
        if c[b] < mid1 - _tol(mid1):
            continue
        retrace = (c[b] - c[a]) / max(o[a] - c[a], EPS) * 100.0
        notes = (
            f"morning star; star body {b2:.4g} vs first body {b1:.4g}, "
            f"third close recovers {retrace:.0f}% of first body"
        )
        latest = ("morning_star", a, b, h[b], "bullish", notes)
    return _latest(df, latest)


def detect_evening_star(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Evening Star (bearish reversal, 3 bars).

    Long up bar, small star body positioned in the upper half/above the first
    body near its highs (gap up or high overlap), then a long down bar closing
    at/below the first body's midpoint (>= 50% retracement). Breakout is the
    third bar low; stop anchor is the 3-bar span high.
    """
    if not _ready(df):
        return []
    o, h, l, c = _arrays(df)
    n = len(df)
    latest = None
    for i in _scan_bounds(n):
        if i < 2:
            continue
        a, s, b = i - 2, i - 1, i
        b1, r1, _, _ = _body_stats(o[a], h[a], l[a], c[a])
        b2, r2, _, _ = _body_stats(o[s], h[s], l[s], c[s])
        b3, r3, _, _ = _body_stats(o[b], h[b], l[b], c[b])
        if r1 <= 0 or r2 <= 0 or r3 <= 0:
            continue
        if not (c[a] > o[a] and c[b] < o[b]):
            continue
        if b1 < STRONG_BODY_FRAC * r1 or b3 < STRONG_BODY_FRAC * r3:
            continue
        if b2 > STAR_MAX_BODY_FRAC * b1:
            continue
        if b3 < 0.5 * b1:
            continue
        mid1 = (o[a] + c[a]) / 2.0
        if min(o[s], c[s]) < mid1 - _tol(mid1):
            continue
        if c[b] > mid1 + _tol(mid1):
            continue
        retrace = (c[a] - c[b]) / max(c[a] - o[a], EPS) * 100.0
        notes = (
            f"evening star; star body {b2:.4g} vs first body {b1:.4g}, "
            f"third close retraces {retrace:.0f}% of first body"
        )
        latest = ("evening_star", a, b, l[b], "bearish", notes)
    return _latest(df, latest)


def detect_bullish_harami(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Bullish Harami (bullish reversal, 2 bars).

    A large down bar followed by a small up bar whose real body sits entirely
    inside the prior body (<= 60% of its size) near the lows. Breakout is the
    inside bar high; stop anchor is the span low.
    """
    if not _ready(df):
        return []
    o, h, l, c = _arrays(df)
    n = len(df)
    latest = None
    for i in _scan_bounds(n):
        if i < 1:
            continue
        j = i - 1
        body_j, rng_j, _, _ = _body_stats(o[j], h[j], l[j], c[j])
        body_i, rng_i, _, _ = _body_stats(o[i], h[i], l[i], c[i])
        if rng_j <= 0 or rng_i <= 0 or body_j <= EPS or body_i <= EPS:
            continue
        if not (c[j] < o[j] and c[i] > o[i]):
            continue
        if body_i > HARAMI_MAX_BODY_RATIO * body_j:
            continue
        tol = _tol(o[j])
        if not (o[i] >= c[j] - tol and c[i] <= o[j] + tol):
            continue
        notes = (
            f"bullish harami; inside up body {body_i:.4g} within prior "
            f"down body {body_j:.4g}"
        )
        latest = ("bullish_harami", j, i, h[i], "bullish", notes)
    return _latest(df, latest)


def detect_bearish_harami(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Bearish Harami (bearish reversal, 2 bars).

    A large up bar followed by a small down bar whose real body sits entirely
    inside the prior body (<= 60% of its size) near the highs. Breakout is the
    inside bar low; stop anchor is the span high.
    """
    if not _ready(df):
        return []
    o, h, l, c = _arrays(df)
    n = len(df)
    latest = None
    for i in _scan_bounds(n):
        if i < 1:
            continue
        j = i - 1
        body_j, rng_j, _, _ = _body_stats(o[j], h[j], l[j], c[j])
        body_i, rng_i, _, _ = _body_stats(o[i], h[i], l[i], c[i])
        if rng_j <= 0 or rng_i <= 0 or body_j <= EPS or body_i <= EPS:
            continue
        if not (c[j] > o[j] and c[i] < o[i]):
            continue
        if body_i > HARAMI_MAX_BODY_RATIO * body_j:
            continue
        tol = _tol(o[j])
        if not (o[i] <= c[j] + tol and c[i] >= o[j] - tol):
            continue
        notes = (
            f"bearish harami; inside down body {body_i:.4g} within prior "
            f"up body {body_j:.4g}"
        )
        latest = ("bearish_harami", j, i, l[i], "bearish", notes)
    return _latest(df, latest)


def detect_piercing_line(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Piercing Line (bullish reversal, 2 bars).

    A down bar followed by an up bar that opens below the prior low and closes
    above the midpoint of the prior bearish real body. Breakout is the second
    bar high; stop anchor is the span low.
    """
    if not _ready(df):
        return []
    o, h, l, c = _arrays(df)
    n = len(df)
    latest = None
    for i in _scan_bounds(n):
        if i < 1:
            continue
        j = i - 1
        body_j, rng_j, _, _ = _body_stats(o[j], h[j], l[j], c[j])
        body_i, rng_i, _, _ = _body_stats(o[i], h[i], l[i], c[i])
        if rng_j <= 0 or rng_i <= 0 or body_j <= EPS or body_i <= EPS:
            continue
        if not (c[j] < o[j] and c[i] > o[i]):
            continue
        if o[i] > l[j] + _tol(l[j]):
            continue
        mid_j = (o[j] + c[j]) / 2.0
        if c[i] <= mid_j + _tol(mid_j):
            continue
        penetration = (c[i] - c[j]) / max(o[j] - c[j], EPS) * 100.0
        notes = (
            f"piercing line; gap-down open {o[i]:.4g} closes "
            f"{penetration:.0f}% into prior down body"
        )
        latest = ("piercing_line", j, i, h[i], "bullish", notes)
    return _latest(df, latest)


def detect_dark_cloud_cover(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Dark Cloud Cover (bearish reversal, 2 bars).

    An up bar followed by a down bar that opens above the prior high and closes
    below the midpoint of the prior bullish real body. Breakout is the second
    bar low; stop anchor is the span high.
    """
    if not _ready(df):
        return []
    o, h, l, c = _arrays(df)
    n = len(df)
    latest = None
    for i in _scan_bounds(n):
        if i < 1:
            continue
        j = i - 1
        body_j, rng_j, _, _ = _body_stats(o[j], h[j], l[j], c[j])
        body_i, rng_i, _, _ = _body_stats(o[i], h[i], l[i], c[i])
        if rng_j <= 0 or rng_i <= 0 or body_j <= EPS or body_i <= EPS:
            continue
        if not (c[j] > o[j] and c[i] < o[i]):
            continue
        if o[i] < h[j] - _tol(h[j]):
            continue
        mid_j = (o[j] + c[j]) / 2.0
        if c[i] >= mid_j - _tol(mid_j):
            continue
        penetration = (c[j] - c[i]) / max(c[j] - o[j], EPS) * 100.0
        notes = (
            f"dark cloud cover; gap-up open {o[i]:.4g} closes "
            f"{penetration:.0f}% into prior up body"
        )
        latest = ("dark_cloud_cover", j, i, l[i], "bearish", notes)
    return _latest(df, latest)


def detect_three_white_soldiers(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Three White Soldiers (bullish continuation, 3 bars).

    Three consecutive strong up bars (body >= 50% of range, close in the top
    20% of range), each opening inside the prior bar's real body, with
    progressive highs and higher closes. Breakout is the third bar high; stop
    anchor is the 3-bar span low.
    """
    if not _ready(df):
        return []
    o, h, l, c = _arrays(df)
    n = len(df)
    latest = None
    for i in _scan_bounds(n):
        if i < 2:
            continue
        a, b, d = i - 2, i - 1, i
        ok = True
        for k in (a, b, d):
            body, rng, upper, _ = _body_stats(o[k], h[k], l[k], c[k])
            if rng <= 0 or body <= EPS:
                ok = False
                break
            if not (c[k] > o[k]):
                ok = False
                break
            if body < STRONG_BODY_FRAC * rng:
                ok = False
                break
            if upper > NEAR_EXTREME_FRAC * rng + _tol(h[k]):
                ok = False
                break
        if not ok:
            continue
        for k in (b, d):
            prev = k - 1
            tol = _tol(o[prev])
            if o[k] < o[prev] - tol or o[k] > c[prev] + tol:
                ok = False
                break
        if not ok:
            continue
        if not (h[b] > h[a] and h[d] > h[b]):
            continue
        if not (c[b] > c[a] and c[d] > c[b]):
            continue
        notes = (
            f"three white soldiers; 3 strong up bars, progressive highs "
            f"{h[a]:.4g}->{h[b]:.4g}->{h[d]:.4g}"
        )
        latest = ("three_white_soldiers", a, d, h[d], "bullish", notes)
    return _latest(df, latest)


def detect_black_crows(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Three Black Crows (bearish continuation, 3 bars).

    Three consecutive strong down bars (body >= 50% of range, close in the
    bottom 20% of range), each opening inside the prior bar's real body, with
    progressive lows and lower closes. Breakout is the third bar low; stop
    anchor is the 3-bar span high.
    """
    if not _ready(df):
        return []
    o, h, l, c = _arrays(df)
    n = len(df)
    latest = None
    for i in _scan_bounds(n):
        if i < 2:
            continue
        a, b, d = i - 2, i - 1, i
        ok = True
        for k in (a, b, d):
            body, rng, _, lower = _body_stats(o[k], h[k], l[k], c[k])
            if rng <= 0 or body <= EPS:
                ok = False
                break
            if not (c[k] < o[k]):
                ok = False
                break
            if body < STRONG_BODY_FRAC * rng:
                ok = False
                break
            if lower > NEAR_EXTREME_FRAC * rng + _tol(l[k]):
                ok = False
                break
        if not ok:
            continue
        for k in (b, d):
            prev = k - 1
            tol = _tol(o[prev])
            if o[k] > o[prev] + tol or o[k] < c[prev] - tol:
                ok = False
                break
        if not ok:
            continue
        if not (l[b] < l[a] and l[d] < l[b]):
            continue
        if not (c[b] < c[a] and c[d] < c[b]):
            continue
        notes = (
            f"three black crows; 3 strong down bars, progressive lows "
            f"{l[a]:.4g}->{l[b]:.4g}->{l[d]:.4g}"
        )
        latest = ("black_crows", a, d, l[d], "bearish", notes)
    return _latest(df, latest)


register("hammer", detect_hammer)
register("shooting_star", detect_shooting_star)
register("bullish_engulfing", detect_bullish_engulfing)
register("bearish_engulfing", detect_bearish_engulfing)
register("morning_star", detect_morning_star)
register("evening_star", detect_evening_star)
register("bullish_harami", detect_bullish_harami)
register("bearish_harami", detect_bearish_harami)
register("piercing_line", detect_piercing_line)
register("dark_cloud_cover", detect_dark_cloud_cover)
register("three_white_soldiers", detect_three_white_soldiers)
register("black_crows", detect_black_crows)
