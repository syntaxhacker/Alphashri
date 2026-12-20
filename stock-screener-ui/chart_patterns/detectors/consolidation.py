"""Consolidation detector: long, tight sideways base (continuation, neutral).

A consolidation base is a long horizontal range in which price oscillates inside
a box and does not trend. Unlike :mod:`rectangle` — which fits pivot envelopes
and requires two touches per edge — this detector scans trailing windows of
increasing length, keeps the genuine (range-bound, near-flat) ones and reports
the **longest** qualifying base. That turns a multi-month sideways base into a
single hit, and exposes ``base_days`` / ``range_pct`` / ``range_pos`` so scanners
can filter for long, tight, non-extended bases.

Geometry built here:

* ``breakout_level`` = window high (upside breakout of the box), long geometry,
* ``opposite_extreme`` = window low (measured-move target / ATR stop anchor),
* ``trendlines`` = the two flat box edges (upper resistance, lower support).

A trailing breakout/breakdown leg is trimmed off the box before the edges are
measured, so a breakdown that runs to a new low no longer drags the support (and
the drawn lower edge) down with it.
"""

from __future__ import annotations

import os

import numpy as np
import pandas as pd

from .. import features as F
from ..indices import INDIAN_INDICES
from .common import (
    calendar_day_gap,
    flat_line_points,
    get_swings,
    make_hit,
    pivot_markers,
    register,
    window_slice,
)

# Trailing windows are BAR counts. ``base_days`` is CALENDAR days between the
# base's first and last bar (see ``_calendar_days``), so a full 250-bar 1D
# window reports ~367 days. The notes label both units: base_days is calendar
# days, and must be read/filtered as such, never as bars.
WINDOWS = (30, 60, 90, 120, 180, 250)
MAX_WINDOW_BARS = max(WINDOWS)
MIN_BARS = 20
# Widest accepted base: a range wider than this is a trend, not a consolidation.
RANGE_MAX = float(os.environ.get("PATTERN_CONSOLIDATION_MAX_RANGE_PCT", "20.0"))
# Indices move far less than single stocks: a 20% box on a 1D index is a
# year-long trend, not a base (SENSEX 1D Dec-2025..Dec-2026 was an 18.6%
# V-swing). Cap index symbols tighter; stocks keep RANGE_MAX so this never
# silently rejects a stock base.
INDEX_RANGE_MAX = float(
    os.environ.get("PATTERN_CONSOLIDATION_INDEX_MAX_RANGE_PCT", "10.0")
)
INDEX_SYMBOLS = frozenset(str(item.get("id") or "").upper() for item in INDIAN_INDICES)
# A base needs real two-sided volatility; a dead-flat line is not a base and
# would otherwise trip the engine's "flat line produces no patterns" invariant.
MIN_RANGE_PCT = 1.5
# Close must not drift more than 12% of price across the window (near-flat).
NEAR_FLAT_MAX = 0.12
POS_MIN, POS_MAX = 15.0, 85.0
TOUCH_TOL_ATR = 0.75
# A touch band is never narrower than this fraction of the box height. On a
# wide box the exact window extreme is often a single spike, so a pivot that
# retests the edge zone can sit more than 0.75 ATR below it. Measured on real
# 1D frames, this floor triples NIFTY's touch-gate recall while the SENSEX
# V-swing still yields only two edge alternations (see below).
TOUCH_TOL_BOX_FRAC = 0.15
# A base retests both edges in **both halves** (recency + two-sidedness), and
# those retests must alternate: a V-swing is one decline then one rally, so its
# edge sequence has at most two alternations no matter how many pivots sit on
# each edge (SENSEX 1D 180-bar window: H[1,1], L[1,2] at 0.75 ATR, 2
# alternations at every tolerance up to 0.2 * box). A genuine base crosses the
# box repeatedly. Requiring two touches per edge per half instead rejected
# virtually every real base: on POWERGRID/IRFC/NIFTY 1D history only
# 4/818, 33/599 and 2/2216 path-passing boxes cleared it.
TOUCH_MIN_ALTERNATIONS = 3
# Path shape: a base oscillates, so an excursion from a peak comes back
# quickly. A V-shaped swing is one long decline then one long rally: its
# drawdown from the running peak is nearly the whole box and stays
# unrecovered for most of the window. Reject when a drawdown deeper than
# PATH_DD_FRAC of the box persists (without recovering) for more than
# PATH_DD_MAX_DUR_FRAC of the window. Measured on closes; SENSEX 1D 250-bar:
# 97% of box, ~95% of the window; a genuine oscillating base: a few percent.
PATH_DD_FRAC = 0.5
PATH_DD_MAX_DUR_FRAC = 0.25
# A trailing run of >= this many bars closing beyond the box (by more than
# ``BREAKOUT_TOL_ATR * ATR``) is a breakout/breakdown leg, not part of the base.
# Trimming it keeps the box edges on the base: a breakdown that runs to a new
# low must not drag the lower boundary (and the drawn box) down with it.
# ``1`` so a fresh single-bar breakout (today's bar) is trimmed too and the base
# it broke out of is still reported — otherwise a same-day breakout hides the
# base because the raw window's last close sits at the top of the range.
BREAKOUT_MIN_BARS = 1
BREAKOUT_TOL_ATR = 0.25


