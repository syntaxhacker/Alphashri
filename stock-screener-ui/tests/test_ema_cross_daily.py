"""1D long-hold EMA 9/21 adapter mechanics and daily-frame routing.

Causal bar-close simulation on continuous (never per-session reset) daily EMAs:
long-only bullish cross, close-based 3%/6% SL/TP, trailing arm/giveback,
reverse-cross / max-hold exits in the verified sweep priority order, 6-bar
cooldown, and no EOD flatten or intraday session-clock gates.
"""

import pandas as pd
import pytest

from backtest.adapters import validate_trades
from backtest.candle_engine import CandleData
from trading.indicators import ema_sma_seed

pytestmark = pytest.mark.unit

FAST = 9
SLOW = 21
TARGET = {
    "ema_fast_period": FAST,
    "ema_slow_period": SLOW,
    "stop_loss_pct": 3.0,
    "take_profit_pct": 6.0,
    "trade_size": 100,
    "cooldown_bars": 6,
    "min_day_return_pct": 0.0,
    "exit_on_reverse_cross": True,
    "trail_arm_pct": 2.0,
    "trail_giveback_pct": 1.0,
    "max_hold_bars": 20,
    "enable_shorts": False,
}


def _daily_candles(closes, *, start="2026-01-01", ist_minute=15 * 60 + 25):
    """One daily bar per calendar day stamped at ``ist_minute`` IST."""
    idx = pd.date_range(start, periods=len(closes), freq="D", tz="Asia/Kolkata")
    idx = idx + pd.Timedelta(minutes=ist_minute)
    close = [float(c) for c in closes]
    frame = pd.DataFrame(
        {
            "open": close,
            "high": [c + 5.0 for c in close],
            "low": [c - 5.0 for c in close],
            "close": close,
            "volume": [1000.0] * len(close),
        },
        index=idx.tz_convert("UTC"),
    )
    return CandleData.from_frame(frame)


def _crosses(closes, fast_period=FAST, slow_period=SLOW):
    fast = ema_sma_seed(closes, fast_period, full=True)
    slow = ema_sma_seed(closes, slow_period, full=True)
    bullish, bearish = [], []
    for i in range(slow_period, len(closes)):
        pf, ps, cf, cs = fast[i - 1], slow[i - 1], fast[i], slow[i]
        if not (pf == pf and ps == ps and cf == cf and cs == cs):
            continue
        if pf <= ps and cf > cs:
            bullish.append(i)
        elif pf >= ps and cf < cs:
            bearish.append(i)
    return bullish, bearish


def _run(closes, **overrides):
    from backtest.adapters.ema_cross_daily import EmaCrossDailyCandleAdapter

    params = dict(TARGET, **overrides)
    return validate_trades(
        EmaCrossDailyCandleAdapter().run_on_candles(_daily_candles(closes), params, "SYNTH"),
        context="ema_cross_daily",
    )


def _ist_day(start, i):
    return (pd.Timestamp(start, tz="Asia/Kolkata") + pd.Timedelta(days=int(i))).strftime("%Y-%m-%d")


def _flat(n, price=100.0):
    return [price] * n


def _ramp(start, step, n):
    return [round(start + step * i, 4) for i in range(1, n + 1)]


def test_target_constants_match_verified_longhold_sweep():
    from backtest.adapters import CORE_STRATEGY_IDS, get_adapter
    from backtest.strategies.ema_cross import register_adapter  # noqa: F401 — registration side effect
    from backtest.adapters.ema_cross_daily import (
        DAILY_TRAIL_ARM_PCT,
        DAILY_TRAIL_GIVEBACK_PCT,
        DAILY_COOLDOWN_BARS,
        DAILY_MAX_HOLD_BARS,
        DAILY_SL_PCT,
        DAILY_TP_PCT,
        EmaCrossDailyCandleAdapter,
    )

    assert (DAILY_SL_PCT, DAILY_TP_PCT) == (3.0, 6.0)
    assert (DAILY_TRAIL_ARM_PCT, DAILY_TRAIL_GIVEBACK_PCT) == (2.0, 1.0)
    assert (DAILY_COOLDOWN_BARS, DAILY_MAX_HOLD_BARS) == (6, 20)
    assert "ema_cross_daily" in CORE_STRATEGY_IDS
    assert isinstance(get_adapter("ema_cross_daily"), EmaCrossDailyCandleAdapter)


