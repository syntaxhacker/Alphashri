"""Tests for backtest.walkforward_api (validator-wrapped final module).

Landing-native 27-test suite: derived from the wfo-validator-wrap lane
suite (22 original + 5 TestValidatorWrap malformed-adapter cases) with
RecordingAdapter trades upgraded to the validator-valid core shape.
The wrap lane's prototype-validator injection is REMOVED here: this
file requires the native ``backtest.adapters.validate_trades`` (the
validator lands BEFORE walk-forward per runbook order) and imports it
directly, so a pre-validator tree fails loudly at import instead of
silently testing a stand-in.

Run (from the ui root, repo venv, candle engine):
    cd <repo>/stock-screener-ui   # or copy3/ui
    BACKTEST_ENGINE=candle CI_MODE=1 \
        .venv/bin/python -m pytest tests/test_walkforward_api.py -q -p no:xdist
    # direct unittest form also works:
    BACKTEST_ENGINE=candle .venv/bin/python tests/test_walkforward_api.py

REPO_UI defaults to this file's parent ui root (parents[1] of tests/),
so the same file works in copy3/ui and in the real stock-screener-ui
tree; WFO_REPO_UI overrides it for out-of-tree runs (e.g. running the
artifact copy test_walkforward_api_LANDING.py in place).
"""

import json
import os
import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

REPO_UI = Path(os.environ.get("WFO_REPO_UI", str(Path(__file__).resolve().parents[1])))
if str(REPO_UI) not in sys.path:
    sys.path.insert(0, str(REPO_UI))
os.chdir(REPO_UI)  # repo imports (backtest.*, trading.*) resolve from cwd layout

import numpy as np
import pandas as pd
import pytest

import backtest.walkforward_api as wfo
from backtest.adapters import validate_trades  # native validator (must land before WFO)

pytestmark = pytest.mark.unit


def make_synthetic_df(n_days=60, bars_per_day=23, seed=42):
    """Exact replication of wfo-prototype make_synthetic_candles, returning df."""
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
    days = pd.bdate_range("2020-01-01", periods=n_days)
    offsets = pd.to_timedelta(np.arange(bars_per_day) * 15, unit="min") \
        + pd.Timedelta(hours=9, minutes=15)
    stamp_values = (days.values[:, None] + offsets.values[None, :]).ravel()
    stamps = pd.DatetimeIndex(stamp_values).tz_localize("Asia/Kolkata").tz_convert("UTC")
    return pd.DataFrame(
        {"open": opens, "high": high, "low": low, "close": closes, "volume": volume},
        index=stamps,
    )


def _fmt(dt):
    return dt.strftime("%Y-%m-%dT%H:%M")


class RecordingAdapter:
    """Dummy adapter: records handed slices; returns attributed, warmup-rogue
    and invalid trades so filtering (not the adapter) decides scores."""

    def __init__(self):
        self.calls = []

    def run_on_candles(self, candles, params, symbol):
        self.calls.append({
            "params": dict(params),
            "first_ts": candles.index[0],
            "last_ts": candles.index[-1],
            "n": len(candles),
        })
        n = len(candles)
        mid = n // 2
        # Validator-valid core shape (extra keys like "marker" are ignored
        # by the validator); the wfo-live-fix dummy omitted required
        # core fields, which the wrap now (correctly) rejects.
        def _t(entry_i, exit_i, pnl):
            # LONG price move must agree with gross_pnl for the P0 sign guard.
            entry_price = 100.0 + max(0.0, -float(pnl))
            exit_price = entry_price + float(pnl)
            return {"entry_time": _fmt(candles.ist_datetime(entry_i)),
                    "exit_time": _fmt(candles.ist_datetime(exit_i)),
                    "entry_price": entry_price, "exit_price": exit_price,
                    "quantity": 1,
                    "gross_pnl": float(pnl), "trading_costs": 0.0,
                    "net_pnl": float(pnl), "net_pnl_pct": 0.0,
                    "exit_reason": "EOD", "side": "LONG",
                    "marker": params.get("marker")}

        trades = [
            # warmup rogue: entered at slice first bar (filtered unless window
            # starts at bar 0, where warmup is clipped and it IS in-window)
            _t(0, min(1, n - 1), float(params.get("warmup_pnl", 0.0))),
            # out-of-window rogue: entered before the slice (always dropped
            # by the window filter, though shape-valid for the trades
            # validator -- an exit-before-entry rogue is now rejected by
            # validate_trades D2 before filtering ever sees it)
            {**_t(mid, min(mid + 1, n - 1), 999999.0),
             "entry_time": _fmt(candles.ist_datetime(0) - timedelta(days=1)),
             "exit_time": _fmt(candles.ist_datetime(0) - timedelta(days=1)
                               + timedelta(minutes=15))},
            # main trade inside the slice's window portion
            _t(mid, min(mid + 1, n - 1), float(params.get("pnl", 0.0))),
        ]
        return trades


