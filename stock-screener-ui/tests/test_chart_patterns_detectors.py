"""Detector geometry + level-math tests for the chart-pattern engine.

Synthetic OHLCV frames are built locally (no production mocks). Each detector is
given a frame whose shape clearly forms the pattern and must report it with the
contract family/direction; trap frames must not trigger spurious hits.
"""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from chart_patterns import features as F
from chart_patterns.detectors.common import (
    DETECTORS,
    PATTERN_CATALOG,
    classify_status,
    compute_levels,
    make_hit,
    score_quality,
)

pytestmark = pytest.mark.unit

_INDEX = pd.date_range("2024-01-01", periods=400, freq="D", tz="UTC")


def frame(closes, spread: float = 0.5, high_cap=None, volume=None) -> pd.DataFrame:
    close = np.asarray(closes, dtype=float)
    n = len(close)
    high = close + spread
    if high_cap is not None:
        high = np.minimum(high, np.asarray(high_cap, dtype=float))
    vol = np.full(n, 1000.0) if volume is None else np.asarray(volume, dtype=float)
    return pd.DataFrame(
        {
            "open": np.concatenate([[close[0]], close[:-1]]),
            "high": high,
            "low": close - spread,
            "close": close,
            "volume": vol,
        },
        index=_INDEX[:n],
    )


def interp(anchors, n: int) -> np.ndarray:
    anchors = sorted(anchors)
    xs = [a[0] for a in anchors]
    ys = [a[1] for a in anchors]
    return np.interp(np.arange(n), xs, ys)


def detector(pattern_id: str):
    return dict(DETECTORS)[pattern_id]




def _falling_wedge():
    n = 90
    su, sl = -0.5, -0.34
    anchors = [(i, 120 + su * i) for i in (5, 20, 35, 50, 65)]
    anchors += [(i, 100 + sl * i) for i in (12, 27, 42, 57, 72)]
    anchors += [(n - 1, 118 + su * 60)]
    return frame(interp(anchors, n))


def _rising_wedge():
    n = 90
    su, sl = 0.34, 0.55
    anchors = [(i, 100 + su * i) for i in (5, 20, 35, 50, 65)]
    anchors += [(i, 80 + sl * i) for i in (12, 27, 42, 57, 72)]
    anchors += [(n - 1, 70 + sl * 60)]
    return frame(interp(anchors, n))


def _ascending_channel():
    n = 90
    anchors = [(i, 100 + 0.5 * i) for i in (5, 20, 35, 50, 65)]
    anchors += [(i, 90 + 0.5 * i) for i in (12, 27, 42, 57, 72)]
    return frame(interp(anchors, n))


def _descending_channel():
    n = 90
    anchors = [(i, 120 - 0.5 * i) for i in (5, 20, 35, 50, 65)]
    anchors += [(i, 110 - 0.5 * i) for i in (12, 27, 42, 57, 72)]
    return frame(interp(anchors, n))


def _rectangle():
    n = 90
    anchors = [(i, 120) for i in (5, 22, 40, 58, 76)] + [(i, 100) for i in (13, 31, 49, 67)]
    return frame(interp(anchors, n))


def _consolidation():
    """Long tight base: 130 bars oscillating in a ~6% box around 102.5."""
    n = 130
    close = 102.5 + 2.5 * np.sin(np.arange(n) * 2.0 * np.pi / 20.0)
    return frame(close)


def _ascending_triangle():
    n = 90
    anchors = [(i, 120) for i in (5, 25, 45, 62)]
    anchors += [(12, 100), (32, 106), (52, 113), (70, 118), (n - 1, 124)]
    return frame(interp(anchors, n), high_cap=120)


def _descending_triangle():
    n = 90
    anchors = [(i, 100) for i in (12, 32, 52, 70)]
    anchors += [(5, 120), (25, 114), (45, 107), (62, 103), (n - 1, 96)]
    return frame(interp(anchors, n))


def _bull_flag():
    n = 60
    return frame(interp([(0, 100), (38, 100), (48, 130), (n - 1, 126)], n))


