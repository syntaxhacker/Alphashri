"""Harmonic pattern detectors: ABCD, Gartley, Bat, Butterfly and Crab.

Each detector is a pure ``detect(df, ctx) -> list[PatternHit]`` function over a
normalised OHLCV frame.  A small self-contained zigzag extracts confirmed swing
pivots over the trailing :data:`LOOKBACK` bars; the most recent pivots are then
matched against the classic Fibonacci ratio rules.

Zigzag parameters
-----------------
* Trailing window: :data:`LOOKBACK` = 200 bars, minimum :data:`MIN_BARS` = 50
  (matches ``PATTERN_MIN_BARS`` in ``common.py``).
* Reversal threshold: ``max(2.5% of the local swing midpoint, 0.5 * ATR(14))``.
  Pivots use real candle extremes (``high`` at swing highs, ``low`` at swing
  lows) while reversals are measured between those extremes, so noisy wicks do
  not create extra pivots.
* The current unconfirmed extreme is appended as a provisional final pivot, so
  a pattern whose D leg has just completed is still visible.  A provisional
  pivot is also what allows a "forming" hit to be projected from X/A/B/C.

Ratio rules (XABCD; bullish and bearish are exact mirrors)
----------------------------------------------------------
``XA = |A - X|``.  ``B/XA`` is B's retracement of XA, ``C/AB`` is C's
retracement of AB, and ``D/XA`` is D's retracement/extension of XA measured
from A (``> 1`` means beyond X).

* ABCD (implicit X, 4 pivots A,B,C,D): ``BC/AB`` in
  ``[0.382, 0.886]`` and ``CD/AB`` in ``[0.80, 1.20]`` (AB ≈ CD ±20%).
* Gartley:  ``B/XA = 0.618 ± 0.05``, ``C/AB`` in ``[0.382, 0.886]``,
  ``D/XA = 0.786 ± 0.05``.
* Bat:      ``B/XA`` in ``[0.382, 0.500]``, ``C/AB`` in ``[0.382, 0.886]``,
  ``D/XA = 0.886 ± 0.05``.
* Butterfly:``B/XA = 0.786 ± 0.05``, ``C/AB`` in ``[0.382, 0.886]``,
  ``D/XA = 1.270 ± 0.08``.
* Crab:     ``B/XA`` in ``[0.382, 0.618]``, ``C/AB`` in ``[0.382, 0.886]``,
  ``D/XA = 1.618 ± 0.08``.

Direction comes from the final pivot: D a swing low is a bullish reversal
setup, D a swing high is the bearish mirror.  The catalog direction is neutral,
so ``direction`` is passed explicitly to :func:`make_hit`.

Status / levels / drawing
-------------------------
* ``breakout_level`` is D (the harmonic completion level).  This is deliberately
  the completion line rather than the opposite extreme C: with ``breakout_level
  = D`` the shared status helper's "close on the favorable side of the line" is
  exactly a confirmed harmonic reversal (close >= D for bullish, <= D for
  bearish), and ``make_hit``'s measured-move math yields the harmonic target.
* ``target`` is B (primary retracement target).
* ``stop`` is D minus (bullish) / plus (bearish) ``0.5 * ATR(14)``.
* Complete patterns are **confirmed** when the candle range has touched D and
  the last close is on the favorable side of D; otherwise the shared
  :func:`classify_status` helper classifies the remaining state.
* Forming hits are projected from X/A/B/C when the final pivot is provisional
  and price is within :data:`FORMING_PCT` (1.5%) of the ideal D but has not
  reached it yet.  The projected D point sits on the latest bar for overlays.
* ``pivots`` are exactly X, A, B, C, D in order (A, B, C, D for ABCD) with
  ``t`` / ``price`` / ``kind`` keys matching the other detectors.
* ``trendlines`` are two candle-safe boundary segments: an upper envelope
  through the pattern's high pivots and a lower envelope through its low
  pivots, each shifted parallel with :func:`shift_line_to_bound` so the chord
  never cuts through candles between its endpoints.
"""

from __future__ import annotations

from dataclasses import dataclass

import pandas as pd

