"""Unit pins for 52W age fields: calendar days for display, trading bars for gates.

The LevelBook/UI contract is calendar days for ``days_ago``. Strategy gates were
calibrated in trading bars, so they keep the bar count under an explicit
``bars_since_52w_high`` name; these tests fail if the two units are swapped.
"""
import pandas as pd
import pytest

from trading import week52_utils
from trading.blind_52w_signals import Blind52WSignalGenerator
from trading.week52.snapshot import build_52w_daily_snapshot
from trading.week52_chaser_signals import Week52ChaserSignalGenerator

pytestmark = pytest.mark.unit


@pytest.fixture(autouse=True)
def _ci_mode(monkeypatch):
    """Set CI_MODE per test so it cannot leak to unrelated modules via xdist."""
    monkeypatch.setenv("CI_MODE", "1")


def _frame(highs, start="2026-01-05"):
    """Daily frame on business days, so bars and calendar days differ."""
    idx = pd.bdate_range(start, periods=len(highs))
    return pd.DataFrame(
        {
            "high": highs,
            "low": [h * 0.9 for h in highs],
            "close": [h * 0.95 for h in highs],
        },
        index=idx,
    )


def test_bars_helper_counts_trading_bars():
    highs = [100] * 10 + [115] + [110] * 5
    assert week52_utils.bars_since_52w_high_touch(highs, 115) == 5


def test_from_df_is_calendar_days_across_weekend():
    df = _frame([90.0] * 9 + [100.0, 90.0])  # touch Friday, last bar Monday
    assert (df.index[-1] - df.index[-2]).days == 3
    assert week52_utils.days_since_52w_high_touch_from_df(df, 100.0) == 3


def test_from_df_never_falls_back_to_bars_without_dates():
    df = pd.DataFrame(
        {"high": [90.0] * 9 + [100.0, 90.0]},
        index=range(11),
    )
    assert week52_utils.days_since_52w_high_touch_from_df(df, 100.0) is None


class _Api:
    def __init__(self, df):
        self._df = df

    def fetch_historical_data_v3(self, **_kwargs):
        return self._df

    def fetch_intraday_data_v3(self, **_kwargs):
        return None


def test_snapshot_reports_calendar_days_and_bars_separately():
    highs = [100.0] + [90.0] * 8 + [95.0]
    df = _frame(highs)
    snap = build_52w_daily_snapshot(_Api(df), "TEST")

    assert snap["bars_since_52w_high"] == 8
    assert snap["days_since_52w_high"] == (df.index[-1] - df.index[0]).days
    assert snap["days_since_52w_high"] > snap["bars_since_52w_high"]


def test_blind_gate_is_pinned_to_trading_bars():
    gen = Blind52WSignalGenerator({"min_days_since_52w_high": 20})
    md = {"current_price": 99.0, "high_52w": 100.0, "avg_volume_20d": 100000}

    assert gen.min_bars_since_52w_high == 20
    assert gen.check_entry("T", {**md, "bars_since_52w_high": 19}) is None
    assert gen.check_entry("T", {**md, "bars_since_52w_high": 20}) is not None


def test_chaser_recent_touch_gate_is_pinned_to_trading_bars():
    gen = Week52ChaserSignalGenerator({"recent_touch_days": 3})
    md = {
        "current_price": 101.0,
        "high_52w": 100.0,
        "avg_volume_20d": 100000,
        "volume": 200000,
    }

    assert gen.recent_touch_bars == 3
    assert gen.check_entry("T", {**md, "bars_since_52w_high": 2}) is None
    assert gen.check_entry("T", {**md, "bars_since_52w_high": 3}) is not None
