"""Security-cap tests for WFO HIGH-1/HIGH-2 + /run symbols cap + timeframe bool.

In-process fakes only (mirrors tests/test_walkforward_api.py patterns):
_fetch_frame and _resolve_adapter are monkeypatched, the fake adapter returns
no trades ([], which validate_trades accepts), and no network/token is used.

Run (from the ui root, repo venv):
    BACKTEST_ENGINE=candle CI_MODE=1 \
        .venv/bin/python -m pytest tests/test_walkforward_security_caps.py -q -p no:xdist
"""

import os
import sys
import time
import unittest
from datetime import date, timedelta
from pathlib import Path
from unittest import mock

REPO_UI = Path(__file__).resolve().parents[1]
if str(REPO_UI) not in sys.path:
    sys.path.insert(0, str(REPO_UI))
os.chdir(REPO_UI)  # repo imports (backtest.*, trading.*) resolve from cwd layout

import numpy as np
import pandas as pd
import pytest

import backtest.walkforward_api as wfo
from backtest.api import handle_run_backtest

pytestmark = pytest.mark.unit


def make_synthetic_df(n_days=40, bars_per_day=23, seed=42, start="2020-01-01"):
    rng = np.random.default_rng(seed)
    total = n_days * bars_per_day
    rets = rng.normal(0.0004 / bars_per_day, 0.012 / np.sqrt(bars_per_day),
                      size=(n_days, bars_per_day))
    rets[:, 0] += rng.normal(0.0, 0.003, size=n_days)
    flat = rets.ravel()
    closes = 100.0 * np.exp(np.cumsum(flat))
    opens = np.empty(total, dtype=np.float64)
    opens[0] = 100.0
    opens[1:] = closes[:-1]
    high = np.maximum(opens, closes) * (1.0 + rng.uniform(0.0, 0.0015, total))
    low = np.minimum(opens, closes) * (1.0 - rng.uniform(0.0, 0.0015, total))
    volume = rng.integers(1000, 10000, total).astype(np.float64)
    days = pd.bdate_range(start, periods=n_days)
    offsets = pd.to_timedelta(np.arange(bars_per_day) * 15, unit="min") \
        + pd.Timedelta(hours=9, minutes=15)
    stamp_values = (days.values[:, None] + offsets.values[None, :]).ravel()
    stamps = pd.DatetimeIndex(stamp_values).tz_localize("Asia/Kolkata").tz_convert("UTC")
    return pd.DataFrame(
        {"open": opens, "high": high, "low": low, "close": closes, "volume": volume},
        index=stamps,
    )


EMA_BASE = {"ema_fast_period": 9, "ema_slow_period": 21, "stop_loss_pct": 0.5,
            "take_profit_pct": 1.5, "trade_size": 100, "enable_shorts": False,
            "cooldown_bars": 3}


class CountingAdapter:
    """No-trade adapter: [] passes validate_trades; only call counting matters."""

    def __init__(self):
        self.calls = 0

    def run_on_candles(self, candles, params, symbol):
        self.calls += 1
        return []


def _body(**over):
    b = {"strategy_id": "ema_cross", "symbols": ["SYNTH"], "days": 90,
         "params": dict(EMA_BASE), "param_grid": [{}],
         "train_bars": 100, "test_bars": 50, "step_bars": 50, "warmup_bars": 10}
    b.update(over)
    return b


def _run_with_fakes(body, frame, adapter=None):
    adapter = adapter or CountingAdapter()
    fetch_calls = []

    def fake_fetch(symbol, **kw):
        fetch_calls.append(symbol)
        return frame

    with mock.patch.object(wfo, "_fetch_frame", fake_fetch), \
            mock.patch.object(wfo, "_resolve_adapter", lambda _sid: adapter):
        result = wfo.handle_run_walkforward(body)
    return result, adapter, fetch_calls


