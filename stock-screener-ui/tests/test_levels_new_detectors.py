"""Deterministic tests for the 52W, session and VWAP LevelBook lanes."""

from __future__ import annotations

import numpy as np
import pandas as pd

from market_levels import (
    SESSION,
    SUPPORT,
    VWAP,
    WEEK52,
    Level,
    stable_level_key,
)
from market_levels.detectors import session, vwap, week52
from market_levels.touches import touch_stats
import pytest

pytestmark = pytest.mark.unit

SYMBOL = "RELIANCE"
AS_OF = "2026-12-02"


def _frame(n: int = 60, *, volume: bool = True) -> pd.DataFrame:
    x = np.arange(n, dtype=float)
    close = 100.0 + 0.1 * x
    frame = pd.DataFrame(
        {
            "open": close - 0.2,
            "high": close + 1.0,
            "low": close - 1.0,
            "close": close,
        },
        index=pd.date_range("2026-09-01", periods=n, freq="D", tz="UTC"),
    )
    if volume:
        frame["volume"] = 1000.0 + x * 10.0
    return frame


def _ctx(**overrides):
    values = {
        "symbol": SYMBOL,
        "timeframe": "1D",
        "as_of": AS_OF,
        "candles": _frame(),
    }
    values.update(overrides)
    return values


def test_touch_stats_counts_price_and_zone_hits():
    frame = pd.DataFrame(
        {
            "high": [101.0, 102.0, 101.0, 102.0, 101.0],
            "low": [99.0, 98.0, 99.0, 98.0, 99.0],
            "close": [100.0] * 5,
        },
        index=pd.date_range("2026-09-01", periods=5, freq="D", tz="UTC"),
    )
    stats = touch_stats(frame, price=102.0)
    assert stats["count"] == 2
    assert stats["last_as_of"] == "2026-09-04"
    assert stats["bars_since"] == 1

    zone = touch_stats(frame, bottom=101.5, top=102.5)
    assert zone["count"] == 2
    assert zone["first_as_of"] == "2026-09-02"


def test_week52_projects_high_and_low_with_touch_history():
    frame = _frame()
    high = float(frame["high"].max())
    low = float(frame["low"].min())
    levels = week52.detect(
        _ctx(week52={"high": high, "low": low, "close": 100.0, "days_ago": 3})
    )

    assert [level.source for level in levels] == [WEEK52, WEEK52]
    assert {level.kind for level in levels} == {"resistance", "support"}
    assert {level.price for level in levels} == {high, low}
    assert all(level.touches and level.touches >= 1 for level in levels)
    assert all(level.evidence["role"] in {"52w_high", "52w_low"} for level in levels)


def test_week52_days_ago_is_calendar_days_not_bars():
    # Business-day bars: the touch 5 bars back is 10 calendar days back because
    # a weekend sits in between. Both sides must report calendar days.
    from datetime import date

    index = pd.bdate_range(end="2026-12-04", periods=40)
    high = np.full(len(index), 100.0)
    low = np.full(len(index), 90.0)
    close = np.full(len(index), 95.0)
    high[-6] = 120.0
    low[-8] = 80.0
    frame = pd.DataFrame(
        {"open": close, "high": high, "low": low, "close": close}, index=index
    )
    as_of = "2026-12-07"  # Monday after the last bar (Fri 4 Dec)

    levels = week52.detect(
        _ctx(
            candles=frame,
            as_of=as_of,
            week52={"high": 120.0, "low": 80.0, "close": 95.0},
        )
    )
    by_role = {level.evidence["role"]: level.evidence for level in levels}

    assert by_role["52w_high"]["bars_since_touch"] == 5
    assert by_role["52w_low"]["bars_since_touch"] == 7
    assert by_role["52w_high"]["days_ago"] == (date(2026, 12, 7) - index[-6].date()).days == 10
    assert by_role["52w_low"]["days_ago"] == (date(2026, 12, 7) - index[-8].date()).days == 12
    assert by_role["52w_high"]["days_ago"] != by_role["52w_high"]["bars_since_touch"]


def test_week52_published_high_age_is_kept_for_the_98pct_band():
    # data.days_ago is the documented 98%-band calendar age; a recent exact
    # touch must not overwrite it with the narrower exact-touch age.
    frame = _frame()
    high = float(frame["high"].max())
    low = float(frame["low"].min())
    levels = week52.detect(
        _ctx(week52={"high": high, "low": low, "close": 100.0, "days_ago": 42})
    )
    high_evidence = next(
        level.evidence for level in levels if level.evidence["role"] == "52w_high"
    )

    assert high_evidence["days_ago"] == 42
    assert high_evidence["last_touch_as_of"] is not None


def test_week52_days_ago_falls_back_to_the_published_calendar_value():
    # No exact touch (level outside the candle range): keep the published
    # calendar value instead of inventing a bar count.
    frame = _frame()
    high = float(frame["high"].max()) + 50.0
    low = float(frame["low"].min()) - 50.0
    levels = week52.detect(
        _ctx(
            week52={
                "high": high,
                "low": low,
                "close": 100.0,
                "days_ago": 42,
                "low_days_ago": 17,
            }
        )
    )
    by_role = {level.evidence["role"]: level.evidence for level in levels}

    assert by_role["52w_high"]["days_ago"] == 42
    assert by_role["52w_low"]["days_ago"] == 17


def test_session_projects_pdh_pdl_pdc():
    levels = session.detect(
        _ctx(session_hlc={"high": 110.0, "low": 95.0, "close": 105.0, "as_of": AS_OF})
    )

    assert {level.source for level in levels} == {SESSION}
    assert {level.evidence["role"] for level in levels} == {"PDH", "PDL", "PDC"}
    assert {level.kind for level in levels} == {"resistance", SUPPORT, "pdc"}


def test_vwap_daily_basis_is_weighted_typical_price():
    frame = _frame(25)
    levels = vwap.detect(_ctx(candles=frame, vwap_config={"basis": "daily", "window": 20}))

    assert len(levels) == 1
    level = levels[0]
    assert level.source == VWAP and level.kind == "vwap"
    tail = frame.tail(20)
    typical = (tail["high"] + tail["low"] + tail["close"]) / 3.0
    expected = float((typical * tail["volume"]).sum() / tail["volume"].sum())
    assert level.price == expected
    assert level.evidence["basis"] == "daily_typical_price"
    assert level.evidence["window"] == 20


def test_vwap_daily_requires_volume():
    frame = _frame(25, volume=False)
    assert vwap.detect(_ctx(candles=frame, vwap_config={"basis": "daily", "window": 20})) == []


def test_stable_level_key_ignores_snapshot_date_but_not_price():
    base = {
        "id": "lvl0000000001",
        "symbol": SYMBOL,
        "timeframe": "1D",
        "kind": "resistance",
        "source": WEEK52,
        "price": 120.0,
    }
    first = Level(as_of="2026-12-01", **base)
    second = Level(as_of="2026-12-02", **base)
    changed = Level(as_of="2026-12-02", **{**base, "price": 121.0})
    assert stable_level_key(first) == stable_level_key(second)
    assert stable_level_key(first) != stable_level_key(changed)