from .. import features as F
from .common import (
    PROXIMITY_PCT,
    atr_value_at,
    classify_status,
    iso_ts,
    make_hit,
    register,
    segment_points,
    shift_line_to_bound,
    window_slice,
)

LOOKBACK = 200
MIN_BARS = 50

#: Zigzag reversal threshold (fraction of local price) and ATR floor.
ZIGZAG_PCT = 0.025
ZIGZAG_ATR_MULT = 0.5

#: Pending completion: distance from ideal D that still counts as "forming".
FORMING_PCT = 1.5

#: Ratio tolerances.
B_TOL = 0.05
D_TOL_STD = 0.05
D_TOL_EXT = 0.08
ABCD_CD_TOL = 0.20
C_MIN = 0.382
C_MAX = 0.886

#: Stop buffer beyond D, in ATR(14) units.
STOP_ATR_MULT = 0.5

#: Overlay prices are serialised at 4 decimals; keep the envelope true after rounding.
_BOUND_MARGIN = 1e-4

_BC_MIN = 0.382
_BC_MAX = 0.886


@dataclass
class _Pivot:
    idx: int
    kind: str
    price: float
    provisional: bool = False


#: pattern_id -> (b_range, d_center, d_tol).  ``C/AB`` is shared by all four.
_XABCD_SPECS: dict[str, tuple[tuple[float, float], float, float]] = {
    "gartley": ((0.618 - B_TOL, 0.618 + B_TOL), 0.786, D_TOL_STD),
    "bat": ((0.382, 0.500), 0.886, D_TOL_STD),
    "butterfly": ((0.786 - B_TOL, 0.786 + B_TOL), 1.270, D_TOL_EXT),
    "crab": ((0.382, 0.618), 1.618, D_TOL_EXT),
}


def _zigzag(df: pd.DataFrame, start: int) -> list[_Pivot]:
    """Extract alternating swing pivots over ``df.iloc[start:]``.

    Reversals require a move of at least ``max(2.5% of local price, 0.5*ATR)``
    from the running extreme.  High pivots carry candle highs and low pivots
    carry candle lows.  The latest unconfirmed extreme is appended with
    ``provisional=True`` so a freshly completed D leg is not lost.
    """
    n = len(df)
    if n - start < 2:
        return []
    high = df["high"].to_numpy(dtype=float, copy=False)
    low = df["low"].to_numpy(dtype=float, copy=False)
    atr_val = float(F.atr_value(df))

    def threshold(price: float) -> float:
        return max(ZIGZAG_PCT * max(abs(price), 1e-9), ZIGZAG_ATR_MULT * atr_val)

    pivots: list[_Pivot] = []
    # mode 0 = initial (no confirmed pivot), 1 = seeking a high (last pivot
    # is a low), -1 = seeking a low (last pivot is a high). ``ext`` tracks
    # the running extreme in the sought direction since the last pivot.
    mode = 0
    hi_i = lo_i = start
    hi_p = float(high[start])
    lo_p = float(low[start])
    ext_i, ext_p = start, lo_p

    for i in range(start + 1, n):
        h = float(high[i])
        l = float(low[i])

        if mode == 0:
            if h > hi_p:
                hi_p, hi_i = h, i
            if l < lo_p:
                lo_p, lo_i = l, i
            mid = (hi_p + lo_p) / 2.0
            if mid <= 0 or hi_p - lo_p < threshold(mid):
                continue
            if lo_i < hi_i:
                pivots.append(_Pivot(lo_i, "low", lo_p))
                mode = 1
                ext_i, ext_p = hi_i, hi_p
            else:
                pivots.append(_Pivot(hi_i, "high", hi_p))
                mode = -1
                ext_i, ext_p = lo_i, lo_p
        elif mode == 1:  # seeking a high; ext = highest high since the low pivot
            # A new extreme extends the leg; only a retrace from the *prior*
            # extreme (checked when no new extreme was made) confirms it.
            if h > ext_p:
                ext_p, ext_i = h, i
            elif ext_p > 0 and ext_p - l >= threshold(ext_p):
                pivots.append(_Pivot(ext_i, "high", ext_p))
                mode = -1
                ext_i, ext_p = i, l
        else:  # seeking a low; ext = lowest low since the high pivot
            if l < ext_p:
                ext_p, ext_i = l, i
            elif ext_p > 0 and h - ext_p >= threshold(ext_p):
                pivots.append(_Pivot(ext_i, "low", ext_p))
                mode = 1
                ext_i, ext_p = i, h

    if pivots and ext_i > pivots[-1].idx:
        pivots.append(
            _Pivot(ext_i, "high" if mode == 1 else "low", ext_p, provisional=True)
        )
    return pivots


