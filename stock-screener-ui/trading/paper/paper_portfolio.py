"""Paper trading portfolio management."""

import functools
import sys
import threading
from pathlib import Path
from datetime import date, datetime, timedelta
from typing import Dict, List, Optional

sys.path.insert(0, str(Path(__file__).parent.parent.parent.parent))

try:
    from trading.config_loader import get_strategy_config
    _config_available = True
except ImportError:
    _config_available = False

import config as app_config

from rich.console import Console
from rich.table import Table

from .paper_models import (
    OrderSide, OrderStatus, ExitReason,
    PaperOrder, PaperPosition, PaperTrade,
)
from .paper_risk import (
    has_duplicate_position, simulate_fill,
    calculate_fill_price, calculate_margin_required, has_sufficient_cash,
)
# Journal loading removed — DB is the primary data source

console = Console()


def _synchronized(method):
    """Run a PaperTrader method under the instance lock.

    Every mutation and every read that touches the mutable portfolio state
    goes through this. The lock is re-entrant because public methods call
    each other (update_prices -> close_position, close_all_positions ->
    close_position, get_portfolio_status -> _ensure_aggregates).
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


class PaperTrader:
    """
    Paper trading engine with virtual money.

    Features:
    - Virtual portfolio with configurable capital
    - Order placement with SL/TP
    - Automatic exit monitoring
    - Trading cost simulation
    - Performance tracking
    """

    # Cap on the retained PaperTrade objects. The rolling aggregates below
    # are lifetime-exact, so trimming the list only bounds memory, never the
    # values reported by get_portfolio_status().
    MAX_TRADES_IN_MEMORY = 1000

    def __init__(
        self,
        initial_capital: float = 1_000_000,
        brokerage_pct: float = None,
        min_brokerage: float = None,
        stt_pct: float = None,
        exchange_pct: float = None,
        sebi_pct: float = None,
        stamp_pct: float = None,
        gst_pct: float = None,
        user_id: Optional[int] = None,
        config_name: str = None,
        strategy_id: int = 0,
        strategy_name: str = "",
        slippage_pct: float = 0,
        fill_probability: float = 1.0,
        max_fill_pct: float = 1.0,
    ):
        # Guards every read/write of the in-memory portfolio. The API runs
        # order/close handlers on the threadpool, so check-then-act sequences
        # (duplicate check, cash check + debit, position delete) must be one
        # atomic section per trader instance.
        self._lock = threading.RLock()

        self.user_id = user_id
        self.initial_capital = initial_capital
        self.cash = initial_capital
        self.margin_used = 0.0

        self.strategy_id = strategy_id
        self.strategy_name = strategy_name

        if _config_available:
            config = get_strategy_config(config_name)
            self.brokerage_pct = brokerage_pct if brokerage_pct is not None else config.brokerage_pct
            self.min_brokerage = min_brokerage if min_brokerage is not None else config.min_brokerage
            self.stt_pct = stt_pct if stt_pct is not None else config.stt_pct
            self.exchange_pct = exchange_pct if exchange_pct is not None else config.exchange_pct
            self.sebi_pct = sebi_pct if sebi_pct is not None else config.sebi_pct
            self.stamp_pct = stamp_pct if stamp_pct is not None else config.stamp_pct
            self.gst_pct = gst_pct if gst_pct is not None else config.gst_pct
            if strategy_id == 0 and config.id > 0:
                self.strategy_id = config.id
                self.strategy_name = config.name
        else:
            # Imported here: backtest.__init__ pulls api -> trading at module load.
            from backtest import costs
            self.brokerage_pct = brokerage_pct if brokerage_pct is not None else costs.BROKERAGE_PCT
            self.min_brokerage = min_brokerage if min_brokerage is not None else costs.MIN_BROKERAGE
            self.stt_pct = stt_pct if stt_pct is not None else costs.STT_PCT
            self.exchange_pct = exchange_pct if exchange_pct is not None else costs.EXCHANGE_CHARGES_PCT
            self.sebi_pct = sebi_pct if sebi_pct is not None else costs.SEBI_FEE_PCT
            self.stamp_pct = stamp_pct if stamp_pct is not None else costs.STAMP_DUTY_PCT
            self.gst_pct = gst_pct if gst_pct is not None else costs.GST_PCT

        self.slippage_pct = slippage_pct
        self.fill_probability = fill_probability
        self.max_fill_pct = max_fill_pct

        self.positions: Dict[str, PaperPosition] = {}
        self.pending_orders: Dict[str, PaperOrder] = {}
        self.trades: List[PaperTrade] = []

        # Rolling trade aggregates, updated on append so the status method
        # never re-scans the (capped) trade history.
        self._total_trades = 0
        self._realized_total = 0.0
        self._realized_by_day: Dict[date, float] = {}
        self._realized_split_day: Optional[date] = None
        self._realized_before_today = 0.0
        self._realized_today = 0.0
        self._strategy_realized: Dict[int, float] = {}
        self._strategy_trade_counts: Dict[int, int] = {}
        self._agg_valid = False
        self._last_recorded_trade: Optional[PaperTrade] = None

        self._order_counter = 0
        self._trade_counter = 0

        self.daily_pnl = 0.0
        self.daily_trades = 0
        self.day_start = datetime.now(app_config.IST).date()
        # The today/before-today split starts valid for the current session;
        # appends then keep it exact in trade order until the day rolls over.
        self._realized_split_day = self.day_start

        self._init_trade_counter()

    def order_lock(self):
        """The portfolio lock, for callers that must span several methods.

        The API's order path is a check-then-act (risk gate, then place), so it
        holds this lock around both steps. The lock is an RLock and every
        public method re-enters it, so wrapping them is safe. Returns the lock
        itself (a context manager) rather than yielding.
        """
        lock = getattr(self, "_lock", None)
        if lock is None:
            # Tolerate instances built via object.__new__ (tests, restores).
            lock = threading.RLock()
            self._lock = lock
        return lock

    def _generate_order_id(self) -> str:
        self._order_counter += 1
        return f"PAPER-{self._order_counter:06d}"

    def _generate_trade_id(self) -> str:
        self._trade_counter += 1
        return f"TRADE-{self._trade_counter:06d}"

    def _init_trade_counter(self):
        """Initialize trade counter from DB."""
        try:
            from db.database import SessionLocal
            from db.models import Trade as TradeModel
            with SessionLocal() as db:
                max_id = db.query(TradeModel.id).filter(
                    TradeModel.user_id == self.user_id,
                ).order_by(TradeModel.id.desc()).first()
                if max_id:
                    self._trade_counter = max_id[0]
        except Exception:
            pass

    def calculate_costs(self, price: float, quantity: int, side: OrderSide) -> dict:
        trade_value = price * quantity

        # Keep every cost a float: min() returns the int cap when brokerage is
        # capped, which leaked an int into the API payload.
        brokerage = float(min(self.min_brokerage, trade_value * self.brokerage_pct))
        stt = trade_value * self.stt_pct if side == OrderSide.SELL else 0
        exchange = trade_value * self.exchange_pct
        sebi = trade_value * self.sebi_pct
        stamp = trade_value * self.stamp_pct if side == OrderSide.BUY else 0
        gst = (brokerage + exchange + sebi) * self.gst_pct

        total = brokerage + stt + exchange + sebi + stamp + gst

        return {
            'brokerage': round(brokerage, 2),
            'stt': round(stt, 2),
            'exchange': round(exchange, 2),
            'sebi': round(sebi, 4),
            'stamp': round(stamp, 2),
            'gst': round(gst, 2),
            'total': round(total, 2),
        }

    @_synchronized
    def place_order(
        self,
        symbol: str,
        side: OrderSide,
        quantity: int,
        price: float,
        stop_loss: float,
        take_profit: float,
        strategy_id: Optional[int] = None,
        strategy_name: Optional[str] = None,
    ) -> PaperOrder:
        if has_duplicate_position(self.positions, symbol):
            console.print(f"[yellow]Warning: Already have position in {symbol}[/yellow]")
            return PaperOrder(
                order_id=self._generate_order_id(),
                symbol=symbol,
                side=side,
                quantity=quantity,
                price=price,
                stop_loss=stop_loss,
                take_profit=take_profit,
                timestamp=datetime.now(app_config.IST),
                status=OrderStatus.CANCELLED,
                reason_code="duplicate_position",
                reason_message=f"You already have an open position in {symbol}. Close it before opening another.",
            )

        fill_quantity, cancelled = simulate_fill(quantity, self.fill_probability, self.max_fill_pct)

        if cancelled:
            console.print(f"[yellow]\u26a0 Order for {symbol} failed to fill (simulation)[/yellow]")
            return PaperOrder(
                order_id=self._generate_order_id(),
                symbol=symbol,
                side=side,
                quantity=quantity,
                price=price,
                stop_loss=stop_loss,
                take_profit=take_profit,
                timestamp=datetime.now(app_config.IST),
                status=OrderStatus.CANCELLED,
                reason_code="no_fill",
                reason_message=f"The paper engine did not fill the {symbol} order this time. Retry in a moment.",
            )

        fill_price = calculate_fill_price(price, side, self.slippage_pct)
        margin_required = fill_price * fill_quantity

        if not has_sufficient_cash(self.cash, margin_required):
            console.print(f"[yellow]\u26a0 Order for {symbol} cancelled (insufficient cash: need \u20b9{margin_required:.2f}, have \u20b9{self.cash:.2f})[/yellow]")
            return PaperOrder(
                order_id=self._generate_order_id(),
                symbol=symbol,
                side=side,
                quantity=fill_quantity,
                price=price,
                stop_loss=stop_loss,
                take_profit=take_profit,
                timestamp=datetime.now(app_config.IST),
                status=OrderStatus.CANCELLED,
                reason_code="insufficient_cash",
                reason_message=f"Not enough cash to open {symbol} at this size. Reduce quantity or close a position.",
            )

        now = datetime.now(app_config.IST)

        order = PaperOrder(
            order_id=self._generate_order_id(),
            symbol=symbol,
            side=side,
            quantity=fill_quantity,
            price=price,
            stop_loss=stop_loss,
            take_profit=take_profit,
            timestamp=now,
            status=OrderStatus.FILLED,
            fill_price=fill_price,
            fill_time=now,
        )

        self.cash -= margin_required
        self.margin_used += margin_required

        self.positions[symbol] = PaperPosition(
            symbol=symbol,
            side=side,
            quantity=fill_quantity,
            entry_price=fill_price,
            stop_loss=stop_loss,
            take_profit=take_profit,
            entry_time=now,
            current_price=fill_price,
            peak_price=fill_price,
            low_price=fill_price,
            strategy_id=self.strategy_id if strategy_id is None else strategy_id,
            strategy_name=self.strategy_name if strategy_name is None else strategy_name,
            order_id=order.order_id,
        )

        console.print(f"[green]\u2713 Order filled: {side.value} {fill_quantity}/{quantity} {symbol} @ \u20b9{fill_price:.2f}[/green]")
        if fill_quantity < quantity:
            console.print(f"   [yellow]Partial fill: {fill_quantity} of {quantity} shares[/yellow]")
        console.print(f"   Slippage: {self.slippage_pct*100:.3f}% | SL: \u20b9{stop_loss:.2f} | TP: \u20b9{take_profit:.2f}")

        return order

    @_synchronized
    def update_prices(self, prices: Dict[str, float]):
        positions_to_close = []

        for symbol, position in self.positions.items():
            if symbol not in prices:
                continue

            current_price = prices[symbol]
            position.current_price = current_price

            position.peak_price = max(position.peak_price, current_price)
            if position.low_price == float('inf'):
                position.low_price = current_price
            else:
                position.low_price = min(position.low_price, current_price)

            if position.side == OrderSide.BUY:
                position.unrealized_pnl = (current_price - position.entry_price) * position.quantity
                position.unrealized_pnl_pct = (current_price - position.entry_price) / position.entry_price * 100
            else:
                position.unrealized_pnl = (position.entry_price - current_price) * position.quantity
                position.unrealized_pnl_pct = (position.entry_price - current_price) / position.entry_price * 100

            exit_reason = None

            if position.side == OrderSide.BUY:
                if current_price >= position.take_profit:
                    exit_reason = ExitReason.TAKE_PROFIT
                elif current_price <= position.stop_loss:
                    exit_reason = ExitReason.STOP_LOSS
            else:
                if current_price <= position.take_profit:
                    exit_reason = ExitReason.TAKE_PROFIT
                elif current_price >= position.stop_loss:
                    exit_reason = ExitReason.STOP_LOSS

            if exit_reason:
                positions_to_close.append((symbol, exit_reason))

        for symbol, exit_reason in positions_to_close:
            self.close_position(symbol, prices[symbol], exit_reason)

    @_synchronized
    def close_position(
        self,
        symbol: str,
        exit_price: float,
        exit_reason: ExitReason = ExitReason.MANUAL,
    ) -> Optional[PaperTrade]:
        if symbol not in self.positions:
            return None

        position = self.positions[symbol]

        if position.side == OrderSide.BUY:
            actual_exit_price = exit_price * (1 - self.slippage_pct)
            exit_side = OrderSide.SELL
        else:
            actual_exit_price = exit_price * (1 + self.slippage_pct)
            exit_side = OrderSide.BUY

        if position.side == OrderSide.BUY:
            pnl = (actual_exit_price - position.entry_price) * position.quantity
            pnl_pct = (actual_exit_price - position.entry_price) / position.entry_price * 100
        else:
            pnl = (position.entry_price - actual_exit_price) * position.quantity
            pnl_pct = (position.entry_price - actual_exit_price) / position.entry_price * 100

        entry_costs = self.calculate_costs(position.entry_price, position.quantity, position.side)
        exit_costs = self.calculate_costs(actual_exit_price, position.quantity, exit_side)
        total_costs = entry_costs['total'] + exit_costs['total']

        net_pnl = pnl - total_costs

        trade = PaperTrade(
            trade_id=self._generate_trade_id(),
            symbol=symbol,
            side=position.side,
            quantity=position.quantity,
            entry_price=position.entry_price,
            exit_price=actual_exit_price,
            entry_time=position.entry_time,
            exit_time=datetime.now(app_config.IST),
            pnl=round(pnl, 2),
            pnl_pct=round(pnl_pct, 2),
            exit_reason=exit_reason,
            costs=round(total_costs, 2),
            net_pnl=round(net_pnl, 2),
            peak_price=round(position.peak_price, 2),
            low_price=round(position.low_price, 2),
            strategy_id=position.strategy_id,
            strategy_name=position.strategy_name,
            reason=position.metadata.get('entry_reason', '') if hasattr(position, 'metadata') else '',
        )

        entry_value = position.entry_price * position.quantity
        # Opening reserved the entry notional as margin (cash -= entry_value,
        # margin_used += entry_value) for BOTH sides. Closing therefore
        # releases that margin and settles the trade's own P&L:
        #   cash += entry_value + pnl - costs
        # For a LONG that is exit_value - costs (the sale proceeds). For a
        # SHORT it is entry_value + (entry - exit) * qty - costs: the old
        # `cash += exit_value - costs` moved a short's cash *opposite* to its
        # P&L (a profitable short drained the account by twice its gain).
        self.cash += entry_value + pnl - total_costs
        self.margin_used -= entry_value

        del self.positions[symbol]

        self._record_trade(trade)

        self.daily_pnl += net_pnl
        self.daily_trades += 1

        pnl_color = "green" if net_pnl >= 0 else "red"
        console.print(f"\n[{pnl_color}]\u2713 Position closed: {symbol}[/{pnl_color}]")
        console.print(f"   Entry: \u20b9{position.entry_price:.2f} \u2192 Exit: \u20b9{exit_price:.2f}")
        console.print(f"   P&L: \u20b9{pnl:.2f} | Costs: \u20b9{total_costs:.2f} | Net: \u20b9{net_pnl:.2f}")
        console.print(f"   Reason: {exit_reason.value}")

        return trade

    @_synchronized
    def close_all_positions(self, prices: Dict[str, float], exit_reason: ExitReason = ExitReason.END_OF_DAY) -> int:
        """Close every priced position; return how many trades were recorded.

        The count is produced inside the same critical section as the closes,
        so callers no longer diff ``len(self.trades)`` around the call (which a
        concurrent close could skew).
        """
        closed = 0
        for symbol in list(self.positions.keys()):
            if symbol in prices:
                if self.close_position(symbol, prices[symbol], exit_reason) is not None:
                    closed += 1
        return closed

    def _entry_costs_est(self, entry_price: float, quantity: int, side) -> float:
        """Entry-leg cost estimate via the existing calculate_costs (amounts unchanged)."""
        try:
            entry_side = side
            if isinstance(side, str):
                entry_side = OrderSide(side)
            return float(self.calculate_costs(entry_price, quantity, entry_side)['total'])
        except Exception:
            return 0.0

    @staticmethod
    def _ist_session_date(dt) -> Optional[object]:
        if dt is None:
            return None
        try:
            if getattr(dt, 'tzinfo', None) is not None:
                return dt.astimezone(app_config.IST).date()
            return dt.date()
        except Exception:
            return None

    def _accumulate_trade(self, trade: PaperTrade) -> Optional[date]:
        """Fold one trade into the rolling aggregates; return its IST exit date."""
        net_pnl = float(trade.net_pnl or 0)
        self._total_trades += 1
        self._realized_total += net_pnl

        strategy_id = getattr(trade, 'strategy_id', 0)
        self._strategy_realized[strategy_id] = (
            self._strategy_realized.get(strategy_id, 0.0) + net_pnl
        )
        self._strategy_trade_counts[strategy_id] = (
            self._strategy_trade_counts.get(strategy_id, 0) + 1
        )

        exit_date = self._ist_session_date(getattr(trade, 'exit_time', None))
        if exit_date is not None:
            self._realized_by_day[exit_date] = (
                self._realized_by_day.get(exit_date, 0.0) + net_pnl
            )
        return exit_date

    def _ensure_aggregates(self):
        """Rebuild the rolling aggregates if trades were replaced externally.

        Direct assignment (tests, restores) bypasses _record_trade; the
        one-time rebuild keeps status values identical to a full re-scan.
        """
        trades = self.trades
        last = trades[-1] if trades else None
        if (
            getattr(self, '_agg_valid', False)
            and getattr(self, '_last_recorded_trade', None) is last
            and len(trades) == min(getattr(self, '_total_trades', 0), self.MAX_TRADES_IN_MEMORY)
        ):
            return

        self._total_trades = 0
        self._realized_total = 0.0
        self._realized_by_day = {}
        self._strategy_realized = {}
        self._strategy_trade_counts = {}
        self._realized_split_day = None
        self._realized_before_today = 0.0
        self._realized_today = 0.0
        for trade in trades:
            self._accumulate_trade(trade)
        self._last_recorded_trade = last
        self._agg_valid = True

    def _record_trade(self, trade: PaperTrade):
        """Append a completed trade and update the rolling aggregates.

        The retained list is capped at MAX_TRADES_IN_MEMORY (oldest dropped);
        every aggregate stays lifetime-exact, so status output is the same as
        a full re-scan of all trades ever recorded.
        """
        self._ensure_aggregates()
        self.trades.append(trade)

        exit_date = self._accumulate_trade(trade)
        # Keep the cached today/before-today split exact without a rescan.
        if exit_date is not None:
            if exit_date == self._realized_split_day:
                self._realized_today += float(trade.net_pnl or 0)
            elif self._realized_split_day is not None and exit_date < self._realized_split_day:
                self._realized_before_today += float(trade.net_pnl or 0)

        if len(self.trades) > self.MAX_TRADES_IN_MEMORY:
            del self.trades[:len(self.trades) - self.MAX_TRADES_IN_MEMORY]

        self._last_recorded_trade = trade
        self._agg_valid = True

    def _realized_split(self, today: date) -> tuple:
        """Return (realized before today, realized today) net of all trades.

        Cached per session day and rebuilt from per-day buckets only when the
        day rolls over (or after an external trade-list replacement), never
        from the trade list.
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

    def _entry_costs_est_cached(self, pos) -> float:
        """Entry-leg cost estimate, computed once per position.

        Entry price, quantity and side are fixed for a position's life, so
        the estimate is memoized on the position object instead of being
        recalculated on every status/positions read (each price update and
        every API call). The marker is validated, so a mutated position
        still recomputes.
        """
        marker = (
            pos.entry_price, pos.quantity, pos.side,
            getattr(self, 'brokerage_pct', None),
            getattr(self, 'min_brokerage', None),
            getattr(self, 'stt_pct', None),
            getattr(self, 'exchange_pct', None),
            getattr(self, 'sebi_pct', None),
            getattr(self, 'stamp_pct', None),
            getattr(self, 'gst_pct', None),
        )
        cached = getattr(pos, '_entry_costs_cache', None)
        if isinstance(cached, tuple) and len(cached) == 2 and cached[0] == marker:
            return cached[1]
        value = self._entry_costs_est(pos.entry_price, pos.quantity, pos.side)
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

        # Equity = cash + reserved margin + unrealized P&L. For a long this is
        # identical to cash + position_value; for a short the position's market
        # value is a liability, so adding it as an asset inverted the P&L
        # (a profitable short showed a loss).
        total_value = self.cash + self.margin_used + total_unrealized_pnl

        self._ensure_aggregates()
        realized_pnl = self._realized_total

        # Canonical daily definition: realized today (IST session, net) +
        # unrealized net of open positions. day_start_total_value is the
        # start-of-day capital base (initial + realized before today).
        # total_pnl/total_pnl_pct remain vs initial_capital (all-time).
        # Both splits come from rolling aggregates, not a trade-list rescan.
        today = datetime.now(app_config.IST).date()
        realized_before_today_net, realized_today_net = self._realized_split(today)
        day_start_total_value = self.initial_capital + realized_before_today_net
        daily_pnl = realized_today_net + unrealized_pnl_net

        return {
            'initial_capital': self.initial_capital,
            'cash': round(self.cash, 2),
            'margin_used': round(self.margin_used, 2),
            'position_value': round(total_position_value, 2),
            'unrealized_pnl': round(total_unrealized_pnl, 2),
            'unrealized_pnl_net': round(unrealized_pnl_net, 2),
            'realized_pnl': round(realized_pnl, 2),
            'realized_pnl_today_net': round(realized_today_net, 2),
            'realized_pnl_today': round(realized_today_net, 2),
            'total_value': round(total_value, 2),
            'total_pnl': round(total_value - self.initial_capital, 2),
            'total_pnl_pct': round((total_value - self.initial_capital) / self.initial_capital * 100, 2) if self.initial_capital else 0.0,
            'positions': len(self.positions),
            'trades': self._total_trades,
            'daily_pnl': round(daily_pnl, 2),
            'day_start_total_value': round(day_start_total_value, 2),
            'daily_pnl_pct': round(daily_pnl / day_start_total_value * 100, 2) if day_start_total_value else 0.0,
            'daily_trades': self.daily_trades,
        }

    @_synchronized
    def get_position(self, symbol: str) -> Optional[PaperPosition]:
        """One open position, read under the portfolio lock.

        Returns None when the position is not open (or was just closed), so a
        caller never has to index after a separate membership check.
        """
        return self.positions.get(symbol)

    @_synchronized
    def get_positions(self) -> List[dict]:
        positions = []
        for pos in self.positions.values():
            metadata = getattr(pos, 'metadata', None) or {}
            entry_reason = metadata.get('entry_reason', '') if isinstance(metadata, dict) else ''
            side_value = pos.side.value if hasattr(pos.side, 'value') else str(pos.side)
            positions.append({
                'symbol': pos.symbol,
                'side': side_value,
                'quantity': pos.quantity,
                'entry_price': pos.entry_price,
                'current_price': pos.current_price,
                'stop_loss': pos.stop_loss,
                'take_profit': pos.take_profit,
                **self._position_pnl_fields(pos),
                'entry_time': pos.entry_time.isoformat(),
                'strategy_id': pos.strategy_id,
                'strategy_name': pos.strategy_name,
                'strategy_type': pos.strategy_type,
                'entry_reason': entry_reason,
                'order_id': pos.order_id,
            })
        return positions

    @_synchronized
    def get_trades(self, limit: int = 50) -> List[dict]:
        return [
            {
                'trade_id': t.trade_id,
                'symbol': t.symbol,
                'side': t.side.value,
                'quantity': t.quantity,
                'entry_price': t.entry_price,
                'exit_price': t.exit_price,
                'entry_time': t.entry_time.isoformat(),
                'exit_time': t.exit_time.isoformat(),
                'pnl': t.pnl,
                'pnl_pct': t.pnl_pct,
                'exit_reason': t.exit_reason.value,
                'costs': t.costs,
                'net_pnl': t.net_pnl,
                'peak_price': t.peak_price,
                'low_price': t.low_price,
                'strategy_id': t.strategy_id,
                'strategy_name': t.strategy_name,
            }
            for t in self.trades[-limit:]
        ]

    @_synchronized
    def reset_daily(self):
        self.daily_pnl = 0.0
        self.daily_trades = 0
        self.day_start = datetime.now(app_config.IST).date()

    def display_status(self):
        status = self.get_portfolio_status()

        console.print("\n[bold cyan]\u2550\u2550\u2550 Paper Trading Portfolio \u2550\u2550\u2550[/bold cyan]")

        table = Table()
        table.add_column("Metric", style="cyan")
        table.add_column("Value", justify="right")

        table.add_row("Initial Capital", f"\u20b9{status['initial_capital']:,.0f}")
        table.add_row("Cash", f"\u20b9{status['cash']:,.0f}")
        table.add_row("Margin Used", f"\u20b9{status['margin_used']:,.0f}")
        table.add_row("Position Value", f"\u20b9{status['position_value']:,.0f}")
        table.add_row("Total Value", f"\u20b9{status['total_value']:,.0f}")
        table.add_row("Realized P&L", f"\u20b9{status['realized_pnl']:,.0f}")
        table.add_row("Unrealized P&L", f"\u20b9{status['unrealized_pnl']:,.0f}")
        table.add_row("Total P&L", f"\u20b9{status['total_pnl']:,.0f} ({status['total_pnl_pct']:.2f}%)")
        table.add_row("Open Positions", str(status['positions']))
        table.add_row("Total Trades", str(status['trades']))
        table.add_row("Today's P&L", f"\u20b9{status['daily_pnl']:,.0f}")

        console.print(table)
