"""Unit tests for trading/adx_trend_signals.py (ADX Trend Strength).

Synthetic OHLCV only: a steady uptrend must yield a LONG entry (SL below,
TP above), a steady downtrend a SHORT entry, and flat / too-few bars nothing.
Exits fire on SL, TP and max holding.
"""
from __future__ import annotations

import pytest

from trading.adx_trend_signals import ADXTrendSignalGenerator, compute_adx
from trading.orb_signals import SignalType

pytestmark = pytest.mark.unit

N = 40


def _uptrend(n: int = N) -> dict:
    return {
        "current_price": 99.5 + (n - 1),
        "daily_highs": [100.0 + i for i in range(n)],
        "daily_lows": [99.0 + i for i in range(n)],
        "daily_closes": [99.5 + i for i in range(n)],
    }


def _downtrend(n: int = N) -> dict:
    return {
        "current_price": 199.5 - (n - 1),
        "daily_highs": [200.0 - i for i in range(n)],
        "daily_lows": [199.0 - i for i in range(n)],
        "daily_closes": [199.5 - i for i in range(n)],
    }


def _flat(n: int = N) -> dict:
    return {
        "current_price": 100.0,
        "daily_highs": [100.0] * n,
        "daily_lows": [100.0] * n,
        "daily_closes": [100.0] * n,
    }


# --- entries ---


def test_uptrend_returns_long_with_sl_below_and_tp_above():
    gen = ADXTrendSignalGenerator({})
    data = _uptrend()

    sig = gen.check_entry("X", data)

    assert sig is not None
    assert sig.signal_type is SignalType.LONG_ENTRY
    assert sig.price == data["current_price"]
    assert sig.stop_loss < sig.price < sig.take_profit
    assert sig.stop_loss == pytest.approx(round(sig.price * 0.97, 2))
    assert sig.take_profit == pytest.approx(round(sig.price * 1.06, 2))
    assert sig.adx >= 25.0
    assert sig.score > 0
    # The computed ADX/DI values are exposed for runner_signals reuse.
    assert data["adx"] == sig.adx
    assert data["di_plus"] > data["di_minus"]


def test_downtrend_returns_short_with_sl_above_and_tp_below():
    gen = ADXTrendSignalGenerator({})
    data = _downtrend()

    sig = gen.check_entry("X", data)

    assert sig is not None
    assert sig.signal_type is SignalType.SHORT_ENTRY
    assert sig.take_profit < sig.price < sig.stop_loss
    assert sig.stop_loss == pytest.approx(round(sig.price * 1.03, 2))
    assert sig.take_profit == pytest.approx(round(sig.price * 0.94, 2))
    assert data["di_minus"] > data["di_plus"]


def test_downtrend_returns_none_when_shorts_disabled():
    gen = ADXTrendSignalGenerator({"enable_shorts": False})
    assert gen.check_entry("X", _downtrend()) is None


def test_flat_bars_return_none():
    assert ADXTrendSignalGenerator({}).check_entry("X", _flat()) is None


@pytest.mark.parametrize("n", [1, 5, 10, 15])
def test_insufficient_bars_return_none(n):
    # adx_di returns zeros below period + 2 bars, so ADX < threshold.
    assert ADXTrendSignalGenerator({}).check_entry("X", _uptrend(n)) is None


def test_missing_lows_or_price_returns_none():
    gen = ADXTrendSignalGenerator({})
    assert gen.check_entry("X", {**_uptrend(), "daily_lows": []}) is None
    assert gen.check_entry("X", {**_uptrend(), "daily_lows": None}) is None
    assert gen.check_entry("X", {**_uptrend(), "current_price": None}) is None
    assert gen.check_entry("X", {**_uptrend(), "daily_highs": []}) is None
    assert gen.check_entry("X", {**_uptrend(), "daily_closes": []}) is None


def test_threshold_config_blocks_weak_trend():
    gen = ADXTrendSignalGenerator({"adx_threshold": 101.0})
    assert gen.check_entry("X", _uptrend()) is None


def test_stock_ma50_filter_skips_counter_trend_entries():
    data = _uptrend()
    below = ADXTrendSignalGenerator({"stock_ma50_filter": True})
    assert below.check_entry("X", {**data, "ma50": data["current_price"] + 5}) is None
    assert below.check_entry("X", {**data, "ma50": data["current_price"] - 5}) is not None
    # No MA50 data: the filter is skipped, not guessed.
    assert below.check_entry("X", {**data, "ma50": None}) is not None

    down = _downtrend()
    above = ADXTrendSignalGenerator({"stock_ma50_filter": True})
    assert above.check_entry("X", {**down, "ma50": down["current_price"] - 5}) is None
    assert above.check_entry("X", {**down, "ma50": down["current_price"] + 5}) is not None


def test_compute_adx_wrapper_matches_canonical_indicator():
    data = _uptrend()
    out = compute_adx(data["daily_highs"], data["daily_lows"], data["daily_closes"])
    assert set(out) == {"adx", "di_plus", "di_minus"}
    assert out["adx"] == pytest.approx(100.0)
    assert out["di_plus"] > out["di_minus"] == 0.0


# --- exits ---


@pytest.mark.parametrize(
    "side,current,days,expected",
    [
        ("BUY", 107.0, 0, SignalType.LONG_EXIT),   # +7% >= TP 6%
        ("BUY", 96.0, 0, SignalType.LONG_EXIT),    # -4% <= -SL 3%
        ("BUY", 100.5, 20, SignalType.LONG_EXIT),  # max holding
        ("BUY", 101.0, 1, None),
        ("SELL", 93.0, 0, SignalType.SHORT_EXIT),  # short gains 7%
        ("SELL", 104.0, 0, SignalType.SHORT_EXIT), # short loses 4%
        ("SELL", 99.5, 20, SignalType.SHORT_EXIT), # max holding
        ("SELL", 99.0, 1, None),
    ],
)
def test_check_exit_fires_on_sl_tp_and_max_holding(side, current, days, expected):
    gen = ADXTrendSignalGenerator({})
    sl = 97.0 if side == "BUY" else 103.0
    tp = 106.0 if side == "BUY" else 94.0

    sig = gen.check_exit("X", side, 100.0, sl, tp, current, days_in_position=days)

    if expected is None:
        assert sig is None
    else:
        assert sig is not None
        assert sig.signal_type is expected
        assert sig.price == current


def test_check_exit_honours_per_call_max_holding_override():
    gen = ADXTrendSignalGenerator({})
    sig = gen.check_exit(
        "X", "BUY", 100.0, 97.0, 106.0, 101.0,
        days_in_position=3, max_holding_days=3,
    )
    assert sig is not None
    assert "MAX_HOLDING" in sig.notes


@pytest.mark.parametrize("entry,current", [(0.0, 101.0), (100.0, 0.0), (-1.0, 101.0)])
def test_check_exit_ignores_non_positive_prices(entry, current):
    assert ADXTrendSignalGenerator({}).check_exit(
        "X", "BUY", entry, 97.0, 106.0, current
    ) is None