def _bear_flag():
    n = 60
    return frame(interp([(0, 130), (38, 130), (48, 100), (n - 1, 104)], n))


def _pennant():
    n = 60
    anchors = [(0, 100), (38, 100), (48, 131), (50, 123), (52, 129), (55, 124), (56, 127), (n - 1, 126)]
    return frame(interp(anchors, n))


def _double_bottom():
    n = 60
    return frame(interp([(0, 110), (10, 100), (25, 115), (40, 100), (55, 118)], n))


def _triple_bottom():
    n = 70
    anchors = [(0, 112), (10, 100), (20, 115), (30, 100), (45, 115), (52, 100), (65, 118)]
    return frame(interp(anchors, n))


def _w_pattern():
    n = 72
    anchors = [(0, 110), (5, 120), (10, 100), (25, 115), (40, 100), (55, 118), (n - 1, 121)]
    return frame(interp(anchors, n))


def _inverse_w():
    n = 72
    anchors = [(0, 110), (5, 100), (10, 120), (25, 105), (40, 120), (55, 102), (n - 1, 101)]
    return frame(interp(anchors, n))


def _head_shoulders():
    n = 70
    anchors = [(0, 105), (15, 115), (25, 105), (35, 130), (45, 104), (55, 114), (65, 100)]
    return frame(interp(anchors, n))


def _inverse_head_shoulders():
    n = 70
    anchors = [(0, 115), (15, 105), (25, 115), (35, 90), (45, 116), (55, 106), (65, 122)]
    return frame(interp(anchors, n))


def _rounding_bottom():
    return frame([100 + 0.02 * (i - 40) ** 2 for i in range(80)])


def _curve_bearish():
    return frame([130 - 0.02 * (i - 40) ** 2 for i in range(80)])


def _diamond_bottom():
    n = 60
    anchors = [
        (0, 104), (4, 100), (11, 108), (18, 96), (25, 113), (32, 99),
        (38, 110), (45, 103), (51, 108), (53, 105), (n - 1, 116),
    ]
    return frame(interp(anchors, n))


def _cup_handle():
    cup = [100 + 0.012 * (i - 39) ** 2 for i in range(79)]
    handle = interp([(0, 118.25), (5, 112), (10, 117)], 11)
    return frame(cup + list(handle[1:]))


def _triple_top_geo():
    from tests.test_chart_patterns_reversal2 import _triple_top

    return _triple_top()


def _diamond_top_geo():
    from tests.test_chart_patterns_reversal2 import _diamond_top

    return _diamond_top()


def _v_bottom_geo():
    from tests.test_chart_patterns_reversal2 import _v_bottom

    return _v_bottom()


def _v_top_geo():
    from tests.test_chart_patterns_reversal2 import _v_top

    return _v_top()


def _one_two_three_geo():
    from tests.test_chart_patterns_reversal2 import _one_two_three_bottom

    return _one_two_three_bottom()


def _symmetric_triangle_geo():
    from tests.test_chart_patterns_symtri import SYM_UP, frame

    return frame(SYM_UP)


def _broadening_geo():
    from tests.test_chart_patterns_symtri import BROAD_UP, frame

    return frame(BROAD_UP)


def _inverse_cup_geo():
    from tests.test_chart_patterns_cupgaps import _inverse_cup_frame_df

    return _inverse_cup_frame_df(True)


def _island_geo():
    from tests.test_chart_patterns_cupgaps import _island_top

    return _island_top()


def _breakaway_geo():
    from tests.test_chart_patterns_cupgaps import _breakaway_up

    return _breakaway_up()


def _exhaustion_geo():
    from tests.test_chart_patterns_cupgaps import _exhaustion_up_failed

    return _exhaustion_up_failed()


def _candle_df(bars):
    from tests.test_chart_patterns_candlestick import make_df

    return make_df(bars)


def _hammer_geo():
    from tests.test_chart_patterns_candlestick import _hammer_df

    return _hammer_df()


