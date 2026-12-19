"""Reversal pattern detectors.

Each detector is a pure ``detect(df, ctx) -> list[PatternHit]`` function over a
normalised OHLCV frame. Pivots and trendlines are price based; every docstring
states the geometry and the math used.

Boundary contract (shared by every detector here): a drawn line must be a true
support/resistance envelope. The upper boundary sits at/above every candle high
between its endpoints, the lower boundary at/below every candle low, and
``breakout_level`` is the value of the *same drawn* boundary at the pattern end.
``_bound`` performs the final (parallel) intercept shift that guarantees this
after the best pivot pair has been selected by ``features.envelope_line``.

Draw-vs-detect split: the *detection* geometry (convergence, R², tolerance) is
evaluated on the common overlap of the two envelopes so the accepted pattern is
unchanged. The *drawing* then keeps each boundary anchored to its own real
extreme pivot (so the resistance/support lines start on an actual candle high /
low instead of floating off the recent overlap) and extends the pattern's
``end_pos`` to the bar that breaks the boundary. Every hit carries the swing
``pivots`` inside its drawn span so the UI can mark them and list datetimes.
"""

from __future__ import annotations

import pandas as pd

from .. import features as F
from ..indicators import is_intraday_timeframe
from .common import (
    calendar_day_gap,
    curve_points,
    envelope_common_span,
    envelope_tolerance,
    flat_line_points,
    fit_window_pair,
    get_swings,
    iso_ts,
    line_breakout_pos,
    make_hit,
    mean_price as mean_price_fn,
    pivot_markers,
    pivots_in,
    register,
    segment_points,
    shift_line_to_bound,
    window_slice,
)

LOOKBACK = 150
MIN_R2 = 0.45
CONVERGE = 0.80  # end width must be < 80% of start width

#: Minimum depth for W / Inverse W / 1-2-3 reversals as a fraction of mean
#: price. Daily frames (and direct calls with no timeframe) keep the
#: conservative default; an intraday bar's range is a fraction of a daily
#: range, so minute/hour frames use a lower floor.
MIN_DEPTH_PCT = 0.015
INTRADAY_MIN_DEPTH_PCT = 0.002
#: Support/resistance hold tolerance after B2/T2 until the breakout: small
#: noise only. A fresh lower low below B2 (or higher high above T2) means the
#: pattern's support/resistance failed -- 1% of price was far too loose.
SUPPORT_TOL_PCT = 0.0005
#: Both paired pivots must sit at least this fraction of the pattern depth
#: inside the neckline. A shallow second top/bottom is a shallow structure,
#: not a full W/M -- its price alone must not define the measured move.
PAIRED_MIN_FRAC = 0.55
#: The outer-left anchor must be a local swing pivot near the first paired
#: pivot, and a confirmed breakout must arrive promptly after the second.
#: Both horizons scale with the paired-pivot span so a compact W/M is not
#: anchored to a peak from many hours earlier or confirmed long afterwards.
OUTER_LEFT_MIN_BARS = 20
OUTER_LEFT_SPAN_MULT = 2
CONFIRM_MIN_BARS = 25
CONFIRM_SPAN_MULT = 3
#: ATR multiple in the same floor. It scales with the percentage so an explicit
#: ``ctx['min_depth_pct']`` override moves the whole floor, not half of it.
MIN_DEPTH_ATR = 0.5


def _min_depth_floor(ctx: dict, atr_val: float, mean_price: float) -> float:
    """Smallest accepted reversal depth, in price units.

    ``ctx['timeframe']`` selects the intraday floor for minute/hour frames;
    ``ctx['min_depth_pct']`` overrides the percentage explicitly for callers
    that know their instrument's noise scale (e.g. a scan or backtest config).
    """
    pct = (
        INTRADAY_MIN_DEPTH_PCT
        if is_intraday_timeframe(ctx.get("timeframe"))
        else MIN_DEPTH_PCT
    )
    override = ctx.get("min_depth_pct")
    if override is not None:
        try:
            value = float(override)
        except (TypeError, ValueError):
            value = None
        # Ignore NaN/negative overrides instead of silently disabling the floor.
        if value is not None and value >= 0:
            pct = value
    scale = pct / MIN_DEPTH_PCT
    return max(MIN_DEPTH_ATR * scale * float(atr_val), pct * float(mean_price))

# Wedges are the only reversal pattern that benefits from scanning further back:
# a falling wedge on a daily chart can span many months, so a short trailing
# window clips the true resistance anchor and starts the boundary mid-air.
WEDGE_WINDOWS = (90, 150, 200)




#: Reversal overlays are serialised at 4 decimals (``segment_points``), so the
#: drawn line needs a constant lift to remain a true envelope after rounding.
#: Continuation patterns pass no margin; both values are load-bearing.
_BOUND_MARGIN = 1e-4


def _bound(
    df: pd.DataFrame, slope: float, intercept: float, x0: int, x1: int, side: str
) -> tuple[float, float]:
    return shift_line_to_bound(df, slope, intercept, x0, x1, side, margin=_BOUND_MARGIN)


def _breakout_pos(
    df: pd.DataFrame,
    slope: float,
    intercept: float,
    direction: str,
    from_pos: int,
) -> int | None:
    """Sloped-line breakout; adapter keeps the detector call-site argument order."""
    return line_breakout_pos(df, from_pos, slope, intercept, direction)


def _bottom_line_points(
    df: pd.DataFrame,
    pivots: list[tuple[int, float]],
    bound: bool = True,
) -> list[dict]:
    """Segment/polyline through the bottom pivots.

    A straight segment through the two lowest swing lows is already a lower
    envelope; ``_bound`` guarantees it even when a non-pivot dip creeps below the
    chord. A polyline (3+ bottoms) is serialised through the exact pivots so it
    never cuts through them.
    """
    ordered = sorted(pivots, key=lambda t: t[0])
    if len(ordered) < 2:
        return []
    if bound and len(ordered) == 2:
        (x0, q0), (x1, q1) = ordered
        slope = (q1 - q0) / (x1 - x0)
        intercept = q0 - slope * x0
        slope, intercept = _bound(df, slope, intercept, x0, x1, "lower")
        return segment_points(
            df, x0, F.line_value(slope, intercept, x0), x1, F.line_value(slope, intercept, x1)
        )
    return [
        {"t": iso_ts(df.index[int(p)]), "price": round(float(q), 4)}
        for p, q in ordered
    ]


def _top_line_points(
    df: pd.DataFrame,
    pivots: list[tuple[int, float]],
    bound: bool = True,
) -> list[dict]:
    """Segment/polyline through the top pivots (upper envelope mirror).

    A straight segment through the two highest swing highs is shifted to bound
    every candle high over its span when ``bound=True``; a polyline (3+ tops)
    is serialised through the exact pivots so it never cuts through them.
    """
    ordered = sorted(pivots, key=lambda t: t[0])
    if len(ordered) < 2:
        return []
    if bound and len(ordered) == 2:
        (x0, q0), (x1, q1) = ordered
        slope = (q1 - q0) / (x1 - x0)
        intercept = q0 - slope * x0
        slope, intercept = _bound(df, slope, intercept, x0, x1, "upper")
        return segment_points(
            df, x0, F.line_value(slope, intercept, x0), x1, F.line_value(slope, intercept, x1)
        )
    return [
        {"t": iso_ts(df.index[int(p)]), "price": round(float(q), 4)}
        for p, q in ordered
    ]


def _wedge_envelopes(df: pd.DataFrame, ctx: dict, start: int, falling: bool):
    """One window's upper/lower envelope fits, or ``None``.

    The resistance envelope is built from the swing highs in the window. The
    support envelope is built from the swing lows and, **for falling wedges
    only**, from the latest bar's low as an extra anchor so the support can run
    to the current price (e.g. from the early-Mar low to the latest low).

    Rising wedges deliberately keep their real pivot span: anchoring the latest
    (post-breakdown) low drags the support slope down until it is shallower than
    the rising resistance, which flips the ``su < sl`` convergence sign and makes
    the wedge disappear.
    """
    pair = fit_window_pair(df, ctx, start, max_pivots=None)
    if pair is None:
        return None
    H, L, (_, _, r2u), (_, _, r2l) = pair
    atr_val = F.atr_value(df)
    if atr_val <= 0:
        return None
    tol = envelope_tolerance(atr_val)
    if falling:
        last = len(df) - 1
        L = L + [(last, float(df["low"].iloc[last]))]
    # Falling/rising wedge scans share the same swing highs for a window.
    cache = ctx.setdefault("_wedge_env", {})
    key = (id(df), int(start))
    if key in cache:
        cached = cache[key]
        eu = dict(cached) if cached is not None else None
    else:
        eu = F.envelope_line(df, H, "upper", tol)
        cache[key] = dict(eu) if eu is not None else None
    el = F.envelope_line(df, L, "lower", tol)
    if eu is None or el is None:
        return None
    return {
        "eu": eu,
        "el": el,
        "H": H,
        "L": L,
        "r2u": r2u,
        "r2l": r2l,
        "atr": atr_val,
        "start": int(start),
    }


