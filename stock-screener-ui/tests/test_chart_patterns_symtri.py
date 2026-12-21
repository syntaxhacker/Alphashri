"""Focused tests for Symmetric Triangle and Broadening Formation detectors.

Close series are zigzags through anchor points between converging
(descending highs / ascending lows) or diverging boundaries, so the
envelope fits see clean swing structure.
"""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from chart_patterns import features as F
from chart_patterns.detectors.continuation import (
    detect_broadening_formation,
    detect_symmetric_triangle,
)
from chart_patterns.detectors.common import DETECTORS

pytestmark = pytest.mark.unit


def frame(anchors):
    anchors = sorted(anchors)
    n = anchors[-1][0] + 1
    closes = np.interp(np.arange(n), [a[0] for a in anchors], [a[1] for a in anchors])
    idx = pd.date_range("2024-01-01", periods=n, freq="D", tz="UTC")
    opens = np.concatenate([[closes[0]], closes[:-1]])
    df = pd.DataFrame(
        {
            "open": opens,
            "high": np.maximum(opens, closes) * 1.003,
            "low": np.minimum(opens, closes) * 0.997,
            "close": closes,
            "volume": np.full(n, 1000.0),
        },
        index=idx,
    )
    return F.normalize_ohlcv(df)


# Converging zigzag: highs 116 -> 110 -> 104 falling, lows 94 -> 98 -> 101 rising.
SYM_UP = [(0, 116), (12, 94), (24, 110), (36, 98), (48, 104), (60, 101), (68, 103), (72, 113)]
SYM_DOWN = [(0, 84), (12, 106), (24, 90), (36, 102), (48, 96), (60, 99), (68, 97), (72, 87)]
SYM_FORMING = [(0, 116), (8, 92), (16, 112), (24, 95), (32, 108), (40, 98), (48, 104), (56, 100), (64, 100), (72, 100)]
# Parallel oscillation (rectangle-like): neither converging nor diverging.
PARALLEL = [(0, 110), (12, 90), (24, 110), (36, 90), (48, 110), (60, 90), (72, 110)]
# Diverging zigzag: highs 104 -> 112 -> 120 rising, lows 96... wait lows fall.
BROAD_UP = [(0, 104), (12, 96), (24, 112), (36, 88), (48, 120), (60, 80), (72, 126)]
BROAD_DOWN = [(0, 96), (12, 104), (24, 88), (36, 112), (48, 80), (60, 120), (72, 74)]


def _one(fn, anchors):
    hits = fn(frame(anchors), {}) or []
    assert hits, f"{fn.__name__} did not fire"
    return hits[0]


def test_symmetric_triangle_direction_is_as_of_the_hit_end():
    """Direction is decided at the hit's own end, not at the frame's last bar.

    The envelope ends before the final rally to 113, so at its own end price is
    still inside and nearer support -> bearish. The old guard read
    ``close[-1]`` and leaked that later rally in as a "bullish breakout".
    """
    hit = _one(detect_symmetric_triangle, SYM_UP)
    assert hit.pattern_id == "symmetric_triangle"
    assert hit.direction == "bearish"
    assert hit.stop > hit.breakout_level  # bearish geometry


def test_symmetric_triangle_direction_mirror():
    hit = _one(detect_symmetric_triangle, SYM_DOWN)
    assert hit.direction == "bullish"
    assert hit.stop < hit.breakout_level


def test_symmetric_triangle_forming_inside():
    hit = _one(detect_symmetric_triangle, SYM_FORMING)
    assert hit.status == "forming"


def test_symmetric_triangle_rejects_parallel_bounds():
    assert detect_symmetric_triangle(frame(PARALLEL), {}) in ([], None) or not detect_symmetric_triangle(frame(PARALLEL), {})


def test_broadening_direction_is_as_of_the_hit_end():
    hit = _one(detect_broadening_formation, BROAD_UP)
    assert hit.pattern_id == "broadening_formation"
    assert hit.direction == "bearish"
    assert hit.stop > hit.breakout_level


def test_broadening_direction_mirror():
    hit = _one(detect_broadening_formation, BROAD_DOWN)
    assert hit.direction == "bullish"
    assert hit.stop < hit.breakout_level


def test_broadening_rejects_converging():
    hits = detect_broadening_formation(frame(SYM_UP), {}) or []
    assert hits == []


def test_both_registered():
    registered = dict(DETECTORS)
    assert "symmetric_triangle" in registered
    assert "broadening_formation" in registered
