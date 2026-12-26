"""Edge-case invariants for the ORB and S/R breakout candle adapters and wrappers."""

from datetime import date, timedelta

import numpy as np
import pandas as pd
import pytest

from backtest.adapters.orb import OrbCandleAdapter
from backtest.adapters.sr_breakout import SrBreakoutCandleAdapter
from backtest.candle_engine import CandleData

pytestmark = pytest.mark.unit

ORB_BASE = {
    "or_minutes": 15,
    "sl_pct": 1.0,
    "take_profit_pct": 1.2,
    "trade_size": 100,
    "enable_shorts": False,
    "cooldown_bars": 3,
    "breakout_buffer_pct": 0.3,
}

SR_BASE = {
    "pivot_type": "classic",
    "breakout_buffer_pct": 0.1,
    "stop_loss_pct": 0.5,
    "take_profit_pct": 1.5,
    "trade_size": 100,
    "enable_shorts": False,
    "cooldown_bars": 3,
}


def _frame(rows):
    """Build an IST tz-aware OHLCV frame from (YYYY-MM-DD HH:MM, o, h, l, c) rows."""
    idx = pd.DatetimeIndex([pd.Timestamp(t).tz_localize("Asia/Kolkata") for t, *_ in rows])
    df = pd.DataFrame(
        [(o, h, l, c, 1000.0) for _, o, h, l, c in rows],
        columns=["open", "high", "low", "close", "volume"],
        index=idx,
    )
    return df.sort_index()


def _session(day, bars):
    """bars: list of (minutes_after_0930, close) with open=prev close, +-0.1 wicks."""
    rows = []
    prev = 100.0
    for offset, close in bars:
        h, m = divmod(9 * 60 + 15 + offset, 60)
        ts = f"{day} {h:02d}:{m:02d}"
        o = prev
        rows.append((ts, o, max(o, close) + 0.1, min(o, close) - 0.1, close))
        prev = close
    return rows


def _orb_direction_frame():
    # OR 09:15-09:29: H 100.5 / L 99.5 (buffer 0.3% -> long > 100.8015, short < 99.2015)
    rows = []
    for off in range(0, 15):
        rows.append((f"2024-04-01 09:{15 + off:02d}", 100.0, 100.5, 99.5, 100.0))
    rows.extend(_session("2024-04-01", [(15, 101.0), (16, 102.5)]))
    for off in range(0, 15):
        rows.append((f"2024-04-02 09:{15 + off:02d}", 100.0, 100.5, 99.5, 100.0))
    rows.extend(_session("2024-04-02", [(15, 99.0), (16, 97.5)]))
    return _frame(rows)


def _sr_direction_frame():
    # Day 1 prior HLC: H 110, L 90, C 100 -> PP 100, R1 110, S1 90.
    rows = [
        ("2024-04-01 09:15", 100.0, 110.0, 90.0, 100.0),
        ("2024-04-01 15:10", 100.0, 100.2, 99.8, 100.0),
        ("2024-04-02 09:15", 110.5, 110.6, 110.4, 111.0),  # LONG (>110.11)
        ("2024-04-02 09:20", 111.0, 112.8, 110.9, 112.7),  # TP (+1.53%)
        ("2024-04-02 09:25", 112.7, 112.8, 112.6, 112.7),  # cooldown bar 1
        ("2024-04-02 09:30", 112.7, 112.8, 112.6, 112.7),  # cooldown bar 2
        ("2024-04-02 09:35", 112.7, 112.8, 88.0, 88.0),    # SHORT (<89.91)
        ("2024-04-02 09:40", 88.0, 88.1, 86.4, 86.5),      # TP (+1.70%)
        ("2024-04-02 09:45", 86.5, 86.6, 86.4, 86.5),
    ]
    return _frame(rows)


def test_orb_side_and_enable_shorts_gate():
    candles = CandleData.from_frame(_orb_direction_frame())
    long_only = OrbCandleAdapter().run_on_candles(candles, dict(ORB_BASE), "T")
    both = OrbCandleAdapter().run_on_candles(
        candles, dict(ORB_BASE, enable_shorts=True), "T"
    )
    assert [t["side"] for t in long_only] == ["LONG"]
    assert [t["side"] for t in both] == ["LONG", "SHORT"]
    assert long_only[0]["net_pnl"] > 0
    assert both[1]["net_pnl"] > 0
    assert both[1]["date"] == "2024-04-02"
    assert both[0] == long_only[0]