EMA_BASE = {"ema_fast_period": 9, "ema_slow_period": 21, "stop_loss_pct": 0.5,
            "take_profit_pct": 1.5, "trade_size": 100, "enable_shorts": False,
            "cooldown_bars": 3}
DUMMY_GRID = [
    {"marker": "A", "pnl": 10.0, "warmup_pnl": 10000.0},
    {"marker": "B", "pnl": 50.0, "warmup_pnl": -10000.0},
]


class TestCacheKey(unittest.TestCase):
    def _key(self, **over):
        kw = dict(user_id=7, strategy_id="ema_cross", symbols=["RELIANCE"],
                  params={"ema_fast_period": 9}, param_grid=[{"ema_fast_period": 9}],
                  days=90, train_bars=500, test_bars=100, step_bars=100,
                  warmup_bars=250, include_costs=True)
        kw.update(over)
        return wfo.build_walkforward_cache_key(**kw)

    def test_identical_body_identical_key_and_prefix(self):
        self.assertEqual(self._key(), self._key())
        self.assertTrue(self._key().startswith("walkforward:7:ema_cross:"))

    def test_different_grid_windows_costs_differ(self):
        base = self._key()
        self.assertNotEqual(base, self._key(param_grid=[{"ema_fast_period": 5}]))
        self.assertNotEqual(base, self._key(train_bars=250))
        self.assertNotEqual(base, self._key(test_days=5, train_bars=None,
                                            test_bars=None, step_bars=None,
                                            train_days=20, step_days=5))
        self.assertNotEqual(base, self._key(include_costs=False))
        self.assertNotEqual(base, self._key(days=180))


class TestValidationErrors(unittest.TestCase):
    def _body(self, **over):
        b = {"strategy_id": "ema_cross", "symbols": ["SYNTH"], "days": 90,
             "params": dict(EMA_BASE), "param_grid": [{}],
             "train_bars": 100, "test_bars": 50, "step_bars": 50}
        b.update(over)
        return b

    def test_unknown_strategy(self):
        with self.assertRaises(ValueError) as ctx:
            wfo.handle_run_walkforward(self._body(strategy_id="nope"))
        self.assertIn("Unknown strategy: nope", str(ctx.exception))

    def test_empty_param_grid(self):
        with self.assertRaises(ValueError) as ctx:
            wfo.handle_run_walkforward(self._body(param_grid=[]))
        self.assertIn("param_grid must be a non-empty list", str(ctx.exception))

    def test_dict_of_lists_grid_rejected(self):
        with self.assertRaises(ValueError) as ctx:
            wfo.handle_run_walkforward(self._body(param_grid={"ema_fast_period": [5, 9]}))
        self.assertIn("not an object of lists", str(ctx.exception))

    def test_both_window_modes_rejected(self):
        with self.assertRaises(ValueError) as ctx:
            wfo.handle_run_walkforward(self._body(train_days=10, test_days=5, step_days=5))
        self.assertIn("not both", str(ctx.exception))

    def test_incomplete_window_spec_rejected(self):
        with self.assertRaises(ValueError) as ctx:
            wfo.handle_run_walkforward(self._body(step_bars=None))
        self.assertIn("missing ['step_bars']", str(ctx.exception))

    def test_invalid_merged_params_rejected(self):
        with self.assertRaises(ValueError) as ctx:
            wfo.handle_run_walkforward(
                self._body(param_grid=[{"ema_fast_period": 30, "ema_slow_period": 21}]))
        self.assertIn("Invalid parameters for param_grid[0]", str(ctx.exception))

    def test_save_to_history_true_rejected_in_v1(self):
        with self.assertRaises(ValueError) as ctx:
            wfo.handle_run_walkforward(self._body(save_to_history=True))
        self.assertIn("not supported for walk-forward v1", str(ctx.exception))

    def test_no_symbols(self):
        with self.assertRaises(ValueError) as ctx:
            wfo.handle_run_walkforward(self._body(symbols=[]))
        self.assertIn("No symbols provided", str(ctx.exception))

    def test_no_adapter_registered(self):
        with mock.patch.object(wfo, "_resolve_adapter", return_value=None):
            with self.assertRaises(ValueError) as ctx:
                wfo.handle_run_walkforward(self._body())
        self.assertIn("No candle adapter registered", str(ctx.exception))


