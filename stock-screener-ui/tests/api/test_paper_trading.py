"""
Paper Trading API Tests

Tests for paper trading endpoints from api/paper_trading.py:

Test categories:
1. Portfolio management (GET, POST reset)
2. Positions management (GET all, GET by symbol)
3. Orders (POST create, DELETE close)
4. Signals (GET, POST generate)
5. Trade history (GET trades, GET summary)
6. Runner control (start, stop, status, logs, snapshot)
7. Configuration (GET, PUT)
"""

import pytest
import os
import sys
import json
import signal
import tempfile
import shutil
import threading
from contextlib import nullcontext
from pathlib import Path
from datetime import datetime
from unittest.mock import Mock, patch, MagicMock, AsyncMock

sys.path.insert(0, str(Path(__file__).parent.parent.parent))
sys.path.insert(0, str(Path(__file__).parent.parent.parent.parent))

from fastapi.testclient import TestClient
from fastapi import FastAPI

from api.paper_trading import router as paper_router

pytestmark = pytest.mark.unit


@pytest.fixture
def temp_journals_dir():
    """Create a temporary directory for journal files."""
    temp_dir = tempfile.mkdtemp()
    yield temp_dir
    shutil.rmtree(temp_dir, ignore_errors=True)


@pytest.fixture
def mock_paper_trader():
    """Mock PaperTrader instance."""
    trader = MagicMock()
    trader.initial_capital = 1_000_000
    trader.cash = 1_000_000
    trader.margin_used = 0.0
    trader.positions = {}
    trader.pending_orders = {}
    trader.trades = []
    trader._order_counter = 0
    trader._trade_counter = 0
    trader.daily_pnl = 0.0
    trader.daily_trades = 0
    trader.user_id = 1
    trader.strategy_id = 7
    trader.strategy_name = "ORB Conservative"

    def get_portfolio_status():
        return {
            "initial_capital": trader.initial_capital,
            "cash": trader.cash,
            "margin_used": trader.margin_used,
            "total_value": trader.cash + trader.margin_used,
            "unrealized_pnl": 0.0,
            "unrealized_pnl_net": 0.0,
            "daily_pnl": trader.daily_pnl,
            "realized_pnl_today": 0.0,
            "realized_pnl_today_net": 0.0,
            "day_start_total_value": trader.initial_capital,
            "total_pnl": 0.0,
            "daily_pnl_pct": 0.0,
            "total_pnl_pct": 0.0,
            "daily_trades": trader.daily_trades,
            "positions": len(trader.positions),
            "open_positions": len(trader.positions),
        }

    def get_positions():
        return list(trader.positions.values())

    def place_order(symbol, side, quantity, price, stop_loss, take_profit,
                    strategy_id=None, strategy_name=None):
        from trading.paper_trader import PaperOrder, OrderSide, OrderStatus
        trader._order_counter += 1
        order = PaperOrder(
            order_id=f"ORD-{trader._order_counter}",
            symbol=symbol.upper(),
            side=OrderSide[side.upper()] if isinstance(side, str) else side,
            quantity=quantity,
            price=price,
            stop_loss=stop_loss,
            take_profit=take_profit,
            timestamp=datetime.now(),
            status=OrderStatus.FILLED,
            fill_price=price,
            fill_time=datetime.now(),
        )
        trader.pending_orders[order.order_id] = order

        # Simulate filled order - update position
        from trading.paper_trader import PaperPosition
        if symbol.upper() in trader.positions:
            pos = trader.positions[symbol.upper()]
            pos.quantity += quantity
        else:
            trader.positions[symbol.upper()] = PaperPosition(
                symbol=symbol.upper(),
                side=OrderSide[side.upper()] if isinstance(side, str) else side,
                quantity=quantity,
                entry_price=price,
                stop_loss=stop_loss,
                take_profit=take_profit,
                entry_time=datetime.now(),
                current_price=price,
                strategy_id=trader.strategy_id if strategy_id is None else strategy_id,
                strategy_name=trader.strategy_name if strategy_name is None else strategy_name,
            )
        trader.cash -= (price * quantity)
        trader.margin_used += (price * quantity)
        return order

    def close_position(symbol, exit_price, exit_reason):
        from trading.paper_trader import PaperTrade, ExitReason, OrderSide
        symbol = symbol.upper()
        if symbol not in trader.positions:
            return None

        pos = trader.positions[symbol]
        trader._trade_counter += 1

        pnl = (exit_price - pos.entry_price) * pos.quantity
        pnl_pct = (pnl / (pos.entry_price * pos.quantity)) * 100

        trade = PaperTrade(
            trade_id=f"TRD-{trader._trade_counter}",
            symbol=symbol,
            side=pos.side,
            quantity=pos.quantity,
            entry_price=pos.entry_price,
            exit_price=exit_price,
            entry_time=pos.entry_time,
            exit_time=datetime.now(),
            pnl=pnl,
            pnl_pct=pnl_pct,
            exit_reason=exit_reason if isinstance(exit_reason, ExitReason) else ExitReason.MANUAL,
        )
        trader.trades.append(trade)
        trader.cash += (exit_price * pos.quantity)
        trader.margin_used -= (pos.entry_price * pos.quantity)
        del trader.positions[symbol]
        return trade

    from trading.paper_trader import ExitReason, OrderSide

    def update_prices(prices):
        closed_trades = []
        for symbol, price in prices.items():
            if symbol in trader.positions:
                pos = trader.positions[symbol]
                pos.current_price = price
                pos.unrealized_pnl = (price - pos.entry_price) * pos.quantity

                if pos.side == OrderSide.BUY:
                    if price <= pos.stop_loss or price >= pos.take_profit:
                        reason = ExitReason.STOP_LOSS if price <= pos.stop_loss else ExitReason.TAKE_PROFIT
                        trade = close_position(symbol, price, reason)
                        if trade:
                            closed_trades.append(trade)
                else:
                    if price >= pos.stop_loss or price <= pos.take_profit:
                        reason = ExitReason.STOP_LOSS if price >= pos.stop_loss else ExitReason.TAKE_PROFIT
                        trade = close_position(symbol, price, reason)
                        if trade:
                            closed_trades.append(trade)
        return closed_trades
    def close_all_positions(prices, exit_reason=None):
        from trading.paper_trader import ExitReason as _ER
        er = exit_reason if exit_reason is not None else _ER.MANUAL
        closed = 0
        for symbol in list(trader.positions.keys()):
            if symbol in prices:
                trade = close_position(symbol, prices[symbol], er)
                if trade:
                    closed += 1
        return closed
    trader.get_portfolio_status = get_portfolio_status
    trader.get_positions = get_positions
    trader.place_order = place_order
    trader.close_position = close_position
    trader.update_prices = update_prices
    trader.close_all_positions = close_all_positions

    return trader


@pytest.fixture
def mock_risk_manager():
    """Mock RiskManager instance."""
    manager = MagicMock()

    def validate_trade(capital, cash, current_positions, current_exposure,
                       entry_price, stop_loss, take_profit, side="BUY"):
        if side == "BUY":
            risk = abs(entry_price - stop_loss)
            reward = abs(take_profit - entry_price)
        else:
            risk = abs(stop_loss - entry_price)
            reward = abs(entry_price - take_profit)

        risk_pct = risk / entry_price * 100 if entry_price > 0 else 0
        reward_pct = reward / entry_price * 100 if entry_price > 0 else 0
        rr_ratio = reward / risk if risk > 0 else 0

        if rr_ratio < 2:
            return {
                'valid': False,
                'shares': 0,
                'trade_value': 0,
                'risk_amount': 0,
                'risk_pct': round(risk_pct, 2),
                'reward_pct': round(reward_pct, 2),
                'rr_ratio': round(rr_ratio, 2),
                'reason': f"Risk/reward ratio ({rr_ratio:.1f}) too low. Minimum 1:2 required."
            }

        shares = int((capital * 0.01) / risk) if risk > 0 else 0
        trade_value = shares * entry_price

        if trade_value > cash:
            return {
                'valid': False,
                'shares': shares,
                'trade_value': round(trade_value, 2),
                'risk_amount': round(shares * risk, 2),
                'risk_pct': round(risk_pct, 2),
                'reward_pct': round(reward_pct, 2),
                'rr_ratio': round(rr_ratio, 2),
                'reason': f"Insufficient cash (need ₹{trade_value:,.0f}, have ₹{cash:,.0f})"
            }

        return {
            'valid': True,
            'shares': shares,
            'trade_value': round(trade_value, 2),
            'risk_amount': round(shares * risk, 2),
            'risk_pct': round(risk_pct, 2),
            'reward_pct': round(reward_pct, 2),
            'rr_ratio': round(rr_ratio, 2),
            'reason': 'Trade validated successfully'
        }

    def get_config():
        return {
            'max_positions': 5,
            'max_capital_per_trade': 0.10,
            'max_daily_loss': 0.02,
            'max_total_exposure': 0.50,
            'risk_per_trade': 0.01,
        }

    manager.validate_trade = validate_trade
    manager.get_config = get_config
    return manager


@pytest.fixture
def mock_journal():
    """Mock TradeJournal instance."""
    journal = MagicMock()
    journal.trades = []

    def log_trade(trade_data, notes="", strategy_id=0, strategy_name=""):
        record = MagicMock()
        for k, v in trade_data.items():
            setattr(record, k, v)
        record.notes = notes
        record.strategy_id = trade_data.get('strategy_id', strategy_id)
        record.strategy_name = trade_data.get('strategy_name', strategy_name)
        journal.trades.append(record)
        return record

    def get_performance_summary():
        return {
            'total_trades': len(journal.trades),
            'winners': sum(1 for t in journal.trades if t.net_pnl > 0),
            'losers': sum(1 for t in journal.trades if t.net_pnl < 0),
            'total_pnl': sum(t.pnl for t in journal.trades),
            'net_pnl': sum(t.net_pnl for t in journal.trades),
            'win_rate': sum(1 for t in journal.trades if t.net_pnl > 0) / len(journal.trades) if journal.trades else 0,
        }

    journal.log_trade = log_trade
    journal.get_performance_summary = get_performance_summary
    journal.save_journal = MagicMock()
    return journal


@pytest.fixture
def app(mock_paper_trader, mock_risk_manager, mock_journal, temp_journals_dir):
    """Create test FastAPI app with mocked dependencies."""
    app = FastAPI()
    app.include_router(paper_router)

    from unittest.mock import MagicMock as _MagicMock
    from api.auth import get_current_user

    mock_user = _MagicMock()
    mock_user.id = 1
    mock_user.email = "test@example.com"
    app.dependency_overrides[get_current_user] = lambda: mock_user

    # Mock the global functions
    def get_paper_trader_mock(user_id=None):
        return mock_paper_trader

    def reset_paper_trader_mock(user_id=None, capital=1_000_000):
        mock_paper_trader.initial_capital = capital
        mock_paper_trader.cash = capital
        mock_paper_trader.margin_used = 0
        mock_paper_trader.positions.clear()
        mock_paper_trader.pending_orders.clear()
        mock_paper_trader.trades.clear()
        return mock_paper_trader

    def get_risk_manager_mock():
        return mock_risk_manager

    def get_journal_mock(user_id=None):
        return mock_journal

    # Patch at every import location since modules import the functions directly
    with patch('api.paper.portfolio.get_paper_trader', side_effect=get_paper_trader_mock), \
         patch('api.paper.endpoints.get_paper_trader', side_effect=get_paper_trader_mock), \
         patch('api.paper.endpoints.get_risk_manager', side_effect=get_risk_manager_mock), \
         patch('api.paper.endpoints.get_journal', side_effect=get_journal_mock, create=True), \
         patch('api.paper.orders.get_paper_trader', side_effect=get_paper_trader_mock), \
         patch('api.paper.orders.get_risk_manager', side_effect=get_risk_manager_mock), \
         patch('api.paper.orders.get_journal', side_effect=get_journal_mock, create=True), \
         patch('api.paper.history.get_journal', side_effect=get_journal_mock, create=True), \
         patch('api.paper.paper_api.get_paper_trader', side_effect=get_paper_trader_mock), \
         patch('api.paper.paper_api.get_journal', side_effect=get_journal_mock, create=True), \
         patch('trading.paper_trader.get_paper_trader', side_effect=get_paper_trader_mock), \
         patch('trading.paper_trader.reset_paper_trader', side_effect=reset_paper_trader_mock), \
         patch('trading.risk_manager.get_risk_manager', side_effect=get_risk_manager_mock):

        yield app