def _shooting_star_geo():
    from tests.test_chart_patterns_candlestick import _shooting_star_df

    return _shooting_star_df()


def _bullish_engulfing_geo():
    return _candle_df(
        [
            (100.0, 100.2, 97.8, 98.0),
            (97.5, 100.8, 97.3, 100.5),
            (100.6, 101.6, 100.5, 101.4),
        ]
    )


def _bearish_engulfing_geo():
    return _candle_df(
        [
            (98.0, 100.2, 97.8, 100.0),
            (100.5, 100.8, 97.3, 97.5),
            (97.5, 97.6, 96.6, 96.8),
        ]
    )


def _morning_star_geo():
    return _candle_df(
        [
            (104.0, 104.2, 98.8, 99.0),
            (98.2, 98.7, 98.0, 98.4),
            (98.8, 102.4, 98.6, 102.2),
            (102.2, 103.2, 102.1, 103.0),
        ]
    )


def _evening_star_geo():
    return _candle_df(
        [
            (96.0, 101.2, 95.8, 101.0),
            (101.8, 102.0, 101.5, 101.6),
            (101.2, 101.4, 97.6, 97.8),
            (97.8, 97.9, 96.8, 97.0),
        ]
    )


def _bullish_harami_geo():
    return _candle_df(
        [
            (104.0, 104.2, 98.8, 99.0),
            (99.3, 100.2, 99.1, 100.0),
            (100.0, 101.2, 99.9, 101.0),
        ]
    )


def _bearish_harami_geo():
    return _candle_df(
        [
            (99.0, 104.2, 98.8, 104.0),
            (103.7, 103.9, 102.8, 103.0),
            (103.0, 103.1, 101.8, 102.0),
        ]
    )


def _piercing_line_geo():
    return _candle_df(
        [
            (104.0, 104.2, 98.8, 99.0),
            (98.3, 102.2, 98.1, 102.0),
            (102.0, 103.0, 101.9, 102.8),
        ]
    )


def _dark_cloud_cover_geo():
    return _candle_df(
        [
            (99.0, 104.2, 98.8, 104.0),
            (104.6, 104.8, 100.8, 101.0),
            (101.0, 101.1, 100.0, 100.2),
        ]
    )


def _three_white_soldiers_geo():
    return _candle_df(
        [
            (100.0, 102.1, 99.9, 102.0),
            (101.0, 103.15, 100.9, 103.0),
            (102.0, 104.15, 101.9, 104.0),
            (104.5, 105.2, 104.4, 105.0),
        ]
    )


def _black_crows_geo():
    return _candle_df(
        [
            (104.0, 104.1, 101.9, 102.0),
            (103.0, 103.1, 100.85, 101.0),
            (102.0, 102.1, 99.85, 100.0),
            (99.5, 99.6, 98.8, 99.0),
        ]
    )


def _harmonic_geo(prices_name):
    from tests.test_chart_patterns_harmonics import anchors, zigzag_frame
    import tests.test_chart_patterns_harmonics as htest

    return zigzag_frame(anchors(getattr(htest, prices_name)))


def _gartley_geo():
    return _harmonic_geo("GARTLEY_UP")


def _bat_geo():
    return _harmonic_geo("BAT_UP")


def _butterfly_geo():
    return _harmonic_geo("BUTTERFLY_UP")


def _crab_geo():
    return _harmonic_geo("CRAB_UP")


def _abcd_geo():
    return _harmonic_geo("ABCD_UP")