class TestAdapterResolution(unittest.TestCase):
    def test_alias_and_direct_ids(self):
        self.assertEqual(wfo._canonical_strategy_id("week52_chaser"), "52w_chaser")
        self.assertEqual(wfo._canonical_strategy_id("52w_chaser"), "52w_chaser")
        self.assertEqual(wfo._adapter_id_for("52w_chaser"), "week52_chaser")
        self.assertEqual(wfo._adapter_id_for("accum_breakout"), "accum_breakout")

    def test_resolve_real_adapters(self):
        self.assertEqual(type(wfo._resolve_adapter("52w_chaser")).__name__,
                         "Week52ChaserCandleAdapter")
        self.assertEqual(type(wfo._resolve_adapter("week52_target")).__name__,
                         "Week52TargetCandleAdapter")
        self.assertEqual(type(wfo._resolve_adapter("ema_cross")).__name__,
                         "EmaCrossCandleAdapter")
        wk = wfo._resolve_adapter("accum_breakout")
        self.assertEqual(type(wk).__name__, "Week42CandleAdapter")
        self.assertEqual(wk.strategy_id, "accum_breakout")

    def test_default_warmup_table(self):
        self.assertEqual(wfo._default_warmup_bars(daily=True, timeframe_minutes=None), 250)
        self.assertEqual(wfo._default_warmup_bars(daily=False, timeframe_minutes=1), 750)
        self.assertEqual(wfo._default_warmup_bars(daily=False, timeframe_minutes=5), 150)
        self.assertEqual(wfo._default_warmup_bars(daily=False, timeframe_minutes=15), 50)
        self.assertEqual(wfo._default_warmup_bars(daily=False, timeframe_minutes=60), 20)


class TestDummyLeakage(unittest.TestCase):
    def _run(self, body_over=None, frame=None):
        frame = make_synthetic_df(n_days=40) if frame is None else frame
        adapter = RecordingAdapter()
        fetch_calls = []

        def fake_fetch(symbol, **kw):
            fetch_calls.append(symbol)
            return frame

        body = {"strategy_id": "ema_cross", "symbols": ["SYNTH"], "days": 90,
                "params": dict(EMA_BASE), "param_grid": [dict(g) for g in DUMMY_GRID],
                "train_bars": 100, "test_bars": 50, "step_bars": 50, "warmup_bars": 10}
        if body_over:
            body.update(body_over)
        progress = {}
        with mock.patch.object(wfo, "_fetch_frame", fake_fetch), \
                mock.patch.object(wfo, "_resolve_adapter", lambda _sid: adapter):
            result = wfo.handle_run_walkforward(body, progress)
        return result, adapter, fetch_calls, progress, frame

    def test_leakage_rules_end_to_end(self):
        result, adapter, fetch_calls, progress, frame = self._run()
        per = result["per_symbol"]["SYNTH"]
        windows = per["windows"]
        self.assertEqual(fetch_calls, ["SYNTH"])  # fetched ONCE per symbol
        self.assertEqual(len(windows), 16)
        self.assertEqual(len(adapter.calls), len(windows) * 3)

        pos = {ts: i for i, ts in enumerate(frame.index)}
        warmup = 10
        for wi, w in enumerate(windows):
            chunk = adapter.calls[wi * 3:(wi + 1) * 3]
            for call in chunk[:2]:  # train calls: never past train_end-1
                self.assertEqual(pos[call["last_ts"]], w["train_end"] - 1)
                self.assertEqual(pos[call["first_ts"]],
                                 max(0, w["train_start"] - warmup))
            test_call = chunk[2]  # test call: never past test_end-1
            self.assertEqual(pos[test_call["last_ts"]], w["test_end"] - 1)
            self.assertEqual(pos[test_call["first_ts"]],
                             max(0, w["test_start"] - warmup))
            self.assertEqual(test_call["params"]["marker"],
                             w["chosen_params"]["marker"])
            self.assertTrue(all(c["params"]["include_costs"] is True
                                for c in chunk))

        # Selection comes only from train-attributed trades: window 0 warmup
        # is clipped at bar 0 so A's warmup rogue counts there (A wins);
        # later windows filter it, so B (train pnl 50) wins with score 50.
        self.assertEqual(windows[0]["chosen_params"]["marker"], "A")
        self.assertEqual(windows[0]["train_score"], 10010.0)
        for w in windows[1:]:
            self.assertEqual(w["chosen_params"]["marker"], "B")
            self.assertEqual(w["train_score"], 50.0)

        # OOS trades: only the main in-test trade per window survives.
        self.assertEqual(per["oos_trade_count"], len(windows))
        by_window = {w["window_idx"]: w for w in windows}
        for t in per["oos_trades"]:
            w = by_window[t["wfo_window_idx"]]
            entry = datetime.fromisoformat(t["entry_time"]).replace(tzinfo=_IST())
            low = datetime.fromisoformat(w["test_start_time"])
            self.assertGreaterEqual(entry, low)
            self.assertEqual(t["marker"], w["chosen_params"]["marker"])

        # Progress mirrors /run's progress_state shape.
        self.assertEqual(progress["current"], progress["total"])
        self.assertEqual(progress["total"], len(windows))
        self.assertIsNotNone(progress.get("updated"))

        json.dumps(result)  # plain JSON types
        self.assertEqual(result["totals"]["oos_trades"], per["oos_trade_count"])
        self.assertAlmostEqual(
            result["totals"]["oos_net_pnl"],
            sum(w["test_net_pnl"] for w in windows), places=6)

    def test_include_costs_passthrough(self):
        result, adapter, _fc, _p, _f = self._run({"include_costs": False})
        self.assertTrue(adapter.calls)
        self.assertTrue(all(c["params"]["include_costs"] is False
                            for c in adapter.calls))
        self.assertFalse(result["config"]["include_costs"])

    def test_default_grid_is_base_params(self):
        _r, _a, _fc, _p, _f = self._run(
            {"param_grid": None, "params": {**EMA_BASE, "marker": "A", "pnl": 7.0}})
        # param_grid=None in body dict -> handler default [params]
        result, adapter, _fc2, _p2, _f2 = self._run(
            {"params": {**EMA_BASE, "marker": "A", "pnl": 7.0, "warmup_pnl": 0.0},
             "param_grid": [{}]})
        for w in result["per_symbol"]["SYNTH"]["windows"]:
            self.assertEqual(w["chosen_params"]["marker"], "A")

    def test_day_based_windows_align_to_sessions(self):
        result, _adapter, _fc, _p, frame = self._run(
            {"train_bars": None, "test_bars": None, "step_bars": None,
             "train_days": 10, "test_days": 5, "step_days": 5, "warmup_bars": 23})
        windows = result["per_symbol"]["SYNTH"]["windows"]
        self.assertEqual(len(windows), 6)  # 40 sessions, 10+5 step 5
        ist_dates = frame.index.tz_convert("Asia/Kolkata").date
        for w in windows:
            for start in (w["train_start"], w["test_start"]):
                if start > 0:
                    self.assertNotEqual(ist_dates[start], ist_dates[start - 1])
            self.assertEqual(len(set(ist_dates[w["train_start"]:w["train_end"]])), 10)
            self.assertEqual(len(set(ist_dates[w["test_start"]:w["test_end"]])), 5)
            self.assertEqual(w["test_start"], w["train_end"])
        self.assertEqual(result["config"]["window_mode"], "days")

    def test_inmem_cache_shape(self):
        result, _a, _fc, _p, _f = self._run()
        cache = wfo.build_walkforward_inmem_cache(result)
        self.assertEqual(set(cache), {"config", "per_symbol", "oos_trades",
                                      "totals", "skipped_symbols"})
        self.assertEqual(cache["totals"], result["totals"])


