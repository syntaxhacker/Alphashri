"""Stage 1 generic backtest pipeline: spec derivation, adapter parity, honest failures."""

import numpy as np
import pandas as pd
import pytest

from backtest import generic
from backtest.adapters import (
    DAILY_EMA_CROSS_ID,
    WEEK42_STRATEGY_IDS,
    profile_for_context,
)
from backtest.adapters.ema_cross import EmaCrossCandleAdapter
from backtest.adapters.ema_cross_daily import EmaCrossDailyCandleAdapter
from backtest.candle_engine import CandleData
from backtest.stats import compute_stats
from backtest.strategies import STRATEGIES
from backtest.utils import normalize_ohlcv_utc

pytestmark = pytest.mark.unit

SYMBOL = "SYNTH"
TOKEN = "test-token"


def _ema_cross_frame():
    rng = np.random.default_rng(7)
    rows = []
    sessions = [
        ("2026-01-05",
         [(0, 102.0), (20, 97.0), (35, 104.0), (50, 99.0), (62, 100.5), (69, 101.0)],
         101.13, [130.0, 60.0, 130.0]),
        ("2026-01-06",
         [(0, 100.0), (15, 95.0), (30, 101.0), (40, 97.0), (55, 93.0), (69, 96.0)],
         96.42, [130.0, 60.0, 130.0]),
        ("2026-01-07",
         [(0, 104.0), (18, 99.0), (28, 103.0), (38, 99.0), (50, 97.0), (60, 97.5), (69, 97.8)],
         98.11, [130.0, 60.0, 130.0]),
    ]
    for date_str, waypoints, eod_first, pre in sessions:
        xs, ys = zip(*waypoints)
        closes = np.round(np.interp(np.arange(70), xs, ys) + rng.normal(0.0, 0.05, size=70), 2)
        eligible = pd.date_range(f"{date_str} 09:15", periods=70, freq="5min", tz="Asia/Kolkata")
        pre_idx = pd.date_range(f"{date_str} 09:00", periods=3, freq="5min", tz="Asia/Kolkata")
        eod_idx = pd.date_range(f"{date_str} 14:45", periods=4, freq="5min", tz="Asia/Kolkata")
        eod_prices = [eod_first, round(eod_first + 0.31, 2), round(eod_first + 0.62, 2), round(eod_first + 0.93, 2)]
        for ts, c in zip(pre_idx, pre):
            rows.append((ts, float(c)))
        for ts, c in zip(eligible, closes):
            rows.append((ts, float(c)))
        for ts, c in zip(eod_idx, eod_prices):
            rows.append((ts, float(c)))
    index_ist = pd.DatetimeIndex([r[0] for r in rows])
    closes = np.array([r[1] for r in rows], dtype=float)
    opens = np.round(closes - 0.07, 2)
    highs = np.round(np.maximum(opens, closes) + 0.12, 2)
    lows = np.round(np.minimum(opens, closes) - 0.12, 2)
    vols = (1000 + rng.integers(0, 500, size=len(rows))).tolist()
    return pd.DataFrame(
        {"open": opens, "high": highs, "low": lows, "close": closes, "volume": vols},
        index=index_ist.tz_convert("UTC"),
    )


