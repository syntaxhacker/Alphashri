"""Risk:reward, capital/quantity and index points/ticks trade-record contract."""

from datetime import datetime
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
import pytest

from backtest.candle_engine import (
    CandleData,
    INCLUDE_TRADE_METRICS_FLAG,
    LIVE_TRADE_METRICS,
    build_trade_record,
    resolve_adapter_sl_tp,
    resolve_sl_tp_params,
    resolve_trade_context,
)
from backtest.chart_data import format_trade_markers
from backtest.strategies.base import RISK_REWARD_PARAM

IST = ZoneInfo("Asia/Kolkata")
ENTRY = datetime(2026, 2, 10, 9, 30, tzinfo=IST)
EXIT = datetime(2026, 2, 10, 10, 15, tzinfo=IST)

pytestmark = pytest.mark.unit


def _candle_frame(prices=(100.0, 101.0, 102.0)):
    idx = pd.date_range("2026-02-10 09:15", periods=len(prices), freq="1min", tz=IST)
    return pd.DataFrame(
        {
            "open": prices,
            "high": [p + 0.5 for p in prices],
            "low": [p - 0.5 for p in prices],
            "close": prices,
            "volume": [1000.0] * len(prices),
        },
        index=idx,
    )


def _synthetic_trade(params, *, entry=100.0, exit_=102.0, qty=100, side="LONG", sl=99.0, tp=104.0):
    candles = CandleData.from_frame(_candle_frame())
    assert len(candles) == 3
    return build_trade_record(
        entry_price=entry,
        exit_price=exit_,
        entry_time=candles.ist_datetime(0),
        exit_time=candles.ist_datetime(2),
        qty=qty,
        side=side,
        exit_reason="TP",
        sl_price=sl,
        tp_price=tp,
        params={INCLUDE_TRADE_METRICS_FLAG: True, **params},
    )


def test_risk_reward_param_registered_with_presets():
    assert RISK_REWARD_PARAM.key == "risk_reward"
    assert RISK_REWARD_PARAM.default == "1:2"
    assert {"1:1", "1:2", "custom"}.issubset(set(RISK_REWARD_PARAM.options or []))


@pytest.mark.parametrize(
    ("risk_reward", "expected_ratio", "expected_tp"),
    [
        ("1:1", 1.0, 1.0),
        ("1:2", 2.0, 2.0),
        ("1:3", 3.0, 3.0),
        (2.5, 2.5, 2.5),
        ("1:1.5", 1.5, 1.5),
    ],
)
def test_resolve_sl_tp_params_derives_tp_from_risk_reward(risk_reward, expected_ratio, expected_tp):
    resolved = resolve_sl_tp_params({"sl_pct": 1.0, "risk_reward": risk_reward})
    assert resolved["sl_pct"] == pytest.approx(1.0)
    assert resolved["tp_pct"] == pytest.approx(expected_tp)
    assert resolved["take_profit_pct"] == pytest.approx(expected_tp)
    assert resolved["risk_reward_ratio"] == pytest.approx(expected_ratio)


def test_resolve_sl_tp_params_explicit_tp_wins_over_risk_reward():
    resolved = resolve_sl_tp_params(
        {"stop_loss_pct": 1.0, "take_profit_pct": 1.2, "risk_reward": "1:2"}
    )
    assert resolved["sl_pct"] == pytest.approx(1.0)
    assert resolved["tp_pct"] == pytest.approx(1.2)
    assert resolved["risk_reward_ratio"] == pytest.approx(1.2)


def test_resolve_sl_tp_params_custom_mode_keeps_explicit_sl_tp():
    resolved = resolve_sl_tp_params(
        {"sl_pct": 0.5, "tp_pct": 1.75, "risk_reward": "custom"}
    )
    assert resolved["tp_pct"] == pytest.approx(1.75)
    assert resolved["risk_reward_ratio"] == pytest.approx(3.5)
    assert resolve_sl_tp_params({"risk_reward": "custom"}) == {"risk_reward": "custom"}