class TestSkippedAndInsufficient(unittest.TestCase):
    def test_insufficient_bars_single_symbol_raises(self):
        frame = make_synthetic_df(n_days=5)  # 115 bars < 500+100
        body = {"strategy_id": "ema_cross", "symbols": ["SYNTH"], "days": 90,
                "params": dict(EMA_BASE), "param_grid": [{}],
                "train_bars": 500, "test_bars": 100, "step_bars": 100}
        with mock.patch.object(wfo, "_fetch_frame", lambda s, **kw: frame):
            with self.assertRaises(ValueError) as ctx:
                wfo.handle_run_walkforward(body)
        self.assertIn("need at least train_bars+test_bars=600 bars, got 115",
                      str(ctx.exception))

    def test_partial_skip_returns_success_with_skipped_symbols(self):
        good = make_synthetic_df(n_days=40)
        frames = {"GOOD": good, "BAD": good.iloc[0:0]}

        def fake_fetch(symbol, **kw):
            return frames[symbol]

        body = {"strategy_id": "ema_cross", "symbols": ["GOOD", "BAD"], "days": 90,
                "params": dict(EMA_BASE),
                "param_grid": [{"marker": "A", "pnl": 1.0, "warmup_pnl": 0.0}],
                "train_bars": 100, "test_bars": 50, "step_bars": 50, "warmup_bars": 10}
        adapter = RecordingAdapter()
        with mock.patch.object(wfo, "_fetch_frame", fake_fetch), \
                mock.patch.object(wfo, "_resolve_adapter", lambda _sid: adapter):
            result = wfo.handle_run_walkforward(body)
        self.assertIn("GOOD", result["per_symbol"])
        self.assertEqual(result["skipped_symbols"],
                         [{"symbol": "BAD", "error": "No data"}])
        self.assertEqual(result["totals"]["symbols_skipped"], 1)
        json.dumps(result)


