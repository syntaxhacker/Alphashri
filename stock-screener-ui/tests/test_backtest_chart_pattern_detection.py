"""Detected chart-pattern overlays on backtest chart data."""

from __future__ import annotations

from dataclasses import asdict

import numpy as np
import pandas as pd
import pytest

pytestmark = pytest.mark.unit

import chart_patterns.engine as engine
from backtest import chart_data
from backtest.chart_data import (
    _DETECTED_OVERLAY_CAP,
    _detected_pattern_key,
    _normalize_pattern_geometry,
    _pattern_timeframe_for_backtest,
    build_chart_data_for_symbol,
    candles_payload_from_frame,
    extract_detected_pattern_overlays,
)


def _double_bottom_frame(periods: int = 60, freq: str = "D") -> pd.DataFrame:
    close = np.interp(np.arange(periods), [0, 10, 25, 40, 55], [110, 100, 115, 100, 118])
    idx = pd.date_range("2024-01-01", periods=periods, freq=freq, tz="UTC")
    return pd.DataFrame(
        {
            "open": np.concatenate([[close[0]], close[:-1]]),
            "high": close + 0.5,
            "low": close - 0.5,
            "close": close,
            "volume": 1000.0,
        },
        index=idx,
    )


_BASE_TRADE = {
    "entry_price": 105.0,
    "exit_price": 110.0,
    "entry_time": "2024-02-01T10:00:00",
    "exit_time": "2024-02-02T10:00:00",
    "quantity": 100,
    "gross_pnl": 500.0,
    "trading_costs": 15.0,
    "net_pnl": 485.0,
    "exit_reason": "TP",
    "date": "2024-02-01",
}


def test_backtest_timeframe_maps_to_chart_patterns_ids():
    assert _pattern_timeframe_for_backtest(1440) == "1D"
    assert _pattern_timeframe_for_backtest(1440.0) == "1D"
    assert _pattern_timeframe_for_backtest(5) == "5m"
    assert _pattern_timeframe_for_backtest(60) == "1h"
    assert _pattern_timeframe_for_backtest("60m") == "1h"
    assert _pattern_timeframe_for_backtest("1D") == "1D"
    assert _pattern_timeframe_for_backtest("daily") == "1D"
    assert _pattern_timeframe_for_backtest(7) is None
    assert _pattern_timeframe_for_backtest("bogus") is None
    assert _pattern_timeframe_for_backtest(None, _double_bottom_frame(freq="15min")) == "15m"


def test_build_chart_data_adds_detected_patterns_for_known_candles():
    candles = _double_bottom_frame()

    result = build_chart_data_for_symbol("SYNTH", candles, [], timeframe=1440)

    overlays = result["pattern_overlays"]
    assert len(overlays) == 1
    assert overlays[0]["trade_id"] is None
    patterns = overlays[0]["patterns"]
    assert 0 < len(patterns) <= _DETECTED_OVERLAY_CAP
    assert any(p["pattern_id"] == "double_bottom" for p in patterns)
    for pattern in patterns:
        assert pattern["pattern_id"]
        assert pattern["pattern_name"]
        assert pattern["start_date"] and pattern["end_date"]
        assert pattern["trendlines"]
        assert all(len(line) >= 2 for line in pattern["trendlines"])
        assert all("t" in pt and "price" in pt for line in pattern["trendlines"] for pt in line)
        assert pattern["pivots"]


def test_unknown_timeframe_and_short_frame_yield_empty_overlays_without_raising():
    candles = _double_bottom_frame()

    assert extract_detected_pattern_overlays(candles, 7, "SYNTH") == []
    assert extract_detected_pattern_overlays(candles, "bogus", "SYNTH") == []
    assert build_chart_data_for_symbol("SYNTH", candles, [], timeframe=7)["pattern_overlays"] == []

    short = _double_bottom_frame(periods=5, freq="5min")
    assert extract_detected_pattern_overlays(short, 5, "SYNTH") == []
    assert build_chart_data_for_symbol("SYNTH", short, [], timeframe=5)["pattern_overlays"] == []


def test_detector_error_does_not_break_backtest_chart(monkeypatch):
    def boom(*args, **kwargs):
        raise RuntimeError("detector exploded")

    monkeypatch.setattr(engine, "detect_patterns", boom)
    candles = _double_bottom_frame()

    result = build_chart_data_for_symbol("DETECT_ERR", candles, [], timeframe=1440)

    assert result["total_candles"] == len(candles)
    assert result["pattern_overlays"] == []


def test_trade_pattern_geometry_preserved_and_detected_hits_deduped():
    candles = _double_bottom_frame()
    hit = next(
        h for h in engine.detect_patterns(candles, "1D", "SYNTH")
        if h.pattern_id == "double_bottom"
    )
    normalized = _normalize_pattern_geometry(asdict(hit))
    trade = {
        **_BASE_TRADE,
        "pattern_id": hit.pattern_id,
        "pattern_name": hit.pattern_name,
        "signal_date": hit.end_date,
        "pattern_geometry": [asdict(hit)],
    }

    result = build_chart_data_for_symbol("SYNTH", candles, [trade], timeframe=1440)

    overlays = result["pattern_overlays"]
    assert overlays[0]["trade_id"] == 1
    assert overlays[0]["pattern_id"] == "double_bottom"
    assert overlays[0]["patterns"] == [normalized]

    detected = overlays[1]
    assert detected["trade_id"] is None
    assert _detected_pattern_key(normalized) not in {
        _detected_pattern_key(p) for p in detected["patterns"]
    }
    assert len(detected["patterns"]) <= _DETECTED_OVERLAY_CAP
    assert all(p["trendlines"] for p in detected["patterns"])


def test_memoized_chart_payload_keeps_detected_overlays_and_ignores_legacy_key():
    candles = _double_bottom_frame(periods=120, freq="5min")
    chart_data._CHART_MEMO.clear()
    try:
        first = build_chart_data_for_symbol("SYNTH", candles, [], timeframe=5)
        overlays = first["pattern_overlays"]
        assert len(overlays) == 1
        assert overlays[0]["trade_id"] is None
        assert any(p["trendlines"] and p["pivots"] for p in overlays[0]["patterns"])

        # Memo hit must return the same detected geometry, not strip it.
        assert build_chart_data_for_symbol("SYNTH", candles, [], timeframe=5)["pattern_overlays"] == overlays

        # A pre-detection payload cached under the unversioned key is a miss.
        legacy_key = (
            "SYNTH",
            chart_data._candles_fingerprint(candles),
            chart_data._trades_fingerprint([]),
            45,
            False,
            5,
            str(chart_data.config.IST),
        )
        chart_data._CHART_MEMO[legacy_key] = {**first, "pattern_overlays": []}
        assert build_chart_data_for_symbol("SYNTH", candles, [], timeframe=5)["pattern_overlays"] == overlays
    finally:
        chart_data._CHART_MEMO.clear()


def test_detected_overlays_work_on_array_dict_candles():
    candles = _double_bottom_frame(periods=120, freq="5min")
    payload = candles_payload_from_frame(candles)

    from_frame = build_chart_data_for_symbol("SYNTH_DF", candles, [], timeframe=5)
    from_dict = build_chart_data_for_symbol("SYNTH_DICT", payload, [], timeframe=5)

    assert from_dict["pattern_overlays"] == from_frame["pattern_overlays"]
    patterns = from_dict["pattern_overlays"][0]["patterns"]
    assert any(p["pattern_id"] == "double_bottom" for p in patterns)
    assert all(p["trendlines"] and p["pivots"] for p in patterns)
