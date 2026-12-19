"""MNQ futures / intraday routing tests for the Pattern Backtest wrapper.

No network: the futures data layer, chart candle fetcher and trade simulator are
all monkeypatched.  ``market_data.futures_data`` may not exist in every
checkout, so the stub is injected through ``sys.modules`` (the wrapper's lazy
import resolves it there).
"""

from __future__ import annotations

import sys
import types
from datetime import date, datetime, timedelta

import numpy as np
import pandas as pd
import pytest

pytestmark = pytest.mark.unit

import backtest.strategies.pattern_trade as wrapper
from backtest.strategies.pattern_trade import (
    INTRADAY_MIN_HISTORY_BARS,
    PatternTradeStrategy,
    run_single_stock_backtest,
)

FUTURES_SYMBOL = "MNQ=F"
EQUITY_SYMBOL = "RELIANCE"


def _frame(n: int = 300, freq: str = "5min") -> pd.DataFrame:
    idx = pd.date_range("2026-01-01", periods=n, freq=freq, tz="UTC")
    base = pd.Series(np.arange(100.0, 100.0 + n), index=idx)
    return pd.DataFrame(
        {
            "open": base,
            "high": base + 2.0,
            "low": base - 2.0,
            "close": base + 1.0,
            "volume": 100_000.0,
        },
        index=idx,
    )


class _FuturesStub:
    def __init__(self) -> None:
        self.futures_symbols = {FUTURES_SYMBOL}
        self.frame = _frame()
        self.error: Exception | None = None
        self.calls: list[dict] = []

    def is_futures_symbol(self, symbol) -> bool:
        return str(symbol).strip().upper() in self.futures_symbols

    def fetch_futures_frame(self, symbol, timeframe, from_date=None, **kwargs):
        self.calls.append(
            {"symbol": symbol, "timeframe": timeframe, "from_date": from_date, **kwargs}
        )
        if self.error is not None:
            raise self.error
        return self.frame


class _ChartStub:
    def __init__(self) -> None:
        self.frame: pd.DataFrame | None = _frame()
        self.calls: list[dict] = []

    def fetch(self, symbol, timeframe, **kwargs):
        self.calls.append({"symbol": symbol, "timeframe": timeframe, **kwargs})
        return self.frame


class _SimStub:
    def __init__(self) -> None:
        self.trades: list[dict] = []
        self.calls: list[dict] = []

    def __call__(self, df, params, symbol, *, days=None, today=None):
        self.calls.append({"df": df, "params": params, "symbol": symbol, "days": days})
        return list(self.trades)


@pytest.fixture
def futures_stub(monkeypatch) -> _FuturesStub:
    stub = _FuturesStub()
    module = types.ModuleType("market_data.futures_data")
    module.is_futures_symbol = stub.is_futures_symbol
    module.fetch_futures_frame = stub.fetch_futures_frame
    monkeypatch.setitem(sys.modules, "market_data.futures_data", module)
    import market_data as market_data_pkg

    # A previously imported real module lives on the package; keep the stub
    # authoritative for this test either way.
    monkeypatch.setattr(market_data_pkg, "futures_data", module, raising=False)
    return stub


@pytest.fixture
def chart_stub(monkeypatch) -> _ChartStub:
    from chart_patterns import candles as chart_candles

    stub = _ChartStub()
    monkeypatch.setattr(chart_candles, "fetch_for_timeframe", stub.fetch)
    return stub


@pytest.fixture
def sim_stub(monkeypatch) -> _SimStub:
    stub = _SimStub()
    monkeypatch.setattr(wrapper, "simulate_pattern_trades", stub)
    return stub


def _params(**overrides) -> dict:
    params = {"pattern_id": "w_pattern", "timeframe": "5m"}
    params.update(overrides)
    return params


# -- param contract / validation ------------------------------------------