def test_continuous_ema_across_sessions_does_not_reset():
    # 25 flat daily bars + 20 rising bars: slow EMA (21) only warms up because
    # daily bars from consecutive sessions feed one continuous series.
    closes = _flat(25) + _ramp(100.0, 0.6, 20)
    bullish, bearish = _crosses(closes)
    assert len(bullish) >= 1 and not bearish

    trades = _run(closes, stop_loss_pct=50.0, take_profit_pct=50.0, trail_arm_pct=0.0, max_hold_bars=-1)
    assert len(trades) == 1
    trade = trades[0]
    assert trade["side"] == "LONG"
    assert trade["entry_time"] == f"{_ist_day('2026-01-01', bullish[0])}T15:25"
    assert trade["entry_price"] == closes[bullish[0]]
    assert trade["exit_reason"] == "END_OF_DATA"
    assert trade["exit_time"] == f"{_ist_day('2026-01-01', len(closes) - 1)}T15:25"
    fast = ema_sma_seed(closes, FAST, full=True)[bullish[0]]
    slow = ema_sma_seed(closes, SLOW, full=True)[bullish[0]]
    assert (trade["ema_fast"], trade["ema_slow"]) == (round(fast, 2), round(slow, 2))


def test_long_only_bullish_cross_and_ignore_shorts_opt_in():
    closes = _flat(30) + _ramp(100.0, 0.8, 20)
    bullish, bearish = _crosses(closes)
    assert bullish == [30] and not bearish
    trades = _run(closes, enable_shorts=True, stop_loss_pct=50.0, take_profit_pct=50.0, trail_arm_pct=0.0)
    assert [(t["side"], t["entry_price"]) for t in trades] == [("LONG", closes[30])]

    down = _flat(30) + _ramp(100.0, -0.8, 20)
    assert _crosses(down) == ([], [30])
    assert _run(down, enable_shorts=True, stop_loss_pct=50.0, take_profit_pct=50.0) == []
    assert _run(down, enable_shorts=False, stop_loss_pct=50.0, take_profit_pct=50.0) == []


def test_close_based_sl_tp_ignore_wicks():
    # _daily_candles puts +/-5 wicks on every bar: a close rally of +6% hits TP
    # only at the close, never on an intrabar wick.
    up = _flat(30) + _ramp(100.0, 0.8, 20)
    bullish, _ = _crosses(up)
    trades = _run(up, trail_arm_pct=0.0, exit_on_reverse_cross=False)
    assert len(trades) == 1
    assert trades[0]["exit_reason"] == "TP"
    assert trades[0]["exit_price"] >= trades[0]["entry_price"] * 1.06
    assert trades[0]["exit_time"] > trades[0]["entry_time"]

    # Close drops >= 3% on the bar after the cross -> SL at close.
    down = _flat(30) + [101.0] * 10 + [97.0] * 15
    bullish, _ = _crosses(down)
    assert bullish
    trades = _run(down, trail_arm_pct=0.0, exit_on_reverse_cross=False)
    assert trades
    assert trades[0]["exit_reason"] == "SL"
    assert trades[0]["exit_price"] < trades[0]["entry_price"]


def test_trailing_stop_arms_at_2pct_and_exits_on_1pct_giveback():
    # Entry on bullish cross, peak > +2%, then a 1% giveback from peak while
    # still above SL/TP and before any bearish cross.
    closes = _flat(30) + _ramp(100.0, 0.8, 4) + [110.0, 108.5] + _flat(20, 108.5)
    bullish, bearish = _crosses(closes)
    assert bullish and not bearish
    trades = _run(closes, stop_loss_pct=50.0, take_profit_pct=50.0, exit_on_reverse_cross=False)
    assert len(trades) == 1
    trade = trades[0]
    assert trade["exit_reason"] == "TRAIL"
    assert trade["entry_price"] == closes[bullish[0]]
    assert trade["exit_price"] == 108.5
    assert trade["exit_time"] == f"{_ist_day('2026-01-01', bullish[0] + 5)}T15:25"


def test_reverse_cross_exit_precedes_trailing_stop():
    closes = _flat(30) + _ramp(100.0, 0.8, 6) + _ramp(105.0, -0.9, 25)
    bullish, bearish = _crosses(closes)
    assert bullish and bearish
    # giveback=0 arms the trail without letting TRAIL pre-empt the reverse cross.
    trades = _run(closes, stop_loss_pct=50.0, take_profit_pct=50.0, trail_arm_pct=2.0, trail_giveback_pct=0.0)
    assert trades
    assert trades[0]["exit_reason"] == "REVERSE_CROSS"
    assert trades[0]["exit_time"] == f"{_ist_day('2026-01-01', bearish[0])}T15:25"
    assert trades[0]["exit_price"] == closes[bearish[0]]
    trailed = _run(closes, stop_loss_pct=50.0, take_profit_pct=50.0, trail_arm_pct=2.0, trail_giveback_pct=1.0)
    assert trailed[0]["exit_reason"] == "TRAIL"


