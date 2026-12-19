"""Regression: SMC must not report a silent empty success.

SMC resets its swing history on every IST session and only evaluates entries
once a session holds ``swing_lookback + 2`` bars (17:xx and 15:30+ bars are
skipped before counting). 15m NSE candles give at most 25 such bars per
session, so ``swing_lookback=30`` (needs 32) can never trade on any symbol.
That is legitimate strictness, not a swallowed exception - but the run used
to return ``success: True, trades: 0`` with ``skipped_stocks: []``, so a
client could not tell it apart from a working configuration with no signals.

The run must surface an explicit skip reason instead, while a lookback that
fits the session keeps the normal path.
"""

import numpy as np
import pandas as pd
import pytest

from backtest.adapters.smc import SmcCandleAdapter
from backtest.candle_engine import CandleData
from backtest.strategies.smc import SMCStrategy, _max_smc_bars_per_session, run_single_stock_backtest

pytestmark = pytest.mark.unit

BARS_PER_DAY_15M = 25  # 09:15..15:15 IST
PARAMS_IMPOSSIBLE = {"timeframe": 15, "swing_lookback": 30, "min_rr": 1}
PARAMS_FITS = {"timeframe": 15, "swing_lookback": 23, "min_rr": 1}


def _frame_15m(days: int = 10) -> pd.DataFrame:
    stamps = []
    for day in pd.bdate_range("2026-12-01", periods=days):
        stamps.extend(
            pd.date_range(
                f"{day.date()} 09:15", periods=BARS_PER_DAY_15M, freq="15min", tz="Asia/Kolkata"
            )
        )
    index = pd.DatetimeIndex(stamps).tz_convert("UTC")
    rng = np.random.default_rng(7)
    closes = 100 + np.cumsum(rng.normal(0, 0.4, len(stamps)))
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
        monkeypatch.setattr("api.upstox_token.get_upstox_token", lambda: None)
        return client

    return _install


def test_15m_session_ceiling_is_25_bars():
    df = _frame_15m()
    assert _max_smc_bars_per_session(df) == BARS_PER_DAY_15M
    # 15:30+ and 17:xx bars do not count toward a session's history.
    ist = df.index.tz_convert("Asia/Kolkata")
    with_after_hours = pd.concat(
        [
            df,
            pd.DataFrame(
                {"open": 1.0, "high": 1.0, "low": 1.0, "close": 1.0, "volume": 1.0},
                index=ist[-1:].tz_convert("UTC") + pd.Timedelta(minutes=15),
            ),
        ]
    )
    assert _max_smc_bars_per_session(with_after_hours) == BARS_PER_DAY_15M


def test_adapter_entry_check_is_unreachable_at_lookback_30_but_reachable_at_23():
    candles = CandleData.from_frame(_frame_15m())
    adapter = SmcCandleAdapter()

    assert adapter.run_on_candles(candles, dict(PARAMS_IMPOSSIBLE), "RELIANCE") == []
    # Boundary: 23 + 2 == 25 bars fits, 24 + 2 == 26 does not.
    assert len(adapter.run_on_candles(candles, dict(PARAMS_FITS), "RELIANCE")) > 0
    assert adapter.run_on_candles(candles, {**PARAMS_FITS, "swing_lookback": 24}, "RELIANCE") == []


def test_run_single_returns_explicit_reason_instead_of_silent_zero(client_for):
    client_for(_frame_15m())

    out = run_single_stock_backtest(("RELIANCE", dict(PARAMS_IMPOSSIBLE), 30))

    assert out["success"] is False
    assert "trades" not in out
    assert "Insufficient bars for SMC" in out["error"]
    assert "15m" in out["error"]
    assert "at most 25 bars" in out["error"]
    assert "swing_lookback=30 needs 32" in out["error"]


def test_run_lists_symbol_in_skipped_stocks(client_for):
    client_for(_frame_15m())

    out = SMCStrategy().run(["RELIANCE"], 30, dict(PARAMS_IMPOSSIBLE))

    assert out["results"] == []
    assert out["totals"]["trades"] == 0
    assert out["totals"]["stocks_tested"] == 0
    assert [s["symbol"] for s in out["skipped_stocks"]] == ["RELIANCE"]
    assert "Insufficient bars for SMC" in out["skipped_stocks"][0]["error"]


def test_lookback_that_fits_keeps_normal_success_shape(client_for):
    client_for(_frame_15m())

    out = run_single_stock_backtest(("RELIANCE", dict(PARAMS_FITS), 30))

    assert out["success"] is True
    assert out["trades"] > 0
    assert out["result"]["trades"] == out["trades"]
