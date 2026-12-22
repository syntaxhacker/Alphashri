"""Pure signal core for the Trendline + FVG break strategy.

The module is deliberately free of execution concerns: it turns an OHLCV frame
into trendlines, fair-value gaps (FVGs) and break signals.  Everything is
long/short symmetric and strictly causal:

* a swing pivot is only usable once ``right`` bars have printed after it,
* an FVG only reads bars up to (and including) the entry bar,
* a trendline break is judged on the entry bar's close and the previous close.

No field of a returned signal references a bar after ``entry_idx``.
"""

from __future__ import annotations

import heapq
from dataclasses import asdict, dataclass, field

import numpy as np
import pandas as pd

from chart_patterns.detectors.common import get_swings
from chart_patterns.features import atr as atr_series
from chart_patterns.features import normalize_ohlcv

ATR_PERIOD = 14
_DEFAULT_TOL_ATR = 0.35
_DEDUPE_SLOPE_ATR = 0.1
_DEDUPE_BUCKET_BARS = 32
_SIDES = ("both", "long", "short")


@dataclass
class Trendline:
    """A straight line through two confirmed swing pivots.

    ``kind`` is ``"resistance"`` for a descending line through swing highs or
    ``"support"`` for an ascending line through swing lows.  ``touches`` holds
    every same-side pivot (endpoints included) within tolerance of the line.
    """

    kind: str
    p1_idx: int
    p1_price: float
    p2_idx: int
    p2_price: float
    slope: float
    touches: list[int] = field(default_factory=list)

    def price_at(self, i: int) -> float:
        """Line price at bar ``i`` (extrapolates both ways)."""
        return self.p1_price + self.slope * (i - self.p1_idx)


def _prepare(df: pd.DataFrame | None) -> pd.DataFrame | None:
    return normalize_ohlcv(df)


def _atr_array(frame: pd.DataFrame) -> np.ndarray:
    """ATR14 per bar as a finite, non-negative float array."""
    series = atr_series(frame, ATR_PERIOD)
    if series is None or len(series) == 0:
        return np.zeros(len(frame), dtype=float)
    values = np.asarray(series, dtype=float)
    values = np.where(np.isfinite(values), values, 0.0)
    return np.maximum(values, 0.0)


# LTF cadence (minutes) -> HTF resample rule.
_HTF_RULES = {
    5: "60min",
    15: "60min",
    30: "60min",
    60: "1D",
    240: "1D",
    1440: "1W",
}


def _infer_htf_rule(index: pd.Index) -> str | None:
    """Auto HTF rule from the frame's median bar spacing, or ``None``."""
    if not isinstance(index, pd.DatetimeIndex) or len(index) < 2:
        return None
    deltas = index.to_series().diff().dropna()
    if deltas.empty:
        return None
    minutes = deltas.median().total_seconds() / 60.0
    return _HTF_RULES.get(int(round(minutes)))


def _htf_trend_by_bar(
    frame: pd.DataFrame, rule: str, ema_fast: int, ema_slow: int
) -> list[str | None]:
    """HTF trend visible at each LTF bar, using only completed HTF bars.

    The HTF series is resampled from the LTF frame, its EMAs are computed on
    HTF closes, and each LTF bar reads the label of the last HTF bar that
    finished strictly before it (one-bar shift, so the forming HTF bar is
    never used).
    """
    htf = frame.resample(rule).agg(
        {"open": "first", "high": "max", "low": "min", "close": "last"}
    )
    htf = htf.dropna(subset=["close"])
    if htf.empty:
        return [None] * len(frame)

    close = htf["close"].to_numpy(dtype=float)
    fast = (
        htf["close"]
        .ewm(span=max(1, int(ema_fast)), adjust=False)
        .mean()
        .to_numpy(dtype=float)
    )
    slow = (
        htf["close"]
        .ewm(span=max(1, int(ema_slow)), adjust=False)
        .mean()
        .to_numpy(dtype=float)
    )
    labels: list[str] = []
    for c, f, s in zip(close, fast, slow):
        if c > f > s:
            labels.append("up")
        elif c < f < s:
            labels.append("down")
        else:
            labels.append("range")

    positions = htf.index.searchsorted(frame.index, side="right") - 1
    return [labels[p - 1] if p >= 1 else None for p in positions]


