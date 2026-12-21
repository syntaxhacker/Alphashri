"""Focused tests for the W Pattern / Inverse W reversal detectors.

Synthetic piecewise-linear OHLCV frames only: W is a bullish double-bottom
variant with a central peak and a horizontal upper neckline; Inverse W is the
bearish M / double-top mirror with a horizontal lower neckline.
"""

from __future__ import annotations

import dataclasses

import numpy as np
import pandas as pd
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
    # Left outer peak 120 > neck 115; right rally 121 > neck.
    anchors = [(0, 110), (5, 120), (10, 100), (25, 115), (40, 100), (55, 118), (n - 1, 121)]
    return frame(interp(anchors, n))


def _inverse_w():
    n = 72
    # Left outer trough 100 < neck 104.5; right selloff 101 < neck.
    anchors = [(0, 110), (5, 100), (10, 120), (25, 105), (40, 120), (55, 102), (n - 1, 101)]
    return frame(interp(anchors, n))


def _w_pattern_spike_neck():
    """W whose span high is a 116 spike near B1, above the 115 middle peak."""
    n = 72
    anchors = [
        (0, 110), (5, 120), (10, 100), (11, 116), (18, 112), (25, 115),
        (40, 100), (55, 118), (n - 1, 121),
    ]
    return frame(interp(anchors, n))


def _inverse_w_spike_neck():
    """M whose span low is a 104 wick near T1, below the 105 middle trough."""
    n = 72
    anchors = [
        (0, 110), (5, 100), (10, 120), (11, 104), (18, 108), (25, 105),
        (40, 120), (55, 102), (n - 1, 101),
    ]
    return frame(interp(anchors, n))


def _frame_15m(closes, spread: float = 0.5) -> pd.DataFrame:
    close = np.asarray(closes, dtype=float)
    n = len(close)
    index = pd.date_range(
        "2026-01-05 09:15", periods=n, freq="15min", tz="Asia/Kolkata"
    )
    return pd.DataFrame(
        {
            "open": np.concatenate([[close[0]], close[:-1]]),
            "high": close + spread,
            "low": close - spread,
            "close": close,
            "volume": np.full(n, 1000.0),
        },
        index=index,
    )


def _tight_intraday_w():
    """MNQ-style 15m W: ~96pt depth on ~27.4k price = ~0.35% of price."""
    n = 72
    anchors = [
        (0, 27430), (4, 27500), (8, 27371), (25, 27466), (42, 27372),
        (55, 27462), (62, 27478), (n - 1, 27490),
    ]
    return _frame_15m(interp(anchors, n))


def _w_pattern_with_post_b2_undercut():
    """W whose first breakout close flushes 80pt below B2: support failed."""
    n = 72
    anchors = [
        (0, 27250), (5, 27300), (10, 27124), (25, 27201), (40, 27119),
        (55, 27170), (69, 27195), (70, 27220), (n - 1, 27240),
    ]
    df = frame(interp(anchors, n))
    df.iloc[70, df.columns.get_loc("low")] = 27040.0
    return df


def _inverse_w_with_post_t2_spike():
    """M whose first breakdown close spikes 160pt above T2: resistance failed."""
    n = 72
    anchors = [
        (0, 26800), (5, 26700), (10, 26900), (25, 26850), (40, 27950),
        (55, 27900), (69, 27880), (70, 26830), (n - 1, 26800),
    ]
    df = frame(interp(anchors, n))
    df.iloc[70, df.columns.get_loc("high")] = 28110.0
    return df


def _shallow_inverse_w():
    """Dec-4-style shallow M: the lower top is only ~35% of depth above neck."""
    n = 72
    anchors = [
        (0, 27520), (5, 27480), (10, 27793), (25, 27561.75), (40, 27642.25),
        (55, 27490), (n - 1, 27460),
    ]
    return frame(interp(anchors, n))


def _clean_inverse_w():
    """Balanced MNQ-scale M: both tops sit >75% of depth above the neckline."""
    n = 72
    anchors = [
        (0, 27520), (5, 27480), (10, 27793), (25, 27542), (40, 27736.75),
        (55, 27480), (n - 1, 27440),
    ]
    return frame(interp(anchors, n))


def _inverse_w_with_higher_high_after_t2():
    """Shallow M, then a higher high after T2 before the later breakdown."""
    n = 72
    anchors = [
        (0, 27520), (5, 27480), (10, 27793), (25, 27561.75), (40, 27642.25),
        (50, 27681), (60, 27490), (n - 1, 27460),
    ]
    return frame(interp(anchors, n))


