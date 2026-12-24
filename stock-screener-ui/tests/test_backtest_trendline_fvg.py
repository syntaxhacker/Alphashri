"""Trendline + FVG break candle adapter tests.

The core detector (``backtest.trendline_fvg``) is built by another lane and
may not exist yet, so every behavioural test stubs ``detect_signals``: on the
real module attribute when it imports, otherwise on a module injected into
``sys.modules`` (the adapter's lazy import resolves it there). One smoke test
runs the real core when it is available and skips honestly when it is not.
"""

from __future__ import annotations

import inspect
import sys
import types
from datetime import date

import numpy as np
import pandas as pd
import pytest

pytestmark = pytest.mark.unit

from backtest.adapters import get_adapter, validate_trades
from backtest.adapters.trendline_fvg import (
    TrendlineFvgCandleAdapter,
    simulate_trendline_fvg_trades,
)
from backtest.candle_engine import CandleData


def _frame(rows):
    index = pd.date_range(
        "2026-01-05 09:15", periods=len(rows), freq="5min", tz="Asia/Kolkata"
    )
    data = np.asarray(rows, dtype=float)
    return pd.DataFrame(
        {
            "open": data[:, 0],
            "high": data[:, 1],
            "low": data[:, 2],
            "close": data[:, 3],
            "volume": 1000.0,
        },
        index=index,
    )


def _signal(**overrides):
    signal = {
        "direction": 1,
        "entry_idx": 1,
        "entry_price": 100.0,
        "stop": 97.0,
        "target": 105.0,
        "risk": 3.0,
        "reward": 5.0,
        "rr": 5.0 / 3.0,
        "trendline_kind": "rising_support",
        "trendline_p1_time": pd.Timestamp("2026-01-05 09:15", tz="Asia/Kolkata"),
        "trendline_p1_price": 90.0,
        "trendline_p2_time": pd.Timestamp("2026-01-05 09:20", tz="Asia/Kolkata"),
        "trendline_p2_price": 94.0,
        "fvg_bottom": 98.0,
        "fvg_top": 99.5,
    }
    signal.update(overrides)
    return signal


class _CoreStub:
    def __init__(self):
        self.signals = []
        self.calls = []

    def __call__(self, df, **kwargs):
        self.calls.append({"df": df, **kwargs})
        return list(self.signals)


@pytest.fixture
def core(monkeypatch):
    try:
        import backtest.trendline_fvg as core_module
    except ImportError:
        core_module = types.ModuleType("backtest.trendline_fvg")
        monkeypatch.setitem(sys.modules, "backtest.trendline_fvg", core_module)
    stub = _CoreStub()
    monkeypatch.setattr(core_module, "detect_signals", stub, raising=False)
    return stub


def _long_frame():
    return _frame(
        [
            (100.0, 101.0, 99.0, 100.0),  # 0
            (100.0, 101.0, 99.0, 100.0),  # 1 signal bar
            (101.0, 102.0, 100.5, 101.5),  # 2 entry at open 101
            (101.5, 106.0, 101.0, 105.5),  # 3 target 105 hit
            (105.5, 107.0, 105.0, 106.0),  # 4
        ]
    )


def _daily_frame(periods: int = 10, end: str = "2026-01-10") -> pd.DataFrame:
    """Flat daily OHLCV frame ending at ``end`` (IST), easy to bracket."""
    index = pd.date_range(end=end, periods=periods, freq="D", tz="Asia/Kolkata")
    return pd.DataFrame(
        {
            "open": 100.0,
            "high": 101.0,
            "low": 99.0,
            "close": 100.0,
            "volume": 1000.0,
        },
        index=index,
    )


def _run(frame, core, signals=None, params=None):
    core.signals = [_signal()] if signals is None else signals
    return TrendlineFvgCandleAdapter().run_on_candles(frame, params or {}, "TEST")


# -- execution ------------------------------------------------------------