_SLOPE_MARGIN_REL = 1e-9
_TOUCH_BLOCK = 128


def _slope_margin(values: np.ndarray, bounds: np.ndarray) -> np.ndarray:
    """Relative rounding margin for slope-bound comparisons."""
    return _SLOPE_MARGIN_REL * np.maximum(
        1.0, np.maximum(np.abs(values), np.abs(bounds))
    )


def _lines_for_kind(
    pivots: list[tuple[int, float]],
    *,
    kind: str,
    descending: bool,
    clear: np.ndarray,
    atr: np.ndarray,
    needed: int,
    max_span_bars: int | None,
    tol_atr: float,
) -> list[Trendline]:
    """All valid lines of one kind, with pruned pair enumeration.

    A pair (p1, p2) is only examined when it can still yield ``needed`` touches:
    the span bound, the required slope sign, the pivot-count floor and the
    slope bounds implied by the envelope are all checked before the touch
    scan.  The touch scan itself is vectorised over the pivots between the
    anchors; envelope checks stay exact.
    """
    count = len(pivots)
    if count < needed:
        return []
    pidx = np.fromiter((p[0] for p in pivots), dtype=np.int64, count=count)
    pprice = np.fromiter((p[1] for p in pivots), dtype=np.float64, count=count)
    patr = atr[pidx]
    if max_span_bars is None:
        bmax_arr = np.full(count, count - 1, dtype=np.int64)
    else:
        bmax_arr = (
            np.searchsorted(pidx, pidx + max_span_bars, side="right") - 1
        )
    lines: list[Trendline] = []
    # Hoisted axes: every per-pair np.arange below is a slice of one of these,
    # so no array is allocated inside the O(pairs) loop.
    pivot_axis = np.arange(count)
    bar_axis = np.arange(len(clear))

    for a in range(count):
        i1 = int(pidx[a])
        q1 = float(pprice[a])
        bmax = int(bmax_arr[a])
        if bmax <= a:
            continue
        b_pos = pivot_axis[a + 1 : bmax + 1]
        b_price = pprice[b_pos]
        if descending:
            b_pos = b_pos[b_price < q1]
        else:
            b_pos = b_pos[b_price > q1]
        if b_pos.size == 0:
            continue
        b_pos = b_pos[b_pos - a + 1 >= needed]
        if b_pos.size == 0:
            continue

        # Envelope slope bounds.  For every bar t the line must clear the
        # candle envelope; solved for the slope this is a lower bound for
        # t > p1 and an upper bound for t < p1.  The left side is constant for
        # all p2, the right side is a running max/min over the span window.
        offsets = pidx[b_pos] - i1
        slopes = (pprice[b_pos] - q1) / offsets
        n_win = min(
            max_span_bars if max_span_bars is not None else len(clear) - 1 - i1,
            len(clear) - 1 - i1,
        )
        right_ts = bar_axis[1 : n_win + 1]
        right_ratios = (clear[i1 + right_ts] - q1) / right_ts
        if descending:
            right_bound = np.maximum.accumulate(right_ratios)
            bound = right_bound[offsets - 1]
            keep = slopes >= bound - _slope_margin(slopes, bound)
        else:
            right_bound = np.minimum.accumulate(right_ratios)
            bound = right_bound[offsets - 1]
            keep = slopes <= bound + _slope_margin(slopes, bound)
        b_pos = b_pos[keep]
        if b_pos.size == 0:
            continue
        offsets = offsets[keep]
        slopes = slopes[keep]

        ks = pivot_axis[a : bmax + 1]
        u = pidx[ks] - i1
        kprice = pprice[ks]
        katr = patr[ks]
        left_bound = 0.0
        left_done = False
        # Incremental no-margin envelope bound for the prefix check below.
        # Clearing every candle t < end is equivalent to a slope interval:
        # for t > p1 it bounds the slope by (clear[t]-q1)/(t-p1) (max for
        # resistance, min for support), for t < p1 by the same ratio on the
        # left side (already summarised by left_bound), and t == p1 needs
        # clear[p1] on the right side of q1. Extending the running bound as
        # the candidate end grows turns the O(prefix) np.all into an O(1)
        # margin test; only the rounding-borderline band falls back to the
        # exact scan, so the output is unchanged.
        ratio_end = i1 + 1
        right_ratio = -np.inf if descending else np.inf
        # A NaN/inf ratio cannot be summarised: Python's max/min keep the old
        # bound on NaN, while the exact scan rejects a NaN bar (or passes an
        # inf one). Once any non-finite ratio appears, later candidates use
        # only the exact per-bar scan.
        right_ratio_tripped = False
        p1_clears = (clear[i1] <= q1) if descending else (clear[i1] >= q1)
        for block_start in range(0, b_pos.size, _TOUCH_BLOCK):
            block = b_pos[block_start : block_start + _TOUCH_BLOCK]
            block_slopes = slopes[block_start : block_start + _TOUCH_BLOCK]
            line_prices = q1 + block_slopes[None, :] * u[:, None]
            touch = np.abs(kprice[:, None] - line_prices) <= tol_atr * katr[:, None]
            touch &= ks[:, None] <= block[None, :]
            counts = touch.sum(axis=0)
            for j, b in enumerate(block):
                if counts[j] < needed:
                    continue
                slope = float(block_slopes[j])
                if not left_done:
                    if i1:
                        ratios = (q1 - clear[:i1]) / (i1 - bar_axis[:i1])
                        left_bound = (
                            float(ratios.min()) if descending else float(ratios.max())
                        )
                    else:
                        left_bound = np.inf if descending else -np.inf
                    left_done = True
                margin = _SLOPE_MARGIN_REL * max(1.0, abs(slope), abs(left_bound))
                if descending:
                    if slope > left_bound + margin:
                        continue
                elif slope < left_bound - margin:
                    continue
                p2_idx = int(pidx[b])
                p2_price = float(pprice[b])
                end = p2_idx + 1
                if not p1_clears:
                    continue
                if end > ratio_end and not right_ratio_tripped:
                    ts = bar_axis[ratio_end:end]
                    ratios = (clear[ts] - q1) / (ts - i1)
                    if not np.isfinite(ratios).all():
                        right_ratio_tripped = True
                    elif descending:
                        right_ratio = max(right_ratio, float(ratios.max()))
                    else:
                        right_ratio = min(right_ratio, float(ratios.min()))
                    ratio_end = end
                if right_ratio_tripped:
                    bars = bar_axis[:end]
                    line_at_bars = q1 + slope * (bars - i1)
                    if descending:
                        if not np.all(clear[:end] <= line_at_bars):
                            continue
                    elif not np.all(clear[:end] >= line_at_bars):
                        continue
                else:
                    lo, hi = (
                        (right_ratio, left_bound) if descending else (left_bound, right_ratio)
                    )
                    scale = max(1.0, abs(slope))
                    if np.isfinite(lo):
                        scale = max(scale, abs(lo))
                    if np.isfinite(hi):
                        scale = max(scale, abs(hi))
                    margin = _SLOPE_MARGIN_REL * scale
                    if not (lo + margin <= slope <= hi - margin):
                        if slope < lo - margin or slope > hi + margin:
                            continue
                        # Too close to the bound to decide from rounded ratios:
                        # fall back to the exact per-bar scan.
                        bars = bar_axis[:end]
                        line_at_bars = q1 + slope * (bars - i1)
                        if descending:
                            if not np.all(clear[:end] <= line_at_bars):
                                continue
                        elif not np.all(clear[:end] >= line_at_bars):
                            continue
                lines.append(
                    Trendline(
                        kind=kind,
                        p1_idx=i1,
                        p1_price=q1,
                        p2_idx=p2_idx,
                        p2_price=p2_price,
                        slope=slope,
                        touches=pidx[ks[touch[:, j]]].astype(int).tolist(),
                    )
                )
    return lines


