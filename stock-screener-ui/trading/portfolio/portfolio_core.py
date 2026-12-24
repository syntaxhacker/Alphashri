from datetime import date, datetime
from typing import Dict, List, Optional
import functools
import threading

import config

from rich.console import Console

from trading.risk_utils import position_to_dict

from .portfolio_models import (
    StrategyAllocation,
    SharedPosition,
    CompletedTrade,
    OrderSide,
)
from .portfolio_risk import validate_can_open_position
from .portfolio_state import restore_state, restore_position, reset_daily

console = Console()


def _synchronized(method):
    """Run a SharedPortfolioManager method under the instance lock.

    Every strategy in a bot shares one portfolio, and status/monitor paths
    read it too, so check-then-act sequences (risk gate -> cash debit ->
    position insert, position pop -> cash credit -> trade record) must be one
    atomic section. The lock is re-entrant because public methods call each
    other (open_position -> can_open_position, close_position ->
    _record_trade).
    """
    @functools.wraps(method)
    def wrapper(self, *args, **kwargs):
        lock = getattr(self, "_lock", None)
        if lock is None:
            # Tolerate instances built via object.__new__ (tests, restores).
            lock = threading.RLock()
            self._lock = lock
        with lock:
            return method(self, *args, **kwargs)
    return wrapper


