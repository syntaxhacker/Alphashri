"""``totals.stocks_tested`` counts symbols actually simulated.

A symbol whose frame was fetched and simulated but produced zero trades
(success path, ``result is None``, ``trade_list == []``, candles present)
is tested even though it lands in neither ``results`` nor
``skipped_stocks``. Fetch failures stay in ``skipped_stocks`` only and are
not counted as tested. Covers all three duplicated producers:
``base.run_backtests`` (5 core strategies), ``ema_cross.run`` (own loop),
and week42 ``run()``. In-process fakes only — no fetch, network, or Pool.
"""

import pandas as pd
import pytest

from backtest.strategies import new_patterns_week42 as w42
from backtest.strategies.base import PROCESS_POOL_ENABLED, BaseStrategy
from backtest.strategies.ema_cross import EMACrossStrategy

pytestmark = pytest.mark.unit


# -- shared fake worker shapes (the uniform zero-trade success shape) -------

def _empty(symbol):
    return {
        "symbol": symbol,
        "success": True,
        "result": None,
        "candles": {"index": [], "close": [100.0]},
        "trade_list": [],
    }


def _failed(symbol):
    return {"symbol": symbol, "success": False, "error": "no data"}


def _traded(symbol):
    trades = [
        {
            "gross_pnl": 10.0,
            "trading_costs": 1.0,
            "net_pnl": 9.0,
            "side": "LONG",
            "entry_time": "2024-01-15T09:20",
            "exit_time": "2024-01-15T10:00",
            "exit_reason": "TP",
        }
    ]
    return {
        "symbol": symbol,
        "success": True,
        "result": {"symbol": symbol, "trades": 1},
        "candles": {"index": [], "close": [100.0]},
        "trade_list": trades,
    }


# -- P1: base.run_backtests (orb/sr/smc/52w pair aggregation) ----------------

class _FakeStrategy(BaseStrategy):
    @classmethod
    def get_name(cls):
        return "fake"

    @classmethod
    def get_description(cls):
        return "fake"

    @classmethod
    def get_params(cls):
        return []

    def validate_params(self, params):
        return []

    def run(self, symbols, days, params, progress_callback=None):
        raise NotImplementedError


def _run_base(shapes):
    """shapes: {symbol: worker-result-dict} run through the sequential loop."""
    def run_single(args):
        return shapes[args[0]]

    symbols = list(shapes)
    params = {"include_costs": True}
    return _FakeStrategy().run_backtests(
        symbols, 90, params, run_single,
        [(s, params, 90) for s in symbols],
        strategy_key="fake", use_parallel=False,
    )


def test_base_counts_zero_trade_successes_as_tested():
    out = _run_base({"AAA": _empty("AAA"), "BBB": _empty("BBB")})
    assert out["results"] == []
    assert out["skipped_stocks"] == []
    assert set(out["candles"]) == {"AAA", "BBB"}
    assert out["totals"]["stocks_tested"] == 2
    assert out["totals"]["trades"] == 0


def test_base_mixed_buckets_tested_counts_simulated_only():
    out = _run_base(
        {"OK": _traded("OK"), "EMPTY": _empty("EMPTY"), "FAIL": _failed("FAIL")}
    )
    assert [r["symbol"] for r in out["results"]] == ["OK"]
    assert out["skipped_stocks"] == [{"symbol": "FAIL", "error": "no data"}]
    # OK (traded) + EMPTY (simulated, no trades) were tested; FAIL was not.
    assert out["totals"]["stocks_tested"] == 2


# -- P2: ema_cross.run (own duplicated aggregation loop) ---------------------

def _run_ema(monkeypatch, shapes):
    import backtest.strategies.ema_cross as ema_mod

    def fake_worker(args):
        return shapes[args[0]]

    monkeypatch.setattr(ema_mod, "run_single_stock_backtest", fake_worker)
    token = PROCESS_POOL_ENABLED.set(False)
    try:
        return EMACrossStrategy().run(list(shapes), days=5, params={})
    finally:
        PROCESS_POOL_ENABLED.reset(token)


def test_ema_cross_counts_zero_trade_successes_as_tested(monkeypatch):
    out = _run_ema(monkeypatch, {"AAA": _empty("AAA"), "BBB": _empty("BBB")})
    assert out["results"] == []
    assert out["skipped_stocks"] == []
    assert set(out["candles"]) == {"AAA", "BBB"}
    assert out["totals"]["stocks_tested"] == 2


def test_ema_cross_fetch_failure_counts_skipped_not_tested(monkeypatch):
    out = _run_ema(
        monkeypatch, {"AAA": _empty("AAA"), "FAIL": _failed("FAIL")}
    )
    assert out["results"] == []
    assert out["skipped_stocks"] == [{"symbol": "FAIL", "error": "no data"}]
    assert out["totals"]["stocks_tested"] == 1


# -- P3: week42 run() ---------------------------------------------------------
# Flat frame ending before the 2026-10-05..09 signal window, so the
# in-window gate guarantees a zero-trade simulation on either engine.

def _flat_daily(n=120):
    sessions = pd.bdate_range(end="2026-10-02", periods=n)
    idx_utc = pd.DatetimeIndex(
        [pd.Timestamp(d.date(), tz="Asia/Kolkata").tz_convert("UTC") for d in sessions]
    )
    df = pd.DataFrame(
        {
            "open": 100.0,
            "high": 100.0,
            "low": 100.0,
            "close": 100.0,
            "volume": 1_000_000.0,
        },
        index=idx_utc,
    )
    df["_sess"] = w42._ist_session_dates(df)
    return df.sort_index()


@pytest.mark.parametrize("engine", ["sim", "candle"])
def test_week42_counts_zero_signal_symbols_as_tested(monkeypatch, engine):
    monkeypatch.setenv("BACKTEST_ENGINE", engine)
    frame = _flat_daily()
    monkeypatch.setattr(w42, "fetch_daily", lambda sym: frame.copy())
    out = w42.AccumBreakoutStrategy().run(["AAA", "BBB"], days=400, params={})
    assert out["results"] == []
    assert out["skipped_stocks"] == []
    assert set(out["candles"]) == {"AAA", "BBB"}
    assert out["totals"]["trades"] == 0
    assert out["totals"]["stocks_tested"] == 2


def test_week42_fetch_failure_counts_skipped_not_tested(monkeypatch):
    monkeypatch.setenv("BACKTEST_ENGINE", "sim")
    frame = _flat_daily()
    monkeypatch.setattr(
        w42, "fetch_daily", lambda sym: frame.copy() if sym == "AAA" else None
    )
    out = w42.AccumBreakoutStrategy().run(["AAA", "FAIL"], days=400, params={})
    assert out["results"] == []
    assert out["skipped_stocks"] == [
        {"symbol": "FAIL", "error": "no data / short history"}
    ]
    assert out["totals"]["stocks_tested"] == 1