GEOMETRIES = {
    "falling_wedge": _falling_wedge,
    "rising_wedge": _rising_wedge,
    "ascending_channel": _ascending_channel,
    "descending_channel": _descending_channel,
    "rectangle": _rectangle,
    "consolidation": _consolidation,
    "ascending_triangle": _ascending_triangle,
    "descending_triangle": _descending_triangle,
    "bull_flag": _bull_flag,
    "bear_flag": _bear_flag,
    "pennant": _pennant,
    "double_bottom": _double_bottom,
    "triple_bottom": _triple_bottom,
    "w_pattern": _w_pattern,
    "inverse_w": _inverse_w,
    "head_shoulders": _head_shoulders,
    "inverse_head_shoulders": _inverse_head_shoulders,
    "rounding_bottom": _rounding_bottom,
    "curve_bearish": _curve_bearish,
    "diamond_bottom": _diamond_bottom,
    "cup_handle": _cup_handle,
    "triple_top": _triple_top_geo,
    "diamond_top": _diamond_top_geo,
    "v_bottom": _v_bottom_geo,
    "v_top": _v_top_geo,
    "one_two_three_reversal": _one_two_three_geo,
    "symmetric_triangle": _symmetric_triangle_geo,
    "broadening_formation": _broadening_geo,
    "inverse_cup_handle": _inverse_cup_geo,
    "island_reversal": _island_geo,
    "breakaway_gap": _breakaway_geo,
    "exhaustion_gap": _exhaustion_geo,
    "hammer": _hammer_geo,
    "shooting_star": _shooting_star_geo,
    "bullish_engulfing": _bullish_engulfing_geo,
    "bearish_engulfing": _bearish_engulfing_geo,
    "morning_star": _morning_star_geo,
    "evening_star": _evening_star_geo,
    "bullish_harami": _bullish_harami_geo,
    "bearish_harami": _bearish_harami_geo,
    "piercing_line": _piercing_line_geo,
    "dark_cloud_cover": _dark_cloud_cover_geo,
    "three_white_soldiers": _three_white_soldiers_geo,
    "black_crows": _black_crows_geo,
    "gartley": _gartley_geo,
    "bat": _bat_geo,
    "butterfly": _butterfly_geo,
    "crab": _crab_geo,
    "abcd": _abcd_geo,
}




def test_every_catalog_pattern_is_registered():
    registered = {pid for pid, _ in DETECTORS}
    assert registered == set(PATTERN_CATALOG)


def test_geometry_builders_cover_catalog():
    assert set(GEOMETRIES) == set(PATTERN_CATALOG)


def test_every_detector_documents_its_geometry():
    for pattern_id, fn in DETECTORS:
        doc = (fn.__doc__ or "").strip()
        assert len(doc) >= 40, f"{pattern_id} detector needs a geometry docstring"




@pytest.mark.parametrize("pattern_id", sorted(PATTERN_CATALOG))
def test_detector_fires_on_its_geometry(pattern_id):
    d = F.normalize_ohlcv(GEOMETRIES[pattern_id]())
    hits = detector(pattern_id)(d, {}) or []
    assert hits, f"{pattern_id} did not fire on its synthetic geometry"
    hit = hits[0]
    name, family, direction = PATTERN_CATALOG[pattern_id]
    assert hit.pattern_id == pattern_id
    assert hit.family == family
    if direction != "neutral":
        assert hit.direction == direction
    else:
        # Neutral-catalog patterns resolve per-hit (bullish/bearish variant).
        assert hit.direction in {"bullish", "bearish", "neutral"}
    assert 0 < hit.confidence <= 100
    assert hit.rr >= 0
    assert hit.status in {"forming", "confirmed", "failed", "marginal"}
    assert hit.quality in {"textbook", "strong", "fair", "marginal"}
    assert hit.start_date and hit.end_date


def test_wedge_directions():
    assert detector("falling_wedge")(F.normalize_ohlcv(_falling_wedge()), {})[0].direction == "bullish"
    assert detector("rising_wedge")(F.normalize_ohlcv(_rising_wedge()), {})[0].direction == "bearish"


def test_flag_directions():
    assert detector("bull_flag")(F.normalize_ohlcv(_bull_flag()), {})[0].direction == "bullish"
    assert detector("bear_flag")(F.normalize_ohlcv(_bear_flag()), {})[0].direction == "bearish"




def _hits_on(df):
    d = F.normalize_ohlcv(df)
    out = []
    for pid, fn in DETECTORS:
        out.extend(fn(d, {}) or [])
    return out