def test_long_enters_next_open_and_takes_profit(core):
    trades = _run(_long_frame(), core)

    assert len(trades) == 1
    trade = trades[0]
    assert trade["side"] == "LONG"
    assert trade["entry_price"] == 101.0
    assert trade["entry_time"] == "2026-01-05T09:25"
    assert trade["exit_reason"] == "TP"
    assert trade["exit_price"] == 105.0
    assert trade["exit_time"] == "2026-01-05T09:30"
    assert trade["hold_duration_minutes"] == 5


def test_long_stop_loss_fills_at_exact_stop(core):
    frame = _frame(
        [
            (100.0, 101.0, 99.0, 100.0),
            (100.0, 101.0, 99.0, 100.0),
            (101.0, 102.0, 100.5, 101.5),
            (101.5, 102.0, 96.0, 97.0),
        ]
    )
    trades = _run(frame, core)

    assert trades[0]["exit_reason"] == "SL"
    assert trades[0]["exit_price"] == 97.0


def test_same_bar_stop_wins_when_both_levels_touch(core):
    frame = _frame(
        [
            (100.0, 101.0, 99.0, 100.0),
            (100.0, 101.0, 99.0, 100.0),
            (101.0, 106.0, 96.0, 100.0),  # entry bar touches target AND stop
            (100.0, 101.0, 99.0, 100.0),
        ]
    )
    trades = _run(frame, core)

    assert trades[0]["exit_reason"] == "SL"
    assert trades[0]["exit_price"] == 97.0


def test_max_holding_time_exit_fills_at_close(core):
    frame = _frame(
        [
            (100.0, 101.0, 99.0, 100.0),
            (100.0, 101.0, 99.0, 100.0),
            (101.0, 102.0, 100.5, 101.5),
            (101.5, 104.0, 101.0, 102.5),
        ]
    )
    trades = _run(frame, core, params={"max_hold_bars": 2})

    assert trades[0]["exit_reason"] == "MAX_HOLDING"
    assert trades[0]["exit_price"] == 102.5
    assert trades[0]["exit_time"] == "2026-01-05T09:30"


def test_eod_exit_on_final_bar_fills_at_close(core):
    frame = _frame(
        [
            (100.0, 101.0, 99.0, 100.0),
            (100.0, 101.0, 99.0, 100.0),
            (101.0, 102.0, 100.5, 101.5),
            (101.5, 104.0, 101.0, 102.5),
        ]
    )
    trades = _run(frame, core)

    assert trades[0]["exit_reason"] == "EOD"
    assert trades[0]["exit_price"] == 102.5


@pytest.mark.parametrize(
    "bar3,reason,exit_price",
    [
        ((100.5, 101.0, 94.0, 96.0), "TP", 95.0),
        ((100.5, 107.0, 100.0, 101.0), "SL", 106.0),
    ],
)
def test_short_mirror_exits(bar3, reason, exit_price, core):
    frame = _frame(
        [
            (100.0, 101.0, 99.0, 100.0),
            (100.0, 101.0, 99.0, 100.0),
            (101.0, 102.0, 100.0, 100.5),
            bar3,
        ]
    )
    trades = _run(
        frame, core, signals=[_signal(direction=-1, stop=106.0, target=95.0)]
    )

    assert trades[0]["side"] == "SHORT"
    assert trades[0]["entry_price"] == 101.0
    assert trades[0]["exit_reason"] == reason
    assert trades[0]["exit_price"] == exit_price