@pytest.fixture
def client(app):
    """Create test client."""
    return TestClient(app)


@pytest.fixture
def isolated_session_factory(test_engine):
    """Real in-memory SQLite session factory; never touches the ambient file DB."""
    from sqlalchemy.orm import sessionmaker
    return sessionmaker(bind=test_engine, autocommit=False, autoflush=False)



class TestPortfolioManagement:
    """Tests for portfolio endpoints."""

    def test_get_portfolio_with_positions(self, client, mock_paper_trader):
        """Test GET /api/paper/portfolio with positions."""
        from trading.paper_trader import PaperPosition, OrderSide
        mock_paper_trader.positions["RELIANCE"] = PaperPosition(
            symbol="RELIANCE",
            side=OrderSide.BUY,
            quantity=100,
            entry_price=2500.0,
            stop_loss=2475.0,
            take_profit=2575.0,
            entry_time=datetime.now(),
            current_price=2520.0,
            unrealized_pnl=2000.0,
        )
        mock_paper_trader.cash = 750000.0
        mock_paper_trader.margin_used = 250000.0

        response = client.get("/api/paper/portfolio")

        assert response.status_code == 200
        data = response.json()
        assert data["cash"] == 750000.0
        assert data["margin_used"] == 250000.0
        assert data["initial_capital"] == 1_000_000
        assert data["total_value"] >= data["cash"]
        assert "total_pnl" in data
        assert "daily_pnl" in data
        assert "realized_pnl_today_net" in data
        assert "unrealized_pnl_net" in data
        assert "day_start_total_value" in data
        assert "daily_pnl_pct" in data
        assert data["daily_pnl"] == pytest.approx(
            data["realized_pnl_today_net"] + data["unrealized_pnl_net"], abs=0.02
        )
        if data["day_start_total_value"]:
            assert data["daily_pnl_pct"] == pytest.approx(
                data["daily_pnl"] / data["day_start_total_value"] * 100, abs=0.02
            )

    def test_get_empty_portfolio(self, client, mock_paper_trader):
        """Test GET /api/paper/portfolio with no positions."""
        mock_paper_trader.positions.clear()
        mock_paper_trader.cash = 1_000_000.0
        mock_paper_trader.margin_used = 0.0

        response = client.get("/api/paper/portfolio")

        assert response.status_code == 200
        data = response.json()
        assert data["positions"] == 0
        assert data["cash"] == 1_000_000.0
        assert data["margin_used"] == 0.0

    def test_reset_portfolio(self, client, mock_paper_trader):
        """Test POST /api/paper/reset."""
        # Add some data first
        mock_paper_trader.positions["TCS"] = MagicMock()
        mock_paper_trader.cash = 500000.0

        response = client.post("/api/paper/reset", json={"capital": 500000.0})

        assert response.status_code == 200
        data = response.json()
        assert data["status"] == "success"
        assert "Reset with capital" in data["message"]
        assert "portfolio" in data

    def test_reset_portfolio_default_capital(self, client, mock_paper_trader):
        """Test POST /api/paper/reset with default capital."""
        response = client.post("/api/paper/reset", json={})

        assert response.status_code == 200
        data = response.json()
        assert data["status"] == "success"
        # The message contains ₹ symbol and formatted number with commas
        assert "1,000,000" in data["message"]



class TestPositionsManagement:
    """Tests for positions endpoints."""

    def test_get_all_positions(self, client, mock_paper_trader):
        """Test GET /api/paper/positions."""
        mock_paper_trader.positions = {
            "RELIANCE": {
                "symbol": "RELIANCE",
                "side": "BUY",
                "quantity": 100,
                "entry_price": 2500.0,
                "stop_loss": 2450.0,
                "take_profit": 2550.0,
                "entry_time": datetime.now().isoformat(),
                "current_price": 2525.0,
                "unrealized_pnl": 2500.0,
                "unrealized_pnl_pct": 1.0,
            },
            "TCS": {
                "symbol": "TCS",
                "side": "BUY",
                "quantity": 50,
                "entry_price": 3500.0,
                "stop_loss": 3430.0,
                "take_profit": 3570.0,
                "entry_time": datetime.now().isoformat(),
                "current_price": 3535.0,
                "unrealized_pnl": 1750.0,
                "unrealized_pnl_pct": 1.0,
            }
        }

        response = client.get("/api/paper/positions")

        assert response.status_code == 200
        data = response.json()
        assert data["count"] == 2
        assert len(data["positions"]) == 2
        assert any(p["symbol"] == "RELIANCE" for p in data["positions"])
        for p in data["positions"]:
            assert p["pnl"] == p["unrealized_pnl"]
            assert p["pnl_pct"] == p["unrealized_pnl_pct"]
            assert p["pnl_gross"] == p["unrealized_pnl"]
            assert p["costs_est_entry"] > 0
            assert p["pnl_net_unrealized"] == pytest.approx(
                p["unrealized_pnl"] - p["costs_est_entry"], abs=0.01
            )
            assert p["lot_size"] is None
            assert p["qty_units"] == p["quantity"]

    def test_get_positions_when_empty(self, client, mock_paper_trader):
        """Test GET /api/paper/positions when no positions."""
        mock_paper_trader.positions.clear()

        response = client.get("/api/paper/positions")

        assert response.status_code == 200
        data = response.json()
        assert data["count"] == 0
        assert data["positions"] == []



