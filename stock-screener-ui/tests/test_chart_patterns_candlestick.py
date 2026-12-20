"""Focused tests for the 12 candlestick-pattern detectors.

Hand-built OHLC bars (explicit open/high/low/close) after a boring flat lead-in.
Every positive includes one confirmation bar after the pattern. The hit is
decided at its own end bar (causal status), so that breakout close is *after*
``end_pos`` and the status stays ``forming`` at the decision bar; the follow bar
only confirms the right-side pivots. ``end_date`` stays on the last candle of
the pattern span.
"""

from __future__ import annotations

import pandas as pd
import pytest

from chart_patterns import features as F
from chart_patterns.detectors import candlestick
from chart_patterns.detectors.common import DETECTORS, fmt_date

pytestmark = pytest.mark.unit

_INDEX = pd.date_range("2024-01-01", periods=400, freq="D", tz="UTC")
_FLAT = (100.0, 100.2, 99.8, 100.0)
LEAD = 17


def make_df(candles, lead: int = LEAD) -> pd.DataFrame:
    rows = [_FLAT] * lead + list(candles)
    df = pd.DataFrame(
        rows,
        columns=["open", "high", "low", "close"],
        index=_INDEX[: len(rows)],
    )
    df["volume"] = 1000.0
    return F.normalize_ohlcv(df)


def trend_bars(start: float, step: float, n: int = 5, wick: float = 0.1):
    """A run of clean solid bars moving ``step`` per bar."""
    bars = []
    prev = start
    for _ in range(n):
        o = prev
        c = prev + step
        bars.append((o, max(o, c) + wick, min(o, c) - wick, c))
        prev = c
    return bars


def run(pid: str, df: pd.DataFrame):
    return getattr(candlestick, f"detect_{pid}")(df, {}) or []


def assert_hit(
    pid: str,
    df: pd.DataFrame,
    start: int,
    end: int,
    breakout: float,
    direction: str,
):
    hits = run(pid, df)
    assert hits, f"{pid} did not fire"
    hit = hits[0]
    assert hit.pattern_id == pid
    assert hit.family == "candlestick"
    assert hit.direction == direction
    # Status is anchored at ``end_pos``: the confirmation bar sits after the
    # pattern, so the breakout close is not visible yet -> still forming.
    assert hit.status == "forming"
    assert hit.start_date == fmt_date(df.index[start])
    assert hit.end_date == fmt_date(df.index[end])
    assert hit.bars_ago == len(df) - 1 - end
    assert hit.breakout_level == pytest.approx(breakout, rel=1e-6)

    hi = float(df["high"].iloc[start : end + 1].max())
    lo = float(df["low"].iloc[start : end + 1].min())
    assert len(hit.trendlines) == 2
    assert all(p["price"] == pytest.approx(hi, rel=1e-5) for p in hit.trendlines[0])
    assert all(p["price"] == pytest.approx(lo, rel=1e-5) for p in hit.trendlines[1])
    assert len(hit.pivots) == 2 * (end - start + 1)
    assert {p["kind"] for p in hit.pivots} == {"high", "low"}
    assert hit.pivots

    if direction == "bullish":
        assert hit.target > hit.breakout_level > hit.stop
    else:
        assert hit.target < hit.breakout_level < hit.stop
    assert hit.rr is None or hit.rr > 0
    assert hit.notes and "\n" not in hit.notes
    return hit


# ---------------------------------------------------------------------------
# hammer / shooting_star
# ---------------------------------------------------------------------------

def _hammer_df(candle=(90.2, 91.0, 88.6, 90.8), follow=True):
    bars = trend_bars(100.0, -1.0) + [candle]
    if follow:
        bars.append((91.0, 92.2, 90.9, 92.0))
    return make_df(bars)


def test_hammer_confirmed_geometry():
    df = _hammer_df()
    # lead 17 + 5 down bars -> hammer at index 22; follow-through at 23
    hit = assert_hit("hammer", df, 22, 22, 91.0, "bullish")
    assert hit.pivots[1]["price"] == pytest.approx(88.6)
    assert hit.pivots[0]["price"] == pytest.approx(91.0)


def test_hammer_rejects_long_upper_shadow():
    df = _hammer_df(candle=(90.2, 92.0, 88.6, 90.8), follow=False)
    assert run("hammer", df) == []


def _shooting_star_df(candle=(109.2, 110.4, 108.6, 108.8), follow=True):
    bars = trend_bars(100.0, 1.0) + [candle]
    if follow:
        bars.append((108.8, 108.9, 107.6, 107.8))
    return make_df(bars)


def test_shooting_star_confirmed_geometry():
    df = _shooting_star_df()
    hit = assert_hit("shooting_star", df, 22, 22, 108.6, "bearish")
    assert hit.pivots[0]["price"] == pytest.approx(110.4)


