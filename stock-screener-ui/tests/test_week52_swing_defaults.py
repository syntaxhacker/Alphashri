"""Single-source 52W swing defaults and opt-in causal gate contract."""

import ast
from dataclasses import FrozenInstanceError, fields
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from backtest.adapters.week52_chaser import (
    CandleData,
    Week52ChaserCandleAdapter,
    _swing_gates_pass,
)
from backtest.strategies.week52_chaser import run_single_stock_backtest
from trading.week52.swing_defaults import HighSwingDefaults, LowOptionsSwingDefaults
import backtest.utils as bt_utils

PROJECT_ROOT = Path(__file__).resolve().parents[1]
pytestmark = pytest.mark.unit


class _FakeAPI:
    def __init__(self, df):
        self._df = df

    def fetch_historical_data_v3(self, **kwargs):
        return self._df.copy()


def _make_gate_frame() -> pd.DataFrame:
    """Deterministic frame with base-event entries that fail/pass each causal gate."""
    n = 420
    closes = np.empty(n)
    closes[:101] = 55.0
    closes[101:252] = np.linspace(55.0, 100.0, 151)
    closes[252:] = 100.0
    highs = closes + 0.2
    lows = np.empty(n)
    # Prior-252 low is 51.0 until bar 312 resets it to 48.8: bars <=312 give
    # dist_low_pct ~96% (<100) while later bars give ~105% (>=100).
    lows[:252] = 51.0
    lows[252:] = 99.5
    # Base turnover20 ~ 2e7 INR >= 1e7; spikes create vol_ratio20 >= 1.5 candidates.
    volumes = np.full(n, 200_000.0)
    # A 20-bar illiquid stretch makes an early ungated entry fail turnover20.
    volumes[234:254] = 1000.0
    opens = closes.copy()
    for bar in (160, 200, 260, 312, 320, 380):
        volumes[bar] = 320_000.0
    # Positive overnight open gaps >= 0.5% on the qualifying spike bars.
    for bar in (160, 200, 260, 320, 380):
        opens[bar] = closes[bar - 1] * 1.006
        highs[bar] = max(highs[bar], opens[bar])
    # A negative-gap candidate with volume spike and dist_low >= 100.
    closes[312] = 98.5
    opens[312] = 99.0
    highs[312] = opens[312]
    lows[312] = 48.8
    return pd.DataFrame(
        {"open": opens, "high": highs, "low": lows, "close": closes, "volume": volumes},
        index=pd.bdate_range("2022-01-03", periods=n),
    )


def _params(**overrides):
    params = {
        "entry_threshold_pct": 3.0,
        "stop_loss_pct": 2.0,
        "take_profit_pct": 3.0,
        "enable_trailing_stop": False,
        "trailing_stop_pct": 2.0,
        "trailing_activation_pct": 3.0,
        "max_holding_days": 30,
        "cooldown_days": 30,
        "trade_size": 100,
        "enable_filters": False,
    }
    params.update(overrides)
    return params