def test_build_trade_record_enriched_equity_capital_quantity_and_points():
    trade = _synthetic_trade(
        {"capital": 500000, "trade_size": 100, "sl_pct": 1.0, "risk_reward": "1:2"},
        sl=99.0,
        tp=102.0,
        exit_=101.0,
    )
    assert trade["capital"] == 500000.0
    assert trade["quantity"] == 100
    assert trade["instrument_kind"] == "equity"
    assert trade["risk_points"] == pytest.approx(1.0)
    assert trade["reward_points"] == pytest.approx(2.0)
    assert trade["price_points"] == pytest.approx(1.0)
    assert trade["risk_reward"] == pytest.approx(2.0)
    assert trade["sl_pct"] == pytest.approx(1.0)
    assert trade["tp_pct"] == pytest.approx(2.0)
    assert trade["ticks"] is None


def test_build_trade_record_enriched_index_points_and_ticks():
    trade = _synthetic_trade(
        {"symbol": "NIFTY", "capital": 200000, "trade_size": 65,
         "sl_pct": 0.5, "risk_reward": "1:2"},
        entry=25000.0,
        exit_=25100.0,
        qty=65,
        sl=24875.0,
        tp=25250.0,
    )
    assert trade["instrument_kind"] == "index"
    assert trade["tick_size"] == pytest.approx(0.05)
    assert trade["risk_points"] == pytest.approx(125.0)
    assert trade["reward_points"] == pytest.approx(250.0)
    assert trade["price_points"] == pytest.approx(100.0)
    assert trade["ticks"] == pytest.approx(2000.0)
    assert trade["sl_points"] == pytest.approx(125.0)
    assert trade["tp_points"] == pytest.approx(250.0)
    assert trade["sl_ticks"] == pytest.approx(2500.0)
    assert trade["tp_ticks"] == pytest.approx(5000.0)
    assert trade["sl_pct"] == pytest.approx(0.5)
    assert trade["tp_pct"] == pytest.approx(1.0)
    assert trade["quantity"] == 65
    assert trade["points"] == pytest.approx(100.0)
    assert trade["lot_size"] == 65
    assert trade["lots"] == 1.0
    assert trade["symbol"] == "NIFTY"


def test_build_trade_record_risk_based_sizing_updates_quantity_and_pnl():
    trade = _synthetic_trade(
        {"capital": 100000, "risk_based_sizing": True, "risk_per_trade_pct": 1.0,
         "sl_pct": 1.0, "risk_reward": "1:2"},
        entry=100.0,
        exit_=102.0,
        qty=10,
        sl=99.0,
        tp=102.0,
    )
    assert trade["quantity"] == 1000
    assert trade["gross_pnl"] == pytest.approx(2000.0)


def test_chart_data_passthrough_additive_fields_only_when_present():
    enriched = _synthetic_trade(
        {"symbol": "BANKNIFTY", "capital": 100000, "trade_size": 15,
         "sl_pct": 0.5, "risk_reward": "1:1"},
        entry=50000.0,
        exit_=50100.0,
        qty=15,
        sl=49750.0,
        tp=50250.0,
    )
    markers = format_trade_markers([enriched])
    assert len(markers) == 2
    for marker in markers:
        payload = marker["trade"]
        assert payload["capital"] == 100000.0
        assert payload["quantity"] == 15
        assert payload["instrument_kind"] == "index"
        assert payload["risk_points"] == pytest.approx(250.0)
        assert payload["reward_points"] == pytest.approx(250.0)
        assert payload["price_points"] == pytest.approx(100.0)
        assert payload["ticks"] == pytest.approx(2000.0)

    plain = build_trade_record(100.0, 102.0, ENTRY, EXIT, 10, "LONG", "TP")
    assert "capital" not in plain
    assert "risk_points" not in plain
    plain_markers = format_trade_markers([plain])
    assert all("capital" not in m["trade"] for m in plain_markers)
    assert all("risk_points" not in m["trade"] for m in plain_markers)


def test_additive_fields_require_explicit_opt_in_flag():
    trade = build_trade_record(
        entry_price=100.0,
        exit_price=102.0,
        entry_time=ENTRY,
        exit_time=EXIT,
        qty=10,
        side="LONG",
        exit_reason="TP",
        sl_price=99.0,
        tp_price=104.0,
        params={"capital": 100000, "sl_pct": 1.0, "risk_reward": "1:2"},
    )
    assert set(trade) == {
        "entry_price", "exit_price", "entry_time", "exit_time", "quantity",
        "gross_pnl", "gross_pnl_pct", "trading_costs", "net_pnl",
        "net_pnl_pct", "exit_reason", "hold_duration_minutes", "date",
        "side", "sl_price", "tp_price",
    }