def _kinds(points: list[_Pivot]) -> list[str]:
    return [p.kind for p in points]


def _direction_for_complete(points: list[_Pivot]) -> tuple[str, float] | None:
    """Direction/sign from the alternating kinds of a completed point set.

    For both ABCD and XABCD the last point D determines direction: a low is
    bullish, a high is bearish.
    """
    sign = 1.0 if points[-1].kind == "low" else -1.0
    direction = "bullish" if sign > 0 else "bearish"
    if len(points) == 5:
        want = (
            ["low", "high", "low", "high", "low"]
            if sign > 0
            else ["high", "low", "high", "low", "high"]
        )
    else:
        want = (
            ["high", "low", "high", "low"]
            if sign > 0
            else ["low", "high", "low", "high"]
        )
    if _kinds(points) != want:
        return None
    return direction, sign


def _direction_for_pending(points: list[_Pivot]) -> tuple[str, float] | None:
    """Direction for a pending X/A/B/C (or A/B/C) leg.

    C is a high in a bullish setup (D pending as a low) and a low in a bearish
    setup.
    """
    sign = 1.0 if points[-1].kind == "high" else -1.0
    direction = "bullish" if sign > 0 else "bearish"
    if len(points) == 4:
        want = (
            ["low", "high", "low", "high"]
            if sign > 0
            else ["high", "low", "high", "low"]
        )
    else:
        want = (
            ["high", "low", "high"]
            if sign > 0
            else ["low", "high", "low"]
        )
    if _kinds(points) != want:
        return None
    return direction, sign


def _xabcd_ratios(points: list[_Pivot], sign: float) -> tuple[float, float, float] | None:
    """Return ``(B/XA, C/AB, D/XA)`` for X,A,B,C,D oriented by ``sign``.

    Orienting prices as ``p' = sign * p`` makes both directions share one
    bullish formula (X' < A', B' below A', C' above B', D' below A').
    """
    x, a, b, c, d = (sign * p.price for p in points)
    xa = a - x
    ab = a - b
    if xa <= 0 or ab <= 0:
        return None
    b_ratio = ab / xa
    c_ratio = (c - b) / ab
    d_ratio = (a - d) / xa
    return b_ratio, c_ratio, d_ratio


def _abcd_ratios(points: list[_Pivot], sign: float) -> tuple[float, float, float] | None:
    """Return ``(BC/AB, CD/AB, CD_length)`` oriented by ``sign``."""
    a, b, c, d = (sign * p.price for p in points)
    ab = a - b
    bc = c - b
    cd = c - d
    if ab <= 0 or bc <= 0 or cd <= 0:
        return None
    return bc / ab, cd / ab, cd


def _ratio_in_range(value: float, low: float, high: float, eps: float = 1e-9) -> bool:
    return low - eps <= value <= high + eps


def _geometry_r2(
    b_ratio: float,
    c_ratio: float,
    b_range: tuple[float, float],
    d_ratio: float | None = None,
    d_center: float | None = None,
    d_tol: float = D_TOL_STD,
) -> float:
    """Turn ratio deviations into a bounded 0..1 geometry score."""
    lo, hi = b_range
    mid = (lo + hi) / 2.0
    half = max((hi - lo) / 2.0, 1e-6)
    b_dev = min(1.0, abs(b_ratio - mid) / half * 0.5)
    d_dev = 0.0
    if d_ratio is not None and d_center is not None and d_tol > 0:
        d_dev = min(1.0, abs(d_ratio - d_center) / d_tol)
    c_mid = (C_MIN + C_MAX) / 2.0
    c_half = (C_MAX - C_MIN) / 2.0
    c_dev = min(1.0, abs(c_ratio - c_mid) / c_half * 0.25)
    score = 1.0 - (0.35 * b_dev + 0.25 * c_dev + 0.40 * d_dev)
    return float(max(0.05, min(1.0, score)))


