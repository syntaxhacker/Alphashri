"""
Paper Trading Engine - Simulated trading with virtual money.

This module provides a paper trading environment for testing strategies
before risking real capital.
"""

import sys
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Dict, Optional

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from trading.paper import (
    PaperTrader,
    PaperOrder,
    PaperPosition,
    PaperTrade,
    OrderSide,
    OrderStatus,
    ExitReason,
)

try:
    from trading.config_loader import get_strategy_config
    _config_available = True
except ImportError:
    _config_available = False

_paper_traders: Dict[int, PaperTrader] = {}
_default_paper_trader: Optional[PaperTrader] = None
# Guards the registries above: get_paper_trader is check-then-create and the
# API calls it from the threadpool, so two requests for the same user must not
# build two traders (the loser's orders would silently vanish).
_paper_traders_lock = threading.Lock()

# One lock per user (None keyed separately for the legacy default trader).
# An order holds its user's lock across get_paper_trader + the trader call, so
# reset/clear serialize with in-flight work instead of swapping the instance
# out from under it. Always taken before _paper_traders_lock.
_user_locks: Dict[Optional[int], threading.RLock] = {}
_user_locks_guard = threading.Lock()


def get_paper_trader_lock(user_id: Optional[int] = None) -> threading.RLock:
    """Return (creating once) the per-user operation lock."""
    with _user_locks_guard:
        lock = _user_locks.get(user_id)
        if lock is None:
            lock = threading.RLock()
            _user_locks[user_id] = lock
        return lock


@contextmanager
def paper_trader_lock(user_id: Optional[int] = None):
    """Pin one user's trader instance for a whole multi-step operation.

    Hold this across ``get_paper_trader`` and the subsequent trader calls:
    ``reset_paper_trader`` / ``clear_paper_trader`` take the same lock, so they
    wait for in-flight orders instead of replacing the instance mid-order.
    """
    with get_paper_trader_lock(user_id):
        yield


def get_paper_trader(
    user_id: Optional[int] = None,
    initial_capital: Optional[float] = None,
    strategy_id: int = 0,
    strategy_name: str = "",
    config_name: str = None,
) -> PaperTrader:
    """
    Get paper trader instance for a specific user.

    Args:
        user_id: User ID. If None, returns the default (legacy) instance.
        initial_capital: Initial capital for new traders.
        strategy_id: ID of the strategy to use for tracking trades.
        strategy_name: Name of the strategy for quick reference.
        config_name: Name of config to load from database.

    Returns:
        PaperTrader instance for the user.
    """
    global _default_paper_trader

    with _paper_traders_lock:
        if user_id is None:
            if _default_paper_trader is None:
                _default_paper_trader = PaperTrader(
                    initial_capital=initial_capital or 1_000_000,
                    strategy_id=strategy_id,
                    strategy_name=strategy_name,
                    config_name=config_name,
                )
            return _default_paper_trader

        if user_id not in _paper_traders:
            if initial_capital is None:
                try:
                    from db.database import SessionLocal
                    from db.models import User
                    with SessionLocal() as db:
                        user = db.query(User).filter(User.id == user_id).first()
                        initial_capital = user.initial_capital if user else 1_000_000
                except Exception:
                    initial_capital = 1_000_000

            _paper_traders[user_id] = PaperTrader(
                initial_capital=initial_capital,
                user_id=user_id,
                strategy_id=strategy_id,
                strategy_name=strategy_name,
                config_name=config_name,
            )

        return _paper_traders[user_id]


def reset_paper_trader(user_id: Optional[int] = None, capital: float = 1_000_000):
    """
    Reset paper trader with new capital.

    Args:
        user_id: User ID. If None, resets the default instance.
        capital: New initial capital.
    """
    global _default_paper_trader

    # Serialize with in-flight orders for this user: they hold the same lock
    # across get + use, so a reset can never orphan an order mid-flight.
    with paper_trader_lock(user_id):
        with _paper_traders_lock:
            if user_id is None:
                _default_paper_trader = PaperTrader(initial_capital=capital)
                return _default_paper_trader

            _paper_traders[user_id] = PaperTrader(initial_capital=capital, user_id=user_id)
            return _paper_traders[user_id]


def clear_paper_trader(user_id: int):
    """Clear a user's paper trader instance (e.g., on logout)."""
    with paper_trader_lock(user_id):
        with _paper_traders_lock:
            _paper_traders.pop(user_id, None)


if __name__ == '__main__':
    trader = PaperTrader(initial_capital=1_000_000)
    trader.display_status()

    order = trader.place_order(
        symbol="NETWEB",
        side=OrderSide.BUY,
        quantity=100,
        price=3500.0,
        stop_loss=3360.0,
        take_profit=3920.0,
    )

    trader.display_status()

    trader.update_prices({"NETWEB": 3925.0})

    trader.display_status()
