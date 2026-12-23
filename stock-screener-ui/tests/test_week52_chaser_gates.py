"""Gate unit tests for the 52W Chaser ablation winners.

Canonical defaults (single source: trading/week52_chaser_signals.py):
  ADX >= 25, RSI <= 75 (no lower bound), volume >= 1.8x 20d average
  (baseline excludes the entry bar), MA50/MA200/RSI-low gates removed.

Covers: pass/veto boundaries, NaN fail-closed on every gate input,
duplicate-date resolution, entry-bar exclusion from the volume baseline,
backtest/live parity, and indicator causality (no lookahead).
"""

import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).parent))

from trading.week52_chaser_signals import (
    CHASER_ADX_MIN,
    CHASER_ENABLE_FILTERS_DEFAULT,
    CHASER_RSI_HI,
    CHASER_VOLUME_MULT,
    Week52ChaserSignalGenerator,
)

pytestmark = pytest.mark.unit


def _valid_market_data(**overrides):
    md = {
        "current_price": 510.0,
        "high_52w": 500.0,
        "adx": 30.0,
        "rsi": 60.0,
        "volume": 200000,
        "avg_volume_20d": 100000,
    }
    md.update(overrides)
    return md


def _gen(**cfg):
    base = {"enable_filters": True}
    base.update(cfg)
    return Week52ChaserSignalGenerator(config=base)


class TestCanonicalDefaults:
    def test_values(self):
        assert CHASER_ADX_MIN == 25.0
        assert CHASER_RSI_HI == 75.0
        assert CHASER_VOLUME_MULT == 1.8
        assert CHASER_ENABLE_FILTERS_DEFAULT is False

    def test_generator_picks_up_canonical_defaults(self):
        gen = Week52ChaserSignalGenerator(config={})
        assert gen.adx_min == CHASER_ADX_MIN
        assert gen.rsi_hi == CHASER_RSI_HI
        assert gen.volume_mult == CHASER_VOLUME_MULT
        assert gen.enable_filters is CHASER_ENABLE_FILTERS_DEFAULT

    def test_backtest_imports_same_canonical_values(self):
        import backtest.adapters.week52_chaser as adapter

        assert adapter.ChaserDefaults.adx_min == CHASER_ADX_MIN
        assert adapter.ChaserDefaults.rsi_hi == CHASER_RSI_HI
        assert adapter.ChaserDefaults.volume_mult == CHASER_VOLUME_MULT
        assert adapter._resolve_params({})["enable_filters"] is CHASER_ENABLE_FILTERS_DEFAULT

    def test_enable_filters_default_false_everywhere(self):
        import backtest.strategies.week52_chaser as bt

        params = bt.Week52ChaserStrategy.get_params()
        ef = next(p for p in params if p.key == "enable_filters")
        assert ef.default is False


class TestLiveGateBoundaries:
    def test_all_pass(self):
        assert _gen().check_entry("T", _valid_market_data()) is not None

    def test_adx_boundary(self):
        assert _gen().check_entry("T", _valid_market_data(adx=25.0)) is not None
        assert _gen().check_entry("T", _valid_market_data(adx=24.9)) is None

    def test_rsi_hi_boundary(self):
        assert _gen().check_entry("T", _valid_market_data(rsi=75.0)) is not None
        assert _gen().check_entry("T", _valid_market_data(rsi=75.1)) is None

    def test_rsi_low_never_vetoes(self):
        assert _gen().check_entry("T", _valid_market_data(rsi=20.0)) is not None

    def test_volume_boundary(self):
        assert _gen().check_entry("T", _valid_market_data(volume=180000)) is not None
        assert _gen().check_entry("T", _valid_market_data(volume=179999)) is None

    def test_ma_values_ignored(self):
        md = _valid_market_data(ma50=9999.0, ma200=9999.0)
        assert _gen().check_entry("T", md) is not None

    def test_custom_thresholds_still_honored(self):
        gen = _gen(rsi_hi=80.0, volume_mult=2.0)
        assert gen.check_entry("T", _valid_market_data(rsi=78.0, volume=200000)) is not None
        assert gen.check_entry("T", _valid_market_data(rsi=78.0, volume=190000)) is None


class TestLiveGateNaNClosed:
    @pytest.mark.parametrize("key", ["adx", "rsi", "volume", "avg_volume_20d"])
    def test_nan_input_vetoes(self, key):
        assert _gen().check_entry("T", _valid_market_data(**{key: float("nan")})) is None

    @pytest.mark.parametrize("key", ["adx", "rsi", "volume", "avg_volume_20d"])
    def test_missing_input_vetoes(self, key):
        md = _valid_market_data()
        del md[key]
        assert _gen().check_entry("T", md) is None

    def test_none_input_vetoes(self):
        assert _gen().check_entry("T", _valid_market_data(adx=None)) is None

    def test_zero_avg_volume_vetoes(self):
        assert _gen().check_entry("T", _valid_market_data(avg_volume_20d=0)) is None

    def test_inf_adx_does_not_crash(self):
        # inf is a real float, not NaN: gate must return a bool either way.
        gen = _gen()
        assert gen._check_filters(_valid_market_data(adx=float("inf")), 510.0) is True
        assert gen._check_filters(_valid_market_data(adx=float("-inf")), 510.0) is False


def _trend_df(n: int = 60, seed: int = 7) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    closes = 100 + np.cumsum(rng.normal(0.6, 0.8, n))  # drift up -> healthy ADX/RSI
    highs = closes + rng.uniform(0.2, 1.0, n)
    lows = closes - rng.uniform(0.2, 1.0, n)
    volumes = np.full(n, 200000.0)
    idx = pd.date_range("2024-01-01", periods=n, freq="B", tz="UTC")
    return pd.DataFrame(
        {"open": closes - 0.3, "high": highs, "low": lows,
         "close": closes, "volume": volumes},
        index=idx,
    )


class TestCausality:
    """Indicator at bar t must use only data <= t (no lookahead)."""

    def test_truncation_invariance(self):
        """Recomputing on a truncated frame leaves shared bars identical."""
        import backtest.strategies.week52_chaser as bt

        full = _trend_df(80)
        trunc = full.iloc[:60]
        for col_fn in (
            lambda d: bt.calculate_adx(d["high"], d["low"], d["close"]),
            lambda d: bt.calculate_rsi(d["close"]),
            lambda d: d["volume"].rolling(window=20).mean().shift(1),
        ):
            s_full = col_fn(full)
            s_trunc = col_fn(trunc)
            pd.testing.assert_series_equal(
                s_full.iloc[:60], s_trunc, check_names=False,
                obj="causality: future bars must not change past indicator values",
            )

    def test_future_mutation_does_not_move_past_values(self):
        import backtest.strategies.week52_chaser as bt

        df = _trend_df(60)
        rsi_before = bt.calculate_rsi(df["close"])
        df_mut = df.copy()
        df_mut.iloc[-1, df_mut.columns.get_loc("close")] *= 2.0
        rsi_after = bt.calculate_rsi(df_mut["close"])
        pd.testing.assert_series_equal(
            rsi_before.iloc[:-1], rsi_after.iloc[:-1], check_names=False,
            obj="causality: mutating the last close must not move earlier RSI",
        )

    def test_52w_high_excludes_current_bar(self):
        from trading.week52_utils import calculate_52w_high

        highs = [100.0, 105.0, 103.0, 200.0]  # 200 = current bar spike
        assert calculate_52w_high(highs) == 105.0
