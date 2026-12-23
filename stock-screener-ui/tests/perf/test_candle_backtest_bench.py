"""Structural + parity guard for the candle-backtest benchmark harness.

Wall-clock numbers are reported by ``scripts/perf/bench_candle_backtest.py``,
never asserted here (docs/PERFORMANCE.md: deterministic work counts, not
timing). What is gated:

* the workload is deterministic (same seed -> same frame);
* a one-symbol smoke slice reproduces the trade signature captured from the
  pre-optimization code (exact trade count + sha256 over canonical trade JSON
  per strategy) - an optimization that changes any trade field fails here;
* the specific optimizations stay in place (work-count guards, no timing):
  ``ist_datetime`` builds no pandas Timestamp, ORB's opening-range collection
  never builds per-bar datetimes, and clean EMA sessions use the shared
  SMA-seeded EMA instead of pandas-ta;
* the harness stays offline: no DB, no network imports.

The golden hashes below were captured on the pre-optimization code
(perf/next-wave base, 2026-12-23). They are a behaviour contract: updating them
means the strategy output intentionally changed, not that a refactor drifted.
"""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.unit

_REPO = Path(__file__).resolve().parents[2]
_MODULE_PATH = _REPO / "scripts" / "perf" / "bench_candle_backtest.py"

# Full 120-symbol workload (two years of 5-minute bars, 3 strategies).
FULL_WORKLOAD_GOLDEN = {
    "orb": {
        "trades": 53874,
        "sha256": "3f8fde16acfaab842b3bbd28c2a572a387c05586d01f1e92cc41dbfdce7e01f5",
        "net_pnl": 890144.68,
    },
    "sr_breakout": {
        "trades": 37772,
        "sha256": "6156ab22d301fdbe891a4f6e6d679bfdb0a17f3922791836425a21ddfe03cab6",
        "net_pnl": 84821.46,
    },
    "ema_cross": {
        "trades": 48933,
        "sha256": "799af6eb7262ce7cdc1aaa7244dd56768377879a72fcd3c99306e7debb77bd36",
        "net_pnl": -197708.79,
    },
}

# One-symbol slice, cheap enough to run in the PR fast tier.
SMOKE_WORKLOAD_GOLDEN = {
    "orb": {
        "trades": 454,
        "sha256": "6c81d3262771f66c5f84a90c6f02a34f16316fd8da95d77e008602afb6703498",
        "net_pnl": 10059.6,
    },
    "sr_breakout": {
        "trades": 307,
        "sha256": "332632e7272bc88aa2c7d2800a615f9f3aecb688b72461824ed29a5f6f186458",
        "net_pnl": 5206.57,
    },
    "ema_cross": {
        "trades": 392,
        "sha256": "88b92d62bba9323e22215822724260807dc146c49301c1211b9446af18aefcad",
        "net_pnl": 1922.27,
    },
}


# One-symbol daily slice (three years of IST-midnight bars through the two
# daily swing adapters). ORB/SR/EMA are intraday-only and are not part of the
# daily workload - they no-op explicitly (see test below).
DAILY_SMOKE_WORKLOAD_GOLDEN = {
    "week52_chaser": {
        "trades": 9,
        "sha256": "884fcc8801e7aad2a45efbf18cecb92ffed6f0adbbe9d57ca014c188cf871bb1",
        "net_pnl": -2005.12,
    },
    "week52_target": {
        "trades": 16,
        "sha256": "1f261c977d2b63a2951d7c1ed96a6faafc5d770b633cf287e35d6d861130c9d8",
        "net_pnl": -2490.66,
    },
}


@pytest.fixture(scope="module")
def bench():
    spec = importlib.util.spec_from_file_location("bench_candle_backtest", _MODULE_PATH)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def test_workload_is_deterministic(bench):
    first = bench.make_symbol_frame(3)
    second = bench.make_symbol_frame(3)
    other = bench.make_symbol_frame(4)
    assert first.equals(second)
    assert not first.equals(other)
    assert list(first.columns) == ["open", "high", "low", "close", "volume"]
    assert first.index.tz is not None


def test_harness_is_offline(bench):
    source = _MODULE_PATH.read_text(encoding="utf-8")
    for forbidden in ("alphashri.db", "import requests", "import httpx", "urllib.request"):
        assert forbidden not in source, forbidden


def test_smoke_slice_matches_pre_optimization_golden(bench):
    trades = bench.run_workload(1)
    got = {sid: bench.signature(t) for sid, t in trades.items()}
    assert got == SMOKE_WORKLOAD_GOLDEN
    # The full workload's committed signatures must stay consistent with the
    # smoke slice: same strategies, and the smoke counts are a fraction of it.
    assert sorted(FULL_WORKLOAD_GOLDEN) == sorted(got)
    for sid, sig in got.items():
        assert 0 < sig["trades"] < FULL_WORKLOAD_GOLDEN[sid]["trades"]