def _boundary_lines(df: pd.DataFrame, points: list[_Pivot]) -> list[list[dict]]:
    """Two candle-safe envelope segments through the pattern's pivots."""
    lines: list[list[dict]] = []
    for side, kind in (("upper", "high"), ("lower", "low")):
        pts = sorted(
            (p.idx, p.price) for p in points if p.kind == kind
        )
        if len(pts) < 2:
            continue
        (x0, q0), (x1, q1) = pts[0], pts[-1]
        if x1 <= x0:
            continue
        slope = (q1 - q0) / (x1 - x0)
        intercept = q0 - slope * x0
        slope, intercept = shift_line_to_bound(
            df, slope, intercept, x0, x1, side, margin=_BOUND_MARGIN
        )
        lines.append(
            segment_points(
                df,
                x0,
                F.line_value(slope, intercept, x0),
                x1,
                F.line_value(slope, intercept, x1),
            )
        )
    return lines


def _pivot_dict(df: pd.DataFrame, p: _Pivot) -> dict:
    return {
        "t": iso_ts(df.index[int(p.idx)]),
        "price": round(float(p.price), 4),
        "kind": p.kind,
    }


def _complete_status(
    df: pd.DataFrame, d_price: float, direction: str, end_pos: int
) -> str:
    """Confirmed when D was touched and the close at D is on the favorable side.

    Every frame-derived input is anchored at ``end_pos`` (the D pivot), never at
    the frame end: a decided hit must not change when later bars arrive.
    """
    close = df["close"].to_numpy(dtype=float, copy=False)
    at_d = float(close[int(max(0, min(end_pos, close.size - 1)))])
    favorable = at_d >= d_price if direction == "bullish" else at_d <= d_price
    if favorable:
        return "confirmed"
    return classify_status(
        df, d_price, direction, end_pos, tol=PROXIMITY_PCT, as_of=end_pos
    )


def _stop_buffer(df: pd.DataFrame, d_price: float, end_pos: int) -> float:
    atr_val = float(atr_value_at(df, end_pos))
    if atr_val > 0:
        return STOP_ATR_MULT * atr_val
    # Degenerate ATR (flat frame): keep a small non-zero buffer so stop > D risk-wise.
    return 0.01 * max(abs(d_price), 1e-9)


def _build_hit(
    df: pd.DataFrame,
    pattern_id: str,
    points: list[_Pivot],
    *,
    direction: str,
    b_price: float,
    d_price: float,
    status: str,
    end_pos: int,
    notes: str,
    r2: float,
):
    """Assemble the shared hit with target = B and stop beyond D by ATR."""
    point_signs = [p for p in points]
    # Include the actual (possibly projected) D point in both the pivot list
    # and the envelope drawing.
    start_pos = points[0].idx
    buffer = _stop_buffer(df, d_price, end_pos)
    opposite = d_price - buffer if direction == "bullish" else d_price + buffer
    height = abs(b_price - d_price)
    if height <= 0:
        return None
    return make_hit(
        pattern_id,
        df,
        start_pos=start_pos,
        end_pos=end_pos,
        breakout_level=d_price,
        opposite_extreme=opposite,
        pattern_height=height,
        touches=len(point_signs),
        r2=r2,
        trendlines=_boundary_lines(df, points),
        notes=notes,
        pivots=[_pivot_dict(df, p) for p in points],
        direction=direction,
        status=status,
    )


def _notes_xabcd(
    pattern_id: str,
    b_ratio: float,
    c_ratio: float,
    d_ratio: float,
    *,
    forming: bool = False,
) -> str:
    base = (
        f"{pattern_id}; B/XA {b_ratio:.2f} C/AB {c_ratio:.2f} "
        f"D/XA {d_ratio:.2f}"
    )
    return base + ("; forming" if forming else "")


