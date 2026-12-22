"""Frozen oracle for the breakout scan (``_first_cross`` and its adapters).

The scan reads the close column positionally and hoists the direction branch;
positions, bounds and strict comparisons must stay exactly as the scalar
reference loop had them.
"""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from chart_patterns.detectors import common as C

pytestmark = pytest.mark.unit


def frame(n: int = 80) -> pd.DataFrame:
    i = np.arange(n, dtype=float)
    close = np.round(100.0 + 5.0 * np.sin(i / 3.0) + i * 0.1, 2)
    high = np.round(close + 2.0 + (i % 3) * 0.3, 2)
    low = np.round(close - 2.0 - (i % 3) * 0.2, 2)
    open_ = np.round(close - 0.5, 2)
    idx = pd.date_range("2024-03-01", periods=n, freq="D", tz="UTC")
    return pd.DataFrame(
        {
            "open": open_,
            "high": high,
            "low": low,
            "close": close,
            "volume": np.full(n, 1000.0),
        },
        index=idx,
    )


def reference_first_cross(df, x_from, direction, level_at):
    close = df["close"].to_numpy(dtype=float, copy=False)
    for x in range(max(0, int(x_from)), len(close)):
        level = level_at(x)
        if direction == "bearish":
            if close[x] < level:
                return x
        elif close[x] > level:
            return x
    return None


def test_breakout_pos_frozen_oracle():
    df = frame()
    assert C.breakout_pos(df, 0, 110.0, "bullish") == 60
    assert C.breakout_pos(df, 30, 110.0, "bullish") == 60
    assert C.breakout_pos(df, 0, 97.0, "bearish") == 13
    assert C.breakout_pos(df, 14, 97.0, "bearish") == 14
    # Non-positive level is never a boundary; out-of-range start finds nothing.
    assert C.breakout_pos(df, 0, 0.0, "bullish") is None
    assert C.breakout_pos(df, 500, 110.0, "bullish") is None
    # Strict comparison: bar 0 equals the level and is not a cross; bar 1 is.
    assert C.breakout_pos(df, 0, float(df["close"].iloc[0]), "bullish") == 1


def test_line_breakout_pos_frozen_oracle():
    df = frame()
    assert C.line_breakout_pos(df, 0, -0.2, 110.0, "bullish") == 22
    assert C.line_breakout_pos(df, 0, 0.2, 95.0, "bullish") == 0
    assert C.line_breakout_pos(df, 0, 0.1, 92.0, "bearish") is None
    assert C.line_breakout_pos(df, 0, -0.1, 108.0, "bearish") == 0
    # Negative starts clamp to the first bar; past-the-end starts find nothing.
    assert C.line_breakout_pos(df, -5, 0.2, 95.0, "bullish") == 0
    assert C.line_breakout_pos(df, 500, 0.2, 95.0, "bullish") is None


@pytest.mark.parametrize("x_from", [-10, 0, 7, 79, 80, 500])
@pytest.mark.parametrize("direction", ["bullish", "bearish"])
@pytest.mark.parametrize("slope,intercept", [(0.15, 92.0), (-0.15, 108.0), (0.0, 101.0)])
def test_matches_the_scalar_reference_scan(x_from, direction, slope, intercept):
    df = frame()

    def level_at(x: int) -> float:
        return slope * x + intercept

    assert C._first_cross(df, x_from, direction, level_at) == reference_first_cross(
        df, x_from, direction, level_at
    )