class TestSpanCap(unittest.TestCase):
    # Explicit start/end feed the Upstox chunk loop directly, so the span
    # itself is the amplification bound (HIGH-1).
    def _span_body(self, span_days, frame_start="2024-01-01"):
        start = date.fromisoformat(frame_start)
        end = start + timedelta(days=span_days)
        return _body(start=start.isoformat(), end=end.isoformat()), start, end

    def test_span_one_over_cap_rejected_before_fetch(self):
        body, _s, _e = self._span_body(wfo.MAX_SPAN_DAYS + 1)  # 401d
        frame = make_synthetic_df(start="2024-01-01")
        adapter = CountingAdapter()
        fetch_calls = []

        def fake_fetch(symbol, **kw):
            fetch_calls.append(symbol)
            return frame

        with mock.patch.object(wfo, "_fetch_frame", fake_fetch), \
                mock.patch.object(wfo, "_resolve_adapter", lambda _sid: adapter):
            with self.assertRaises(ValueError) as ctx:
                wfo.handle_run_walkforward(body)
        self.assertIn(f"exceeds maximum span of {wfo.MAX_SPAN_DAYS} days", str(ctx.exception))
        self.assertIn(str(wfo.MAX_SPAN_DAYS + 1), str(ctx.exception))
        self.assertEqual(fetch_calls, [])  # rejected in _parse_body, pre-fetch
        self.assertEqual(adapter.calls, 0)

    def test_huge_span_rejected(self):
        body, _s, _e = self._span_body(3650)  # 10y shape from the security report
        with self.assertRaises(ValueError) as ctx:
            wfo._parse_body(body)
        self.assertIn("exceeds maximum span", str(ctx.exception))

    def test_span_exactly_cap_passes(self):
        body, start, end = self._span_body(wfo.MAX_SPAN_DAYS)
        frame = make_synthetic_df(start="2024-01-01")
        result, _adapter, fetch_calls = _run_with_fakes(body, frame)
        self.assertEqual(fetch_calls, ["SYNTH"])
        self.assertIn("SYNTH", result["per_symbol"])
        self.assertEqual(result["config"]["start"], start.isoformat())
        self.assertEqual(result["config"]["end"], end.isoformat())


class TestPlannedWindowCap(unittest.TestCase):
    def test_count_matches_plan_windows_both_modes(self):
        frame = make_synthetic_df(n_days=40)
        candles = wfo._frame_to_candles(frame, "SYNTH", None, None)
        bars_spec = {"window_mode": "bars",
                     "windows_spec": {"train_bars": 10, "test_bars": 5, "step_bars": 3},
                     "warmup_bars": 0, "warmup_days": None}
        self.assertEqual(wfo._planned_window_count(candles, bars_spec),
                         len(wfo._plan_windows(candles, "SYNTH", bars_spec)))
        days_spec = {"window_mode": "days",
                     "windows_spec": {"train_days": 10, "test_days": 5, "step_days": 5},
                     "warmup_bars": 0, "warmup_days": None}
        self.assertEqual(wfo._planned_window_count(candles, days_spec),
                         len(wfo._plan_windows(candles, "SYNTH", days_spec)))

    def test_count_zero_when_frame_too_short(self):
        # 0 (not a cap error): _plan_windows keeps raising its per-symbol
        # ValueError, which the handler records in skipped_symbols as before.
        frame = make_synthetic_df(n_days=5)
        candles = wfo._frame_to_candles(frame, "SYNTH", None, None)
        spec = {"window_mode": "bars",
                "windows_spec": {"train_bars": 500, "test_bars": 100, "step_bars": 100},
                "warmup_bars": 0, "warmup_days": None}
        self.assertEqual(wfo._planned_window_count(candles, spec), 0)

    def test_planning_explosion_aborts_before_adapter(self):
        # Scaled-down HIGH-2 shape: step=1 over 920 bars = 919 windows/symbol
        # (report used tf=1 365d ~= 101k/symbol x 100). Cumulative crosses the
        # 10k cap at the 11th symbol (10*919=9190, +919=10109), so the handler
        # must raise before running any adapter call and after only 11 fetches.
        frame = make_synthetic_df(n_days=40)
        adapter = CountingAdapter()
        fetch_calls = []

        def fake_fetch(symbol, **kw):
            fetch_calls.append(symbol)
            return frame

        body = _body(symbols=[f"SYM{i}" for i in range(100)],
                     train_bars=1, test_bars=1, step_bars=1, warmup_bars=0)
        with mock.patch.object(wfo, "_fetch_frame", fake_fetch), \
                mock.patch.object(wfo, "_resolve_adapter", lambda _sid: adapter):
            t0 = time.perf_counter()
            with self.assertRaises(ValueError) as ctx:
                wfo.handle_run_walkforward(body)
            elapsed = time.perf_counter() - t0
        self.assertIn(f"exceeds cap {wfo.MAX_PLANNED_WINDOWS}", str(ctx.exception))
        self.assertEqual(adapter.calls, 0)
        self.assertEqual(len(fetch_calls), 11)  # raised pre-plan on symbol 11
        self.assertLess(elapsed, 5.0)


