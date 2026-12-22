"""Gap-based chart-pattern detectors.

Three pure ``detect(df, ctx) -> list[PatternHit]`` detectors over a normalised
OHLCV frame: Island Reversal, Breakaway Gap and Exhaustion Gap. Every detector
uses strict OHLC price gaps (no overlap between adjacent bar ranges), documents
the exact geometry in its docstring, and emits horizontal gap-edge trendlines
with the gap bars' extremes as pivots.
"""

from __future__ import annotations

import numpy as np
import pandas as pd

from .. import features as F
from .common import flat_line_points, iso_ts, make_hit, register

LOOKBACK = 120
BASE_BARS = 10
ISLAND_MAX_BARS = 8
ISLAND_GAP_PCT = 0.5
TREND_LOOKBACK = 10
TREND_MIN_PCT = 2.0
EXHAUST_TREND_BARS = 30
EXHAUST_MIN_MOVE = 0.10


def _gap_columns(df: pd.DataFrame) -> tuple[np.ndarray, np.ndarray] | None:
    """Float64 ``(high, low)`` arrays for :func:`_gap_at`'s per-bar reads.

    The detectors probe every bar of the scan window, so indexing the columns
    once as arrays avoids rebuilding a pandas Series per probe. Returns
    ``None`` when the frame cannot be read that way (non-numeric values,
    duplicate labels, unfloatable objects); callers then keep the per-bar
    pandas path, so a malformed frame behaves exactly as it did before the
    hoist (same values, same errors) instead of gaining a new failure mode.
    """
    try:
        high_series = df["high"]
        low_series = df["low"]
        if not (
            pd.api.types.is_numeric_dtype(high_series)
            and pd.api.types.is_numeric_dtype(low_series)
        ):
            return None
        high = high_series.to_numpy(dtype=float, copy=False)
        low = low_series.to_numpy(dtype=float, copy=False)
    except (TypeError, ValueError):
        return None
    if high.ndim != 1 or low.ndim != 1 or len(high) != len(df) or len(low) != len(df):
        return None
    return high, low


def _gap_at(
    df: pd.DataFrame,
    i: int,
    columns: tuple[np.ndarray, np.ndarray] | None = None,
) -> dict | None:
    """Strict OHLC gap between bar ``i-1`` and bar ``i``.

    A gap up requires ``low[i] > high[i-1]``; a gap down requires
    ``high[i] < low[i-1]``. The gap zone is ``[lower, upper]`` where the
    *near* edge is the prior bar extreme facing the gap (``high[i-1]`` up,
    ``low[i-1]`` down) and the *far* edge is the new bar extreme facing the gap
    (``low[i]`` up, ``high[i]`` down). A gap is measured in full OHLC range
    separation, so the open necessarily gaps too.

    ``columns`` is the optional ``(high, low)`` array pair from
    :func:`_gap_columns`; passing it makes a scan O(1) per bar instead of a
    pandas Series construction per bar. Values are identical either way, and
    a frame the arrays cannot represent falls back to the per-bar reads.
    """
    if i <= 0 or i >= len(df):
        return None
    pair = columns if columns is not None else _gap_columns(df)
    if pair is not None:
        try:
            high_arr, low_arr = pair
            high = float(high_arr[i])
            low = float(low_arr[i])
            prev_high = float(high_arr[i - 1])
            prev_low = float(low_arr[i - 1])
        except (TypeError, ValueError, IndexError):
            pair = None
    if pair is None:
        high = float(df["high"].iloc[i])
        low = float(df["low"].iloc[i])
        prev_high = float(df["high"].iloc[i - 1])
        prev_low = float(df["low"].iloc[i - 1])
    if low > prev_high:
        lower, upper, sign = prev_high, low, 1
    elif high < prev_low:
        lower, upper, sign = high, prev_low, -1
    else:
        return None
    size = upper - lower
    near = lower if sign > 0 else upper
    far = upper if sign > 0 else lower
    pct = (size / near * 100.0) if near > 0 else 0.0
    return {
        "index": int(i),
        "sign": sign,
        "lower": float(lower),
        "upper": float(upper),
        "near": float(near),
        "far": float(far),
        "size": float(size),
        "pct": float(pct),
        "midpoint": float((lower + upper) / 2.0),
    }