@pytest.mark.parametrize(
    ("default_sl", "default_tp"),
    [(1.0, 1.2), (0.5, 1.5)],  # ORB and EMA/SR defaults
)
def test_resolve_adapter_sl_tp_presets_and_custom(default_sl, default_tp):
    assert resolve_adapter_sl_tp({"sl_pct": 1.0, "take_profit_pct": 2.5}, default_sl, default_tp) is None
    assert resolve_adapter_sl_tp({"sl_pct": 1.0, "risk_reward": "1:1"}, default_sl, default_tp) == (1.0, 1.0)
    assert resolve_adapter_sl_tp({"sl_pct": 1.0, "risk_reward": "1:2"}, default_sl, default_tp) == (1.0, 2.0)
    assert resolve_adapter_sl_tp(
        {"sl_pct": 1.0, "take_profit_pct": 3.25, "risk_reward": "custom"},
        default_sl,
        default_tp,
    ) == (1.0, 3.25)
    assert resolve_adapter_sl_tp({"risk_reward": "1:2"}, default_sl, default_tp) == (
        pytest.approx(default_sl), pytest.approx(default_sl * 2)
    )


def test_resolve_trade_context_from_live_preset():
    token = LIVE_TRADE_METRICS.set({
        INCLUDE_TRADE_METRICS_FLAG: True,
        "capital": 250000.0,
        "risk_reward": "1:2",
    })
    try:
        # Wrapper-shaped dict carries its own default TP, which the live preset
        # must override via derived SL × ratio.
        wrapped = {"sl_pct": 1.0, "take_profit_pct": 1.2, "trade_size": 65}
        resolved = resolve_trade_context(wrapped, "NIFTY")
        assert resolved[INCLUDE_TRADE_METRICS_FLAG] is True
        assert resolved["capital"] == 250000.0
        assert resolved["symbol"] == "NIFTY"
        assert "take_profit_pct" not in resolved
        assert resolve_adapter_sl_tp(resolved, 1.0, 1.2) == (1.0, 2.0)
        assert wrapped == {"sl_pct": 1.0, "take_profit_pct": 1.2, "trade_size": 65}
    finally:
        LIVE_TRADE_METRICS.reset(token)


def _orb_frame():
    rows = []
    for t in range(20):
        ts = pd.Timestamp("2026-02-10") + pd.Timedelta(minutes=9 * 60 + 15 + t)
        if t < 15:
            o, h, l, c = 100.0, 100.5, 99.5, 100.0
        elif t == 15:
            o, h, l, c = 100.0, 101.25, 99.75, 101.0
        elif t == 16:
            o, h, l, c = 101.0, 102.75, 100.75, 102.5
        else:
            o, h, l, c = 102.5, 104.25, 102.25, 104.0
        rows.append((ts, float(o), float(h), float(l), float(c), 1000.0))
    idx = pd.DatetimeIndex([r[0] for r in rows], name="ts").tz_localize("Asia/Kolkata")
    return pd.DataFrame(
        {"open": [r[1] for r in rows], "high": [r[2] for r in rows],
         "low": [r[3] for r in rows], "close": [r[4] for r in rows],
         "volume": [r[5] for r in rows]},
        index=idx,
    )


