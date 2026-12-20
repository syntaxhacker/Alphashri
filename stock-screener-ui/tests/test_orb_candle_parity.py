"""ORB candle-adapter golden tests (post-flip converted draft).

The candle adapter is the system under test: each test pins
``BACKTEST_ENGINE=candle`` explicitly (``get_engine_name`` re-reads the
env dynamically, so this is hermetic pre- and post-flip regardless of
the import-time default/shim). The former in-process sim leg was
removed -- after the sim->candle default flip a candle-start process
has no sim shim, so a sim leg toggled in-process can no longer run.
Day design (or_minutes=15, buffer 0.3%, OR high=100.5 low=99.5):
- 2024-01-15 LONG TP, 2024-01-16 LONG SL, 2024-01-17 LONG EOD (14:45),
- 2024-01-18 SHORT TP (short-enabled variant only).
Expected records below are reused verbatim from the pre-conversion
file: the legacy golden capture (exact floats, captured from the
legacy sim engine before the candle adapter existed).
"""

import numpy as np
import pandas as pd
import pytest

from backtest.adapters.orb import OrbCandleAdapter
from backtest.candle_engine import CandleData
from backtest.strategies.orb import run_single_stock_backtest

pytestmark = pytest.mark.unit

DAYS = ["2024-01-15", "2024-01-16", "2024-01-17", "2024-01-18"]

BASE_PARAMS = {
    "or_minutes": 15,
    "sl_pct": 1.0,
    "take_profit_pct": 1.2,
    "trade_size": 100,
    "timeframe": "1",
    "include_costs": True,
    "enable_shorts": False,
    "cooldown_bars": 3,
    "breakout_buffer_pct": 0.3,
}


def _day_rows(day_idx, date_str):
    rng = np.random.default_rng(42 + day_idx)
    rows = []
    prev_close = 100.0
    for t in range(0, 376):  # 09:15 + t minutes, last = 15:30
        close, hi_off, lo_off = 100.0, 0.5, 0.5
        if t >= 15:
            close, hi_off, lo_off = 100.0, 0.25, 0.25
        if day_idx == 0:  # LONG TP
            if t == 15:
                close, hi_off, lo_off = 101.0, 0.25, 0.25
            elif t == 16:
                close, hi_off, lo_off = 101.5, 0.25, 0.25
            elif t == 17:
                close, hi_off, lo_off = 102.5, 0.25, 1.0
            elif t >= 18:
                close, hi_off, lo_off = 100.0, 0.25, 0.25
        elif day_idx == 1:  # LONG SL
            if t == 15:
                close, hi_off, lo_off = 101.0, 0.25, 0.25
            elif t == 16:
                close, hi_off, lo_off = 100.5, 0.5, 0.5
            elif t == 17:
                close, hi_off, lo_off = 99.5, 0.5, 0.25
            elif t >= 18:
                close, hi_off, lo_off = 99.5, 0.25, 0.25
        elif day_idx == 2:  # LONG EOD
            if t == 15:
                close, hi_off, lo_off = 101.0, 0.25, 0.25
            elif t >= 16:
                close, hi_off, lo_off = 101.5, 0.25, 0.75
        elif day_idx == 3:  # SHORT TP (shorts-enabled variant only)
            if t == 15:
                close, hi_off, lo_off = 99.0, 0.25, 0.25
            elif t == 16:
                close, hi_off, lo_off = 98.5, 0.75, 0.5
            elif t == 17:
                close, hi_off, lo_off = 97.5, 1.0, 0.25
            elif t >= 18:
                close, hi_off, lo_off = 99.5, 0.25, 0.25
        o = prev_close
        h = max(o, close) + hi_off
        l = min(o, close) - lo_off
        if t < 15:
            h, l = 100.5, 99.5
        vol = int(rng.integers(500, 2000))
        ts = pd.Timestamp(date_str) + pd.Timedelta(minutes=9 * 60 + 15 + t)
        rows.append((ts, float(round(o, 2)), float(round(h, 2)), float(round(l, 2)), float(round(close, 2)), vol))
        prev_close = close
    return rows