def _orb_frame():
    rows = []
    for day_idx, date_str in enumerate(["2024-01-15", "2024-01-16", "2024-01-17"]):
        prev_close = 100.0
        for t in range(0, 376):
            close, hi_off, lo_off = 100.0, 0.5, 0.5
            if t >= 15:
                close, hi_off, lo_off = 100.0, 0.25, 0.25
            if day_idx == 0 and t == 15:
                close, hi_off, lo_off = 101.0, 0.25, 0.25
            elif day_idx == 0 and t == 16:
                close, hi_off, lo_off = 101.5, 0.25, 0.25
            elif day_idx == 0 and t == 17:
                close, hi_off, lo_off = 102.5, 0.25, 1.0
            elif day_idx == 0 and t >= 18:
                close, hi_off, lo_off = 100.0, 0.25, 0.25
            elif day_idx == 1 and t == 15:
                close, hi_off, lo_off = 101.0, 0.25, 0.25
            elif day_idx == 1 and t == 16:
                close, hi_off, lo_off = 100.5, 0.5, 0.5
            elif day_idx == 1 and t == 17:
                close, hi_off, lo_off = 99.5, 0.5, 0.25
            elif day_idx == 1 and t >= 18:
                close, hi_off, lo_off = 99.5, 0.25, 0.25
            elif day_idx == 2 and t == 15:
                close, hi_off, lo_off = 101.0, 0.25, 0.25
            elif day_idx == 2 and t >= 16:
                close, hi_off, lo_off = 101.5, 0.25, 0.75
            o = prev_close
            h, l = max(o, close) + hi_off, min(o, close) - lo_off
            if t < 15:
                h, l = 100.5, 99.5
            ts = pd.Timestamp(date_str) + pd.Timedelta(minutes=9 * 60 + 15 + t)
            rows.append((ts, o, h, l, close, 1000))
            prev_close = close
    df = pd.DataFrame(rows, columns=["ts", "open", "high", "low", "close", "volume"])
    df = df.set_index("ts").sort_index()
    df.index = df.index.tz_localize("Asia/Kolkata").tz_convert("UTC")
    return df


def _sr_frame():
    rows = []
    for date_str in ["2024-02-01", "2024-02-02", "2024-02-05"]:
        for t in range(0, 376):
            ts = pd.Timestamp(date_str) + pd.Timedelta(minutes=9 * 60 + 15 + t)
            if t < 15:
                c = 100.0
            elif t == 15:
                c = 102.0
            elif t < 22:
                c = 102.0 + (t - 15) * 0.35
            elif t < 40:
                c = 104.5 - (t - 22) * 0.4
            else:
                c = 97.5
            o = c - 0.05
            rows.append((ts, o, c + 0.1, c - 0.1, c, 1000))
    df = pd.DataFrame(rows, columns=["ts", "open", "high", "low", "close", "volume"])
    df = df.set_index("ts").sort_index()
    df.index = df.index.tz_localize("Asia/Kolkata").tz_convert("UTC")
    return df


def _daily_frame():
    idx = pd.bdate_range("2023-01-02", periods=180, tz="UTC")
    closes = np.round(100.0 + 12.0 * np.sin(np.arange(180) / 8.0) + 0.08 * np.arange(180), 2)
    opens = np.round(closes - 0.4, 2)
    highs = np.round(np.maximum(opens, closes) + 1.1, 2)
    lows = np.round(np.minimum(opens, closes) - 1.1, 2)
    return pd.DataFrame(
        {"open": opens, "high": highs, "low": lows, "close": closes, "volume": 10000},
        index=idx,
    )


class _FakeClient:
    def __init__(self, minute_1=None, minute_5=None, daily=None):
        self.frames = {"1": minute_1, "5": minute_5, "days": daily}
        self.calls = []

    def fetch_historical_data_v3(self, symbol=None, unit=None, interval=None, **kw):
        self.calls.append((symbol, unit, interval, kw.get("from_date"), kw.get("to_date")))
        key = "days" if unit == "days" else str(interval)
        df = self.frames.get(key)
        return None if df is None else df.copy()

    def fetch_intraday_data_v3(self, symbol=None, interval=None, **kw):
        return pd.DataFrame(
            columns=["open", "high", "low", "close", "volume"],
            index=pd.DatetimeIndex([], tz="UTC"),
        )


@pytest.fixture()
def fake_client(monkeypatch):
    client = _FakeClient(
        minute_1=_orb_frame(),
        minute_5=_ema_cross_frame(),
        daily=_daily_frame(),
    )
    monkeypatch.setattr("backtest.utils.get_upstox_client_from_db", lambda *a, **kw: (client, None))
    monkeypatch.setattr("backtest.utils.get_upstox_client_with_token", lambda *a, **kw: (client, None))
    return client


