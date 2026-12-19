"""Unit tests for the Trendline + FVG break backtest strategy wrapper.

No network: the futures data layer, chart candle fetcher and candle adapter
are all monkeypatched.  The detector and adapter modules are built in parallel
lanes, so the adapter seam (``_resolve_adapter``) is stubbed here instead of
importing them.
"""

from __future__ import annotations

import sys
import types
from datetime import datetime, timedelta

import numpy as np
import pandas as pd
import pytest

pytestmark = pytest.mark.unit

import backtest.strategies.trendline_fvg as wrapper
from backtest.strategies.base import PROCESS_POOL_ENABLED
from backtest.strategies.trendline_fvg import (
    DEFAULT_PARAMS,
    HTF_FILTER_OPTIONS,
    INTRADAY_MIN_HISTORY_BARS,
    MIN_HISTORY_BARS,
    SIDE_OPTIONS,
    TIMEFRAME_OPTIONS,
    TrendlineFvgStrategy,
    _build_candle_payload,
    _resolve_params,
    run_single_stock_backtest,
)

FUTURES_SYMBOL = "MNQ=F"
EQUITY_SYMBOL = "RELIANCE"
INDEX_SYMBOL = "NIFTY"

EMPTY_CANDLES = {"index": [], "open": [], "high": [], "low": [], "close": [], "volume": []}


def _frame(n: int = 120, freq: str = "D") -> pd.DataFrame:
    """Deterministic OHLCV frame ending at today's IST midnight."""
    end = pd.Timestamp.now(tz="Asia/Kolkata").normalize()
    idx = pd.date_range(end=end, periods=n, freq=freq, tz="Asia/Kolkata")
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


def _trade(**over) -> dict:
    trade = {
        "entry_price": 100.0,
        "exit_price": 105.0,
        "entry_time": "2026-01-02T09:15",
        "exit_time": "2026-01-02T15:30",
        "quantity": 1,
        "gross_pnl": 5.0,
        "trading_costs": 0.1,
        "net_pnl": 4.9,
        "net_pnl_pct": 4.9,
        "exit_reason": "TP",
        "side": "LONG",
        "date": "2026-01-02",
        "hold_duration_minutes": 375,
        "sl_price": 99.0,
        "tp_price": 105.0,
    }
    trade.update(over)
    return trade


def _params(**over) -> dict:
    params = {"timeframe": "5m"}
    params.update(over)
    return params


# ---------------------------------------------------------------------------
# stubs
# ---------------------------------------------------------------------------


class _FuturesStub:
    def __init__(self) -> None:
        self.futures_symbols = {FUTURES_SYMBOL}
        self.frame = _frame(100, "5min")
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


@pytest.fixture
def futures_stub(monkeypatch) -> _FuturesStub:
    stub = _FuturesStub()
    module = types.ModuleType("market_data.futures_data")
    module.is_futures_symbol = stub.is_futures_symbol
    module.fetch_futures_frame = stub.fetch_futures_frame
    monkeypatch.setitem(sys.modules, "market_data.futures_data", module)
    import market_data as market_data_pkg

    monkeypatch.setattr(market_data_pkg, "futures_data", module, raising=False)
    return stub


class _ChartStub:
    def __init__(self) -> None:
        self.frame: pd.DataFrame | None = _frame()
        self.error: Exception | None = None
        self.calls: list[dict] = []

    def fetch(self, symbol, timeframe, **kwargs):
        self.calls.append({"symbol": symbol, "timeframe": timeframe, **kwargs})
        if self.error is not None:
            raise self.error
        return self.frame


@pytest.fixture
def chart_stub(monkeypatch) -> _ChartStub:
    from chart_patterns import candles as chart_candles

    stub = _ChartStub()
    monkeypatch.setattr(chart_candles, "fetch_for_timeframe", stub.fetch)
    return stub


class _AdapterStub:
    def __init__(self) -> None:
        self.trades: list[dict] = []
        self.error: Exception | None = None
        self.calls: list[dict] = []

    def run_on_candles(self, candles, params, symbol):
        self.calls.append({"candles": candles, "params": params, "symbol": symbol})
        if self.error is not None:
            raise self.error
        return list(self.trades)


@pytest.fixture
def adapter_stub(monkeypatch) -> _AdapterStub:
    stub = _AdapterStub()
    monkeypatch.setattr(wrapper, "_resolve_adapter", lambda: stub)
    return stub


