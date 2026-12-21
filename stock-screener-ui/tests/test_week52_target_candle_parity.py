"""52W Target candle-adapter golden tests (post-flip converted draft).

A deterministic synthetic daily frame (rng seed 7, 400 bars, fixed 2023
business-day calendar) is fed through ``run_single_stock_week52_target``
with the Upstox client factories monkeypatched and
``BACKTEST_ENGINE=candle`` pinned explicitly (dynamic
``get_engine_name`` -- hermetic pre- and post-flip). The candle array
adapter must reproduce the embedded golden ``trade_list``/``result``
exactly. The former in-process sim leg was removed: after the
sim->candle default flip a candle-start process has no sim shim, so a
sim leg toggled in-process can no longer run. ``days=4000`` keeps
the requested-range cutoff before the fixed calendar so every trade is
included regardless of when the test runs. Offline and fast.
Goldens reused verbatim from the pre-conversion file (see capture
comment at EXPECTED_RESULT below).
"""

import contextlib
import io

import numpy as np
import pandas as pd
import pytest

from backtest.adapters.week52_target import _rolling_52w_highs
from backtest.strategies.week52_target import run_single_stock_week52_target
from trading.week52_utils import Week52HighTracker

pytestmark = pytest.mark.unit


def build_synthetic_df():
    """400 daily bars: planted 52w high, then TRAILING / SL / MAX_HOLDING
    motifs at rising levels, padded with a noisy rising filler to 400 bars."""
    rng = np.random.default_rng(7)
    bars = []  # (open, high, low, close, volume)
    prev_close = 100.0

    def add(close, high_pad=None):
        nonlocal prev_close
        close = float(close)
        open_ = prev_close
        hi = max(open_, close) * (1.002 + rng.random() * 0.0015)
        lo = min(open_, close) * (0.998 - rng.random() * 0.0015)
        if high_pad is not None:
            hi = close * high_pad
        bars.append((round(open_, 4), round(hi, 4), round(lo, 4), round(close, 4),
                     int(100000 + rng.integers(0, 50000))))
        prev_close = close

    def ramp_to(target, steps):
        start = prev_close
        for i in range(1, steps + 1):
            add(start + (target - start) * i / steps)

    # Bar 0: planted high 112 (the rolling 52w high for the first motif).
    bars.append((100.0, 112.0, 99.0, 100.0, 150000))
    prev_close = 100.0
    # Flat at 100 (well below 98% of 112 = 109.76; no entries).
    for _ in range(19):
        add(100.0)
    # Motif 1 (TRAILING_STOP): ramp through entry (>=109.76), cross 112, peak
    # ~116, then bars closing above 112 but at/below peak*0.98.
    ramp_to(111.5, 28)
    add(111.9)   # entry zone bar (close >= 0.98*112)
    add(112.6)   # close > entry_52w (112) -> trailing armed
    ramp_to(116.0, 4)
    add(114.5)   # still > 112 but above trailing level (peak*0.98)
    add(112.8)   # > entry_52w AND <= peak*0.98 -> TRAILING_STOP
    # Motif 2 (SL): ramp back near motif-1 peak highs (~116.5), entry within 2%
    # of rolling high, drop without ever closing above entry 52w.
    ramp_to(115.2, 18)
    add(115.6)   # entry (rolling high still motif-1 peak)
    add(111.5)   # <= entry*0.98 -> SL
    # Motif 3 (MAX_HOLDING): ramp back up, enter, then flat below entry-52w.
    ramp_to(115.2, 18)
    add(115.6)   # entry
    for _ in range(20):
        add(115.6)  # flat: bars_in_trade hits max (15) -> MAX_HOLDING
    add(112.0)
    # Motif 4 (TRAILING_STOP at a higher level): cross the ~116.5 high, peak
    # ~123, then a bar closing above entry-52w but <= peak*0.98.
    ramp_to(123.0, 26)
    add(119.0)   # > entry_52w (~116.5) AND <= peak*0.98 -> TRAILING_STOP
    # Motif 5 (SL at higher level): ramp toward the ~123.3 peak, enter within
    # 2% of it, drop below entry*0.98 without closing above entry_52w.
    ramp_to(122.0, 18)
    add(118.0)   # <= entry*0.98 -> SL
    # Filler: noisy rising market to 400 bars.
    while len(bars) < 400:
        drift = 1.0015 + 0.004 * np.sin(len(bars) / 9.0)
        add(prev_close * drift * float(1 + rng.normal(0, 0.003)))
    bars = bars[:400]
    idx = pd.bdate_range("2023-01-02", periods=len(bars), freq="B")
    df = pd.DataFrame(bars, columns=["open", "high", "low", "close", "volume"], index=idx)
    return df


PARAMS = {
    "entry_threshold_pct": 2.0,
    "stop_loss_pct": 2.0,
    "trailing_stop_pct": 2.0,
    "max_holding_days": 15,
    "cooldown_days": 7,
    "trade_size": 100,
    "include_costs": True,
}