class TestOrderManagement:
    """Tests for order endpoints."""

    def test_place_buy_order_sufficient_funds(self, client, mock_paper_trader, mock_risk_manager):
        """Test POST /api/paper/order with sufficient funds."""
        order_data = {
            "symbol": "RELIANCE",
            "side": "BUY",
            "quantity": 100,
            "price": 2500.0,
            "stop_loss": 2475.0,
            "take_profit": 2575.0,
        }

        response = client.post("/api/paper/order", json=order_data)

        assert response.status_code == 200
        data = response.json()
        assert "order_id" in data
        assert data["symbol"] == "RELIANCE"
        assert data["side"] == "BUY"
        assert data["quantity"] == 100
        assert data["price"] == 2500.0
        assert "status" in data

    def test_place_order_without_strategy_id_keeps_default(self, client, mock_paper_trader):
        """Omitting strategy_id leaves the trader's default strategy attribution intact."""
        with patch.object(mock_paper_trader, "place_order", wraps=mock_paper_trader.place_order) as spy:
            response = client.post("/api/paper/order", json={
                "symbol": "RELIANCE",
                "side": "BUY",
                "quantity": 100,
                "price": 2500.0,
                "stop_loss": 2475.0,
                "take_profit": 2575.0,
            })

        assert response.status_code == 200
        data = response.json()
        assert data["strategy_id"] == 7
        assert data["strategy_name"] == "ORB Conservative"
        pos = mock_paper_trader.positions["RELIANCE"]
        assert pos.strategy_id == 7
        assert pos.strategy_name == "ORB Conservative"
        assert "strategy_id" not in spy.call_args.kwargs
        assert "strategy_name" not in spy.call_args.kwargs

    @pytest.mark.parametrize("strategy_id", [
        "00c13ada-1106-48b5-bd2d-a203c8cf27c6",
        24,
        "24",
    ])
    def test_place_order_resolves_registered_strategy(
        self, client, mock_paper_trader, strategy_id
    ):
        """A registered strategy UUID/internal id tags the position and response with its DB name."""
        config = MagicMock()
        config.id = 24
        config.uuid = "00c13ada-1106-48b5-bd2d-a203c8cf27c6"
        config.name = "WM Structural 1m/5m (Causal)"
        config.strategy_type = "WM_STRUCTURAL"
        mock_db = MagicMock()
        mock_db.__enter__.return_value.query.return_value.filter.return_value.first.return_value = config

        with patch("db.database.SessionLocal", return_value=mock_db), \
             patch.object(mock_paper_trader, "place_order", wraps=mock_paper_trader.place_order) as spy:
            response = client.post("/api/paper/order", json={
                "symbol": "RELIANCE",
                "side": "BUY",
                "quantity": 100,
                "price": 2500.0,
                "stop_loss": 2475.0,
                "take_profit": 2575.0,
                "strategy_id": strategy_id,
            })

        assert response.status_code == 200
        data = response.json()
        assert data["strategy_id"] == 24
        assert data["strategy_name"] == "WM Structural 1m/5m (Causal)"
        pos = mock_paper_trader.positions["RELIANCE"]
        assert pos.strategy_id == 24
        assert pos.strategy_name == "WM Structural 1m/5m (Causal)"
        assert spy.call_args.kwargs["strategy_id"] == 24
        assert spy.call_args.kwargs["strategy_name"] == "WM Structural 1m/5m (Causal)"

    @pytest.mark.parametrize("strategy_id", [
        "00000000-0000-0000-0000-000000000000",
        999999,
        "not-a-strategy",
    ])
    def test_place_order_unknown_strategy_id_returns_422(self, client, strategy_id):
        """Unknown or invalid strategy_id is rejected before any order is placed."""
        mock_db = MagicMock()
        mock_db.__enter__.return_value.query.return_value.filter.return_value.first.return_value = None

        with patch("db.database.SessionLocal", return_value=mock_db):
            response = client.post("/api/paper/order", json={
                "symbol": "RELIANCE",
                "side": "BUY",
                "quantity": 100,
                "price": 2500.0,
                "stop_loss": 2475.0,
                "take_profit": 2575.0,
                "strategy_id": strategy_id,
            })

        assert response.status_code == 422
        assert "Unknown strategy_id" in str(response.json()["detail"])

    def test_place_order_explicit_strategy_name_without_id(self, client, mock_paper_trader):
        """An explicit strategy_name without an id is passed through without inventing an id."""
        with patch.object(mock_paper_trader, "place_order", wraps=mock_paper_trader.place_order) as spy:
            response = client.post("/api/paper/order", json={
                "symbol": "RELIANCE",
                "side": "BUY",
                "quantity": 100,
                "price": 2500.0,
                "stop_loss": 2475.0,
                "take_profit": 2575.0,
                "strategy_name": "Custom Desk",
            })

        assert response.status_code == 200
        assert response.json()["strategy_name"] == "Custom Desk"
        assert response.json()["strategy_id"] == 7
        assert "strategy_id" not in spy.call_args.kwargs
        assert spy.call_args.kwargs["strategy_name"] == "Custom Desk"

    def test_place_sell_order(self, client, mock_paper_trader):
        """Test POST /api/paper/order for SELL."""
        order_data = {
            "symbol": "RELIANCE",
            "side": "SELL",
            "quantity": 100,
            "price": 2500.0,
            "stop_loss": 2550.0,  # Risk: 50
            "take_profit": 2400.0,  # Reward: 100 (RR = 2.0)
        }

        response = client.post("/api/paper/order", json=order_data)

        assert response.status_code == 200
        data = response.json()
        assert data["side"] == "SELL"

    def test_place_order_invalid_side(self, client):
        """Test POST /api/paper/order with invalid side."""
        order_data = {
            "symbol": "RELIANCE",
            "side": "INVALID",
            "quantity": 100,
            "price": 2500.0,
            "stop_loss": 2475.0,
            "take_profit": 2575.0,
        }

        response = client.post("/api/paper/order", json=order_data)

        assert response.status_code == 400
        assert "Invalid side" in response.json()["detail"]

    def test_place_order_insufficient_funds(self, client, mock_risk_manager):
        """Test POST /api/paper/order with insufficient funds."""
        original_validate = mock_risk_manager.validate_trade

        def reject_trade(*args, **kwargs):
            return {
                'valid': False,
                'reason': 'Insufficient cash (need ₹500,000, have ₹100,000)',
                'shares': 0,
                'trade_value': 500000,
                'risk_amount': 0,
                'risk_pct': 0,
                'reward_pct': 0,
                'rr_ratio': 0,
            }

        mock_risk_manager.validate_trade = reject_trade

        order_data = {
            "symbol": "RELIANCE",
            "side": "BUY",
            "quantity": 1000,
            "price": 2500.0,
            "stop_loss": 2475.0,
            "take_profit": 2575.0,
        }

        response = client.post("/api/paper/order", json=order_data)

        assert response.status_code == 400
        assert "Insufficient" in response.json()["detail"]

        mock_risk_manager.validate_trade = original_validate

    def test_place_order_invalid_risk_reward(self, client, mock_risk_manager):
        """Test POST /api/paper/order with poor risk/reward ratio."""
        original_validate = mock_risk_manager.validate_trade

        def reject_rr(*args, **kwargs):
            return {
                'valid': False,
                'reason': 'Risk/reward ratio (1.5) too low. Minimum 1:2 required.',
                'shares': 0,
                'trade_value': 0,
                'risk_amount': 0,
                'risk_pct': 0.4,
                'reward_pct': 0.6,
                'rr_ratio': 1.5,
            }

        mock_risk_manager.validate_trade = reject_rr

        order_data = {
            "symbol": "RELIANCE",
            "side": "BUY",
            "quantity": 100,
            "price": 2500.0,
            "stop_loss": 2490.0,
            "take_profit": 2515.0,
        }

        response = client.post("/api/paper/order", json=order_data)

        assert response.status_code == 400
        assert "Risk/reward" in response.json()["detail"]

        mock_risk_manager.validate_trade = original_validate

    def _cancelled_order(self, mock_paper_trader, fill_quantity):
        """Make the mock trader return a CANCELLED order like the real engine can."""
        from trading.paper_trader import PaperOrder, OrderStatus

        def cancelled(symbol, side, quantity, price, stop_loss, take_profit, **kwargs):
            return PaperOrder(
                order_id="ORD-CANCELLED",
                symbol=symbol,
                side=side,
                quantity=fill_quantity,
                price=price,
                stop_loss=stop_loss,
                take_profit=take_profit,
                timestamp=datetime.now(),
                status=OrderStatus.CANCELLED,
            )

        mock_paper_trader.place_order = cancelled

    def test_place_order_cancelled_duplicate_reports_reason(self, client, mock_paper_trader):
        """A duplicate position is cancelled with an actionable reason_code."""
        from trading.paper_trader import PaperPosition, OrderSide

        mock_paper_trader.positions["RELIANCE"] = PaperPosition(
            symbol="RELIANCE",
            side=OrderSide.BUY,
            quantity=10,
            entry_price=2500.0,
            stop_loss=2475.0,
            take_profit=2575.0,
            entry_time=datetime.now(),
        )
        self._cancelled_order(mock_paper_trader, fill_quantity=10)

        response = client.post("/api/paper/order", json={
            "symbol": "RELIANCE",
            "side": "BUY",
            "quantity": 100,
            "price": 2500.0,
            "stop_loss": 2475.0,
            "take_profit": 2575.0,
        })

        assert response.status_code == 200
        data = response.json()
        assert data["status"] == "CANCELLED"
        assert data["reason_code"] == "duplicate_position"
        assert "RELIANCE" in data["message"]
        assert "Close" in data["message"]

    def test_place_order_cancelled_partial_fill_reports_insufficient_cash(self, client, mock_paper_trader):
        """A cancelled order with a partial quantity is labelled insufficient_cash."""
        mock_paper_trader.positions.clear()
        self._cancelled_order(mock_paper_trader, fill_quantity=10)

        response = client.post("/api/paper/order", json={
            "symbol": "RELIANCE",
            "side": "BUY",
            "quantity": 100,
            "price": 2500.0,
            "stop_loss": 2475.0,
            "take_profit": 2575.0,
        })

        assert response.status_code == 200
        data = response.json()
        assert data["status"] == "CANCELLED"
        assert data["reason_code"] == "insufficient_cash"
        assert "Not enough cash" in data["message"]
        assert "Reduce quantity or close a position" in data["message"]

    def test_place_order_cancelled_no_fill_reports_reason(self, client, mock_paper_trader):
        """A cancelled full-size order that cash could cover is labelled no_fill."""
        mock_paper_trader.positions.clear()
        mock_paper_trader.slippage_pct = 0.0
        self._cancelled_order(mock_paper_trader, fill_quantity=100)

        response = client.post("/api/paper/order", json={
            "symbol": "RELIANCE",
            "side": "BUY",
            "quantity": 100,
            "price": 2500.0,
            "stop_loss": 2475.0,
            "take_profit": 2575.0,
        })

        assert response.status_code == 200
        data = response.json()
        assert data["status"] == "CANCELLED"
        assert data["reason_code"] == "no_fill"
        assert "did not fill" in data["message"]

    def test_place_order_max_positions_includes_guidance(self, client, mock_risk_manager):
        """Max-positions rejection tells the user how to proceed."""
        mock_risk_manager.validate_trade = lambda **kwargs: {
            'valid': False,
            'reason': 'Max positions (5) reached',
        }

        response = client.post("/api/paper/order", json={
            "symbol": "RELIANCE",
            "side": "BUY",
            "quantity": 100,
            "price": 2500.0,
            "stop_loss": 2475.0,
            "take_profit": 2575.0,
        })

        assert response.status_code == 400
        detail = response.json()["detail"]
        assert detail.startswith("Max positions (5) reached")
        assert detail.endswith("Close a position before opening another.")

    def test_place_order_exposure_includes_guidance(self, client, mock_risk_manager):
        """Exposure rejection tells the user how to proceed."""
        mock_risk_manager.validate_trade = lambda **kwargs: {
            'valid': False,
            'reason': 'Total exposure (60.0%) would exceed limit (50%)',
        }

        response = client.post("/api/paper/order", json={
            "symbol": "RELIANCE",
            "side": "BUY",
            "quantity": 100,
            "price": 2500.0,
            "stop_loss": 2475.0,
            "take_profit": 2575.0,
        })

        assert response.status_code == 400
        detail = response.json()["detail"]
        assert detail.startswith("Total exposure")
        assert detail.endswith("Reduce quantity or close a position.")

    def test_close_db_fallback_error_returns_500_not_404(self, client, mock_paper_trader):
        """A DB failure while closing must not be reported as 'no position found'."""
        mock_paper_trader.positions.clear()
        mock_db = MagicMock()
        mock_db.query.side_effect = RuntimeError("db down")

        with patch("db.database.SessionLocal", return_value=mock_db):
            response = client.post("/api/paper/close", json={
                "symbol": "RELIANCE",
                "exit_price": 2500.0,
                "reason": "MANUAL",
            })

        assert response.status_code == 500
        detail = response.json()["detail"]
        assert detail["code"] == "close_failed"
        assert "RELIANCE" in detail["message"]
        assert "may still be open" in detail["message"]
        assert "refresh" in detail["message"].lower()

    def test_close_position(self, client, mock_paper_trader, mock_journal, isolated_session_factory):
        """Test POST /api/paper/close."""
        from trading.paper_trader import PaperPosition, OrderSide

        # First open a position
        mock_paper_trader.positions["RELIANCE"] = PaperPosition(
            symbol="RELIANCE",
            side=OrderSide.BUY,
            quantity=100,
            entry_price=2500.0,
            stop_loss=2475.0,
            take_profit=2575.0,
            entry_time=datetime.now(),
            current_price=2520.0,
        )

        close_data = {
            "symbol": "RELIANCE",
            "exit_price": 2550.0,
            "reason": "MANUAL",
        }

        with patch("db.database.SessionLocal", isolated_session_factory):
            response = client.post("/api/paper/close", json=close_data)

        assert response.status_code == 200
        data = response.json()
        assert "trade_id" in data
        assert data["symbol"] == "RELIANCE"
        assert "pnl" in data
        assert "net_pnl" in data
        assert data["exit_reason"] == "MANUAL"

    def test_in_memory_close_persists_trade_row_with_real_premiums(
        self, client, mock_paper_trader, isolated_session_factory
    ):
        """An in-memory PaperTrader close must land in Trade History with real premiums."""
        from config import IST
        from db.models import Trade as TradeModel
        from trading.paper_trader import OrderSide, PaperPosition

        entry_time = datetime(2026, 12, 30, 17, 36, 29, 385764, tzinfo=IST)
        mock_paper_trader.positions.clear()
        mock_paper_trader.positions["NIFTY25000CE"] = PaperPosition(
            symbol="NIFTY25000CE",
            side=OrderSide.BUY,
            quantity=65,
            entry_price=225.90,
            stop_loss=219.63,
            take_profit=244.71,
            entry_time=entry_time,
            current_price=224.55,
            peak_price=225.90,
            low_price=224.55,
            strategy_id=24,
            strategy_name="WM Structural 1m/5m (Causal)",
        )

        from backtest.costs import calculate_trading_costs
        expected_costs = calculate_trading_costs(225.90, 224.55, 65, "LONG")["total_costs"]
        expected_pnl = round((224.55 - 225.90) * 65, 2)

        def _close_with_costs(symbol, exit_price, exit_reason):
            trade = original_close(symbol, exit_price, exit_reason)
            # Mirror PaperTrader.close_position, which computes costs via its
            # config (sourced from backtest.costs constants).
            trade.costs = expected_costs
            trade.net_pnl = round(trade.pnl - expected_costs, 2)
            trade.peak_price = 225.90
            trade.low_price = 224.55
            return trade

        original_close = mock_paper_trader.close_position
        real_session = isolated_session_factory()
        spy = MagicMock(wraps=real_session)
        try:
            with patch("db.database.SessionLocal", return_value=spy), \
                 patch.object(mock_paper_trader, "close_position", side_effect=_close_with_costs):
                response = client.post(
                    "/api/paper/close",
                    json={"symbol": "NIFTY25000CE", "exit_price": 224.55, "reason": "MANUAL"},
                )
        finally:
            real_session.close()

        assert response.status_code == 200
        payload = response.json()
        assert payload["pnl"] == pytest.approx(expected_pnl, abs=0.01)
        assert payload["net_pnl"] == pytest.approx(round(expected_pnl - expected_costs, 2), abs=0.01)
        spy.add.assert_called_once()
        spy.commit.assert_called_once()

        with isolated_session_factory() as db:
            rows = db.query(TradeModel).all()
            assert len(rows) == 1
            row = rows[0]
            assert row.user_id == 1
            assert row.strategy_id == 24
            assert row.strategy_name == "WM Structural 1m/5m (Causal)"
            assert row.symbol == "NIFTY25000CE"
            assert row.side == "BUY"
            assert row.quantity == 65
            assert row.entry_price == 225.90
            assert row.exit_price == 224.55
            assert row.entry_time == entry_time
            assert row.exit_time is not None
            assert row.exit_time.tzinfo is not None
            assert row.stop_loss == 219.63
            assert row.take_profit == 244.71
            assert row.pnl == expected_pnl
            assert row.pnl_pct == round((224.55 - 225.90) / 225.90 * 100, 2)
            assert row.costs == expected_costs
            assert row.net_pnl == round(expected_pnl - expected_costs, 2)
            assert row.exit_reason == "MANUAL_CLOSE"
            assert "224.55" in (row.reason or "")
            assert row.peak_price == 225.90
            assert row.low_price == 224.55
            assert row.source == "live"
            assert row.is_test is False

    def test_in_memory_close_is_duplicate_safe(
        self, client, mock_paper_trader, isolated_session_factory
    ):
        """An already-booked trade_id (or entry identity) never writes a second row."""
        from config import IST
        from db.models import Trade as TradeModel
        from trading.paper_trader import OrderSide, PaperPosition

        entry_time = datetime(2026, 12, 30, 17, 36, 29, 385764, tzinfo=IST)

        def _seed_position():
            mock_paper_trader.positions.clear()
            mock_paper_trader.positions["NIFTY25100PE"] = PaperPosition(
                symbol="NIFTY25100PE",
                side=OrderSide.BUY,
                quantity=65,
                entry_price=139.85,
                stop_loss=129.45,
                take_profit=171.04,
                entry_time=entry_time,
                strategy_id=24,
                strategy_name="WM Structural 1m/5m (Causal)",
            )

        def _close():
            return client.post(
                "/api/paper/close",
                json={"symbol": "NIFTY25100PE", "exit_price": 138.50, "reason": "MANUAL"},
            )

        # Same numeric trade id as the in-memory PaperTrade ("TRD-1" -> 1).
        with isolated_session_factory() as db:
            db.add(TradeModel(
                id=1, user_id=1, strategy_id=24,
                strategy_name="WM Structural 1m/5m (Causal)",
                symbol="NIFTY25100PE", side="BUY", quantity=65,
                entry_price=139.85, exit_price=138.50, entry_time=entry_time,
                exit_time=datetime.now(IST), pnl=-87.75, pnl_pct=-0.97,
                costs=0.0, net_pnl=-87.75, exit_reason="MANUAL_CLOSE",
                source="live", is_test=False,
            ))
            db.commit()
        _seed_position()
        with patch("db.database.SessionLocal", isolated_session_factory):
            assert _close().status_code == 200
        with isolated_session_factory() as db:
            assert db.query(TradeModel).count() == 1

        # Same natural key with a different trade id must also stay single.
        with isolated_session_factory() as db:
            db.query(TradeModel).delete()
            db.add(TradeModel(
                id=50, user_id=1, strategy_id=24,
                strategy_name="WM Structural 1m/5m (Causal)",
                symbol="NIFTY25100PE", side="BUY", quantity=65,
                entry_price=139.85, exit_price=138.50, entry_time=entry_time,
                exit_time=datetime.now(IST), pnl=-87.75, pnl_pct=-0.97,
                costs=0.0, net_pnl=-87.75, exit_reason="MANUAL_CLOSE",
                source="live", is_test=False,
            ))
            db.commit()
        _seed_position()
        with patch("db.database.SessionLocal", isolated_session_factory):
            assert _close().status_code == 200
        with isolated_session_factory() as db:
            assert db.query(TradeModel).count() == 1
            assert db.query(TradeModel).one().id == 50

    def test_close_db_fallback_still_books_one_trade(
        self, client, mock_paper_trader, isolated_session_factory
    ):
        """Bot-managed DB positions still close through the fallback path."""
        from config import IST
        from db.models import Position as PositionModel, Trade as TradeModel

        mock_paper_trader.positions.clear()
        with isolated_session_factory() as db:
            db.add(PositionModel(
                user_id=1, bot_id=1, strategy_id=24,
                strategy_name="WM Structural 1m/5m (Causal)",
                symbol="SENSEX81500CE", side="BUY", quantity=20,
                entry_price=360.85,
                entry_time=datetime(2026, 12, 30, 17, 36, 29, 393204, tzinfo=IST),
                stop_loss=333.65, take_profit=442.45,
                peak_price=360.85, low_price=355.75,
            ))
            db.commit()

        with patch("db.database.SessionLocal", isolated_session_factory), \
             patch("api.paper.orders._get_market_price", return_value=None):
            response = client.post(
                "/api/paper/close",
                json={"symbol": "SENSEX81500CE", "exit_price": 355.75, "reason": "MANUAL"},
            )

        assert response.status_code == 200
        assert response.json()["pnl"] == -102.0
        assert response.json()["exit_reason"] == "MANUAL_CLOSE"
        with isolated_session_factory() as db:
            assert db.query(PositionModel).count() == 0
            trade = db.query(TradeModel).one()
            assert trade.entry_price == 360.85
            assert trade.exit_price == 355.75
            assert trade.strategy_id == 24
            assert trade.strategy_name == "WM Structural 1m/5m (Causal)"
            assert trade.net_pnl == round(-102.0 - trade.costs, 2)

    def test_close_nonexistent_position(self, client, mock_paper_trader, test_engine):
        """Test POST /api/paper/close for non-existent position."""
        from sqlalchemy.orm import sessionmaker

        mock_paper_trader.positions.clear()

        close_data = {
            "symbol": "NONEXISTENT",
            "exit_price": 100.0,
            "reason": "MANUAL",
        }

        # The DB fallback opens its own session; give it an empty in-memory
        # schema instead of the ambient file DB (empty on CI).
        with patch("db.database.SessionLocal", sessionmaker(bind=test_engine)):
            response = client.post("/api/paper/close", json=close_data)

        assert response.status_code == 404
        # The actual error message is "No position found for NONEXISTENT"
        assert "position" in response.json()["detail"].lower()

    def test_close_position_db_fallback(self, client, mock_paper_trader):
        """Test POST /api/paper/close with DB fallback for bot-managed LONG position."""
        from datetime import datetime
        from config import IST
        from unittest.mock import patch, MagicMock

        mock_paper_trader.positions.clear()

        pos = MagicMock()
        pos.user_id = 1
        pos.symbol = "RELIANCE"
        pos.side = "BUY"
        pos.quantity = 100
        pos.entry_price = 2500.0
        pos.entry_time = datetime(2026, 5, 18, 9, 30, tzinfo=IST)
        pos.stop_loss = 2475.0
        pos.take_profit = 2575.0
        pos.peak_price = 2520.0
        pos.low_price = 2480.0
        pos.bot_id = 1
        pos.strategy_id = 1
        pos.strategy_name = "ORB"

        with patch("db.database.SessionLocal") as mock_session_local, \
             patch("api.paper.orders._get_market_price", return_value=None):
            mock_db = MagicMock()
            mock_db.query.return_value.filter.return_value.first.return_value = pos
            mock_db.query.return_value.filter.return_value.delete.return_value = 1
            mock_session_local.return_value = mock_db

            response = client.post("/api/paper/close", json={
                "symbol": "RELIANCE",
                "exit_price": 2600.0,
                "reason": "MANUAL",
            })

        assert response.status_code == 200
        data = response.json()
        assert "trade_id" in data
        assert data["symbol"] == "RELIANCE"
        assert data["pnl"] == 10000.0
        assert data["pnl_pct"] == 4.0
        assert data["exit_reason"] == "MANUAL_CLOSE"

    def test_close_position_db_fallback_short(self, client, mock_paper_trader):
        """Test POST /api/paper/close with DB fallback for bot-managed SHORT position."""
        from datetime import datetime
        from config import IST
        from unittest.mock import patch, MagicMock

        mock_paper_trader.positions.clear()

        pos = MagicMock()
        pos.user_id = 1
        pos.symbol = "RELIANCE"
        pos.side = "SELL"
        pos.quantity = 100
        pos.entry_price = 2500.0
        pos.entry_time = datetime(2026, 5, 18, 9, 30, tzinfo=IST)
        pos.stop_loss = 2525.0
        pos.take_profit = 2425.0
        pos.peak_price = 2520.0
        pos.low_price = 2480.0
        pos.bot_id = 1
        pos.strategy_id = 1
        pos.strategy_name = "ORB"

        with patch("db.database.SessionLocal") as mock_session_local, \
             patch("api.paper.orders._get_market_price", return_value=None):
            mock_db = MagicMock()
            mock_db.query.return_value.filter.return_value.first.return_value = pos
            mock_db.query.return_value.filter.return_value.delete.return_value = 1
            mock_session_local.return_value = mock_db

            response = client.post("/api/paper/close", json={
                "symbol": "RELIANCE",
                "exit_price": 2400.0,
                "reason": "MANUAL",
            })

        assert response.status_code == 200
        data = response.json()
        assert "trade_id" in data
        assert data["symbol"] == "RELIANCE"
        assert data["pnl"] == 10000.0
        assert data["pnl_pct"] == 4.0
        assert data["exit_reason"] == "MANUAL_CLOSE"

    def test_close_position_db_fallback_writes_bot_cmd_directory(self, client, mock_paper_trader):
        """DB-fallback close writes inside /tmp/bot-cmd-{bot_id}/ (reader contract), not a legacy single file."""
        import uuid
        from datetime import datetime
        from config import IST

        unique_bot_id = 990_000_000 + (uuid.uuid4().int % 9_000_000)
        cmd_dir = Path(f"/tmp/bot-cmd-{unique_bot_id}")
        legacy_path = Path(f"/tmp/bot-cmd-{unique_bot_id}.json")
        shutil.rmtree(cmd_dir, ignore_errors=True)
        legacy_path.unlink(missing_ok=True)
        try:
            mock_paper_trader.positions.clear()

            pos = MagicMock()
            pos.user_id = 1
            pos.symbol = "RELIANCE"
            pos.side = "BUY"
            pos.quantity = 100
            pos.entry_price = 2500.0
            pos.entry_time = datetime(2026, 5, 18, 9, 30, tzinfo=IST)
            pos.stop_loss = 2475.0
            pos.take_profit = 2575.0
            pos.peak_price = 2520.0
            pos.low_price = 2480.0
            pos.bot_id = unique_bot_id
            pos.strategy_id = 365
            pos.strategy_name = "ORB"

            with patch("db.database.SessionLocal") as mock_session_local, \
                 patch("api.paper.orders._get_market_price", return_value=None):
                mock_db = MagicMock()
                mock_db.query.return_value.filter.return_value.first.return_value = pos
                mock_db.query.return_value.filter.return_value.delete.return_value = 1
                mock_session_local.return_value = mock_db

                response = client.post("/api/paper/close", json={
                    "symbol": "RELIANCE",
                    "exit_price": 2600.0,
                    "reason": "MANUAL",
                })

            assert response.status_code == 200
            assert cmd_dir.is_dir()
            cmd_files = sorted(cmd_dir.glob("*.json"))
            assert len(cmd_files) == 1
            payload = json.loads(cmd_files[0].read_text())
            assert payload == {
                "action": "close_position",
                "symbol": "RELIANCE",
                "strategy_id": 365,
                "exit_price": 2600.0,
            }
            assert not legacy_path.exists()
        finally:
            shutil.rmtree(cmd_dir, ignore_errors=True)
            legacy_path.unlink(missing_ok=True)

    def test_close_position_exit_reason_eod(self, client, mock_paper_trader, mock_journal, isolated_session_factory):
        """Test POST /api/paper/close with EOD exit reason."""
        from trading.paper_trader import PaperPosition, OrderSide

        mock_paper_trader.positions["RELIANCE"] = PaperPosition(
            symbol="RELIANCE",
            side=OrderSide.BUY,
            quantity=100,
            entry_price=2500.0,
            stop_loss=2475.0,
            take_profit=2575.0,
            entry_time=datetime.now(),
            current_price=2520.0,
        )

        with patch("db.database.SessionLocal", isolated_session_factory):
            response = client.post("/api/paper/close", json={
                "symbol": "RELIANCE",
                "exit_price": 2550.0,
                "reason": "EOD",
            })

        assert response.status_code == 200
        data = response.json()
        assert data["exit_reason"] == "EOD"

    def test_close_position_exit_reason_invalid(self, client, mock_paper_trader, mock_journal, isolated_session_factory):
        """Test POST /api/paper/close with invalid exit reason (defaults to MANUAL)."""
        from trading.paper_trader import PaperPosition, OrderSide

        mock_paper_trader.positions["RELIANCE"] = PaperPosition(
            symbol="RELIANCE",
            side=OrderSide.BUY,
            quantity=100,
            entry_price=2500.0,
            stop_loss=2475.0,
            take_profit=2575.0,
            entry_time=datetime.now(),
            current_price=2520.0,
        )

        with patch("db.database.SessionLocal", isolated_session_factory):
            response = client.post("/api/paper/close", json={
                "symbol": "RELIANCE",
                "exit_price": 2550.0,
                "reason": "INVALID_REASON",
            })

        assert response.status_code == 200
        data = response.json()
        assert data["exit_reason"] == "MANUAL"

    def test_close_all_positions(self, client, mock_paper_trader):
        """Test POST /api/paper/close-all."""
        from trading.paper_trader import PaperPosition, OrderSide

        for symbol in ["RELIANCE", "TCS"]:
            mock_paper_trader.positions[symbol] = PaperPosition(
                symbol=symbol,
                side=OrderSide.BUY,
                quantity=50,
                entry_price=2500.0,
                stop_loss=2450.0,
                take_profit=2550.0,
                entry_time=datetime.now(),
                current_price=2520.0,
            )

        prices = {"RELIANCE": 2520.0, "TCS": 3500.0}

        response = client.post("/api/paper/close-all", json={"prices": prices})

        assert response.status_code == 200
        data = response.json()
        assert data["status"] == "success"
        assert "portfolio" in data

    def test_close_position_exit_price_zero(self, client):
        """Test POST /api/paper/close with exit_price=0 is rejected."""
        response = client.post("/api/paper/close", json={
            "symbol": "RELIANCE",
            "exit_price": 0,
            "reason": "MANUAL",
        })
        assert response.status_code == 422

    def test_close_position_exit_price_negative(self, client):
        """Test POST /api/paper/close with negative exit_price is rejected."""
        response = client.post("/api/paper/close", json={
            "symbol": "RELIANCE",
            "exit_price": -100,
            "reason": "MANUAL",
        })
        assert response.status_code == 422

    def test_close_position_market_price_overrides_stale(self, client, mock_paper_trader):
        """Test DB fallback uses fresh market price when request exit_price is stale."""
        from datetime import datetime
        from config import IST
        from unittest.mock import patch, MagicMock

        mock_paper_trader.positions.clear()
        pos = MagicMock()
        pos.user_id = 1
        pos.symbol = "LAURUSLABS"
        pos.side = "BUY"
        pos.quantity = 42
        pos.entry_price = 1188.3
        pos.entry_time = datetime(2026, 5, 6, 11, 45, tzinfo=IST)
        pos.stop_loss = 1158.59
        pos.take_profit = 2376.6
        pos.peak_price = 1332.3
        pos.low_price = 1175.0
        pos.bot_id = 3
        pos.strategy_id = 10
        pos.strategy_name = "52W Target Swing"

        with patch("db.database.SessionLocal") as mock_session_local, \
             patch("api.paper.orders._get_market_price", return_value=1326.5):
            mock_db = MagicMock()
            mock_db.query.return_value.filter.return_value.first.return_value = pos
            mock_db.query.return_value.filter.return_value.delete.return_value = 1
            mock_session_local.return_value = mock_db

            response = client.post("/api/paper/close", json={
                "symbol": "LAURUSLABS",
                "exit_price": 1200.0,
                "reason": "MANUAL",
            })

        assert response.status_code == 200
        data = response.json()
        # (1326.5 - 1188.3) * 42 = 5804.4
        assert data["pnl"] == 5804.4
        assert data["symbol"] == "LAURUSLABS"
        assert data["exit_reason"] == "MANUAL_CLOSE"

    def test_close_position_market_price_none_falls_back(self, client, mock_paper_trader):
        """Test DB fallback uses request exit_price when market price unavailable."""
        from datetime import datetime
        from config import IST
        from unittest.mock import patch, MagicMock

        mock_paper_trader.positions.clear()
        pos = MagicMock()
        pos.user_id = 1
        pos.symbol = "RELIANCE"
        pos.side = "BUY"
        pos.quantity = 100
        pos.entry_price = 2500.0
        pos.entry_time = datetime(2026, 5, 18, 9, 30, tzinfo=IST)
        pos.stop_loss = 2475.0
        pos.take_profit = 2575.0
        pos.peak_price = 2520.0
        pos.low_price = 2480.0
        pos.bot_id = 1
        pos.strategy_id = 1
        pos.strategy_name = "ORB"

        with patch("db.database.SessionLocal") as mock_session_local, \
             patch("api.paper.orders._get_market_price", return_value=None):
            mock_db = MagicMock()
            mock_db.query.return_value.filter.return_value.first.return_value = pos
            mock_db.query.return_value.filter.return_value.delete.return_value = 1
            mock_session_local.return_value = mock_db

            response = client.post("/api/paper/close", json={
                "symbol": "RELIANCE",
                "exit_price": 2600.0,
                "reason": "MANUAL",
            })

        assert response.status_code == 200
        data = response.json()
        # (2600 - 2500) * 100 = 10000
        assert data["pnl"] == 10000.0
        assert data["exit_reason"] == "MANUAL_CLOSE"

    def test_update_prices(self, client, mock_paper_trader, mock_journal):
        """Test POST /api/paper/update-prices."""
        from trading.paper_trader import PaperPosition, OrderSide

        mock_paper_trader.positions["RELIANCE"] = PaperPosition(
            symbol="RELIANCE",
            side=OrderSide.BUY,
            quantity=100,
            entry_price=2500.0,
            stop_loss=2475.0,
            take_profit=2575.0,
            entry_time=datetime.now(),
            current_price=2500.0,
        )

        prices = {"RELIANCE": 2470.0}  # Below SL

        response = client.post("/api/paper/update-prices", json={"prices": prices})

        assert response.status_code == 200
        data = response.json()
        assert data["status"] == "success"
        assert "portfolio" in data
        assert "trades_closed" in data

    def test_close_all_partial_prices(self, client, mock_paper_trader):
        """Test close-all with prices for only 1 of 2 positions -> trades_closed ==1, 1 remains."""
        from trading.paper_trader import PaperPosition, OrderSide

        mock_paper_trader.positions.clear()
        mock_paper_trader.trades.clear()
        for sym in ["RELIANCE", "TCS"]:
            mock_paper_trader.positions[sym] = PaperPosition(
                symbol=sym,
                side=OrderSide.BUY,
                quantity=50,
                entry_price=2500.0,
                stop_loss=2450.0,
                take_profit=2550.0,
                entry_time=datetime.now(),
                current_price=2520.0,
            )

        # Only provide price for RELIANCE, TCS should remain open
        prices = {"RELIANCE": 2520.0}
        response = client.post("/api/paper/close-all", json={"prices": prices})

        assert response.status_code == 200
        data = response.json()
        assert data["status"] == "success"
        assert data["trades_closed"] == 1
        assert data["message"] == "Closed 1 positions"
        assert "TCS" in mock_paper_trader.positions
        assert "RELIANCE" not in mock_paper_trader.positions
        assert len(mock_paper_trader.trades) == 1

    def test_close_double_idempotency(self, client, mock_paper_trader, test_engine):
        """Test double close is idempotent: second POST /close same symbol -> 404."""
        from sqlalchemy.orm import sessionmaker
        from trading.paper_trader import PaperPosition, OrderSide

        mock_paper_trader.positions.clear()
        mock_paper_trader.trades.clear()
        mock_paper_trader.positions["RELIANCE"] = PaperPosition(
            symbol="RELIANCE",
            side=OrderSide.BUY,
            quantity=100,
            entry_price=2500.0,
            stop_loss=2475.0,
            take_profit=2575.0,
            entry_time=datetime.now(),
            current_price=2520.0,
        )

        # The second close falls back to the DB; an empty in-memory schema
        # answers 404 instead of depending on the ambient file DB.
        with patch("db.database.SessionLocal", sessionmaker(bind=test_engine)):
            resp1 = client.post("/api/paper/close", json={"symbol": "RELIANCE", "exit_price": 2550.0, "reason": "MANUAL"})
            assert resp1.status_code == 200

            resp2 = client.post("/api/paper/close", json={"symbol": "RELIANCE", "exit_price": 2550.0, "reason": "MANUAL"})
        assert resp2.status_code == 404
        assert "position" in resp2.json()["detail"].lower()

    def test_close_position_market_price_overrides_stale_short(self, client, mock_paper_trader):
        """Test DB fallback stale override for SHORT position uses fresh market price."""
        from datetime import datetime
        from config import IST
        from unittest.mock import patch, MagicMock

        mock_paper_trader.positions.clear()
        pos = MagicMock()
        pos.user_id = 1
        pos.symbol = "RELIANCE"
        pos.side = "SELL"
        pos.quantity = 100
        pos.entry_price = 2500.0
        pos.entry_time = datetime(2026, 5, 18, 9, 30, tzinfo=IST)
        pos.stop_loss = 2525.0
        pos.take_profit = 2425.0
        pos.peak_price = 2520.0
        pos.low_price = 2480.0
        pos.bot_id = 1
        pos.strategy_id = 1
        pos.strategy_name = "ORB"

        with patch("db.database.SessionLocal") as mock_session_local, \
             patch("api.paper.orders._get_market_price", return_value=2400.0):
            mock_db = MagicMock()
            mock_db.query.return_value.filter.return_value.first.return_value = pos
            mock_db.query.return_value.filter.return_value.delete.return_value = 1
            mock_session_local.return_value = mock_db

            response = client.post("/api/paper/close", json={
                "symbol": "RELIANCE",
                "exit_price": 2600.0,
                "reason": "MANUAL",
            })

        assert response.status_code == 200
        data = response.json()
        # SHORT pnl = (2500 - 2400) * 100 = 10000 using overridden market price 2400, not stale 2600
        assert data["pnl"] == 10000.0
        assert data["symbol"] == "RELIANCE"
        assert data["exit_reason"] == "MANUAL_CLOSE"



