"""Focused tests for Inverse Cup & Handle and the gap-pattern detectors.

OHLCV frames are built bar-by-bar so open/high/low/lbody gaps are explicit.
Gap detectors are imported directly from ``chart_patterns.detectors.gaps``
(module self-registers into the shared registry on import).
"""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from chart_patterns import features as F
from chart_patterns.detectors import gaps
from chart_patterns.detectors.common import DETECTORS
from chart_patterns.detectors.curve_cup import detect_inverse_cup_handle

pytestmark = pytest.mark.unit

_INDEX = pd.date_range("2024-01-01", periods=500, freq="D", tz="UTC")


def interp(anchors, n: int) -> np.ndarray:
    anchors = sorted(anchors)
    return np.interp(
        np.arange(n), [a[0] for a in anchors], [a[1] for a in anchors]
    )


class _Bars:
    """Tiny OHLCV builder; each add() takes explicit O/H/L/C."""

    def __init__(self):
        self.rows: list[tuple[float, float, float, float, float]] = []

    def add(self, o, h, l, c, v=1000.0):
        # Clamp wicks to the body so gap bars (open far from prior close)
        # stay valid OHLC even when a fixture specifies tight ranges.
        h = max(float(h), float(o), float(c))
        l = min(float(l), float(o), float(c))
        self.rows.append((float(o), float(h), float(l), float(c), float(v)))
        return self

    def regular(self, closes, spread=0.4):
        prev = None
        for c in closes:
            o = c if prev is None else prev
            self.add(o, c + spread, c - spread, c)
            prev = c
        return self

    def frame(self) -> pd.DataFrame:
        df = pd.DataFrame(
            self.rows,
            columns=["open", "high", "low", "close", "volume"],
            index=_INDEX[: len(self.rows)],
        )
        return F.normalize_ohlcv(df)


def _detect_gap(fn, df):
    return fn(df, {}) or []


def _horizontal(line) -> bool:
    return (
        len(line) >= 2
        and line[0]["price"] == pytest.approx(line[-1]["price"], abs=1e-6)
    )


def _has_horizontal_at(hit, level) -> bool:
    return any(
        _horizontal(line)
        and line[0]["price"] == pytest.approx(level, rel=1e-5)
        for line in hit.trendlines
    )


# ---------------------------------------------------------------------------
# Inverse Cup & Handle
# ---------------------------------------------------------------------------


def _inverse_cup_handle_frame(breakdown: bool = True):
    n_cup = 79
    dome = [130.0 - 0.012 * (i - 39) ** 2 for i in range(n_cup)]
    if breakdown:
        # Handle drifts sideways/up, then the final bar closes below the neckline.
        handle = interp([(0, 112.5), (4, 115.0), (8, 115.5), (10, 109.0)], 11)
    else:
        # Mirror trap: a rising cup (concave up) is not an inverse cup.
        dome = [100.0 + 0.012 * (i - 39) ** 2 for i in range(n_cup)]
        handle = interp([(0, 118.0), (5, 122.0), (10, 121.0)], 11)
    closes = dome + list(handle[1:])
    return closes


def _inverse_cup_frame_df(breakdown: bool = True) -> pd.DataFrame:
    closes = np.asarray(_inverse_cup_handle_frame(breakdown), dtype=float)
    n = len(closes)
    return pd.DataFrame(
        {
            "open": np.concatenate([[closes[0]], closes[:-1]]),
            "high": closes + 0.5,
            "low": closes - 0.5,
            "close": closes,
            "volume": np.full(n, 1000.0),
        },
        index=_INDEX[:n],
    )


def test_inverse_cup_handle_registered():
    assert "inverse_cup_handle" in dict(DETECTORS)