# --- deterministic work-count guards (no wall-clock assertions) -------------

def _flat_session_frame(bars: int = 90) -> "pd.DataFrame":
    import pandas as pd

    idx = pd.date_range("2026-04-09 09:15", periods=bars, freq="5min", tz="Asia/Kolkata")
    return pd.DataFrame(
        {
            "open": [100.0] * bars,
            "high": [100.0] * bars,
            "low": [100.0] * bars,
            "close": [100.0] * bars,
            "volume": [1000.0] * bars,
        },
        index=idx,
    )


def test_ist_datetime_does_not_build_pandas_timestamps(monkeypatch):
    from datetime import datetime
    from zoneinfo import ZoneInfo

    import backtest.candle_engine as candle_engine
    from backtest.candle_engine import CandleData

    candles = CandleData.from_frame(_flat_session_frame())
    expected = datetime(2026, 4, 9, 9, 15, tzinfo=ZoneInfo("Asia/Kolkata"))

    # The old implementation built a pd.Timestamp + tz_convert per call; the
    # pure-datetime path must never reach for pandas again.
    def _boom(*args, **kwargs):
        raise AssertionError("ist_datetime must not build a pd.Timestamp")

    monkeypatch.setattr(candle_engine.pd, "Timestamp", _boom)
    assert candles.ist_datetime(0) == expected


def test_orb_opening_range_never_builds_bar_datetimes(monkeypatch):
    from backtest.adapters.orb import OrbCandleAdapter
    from backtest.candle_engine import CandleData

    candles = CandleData.from_frame(_flat_session_frame())
    calls = []
    original = CandleData.ist_datetime
    monkeypatch.setattr(
        CandleData, "ist_datetime", lambda self, i: calls.append(i) or original(self, i)
    )
    trades = OrbCandleAdapter().run_on_candles(
        candles, {"or_minutes": 15, "sl_pct": 1.0, "take_profit_pct": 1.2}, "TEST"
    )
    # Flat session: no entries/exits, so only opening-range collection could
    # have called it - it must not build a datetime per OR bar any more.
    assert trades == []
    assert calls == []


def test_ema_cross_uses_shared_sma_seed_on_clean_sessions(bench, monkeypatch):
    import backtest.adapters.ema_cross as ema_cross
    from backtest.candle_engine import CandleData

    def _boom(*args, **kwargs):
        raise AssertionError("clean sessions must use the shared ema_sma_seed, not pandas-ta")

    monkeypatch.setattr(ema_cross, "_ema_values", _boom)
    trades = ema_cross.EmaCrossCandleAdapter().run_on_candles(
        CandleData.from_frame(bench.make_symbol_frame(0)), {}, "SYM0"
    )
    assert trades


# --- daily workload ---------------------------------------------------------

def test_daily_workload_trades_swing_strategies(bench):
    trades = bench.run_workload(1, "daily")
    got = {sid: bench.signature(t) for sid, t in trades.items()}
    assert got == DAILY_SMOKE_WORKLOAD_GOLDEN
    for sid, sig in got.items():
        # A daily swing strategy must produce trades; a zero would mean the
        # fixture or the adapter silently no-ops.
        assert sig["trades"] > 0, sid


def test_daily_workload_is_deterministic(bench):
    first = bench.make_daily_symbol_frame(3)
    assert first.equals(bench.make_daily_symbol_frame(3))
    assert not first.equals(bench.make_daily_symbol_frame(4))
    assert bench.workload_descriptor(1, "daily")["bar_frequency"] == "1D"


def test_intraday_only_adapters_noop_on_daily_bars(bench):
    from backtest.adapters import INTRADAY_ONLY_IDS
    from backtest.adapters.ema_cross import EmaCrossCandleAdapter
    from backtest.adapters.orb import OrbCandleAdapter
    from backtest.adapters.smc import SmcCandleAdapter
    from backtest.adapters.sr_breakout import SrBreakoutCandleAdapter
    from backtest.candle_engine import CandleData, is_daily_bar_frame

    candles = CandleData.from_frame(bench.make_daily_symbol_frame(0))
    # Explicit reason: one bar per IST session means there is no intraday
    # session clock (opening range, EMA warm-up, pivot break) to act on.
    assert is_daily_bar_frame(candles)
    assert INTRADAY_ONLY_IDS == {"orb", "sr_breakout", "ema_cross", "smc"}
    for adapter in (
        OrbCandleAdapter(),
        SrBreakoutCandleAdapter(),
        EmaCrossCandleAdapter(),
        SmcCandleAdapter(),
    ):
        assert adapter.run_on_candles(candles, {}, "SYM0") == []