def _build_wedge_hit(
    df: pd.DataFrame,
    eu: dict,
    el: dict,
    H: list,
    L: list,
    r2u: float,
    r2l: float,
    atr_val: float,
    falling: bool,
):
    """Validate a (resistance, support) envelope pair and build its hit.

    The pair may come from a single window or from two different windows blended
    by :func:`_wedge_impl`; every geometry rule is re-checked here so a blended
    pair that does not form a real wedge is rejected rather than drawn.
    """
    if atr_val <= 0 or eu is None or el is None:
        return None
    span = envelope_common_span(eu, el, 10)
    if span is None:
        return None
    cx0, cx1 = span

    su, iu = _bound(df, eu["slope"], eu["intercept"], cx0, cx1, "upper")
    sl, il = _bound(df, el["slope"], el["intercept"], cx0, cx1, "lower")

    w_start = F.line_value(su, iu, cx0) - F.line_value(sl, il, cx0)
    w_end = F.line_value(su, iu, cx1) - F.line_value(sl, il, cx1)
    mp = mean_price_fn(df, cx0, cx1)
    if mp <= 0:
        return None
    if falling:
        if not (su < 0 and sl < 0):
            return None
    else:
        if not (su > 0 and sl > 0):
            return None
    if not (w_start > 0 and w_end > 0 and w_end < w_start * CONVERGE):
        return None
    if su >= sl:  # upper must fall faster / lower must rise faster
        return None
    # lines must not cross inside the pattern (they converge to the right).
    denom = su - sl
    xcross = (il - iu) / denom if abs(denom) > 1e-12 else 1e9
    if cx0 < xcross < cx1:
        return None
    hi, lo, _, _ = F.swing_extremes(df, cx0, cx1)
    touches = F.count_touches(H, su, iu, atr_val) + F.count_touches(L, sl, il, atr_val)
    r2 = min(r2u, r2l)
    if r2 < MIN_R2:
        return None

    # Re-bound over the *full* per-side span (not the overlap) so the line still
    # provably bounds price after being extended to its earliest pivot.
    su2, iu2 = _bound(df, eu["slope"], eu["intercept"], eu["x0"], eu["x1"], "upper")
    sl2, il2 = _bound(df, el["slope"], el["intercept"], el["x0"], el["x1"], "lower")

    # Extend end_pos to the bar that breaks the *drawn* boundary (post-breakout
    # candles stay inside the pattern span). If no breakout exists or the
    # extrapolated boundary would overshoot the opposite extreme (breaking
    # target/stop sides), fall back to the last drawn boundary bar so the drawn
    # lines still end inside the span and levels stay well defined.
    held_end = max(eu["x1"], el["x1"])
    if falling:
        br = _breakout_pos(df, su2, iu2, "bullish", cx1)
        end_pos = br if br is not None else held_end
        breakout = F.line_value(su2, iu2, end_pos)
        if not (breakout > lo):
            end_pos = held_end
            breakout = F.line_value(su2, iu2, end_pos)
            if not (breakout > lo):
                return None
    else:
        br = _breakout_pos(df, sl2, il2, "bearish", cx1)
        end_pos = br if br is not None else held_end
        breakout = F.line_value(sl2, il2, end_pos)
        if not (breakout < hi):
            end_pos = held_end
            breakout = F.line_value(sl2, il2, end_pos)
            if not (breakout < hi):
                return None

    trendlines = [
        segment_points(
            df, eu["x0"], F.line_value(su2, iu2, eu["x0"]), eu["x1"], F.line_value(su2, iu2, eu["x1"])
        ),
        segment_points(
            df, el["x0"], F.line_value(sl2, il2, el["x0"]), el["x1"], F.line_value(sl2, il2, el["x1"])
        ),
    ]
    piv_x1 = max(end_pos, eu["x1"], el["x1"])
    piv_x0 = min(eu["x0"], el["x0"])
    pivots = pivot_markers(df, H, L, piv_x0, piv_x1)
    kind = "falling" if falling else "rising"
    pid = "falling_wedge" if falling else "rising_wedge"
    notes = (
        f"{kind} wedge; upper slope {su:.4g} vs lower {sl:.4g}, "
        f"width {w_start:.3g}->{w_end:.3g}, R2 {r2:.2f}"
    )
    return make_hit(
        pid,
        df,
        start_pos=cx0,
        end_pos=end_pos,
        breakout_level=breakout,
        opposite_extreme=lo if falling else hi,
        pattern_height=hi - lo,
        touches=touches,
        r2=r2,
        trendlines=trendlines,
        notes=notes,
        pivots=pivots,
    )


def _wedge_impl(df: pd.DataFrame, ctx: dict, falling: bool) -> list:
    """Best falling/rising wedge across the wedge windows.

    Each window contributes an independently-validated candidate. The winning
    geometry is then *blended* across windows so both boundaries can reach their
    true extreme pivots:

    * the **support** comes from the candidate whose lower-boundary start is the
      most recent valid one (a real recent low, not an early pivot that flattens
      the line);
    * the **resistance** comes from the candidate whose upper-boundary start is
      closest to that support start (so the two boundaries cover a comparable
      span and actually converge);
    * the blended pair is fully re-validated; if it is not a real wedge the
      highest-confidence single-window candidate is used instead.
    """
    candidates = []
    for lookback in WEDGE_WINDOWS:
        win = window_slice(df, lookback, 30)
        if win is None:
            continue
        start, _end = win
        env = _wedge_envelopes(df, ctx, start, falling)
        if env is None:
            continue
        hit = _build_wedge_hit(
            df,
            env["eu"],
            env["el"],
            env["H"],
            env["L"],
            env["r2u"],
            env["r2l"],
            env["atr"],
            falling,
        )
        if hit is not None:
            candidates.append({"hit": hit, "env": env})
    if not candidates:
        return []
    if len(candidates) == 1:
        return [candidates[0]["hit"]]

    # Support: most recent valid lower-boundary start (tie -> higher confidence).
    support = max(
        candidates,
        key=lambda c: (c["env"]["el"]["x0"], c["hit"].confidence),
    )
    sup_x0 = int(support["env"]["el"]["x0"])
    # Resistance: upper-boundary start closest in calendar time to the support
    # start (bar counts mislead here — a holiday-heavy span can make an earlier
    # date fewer bars away than a later one).
    resistance = min(
        candidates,
        key=lambda c: (
            calendar_day_gap(df, c["env"]["eu"]["x0"], sup_x0),
            -c["hit"].confidence,
        ),
    )
    if support is resistance:
        return [support["hit"]]
    blended = _build_wedge_hit(
        df,
        resistance["env"]["eu"],
        support["env"]["el"],
        resistance["env"]["H"],
        support["env"]["L"],
        resistance["env"]["r2u"],
        support["env"]["r2l"],
        support["env"]["atr"],
        falling,
    )
    if blended is not None:
        return [blended]
    best = max(candidates, key=lambda c: c["hit"].confidence)
    return [best["hit"]]


