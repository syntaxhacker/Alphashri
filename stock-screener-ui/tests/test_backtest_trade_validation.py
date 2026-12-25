"""P0 regression tests for validate_trades / build_trade_record guards."""

from datetime import datetime, timedelta

import pytest

from backtest.adapters import validate_trades
from backtest.candle_engine import INCLUDE_TRADE_METRICS_FLAG, build_trade_record

pytestmark = pytest.mark.unit

ENTRY = datetime(2026, 1, 5, 9, 15)
EXIT = ENTRY + timedelta(minutes=5)


def _trade(**overrides):
    trade = {
        "entry_price": 100.0,
        "exit_price": 102.0,
        "quantity": 10,
        "gross_pnl": 20.0,
        "trading_costs": 1.0,
        "net_pnl": 19.0,
        "net_pnl_pct": 1.9,
        "exit_reason": "TP",
        "side": "LONG",
        "entry_time": "2026-01-05T09:15",
        "exit_time": "2026-01-05T09:20",
        "capital": 100000.0,
        "points": 2.0,
        "price_points": 2.0,
        "ticks": 2.0,
        "risk_points": 1.0,
        "reward_points": 2.0,
        "sl_points": 1.0,
        "tp_points": 2.0,
        "lots": 1.0,
        "risk_reward": 2.0,
    }
    trade.update(overrides)
    return trade


def test_valid_trade_with_additive_metrics_passes():
    trades = [_trade()]
    assert validate_trades(trades, context="orb") is trades


@pytest.mark.parametrize("bad", [float("nan"), float("inf"), -float("inf")])
def test_non_finite_capital_rejected(bad):
    with pytest.raises(ValueError, match="non-finite"):
        validate_trades([_trade(capital=bad)], context="orb")


@pytest.mark.parametrize("bad", [0, -1.0])
def test_non_positive_capital_rejected(bad):
    with pytest.raises(ValueError, match="capital"):
        validate_trades([_trade(capital=bad)], context="orb")


@pytest.mark.parametrize("key", [
    "points", "ticks", "price_points", "risk_points",
    "reward_points", "sl_points", "tp_points",
])
@pytest.mark.parametrize("bad", [float("nan"), float("inf")])
def test_non_finite_additive_metrics_rejected(key, bad):
    with pytest.raises(ValueError, match="non-finite"):
        validate_trades([_trade(**{key: bad})], context="orb")


@pytest.mark.parametrize("bad", [-0.1, -2.0])
def test_negative_ticks_rejected(bad):
    with pytest.raises(ValueError, match="ticks"):
        validate_trades([_trade(ticks=bad)], context="orb")


@pytest.mark.parametrize("key", ["risk_reward", "lots"])
@pytest.mark.parametrize("bad", [0, -1.0])
def test_non_positive_risk_reward_and_lots_rejected(key, bad):
    with pytest.raises(ValueError, match=key):
        validate_trades([_trade(**{key: bad})], context="orb")


def test_optional_additive_metrics_none_or_absent_allowed():
    trade = _trade()
    for key in ("capital", "points", "ticks", "price_points", "risk_points",
                "reward_points", "lots", "risk_reward", "sl_points", "tp_points"):
        trade[key] = None
    assert validate_trades([trade], context="orb") is not None
    for key in list(trade):
        if key in ("capital", "points", "ticks", "price_points", "risk_points",
                   "reward_points", "lots", "risk_reward", "sl_points", "tp_points"):
            del trade[key]
    assert validate_trades([trade], context="orb") is not None


@pytest.mark.parametrize("side,entry,exit_,gross", [
    ("LONG", 100.0, 102.0, -20.0),
    ("SHORT", 100.0, 102.0, 20.0),
])
def test_gross_pnl_sign_contradiction_rejected(side, entry, exit_, gross):
    move = (exit_ - entry) if side == "LONG" else (entry - exit_)
    expected = move * 10
    trade = _trade(
        side=side, entry_price=entry, exit_price=exit_,
        gross_pnl=gross, net_pnl=round(gross - 1.0, 2),
    )
    assert expected != 0
    with pytest.raises(ValueError, match="gross_pnl"):
        validate_trades([trade], context="orb")


def test_small_positive_gross_with_higher_costs_and_negative_net_passes():
    trade = _trade(exit_price=100.2, gross_pnl=2.0, trading_costs=5.0, net_pnl=-3.0)
    assert validate_trades([trade], context="orb") is not None


def test_zero_move_flat_eod_trade_passes():
    trade = _trade(
        exit_price=100.0, gross_pnl=0.0, trading_costs=0.0, net_pnl=0.0,
        net_pnl_pct=0.0, points=0.0, price_points=0.0, ticks=0.0,
    )
    assert validate_trades([trade], context="orb") is not None


@pytest.mark.parametrize("key", ["gross_pnl", "net_pnl", "trading_costs"])
def test_non_finite_pnl_fields_rejected(key):
    with pytest.raises(ValueError, match="non-finite"):
        validate_trades([_trade(**{key: float("nan")})], context="orb")


@pytest.mark.parametrize("bad", [float("nan"), float("inf"), -float("inf"), 0.0, -1.0])
def test_build_trade_record_entry_price_guard(bad):
    with pytest.raises(ValueError, match="entry_price"):
        build_trade_record(bad, 102.0, ENTRY, EXIT, 10, "LONG", "TP")


@pytest.mark.parametrize("bad", [float("nan"), float("inf"), 0.0, -1.0])
def test_build_trade_record_exit_price_guard(bad):
    with pytest.raises(ValueError, match="exit_price"):
        build_trade_record(100.0, bad, ENTRY, EXIT, 10, "LONG", "TP")


@pytest.mark.parametrize("bad", [float("nan"), float("inf"), 0])
def test_build_trade_record_qty_guard(bad):
    with pytest.raises(ValueError, match="qty"):
        build_trade_record(100.0, 102.0, ENTRY, EXIT, bad, "LONG", "TP")


def test_build_trade_record_signed_negative_qty_remains_magnitude():
    rec = build_trade_record(100.0, 102.0, ENTRY, EXIT, -10, "LONG", "TP")
    assert rec["quantity"] == 10


def test_build_trade_record_valid_and_enriched_pass_validation():
    rec = build_trade_record(
        100.0, 102.0, ENTRY, EXIT, 10, "LONG", "TP",
        params={INCLUDE_TRADE_METRICS_FLAG: True, "capital": 100000.0, "sl_pct": 1.0, "tp_pct": 2.0},
    )
    assert rec["capital"] == 100000.0
    assert validate_trades([rec], context="orb") is not None
