"""Deterministic coverage for the market_feed parity harness."""

from __future__ import annotations

import numpy as np
import pandas as pd

from market_feed import CandleBatch, CandleRequest, feed
from scripts.verify_market_feed import diff_frames, run_live, run_offline


def _frame(close: float = 100.0) -> pd.DataFrame:
    return pd.DataFrame(
        {
            "open": [close],
            "high": [close + 1],
            "low": [close - 1],
            "close": [close],
            "volume": [1000],
        },
        index=pd.date_range("2026-12-01", periods=1, freq="D", tz="UTC"),
    )


def test_offline_harness_passes():
    report = run_offline()
    assert report["ok"] is True
    assert all(report["checks"].values())


def test_live_harness_compares_the_same_frame_without_network(monkeypatch):
    daily = pd.DataFrame(
        {
            "open": np.arange(100.0, 140.0),
            "high": np.arange(101.0, 141.0),
            "low": np.arange(99.0, 139.0),
            "close": np.arange(100.0, 140.0),
            "volume": np.full(40, 1000.0),
        },
        index=pd.date_range("2026-10-01", periods=40, freq="D", tz="UTC"),
    )

    class FakeSource:
        name = "fake"
        market = "india"

        def candles(self, request: CandleRequest) -> CandleBatch:
            return CandleBatch(daily.copy(), self.name, as_of="2026-11-09")

    previous = dict(feed._adapters)
    try:
        feed.register(FakeSource())
        monkeypatch.setattr(
            "market_data.market_data.fetch_candles_for_timeframe",
            lambda *args, **kwargs: daily.copy(),
        )
        report = run_live(["SYNTH"], ["1D"])
    finally:
        feed._adapters = previous

    assert report["ok"] is True, report
    assert report["results"][0]["levels_equal"] is True
    assert report["results"][0]["patterns_equal"] is True


def test_frame_diff_is_exact_and_reports_a_changed_value():
    assert diff_frames(_frame(), _frame())["equal"] is True
    changed = diff_frames(_frame(), _frame(101.0))
    assert changed["equal"] is False
    assert any("max delta" in item for item in changed["differences"])


def test_frame_diff_reports_index_and_row_mismatches():
    shorter = _frame().iloc[:0]
    report = diff_frames(_frame(), shorter)
    assert report["equal"] is False
    assert "row count differs" in report["differences"]


def test_frame_diff_treats_matching_nan_as_equal():
    left = _frame()
    right = _frame()
    left.loc[left.index[0], "volume"] = np.nan
    right.loc[right.index[0], "volume"] = np.nan
    assert diff_frames(left, right)["equal"] is True
