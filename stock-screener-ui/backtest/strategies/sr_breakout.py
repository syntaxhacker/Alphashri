"""
Support & Resistance Breakout Strategy using Pivot Points

Backtest behavior:
- Calculate pivot points (PP, R1-R3, S1-S3) from previous day's HLC
- Enter long on resistance breakout (close above R1 + buffer%)
- Enter short on support breakdown (close below S1 - buffer%) if enabled
- Manage with fixed SL/TP
- Exit at EOD
"""

import sys
import os
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional

import config
IST = config.IST

import pandas as pd

# Guarded + safe for DRY (no Rust required for import).
try:
    from nautilus_trader.backtest.config import BacktestEngineConfig
    from nautilus_trader.backtest.engine import BacktestEngine
    from nautilus_trader.model import BarType, InstrumentId, Money, Symbol, TraderId, Venue
    from nautilus_trader.model.currencies import INR
    from nautilus_trader.model.enums import AccountType, OmsType, OrderSide
    from nautilus_trader.model.instruments import Equity
    from nautilus_trader.model.objects import Price, Quantity
    from nautilus_trader.persistence.wranglers import BarDataWrangler
    from nautilus_trader.trading.strategy import Strategy
    from nautilus_trader.config import StrategyConfig
    _NAUTILUS_AVAILABLE = True
except ImportError:
    BacktestEngineConfig = None  # type: ignore
    BacktestEngine = None  # type: ignore
    BarType = None  # type: ignore
    InstrumentId = None  # type: ignore
    Money = None  # type: ignore
    Symbol = None  # type: ignore
    TraderId = None  # type: ignore
    Venue = None  # type: ignore
    INR = None  # type: ignore
    AccountType = None  # type: ignore
    OmsType = None  # type: ignore
    OrderSide = None  # type: ignore
    Equity = None  # type: ignore
    Price = None  # type: ignore
    Quantity = None  # type: ignore
    BarDataWrangler = None  # type: ignore
    Strategy = object  # type: ignore
    StrategyConfig = object  # type: ignore
    _NAUTILUS_AVAILABLE = False

# An importable nautilus_trader whose StrategyConfig rejects kw_only
# subclassing (e.g. a partial test stub) must count as unavailable:
# otherwise the guarded *Config classes below fail module import.
if _NAUTILUS_AVAILABLE:
    try:
        class _StrategyConfigKwOnlyProbe(StrategyConfig, kw_only=True):
            pass
    except TypeError:
        _NAUTILUS_AVAILABLE = False
        StrategyConfig = object  # type: ignore
    else:
        del _StrategyConfigKwOnlyProbe

from .base import BaseStrategy, StrategyParam, NautilusBacktestMixin, get_ist_time

# Add project root to path for imports
_current_file_dir = os.path.dirname(os.path.abspath(__file__))
_backtest_dir = os.path.dirname(_current_file_dir)
_ui_dir = os.path.dirname(_backtest_dir)
_project_root_dir = os.path.dirname(_ui_dir)

if _project_root_dir not in sys.path:
    sys.path.insert(0, _project_root_dir)

from trading.pivot_utils import PivotPoints, calculate_pivot_points

try:
    from backtest.adapters import get_adapter, get_engine_name, register_adapter, validate_trades
    from backtest.adapters.sr_breakout import SrBreakoutCandleAdapter

    register_adapter("sr_breakout", SrBreakoutCandleAdapter())
except Exception:  # adapter registry unavailable; legacy path unaffected
    get_adapter = None  # type: ignore
    get_engine_name = None  # type: ignore