@pytest.mark.parametrize(
    "direction,stop,target,bar,reason,exit_price",
    [
        # gap through the stop fills at the open, not the stop level
        (1, 97.0, 105.0, (95.0, 96.0, 94.0, 95.0), "SL", 95.0),
        (-1, 106.0, 95.0, (107.0, 108.0, 106.5, 107.0), "SL", 107.0),
        # gap through the target fills at the open, not the target level
        (1, 97.0, 105.0, (106.0, 107.0, 105.5, 106.5), "TP", 106.0),
        (-1, 106.0, 95.0, (94.0, 94.5, 93.0, 93.5), "TP", 94.0),
        # normal intrabar touches fill at the exact level
        (1, 97.0, 105.0, (101.5, 106.0, 101.0, 105.5), "TP", 105.0),
        (1, 97.0, 105.0, (101.5, 102.0, 96.0, 97.0), "SL", 97.0),
        (-1, 106.0, 95.0, (100.5, 107.0, 100.0, 101.0), "SL", 106.0),
        (-1, 106.0, 95.0, (100.5, 101.0, 94.0, 96.0), "TP", 95.0),
        # both levels touched on one bar -> stop first
        (1, 97.0, 105.0, (101.0, 106.0, 96.0, 100.0), "SL", 97.0),
        (-1, 106.0, 95.0, (101.0, 107.0, 94.0, 100.0), "SL", 106.0),
        # open gaps through the target -> target fills at the open first,
        # even though the bar later trades through the stop
        (1, 97.0, 105.0, (106.0, 107.0, 96.0, 100.0), "TP", 106.0),
        (-1, 106.0, 95.0, (94.0, 107.0, 93.0, 100.0), "TP", 94.0),
    ],
)
def test_exit_fills_are_gap_aware(
    direction, stop, target, bar, reason, exit_price, core
):
    frame = _frame(
        [
            (100.0, 101.0, 99.0, 100.0),
            (100.0, 101.0, 99.0, 100.0),
            (101.0, 102.0, 100.5, 101.5),  # entry at open 101
            bar,
        ]
    )
    trades = _run(
        frame, core, signals=[_signal(direction=direction, stop=stop, target=target)]
    )

    assert trades[0]["exit_reason"] == reason
    assert trades[0]["exit_price"] == exit_price


# -- entry guards ---------------------------------------------------------


@pytest.mark.parametrize(
    "overrides",
    [
        {"stop": 102.0},  # stop above entry for a long
        {"target": 100.0},  # target below entry for a long
        {"stop": 101.0, "target": 105.0},  # stop at the entry open -> zero risk
        {"direction": 0},
        {"direction": -1, "stop": 96.0, "target": 105.0},  # inverted short bracket
    ],
)
def test_invalid_bracket_is_skipped(overrides, core):
    trades = _run(_long_frame(), core, signals=[_signal(**overrides)])

    assert trades == []


@pytest.mark.parametrize("open_price", [np.nan, np.inf, 0.0, -5.0])
def test_invalid_entry_price_is_skipped(open_price, core):
    frame = _frame(
        [
            (100.0, 101.0, 99.0, 100.0),
            (100.0, 101.0, 99.0, 100.0),
            (open_price, 102.0, 100.5, 101.5),
            (101.5, 106.0, 101.0, 105.5),
        ]
    )
    trades = _run(frame, core)

    assert trades == []


def test_signal_on_last_bar_has_no_next_open(core):
    trades = _run(_long_frame(), core, signals=[_signal(entry_idx=4)])

    assert trades == []


def test_only_one_position_at_a_time_drops_overlapping_signal(core):
    frame = _frame(
        [
            (100.0, 101.0, 99.0, 100.0),
            (100.0, 101.0, 99.0, 100.0),
            (101.0, 102.0, 100.5, 101.5),
            (101.5, 102.0, 101.0, 101.5),
            (101.5, 102.0, 101.0, 101.5),
        ]
    )
    trades = _run(
        frame, core, signals=[_signal(entry_idx=1), _signal(entry_idx=2)]
    )

    assert len(trades) == 1
    assert trades[0]["signal_idx"] == 1
    assert trades[0]["exit_reason"] == "EOD"


# -- days window ----------------------------------------------------------


