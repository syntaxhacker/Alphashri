"""Week-42 date-only trade/candle chart integration regressions.

The 12 weekly daily-breakout strategies return date-only trades and a compact
30-close candle stub. The chart layer must normalize their timestamps and
P&L fields, and the API must hydrate the stub with full daily OHLCV before
including chart data (otherwise instruments with trades returned HTTP 500).
"""

from __future__ import annotations

import pandas as pd
import pytest

from backtest import chart_data
from backtest.api import _complete_week42_candles

pytestmark = pytest.mark.unit


def _daily_frame() -> pd.DataFrame:
    # Daily bars are stamped 18:30 UTC of the prior calendar day (IST midnight).
    idx = pd.DatetimeIndex(
        [
            pd.Timestamp("2026-10-05 18:30:00", tz="UTC"),
            pd.Timestamp("2026-10-06 18:30:00", tz="UTC"),
        ]
    )
    return pd.DataFrame(
        {
            "open": [100.0, 102.0],
            "high": [101.0, 104.0],
            "low": [99.0, 101.0],
            "close": [100.5, 103.0],
            "volume": [120000, 180000],
        },
        index=idx,
    )


def test_format_trade_markers_normalizes_date_only_week42_trade():
    candles = [
        {"time": "2026-10-06T00:00:00", "date": "2026-10-06"},
        {"time": "2026-10-07T00:00:00", "date": "2026-10-07"},
    ]
    trades = [
        {
            "symbol": "TCS",
            "signal_date": "2026-10-05",
            "entry_date": "2026-10-06",
            "exit_date": "2026-10-07",
            "entry_price": 100.0,
            "exit_price": 104.0,
            "quantity": 10,
            "gross_pnl": 40.0,
            "trading_costs": 15.0,
            "net_pnl": 25.0,
            "exit_reason": "TARGET",
            "hold_days": 2,
        }
    ]

    markers = chart_data.format_trade_markers(trades, candles)

    assert len(markers) == 2
    entry, exit_ = markers
    assert entry["type"] == "entry"
    assert entry["time"] == "2026-10-06T00:00:00"
    assert entry["date"] == "2026-10-06"
    assert entry["candle_idx"] == 0
    assert entry["trade"]["entry_time"] == "2026-10-06T00:00:00"
    assert entry["trade"]["exit_time"] == "2026-10-07T00:00:00"
    assert entry["trade"]["net_pnl_pct"] == 2.5
    assert entry["trade"]["hold_duration_minutes"] == 2880
    assert exit_["type"] == "exit"
    assert exit_["time"] == "2026-10-07T00:00:00"
    assert exit_["candle_idx"] == 1
    assert exit_["marker"]["color"] == "#4CAF50"
    assert exit_["trade"]["exit_reason"] == "TARGET"


def test_candles_payload_from_frame_formats_ist_session_dates():
    payload = chart_data.candles_payload_from_frame(_daily_frame())

    assert payload is not None
    assert payload["index"] == [
        "2026-10-06T00:00:00",
        "2026-10-07T00:00:00",
    ]
    assert payload["open"] == [100.0, 102.0]
    assert payload["high"] == [101.0, 104.0]
    assert payload["low"] == [99.0, 101.0]
    assert payload["close"] == [100.5, 103.0]
    assert payload["volume"] == [120000.0, 180000.0]


def test_build_chart_data_places_week42_trade_on_daily_candles():
    trades = [
        {
            "symbol": "TCS",
            "signal_date": "2026-10-05",
            "entry_date": "2026-10-06",
            "exit_date": "2026-10-07",
            "entry_price": 100.0,
            "exit_price": 104.0,
            "quantity": 10,
            "gross_pnl": 40.0,
            "trading_costs": 15.0,
            "net_pnl": 25.0,
            "exit_reason": "TARGET",
            "hold_days": 2,
        }
    ]

    result = chart_data.build_chart_data_for_symbol("TCS", _daily_frame(), trades)

    assert result["timeframe"] == 1440
    assert [c["date"] for c in result["candles"]] == ["2026-10-06", "2026-10-07"]
    assert result["candles"][0]["open"] == 100.0
    entry, exit_ = result["trades"]
    assert entry["candle_idx"] == 0
    assert exit_["candle_idx"] == 1
    assert entry["date"] == "2026-10-06"
    assert exit_["date"] == "2026-10-07"


def test_complete_week42_candles_hydrates_close_only_stub(monkeypatch):
    calls: list[tuple[str, str]] = []

    def fake_fetch(symbol, timeframe):
        calls.append((symbol, timeframe))
        return _daily_frame()

    monkeypatch.setattr(
        "chart_patterns.candles.fetch_for_timeframe", fake_fetch
    )
    result = {
        "candles": {
            "TCS": {
                "index": ["2026-10-01 18:30:00"],
                "close": [100.5],
            }
        }
    }

    _complete_week42_candles("accum_breakout", result)

    hydrated = result["candles"]["TCS"]
    assert calls == [("TCS", "1D")]
    assert hydrated["index"] == [
        "2026-10-06T00:00:00",
        "2026-10-07T00:00:00",
    ]
    assert hydrated["open"] == [100.0, 102.0]
    assert hydrated["high"] == [101.0, 104.0]
    assert hydrated["low"] == [99.0, 101.0]
    assert hydrated["close"] == [100.5, 103.0]
    assert hydrated["volume"] == [120000.0, 180000.0]


def test_complete_week42_candles_ignores_other_strategies(monkeypatch):
    def fake_fetch(*args, **kwargs):  # pragma: no cover - must not be called
        raise AssertionError("non-week42 strategy must not hydrate candles")

    monkeypatch.setattr(
        "chart_patterns.candles.fetch_for_timeframe", fake_fetch
    )
    stub = {"index": ["2026-10-01 18:30:00"], "close": [100.5]}
    result = {"candles": {"TCS": stub}}

    _complete_week42_candles("orb", result)

    assert result["candles"]["TCS"] is stub