def _notes_abcd(bc_ratio: float, cd_ratio: float, *, forming: bool = False) -> str:
    base = f"abcd; BC/AB {bc_ratio:.2f} CD/AB {cd_ratio:.2f}"
    return base + ("; forming" if forming else "")


def _xabcd_impl(df: pd.DataFrame, pattern_id: str) -> list:
    spec = _XABCD_SPECS[pattern_id]
    b_range, d_center, d_tol = spec
    win = window_slice(df, LOOKBACK, MIN_BARS)
    if win is None:
        return []
    start, end = win
    pivots = _zigzag(df, start)
    if len(pivots) < 4:
        return []

    # --- complete X,A,B,C,D -------------------------------------------------
    # Newest window first, over every 5-pivot run.  The zigzag appends the
    # running extreme as a provisional pivot after each confirmed one, so
    # inspecting only ``pivots[-5:]`` loses a completed pattern as soon as the
    # reversal leg off D starts (the window shifts to [A,B,C,D,provisional]).
    # Scanning backwards finds D again while a provisional final window still
    # lets a freshly completed D (no reversal yet) be reported.
    for end_i in range(len(pivots) - 1, 3, -1):
        pts = pivots[end_i - 4 : end_i + 1]
        dir_info = _direction_for_complete(pts)
        if dir_info is not None:
            direction, sign = dir_info
            ratios = _xabcd_ratios(pts, sign)
            if ratios is not None:
                b_ratio, c_ratio, d_ratio = ratios
                if (
                    _ratio_in_range(b_ratio, b_range[0], b_range[1])
                    and _ratio_in_range(c_ratio, C_MIN, C_MAX)
                    and abs(d_ratio - d_center) <= d_tol + 1e-9
                ):
                    d_pt = pts[-1]
                    status = _complete_status(
                        df, d_pt.price, direction, d_pt.idx
                    )
                    r2 = _geometry_r2(
                        b_ratio, c_ratio, b_range, d_ratio, d_center, d_tol
                    )
                    hit = _build_hit(
                        df,
                        pattern_id,
                        pts,
                        direction=direction,
                        b_price=pts[2].price,
                        d_price=d_pt.price,
                        status=status,
                        end_pos=d_pt.idx,
                        notes=_notes_xabcd(
                            pattern_id, b_ratio, c_ratio, d_ratio
                        ),
                        r2=r2,
                    )
                    if hit is not None:
                        return [hit]

    # --- forming: project ideal D from X,A,B,C ------------------------------
    if pivots[-1].provisional:
        if len(pivots) >= 5:
            xabc = pivots[-5:-1]
        else:
            xabc = pivots[-4:]
        if len(xabc) == 4:
            dir_info = _direction_for_pending(xabc)
            if dir_info is not None:
                direction, sign = dir_info
                x_pt, a_pt, b_pt, c_pt = xabc
                xp, ap, bp, cp = (
                    sign * p.price for p in xabc
                )
                xa = ap - xp
                ab = ap - bp
                if xa > 0 and ab > 0:
                    b_ratio = ab / xa
                    c_ratio = (cp - bp) / ab
                    if (
                        _ratio_in_range(b_ratio, b_range[0], b_range[1])
                        and _ratio_in_range(c_ratio, C_MIN, C_MAX)
                    ):
                        ideal_oriented = ap - d_center * xa
                        ideal_d = sign * ideal_oriented
                        close = df["close"].to_numpy(dtype=float, copy=False)
                        last_close = float(close[-1])
                        lo_arr = df["low"].to_numpy(dtype=float, copy=False)
                        hi_arr = df["high"].to_numpy(dtype=float, copy=False)
                        after = slice(int(c_pt.idx) + 1, len(df))
                        if after.start < len(df):
                            if direction == "bullish":
                                if ideal_d <= 0:
                                    return []
                                dist_pct = (last_close - ideal_d) / ideal_d * 100.0
                                reached = bool(
                                    lo_arr[after].min() <= ideal_d
                                )
                                ok = 0.0 <= dist_pct <= FORMING_PCT and not reached
                            else:
                                if ideal_d <= 0:
                                    return []
                                dist_pct = (ideal_d - last_close) / ideal_d * 100.0
                                reached = bool(
                                    hi_arr[after].max() >= ideal_d
                                )
                                ok = 0.0 <= dist_pct <= FORMING_PCT and not reached
                            if ok:
                                last_pos = len(df) - 1
                                d_pt = _Pivot(
                                    last_pos,
                                    "low" if direction == "bullish" else "high",
                                    float(ideal_d),
                                )
                                pts = [*xabc, d_pt]
                                r2 = _geometry_r2(
                                    b_ratio, c_ratio, b_range
                                )
                                hit = _build_hit(
                                    df,
                                    pattern_id,
                                    pts,
                                    direction=direction,
                                    b_price=b_pt.price,
                                    d_price=float(ideal_d),
                                    status="forming",
                                    end_pos=last_pos,
                                    notes=_notes_xabcd(
                                        pattern_id,
                                        b_ratio,
                                        c_ratio,
                                        d_center,
                                        forming=True,
                                    ),
                                    r2=r2,
                                )
                                if hit is not None:
                                    return [hit]
    return []