class TestFrozenSingleSourceDefaults:
    @pytest.mark.parametrize("defaults", [HighSwingDefaults(), LowOptionsSwingDefaults()])
    def test_defaults_are_frozen(self, defaults):
        assert fields(type(defaults))
        with pytest.raises(FrozenInstanceError):
            setattr(defaults, "days", 90)

    def test_high_exact_causal_thresholds(self):
        d = HighSwingDefaults()
        assert (d.days, d.timeframe, d.window_bars) == (2190, 1440, 252)
        assert d.proxy is False
        assert (d.entry_threshold_pct, d.stop_loss_pct, d.take_profit_pct, d.max_holding_days) == (
            3.0, 2.0, 3.0, 30
        )
        assert d.enable_swing_gates is False
        assert (d.dist_low_pct_min, d.vol_ratio20_min, d.overnight_gap_pct_min) == (100.0, 1.5, 0.5)
        assert d.min_turnover20_inr == 10_000_000.0
        assert d.strategy_type == "52W_CHASER"
        assert d.backtest_strategy_id == "52w_chaser"

    def test_high_evidence_records_conservative_sl_first_and_research_only_caveats(self):
        text = HighSwingDefaults().evidence
        for token in (
            "RESEARCH-ONLY", "NOT DEPLOYABLE", "2,838", "2190",
            "-0.145%", "8,234", "SL-first", "+0.790%", "+0.801%", "-0.112%",
            "9,729", "1,731/9,729", "17.8%", "0.20pp", "+2.484%", "NOT implemented",
            "-0.6668%", "gap_pct>=0.5", "100*(open[t]-close[t-1])/close[t-1]",
            "dist_high_pct<=3", "volume[t-20:t-1]", "turnover20>=10000000",
            "bars_since_touch>=3", "rsi14<=75", "ADX>=25", "display-only",
        ):
            assert token in text
        assert "within 0.5% of trailing" not in text
        assert "+0.808%" not in text

    def test_low_exact_thresholds_proxy_and_data_gap(self):
        d = LowOptionsSwingDefaults()
        assert (d.days, d.timeframe, d.window_bars) == (2190, 1440, 252)
        assert d.proxy is True and d.options_only is True and d.pe_continuation_rejected is True
        assert d.option_leg == "ATM_CE"
        assert (d.dist_to_52w_low_pct_max, d.rsi14_max, d.vol_ratio20_min) == (3.0, 40.0, 0.9)
        assert (d.confirm_close_up, d.confirm_rsi_rising, d.confirm_mom5_pos) == (True, True, True)
        assert (d.entry_timing, d.min_dte, d.max_hold_days, d.target_multiplier) == (
            "next_open", 7, 15, 2.0
        )
        assert (d.proxy_pnl_per_lot_inr, d.proxy_premium_return_pct, d.proxy_win_rate_pct) == (
            6874.0, 46.94, 55.0
        )
        assert (d.proxy_profit_factor, d.proxy_trades) == (2.463, 80)
        assert (d.proxy_train_pnl_per_lot_inr, d.proxy_held_out_pnl_per_lot_inr) == (6174.0, 7063.0)
        assert "PROXY, NOT a filled option backtest" in d.data_gap_caveat
        assert "0 expired keys" in d.data_gap_caveat
        assert "PROXY" in d.evidence and "PE" in d.evidence

    def test_defaults_module_reads_no_env_or_config(self):
        source = (PROJECT_ROOT / "trading/week52/swing_defaults.py").read_text(encoding="utf-8")
        tree = ast.parse(source)
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                assert all(alias.name.split(".")[0] in {"dataclasses", "typing"} for alias in node.names)
            elif isinstance(node, ast.ImportFrom):
                assert node.module in {"dataclasses", "typing"}
        assert "os.environ" not in source and "getenv(" not in source

    def test_lock_params_are_derived_from_dataclasses(self):
        high = HighSwingDefaults().lock_params()
        low = LowOptionsSwingDefaults().lock_params()
        assert high["locked"] is True and high["proxy"] is False
        assert high["enable_swing_gates"] is True
        assert (high["days"], high["timeframe"]) == (2190, 1440)
        assert (high["dist_low_pct_min"], high["vol_ratio20_min"], high["overnight_gap_pct_min"]) == (
            100.0, 1.5, 0.5
        )
        assert high["turnover20_min_inr"] == 10_000_000.0
        assert "gap_pct_max" not in high
        assert low["locked"] is True and low["proxy"] is True and low["options_only"] is True
        assert (low["days"], low["timeframe"]) == (2190, 1440)
        assert low["option_leg"] == "ATM_CE" and low["pe_continuation_rejected"] is True

    def test_adapter_has_no_second_threshold_table(self):
        source = (PROJECT_ROOT / "backtest/adapters/week52_chaser.py").read_text(encoding="utf-8")
        assert "from trading.week52.swing_defaults import HighSwingDefaults" in source
        for literal in ("dist_low_pct >= 100", "vol_ratio20 >= 1.5", "gap_pct <= 0.5", "gap_pct_max"):
            assert literal not in source