def _calendar_days(df: pd.DataFrame, start: int, end: int) -> int:
    """Calendar-day span of the bar window ``[start, end]`` (bar count fallback).

    ``base_days`` is labelled (and filtered) in days, but windows are scanned
    in bars; on intraday frames a 120-bar base is hours, not days.
    """
    return int(calendar_day_gap(df, end, start))


def _range_max_for(ctx: dict | None) -> float:
    """Widest accepted range for the symbol in ``ctx`` (index-aware).

    Index symbols get ``INDEX_RANGE_MAX``; everything else (including the
    direct detector calls used by tests, which pass no symbol) keeps
    ``RANGE_MAX``.
    """
    symbol = str((ctx or {}).get("symbol") or "").strip().upper()
    if symbol and symbol in INDEX_SYMBOLS:
        return min(RANGE_MAX, INDEX_RANGE_MAX)
    return RANGE_MAX


def _path_is_base(close: np.ndarray, hi: float, lo: float) -> bool:
    """True when no deep drawdown from a running peak persists too long.

    A base oscillates: it may traverse the whole box, but each excursion
    recovers within a fraction of the window. A V-swing's drawdown is almost
    the whole box and stays open for most of the window, so the *duration*
    (not the depth alone) is what separates a base from a round trip.
    """
    close = np.asarray(close, dtype=float)
    n = int(close.size)
    if n == 0 or hi <= lo:
        return True
    threshold = PATH_DD_FRAC * (float(hi) - float(lo))
    deep = (np.maximum.accumulate(close) - close) > threshold
    longest = run = 0
    for flag in deep:
        run = run + 1 if flag else 0
        if run > longest:
            longest = run
    return longest <= PATH_DD_MAX_DUR_FRAC * n


def _tightness(range_pct: float, range_max: float) -> float:
    """Simple tightness score in ``[0.5, 1.0]`` (1.0 = dead-flat base).

    Floored at 0.5 so a genuine base never scores as ``marginal`` purely for
    having a wide-but-still-acceptable range.
    """
    score = 1.0 - float(range_pct) / (2.0 * max(float(range_max), 1e-9))
    return round(float(min(1.0, max(0.5, score))), 3)