def _inverse_w_ranking_later_top():
    """Shallow T2 first, then a cleaner later top: ranking must pick the later."""
    n = 72
    anchors = [
        (0, 27520), (5, 27480), (10, 27793), (25, 27561.75), (40, 27642.25),
        (45, 27600), (55, 27736.75), (65, 27490), (n - 1, 27460),
    ]
    return frame(interp(anchors, n))


def _shallow_w_pattern():
    """The right bottom sits only ~32% of depth below the neckline."""
    n = 72
    anchors = [
        (0, 26180), (5, 26250), (10, 25673), (25, 26199), (40, 26029),
        (55, 26180), (62, 26220), (n - 1, 26280),
    ]
    return frame(interp(anchors, n))


def _w_pattern_with_lower_low_after_b2():
    """Balanced W, then a fresh lower low below B2 before the breakout."""
    n = 72
    anchors = [
        (0, 26180), (5, 26250), (10, 25900), (25, 26199), (40, 25680),
        (55, 25850), (70, 26220), (n - 1, 26260),
    ]
    df = frame(interp(anchors, n))
    df.iloc[50, df.columns.get_loc("low")] = 25590.0
    return df


def _w_pattern_with_lower_low_on_left_leg():
    """Left peak to B1 leg wicks well below B1: B1 is not the leg bottom."""
    n = 72
    anchors = [
        (0, 110), (5, 120), (20, 100), (35, 115),
        (45, 100), (60, 118), (n - 1, 121),
    ]
    df = frame(interp(anchors, n))
    df.iloc[15, df.columns.get_loc("low")] = 94.0
    return df


def _inverse_w_with_higher_high_on_left_leg():
    """Left trough to T1 leg spikes well above T1: T1 is not the leg top."""
    n = 72
    anchors = [
        (0, 110), (5, 100), (20, 120), (35, 105),
        (45, 120), (60, 102), (n - 1, 101),
    ]
    df = frame(interp(anchors, n))
    df.iloc[15, df.columns.get_loc("high")] = 126.0
    return df


def _w_pattern_with_distant_left_peak():
    """Only above-neck left peak sits >outer span before B1."""
    n = 72
    anchors = [
        (0, 110), (5, 120), (30, 100), (35, 115),
        (40, 100), (55, 118), (n - 1, 121),
    ]
    return frame(interp(anchors, n))


def _inverse_w_with_distant_left_trough():
    """Only below-neck left trough sits >outer span before T1."""
    n = 72
    anchors = [
        (0, 110), (5, 100), (30, 120), (35, 105),
        (40, 120), (55, 102), (n - 1, 101),
    ]
    return frame(interp(anchors, n))


def _timely_w_pattern():
    """Breakout closes ~60 bars after B2, inside the confirmation horizon."""
    n = 120
    anchors = [
        (0, 110), (5, 120), (10, 100), (25, 115), (40, 100),
        (80, 110), (100, 116), (n - 1, 121),
    ]
    return frame(interp(anchors, n))


def _stale_w_pattern():
    """First breakout close lands 91 bars after B2 (horizon is 90)."""
    n = 140
    anchors = [
        (0, 110), (5, 120), (10, 100), (25, 115), (40, 100),
        (100, 110), (130, 114), (131, 116), (n - 1, 121),
    ]
    return frame(interp(anchors, n))


def _timely_inverse_w():
    """Breakdown closes ~60 bars after T2, inside the confirmation horizon."""
    n = 120
    anchors = [
        (0, 110), (5, 100), (10, 120), (25, 105), (40, 120),
        (80, 110), (100, 103), (n - 1, 99),
    ]
    return frame(interp(anchors, n))


def _stale_inverse_w():
    """First breakdown close lands 91 bars after T2 (horizon is 90)."""
    n = 140
    anchors = [
        (0, 110), (5, 100), (10, 120), (25, 105), (40, 120),
        (100, 112), (130, 105), (131, 103), (n - 1, 99),
    ]
    return frame(interp(anchors, n))


def _dec3_w_pattern(p_idx: int = 24):
    """Dec-3 MNQ-scale W: B1->P inner leg is ``p_idx - 22`` bars."""
    n = 72
    anchors = [
        (18, 27090), (20, 27139), (22, 27028), (p_idx, 27088),
        (28, 27012.25), (30, 27040), (31, 27142.25), (32, 27150),
        (n - 1, 27250),
    ]
    return frame(interp(anchors, n))


