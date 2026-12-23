"""Daily-bar backtest sanity for the candle adapters.

Classification (single source: ``backtest.adapters.INTRADAY_ONLY_IDS``, also
used by the API's daily-timeframe guard):

* intraday-only by design -- ORB, SR breakout, EMA cross, SMC: their entry
  logic needs several bars inside the 09:15-15:30 IST session, so a daily
  frame (one bar per session) returns [] explicitly.
* daily-capable -- 52W chaser/target, pattern-trade, trendline-FVG and the
  week-42 family: one-bar-per-session frames are their normal input.

The fixture is a seeded business-day random walk in the real daily shape:
IST midnight, i.e. the 18:30 UTC stamp Upstox returns (docs/MARKET_FEED.md).
"""

import numpy as np
import pandas as pd
import pytest

from backtest.adapters import INTRADAY_ONLY_IDS
from backtest.adapters.ema_cross import EmaCrossCandleAdapter
from backtest.adapters.orb import OrbCandleAdapter
from backtest.adapters.smc import SmcCandleAdapter
from backtest.adapters.sr_breakout import SrBreakoutCandleAdapter
from backtest.adapters.week52_chaser import Week52ChaserCandleAdapter
from backtest.adapters.week52_target import Week52TargetCandleAdapter
from backtest.candle_engine import CandleData, is_daily_bar_frame

pytestmark = pytest.mark.unit

DAYS = 400


def _daily_frame(seed: int = 7, stamp: pd.Timedelta = pd.Timedelta(0)) -> pd.DataFrame:
    """Seeded daily OHLCV frame; ``stamp`` shifts the bar inside its IST day."""
    rng = np.random.default_rng(seed)
    index = (pd.bdate_range("2024-01-01", periods=DAYS) + stamp).tz_localize("Asia/Kolkata")
    returns = rng.normal(0.001, 0.012, DAYS)
    close = 100 * np.exp(np.cumsum(returns))
    open_ = np.empty(DAYS)
    open_[0] = 100.0
    open_[1:] = close[:-1]
    spread = np.abs(rng.normal(0.008, 0.003, DAYS))
    return pd.DataFrame(
        {
            "open": open_,
            "high": np.maximum(open_, close) * (1 + spread),
            "low": np.minimum(open_, close) * (1 - spread),
            "close": close,
            "volume": rng.integers(1_000, 100_000, DAYS).astype(float),
        },
        index=index,
    )


def test_daily_frame_detected_and_intraday_frame_not():
    daily = CandleData.from_frame(_daily_frame())
    assert is_daily_bar_frame(daily)
    assert not is_daily_bar_frame(CandleData.from_frame(_daily_frame().iloc[:0]))
    assert not is_daily_bar_frame(CandleData.from_frame(_daily_frame().iloc[:1]))

    intraday = _daily_frame()
    intraday = intraday.iloc[:1].reindex(
        pd.date_range("2024-01-01 09:15", periods=75, freq="5min", tz="Asia/Kolkata"),
        method="ffill",
    )
    assert not is_daily_bar_frame(CandleData.from_frame(intraday))


@pytest.mark.parametrize("adapter_cls", [Week52ChaserCandleAdapter, Week52TargetCandleAdapter])
def test_swing_strategy_trades_on_daily_bars(adapter_cls):
    trades = adapter_cls().run_on_candles(CandleData.from_frame(_daily_frame()), {}, "TEST")
    assert trades
    for trade in trades:
        assert trade["side"] in ("LONG", "SHORT")
        assert trade["exit_reason"]


@pytest.mark.parametrize(
    "adapter_cls",
    [OrbCandleAdapter, SrBreakoutCandleAdapter, EmaCrossCandleAdapter, SmcCandleAdapter],
)
@pytest.mark.parametrize(
    "stamp",
    [pd.Timedelta(0), pd.Timedelta(hours=9, minutes=15)],
    ids=["ist-midnight", "market-open"],
)
def test_intraday_only_strategies_noop_on_daily_bars(adapter_cls, stamp):
    candles = CandleData.from_frame(_daily_frame(stamp=stamp))
    assert is_daily_bar_frame(candles)
    # SR breakout trades a daily frame stamped at market open unless the
    # session-clock guard stops it - this pins the explicit no-op.
    assert adapter_cls().run_on_candles(candles, {}, "TEST") == []


def test_intraday_only_classification_is_the_api_guard_set():
    assert INTRADAY_ONLY_IDS == {"orb", "sr_breakout", "ema_cross", "smc"}