def test_monotonic_trend_produces_no_patterns():
    n = 80
    assert _hits_on(frame(np.linspace(100, 140, n))) == []
    assert _hits_on(frame(np.linspace(140, 100, n))) == []


def test_flat_line_produces_no_patterns():
    assert _hits_on(frame(np.full(80, 100.0))) == []


def test_single_spike_is_not_a_reversal_bottom():
    spike = np.full(80, 100.0)
    spike[40] = 130.0
    ids = {h.pattern_id for h in _hits_on(frame(spike))}
    assert not ids & {"double_bottom", "triple_bottom", "head_shoulders", "inverse_head_shoulders"}


def test_random_walk_has_no_textbook_hits():
    rng = np.random.default_rng(7)
    walk = 100 + np.cumsum(rng.normal(0, 1.5, 120))
    hits = _hits_on(frame(walk))
    assert all(h.quality != "textbook" for h in hits)




def test_compute_levels_bullish_measured_move():
    target, stop, rr = compute_levels("bullish", 100.0, 20.0, 90.0, atr_val=2.0, k=1.5)
    assert target == 120.0
    assert stop == 97.0  # opposite extreme (90) capped to entry - 1.5*ATR = 97
    assert rr == pytest.approx(20.0 / 3.0)


def test_compute_levels_bearish_measured_move():
    target, stop, rr = compute_levels("bearish", 100.0, 20.0, 110.0, atr_val=2.0, k=1.5)
    assert target == 80.0
    assert stop == 103.0
    assert rr == pytest.approx(20.0 / 3.0)


def test_compute_levels_uses_opposite_extreme_when_tighter_than_cap():
    # Tighter stop (97.5) wins over the ATR cap (97.0) for a long.
    target, stop, rr = compute_levels("bullish", 100.0, 20.0, 97.5, atr_val=2.0, k=1.5)
    assert stop == 97.5
    assert rr == pytest.approx(20.0 / 2.5)


def test_compute_levels_rejects_non_positive_rr():
    _, _, rr = compute_levels("bullish", 100.0, 0.0, 90.0, atr_val=2.0)
    assert rr is None


def test_compute_levels_floors_bearish_target_above_zero():
    """A pattern taller than its breakout level must not project below zero."""
    target, stop, rr = compute_levels("bearish", 100.0, 403.0, 183.0, atr_val=54.6)
    assert target == pytest.approx(0.1)  # documented floor: max(1e-2, 1e-3*entry)
    assert stop > 100.0
    assert rr == pytest.approx((100.0 - target) / (stop - 100.0))


def _spike_frame():
    close = np.full(80, 100.0)
    close[40] = 500.0
    return frame(close)


def test_spike_frame_targets_stay_positive_and_rr_consistent():
    """Every detector's measured-move target is a real price on a spike frame.

    The single 500 spike makes a bearish span far taller than its breakout
    level, which used to project the target through zero while rr stayed
    positive (v_top target -102 rr 5.51, bearish_engulfing target -303.5
    rr 4.77).
    """
    hits = _hits_on(_spike_frame())
    assert hits
    checked = 0
    for hit in hits:
        assert hit.target > 0, f"{hit.pattern_id} target {hit.target} <= 0"
        if hit.rr is None:
            continue
        checked += 1
        if hit.direction == "bearish":
            reward = hit.breakout_level - hit.target
            risk = hit.stop - hit.breakout_level
        else:
            reward = hit.target - hit.breakout_level
            risk = hit.breakout_level - hit.stop
        assert risk > 0, f"{hit.pattern_id} stop on the wrong side"
        assert hit.rr == pytest.approx(reward / risk, rel=1e-2), hit.pattern_id
    assert checked, "no hit carried an rr to check"


