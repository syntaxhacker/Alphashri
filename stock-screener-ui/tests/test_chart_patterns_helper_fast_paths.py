"""Equivalence guards for the fast paths added to the chart-pattern helpers.

Each fast path must return exactly what the straightforward reference
implementation returns: ``atr_value_at`` indexes a cached full ATR series
instead of recomputing it on a prefix slice, ``_gap_at`` may read hoisted
column arrays instead of per-bar pandas Series, and ``candles_to_series``
reads column arrays instead of an ``iterrows`` loop. Synthetic frames only -
no network, no DB, no broker.
"""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from chart_patterns import features as F
from chart_patterns.candles import candles_to_series
from chart_patterns.detectors.common import atr_value_at
from chart_patterns.detectors.gaps import _gap_at, _gap_columns
from common.numbers import to_float

pytestmark = pytest.mark.unit


def _frame(n: int = 80, seed: int = 7) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    close = 100.0 * np.exp(np.cumsum(rng.normal(0.0, 0.01, size=n)))
    open_ = np.concatenate(([100.0], close[:-1]))
    high = np.maximum(open_, close) * (1.0 + rng.uniform(0.0, 0.008, size=n))
    low = np.minimum(open_, close) * (1.0 - rng.uniform(0.0, 0.008, size=n))
    index = pd.date_range(end=pd.Timestamp("2024-01-01 09:15:00"), periods=n, freq="1D")
    return pd.DataFrame(
        {"open": open_, "high": high, "low": low, "close": close,
         "volume": rng.integers(1_000, 100_000, size=n).astype(float)},
        index=index,
    )


def _reference_series(df: pd.DataFrame, limit: int = 300) -> list[dict]:
    out_df = df.tail(int(limit)) if limit and limit > 0 else df
    series: list[dict] = []
    for idx, row in out_df.iterrows():
        t = idx.isoformat() if hasattr(idx, "isoformat") else str(idx)
        series.append({
            "t": t,
            "o": to_float(row.get("open")),
            "h": to_float(row.get("high")),
            "l": to_float(row.get("low")),
            "c": to_float(row.get("close")),
            "v": to_float(row.get("volume")),
        })
    return series


def test_atr_value_at_matches_prefix_recompute_at_every_bar():
    df = _frame()
    last = len(df) - 1
    for pos in range(len(df)):
        expected = F.atr_value(df, 14) if pos == last else F.atr_value(df.iloc[: pos + 1], 14)
        assert atr_value_at(df, pos) == expected, pos


def test_atr_value_at_matches_prefix_recompute_on_short_and_flat_frames():
    df = _frame()
    for n in (1, 2, 3, 5, 13, 14, 15):
        short = df.iloc[:n].copy()
        for pos in range(n):
            expected = (
                F.atr_value(short, 14) if pos == n - 1
                else F.atr_value(short.iloc[: pos + 1], 14)
            )
            assert atr_value_at(short, pos) == expected, (n, pos)
    flat = df.copy()
    flat[["open", "high", "low", "close"]] = 100.0
    for pos in range(len(flat)):
        expected = (
            F.atr_value(flat, 14) if pos == len(flat) - 1
            else F.atr_value(flat.iloc[: pos + 1], 14)
        )
        assert atr_value_at(flat, pos) == expected, pos


def _reference_gap_at(df: pd.DataFrame, i: int) -> dict | None:
    """Independent per-bar reference: pandas Series reads, inline geometry."""
    if i <= 0 or i >= len(df):
        return None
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


def _gappy_frame() -> pd.DataFrame:
    """Frame with a gap up (bar 5), a gap down (bar 8) and ordinary bars."""
    index = pd.date_range("2024-01-01 09:15:00", periods=10, freq="1D")
    return pd.DataFrame(
        {
            "open": [100.0, 101.0, 102.0, 103.0, 104.0, 115.0, 116.0, 117.0, 89.0, 90.0],
            "high": [101.0, 102.0, 103.0, 104.0, 105.0, 116.0, 117.0, 118.0, 90.0, 91.0],
            "low": [99.0, 100.0, 101.0, 102.0, 103.0, 114.0, 115.0, 116.0, 88.0, 89.0],
            "close": [100.0, 101.0, 102.0, 103.0, 104.0, 115.0, 116.0, 117.0, 89.0, 90.0],
            "volume": [1000.0] * 10,
        },
        index=index,
    )