def get_previous_day_data(df: pd.DataFrame, current_date) -> Optional[tuple]:
    """
    Get previous trading day's HLC from dataframe.

    Returns:
        Tuple of (high, low, close) or None if not available
    """
    if df is None or df.empty:
        return None

    # Get all dates before current date
    df_index = df.index
    if not isinstance(df_index, pd.DatetimeIndex):
        df_index = pd.to_datetime(df_index)

    # Convert current_date to datetime for comparison
    current_dt = datetime.combine(current_date, datetime.min.time())

    # Find the most recent trading day before current_date
    previous_dates = df_index[df_index.date < current_date.date() if hasattr(df_index.date, '__iter__') else True]

    if len(previous_dates) == 0:
        return None

    # Group by date and get the last complete trading day
    df_copy = df.copy()
    df_copy['date'] = df_copy.index.date
    unique_dates = sorted(df_copy['date'].unique())

    # Find the date before current_date
    dates_before = [d for d in unique_dates if d < current_date]
    if not dates_before:
        return None

    prev_date = dates_before[-1]
    prev_day_data = df_copy[df_copy['date'] == prev_date]

    if prev_day_data.empty:
        return None

    return (
        prev_day_data['high'].max(),
        prev_day_data['low'].min(),
        prev_day_data['close'].iloc[-1]
    )


def _legacy_trades_on_frame(df_copy, symbol, timeframe, pivot_type, breakout_buffer_pct, sl_pct, tp_pct, trade_size, enable_shorts, cooldown_bars):
    """Legacy engine block extracted verbatim from run_single_stock_backtest (default sim/nautilus path)."""
    venue = Venue("SIMULATED")
    instrument_id = InstrumentId.from_str(f"{symbol}.{venue}")
    instrument = Equity(
        instrument_id=instrument_id,
        raw_symbol=Symbol(symbol),
        currency=INR,
        price_precision=2,
        price_increment=Price.from_str("0.01"),
        lot_size=Quantity.from_str("1"),
        ts_event=0,
        ts_init=0,
        isin=None,
    )

    bar_type = BarType.from_str(f"{instrument_id}-{timeframe}-MINUTE-LAST-EXTERNAL")
    wrangler = BarDataWrangler(bar_type=bar_type, instrument=instrument)
    bars = wrangler.process(df_copy)
    if not bars:
        return None

    config = SRBreakoutConfig(
        instrument_id=instrument_id,
        bar_type=bar_type,
        pivot_type=pivot_type,
        breakout_buffer_pct=breakout_buffer_pct,
        sl_pct=sl_pct,
        tp_pct=tp_pct,
        trade_size=trade_size,
        enable_shorts=enable_shorts,
        cooldown_bars=cooldown_bars,
        historical_df=df_copy,
    )

    engine = BacktestEngine(config=BacktestEngineConfig(trader_id=TraderId("BACKTESTER-001")))
    account_type = AccountType.MARGIN if enable_shorts else AccountType.CASH
    engine.add_venue(
        venue=venue,
        oms_type=OmsType.NETTING,
        account_type=account_type,
        base_currency=INR,
        starting_balances=[Money(1_000_000, INR)],
    )
    engine.add_instrument(instrument)
    engine.add_data(bars)
    strategy = SRBreakoutNautilusStrategy(config=config)
    engine.add_strategy(strategy=strategy)
    engine.run()

    trades = strategy.trades
    engine.dispose()
    return trades