def test_pattern_hit_base_days_defaults_to_none():
    from chart_patterns.detectors.common import PatternHit

    # Only consolidation sets a real base; every other hit leaves it
    # unknown (None), never a fabricated 0.
    hit = PatternHit(
        pattern_id="falling_wedge", pattern_name="Falling Wedge",
        family="reversal", direction="bullish", status="forming",
        quality="fair", confidence=50.0, start_date="2026-01-01",
        end_date="2026-02-01", start_price=100.0, end_price=101.0,
        breakout_level=102.0, target=110.0, stop=95.0, rr=None,
        bars_ago=1, volume_confirmed=False,
    )
    assert hit.base_days is None
    assert hit.rr is None


def test_classify_status_transitions():
    up = frame([100, 101, 102, 103, 104, 105])
    # bullish: last close 105 > breakout 104 -> confirmed
    assert classify_status(up, 104.0, "bullish", end_pos=0) == "confirmed"
    # within 2% below the line -> forming
    assert classify_status(up, 106.0, "bullish", end_pos=0) == "forming"
    down = frame([110, 109, 108, 107, 106, 105])
    # bearish: last close 105 above support 104 but within 2% -> forming
    assert classify_status(down, 104.0, "bearish", end_pos=0) == "forming"
    # bearish: last close 105 < support 106 -> confirmed
    assert classify_status(down, 106.0, "bearish", end_pos=0) == "confirmed"


def test_classify_status_failed_after_crossback():
    # crossed above 103 then closed back below 101.
    df = frame([100, 104, 103, 102, 100, 101])
    assert classify_status(df, 103.5, "bullish", end_pos=0) == "failed"


def test_classify_status_full_transition_matrix():
    """Pin every classify_status transition for both directions.

    * crossed beyond the line -> confirmed,
    * within tolerance on the wrong side -> forming,
    * crossed before but closed back -> failed (crossback),
    * never crossed and drifted far past tolerance -> failed (stale drift).
    """
    # Bullish -----------------------------------------------------------
    crossed_up = frame([100, 101, 102, 103, 104, 105])
    assert classify_status(crossed_up, 104.0, "bullish", end_pos=0) == "confirmed"
    assert classify_status(crossed_up, 106.0, "bullish", end_pos=0) == "forming"
    drifted_up = frame([100, 101, 100, 99, 98, 97])
    assert classify_status(drifted_up, 110.0, "bullish", end_pos=0) == "failed"
    crossback_up = frame([100, 104, 103, 102, 100, 101])
    assert classify_status(crossback_up, 103.5, "bullish", end_pos=0) == "failed"

    # Bearish -----------------------------------------------------------
    crossed_down = frame([110, 109, 108, 107, 106, 105])
    assert classify_status(crossed_down, 106.0, "bearish", end_pos=0) == "confirmed"
    assert classify_status(crossed_down, 104.0, "bearish", end_pos=0) == "forming"
    drifted_down = frame([100, 99, 100, 101, 102, 103])
    assert classify_status(drifted_down, 90.0, "bearish", end_pos=0) == "failed"
    crossback_down = frame([100, 96, 97, 98, 100, 99])
    assert classify_status(crossback_down, 96.5, "bearish", end_pos=0) == "failed"

    # Boundary: exactly at tolerance stays forming, just beyond fails.
    near = frame([100, 100, 100, 100, 100, 100])
    assert classify_status(near, 102.0, "bullish", end_pos=0) == "forming"  # -1.96%
    assert classify_status(near, 103.0, "bullish", end_pos=0) == "failed"  # -2.9%


def test_score_quality_monotonic_in_inputs():
    low_q, low_c = score_quality(1, 0.2, False)
    high_q, high_c = score_quality(4, 0.95, True)
    assert high_c > low_c
    assert low_q == "marginal"
    assert high_q in {"textbook", "strong"}




def test_find_swing_pivots():
    closes = [100, 101, 103, 102, 100, 99, 101, 104, 102, 100]
    df = frame(closes, spread=0.1)
    highs = F.find_swing_highs(df["high"], left=1, right=1)
    lows = F.find_swing_lows(df["low"], left=1, right=1)
    assert 2 in highs  # local max at index 2 (103)
    assert 5 in lows  # local min at index 5 (99) after spread
    assert 7 in highs