def test_max_hold_bars_default_20_and_override():
    closes = _flat(30) + _ramp(100.0, 0.05, 40)
    bullish, bearish = _crosses(closes)
    assert bullish and not bearish
    trades = _run(closes, stop_loss_pct=50.0, take_profit_pct=50.0, trail_arm_pct=0.0,
                  exit_on_reverse_cross=False)
    assert trades
    assert trades[0]["exit_reason"] == "MAX_HOLD"
    assert trades[0]["exit_time"] == f"{_ist_day('2026-01-01', bullish[0] + 20)}T15:25"

    short_hold = _run(closes, stop_loss_pct=50.0, take_profit_pct=50.0, trail_arm_pct=0.0,
                      exit_on_reverse_cross=False, max_hold_bars=5)
    assert short_hold[0]["exit_reason"] == "MAX_HOLD"
    assert short_hold[0]["exit_time"] == f"{_ist_day('2026-01-01', bullish[0] + 5)}T15:25"


def test_cooldown_blocks_reentry_for_6_daily_bars():
    # First entry at bar 30 exits TRAIL on bar 34; second bullish cross is bar
    # 39 (5 bars after exit), so cooldown=6 blocks it and cooldown=5 allows it.
    closes = (
        _flat(30)
        + [100.0 + 1.2 * i for i in range(1, 5)]
        + [104.8 - 3.0 * i for i in range(1, 4)]
        + [95.8 + 2.5 * i for i in range(1, 20)]
    )
    bullish, _ = _crosses(closes)
    assert bullish[:2] == [30, 39]

    cooled = _run(closes, cooldown_bars=6)
    assert len(cooled) == 1
    assert cooled[0]["exit_reason"] == "TRAIL"
    assert cooled[0]["exit_time"] == f"{_ist_day('2026-01-01', 34)}T15:25"

    uncooled = _run(closes, cooldown_bars=5)
    assert len(uncooled) == 2
    assert uncooled[1]["entry_time"] == f"{_ist_day('2026-01-01', 39)}T15:25"


def test_no_eod_flatten_and_no_intraday_minute_gates():
    # Bars at 09:05 IST (before C04's 09:15 open) and 15:30 IST (after C04's
    # 15:25 EOD): neither gates entries nor force-flattens open positions.
    closes = _flat(30) + _ramp(100.0, 0.05, 40)
    candles = _daily_candles(closes, ist_minute=9 * 60 + 5)
    from backtest.adapters.ema_cross_daily import EmaCrossDailyCandleAdapter

    trades = validate_trades(
        EmaCrossDailyCandleAdapter().run_on_candles(
            candles, dict(TARGET, stop_loss_pct=50.0, take_profit_pct=50.0,
                          trail_arm_pct=0.0, exit_on_reverse_cross=False),
            "SYNTH",
        ),
        context="ema_cross_daily",
    )
    assert trades and all(t["exit_reason"] == "MAX_HOLD" for t in trades)
    assert all(t["entry_time"].endswith("T09:05") and t["exit_time"].endswith("T09:05") for t in trades)

    late = validate_trades(
        EmaCrossDailyCandleAdapter().run_on_candles(_daily_candles(closes, ist_minute=15 * 60 + 30),
                                                   TARGET, "SYNTH"),
        context="ema_cross_daily",
    )
    assert late and all(t["exit_reason"] != "EOD" for t in late)
    assert all(t["entry_time"].endswith("T15:30") for t in late)


def test_daily_frame_route_in_run_single_stock_backtest(monkeypatch):
    import backtest.strategies.ema_cross as ema_mod
    from backtest.adapters.ema_cross_daily import EmaCrossDailyCandleAdapter

    closes = _flat(30) + _ramp(100.0, 0.8, 20)
    idx = pd.date_range("2026-01-01", periods=len(closes), freq="D", tz="Asia/Kolkata") + pd.Timedelta(hours=9, minutes=5)
    frame = pd.DataFrame(
        {"open": closes, "high": closes, "low": closes, "close": closes, "volume": [1000.0] * len(closes)},
        index=idx.tz_convert("UTC"),
    )

    class _FakeClient:
        def fetch_historical_data_v3(self, **kwargs):
            assert kwargs["interval"] == 1440
            return frame.copy()

        def fetch_intraday_data_v3(self, **kwargs):
            return None

    monkeypatch.setattr("backtest.utils.get_upstox_client_from_db", lambda quiet=True: (_FakeClient(), None))
    called = []
    original = EmaCrossDailyCandleAdapter.run_on_candles

    def spy(self, candles, params, symbol):
        called.append((len(candles), dict(params)))
        return original(self, candles, params, symbol)

    monkeypatch.setattr(EmaCrossDailyCandleAdapter, "run_on_candles", spy)

    for tf in (1440, "1D", "1day", "daily"):
        result = ema_mod.run_single_stock_backtest(("SYNTH", {"timeframe": tf}, 90, None))
        assert result["success"] is True, result.get("error")
        assert result["trades"] >= 1
        assert result["trade_list"][0]["side"] == "LONG"
        assert result["trade_list"][0]["exit_reason"] == "TP"
    assert len(called) == 4
    assert all(n == len(closes) for n, _ in called)
    assert all(p["stop_loss_pct"] == 3.0 and p["take_profit_pct"] == 6.0 and p["max_hold_bars"] == 20
               for _, p in called)