# ---------------------------------------------------------------------------
# params contract
# ---------------------------------------------------------------------------


def test_get_params_matches_the_documented_contract():
    params = TrendlineFvgStrategy.get_params()
    by_key = {p.key: p for p in params}

    assert [p.key for p in params] == [
        "timeframe", "left", "right", "min_touches", "fvg_lookback",
        "sl_buffer_pct", "max_hold_bars", "side", "htf_filter",
        "break_tol_atr", "trade_size",
    ]
    assert by_key["timeframe"].type == "select"
    assert by_key["timeframe"].default == "1D"
    assert by_key["timeframe"].options == ["1D", "60m", "30m", "15m", "5m"]
    assert by_key["side"].type == "select"
    assert by_key["side"].default == "both"
    assert by_key["side"].options == ["both", "long", "short"]
    assert by_key["htf_filter"].type == "select"
    assert by_key["htf_filter"].label == "HTF trend alignment"
    assert by_key["htf_filter"].default == "on"
    assert by_key["htf_filter"].options == ["on", "off"]

    expected_numbers = {
        "left": (2, 1, 10),
        "right": (2, 1, 10),
        "min_touches": (3, 2, 6),
        "fvg_lookback": (3, 1, 10),
        "sl_buffer_pct": (0.0, 0, 5),
        "max_hold_bars": (60, 1, 500),
        "break_tol_atr": (0.05, 0, 2),
        "trade_size": (1, 1, 5000),
    }
    for key, (default, low, high) in expected_numbers.items():
        param = by_key[key]
        assert param.type == "number", key
        assert (param.default, param.min, param.max) == (default, low, high), key
    assert by_key["sl_buffer_pct"].step == 0.05
    assert by_key["break_tol_atr"].step == 0.05


def test_get_params_defaults_match_default_params_constant():
    by_key = {p.key: p for p in TrendlineFvgStrategy.get_params()}
    assert {key: param.default for key, param in by_key.items()} == DEFAULT_PARAMS


# ---------------------------------------------------------------------------
# validation
# ---------------------------------------------------------------------------


def test_validate_params_accepts_defaults():
    assert TrendlineFvgStrategy().validate_params({}) == []


@pytest.mark.parametrize("timeframe", TIMEFRAME_OPTIONS)
@pytest.mark.parametrize("side", SIDE_OPTIONS)
@pytest.mark.parametrize("htf_filter", HTF_FILTER_OPTIONS)
def test_validate_params_accepts_every_enum_option(timeframe, side, htf_filter):
    assert (
        TrendlineFvgStrategy().validate_params(
            {"timeframe": timeframe, "side": side, "htf_filter": htf_filter}
        )
        == []
    )


def test_validate_params_accepts_inclusive_bounds():
    strategy = TrendlineFvgStrategy()
    high = {
        "left": 10, "right": 10, "min_touches": 6, "fvg_lookback": 10,
        "sl_buffer_pct": 5, "max_hold_bars": 500, "break_tol_atr": 2,
        "trade_size": 5000,
    }
    low = {
        "left": 1, "right": 1, "min_touches": 2, "fvg_lookback": 1,
        "sl_buffer_pct": 0, "max_hold_bars": 1, "break_tol_atr": 0,
        "trade_size": 1,
    }
    assert strategy.validate_params(high) == []
    assert strategy.validate_params(low) == []