def test_inverse_cup_handle_confirmed_geometry():
    df = F.normalize_ohlcv(_inverse_cup_frame_df(True))
    hits = detect_inverse_cup_handle(df, {}) or []
    assert hits, "inverse cup & handle did not fire on its synthetic geometry"
    hit = hits[0]
    assert hit.pattern_id == "inverse_cup_handle"
    assert hit.family == "curve_cup"
    assert hit.direction == "bearish"
    assert hit.status == "confirmed"

    n = len(df)
    handle_bars = max(5, n // 8)
    cup_end = n - 1 - handle_bars
    expected_neck = float(df["low"].iloc[0 : cup_end + 1].min())
    expected_handle_high = float(df["high"].iloc[cup_end : n].max())
    assert hit.breakout_level == pytest.approx(expected_neck, rel=1e-6)
    assert hit.target < hit.breakout_level < hit.stop
    assert hit.stop >= expected_handle_high or hit.stop > hit.breakout_level
    assert _has_horizontal_at(hit, hit.breakout_level)
    assert hit.pivots


def test_inverse_cup_handle_rejects_bullish_cup_geometry():
    df = F.normalize_ohlcv(_inverse_cup_frame_df(False))
    assert detect_inverse_cup_handle(df, {}) == []


def test_inverse_cup_handle_rejects_handle_rally_beyond_midline():
    closes = _inverse_cup_handle_frame(True)
    df = F.normalize_ohlcv(_inverse_cup_frame_df(True))
    # Force the handle to rally almost back to the dome peak (above midline).
    closes = np.asarray(closes, dtype=float)
    n = len(closes)
    handle_bars = max(5, n // 8)
    cup_end = n - 1 - handle_bars
    closes[cup_end + 2 : n - 1] = 129.0
    df = pd.DataFrame(
        {
            "open": np.concatenate([[closes[0]], closes[:-1]]),
            "high": closes + 0.5,
            "low": closes - 0.5,
            "close": closes,
            "volume": np.full(n, 1000.0),
        },
        index=_INDEX[:n],
    )
    assert detect_inverse_cup_handle(F.normalize_ohlcv(df), {}) == []


# ---------------------------------------------------------------------------
# Gap-pattern helpers / frames
# ---------------------------------------------------------------------------


def _base_closes(n=20):
    return [101.0 if i % 2 == 0 else 100.5 for i in range(n)]


def _breakaway_up(fill: bool = False) -> pd.DataFrame:
    b = _Bars()
    b.regular(_base_closes(20), spread=0.3)
    # Gap-up breakout bar (index 20)
    b.add(104.0, 105.0, 103.5, 104.5)
    if fill:
        # Follow-through bar trades back down to the near edge of the gap.
        b.add(104.5, 105.0, 101.4, 102.0)
        b.add(102.0, 103.5, 101.5, 103.0)
    else:
        b.add(104.8, 106.0, 104.0, 105.5)
        b.add(105.5, 107.0, 104.5, 106.5)
        b.regular([106.4, 106.8, 106.5, 107.0, 107.2, 107.0, 107.4, 107.6, 107.5, 107.8, 108.0], spread=0.4)
    return b.frame()


def _breakaway_down() -> pd.DataFrame:
    b = _Bars()
    b.regular(_base_closes(20), spread=0.3)
    # Gap-down breakout bar (index 20)
    b.add(96.0, 96.5, 95.0, 95.5)
    b.add(95.8, 96.2, 94.8, 95.0)
    b.add(95.2, 95.8, 94.2, 94.5)
    b.regular([94.6, 94.4, 94.8, 94.5, 94.2, 94.4, 94.0, 93.8, 94.0, 93.9, 93.7], spread=0.4)
    return b.frame()


def _exhaustion_up_hold() -> pd.DataFrame:
    b = _Bars()
    b.regular([100.0 + 0.5 * i for i in range(30)], spread=0.4)
    # Gap-up bar (index 30)
    b.add(116.5, 118.0, 116.0, 117.0)
    # Hold above the gap instead of failing back inside it.
    b.add(117.1, 118.0, 116.5, 117.6)
    b.add(117.6, 118.6, 117.0, 118.2)
    b.add(118.2, 119.0, 117.5, 118.6)
    return b.frame()


def _exhaustion_up_failed() -> pd.DataFrame:
    b = _Bars()
    b.regular([100.0 + 0.5 * i for i in range(30)], spread=0.4)
    # Gap-up bar (index 30)
    b.add(116.5, 118.0, 116.0, 117.0)
    # Bar 31 closes back inside the gap.
    b.add(116.8, 117.2, 114.5, 115.0)
    return b.frame()


def _exhaustion_down_failed() -> pd.DataFrame:
    b = _Bars()
    b.regular([130.0 - 0.5 * i for i in range(30)], spread=0.4)
    # Gap-down bar (index 30)
    b.add(113.5, 114.0, 112.0, 112.5)
    # Bar 31 closes back inside the gap.
    b.add(113.2, 116.5, 113.0, 116.0)
    return b.frame()


def _island_top(island_len: int = 3) -> pd.DataFrame:
    b = _Bars()
    b.regular([98.0 if i % 2 == 0 else 97.5 for i in range(12)], spread=0.3)
    b.regular([99.0 + 0.7 * j for j in range(15)], spread=0.4)  # last index 26
    # Entry gap up at index 27.
    b.add(111.5, 112.5, 111.0, 112.0)
    for j in range(1, island_len):
        close = 112.0 + 0.4 * j
        b.add(close, close + 0.5, close - 0.6, close - 0.2)
    # Exit gap down below the prior bar high (index 26 high ~109.2).
    b.add(108.1, 108.4, 107.5, 107.8)
    b.regular([107.5, 107.8, 107.6], spread=0.3)
    return b.frame()


def _island_bottom() -> pd.DataFrame:
    b = _Bars()
    b.regular([132.0 if i % 2 == 0 else 132.5 for i in range(12)], spread=0.3)
    b.regular([131.0 - 0.7 * j for j in range(15)], spread=0.4)  # last index 26
    # Entry gap down at index 27.
    b.add(118.5, 119.0, 117.5, 118.0)
    b.add(118.0, 119.2, 117.8, 118.2)
    b.add(118.2, 118.8, 117.0, 117.5)
    # Exit gap up above the prior bar low (~120.8).
    b.add(121.5, 122.5, 121.2, 122.0)
    b.regular([122.2, 122.4, 122.1], spread=0.3)
    return b.frame()


def _island_top_missing_return_gap() -> pd.DataFrame:
    b = _Bars()
    b.regular([98.0 if i % 2 == 0 else 97.5 for i in range(12)], spread=0.3)
    b.regular([99.0 + 0.7 * j for j in range(15)], spread=0.4)
    b.add(111.5, 112.5, 111.0, 112.0)
    b.add(112.0, 113.0, 111.5, 112.5)
    b.add(112.5, 113.2, 111.8, 112.2)
    # No down gap: bar overlaps the last island bar and stays above entry edge.
    b.add(111.9, 112.4, 110.8, 111.2)
    b.regular([111.0, 111.2, 111.1], spread=0.3)
    return b.frame()


# ---------------------------------------------------------------------------
# Island Reversal
# ---------------------------------------------------------------------------


def test_island_reversal_top_confirmed_bearish():
    df = F.normalize_ohlcv(_island_top())
    hits = _detect_gap(gaps.detect_island_reversal, df)
    assert hits, "top island reversal did not fire"
    hit = hits[0]
    assert hit.pattern_id == "island_reversal"
    assert hit.family == "reversal"
    assert hit.direction == "bearish"
    assert hit.status == "confirmed"
    exit_bar = 30
    expected_breakout = float(df["high"].iloc[exit_bar])
    assert hit.breakout_level == pytest.approx(expected_breakout, rel=1e-6)
    assert hit.target < hit.breakout_level < hit.stop
    assert _has_horizontal_at(hit, hit.breakout_level)
    kinds = {p["kind"] for p in hit.pivots}
    assert {"high", "low"} <= kinds
    assert hit.notes.startswith("top island reversal")


def test_island_reversal_bottom_confirmed_bullish():
    df = F.normalize_ohlcv(_island_bottom())
    hits = _detect_gap(gaps.detect_island_reversal, df)
    assert hits, "bottom island reversal did not fire"
    hit = hits[0]
    assert hit.direction == "bullish"
    assert hit.status == "confirmed"
    exit_bar = 30
    expected_breakout = float(df["low"].iloc[exit_bar])
    assert hit.breakout_level == pytest.approx(expected_breakout, rel=1e-6)
    assert hit.stop < hit.breakout_level < hit.target
    assert _has_horizontal_at(hit, hit.breakout_level)
    assert hit.notes.startswith("bottom island reversal")


def test_island_reversal_rejects_missing_return_gap():
    df = F.normalize_ohlcv(_island_top_missing_return_gap())
    assert _detect_gap(gaps.detect_island_reversal, df) == []


def test_island_reversal_rejects_island_longer_than_eight_bars():
    df = F.normalize_ohlcv(_island_top(island_len=9))
    assert _detect_gap(gaps.detect_island_reversal, df) == []


# ---------------------------------------------------------------------------
# Breakaway Gap
# ---------------------------------------------------------------------------


def test_breakaway_gap_up_confirmed_bullish():
    df = F.normalize_ohlcv(_breakaway_up())
    hits = _detect_gap(gaps.detect_breakaway_gap, df)
    assert hits, "breakaway gap up did not fire"
    hit = hits[0]
    assert hit.pattern_id == "breakaway_gap"
    assert hit.family == "continuation"
    assert hit.direction == "bullish"
    assert hit.status == "confirmed"
    gap_bar = 20
    assert hit.breakout_level == pytest.approx(float(df["low"].iloc[gap_bar]), rel=1e-6)
    assert hit.stop < hit.breakout_level < hit.target
    assert _has_horizontal_at(hit, hit.breakout_level)
    assert _has_horizontal_at(hit, float(df["high"].iloc[gap_bar - 1]))
    assert {p["kind"] for p in hit.pivots} == {"high", "low"}


def test_breakaway_gap_down_confirmed_bearish():
    df = F.normalize_ohlcv(_breakaway_down())
    hits = _detect_gap(gaps.detect_breakaway_gap, df)
    assert hits, "breakaway gap down did not fire"
    hit = hits[0]
    assert hit.direction == "bearish"
    assert hit.status == "confirmed"
    gap_bar = 20
    assert hit.breakout_level == pytest.approx(float(df["high"].iloc[gap_bar]), rel=1e-6)
    assert hit.target < hit.breakout_level < hit.stop


def test_breakaway_gap_rejects_filled_follow_through():
    df = F.normalize_ohlcv(_breakaway_up(fill=True))
    assert _detect_gap(gaps.detect_breakaway_gap, df) == []


# ---------------------------------------------------------------------------
# Exhaustion Gap
# ---------------------------------------------------------------------------


def test_exhaustion_gap_up_failed_bearish():
    df = F.normalize_ohlcv(_exhaustion_up_failed())
    hits = _detect_gap(gaps.detect_exhaustion_gap, df)
    assert hits, "exhaustion gap up did not fire"
    hit = hits[0]
    assert hit.pattern_id == "exhaustion_gap"
    assert hit.family == "reversal"
    assert hit.direction == "bearish"
    assert hit.status == "confirmed"
    gap_bar = 30
    assert hit.breakout_level == pytest.approx(float(df["low"].iloc[gap_bar]), rel=1e-6)
    assert hit.target < hit.breakout_level < hit.stop
    assert _has_horizontal_at(hit, hit.breakout_level)
    assert hit.notes.startswith("exhaustion gap (up)")


def test_exhaustion_gap_down_failed_bullish():
    df = F.normalize_ohlcv(_exhaustion_down_failed())
    hits = _detect_gap(gaps.detect_exhaustion_gap, df)
    assert hits, "exhaustion gap down did not fire"
    hit = hits[0]
    assert hit.direction == "bullish"
    assert hit.status == "confirmed"
    gap_bar = 30
    assert hit.breakout_level == pytest.approx(float(df["high"].iloc[gap_bar]), rel=1e-6)
    assert hit.stop < hit.breakout_level < hit.target


def test_exhaustion_gap_rejects_no_failure_close():
    df = F.normalize_ohlcv(_exhaustion_up_hold())
    assert _detect_gap(gaps.detect_exhaustion_gap, df) == []