def test_gap_at_hoisted_columns_match_independent_series_reference():
    df = _gappy_frame()
    high, low = _gap_columns(df)
    # Array-backed, not a passthrough of the frame/Series, and exactly the
    # column values the per-bar reference reads.
    assert isinstance(high, np.ndarray) and isinstance(low, np.ndarray)
    assert high.dtype == np.float64 and low.dtype == np.float64
    assert np.array_equal(high, df["high"].to_numpy(dtype=float))
    assert np.array_equal(low, df["low"].to_numpy(dtype=float))
    columns = (high, low)
    signs = set()
    for i in range(-1, len(df) + 1):
        expected = _reference_gap_at(df, i)
        assert _gap_at(df, i, columns) == expected, i
        assert _gap_at(df, i) == expected, i
        if expected is not None:
            signs.add(expected["sign"])
    assert signs == {1, -1}  # both gap directions really occurred


def test_gap_at_malformed_frame_keeps_the_per_bar_path():
    df = _frame(10)
    malformed = df.copy()
    malformed["high"] = malformed["high"].astype(object)
    malformed.iloc[3, malformed.columns.get_loc("high")] = "not-a-number"
    assert _gap_columns(malformed) is None
    with pytest.raises(ValueError):  # exactly what the per-bar read always raised
        _gap_at(malformed, 3)

    duplicate = df.copy()
    duplicate.columns = ["open", "high", "low", "close", "high"]
    assert _gap_columns(duplicate) is None
    with pytest.raises(TypeError):
        _gap_at(duplicate, 3)


def test_candles_to_series_matches_row_reference():
    df = _frame(120)
    with_nan = df.copy()
    with_nan.iloc[::5, with_nan.columns.get_loc("close")] = np.nan
    int_volume = df.copy()
    int_volume["volume"] = 5
    for frame in (df, df.head(7), with_nan, int_volume, df.reset_index(drop=True)):
        for limit in (300, 0, 5, len(frame), -1, None):
            assert candles_to_series(frame, limit) == _reference_series(frame, limit)


def test_candles_to_series_matches_row_reference_for_non_finite_and_mixed_values():
    df = _frame(30)
    dirty = df.copy()
    dirty.iloc[0, dirty.columns.get_loc("close")] = np.inf
    dirty.iloc[1, dirty.columns.get_loc("close")] = -np.inf
    dirty.iloc[2, dirty.columns.get_loc("close")] = np.nan
    mixed = df.copy()
    mixed["volume"] = mixed["volume"].astype(object)
    mixed.iloc[3, mixed.columns.get_loc("volume")] = None
    duplicate = df.head(6).copy()
    duplicate.columns = ["open", "high", "low", "close", "open"]
    for frame in (dirty, mixed, duplicate):
        for limit in (None, 4):
            # Fast path and iterrows fallback must agree: to_float maps
            # inf/-inf/NaN/None to 0.0, and duplicate labels take the fallback.
            assert candles_to_series(frame, limit) == _reference_series(frame, limit)


def test_candles_to_series_falls_back_for_unreadable_frames():
    df = _frame(20)
    assert candles_to_series(df.drop(columns=["volume"])) == _reference_series(
        df.drop(columns=["volume"])
    )
    object_col = df.copy()
    object_col["close"] = "x"
    assert candles_to_series(object_col) == _reference_series(object_col)
    duplicate = df.copy()
    duplicate.columns = ["open", "high", "low", "close", "open"]
    assert candles_to_series(duplicate) == _reference_series(duplicate)
