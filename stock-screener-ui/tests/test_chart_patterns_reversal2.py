"""Focused tests for the reversal-mirror detectors in ``reversal.py``.

Synthetic piecewise-linear OHLCV frames only, following the same builder style
as ``test_chart_patterns_w_pattern.py``: Triple Top, Diamond Top, V Bottom /
V Top and the two directional 1-2-3 Reversal variants.
"""

from __future__ import annotations

import numpy as np
import pytest

from chart_patterns import features as F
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


def _pivot_at(df, hit, pos: int, price: float, kind: str):
    iso = df.index[pos].isoformat()
    return any(
        p["t"] == iso
        and p["kind"] == kind
        and p["price"] == pytest.approx(price, abs=1e-6)
        for p in hit.pivots
    )


def _horizontal(line) -> bool:
    return (
        len(line) >= 2
        and line[0]["price"] == pytest.approx(line[-1]["price"], abs=1e-6)
    )


# ---------------------------------------------------------------------------
# Triple Top
# ---------------------------------------------------------------------------

def _triple_top():
    n = 70
    anchors = [(0, 88), (10, 100), (20, 85), (30, 100), (45, 85), (52, 100), (65, 82)]
    return frame(interp(anchors, n))


def test_triple_top_confirmed_geometry():
    df, hits = _detect("triple_top", _triple_top())
    assert hits
    hit = hits[0]
    assert hit.pattern_id == "triple_top"
    assert hit.family == "reversal"
    assert hit.direction == "bearish"
    assert hit.status == "confirmed"

    expected_neck = float(df["low"].iloc[10:53].min())
    assert hit.breakout_level == pytest.approx(expected_neck, rel=1e-6)
    assert hit.target < hit.breakout_level < hit.stop
    assert hit.target == pytest.approx(
        hit.breakout_level - (float(df["high"].max()) - expected_neck), rel=1e-3
    )

    for pos in (10, 30, 52):
        assert _pivot_at(df, hit, pos, float(df["high"].iloc[pos]), "high")
    assert _pivot_at(df, hit, 20, float(df["low"].iloc[20]), "low")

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


def test_triple_top_forming_above_neckline():
    n = 70
    anchors = [
        (0, 88), (10, 100), (20, 85), (30, 100),
        (45, 85), (52, 100), (60, 86), (69, 86),
    ]
    df, hits = _detect("triple_top", frame(interp(anchors, n)))
    assert hits
    hit = hits[0]
    # Status is decided at the hit's end bar (third top + 2, no breakdown yet).
    # There the close is well ABOVE the neckline (the wrong side for a bearish
    # top), beyond the 2% proximity band, so common._status_from_close calls the
    # setup stale ("failed"). The old trailing-window status was "forming" only
    # because later bars had already brought price down near the neckline.
    assert hit.status == "failed"
    assert hit.end_price > hit.breakout_level


def test_triple_top_rejects_unequal_tops():
    n = 70
    # Third top is ~7% above the other two (>4.5% spread).
    anchors = [
        (0, 88), (10, 100), (20, 85), (30, 108),
        (45, 85), (52, 100), (65, 80),
    ]
    _, hits = _detect("triple_top", frame(interp(anchors, n)))
    assert hits == []


def test_triple_top_rejects_higher_intervening_high():
    n = 70
    # A much higher spike between the nominal tops invalidates the triple top.
    anchors = [
        (0, 88), (10, 100), (20, 85), (30, 130),
        (45, 85), (52, 100), (65, 80),
    ]
    _, hits = _detect("triple_top", frame(interp(anchors, n)))
    assert hits == []


# ---------------------------------------------------------------------------
# Diamond Top
# ---------------------------------------------------------------------------

def _diamond_top():
    n = 60
    anchors = [
        (0, 96), (4, 100), (11, 92), (18, 104), (25, 87), (32, 101),
        (38, 90), (45, 97), (51, 92), (53, 95), (59, 84),
    ]
    return frame(interp(anchors, n))


def test_diamond_top_confirmed_geometry():
    df, hits = _detect("diamond_top", _diamond_top())
    assert hits
    hit = hits[0]
    assert hit.pattern_id == "diamond_top"
    assert hit.family == "reversal"
    assert hit.direction == "bearish"
    assert hit.status == "confirmed"
    assert hit.target < hit.breakout_level < hit.stop
    assert len(hit.trendlines) == 4, "diamond top must draw the full four-line lens"
    assert _pivot_at(df, hit, 18, float(df["high"].iloc[18]), "high")
    assert _pivot_at(df, hit, 25, float(df["low"].iloc[25]), "low")


def test_diamond_top_forming_above_breakdown_line():
    n = 60
    anchors = [
        (0, 96), (4, 100), (11, 92), (18, 104), (25, 87), (32, 101),
        (38, 90), (45, 97), (51, 92), (53, 95), (59, 93.2),
    ]
    df, hits = _detect("diamond_top", frame(interp(anchors, n)))
    assert hits
    hit = hits[0]
    # At the hit's end bar the close is ~2.5% above the breakdown line: just
    # outside the 2% proximity band on the wrong side for a bearish pattern, so
    # the causal status is the stale verdict ("failed"), not "forming". The old
    # trailing status read the frame's last close (~1.2% above the line).
    assert hit.status == "failed"
    assert hit.end_price > hit.breakout_level