def _build_trendlines(
    frame: pd.DataFrame,
    *,
    left: int,
    right: int,
    min_touches: int,
    max_span_bars: int,
    tol_atr: float,
) -> list[Trendline]:
    highs, lows = get_swings(frame, None, left, right)
    atr = _atr_array(frame)
    high = frame["high"].to_numpy(dtype=float, copy=False)
    low = frame["low"].to_numpy(dtype=float, copy=False)
    # A resistance line must stay above every high (support below every low)
    # from the left context through p2; margin arrays make that a vector check.
    res_clear = high - tol_atr * atr
    sup_clear = low + tol_atr * atr
    needed = max(3, min_touches)
    lines: list[Trendline] = []
    for kind, pivots, descending, clear in (
        ("resistance", highs, True, res_clear),
        ("support", lows, False, sup_clear),
    ):
        lines.extend(
            _lines_for_kind(
                pivots,
                kind=kind,
                descending=descending,
                clear=clear,
                atr=atr,
                needed=needed,
                max_span_bars=max_span_bars,
                tol_atr=tol_atr,
            )
        )
    return lines


def _overlap_midpoint(a: Trendline, b: Trendline) -> float | None:
    """Midpoint of the two lines' shared bar span, or ``None`` without one."""
    lo = max(a.p1_idx, b.p1_idx)
    hi = min(a.p2_idx, b.p2_idx)
    if lo > hi:
        return None
    return (lo + hi) / 2.0