def test_entry_before_the_days_window_is_excluded(core):
    frame = _daily_frame(10, end="2026-01-10")  # 2026-01-01 .. 2026-01-10
    core.signals = [_signal(entry_idx=3)]  # entry bar 2026-01-05

    trades = simulate_trendline_fvg_trades(
        frame, {"days": 2}, "TEST", today=date(2026, 1, 10)
    )

    assert trades == []


def test_entry_on_the_window_boundary_is_included(core):
    frame = _daily_frame(10, end="2026-01-10")
    core.signals = [_signal(entry_idx=6)]  # entry bar 2026-01-08 == today - 2

    trades = simulate_trendline_fvg_trades(
        frame, {"days": 2}, "TEST", today=date(2026, 1, 10)
    )

    assert len(trades) == 1
    assert trades[0]["date"] == "2026-01-08"


def test_entry_after_today_is_excluded(core):
    frame = _daily_frame(11, end="2026-01-11")
    core.signals = [_signal(entry_idx=9)]  # entry bar 2026-01-11 > today

    trades = simulate_trendline_fvg_trades(
        frame, {"days": 5}, "TEST", today=date(2026, 1, 10)
    )

    assert trades == []


def test_detector_warmup_still_sees_bars_before_the_window(core):
    frame = _daily_frame(60, end="2026-01-31")
    core.signals = [_signal(entry_idx=5)]

    trades = simulate_trendline_fvg_trades(
        frame, {"days": 2}, "TEST", today=date(2026, 1, 31)
    )

    assert trades == []
    # Detection ran on the full fetched frame, never a window-truncated one.
    assert core.calls[0]["df"] is frame
    assert len(core.calls[0]["df"]) == len(frame)


def test_no_days_window_trades_the_whole_frame(core):
    frame = _daily_frame(10, end="2026-01-10")
    core.signals = [_signal(entry_idx=3)]

    trades = simulate_trendline_fvg_trades(
        frame, {}, "TEST", today=date(2026, 1, 10)
    )

    assert len(trades) == 1
    assert trades[0]["date"] == "2026-01-05"


def test_run_on_candles_applies_the_days_window(monkeypatch, core):
    import backtest.adapters.trendline_fvg as adapter_module

    monkeypatch.setattr(adapter_module, "_now_ist_date", lambda: date(2026, 1, 10))
    frame = _daily_frame(10, end="2026-01-10")
    core.signals = [_signal(entry_idx=3)]  # entry 2026-01-05, outside 2 days

    assert TrendlineFvgCandleAdapter().run_on_candles(
        frame, {"days": 2}, "TEST"
    ) == []


# -- params / inputs ------------------------------------------------------


@pytest.mark.parametrize(
    "value,expected",
    [
        (True, True),
        (False, False),
        ("on", True),
        ("off", False),
        ("true", True),
        ("false", False),
        (" OFF ", False),
        ("On", True),
    ],
)
def test_htf_filter_parses_and_forwards(value, expected, core):
    _run(_long_frame(), core, signals=[], params={"htf_filter": value})

    assert core.calls[0]["htf_filter"] is expected


@pytest.mark.parametrize(
    "params,fragment",
    [
        ({"entry_mode": "close"}, "entry_mode"),
        ({"entry_mode": "limit"}, "entry_mode"),
        ({"side": "up"}, "side"),
        ({"max_hold_bars": 0}, "max_hold_bars"),
        ({"trade_size": 0}, "trade_size"),
        ({"trade_size": -2}, "trade_size"),
        ({"htf_filter": "yes"}, "htf_filter"),
        ({"htf_filter": 1}, "htf_filter"),
        ({"days": 0}, "days"),
        ({"days": "x"}, "days"),
    ],
)
def test_params_validation_rejects(params, fragment, core):
    with pytest.raises(ValueError, match=fragment):
        TrendlineFvgCandleAdapter().run_on_candles(_long_frame(), params, "TEST")