def run_single_stock_backtest(args):
    """Run backtest for a single stock in isolation."""
    symbol, params, days, access_token = args if len(args) == 4 else (*args, None)

    try:
        from backtest.utils import get_upstox_client_from_db, get_upstox_client_with_token

        pivot_type = str(params.get('pivot_type', 'classic'))
        breakout_buffer_pct = float(params.get('breakout_buffer_pct', 0.1))
        sl_pct = float(params.get('stop_loss_pct', 0.5))
        tp_pct = float(params.get('take_profit_pct', 1.5))
        trade_size = int(params.get('trade_size', 100))
        timeframe = int(params.get('timeframe', '5'))
        include_costs = bool(params.get('include_costs', True))
        enable_shorts = bool(params.get('enable_shorts', False))
        cooldown_bars = int(params.get('cooldown_bars', 3))

        today = datetime.now(IST)
        to_date = today.strftime('%Y-%m-%d')
        from_date = (today - timedelta(days=days + 30)).strftime('%Y-%m-%d')

        if access_token:
            api, error = get_upstox_client_with_token(access_token, quiet=True)
        else:
            api, error = get_upstox_client_from_db(quiet=True)
        
        if error or not api:
            return {'symbol': symbol, 'success': False, 'error': error or 'No API client'}

        df = api.fetch_historical_data_v3(
            symbol=symbol, unit="minutes", interval=timeframe, to_date=to_date, from_date=from_date
        )

        if df is None or df.empty:
            return {'symbol': symbol, 'success': False, 'error': 'No data'}

        try:
            df_intraday = api.fetch_intraday_data_v3(symbol=symbol, interval=str(timeframe))
            if df_intraday is not None and not df_intraday.empty:
                df = pd.concat([df, df_intraday]).drop_duplicates(keep='last').sort_index()
        except Exception:
            pass

        # Column-select once for both engines. The candle engine normalises the
        # index itself (CandleData.from_frame: naive -> UTC, tz-aware -> UTC),
        # so only the legacy nautilus path needs the explicit conversion below.
        df_copy = df[['open', 'high', 'low', 'close', 'volume']].copy()

        if get_engine_name is not None and get_engine_name() == "candle":
            from backtest.candle_engine import CandleData

            trades = get_adapter("sr_breakout").run_on_candles(
                CandleData.from_frame(df_copy),
                {
                    'pivot_type': pivot_type,
                    'breakout_buffer_pct': breakout_buffer_pct,
                    'stop_loss_pct': sl_pct,
                    'take_profit_pct': tp_pct,
                    'trade_size': trade_size,
                    'enable_shorts': enable_shorts,
                    'cooldown_bars': cooldown_bars,
                },
                symbol,
            )
            if trades is None:
                return {'symbol': symbol, 'success': False, 'error': 'No bars'}
            trades = validate_trades(trades, context="sr_breakout")
        else:
            # Normalize bars for nautilus (requires UTC)
            # Data from Upstox is in IST, we localize to UTC so nautilus treats 9:15 as 9:15
            if not isinstance(df_copy.index, pd.DatetimeIndex):
                df_copy.index = pd.to_datetime(df_copy.index)
            if df_copy.index.tz is None:
                df_copy.index = df_copy.index.tz_localize('UTC')
            else:
                df_copy.index = df_copy.index.tz_convert('UTC')

            if not _NAUTILUS_AVAILABLE:
                return {"symbol": symbol, "success": False, "error": "nautilus_trader not available (requires Rust toolchain per AGENTS.md)"}
            trades = _legacy_trades_on_frame(
                df_copy, symbol, timeframe, pivot_type, breakout_buffer_pct,
                sl_pct, tp_pct, trade_size, enable_shorts, cooldown_bars,
            )
            if trades is None:
                return {'symbol': symbol, 'success': False, 'error': 'No bars'}

        # Output candles with IST times (from original df, not UTC-localized df_copy)
        candle_data = {
            'index': [idx.strftime('%Y-%m-%dT%H:%M:%S') if hasattr(idx, 'strftime') else str(idx)[:19] for idx in df.index],
            'open': df['open'].tolist(),
            'high': df['high'].tolist(),
            'low': df['low'].tolist(),
            'close': df['close'].tolist(),
            'volume': df['volume'].tolist() if 'volume' in df.columns else [0] * len(df),
        }

        if not trades:
            return {
                'symbol': symbol,
                'success': True,
                'trades': 0,
                'result': None,
                'candles': candle_data,
                'trade_list': [],
            }

        gross_pnl = sum(t['gross_pnl'] for t in trades)
        total_costs = sum(t['trading_costs'] for t in trades) if include_costs else 0
        net_pnl = gross_pnl - total_costs

        wins = sum(1 for t in trades if t['net_pnl'] > 0)
        losses = sum(1 for t in trades if t['net_pnl'] < 0)
        total_trades = wins + losses
        win_rate = (wins / total_trades * 100) if total_trades > 0 else 0

        gross_profits = sum(t['net_pnl'] for t in trades if t['net_pnl'] > 0)
        gross_losses = abs(sum(t['net_pnl'] for t in trades if t['net_pnl'] < 0))
        profit_factor = gross_profits / gross_losses if gross_losses > 0 else (None if gross_profits > 0 else 0.0)

        tp_exits = sum(1 for t in trades if t['exit_reason'] == 'TP')
        sl_exits = sum(1 for t in trades if t['exit_reason'] == 'SL')
        eod_exits = sum(1 for t in trades if t['exit_reason'] == 'EOD')

        result = {
            'symbol': symbol,
            'trades': total_trades,
            'wins': wins,
            'losses': losses,
            'win_rate': round(win_rate, 1),
            'gross_pnl': round(gross_pnl, 2),
            'total_costs': round(total_costs, 2),
            'net_pnl': round(net_pnl, 2),
            'pf': round(profit_factor, 2) if profit_factor is not None else None,
            'profit_factor': round(profit_factor, 2) if profit_factor is not None else None,
            'tp_exits': tp_exits,
            'sl_exits': sl_exits,
            'eod_exits': eod_exits,
        }

        return {
            'symbol': symbol,
            'success': True,
            'trades': total_trades,
            'result': result,
            'candles': candle_data,
            'trade_list': trades,
        }
    except Exception as e:
        return {'symbol': symbol, 'success': False, 'error': str(e)}