def test_linreg_fit_perfect_line():
    slope, intercept, r2 = F.linreg_fit([0, 1, 2, 3], [1, 3, 5, 7])
    assert slope == pytest.approx(2.0)
    assert intercept == pytest.approx(1.0)
    assert r2 == pytest.approx(1.0)


def test_linreg_fit_single_point_degenerate():
    slope, intercept, r2 = F.linreg_fit([5], [42])
    assert slope == 0.0
    assert intercept == 42.0
    assert r2 == 1.0


def test_atr_positive():
    df = frame(interp([(0, 100), (20, 120), (40, 90), (60, 130), (79, 110)], 80))
    assert F.atr_value(df) > 0


def test_consolidation_base_days_are_calendar_days_not_bars():
    """``base_days``/notes use the index calendar span, not the bar window."""
    from chart_patterns.detectors.consolidation import _calendar_days

    daily = frame(np.full(140, 100.0))
    assert _calendar_days(daily, 20, 139) == 139 - 20  # daily bars: ~1 day each

    intraday_idx = pd.date_range("2024-01-01 09:15", periods=120, freq="5min", tz="UTC")
    intraday = pd.DataFrame(
        {
            "open": np.full(120, 100.0),
            "high": np.full(120, 100.5),
            "low": np.full(120, 99.5),
            "close": np.full(120, 100.0),
            "volume": np.full(120, 1000.0),
        },
        index=intraday_idx,
    )
    # 120 bars but under half a calendar day: days must be 0, not 120.
    assert _calendar_days(intraday, 0, 119) == 0


def test_consolidation_hit_labels_days_from_index_span():
    """A detected base reports calendar days next to its bar span.

    ``base_days`` is calendar days, not bars, and the notes label both next to
    the bar-window cap so a 250-bar/367-day base does not read as a
    contradiction.
    """
    from chart_patterns.detectors.consolidation import detect_consolidation

    hits = detect_consolidation(F.normalize_ohlcv(_consolidation()), {})
    assert hits, "consolidation geometry must still fire"
    hit = hits[0]
    start = pd.Timestamp(hit.start_date)
    end = pd.Timestamp(hit.end_date)
    span_days = abs((end - start).days)
    assert hit.base_days == span_days
    assert hit.base_days < 250, "days must not be the raw bar window"
    assert hit.notes.startswith(f"consolidation {span_days} calendar days (")
    assert " bars, cap 250)" in hit.notes


def test_consolidation_touches_use_only_window_pivots(monkeypatch):
    """A stale pivot on the box edge outside the base must not count as a touch."""
    from chart_patterns.detectors import consolidation as C
    from chart_patterns.detectors.common import fmt_date

    captured = []
    real_count = F.count_touches

    def spy(pivots, slope, intercept, atr_val, tol_atr=0.75):
        captured.append([(int(p), float(q)) for p, q in pivots])
        return real_count(pivots, slope, intercept, atr_val, tol_atr=tol_atr)

    monkeypatch.setattr(F, "count_touches", spy)
    d = F.normalize_ohlcv(_consolidation())
    hits = C.detect_consolidation(d, {})
    assert hits and captured
    start = next(i for i, t in enumerate(d.index) if fmt_date(t) == hits[0].start_date)
    # _consolidation() has a high pivot at bar 5 that sits on the box top but
    # lies before the detected base; it must be excluded from the touch count.
    assert start > 0
    assert all(p >= start for line in captured for p, _ in line)


def test_volume_confirmation():
    closes = list(np.linspace(100, 110, 30))
    vol = [100.0] * 29 + [500.0]
    df = frame(closes, volume=vol)
    assert F.is_volume_confirmed(df, 29, mult=1.2, lookback=20)
    assert not F.is_volume_confirmed(df, 5, mult=1.2, lookback=20)