@pytest.mark.parametrize(
    "overrides,fragment",
    [
        ({"timeframe": "1m"}, "Timeframe must be one of"),
        ({"left": 0}, "Left bars must be between 1 and 10"),
        ({"left": 11}, "Left bars must be between 1 and 10"),
        ({"left": "x"}, "Left bars must be an integer"),
        ({"left": True}, "Left bars must be an integer"),
        ({"left": 2.5}, "Left bars must be an integer"),
        ({"right": 0}, "Right bars must be between 1 and 10"),
        ({"right": 11}, "Right bars must be between 1 and 10"),
        ({"min_touches": 1}, "Min touches must be between 2 and 6"),
        ({"min_touches": 7}, "Min touches must be between 2 and 6"),
        ({"fvg_lookback": 0}, "FVG lookback must be between 1 and 10"),
        ({"fvg_lookback": 11}, "FVG lookback must be between 1 and 10"),
        ({"sl_buffer_pct": -0.01}, "SL buffer % must be between 0 and 5"),
        ({"sl_buffer_pct": 5.01}, "SL buffer % must be between 0 and 5"),
        ({"sl_buffer_pct": "x"}, "SL buffer % must be a number"),
        ({"sl_buffer_pct": True}, "SL buffer % must be a number"),
        ({"max_hold_bars": 0}, "Max hold bars must be between 1 and 500"),
        ({"max_hold_bars": 501}, "Max hold bars must be between 1 and 500"),
        ({"side": "auto"}, "Side must be both, long or short"),
        ({"htf_filter": "auto"}, "HTF trend alignment must be on or off"),
        ({"break_tol_atr": -0.1}, "Break tolerance (ATR) must be between 0 and 2"),
        ({"break_tol_atr": 2.1}, "Break tolerance (ATR) must be between 0 and 2"),
        ({"break_tol_atr": "x"}, "Break tolerance (ATR) must be a number"),
        ({"trade_size": 0}, "Trade size must be between 1 and 5000"),
        ({"trade_size": 5001}, "Trade size must be between 1 and 5000"),
        ({"trade_size": 1.5}, "Trade size must be an integer"),
    ],
)
def test_validate_params_rejects_out_of_range(overrides, fragment):
    errors = TrendlineFvgStrategy().validate_params(overrides)
    assert any(fragment in error for error in errors), errors


def test_validate_params_reports_every_error_at_once():
    errors = TrendlineFvgStrategy().validate_params(
        {"timeframe": "1m", "left": 0, "side": "auto", "trade_size": 0}
    )
    assert len(errors) == 4


def test_validate_params_tolerates_non_dict():
    assert TrendlineFvgStrategy().validate_params(None) == []


# ---------------------------------------------------------------------------
# resolved params
# ---------------------------------------------------------------------------


def test_resolve_params_fills_defaults():
    assert _resolve_params({}) == {
        "timeframe": "1D",
        "left": 2,
        "right": 2,
        "min_touches": 3,
        "fvg_lookback": 3,
        "sl_buffer_pct": 0.0,
        "max_hold_bars": 60,
        "side": "both",
        "htf_filter": "on",
        "break_tol_atr": 0.05,
        "trade_size": 1,
    }


def test_resolve_params_coerces_numeric_strings():
    resolved = _resolve_params({"left": "4", "trade_size": "10", "sl_buffer_pct": "1.5"})
    assert (resolved["left"], resolved["trade_size"], resolved["sl_buffer_pct"]) == (
        4, 10, 1.5,
    )


def test_resolve_params_normalises_timeframe_and_side():
    assert _resolve_params({"timeframe": "1d"})["timeframe"] == "1D"
    assert _resolve_params({"timeframe": "60M"})["timeframe"] == "60m"
    assert _resolve_params({"side": " LONG "})["side"] == "long"
    assert _resolve_params({"htf_filter": " OFF "})["htf_filter"] == "off"


def test_resolve_params_raises_on_invalid_value():
    with pytest.raises(ValueError, match="Left bars must be between 1 and 10"):
        _resolve_params({"left": 0})


# ---------------------------------------------------------------------------
# registry
# ---------------------------------------------------------------------------


def test_registry_contains_trendline_fvg_strategy():
    from backtest.strategies import STRATEGIES, get_strategy

    assert "trendline_fvg" in STRATEGIES
    lazy = get_strategy("trendline_fvg")
    assert lazy.__name__ == "TrendlineFvgStrategy"
    strategy = lazy()
    assert isinstance(strategy, TrendlineFvgStrategy)
    assert strategy.get_name() == "Trendline + FVG Break"
    description = strategy.get_description()
    assert description.endswith(".")
    assert "higher-timeframe" in description
    assert "up→support" in description
    assert "down→resistance" in description
    assert "range→both" in description


def test_resolve_adapter_prefers_an_already_registered_adapter(monkeypatch):
    from backtest import adapters

    fake = object()
    monkeypatch.setitem(adapters._REGISTRY, "trendline_fvg", fake)

    assert wrapper._resolve_adapter() is fake