def _gap_clears_threshold(
    gap: dict, atr_val: float, *, pct: float = 0.3, atr_mult: float = 0.25
) -> bool:
    """Gap size >= ``pct`` percent of price OR >= ``atr_mult`` * ATR."""
    price_ok = gap["pct"] >= pct
    atr_ok = atr_val > 0 and gap["size"] >= atr_mult * atr_val
    return bool(price_ok or atr_ok)


def _gap_pivots(df: pd.DataFrame, s: int, gap: dict) -> list[dict]:
    """Gap-bar extremes: prior bar's facing wick and the gap bar's high/low."""
    index = df.index
    prev_high = float(df["high"].iloc[s - 1])
    prev_low = float(df["low"].iloc[s - 1])
    cur_high = float(df["high"].iloc[s])
    cur_low = float(df["low"].iloc[s])
    if gap["sign"] > 0:
        return [
            {"t": iso_ts(index[s - 1]), "price": round(prev_high, 4), "kind": "high"},
            {"t": iso_ts(index[s]), "price": round(cur_low, 4), "kind": "low"},
            {"t": iso_ts(index[s]), "price": round(cur_high, 4), "kind": "high"},
        ]
    return [
        {"t": iso_ts(index[s - 1]), "price": round(prev_low, 4), "kind": "low"},
        {"t": iso_ts(index[s]), "price": round(cur_high, 4), "kind": "high"},
        {"t": iso_ts(index[s]), "price": round(cur_low, 4), "kind": "low"},
    ]


def _gap_trendlines(
    df: pd.DataFrame, gap: dict, start_pos: int, end_pos: int
) -> list[list[dict]]:
    """Horizontal gap-edge levels across the pattern span."""
    return [
        flat_line_points(df, gap["lower"], start_pos, end_pos),
        flat_line_points(df, gap["upper"], start_pos, end_pos),
    ]