class TestSignalGeneration:
    """Tests for signal endpoints."""

    @pytest.mark.skip(reason="Asyncio event loop conflict with dynamic imports")
    def test_get_signals(self, client):
        """Test GET /api/paper/signals."""
        # This endpoint calls the real screener with dynamic imports
        # Skip this test due to asyncio event loop issues in pytest
        pass

    def test_get_signals_error(self, client):
        """Test GET /api/paper/signals with error - explicit 500 path."""
        # Force the screener to raise an exception to trigger the 500 branch
        with patch('orb_stock_screener.ORBStockScreener', side_effect=Exception("screener failed"), create=True):
            response = client.get("/api/paper/signals")
            assert response.status_code == 500
            assert response.json()["detail"]["code"] == "signals_unavailable"
            # The raw exception text stays in the server log, never the response.
            assert "screener failed" not in response.text

    def test_get_signals_success(self, client):
        """Test GET /api/paper/signals success - explicit 200 path."""
        mock_screener_cls = MagicMock()
        mock_instance = MagicMock()
        mock_df = MagicMock()
        mock_row = MagicMock()
        mock_row.name = "RELIANCE"
        mock_row.close = 2500.0
        mock_row.RSI = 55.0
        mock_row.ADX = 30.0
        mock_df.head.return_value.itertuples.return_value = [mock_row]
        mock_instance.screen.return_value = mock_df
        mock_screener_cls.return_value = mock_instance
        with patch('orb_stock_screener.ORBStockScreener', mock_screener_cls, create=True):
            response = client.get("/api/paper/signals")
            assert response.status_code == 200
            data = response.json()
            assert data["count"] == 1
            assert data["signals"][0]["symbol"] == "RELIANCE"

    def test_create_signal(self, client):
        """Test POST /api/paper/signal/create."""
        response = client.post("/api/paper/signal/create", params={
            "symbol": "RELIANCE",
            "price": 2500.0,
            "or_high": 2520.0,
            "or_low": 2480.0,
            "side": "LONG",
            "sl_pct": 0.4,
            "tp_pct": 1.2,
        })

        assert response.status_code == 200
        data = response.json()
        assert data["symbol"] == "RELIANCE"
        assert "stop_loss" in data
        assert "take_profit" in data
        assert "or_high" in data
        assert "or_low" in data