def build_synthetic_df():
    all_rows = []
    for i, d in enumerate(DAYS):
        all_rows.extend(_day_rows(i, d))
    df = pd.DataFrame(all_rows, columns=["ts", "open", "high", "low", "close", "volume"])
    df = df.set_index("ts").sort_index()
    df.index = df.index.tz_localize("Asia/Kolkata")
    return df


# Two sessions with deliberately DIFFERENT opening ranges. The golden
# fixture above shares one OR across all four days, so a cross-day leak or
# stale-level bug (day 2 reusing day 1's OR) would still pass there.
TWO_DAY_OR = [
    # date, or_high, or_low, base price
    ("2024-02-01", 100.5, 99.5, 100.0),
    ("2024-02-05", 110.5, 109.5, 110.0),
]


def _or_day_rows(date_str, or_high, or_low, base):
    rows = []
    prev_close = base
    for t in range(0, 376):  # 09:15 + t minutes, last = 15:30
        close, hi_off, lo_off = base, 0.25, 0.25
        if t == 15:  # breakout above or_high * (1 + 0.3%)
            close = or_high + 0.5
        elif t == 16:
            close = or_high + 0.5
        elif t == 17:  # move past the 1.2% take-profit
            close = or_high + 2.0
        o = prev_close
        h = max(o, close) + hi_off
        l = min(o, close) - lo_off
        if t < 15:
            h, l = or_high, or_low
        ts = pd.Timestamp(date_str) + pd.Timedelta(minutes=9 * 60 + 15 + t)
        rows.append((ts, float(round(o, 2)), float(round(h, 2)), float(round(l, 2)), float(round(close, 2)), 1000))
        prev_close = close
    return rows


def build_two_day_or_df():
    all_rows = []
    for date_str, or_high, or_low, base in TWO_DAY_OR:
        all_rows.extend(_or_day_rows(date_str, or_high, or_low, base))
    df = pd.DataFrame(all_rows, columns=["ts", "open", "high", "low", "close", "volume"])
    df = df.set_index("ts").sort_index()
    df.index = df.index.tz_localize("Asia/Kolkata")
    return df


def build_carried_position_df():
    """Day-1 entry carried past the session boundary into day 2.

    Day 1 has no bar at/after the 14:45 EOD check, so the LONG opened at its
    breakout is still open when day 2 recalculates a deliberately different
    opening range (110.5/109.5 vs day 1's 100.5/99.5). Day 2 then hits TP.
    """
    rows = []
    day1, day2 = "2024-03-04", "2024-03-05"

    for minutes in (0, 5, 10):  # day-1 opening range: 100.5 / 99.5
        ts = pd.Timestamp(day1) + pd.Timedelta(hours=9, minutes=15 + minutes)
        rows.append((ts, 100.0, 100.5, 99.5, 100.0, 1000))
    ts = pd.Timestamp(day1) + pd.Timedelta(hours=9, minutes=30)
    rows.append((ts, 100.0, 101.2, 100.8, 101.0, 1000))  # breakout entry; day 1 ends

    for minutes in (0, 5, 10):  # day-2 opening range: 110.5 / 109.5
        ts = pd.Timestamp(day2) + pd.Timedelta(hours=9, minutes=15 + minutes)
        rows.append((ts, 110.0, 110.5, 109.5, 110.0, 1000))
    ts = pd.Timestamp(day2) + pd.Timedelta(hours=9, minutes=30)
    rows.append((ts, 110.0, 110.6, 109.8, 110.2, 1000))  # OR recalculated, then TP exit

    df = pd.DataFrame(rows, columns=["ts", "open", "high", "low", "close", "volume"])
    df = df.set_index("ts").sort_index()
    df.index = df.index.tz_localize("Asia/Kolkata")
    return df