class SharedPortfolioManager:

    # Cap on the retained completed-trade objects. Aggregates below are
    # lifetime-exact, so trimming the list only bounds memory, never the
    # values reported by get_portfolio_status()/get_strategy_status().
    MAX_TRADES_IN_MEMORY = 1000

    def __init__(
        self,
        initial_capital: float = 1_000_000,
        max_total_capital_pct: float = 0.80,
        max_total_positions: int = 10,
        max_symbol_exposure_pct: float = 0.20,
        user_id: Optional[int] = None,
        simulated_date: Optional[datetime] = None,
    ):
        self.initial_capital = initial_capital
        self.cash = initial_capital
        self.max_total_capital_pct = max_total_capital_pct
        self.max_total_positions = max_total_positions
        self.max_symbol_exposure_pct = max_symbol_exposure_pct
        self.user_id = user_id

        self.strategy_allocations: Dict[int, StrategyAllocation] = {}
        self.positions: Dict[str, SharedPosition] = {}
        self.trades: List[CompletedTrade] = []

        # Rolling trade aggregates, updated on append so the status methods
        # never re-scan the (capped) trade history.
        self._total_trades = 0
        self._realized_total = 0.0
        self._realized_by_day: Dict[date, float] = {}
        self._realized_split_day: Optional[date] = None
        self._realized_before_today = 0.0
        self._realized_today = 0.0
        self._strategy_realized: Dict[int, float] = {}
        self._strategy_trade_counts: Dict[int, int] = {}

        self._trade_counter = 0
        self._lock = threading.RLock()

        self.daily_pnl = 0.0
        self.daily_trades = 0
        self.day_start = simulated_date.date() if simulated_date else datetime.now(config.IST).date()
        # The today/before-today split starts valid for the current session;
        # appends then keep it exact in trade order until the day rolls over.
        self._realized_split_day = self.day_start

    @_synchronized
    def _generate_trade_id(self) -> str:
        self._trade_counter += 1
        return f"TRADE-{self._trade_counter:06d}"

    @_synchronized
    def set_strategy_allocation(
        self,
        strategy_id: int,
        strategy_name: str,
        allocation_pct: float,
        max_positions: int,
    ):
        self.strategy_allocations[strategy_id] = StrategyAllocation(
            strategy_id=strategy_id,
            strategy_name=strategy_name,
            allocation_pct=allocation_pct,
            max_positions=max_positions,
        )

    @_synchronized
    def get_strategy_capital(self, strategy_id: int) -> float:
        if strategy_id not in self.strategy_allocations:
            return 0.0
        alloc = self.strategy_allocations[strategy_id]
        return self.initial_capital * alloc.allocation_pct

    @_synchronized
    def get_strategy_available_capital(self, strategy_id: int) -> float:
        if strategy_id not in self.strategy_allocations:
            return 0.0
        alloc = self.strategy_allocations[strategy_id]
        allocated = self.initial_capital * alloc.allocation_pct
        return max(0, allocated - alloc.capital_used)

    @_synchronized
    def get_total_capital_used(self) -> float:
        return sum(alloc.capital_used for alloc in self.strategy_allocations.values())

    @_synchronized
    def get_total_positions(self) -> int:
        return sum(alloc.positions_count for alloc in self.strategy_allocations.values())

    @_synchronized
    def get_symbol_exposure(self, symbol: str) -> float:
        from .portfolio_risk import get_symbol_exposure as _get_symbol_exposure
        return _get_symbol_exposure(self, symbol)

    @_synchronized
    def can_open_position(
        self,
        strategy_id: int,
        symbol: str,
        trade_value: float,
    ) -> tuple:
        return validate_can_open_position(self, strategy_id, symbol, trade_value)

    @_synchronized
    def open_position(
        self,
        strategy_id: int,
        strategy_name: str,
        symbol: str,
        side: OrderSide,
        quantity: int,
        entry_price: float,
        stop_loss: float,
        take_profit: float,
        entry_time: Optional[datetime] = None,
        strategy_type: str = "",
    ) -> Optional[SharedPosition]:
        trade_value = entry_price * quantity

        allowed, reason = self.can_open_position(strategy_id, symbol, trade_value)
        if not allowed:
            console.print(f"[red]Position rejected: {reason}[/red]")
            return None

        key = f"{strategy_id}_{symbol}"

        if key in self.positions:
            console.print(f"[yellow]Position already exists for {strategy_name}/{symbol}[/yellow]")
            return None

        self.cash -= trade_value

        position = SharedPosition(
            symbol=symbol,
            side=side,
            quantity=quantity,
            entry_price=entry_price,
            stop_loss=stop_loss,
            take_profit=take_profit,
            entry_time=entry_time or datetime.now(config.IST),
            strategy_id=strategy_id,
            strategy_name=strategy_name,
            strategy_type=strategy_type,
            current_price=entry_price,
            peak_price=entry_price,
            low_price=entry_price,
        )

        self.positions[key] = position

        if strategy_id in self.strategy_allocations:
            self.strategy_allocations[strategy_id].capital_used += trade_value
            self.strategy_allocations[strategy_id].positions_count += 1

        console.print(f"[green]✓ Position opened: {strategy_name} - {side.value} {quantity} {symbol} @ ₹{entry_price:.2f}[/green]")
        return position

    @_synchronized
    def close_position(
        self,
        strategy_id: int,
        symbol: str,
        exit_price: float,
        exit_reason: str = "MANUAL",
        costs: float = 0.0,
        exit_time: Optional[datetime] = None,
    ) -> Optional[CompletedTrade]:
        key = f"{strategy_id}_{symbol}"

        if key not in self.positions:
            return None

        position = self.positions[key]

        if position.side == OrderSide.BUY:
            pnl = (exit_price - position.entry_price) * position.quantity
            pnl_pct = (exit_price - position.entry_price) / position.entry_price * 100
        else:
            pnl = (position.entry_price - exit_price) * position.quantity
            pnl_pct = (position.entry_price - exit_price) / position.entry_price * 100

        net_pnl = pnl - costs

        trade = CompletedTrade(
            trade_id=self._generate_trade_id(),
            symbol=symbol,
            side=position.side,
            quantity=position.quantity,
            entry_price=position.entry_price,
            exit_price=exit_price,
            entry_time=position.entry_time,
            exit_time=exit_time or datetime.now(config.IST),
            pnl=round(pnl, 2),
            pnl_pct=round(pnl_pct, 2),
            exit_reason=exit_reason,
            costs=round(costs, 2),
            net_pnl=round(net_pnl, 2),
            strategy_id=strategy_id,
            strategy_name=position.strategy_name,
            reason=position.metadata.get('entry_reason', '') if hasattr(position, 'metadata') else '',
            peak_price=position.peak_price,
            low_price=position.low_price if position.low_price != float('inf') else 0.0,
            sl_price=position.stop_loss or 0.0,
            tp_price=position.take_profit or 0.0,
        )

        entry_value = position.entry_price * position.quantity
        # Opening reserved the entry notional from cash for both sides, so
        # closing releases it and settles the trade's P&L:
        # cash += entry_value + pnl - costs. For a long that is the exit
        # proceeds; for a short it credits (entry - exit) * qty instead of
        # moving cash opposite to the short's P&L.
        self.cash += entry_value + pnl - costs

        if strategy_id in self.strategy_allocations:
            self.strategy_allocations[strategy_id].capital_used -= entry_value
            self.strategy_allocations[strategy_id].positions_count -= 1
            self.strategy_allocations[strategy_id].realized_pnl += net_pnl

        del self.positions[key]

        self._record_trade(trade)

        self.daily_pnl += net_pnl
        self.daily_trades += 1

        pnl_color = "green" if net_pnl >= 0 else "red"
        console.print(f"[{pnl_color}]✓ Position closed: {position.strategy_name} - {symbol}[/{pnl_color}]")
        console.print(f"   P&L: ₹{pnl:.2f} | Net: ₹{net_pnl:.2f} | Reason: {exit_reason}")

        return trade

    @_synchronized
    def update_prices(self, prices: Dict[str, float]):
        for key, position in self.positions.items():
            if position.symbol in prices:
                current_price = prices[position.symbol]
                position.current_price = current_price
                position.peak_price = max(position.peak_price, current_price)
                position.low_price = min(position.low_price, current_price)

                if position.side == OrderSide.BUY:
                    position.unrealized_pnl = (current_price - position.entry_price) * position.quantity
                    position.unrealized_pnl_pct = (current_price - position.entry_price) / position.entry_price * 100
                else:
                    position.unrealized_pnl = (position.entry_price - current_price) * position.quantity
                    position.unrealized_pnl_pct = (position.entry_price - current_price) / position.entry_price * 100

    @staticmethod
    def _entry_costs_est(entry_price: float, quantity: int, side) -> float:
        """Entry-leg cost estimate from the existing schedule (amounts unchanged)."""
        try:
            from backtest.costs import calculate_trading_costs
            side_value = side.value if hasattr(side, 'value') else str(side)
            is_sell = side_value.upper() in ('SELL', 'SHORT')
            costs = calculate_trading_costs(
                entry_price, entry_price, quantity, 'SHORT' if is_sell else 'LONG',
            )
            return float(costs['sell_costs'] if is_sell else costs['buy_costs'])
        except Exception:
            return 0.0

    def _entry_costs_est_cached(self, pos) -> float:
        """Entry-leg cost estimate, computed once per position.

        Entry price, quantity and side are fixed for a position's life, so
        the estimate is memoized on the position object instead of being
        recalculated on every status/positions read (each monitor tick and
        every API call). The marker is validated, so a mutated position
        still recomputes.
        """
        # The cost schedule is part of the key: reconfiguring costs on a live
        # instance must invalidate the estimate, not serve a stale one.
        from backtest import costs as _costs

        marker = (
            pos.entry_price, pos.quantity, pos.side,
            getattr(_costs, 'BROKERAGE_PCT', None),
            getattr(_costs, 'MIN_BROKERAGE', None),
            getattr(_costs, 'STT_PCT', None),
            getattr(_costs, 'EXCHANGE_CHARGES_PCT', None),
            getattr(_costs, 'SEBI_FEE_PCT', None),
            getattr(_costs, 'STAMP_DUTY_PCT', None),
            getattr(_costs, 'GST_PCT', None),
        )
        cached = getattr(pos, '_entry_costs_cache', None)
        if isinstance(cached, tuple) and len(cached) == 2 and cached[0] == marker:
            return cached[1]
        value = self._entry_costs_est(marker[0], marker[1], marker[2])
        try:
            pos._entry_costs_cache = (marker, value)
        except Exception:
            pass
        return value

    def _position_pnl_fields(self, pos) -> dict:
        gross = pos.unrealized_pnl
        costs_est_entry = self._entry_costs_est_cached(pos)
        metadata = getattr(pos, 'metadata', None) or {}
        lot_size = getattr(pos, 'lot_size', None)
        if lot_size is None and isinstance(metadata, dict):
            lot_size = metadata.get('lot_size')
        return {
            'unrealized_pnl': gross,
            'unrealized_pnl_pct': pos.unrealized_pnl_pct,
            'pnl': gross,
            'pnl_pct': pos.unrealized_pnl_pct,
            'pnl_gross': gross,
            'costs_est_entry': round(costs_est_entry, 2),
            'pnl_net_unrealized': round(gross - costs_est_entry, 2),
            'lot_size': lot_size,
            'qty_units': pos.quantity,
        }

    @staticmethod
    def _ist_session_date(dt):
        if dt is None:
            return None
        try:
            if getattr(dt, 'tzinfo', None) is not None:
                return dt.astimezone(config.IST).date()
            return dt.date()
        except Exception:
            return None

    @_synchronized
    def _record_trade(self, trade: CompletedTrade):
        """Append a completed trade and update the rolling aggregates.

        The retained list is capped at MAX_TRADES_IN_MEMORY (oldest dropped);
        every aggregate here stays lifetime-exact, so status output is the
        same as a full re-scan of all trades ever recorded.
        """
        self.trades.append(trade)

        self._total_trades += 1
        self._realized_total += trade.net_pnl

        strategy_id = trade.strategy_id
        self._strategy_realized[strategy_id] = (
            self._strategy_realized.get(strategy_id, 0.0) + trade.net_pnl
        )
        self._strategy_trade_counts[strategy_id] = (
            self._strategy_trade_counts.get(strategy_id, 0) + 1
        )

        exit_date = self._ist_session_date(getattr(trade, 'exit_time', None))
        if exit_date is not None:
            net_pnl = float(trade.net_pnl or 0)
            self._realized_by_day[exit_date] = (
                self._realized_by_day.get(exit_date, 0.0) + net_pnl
            )
            # Keep the cached today/before-today split exact without a rescan.
            if exit_date == self._realized_split_day:
                self._realized_today += net_pnl
            elif self._realized_split_day is not None and exit_date < self._realized_split_day:
                self._realized_before_today += net_pnl

        if len(self.trades) > self.MAX_TRADES_IN_MEMORY:
            del self.trades[:len(self.trades) - self.MAX_TRADES_IN_MEMORY]

    def _realized_split(self, today: date) -> tuple:
        """Return (realized before today, realized today) net of all trades.

        Cached per session day and rebuilt from per-day buckets only when the
        day rolls over (reset_daily), never from the trade list.
        """
        if self._realized_split_day != today:
            realized_before_today = 0.0
            realized_today = 0.0
            for exit_date, net_pnl in self._realized_by_day.items():
                if exit_date < today:
                    realized_before_today += net_pnl
                elif exit_date == today:
                    realized_today += net_pnl
            self._realized_split_day = today
            self._realized_before_today = realized_before_today
            self._realized_today = realized_today
        return self._realized_before_today, self._realized_today

    @_synchronized
    def get_portfolio_status(self) -> dict:
        total_position_value = sum(
            pos.current_price * pos.quantity
            for pos in self.positions.values()
        )

        total_unrealized_pnl = sum(
            pos.unrealized_pnl
            for pos in self.positions.values()
        )
        unrealized_pnl_net = sum(
            self._position_pnl_fields(pos)['pnl_net_unrealized']
            for pos in self.positions.values()
        )

        # Equity = cash + reserved entry notional + unrealized P&L. For a long
        # this equals cash + position_value; for a short the position's market
        # value is a liability, so adding it as an asset inverted the P&L.
        reserved_margin = sum(
            pos.entry_price * pos.quantity for pos in self.positions.values()
        )
        total_value = self.cash + reserved_margin + total_unrealized_pnl
        realized_pnl = self._realized_total

        # Canonical daily definition: realized today (session net) +
        # unrealized net; day_start base = initial + realized before today.
        # total_pnl/total_pnl_pct remain vs initial_capital (all-time).
        # Both splits come from rolling aggregates, not a trade-list rescan.
        realized_before_today_net, realized_today_net = self._realized_split(self.day_start)
        day_start_total_value = self.initial_capital + realized_before_today_net
        daily_pnl = realized_today_net + unrealized_pnl_net

        return {
            'initial_capital': self.initial_capital,
            'cash': round(self.cash, 2),
            'capital_used': round(self.get_total_capital_used(), 2),
            'position_value': round(total_position_value, 2),
            'unrealized_pnl': round(total_unrealized_pnl, 2),
            'unrealized_pnl_net': round(unrealized_pnl_net, 2),
            'realized_pnl': round(realized_pnl, 2),
            'realized_pnl_today_net': round(realized_today_net, 2),
            'realized_pnl_today': round(realized_today_net, 2),
            'total_value': round(total_value, 2),
            'total_pnl': round(total_value - self.initial_capital, 2),
            'total_pnl_pct': round((total_value - self.initial_capital) / self.initial_capital * 100, 2) if self.initial_capital else 0.0,
            'total_positions': self.get_total_positions(),
            'total_trades': self._total_trades,
            'daily_pnl': round(daily_pnl, 2),
            'day_start_total_value': round(day_start_total_value, 2),
            'daily_pnl_pct': round(daily_pnl / day_start_total_value * 100, 2) if day_start_total_value else 0.0,
            'daily_trades': self.daily_trades,
            'strategies_count': len(self.strategy_allocations),
        }

    @_synchronized
    def get_strategy_status(self, strategy_id: int) -> Optional[dict]:
        if strategy_id not in self.strategy_allocations:
            return None

        alloc = self.strategy_allocations[strategy_id]
        allocated_capital = self.initial_capital * alloc.allocation_pct

        strategy_positions = [
            pos for key, pos in self.positions.items()
            if pos.strategy_id == strategy_id
        ]

        unrealized_pnl = sum(pos.unrealized_pnl for pos in strategy_positions)
        realized_pnl = self._strategy_realized.get(strategy_id, 0.0)
        trades_count = self._strategy_trade_counts.get(strategy_id, 0)

        return {
            'strategy_id': strategy_id,
            'strategy_name': alloc.strategy_name,
            'allocation_pct': alloc.allocation_pct,
            'allocated_capital': round(allocated_capital, 2),
            'capital_used': round(alloc.capital_used, 2),
            'available_capital': round(allocated_capital - alloc.capital_used, 2),
            'capital_used_pct': round(alloc.capital_used / allocated_capital * 100, 1) if allocated_capital > 0 else 0,
            'positions_count': alloc.positions_count,
            'max_positions': alloc.max_positions,
            'unrealized_pnl': round(unrealized_pnl, 2),
            'realized_pnl': round(realized_pnl, 2),
            'total_pnl': round(unrealized_pnl + realized_pnl, 2),
            'trades_count': trades_count,
        }

    @_synchronized
    def get_all_strategy_statuses(self) -> List[dict]:
        return [
            self.get_strategy_status(strategy_id)
            for strategy_id in self.strategy_allocations.keys()
        ]

    @_synchronized
    def get_positions_by_strategy(self, strategy_id: int) -> List[dict]:
        return [
            {**position_to_dict(pos), **self._position_pnl_fields(pos)}
            for key, pos in self.positions.items()
            if pos.strategy_id == strategy_id
        ]

    @_synchronized
    def get_all_positions(self) -> List[dict]:
        return [
            {
                **position_to_dict(pos, extra_fields={
                    'strategy_type': pos.strategy_type,
                    'peak_price': pos.peak_price,
                    'metadata': pos.metadata,
                }),
                **self._position_pnl_fields(pos),
            }
            for pos in self.positions.values()
        ]

    @_synchronized
    def restore_state(self, state: dict):
        restore_state(self, state)

    @_synchronized
    def restore_position(self, pos_data: dict):
        restore_position(self, pos_data)

    @_synchronized
    def reset_daily(self):
        reset_daily(self)


if __name__ == '__main__':
    portfolio = SharedPortfolioManager(
        initial_capital=1_000_000,
        max_total_capital_pct=0.80,
        max_total_positions=10,
    )

    portfolio.set_strategy_allocation(1, "ORB Conservative", 0.40, 3)
    portfolio.set_strategy_allocation(2, "ORB Aggressive", 0.40, 3)
    portfolio.set_strategy_allocation(3, "52W Chaser", 0.15, 2)

    print("Strategy Allocations:")
    for status in portfolio.get_all_strategy_statuses():
        print(f"  {status['strategy_name']}: ₹{status['allocated_capital']:,.0f} ({status['allocation_pct']:.0%})")

    print(f"\nTotal Portfolio Status:")
    status = portfolio.get_portfolio_status()
    print(f"  Capital: ₹{status['initial_capital']:,.0f}")
    print(f"  Cash: ₹{status['cash']:,.0f}")
    print(f"  Max Positions: {portfolio.max_total_positions}")