def test_sr_side_and_enable_shorts_gate():
    candles = CandleData.from_frame(_sr_direction_frame())
    long_only = SrBreakoutCandleAdapter().run_on_candles(candles, dict(SR_BASE), "T")
    both = SrBreakoutCandleAdapter().run_on_candles(
        candles, dict(SR_BASE, enable_shorts=True), "T"
    )
    assert [t["side"] for t in long_only] == ["LONG"]
    assert [t["side"] for t in both] == ["LONG", "SHORT"]
    assert all(t["exit_reason"] == "TP" for t in both)
    assert both[0] == long_only[0]


def test_sr_alias_precedence_in_adapter():
    candles = CandleData.from_frame(_sr_direction_frame())
    canonical = SrBreakoutCandleAdapter().run_on_candles(candles, dict(SR_BASE), "T")
    aliases = SrBreakoutCandleAdapter().run_on_candles(
        candles,
        {**SR_BASE, "stop_loss_pct": 0.5, "take_profit_pct": 1.5, "sl_pct": 9.0, "tp_pct": 9.0},
        "T",
    )
    assert aliases == canonical
    assert canonical[0]["sl_price"] == round(111.0 * (1 - 0.5 / 100), 2)
    assert canonical[0]["tp_price"] == round(111.0 * (1 + 1.5 / 100), 2)


def test_orb_buffer_and_or_minutes_effect():
    rows = []
    for off in range(0, 15):
        rows.append((f"2024-04-01 09:{15 + off:02d}", 100.0, 100.5, 99.5, 100.0))
    rows.extend(_session("2024-04-01", [(15, 101.0), (16, 102.3), (17, 102.3)]))
    candles = CandleData.from_frame(_frame(rows))
    assert len(OrbCandleAdapter().run_on_candles(
        candles, dict(ORB_BASE, breakout_buffer_pct=0.3), "T"
    )) == 1
    assert OrbCandleAdapter().run_on_candles(
        candles, dict(ORB_BASE, breakout_buffer_pct=1.0), "T"
    ) == []
    shorter_or = OrbCandleAdapter().run_on_candles(
        candles, dict(ORB_BASE, or_minutes=5), "T"
    )
    assert len(shorter_or) == 1
    assert shorter_or[0]["or_high"] == 100.5


def test_empty_and_daily_frames_return_no_trades():
    empty = pd.DataFrame(
        columns=["open", "high", "low", "close", "volume"],
        index=pd.DatetimeIndex([], tz="Asia/Kolkata"),
    )
    candles = CandleData.from_frame(empty)
    assert OrbCandleAdapter().run_on_candles(candles, dict(ORB_BASE), "T") == []
    assert SrBreakoutCandleAdapter().run_on_candles(candles, dict(SR_BASE), "T") == []

    daily_rows = [
        ("2024-05-01 15:30", 100.0, 110.0, 90.0, 105.0),
        ("2024-05-02 15:30", 105.0, 120.0, 100.0, 115.0),
        ("2024-05-03 15:30", 115.0, 130.0, 110.0, 125.0),
    ]
    daily = CandleData.from_frame(_frame(daily_rows))
    assert OrbCandleAdapter().run_on_candles(daily, dict(ORB_BASE), "T") == []
    assert SrBreakoutCandleAdapter().run_on_candles(daily, dict(SR_BASE), "T") == []


def test_orb_cooldown_counts_bars_after_exit():
    rows = []
    for off in range(0, 15):
        rows.append((f"2024-06-03 09:{15 + off:02d}", 100.0, 100.5, 99.5, 100.0))
    # 09:30 breakout entry, 09:31 SL exit; 09:32/09:33 in cooldown, 09:34 allowed
    rows.extend(_session("2024-06-03", [
        (15, 101.0), (16, 99.8), (17, 101.0), (18, 101.0), (19, 101.0), (20, 102.5),
    ]))
    trades = OrbCandleAdapter().run_on_candles(
        CandleData.from_frame(_frame(rows)), dict(ORB_BASE, cooldown_bars=3), "T"
    )
    assert len(trades) == 2
    assert trades[0]["exit_reason"] == "SL"
    assert trades[0]["exit_time"] == "2024-06-03T09:31"
    assert trades[1]["entry_time"] == "2024-06-03T09:34"