def detect_falling_wedge(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Falling Wedge (bullish reversal).

    Support/resistance **envelopes** through the swing pivots: the upper
    (resistance) line is at/above every high and falls faster than the lower
    (support) line, so the two converge to the right while bounding price. Each
    boundary is drawn from its own earliest real pivot across a widened window
    (so the resistance starts on the actual high, not the recent overlap).
    Breakout is upward through the upper line; measured move = pattern high-low
    range, and ``end_pos`` reaches the breakout bar.
    """
    return _wedge_impl(df, ctx or {}, falling=True)


def detect_rising_wedge(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Rising Wedge (bearish reversal).

    The lower (support) line is at/below every low and rises faster than the
    upper line, so the two converge to the right while bounding price. Each
    boundary starts at its own real pivot; ``end_pos`` reaches the bar that
    breaks the lower boundary. Breakout is downward through the lower line;
    measured move = pattern high-low range.
    """
    return _wedge_impl(df, ctx or {}, falling=False)




def detect_diamond_bottom(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Diamond Bottom (bullish reversal).

    Volatility first *expands* (upper line rising, lower line falling) then
    *contracts* (converging), tracing a diamond. Each half is bounded by an upper
    and lower envelope drawn across the **full half span** (so the four lines are
    visible and form the lens). Breakout is upward through the right-hand
    descending upper envelope; measured move = widest envelope width.
    """
    ctx = ctx or {}
    win = window_slice(df, 130, 40)
    if win is None:
        return []
    start, end = win
    highs, lows = get_swings(df, ctx)
    H = pivots_in(highs, start)
    L = pivots_in(lows, start)
    if len(H) < 3 or len(L) < 3:
        return []
    mid = (start + end) // 2

    H1 = pivots_in(H, 0, mid - 1)
    L1 = pivots_in(L, 0, mid - 1)
    H2 = pivots_in(H, mid)
    L2 = pivots_in(L, mid)
    if len(H1) < 2 or len(L1) < 2 or len(H2) < 2 or len(L2) < 2:
        return []
    atr_val = F.atr_value(df)
    if atr_val <= 0:
        return []
    tol = envelope_tolerance(atr_val)
    eu1 = F.envelope_line(df, H1, "upper", tol)
    el1 = F.envelope_line(df, L1, "lower", tol)
    eu2 = F.envelope_line(df, H2, "upper", tol)
    el2 = F.envelope_line(df, L2, "lower", tol)
    if not all([eu1, el1, eu2, el2]):
        return []
    left_span = envelope_common_span(eu1, el1, 4)
    right_span = envelope_common_span(eu2, el2, 4)
    if left_span is None or right_span is None:
        return []
    lx0, lx1 = left_span
    rx0, rx1 = right_span
    if rx1 <= lx1:
        return []
    su1, iu1 = _bound(df, eu1["slope"], eu1["intercept"], lx0, lx1, "upper")
    sl1, il1 = _bound(df, el1["slope"], el1["intercept"], lx0, lx1, "lower")
    su2, iu2 = _bound(df, eu2["slope"], eu2["intercept"], rx0, rx1, "upper")
    sl2, il2 = _bound(df, el2["slope"], el2["intercept"], rx0, rx1, "lower")

    # left half: expanding (upper rises, lower falls).
    if not (su1 > 0 and sl1 < 0):
        return []
    w1_start = F.line_value(su1, iu1, lx0) - F.line_value(sl1, il1, lx0)
    w1_end = F.line_value(su1, iu1, lx1) - F.line_value(sl1, il1, lx1)
    if not (w1_end > w1_start):
        return []
    # right half: contracting (lines converge).
    w2_start = F.line_value(su2, iu2, rx0) - F.line_value(sl2, il2, rx0)
    w2_end = F.line_value(su2, iu2, rx1) - F.line_value(sl2, il2, rx1)
    if not (w2_start > 0 and w2_end > 0 and w2_end < w2_start * 0.85):
        return []
    if not (su2 < sl2):
        return []

    r2 = min(
        F.fit_pivot_line(H1)[2],
        F.fit_pivot_line(L1)[2],
        F.fit_pivot_line(H2)[2],
        F.fit_pivot_line(L2)[2],
    )
    if r2 < MIN_R2:
        return []

    left0 = min(eu1["x0"], el1["x0"])
    right1 = max(eu2["x1"], el2["x1"])
    lu_s, lu_i = _bound(df, eu1["slope"], eu1["intercept"], left0, mid, "upper")
    ll_s, ll_i = _bound(df, el1["slope"], el1["intercept"], left0, mid, "lower")
    ru_s, ru_i = _bound(df, eu2["slope"], eu2["intercept"], mid, right1, "upper")
    rl_s, rl_i = _bound(df, el2["slope"], el2["intercept"], mid, right1, "lower")

    br = _breakout_pos(df, ru_s, ru_i, "bullish", rx1)
    end_pos = br if br is not None else right1
    breakout = F.line_value(ru_s, ru_i, end_pos)
    hi, lo, _, _ = F.swing_extremes(df, start, right1)
    if not (breakout > lo):
        end_pos = right1
        breakout = F.line_value(ru_s, ru_i, end_pos)
        if not (breakout > lo):
            return []
    height = max(w1_end - w1_start, w2_start - w2_end, hi - lo)
    touches = F.count_touches(H2, ru_s, ru_i, atr_val) + F.count_touches(
        L2, rl_s, rl_i, atr_val
    )
    trendlines = [
        segment_points(df, left0, F.line_value(lu_s, lu_i, left0), mid, F.line_value(lu_s, lu_i, mid)),
        segment_points(df, left0, F.line_value(ll_s, ll_i, left0), mid, F.line_value(ll_s, ll_i, mid)),
        segment_points(df, mid, F.line_value(ru_s, ru_i, mid), right1, F.line_value(ru_s, ru_i, right1)),
        segment_points(df, mid, F.line_value(rl_s, rl_i, mid), right1, F.line_value(rl_s, rl_i, right1)),
    ]
    pivots = pivot_markers(df, H, L, left0, max(end_pos, right1))
    notes = (
        f"diamond bottom; expand {w1_start:.3g}->{w1_end:.3g}, "
        f"contract {w2_start:.3g}->{w2_end:.3g}"
    )
    return [
        make_hit(
            "diamond_bottom",
            df,
            start_pos=left0,
            end_pos=end_pos,
            breakout_level=breakout,
            opposite_extreme=lo,
            pattern_height=height,
            touches=touches,
            r2=r2,
            trendlines=trendlines,
            notes=notes,
            pivots=pivots,
        )
    ]




def _similarity_r2(a: float, b: float, mean_price: float, tol_pct: float = 4.0) -> float:
    """Geometry confidence for equal-level bottoms: 1.0 identical, ~0.5 at tol."""
    if mean_price <= 0:
        return 0.0
    sim_pct = abs(a - b) / mean_price * 100.0
    return float(max(0.0, min(1.0, 1.0 - 0.5 * sim_pct / tol_pct)))


def _double_bottom_impl(df: pd.DataFrame, ctx: dict, tol_pct: float = 4.0) -> list:
    win = window_slice(df, 130, 30)
    if win is None:
        return []
    start, end = win
    highs, lows = get_swings(df, ctx)
    H = pivots_in(highs, start)
    L = pivots_in(lows, start)
    if len(L) < 2 or len(H) < 1:
        return []
    two = sorted(sorted(L, key=lambda t: t[1])[:2], key=lambda t: t[0])
    a, b = two
    if b[0] - a[0] < 4:
        return []
    mean_price = mean_price_fn(df, start, end)
    if mean_price <= 0:
        return []
    sim_pct = abs(a[1] - b[1]) / mean_price * 100.0
    if sim_pct > tol_pct:
        return []
    # neckline = highest high across the two bottoms (a true upper envelope
    # over the drawn span, not just the max *pivot* between them).
    neck = float(df["high"].iloc[a[0] : b[0] + 1].max())
    base = min(a[1], b[1])
    depth = neck - base
    atr_val = F.atr_value(df)
    if depth <= max(0.5 * atr_val, 0.5):
        return []
    if float(df["close"].iloc[end]) < base + 0.35 * depth:
        return []
    r2 = _similarity_r2(a[1], b[1], mean_price, tol_pct)
    if r2 < 0.5:
        return []
    br = _breakout_pos(df, 0.0, neck, "bullish", b[0])
    end_pos = br if br is not None else b[0]
    trendlines = [
        flat_line_points(df, neck, a[0], b[0]),
        _bottom_line_points(df, [a, b], bound=True),
    ]
    pivots = pivot_markers(df, H, L, a[0], max(end_pos, b[0]))
    notes = f"double bottom; lows {a[1]:.4g}/{b[1]:.4g} ({sim_pct:.2f}% apart), neckline {neck:.4g}"
    return [
        make_hit(
            "double_bottom",
            df,
            start_pos=a[0],
            end_pos=end_pos,
            breakout_level=neck,
            opposite_extreme=base,
            pattern_height=depth,
            touches=2,
            r2=r2,
            trendlines=trendlines,
            notes=notes,
            pivots=pivots,
        )
    ]


def detect_double_bottom(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Double Bottom (bullish reversal).

    Two swing lows at (near) equal price with an intervening swing high
    (neckline). Similarity ``|p1-p2|/mean <= 4%``; neckline = highest high
    across the two bottoms (horizontal upper envelope = ``breakout_level``); a
    lower envelope connects the two bottom pivots. Measured move = neckline -
    base; breakout above the neckline and ``end_pos`` at that breakout bar.
    """
    return _double_bottom_impl(df, ctx or {})


def _w_leg_symmetry(left_leg: int, right_leg: int) -> float:
    larger = max(left_leg, right_leg)
    if larger <= 0:
        return 0.0
    return float(min(left_leg, right_leg)) / float(larger)


def detect_w_pattern(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """W Pattern (strict bullish double-bottom reversal).

    Two swing lows B1/B2 separated by <=4% of the window mean price bracket an
    intervening swing-high pivot P with at least 2 bars on each leg, so the
    paired span B1->B2 has a 4-bar minimum (two 2-bar inner legs). B1/B2 must
    be the true bottoms of the span (no lower low between them) and support
    must hold after B2 until breakout. The neckline is P's high, and P must be
    the highest high across ``[B1, B2]`` (so the neckline is a true upper
    envelope and the breakout level, never a spike outside the middle pivot).
    Both outer peaks (the high left of B1 and the high right of B2) must sit
    above the neckline, so the middle peak is lower than both sides. The
    left peak is the nearest local swing high near B1 and its leg must not
    undercut B1. Both bottoms must sit at least 55% of the depth below the
    neckline, B2's support must hold until the breakout, and that breakout
    must confirm within the horizon after B2.
    A prior descent of ~45% of the pattern depth is
    required into B1, the depth must clear the timeframe-aware floor
    (``max(0.5*ATR, 1.5% of mean price)`` on daily frames, lower on intraday;
    ``ctx['min_depth_pct']`` overrides), and the last close must hold above
    ``base + 0.35*depth``. The lower support
    segment is shifted to a true lower envelope through B1/B2. Breakout is the
    first close above the neckline at/after B2; measured move = neckline - base.
    """
    ctx = ctx or {}
    win = window_slice(df, 180, 40)
    if win is None:
        return []
    start, end = win
    highs, lows = get_swings(df, ctx)
    H = pivots_in(highs, start, end)
    L = pivots_in(lows, start, end)
    if len(L) < 2 or len(H) < 1:
        return []
    mean_price = mean_price_fn(df, start, end)
    if mean_price <= 0:
        return []
    atr_val = F.atr_value(df)
    high_s = df["high"]
    low_s = df["low"]
    close = df["close"].to_numpy(dtype=float, copy=False)
    close_end = float(close[end])

    best = None
    for i, b1 in enumerate(L):
        if b1[0] < start + 2:
            continue
        for b2 in L[i + 1 :]:
            # Two inner legs of >=2 bars each: 4 bars is the tightest valid W.
            if b2[0] - b1[0] < 4:
                continue
            sim_pct = abs(b1[1] - b2[1]) / mean_price * 100.0
            if sim_pct > 4.0:
                continue
            base = min(b1[1], b2[1])
            neck = float(high_s.iloc[b1[0] : b2[0] + 1].max())
            # B1/B2 must be the true bottoms of the span: an intervening low
            # below both invalidates the pair (it is a lower bottom, not a W).
            span_low = float(low_s.iloc[b1[0] : b2[0] + 1].min())
            if span_low < base * (1.0 - 1e-4):
                continue
            tolerance = max(SUPPORT_TOL_PCT * mean_price, 0.1 * atr_val)
            # Outer peaks bracket the middle one. The left anchor must be the
            # nearest local swing high above the neckline, near B1, and the
            # leg down to B1 must not undercut B1 (B1 is that leg's bottom).
            outer_span = max(
                OUTER_LEFT_MIN_BARS,
                OUTER_LEFT_SPAN_MULT * (b2[0] - b1[0]),
            )
            left_peaks = [
                p
                for p in H
                if p[0] < b1[0] and p[1] > neck and b1[0] - p[0] <= outer_span
            ]
            if not left_peaks:
                continue
            left_peak = max(left_peaks, key=lambda p: p[0])
            if (
                float(low_s.iloc[left_peak[0] : b1[0] + 1].min())
                < float(low_s.iloc[b1[0]]) - tolerance
            ):
                continue
            # A pair with no right side yet is incomplete, not a hit.
            if b2[0] >= end:
                continue
            if float(high_s.iloc[b2[0] + 1 : end + 1].max()) <= neck:
                continue
            depth = neck - base
            if depth <= _min_depth_floor(ctx, atr_val, mean_price):
                continue
            # Both bottoms must reach at least 55% of the depth below the
            # neckline; a shallow second bottom is not a paired W.
            higher_bottom = max(b1[1], b2[1])
            if neck - higher_bottom < PAIRED_MIN_FRAC * depth:
                continue
            side_frac = (neck - higher_bottom) / depth
            if b1[0] - start > 2:
                prior_high = float(high_s.iloc[start : b1[0] + 1].max())
                if prior_high < base + 0.45 * depth:
                    continue
            if close_end < base + 0.35 * depth:
                continue
            r2 = _similarity_r2(b1[1], b2[1], mean_price, 4.0)
            if r2 < 0.5:
                continue
            br_try = _breakout_pos(df, 0.0, neck, "bullish", b2[0])
            # A breakout that arrives long after B2 confirms a different,
            # later structure -- this candidate is expired, not confirmed.
            conf_bars = max(
                CONFIRM_MIN_BARS,
                CONFIRM_SPAN_MULT * (b2[0] - b1[0]),
            )
            if br_try is not None and br_try > b2[0] + conf_bars:
                continue
            hold_end = br_try if br_try is not None else end
            # Support must hold at B2 itself until the neckline breakout (or
            # the latest bar for a forming setup); any fresh lower low below
            # the second bottom invalidates this W.
            post_low = float(low_s.iloc[b2[0] : hold_end + 1].min())
            if post_low < b2[1] - tolerance:
                continue
            for p in H:
                if p[0] - b1[0] < 2 or b2[0] - p[0] < 2:
                    continue
                # The neckline is the central peak itself. A higher high
                # elsewhere in [B1, B2] is a spike, not the W's middle pivot,
                # and would inflate the drawn neckline.
                if p[1] < neck:
                    continue
                leg_l = p[0] - b1[0]
                leg_r = b2[0] - p[0]
                symmetry = _w_leg_symmetry(leg_l, leg_r)
                recency = (b2[0] - start) / max(1, end - start)
                # Rank by structural balance first (the shallower bottom's
                # fraction of depth) so a clean paired W beats a marginal
                # old pair; confidence still comes from make_hit on r2.
                key = (side_frac, r2, depth, symmetry, recency, b2[0])
                if best is None or key > best["key"]:
                    best = {
                        "key": key,
                        "b1": b1,
                        "b2": b2,
                        "p": p,
                        "neck": neck,
                        "base": base,
                        "depth": depth,
                        "side_frac": side_frac,
                        "r2": r2,
                        "sim_pct": sim_pct,
                        "leg_l": leg_l,
                        "leg_r": leg_r,
                    }
    if best is None:
        return []

    b1, b2, p = best["b1"], best["b2"], best["p"]
    neck = best["neck"]
    base = best["base"]
    depth = best["depth"]
    br = _breakout_pos(df, 0.0, neck, "bullish", b2[0])
    end_pos = br if br is not None else b2[0]
    trendlines = [
        flat_line_points(df, neck, b1[0], b2[0]),
        _bottom_line_points(df, [b1, b2], bound=True),
    ]
    pivots = [
        {"t": iso_ts(df.index[int(b1[0])]), "price": round(float(b1[1]), 4), "kind": "low"},
        {"t": iso_ts(df.index[int(p[0])]), "price": round(float(p[1]), 4), "kind": "high"},
        {"t": iso_ts(df.index[int(b2[0])]), "price": round(float(b2[1]), 4), "kind": "low"},
    ]
    notes = (
        f"W pattern; lows {b1[1]:.4g}/{b2[1]:.4g} "
        f"({best['sim_pct']:.2f}% apart), neckline {neck:.4g}, "
        f"legs {best['leg_l']}/{best['leg_r']} bars"
    )
    return [
        make_hit(
            "w_pattern",
            df,
            start_pos=b1[0],
            end_pos=end_pos,
            breakout_level=neck,
            opposite_extreme=base,
            pattern_height=depth,
            touches=3,
            r2=best["r2"],
            trendlines=trendlines,
            notes=notes,
            pivots=pivots,
        )
    ]


def detect_inverse_w(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Inverse W (strict bearish double-top / M reversal).

    Mirror of the W pattern using swing highs T1/T2 separated by <=4% of the
    window mean price, bracketing an intervening swing-low pivot P with at
    least 2 bars on each leg, so the paired span T1->T2 has a 4-bar minimum
    (two 2-bar inner legs). T1/T2 must be the true tops of the span (no
    higher high between them) and resistance must hold after T2 until
    breakdown. The neckline is P's low, and P must be the lowest low across
    ``[T1, T2]`` (a true lower envelope and the breakout level, never a wick
    outside the middle pivot). Both outer troughs (the low left of T1 and the
    low right of T2) must sit below the neckline, so the middle trough is
    higher than both sides. The left trough is the nearest local swing low
    near T1 and its leg must not exceed T1. Both tops must sit at least 55%
    of the depth above the neckline, T2's resistance must hold until the
    breakdown, and that breakdown must confirm within the horizon after T2.
    A prior rise of ~45% of the pattern depth is required into T1, the
    depth must clear the timeframe-aware floor (``max(0.5*ATR, 1.5% of mean
    price)`` on daily frames, lower on intraday; ``ctx['min_depth_pct']``
    overrides), and the last close
    must stay below ``top - 0.35*depth``. The upper resistance segment through
    T1/T2 is shifted to a true upper envelope. Breakout is the first close
    below the neckline at/after T2; measured move = top - neckline.
    """
    ctx = ctx or {}
    win = window_slice(df, 180, 40)
    if win is None:
        return []
    start, end = win
    highs, lows = get_swings(df, ctx)
    H = pivots_in(highs, start, end)
    L = pivots_in(lows, start, end)
    if len(H) < 2 or len(L) < 1:
        return []
    mean_price = mean_price_fn(df, start, end)
    if mean_price <= 0:
        return []
    atr_val = F.atr_value(df)
    high_s = df["high"]
    low_s = df["low"]
    close = df["close"].to_numpy(dtype=float, copy=False)
    close_end = float(close[end])

    best = None
    for i, t1 in enumerate(H):
        if t1[0] < start + 2:
            continue
        for t2 in H[i + 1 :]:
            # Two inner legs of >=2 bars each: 4 bars is the tightest valid M.
            if t2[0] - t1[0] < 4:
                continue
            sim_pct = abs(t1[1] - t2[1]) / mean_price * 100.0
            if sim_pct > 4.0:
                continue
            top = max(t1[1], t2[1])
            neck = float(low_s.iloc[t1[0] : t2[0] + 1].min())
            # T1/T2 must be the true tops of the span: an intervening higher
            # high invalidates the pair (it is a higher top, not an M).
            span_high = float(high_s.iloc[t1[0] : t2[0] + 1].max())
            if span_high > top * (1.0 + 1e-4):
                continue
            tolerance = max(SUPPORT_TOL_PCT * mean_price, 0.1 * atr_val)
            # Mirror of the W outer-peak rule: the left anchor must be the
            # nearest local swing low below the neckline, near T1, and the
            # leg up to T1 must not exceed T1 (T1 is that leg's top).
            outer_span = max(
                OUTER_LEFT_MIN_BARS,
                OUTER_LEFT_SPAN_MULT * (t2[0] - t1[0]),
            )
            left_troughs = [
                p
                for p in L
                if p[0] < t1[0] and p[1] < neck and t1[0] - p[0] <= outer_span
            ]
            if not left_troughs:
                continue
            left_trough = max(left_troughs, key=lambda p: p[0])
            if (
                float(high_s.iloc[left_trough[0] : t1[0] + 1].max())
                > float(high_s.iloc[t1[0]]) + tolerance
            ):
                continue
            if t2[0] >= end:
                continue
            if float(low_s.iloc[t2[0] + 1 : end + 1].min()) >= neck:
                continue
            depth = top - neck
            if depth <= _min_depth_floor(ctx, atr_val, mean_price):
                continue
            # Both tops must reach at least 55% of the depth above the
            # neckline; a shallow second top is not a paired M.
            lower_top = min(t1[1], t2[1])
            if lower_top - neck < PAIRED_MIN_FRAC * depth:
                continue
            side_frac = (lower_top - neck) / depth
            if t1[0] - start > 2:
                prior_low = float(low_s.iloc[start : t1[0] + 1].min())
                if prior_low > top - 0.45 * depth:
                    continue
            if close_end > top - 0.35 * depth:
                continue
            r2 = _similarity_r2(t1[1], t2[1], mean_price, 4.0)
            if r2 < 0.5:
                continue
            br_try = _breakout_pos(df, 0.0, neck, "bearish", t2[0])
            # A breakdown that arrives long after T2 confirms a different,
            # later structure -- this candidate is expired, not confirmed.
            conf_bars = max(
                CONFIRM_MIN_BARS,
                CONFIRM_SPAN_MULT * (t2[0] - t1[0]),
            )
            if br_try is not None and br_try > t2[0] + conf_bars:
                continue
            hold_end = br_try if br_try is not None else end
            # Resistance must hold at T2 itself until the neckline breakdown
            # (or the latest bar for a forming setup); any fresh higher high
            # above the second top kills this M.
            post_high = float(high_s.iloc[t2[0] : hold_end + 1].max())
            if post_high > t2[1] + tolerance:
                continue
            for p in L:
                if p[0] - t1[0] < 2 or t2[0] - p[0] < 2:
                    continue
                # Mirror of the W rule: the central trough itself sets the
                # neckline; a lower wick elsewhere is a spike, not the M.
                if p[1] > neck:
                    continue
                leg_l = p[0] - t1[0]
                leg_r = t2[0] - p[0]
                symmetry = _w_leg_symmetry(leg_l, leg_r)
                recency = (t2[0] - start) / max(1, end - start)
                # Rank by structural balance first (the shallower top's
                # fraction of depth), as for W.
                key = (side_frac, r2, depth, symmetry, recency, t2[0])
                if best is None or key > best["key"]:
                    best = {
                        "key": key,
                        "t1": t1,
                        "t2": t2,
                        "p": p,
                        "neck": neck,
                        "top": top,
                        "depth": depth,
                        "side_frac": side_frac,
                        "r2": r2,
                        "sim_pct": sim_pct,
                        "leg_l": leg_l,
                        "leg_r": leg_r,
                    }
    if best is None:
        return []

    t1, t2, p = best["t1"], best["t2"], best["p"]
    neck = best["neck"]
    top = best["top"]
    depth = best["depth"]
    br = _breakout_pos(df, 0.0, neck, "bearish", t2[0])
    end_pos = br if br is not None else t2[0]
    trendlines = [
        flat_line_points(df, neck, t1[0], t2[0]),
        _top_line_points(df, [t1, t2], bound=True),
    ]
    pivots = [
        {"t": iso_ts(df.index[int(t1[0])]), "price": round(float(t1[1]), 4), "kind": "high"},
        {"t": iso_ts(df.index[int(p[0])]), "price": round(float(p[1]), 4), "kind": "low"},
        {"t": iso_ts(df.index[int(t2[0])]), "price": round(float(t2[1]), 4), "kind": "high"},
    ]
    notes = (
        f"inverse W; tops {t1[1]:.4g}/{t2[1]:.4g} "
        f"({best['sim_pct']:.2f}% apart), neckline {neck:.4g}, "
        f"legs {best['leg_l']}/{best['leg_r']} bars"
    )
    return [
        make_hit(
            "inverse_w",
            df,
            start_pos=t1[0],
            end_pos=end_pos,
            breakout_level=neck,
            opposite_extreme=top,
            pattern_height=depth,
            touches=3,
            r2=best["r2"],
            trendlines=trendlines,
            notes=notes,
            pivots=pivots,
        )
    ]


def detect_triple_bottom(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Triple Bottom (bullish reversal).

    Three swing lows at near-equal price, each pair separated by a swing high.
    Neckline = highest high across the first..third bottom (horizontal upper
    envelope = ``breakout_level``); a polyline through the three bottom pivots
    draws the support. Measured move = neckline - lowest low; breakout above the
    neckline with ``end_pos`` at the breakout bar. Three touches raise quality.
    """
    ctx = ctx or {}
    win = window_slice(df, 150, 40)
    if win is None:
        return []
    start, end = win
    highs, lows = get_swings(df, ctx)
    H = pivots_in(highs, start)
    L = pivots_in(lows, start)
    if len(L) < 3 or len(H) < 2:
        return []
    three = sorted(sorted(L, key=lambda t: t[1])[:3], key=lambda t: t[0])
    (p1, v1), (p2, v2), (p3, v3) = three
    if p2 - p1 < 4 or p3 - p2 < 4:
        return []
    mean_price = mean_price_fn(df, start, end)
    if mean_price <= 0:
        return []
    vals = [v1, v2, v3]
    sim_pct = (max(vals) - min(vals)) / mean_price * 100.0
    if sim_pct > 4.5:
        return []
    # neckline = highest high across the full three-bottom span (upper envelope).
    neck = float(df["high"].iloc[p1 : p3 + 1].max())
    base = float(min(vals))
    depth = neck - base
    atr_val = F.atr_value(df)
    if depth <= max(0.5 * atr_val, 0.5):
        return []
    if float(df["close"].iloc[end]) < base + 0.35 * depth:
        return []
    r2 = min(_similarity_r2(v1, v2, mean_price), _similarity_r2(v2, v3, mean_price))
    if r2 < 0.5:
        return []
    br = _breakout_pos(df, 0.0, neck, "bullish", p3)
    end_pos = br if br is not None else p3
    trendlines = [
        flat_line_points(df, neck, p1, p3),
        _bottom_line_points(df, [(p1, v1), (p2, v2), (p3, v3)], bound=False),
    ]
    pivots = pivot_markers(df, H, L, p1, max(end_pos, p3))
    notes = f"triple bottom; lows {vals}, neckline {neck:.4g}, spread {sim_pct:.2f}%"
    return [
        make_hit(
            "triple_bottom",
            df,
            start_pos=p1,
            end_pos=end_pos,
            breakout_level=neck,
            opposite_extreme=base,
            pattern_height=depth,
            touches=3,
            r2=r2,
            trendlines=trendlines,
            notes=notes,
            pivots=pivots,
        )
    ]




def _hs_impl(df: pd.DataFrame, ctx: dict, inverse: bool) -> list:
    win = window_slice(df, 150, 40)
    if win is None:
        return []
    start, end = win
    all_highs, all_lows = get_swings(df, ctx)
    if inverse:
        primary = pivots_in(all_lows, start)
        secondary = pivots_in(all_highs, start)
    else:
        primary = pivots_in(all_highs, start)
        secondary = pivots_in(all_lows, start)
    if len(primary) < 3:
        return []
    # pick the three most prominent pivots (extreme price first) that are
    # position-separated; try each candidate left/right pair for the head.
    cand = sorted(primary, key=lambda t: t[1], reverse=not inverse)[:6]
    best = None
    mean_price = mean_price_fn(df, start, end)
    for h in cand:
        lefts = [p for p in cand if p[0] < h[0] - 3]
        rights = [p for p in cand if p[0] > h[0] + 3]
        if not lefts or not rights:
            continue
        left = max(lefts, key=lambda t: t[1]) if not inverse else min(lefts, key=lambda t: t[1])
        right = max(rights, key=lambda t: t[1]) if not inverse else min(rights, key=lambda t: t[1])
        if mean_price <= 0:
            continue
        shoulder_diff = abs(left[1] - right[1]) / mean_price
        head_prom = (h[1] - max(left[1], right[1])) if not inverse else (
            min(left[1], right[1]) - h[1]
        )
        score = head_prom / max(mean_price, 1e-9) - shoulder_diff
        if best is None or score > best[0]:
            best = (score, left, h, right, mean_price)
    if best is None:
        return []
    score, (pl, vl), (ph, vh), (pr, vr), mean_price = best
    if score <= 0:
        return []
    if abs(vl - vr) / mean_price > 0.05:
        return []

    neck_pts = pivots_in(secondary, pl + 1, pr - 1)
    if len(neck_pts) < 2:
        return []
    atr_val = F.atr_value(df)
    if atr_val <= 0:
        return []
    side = "upper" if inverse else "lower"
    env = F.envelope_line(df, neck_pts, side, envelope_tolerance(atr_val))
    if env is None:
        return []
    nx0 = max(int(env["x0"]), pl)
    nx1 = int(pr)
    if nx1 - nx0 < 3:
        return []
    ns, ni = _bound(df, env["slope"], env["intercept"], nx0, nx1, side)

    breakout = F.line_value(ns, ni, nx1)
    if inverse:
        base = min(vl, vh, vr)
        height = breakout - base
        if height <= max(0.4 * atr_val, 0.4):
            return []
        if float(df["close"].iloc[end]) < base + 0.35 * height:
            return []
        opposite = base
        r2 = max(0.0, 1.0 - (breakout - min(vl, vr)) / max(height, 1e-9))
    else:
        top = max(vl, vh, vr)
        height = top - breakout
        if height <= max(0.4 * atr_val, 0.4):
            return []
        if float(df["close"].iloc[end]) > top - 0.35 * height:
            return []
        opposite = top
        r2 = max(0.0, 1.0 - (max(vl, vr) - breakout) / max(height, 1e-9))
    r2 = float(min(1.0, max(0.45, r2)))
    pid = "inverse_head_shoulders" if inverse else "head_shoulders"
    notes = (
        f"{'inverse ' if inverse else ''}H&S; shoulders {vl:.4g}/{vr:.4g}, "
        f"head {vh:.4g}, neckline {breakout:.4g}"
    )
    pivots = pivot_markers(df, all_highs, all_lows, min(pl, ph, pr), pr)
    return [
        make_hit(
            pid,
            df,
            start_pos=min(pl, ph, pr),
            end_pos=pr,
            breakout_level=breakout,
            opposite_extreme=opposite,
            pattern_height=height,
            touches=3,
            r2=r2,
            trendlines=[segment_points(df, nx0, F.line_value(ns, ni, nx0), nx1, breakout)],
            notes=notes,
            pivots=pivots,
        )
    ]


def detect_head_shoulders(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Head & Shoulders (bearish reversal).

    Three swing highs: middle (head) higher than two similar shoulders; the
    neckline is a *support envelope* at/below every low between the shoulders
    (fitted through the trough pivots, then shifted so it never sits inside
    price). Breakout is downward through the neckline; measured move = head -
    neckline. The shoulder and head pivots are emitted for on-chart markers.
    """
    return _hs_impl(df, ctx or {}, inverse=False)


def detect_inverse_head_shoulders(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Inverse Head & Shoulders (bullish reversal).

    Mirror of H&S using lows: the neckline is a *resistance envelope* at/above
    every high between the shoulders (not an average through price); breakout is
    upward through it. The shoulder and head pivots are emitted for markers.
    """
    return _hs_impl(df, ctx or {}, inverse=True)




def _poly_cup(df: pd.DataFrame, start: int, end: int):
    y = df["close"].iloc[start : end + 1].to_numpy(dtype=float)
    if len(y) < 15:
        return None
    fitted, coeffs, r2, vertex = F.quadratic_fit(y)
    if len(coeffs) < 3:
        return None
    return {
        "a": float(coeffs[0]),
        "vertex": vertex,
        "r2": r2,
        "fitted": fitted,
        "n": len(y),
        "y": y,
    }


def detect_rounding_bottom(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Rounding Bottom (bullish reversal).

    A concave-up (``a > 0``) quadratic fit of close with its vertex in the middle
    third of the window; both rims rise above the fitted trough. The breakout
    guide is a horizontal *resistance envelope* at the window's highest high (so
    it sits at the same level as ``breakout_level`` and never cuts through the
    candles); the fitted U is drawn alongside it. Measured move = rim - fitted
    trough.
    """
    ctx = ctx or {}
    win = window_slice(df, 130, 40)
    if win is None:
        return []
    start, end = win
    cup = _poly_cup(df, start, end)
    if cup is None:
        return []
    if cup["a"] <= 0:
        return []
    n = cup["n"]
    if not (0.2 * n <= cup["vertex"] <= 0.8 * n):
        return []
    if cup["r2"] < 0.55:
        return []
    fitted = cup["fitted"]
    trough = float(fitted.min())
    hi, lo, _, _ = F.swing_extremes(df, start, end)
    rim = float(hi)
    atr_val = F.atr_value(df)
    depth = rim - trough
    if depth <= max(0.6 * atr_val, 0.6):
        return []
    if rim <= trough:
        return []
    if float(df["close"].iloc[end]) < trough + 0.45 * (rim - trough):
        return []
    highs, lows = get_swings(df, ctx)
    H = pivots_in(highs, start)
    L = pivots_in(lows, start)
    touches = 2
    notes = f"rounding bottom; trough {trough:.4g}, rim {rim:.4g}, R2 {cup['r2']:.2f}"
    return [
        make_hit(
            "rounding_bottom",
            df,
            start_pos=start,
            end_pos=end,
            breakout_level=rim,
            opposite_extreme=lo,
            pattern_height=depth,
            touches=touches,
            r2=cup["r2"],
            # Rim first so it renders as the upper (resistance) envelope; the
            # fitted U is drawn as the lower guide.
            trendlines=[
                flat_line_points(df, rim, start, end),
                curve_points(df, start, fitted),
            ],
            notes=notes,
            pivots=pivot_markers(df, H, L, start, end),
        )
    ]



def detect_triple_top(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Triple Top (bearish reversal).

    Three swing highs within 4.5% of the window mean price, separated by at
    least 4 bars each and bracketing two intervening trough pivots. The highs
    must be the true tops of the full span (no higher intervening high),
    mirroring the inverse-W safeguard. Neckline = lowest low across the
    first..third top (a true horizontal lower envelope and ``breakout_level``);
    a polyline through the three tops draws resistance. Measured move = top -
    neckline, breakout is downward through the neckline at/after the third top,
    and the stop is capped above the highest top by the shared ATR helper.
    """
    ctx = ctx or {}
    win = window_slice(df, 150, 40)
    if win is None:
        return []
    start, end = win
    highs, lows = get_swings(df, ctx)
    H = pivots_in(highs, start)
    L = pivots_in(lows, start)
    if len(H) < 3 or len(L) < 2:
        return []
    three = sorted(
        sorted(H, key=lambda t: t[1], reverse=True)[:3], key=lambda t: t[0]
    )
    (p1, v1), (p2, v2), (p3, v3) = three
    if p2 - p1 < 4 or p3 - p2 < 4:
        return []
    mean_price = mean_price_fn(df, start, end)
    if mean_price <= 0:
        return []
    vals = [v1, v2, v3]
    sim_pct = (max(vals) - min(vals)) / mean_price * 100.0
    if sim_pct > 4.5:
        return []
    top = float(max(vals))
    # The three selected highs must be the true tops of the span; a higher
    # intervening high invalidates the triple top instead of being ignored.
    span_high = float(df["high"].iloc[p1 : p3 + 1].max())
    if span_high > top * (1.0 + 1e-4):
        return []
    # Require one intervening trough pivot between each adjacent pair of tops.
    if not any(p1 < lp[0] < p2 for lp in L):
        return []
    if not any(p2 < lp[0] < p3 for lp in L):
        return []
    neck = float(df["low"].iloc[p1 : p3 + 1].min())
    depth = top - neck
    atr_val = F.atr_value(df)
    if depth <= max(0.5 * atr_val, 0.5):
        return []
    if float(df["close"].iloc[end]) > top - 0.35 * depth:
        return []
    r2 = min(_similarity_r2(v1, v2, mean_price), _similarity_r2(v2, v3, mean_price))
    if r2 < 0.5:
        return []
    br = _breakout_pos(df, 0.0, neck, "bearish", p3)
    end_pos = br if br is not None else p3
    trendlines = [
        flat_line_points(df, neck, p1, p3),
        _top_line_points(df, [(p1, v1), (p2, v2), (p3, v3)], bound=False),
    ]
    pivots = pivot_markers(df, H, L, p1, max(end_pos, p3))
    notes = f"triple top; highs {vals}, neckline {neck:.4g}, spread {sim_pct:.2f}%"
    return [
        make_hit(
            "triple_top",
            df,
            start_pos=p1,
            end_pos=end_pos,
            breakout_level=neck,
            opposite_extreme=top,
            pattern_height=depth,
            touches=3,
            r2=r2,
            trendlines=trendlines,
            notes=notes,
            pivots=pivots,
        )
    ]


def detect_diamond_top(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Diamond Top (bearish reversal).

    Mirror of Diamond Bottom: volatility first *expands* (upper boundary rising,
    lower boundary falling) then *contracts* (converging) across two halves,
    tracing a diamond lens. Four envelope lines bound the two halves so none cut
    candles. Breakdown is a close below the right-hand descending lower envelope
    (the neckline / ``breakout_level``); measured move = the widest lens width
    (at least the full high-low range), and the stop is capped above the high.
    """
    ctx = ctx or {}
    win = window_slice(df, 130, 40)
    if win is None:
        return []
    start, end = win
    highs, lows = get_swings(df, ctx)
    H = pivots_in(highs, start)
    L = pivots_in(lows, start)
    if len(H) < 3 or len(L) < 3:
        return []
    mid = (start + end) // 2
    H1 = pivots_in(H, 0, mid - 1)
    L1 = pivots_in(L, 0, mid - 1)
    H2 = pivots_in(H, mid)
    L2 = pivots_in(L, mid)
    if len(H1) < 2 or len(L1) < 2 or len(H2) < 2 or len(L2) < 2:
        return []
    atr_val = F.atr_value(df)
    if atr_val <= 0:
        return []
    tol = envelope_tolerance(atr_val)
    eu1 = F.envelope_line(df, H1, "upper", tol)
    el1 = F.envelope_line(df, L1, "lower", tol)
    eu2 = F.envelope_line(df, H2, "upper", tol)
    el2 = F.envelope_line(df, L2, "lower", tol)
    if not all([eu1, el1, eu2, el2]):
        return []
    left_span = envelope_common_span(eu1, el1, 4)
    right_span = envelope_common_span(eu2, el2, 4)
    if left_span is None or right_span is None:
        return []
    lx0, lx1 = left_span
    rx0, rx1 = right_span
    if rx1 <= lx1:
        return []
    su1, iu1 = _bound(df, eu1["slope"], eu1["intercept"], lx0, lx1, "upper")
    sl1, il1 = _bound(df, el1["slope"], el1["intercept"], lx0, lx1, "lower")
    su2, iu2 = _bound(df, eu2["slope"], eu2["intercept"], rx0, rx1, "upper")
    sl2, il2 = _bound(df, el2["slope"], el2["intercept"], rx0, rx1, "lower")

    # left half: expanding (upper rises, lower falls).
    if not (su1 > 0 and sl1 < 0):
        return []
    w1_start = F.line_value(su1, iu1, lx0) - F.line_value(sl1, il1, lx0)
    w1_end = F.line_value(su1, iu1, lx1) - F.line_value(sl1, il1, lx1)
    if not (w1_end > w1_start):
        return []
    # right half: contracting (lines converge).
    w2_start = F.line_value(su2, iu2, rx0) - F.line_value(sl2, il2, rx0)
    w2_end = F.line_value(su2, iu2, rx1) - F.line_value(sl2, il2, rx1)
    if not (w2_start > 0 and w2_end > 0 and w2_end < w2_start * 0.85):
        return []
    if not (su2 < sl2):
        return []

    r2 = min(
        F.fit_pivot_line(H1)[2],
        F.fit_pivot_line(L1)[2],
        F.fit_pivot_line(H2)[2],
        F.fit_pivot_line(L2)[2],
    )
    if r2 < MIN_R2:
        return []

    left0 = min(eu1["x0"], el1["x0"])
    right1 = max(eu2["x1"], el2["x1"])
    lu_s, lu_i = _bound(df, eu1["slope"], eu1["intercept"], left0, mid, "upper")
    ll_s, ll_i = _bound(df, el1["slope"], el1["intercept"], left0, mid, "lower")
    ru_s, ru_i = _bound(df, eu2["slope"], eu2["intercept"], mid, right1, "upper")
    rl_s, rl_i = _bound(df, el2["slope"], el2["intercept"], mid, right1, "lower")

    # Breakdown is below the right-hand lower envelope (the neckline).
    br = _breakout_pos(df, rl_s, rl_i, "bearish", rx1)
    end_pos = br if br is not None else right1
    breakout = F.line_value(rl_s, rl_i, end_pos)
    hi, lo, _, _ = F.swing_extremes(df, start, right1)
    if not (breakout < hi):
        end_pos = right1
        breakout = F.line_value(rl_s, rl_i, end_pos)
        if not (breakout < hi):
            return []
    height = max(w1_end - w1_start, w2_start - w2_end, hi - lo)
    touches = F.count_touches(H2, ru_s, ru_i, atr_val) + F.count_touches(
        L2, rl_s, rl_i, atr_val
    )
    trendlines = [
        segment_points(df, left0, F.line_value(lu_s, lu_i, left0), mid, F.line_value(lu_s, lu_i, mid)),
        segment_points(df, left0, F.line_value(ll_s, ll_i, left0), mid, F.line_value(ll_s, ll_i, mid)),
        segment_points(df, mid, F.line_value(ru_s, ru_i, mid), right1, F.line_value(ru_s, ru_i, right1)),
        segment_points(df, mid, F.line_value(rl_s, rl_i, mid), right1, F.line_value(rl_s, rl_i, right1)),
    ]
    pivots = pivot_markers(df, H, L, left0, max(end_pos, right1))
    notes = (
        f"diamond top; expand {w1_start:.3g}->{w1_end:.3g}, "
        f"contract {w2_start:.3g}->{w2_end:.3g}"
    )
    return [
        make_hit(
            "diamond_top",
            df,
            start_pos=left0,
            end_pos=end_pos,
            breakout_level=breakout,
            opposite_extreme=hi,
            pattern_height=height,
            touches=touches,
            r2=r2,
            trendlines=trendlines,
            notes=notes,
            pivots=pivots,
        )
    ]


def _bounded_segment(
    df: pd.DataFrame, x0: int, q0: float, x1: int, q1: float, side: str
) -> list[dict]:
    """Straight segment through two anchors shifted to a true ``side`` envelope."""
    if x1 <= x0:
        return []
    slope = (q1 - q0) / (x1 - x0)
    intercept = q0 - slope * x0
    slope, intercept = _bound(df, slope, intercept, x0, x1, side)
    return segment_points(
        df, x0, F.line_value(slope, intercept, x0), x1, F.line_value(slope, intercept, x1)
    )


def _v_reversal_impl(df: pd.DataFrame, ctx: dict, bullish: bool) -> list:
    win = window_slice(df, 120, 30)
    if win is None:
        return []
    start, end = win
    highs, lows = get_swings(df, ctx)
    H = pivots_in(highs, start, end)
    L = pivots_in(lows, start, end)
    primary = L if bullish else H
    if not primary:
        return []
    high_s = df["high"]
    low_s = df["low"]
    high_v = high_s.to_numpy(dtype=float, copy=False)
    low_v = low_s.to_numpy(dtype=float, copy=False)
    mean_price = mean_price_fn(df, start, end)
    if mean_price <= 0:
        return []
    atr_val = F.atr_value(df)
    if atr_val <= 0:
        return []

    best = None
    for px, pq in primary:
        if px <= start + 1:
            continue
        leg_lo = max(start, px - 20)
        if bullish:
            seg = high_v[leg_lo:px]
            if seg.size == 0:
                continue
            x_leg = leg_lo + int(seg.argmax())
            leg_extreme = float(seg.max())
            leg_bars = px - x_leg
            if leg_bars < 2 or leg_bars > 20 or leg_extreme <= 0:
                continue
            leg_pct = (leg_extreme - pq) / leg_extreme * 100.0
            if leg_pct < 8.0:
                continue
            leg_height = leg_extreme - pq
            # Single extreme pivot: no lower low on the descent or immediate
            # reversal window (within a small ATR slack).
            if float(low_v[x_leg : px + 1].min()) < pq - 0.25 * atr_val:
                continue
            rev_end = min(end, px + 15)
            if rev_end <= px:
                continue
            post_extreme = float(high_v[px + 1 : rev_end + 1].max())
            if float(low_v[px + 1 : rev_end + 1].min()) < pq - 0.25 * atr_val:
                continue
            level = pq + 0.5 * leg_height
            if post_extreme < level:
                continue
            overshoot = (post_extreme - pq) / max(leg_height, 1e-9)
        else:
            seg = low_v[leg_lo:px]
            if seg.size == 0:
                continue
            x_leg = leg_lo + int(seg.argmin())
            leg_extreme = float(seg.min())
            leg_bars = px - x_leg
            if leg_bars < 2 or leg_bars > 20 or leg_extreme <= 0:
                continue
            leg_pct = (pq - leg_extreme) / leg_extreme * 100.0
            if leg_pct < 8.0:
                continue
            leg_height = pq - leg_extreme
            if float(high_v[x_leg : px + 1].max()) > pq + 0.25 * atr_val:
                continue
            rev_end = min(end, px + 15)
            if rev_end <= px:
                continue
            post_extreme = float(low_v[px + 1 : rev_end + 1].min())
            if float(high_v[px + 1 : rev_end + 1].max()) > pq + 0.25 * atr_val:
                continue
            level = pq - 0.5 * leg_height
            if post_extreme > level:
                continue
            overshoot = (pq - post_extreme) / max(leg_height, 1e-9)
        steep_score = min(1.0, max(0.0, (leg_pct - 8.0) / 7.0))
        retrace_score = min(1.0, overshoot)
        recency = (px - start) / max(1, end - start)
        score = 0.45 * steep_score + 0.35 * retrace_score + 0.2 * recency
        key = (score, leg_pct, overshoot, px)
        if best is None or key > best["key"]:
            best = {
                "key": key,
                "pivot_pos": px,
                "pivot_price": float(pq),
                "x_leg": int(x_leg),
                "leg_extreme": float(leg_extreme),
                "leg_bars": int(leg_bars),
                "leg_pct": float(leg_pct),
                "leg_height": float(leg_height),
                "level": float(level),
                "rev_end": int(rev_end),
                "post_extreme": float(post_extreme),
                "overshoot": float(overshoot),
                "steep_score": steep_score,
                "retrace_score": retrace_score,
            }
    if best is None:
        return []

    px = best["pivot_pos"]
    pq = best["pivot_price"]
    x_leg = best["x_leg"]
    level = best["level"]
    leg_height = best["leg_height"]
    rev_end = best["rev_end"]
    direction = "bullish" if bullish else "bearish"
    br = _breakout_pos(df, 0.0, level, direction, px)
    end_pos = br if br is not None else rev_end
    draw_end = max(end_pos, px + 1)
    draw_end = min(draw_end, len(df) - 1)

    if bullish:
        leg_line = _bounded_segment(df, x_leg, best["leg_extreme"], px, pq, "upper")
        q_end = float(low_v[draw_end])
        rev_line = _bounded_segment(df, px, pq, draw_end, q_end, "lower")
        pivots = [
            {"t": iso_ts(df.index[x_leg]), "price": round(float(best["leg_extreme"]), 4), "kind": "high"},
            {"t": iso_ts(df.index[px]), "price": round(float(pq), 4), "kind": "low"},
        ]
        opposite = pq - atr_val
        pid = "v_bottom"
        notes = (
            f"V bottom; leg -{best['leg_pct']:.2f}% over {best['leg_bars']} bars, "
            f"50% retrace level {level:.4g}, overshoot {best['overshoot']:.2f}x"
        )
    else:
        leg_line = _bounded_segment(df, x_leg, best["leg_extreme"], px, pq, "lower")
        q_end = float(high_v[draw_end])
        rev_line = _bounded_segment(df, px, pq, draw_end, q_end, "upper")
        pivots = [
            {"t": iso_ts(df.index[x_leg]), "price": round(float(best["leg_extreme"]), 4), "kind": "low"},
            {"t": iso_ts(df.index[px]), "price": round(float(pq), 4), "kind": "high"},
        ]
        opposite = pq + atr_val
        pid = "v_top"
        notes = (
            f"V top; leg +{best['leg_pct']:.2f}% over {best['leg_bars']} bars, "
            f"50% retrace level {level:.4g}, overshoot {best['overshoot']:.2f}x"
        )

    r2 = float(
        max(
            0.5,
            min(1.0, 0.5 + 0.3 * best["retrace_score"] + 0.2 * best["steep_score"]),
        )
    )
    trendlines = [line for line in (leg_line, rev_line) if line]
    return [
        make_hit(
            pid,
            df,
            start_pos=x_leg,
            end_pos=end_pos,
            breakout_level=level,
            opposite_extreme=opposite,
            pattern_height=leg_height,
            touches=2,
            r2=r2,
            trendlines=trendlines,
            notes=notes,
            pivots=pivots,
        )
    ]


def detect_v_bottom(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """V Bottom (bullish reversal).

    A steep descent of >=8% into a single extreme swing low within <=20 bars,
    followed by a sharp reversal that reclaims at least 50% of the leg within
    <=15 bars of the pivot (measured on candle highs). The chosen breakout level
    is the **50% retracement level** of the leg; a close above it confirms the
    reversal. Target = leg height projected above the breakout; the raw stop is
    one ATR beyond the pivot low (capped by the shared ATR helper). Pivots mark
    the pre-leg high and the V low.
    """
    return _v_reversal_impl(df, ctx or {}, bullish=True)


def detect_v_top(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """V Top (bearish reversal).

    Mirror of V Bottom: a steep ascent of >=8% into a single extreme swing high
    within <=20 bars, followed by a sharp reversal that retraces at least 50% of
    the leg within <=15 bars of the pivot (measured on candle lows). The chosen
    breakout level is the **50% retracement level** of the leg; a close below it
    confirms the breakdown. Target = leg height projected below the breakout; the
    raw stop is one ATR beyond the pivot high (capped by the shared ATR helper).
    Pivots mark the pre-leg low and the V high.
    """
    return _v_reversal_impl(df, ctx or {}, bullish=False)


def _one_two_three_impl(df: pd.DataFrame, ctx: dict, bullish: bool) -> list:
    win = window_slice(df, 150, 40)
    if win is None:
        return []
    start, end = win
    highs, lows = get_swings(df, ctx)
    H = pivots_in(highs, start, end)
    L = pivots_in(lows, start, end)
    primary = L if bullish else H
    secondary = H if bullish else L
    if len(primary) < 2 or len(secondary) < 1:
        return []
    mean_price = mean_price_fn(df, start, end)
    if mean_price <= 0:
        return []
    atr_val = F.atr_value(df)
    if atr_val <= 0:
        return []
    high_s = df["high"]
    low_s = df["low"]
    high_v = high_s.to_numpy(dtype=float, copy=False)
    low_v = low_s.to_numpy(dtype=float, copy=False)
    best = None
    for p1 in primary:
        if p1[0] <= start + 1:
            continue
        if bullish:
            prior_extreme = float(high_v[start : p1[0] + 1].max())
            if prior_extreme <= p1[1]:
                continue
        else:
            prior_extreme = float(low_v[start : p1[0] + 1].min())
            if prior_extreme >= p1[1]:
                continue
        for p2 in secondary:
            if p2[0] - p1[0] < 3:
                continue
            if bullish:
                if p2[1] <= p1[1]:
                    continue
                depth = p2[1] - p1[1]
            else:
                if p2[1] >= p1[1]:
                    continue
                depth = p1[1] - p2[1]
            if depth <= _min_depth_floor(ctx, atr_val, mean_price):
                continue
            # Point 2 must be the true reaction extreme between points 1 and 3.
            for p3 in primary:
                if p3[0] - p2[0] < 3:
                    continue
                if bullish:
                    # Point 3 is a higher low that does not undercut point 1,
                    # and remains below point 2.
                    if p3[1] <= p1[1] or p3[1] >= p2[1]:
                        continue
                    if float(low_v[p1[0] : p3[0] + 1].min()) < p1[1] * (1.0 - 1e-4):
                        continue
                    if float(high_v[p1[0] : p3[0] + 1].max()) > p2[1] * (1.0 + 1e-4):
                        continue
                    retrace = (p2[1] - p3[1]) / depth
                    level = float(p2[1])
                else:
                    # Point 3 is a lower high that does not exceed point 1.
                    if p3[1] >= p1[1] or p3[1] <= p2[1]:
                        continue
                    if float(high_v[p1[0] : p3[0] + 1].max()) > p1[1] * (1.0 + 1e-4):
                        continue
                    if float(low_v[p1[0] : p3[0] + 1].min()) < p2[1] * (1.0 - 1e-4):
                        continue
                    retrace = (p3[1] - p2[1]) / depth
                    level = float(p2[1])
                symmetry = max(0.0, min(1.0, 1.0 - abs(retrace - 0.5) * 2.0))
                recency = (p3[0] - start) / max(1, end - start)
                depth_score = min(1.0, depth / max(mean_price, 1e-9) / 0.06)
                score = 0.45 * symmetry + 0.35 * depth_score + 0.2 * recency
                key = (score, symmetry, depth, p3[0])
                if best is None or key > best["key"]:
                    best = {
                        "key": key,
                        "p1": p1,
                        "p2": p2,
                        "p3": p3,
                        "level": level,
                        "depth": float(depth),
                        "retrace": float(retrace),
                        "symmetry": float(symmetry),
                        "depth_score": float(depth_score),
                    }
    if best is None:
        return []

    p1, p2, p3 = best["p1"], best["p2"], best["p3"]
    level = best["level"]
    depth = best["depth"]
    direction = "bullish" if bullish else "bearish"
    br = _breakout_pos(df, 0.0, level, direction, p3[0])
    end_pos = br if br is not None else p3[0]
    if bullish:
        trendlines = [
            flat_line_points(df, level, p2[0], p3[0]),
            _bottom_line_points(df, [p1, p3], bound=True),
        ]
        pivots = [
            {"t": iso_ts(df.index[int(p1[0])]), "price": round(float(p1[1]), 4), "kind": "low"},
            {"t": iso_ts(df.index[int(p2[0])]), "price": round(float(p2[1]), 4), "kind": "high"},
            {"t": iso_ts(df.index[int(p3[0])]), "price": round(float(p3[1]), 4), "kind": "low"},
        ]
        pid = "one_two_three_reversal"
        notes = (
            f"1-2-3 bottom; P1 {p1[1]:.4g}, P2 {p2[1]:.4g}, P3 {p3[1]:.4g}, "
            f"confirm above {level:.4g}"
        )
    else:
        trendlines = [
            flat_line_points(df, level, p2[0], p3[0]),
            _top_line_points(df, [p1, p3], bound=True),
        ]
        pivots = [
            {"t": iso_ts(df.index[int(p1[0])]), "price": round(float(p1[1]), 4), "kind": "high"},
            {"t": iso_ts(df.index[int(p2[0])]), "price": round(float(p2[1]), 4), "kind": "low"},
            {"t": iso_ts(df.index[int(p3[0])]), "price": round(float(p3[1]), 4), "kind": "high"},
        ]
        pid = "one_two_three_reversal"
        notes = (
            f"1-2-3 top; P1 {p1[1]:.4g}, P2 {p2[1]:.4g}, P3 {p3[1]:.4g}, "
            f"confirm below {level:.4g}"
        )
    r2 = float(max(0.5, min(1.0, 0.6 + 0.4 * best["symmetry"])))
    return [
        make_hit(
            pid,
            df,
            start_pos=int(p1[0]),
            end_pos=int(end_pos),
            breakout_level=level,
            opposite_extreme=float(p1[1]),
            pattern_height=depth,
            touches=3,
            r2=r2,
            trendlines=trendlines,
            notes=notes,
            pivots=pivots,
            direction=direction,
        )
    ]


def detect_one_two_three_reversal(
    df: pd.DataFrame, ctx: dict | None = None
) -> list:
    """1-2-3 Reversal (bullish bottom and bearish top variants).

    Classic 1-2-3 structure. Bottom variant: a prior decline into point 1 (the
    extreme swing low), a reaction rally to point 2 (the highest high of the
    span, which caps resistance), and a higher-low pullback to point 3 that
    stays above point 1. Top variant mirrors it: point 1 is the extreme high,
    point 2 the lowest reaction low, and point 3 a lower high below point 1
    that does not undercut point 2. Confirmation is a close beyond the point-2
    level (above its high for the bottom, below its low for the top). The
    point-2 level is drawn as the horizontal breakout envelope and points 1/3
    are joined by the opposite bounded envelope. Measured move = point 1 to
    point 2 distance. The catalog direction is neutral and each hit carries its
    variant direction explicitly.
    """
    ctx = ctx or {}
    hits = _one_two_three_impl(df, ctx, bullish=True)
    hits.extend(_one_two_three_impl(df, ctx, bullish=False))
    return hits


register("falling_wedge", detect_falling_wedge)
register("rising_wedge", detect_rising_wedge)
register("diamond_bottom", detect_diamond_bottom)
register("triple_bottom", detect_triple_bottom)
register("double_bottom", detect_double_bottom)
register("w_pattern", detect_w_pattern)
register("inverse_w", detect_inverse_w)
register("head_shoulders", detect_head_shoulders)
register("inverse_head_shoulders", detect_inverse_head_shoulders)
register("rounding_bottom", detect_rounding_bottom)

register("triple_top", detect_triple_top)
register("diamond_top", detect_diamond_top)
register("v_bottom", detect_v_bottom)
register("v_top", detect_v_top)
register("one_two_three_reversal", detect_one_two_three_reversal)