class _BaseScan:
    """One-shot NumPy view of a frame for base-box measurement.

    The consolidation scan evaluates ~600 candidate boxes per symbol (every
    candidate end in :func:`_trailing_base_end`, for each of the 6 windows).
    Each used to re-``astype`` all three price columns, re-slice via pandas
    ``.iloc`` and run three ``nan*`` reductions plus a full OLS per box. The
    OHLCV columns are converted **once** here, and because every candidate is a
    prefix of the same window, the gates are evaluated for all candidates in
    one vectorised pass (see ``_scan_for_base_end``).

    ``metrics`` (the cold path: the walk-back and the final validation, a
    couple of boxes per window) keeps the original ``nanmax``/``nanmin``/
    ``nanmean`` + :func:`linreg_fit` arithmetic, so emitted values are
    bit-identical to the pre-optimisation detector.
    """

    __slots__ = ("high", "low", "close", "n", "range_max", "_memo", "_xs", "_smin", "_smax")

    def __init__(self, df: pd.DataFrame, range_max: float = RANGE_MAX):
        self.high = df["high"].to_numpy(dtype=float)
        self.low = df["low"].to_numpy(dtype=float)
        self.close = df["close"].to_numpy(dtype=float)
        self.n = len(df)
        # Symbol-aware cap: a scan is always for one symbol, so it is fixed
        # for the whole (memoized) scan.
        self.range_max = float(range_max)
        self._memo: dict[tuple[int, int], dict | None] = {}
        self._xs = np.arange(self.n, dtype=float)
        # Suffix min/max of close let the trim loop test "every bar after cand
        # is beyond the box" without slicing + two ``.all()`` reductions per
        # candidate. Only valid for tails that end at the frame's last bar.
        close = self.close
        if self.n and bool(
            np.isfinite(close).all()
            and np.isfinite(self.high).all()
            and np.isfinite(self.low).all()
        ):
            self._smin = np.minimum.accumulate(close[::-1])[::-1]
            self._smax = np.maximum.accumulate(close[::-1])[::-1]
        else:
            self._smin = self._smax = None

    def metrics(self, start: int, end: int) -> dict | None:
        """Box metrics for ``[start, end]`` (range + near-flat), memoized.

        Returns ``None`` when the window is not a tight flat box. The
        mid-box ``range_pos`` guard is applied by the caller (detection skips
        it for the trailing-trim search, validation applies it) so one cache
        entry serves both.
        """
        start, end = int(start), int(end)
        key = (start, end)
        if key in self._memo:
            return self._memo[key]
        box = self._compute(start, end)
        self._memo[key] = box
        return box

    def _compute(self, start: int, end: int) -> dict | None:
        if end < start or start < 0 or end >= self.n:
            return None
        seg_h = self.high[start : end + 1]
        seg_l = self.low[start : end + 1]
        seg_c = self.close[start : end + 1]
        if self._smin is not None:
            # No NaN anywhere in the frame, so ``max``/``min``/``mean`` return
            # exactly what ``nanmax``/``nanmin``/``nanmean`` do (both are
            # ``np.sum``/``np.divide`` under the hood) without the mask copies.
            hi = float(seg_h.max())
            lo = float(seg_l.min())
            mp = float(seg_c.mean())
        else:
            hi = float(np.nanmax(seg_h))
            lo = float(np.nanmin(seg_l))
            mp = float(np.nanmean(seg_c))
        if hi <= lo or mp <= 0:
            return None
        range_pct = (hi - lo) / mp * 100.0
        if range_pct > self.range_max or range_pct < MIN_RANGE_PCT:
            return None
        last = float(self.close[end])
        range_pos = (last - lo) / (hi - lo) * 100.0
        beta, _intercept, _r2 = F.linreg_fit(
            self._xs[start : end + 1], seg_c
        )
        if abs(F.relative_slope(beta, end - start + 1, mp)) > NEAR_FLAT_MAX:
            return None
        return {
            "start": start,
            "end": end,
            "hi": hi,
            "lo": lo,
            "mp": mp,
            "range_pct": range_pct,
            "range_pos": range_pos,
        }

    def window_base(
        self, start: int, end: int, w: int, check_pos: bool = True
    ) -> dict | None:
        box = self.metrics(start, end)
        if box is None:
            return None
        if check_pos and not (POS_MIN <= box["range_pos"] <= POS_MAX):
            return None
        return {**box, "w": w}

    def trailing_base_end(self, start: int, end: int, atr_val: float) -> int:
        """Memoized :func:`_trailing_base_end` equivalent (see its docstring).

        The candidate search is the detector's hot path: it finds the largest
        ``cand`` in ``[start, end - 1]`` whose box passes the same gates as
        ``_compute`` (range band + near-flat) *and* whose following bars all
        close beyond that box. ``_scan_for_base_end`` evaluates every candidate
        at once; the box itself is still measured by ``metrics`` afterwards, so
        the emitted numbers stay bit-identical.
        """
        start, end = int(start), int(end)
        if end - start + 1 <= MIN_BARS:
            return end
        tol = BREAKOUT_TOL_ATR * max(float(atr_val), 0.0)
        close = self.close
        k = int(end)
        if self._smin is None or end != self.n - 1:
            k = self._trailing_base_end_slow(start, end, tol, k)
        else:
            k = self._scan_for_base_end(start, end, tol)
        while k - 1 >= start + MIN_BARS - 1:
            prev = self.metrics(start, k - 1)
            if prev is None:
                break
            if prev["lo"] <= close[k] <= prev["hi"]:
                break
            k -= 1
        return k

    def _trailing_base_end_slow(self, start: int, end: int, tol: float, k: int) -> int:
        close = self.close
        for cand in range(end - 1, start + MIN_BARS - 2, -1):
            base = self.metrics(start, cand)
            if base is None:
                continue
            tail = close[cand + 1 : end + 1]
            if len(tail) < BREAKOUT_MIN_BARS:
                continue
            if bool((tail < base["lo"] - tol).all()) or bool((tail > base["hi"] + tol).all()):
                return cand
        return k

    def _scan_for_base_end(self, start: int, end: int, tol: float) -> int:
        """Largest ``cand`` whose following bars all close beyond its box.

        Every candidate box is the prefix ``[start, cand]`` of this window, so
        ``hi``/``lo`` are running extremes and ``sum(close)``/``sum(j*close)``
        running sums — the whole gate set is evaluated for every candidate in
        one vectorised pass. The largest qualifying ``cand`` wins (the
        descending loop this replaces broke at the first, i.e. largest, match).
        """
        m_max = end - start
        if m_max < MIN_BARS:
            return int(end)
        hi_m = m_max - BREAKOUT_MIN_BARS + 1
        lo_m = MIN_BARS
        if hi_m < lo_m:
            return int(end)
        high = self.high[start : start + hi_m]
        low = self.low[start : start + hi_m]
        close = self.close[start : start + hi_m]
        hi = np.maximum.accumulate(high)[lo_m - 1 :]
        lo = np.minimum.accumulate(low)[lo_m - 1 :]
        s0 = np.cumsum(close)[lo_m - 1 :]
        j_all = np.arange(hi_m, dtype=float)
        t0 = np.cumsum(j_all * close)[lo_m - 1 :]
        j = j_all[lo_m - 1 :]
        m = j + 1.0
        with np.errstate(divide="ignore", invalid="ignore"):
            mp = s0 / m
            range_pct = (hi - lo) / mp * 100.0
            # OLS slope on x = 0..m-1: sum((x-xbar)*y) / sum((x-xbar)^2).
            slope = (t0 - j * 0.5 * s0) / (m * (m * m - 1.0) / 12.0)
            ok = (hi > lo) & (mp > 0)
            ok &= (range_pct <= self.range_max) & (range_pct >= MIN_RANGE_PCT)
            ok &= np.abs(slope * m / mp) <= NEAR_FLAT_MAX
        ok &= (self._smax[start + lo_m : start + hi_m + 1] < lo - tol) | (
            self._smin[start + lo_m : start + hi_m + 1] > hi + tol
        )
        hits = np.flatnonzero(ok)
        return int(start + lo_m - 1 + hits[-1]) if hits.size else int(end)


