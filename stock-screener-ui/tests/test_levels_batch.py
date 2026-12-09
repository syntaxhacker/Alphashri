"""The daily batch builds both 52W ranges and a LevelBook from one frame."""

from __future__ import annotations

import gzip
import json
from datetime import date, datetime

import numpy as np
import pandas as pd

import config
from scripts import compute_52w_ranges_upstox as batch
import pytest

pytestmark = pytest.mark.unit


def _frame(n: int = 140) -> pd.DataFrame:
    x = np.arange(n, dtype=float)
    close = 200.0 + 0.05 * x + 1.5 * np.sin(x / 4.0)
    return pd.DataFrame(
        {
            "open": close - 0.3,
            "high": close + 1.0,
            "low": close - 1.0,
            "close": close,
            "volume": 1000.0 + x * 10.0,
        },
        index=pd.date_range("2026-06-01", periods=n, freq="D", tz="UTC"),
    )


def test_levels_jsonl_gzip_is_deterministic(tmp_path):
    rows = {
        "BBB": {"symbol": "BBB", "as_of": "2026-12-02", "payload": {"levels": []}},
        "AAA": {"symbol": "AAA", "as_of": "2026-12-02", "payload": {"levels": []}},
    }
    a = batch.write_levels_jsonl(tmp_path / "a.jsonl.gz", rows)
    b = batch.write_levels_jsonl(tmp_path / "b.jsonl.gz", rows)
    assert a.read_bytes() == b.read_bytes()


def test_levelbook_projection_trims_prices_to_paise():
    frame = _frame()
    entry = batch.range_from_frame(frame)
    recorded = batch.levels_from_frame("RELIANCE", frame, entry)
    assert recorded is not None
    for level in recorded["payload"]["levels"]:
        for key in ("price", "bottom", "top", "start_price", "end_price"):
            value = level.get(key)
            if value is None:
                continue
            assert abs(value * 100 - round(value * 100)) < 1e-9, (key, value)
    spot = recorded["payload"]["spot"]
    assert abs(spot * 100 - round(spot * 100)) < 1e-9


def test_levelbook_asset_as_of_is_the_run_date_and_session_is_the_frame():
    frame = _frame()
    entry = batch.range_from_frame(frame)
    recorded = batch.levels_from_frame("RELIANCE", frame, entry, "2026-12-02")
    assert recorded is not None
    assert recorded["as_of"] == "2026-12-02"
    assert recorded["payload"]["as_of"] == "2026-12-02"
    # The data session is stamped separately so an importer can detect a
    # publication date that runs ahead of the bars it was computed from.
    assert recorded["session"] == "2026-10-18"


def test_one_frame_feeds_range_and_levelbook(tmp_path):
    frame = _frame()
    entry = batch.range_from_frame(frame)
    assert entry is not None
    assert entry["high"] >= entry["close"] >= entry["low"]

    recorded = batch.levels_from_frame("RELIANCE", frame, entry)
    assert recorded is not None
    payload = recorded["payload"]
    assert payload["symbol"] == "RELIANCE"
    assert payload["as_of"] == "2026-10-18"
    assert payload["levels"]
    assert {"pivot", "week52", "session", "vwap", "trendline"}.issubset(
        set(payload["sources"])
    )

    path = tmp_path / "levels.jsonl.gz"
    batch.write_levels_jsonl(path, {"RELIANCE": recorded})
    with gzip.open(path, "rt", encoding="utf-8") as handle:
        row = json.loads(handle.readline())
    assert row["symbol"] == "RELIANCE"
    assert row["payload"]["levels"] == payload["levels"]


def test_levelbook_projection_rounds_evidence_prices():
    from market_levels.models import Level
    from market_levels.projection import serialize_level

    level = Level(
        id="x",
        symbol="RELIANCE",
        timeframe="1D",
        as_of="2026-12-02",
        kind="support",
        source="price_action",
        price=123.4567,
        evidence={"last_touch_price": 120.98765, "bars_since_touch": 4},
    )
    projected = serialize_level(level)
    assert projected["price"] == 123.46
    assert projected["evidence"] == {
        "last_touch_price": 120.99,
        "bars_since_touch": 4,
    }