class TestCausalGateBehaviour:
    @pytest.mark.parametrize(
        "low_252,vol_avg20,volume,close,open_,prev_close,turnover20,expected",
        [
            (50.0, 1000.0, 1500.0, 100.0, 100.6, 100.0, 2e7, True),   # gap +0.6% passes
            (50.1, 1000.0, 1500.0, 100.0, 100.6, 100.0, 2e7, False),  # dist_low_pct < 100
            (50.0, 1000.0, 1499.0, 100.0, 100.6, 100.0, 2e7, False),  # vol_ratio20 < 1.5
            (50.0, 1000.0, 1500.0, 100.0, 100.2, 100.0, 2e7, False),  # gap +0.2% rejected
            (50.0, 1000.0, 1500.0, 100.0, 100.0, 100.0, 2e7, False),  # no overnight gap
            (50.0, 1000.0, 1500.0, 100.0, 100.6, 100.0, 9e6, False),  # turnover20 < 1e7
            (50.0, 1000.0, 1500.0, 100.0, 100.6, 0.0, 2e7, False),    # missing prev close
            (0.0, 1000.0, 1500.0, 100.0, 100.6, 100.0, 2e7, False),   # non-positive low baseline
            (50.0, float("nan"), 1500.0, 100.0, 100.6, 100.0, 2e7, False),
        ],
    )
    def test_each_gate_threshold_is_enforced(
        self, low_252, vol_avg20, volume, close, open_, prev_close, turnover20, expected
    ):
        assert _swing_gates_pass(
            low_252, vol_avg20, volume, close, open_, prev_close, turnover20
        ) is expected

    def test_gated_entries_satisfy_thresholds_and_ungated_has_violations(self, monkeypatch):
        frame = _make_gate_frame()
        fake = _FakeAPI(frame)
        monkeypatch.setattr(bt_utils, "get_upstox_client_from_db", lambda quiet=True: (fake, None))
        monkeypatch.setattr(bt_utils, "get_upstox_client_with_token", lambda token, quiet=True: (fake, None))

        ungated = run_single_stock_backtest(("GATE_TEST", _params(), 10000))
        gated = run_single_stock_backtest(("GATE_TEST", _params(enable_swing_gates=True), 10000))
        assert ungated["success"] is True and gated["success"] is True
        assert ungated["trades"] > gated["trades"] > 0

        normalized = bt_utils.normalize_ohlcv_utc(frame)
        candles = CandleData.from_frame(normalized)
        low_252 = pd.Series(candles.low).shift(1).rolling(252, min_periods=252).min().to_numpy(dtype=float)
        vol_avg20 = pd.Series(candles.volume).shift(1).rolling(20, min_periods=20).mean().to_numpy(dtype=float)
        turnover20 = (
            pd.Series(candles.close) * pd.Series(candles.volume)
        ).rolling(20, min_periods=20).mean().to_numpy(dtype=float)
        prior_high_252 = pd.Series(candles.high).shift(1).rolling(252, min_periods=252).max().to_numpy(dtype=float)
        positions = {str(ts.date()): idx for idx, ts in enumerate(normalized.index)}

        for trade in gated["trade_list"]:
            idx = positions[trade["entry_time"][:10]]
            close_price = float(candles.close[idx])
            assert trade["entry_price"] == close_price
            assert (prior_high_252[idx] - close_price) / close_price * 100 <= HighSwingDefaults.entry_threshold_pct
            assert _swing_gates_pass(
                low_252[idx],
                vol_avg20[idx],
                candles.volume[idx],
                close_price,
                candles.open[idx],
                candles.close[idx - 1],
                turnover20[idx],
            ), (trade["entry_time"], low_252[idx], vol_avg20[idx], candles.volume[idx], turnover20[idx])

        failed = {"dist_low": 0, "vol_ratio": 0, "overnight_gap": 0, "turnover20": 0}
        for trade in ungated["trade_list"]:
            idx = positions[trade["entry_time"][:10]]
            close_price = float(candles.close[idx])
            if (close_price - low_252[idx]) / low_252[idx] * 100 < HighSwingDefaults.dist_low_pct_min:
                failed["dist_low"] += 1
            if candles.volume[idx] / vol_avg20[idx] < HighSwingDefaults.vol_ratio20_min:
                failed["vol_ratio"] += 1
            if (
                100.0 * (candles.open[idx] - candles.close[idx - 1]) / candles.close[idx - 1]
                < HighSwingDefaults.overnight_gap_pct_min
            ):
                failed["overnight_gap"] += 1
            if turnover20[idx] < HighSwingDefaults.min_turnover20_inr:
                failed["turnover20"] += 1
        assert all(count > 0 for count in failed.values()), failed

    def test_overnight_gap_0_2_percent_rejected_and_0_6_percent_passes(self, monkeypatch):
        frame = _make_gate_frame()
        params = _params(enable_swing_gates=True)
        fake = _FakeAPI(frame)
        monkeypatch.setattr(bt_utils, "get_upstox_client_from_db", lambda quiet=True: (fake, None))
        monkeypatch.setattr(bt_utils, "get_upstox_client_with_token", lambda token, quiet=True: (fake, None))
        base = run_single_stock_backtest(("GATE_TEST", params, 10000))
        assert base["trades"] > 0
        first_entry = base["trade_list"][0]
        entry_bar = [i for i, ts in enumerate(frame.index) if str(ts.date()) == first_entry["entry_time"][:10]][-1]
        prev_close = float(frame["close"].iloc[entry_bar - 1])
        open_col = frame.columns.get_loc("open")
        high_col = frame.columns.get_loc("high")

        for gap_pct, expected_present in ((0.002, False), (0.006, True)):
            modified = frame.copy()
            modified.iloc[entry_bar, open_col] = prev_close * (1 + gap_pct)
            modified.iloc[entry_bar, high_col] = max(
                modified.iloc[entry_bar, high_col], modified.iloc[entry_bar, open_col]
            )
            fake._df = modified
            out = run_single_stock_backtest(("GATE_TEST", params, 10000))
            assert (first_entry["entry_time"] in [t["entry_time"] for t in out["trade_list"]]) is expected_present

    def test_future_bars_do_not_change_gated_entry(self, monkeypatch):
        frame = _make_gate_frame()
        gated_params = _params(enable_swing_gates=True)
        fake = _FakeAPI(frame)
        monkeypatch.setattr(bt_utils, "get_upstox_client_from_db", lambda quiet=True: (fake, None))
        monkeypatch.setattr(bt_utils, "get_upstox_client_with_token", lambda token, quiet=True: (fake, None))
        base = run_single_stock_backtest(("GATE_TEST", gated_params, 10000))
        assert base["trades"] > 0
        first_entry = base["trade_list"][0]["entry_time"][:10]
        cut = [i for i, ts in enumerate(frame.index) if str(ts.date()) == first_entry][-1]

        corrupted = frame.copy()
        corrupted.iloc[cut + 1:] = corrupted.iloc[cut + 1:] * 7.0
        fake._df = corrupted
        after = run_single_stock_backtest(("GATE_TEST", gated_params, 10000))
        assert after["trade_list"][0]["entry_time"] == base["trade_list"][0]["entry_time"]
        assert after["trade_list"][0]["entry_price"] == base["trade_list"][0]["entry_price"]
        assert after["trade_list"][0]["52w_high"] == base["trade_list"][0]["52w_high"]

    def test_adapter_direct_default_off_matches_without_flag(self):
        frame = _make_gate_frame()
        candles = CandleData.from_frame(bt_utils.normalize_ohlcv_utc(frame))
        adapter = Week52ChaserCandleAdapter()
        default_trades = adapter.run_on_candles(candles, _params(), "GATE_TEST")
        explicit_off = adapter.run_on_candles(candles, _params(enable_swing_gates=False), "GATE_TEST")
        gated = adapter.run_on_candles(candles, _params(enable_swing_gates=True), "GATE_TEST")
        assert default_trades == explicit_off
        assert [t["entry_time"] for t in gated] != [t["entry_time"] for t in default_trades]