def test_shooting_star_rejects_long_lower_shadow():
    df = _shooting_star_df(candle=(109.2, 110.4, 107.5, 108.8), follow=False)
    assert run("shooting_star", df) == []


# ---------------------------------------------------------------------------
# bullish / bearish engulfing
# ---------------------------------------------------------------------------

def test_bullish_engulfing_confirmed_geometry():
    bars = [
        (100.0, 100.2, 97.8, 98.0),  # prior bearish
        (97.5, 100.8, 97.3, 100.5),  # engulfing bullish
        (100.6, 101.6, 100.5, 101.4),  # confirmation
    ]
    df = make_df(bars)
    hit = assert_hit("bullish_engulfing", df, 17, 18, 100.8, "bullish")
    pivots = {(p["kind"], p["price"]) for p in hit.pivots}
    assert ("low", 97.8) in pivots and ("high", 100.2) in pivots
    assert ("low", 97.3) in pivots and ("high", 100.8) in pivots


def test_bullish_engulfing_rejects_open_inside_prior_body():
    bars = trend_bars(96.0, 0.8) + [
        (100.0, 100.2, 97.8, 98.0),
        (98.4, 100.8, 98.2, 100.5),  # opens above prior close
    ]
    assert run("bullish_engulfing", make_df(bars)) == []


def test_bearish_engulfing_confirmed_geometry():
    bars = [
        (98.0, 100.2, 97.8, 100.0),  # prior bullish
        (100.5, 100.8, 97.3, 97.5),  # engulfing bearish
        (97.5, 97.6, 96.6, 96.8),  # confirmation
    ]
    df = make_df(bars)
    assert_hit("bearish_engulfing", df, 17, 18, 97.3, "bearish")


def test_bearish_engulfing_rejects_close_inside_prior_body():
    bars = trend_bars(95.0, 0.6) + [
        (98.0, 100.2, 97.8, 100.0),
        (100.8, 101.0, 98.2, 98.4),  # closes above prior open
    ]
    assert run("bearish_engulfing", make_df(bars)) == []


# ---------------------------------------------------------------------------
# morning / evening star
# ---------------------------------------------------------------------------

def test_morning_star_confirmed_geometry():
    bars = [
        (104.0, 104.2, 98.8, 99.0),  # long down
        (98.2, 98.7, 98.0, 98.4),  # small star down near lows
        (98.8, 102.4, 98.6, 102.2),  # long up >= 50% retrace
        (102.2, 103.2, 102.1, 103.0),  # confirmation
    ]
    df = make_df(bars)
    assert_hit("morning_star", df, 17, 19, 102.4, "bullish")


def test_morning_star_rejects_weak_close():
    bars = [
        (103.0, 103.2, 98.8, 99.0),  # first body 4, midpoint 101
        (98.2, 98.7, 98.0, 98.4),
        (98.5, 101.2, 98.4, 100.8),  # close below midpoint
    ]
    assert run("morning_star", make_df(bars)) == []


def test_evening_star_confirmed_geometry():
    bars = [
        (96.0, 101.2, 95.8, 101.0),  # long up
        (101.8, 102.0, 101.5, 101.6),  # small star up near highs
        (101.2, 101.4, 97.6, 97.8),  # long down <= 50% retrace
        (97.8, 97.9, 96.8, 97.0),  # confirmation
    ]
    df = make_df(bars)
    assert_hit("evening_star", df, 17, 19, 97.6, "bearish")


def test_evening_star_rejects_weak_close():
    bars = [
        (97.0, 101.2, 96.8, 101.0),  # first body 4, midpoint 99
        (101.8, 102.0, 101.5, 101.6),
        (101.5, 101.6, 98.9, 99.2),  # close above midpoint
    ]
    assert run("evening_star", make_df(bars)) == []


# ---------------------------------------------------------------------------
# bullish / bearish harami
# ---------------------------------------------------------------------------

def test_bullish_harami_confirmed_geometry():
    bars = [
        (104.0, 104.2, 98.8, 99.0),  # large down mother bar
        (99.3, 100.2, 99.1, 100.0),  # small up inside body
        (100.0, 101.2, 99.9, 101.0),  # confirmation
    ]
    df = make_df(bars)
    assert_hit("bullish_harami", df, 17, 18, 100.2, "bullish")


def test_bullish_harami_rejects_large_inside_body():
    bars = trend_bars(100.0, 0.8) + [
        (104.0, 104.2, 98.8, 99.0),
        (99.3, 103.8, 99.1, 103.5),  # contained but > 60% of mother body
    ]
    assert run("bullish_harami", make_df(bars)) == []


def test_bearish_harami_confirmed_geometry():
    bars = [
        (99.0, 104.2, 98.8, 104.0),  # large up mother bar
        (103.7, 103.9, 102.8, 103.0),  # small down inside body
        (103.0, 103.1, 101.8, 102.0),  # confirmation
    ]
    df = make_df(bars)
    assert_hit("bearish_harami", df, 17, 18, 102.8, "bearish")