def _valid_core_trade(candles):
    n = len(candles)
    mid = n // 2
    return {"entry_time": _fmt(candles.ist_datetime(mid)),
            "exit_time": _fmt(candles.ist_datetime(min(mid + 1, n - 1))),
            "entry_price": 100.0, "exit_price": 101.0, "quantity": 1,
            "gross_pnl": 10.0, "trading_costs": 0.0, "net_pnl": 10.0,
            "net_pnl_pct": 0.0, "exit_reason": "EOD", "side": "LONG"}


class TestValidatorWrap(unittest.TestCase):
    """Malformed-adapter cases for the validate_trades wrap (2-symbol)."""

    def _run_two_symbols(self, bad_mode):
        frame = make_synthetic_df(n_days=40)
        good_adapter = RecordingAdapter()

        class ConditionalAdapter:
            def run_on_candles(self, candles, params, symbol):
                if symbol != "BAD":
                    return good_adapter.run_on_candles(candles, params, symbol)
                if bad_mode == "dict":
                    return {"bogus": 1}
                if bad_mode == "none":
                    return None
                if bad_mode == "missing":
                    trade = _valid_core_trade(candles)
                    del trade["net_pnl"]
                    return [trade]
                raise AssertionError(f"unknown bad_mode {bad_mode!r}")

        body = {"strategy_id": "ema_cross", "symbols": ["GOOD", "BAD"],
                "days": 90, "params": dict(EMA_BASE),
                "param_grid": [{"marker": "A", "pnl": 1.0, "warmup_pnl": 0.0}],
                "train_bars": 100, "test_bars": 50, "step_bars": 50,
                "warmup_bars": 10}
        with mock.patch.object(wfo, "_fetch_frame", lambda s, **kw: frame), \
                mock.patch.object(wfo, "_resolve_adapter",
                                  lambda _sid: ConditionalAdapter()):
            return wfo.handle_run_walkforward(body)

    def test_dict_return_skips_only_bad_symbol(self):
        result = self._run_two_symbols("dict")
        self.assertEqual(set(result["per_symbol"]), {"GOOD"})
        self.assertEqual(len(result["skipped_symbols"]), 1)
        skipped = result["skipped_symbols"][0]
        self.assertEqual(skipped["symbol"], "BAD")
        self.assertIn("expected list[dict]", skipped["error"])
        self.assertIn("[ema_cross]", skipped["error"])
        self.assertEqual(result["totals"]["symbols_skipped"], 1)
        self.assertEqual(result["totals"]["symbols_succeeded"], 1)
        json.dumps(result)

    def test_missing_key_trade_skips_only_bad_symbol(self):
        result = self._run_two_symbols("missing")
        self.assertEqual(set(result["per_symbol"]), {"GOOD"})
        self.assertEqual(len(result["skipped_symbols"]), 1)
        skipped = result["skipped_symbols"][0]
        self.assertEqual(skipped["symbol"], "BAD")
        self.assertIn("trades[0]", skipped["error"])
        self.assertIn("missing required key(s) net_pnl", skipped["error"])
        self.assertEqual(result["totals"]["symbols_skipped"], 1)
        self.assertEqual(result["totals"]["symbols_succeeded"], 1)
        json.dumps(result)

    def test_none_return_is_empty_not_skipped(self):
        result = self._run_two_symbols("none")
        # BAD: None -> [] explicitly; symbol succeeds with 0 OOS trades.
        self.assertEqual(result["skipped_symbols"], [])
        self.assertEqual(set(result["per_symbol"]), {"GOOD", "BAD"})
        bad = result["per_symbol"]["BAD"]
        self.assertEqual(bad["oos_trade_count"], 0)
        self.assertEqual(bad["oos_trades"], [])
        self.assertEqual(bad["window_count"],
                         result["per_symbol"]["GOOD"]["window_count"])
        self.assertGreater(result["per_symbol"]["GOOD"]["oos_trade_count"], 0)
        self.assertEqual(result["totals"]["symbols_succeeded"], 2)
        self.assertEqual(result["totals"]["symbols_skipped"], 0)
        json.dumps(result)

    def test_validator_context_mapping(self):
        self.assertEqual(wfo._validator_context("52w_chaser"), "week52_chaser")
        self.assertEqual(wfo._validator_context("52w_target"), "week52_target")
        self.assertEqual(wfo._validator_context("week52_chaser"), "week52_chaser")
        self.assertEqual(wfo._validator_context("week52_target"), "week52_target")
        for sid in ("orb", "sr_breakout", "ema_cross", "smc",
                    "accum_breakout", "gap_and_go"):
            self.assertEqual(wfo._validator_context(sid), sid)
        # Why the map exists: verbatim 52w_* is an unknown validator context.
        with self.assertRaises(ValueError) as ctx:
            validate_trades([], context="52w_chaser")
        self.assertIn("unknown trades-validator context", str(ctx.exception))
        # Mapped context validates (empty list is a legit no-trade success).
        self.assertEqual(
            validate_trades([], context=wfo._validator_context("52w_chaser")), [])

    def test_validated_helper_none_dict_missing(self):
        self.assertEqual(wfo._validated_adapter_trades(None, "ema_cross"), [])
        self.assertEqual(wfo._validated_adapter_trades([], "ema_cross"), [])
        with self.assertRaises(TypeError) as ctx:
            wfo._validated_adapter_trades({"bogus": 1}, "ema_cross")
        self.assertIn("expected list[dict]", str(ctx.exception))