def test_defaults_are_forwarded_to_core(core):
    _run(_long_frame(), core, signals=[])

    call = core.calls[0]
    assert call["sl_buffer_pct"] == 0.0  # stop sits exactly at the FVG edge
    assert call["min_touches"] == 3  # p1, intermediate pivot, p2
    assert call["max_hold_bars"] == 60
    assert call["side"] == "both"
    assert call["htf_filter"] is True


def test_core_params_are_forwarded_and_adapter_only_params_are_not(core):
    params = {
        "left": 3,
        "right": 1,
        "min_touches": 3,
        "fvg_lookback": 5,
        "sl_buffer_pct": 0.1,
        "max_hold_bars": 10,
        "side": "long",
        "break_tol_atr": 0.2,
        "max_trendline_age": 50,
        "trade_size": 2,
        "entry_mode": "next_open",
        "htf_filter": "off",
    }
    frame = _long_frame()
    _run(frame, core, signals=[], params=params)

    call = core.calls[0]
    assert call["df"] is frame
    assert {key: value for key, value in call.items() if key != "df"} == {
        "left": 3,
        "right": 1,
        "min_touches": 3,
        "fvg_lookback": 5,
        "sl_buffer_pct": 0.1,
        "max_hold_bars": 10,
        "side": "long",
        "break_tol_atr": 0.2,
        "max_trendline_age": 50,
        "htf_filter": False,
    }


@pytest.mark.parametrize("empty", [None, pd.DataFrame()])
def test_empty_input_returns_empty_list(empty):
    # Empty input must short-circuit before any signal detection.
    assert TrendlineFvgCandleAdapter().run_on_candles(empty, {}, "TEST") == []


def test_candle_data_input_matches_dataframe(core):
    frame = _long_frame()
    core.signals = [_signal()]

    from_frame = TrendlineFvgCandleAdapter().run_on_candles(frame, {}, "TEST")
    from_candles = TrendlineFvgCandleAdapter().run_on_candles(
        CandleData.from_frame(frame), {}, "TEST"
    )

    assert from_candles == from_frame


# -- record contract ------------------------------------------------------


def test_no_signals_returns_empty_list(core):
    trades = _run(_long_frame(), core, signals=[])

    assert trades == []
    assert validate_trades(trades) == []


def test_trade_record_fields_and_contract(core):
    trades = _run(_long_frame(), core)
    trade = trades[0]

    assert trade["sl_price"] == 97.0
    assert trade["tp_price"] == 105.0
    assert trade["trendline_kind"] == "rising_support"
    assert trade["trendline_p1_time"] == "2026-01-05T09:15:00+05:30"
    assert trade["trendline_p1_price"] == 90.0
    assert trade["trendline_p2_time"] == "2026-01-05T09:20:00+05:30"
    assert trade["trendline_p2_price"] == 94.0
    assert trade["fvg_bottom"] == 98.0
    assert trade["fvg_top"] == 99.5
    assert trade["fvg_size"] == pytest.approx(1.5)
    assert "fvg_size_atr" not in trade
    assert trade["signal_rr"] == pytest.approx(5.0 / 3.0)
    assert trade["signal_idx"] == 1
    assert trade["entry_mode"] == "next_open"
    assert "htf_trend" not in trade
    assert "htf_tf" not in trade
    assert validate_trades(trades) is trades


def test_nested_core_trendline_and_fvg_fields_are_mapped(core):
    signal = _signal(
        trendline={
            "kind": "resistance",
            "p1_idx": 0,
            "p1_price": 99.0,
            "p2_idx": 1,
            "p2_price": 98.0,
        },
        fvg={"bottom": 97.5, "top": 98.5},
    )
    for key in (
        "trendline_kind",
        "trendline_p1_time",
        "trendline_p1_price",
        "trendline_p2_time",
        "trendline_p2_price",
        "fvg_bottom",
        "fvg_top",
    ):
        signal.pop(key)
    trades = _run(_long_frame(), core, signals=[signal])
    trade = trades[0]

    assert trade["trendline_kind"] == "resistance"
    assert trade["trendline_p1_time"] == "2026-01-05T09:15:00+05:30"
    assert trade["trendline_p1_price"] == 99.0
    assert trade["trendline_p2_time"] == "2026-01-05T09:20:00+05:30"
    assert trade["trendline_p2_price"] == 98.0
    assert trade["fvg_bottom"] == 97.5
    assert trade["fvg_top"] == 98.5
    assert trade["fvg_size"] == pytest.approx(1.0)  # top - bottom, no ATR


