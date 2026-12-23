"""Property tests for the paper-trader cash ledger.

Invariant: once every position is closed, the account's cash equals the
initial capital plus the sum of the booked (net, fee-inclusive) trade P&L.
The ledger must hold for LONG and SHORT entries alike - a short's cash move
is its realized P&L, not its negation - and for every exit path (manual,
stop/target, end-of-day, partial fills).
"""

import io

import pytest
from hypothesis import HealthCheck, given, settings, strategies as st
from rich.console import Console

import trading.paper.paper_portfolio as paper_portfolio
from trading.paper.paper_models import ExitReason, OrderSide
from trading.paper.paper_portfolio import PaperTrader

pytestmark = pytest.mark.unit

H = settings(max_examples=60, deadline=None, suppress_health_check=[HealthCheck.too_slow])
PRICE = st.floats(min_value=50, max_value=5000, allow_nan=False, allow_infinity=False)
SYMBOLS = ("AAA", "BBB", "CCC")


@pytest.fixture(autouse=True)
def _quiet_console(monkeypatch):
    monkeypatch.setattr(paper_portfolio, "console", Console(file=io.StringIO(), width=80))


def _ledger_gap(trader: PaperTrader) -> float:
    """cash - (initial + booked net P&L); must be ~0 once flat."""
    realized = sum(float(t.net_pnl or 0) for t in trader.trades)
    return trader.cash - (trader.initial_capital + realized)


def test_long_round_trip_cash_matches_realized():
    trader = PaperTrader(initial_capital=1_000_000)
    trader.place_order("AAA", OrderSide.BUY, 100, 100.0, 90.0, 120.0)
    trade = trader.close_position("AAA", 110.0, ExitReason.TAKE_PROFIT)
    assert trade.pnl > 0
    assert trader.cash == pytest.approx(trader.initial_capital + trade.net_pnl, abs=0.01)
    assert _ledger_gap(trader) == pytest.approx(0.0, abs=0.01)


def test_short_profit_credits_cash():
    trader = PaperTrader(initial_capital=1_000_000)
    trader.place_order("AAA", OrderSide.SELL, 100, 100.0, 105.0, 90.0)
    trade = trader.close_position("AAA", 90.0, ExitReason.TAKE_PROFIT)
    assert trade.net_pnl > 0
    assert trader.cash == pytest.approx(trader.initial_capital + trade.net_pnl, abs=0.01)


def test_short_loss_debits_cash():
    trader = PaperTrader(initial_capital=1_000_000)
    trader.place_order("AAA", OrderSide.SELL, 100, 100.0, 105.0, 90.0)
    trade = trader.close_position("AAA", 110.0, ExitReason.STOP_LOSS)
    assert trade.net_pnl < 0
    assert trader.cash == pytest.approx(trader.initial_capital + trade.net_pnl, abs=0.01)


def test_open_short_total_value_tracks_unrealized():
    trader = PaperTrader(initial_capital=1_000_000)
    trader.place_order("AAA", OrderSide.SELL, 100, 100.0, 105.0, 90.0)
    trader.update_prices({"AAA": 95.0})  # between target and stop: stays open
    status = trader.get_portfolio_status()
    assert status["unrealized_pnl"] == 500.0
    assert status["total_value"] == pytest.approx(1_000_500.0, abs=1e-6)
    assert status["total_pnl"] == pytest.approx(500.0, abs=1e-6)


def test_open_long_total_value_still_matches_position_value():
    trader = PaperTrader(initial_capital=1_000_000)
    trader.place_order("AAA", OrderSide.BUY, 100, 100.0, 90.0, 120.0)
    trader.update_prices({"AAA": 110.0})
    status = trader.get_portfolio_status()
    assert status["total_value"] == pytest.approx(
        status["cash"] + status["position_value"], abs=1e-6
    )
    assert status["total_pnl"] == pytest.approx(1_000.0, abs=1e-6)


def test_partial_fill_books_only_the_filled_quantity(monkeypatch):
    monkeypatch.setattr(
        paper_portfolio, "simulate_fill", lambda q, p, m: (max(1, q // 2), False)
    )
    trader = PaperTrader(initial_capital=1_000_000)
    order = trader.place_order("AAA", OrderSide.BUY, 100, 100.0, 90.0, 120.0)
    assert order.quantity == 50
    assert trader.positions["AAA"].quantity == 50
    trade = trader.close_position("AAA", 110.0)
    assert trade.quantity == 50
    assert trader.cash == pytest.approx(trader.initial_capital + trade.net_pnl, abs=0.01)


OP = st.tuples(
    st.sampled_from(["open", "close"]),
    st.sampled_from(SYMBOLS),
    st.sampled_from([OrderSide.BUY, OrderSide.SELL]),
    st.integers(min_value=1, max_value=200),
    PRICE,
    PRICE,
)


@given(
    ops=st.lists(OP, max_size=15),
    slippage=st.floats(min_value=0, max_value=0.02, allow_nan=False, allow_infinity=False),
    max_fill=st.floats(min_value=0.1, max_value=1.0, allow_nan=False, allow_infinity=False),
)
@H
def test_cash_ledger_reconciles_over_random_entry_exit_sequences(ops, slippage, max_fill):
    trader = PaperTrader(
        initial_capital=1_000_000,
        slippage_pct=slippage,
        max_fill_pct=max_fill,
        fill_probability=1.0,
    )
    for kind, symbol, side, qty, price, mark in ops:
        if kind == "open":
            trader.place_order(symbol, side, qty, price, 0.01, 1e9)
        else:
            trader.close_position(symbol, mark, ExitReason.MANUAL)
    for symbol in list(trader.positions):
        trader.close_position(symbol, trader.positions[symbol].current_price, ExitReason.END_OF_DAY)

    n = len(trader.trades)
    assert trader.margin_used == pytest.approx(0.0, abs=1e-6)
    # Each row is rounded per field; cash is the exact flow, so allow a
    # paisa per booked trade.
    assert _ledger_gap(trader) == pytest.approx(0.0, abs=0.01 * max(1, n))
    for trade in trader.trades:
        assert trade.net_pnl == pytest.approx(trade.pnl - trade.costs, abs=0.011)