class TestTradeHistory:
    """Tests for trade history endpoints."""

    def test_get_trades_default_limit(self, client, mock_journal):
        """Test GET /api/paper/trades with default limit."""
        from unittest.mock import MagicMock as TradeRecord
        for i in range(10):
            trade = TradeRecord(
                trade_id=f"TRD-{i}",
                symbol=f"STOCK{i}",
                side="BUY",
                quantity=100,
                entry_price=100.0 + i,
                exit_price=110.0 + i,
                entry_time="2024-01-01T09:15:00",
                exit_time="2024-01-01T10:30:00",
                pnl=1000.0,
                pnl_pct=10.0,
                exit_reason="TP",
                costs=50.0,
                net_pnl=950.0,
            )
            mock_journal.trades.append(trade)

        response = client.get("/api/paper/trades")

        assert response.status_code == 200
        data = response.json()
        assert "total_trades" in data
        assert "filtered_trades" in data
        assert "trades" in data

    def test_get_trades_with_limit(self, client, mock_journal):
        """Test GET /api/paper/trades with custom limit."""
        from unittest.mock import MagicMock as TradeRecord
        for i in range(100):
            trade = TradeRecord(
                trade_id=f"TRD-{i}",
                symbol="STOCK",
                side="BUY",
                quantity=100,
                entry_price=100.0,
                exit_price=110.0,
                entry_time="2024-01-01T09:15:00",
                exit_time="2024-01-01T10:30:00",
                pnl=1000.0,
                pnl_pct=10.0,
                exit_reason="TP",
                costs=50.0,
                net_pnl=950.0,
            )
            mock_journal.trades.append(trade)

        response = client.get("/api/paper/trades?limit=10")

        assert response.status_code == 200
        data = response.json()
        assert len(data["trades"]) <= 10

    def test_get_trades_filter_by_symbol(self, client, mock_journal):
        """Test GET /api/paper/trades filtered by symbol."""
        from unittest.mock import MagicMock as TradeRecord
        mock_journal.trades = [
            TradeRecord(
                trade_id="1", symbol="RELIANCE", side="BUY", quantity=100,
                entry_price=2500.0, exit_price=2600.0,
                entry_time="2024-01-01T09:15:00", exit_time="2024-01-01T10:30:00",
                pnl=10000.0, pnl_pct=4.0, exit_reason="TP", costs=200.0, net_pnl=9800.0,
            ),
            TradeRecord(
                trade_id="2", symbol="TCS", side="BUY", quantity=50,
                entry_price=3500.0, exit_price=3600.0,
                entry_time="2024-01-01T09:15:00", exit_time="2024-01-01T10:30:00",
                pnl=5000.0, pnl_pct=2.86, exit_reason="TP", costs=150.0, net_pnl=4850.0,
            ),
        ]

        response = client.get("/api/paper/trades?symbol=RELIANCE")

        assert response.status_code == 200
        data = response.json()
        assert all(t["symbol"] == "RELIANCE" for t in data["trades"])

    def test_get_trades_forwards_strategy_id_filter(self, client, monkeypatch):
        """`strategy_id` is the endpoint's strategy filter, forwarded to the DB query.

        There is no notes/name-based `strategy` filter: the old
        `?strategy=Conservative` spelling is not a parameter at all, so
        FastAPI ignored it and a `len >= 0` assertion could never fail.
        """
        from api.paper import history

        seen = {}

        def fake_db(user_id, bot_id, symbol, strategy_id, from_date, to_date, days_back, limit):
            seen["strategy_id"] = strategy_id
            return []

        monkeypatch.setattr(history, "_get_trades_from_db", fake_db)
        monkeypatch.setattr(history, "_get_trades_from_journals", lambda *a, **k: [])

        response = client.get("/api/paper/trades?strategy_id=7")

        assert response.status_code == 200
        assert seen["strategy_id"] == 7
        assert response.json() == {"total_trades": 0, "filtered_trades": 0, "trades": []}


