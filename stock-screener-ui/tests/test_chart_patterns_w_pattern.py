"""Focused tests for the W Pattern / Inverse W reversal detectors.

Synthetic piecewise-linear OHLCV frames only: W is a bullish double-bottom
variant with a central peak and a horizontal upper neckline; Inverse W is the
bearish M / double-top mirror with a horizontal lower neckline.
"""

from __future__ import annotations

import numpy as np
import pytest

from chart_patterns import features as F
from chart_patterns import store
from chart_patterns.detectors.common import DETECTORS
from tests.helpers.chart_frames import frame

pytestmark = pytest.mark.unit


def interp(anchors, n: int) -> np.ndarray:
    anchors = sorted(anchors)
    return np.interp(
        np.arange(n), [a[0] for a in anchors], [a[1] for a in anchors]
    )


def detector(pattern_id: str):
    return dict(DETECTORS)[pattern_id]


def _detect(pattern_id: str, df):
    normalised = F.normalize_ohlcv(df)
    return normalised, (detector(pattern_id)(normalised, {}) or [])


def _w_pattern():
    n = 72
    anchors = [(0, 110), (10, 100), (25, 115), (40, 100), (55, 118), (n - 1, 121)]
    return frame(interp(anchors, n))


def _inverse_w():
    n = 72
    anchors = [(0, 110), (10, 120), (25, 105), (40, 120), (55, 102), (n - 1, 101)]
    return frame(interp(anchors, n))


def _horizontal(line) -> bool:
    return (
        len(line) >= 2
        and line[0]["price"] == pytest.approx(line[-1]["price"], abs=1e-6)
    )


def test_w_pattern_confirmed_geometry():
    df, hits = _detect("w_pattern", _w_pattern())
    assert hits, "W pattern did not fire on its synthetic geometry"
    hit = hits[0]
    assert hit.pattern_id == "w_pattern"
    assert hit.family == "reversal"
    assert hit.direction == "bullish"
    assert hit.status == "confirmed"

    expected_neck = float(df["high"].iloc[10:41].max())
    assert hit.breakout_level == pytest.approx(expected_neck, rel=1e-6)
    assert hit.target > hit.breakout_level > hit.stop

    necklines = [
        line
        for line in hit.trendlines
        if _horizontal(line)
        and line[0]["price"] == pytest.approx(hit.breakout_level, rel=1e-6)
    ]
    assert necklines, "missing horizontal upper neckline at breakout_level"
    assert any(
        len(line) >= 2 and max(p["price"] for p in line) < hit.breakout_level
        for line in hit.trendlines
    ), "missing lower support line through the bottoms"

    kinds = {p["kind"] for p in hit.pivots}
    assert "low" in kinds and "high" in kinds
    assert hit.pivots


def test_w_pattern_forming_below_neckline():
    n = 60
    # Two equal bottoms + central peak, then a lift to just below the neckline
    # without ever closing above it.
    anchors = [(0, 110), (10, 100), (25, 115), (40, 100), (52, 111), (59, 114)]
    df, hits = _detect("w_pattern", frame(interp(anchors, n)))
    assert hits
    hit = hits[0]
    assert hit.status in {"forming", "marginal"}
    assert hit.end_price < hit.breakout_level


def test_w_pattern_failed_after_crossback():
    n = 72
    # Break above the neckline, then close back down near the middle of the range.
    anchors = [
        (0, 112), (10, 100), (25, 117), (40, 100),
        (48, 119), (60, 109), (71, 110),
    ]
    df, hits = _detect("w_pattern", frame(interp(anchors, n)))
    assert hits
    hit = hits[0]
    assert hit.status == "failed"
    assert float(df["close"].iloc[-1]) < hit.breakout_level


def test_w_pattern_rejects_unequal_lows():
    n = 60
    # Second low is ~7.5% above the first (>4% tolerance).
    anchors = [(0, 115), (10, 100), (25, 116), (40, 108), (55, 120)]
    _, hits = _detect("w_pattern", frame(interp(anchors, n)))
    assert hits == []


def test_w_pattern_rejects_undercut_after_second_bottom():
    n = 72
    # Clean W until B2, then price breaks below the base before later rallying
    # above the neckline: the support did not hold, so this is not a W.
    anchors = [
        (0, 112), (10, 100), (25, 117), (40, 100),
        (50, 92), (58, 118), (71, 121),
    ]
    _, hits = _detect("w_pattern", frame(interp(anchors, n)))
    assert hits == []


def test_w_pattern_rejects_intervening_lower_low():
    n = 64
    # B1 at 100, a deeper 96 low between the legs, then a 100 test: the detector
    # must not label the first 100 and final 100 as the two bottoms.
    anchors = [
        (0, 112), (10, 100), (20, 96), (28, 117),
        (40, 100), (52, 119), (63, 121),
    ]
    df, hits = _detect("w_pattern", frame(interp(anchors, n)))
    if hits:
        lows = sorted(p["price"] for p in hits[0].pivots if p["kind"] == "low")
        assert min(lows) == pytest.approx(95.5, abs=0.01)


def test_w_pattern_rejects_single_v_shaped_low():
    n = 60
    anchors = [(0, 115), (30, 95), (59, 118)]
    _, hits = _detect("w_pattern", frame(interp(anchors, n)))
    assert hits == []