def _ohlc_frame(highs, lows, closes, *, start="2026-01-01") -> pd.DataFrame:
    n = len(highs)
    return pd.DataFrame(
        {
            "open": closes,
            "high": highs,
            "low": lows,
            "close": closes,
            "volume": [1000.0] * n,
        },
        index=pd.date_range(start, periods=n, freq="D", tz="UTC"),
    )


def test_range_from_frame_includes_latest_bar_new_high_and_low():
    # Latest bar makes a new 52W high/low and closes above every prior high:
    # the published range must include it, keeping low <= close <= high.
    frame = _ohlc_frame(
        [100.0] * 259 + [130.0],
        [90.0] * 259 + [80.0],
        [95.0] * 259 + [125.0],
    )
    entry = batch.range_from_frame(frame)
    assert {key: entry[key] for key in ("high", "low", "close", "days_ago")} == {
        "high": 130.0,
        "low": 80.0,
        "close": 125.0,
        "days_ago": 0,
    }
    assert entry["session"] == frame.index[-1].date().isoformat()
    assert entry["low"] <= entry["close"] <= entry["high"]


def test_range_from_frame_window_is_trailing_252_including_latest():
    # The 253rd bar from the end is outside the trailing-252 window.
    outside = _ohlc_frame(
        [999.0] + [100.0] * 252,
        [990.0] + [90.0] * 252,
        [995.0] + [95.0] * 252,
    )
    entry = batch.range_from_frame(outside)
    assert entry["high"] == 100.0
    assert entry["low"] == 90.0

    # The 252nd bar from the end is the oldest bar still inside the window.
    inside = _ohlc_frame(
        [999.0] + [100.0] * 251,
        [990.0] + [90.0] * 251,
        [995.0] + [95.0] * 251,
    )
    entry = batch.range_from_frame(inside)
    assert entry["high"] == 999.0
    assert entry["low"] == 90.0


def test_detector_level_price_matches_range_high_for_same_frame():
    # GLENMARK-shaped frame: prior high 2956.4, latest bar high 3041.0 close 3015.6.
    frame = _ohlc_frame(
        [100.0] * 258 + [2956.4, 3041.0],
        [90.0] * 258 + [2900.0, 2980.0],
        [95.0] * 258 + [2932.0, 3015.6],
    )
    entry = batch.range_from_frame(frame)
    assert entry["high"] == 3041.0
    assert entry["close"] == 3015.6
    assert entry["days_ago"] == 0

    recorded = batch.levels_from_frame("GLENMARK", frame, entry)
    assert recorded is not None
    by_role = {
        level["evidence"]["role"]: level
        for level in recorded["payload"]["levels"]
        if level["source"] == "week52"
    }
    assert by_role["52w_high"]["price"] == entry["high"] == 3041.0
    assert by_role["52w_low"]["price"] == entry["low"]
    evidence = by_role["52w_high"]["evidence"]
    assert evidence["days_ago"] == 0
    assert evidence["bars_since_touch"] == 0
    last_session = pd.Timestamp(frame.index[-1]).tz_convert("Asia/Kolkata").date().isoformat()
    assert evidence["last_touch_as_of"] == last_session


def test_expected_session_caps_to_date_at_the_last_completed_session():
    now = datetime(2026, 12, 7, 10, 0, tzinfo=config.IST)  # Monday, before the close
    assert batch.expected_session("2026-12-07", now=now) == date(2026, 12, 4)
    assert batch.expected_session("2026-12-04", now=now) == date(2026, 12, 4)
    after_close = datetime(2026, 12, 7, 16, 0, tzinfo=config.IST)
    assert batch.expected_session("2026-12-07", now=after_close) == date(2026, 12, 7)


def test_resample_without_a_volume_column_does_not_raise():
    from market_data.market_data import _resample

    frame = _frame(6).drop(columns=["volume"])
    out = _resample(frame, 5)
    assert not out.empty
    assert list(out.columns) == ["open", "high", "low", "close"]