def _line_priority(line: Trendline) -> tuple:
    """Dedupe order: most touches, longest span, then most recent ``p2``."""
    return (
        -len(line.touches),
        -(line.p2_idx - line.p1_idx),
        -line.p2_idx,
        line.p1_idx,
        line.p2_idx,
    )


class _DedupeIndex:
    """Incremental near-duplicate index shared by the batch and causal paths.

    A line is a duplicate when a kept same-kind line's span overlaps it and, at
    the overlap midpoint, their prices differ by at most ``tol_atr * ATR14``
    and their slopes by at most ``0.1 * ATR14`` per bar.  Interval buckets keep
    the pairwise check local instead of O(lines^2).
    """

    def __init__(self, atr: np.ndarray, *, tol_atr: float) -> None:
        self._atr = atr
        self._tol_atr = tol_atr
        self._buckets: dict[tuple[str, int], list[int]] = {}
        self.kept: list[Trendline] = []

    def add(self, line: Trendline) -> bool:
        """Keep ``line`` unless it duplicates an already-kept one."""
        first = line.p1_idx // _DEDUPE_BUCKET_BARS
        last = line.p2_idx // _DEDUPE_BUCKET_BARS
        candidate_ids: set[int] = set()
        for bucket in range(first, last + 1):
            candidate_ids.update(self._buckets.get((line.kind, bucket), ()))

        for line_id in candidate_ids:
            rep = self.kept[line_id]
            mid = _overlap_midpoint(rep, line)
            if mid is None:
                continue
            mid_idx = int(round(mid))
            a = (
                float(self._atr[mid_idx])
                if 0 <= mid_idx < len(self._atr)
                else 0.0
            )
            if (
                abs(rep.price_at(mid) - line.price_at(mid)) <= self._tol_atr * a
                and abs(rep.slope - line.slope) <= _DEDUPE_SLOPE_ATR * a
            ):
                return False

        line_id = len(self.kept)
        self.kept.append(line)
        for bucket in range(first, last + 1):
            self._buckets.setdefault((line.kind, bucket), []).append(line_id)
        return True


def _dedupe_trendlines(
    lines: list[Trendline], atr: np.ndarray, *, tol_atr: float
) -> list[Trendline]:
    """Collapse near-identical lines, keeping the strongest representative.

    Lines are visited in priority order (most touches, then longest span, then
    most recent ``p2_idx``), so the first member of a cluster is the strongest
    representative.  This batch form is order-independent of the frame's end;
    :func:`detect_signals` uses :class:`_DedupeIndex` incrementally instead so a
    line that is not yet confirmed can never suppress an active one.
    """
    index = _DedupeIndex(atr, tol_atr=tol_atr)
    for line in sorted(lines, key=_line_priority):
        index.add(line)
    return index.kept


