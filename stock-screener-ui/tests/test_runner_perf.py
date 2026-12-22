"""Performance-contract tests for the runner/paper hot paths.

These lock in *deterministic work counts* (SQL statements, row iterations,
cost computations) rather than wall time, per docs/PERFORMANCE.md.
"""

from datetime import datetime
from unittest.mock import MagicMock, patch

import pandas as pd
import pytest
from sqlalchemy import event
from sqlalchemy.orm import sessionmaker

from trading.runner_risk import RunnerRiskMixin
from trading.timezone import IST


class _RiskRunner(RunnerRiskMixin):
    """Minimal RunnerRiskMixin host: no DB, no portfolio, fixed clock."""

    def __init__(self, fetcher, now, strategies=None):
        self._data_fetcher = fetcher
        self.strategies = strategies or {}
        self._cycle_data_cache = {}
        self._now = now

    def _get_data_fetcher(self):
        return self._data_fetcher

    def _ist_now(self):
        return self._now


def _candles_df(n=100):
    idx = pd.date_range("2026-04-09 09:15", periods=n, freq="5min", tz=IST)
    return pd.DataFrame(
        {
            "open": [100.0 + i for i in range(n)],
            "high": [101.0 + i for i in range(n)],
            "low": [99.0 + i for i in range(n)],
            "close": [100.5 + i for i in range(n)],
        },
        index=idx,
    )


@pytest.mark.unit
def test_fetch_or_data_cached_levels_do_not_rebuild_every_candle():
    """A cached OR level only needs the last row, not the whole frame.

    Before: every call rebuilt the full candle list with ``df.iterrows()``
    (one dict per row) even when the static OR level came from cache.
    """
    df = _candles_df()
    fetcher = MagicMock()
    fetcher.upstox_api.fetch_intraday_data_v3.return_value = df
    gen = MagicMock(or_minutes=45)
    runner_cfg = MagicMock(strategy_type="ORB", signal_generator=gen)
    runner = _RiskRunner(
        fetcher, datetime(2026, 4, 9, 10, 0, tzinfo=IST), {1: runner_cfg}
    )

    cached_levels = {"or_high": 105.0, "or_low": 99.0, "or_close": 100.5}
    with patch("trading.runner_risk.cache_get", return_value=dict(cached_levels)), \
         patch.object(pd.DataFrame, "iterrows", side_effect=AssertionError("full candle rebuild")):
        result = runner.fetch_or_data("RELIANCE", runner=runner_cfg)

    assert result["latest_price"] == 100.5 + 99
    assert result["latest_high"] == 101.0 + 99
    assert result["latest_low"] == 99.0 + 99
    gen.calculate_or_levels.assert_not_called()


@pytest.mark.unit
def test_load_strategies_uses_one_batched_strategy_query(
    test_db, test_db_engine, test_bot, test_strategy, monkeypatch
):
    """Strategy configs load with one IN query, not one query per strategy.

    Before: 1 association SELECT + N ``StrategyConfig`` SELECTs (N+1).
    After: 1 association SELECT + 1 ``IN`` SELECT.
    """
    import trading.runner_core as rc
    from db.models import BotConfig, StrategyConfig, bot_strategies

    strategies = [test_strategy]
    for i in range(3):
        strategy = StrategyConfig(
            name=f"Perf Strategy {i}",
            strategy_type="ORB",
            is_template=True,
            is_active=True,
            sl_pct=0.4,
            tp_pct=1.2,
            max_positions=5,
        )
        test_db.add(strategy)
        test_db.flush()
        strategies.append(strategy)
    for strategy in strategies:
        test_db.execute(
            bot_strategies.insert().values(
                bot_id=test_bot.id,
                strategy_id=strategy.id,
                max_positions=2,
                capital_allocation_pct=0.1,
            )
        )
    test_db.commit()

    Session = sessionmaker(bind=test_db_engine)
    monkeypatch.setattr(rc, "_get_session_local", lambda: Session)
    monkeypatch.setattr(rc, "_get_bot_strategies", lambda: bot_strategies)
    monkeypatch.setattr(rc, "_get_bot_config", lambda: BotConfig)
    monkeypatch.setattr(rc, "_get_strategy_config", lambda: StrategyConfig)

    runner = rc.MultiStrategyRunner.__new__(rc.MultiStrategyRunner)
    runner.bot_config = test_bot
    runner.user_id = test_bot.user_id
    runner.strategies = {}

    class _Portfolio:
        def __init__(self):
            self.calls = []

        def set_strategy_allocation(self, **kwargs):
            self.calls.append(kwargs)

    runner.portfolio = _Portfolio()

    selects = []

    def _before_cursor_execute(conn, cursor, statement, parameters, context, executemany):
        if statement.lstrip().upper().startswith("SELECT"):
            selects.append(statement)

    event.listen(test_db_engine, "before_cursor_execute", _before_cursor_execute)
    try:
        runner._load_strategies()
    finally:
        event.remove(test_db_engine, "before_cursor_execute", _before_cursor_execute)

    assert len(selects) == 2, selects
    assert set(runner.strategies) == {s.id for s in strategies}
    assert len(runner.portfolio.calls) == len(strategies)