# Golden captured from the legacy engine before the candle adapter existed.
EXPECTED_RESULT = {
    "symbol": "TEST_STOCK", "trades": 14, "wins": 7, "losses": 7,
    "win_rate": 50.0, "gross_pnl": 1912.62, "total_costs": 189.45,
    "net_pnl": 1723.17, "pf": 1.81, "trailing_exits": 1, "sl_exits": 6,
    "max_hold_exits": 7,
}
EXPECTED_TRADES = [
    {"entry_price": 109.86, "exit_price": 112.8, "entry_time": "2023-03-02T00:00", "exit_time": "2023-03-20T00:00", "quantity": 100, "gross_pnl": 294.29, "gross_pnl_pct": 2.68, "trading_costs": 11.84, "net_pnl": 282.45, "net_pnl_pct": 2.57, "exit_reason": "TRAILING_STOP", "hold_duration_minutes": 25920, "hold_bars_equivalent_minutes": 18720, "date": "2023-03-02", "side": "LONG", "sl_price": None, "tp_price": None, "52w_high": 112.0},
    {"entry_price": 114.13, "exit_price": 111.5, "entry_time": "2023-04-03T00:00", "exit_time": "2023-04-17T00:00", "quantity": 100, "gross_pnl": -263.33, "gross_pnl_pct": -2.31, "trading_costs": 11.93, "net_pnl": -275.26, "net_pnl_pct": -2.41, "exit_reason": "SL", "hold_duration_minutes": 20160, "hold_bars_equivalent_minutes": 15840, "date": "2023-04-03", "side": "LONG", "sl_price": None, "tp_price": None, "52w_high": 116.4},
    {"entry_price": 114.17, "exit_price": 115.6, "entry_time": "2023-05-04T00:00", "exit_time": "2023-05-24T00:00", "quantity": 100, "gross_pnl": 142.78, "gross_pnl_pct": 1.25, "trading_costs": 12.2, "net_pnl": 130.58, "net_pnl_pct": 1.14, "exit_reason": "MAX_HOLDING", "hold_duration_minutes": 28800, "hold_bars_equivalent_minutes": 21600, "date": "2023-05-04", "side": "LONG", "sl_price": None, "tp_price": None, "52w_high": 116.4},
    {"entry_price": 115.6, "exit_price": 112.0, "entry_time": "2023-06-02T00:00", "exit_time": "2023-06-12T00:00", "quantity": 100, "gross_pnl": -360.0, "gross_pnl_pct": -3.11, "trading_costs": 12.03, "net_pnl": -372.03, "net_pnl_pct": -3.22, "exit_reason": "SL", "hold_duration_minutes": 14400, "hold_bars_equivalent_minutes": 10080, "date": "2023-06-02", "side": "LONG", "sl_price": None, "tp_price": None, "52w_high": 116.4},
    {"entry_price": 114.96, "exit_price": 120.88, "entry_time": "2023-06-21T00:00", "exit_time": "2023-07-11T00:00", "quantity": 100, "gross_pnl": 592.31, "gross_pnl_pct": 5.15, "trading_costs": 12.57, "net_pnl": 579.74, "net_pnl_pct": 5.04, "exit_reason": "MAX_HOLDING", "hold_duration_minutes": 28800, "hold_bars_equivalent_minutes": 21600, "date": "2023-06-21", "side": "LONG", "sl_price": None, "tp_price": None, "52w_high": 116.4},
    {"entry_price": 121.0, "exit_price": 118.0, "entry_time": "2023-08-04T00:00", "exit_time": "2023-08-15T00:00", "quantity": 100, "gross_pnl": -300.0, "gross_pnl_pct": -2.48, "trading_costs": 12.64, "net_pnl": -312.64, "net_pnl_pct": -2.58, "exit_reason": "SL", "hold_duration_minutes": 15840, "hold_bars_equivalent_minutes": 11520, "date": "2023-08-04", "side": "LONG", "sl_price": None, "tp_price": None, "52w_high": 123.34},
    {"entry_price": 121.26, "exit_price": 125.69, "entry_time": "2023-09-19T00:00", "exit_time": "2023-10-09T00:00", "quantity": 100, "gross_pnl": 442.7, "gross_pnl_pct": 3.65, "trading_costs": 13.14, "net_pnl": 429.56, "net_pnl_pct": 3.54, "exit_reason": "MAX_HOLDING", "hold_duration_minutes": 28800, "hold_bars_equivalent_minutes": 21600, "date": "2023-09-19", "side": "LONG", "sl_price": None, "tp_price": None, "52w_high": 123.34},
    {"entry_price": 123.76, "exit_price": 121.13, "entry_time": "2023-10-18T00:00", "exit_time": "2023-10-30T00:00", "quantity": 100, "gross_pnl": -263.29, "gross_pnl_pct": -2.13, "trading_costs": 12.96, "net_pnl": -276.25, "net_pnl_pct": -2.23, "exit_reason": "SL", "hold_duration_minutes": 17280, "hold_bars_equivalent_minutes": 12960, "date": "2023-10-18", "side": "LONG", "sl_price": None, "tp_price": None, "52w_high": 126.09},
    {"entry_price": 124.3, "exit_price": 132.73, "entry_time": "2023-11-21T00:00", "exit_time": "2023-12-11T00:00", "quantity": 100, "gross_pnl": 842.77, "gross_pnl_pct": 6.78, "trading_costs": 13.72, "net_pnl": 829.05, "net_pnl_pct": 6.67, "exit_reason": "MAX_HOLDING", "hold_duration_minutes": 28800, "hold_bars_equivalent_minutes": 21600, "date": "2023-11-21", "side": "LONG", "sl_price": None, "tp_price": None, "52w_high": 126.09},
    {"entry_price": 136.14, "exit_price": 135.25, "entry_time": "2023-12-20T00:00", "exit_time": "2024-01-09T00:00", "quantity": 100, "gross_pnl": -88.83, "gross_pnl_pct": -0.65, "trading_costs": 14.38, "net_pnl": -103.21, "net_pnl_pct": -0.76, "exit_reason": "MAX_HOLDING", "hold_duration_minutes": 28800, "hold_bars_equivalent_minutes": 21600, "date": "2023-12-20", "side": "LONG", "sl_price": None, "tp_price": None, "52w_high": 136.34},
    {"entry_price": 135.63, "exit_price": 145.37, "entry_time": "2024-02-16T00:00", "exit_time": "2024-03-07T00:00", "quantity": 100, "gross_pnl": 974.53, "gross_pnl_pct": 7.19, "trading_costs": 15.01, "net_pnl": 959.52, "net_pnl_pct": 7.07, "exit_reason": "MAX_HOLDING", "hold_duration_minutes": 28800, "hold_bars_equivalent_minutes": 21600, "date": "2024-02-16", "side": "LONG", "sl_price": None, "tp_price": None, "52w_high": 138.27},
    {"entry_price": 146.48, "exit_price": 142.43, "entry_time": "2024-03-18T00:00", "exit_time": "2024-04-03T00:00", "quantity": 100, "gross_pnl": -405.66, "gross_pnl_pct": -2.77, "trading_costs": 15.27, "net_pnl": -420.93, "net_pnl_pct": -2.87, "exit_reason": "SL", "hold_duration_minutes": 23040, "hold_bars_equivalent_minutes": 18720, "date": "2024-03-18", "side": "LONG", "sl_price": None, "tp_price": None, "52w_high": 147.79},
    {"entry_price": 145.64, "exit_price": 152.24, "entry_time": "2024-05-08T00:00", "exit_time": "2024-05-28T00:00", "quantity": 100, "gross_pnl": 659.7, "gross_pnl_pct": 4.53, "trading_costs": 15.87, "net_pnl": 643.83, "net_pnl_pct": 4.42, "exit_reason": "MAX_HOLDING", "hold_duration_minutes": 28800, "hold_bars_equivalent_minutes": 21600, "date": "2024-05-08", "side": "LONG", "sl_price": None, "tp_price": None, "52w_high": 147.79},
    {"entry_price": 152.01, "exit_price": 148.45, "entry_time": "2024-06-06T00:00", "exit_time": "2024-06-20T00:00", "quantity": 100, "gross_pnl": -355.35, "gross_pnl_pct": -2.34, "trading_costs": 15.89, "net_pnl": -371.24, "net_pnl_pct": -2.44, "exit_reason": "SL", "hold_duration_minutes": 20160, "hold_bars_equivalent_minutes": 15840, "date": "2024-06-06", "side": "LONG", "sl_price": None, "tp_price": None, "52w_high": 153.43},
]