def _abcd_impl(df: pd.DataFrame) -> list:
    win = window_slice(df, LOOKBACK, MIN_BARS)
    if win is None:
        return []
    start, _end = win
    pivots = _zigzag(df, start)
    if len(pivots) < 3:
        return []

    cd_range = (1.0 - ABCD_CD_TOL, 1.0 + ABCD_CD_TOL)

    # --- complete A,B,C,D ---------------------------------------------------
    # Newest window first over every 4-pivot run (see the XABCD note above):
    # a confirmed D stays visible after the reversal leg appends a provisional
    # pivot, while the provisional window still serves a fresh D.
    for end_i in range(len(pivots) - 1, 2, -1):
        pts = pivots[end_i - 3 : end_i + 1]
        dir_info = _direction_for_complete(pts)
        if dir_info is not None:
            direction, sign = dir_info
            ratios = _abcd_ratios(pts, sign)
            if ratios is not None:
                bc_ratio, cd_ratio, _cd_len = ratios
                if (
                    _ratio_in_range(bc_ratio, _BC_MIN, _BC_MAX)
                    and _ratio_in_range(cd_ratio, cd_range[0], cd_range[1])
                ):
                    d_pt = pts[-1]
                    status = _complete_status(
                        df, d_pt.price, direction, d_pt.idx
                    )
                    r2 = _geometry_r2(
                        bc_ratio,
                        bc_ratio,
                        (0.30, 0.90),
                        cd_ratio,
                        1.0,
                        ABCD_CD_TOL,
                    )
                    hit = _build_hit(
                        df,
                        "abcd",
                        pts,
                        direction=direction,
                        b_price=pts[1].price,
                        d_price=d_pt.price,
                        status=status,
                        end_pos=d_pt.idx,
                        notes=_notes_abcd(bc_ratio, cd_ratio),
                        r2=r2,
                    )
                    if hit is not None:
                        return [hit]

    # --- forming: project ideal D from A,B,C (CD = AB) ----------------------
    if pivots[-1].provisional:
        if len(pivots) >= 4:
            abc = pivots[-4:-1]
        else:
            abc = pivots[-3:]
        if len(abc) == 3:
            dir_info = _direction_for_pending(abc)
            if dir_info is not None:
                direction, sign = dir_info
                a_pt, b_pt, c_pt = abc
                ap, bp, cp = (sign * p.price for p in abc)
                ab = ap - bp
                bc = cp - bp
                if ab > 0 and bc > 0:
                    bc_ratio = bc / ab
                    if _ratio_in_range(bc_ratio, _BC_MIN, _BC_MAX):
                        ideal_oriented = cp - ab
                        ideal_d = sign * ideal_oriented
                        last_close = float(df["close"].iloc[-1])
                        lo_arr = df["low"].to_numpy(dtype=float, copy=False)
                        hi_arr = df["high"].to_numpy(dtype=float, copy=False)
                        after = slice(int(c_pt.idx) + 1, len(df))
                        if after.start < len(df):
                            if direction == "bullish":
                                if ideal_d <= 0:
                                    return []
                                dist_pct = (last_close - ideal_d) / ideal_d * 100.0
                                reached = bool(lo_arr[after].min() <= ideal_d)
                                ok = 0.0 <= dist_pct <= FORMING_PCT and not reached
                            else:
                                if ideal_d <= 0:
                                    return []
                                dist_pct = (ideal_d - last_close) / ideal_d * 100.0
                                reached = bool(hi_arr[after].max() >= ideal_d)
                                ok = 0.0 <= dist_pct <= FORMING_PCT and not reached
                            if ok:
                                last_pos = len(df) - 1
                                d_pt = _Pivot(
                                    last_pos,
                                    "low" if direction == "bullish" else "high",
                                    float(ideal_d),
                                )
                                pts = [*abc, d_pt]
                                r2 = _geometry_r2(
                                    bc_ratio,
                                    bc_ratio,
                                    (0.30, 0.90),
                                )
                                hit = _build_hit(
                                    df,
                                    "abcd",
                                    pts,
                                    direction=direction,
                                    b_price=b_pt.price,
                                    d_price=float(ideal_d),
                                    status="forming",
                                    end_pos=last_pos,
                                    notes=_notes_abcd(
                                        bc_ratio, 1.0, forming=True
                                    ),
                                    r2=r2,
                                )
                                if hit is not None:
                                    return [hit]
    return []