def test_bearish_harami_rejects_large_inside_body():
    bars = trend_bars(95.0, 0.8) + [
        (99.0, 104.2, 98.8, 104.0),
        (103.7, 103.9, 99.3, 99.6),  # contained but > 60% of mother body
    ]
    assert run("bearish_harami", make_df(bars)) == []


# ---------------------------------------------------------------------------
# piercing line / dark cloud cover
# ---------------------------------------------------------------------------

def test_piercing_line_confirmed_geometry():
    bars = [
        (104.0, 104.2, 98.8, 99.0),  # down bar, midpoint 101.5
        (98.3, 102.2, 98.1, 102.0),  # gap below low, close above mid
        (102.0, 103.0, 101.9, 102.8),  # confirmation
    ]
    df = make_df(bars)
    assert_hit("piercing_line", df, 17, 18, 102.2, "bullish")


def test_piercing_line_rejects_close_below_midpoint():
    bars = trend_bars(100.0, 0.8) + [
        (104.0, 104.2, 98.8, 99.0),
        (98.3, 101.2, 98.1, 101.0),  # close 101.0 < 101.5 midpoint
    ]
    assert run("piercing_line", make_df(bars)) == []


def test_dark_cloud_cover_confirmed_geometry():
    bars = [
        (99.0, 104.2, 98.8, 104.0),  # up bar, midpoint 101.5
        (104.6, 104.8, 100.8, 101.0),  # gap above high, close below mid
        (101.0, 101.1, 100.0, 100.2),  # confirmation
    ]
    df = make_df(bars)
    assert_hit("dark_cloud_cover", df, 17, 18, 100.8, "bearish")


def test_dark_cloud_cover_rejects_close_above_midpoint():
    bars = trend_bars(95.0, 0.8) + [
        (99.0, 104.2, 98.8, 104.0),
        (104.6, 104.8, 102.3, 102.5),  # close 102.5 > 101.5 midpoint
    ]
    assert run("dark_cloud_cover", make_df(bars)) == []


# ---------------------------------------------------------------------------
# three white soldiers / black crows
# ---------------------------------------------------------------------------

def test_three_white_soldiers_confirmed_geometry():
    bars = [
        (100.0, 102.1, 99.9, 102.0),
        (101.0, 103.15, 100.9, 103.0),  # opens inside prior body
        (102.0, 104.15, 101.9, 104.0),
        (104.5, 105.2, 104.4, 105.0),  # confirmation, gaps above 3rd body
    ]
    df = make_df(bars)
    assert_hit("three_white_soldiers", df, 17, 19, 104.15, "bullish")


def test_three_white_soldiers_rejects_open_above_prior_body():
    bars = [
        (100.0, 102.1, 99.9, 102.0),
        (102.5, 103.15, 102.4, 103.0),  # opens above prior close
        (102.8, 104.15, 102.7, 104.0),
    ]
    assert run("three_white_soldiers", make_df(bars)) == []


def test_black_crows_confirmed_geometry():
    bars = [
        (104.0, 104.1, 101.9, 102.0),
        (103.0, 103.1, 100.85, 101.0),  # opens inside prior body
        (102.0, 102.1, 99.85, 100.0),
        (99.5, 99.6, 98.8, 99.0),  # confirmation, gaps below 3rd body
    ]
    df = make_df(bars)
    assert_hit("black_crows", df, 17, 19, 99.85, "bearish")


def test_black_crows_rejects_open_below_prior_body():
    bars = [
        (104.0, 104.1, 101.9, 102.0),
        (100.5, 100.6, 99.4, 99.5),  # opens below prior close (gap)
        (99.6, 99.7, 98.3, 98.4),
    ]
    assert run("black_crows", make_df(bars)) == []


# ---------------------------------------------------------------------------
# shared contract
# ---------------------------------------------------------------------------

CANDLESTICK_IDS = [
    "hammer",
    "shooting_star",
    "bullish_engulfing",
    "bearish_engulfing",
    "morning_star",
    "evening_star",
    "bullish_harami",
    "bearish_harami",
    "piercing_line",
    "dark_cloud_cover",
    "three_white_soldiers",
    "black_crows",
]


@pytest.mark.parametrize("pid", CANDLESTICK_IDS)
def test_short_frame_returns_empty(pid):
    df = make_df([], lead=19)
    assert run(pid, df) == []


def test_all_twelve_registered():
    registered = {pid for pid, _ in DETECTORS}
    for pid in CANDLESTICK_IDS:
        assert pid in registered


def test_flat_frame_produces_no_candlestick_hits():
    df = make_df([], lead=30)
    for pid in CANDLESTICK_IDS:
        assert run(pid, df) == []
