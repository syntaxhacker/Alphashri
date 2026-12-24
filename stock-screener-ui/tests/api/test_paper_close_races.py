"""Race regressions for the DB fallback in POST /api/paper/close.

The positions/trades tables are shared by the API and bot subprocesses, so
the fallback's read-modify-write must be atomic across sessions. Each test
runs the real handler against two sessions on one file-backed SQLite DB and
pins the interleaving from ``_get_market_price`` (called after the position
read, before the write), so the race is deterministic rather than timing
based.
"""

import shutil
import threading
import time
from datetime import datetime
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import api.paper.orders as orders_module
import api.paper.portfolio as portfolio_module
from api.paper.requests import ClosePositionRequest, UpdatePricesRequest
from config import IST
from db.database import Base
from db.models import Position, Trade

pytestmark = pytest.mark.unit

USER_ID = 1
SYMBOL = "RACE"
# Unique bot id so the handler's /tmp/bot-cmd-<id> notification dir can be
# removed after the test without touching a real bot's command queue.
BOT_ID = 987_654_321


class _FakeTrader:
    """No in-memory position: forces the close handler down its DB fallback."""

    positions: dict = {}

    def close_position(self, symbol, exit_price, exit_reason):
        return None

    def order_lock(self):
        from contextlib import nullcontext

        return nullcontext()


@pytest.fixture
def race_sessions(tmp_path):
    engine = create_engine(
        f"sqlite:///{tmp_path / 'race.db'}",
        connect_args={"check_same_thread": False, "timeout": 30},
    )
    Base.metadata.create_all(engine)
    TestSession = sessionmaker(bind=engine, autocommit=False, autoflush=False)
    try:
        yield TestSession
    finally:
        engine.dispose()
        shutil.rmtree(f"/tmp/bot-cmd-{BOT_ID}", ignore_errors=True)


def _seed_position(session, quantity=100):
    position = Position(
        user_id=USER_ID,
        bot_id=BOT_ID,
        strategy_id=1,
        strategy_name="ORB",
        symbol=SYMBOL,
        side="BUY",
        quantity=quantity,
        entry_price=100.0,
        entry_time=datetime(2026, 5, 18, 9, 30, 0, 123456, tzinfo=IST),
        stop_loss=95.0,
        take_profit=120.0,
        peak_price=101.0,
        low_price=99.0,
    )
    session.add(position)
    session.commit()


def _wire_close(monkeypatch, TestSession, market_price_hook):
    from contextlib import nullcontext

    monkeypatch.setattr(orders_module, "get_paper_trader", lambda user_id: _FakeTrader())
    # The per-user API lock is per process; a bot or a second API worker is a
    # different process, so the DB race has to be exercised without it.
    monkeypatch.setattr(orders_module, "paper_trader_lock", lambda user_id: nullcontext())
    monkeypatch.setattr(orders_module, "_get_market_price", market_price_hook)
    monkeypatch.setattr("db.database.SessionLocal", TestSession)


def _close():
    """Run the real handler once; return ("closed"|"http", payload)."""
    try:
        payload = orders_module.close_position(
            ClosePositionRequest(symbol=SYMBOL, exit_price=110.0, reason="MANUAL"),
            user=SimpleNamespace(id=USER_ID),
        )
        return "closed", payload
    except HTTPException as exc:
        return "http", exc.status_code


def _run(target):
    thread = threading.Thread(target=target)
    thread.start()
    return thread


def _join_all(threads, timeout=10.0):
    for thread in threads:
        thread.join(timeout)
        assert not thread.is_alive(), "worker thread did not finish"


def test_two_api_closers_book_exactly_one_trade(race_sessions, monkeypatch):
    TestSession = race_sessions
    with TestSession() as session:
        _seed_position(session)

    both_read = threading.Barrier(2)
    calls = iter(range(10))

    def hook(symbol):
        # Both closers hold their snapshot before either writes.
        if next(calls) < 2:
            both_read.wait(timeout=5)
        return None

    _wire_close(monkeypatch, TestSession, hook)

    results = []
    threads = [_run(lambda: results.append(_close())) for _ in range(2)]
    _join_all(threads)

    with TestSession() as session:
        trades = session.query(Trade).all()
        remaining = session.query(Position).all()

    assert sorted(kind for kind, _ in results) == ["closed", "http"]
    assert ("http", 404) in results, f"loser must not 500: {results}"
    assert len(trades) == 1
    assert trades[0].quantity == 100
    assert remaining == []


