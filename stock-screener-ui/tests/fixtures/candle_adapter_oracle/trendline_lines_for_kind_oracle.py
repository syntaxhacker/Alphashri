# FROZEN ORACLE -- not production code.
# Pre-round-4 copy of _lines_for_kind from backtest/trendline_fvg.py
# (working tree at 2026-12-22, behaviour identical to HEAD
# 9502d52370e5bfe8d3e96bd35db16328cb2d6677).
# Used only by tests/test_candle_adapter_differential.py. Never import from
# app code; do not edit to match new behaviour -- the point is that it stays
# the old implementation.
import numpy as np

from backtest.trendline_fvg import (
    _SLOPE_MARGIN_REL,
    _TOUCH_BLOCK,
    Trendline,
    _slope_margin,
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