EXPECTED_LONG = [
    {"entry_price": 101.0, "exit_price": 102.5, "entry_time": "2024-01-15T09:30", "exit_time": "2024-01-15T09:32", "quantity": 100, "gross_pnl": 150.0, "gross_pnl_pct": 1.4851485148514851, "trading_costs": 10.81, "net_pnl": 139.19, "net_pnl_pct": 1.378118811881188, "exit_reason": "TP", "hold_duration_minutes": 2, "date": "2024-01-15", "or_high": 100.5, "or_low": 99.5, "side": "LONG", "peak_price": 102.75, "low_price": 100.5, "sl_price": 99.99, "tp_price": 102.21},
    {"entry_price": 101.0, "exit_price": 99.5, "entry_time": "2024-01-16T09:30", "exit_time": "2024-01-16T09:32", "quantity": 100, "gross_pnl": -150.0, "gross_pnl_pct": -1.4851485148514851, "trading_costs": 10.61, "net_pnl": -160.61, "net_pnl_pct": -1.5901980198019805, "exit_reason": "SL", "hold_duration_minutes": 2, "date": "2024-01-16", "or_high": 100.5, "or_low": 99.5, "side": "LONG", "peak_price": 101.5, "low_price": 99.25, "sl_price": 99.99, "tp_price": 102.21},
    {"entry_price": 101.0, "exit_price": 101.5, "entry_time": "2024-01-17T09:30", "exit_time": "2024-01-17T14:45", "quantity": 100, "gross_pnl": 50.0, "gross_pnl_pct": 0.49504950495049505, "trading_costs": 10.74, "net_pnl": 39.26, "net_pnl_pct": 0.38871287128712867, "exit_reason": "EOD", "hold_duration_minutes": 315, "date": "2024-01-17", "or_high": 100.5, "or_low": 99.5, "side": "LONG", "peak_price": 101.75, "low_price": 100.25, "sl_price": 99.99, "tp_price": 102.21},
]

EXPECTED_SHORT_TRADE = {"entry_price": 99.0, "exit_price": 97.5, "entry_time": "2024-01-18T09:30", "exit_time": "2024-01-18T09:32", "quantity": 100, "gross_pnl": 150.0, "gross_pnl_pct": 1.5151515151515151, "trading_costs": 10.44, "net_pnl": 139.56, "net_pnl_pct": 1.4096969696969697, "exit_reason": "TP", "hold_duration_minutes": 2, "date": "2024-01-18", "or_high": 100.5, "or_low": 99.5, "side": "SHORT", "peak_price": 99.75, "low_price": 97.25, "sl_price": 99.99, "tp_price": 97.81}

EXPECTED_RESULT_LONG = {"symbol": "TESTORB", "trades": 3, "wins": 2, "losses": 1, "win_rate": 66.7, "gross_pnl": 50.0, "total_costs": 32.16, "net_pnl": 17.84, "pf": 1.11, "profit_factor": 1.11, "tp_exits": 1, "sl_exits": 1, "eod_exits": 1}
EXPECTED_RESULT_SHORT = {"symbol": "TESTORB", "trades": 4, "wins": 3, "losses": 1, "win_rate": 75.0, "gross_pnl": 200.0, "total_costs": 42.6, "net_pnl": 157.4, "pf": 1.98, "profit_factor": 1.98, "tp_exits": 2, "sl_exits": 1, "eod_exits": 1}


class _FakeClient:
    def __init__(self, df):
        self._df = df

    def fetch_historical_data_v3(self, symbol=None, unit=None, interval=None, to_date=None, from_date=None, **kw):
        return self._df.copy()

    def fetch_intraday_data_v3(self, symbol=None, interval=None, **kw):
        return None


@pytest.fixture(scope="module")
def synthetic_df():
    return build_synthetic_df()


@pytest.fixture()
def fake_client(monkeypatch, synthetic_df):
    fake = _FakeClient(synthetic_df)
    monkeypatch.setattr("backtest.utils.get_upstox_client_from_db", lambda quiet=True: (fake, None))
    monkeypatch.setattr("backtest.utils.get_upstox_client_with_token", lambda token, quiet=True: (fake, None))
    return fake


def _run(params):
    return run_single_stock_backtest(("TESTORB", dict(params), 10, None))


def test_orb_candle_parity_long_only(monkeypatch, fake_client):
    monkeypatch.setenv("BACKTEST_ENGINE", "candle")
    candle = _run(BASE_PARAMS)
    assert candle["success"] is True
    assert candle["trades"] == 3
    assert candle["trade_list"] == EXPECTED_LONG
    assert candle["result"] == EXPECTED_RESULT_LONG


