"""Unit tests for trading/volume_surge_signals.py (Volume Surge Breakout).

Synthetic OHLCV only: a volume spike with a close in the upper half of the
day's range and price above MA50 must produce a LONG entry with SL below and
TP above entry; flat / thin data must produce nothing; exits fire on SL, TP
and max holding.
"""
from __future__ import annotations

import pytest

from trading.orb_signals import SignalType
from trading.volume_surge_signals import VolumeSurgeSignalGenerator

pytestmark = pytest.mark.unit


def _gen(**cfg) -> VolumeSurgeSignalGenerator:
    return VolumeSurgeSignalGenerator(cfg)


def _market(**overrides) -> dict:
    """One qualifying breakout bar: 3x volume, close near the high, above MA50."""
    data = {
        "current_price": 105.0,
        "volume": 3_000_000,
        "avg_volume_20d": 1_000_000,
        "daily_highs": [98.0, 100.0, 106.0],
        "daily_lows": [95.0, 96.0, 100.0],
        "daily_closes": [97.0, 99.0, 105.0],
        "ma50": 90.0,
        "adx": 30.0,
    }
    data.update(overrides)
    return data


# --- entries ---


def test_spike_and_breakout_returns_long_with_sl_below_and_tp_above():
    sig = _gen().check_entry("X", _market())

    assert sig is not None
    assert sig.signal_type is SignalType.LONG_ENTRY
    assert sig.price == 105.0
    assert sig.stop_loss == pytest.approx(105.0 * 0.95)
    assert sig.take_profit == pytest.approx(105.0 * 1.08)
    assert sig.stop_loss < sig.price < sig.take_profit
    assert sig.adx == 30.0
    assert sig.score > 0
    assert "Volume surge 3.0x avg" in sig.notes


@pytest.mark.parametrize(
    "overrides",
    [
        {"daily_highs": []},
        {"daily_closes": []},
        {"volume": 0},
        {"avg_volume_20d": 0},
        {"current_price": 0},
    ],
    ids=["no_highs", "no_closes", "no_volume", "no_avg_volume", "no_price"],
)
def test_insufficient_data_returns_none(overrides):
    assert _gen().check_entry("X", _market(**overrides)) is None


def test_flat_or_thin_bars_return_none():
    gen = _gen()
    # Volume not a spike.
    assert gen.check_entry("X", _market(volume=1_500_000)) is None
    # Red / flat close versus the previous close: no breakout.
    assert gen.check_entry("X", _market(current_price=99.0)) is None
    # Close in the lower half of the day's range: no upper-range close.
    assert gen.check_entry("X", _market(current_price=101.0)) is None
    # Zero-range bar falls back to the 50% wick value and is allowed through.
    assert gen.check_entry(
        "X", _market(current_price=105.0, daily_highs=[105.0], daily_lows=[105.0])
    ) is not None


def test_ma50_filter_only_applies_when_ma50_is_known():
    assert _gen().check_entry("X", _market(ma50=110.0)) is None
    assert _gen().check_entry("X", _market(ma50=0)) is not None
    assert _gen(require_ma50=False).check_entry("X", _market(ma50=110.0)) is not None


def test_adx_filter_blocks_weak_trend_but_not_missing_adx():
    assert _gen().check_entry("X", _market(adx=10.0)) is None
    assert _gen().check_entry("X", _market(adx=0.0)) is not None
    assert _gen(min_adx=50).check_entry("X", _market(adx=30.0)) is None


def test_adx_none_is_treated_as_missing():
    # adx=None means "filter unavailable": the signal still fires and its
    # notes render a dash instead of crashing on {adx:.0f}.
    signal = _gen().check_entry("X", _market(adx=None))
    assert signal is not None
    assert "ADX -" in signal.notes


def test_config_overrides_thresholds_and_sl_tp():
    gen = _gen(sl_pct=2.0, tp_pct=4.0, min_volume_ratio=5.0)
    assert gen.check_entry("X", _market()) is None  # 3x < 5x

    sig = gen.check_entry("X", _market(volume=6_000_000))
    assert sig.stop_loss == pytest.approx(105.0 * 0.98)
    assert sig.take_profit == pytest.approx(105.0 * 1.04)


# --- exits ---


@pytest.mark.parametrize(
    "side,current,days,expected",
    [
        ("BUY", 108.5, 0, SignalType.LONG_EXIT),   # +8.5% >= TP 8%
        ("BUY", 94.0, 0, SignalType.LONG_EXIT),    # -6% <= -SL 5%
        ("BUY", 100.5, 15, SignalType.LONG_EXIT),  # max holding
        ("BUY", 102.0, 1, None),
        ("SELL", 91.0, 0, SignalType.SHORT_EXIT),  # short gains 9%
        ("SELL", 106.0, 0, SignalType.SHORT_EXIT), # short loses 6%
        ("SELL", 99.5, 15, SignalType.SHORT_EXIT), # max holding
        ("SELL", 99.0, 1, None),
    ],
)
def test_check_exit_fires_on_sl_tp_and_max_holding(side, current, days, expected):
    gen = _gen()
    sl = 95.0 if side == "BUY" else 105.0
    tp = 108.0 if side == "BUY" else 92.0

    sig = gen.check_exit(
        "X", side, 100.0, sl, tp, current, days_in_position=days
    )

    if expected is None:
        assert sig is None
    else:
        assert sig is not None
        assert sig.signal_type is expected
        assert sig.price == current


def test_check_exit_honours_per_call_max_holding_override():
    gen = _gen()
    assert gen.check_exit(
        "X", "BUY", 100.0, 95.0, 108.0, 101.0,
        days_in_position=3, max_holding_days=3,
    ) is not None


@pytest.mark.parametrize(
    "entry,current",
    [(0.0, 101.0), (100.0, 0.0), (-1.0, 101.0)],
)
def test_check_exit_ignores_non_positive_prices(entry, current):
    assert _gen().check_exit("X", "BUY", entry, 95.0, 108.0, current) is None