def test_diamond_top_rejects_missing_expansion():
    n = 60
    # Both halves narrow/oscillate instead of broadening then contracting.
    anchors = [
        (0, 96), (4, 100), (11, 92), (18, 100), (25, 92), (32, 100),
        (38, 92), (45, 100), (51, 92), (53, 99), (59, 85),
    ]
    _, hits = _detect("diamond_top", frame(interp(anchors, n)))
    assert hits == []


def test_diamond_top_rejects_monotonic_descent():
    df = frame(np.linspace(120, 90, 60))
    _, hits = _detect("diamond_top", df)
    assert hits == []


# ---------------------------------------------------------------------------
# V Bottom / V Top
# ---------------------------------------------------------------------------

def _v_bottom():
    n = 60
    anchors = [(0, 112), (10, 118), (28, 100), (38, 110), (45, 109), (59, 112)]
    return frame(interp(anchors, n))


def test_v_bottom_confirmed_geometry():
    df, hits = _detect("v_bottom", _v_bottom())
    assert hits
    hit = hits[0]
    assert hit.pattern_id == "v_bottom"
    assert hit.family == "reversal"
    assert hit.direction == "bullish"
    assert hit.status == "confirmed"

    leg_high = float(df["high"].iloc[10])
    pivot_low = float(df["low"].iloc[28])
    leg_height = leg_high - pivot_low
    level = pivot_low + 0.5 * leg_height
    assert hit.breakout_level == pytest.approx(level, rel=1e-6)
    assert hit.target == pytest.approx(level + leg_height, rel=1e-3)
    assert hit.target > hit.breakout_level > hit.stop
    # The stop cap uses the ATR as of the hit's end bar, not the frame end.
    end_idx = len(df) - 1 - hit.bars_ago
    atr_val = F.atr_value(df.iloc[: end_idx + 1])
    assert hit.stop == pytest.approx(level - 1.5 * atr_val, abs=1e-3)

    assert _pivot_at(df, hit, 10, leg_high, "high")
    assert _pivot_at(df, hit, 28, pivot_low, "low")


def test_v_bottom_forming_just_below_retrace_level():
    n = 39
    anchors = [(0, 112), (10, 118), (28, 100), (38, 108.8)]
    df, hits = _detect("v_bottom", frame(interp(anchors, n)))
    assert hits
    hit = hits[0]
    assert hit.status in {"forming", "marginal"}
    assert hit.end_price < hit.breakout_level


def test_v_bottom_rejects_shallow_leg():
    n = 39
    anchors = [(0, 112), (10, 104.5), (28, 100), (38, 105)]
    _, hits = _detect("v_bottom", frame(interp(anchors, n)))
    assert hits == []


def test_v_bottom_rejects_weak_reversal():
    n = 39
    # Steep -16% leg, but the rebound fails to retrace 50% within 15 bars.
    anchors = [(0, 112), (10, 118), (28, 100), (38, 102)]
    _, hits = _detect("v_bottom", frame(interp(anchors, n)))
    assert hits == []


def _v_top():
    n = 60
    anchors = [(0, 88), (10, 82), (28, 100), (38, 90), (45, 91), (59, 88)]
    return frame(interp(anchors, n))


def test_v_top_confirmed_geometry():
    df, hits = _detect("v_top", _v_top())
    assert hits
    hit = hits[0]
    assert hit.pattern_id == "v_top"
    assert hit.family == "reversal"
    assert hit.direction == "bearish"
    assert hit.status == "confirmed"

    leg_low = float(df["low"].iloc[10])
    pivot_high = float(df["high"].iloc[28])
    leg_height = pivot_high - leg_low
    level = pivot_high - 0.5 * leg_height
    assert hit.breakout_level == pytest.approx(level, rel=1e-6)
    assert hit.target == pytest.approx(level - leg_height, rel=1e-3)
    assert hit.target < hit.breakout_level < hit.stop
    # The stop cap uses the ATR as of the hit's end bar, not the frame end.
    end_idx = len(df) - 1 - hit.bars_ago
    atr_val = F.atr_value(df.iloc[: end_idx + 1])
    assert hit.stop == pytest.approx(level + 1.5 * atr_val, abs=1e-3)

    assert _pivot_at(df, hit, 10, leg_low, "low")
    assert _pivot_at(df, hit, 28, pivot_high, "high")


def test_v_top_forming_just_above_retrace_level():
    n = 39
    anchors = [(0, 88), (10, 82), (28, 100), (38, 91.2)]
    df, hits = _detect("v_top", frame(interp(anchors, n)))
    assert hits
    hit = hits[0]
    assert hit.status in {"forming", "marginal"}
    assert hit.end_price > hit.breakout_level


def test_v_top_rejects_shallow_leg():
    n = 39
    anchors = [(0, 98), (10, 94), (28, 100), (38, 97)]
    _, hits = _detect("v_top", frame(interp(anchors, n)))
    assert hits == []