@pytest.mark.unit
def test_shared_portfolio_entry_costs_computed_once_per_position(monkeypatch):
    """Status/position reads must not redo the entry-cost estimate.

    Before: every read recomputed the estimate for every open position.
    After: once per position; the marker invalidates on a changed position.
    """
    import backtest.costs as costs_mod
    from trading.shared_portfolio import SharedPortfolioManager, OrderSide

    calls = []
    real = costs_mod.calculate_trading_costs

    def counting(*args, **kwargs):
        calls.append(args)
        return real(*args, **kwargs)

    monkeypatch.setattr(costs_mod, "calculate_trading_costs", counting)

    portfolio = SharedPortfolioManager(initial_capital=1_000_000)
    portfolio.set_strategy_allocation(1, "S1", 0.5, 5)
    for i in range(3):
        portfolio.open_position(
            1, "S1", f"SYM{i}", OrderSide.BUY, 10, 100.0 + i, 95.0, 110.0
        )

    portfolio.get_portfolio_status()
    assert len(calls) == 3

    portfolio.get_portfolio_status()
    portfolio.get_all_positions()
    portfolio.get_positions_by_strategy(1)
    assert len(calls) == 3

    # A changed entry marker (position replaced with new entry fields) recomputes.
    key = next(iter(portfolio.positions))
    portfolio.positions[key].entry_price = 123.0
    portfolio.get_all_positions()
    assert len(calls) == 4


@pytest.mark.unit
def test_shared_portfolio_entry_cost_memo_invalidated_by_cost_schedule(monkeypatch):
    """A reconfigured cost schedule must not serve the memoized estimate."""
    import backtest.costs as costs_mod
    from trading.shared_portfolio import SharedPortfolioManager, OrderSide

    calls = []
    real = costs_mod.calculate_trading_costs

    def counting(*args, **kwargs):
        calls.append(args)
        return real(*args, **kwargs)

    monkeypatch.setattr(costs_mod, "calculate_trading_costs", counting)

    portfolio = SharedPortfolioManager(initial_capital=1_000_000)
    portfolio.set_strategy_allocation(1, "S1", 0.5, 5)
    portfolio.open_position(1, "S1", "SYM", OrderSide.BUY, 10, 100.0, 95.0, 110.0)

    portfolio.get_portfolio_status()
    assert len(calls) == 1
    portfolio.get_portfolio_status()
    assert len(calls) == 1

    monkeypatch.setattr(costs_mod, "BROKERAGE_PCT", costs_mod.BROKERAGE_PCT * 2)
    portfolio.get_portfolio_status()
    assert len(calls) == 2


@pytest.mark.unit
def test_paper_trader_entry_costs_computed_once_per_position():
    """PaperTrader status/positions reads reuse the entry-cost estimate."""
    from trading.paper_trader import PaperTrader, OrderSide

    trader = PaperTrader(initial_capital=1_000_000)
    for i in range(3):
        order = trader.place_order(
            symbol=f"SYM{i}",
            side=OrderSide.BUY,
            quantity=10,
            price=100.0 + i,
            stop_loss=95.0,
            take_profit=110.0,
        )
        assert order.quantity == 10

    calls = []
    real = trader.calculate_costs

    def counting(*args, **kwargs):
        calls.append(args)
        return real(*args, **kwargs)

    trader.calculate_costs = counting

    trader.get_portfolio_status()
    assert len(calls) == 3

    trader.get_portfolio_status()
    trader.get_positions()
    assert len(calls) == 3


@pytest.mark.unit
def test_paper_trader_entry_cost_memo_invalidated_by_cost_schedule():
    """A reconfigured cost schedule must not serve the memoized estimate."""
    from trading.paper_trader import PaperTrader, OrderSide

    trader = PaperTrader(initial_capital=1_000_000)
    trader.place_order(
        symbol="SYM",
        side=OrderSide.BUY,
        quantity=10,
        price=100.0,
        stop_loss=95.0,
        take_profit=110.0,
    )

    calls = []
    real = trader.calculate_costs

    def counting(*args, **kwargs):
        calls.append(args)
        return real(*args, **kwargs)

    trader.calculate_costs = counting

    trader.get_portfolio_status()
    assert len(calls) == 1
    trader.get_portfolio_status()
    assert len(calls) == 1

    trader.brokerage_pct = trader.brokerage_pct + 0.001
    trader.get_portfolio_status()
    assert len(calls) == 2