def test_spec_for_all_strategies():
    assert len(STRATEGIES) == 21
    for strategy_id in STRATEGIES:
        spec = generic.spec_for(strategy_id)
        assert isinstance(spec, generic.StrategySpec)
        assert spec.strategy_id == strategy_id
        assert spec.adapter_id == strategy_id
        assert spec.fetch_unit in ("minutes", "days")
        assert spec.fetch_interval > 0
        assert spec.lookback_extra_days >= 0
        assert spec.warmup_days >= 0
        assert spec.include_intraday == (not spec.is_daily and spec.data_source == "upstox")
        assert profile_for_context(spec.validator_context)
        assert isinstance(spec.supports_walkforward, bool)


def test_spec_for_daily_and_week42_flags():
    assert generic.spec_for(DAILY_EMA_CROSS_ID).is_daily is True
    assert generic.spec_for(DAILY_EMA_CROSS_ID).fetch_unit == "days"
    assert generic.spec_for(DAILY_EMA_CROSS_ID).include_intraday is False
    assert generic.spec_for("ema_cross").is_daily is False
    assert generic.spec_for("pattern_trade").no_candle_data is True
    assert generic.spec_for("orb").pass_days_to_adapter is True
    for strategy_id in WEEK42_STRATEGY_IDS:
        spec = generic.spec_for(strategy_id)
        assert spec.is_daily is True
        assert spec.dispatch_method == "run_symbol_result"
        assert spec.data_source == "week42"
        assert spec.validator_context == strategy_id
        assert spec.supports_walkforward is True


@pytest.mark.parametrize(
    "strategy_id,params,frame_key,frame_builder",
    [
        ("ema_cross", {
            "ema_fast_period": 9, "ema_slow_period": 21,
            "stop_loss_pct": 1.0, "take_profit_pct": 2.0,
            "trade_size": 100, "timeframe": 5, "include_costs": True,
            "enable_shorts": True, "cooldown_bars": 3,
            "min_day_return_pct": 0.0, "exit_on_reverse_cross": False,
            "trail_arm_pct": 0.2, "trail_giveback_pct": 0.1,
        }, "5", None),
        ("orb", {
            "or_minutes": 15, "sl_pct": 1.0, "take_profit_pct": 1.2,
            "trade_size": 100, "timeframe": "1", "include_costs": True,
            "enable_shorts": False, "cooldown_bars": 3,
            "breakout_buffer_pct": 0.3,
        }, "1", None),
        ("sr_breakout", {
            "pivot_type": "classic", "breakout_buffer_pct": 0.1,
            "stop_loss_pct": 0.5, "take_profit_pct": 1.5,
            "trade_size": 100, "timeframe": "1", "include_costs": True,
            "enable_shorts": False, "cooldown_bars": 3,
        }, "1", _sr_frame),
        (DAILY_EMA_CROSS_ID, {}, "days", None),
    ],
)
def test_generic_matches_direct_adapter_trade_list(fake_client, strategy_id, params, frame_key, frame_builder):
    if frame_builder is not None:
        fake_client.frames[frame_key] = frame_builder()
    spec = generic.spec_for(strategy_id)
    cls = STRATEGIES[strategy_id]
    resolved = generic._resolve_params(spec, cls, params, SYMBOL)
    frame = normalize_ohlcv_utc(fake_client.frames[frame_key])
    candles = CandleData.from_frame(frame)
    if strategy_id == "ema_cross":
        adapter = EmaCrossCandleAdapter()
    elif strategy_id == DAILY_EMA_CROSS_ID:
        adapter = EmaCrossDailyCandleAdapter()
    else:
        adapter = generic.get_adapter(spec.adapter_id)
    kwargs = {"days": 30} if spec.pass_days_to_adapter else {}
    expected = adapter.run_on_candles(candles, resolved, SYMBOL, **kwargs)
    assert expected, "synthetic fixture must produce at least one trade"

    out = generic.run_single_stock_generic((strategy_id, SYMBOL, params, 30, TOKEN))

    assert out["success"] is True, out
    assert out["trade_list"] == expected
    assert out["trades"] == len(expected)
    stats = compute_stats(expected, include_costs=bool(resolved.get("include_costs", True)))
    assert out["stats"] == stats
    assert out["result"]["net_pnl"] == stats["net_pnl"]
    assert out["result"]["win_rate"] == round(stats["win_rate"], 1)
    assert out["candles"]["close"]
    assert out["config"]["strategy"] == strategy_id
    assert out["run_time"]