class TestRiskManagement:
    """Tests for risk management endpoints."""

    def test_get_risk_config(self, client, mock_risk_manager):
        """Test GET /api/paper/risk/config."""
        response = client.get("/api/paper/risk/config")

        assert response.status_code == 200
        data = response.json()
        assert "max_positions" in data
        assert "max_capital_per_trade" in data
        assert "max_daily_loss" in data

    def test_validate_trade_success(self, client, mock_risk_manager):
        """Test POST /api/paper/risk/validate - valid trade."""
        response = client.post("/api/paper/risk/validate", params={
            "entry_price": 2500.0,
            "stop_loss": 2475.0,
            "take_profit": 2575.0,
            "side": "BUY",
        })

        assert response.status_code == 200
        data = response.json()
        assert data["valid"] is True
        assert "shares" in data
        assert "trade_value" in data
        assert "rr_ratio" in data

    def test_validate_trade_requires_auth(self, client, app):
        """Unauthenticated risk validate must 401 before touching the trader."""
        from api.auth import get_current_user

        override = app.dependency_overrides.pop(get_current_user, None)
        try:
            response = client.post("/api/paper/risk/validate", params={
                "entry_price": 2500.0,
                "stop_loss": 2475.0,
                "take_profit": 2575.0,
                "side": "BUY",
            })
            assert response.status_code == 401
        finally:
            if override is not None:
                app.dependency_overrides[get_current_user] = override

    def test_validate_trade_invalid_rr(self, client, mock_risk_manager):
        """Test POST /api/paper/risk/validate - poor R:R."""
        original_validate = mock_risk_manager.validate_trade

        def reject_rr(*args, **kwargs):
            return {
                'valid': False,
                'shares': 0,
                'trade_value': 0,
                'risk_amount': 0,
                'risk_pct': 0.5,
                'reward_pct': 0.75,
                'rr_ratio': 1.5,
                'reason': 'Risk/reward ratio (1.5) too low. Minimum 1:2 required.'
            }

        mock_risk_manager.validate_trade = reject_rr

        response = client.post("/api/paper/risk/validate", params={
            "entry_price": 2500.0,
            "stop_loss": 2475.0,
            "take_profit": 2512.5,
            "side": "BUY",
        })

        assert response.status_code == 200
        data = response.json()
        assert data["valid"] is False
        assert "Risk/reward" in data["reason"]

        mock_risk_manager.validate_trade = original_validate