def test_get_params_adds_timeframe_exit_mode_and_rr_target():
    by_key = {p.key: p for p in PatternTradeStrategy.get_params()}

    timeframe = by_key["timeframe"]
    assert timeframe.type == "select"
    assert timeframe.default == "1D"
    assert timeframe.options == ["1D", "60m", "30m", "15m", "5m"]

    exit_mode = by_key["exit_mode"]
    assert exit_mode.type == "select"
    assert exit_mode.default == "hold"
    assert exit_mode.options == ["hold", "bracket"]

    rr_target = by_key["rr_target"]
    assert rr_target.type == "number"
    assert rr_target.default == 2.0
    assert (rr_target.min, rr_target.max, rr_target.step) == (0.5, 5, 0.5)

    for key in (
        "pattern_id",
        "match_mode",
        "side",
        "signal_status",
        "holding_bars",
        "stop_loss_pct",
        "take_profit_pct",
        "trade_size",
    ):
        assert key in by_key, key


@pytest.mark.parametrize(
    "overrides,fragment",
    [
        ({"timeframe": "1m"}, "Timeframe must be one of"),
        ({"timeframe": "2h"}, "Timeframe must be one of"),
        ({"exit_mode": "trailing"}, "Exit mode must be hold or bracket"),
        ({"rr_target": 0.4}, "Risk/reward target must be between 0.5 and 5"),
        ({"rr_target": 5.5}, "Risk/reward target must be between 0.5 and 5"),
        ({"rr_target": "nope"}, "Risk/reward target must be a number"),
    ],
)
def test_validate_params_rejects_bad_timeframe_exit_mode_rr(overrides, fragment):
    errors = PatternTradeStrategy().validate_params(
        {"pattern_id": "bear_flag", **overrides}
    )
    assert any(fragment in error for error in errors), errors


def test_validate_params_accepts_new_params_and_defaults():
    strategy = PatternTradeStrategy()
    assert strategy.validate_params({}) == []
    assert (
        strategy.validate_params(
            {
                "pattern_id": "w_pattern",
                "timeframe": "5m",
                "exit_mode": "bracket",
                "rr_target": 5,
            }
        )
        == []
    )
    assert (
        strategy.validate_params(
            {
                "pattern_id": "w_pattern",
                "timeframe": "60m",
                "exit_mode": "hold",
                "rr_target": 0.5,
            }
        )
        == []
    )


# -- data-source routing --------------------------------------------------


@pytest.mark.parametrize("days,window", [(30, 60), (120, 120)])
def test_mnq_routes_to_futures_fetch_with_timeframe_and_from_date(
    days, window, futures_stub, chart_stub, sim_stub
):
    out = run_single_stock_backtest((FUTURES_SYMBOL, _params(timeframe="5m"), days))

    assert out["success"] is True, out
    assert chart_stub.calls == []
    assert len(futures_stub.calls) == 1
    call = futures_stub.calls[0]
    assert call["symbol"] == FUTURES_SYMBOL
    assert call["timeframe"] == "5m"
    expected = (
        datetime.now(wrapper._ist_tz()).date() - timedelta(days=window)
    ).isoformat()
    assert call["from_date"] == expected
    assert sim_stub.calls[0]["symbol"] == FUTURES_SYMBOL


def test_daily_futures_fetches_full_warmup_so_60_day_request_is_not_short(
    futures_stub, chart_stub, sim_stub
):
    today = datetime.now(wrapper._ist_tz()).date()
    futures_stub.frame = _frame(250, freq="D")

    out = run_single_stock_backtest((FUTURES_SYMBOL, _params(timeframe="1D"), 60))

    assert out["success"] is True, out
    call = futures_stub.calls[0]
    requested_days = (today - date.fromisoformat(call["from_date"])).days
    assert requested_days >= 500
    assert call["from_date"] == (today - timedelta(days=max(60 + 365, 500))).isoformat()
    # The entry cutoff remains the user's 60 days, not the fetch window.
    assert sim_stub.calls[0]["days"] == 60

    # Intraday keeps the bounded window (no daily warm-up).
    futures_stub.calls.clear()
    futures_stub.frame = _frame(300, freq="5min")
    run_single_stock_backtest((FUTURES_SYMBOL, _params(timeframe="5m"), 60))
    intraday_days = (today - date.fromisoformat(futures_stub.calls[0]["from_date"])).days
    assert intraday_days == 60