def test_resolve_params_honours_live_trade_metrics_context():
    token = generic.LIVE_TRADE_METRICS.set({
        generic.INCLUDE_TRADE_METRICS_FLAG: True,
        "capital": 250000.0,
    })
    try:
        spec = generic.spec_for("ema_cross")
        resolved = generic._resolve_params(spec, STRATEGIES["ema_cross"], {}, SYMBOL)
        assert resolved[generic.INCLUDE_TRADE_METRICS_FLAG] is True
        assert resolved["capital"] == 250000.0
        assert resolved["symbol"] == SYMBOL
    finally:
        generic.LIVE_TRADE_METRICS.reset(token)


def test_invalid_strategy_id_returns_honest_failure():
    out = generic.run_single_stock_generic(("no_such_strategy", SYMBOL, {}, 30, None))
    assert out["success"] is False
    assert "no_such_strategy" in out["error"]
    assert out.get("trade_list", []) == []


def test_missing_data_returns_honest_failure(monkeypatch):
    client = _FakeClient()
    monkeypatch.setattr("backtest.utils.get_upstox_client_from_db", lambda *a, **kw: (client, None))
    monkeypatch.setattr("backtest.utils.get_upstox_client_with_token", lambda *a, **kw: (client, None))
    out = generic.run_single_stock_generic(("ema_cross", SYMBOL, {}, 30, TOKEN))
    assert out["success"] is False
    assert out["error"] == "No data"
    assert out.get("trade_list", []) == []


def _recent_daily_frame():
    closes = [100.0] * 25 + [100.0 + 12.0 * i / 15 for i in range(1, 16)]
    closes += [112.0, 111.0, 110.0, 108.0, 107.0, 106.0] + [106.0] * 20
    opens = [100.0] + closes[:-1]
    highs = [112.0] + [max(o, c) * 1.003 for o, c in zip(opens[1:], closes[1:])]
    lows = [min(o, c) * 0.997 for o, c in zip(opens, closes)]
    idx = pd.bdate_range("2026-12-24", periods=len(closes), freq="B", tz="UTC")
    return pd.DataFrame(
        {"open": opens, "high": highs, "low": lows, "close": closes, "volume": 100000},
        index=idx,
    )


@pytest.mark.parametrize(
    "strategy_id,module_name,frame_key,params,expected_result_keys",
    [
        (
            "ema_cross", "backtest.strategies.ema_cross", "5",
            {"enable_shorts": True, "min_day_return_pct": 0.0},
            {"tp_exits", "sl_exits", "eod_exits", "trail_exits"},
        ),
        (
            DAILY_EMA_CROSS_ID, "backtest.strategies.ema_cross_daily", "days",
            {},
            {"tp_exits", "sl_exits", "trail_exits", "reverse_cross_exits", "max_hold_exits"},
        ),
        (
            "52w_target", "backtest.strategies.week52_target", "recent",
            {},
            {
                "symbol", "trades", "wins", "losses", "win_rate", "gross_pnl",
                "total_costs", "net_pnl", "pf", "trailing_exits", "sl_exits",
                "max_hold_exits",
            },
        ),
    ],
)
def test_migrated_wrappers_delegate_to_generic_with_bespoke_hooks(
    monkeypatch, fake_client, strategy_id, module_name, frame_key, params, expected_result_keys
):
    import importlib

    module = importlib.import_module(module_name)
    if frame_key == "recent":
        fake_client.frames["days"] = _recent_daily_frame()
    seen = []
    orig = generic.run_single_stock_generic

    def spy(args):
        seen.append(args[0])
        return orig(args)

    monkeypatch.setattr(generic, "run_single_stock_generic", spy)
    worker = {
        "ema_cross": lambda: module.run_single_stock_backtest((SYMBOL, params, 30, TOKEN)),
        DAILY_EMA_CROSS_ID: lambda: module.run_single_stock_daily_backtest((SYMBOL, params, 30, TOKEN)),
        "52w_target": lambda: module.run_single_stock_week52_target((SYMBOL, params, 30, TOKEN)),
    }[strategy_id]
    out = worker()

    assert seen == [strategy_id]
    assert out["success"] is True, out
    assert set(out) == {"symbol", "success", "trades", "result", "candles", "trade_list"}
    assert out["trade_list"]
    assert out["result"] is not None
    direct = orig((strategy_id, SYMBOL, params, 30, TOKEN))
    assert out["trade_list"] == direct["trade_list"]
    if strategy_id == "52w_target":
        assert set(out["result"]) == expected_result_keys
        assert out["result"]["win_rate"] == round(direct["stats"]["win_rate"], 2)
    else:
        assert expected_result_keys <= set(out["result"])
        if strategy_id == DAILY_EMA_CROSS_ID:
            assert "eod_exits" not in out["result"]
    assert out["candles"] == direct["candles"]