def test_resolve_adapter_imports_and_registers_the_adapter_lazily(monkeypatch):
    from backtest import adapters

    class FakeAdapter:
        def run_on_candles(self, candles, params, symbol):
            return []

    module = types.ModuleType("backtest.adapters.trendline_fvg")
    module.TrendlineFvgCandleAdapter = FakeAdapter
    monkeypatch.setitem(sys.modules, "backtest.adapters.trendline_fvg", module)

    had_adapter = "trendline_fvg" in adapters._REGISTRY
    previous = adapters._REGISTRY.pop("trendline_fvg", None)
    try:
        adapter = wrapper._resolve_adapter()

        assert isinstance(adapter, FakeAdapter)
        assert adapters.get_adapter("trendline_fvg") is adapter
    finally:
        # Never leak the fake adapter into the session-wide registry.
        if had_adapter:
            adapters._REGISTRY["trendline_fvg"] = previous
        else:
            adapters._REGISTRY.pop("trendline_fvg", None)


# ---------------------------------------------------------------------------
# run() aggregation
# ---------------------------------------------------------------------------


def test_run_delegates_to_run_backtests_and_isolates_symbol_failures(monkeypatch):
    calls = []

    def fake_worker(args):
        calls.append(args)
        symbol = args[0]
        if symbol == "FAIL":
            return {"symbol": symbol, "success": False, "error": "boom"}
        return {
            "symbol": symbol,
            "success": True,
            "trades": 1,
            "result": {"symbol": symbol, "net_pnl": 4.9},
            "candles": {"index": [symbol]},
            "trade_list": [_trade()],
        }

    monkeypatch.setattr(wrapper, "run_single_stock_backtest", fake_worker)
    token = PROCESS_POOL_ENABLED.set(False)
    try:
        params = {"timeframe": "15m", "left": 3}
        out = TrendlineFvgStrategy().run(
            ["aaa", "FAIL", "bbb"], days=30, params=params
        )
    finally:
        PROCESS_POOL_ENABLED.reset(token)

    assert calls == [
        ("AAA", params, 30),
        ("FAIL", params, 30),
        ("BBB", params, 30),
    ]
    assert out["strategy"] == "trendline_fvg"
    assert [r["symbol"] for r in out["results"]] == ["AAA", "BBB"]
    assert out["skipped_stocks"] == [{"symbol": "FAIL", "error": "boom"}]
    assert out["totals"]["stocks_tested"] == 2
    assert out["totals"]["trades"] == 2
    assert out["config"] == {
        "symbols": ["AAA", "FAIL", "BBB"],
        "days": 30,
        "params": params,
    }
    assert isinstance(out["run_time"], str) and out["run_time"]
    assert set(out["chart_data"]) == {"AAA", "BBB"}
    assert out["chart_data"]["AAA"]["visuals"] == []
    assert out["candles"] == {
        "AAA": {"index": ["AAA"]},
        "BBB": {"index": ["BBB"]},
    }