class TestRunnerControl:
    """Tests for runner/bot control endpoints."""

    def test_get_bot_status_not_running(self, client):
        """Test GET /api/paper/bot/status when not running."""
        with patch('api.paper.bot_control._get_bot_status') as mock_status:
            mock_status.return_value = {
                "running": False,
                "pid": None,
                "runner_pids": [],
                "return_code": None,
                "log_file": "/tmp/alphashri-runner.log",
                "pid_file": "/tmp/alphashri-runner.pid",
            }

            response = client.get("/api/paper/bot/status")

            assert response.status_code == 200
            data = response.json()
            assert data["running"] is False
            assert data["pid"] is None
            # Server filesystem paths are not exposed in the response.
            assert data["log_file"] == "alphashri-runner.log"
            assert "pid_file" not in data

    def test_get_bot_status_running(self, client):
        """Test GET /api/paper/bot/status when running."""
        with patch('api.paper.bot_control._get_bot_status') as mock_status:
            mock_status.return_value = {
                "running": True,
                "pid": 12345,
                "runner_pids": [12345],
                "return_code": None,
                "log_file": "/tmp/alphashri-runner.log",
                "pid_file": "/tmp/alphashri-runner.pid",
            }

            response = client.get("/api/paper/bot/status")

            assert response.status_code == 200
            data = response.json()
            assert data["running"] is True
            assert data["pid"] == 12345

    def test_get_bot_status_runs_off_the_event_loop_thread(self, client):
        """Pid-file/proc reads must not run on the event-loop thread."""
        import threading

        from api.paper import bot_control

        threads = {}

        def fake_status(user_id=None):
            threads["status"] = threading.current_thread()
            return {
                "running": False,
                "pid": None,
                "runner_pids": [],
                "return_code": None,
                "log_file": "/tmp/alphashri-runner.log",
                "pid_file": "/tmp/alphashri-runner.pid",
            }

        real_public = bot_control._public_bot_status

        def recording_public(status):
            threads["public"] = threading.current_thread()
            return real_public(status)

        with patch.object(bot_control, "_get_bot_status", side_effect=fake_status), \
             patch.object(bot_control, "_public_bot_status", side_effect=recording_public):
            response = client.get("/api/paper/bot/status")

        assert response.status_code == 200
        assert threads["status"] is not threads["public"]

    def test_start_bot(self, client, tmp_path):
        """Test POST /api/paper/bot/start - explicit 200 and Popen assertions."""
        script = tmp_path / "run_daily_trading.py"
        script.write_text("")
        with patch('api.paper.bot_control._get_bot_status') as mock_status, \
             patch('subprocess.Popen') as mock_popen, \
             patch('api.paper.bot_control._write_runner_pid_file') as mock_write_pid, \
             patch('api.paper.bot_control._runner_script_path', return_value=script), \
             patch('api.paper.bot_control._get_log_file', return_value=tmp_path / "runner.log"), \
             patch('api.paper.bot_control._paper_bot_processes', {}), \
             patch('api.paper.bot_control._paper_bot_log_handles', {}), \
             patch('api.paper.bot_control._runner_state_lock', nullcontext):

            mock_status.side_effect = [
                {"running": False, "pid": None, "runner_pids": []},
                {"running": True, "pid": 12345, "runner_pids": [12345], "return_code": None, "log_file": "/tmp/alphashri-runner.log", "pid_file": "/tmp/alphashri-runner.pid"},
            ]
            mock_process = MagicMock()
            mock_process.pid = 12345
            mock_popen.return_value = mock_process

            response = client.post("/api/paper/bot/start")

            assert response.status_code == 200
            data = response.json()
            assert data["status"] == "started"
            assert data["pid"] == 12345
            mock_popen.assert_called_once()
            mock_write_pid.assert_called_once_with(12345, 1)
            assert mock_popen.call_count == 1

    def test_start_bot_already_running(self, client):
        """Test POST /api/paper/bot/start when already running."""
        with patch('api.paper.bot_control._get_bot_status') as mock_status:
            mock_status.return_value = {
                "running": True,
                "pid": 12345,
                "runner_pids": [12345],
                "return_code": None,
            }

            response = client.post("/api/paper/bot/start")

            assert response.status_code == 200
            data = response.json()
            assert data["status"] == "already_running"

    def test_stop_bot(self, client):
        """Test POST /api/paper/bot/stop - explicit stopped assertions."""
        mock_handle = MagicMock()
        with patch('api.paper.bot_control._get_bot_status') as mock_status, \
             patch('api.paper.bot_control._read_runner_pid_file', return_value=12345), \
             patch('api.paper.bot_control._is_pid_alive', return_value=True), \
             patch('api.paper.bot_control._pid_is_runner', return_value=True), \
             patch('api.paper.bot_control._terminate_runner', return_value=True) as mock_term, \
             patch('api.paper.bot_control._clear_runner_pid_file') as mock_clear, \
             patch('api.paper.bot_control._paper_bot_processes', {}), \
             patch('api.paper.bot_control._paper_bot_log_handles', {1: mock_handle}), \
             patch('api.paper.bot_control._runner_state_lock', nullcontext):

            mock_status.return_value = {
                "running": False, "pid": None, "runner_pids": [],
                "return_code": None, "log_file": "/tmp/alphashri-runner.log",
                "pid_file": "/tmp/alphashri-runner.pid",
            }

            response = client.post("/api/paper/bot/stop")

            assert response.status_code == 200
            data = response.json()
            assert data["status"] == "stopped"
            assert 12345 in data.get("stopped_pids", [])
            mock_term.assert_called_once_with(12345)
            mock_clear.assert_called_once()
            mock_handle.close.assert_called_once()

    def test_stop_bot_not_running(self, client):
        """Test POST /api/paper/bot/stop when not running."""
        with patch('api.paper.bot_control._get_bot_status') as mock_status, \
             patch('api.paper.bot_control._read_runner_pid_file', return_value=None), \
             patch('api.paper.bot_control._clear_runner_pid_file'), \
             patch('api.paper.bot_control._paper_bot_processes', {}), \
             patch('api.paper.bot_control._paper_bot_log_handles', {}), \
             patch('api.paper.bot_control._runner_state_lock', nullcontext):
            mock_status.return_value = {
                "running": False,
                "pid": None,
                "runner_pids": [],
            }

            response = client.post("/api/paper/bot/stop")

            assert response.status_code == 200
            data = response.json()
            assert data["status"] == "not_running"

    def test_start_bot_script_not_found(self, client):
        """Test POST /api/paper/bot/start when runner script doesn't exist."""
        with patch('api.paper.bot_control._get_bot_status') as mock_status, \
             patch.object(Path, 'exists', return_value=False):
            mock_status.return_value = {"running": False, "pid": None, "runner_pids": []}

            response = client.post("/api/paper/bot/start")

            assert response.status_code == 500
            data = response.json()
            assert "Runner script not found" not in data["detail"]
            assert "trading runner isn't available" in data["detail"]
            assert "/" not in data["detail"]

    def test_terminate_runner_force_kill(self):
        """SIGTERM ignored -> SIGKILL sent to the runner's process group."""
        from api.paper.bot_control import _terminate_runner

        alive = [True] * 10 + [False]
        with patch('api.paper.bot_control.os.getpgid', return_value=12345), \
             patch('api.paper.bot_control.os.killpg') as mock_killpg, \
             patch('api.paper.bot_control._is_pid_alive', side_effect=lambda pid: alive.pop(0)), \
             patch('api.paper.bot_control.time.sleep'):
            assert _terminate_runner(12345) is True

        signals = [call.args[1] for call in mock_killpg.call_args_list]
        assert signal.SIGTERM in signals
        assert signal.SIGKILL in signals

    def test_stop_bot_partial_failure(self, client):
        """A runner that survives SIGKILL keeps its ownership record for retry."""
        with patch('api.paper.bot_control._get_bot_status') as mock_status, \
             patch('api.paper.bot_control._read_runner_pid_file', return_value=67890), \
             patch('api.paper.bot_control._is_pid_alive', return_value=True), \
             patch('api.paper.bot_control._pid_is_runner', return_value=True), \
             patch('api.paper.bot_control._terminate_runner', return_value=False), \
             patch('api.paper.bot_control._write_runner_pid_file') as mock_write, \
             patch('api.paper.bot_control._clear_runner_pid_file') as mock_clear, \
             patch('api.paper.bot_control._paper_bot_processes', {}), \
             patch('api.paper.bot_control._paper_bot_log_handles', {}), \
             patch('api.paper.bot_control._runner_state_lock', nullcontext):

            mock_status.return_value = {
                "running": True, "pid": 67890, "runner_pids": [67890],
                "return_code": None, "log_file": "/tmp/alphashri-runner.log",
                "pid_file": "/tmp/alphashri-runner.pid",
            }

            response = client.post("/api/paper/bot/stop")

            assert response.status_code == 200
            data = response.json()
            assert data.get("still_running_pids") == [67890]
            mock_write.assert_called_once_with(67890, 1)
            mock_clear.assert_not_called()

    def test_stop_bot_refuses_reused_pid(self, client):
        """A pid file whose PID was reused by another process is not signalled."""
        with patch('api.paper.bot_control._get_bot_status') as mock_status, \
             patch('api.paper.bot_control._read_runner_pid_file', return_value=12345), \
             patch('api.paper.bot_control._is_pid_alive', return_value=True), \
             patch('api.paper.bot_control._pid_is_runner', return_value=False), \
             patch('api.paper.bot_control._terminate_runner') as mock_term, \
             patch('api.paper.bot_control._clear_runner_pid_file') as mock_clear, \
             patch('api.paper.bot_control._paper_bot_processes', {}), \
             patch('api.paper.bot_control._paper_bot_log_handles', {}), \
             patch('api.paper.bot_control._runner_state_lock', nullcontext):

            mock_status.return_value = {
                "running": False, "pid": None, "runner_pids": [],
                "return_code": None, "log_file": "/tmp/alphashri-runner.log",
                "pid_file": "/tmp/alphashri-runner.pid",
            }

            response = client.post("/api/paper/bot/stop")

            assert response.status_code == 200
            assert response.json()["status"] == "not_running"
            mock_term.assert_not_called()
            mock_clear.assert_called_once()

    def test_stop_of_one_user_leaves_other_runner_alive(self, client, tmp_path):
        """User A's Stop must not touch user B's recorded runner."""
        pid_a = tmp_path / "a.pid"
        pid_b = tmp_path / "b.pid"
        pid_a.write_text("111")
        pid_b.write_text("222")

        def pid_file_for(user_id=None):
            return pid_a if user_id == 1 else pid_b

        with patch('api.paper.paper_api._get_pid_file', side_effect=pid_file_for), \
             patch('api.paper.bot_control._get_bot_status', return_value={
                 "running": False, "pid": None, "runner_pids": [],
                 "return_code": None, "log_file": "/tmp/x.log", "pid_file": "/tmp/x.pid",
             }), \
             patch('api.paper.bot_control._is_pid_alive', return_value=True), \
             patch('api.paper.bot_control._pid_is_runner', return_value=True), \
             patch('api.paper.bot_control._terminate_runner', return_value=True) as mock_term, \
             patch('api.paper.bot_control._paper_bot_processes', {}), \
             patch('api.paper.bot_control._paper_bot_log_handles', {}):

            response = client.post("/api/paper/bot/stop")

            assert response.status_code == 200
            assert response.json().get("stopped_pids") == [111]
            mock_term.assert_called_once_with(111)
            assert pid_a.read_text() == ""
            assert pid_b.read_text() == "222"

    def test_double_start_launches_one_runner(self, tmp_path):
        """Two concurrent starts for one user -> exactly one Popen."""
        from api.paper import paper_api as _pa
        from api.paper.bot_control import _start_runner_locked

        script = tmp_path / "run_daily_trading.py"
        script.write_text("")
        pid_file = tmp_path / "runner.pid"
        log_file = tmp_path / "runner.log"

        fake_process = MagicMock()
        fake_process.pid = os.getpid()
        fake_process.poll.return_value = None

        saved_processes = dict(_pa._paper_bot_processes)
        saved_handles = dict(_pa._paper_bot_log_handles)
        _pa._paper_bot_processes.clear()
        _pa._paper_bot_log_handles.clear()

        barrier = threading.Barrier(2)
        results = []

        def worker():
            barrier.wait()
            results.append(_start_runner_locked(1))

        try:
            with patch('api.paper.paper_api._get_pid_file', return_value=pid_file), \
                 patch('api.paper.bot_control._get_log_file', return_value=log_file), \
                 patch('api.paper.bot_control._runner_script_path', return_value=script), \
                 patch('subprocess.Popen', return_value=fake_process) as mock_popen:
                threads = [threading.Thread(target=worker) for _ in range(2)]
                for t in threads:
                    t.start()
                for t in threads:
                    t.join()

            assert mock_popen.call_count == 1
            assert sorted(r["status"] for r in results) == ["already_running", "started"]
        finally:
            for handle in _pa._paper_bot_log_handles.values():
                handle.close()
            _pa._paper_bot_processes.clear()
            _pa._paper_bot_processes.update(saved_processes)
            _pa._paper_bot_log_handles.clear()
            _pa._paper_bot_log_handles.update(saved_handles)



class TestHealthCheck:
    """Tests for health check endpoint."""

    def test_health_check(self, client, mock_paper_trader):
        """Test GET /api/paper/health."""
        response = client.get("/api/paper/health")

        assert response.status_code == 200
        data = response.json()
        assert data["status"] == "healthy"
        assert "portfolio_value" in data
        assert "open_positions" in data
        assert "total_trades" in data
        assert "timestamp" in data



class TestErrorHandling:
    """Tests for error handling."""

    def test_invalid_symbol_format(self, client, mock_paper_trader):
        """Test handling of invalid symbol formats — must be 422, not silent 200."""
        order_data = {
            "symbol": "",  # Empty symbol
            "side": "BUY",
            "quantity": 100,
            "price": 2500.0,
            "stop_loss": 2475.0,
            "take_profit": 2575.0,
        }
        response = client.post("/api/paper/order", json=order_data)
        assert response.status_code == 422

    def test_invalid_quantity(self, client):
        """Test handling of invalid quantity — must be 422."""
        order_data = {
            "symbol": "RELIANCE",
            "side": "BUY",
            "quantity": 0,  # Invalid quantity
            "price": 2500.0,
            "stop_loss": 2475.0,
            "take_profit": 2575.0,
        }
        response = client.post("/api/paper/order", json=order_data)
        assert response.status_code == 422

    def test_negative_price(self, client):
        """Test handling of negative price — must be 422."""
        order_data = {
            "symbol": "RELIANCE",
            "side": "BUY",
            "quantity": 100,
            "price": -100.0,  # Invalid price
            "stop_loss": 2475.0,
            "take_profit": 2575.0,
        }
        response = client.post("/api/paper/order", json=order_data)
        assert response.status_code == 422

    def test_invalid_date_format(self, client):
        """A malformed from_date never 500s: the DB helper drops it, journals match none.

        `date` is not a filter of this endpoint at all (only from_date /
        to_date reach the query), so only the malformed from_date case can be
        asserted to filter anything.
        """
        response = client.get("/api/paper/trades?from_date=invalid-date")

        assert response.status_code == 200
        data = response.json()
        assert data["trades"] == []
        assert data["total_trades"] == 0