class _FakeAPI:
    def __init__(self, df):
        self._df = df

    def fetch_historical_data_v3(self, symbol=None, unit=None, interval=None,
                                 to_date=None, from_date=None, **kw):
        return self._df.copy()


def _run(monkeypatch):
    fake = _FakeAPI(build_synthetic_df())
    monkeypatch.setattr(
        "backtest.utils.get_upstox_client_from_db", lambda quiet=True: (fake, None)
    )
    monkeypatch.setattr(
        "backtest.utils.get_upstox_client_with_token",
        lambda token, quiet=True: (fake, None),
    )
    with contextlib.redirect_stdout(io.StringIO()):
        return run_single_stock_week52_target(
            ("TEST_STOCK", dict(PARAMS), 4000, "fake-token")
        )


def test_rolling_52w_high_matches_tracker():
    df = build_synthetic_df()
    highs = [float(h) for h in df["high"]]
    tracker = Week52HighTracker(period=252, min_periods=20)
    tracker_vals = [tracker.update(h) for h in highs]
    assert _rolling_52w_highs(highs) == tracker_vals


def test_candle_matches_golden(monkeypatch):
    monkeypatch.setenv("BACKTEST_ENGINE", "candle")
    candle = _run(monkeypatch)
    assert candle["success"] is True, candle.get("error")
    assert candle["trade_list"] == EXPECTED_TRADES
    assert candle["result"] == EXPECTED_RESULT
    # Dropped sub-assert (was candle["candles"] == legacy["candles"]):
    # candle echo data is built by shared post-processing outside the
    # adapter dispatch, not by adapter logic; no golden exists for it.