class TestRunSymbolsCap(unittest.TestCase):
    def test_101_symbols_rejected(self):
        result = handle_run_backtest({
            "strategy": "orb",
            "symbols": [f"S{i}" for i in range(101)],
            "days": 90, "params": {},
        })
        self.assertEqual(result, {"error": "Too many symbols (max 100)"})

    def test_100_symbols_passes_cap(self):
        # Unknown strategy sits downstream of the cap check, so this proves
        # the cap passed without triggering any fetch.
        result = handle_run_backtest({
            "strategy": "__unknown_strategy__",
            "symbols": [f"S{i}" for i in range(100)],
            "days": 90, "params": {},
        })
        self.assertNotEqual(result.get("error"), "Too many symbols (max 100)")
        self.assertIn("Unknown strategy", result.get("error", ""))

    def test_cap_applies_after_dedupe(self):
        symbols = [f"S{i}" for i in range(100)] + ["S0"]  # 101 entries, 100 unique
        result = handle_run_backtest({
            "strategy": "__unknown_strategy__",
            "symbols": symbols,
            "days": 90, "params": {},
        })
        self.assertNotEqual(result.get("error"), "Too many symbols (max 100)")


class TestTimeframeGuard(unittest.TestCase):
    def test_timeframe_bool_rejected_before_fetch(self):
        body = _body(params={**EMA_BASE, "timeframe": True})
        frame = make_synthetic_df()
        fetch_calls = []

        def fake_fetch(symbol, **kw):
            fetch_calls.append(symbol)
            return frame

        with mock.patch.object(wfo, "_fetch_frame", fake_fetch), \
                mock.patch.object(wfo, "_resolve_adapter", lambda _sid: CountingAdapter()):
            with self.assertRaises(ValueError) as ctx:
                wfo.handle_run_walkforward(body)
        self.assertIn("timeframe must be candle minutes", str(ctx.exception))
        self.assertIn("True", str(ctx.exception))
        self.assertEqual(fetch_calls, [])

    def test_timeframe_bool_rejected_for_daily_strategy(self):
        body = {"strategy_id": "52w_chaser", "symbols": ["SYNTH"],
                "params": {"timeframe": True},
                "train_days": 5, "test_days": 2, "step_days": 2}
        with self.assertRaises(ValueError) as ctx:
            wfo._parse_body(body)
        self.assertIn("timeframe must be candle minutes", str(ctx.exception))

    def test_timeframe_huge_rejected_and_cap_edge_accepted(self):
        with self.assertRaises(ValueError) as ctx:
            wfo._parse_body(_body(params={**EMA_BASE, "timeframe": wfo.MAX_TIMEFRAME_MINUTES + 1}))
        self.assertIn(f"at most {wfo.MAX_TIMEFRAME_MINUTES} minutes", str(ctx.exception))
        parsed = wfo._parse_body(_body(params={**EMA_BASE, "timeframe": wfo.MAX_TIMEFRAME_MINUTES}))
        self.assertEqual(parsed["timeframe_minutes"], wfo.MAX_TIMEFRAME_MINUTES)

    def test_timeframe_zero_still_rejected(self):
        with self.assertRaises(ValueError) as ctx:
            wfo._parse_body(_body(params={**EMA_BASE, "timeframe": 0}))
        self.assertIn("timeframe must be > 0 minutes", str(ctx.exception))


if __name__ == "__main__":
    unittest.main(verbosity=2)