class TestDashboardAnalyticsScanComplexity:
    """Regression: per-bot drawdown scans each trade once, not once per prefix.

    The old code rebuilt the cumulative-P&L curve from a prefix slice for every
    trade, so ``net_pnl`` reads grew quadratically with the trade count. These
    tests pin the linear access pattern *and* the exact drawdown figures so the
    fast path cannot silently change accounting output or trade ordering.
    """

    class _CountingTrade:
        def __init__(self, index, bot, base, net_pnl):
            self.id = index + 1
            self.symbol = f"SYM{index}"
            self.side = "BUY"
            self.quantity = 10
            self.entry_price = 100.0
            self.exit_price = 100.0
            self.entry_time = base
            self.exit_time = base
            self.pnl = net_pnl
            self.pnl_pct = 1.0
            self.costs = 0.0
            self.bot = bot
            self.bot_id = 1
            self.strategy_id = 10
            self.strategy_name = "ORB"
            self.exit_reason = "TP"
            self._net = net_pnl
            self.reads = 0

        @property
        def net_pnl(self):
            self.reads += 1
            return self._net

    @staticmethod
    def _run(values):
        from datetime import timedelta

        from api.paper import dashboard_analytics as da
        import config

        bot = MagicMock()
        bot.id = 1
        bot.uuid = "bot-1"
        bot.name = "ORB Bot"
        base = datetime.now(config.IST) - timedelta(hours=2)
        trades = [
            TestDashboardAnalyticsScanComplexity._CountingTrade(i, bot, base, v)
            for i, v in enumerate(values)
        ]

        class _Query:
            def __init__(self, rows):
                self.rows = rows

            def filter(self, *args, **kwargs):
                return self

            def order_by(self, *args, **kwargs):
                return self

            def all(self):
                return self.rows

        db = MagicMock()
        db.__enter__.return_value = db
        db.__exit__.return_value = None
        db.query.side_effect = [_Query(trades), _Query([bot])]
        user = MagicMock()
        user.id = 1

        with patch.object(da, "SessionLocal", return_value=db):
            result = da.get_dashboard_analytics(preset="ALL", user=user)
        return result, sum(t.reads for t in trades)

    @staticmethod
    def _reference_drawdown(values):
        """The original rebuild-from-prefix algorithm, kept as an oracle."""
        points = [
            {"cumulative_pnl": sum(float(v) for v in values[: i + 1])}
            for i in range(len(values))
        ]
        peak = 0.0
        max_dd = 0.0
        max_dd_pct = 0.0
        for point in points:
            value = float(point["cumulative_pnl"])
            peak = max(peak, value)
            drawdown = peak - value
            drawdown_pct = (drawdown / peak * 100) if peak > 0 else 0.0
            max_dd = max(max_dd, drawdown)
            max_dd_pct = max(max_dd_pct, drawdown_pct)
        return round(max_dd, 2), round(max_dd_pct, 2)

    def test_net_pnl_reads_scale_linearly(self):
        small = [((-1) ** i) * (100 + i) for i in range(40)]
        large = [((-1) ** i) * (100 + i) for i in range(160)]

        _, reads_small = self._run(small)
        _, reads_large = self._run(large)

        # Old code: ~44 reads/trade at N=40 vs ~103 at N=160 (ratio > 2).
        # A single-pass scan keeps the per-trade count flat regardless of N.
        assert reads_large / len(large) <= (reads_small / len(small)) * 1.3, (
            reads_small, reads_large
        )

    def test_drawdown_values_and_order_preserved(self):
        values = [120.0, -40.0, -90.0, 200.0, -150.0, 30.0, -25.0, 80.0]

        result, _ = self._run(values)
        ranking = result["bot_rankings"][0]

        assert ranking["bot_id"] == "bot-1"
        assert ranking["bot_name"] == "ORB Bot"
        assert (
            ranking["max_drawdown"],
            ranking["max_drawdown_pct"],
        ) == self._reference_drawdown(values)


class TestCanonicalPnlContract:
    """Frozen B9 contract: position aliases/net, canonical daily, scan, SSE."""

    def _real_trader(self):
        from trading.paper_trader import PaperTrader
        trader = object.__new__(PaperTrader)
        trader.initial_capital = 1_000_000.0
        trader.cash = 900_000.0
        trader.margin_used = 100_000.0
        trader.brokerage_pct = 0.0003
        trader.min_brokerage = 20.0
        trader.stt_pct = 0.00025
        trader.exchange_pct = 0.0000297
        trader.sebi_pct = 0.000001
        trader.stamp_pct = 0.00003
        trader.gst_pct = 0.18
        trader.positions = {}
        trader.trades = []
        trader.daily_pnl = 0.0
        trader.daily_trades = 0
        trader.day_start = datetime.now().date()
        return trader

    def test_paper_position_aliases_and_net(self):
        from trading.paper_trader import PaperPosition, OrderSide
        trader = self._real_trader()
        trader.positions["RELIANCE"] = PaperPosition(
            symbol="RELIANCE", side=OrderSide.BUY, quantity=10,
            entry_price=100.0, stop_loss=95.0, take_profit=110.0,
            entry_time=datetime.now(), current_price=110.0,
            unrealized_pnl=100.0, unrealized_pnl_pct=10.0,
        )
        pos = trader.get_positions()[0]
        assert pos["pnl"] == pos["unrealized_pnl"] == 100.0
        assert pos["pnl_pct"] == pos["unrealized_pnl_pct"] == 10.0
        assert pos["pnl_gross"] == 100.0
        assert pos["costs_est_entry"] == trader.calculate_costs(
            100.0, 10, OrderSide.BUY
        )["total"]
        assert pos["pnl_net_unrealized"] == pytest.approx(
            100.0 - pos["costs_est_entry"], abs=0.01
        )
        assert pos["lot_size"] is None
        assert pos["qty_units"] == 10

    def test_paper_portfolio_canonical_daily(self):
        from trading.paper_trader import PaperPosition, PaperTrade, OrderSide, ExitReason
        from config import IST as _IST
        trader = self._real_trader()
        trader.positions["RELIANCE"] = PaperPosition(
            symbol="RELIANCE", side=OrderSide.BUY, quantity=10,
            entry_price=100.0, stop_loss=95.0, take_profit=110.0,
            entry_time=datetime.now(_IST), current_price=110.0,
            unrealized_pnl=100.0, unrealized_pnl_pct=10.0,
        )
        today = datetime.now(_IST)
        before = today.replace(day=1) if today.day > 1 else today
        # before-today trade only counts when it is actually before today
        trades = []
        if before.date() < today.date():
            trades.append(PaperTrade(
                trade_id="T-OLD", symbol="OLD", side=OrderSide.BUY, quantity=1,
                entry_price=100.0, exit_price=120.0, entry_time=before,
                exit_time=before, pnl=20.0, pnl_pct=20.0,
                exit_reason=ExitReason.MANUAL, net_pnl=50.0,
            ))
        trades.append(PaperTrade(
            trade_id="T-NEW", symbol="NEW", side=OrderSide.BUY, quantity=1,
            entry_price=100.0, exit_price=90.0, entry_time=today,
            exit_time=today, pnl=-10.0, pnl_pct=-10.0,
            exit_reason=ExitReason.MANUAL, net_pnl=-25.0,
        ))
        trader.trades = trades
        status = trader.get_portfolio_status()
        assert status["realized_pnl_today_net"] == -25.0
        expected_before = 50.0 if before.date() < today.date() else 0.0
        assert status["day_start_total_value"] == pytest.approx(
            1_000_000.0 + expected_before, abs=0.01
        )
        assert status["unrealized_pnl_net"] == pytest.approx(
            100.0 - trader.get_positions()[0]["costs_est_entry"], abs=0.01
        )
        assert status["daily_pnl"] == pytest.approx(
            -25.0 + status["unrealized_pnl_net"], abs=0.01
        )
        assert status["daily_pnl_pct"] == pytest.approx(
            status["daily_pnl"] / status["day_start_total_value"] * 100, abs=0.01
        )

    def test_bot_state_zero_pnl_not_replaced(self):
        from api.bot_state import enrich_position_pnl_fields
        pos = {
            "symbol": "X", "side": "BUY", "quantity": 10, "entry_price": 100.0,
            "current_price": 130.0, "unrealized_pnl": 0.0, "unrealized_pnl_pct": 0.0,
        }
        enrich_position_pnl_fields(pos)
        # Legit stored zero must survive; aliases mirror it, net = -entry costs.
        assert pos["unrealized_pnl"] == 0.0
        assert pos["pnl"] == 0.0
        assert pos["pnl_net_unrealized"] == pytest.approx(-pos["costs_est_entry"], abs=0.01)
        assert pos["costs_est_entry"] > 0

    def test_runner_scan_metrics_canonical(self):
        from trading.runner_signals import RunnerSignalsMixin
        long_m = RunnerSignalsMixin._scan_metrics(
            price=99.0, side="LONG", or_high=100.0, or_low=90.0,
            high_52w=200.0, prev_close=95.0,
        )
        assert long_m["near_pct"] == pytest.approx(1.0)
        assert long_m["to_52w_high_pct"] == pytest.approx(-50.5)
        assert long_m["day_change_pct"] == pytest.approx((99.0 - 95.0) / 95.0 * 100)
        short_m = RunnerSignalsMixin._scan_metrics(
            price=99.0, side="SHORT", or_low=90.0, low_52w=50.0,
        )
        assert short_m["near_pct"] == pytest.approx(10.0)
        swing_long = RunnerSignalsMixin._scan_metrics(
            price=190.0, side="LONG", high_52w=200.0,
        )
        assert swing_long["near_pct"] == pytest.approx(5.0)
        swing_short = RunnerSignalsMixin._scan_metrics(
            price=55.0, side="SHORT", low_52w=50.0,
        )
        assert swing_short["near_pct"] == pytest.approx(10.0)
        none_m = RunnerSignalsMixin._scan_metrics(price=100.0, side="LONG")
        assert none_m["near_pct"] is None
        assert none_m["day_change_pct"] is None

    def test_bot_state_scan_enrich_zero_preserved(self):
        from api.bot_state import enrich_scan_item_metrics
        item = {"symbol": "X", "price": 100.0, "side": "LONG", "or_high": 100.0, "near_pct": 0.0}
        enrich_scan_item_metrics(item)
        assert item["near_pct"] == 0.0

    def test_live_stream_tick_prev_close(self):
        from api.paper.live_stream import _build_price_event
        tick = _build_price_event("k", "RELIANCE", {"ltp": 110.0, "ltq": 5, "cp": 100.0})
        assert tick["prev_close"] == 100.0
        assert tick["day_change_pct"] == pytest.approx(10.0)
        bare = _build_price_event("k", "RELIANCE", {"ltp": 110.0, "ltq": 5})
        assert "prev_close" not in bare
        assert "day_change_pct" not in bare


class TestOrderRiskAtomicity:
    """The risk gate and the order placement must be one critical section.

    ``RiskManager.validate_trade`` reads the same snapshot (position count,
    exposure, cash) that ``PaperTrader.place_order`` mutates. Checking outside
    the trader lock let every concurrent request pass a max_positions=1 gate
    before any of them opened a position (8 open positions, 5/5 runs).
    """

    def test_concurrent_orders_cannot_all_pass_a_max_positions_one_gate(self, monkeypatch):
        from contextlib import nullcontext
        from types import SimpleNamespace

        from fastapi import HTTPException

        import api.paper.orders as orders_api
        from api.paper.requests import OrderRequest
        from trading.paper_trader import PaperTrader
        from trading.risk_manager import RiskConfig, RiskManager

        trader = PaperTrader(
            initial_capital=100_000,
            brokerage_pct=0, min_brokerage=0, stt_pct=0, exchange_pct=0,
            sebi_pct=0, stamp_pct=0, gst_pct=0,
        )
        risk = RiskManager(config=RiskConfig(
            max_positions=1,
            max_capital_per_trade=1.0,
            max_total_exposure=1.0,
            risk_per_trade=1.0,
            min_trade_value=0,
            max_trade_value=1_000_000,
        ))

        workers = 8
        # Every request must reach the risk gate before any order places.
        # Inside the trader lock only one can be there, so its wait times out
        # and the rest then observe max_positions.
        gate = threading.Barrier(workers, timeout=1.0)
        real_validate = risk.validate_trade

        def validate(*args, **kwargs):
            try:
                gate.wait()
            except threading.BrokenBarrierError:
                pass
            return real_validate(*args, **kwargs)

        monkeypatch.setattr(risk, "validate_trade", validate)
        monkeypatch.setattr(orders_api, "get_paper_trader", lambda user_id=None: trader)
        monkeypatch.setattr(orders_api, "get_risk_manager", lambda: risk)
        # Isolate the trader-level section: the per-user pinning lock (race 3)
        # would otherwise serialize these requests on its own.
        monkeypatch.setattr(orders_api, "paper_trader_lock", lambda user_id=None: nullcontext())

        user = SimpleNamespace(id=1)
        outcomes = []

        def send(i):
            request = OrderRequest(
                symbol=f"SYM{i}", side="BUY", quantity=10, price=100.0,
                stop_loss=95.0, take_profit=110.0,
            )
            try:
                outcomes.append(orders_api.place_order(request, user))
            except HTTPException as exc:
                outcomes.append(exc.status_code)

        threads = [threading.Thread(target=send, args=(i,)) for i in range(workers)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()

        assert len(trader.positions) == 1
        assert sum(1 for o in outcomes if o == 400) == workers - 1