# ---------------------------------------------------------------------------
# data-source routing
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("days,window", [(30, 60), (120, 120)])
def test_futures_symbol_routes_to_futures_fetch_with_from_date_floor(
    days, window, futures_stub, chart_stub, adapter_stub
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
    assert adapter_stub.calls[0]["symbol"] == FUTURES_SYMBOL


def test_equity_symbol_routes_to_chart_candles(
    futures_stub, chart_stub, adapter_stub
):
    out = run_single_stock_backtest((EQUITY_SYMBOL, _params(timeframe="15m"), 30))

    assert out["success"] is True, out
    assert futures_stub.calls == []
    assert chart_stub.calls == [{"symbol": EQUITY_SYMBOL, "timeframe": "15m"}]
    assert adapter_stub.calls[0]["symbol"] == EQUITY_SYMBOL


def test_nifty_index_uses_the_chart_candle_path(
    futures_stub, chart_stub, adapter_stub
):
    out = run_single_stock_backtest(("nifty", _params(timeframe="1D"), 90))

    assert out["success"] is True, out
    assert futures_stub.calls == []
    assert chart_stub.calls == [{"symbol": INDEX_SYMBOL, "timeframe": "1D"}]
    assert adapter_stub.calls[0]["symbol"] == INDEX_SYMBOL


@pytest.mark.parametrize("timeframe", TIMEFRAME_OPTIONS)
def test_timeframe_is_threaded_to_fetch_and_adapter(
    timeframe, futures_stub, chart_stub, adapter_stub
):
    chart_stub.frame = _frame(200, "5min")
    out = run_single_stock_backtest((EQUITY_SYMBOL, _params(timeframe=timeframe), 10))

    assert out["success"] is True, out
    assert chart_stub.calls[0]["timeframe"] == timeframe
    assert adapter_stub.calls[0]["params"]["timeframe"] == timeframe


@pytest.mark.parametrize("days", [10, 30, 365])
def test_days_are_threaded_to_the_adapter(days, futures_stub, chart_stub, adapter_stub):
    out = run_single_stock_backtest((EQUITY_SYMBOL, _params(), days))

    assert out["success"] is True, out
    assert adapter_stub.calls[0]["params"]["days"] == days


def test_candle_payload_and_adapter_share_the_requested_window(
    futures_stub, chart_stub, adapter_stub
):
    chart_stub.frame = _frame(400, "D")
    out = run_single_stock_backtest((EQUITY_SYMBOL, _params(timeframe="1D"), 30))

    today = pd.Timestamp.now(tz="Asia/Kolkata").normalize().date()
    cutoff = today - timedelta(days=30)
    payload_dates = [pd.Timestamp(ts).date() for ts in out["candles"]["index"]]

    assert payload_dates[-1] == today
    assert payload_dates[0] <= cutoff  # warm-up lead-in for the chart
    assert any(day >= cutoff for day in payload_dates)
    assert adapter_stub.calls[0]["params"]["days"] == 30


# ---------------------------------------------------------------------------
# history guards / error handling
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "frame,timeframe,fragment",
    [
        (None, "5m", "No data"),
        (pd.DataFrame(), "1D", "No data"),
        (_frame(MIN_HISTORY_BARS - 1, "D"), "1D", "short history"),
        (_frame(INTRADAY_MIN_HISTORY_BARS - 1, "5min"), "5m", "short history"),
    ],
)
def test_empty_or_short_frame_returns_symbol_error(
    frame, timeframe, fragment, futures_stub, chart_stub, adapter_stub
):
    chart_stub.frame = frame
    out = run_single_stock_backtest((EQUITY_SYMBOL, _params(timeframe=timeframe), 30))

    assert out["symbol"] == EQUITY_SYMBOL
    assert out["success"] is False
    assert fragment in out["error"], out
    assert adapter_stub.calls == []


@pytest.mark.parametrize(
    "timeframe,floor,freq",
    [("1D", MIN_HISTORY_BARS, "D"), ("5m", INTRADAY_MIN_HISTORY_BARS, "5min")],
)
def test_history_floor_is_inclusive(
    timeframe, floor, freq, futures_stub, chart_stub, adapter_stub
):
    chart_stub.frame = _frame(floor, freq)
    out = run_single_stock_backtest((EQUITY_SYMBOL, _params(timeframe=timeframe), 30))

    assert out["success"] is True, out
    assert len(adapter_stub.calls) == 1


def test_adapter_error_is_isolated_to_the_symbol(
    futures_stub, chart_stub, adapter_stub
):
    adapter_stub.error = RuntimeError("adapter exploded")
    failed = run_single_stock_backtest((EQUITY_SYMBOL, _params(), 30))
    assert failed == {
        "symbol": EQUITY_SYMBOL,
        "success": False,
        "error": "adapter exploded",
    }

    adapter_stub.error = None
    ok = run_single_stock_backtest((EQUITY_SYMBOL, _params(), 30))
    assert ok["success"] is True, ok