def test_live_shaped_orb_adapter_emits_metrics_and_derived_tp():
    from backtest.adapters.orb import OrbCandleAdapter

    candles = CandleData.from_frame(_orb_frame())
    wrapper_params = {
        "or_minutes": 15,
        "sl_pct": 1.0,
        "tp_pct": 1.2,
        "trade_size": 65,
        "enable_shorts": False,
        "cooldown_bars": 3,
        "breakout_buffer_pct": 0.3,
    }
    plain = OrbCandleAdapter().run_on_candles(candles, wrapper_params, "NIFTY")
    assert len(plain) == 1
    assert plain[0]["tp_price"] == pytest.approx(102.21)
    assert INCLUDE_TRADE_METRICS_FLAG not in plain[0]
    assert "capital" not in plain[0]

    token = LIVE_TRADE_METRICS.set({
        INCLUDE_TRADE_METRICS_FLAG: True,
        "capital": 200000.0,
        "risk_reward": "1:2",
    })
    try:
        live = OrbCandleAdapter().run_on_candles(candles, wrapper_params, "NIFTY")
    finally:
        LIVE_TRADE_METRICS.reset(token)
    assert len(live) == 1
    rec = live[0]
    assert rec["tp_price"] == pytest.approx(103.02)
    assert rec["sl_price"] == pytest.approx(99.99)
    assert rec["capital"] == 200000.0
    assert rec["quantity"] == 65
    assert rec["instrument_kind"] == "index"
    assert rec["symbol"] == "NIFTY"
    assert rec["price_points"] == pytest.approx(3.0)
    assert rec["ticks"] == pytest.approx(60.0)
    assert rec["risk_points"] == pytest.approx(1.01)
    assert rec["reward_points"] == pytest.approx(2.02)
    assert rec["tp_pct"] == pytest.approx(2.0)
    markers = format_trade_markers([rec])
    assert all(m["trade"]["capital"] == 200000.0 for m in markers)
    assert all(m["trade"]["instrument_kind"] == "index" for m in markers)
    assert all(m["trade"]["ticks"] == pytest.approx(60.0) for m in markers)


def test_handle_run_backtest_sets_live_metrics_context(monkeypatch):
    import backtest.api as backtest_api

    seen = {}

    class _FakeStrategy:
        def validate_params(self, params):
            return []

        def run(self, symbols, days, params, progress_callback=None):
            seen["context"] = dict(LIVE_TRADE_METRICS.get() or {})
            seen["params"] = dict(params)
            return {
                "results": [], "totals": {}, "chart_data": {},
                "candles": {}, "skipped_stocks": [],
            }

    monkeypatch.setattr("backtest.strategies.get_strategy", lambda _id: _FakeStrategy)
    result = backtest_api.handle_run_backtest({
        "strategy": "orb", "symbols": ["NIFTY"], "days": 5,
        "params": {"capital": 150000, "risk_reward": "1:2"},
    })
    assert "error" not in result
    assert seen["params"][INCLUDE_TRADE_METRICS_FLAG] is True
    assert seen["context"][INCLUDE_TRADE_METRICS_FLAG] is True
    assert seen["context"]["capital"] == 150000
    assert seen["context"]["risk_reward"] == "1:2"
    assert LIVE_TRADE_METRICS.get() is None


def test_allows_equal_sl_tp_only_for_one_to_one_preset():
    from backtest.candle_engine import allows_equal_sl_tp

    assert allows_equal_sl_tp({"risk_reward": "1:1"}) is True
    assert allows_equal_sl_tp({"risk_reward": 1.0}) is True
    assert allows_equal_sl_tp({"risk_reward": "1:2"}) is False
    assert allows_equal_sl_tp({"risk_reward": "custom"}) is False
    assert allows_equal_sl_tp({"sl_pct": 1.0, "take_profit_pct": 1.0}) is False
    assert allows_equal_sl_tp({"risk_reward": "bogus"}) is False
    assert allows_equal_sl_tp({}) is False


@pytest.mark.parametrize("strategy_id", ["ema_cross", "orb", "sr_breakout"])
def test_one_to_one_preset_passes_validation_and_derives_equal_tp(strategy_id):
    from backtest.strategies import get_strategy

    strategy = get_strategy(strategy_id)()
    sl_key = "sl_pct" if strategy_id == "orb" else "stop_loss_pct"
    params = {sl_key: 1.0, "take_profit_pct": 1.0, "risk_reward": "1:1"}
    assert strategy.validate_params(params) == []
    derived = resolve_sl_tp_params({"sl_pct": 1.0, "risk_reward": "1:1"})
    assert derived["tp_pct"] == pytest.approx(1.0)
    assert derived["take_profit_pct"] == pytest.approx(1.0)


@pytest.mark.parametrize("strategy_id", ["ema_cross", "orb", "sr_breakout"])
def test_legacy_equal_sl_tp_without_risk_reward_is_rejected(strategy_id):
    from backtest.strategies import get_strategy

    strategy = get_strategy(strategy_id)()
    sl_key = "sl_pct" if strategy_id == "orb" else "stop_loss_pct"
    params = {sl_key: 1.0, "take_profit_pct": 1.0}
    assert "Stop Loss must be less than Take Profit" in strategy.validate_params(params)
