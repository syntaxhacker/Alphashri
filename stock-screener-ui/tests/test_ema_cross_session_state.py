"""EMA Cross position state must not survive an IST session boundary.

The candle adapter resets EMA history on every IST date. A session that ends
without an EOD bar used to leave the position open into the next date, where it
was managed against a freshly restarted EMA history.
"""

import pandas as pd
import pytest

from backtest.adapters.ema_cross import EmaCrossCandleAdapter
from backtest.candle_engine import CandleData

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
