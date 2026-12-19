"""Regression: EMA Cross must not report a silent empty success.

60m NSE candles give 7 bars per session (6 inside the 09:15-14:45 IST EMA
window). EMA history resets on every IST session, so a crossover can only be
evaluated once a session has at least ``ema_slow_period + 1`` eligible bars.
With the slow period's minimum of 10 on 60m candles that is impossible, yet
the run used to return ``success: True, trades: 0`` -> ``results: []``,
``skipped_stocks: []`` and no way for a client to tell the symbol ran.

The run must surface an explicit skip reason instead, while a frame that can
legitimately produce signals keeps the zero-trade success shape.
"""

import numpy as np
import pandas as pd
import pytest

from backtest.strategies.ema_cross import EMACrossStrategy, run_single_stock_backtest

pytestmark = pytest.mark.unit

PARAMS_60M = {"timeframe": 60, "ema_fast_period": 3, "ema_slow_period": 10}


def _frame(stamps_ist, closes) -> pd.DataFrame:
    index = pd.DatetimeIndex(stamps_ist).tz_convert("UTC")
    closes = np.asarray(closes, dtype=float)
    return pd.DataFrame(
        {
            "open": closes - 0.05,
            "high": closes + 0.10,
            "low": closes - 0.10,
            "close": closes,
            "volume": np.full(len(closes), 1000.0),
        },
        index=index,
    )


def _hourly_frame(days: int = 5) -> pd.DataFrame:
    """NSE 60m bars: 09:15..15:15 IST = 7 bars, only 6 eligible before 14:45."""
    stamps = []
    for day in pd.bdate_range("2026-12-01", periods=days):
        stamps.extend(
            pd.date_range(f"{day.date()} 09:15", periods=7, freq="60min", tz="Asia/Kolkata")
        )
    rng = np.random.default_rng(3)
    closes = 100 + np.cumsum(rng.normal(0, 0.5, len(stamps)))
    return _frame(stamps, closes)


def _five_min_uptrend_frame(days: int = 2, bars_per_day: int = 60) -> pd.DataFrame:
    """Enough session bars to signal, but a steady uptrend has no down-cross."""
    stamps = []
    for day in pd.bdate_range("2026-12-01", periods=days):
        stamps.extend(
            pd.date_range(f"{day.date()} 09:15", periods=bars_per_day, freq="5min", tz="Asia/Kolkata")
        )
    closes = 100 + np.arange(len(stamps)) * 0.01
    return _frame(stamps, closes)


class _FakeClient:
    def __init__(self, frame: pd.DataFrame):
        self._frame = frame
        self._empty = frame.iloc[0:0]

    def fetch_historical_data_v3(self, **kw):
        return self._frame.copy()

    def fetch_intraday_data_v3(self, **kw):
        return self._empty.copy()


@pytest.fixture()
def client_for(monkeypatch):
    def _install(frame):
        client = _FakeClient(frame)
        monkeypatch.setattr("backtest.utils.get_upstox_client_from_db", lambda **kw: (client, None))
        monkeypatch.setattr("backtest.utils.get_upstox_client_with_token", lambda **kw: (client, None))
        return client

    return _install


def test_hourly_frame_returns_explicit_skip_not_empty_success(client_for):
    client_for(_hourly_frame())

    out = run_single_stock_backtest(("RELIANCE", dict(PARAMS_60M), 30))

    assert out["success"] is False
    assert "trades" not in out
    assert "Insufficient bars" in out["error"]
    assert "slow EMA period is 10" in out["error"]
    assert "60m" in out["error"]


def test_run_lists_symbol_in_skipped_stocks(client_for):
    client_for(_hourly_frame())

    out = EMACrossStrategy().run(["RELIANCE"], 30, dict(PARAMS_60M))

    assert out["results"] == []
    assert out["totals"]["trades"] == 0
    assert out["totals"]["stocks_tested"] == 0
    assert len(out["skipped_stocks"]) == 1
    assert out["skipped_stocks"][0]["symbol"] == "RELIANCE"
    assert "Insufficient bars" in out["skipped_stocks"][0]["error"]


def test_sufficient_frame_keeps_zero_trade_success_shape(client_for):
    client_for(_five_min_uptrend_frame())
    params = {"timeframe": 5, "ema_fast_period": 3, "ema_slow_period": 10}

    out = run_single_stock_backtest(("RELIANCE", params, 5))

    assert out["success"] is True
    assert out["trades"] == 0
    assert out["result"] is None
    assert out["trade_list"] == []