def _scan_of(df: pd.DataFrame, range_max: float = RANGE_MAX) -> _BaseScan:
    return _BaseScan(df, range_max)


def _swings_from(scan: _BaseScan, ctx: dict | None):
    """``get_swings`` over the scan's arrays, written to the same ``ctx`` slot.

    ``get_swings`` re-reads ``df["high"]``/``df["low"]`` once per pivot to get
    its price (~130 pandas column lookups per frame). The arrays are already
    converted here, and the result is stored under ``ctx["_swings"][(2, 2)]``
    so the other detectors sharing this call's ``ctx`` hit the same cache.
    """
    cache = ctx.get("_swings") if ctx is not None else None
    if cache is not None and (2, 2) in cache:
        return cache[(2, 2)]
    high, low = scan.high, scan.low
    result = (
        [(i, float(high[i])) for i in F.pivot_indices(high, 2, 2, "high")],
        [(i, float(low[i])) for i in F.pivot_indices(low, 2, 2, "low")],
    )
    if ctx is not None:
        ctx.setdefault("_swings", {})[(2, 2)] = result
    return result


def _window_base(
    df: pd.DataFrame, start: int, end: int, w: int, check_pos: bool = True
):
    """Metrics for the trailing base in ``[start, end]`` or ``None`` if no base.

    ``check_pos`` gates the "last close sits mid-box" guard. Detection uses it to
    reject windows already mid-breakout, but the trailing-breakout trim skips it
    (a base legitimately ends at the edge where price leaves the box).
    """
    return _scan_of(df).window_base(start, end, w, check_pos=check_pos)


def _trailing_base_end(
    df: pd.DataFrame, start: int, end: int, atr_val: float
) -> int:
    """Last bar of the base before a trailing breakout, else ``end``.

    Finds the largest sub-window ``[start, k]`` that is still a range-bound base
    (range + near-flat; the mid-box position guard is skipped because a base
    ends where price leaves the box) whose *following* bars all close beyond
    that sub-window's box. The end is then walked back past any leading breakout
    bar so the first bar to leave the box is excluded from the base. This keeps
    a breakout/breakdown leg from dragging the box edges — and the drawn box —
    with it (e.g. a breakdown running to a new low no longer sets the support).
    """
    return _scan_of(df).trailing_base_end(start, end, atr_val)