def test_validate_params_accepts_daily_longhold_and_keeps_intraday_bounds():
    from backtest.strategies.ema_cross import EMACrossStrategy

    strategy = EMACrossStrategy()
    daily = dict(TARGET, timeframe=1440, risk_reward="1:2", capital=100000, locked=True)
    assert strategy.validate_params(daily) == []
    assert strategy.validate_params(dict(daily, timeframe="1D")) == []
    assert strategy.validate_params({"timeframe": "5minute"}) == [
        "Timeframe must be between 1 and 60 minutes"
    ]


def test_first_class_ema_cross_daily_strategy_registration_and_defaults():
    from backtest.adapters import INTRADAY_ONLY_IDS, get_adapter
    from backtest.strategies import get_strategy, list_strategies
    from backtest.strategies.ema_cross_daily import DEFAULTS, EmaCrossDailyStrategy

    assert get_strategy("ema_cross_daily")._resolve() is EmaCrossDailyStrategy
    assert "ema_cross_daily" in [s["id"] for s in list_strategies()]
    assert get_adapter("ema_cross_daily") is not None
    assert "ema_cross_daily" not in INTRADAY_ONLY_IDS
    assert INTRADAY_ONLY_IDS == {"orb", "sr_breakout", "ema_cross", "smc"}

    assert DEFAULTS["stop_loss_pct"] == 3.0 and DEFAULTS["take_profit_pct"] == 6.0
    assert DEFAULTS["risk_reward"] == "1:2" and DEFAULTS["timeframe"] == 1440
    assert DEFAULTS["trail_arm_pct"] == 2.0 and DEFAULTS["trail_giveback_pct"] == 1.0
    assert DEFAULTS["exit_on_reverse_cross"] is True and DEFAULTS["enable_shorts"] is False
    assert DEFAULTS["cooldown_bars"] == 6 and DEFAULTS["max_hold_bars"] == 20

    locked = dict(DEFAULTS, capital=100000, locked=True)
    assert EmaCrossDailyStrategy().validate_params(locked) == []
    assert EmaCrossDailyStrategy().validate_params(dict(locked, enable_shorts=True)) == [
        "Short trades are not supported for EMA Cross Daily"
    ]
    assert EmaCrossDailyStrategy().validate_params(dict(locked, timeframe=5)) == [
        "Timeframe must be between 1440 and 10080 minutes"
    ]


def test_ema_cross_daily_strategy_wrapper_fetches_native_daily_bars(monkeypatch):
    from backtest.strategies.ema_cross_daily import (
        EmaCrossDailyStrategy,
        run_single_stock_daily_backtest,
    )

    closes = _flat(30) + _ramp(100.0, 0.8, 20)
    frame = pd.DataFrame(
        {"open": closes, "high": closes, "low": closes, "close": closes, "volume": [1000.0] * len(closes)},
        index=(pd.date_range("2026-01-01", periods=len(closes), freq="D", tz="Asia/Kolkata") + pd.Timedelta(hours=9, minutes=5)).tz_convert("UTC"),
    )
    calls = []

    class _FakeClient:
        def fetch_historical_data_v3(self, **kwargs):
            calls.append(kwargs)
            assert kwargs["unit"] == "days" and kwargs["interval"] == 1
            return frame.copy()

    monkeypatch.setattr("backtest.utils.get_upstox_client_from_db", lambda quiet=True: (_FakeClient(), None))
    single = run_single_stock_daily_backtest(("SYNTH", {}, 90, None))
    assert single["success"] is True, single.get("error")
    assert single["trade_list"][0]["side"] == "LONG"
    assert single["trade_list"][0]["exit_reason"] == "TP"

    out = EmaCrossDailyStrategy().run(["SYNTH"], 90, {})
    assert out["strategy"] == "ema_cross_daily"
    assert out["totals"]["trades"] == 1
    assert out["skipped_stocks"] == []
    assert len(calls) == 2