def detect_island_reversal(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Island Reversal (top or bottom, per-hit direction).

    Strict OHLC gap definition: a gap up has ``low[s] > high[s-1]`` and a gap
    down has ``high[s] < low[s-1]``. An island is 1-8 consecutive bars ``[s, e]``
    isolated by two gaps of at least 0.5% each:

    * Top island (bearish): prior bar ``s-1`` is the highest high of the prior
      10 bars and closes >=2% above that 10-bar window's start (an uptrend),
      bar ``s`` gaps up, every island bar's low stays above ``high[s-1]``, then
      bar ``e+1`` gaps down with ``high[e+1] < high[s-1]`` (back across the entry
      gap). Confirmation/breakout level is the exit gap's far (lower) edge
      ``high[e+1]``; stop is the exit-gap midpoint ``(low[e]+high[e+1])/2``.
    * Bottom island (bullish): mirror — prior bar ``s-1`` is the lowest low of
      the prior 10 bars in a >=2% decline, bar ``s`` gaps down, every island
      high stays below ``low[s-1]``, then bar ``e+1`` gaps up with
      ``low[e+1] > low[s-1]``. Breakout is the exit gap's far (upper) edge
      ``low[e+1]``; stop is the exit-gap midpoint ``(high[e]+low[e+1])/2``.

    Measured move (pattern height) is ``max(island range, entry gap size, exit
    gap size, 1 ATR)`` projected from the exit gap's far edge. Pivots are the
    entry/exit gap bars' extremes; trendlines are horizontal lines at both gap
    edges of the entry and exit gaps.
    """
    if df is None or len(df) < 30:
        return []
    n = len(df)
    close = df["close"].to_numpy(dtype=float, copy=False)
    high = df["high"].to_numpy(dtype=float, copy=False)
    low = df["low"].to_numpy(dtype=float, copy=False)
    gap_columns = (high, low)
    atr_val = F.atr_value(df)
    lower_scan = max(2, n - LOOKBACK)

    best = None
    # Exit bar x = e + 1; scan most recent first.
    for x in range(n - 1, lower_scan - 1, -1):
        e = x - 1
        if e < 1:
            continue
        exit_gap = _gap_at(df, x, gap_columns)
        if exit_gap is None or exit_gap["pct"] < ISLAND_GAP_PCT:
            continue
        top = exit_gap["sign"] < 0  # gap down exits a top island
        # Longest valid island first: s ascending within the 8-bar cap.
        s_lo = max(1, e - ISLAND_MAX_BARS + 1)
        for s in range(s_lo, e + 1):
            entry_gap = _gap_at(df, s, gap_columns)
            if entry_gap is None or entry_gap["sign"] != -exit_gap["sign"]:
                continue
            if entry_gap["pct"] < ISLAND_GAP_PCT:
                continue
            p = s - 1
            t0 = max(0, p - TREND_LOOKBACK)
            if p - t0 < 1:
                continue
            if top:
                if close[p] < close[t0] * (1.0 + TREND_MIN_PCT / 100.0):
                    continue
                if float(np.max(high[t0 : p + 1])) > high[p] + 1e-9:
                    continue
                if float(np.min(low[s : e + 1])) <= entry_gap["lower"]:
                    continue
                if high[x] >= entry_gap["lower"]:
                    continue
                direction = "bearish"
                breakout = exit_gap["far"]
                opposite = exit_gap["midpoint"]
            else:
                if close[p] > close[t0] * (1.0 - TREND_MIN_PCT / 100.0):
                    continue
                if float(np.min(low[t0 : p + 1])) < low[p] - 1e-9:
                    continue
                if float(np.max(high[s : e + 1])) >= entry_gap["upper"]:
                    continue
                if low[x] <= entry_gap["upper"]:
                    continue
                direction = "bullish"
                breakout = exit_gap["far"]
                opposite = exit_gap["midpoint"]
            island_high = float(np.max(high[s : e + 1]))
            island_low = float(np.min(low[s : e + 1]))
            height = max(
                island_high - island_low,
                entry_gap["size"],
                exit_gap["size"],
                atr_val,
            )
            best = (
                s,
                e,
                x,
                direction,
                breakout,
                opposite,
                height,
                entry_gap,
                exit_gap,
                island_high,
                island_low,
            )
            break
        if best is not None:
            break

    if best is None:
        return []
    s, e, x, direction, breakout, opposite, height, entry_gap, exit_gap, ih, il = best
    start_pos = max(0, s - 1)
    end_pos = x
    trendlines = _gap_trendlines(df, entry_gap, start_pos, end_pos) + _gap_trendlines(
        df, exit_gap, start_pos, end_pos
    )
    pivots = _gap_pivots(df, s, entry_gap) + _gap_pivots(df, x, exit_gap)
    pivots.sort(key=lambda d: d["t"])
    kind = "top" if direction == "bearish" else "bottom"
    notes = (
        f"{kind} island reversal; island bars {s}-{e} ({e - s + 1}), "
        f"entry gap {entry_gap['lower']:.4g}-{entry_gap['upper']:.4g}, "
        f"exit gap {exit_gap['lower']:.4g}-{exit_gap['upper']:.4g}, "
        f"island range {il:.4g}-{ih:.4g}"
    )
    return [
        make_hit(
            "island_reversal",
            df,
            start_pos=start_pos,
            end_pos=end_pos,
            breakout_level=breakout,
            opposite_extreme=opposite,
            pattern_height=height,
            touches=2,
            r2=0.65,
            trendlines=trendlines,
            notes=notes,
            pivots=pivots,
            direction=direction,
        )
    ]


def detect_breakaway_gap(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Breakaway Gap (bullish or bearish continuation, per-hit direction).

    A strict OHLC gap (gap up ``low[s] > high[s-1]``; gap down
    ``high[s] < low[s-1]``) that clears a >=10-bar base/range: for a gap up the
    entire gap bar sits above the prior 10-bar range high and closes above it
    (``low[s] > range_high`` and ``close[s] > range_high``); for a gap down it
    sits and closes below the prior 10-bar range low. Gap size must be >=0.3%
    of the near gap edge OR >=0.25 * ATR(14). Follow-through is required: the
    next two bars ``s+1`` and ``s+2`` must exist and must not fill the gap to
    its near edge (lows > near edge for a gap up; highs < near edge for a gap
    down).

    Breakout level is the gap's far edge (``low[s]`` for a gap up, ``high[s]``
    for a gap down); stop is the gap midpoint; measured-move height is
    ``max(prior base range, gap size, 1 ATR)`` projected from the far edge.
    Pivots are the gap bars' extremes; trendlines are horizontal near/far gap
    edge levels.
    """
    if df is None or len(df) < 30:
        return []
    n = len(df)
    gap_columns = _gap_columns(df)
    atr_val = F.atr_value(df)
    lower_scan = max(BASE_BARS, n - LOOKBACK)
    best = None
    # Need s+2 < n for the two-bar follow-through; scan most recent first.
    for s in range(n - 3, lower_scan - 1, -1):
        if s < BASE_BARS:
            continue
        gap = _gap_at(df, s, gap_columns)
        if gap is None:
            continue
        if not _gap_clears_threshold(gap, atr_val, pct=0.3, atr_mult=0.25):
            continue
        base = df.iloc[s - BASE_BARS : s]
        range_high = float(base["high"].max())
        range_low = float(base["low"].min())
        if gap["sign"] > 0:
            if not (
                float(df["low"].iloc[s]) > range_high
                and float(df["close"].iloc[s]) > range_high
            ):
                continue
            filled = any(
                float(df["low"].iloc[t]) <= gap["lower"] for t in (s + 1, s + 2)
            )
            direction = "bullish"
        else:
            if not (
                float(df["high"].iloc[s]) < range_low
                and float(df["close"].iloc[s]) < range_low
            ):
                continue
            filled = any(
                float(df["high"].iloc[t]) >= gap["upper"] for t in (s + 1, s + 2)
            )
            direction = "bearish"
        if filled:
            continue
        height = max(range_high - range_low, gap["size"], atr_val)
        best = (s, gap, direction, height, range_high, range_low)
        break

    if best is None:
        return []
    s, gap, direction, height, range_high, range_low = best
    start_pos = s - BASE_BARS
    end_pos = s + 2
    notes = (
        f"breakaway gap {direction}; 10-bar base {range_low:.4g}-{range_high:.4g}, "
        f"gap {gap['lower']:.4g}-{gap['upper']:.4g} ({gap['pct']:.2f}%), "
        f"follow-through bars {s + 1}-{s + 2}"
    )
    return [
        make_hit(
            "breakaway_gap",
            df,
            start_pos=start_pos,
            end_pos=end_pos,
            breakout_level=gap["far"],
            opposite_extreme=gap["midpoint"],
            pattern_height=height,
            touches=2,
            r2=0.6,
            trendlines=_gap_trendlines(df, gap, start_pos, end_pos),
            notes=notes,
            pivots=_gap_pivots(df, s, gap),
            direction=direction,
        )
    ]


def detect_exhaustion_gap(df: pd.DataFrame, ctx: dict | None = None) -> list:
    """Exhaustion Gap (bullish or bearish reversal, opposite the gap direction).

    Requires (a) a strict OHLC gap in the direction of a mature prior move of
    at least 10% over at most 30 bars measured on closes leading into the gap
    (``close[s-1]`` vs the lowest prior close for a gap up / highest prior close
    for a gap down), (b) gap size >=0.3% of price OR >=0.25 * ATR(14), and
    (c) failure: within 1-3 bars after the gap (bars ``s+1..s+3``) a close
    returns inside the gap or through it — for a gap up ``close[t] < gap upper
    edge (low[s])``; for a gap down ``close[t] > gap lower edge (high[s])``.
    An upside gap therefore yields a bearish hit; a downside gap a bullish hit.

    Breakout level is the gap's far edge (``low[s]`` up / ``high[s]`` down).
    Stop is the opposite extreme of the gap candle on the reversal side
    (``high[s]`` for an upside gap, ``low[s]`` for a downside gap), capped by
    the shared ATR stop rule. Measured-move height is the magnitude of the
    mature prior move, with a 2-ATR floor, projected from the far edge. Pivots
    are the gap bars' extremes; trendlines are horizontal gap-edge levels.
    """
    if df is None or len(df) < 30:
        return []
    n = len(df)
    close = df["close"].to_numpy(dtype=float, copy=False)
    gap_columns = _gap_columns(df)
    atr_val = F.atr_value(df)
    lower_scan = max(1, n - LOOKBACK)
    best = None
    for s in range(n - 2, lower_scan - 1, -1):
        if s + 1 >= n:
            continue
        gap = _gap_at(df, s, gap_columns)
        if gap is None:
            continue
        if not _gap_clears_threshold(gap, atr_val, pct=0.3, atr_mult=0.25):
            continue
        t0 = max(0, s - EXHAUST_TREND_BARS)
        prior_close = close[t0:s]
        if len(prior_close) < 2:
            continue
        fail = None
        if gap["sign"] > 0:
            ref_low = float(np.min(prior_close))
            if ref_low <= 0:
                continue
            move = (float(close[s - 1]) - ref_low) / ref_low
            if move < EXHAUST_MIN_MOVE:
                continue
            opposite_edge = float(df["high"].iloc[s])
            if opposite_edge <= gap["far"]:
                continue
            for t in range(s + 1, min(s + 3, n - 1) + 1):
                if close[t] < gap["upper"]:
                    fail = t
                    break
            if fail is None:
                continue
            direction = "bearish"
            move_abs = float(close[s - 1]) - ref_low
        else:
            ref_high = float(np.max(prior_close))
            if ref_high <= 0:
                continue
            move = (ref_high - float(close[s - 1])) / ref_high
            if move < EXHAUST_MIN_MOVE:
                continue
            opposite_edge = float(df["low"].iloc[s])
            if opposite_edge >= gap["far"]:
                continue
            for t in range(s + 1, min(s + 3, n - 1) + 1):
                if close[t] > gap["lower"]:
                    fail = t
                    break
            if fail is None:
                continue
            direction = "bullish"
            move_abs = ref_high - float(close[s - 1])
        height = max(move_abs, 2.0 * atr_val)
        best = (s, fail, t0, gap, direction, opposite_edge, height, move * 100.0)
        break

    if best is None:
        return []
    s, fail, t0, gap, direction, opposite_edge, height, move_pct = best
    start_pos = t0
    end_pos = fail
    notes = (
        f"exhaustion gap ({'up' if gap['sign'] > 0 else 'down'}); prior move "
        f"{move_pct:.2f}% over {s - t0} bars, gap {gap['lower']:.4g}-"
        f"{gap['upper']:.4g} ({gap['pct']:.2f}%), failed on bar {fail}"
    )
    return [
        make_hit(
            "exhaustion_gap",
            df,
            start_pos=start_pos,
            end_pos=end_pos,
            breakout_level=gap["far"],
            opposite_extreme=opposite_edge,
            pattern_height=height,
            touches=2,
            r2=0.55,
            trendlines=_gap_trendlines(df, gap, start_pos, end_pos),
            notes=notes,
            pivots=_gap_pivots(df, s, gap),
            direction=direction,
        )
    ]


register("island_reversal", detect_island_reversal)
register("breakaway_gap", detect_breakaway_gap)
register("exhaustion_gap", detect_exhaustion_gap)