def test_chaser_remains_intact_because_generic_validate_params_rejects_cooldown(monkeypatch, fake_client):
    from backtest.strategies import week52_chaser

    fake_client.frames["days"] = _recent_daily_frame()
    params = {"cooldown_days": 1, "include_costs": True}
    generic_out = generic.run_single_stock_generic(("52w_chaser", SYMBOL, params, 30, TOKEN))
    assert generic_out["success"] is False
    assert "Cooldown Days" in generic_out["error"]

    wrapper_out = week52_chaser.run_single_stock_backtest((SYMBOL, params, 30, TOKEN))
    assert wrapper_out["success"] is True, wrapper_out
    assert {"symbol", "success", "trades", "result", "candles"} <= set(wrapper_out)
    assert "config" not in wrapper_out and "run_time" not in wrapper_out


def test_generic_backtest_runner_runs_symbol_list(fake_client):
    params = {
        "ema_fast_period": 9, "ema_slow_period": 21,
        "stop_loss_pct": 1.0, "take_profit_pct": 2.0,
        "min_day_return_pct": 0.0, "enable_shorts": True,
        "timeframe": 5,
    }
    runner = generic.GenericBacktestRunner("ema_cross")
    out = runner.run_backtests([SYMBOL, "SYNTH2"], 30, params, use_parallel=False)
    assert out["strategy"] == "ema_cross"
    assert len(out["results"]) == 2
    assert out["totals"]["trades"] == 2 * out["results"][0]["trades"] > 0
    assert out["skipped_stocks"] == []
    assert set(out["chart_data"]) == {SYMBOL, "SYNTH2"}


def _smc_frame():
    rows = (
        [(100.0, 100.5, 99.5, 100.0)] * 6
        + [(100.0, 101.0, 99.0, 100.5), (100.0, 100.8, 99.2, 100.0)]
        + [(105.0, 110.0, 104.0, 109.0), (115.0, 120.0, 114.0, 119.0)]
    )
    return pd.DataFrame(
        [(o, h, l, c, 1000) for o, h, l, c in rows],
        columns=["open", "high", "low", "close", "volume"],
        index=pd.date_range("2026-01-05T03:45:00Z", periods=len(rows), freq="1min", tz="UTC"),
    )


MIGRATED_CASES = [
    (
        "orb", "1",
        {"or_minutes": 15, "sl_pct": 1.0, "take_profit_pct": 1.2,
         "trade_size": 100, "timeframe": "1", "include_costs": True,
         "enable_shorts": False, "cooldown_bars": 3, "breakout_buffer_pct": 0.3},
        None,
    ),
    (
        "sr_breakout", "1",
        {"pivot_type": "classic", "breakout_buffer_pct": 0.1,
         "stop_loss_pct": 0.5, "take_profit_pct": 1.5,
         "trade_size": 100, "timeframe": "1", "include_costs": True,
         "enable_shorts": False, "cooldown_bars": 3},
        _sr_frame,
    ),
    (
        "smc", "1",
        {"timeframe": "1", "swing_lookback": 5, "min_rr": 1.5,
         "risk_reward": 2.0, "trade_size": 1},
        _smc_frame,
    ),
]