def detect_abcd(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """ABCD harmonic pattern (X implicit, 4 pivots A,B,C,D).

    Ratios: ``BC/AB`` in ``[0.382, 0.886]`` and ``CD/AB`` within ±20% of 1.0
    (AB ≈ CD).  Bullish when D is a swing low, bearish when D is a swing high.
    Target = B, stop = D ± 0.5*ATR(14), breakout/completion = D.
    """
    if df is None or df.empty:
        return []
    return _abcd_impl(df)


def detect_gartley(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Gartley harmonic pattern (X,A,B,C,D).

    Ratios: ``B/XA = 0.618 ± 0.05``, ``C/AB`` in ``[0.382, 0.886]``,
    ``D/XA = 0.786 ± 0.05``.  Bullish when D is a low, bearish when D is a
    high.  Target = B, stop = D ± 0.5*ATR(14), breakout/completion = D.
    """
    if df is None or df.empty:
        return []
    return _xabcd_impl(df, "gartley")


def detect_bat(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Bat harmonic pattern (X,A,B,C,D).

    Ratios: ``B/XA`` in ``[0.382, 0.500]``, ``C/AB`` in ``[0.382, 0.886]``,
    ``D/XA = 0.886 ± 0.05``.  Bullish when D is a low, bearish when D is a
    high.  Target = B, stop = D ± 0.5*ATR(14), breakout/completion = D.
    """
    if df is None or df.empty:
        return []
    return _xabcd_impl(df, "bat")


def detect_butterfly(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Butterfly harmonic pattern (X,A,B,C,D).

    Ratios: ``B/XA = 0.786 ± 0.05``, ``C/AB`` in ``[0.382, 0.886]``,
    ``D/XA = 1.270 ± 0.08`` (extension beyond X).  Bullish when D is a low,
    bearish when D is a high.  Target = B, stop = D ± 0.5*ATR(14),
    breakout/completion = D.
    """
    if df is None or df.empty:
        return []
    return _xabcd_impl(df, "butterfly")


def detect_crab(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Crab harmonic pattern (X,A,B,C,D).

    Ratios: ``B/XA`` in ``[0.382, 0.618]``, ``C/AB`` in ``[0.382, 0.886]``,
    ``D/XA = 1.618 ± 0.08`` (extension beyond X).  Bullish when D is a low,
    bearish when D is a high.  Target = B, stop = D ± 0.5*ATR(14),
    breakout/completion = D.
    """
    if df is None or df.empty:
        return []
    return _xabcd_impl(df, "crab")


register("abcd", detect_abcd)
register("gartley", detect_gartley)
register("bat", detect_bat)
register("butterfly", detect_butterfly)
register("crab", detect_crab)