def _range_bound_swings(
    highs: list, lows: list, start: int, end: int, hi: float, lo: float, atr_val: float
) -> bool:
    """Two-sided oscillation check over pre-fetched swing lists.

    Requires a touch of each edge in **each half** of the window (recency +
    two-sidedness) and ``TOUCH_MIN_ALTERNATIONS`` edge-to-edge alternations
    overall (repeated oscillation, not one round trip).

    * A single touch per edge anywhere is too weak: a slow uptrend whose low
      is months stale (KOTAKBANK 1D, Apr→Oct 2026) passes on one old low plus
      one late high, so touches are required in both halves.
    * Counting touches per edge per half is too strong: a real base rarely
      retests each edge twice within each half (only 4/818 POWERGRID, 33/599
      IRFC and 2/2216 NIFTY 1D path-passing boxes cleared that bar).
    * Alternation rejects the V-shape the per-edge counts cannot: a decline to
      a low then a rally to the box top (DRREDDY 1D; SENSEX 1D 250/180-bar
      windows) touches both edges but only in the order H…L…H, giving two
      alternations. A range crosses back and forth repeatedly.

    Touches are measured from the box edges with an ATR band floored at
    ``TOUCH_TOL_BOX_FRAC`` of the box height, so a wide box is not judged by a
    band narrower than its own noise.
    """
    start, end = int(start), int(end)
    mid = start + (end - start) // 2
    # One pass over each pivot list replaces the per-window list filters and
    # ``count_touches`` walks. A negative tol reproduces ``count_touches``
    # returning 0 for a non-positive ATR.
    height = max(float(hi) - float(lo), 0.0)
    tol = (
        max(TOUCH_TOL_ATR * atr_val, TOUCH_TOL_BOX_FRAC * height)
        if atr_val > 0
        else -1.0
    )
    touches: list[tuple[int, int]] = []  # (bar, 0=high edge / 1=low edge)
    for p, q in highs:
        if start <= p <= end and abs(q - hi) <= tol:
            touches.append((p, 0))
    for p, q in lows:
        if start <= p <= end and abs(q - lo) <= tol:
            touches.append((p, 1))
    if not any(side == 0 for _, side in touches) or not any(
        side == 1 for _, side in touches
    ):
        return False
    touches.sort()
    # Both edges in both halves: one touch per edge anywhere lets a V-shape or
    # a drift masquerade as a range because one half never tests both edges.
    for seg_lo, seg_hi in ((start, mid - 1), (mid, end)):
        if seg_hi < seg_lo:
            continue
        sides = {side for p, side in touches if seg_lo <= p <= seg_hi}
        if not {0, 1} <= sides:
            return False
    alternations = sum(1 for a, b in zip(touches, touches[1:]) if a[1] != b[1])
    return alternations >= TOUCH_MIN_ALTERNATIONS


def _is_range_bound(
    df: pd.DataFrame, ctx: dict | None, start: int, end: int, hi: float, lo: float, atr_val: float
) -> bool:
    """True when price oscillates inside the box — touches **both** edges.

    The mid-box position guard (``POS_MIN..POS_MAX``) rejects a window whose last
    close is at the top of the range, which is exactly what a base looks like on
    the bar it breaks out. For a breakout leg the base is instead validated by
    two-sided oscillation: a real base swings back and forth (swing highs near
    ``hi`` *and* swing lows near ``lo``), whereas a monotonic trend rides one
    edge and produces touches on a single side only.
    """
    highs, lows = get_swings(df, ctx)
    return _range_bound_swings(highs, lows, start, end, hi, lo, atr_val)