def test_fvg_size_is_plain_arithmetic_and_size_atr_is_never_required(core):
    signal = _signal(
        # Tiny gap on purpose: the adapter must never threshold on gap size.
        fvg={"bottom": 98.0, "top": 98.01, "size": 0.01, "size_atr": 123.0},
    )
    for key in ("fvg_bottom", "fvg_top"):
        signal.pop(key)
    trades = _run(_long_frame(), core, signals=[signal])

    assert len(trades) == 1
    assert trades[0]["fvg_bottom"] == 98.0
    assert trades[0]["fvg_top"] == 98.01
    assert trades[0]["fvg_size"] == pytest.approx(0.01)
    assert "fvg_size_atr" not in trades[0]


def test_htf_signal_fields_are_recorded(core):
    trades = _run(
        _long_frame(), core, signals=[_signal(htf_trend="up", htf_tf="1D")]
    )

    assert trades[0]["htf_trend"] == "up"
    assert trades[0]["htf_tf"] == "1D"


def test_adapter_is_registered_on_import():
    assert isinstance(get_adapter("trendline_fvg"), TrendlineFvgCandleAdapter)


# -- real core smoke ------------------------------------------------------


def test_real_core_smoke_when_available():
    core = pytest.importorskip("backtest.trendline_fvg")
    if "htf_filter" not in inspect.signature(core.detect_signals).parameters:
        pytest.skip("backtest.trendline_fvg has not landed htf_filter yet")

    # Descending resistance with three touches (110 @ bar 2, 109 @ bar 5,
    # 108 @ bar 8), then a break with a bullish FVG at bar 12 and a gap-up
    # next open.
    rows = [
        (100, 101, 99, 100),
        (100, 102, 99.5, 101),
        (101, 110, 100.5, 109),
        (109, 105, 103, 104),
        (104, 104.5, 101, 102),
        (102, 109, 101.5, 105),  # intermediate touch: line price at bar 5 is 109
        (105, 107, 104, 106),
        (106, 107.5, 105, 107),
        (107, 108, 104, 105),
        (105, 106, 103, 104),
        (104, 105, 102, 103),
        (103, 106.5, 102.5, 106),
        (106.5, 108, 105.5, 107.5),  # break bar + bullish FVG
        (108, 109, 106.5, 108),  # next open gaps above the break close
        (108, 110, 107, 109),
        (109, 111, 108, 110),
        (110, 112, 109, 111),
    ]
    frame = pd.DataFrame(
        rows, columns=["open", "high", "low", "close"], dtype=float
    )
    frame["volume"] = 1000.0
    frame.index = pd.date_range(
        "2026-01-05 09:15", periods=len(frame), freq="5min", tz="Asia/Kolkata"
    )

    trades = TrendlineFvgCandleAdapter().run_on_candles(frame, {}, "TEST")

    assert len(trades) == 1
    trade = trades[0]
    assert trade["side"] == "LONG"
    assert trade["entry_price"] == 108.0  # next open, not the 107.5 break close
    assert trade["exit_reason"] == "TP"
    assert trade["signal_idx"] == 12
    assert trade["trendline_kind"] == "resistance"
    assert trade["fvg_bottom"] == 105.0
    assert trade["fvg_top"] == 105.5
    assert validate_trades(trades) is trades