def test_v_top_rejects_weak_reversal():
    n = 39
    # Steep ascent, but the pullback stays well above the 50% retrace level.
    anchors = [(0, 88), (10, 82), (28, 100), (38, 95)]
    _, hits = _detect("v_top", frame(interp(anchors, n)))
    assert hits == []


# ---------------------------------------------------------------------------
# 1-2-3 Reversal
# ---------------------------------------------------------------------------

def _one_two_three_bottom():
    n = 70
    anchors = [
        (0, 115), (10, 105), (20, 100), (32, 108),
        (45, 103), (58, 110), (69, 112),
    ]
    return frame(interp(anchors, n))


def _one_two_three_top():
    n = 70
    anchors = [
        (0, 85), (10, 95), (20, 100), (32, 92),
        (45, 97), (58, 90), (69, 88),
    ]
    return frame(interp(anchors, n))


def test_one_two_three_bottom_confirmed_geometry():
    df, hits = _detect("one_two_three_reversal", _one_two_three_bottom())
    assert hits
    hit = hits[0]
    assert hit.pattern_id == "one_two_three_reversal"
    assert hit.family == "reversal"
    assert hit.direction == "bullish"
    assert hit.status == "confirmed"

    p1 = float(df["low"].iloc[20])
    p2 = float(df["high"].iloc[32])
    p3 = float(df["low"].iloc[45])
    assert hit.breakout_level == pytest.approx(p2, rel=1e-6)
    assert hit.target == pytest.approx(p2 + (p2 - p1), rel=1e-3)
    assert hit.target > hit.breakout_level > hit.stop
    assert _pivot_at(df, hit, 20, p1, "low")
    assert _pivot_at(df, hit, 32, p2, "high")
    assert _pivot_at(df, hit, 45, p3, "low")


def test_one_two_three_bottom_forming_below_point2():
    n = 61
    anchors = [
        (0, 115), (10, 105), (20, 100), (32, 108),
        (45, 103), (60, 107.5),
    ]
    df, hits = _detect("one_two_three_reversal", frame(interp(anchors, n)))
    assert hits
    hit = hits[0]
    assert hit.direction == "bullish"
    # Status is decided at the hit's end bar (P3 + 2, no breakout yet). There
    # the close is ~4.5% BELOW the point-2 level, i.e. past the 2% proximity
    # band on the wrong side, so common._status_from_close classifies the
    # setup as stale ("failed"). The old trailing-window status was "forming"
    # only because later bars lifted price back toward the level.
    assert hit.status == "failed"
    assert hit.end_price < hit.breakout_level


def test_one_two_three_bottom_rejects_undercutting_point3():
    n = 70
    # Point 3 makes a lower low than point 1 instead of holding a higher low.
    anchors = [
        (0, 115), (10, 105), (20, 100), (32, 108),
        (45, 98), (58, 110), (69, 112),
    ]
    _, hits = _detect("one_two_three_reversal", frame(interp(anchors, n)))
    assert hits == []


def test_one_two_three_top_confirmed_geometry():
    df, hits = _detect("one_two_three_reversal", _one_two_three_top())
    assert hits
    hit = hits[0]
    assert hit.pattern_id == "one_two_three_reversal"
    assert hit.family == "reversal"
    assert hit.direction == "bearish"
    assert hit.status == "confirmed"

    p1 = float(df["high"].iloc[20])
    p2 = float(df["low"].iloc[32])
    p3 = float(df["high"].iloc[45])
    assert hit.breakout_level == pytest.approx(p2, rel=1e-6)
    assert hit.target == pytest.approx(p2 - (p1 - p2), rel=1e-3)
    assert hit.target < hit.breakout_level < hit.stop
    assert _pivot_at(df, hit, 20, p1, "high")
    assert _pivot_at(df, hit, 32, p2, "low")
    assert _pivot_at(df, hit, 45, p3, "high")


def test_one_two_three_top_forming_above_point2():
    n = 61
    anchors = [
        (0, 85), (10, 95), (20, 100), (32, 92),
        (45, 97), (60, 92.3),
    ]
    df, hits = _detect("one_two_three_reversal", frame(interp(anchors, n)))
    assert hits
    hit = hits[0]
    assert hit.direction == "bearish"
    # Status is decided at the hit's end bar (P3 + 2, no breakdown yet). There
    # the close is ~5.3% ABOVE the point-2 level, i.e. past the 2% proximity
    # band on the wrong side, so common._status_from_close classifies the
    # setup as stale ("failed"). The old trailing-window status was "forming"
    # only because later bars brought price back to the level.
    assert hit.status == "failed"
    assert hit.end_price > hit.breakout_level


def test_one_two_three_top_rejects_point3_above_point1():
    n = 70
    anchors = [
        (0, 85), (10, 95), (20, 100), (32, 92),
        (45, 102), (58, 90), (69, 88),
    ]
    _, hits = _detect("one_two_three_reversal", frame(interp(anchors, n)))
    assert hits == []