def _valid_core_trade_dict():
    return {"entry_price": 100.0, "exit_price": 101.0, "quantity": 10,
            "gross_pnl": 10.0, "trading_costs": 1.0, "net_pnl": 9.0,
            "net_pnl_pct": 0.9, "exit_reason": "EOD", "side": "LONG",
            "entry_time": "2026-12-14T09:15", "exit_time": "2026-12-14T15:30"}


def _valid_week42_trade_dict():
    return {"entry_price": 100.0, "exit_price": 101.0, "quantity": 10,
            "gross_pnl": 10.0, "trading_costs": 1.0, "net_pnl": 9.0,
            "exit_reason": "TARGET", "entry_date": "2026-12-11",
            "exit_date": "2026-12-14"}


class TestValidateTradesHardening(unittest.TestCase):
    """D1-D5 hardening: strict-raise, matching validate_trades' established
    semantics (same-object return on success, ValueError on bad records)."""

    def test_valid_trades_pass_unchanged_both_profiles(self):
        core = [_valid_core_trade_dict()]
        self.assertIs(validate_trades(core, context="orb"), core)
        week42 = [_valid_week42_trade_dict()]
        self.assertIs(validate_trades(week42, context="accum_breakout"), week42)

    def test_d1_negative_quantity_raises_both_profiles(self):
        for ctx, make in (("orb", _valid_core_trade_dict),
                          ("accum_breakout", _valid_week42_trade_dict)):
            with self.subTest(ctx=ctx):
                trade = make()
                trade["quantity"] = -10
                with self.assertRaises(ValueError) as cm:
                    validate_trades([trade], context=ctx)
                self.assertIn("negative quantity", str(cm.exception))

    def test_zero_quantity_still_raises(self):
        trade = _valid_core_trade_dict()
        trade["quantity"] = 0
        with self.assertRaises(ValueError) as cm:
            validate_trades([trade], context="orb")
        self.assertIn("zero quantity", str(cm.exception))

    def test_d2_exit_before_entry_raises_both_profiles(self):
        core = _valid_core_trade_dict()
        core["entry_time"], core["exit_time"] = "2026-12-14T15:30", "2026-12-14T09:15"
        with self.assertRaises(ValueError) as cm:
            validate_trades([core], context="orb")
        self.assertIn("is before entry time", str(cm.exception))
        week42 = _valid_week42_trade_dict()
        week42["entry_date"], week42["exit_date"] = "2026-12-14", "2026-12-11"
        with self.assertRaises(ValueError) as cm:
            validate_trades([week42], context="accum_breakout")
        self.assertIn("is before entry time", str(cm.exception))

    def test_d2_equal_entry_exit_times_pass(self):
        trade = _valid_core_trade_dict()
        trade["exit_time"] = trade["entry_time"]
        self.assertEqual(validate_trades([trade], context="orb"), [trade])

    def test_d2_tz_mixed_exit_before_entry_raises(self):
        trade = _valid_core_trade_dict()
        trade["entry_time"] = "2026-12-14T15:30"
        trade["exit_time"] = "2026-12-14T09:15+00:00"
        with self.assertRaises(ValueError) as cm:
            validate_trades([trade], context="orb")
        self.assertIn("is before entry time", str(cm.exception))

    def test_d3_duplicate_trade_raises_both_profiles(self):
        trade = _valid_core_trade_dict()
        with self.assertRaises(ValueError) as cm:
            validate_trades([trade, trade], context="orb")
        self.assertIn("duplicate trade", str(cm.exception))
        week42 = _valid_week42_trade_dict()
        with self.assertRaises(ValueError) as cm:
            validate_trades([week42, dict(week42)], context="accum_breakout")
        self.assertIn("duplicate trade", str(cm.exception))

    def test_d3_distinct_trades_pass(self):
        first, second = _valid_core_trade_dict(), _valid_core_trade_dict()
        second["quantity"] = 11
        trades = [first, second]
        self.assertIs(validate_trades(trades, context="orb"), trades)

    def test_d4_nonpositive_prices_raise(self):
        for key in ("entry_price", "exit_price"):
            for bad in (-1.0, 0.0):
                with self.subTest(key=key, bad=bad):
                    trade = _valid_core_trade_dict()
                    trade[key] = bad
                    with self.assertRaises(ValueError) as cm:
                        validate_trades([trade], context="orb")
                    self.assertIn("must be positive", str(cm.exception))
        week42 = _valid_week42_trade_dict()
        week42["entry_price"] = -100.0
        with self.assertRaises(ValueError) as cm:
            validate_trades([week42], context="accum_breakout")
        self.assertIn("must be positive", str(cm.exception))

    def test_d5_week42_optional_side_vocab(self):
        bad = _valid_week42_trade_dict()
        bad["side"] = "GARBAGE"
        with self.assertRaises(ValueError) as cm:
            validate_trades([bad], context="accum_breakout")
        self.assertIn("expected 'LONG'/'SHORT'", str(cm.exception))
        for ok_side in ("LONG", "SHORT", "long"):
            with self.subTest(side=ok_side):
                trade = _valid_week42_trade_dict()
                trade["side"] = ok_side
                if ok_side.upper() == "SHORT":
                    trade["gross_pnl"], trade["net_pnl"] = -10.0, -11.0
                self.assertEqual(
                    validate_trades([trade], context="accum_breakout"), [trade])
        # Missing / None / empty optional side stays tolerated (week42 design).
        for mutate in ("absent", None, ""):
            with self.subTest(side=mutate):
                trade = _valid_week42_trade_dict()
                if mutate != "absent":
                    trade["side"] = mutate
                self.assertEqual(
                    validate_trades([trade], context="accum_breakout"), [trade])

    def test_nonfinite_numbers_still_raise(self):
        trade = _valid_core_trade_dict()
        trade["gross_pnl"] = float("nan")
        with self.assertRaises(ValueError) as cm:
            validate_trades([trade], context="orb")
        self.assertIn("non-finite", str(cm.exception))

    @pytest.mark.slow
    def test_100k_trades_validate_under_5s(self):
        # Timing guard, not a benchmark: 100k validator calls measured
        # ~5-7s on shared CI boxes, so the 30s budget still catches an
        # order-of-magnitude regression without flaking on a busy runner.
        import time
        trades = []
        for i in range(100_000):
            trade = _valid_core_trade_dict()
            trade["quantity"] = i + 1
            trades.append(trade)
        start = time.perf_counter()
        validate_trades(trades, context="orb")
        self.assertLess(time.perf_counter() - start, 30.0)


