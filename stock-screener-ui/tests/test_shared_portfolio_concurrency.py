"""Concurrency regression tests for SharedPortfolioManager.

The portfolio is shared by every strategy in a bot and read by status/monitor
paths, so open/close/price-update must be atomic. Each test below pins a
check-then-act window with an event hook: before the manager was
synchronised, two threads sat inside the same window and corrupted the
ledger; with the lock the second thread waits, then observes the finished
state and is rejected.
"""

import threading
import time

import pytest

from trading.shared_portfolio import OrderSide, SharedPortfolioManager


pytestmark = pytest.mark.unit


def _portfolio(initial_capital: float = 100_000, max_positions: int = 10) -> SharedPortfolioManager:
    pm = SharedPortfolioManager(
        initial_capital=initial_capital,
        max_total_capital_pct=1.0,
        max_symbol_exposure_pct=1.0,
    )
    pm.set_strategy_allocation(1, "S1", 1.0, max_positions)
    return pm


def _run_thread(target):
    thread = threading.Thread(target=target)
    thread.start()
    return thread


def _join_all(threads, timeout=5.0):
    for thread in threads:
        thread.join(timeout)
        assert not thread.is_alive(), "worker thread did not finish"


def test_double_close_books_one_trade_and_credits_once():
    pm = _portfolio()
    pm.open_position(1, "S1", "X", OrderSide.BUY, 100, 100.0, 90.0, 120.0)

    entered = threading.Event()
    release = threading.Event()
    orig_generate = pm._generate_trade_id

    def hooked_generate():
        # Both closers reach the id generation before either books the trade,
        # which is exactly the unsynchronised window.
        entered.set()
        release.wait(5)
        return orig_generate()

    pm._generate_trade_id = hooked_generate

    results, errors = [], []

    def close():
        try:
            results.append(pm.close_position(1, "X", 110.0))
        except BaseException as exc:  # noqa: BLE001 - recorded for the assertion
            errors.append(exc)

    first = _run_thread(close)
    assert entered.wait(5)
    second = _run_thread(close)
    # Without the lock the second closer reaches the window too; with it, it
    # is still waiting on the lock here.
    second.join(0.2)
    release.set()
    _join_all([first, second])

    assert errors == []
    assert len(pm.trades) == 1
    assert results.count(None) == 1
    trade = pm.trades[0]
    assert pm.cash == pytest.approx(pm.initial_capital + trade.net_pnl)
    assert pm.strategy_allocations[1].capital_used == pytest.approx(0.0)
    assert pm.strategy_allocations[1].positions_count == 0


def test_concurrent_opens_cannot_overdraw_cash():
    pm = _portfolio()
    gate = threading.Event()
    release = threading.Event()
    orig_can_open = pm.can_open_position

    def hooked_can_open(*args, **kwargs):
        verdict = orig_can_open(*args, **kwargs)
        gate.set()
        release.wait(5)
        return verdict

    pm.can_open_position = hooked_can_open

    results = []

    def open_(symbol):
        results.append(
            pm.open_position(1, "S1", symbol, OrderSide.BUY, 600, 100.0, 90.0, 120.0)
        )

    # 60k each on a 100k account: only one may fill.
    first = _run_thread(lambda: open_("A"))
    assert gate.wait(5)
    second = _run_thread(lambda: open_("B"))
    second.join(0.2)
    release.set()
    _join_all([first, second])

    assert pm.cash >= 0
    assert len(pm.positions) == 1
    assert pm.cash == pytest.approx(
        pm.initial_capital - sum(p.entry_price * p.quantity for p in pm.positions.values())
    )
    assert pm.strategy_allocations[1].capital_used == pytest.approx(
        sum(p.entry_price * p.quantity for p in pm.positions.values())
    )


def test_update_prices_survives_concurrent_close():
    pm = _portfolio(max_positions=50)
    symbols = [f"P{i}" for i in range(20)]
    for symbol in symbols:
        pm.open_position(1, "S1", symbol, OrderSide.BUY, 10, 100.0, 90.0, 120.0)

    entered = threading.Event()
    release = threading.Event()
    orig_generate = pm._generate_trade_id

    def hooked_generate():
        entered.set()
        release.wait(5)
        return orig_generate()

    pm._generate_trade_id = hooked_generate

    closer = _run_thread(lambda: pm.close_position(1, "P0", 110.0))
    assert entered.wait(5)

    class SlowPrices(dict):
        # Yields the GIL long enough for the closer to delete a position
        # mid-iteration when update_prices is not holding the lock.
        def __getitem__(self, key):
            value = super().__getitem__(key)
            if not release.is_set():
                release.set()
            time.sleep(0.002)
            return value

    prices = SlowPrices({symbol: 101.0 for symbol in symbols})
    pm.update_prices(prices)

    _join_all([closer])
    assert "1_P0" not in pm.positions
    assert pm.cash == pytest.approx(
        pm.initial_capital
        - sum(p.entry_price * p.quantity for p in pm.positions.values())
        + sum(t.net_pnl for t in pm.trades)
    )