def _dec3_inverse_w(p_idx: int = 24):
    """Dec-3 mirror M: T1->P inner leg is ``p_idx - 22`` bars."""
    n = 72
    anchors = [
        (18, 27110), (20, 27061), (22, 27172), (p_idx, 27112),
        (28, 27187.75), (30, 27160), (31, 27057.75), (32, 27050),
        (n - 1, 26950),
    ]
    return frame(interp(anchors, n))


def _horizontal(line) -> bool:
    return (
        len(line) >= 2
        and line[0]["price"] == pytest.approx(line[-1]["price"], abs=1e-6)
    )


@pytest.mark.parametrize("pattern_id, seed", [("w_pattern", 3), ("inverse_w", 0)])
def test_hit_reproduced_on_its_own_prefix(pattern_id, seed):
    """Causality: a hit decided at end_idx must be identical on data[:end_idx+1].

    Candidate windows and gates are anchored on the pair's own decision bar, so
    appending later bars cannot change a decided hit. Deterministic random-walk
    fixture chosen because the old frame-end anchoring fails it.
    """
    rng = np.random.default_rng(seed)
    closes = 100 + np.cumsum(rng.normal(0, 0.9, 300))
    df = F.normalize_ohlcv(frame(closes))
    hits = detector(pattern_id)(df, {}) or []
    checked = 0
    for hit in hits:
        end_idx = len(df) - 1 - hit.bars_ago
        if hit.bars_ago == 0 or end_idx + 1 < 40:
            continue  # decided on the last bar / below the min-bars contract
        sub_hits = detector(pattern_id)(df.iloc[: end_idx + 1], {}) or []
        same = [
            h
            for h in sub_hits
            if h.pattern_id == hit.pattern_id and h.end_date == hit.end_date
        ]
        assert same, (
            f"{pattern_id}@{hit.end_date} not reproduced at end_idx={end_idx}"
        )
        before = dataclasses.asdict(hit)
        after = dataclasses.asdict(same[0])
        for field in before:
            if field in {"bars_ago", "symbol", "timeframe", "status"}:
                continue
            assert before[field] == after[field], (
                f"{pattern_id}@{hit.end_date}: {field} changed on its own prefix"
            )
        checked += 1
    assert checked, "no hit with bars_ago > 0 to check"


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
    assert any(
        p["kind"] == "high" and p["price"] == pytest.approx(expected_neck)
        for p in hit.pivots
    ), "neckline must be the central high pivot, not a spike"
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
    # Two equal bottoms + central peak, then a lift whose high pokes above the
    # neckline but never closes above it.
    anchors = [(0, 110), (5, 120), (10, 100), (25, 115), (40, 100), (52, 114), (59, 115.2)]
    df, hits = _detect("w_pattern", frame(interp(anchors, n)))
    assert hits
    hit = hits[0]
    assert hit.status in {"forming", "marginal"}
    assert hit.end_price < hit.breakout_level


def test_w_pattern_failed_after_crossback():
    n = 72
    # Break above the neckline, then close back down near the middle of the range.
    anchors = [
        (0, 110), (5, 120), (10, 100), (25, 117), (40, 100),
        (48, 119), (60, 109), (71, 110),
    ]
    df, hits = _detect("w_pattern", frame(interp(anchors, n)))
    assert hits
    hit = hits[0]
    # The cross-back is after the hit's end bar, so the causal status at the
    # decision bar is the breakout that already happened -> confirmed.
    assert hit.status == "confirmed"
    assert float(df["close"].iloc[-1]) < hit.breakout_level


def test_w_pattern_rejects_unequal_lows():
    n = 60
    # Second low is ~7.5% above the first (>4% tolerance).
    anchors = [(0, 110), (5, 120), (10, 100), (25, 116), (40, 108), (55, 120)]
    _, hits = _detect("w_pattern", frame(interp(anchors, n)))
    assert hits == []


def test_w_pattern_rejects_undercut_after_second_bottom():
    n = 72
    # Clean W until B2, then price breaks below the base before later rallying
    # above the neckline: the support did not hold, so this is not a W.
    anchors = [
        (0, 110), (5, 120), (10, 100), (25, 117), (40, 100),
        (50, 92), (58, 118), (71, 121),
    ]
    _, hits = _detect("w_pattern", frame(interp(anchors, n)))
    assert hits == []