def test_orb_candle_parity_short_enabled(monkeypatch, fake_client):
    params = dict(BASE_PARAMS, enable_shorts=True)
    expected = EXPECTED_LONG + [EXPECTED_SHORT_TRADE]

    monkeypatch.setenv("BACKTEST_ENGINE", "candle")
    candle = _run(params)
    assert candle["success"] is True
    assert candle["trades"] == 4
    assert candle["trade_list"] == expected
    assert candle["result"] == EXPECTED_RESULT_SHORT


def test_orb_adapter_take_profit_pct_precedence_over_tp_pct(synthetic_df):
    # Direct port callers may pass both alias keys; canonical
    # take_profit_pct must win (mirroring resolve_take_profit_pct), not
    # legacy tp_pct — the day-0 LONG-TP frame plus its tp_price record
    # field make the winner observable.
    candles = CandleData.from_frame(synthetic_df)
    adapter = OrbCandleAdapter()
    resolved = {
        "or_minutes": 15,
        "sl_pct": 1.0,
        "trade_size": 100,
        "enable_shorts": False,
        "cooldown_bars": 3,
        "breakout_buffer_pct": 0.3,
    }

    canonical_only = adapter.run_on_candles(
        candles, {**resolved, "take_profit_pct": 1.2}, "TESTORB"
    )
    legacy_only = adapter.run_on_candles(candles, {**resolved, "tp_pct": 9.9}, "TESTORB")
    both_keys = adapter.run_on_candles(
        candles, {**resolved, "take_profit_pct": 1.2, "tp_pct": 9.9}, "TESTORB"
    )

    assert canonical_only == EXPECTED_LONG
    assert both_keys == canonical_only
    assert both_keys != legacy_only
    assert both_keys[0]["exit_reason"] == "TP"
    assert both_keys[0]["tp_price"] == 102.21
    assert legacy_only[0]["tp_price"] != 102.21

    # take_profit_pct=None falls back to tp_pct, per the wrapper helper.
    none_canonical = adapter.run_on_candles(
        candles, {**resolved, "take_profit_pct": None, "tp_pct": 1.2}, "TESTORB"
    )
    assert none_canonical == canonical_only


def test_orb_each_day_carries_its_own_opening_range():
    # Each session must use its own OR levels: a stale-level/cross-day leak
    # would make day 2 report day 1's OR and this test must catch it.
    candles = CandleData.from_frame(build_two_day_or_df())
    adapter = OrbCandleAdapter()
    resolved = {
        "or_minutes": 15,
        "sl_pct": 1.0,
        "take_profit_pct": 1.2,
        "trade_size": 100,
        "enable_shorts": False,
        "cooldown_bars": 3,
        "breakout_buffer_pct": 0.3,
    }

    trades = adapter.run_on_candles(candles, resolved, "TESTORB")

    assert len(trades) == 2
    day1, day2 = trades
    assert day1["date"] == "2024-02-01"
    assert day2["date"] == "2024-02-05"
    # Each trade reports the OR of its own entry day.
    assert (day1["or_high"], day1["or_low"]) == (100.5, 99.5)
    assert (day2["or_high"], day2["or_low"]) == (110.5, 109.5)
    # Explicitly pin that day 2 did not inherit day 1's levels.
    assert day2["or_high"] != day1["or_high"]
    assert day2["or_low"] != day1["or_low"]
    # And the day-2 entry only makes sense against day 2's own OR.
    assert day2["entry_price"] > day2["or_high"] > day1["or_high"]


def test_orb_carried_position_reports_entry_day_opening_range():
    # A position opened on day 1 and exited after day 2's OR recalculation must
    # record day 1's OR under its entry date, not the exit session's range.
    candles = CandleData.from_frame(build_carried_position_df())
    resolved = {
        "or_minutes": 15,
        "sl_pct": 1.0,
        "take_profit_pct": 1.2,
        "trade_size": 100,
        "enable_shorts": False,
        "cooldown_bars": 3,
        "breakout_buffer_pct": 0.3,
    }

    trades = OrbCandleAdapter().run_on_candles(candles, resolved, "TESTORB")

    assert len(trades) == 1
    trade = trades[0]
    assert trade["date"] == "2024-03-04"
    assert trade["exit_time"].startswith("2024-03-05")
    assert trade["exit_reason"] == "TP"
    # The exit session's OR (110.5/109.5) must not leak into the record.
    assert (trade["or_high"], trade["or_low"]) == (100.5, 99.5)
