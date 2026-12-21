"""EMA Cross position state must not survive an IST session boundary.

Both implementations reset EMA history on every IST date. A session that ends
without an EOD bar used to leave the position open into the next date, where it
was managed against a freshly restarted EMA history.
"""

from datetime import date, datetime, timezone
from types import SimpleNamespace

import pandas as pd
import pytest

from backtest.adapters.ema_cross import EmaCrossCandleAdapter
from backtest.candle_engine import CandleData
from backtest.strategies.ema_cross import EMACrossNautilusStrategy

pytestmark = pytest.mark.unit


def _two_day_frame() -> pd.DataFrame:
    """Day 1 has eligible bars and a cross but no EOD bar; day 2 opens at 09:00."""
    day1 = [8.0, 8.0, 8.0, 8.0, 8.0, 9.0]
    stamps = [
        pd.Timestamp("2026-01-05 09:15", tz="Asia/Kolkata") + pd.Timedelta(minutes=5 * i)
        for i in range(len(day1))
    ]
    stamps.append(pd.Timestamp("2026-01-06 09:00", tz="Asia/Kolkata"))
    closes = day1 + [9.1]
    return pd.DataFrame(
        {
            "open": closes,
            "high": [c + 0.01 for c in closes],
            "low": [c - 0.01 for c in closes],
            "close": closes,
            "volume": [1.0] * len(closes),
        },
        index=pd.DatetimeIndex(stamps).tz_convert("UTC"),
    )


ADAPTER_PARAMS = {
    "ema_fast_period": 2,
    "ema_slow_period": 3,
    "stop_loss_pct": 10.0,
    "take_profit_pct": 10.0,
    "trade_size": 10,
    "enable_shorts": False,
    "cooldown_bars": 0,
}


def test_adapter_closes_carried_position_on_date_change():
    candles = CandleData.from_frame(_two_day_frame())

    trades = EmaCrossCandleAdapter().run_on_candles(candles, dict(ADAPTER_PARAMS), "SYNTH")

    assert len(trades) == 1
    assert trades[0]["exit_reason"] == "EOD"
    # Booked on the first bar of the new date (the legacy on_bar would exit there).
    assert trades[0]["exit_time"] == "2026-01-06T09:00"
    assert trades[0]["date"] == "2026-01-05"


def test_legacy_on_reset_clears_position_fields():
    if EMACrossNautilusStrategy is None:
        pytest.skip("nautilus/sim strategy class unavailable")
    s = object.__new__(EMACrossNautilusStrategy)
    s._current_date = "2026-01-05"
    s._position_side = "LONG"
    s._entry_price = 100.0
    s._current_entry_time = datetime(2026, 1, 5, 9, 20, tzinfo=timezone.utc)
    s._sl_price = 99.0
    s._tp_price = 101.0
    s._entry_ema_fast = 100.0
    s._entry_ema_slow = 99.5
    s._last_exit_bar = 7
    s._bar_number = 8
    s._close_prices = [100.0]
    s._prev_ema_fast = 100.0
    s._prev_ema_slow = 99.5

    s.on_reset()

    for name in (
        "_current_date", "_position_side", "_entry_price", "_current_entry_time",
        "_sl_price", "_tp_price", "_entry_ema_fast", "_entry_ema_slow",
        "_last_exit_bar", "_prev_ema_fast", "_prev_ema_slow",
    ):
        assert getattr(s, name) is None, name
    assert s._close_prices == []
    assert s._bar_number == 0


def test_legacy_date_change_forces_flat():
    if EMACrossNautilusStrategy is None:
        pytest.skip("nautilus/sim strategy class unavailable")
    s = object.__new__(EMACrossNautilusStrategy)
    s.trades = []
    s._instrument_id = "TEST.SIMULATED"
    s.close_all_positions = lambda *_a, **_k: None
    s.cache = SimpleNamespace(
        positions_open=lambda **_k: [SimpleNamespace(quantity=10)]
    )
    s._bar_number = 0
    s._current_date = date(2026, 1, 5)
    s._position_side = "LONG"
    s._entry_price = 100.0
    s._current_entry_time = datetime(2026, 1, 5, 9, 20, tzinfo=timezone.utc)
    s._sl_price = 99.5
    s._tp_price = 101.5
    s._entry_ema_fast = 100.0
    s._entry_ema_slow = 99.0
    s._last_exit_bar = 3
    s._sl_pct = 0.5
    s._tp_pct = 1.5
    s._ema_fast_period = 9
    s._ema_slow_period = 21
    s._close_prices = [99.0, 100.0]
    s._prev_ema_fast = 99.8
    s._prev_ema_slow = 99.4
    bar = SimpleNamespace(
        ts_event=pd.Timestamp("2026-01-06 09:15", tz="Asia/Kolkata").value,
        close=105.0,
    )

    s.on_bar(bar)

    assert len(s.trades) == 1
    assert s.trades[0]["exit_reason"] == "EOD"
    assert s.trades[0]["exit_time"] == "2026-01-06T09:15"
    assert s._position_side is None
    assert s._entry_price is None
    assert s._current_entry_time is None
    assert s._sl_price is None
    assert s._tp_price is None
    assert s._entry_ema_fast is None
    assert s._entry_ema_slow is None
    assert s._last_exit_bar is None
    assert s._close_prices == [105.0]


def test_legacy_exit_clears_entry_state():
    if EMACrossNautilusStrategy is None:
        pytest.skip("nautilus/sim strategy class unavailable")
    s = object.__new__(EMACrossNautilusStrategy)
    s.trades = []
    s._instrument_id = "TEST.SIMULATED"
    s.close_all_positions = lambda *_a, **_k: None
    s._entry_price = 100.0
    s._position_side = "LONG"
    s._current_entry_time = datetime(2026, 1, 5, 9, 20, tzinfo=timezone.utc)
    s._sl_price = 99.5
    s._tp_price = 101.5
    s._entry_ema_fast = 100.0
    s._entry_ema_slow = 99.0
    s._sl_pct = 0.5
    s._tp_pct = 1.5
    s._bar_number = 5
    bar = SimpleNamespace(close=101.5)
    position = SimpleNamespace(quantity=10)

    s._exit(bar, position, "TP", datetime(2026, 1, 5, 10, 20, tzinfo=timezone.utc), 101.0, 100.0)

    assert len(s.trades) == 1
    assert s.trades[0]["ema_fast"] == 100.0
    assert s.trades[0]["ema_slow"] == 99.0
    for name in (
        "_position_side", "_entry_price", "_current_entry_time", "_sl_price",
        "_tp_price", "_entry_ema_fast", "_entry_ema_slow",
    ):
        assert getattr(s, name) is None, name
