"""Unit coverage for the shared raw Upstox V3 daily-candle parser."""

from __future__ import annotations

import pandas as pd

from market_feed.adapters.upstox_daily import parse_daily_candles


def _rows(columns: int) -> list[list]:
    base = ["2024-01-01T00:00:00+05:30", 100, 101, 99, 100.5, 10, 0]
    return [base[:columns]]


def test_parser_ignores_the_v3_open_interest_column():
    frame = parse_daily_candles(_rows(7))
    assert frame is not None
    assert list(frame.columns) == ["open", "high", "low", "close", "volume"]
    assert frame.index[0].isoformat() == "2024-01-01T00:00:00+05:30"


def test_parser_accepts_six_and_five_columns():
    six = parse_daily_candles(_rows(6))
    assert six is not None
    assert list(six.columns) == ["open", "high", "low", "close", "volume"]

    five = parse_daily_candles(_rows(5))
    assert five is not None
    assert list(five.columns) == ["open", "high", "low", "close"]


def test_parser_rejects_empty_short_and_bad_timestamps():
    assert parse_daily_candles([]) is None
    assert parse_daily_candles(_rows(4)) is None
    assert parse_daily_candles([["not-a-date", 1, 2, 0.5, 1.5, 10, 0]]) is None