def test_bot_close_during_api_close_does_not_double_book(race_sessions, monkeypatch):
    TestSession = race_sessions
    with TestSession() as session:
        _seed_position(session)

    api_read = threading.Event()
    bot_done = threading.Event()

    def hook(symbol):
        api_read.set()
        assert bot_done.wait(5)
        return None

    _wire_close(monkeypatch, TestSession, hook)

    def bot_close():
        try:
            with TestSession() as session:
                position = session.query(Position).filter(Position.symbol == SYMBOL).one()
                session.add(
                    Trade(
                        user_id=USER_ID,
                        bot_id=BOT_ID,
                        strategy_id=1,
                        strategy_name="ORB",
                        symbol=SYMBOL,
                        side="BUY",
                        quantity=position.quantity,
                        entry_price=position.entry_price,
                        # Journal timestamps are second precision: a different
                        # trade identity than the API's microsecond copy.
                        entry_time=position.entry_time.replace(microsecond=0),
                        exit_price=111.0,
                        exit_time=datetime.now(IST),
                        pnl=1100.0,
                        pnl_pct=11.0,
                        costs=1.0,
                        net_pnl=1099.0,
                        exit_reason="TAKE_PROFIT",
                        reason="bot exit",
                        source="live",
                    )
                )
                session.delete(position)
                session.commit()
        finally:
            bot_done.set()

    results = []
    api_thread = _run(lambda: results.append(_close()))
    assert api_read.wait(5)
    bot_thread = _run(bot_close)
    _join_all([bot_thread, api_thread])

    with TestSession() as session:
        trades = session.query(Trade).all()
        remaining = session.query(Position).all()

    # The bot already booked the close: the API must not book a second trade
    # for the same position (double credit).
    assert len(trades) == 1
    assert trades[0].exit_reason == "TAKE_PROFIT"
    assert remaining == []
    assert results == [("http", 404)]


def test_bot_quantity_update_is_not_lost(race_sessions, monkeypatch):
    TestSession = race_sessions
    with TestSession() as session:
        _seed_position(session)

    api_read = threading.Event()
    qty_updated = threading.Event()

    def hook(symbol):
        api_read.set()
        assert qty_updated.wait(5)
        return None

    _wire_close(monkeypatch, TestSession, hook)

    def bot_partial_close():
        try:
            with TestSession() as session:
                position = session.query(Position).filter(Position.symbol == SYMBOL).one()
                position.quantity = 60
                session.commit()
        finally:
            qty_updated.set()

    results = []
    api_thread = _run(lambda: results.append(_close()))
    assert api_read.wait(5)
    bot_thread = _run(bot_partial_close)
    _join_all([bot_thread, api_thread])

    assert results == [("http", 409)]
    with TestSession() as session:
        assert session.query(Trade).count() == 0
        position = session.query(Position).one()
        assert position.quantity == 60


def test_single_close_books_one_trade_and_correct_pnl(race_sessions, monkeypatch):
    TestSession = race_sessions
    with TestSession() as session:
        _seed_position(session)

    _wire_close(monkeypatch, TestSession, lambda symbol: None)

    kind, payload = _close()

    assert kind == "closed"
    assert payload["pnl"] == 1000.0  # (110 - 100) * 100
    assert payload["exit_reason"] == "MANUAL_CLOSE"
    with TestSession() as session:
        trade = session.query(Trade).one()
        assert trade.quantity == 100
        assert trade.pnl == 1000.0
        assert trade.net_pnl == round(1000.0 - trade.costs, 2)
        assert session.query(Position).count() == 0


class _CountTrader:
    """Trader double for the update-prices trade-count race."""

    def __init__(self, entered, release):
        self.trades = []
        self._lock = threading.RLock()
        self._entered = entered
        self._release = release

    def order_lock(self):
        return self._lock

    def update_prices(self, prices):
        self._entered.set()
        assert self._release.wait(5)
        self.trades.append(object())

    def close_position(self, symbol, exit_price, exit_reason):
        self.trades.append(object())
        return SimpleNamespace(
            trade_id="T1",
            symbol=symbol,
            pnl=0.0,
            pnl_pct=0.0,
            net_pnl=0.0,
            exit_reason=SimpleNamespace(value="MANUAL"),
        )

    def get_portfolio_status(self):
        return {}

    def get_positions(self):
        return []


def test_update_prices_count_not_skewed_by_concurrent_close(monkeypatch):
    entered = threading.Event()
    release = threading.Event()
    trader = _CountTrader(entered, release)
    monkeypatch.setattr(portfolio_module, "get_paper_trader", lambda user_id: trader)
    monkeypatch.setattr(orders_module, "get_paper_trader", lambda user_id: trader)

    user = SimpleNamespace(id=USER_ID)
    results = {}

    def call_update():
        results["update"] = portfolio_module.update_prices(
            UpdatePricesRequest(prices={}), user=user
        )

    def call_close():
        results["close"] = orders_module.close_position(
            ClosePositionRequest(symbol=SYMBOL, exit_price=110.0, reason="MANUAL"),
            user=user,
        )

    update_thread = _run(call_update)
    assert entered.wait(5)
    close_thread = _run(call_close)
    # Give the concurrent close time to append while update_prices is still
    # running; with the lock held it can only wait.
    time.sleep(0.2)
    release.set()
    _join_all([update_thread, close_thread])

    assert results["update"]["trades_closed"] == 1