@pytest.mark.parametrize("strategy_id,frame_key,params,frame_builder", MIGRATED_CASES)
def test_migrated_wrappers_match_generic_byte_for_byte(
    fake_client, monkeypatch, strategy_id, frame_key, params, frame_builder
):
    if frame_builder is not None:
        fake_client.frames[frame_key] = frame_builder()
    spec = generic.spec_for(strategy_id)
    assert spec.result_extras_hook is not None
    assert spec.candle_payload_hook is generic._raw_index_candle_payload
    assert spec.preflight_hook is generic._PREFLIGHT_HOOKS.get(strategy_id)

    calls = []
    original = generic.run_single_stock_generic

    def spy(args):
        calls.append(args)
        return original(args)

    monkeypatch.setattr(generic, "run_single_stock_generic", spy)
    import importlib

    wrapper_fn = importlib.import_module(f"backtest.strategies.{strategy_id}").run_single_stock_backtest
    generic_out = original((strategy_id, SYMBOL, params, 30, TOKEN))
    wrapper_out = wrapper_fn((SYMBOL, dict(params), 30, TOKEN))

    assert calls == [(strategy_id, SYMBOL, params, 30, TOKEN)]
    assert generic_out["success"] is True, generic_out
    assert set(wrapper_out) == {"symbol", "success", "trades", "result", "candles", "trade_list"}
    for key in wrapper_out:
        assert wrapper_out[key] == generic_out[key]
    assert wrapper_out["trade_list"]
    assert wrapper_out["result"]["net_pnl"] == generic_out["stats"]["net_pnl"]
    if strategy_id in ("orb", "sr_breakout"):
        assert set(wrapper_out["result"]) == {
            "symbol", "trades", "wins", "losses", "win_rate", "gross_pnl",
            "total_costs", "net_pnl", "pf", "profit_factor",
            "tp_exits", "sl_exits", "eod_exits",
        }
    else:
        assert set(wrapper_out["result"]) == {
            "symbol", "trades", "wins", "losses", "win_rate", "gross_pnl",
            "total_costs", "net_pnl", "pf", "profit_factor",
        }


def test_migrated_candle_payload_preserves_original_index_labels(fake_client):
    ist_frame = _orb_frame()
    ist_frame.index = ist_frame.index.tz_convert("Asia/Kolkata")
    fake_client.frames["1"] = ist_frame
    params = MIGRATED_CASES[0][2]

    out = generic.run_single_stock_generic(("orb", SYMBOL, params, 30, TOKEN))
    assert out["success"] is True, out
    assert out["candles"]["index"][0] == "2024-01-15T09:15:00"
    assert len(out["candles"]["index"]) == len(out["candles"]["close"])
    entries = [t["entry_time"] for t in out["trade_list"]]
    assert all(entries[0][:10] <= t[:10] <= out["candles"]["index"][-1][:10] for t in entries)


def test_orb_generic_honours_cooldown_minutes_and_legacy_tp_pct(fake_client):
    fake_client.frames["1"] = _orb_frame()
    params = {
        "or_minutes": 15, "sl_pct": 1.0, "tp_pct": 1.2, "take_profit_pct": None,
        "trade_size": 100, "timeframe": "1", "enable_shorts": False,
        "cooldown_minutes": 10, "breakout_buffer_pct": 0.3,
    }
    out = generic.run_single_stock_generic(("orb", SYMBOL, params, 30, TOKEN))
    assert out["success"] is True, out
    resolved = out["config"]["params"]
    assert resolved["cooldown_bars"] == 10
    assert resolved["take_profit_pct"] == 1.2
    assert out["trade_list"] == generic.get_adapter("orb").run_on_candles(
        CandleData.from_frame(normalize_ohlcv_utc(fake_client.frames["1"])), resolved, SYMBOL, days=30
    )


def test_smc_generic_preflight_preserves_wrapper_error(fake_client):
    fake_client.frames["1"] = _smc_frame()
    params = {"timeframe": "1", "swing_lookback": 20, "min_rr": 1.5,
              "risk_reward": 2.0, "trade_size": 1}
    out = generic.run_single_stock_generic(("smc", SYMBOL, params, 30, TOKEN))
    assert out["success"] is False
    assert out["error"] == (
        "Insufficient bars for SMC: 1m candles give at most 10 bars per IST session "
        "but swing_lookback=20 needs 22 (swing_lookback + 2); "
        "use a smaller swing lookback or timeframe"
    )