def test_reliance_routes_to_chart_candles_with_timeframe(
    futures_stub, chart_stub, sim_stub
):
    out = run_single_stock_backtest((EQUITY_SYMBOL, _params(timeframe="15m"), 30))

    assert out["success"] is True, out
    assert futures_stub.calls == []
    assert chart_stub.calls == [{"symbol": EQUITY_SYMBOL, "timeframe": "15m"}]
    assert sim_stub.calls[0]["symbol"] == EQUITY_SYMBOL


def test_daily_india_long_window_keeps_warmup_but_intraday_does_not(
    futures_stub, chart_stub, sim_stub
):
    chart_stub.frame = _frame(400, freq="D")
    run_single_stock_backtest((EQUITY_SYMBOL, _params(timeframe="1D"), 730))
    expected = (
        datetime.now(wrapper._ist_tz()).date() - timedelta(days=730 + 365)
    ).isoformat()
    assert chart_stub.calls[0]["from_date"] == expected

    chart_stub.calls.clear()
    run_single_stock_backtest((EQUITY_SYMBOL, _params(timeframe="30m"), 730))
    assert "from_date" not in chart_stub.calls[0]


# -- history guards / error handling --------------------------------------


@pytest.mark.parametrize(
    "frame,fragment",
    [
        (None, "No data"),
        (pd.DataFrame(), "No data"),
        (_frame(INTRADAY_MIN_HISTORY_BARS - 1, freq="5min"), "short history"),
    ],
)
def test_empty_or_short_frame_returns_symbol_error(
    frame, fragment, futures_stub, chart_stub, sim_stub
):
    chart_stub.frame = frame
    out = run_single_stock_backtest((EQUITY_SYMBOL, _params(timeframe="5m"), 30))

    assert out["symbol"] == EQUITY_SYMBOL
    assert out["success"] is False
    assert fragment in out["error"], out
    assert sim_stub.calls == []


def test_intraday_uses_lower_history_floor_than_daily(
    futures_stub, chart_stub, sim_stub
):
    chart_stub.frame = _frame(45, freq="5min")
    assert (
        run_single_stock_backtest((EQUITY_SYMBOL, _params(timeframe="5m"), 30))[
            "success"
        ]
        is True
    )

    chart_stub.frame = _frame(45, freq="D")
    daily = run_single_stock_backtest((EQUITY_SYMBOL, _params(timeframe="1D"), 30))
    assert daily["success"] is False
    assert "short history" in daily["error"]


def test_futures_fetch_error_is_returned_and_next_symbol_still_runs(
    futures_stub, chart_stub, sim_stub
):
    futures_stub.error = RuntimeError("Yahoo unavailable")
    failed = run_single_stock_backtest((FUTURES_SYMBOL, _params(), 30))
    assert failed == {
        "symbol": FUTURES_SYMBOL,
        "success": False,
        "error": "Yahoo unavailable",
    }

    futures_stub.error = None
    ok = run_single_stock_backtest((EQUITY_SYMBOL, _params(), 30))
    assert ok["success"] is True, ok


# -- param forwarding -----------------------------------------------------


def test_params_are_forwarded_to_simulate_pattern_trades(
    futures_stub, chart_stub, sim_stub
):
    params = {
        "pattern_id": "w_pattern",
        "timeframe": "30m",
        "exit_mode": "bracket",
        "rr_target": 3.0,
        "holding_bars": 2,
    }
    out = run_single_stock_backtest((EQUITY_SYMBOL, params, 45))

    assert out["success"] is True, out
    call = sim_stub.calls[0]
    assert call["params"] == params
    assert call["symbol"] == EQUITY_SYMBOL
    assert call["days"] == 45
    assert call["df"] is chart_stub.frame