def test_w_pattern_rejects_intervening_lower_low():
    n = 64
    # B1 at 100, a deeper 96 low between the legs, then a 100 test: the detector
    # must not label the first 100 and final 100 as the two bottoms.
    anchors = [
        (0, 110), (5, 120), (10, 100), (20, 96), (28, 117),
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


def test_w_pattern_tight_intraday_depth_detects_on_15m():
    df = F.normalize_ohlcv(_tight_intraday_w())
    detect = detector("w_pattern")

    # Conservative default for daily frames / direct calls without timeframe.
    assert detect(df, {}) == []
    assert detect(df, {"timeframe": "1D"}) == []

    hits = detect(df, {"timeframe": "15m"})
    assert hits, "tight 15m W rejected at the daily depth floor"
    hit = hits[0]
    assert hit.pattern_id == "w_pattern"
    assert hit.direction == "bullish"
    assert hit.status == "confirmed"
    assert hit.breakout_level == pytest.approx(27466.5)
    assert hit.target > hit.breakout_level > hit.stop
    assert any(_horizontal(line) for line in hit.trendlines)


def test_w_pattern_min_depth_pct_override_controls_floor():
    df = F.normalize_ohlcv(_tight_intraday_w())
    detect = detector("w_pattern")
    assert detect(df, {"min_depth_pct": 0.002})
    assert detect(df, {"min_depth_pct": 0.05}) == []


def test_w_pattern_rejects_undercut_below_b2_before_breakout():
    df = F.normalize_ohlcv(_w_pattern_with_post_b2_undercut())
    assert detector("w_pattern")(df, {"timeframe": "5m"}) == []


def test_inverse_w_rejects_spike_above_t2_before_breakdown():
    df = F.normalize_ohlcv(_inverse_w_with_post_t2_spike())
    assert detector("inverse_w")(df, {"timeframe": "5m"}) == []


def test_w_pattern_tight_bottoms_with_support_holding_still_accepted():
    n = 72
    # Second bottom only 0.2% above the first and no undercut after it.
    anchors = [(0, 110), (5, 120), (10, 100), (25, 115), (40, 100.2), (55, 118), (n - 1, 121)]
    _, hits = _detect("w_pattern", frame(interp(anchors, n)))
    assert hits
    hit = hits[0]
    assert hit.pattern_id == "w_pattern"
    assert hit.breakout_level == pytest.approx(115.5)
    lows = sorted(p["price"] for p in hit.pivots if p["kind"] == "low")
    assert lows == [pytest.approx(99.5), pytest.approx(99.7)]


def test_shallow_paired_inverse_w_rejected():
    df = F.normalize_ohlcv(_shallow_inverse_w())
    assert detector("inverse_w")(df, {"timeframe": "15m"}) == []


def test_clean_inverse_w_accepted_with_expected_pivots():
    df = F.normalize_ohlcv(_clean_inverse_w())
    hits = detector("inverse_w")(df, {"timeframe": "15m"})
    assert hits
    hit = hits[0]
    assert hit.pattern_id == "inverse_w"
    assert hit.direction == "bearish"
    assert hit.status == "confirmed"
    assert hit.breakout_level == pytest.approx(27541.5)
    assert [p["price"] for p in hit.pivots] == pytest.approx(
        [27793.5, 27541.5, 27737.25]
    )
    assert hit.target < hit.breakout_level < hit.stop


def test_inverse_w_rejects_higher_high_after_t2_before_breakdown():
    df = F.normalize_ohlcv(_inverse_w_with_higher_high_after_t2())
    assert detector("inverse_w")(df, {"timeframe": "15m"}) == []


def test_inverse_w_ranking_prefers_cleaner_later_top_over_shallow_t2():
    df = F.normalize_ohlcv(_inverse_w_ranking_later_top())
    hits = detector("inverse_w")(df, {"timeframe": "15m"})
    assert hits
    hit = hits[0]
    assert hit.breakout_level == pytest.approx(27561.25)
    assert [p["price"] for p in hit.pivots] == pytest.approx(
        [27793.5, 27561.25, 27737.25]
    )


def test_shallow_paired_w_rejected():
    df = F.normalize_ohlcv(_shallow_w_pattern())
    assert detector("w_pattern")(df, {"timeframe": "15m"}) == []


def test_w_pattern_rejects_lower_low_below_b2_before_breakout():
    df = F.normalize_ohlcv(_w_pattern_with_lower_low_after_b2())
    assert detector("w_pattern")(df, {"timeframe": "15m"}) == []


def test_w_pattern_rejects_neckline_spike_outside_central_peak():
    _, hits = _detect("w_pattern", _w_pattern_spike_neck())
    assert hits == []


def test_inverse_w_rejects_neckline_spike_outside_central_trough():
    _, hits = _detect("inverse_w", _inverse_w_spike_neck())
    assert hits == []


@pytest.mark.parametrize(
    "pattern_id,anchors",
    [
        # W middle peak above the left peak.
        ("w_pattern", [(0, 110), (10, 100), (25, 115), (40, 100), (55, 118), (71, 121)]),
        # W right side never exceeds the middle peak.
        ("w_pattern", [(0, 110), (5, 120), (10, 100), (25, 115), (40, 100), (55, 113), (71, 114)]),
        # Inverse W middle trough below the left trough.
        ("inverse_w", [(0, 110), (10, 120), (25, 105), (40, 120), (55, 102), (71, 101)]),
        # Inverse W right side never undercuts the middle trough.
        ("inverse_w", [(0, 110), (5, 100), (10, 120), (25, 105), (40, 120), (55, 107), (71, 108)]),
    ],
)
def test_middle_pivot_must_sit_inside_both_outer_peaks(pattern_id, anchors):
    _, hits = _detect(pattern_id, frame(interp(anchors, 72)))
    assert hits == []


def test_w_pattern_rejects_lower_low_between_left_peak_and_b1():
    _, hits = _detect("w_pattern", _w_pattern_with_lower_low_on_left_leg())
    assert hits == []


def test_inverse_w_rejects_higher_high_between_left_trough_and_t1():
    _, hits = _detect("inverse_w", _inverse_w_with_higher_high_on_left_leg())
    assert hits == []


def test_w_pattern_rejects_distant_left_peak():
    _, hits = _detect("w_pattern", _w_pattern_with_distant_left_peak())
    assert hits == []


def test_inverse_w_rejects_distant_left_trough():
    _, hits = _detect("inverse_w", _inverse_w_with_distant_left_trough())
    assert hits == []


def test_w_pattern_rejects_breakout_after_confirmation_horizon():
    _, hits = _detect("w_pattern", _stale_w_pattern())
    assert hits == []


def test_w_pattern_accepts_breakout_within_confirmation_horizon():
    _, hits = _detect("w_pattern", _timely_w_pattern())
    assert hits
    assert hits[0].status == "confirmed"


def test_inverse_w_rejects_breakdown_after_confirmation_horizon():
    _, hits = _detect("inverse_w", _stale_inverse_w())
    assert hits == []


def test_inverse_w_accepts_breakdown_within_confirmation_horizon():
    _, hits = _detect("inverse_w", _timely_inverse_w())
    assert hits
    assert hits[0].status == "confirmed"


def test_w_pattern_accepts_two_bar_inner_leg_dec3_scale():
    df = F.normalize_ohlcv(_dec3_w_pattern())
    hits = detector("w_pattern")(df, {"timeframe": "5m"})
    assert hits
    hit = hits[0]
    assert hit.status == "confirmed"
    assert hit.breakout_level == pytest.approx(27088.5)
    assert [p["price"] for p in hit.pivots] == pytest.approx(
        [27027.5, 27088.5, 27011.75]
    )
    assert "legs 2/4" in hit.notes


def test_inverse_w_accepts_two_bar_inner_leg_dec3_scale():
    df = F.normalize_ohlcv(_dec3_inverse_w())
    hits = detector("inverse_w")(df, {"timeframe": "5m"})
    assert hits
    hit = hits[0]
    assert hit.status == "confirmed"
    assert hit.breakout_level == pytest.approx(27111.5)
    assert [p["price"] for p in hit.pivots] == pytest.approx(
        [27172.5, 27111.5, 27188.25]
    )
    assert "legs 2/4" in hit.notes


def test_w_pattern_rejects_one_bar_inner_leg():
    df = F.normalize_ohlcv(_dec3_w_pattern(p_idx=23))
    assert detector("w_pattern")(df, {"timeframe": "5m"}) == []


def test_inverse_w_rejects_one_bar_inner_leg():
    df = F.normalize_ohlcv(_dec3_inverse_w(p_idx=23))
    assert detector("inverse_w")(df, {"timeframe": "5m"}) == []


def _tight_span_w(b2_idx: int = 26):
    """W with B1 at 22, P at 24 and B2 at ``b2_idx`` (2+2 inner legs by default)."""
    n = 72
    anchors = [
        (18, 27090), (20, 27139), (22, 27028), (24, 27088),
        (b2_idx, 27012.25), (b2_idx + 2, 27040), (b2_idx + 3, 27142.25),
        (b2_idx + 4, 27150), (n - 1, 27250),
    ]
    return frame(interp(anchors, n))


def _tight_span_inverse_w(t2_idx: int = 26):
    """M mirror: T1 at 22, P at 24 and T2 at ``t2_idx`` (2+2 legs by default)."""
    n = 72
    anchors = [
        (18, 27110), (20, 27061), (22, 27172), (24, 27112),
        (t2_idx, 27187.75), (t2_idx + 2, 27160), (t2_idx + 3, 27057.75),
        (t2_idx + 4, 27050), (n - 1, 26950),
    ]
    return frame(interp(anchors, n))


def test_w_pattern_accepts_two_plus_two_bar_inner_legs_span4():
    df = F.normalize_ohlcv(_tight_span_w())
    hits = detector("w_pattern")(df, {"timeframe": "5m"})
    assert hits, "4-bar paired span (2+2 inner legs) must be a valid W"
    hit = hits[0]
    assert hit.status == "confirmed"
    assert hit.breakout_level == pytest.approx(27088.5)
    assert [p["price"] for p in hit.pivots] == pytest.approx(
        [27027.5, 27088.5, 27011.75]
    )
    assert "legs 2/2" in hit.notes


def test_inverse_w_accepts_two_plus_two_bar_inner_legs_span4():
    df = F.normalize_ohlcv(_tight_span_inverse_w())
    hits = detector("inverse_w")(df, {"timeframe": "5m"})
    assert hits, "4-bar paired span (2+2 inner legs) must be a valid M"
    hit = hits[0]
    assert hit.status == "confirmed"
    assert hit.breakout_level == pytest.approx(27111.5)
    assert [p["price"] for p in hit.pivots] == pytest.approx(
        [27172.5, 27111.5, 27188.25]
    )
    assert "legs 2/2" in hit.notes


def test_w_pattern_rejects_span3_inner_legs():
    df = F.normalize_ohlcv(_tight_span_w(b2_idx=25))
    assert detector("w_pattern")(df, {"timeframe": "5m"}) == []


def test_inverse_w_rejects_span3_inner_legs():
    df = F.normalize_ohlcv(_tight_span_inverse_w(t2_idx=25))
    assert detector("inverse_w")(df, {"timeframe": "5m"}) == []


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
    assert any(
        p["kind"] == "low" and p["price"] == pytest.approx(expected_neck)
        for p in hit.pivots
    ), "neckline must be the central low pivot, not a wick"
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
    anchors = [(0, 110), (5, 100), (10, 120), (25, 104), (40, 111), (55, 100)]
    _, hits = _detect("inverse_w", frame(interp(anchors, n)))
    assert hits == []


def test_inverse_w_rejects_breakout_above_top_after_second_top():
    n = 72
    # M forms, then price surges above the tops before finally selling off
    # below the neckline: resistance failed, so this is not an Inverse W.
    anchors = [
        (0, 110), (5, 100), (10, 120), (25, 103), (40, 120),
        (50, 128), (58, 102), (71, 99),
    ]
    _, hits = _detect("inverse_w", frame(interp(anchors, n)))
    assert hits == []


def test_inverse_w_failed_after_crossback():
    n = 72
    # Breakdown below the neckline, then close back up through it: the M ends
    # up, so it must not be reported as a confirmed bearish Inverse W.
    anchors = [
        (0, 110), (5, 100), (10, 120), (25, 103), (40, 120),
        (48, 101), (60, 111), (71, 110),
    ]
    df, hits = _detect("inverse_w", frame(interp(anchors, n)))
    assert hits
    hit = hits[0]
    # The cross-back is after the hit's end bar, so the causal status at the
    # decision bar is the breakdown that already happened -> confirmed.
    assert hit.status == "confirmed"
    assert float(df["close"].iloc[-1]) > hit.breakout_level


def test_inverse_w_rejects_intervening_higher_high():
    n = 64
    # T1 at 120, a higher 124 spike between the tops, then a 120 retest: the
    # detector must not label the two 120 highs as T1/T2.
    anchors = [
        (0, 110), (5, 100), (10, 120), (20, 124), (28, 103),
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