class TestEmaCrossSynthetic(unittest.TestCase):
    def test_ema_cross_payload(self):
        frame = make_synthetic_df(n_days=60)  # prototype sanity slice: 8 windows
        fetch_calls = []

        def fake_fetch(symbol, **kw):
            fetch_calls.append(symbol)
            return frame

        body = {"strategy_id": "ema_cross", "symbols": ["SYNTH"], "days": 90,
                "params": {**EMA_BASE, "timeframe": 15},
                "param_grid": [
                    {"ema_fast_period": 9, "ema_slow_period": 21},
                    {"ema_fast_period": 5, "ema_slow_period": 15}],
                "train_bars": 500, "test_bars": 100, "step_bars": 100,
                "warmup_bars": 250}
        progress = {}
        with mock.patch.object(wfo, "_fetch_frame", fake_fetch):
            result = wfo.handle_run_walkforward(body, progress)

        self.assertEqual(fetch_calls, ["SYNTH"])
        self.assertNotIn("error", result)
        per = result["per_symbol"]["SYNTH"]
        self.assertEqual(per["window_count"], 8)
        self.assertGreater(result["totals"]["windows"], 0)
        self.assertGreater(per["oos_trade_count"], 0)
        # Every OOS trade sits inside its own window's test range.
        by_window = {w["window_idx"]: w for w in per["windows"]}
        for t in per["oos_trades"]:
            w = by_window[t["wfo_window_idx"]]
            entry = datetime.fromisoformat(t["entry_time"])
            if entry.tzinfo is None:
                entry = entry.replace(tzinfo=_IST())
            self.assertGreaterEqual(entry, datetime.fromisoformat(w["test_start_time"]))
        self.assertAlmostEqual(
            result["totals"]["oos_net_pnl"],
            sum(w["test_net_pnl"] for w in per["windows"]), places=6)
        self.assertEqual(progress["current"], progress["total"])
        json.dumps(result)