def test_sr_cooldown_counts_bars_after_exit():
    rows = [
        ("2024-06-03 09:15", 100.0, 110.0, 90.0, 100.0),
        ("2024-06-04 09:15", 111.0, 111.2, 110.8, 111.0),  # LONG entry
        ("2024-06-04 09:20", 111.0, 111.2, 110.0, 110.4),  # SL (-0.54%)
        ("2024-06-04 09:25", 110.4, 112.0, 110.2, 111.5),  # cooldown bar 1
        ("2024-06-04 09:30", 111.5, 113.0, 111.3, 112.5),  # cooldown bar 2
        ("2024-06-04 09:35", 112.5, 113.0, 112.3, 112.8),  # cooldown bar 3 -> allowed
        ("2024-06-04 09:40", 112.8, 114.7, 112.6, 114.6),  # TP (+1.60%)
    ]
    candles = CandleData.from_frame(_frame(rows))
    trades = SrBreakoutCandleAdapter().run_on_candles(
        candles, dict(SR_BASE, cooldown_bars=3), "T"
    )
    assert len(trades) == 2
    assert trades[0]["exit_reason"] == "SL"
    assert trades[0]["exit_time"] == "2024-06-04T09:20"
    assert trades[1]["entry_time"] == "2024-06-04T09:35"


def test_eod_takes_precedence_over_tp_on_same_bar():
    rows = []
    for off in range(0, 15):
        rows.append((f"2024-07-01 09:{15 + off:02d}", 100.0, 100.5, 99.5, 100.0))
    rows.extend(_session("2024-07-01", [(15, 101.0)]))
    # Jump past TP at the 14:45 EOD bar (offset 330)
    rows.extend(_session("2024-07-01", [(330, 105.0)]))
    trades = OrbCandleAdapter().run_on_candles(
        CandleData.from_frame(_frame(rows)), dict(ORB_BASE), "T"
    )
    assert len(trades) == 1
    assert trades[0]["exit_reason"] == "EOD"
    assert trades[0]["exit_time"] == "2024-07-01T14:45"


def test_orb_wrapper_matches_direct_adapter(monkeypatch):
    from backtest.strategies.orb import run_single_stock_backtest

    df = _orb_direction_frame()
    candles = CandleData.from_frame(df)
    expected = OrbCandleAdapter().run_on_candles(
        candles, dict(ORB_BASE, enable_shorts=True), "TESTORB", days=None
    )

    class _FakeClient:
        def fetch_historical_data_v3(self, **kw):
            return df.copy()

        def fetch_intraday_data_v3(self, **kw):
            return None

    fake = _FakeClient()
    monkeypatch.setattr("backtest.utils.get_upstox_client_from_db", lambda quiet=True: (fake, None))
    monkeypatch.setattr("backtest.utils.get_upstox_client_with_token", lambda token, quiet=True: (fake, None))
    monkeypatch.setenv("BACKTEST_ENGINE", "candle")

    params = dict(ORB_BASE, enable_shorts=True, timeframe="1", include_costs=True)
    out = run_single_stock_backtest(("TESTORB", params, None, None))
    assert out["success"] is True
    assert out["trade_list"] == expected


def test_sr_wrapper_matches_direct_adapter(monkeypatch):
    from backtest.strategies.sr_breakout import run_single_stock_backtest

    df = _sr_direction_frame()
    candles = CandleData.from_frame(df)
    expected = SrBreakoutCandleAdapter().run_on_candles(
        candles, dict(SR_BASE, enable_shorts=True), "TESTSYM"
    )

    class _FakeAPI:
        def fetch_historical_data_v3(self, **kw):
            return df.copy()

        def fetch_intraday_data_v3(self, **kw):
            return pd.DataFrame(columns=["open", "high", "low", "close", "volume"])

    fake = _FakeAPI()
    monkeypatch.setattr("backtest.utils.get_upstox_client_from_db", lambda quiet=True: (fake, None))
    monkeypatch.setattr("backtest.utils.get_upstox_client_with_token", lambda token, quiet=True: (fake, None))
    monkeypatch.setenv("BACKTEST_ENGINE", "candle")

    params = dict(SR_BASE, enable_shorts=True, timeframe=5, include_costs=True)
    out = run_single_stock_backtest(("TESTSYM", params, 10, None))
    assert out["success"] is True
    assert out["trade_list"] == expected