@pytest.mark.parametrize(
    "closes",
    [
        np.linspace(100, 140, 80),
        np.linspace(140, 100, 80),
        np.full(80, 100.0),
    ],
)
def test_w_pattern_rejects_monotonic_or_flat_frames(closes):
    _, hits = _detect("w_pattern", frame(closes))
    assert hits == []


def test_w_pattern_rejects_short_frame():
    n = 39
    # A clear W shape and breakout, but below the 40-bar pre-gate.
    anchors = [
        (0, 110), (6, 100), (15, 115), (24, 100),
        (34, 118), (38, 120),
    ]
    _, hits = _detect("w_pattern", frame(interp(anchors, n)))
    assert hits == []


def test_inverse_w_confirmed_geometry():
    df, hits = _detect("inverse_w", _inverse_w())
    assert hits, "Inverse W did not fire on its synthetic geometry"
    hit = hits[0]
    assert hit.pattern_id == "inverse_w"
    assert hit.family == "reversal"
    assert hit.direction == "bearish"
    assert hit.status == "confirmed"

    expected_neck = float(df["low"].iloc[10:41].min())
    assert hit.breakout_level == pytest.approx(expected_neck, rel=1e-6)
    assert hit.target < hit.breakout_level < hit.stop

    necklines = [
        line
        for line in hit.trendlines
        if _horizontal(line)
        and line[0]["price"] == pytest.approx(hit.breakout_level, rel=1e-6)
    ]
    assert necklines, "missing horizontal lower neckline at breakout_level"
    assert any(
        len(line) >= 2 and min(p["price"] for p in line) > hit.breakout_level
        for line in hit.trendlines
    ), "missing upper resistance line through the tops"

    kinds = {p["kind"] for p in hit.pivots}
    assert "low" in kinds and "high" in kinds
    assert hit.pivots


def test_inverse_w_rejects_unequal_tops():
    n = 60
    # Second top is ~7.7% below the first (>4% tolerance).
    anchors = [(0, 110), (10, 120), (25, 104), (40, 111), (55, 100)]
    _, hits = _detect("inverse_w", frame(interp(anchors, n)))
    assert hits == []


def test_inverse_w_rejects_breakout_above_top_after_second_top():
    n = 72
    # M forms, then price surges above the tops before finally selling off
    # below the neckline: resistance failed, so this is not an Inverse W.
    anchors = [
        (0, 108), (10, 120), (25, 103), (40, 120),
        (50, 128), (58, 102), (71, 99),
    ]
    _, hits = _detect("inverse_w", frame(interp(anchors, n)))
    assert hits == []


def test_inverse_w_rejects_intervening_higher_high():
    n = 64
    # T1 at 120, a higher 124 spike between the tops, then a 120 retest: the
    # detector must not label the two 120 highs as T1/T2.
    anchors = [
        (0, 108), (10, 120), (20, 124), (28, 103),
        (40, 120), (52, 100), (63, 98),
    ]
    df, hits = _detect("inverse_w", frame(interp(anchors, n)))
    if hits:
        highs = sorted(p["price"] for p in hits[0].pivots if p["kind"] == "high")
        assert max(highs) == pytest.approx(124.5, abs=0.01)


def test_inverse_w_rejects_short_frame():
    n = 39
    # A clear M shape and breakdown, but below the 40-bar pre-gate.
    anchors = [
        (0, 110), (6, 120), (15, 105), (24, 120),
        (34, 102), (38, 100),
    ]
    _, hits = _detect("inverse_w", frame(interp(anchors, n)))
    assert hits == []


def test_build_key_points_w_pattern_labels():
    points = store.build_key_points(
        {
            "pattern_id": "w_pattern",
            "pivots": [
                {"t": "2026-01-02", "price": 100.0, "kind": "low"},
                {"t": "2026-01-10", "price": 115.0, "kind": "high"},
                {"t": "2026-01-20", "price": 100.0, "kind": "low"},
            ],
        }
    )
    by_label = {p["label"]: p for p in points}
    assert {"B1", "B2", "N1"} <= set(by_label)
    assert by_label["B1"]["price"] == pytest.approx(100.0)
    assert by_label["B2"]["price"] == pytest.approx(100.0)
    assert by_label["N1"]["price"] == pytest.approx(115.0)
    assert by_label["B1"]["kind"] == "low"
    assert by_label["B2"]["kind"] == "low"
    assert by_label["N1"]["kind"] == "high"


def test_build_key_points_inverse_w_labels():
    points = store.build_key_points(
        {
            "pattern_id": "inverse_w",
            "pivots": [
                {"t": "2026-01-02", "price": 120.0, "kind": "high"},
                {"t": "2026-01-10", "price": 105.0, "kind": "low"},
                {"t": "2026-01-20", "price": 120.0, "kind": "high"},
            ],
        }
    )
    by_label = {p["label"]: p for p in points}
    assert {"T1", "T2", "N1"} <= set(by_label)
    assert by_label["T1"]["price"] == pytest.approx(120.0)
    assert by_label["T2"]["price"] == pytest.approx(120.0)
    assert by_label["N1"]["price"] == pytest.approx(105.0)
    assert by_label["T1"]["kind"] == "high"
    assert by_label["T2"]["kind"] == "high"
    assert by_label["N1"]["kind"] == "low"