def test_fetch_error_is_returned_and_next_symbol_still_runs(
    futures_stub, chart_stub, adapter_stub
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


def test_invalid_params_fail_before_any_fetch(
    futures_stub, chart_stub, adapter_stub
):
    out = run_single_stock_backtest((EQUITY_SYMBOL, {"left": 0}, 30))

    assert out["success"] is False
    assert "Left bars must be between 1 and 10" in out["error"]
    assert chart_stub.calls == []
    assert adapter_stub.calls == []


def test_missing_adapter_returns_symbol_error(
    monkeypatch, futures_stub, chart_stub
):
    monkeypatch.setattr(wrapper, "_resolve_adapter", lambda: None)
    out = run_single_stock_backtest((EQUITY_SYMBOL, {}, 30))

    assert out == {
        "symbol": EQUITY_SYMBOL,
        "success": False,
        "error": "Trendline + FVG adapter unavailable",
    }


# ---------------------------------------------------------------------------
# result shape / adapter contract
# ---------------------------------------------------------------------------


def test_result_shape_with_one_trade(futures_stub, chart_stub, adapter_stub):
    chart_stub.frame = _frame(120, "D")
    trade = _trade()
    adapter_stub.trades = [trade]

    out = run_single_stock_backtest((EQUITY_SYMBOL, _params(timeframe="1D"), 30))

    assert set(out) == {"symbol", "success", "trades", "result", "candles", "trade_list"}
    assert out["success"] is True
    assert out["symbol"] == EQUITY_SYMBOL
    assert out["trades"] == 1
    assert out["trade_list"] == [trade]
    result = out["result"]
    for key in (
        "symbol", "trades", "wins", "losses", "win_rate", "gross_pnl",
        "total_costs", "net_pnl", "pf", "profit_factor", "expectancy",
        "max_drawdown", "maxdd", "max_drawdown_pct", "sharpe_ratio",
        "net_pnl_pct", "stats", "tp_exits", "sl_exits", "eod_exits",
    ):
        assert key in result, key
    assert result["symbol"] == EQUITY_SYMBOL
    assert result["trades"] == 1
    assert result["tp_exits"] == 1
    assert result["pf"] == result["profit_factor"]


def test_no_trades_is_a_success_with_empty_result(
    futures_stub, chart_stub, adapter_stub
):
    adapter_stub.trades = []
    out = run_single_stock_backtest((EQUITY_SYMBOL, _params(), 90))

    assert out["success"] is True
    assert out["trades"] == 0
    assert out["result"] is None
    assert out["trade_list"] == []
    assert out["candles"]["index"]


def test_adapter_trades_are_validated(futures_stub, chart_stub, adapter_stub):
    bad = _trade()
    bad.pop("exit_reason")
    adapter_stub.trades = [bad]

    out = run_single_stock_backtest((EQUITY_SYMBOL, _params(), 30))

    assert out["success"] is False
    assert "exit_reason" in out["error"]


def test_adapter_receives_candle_data_and_resolved_params(
    futures_stub, chart_stub, adapter_stub
):
    from backtest.candle_engine import CandleData

    frame = _frame(120, "D")
    chart_stub.frame = frame
    params = {
        "timeframe": "1D",
        "left": 5,
        "right": 4,
        "min_touches": 3,
        "fvg_lookback": 2,
        "sl_buffer_pct": 1.25,
        "max_hold_bars": 20,
        "side": "long",
        "htf_filter": "off",
        "break_tol_atr": 0.5,
        "trade_size": 10,
    }

    out = run_single_stock_backtest((EQUITY_SYMBOL, params, 30))

    assert out["success"] is True, out
    call = adapter_stub.calls[0]
    assert isinstance(call["candles"], CandleData)
    assert len(call["candles"]) == len(frame)
    np.testing.assert_allclose(call["candles"].close, frame["close"].to_numpy())
    assert call["params"] == {**params, "days": 30}
    assert call["symbol"] == EQUITY_SYMBOL


# ---------------------------------------------------------------------------
# chart candle payload
# ---------------------------------------------------------------------------


def test_candle_payload_empty_frame():
    assert _build_candle_payload(None, 90) == EMPTY_CANDLES
    assert _build_candle_payload(pd.DataFrame(), 90) == EMPTY_CANDLES


def test_candle_payload_mirrors_frame_rows():
    frame = _frame(10, "D")
    payload = _build_candle_payload(frame, 90)

    assert len(payload["index"]) == len(frame)
    assert payload["index"][-1] == f"{frame.index[-1].date().isoformat()}T00:00:00"
    assert payload["open"] == [float(v) for v in frame["open"]]
    assert payload["close"] == [float(v) for v in frame["close"]]
    assert payload["volume"] == [float(v) for v in frame["volume"]]


def test_candle_payload_trims_to_window_with_warmup():
    frame = _frame(200, "D")
    payload = _build_candle_payload(frame, 30)

    assert 0 < len(payload["index"]) < len(frame)
    assert payload["index"][-1].startswith(
        pd.Timestamp.now(tz="Asia/Kolkata").date().isoformat()
    )