def detect_consolidation(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Consolidation (neutral continuation; long tight base with upside geometry).

    Scans trailing windows ``WINDOWS`` and reports the **longest** one that is a
    genuine base: range ``<= RANGE_MAX`` (default 20%, env
    ``PATTERN_CONSOLIDATION_MAX_RANGE_PCT``; ``INDEX_RANGE_MAX``, default 10%,
    for index symbols), two-sided oscillation inside the box (swing highs near
    the top *and* swing lows near the bottom, retested in both halves, via
    ``_is_range_bound``), a non-V path (``_path_is_base``) and close near-flat
    over the window (``|relative slope| <= 0.12``). A trailing breakout leg is
    then trimmed so the box edges (and drawn box) stop at the base rather than at the breakout
    extreme. Metric tools tightly bound a horizontal base but let genuine
    multi-month bases through. Breakout is the box high with the box low as the
    measured-move / stop anchor (``direction="neutral"``, long geometry). Emits
    at most one hit per symbol.
    """
    ctx = ctx or {}
    n = len(df)
    if n < MIN_BARS:
        return []

    atr_val = F.atr_value(df)
    range_max = _range_max_for(ctx)
    # One array conversion + one memo for the whole scan: the 6 trailing
    # windows share ``end`` and the trim loop re-asks the same ``(start, cand)``
    # boxes (walk-back, final validation) instead of recomputing them.
    scan = _scan_of(df, range_max)
    # Swing pivots are frame-level: fetch once (also warms the ``ctx`` cache
    # for the other detectors sharing this call's ``ctx``) and filter per
    # window, instead of re-fetching per window.
    swings = _swings_from(scan, ctx)
    best = None
    # Largest window first: a smaller window cannot beat a base longer than
    # itself, so stop as soon as the best base covers the next window.
    for w in sorted(WINDOWS, reverse=True):
        # Only scan a window we actually have bars for, so ``base_days`` is the
        # true lookback rather than a clipped (smaller) span.
        if n < w:
            continue
        win = window_slice(df, w, MIN_BARS)
        if win is None:
            continue
        start, end = win
        # Trim a trailing breakout/breakdown leg FIRST so the box is measured on
        # the base, not on the breakout bar. Validating the raw window first
        # (as before) hid every fresh breakout: the breakout bar inflates the
        # range and pushes the last close to the top of the window.
        box_end = scan.trailing_base_end(start, end, atr_val)
        base = scan.window_base(start, box_end, w, check_pos=False)
        if base is None:
            continue
        # Path shape: a V-swing's legs cancel in the OLS slope, so flatness
        # alone accepts it; a deep drawdown held over most of the window is a
        # round trip, not a base.
        if not _path_is_base(scan.close[start : box_end + 1], base["hi"], base["lo"]):
            continue
        # Both cases (breakout leg or not) require the base to oscillate
        # (touch both edges) so a monotonic trend — whose last close also
        # sits at the top of the range — is still rejected.
        if not _range_bound_swings(swings[0], swings[1], start, box_end, base["hi"], base["lo"], atr_val):
            continue
        base["span"] = base["end"] - base["start"] + 1
        if best is None or base["span"] > best["span"]:
            best = base
        if best["span"] >= w:
            break

    if best is None:
        return []

    start, end = best["start"], best["end"]
    hi, lo = best["hi"], best["lo"]
    range_pct, range_pos = best["range_pct"], best["range_pos"]
    base_days = _calendar_days(df, start, end)

    highs, lows = swings
    H = [(p, q) for p, q in highs if start <= p <= end]
    L = [(p, q) for p, q in lows if start <= p <= end]
    touches = 1
    if atr_val > 0:
        # Count only pivots inside the base window: H/L are filtered to
        # [start, end], while the full-frame swings would credit stale touches
        # at the same price level outside the base and inflate confidence.
        touches = max(
            1,
            F.count_touches(H, 0.0, hi, atr_val, tol_atr=TOUCH_TOL_ATR)
            + F.count_touches(L, 0.0, lo, atr_val, tol_atr=TOUCH_TOL_ATR),
        )

    # base_days is CALENDAR days while the scanned window is capped in bars;
    # label both so a 367-day/250-bar base does not read as a contradiction.
    notes = (
        f"consolidation {base_days} calendar days ({end - start + 1} bars, "
        f"cap {MAX_WINDOW_BARS}); range {range_pct:.1f}%, pos {range_pos:.0f}%"
    )
    return [
        make_hit(
            "consolidation",
            df,
            start_pos=start,
            end_pos=end,
            breakout_level=hi,
            opposite_extreme=lo,
            pattern_height=hi - lo,
            touches=touches,
            r2=_tightness(range_pct, range_max),
            trendlines=[
                flat_line_points(df, hi, start, end),
                flat_line_points(df, lo, start, end),
            ],
            notes=notes,
            direction="neutral",
            pivots=pivot_markers(df, H, L, start, end),
            base_days=base_days,
            range_pct=range_pct,
            range_pos=range_pos,
        )
    ]


register("consolidation", detect_consolidation)