if _NAUTILUS_AVAILABLE:
    class SRBreakoutNautilusStrategy(Strategy, NautilusBacktestMixin):
        """Support & Resistance Breakout implementation using Pivot Points."""

        def __init__(self, config: 'SRBreakoutConfig'):
            super().__init__(config)
            self._instrument_id = config.instrument_id
            self._bar_type = config.bar_type
            self._pivot_type = config.pivot_type
            self._breakout_buffer_pct = config.breakout_buffer_pct
            self._sl_pct = config.sl_pct
            self._tp_pct = config.tp_pct
            self._trade_size = config.trade_size
            self._enable_shorts = config.enable_shorts
            self._cooldown_bars = config.cooldown_bars
            self._historical_df = config.historical_df

            self._current_date = None
            self._pivot_points: Optional[PivotPoints] = None
            # Pivots frozen at entry: a position carried past the session
            # boundary must record its ENTRY-day levels, not the next day's.
            self._entry_pivot_points: Optional[PivotPoints] = None
            self._entry_price = None
            self._position_side = None
            self._last_exit_bar = None
            self._bar_number = 0

            self.trades = []
            self._current_entry_time = None

        def on_start(self):
            self.subscribe_bars(self._bar_type)

        def on_bar(self, bar):
            hour, minute, date = get_ist_time(bar.ts_event)
            cur_min = hour * 60 + minute
            close_f = float(bar.close)
            bar_time = datetime.fromtimestamp(bar.ts_event / 1_000_000_000, tz=timezone.utc)
            bar_time_ist = bar_time.astimezone(IST)

            self._bar_number += 1

            # New trading day - recalculate pivot points
            if self._current_date != date:
                self._current_date = date
                self._pivot_points = None
                self._last_exit_bar = None

                # Calculate pivot points from previous day's data
                prev_day_data = self._get_previous_day_hlc(date)
                if prev_day_data:
                    high, low, close = prev_day_data
                    self._pivot_points = calculate_pivot_points(high, low, close, self._pivot_type)

            # Skip if pivot points not available
            if self._pivot_points is None:
                return

            # Market timing
            mkt_open = 9 * 60 + 15  # 9:15 AM IST

            # Wait for market open
            if cur_min < mkt_open:
                return

            # EOD safety exit (3:15 PM IST)
            if cur_min >= 15 * 60 + 15:
                positions = self.cache.positions_open(instrument_id=self._instrument_id)
                if positions:
                    self._exit(bar, positions[0], "EOD", bar_time_ist)
                return

            # Manage existing position
            positions = self.cache.positions_open(instrument_id=self._instrument_id)
            if positions:
                self._manage(bar, positions[0], bar_time_ist)
                return

            # Check for new entry
            self._check_entry(close_f, bar_time_ist)

        def _get_previous_day_hlc(self, current_date) -> Optional[tuple]:
            """Get previous trading day's HLC from historical data."""
            if self._historical_df is None or self._historical_df.empty:
                return None

            df = self._historical_df.copy()
            df['date'] = df.index.date

            unique_dates = sorted(df['date'].unique())
            dates_before = [d for d in unique_dates if d < current_date]

            if not dates_before:
                return None

            prev_date = dates_before[-1]
            prev_day_data = df[df['date'] == prev_date]

            if prev_day_data.empty:
                return None

            return (
                prev_day_data['high'].max(),
                prev_day_data['low'].min(),
                prev_day_data['close'].iloc[-1]
            )

        def _check_entry(self, close_f: float, bar_time_ist: datetime):
            if self._pivot_points is None:
                return

            # Check cooldown (using shared mixin helper)
            if self._is_in_cooldown_bars(self._bar_number, self._last_exit_bar, self._cooldown_bars):
                return

            # Calculate breakout levels with buffer
            buffer_multiplier = self._breakout_buffer_pct / 100

            # Long entry: close above R1 + buffer
            long_trigger = self._pivot_points.r1 * (1 + buffer_multiplier)
            long_entry = close_f > long_trigger

            # Short entry: close below S1 - buffer
            short_trigger = self._pivot_points.s1 * (1 - buffer_multiplier)
            short_entry = close_f < short_trigger

            if short_entry and self._enable_shorts:
                self._submit_market_entry(is_long=False)
                self._position_side = "SHORT"
                self._entry_price = close_f
                self._sl_price = close_f * (1 + self._sl_pct / 100)
                self._tp_price = close_f * (1 - self._tp_pct / 100)
                self._current_entry_time = bar_time_ist
                self._entry_pivot_points = self._pivot_points
            elif long_entry:
                self._submit_market_entry(is_long=True)
                self._position_side = "LONG"
                self._entry_price = close_f
                self._sl_price = close_f * (1 - self._sl_pct / 100)
                self._tp_price = close_f * (1 + self._tp_pct / 100)
                self._current_entry_time = bar_time_ist
                self._entry_pivot_points = self._pivot_points

        def _manage(self, bar, position, bar_time_ist):
            cur_price = float(bar.close)

            if self._position_side == "SHORT":
                pnl_pct = ((self._entry_price - cur_price) / self._entry_price) * 100
            else:
                pnl_pct = ((cur_price - self._entry_price) / self._entry_price) * 100

            if pnl_pct >= self._tp_pct:
                self._exit(bar, position, "TP", bar_time_ist)
            elif pnl_pct <= -self._sl_pct:
                self._exit(bar, position, "SL", bar_time_ist)

        def _exit(self, bar, position, reason, bar_time_ist):
            cur_price = float(bar.close)
            pos_qty = int(float(position.quantity)) if position.quantity else 0

            # Use mixin helpers for the duplicated side-aware pnl/costs/hold calc (exact raw values preserved)
            pnl = self._calc_pnl_and_costs(self._entry_price, cur_price, pos_qty, self._position_side or "LONG")
            hold_minutes = self._calc_hold_minutes(self._current_entry_time, bar_time_ist)
            _sl_price = getattr(self, '_sl_price', None)
            _tp_price = getattr(self, '_tp_price', None)
            if (_sl_price is None or _tp_price is None) and self._entry_price:
                _ep = float(self._entry_price)
                if self._position_side == "SHORT":
                    _sl_price = _ep * (1 + self._sl_pct / 100) if _sl_price is None else _sl_price
                    _tp_price = _ep * (1 - self._tp_pct / 100) if _tp_price is None else _tp_price
                else:
                    _sl_price = _ep * (1 - self._sl_pct / 100) if _sl_price is None else _sl_price
                    _tp_price = _ep * (1 + self._tp_pct / 100) if _tp_price is None else _tp_price

            # Store the pivots frozen at entry (not the exit day's, which may
            # already have been recalculated for a carried position). getattr:
            # _exit is also exercised on bare instances built via __new__.
            entry_pivot_points = getattr(self, '_entry_pivot_points', None)
            pp_data = {}
            if entry_pivot_points:
                pp_data = {
                    'pp': round(entry_pivot_points.pp, 2),
                    'r1': round(entry_pivot_points.r1, 2),
                    's1': round(entry_pivot_points.s1, 2),
                    'r2': round(entry_pivot_points.r2, 2),
                    's2': round(entry_pivot_points.s2, 2),
                }

            self.trades.append({
                'entry_price': self._entry_price,
                'exit_price': cur_price,
                'entry_time': self._current_entry_time.strftime('%Y-%m-%dT%H:%M') if self._current_entry_time else None,
                'exit_time': bar_time_ist.strftime('%Y-%m-%dT%H:%M') if bar_time_ist else None,
                'quantity': abs(pos_qty),
                'gross_pnl': pnl['gross_pnl'],
                'gross_pnl_pct': pnl['gross_pnl_pct'],
                'trading_costs': pnl['trading_costs'],
                'net_pnl': pnl['net_pnl'],
                'net_pnl_pct': pnl['net_pnl_pct'],
                'exit_reason': reason,
                'hold_duration_minutes': hold_minutes,
                'date': self._current_entry_time.strftime('%Y-%m-%d') if self._current_entry_time else None,
                'side': self._position_side,
                'sl_price': round(_sl_price, 2) if isinstance(_sl_price, (int, float)) else None,
                'tp_price': round(_tp_price, 2) if isinstance(_tp_price, (int, float)) else None,
                **pp_data,
            })

            self.close_all_positions(self._instrument_id)
            self._position_side = None
            self._entry_price = None
            self._entry_pivot_points = None
            self._sl_price = None
            self._tp_price = None
            self._current_entry_time = None
            self._last_exit_bar = self._bar_number

        def on_stop(self):
            pass

        def on_reset(self):
            self._current_date = None
            self._pivot_points = None
            self._entry_pivot_points = None
            self._position_side = None
            self._entry_price = None
            self._sl_price = None
            self._tp_price = None
            self._last_exit_bar = None
            self._bar_number = 0
            self._current_entry_time = None
            self.trades = []