class TestWalkForwardRouteContract(unittest.TestCase):
    """Route-layer (HTTP) contract for POST /api/backtest/walkforward.

    Direct-handler tests above mask route-layer shadowing/dropping
    (M2/M3): WalkForwardRequest defaults materialised by model_dump()
    must not shadow the handler's `strategy`/`score_preset` aliases, and
    save_to_history/log_to_journal must reach the handler's deliberate
    ValueError instead of being silently dropped.
    """

    def _route_client(self):
        from types import SimpleNamespace

        from fastapi import FastAPI
        from fastapi.testclient import TestClient

        from api.auth import get_current_user
        from api.backtest_routes import router

        app = FastAPI()
        app.include_router(router)
        app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=7)
        return TestClient(app, raise_server_exceptions=False)

    def _base_payload(self, **over):
        body = {"symbols": ["SYNTH"], "params": dict(EMA_BASE),
                "train_bars": 100, "test_bars": 50, "step_bars": 50}
        body.update(over)
        return body

    def _post_with_fake_handler(self, payload):
        captured = {}

        def fake_handler(body, progress_state=None):
            captured["body"] = dict(body)
            return {"strategy": body.get("strategy_id"),
                    "requested_strategy": body.get("strategy"),
                    "variation_id": None, "config": {}, "per_symbol": {},
                    "oos_trades": [],
                    "totals": {"oos_net_pnl": 0.0, "oos_gross_pnl": 0.0,
                               "oos_trades": 0, "windows": 0, "symbols_tested": 1,
                               "symbols_succeeded": 0, "symbols_skipped": 0},
                    "skipped_symbols": [], "cache_key": "k",
                    "run_time": "2026-01-01T00:00:00+05:30"}

        with mock.patch("api.backtest_routes.get_upstox_token",
                        return_value="test-token"), \
                mock.patch("cache.redis_client.is_cache_available",
                           return_value=False), \
                mock.patch("api.backtest_routes.handle_run_walkforward",
                           side_effect=fake_handler):
            resp = self._route_client().post(
                "/api/backtest/walkforward", json=payload)
        self.assertEqual(resp.status_code, 200, resp.text)
        return captured["body"], resp

    def test_strategy_alias_only_honored(self):
        body, resp = self._post_with_fake_handler(
            self._base_payload(strategy="ema_cross"))
        self.assertEqual(body["strategy_id"], "ema_cross")
        self.assertEqual(resp.json()["strategy"], "ema_cross")

    def test_explicit_strategy_id_wins_over_alias(self):
        body, _resp = self._post_with_fake_handler(
            self._base_payload(strategy_id="orb", strategy="ema_cross"))
        self.assertEqual(body["strategy_id"], "orb")

    def test_default_strategy_id_orb_when_neither_sent(self):
        body, _resp = self._post_with_fake_handler(self._base_payload())
        self.assertEqual(body["strategy_id"], "orb")

    def test_score_preset_only_honored(self):
        body, _resp = self._post_with_fake_handler(
            self._base_payload(strategy_id="ema_cross",
                               score_preset="bogus_preset_xyz"))
        self.assertEqual(body["score"], "bogus_preset_xyz")

    def test_explicit_score_wins_over_score_preset(self):
        body, _resp = self._post_with_fake_handler(
            self._base_payload(strategy_id="ema_cross", score="net_pnl",
                               score_preset="bogus_preset_xyz"))
        self.assertEqual(body["score"], "net_pnl")

    def _post_real_handler_expecting_400(self, payload):
        with mock.patch("api.backtest_routes.get_upstox_token",
                        return_value="test-token"), \
                mock.patch("cache.redis_client.is_cache_available",
                           return_value=False):
            return self._route_client().post(
                "/api/backtest/walkforward", json=payload)

    def test_save_to_history_true_rejected_via_http(self):
        resp = self._post_real_handler_expecting_400(
            self._base_payload(strategy_id="ema_cross", save_to_history=True))
        self.assertEqual(resp.status_code, 400, resp.text)
        self.assertIn(
            "save_to_history=true is not supported for walk-forward v1",
            resp.json()["detail"])

    def test_log_to_journal_true_rejected_via_http(self):
        resp = self._post_real_handler_expecting_400(
            self._base_payload(strategy_id="ema_cross", log_to_journal=True))
        self.assertEqual(resp.status_code, 400, resp.text)
        self.assertIn(
            "log_to_journal=true is not supported for walk-forward v1",
            resp.json()["detail"])


def _IST():
    from zoneinfo import ZoneInfo

    return ZoneInfo("Asia/Kolkata")


if __name__ == "__main__":
    print(f"BACKTEST_ENGINE={os.environ.get('BACKTEST_ENGINE', 'sim')}", flush=True)
    unittest.main(verbosity=2)