def _bar_breaks_envelope(
    line: Trendline,
    j: int,
    high: np.ndarray,
    low: np.ndarray,
    atr: np.ndarray,
    tol_atr: float,
) -> bool:
    """Whether bar ``j`` pierces the line's envelope by more than tolerance."""
    a = float(atr[j]) if 0 <= j < len(atr) else 0.0
    price = line.price_at(j)
    if line.kind == "resistance":
        return bool(high[j] > price + tol_atr * a)
    return bool(low[j] < price - tol_atr * a)


def build_trendlines(
    df,
    *,
    left: int = 2,
    right: int = 2,
    min_touches: int = 3,
    max_span_bars: int = 180,
    tol_atr: float = 0.35,
) -> list[Trendline]:
    """Build support/resistance lines from confirmed swing pivots.

    Resistance lines connect descending swing highs, support lines ascending
    swing lows.  A pair is kept when at least three same-side pivots (endpoints
    included) sit within ``tol_atr * ATR14`` of the line -- with at least one
    pivot strictly between the anchors -- and the two pivots are at most
    ``max_span_bars`` apart.  ``min_touches`` can raise but never lower that
    floor: a two-touch line is rejected even with ``min_touches=2``.  Lines are
    not required to be unbroken -- :func:`detect_signals` handles the break.
    """
    frame = _prepare(df)
    if frame is None:
        return []
    return _build_trendlines(
        frame,
        left=left,
        right=right,
        min_touches=min_touches,
        max_span_bars=max_span_bars,
        tol_atr=tol_atr,
    )


def _fvg_at(
    high: np.ndarray,
    low: np.ndarray,
    i: int,
    direction: int,
) -> dict | None:
    """Three-candle wick FVG at bar ``i``, or ``None``.

    The FVG is defined only by the candle highs/lows: bullish when
    ``low[i] > high[i-2]``, bearish when ``high[i] < low[i-2]``.  There is no
    size threshold beyond that strict inequality.
    """
    if direction not in (1, -1) or i < 2 or i >= len(high) or i >= len(low):
        return None
    if direction == 1:
        if not low[i] > high[i - 2]:
            return None
        bottom, top = float(high[i - 2]), float(low[i])
    else:
        if not high[i] < low[i - 2]:
            return None
        bottom, top = float(high[i]), float(low[i - 2])
    return {
        "index": int(i),
        "direction": int(direction),
        "bottom": bottom,
        "top": top,
        "size": top - bottom,
    }


def detect_fvg(df, i: int, direction: int) -> dict | None:
    """Detect a bullish (``direction=1``) or bearish (``-1``) FVG at bar ``i``.

    FVG is defined only by the candle highs/lows (three-candle imbalance):
    bullish ``low[i] > high[i-2]`` with zone ``[high[i-2], low[i]]``, bearish
    ``high[i] < low[i-2]`` with zone ``[high[i], low[i-2]]``.  No ATR or points
    threshold is applied.
    """
    frame = _prepare(df)
    if frame is None or i < 2 or i >= len(frame):
        return None
    high = frame["high"].to_numpy(dtype=float, copy=False)
    low = frame["low"].to_numpy(dtype=float, copy=False)
    return _fvg_at(high, low, int(i), int(direction))


def _make_signal(
    line: Trendline,
    fvg: dict,
    *,
    i: int,
    entry: float,
    direction: int,
    sl_buffer_pct: float,
) -> dict | None:
    """Build a bracketed signal, or ``None`` when the bracket is unusable."""
    target = float(line.p1_price)
    if direction == 1:
        stop = fvg["bottom"] * (1.0 - sl_buffer_pct / 100.0)
        if not stop < entry < target:
            return None
        risk = entry - stop
        reward = target - entry
    else:
        stop = fvg["top"] * (1.0 + sl_buffer_pct / 100.0)
        if not target < entry < stop:
            return None
        risk = stop - entry
        reward = entry - target
    return {
        "entry_idx": int(i),
        "entry_price": entry,
        "direction": direction,
        "stop": stop,
        "target": target,
        "risk": risk,
        "reward": reward,
        "rr": reward / risk,
        "trendline": asdict(line),
        "fvg": fvg,
    }