else:
    SRBreakoutNautilusStrategy = None

if _NAUTILUS_AVAILABLE:
    class SRBreakoutConfig(StrategyConfig, kw_only=True):
        """Configuration for Support & Resistance Breakout strategy."""
        instrument_id: InstrumentId
        bar_type: BarType
        pivot_type: str = 'classic'
        breakout_buffer_pct: float = 0.1
        sl_pct: float = 1.5
        tp_pct: float = 2.5
        trade_size: int = 100
        enable_shorts: bool = False
        cooldown_bars: int = 3
        historical_df: Optional[pd.DataFrame] = None
else:
    SRBreakoutConfig = None


class SRBreakoutStrategy(BaseStrategy):
    """Support & Resistance Breakout Strategy - API wrapper."""

    @classmethod
    def get_name(cls) -> str:
        return "S/R Breakout - Support & Resistance Breakout"

    @classmethod
    def get_description(cls) -> str:
        return (
            "Pivot Point Breakout: Calculate PP/R1-R3/S1-S3 from previous day's HLC, "
            "enter on resistance breakout (long) or support breakdown (short), "
            "manage with SL/TP, optional shorts, optional cooldown."
        )

    @classmethod
    def get_params(cls) -> List[StrategyParam]:
        return [
            StrategyParam(
                key='pivot_type',
                label='Pivot Type',
                type='select',
                default='classic',
                options=['classic', 'fibonacci', 'camarilla'],
            ),
            StrategyParam(
                key='breakout_buffer_pct',
                label='Breakout Buffer %',
                type='number',
                default=0.1,
                min=0.0,
                max=0.5,
                step=0.05,
            ),
            StrategyParam(
                key='timeframe',
                label='Timeframe',
                type='select',
                default='5',
                options=['1', '5', '15'],
            ),
            StrategyParam(
                key='stop_loss_pct',
                label='Stop Loss %',
                type='number',
                default=0.5,
                min=0.1,
                max=2.0,
                step=0.1,
            ),
            StrategyParam(
                key='take_profit_pct',
                label='Take Profit %',
                type='number',
                default=1.5,
                min=0.2,
                max=4.0,
                step=0.1,
            ),
            StrategyParam(
                key='trade_size',
                label='Trade Size',
                type='number',
                default=100,
                min=1,
                max=5000,
                step=1,
            ),
            StrategyParam(
                key='cooldown_bars',
                label='Cooldown Bars',
                type='number',
                default=3,
                min=0,
                max=20,
                step=1,
            ),
            StrategyParam(
                key='enable_shorts',
                label='Enable Shorts',
                type='boolean',
                default=False,
            ),
        ]

    def validate_params(self, params: Dict) -> List[str]:
        errors = []

        if str(params.get('pivot_type', 'classic')) not in {'classic', 'fibonacci', 'camarilla'}:
            errors.append("Pivot Type must be one of classic, fibonacci, camarilla")
        if float(params.get('stop_loss_pct', 0.5)) >= float(params.get('take_profit_pct', 1.5)):
            errors.append("Stop Loss must be less than Take Profit")
        if str(params.get('timeframe', '5')) not in {'1', '5', '15'}:
            errors.append("Timeframe must be one of 1, 5, 15")

        return errors

    def run(self, symbols: List[str], days: int, params: Dict, progress_callback=None) -> Dict:
        worker_args = [(symbol, params, days) for symbol in symbols]

        # Use shared helper (DRYs the run boilerplate vs orb/chaser)
        return self.run_backtests(
            symbols=symbols,
            days=days,
            params=params,
            run_single_func=run_single_stock_backtest,
            worker_args=worker_args,
            progress_callback=progress_callback,
            strategy_key='sr_breakout',
            use_parallel=None,
            include_config=True,
            include_run_time=True,
        )

    def get_visuals(self, trades: List[Dict], params: Dict) -> List[Dict]:
        """Return Pivot Point levels as chart visuals."""
        if not trades:
            return []

        visuals = []
        # Group trades by date to find Pivot levels
        dates_seen = set()
        for trade in trades:
            trade_date = trade.get('date')
            if trade_date and trade_date not in dates_seen:
                dates_seen.add(trade_date)
                pp = trade.get('pp')
                r1 = trade.get('r1')
                s1 = trade.get('s1')
                
                pivot_type = params.get('pivot_type', 'classic').capitalize()
                
                if pp is not None:
                    # Pivot Point line
                    visuals.append({
                        'id': f"pp_{trade_date}",
                        'type': 'line',
                        'label': f'PP ({pivot_type})',
                        'color': '#ff9f43',
                        'value': pp,
                        'date': trade_date,
                        'dash': [4, 4]
                    })
                if r1 is not None:
                    # Resistance 1 line
                    visuals.append({
                        'id': f"r1_{trade_date}",
                        'type': 'line',
                        'label': 'R1',
                        'color': '#ee5253',
                        'value': r1,
                        'date': trade_date,
                        'dash': [2, 2]
                    })
                if s1 is not None:
                    # Support 1 line
                    visuals.append({
                        'id': f"s1_{trade_date}",
                        'type': 'line',
                        'label': 'S1',
                        'color': '#10ac84',
                        'value': s1,
                        'date': trade_date,
                        'dash': [2, 2]
                    })
        
        return visuals