def test_poly_curvature_sign():
    up = [100 + 0.02 * (i - 20) ** 2 for i in range(40)]
    _, coeffs_up = F.polyfit_values(up, degree=2)
    assert F.curvature_sign(coeffs_up) == 1
    down = [130 - 0.02 * (i - 20) ** 2 for i in range(40)]
    _, coeffs_down = F.polyfit_values(down, degree=2)
    assert F.curvature_sign(coeffs_down) == -1


def test_make_hit_levels_are_causal_at_pattern_end():
    """A hit's levels must not change when bars after its end arrive.

    The ATR that caps the stop used to be read at the frame's last bar, so the
    stop of an already-decided hit mutated as the frame grew. The tail here is
    deliberately violent: the frame-end ATR is far larger than the ATR at
    ``end_pos``, which makes the 1.5*ATR stop cap bind on both sides.
    """
    end_pos = 60
    n = 90
    close = np.empty(n)
    close[: end_pos + 1] = 100.0 + 2.0 * np.sin(np.arange(end_pos + 1) * 0.7)
    close[end_pos + 1 :] = 100.0 + 25.0 * np.sin(np.arange(n - end_pos - 1) * 1.3)
    full = frame(close)
    truncated = full.iloc[: end_pos + 1]

    kwargs = dict(
        start_pos=5,
        end_pos=end_pos,
        breakout_level=110.0,
        opposite_extreme=40.0,
        pattern_height=10.0,
        touches=2,
        r2=0.9,
        volume_confirmed=True,
    )
    long_hit = make_hit("double_bottom", full, **kwargs)
    truncated_hit = make_hit("double_bottom", truncated, **kwargs)

    # The violent tail really moves the frame-end ATR, so the stop cap differs
    # if (and only if) the hit reads ATR at the frame end.
    assert F.atr_value(full) != F.atr_value(truncated)
    assert (long_hit.target, long_hit.stop) == (
        truncated_hit.target,
        truncated_hit.stop,
    )


def test_confirmed_status_is_decided_inside_pattern_span():
    """A late close must not confirm a breakout the pattern never reached.

    Rectangle-shaped frame: the span [20, 52] tops out at 115.5 while the
    breakout level is 117.0, and only bars after ``end_pos`` clear it. The old
    frame-end scan marked this hit confirmed with ``bars_ago > 0``.
    """
    n = 70
    close = np.full(n, 100.0)
    close[20:53] = np.linspace(101.0, 115.0, 33)
    close[53:] = 120.0
    df = frame(close)
    kwargs = dict(
        start_pos=20,
        end_pos=52,
        breakout_level=117.0,
        opposite_extreme=95.0,
        pattern_height=20.0,
        touches=3,
        r2=0.8,
        volume_confirmed=True,
    )
    assert float(df["high"].iloc[20:53].max()) == pytest.approx(115.5)

    hit = make_hit("rectangle", df, **kwargs)
    assert hit.status == "forming"

    # A caller-supplied confirmation is downgraded too when the breakout level
    # lies outside the span the pattern actually covered.
    forced = make_hit("rectangle", df, status="confirmed", **kwargs)
    assert forced.status == "forming"


def _make_hit_with_ranges(range_pct, range_pos):
    df = frame(np.linspace(100.0, 110.0, 80))
    return make_hit(
        "double_bottom", df,
        start_pos=5, end_pos=70, breakout_level=110.0, opposite_extreme=95.0,
        pattern_height=10.0, touches=2, r2=0.9, volume_confirmed=True,
        range_pct=range_pct, range_pos=range_pos,
    )


@pytest.mark.parametrize("value", [float("nan"), float("inf"), float("-inf"), "nan", "inf"])
def test_make_hit_rejects_non_finite_range_fields(value):
    hit = _make_hit_with_ranges(value, value)
    assert hit.range_pct is None
    assert hit.range_pos is None


def test_make_hit_keeps_finite_range_fields():
    hit = _make_hit_with_ranges(12.3456, 42.0)
    assert hit.range_pct == pytest.approx(12.346)
    assert hit.range_pos == pytest.approx(42.0)