def _candidate_key(
    line: Trendline, line_price: float, close_price: float, line_id: int
) -> tuple:
    """Best break at a bar: touches, proximity, p2 recency, then stable ids."""
    return (
        -len(line.touches),
        abs(close_price - line_price),
        -line.p2_idx,
        -(line.p2_idx - line.p1_idx),
        line.p1_idx,
        line_id,
    )


def detect_signals(
    df,
    *,
    left: int = 2,
    right: int = 2,
    min_touches: int = 3,
    fvg_lookback: int = 3,
    sl_buffer_pct: float = 0.0,
    max_hold_bars: int = 60,
    side: str = "both",
    break_tol_atr: float = 0.05,
    max_trendline_age: int = 180,
    htf_filter: bool = True,
    htf_tf: str | None = None,
    htf_ema_fast: int = 20,
    htf_ema_slow: int = 50,
) -> list[dict]:
    """Scan the frame for causal trendline breaks confirmed by an FVG.

    A resistance break is the first bar whose close is above the line (plus
    ``break_tol_atr * ATR``) after a close at or below it; support breaks mirror
    that below the line.  The most recent FVG in
    ``[i - fvg_lookback + 1, i]`` must agree with the break direction; the FVG
    is the pure three-candle high/low imbalance (no ATR or points threshold).
    Trendlines require at least three touches, one of them strictly between
    the anchors.  Near-identical lines are deduplicated first, and at most one
    long and one short signal is emitted per bar (best by touches, then
    distance to the line, then ``p2`` recency).  A line is deactivated once it
    produces a signal.

    The stop sits exactly on the FVG edge by default (``sl_buffer_pct=0``);
    a positive ``sl_buffer_pct`` widens it by that percentage of the edge price.

    With ``htf_filter`` (default on), the higher-timeframe EMA trend restricts
    eligible lines: ``up`` keeps only support, ``down`` only resistance,
    ``range`` both.  ``htf_tf`` overrides the auto cadence map (5m/15m/30m ->
    60m, 60m/4h -> 1D, 1D -> 1W); an unsupported cadence disables the
    restriction.  Every signal reports ``htf_tf``, ``htf_trend`` and the EMA
    spans used.

    ``max_hold_bars`` is accepted for the execution layer; the pure core does
    not simulate exits, so it never appears in a signal.
    """
    if side not in _SIDES:
        raise ValueError(f"side must be one of {_SIDES}, got {side!r}")

    frame = _prepare(df)
    if frame is None:
        return []

    n = len(frame)
    high = frame["high"].to_numpy(dtype=float, copy=False)
    low = frame["low"].to_numpy(dtype=float, copy=False)
    close = frame["close"].to_numpy(dtype=float, copy=False)
    atr = _atr_array(frame)

    htf_rule: str | None = None
    htf_trend_by_bar: list[str | None] = [None] * n
    if isinstance(frame.index, pd.DatetimeIndex) and len(frame.index) >= 2:
        rule = htf_tf if htf_tf is not None else _infer_htf_rule(frame.index)
        if rule:
            try:
                htf_trend_by_bar = _htf_trend_by_bar(
                    frame, rule, htf_ema_fast, htf_ema_slow
                )
            except (TypeError, ValueError):
                htf_trend_by_bar = [None] * n
            else:
                htf_rule = rule

    lines = _build_trendlines(
        frame,
        left=left,
        right=right,
        min_touches=min_touches,
        max_span_bars=180,
        tol_atr=_DEFAULT_TOL_ATR,
    )
    if side == "long":
        lines = [line for line in lines if line.kind == "resistance"]
    elif side == "short":
        lines = [line for line in lines if line.kind == "support"]

    # Dedupe is causal: a line only joins the comparison set once it is usable
    # (``p2 + right``), so an unconfirmed future line can never suppress an
    # already-active one.  Within one availability bar the old priority order
    # still picks the strongest representative; once a line is kept, a later
    # (even stronger) near-duplicate cannot displace it retroactively.
    lines_by_start: dict[int, list[Trendline]] = {}
    for line in lines:
        lines_by_start.setdefault(line.p2_idx + right, []).append(line)
    dedupe = _DedupeIndex(atr, tol_atr=_DEFAULT_TOL_ATR)

    # FVG per bar is independent of the lines, so compute each zone once.
    bull_fvg = [_fvg_at(high, low, i, 1) for i in range(n)]
    bear_fvg = [_fvg_at(high, low, i, -1) for i in range(n)]

    active: dict[int, Trendline] = {}
    expiry: list[tuple[int, int]] = []
    next_id = 0
    last_bull = -1
    last_bear = -1
    lookback = max(1, int(fvg_lookback))
    signals: list[dict] = []

    for i in range(n):
        if bull_fvg[i] is not None:
            last_bull = i
        if bear_fvg[i] is not None:
            last_bear = i

        # A pivot is only usable after ``right`` bars: activate at p2 + right.
        while expiry and expiry[0][0] < i:
            _, line_id = heapq.heappop(expiry)
            active.pop(line_id, None)

        # From p2 until the break bar the line must stay outside the candles.
        if i >= 1:
            j = i - 1
            for line_id in list(active):
                line = active[line_id]
                if j >= line.p2_idx and _bar_breaks_envelope(
                    line, j, high, low, atr, _DEFAULT_TOL_ATR
                ):
                    del active[line_id]

        for line in sorted(lines_by_start.get(i, ()), key=_line_priority):
            kept = dedupe.add(line)
            if not kept or i > line.p2_idx + max_trendline_age:
                continue
            if any(
                _bar_breaks_envelope(line, j, high, low, atr, _DEFAULT_TOL_ATR)
                for j in range(line.p2_idx, i)
            ):
                continue
            active[next_id] = line
            heapq.heappush(expiry, (line.p2_idx + max_trendline_age, next_id))
            next_id += 1

        if i < 1 or not active:
            continue

        a = float(atr[i])
        tol = break_tol_atr * a if a > 0 and np.isfinite(a) else 0.0
        entry = float(close[i])
        htf_trend = htf_trend_by_bar[i]
        allowed_kind = None
        if htf_filter and htf_trend == "up":
            allowed_kind = "support"
        elif htf_filter and htf_trend == "down":
            allowed_kind = "resistance"
        best: dict[int, tuple[tuple, int, dict]] = {}
        for line_id, line in list(active.items()):
            if allowed_kind is not None and line.kind != allowed_kind:
                continue
            line_now = line.price_at(i)
            line_prev = line.price_at(i - 1)
            if line.kind == "resistance":
                if not (close[i] > line_now + tol and close[i - 1] <= line_prev):
                    continue
                fvg = (
                    bull_fvg[last_bull]
                    if last_bull >= i - lookback + 1
                    else None
                )
                if fvg is None:
                    continue
                direction = 1
            else:
                if not (close[i] < line_now - tol and close[i - 1] >= line_prev):
                    continue
                fvg = (
                    bear_fvg[last_bear]
                    if last_bear >= i - lookback + 1
                    else None
                )
                if fvg is None:
                    continue
                direction = -1

            signal = _make_signal(
                line,
                fvg,
                i=i,
                entry=entry,
                direction=direction,
                sl_buffer_pct=sl_buffer_pct,
            )
            if signal is None:
                # The break is real but the bracket is unusable: retire the
                # line instead of emitting a signal with a non-positive edge.
                del active[line_id]
                continue

            signal.update(
                {
                    "htf_tf": htf_rule,
                    "htf_trend": htf_trend,
                    "htf_ema_fast": int(htf_ema_fast),
                    "htf_ema_slow": int(htf_ema_slow),
                }
            )
            key = _candidate_key(line, line_now, entry, line_id)
            current = best.get(direction)
            if current is None or key < current[0]:
                best[direction] = (key, line_id, signal)

        # At most one long and one short signal per bar.
        for direction in (1, -1):
            chosen = best.get(direction)
            if chosen is None:
                continue
            _, line_id, signal = chosen
            signals.append(signal)
            del active[line_id]

    return signals
