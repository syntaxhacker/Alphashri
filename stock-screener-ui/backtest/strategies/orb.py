"""
Simplified ORB Strategy - Opening Range Breakout

Backtest behavior aligned to paper-trading flow:
- Wait for opening range to complete (OR minutes)
- Trade breakout side:
  - LONG above OR high
  - SHORT below OR low (if enabled)
- Manage with fixed SL/TP
- Exit at EOD
"""

import sys
import os
import math
from datetime import datetime, timedelta, timezone
from typing import Dict, List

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

# Import shared ORB utilities (single source of truth for OR calculations)
from trading.orb_utils import calculate_or_levels as utils_calculate_or_levels

from backtest.adapters import get_adapter, get_engine_name, register_adapter, validate_trades
from backtest.adapters.orb import OrbCandleAdapter, orb_entry_window
from backtest.candle_engine import CandleData

register_adapter("orb", OrbCandleAdapter())


def resolve_cooldown_bars(params: Dict, timeframe: int) -> int:
    """Resolve the effective ORB cooldown in bars from a raw params dict.

    An explicit ``cooldown_bars`` is used verbatim (backwards compatible).
    Otherwise ``cooldown_minutes`` is converted via ``timeframe``; when
    neither key is present the legacy default of 3 bars applies. Zero means
    no cooldown. Kept pure so callers can convert before building ORBConfig,
    which only accepts ``cooldown_bars``.
    """
    if 'cooldown_bars' in params:
        cooldown_bars = int(params['cooldown_bars'])
        if cooldown_bars < 0:
            raise ValueError(f"cooldown_bars must be >= 0, got {cooldown_bars}")
        return cooldown_bars

    if 'cooldown_minutes' in params:
        cooldown_minutes = float(params['cooldown_minutes'])
        if cooldown_minutes < 0:
            raise ValueError(f"cooldown_minutes must be >= 0, got {cooldown_minutes}")
        if cooldown_minutes == 0:
            return 0
        if timeframe <= 0:
            raise ValueError(f"timeframe must be > 0 to convert cooldown_minutes, got {timeframe}")
        return max(1, math.ceil(cooldown_minutes / timeframe))

    return 3


def resolve_take_profit_pct(params: Dict) -> float:
    """Resolve ORB take-profit % from a raw params dict.

    Canonical ``take_profit_pct`` (the key declared in ``get_params``,
    default 1.2) wins; legacy ``tp_pct`` is the fallback for older saved
    configs. Pure helper mirroring ``resolve_cooldown_bars`` so the run
    and validation paths share one resolution.
    """
    if params.get('take_profit_pct') is not None:
        return float(params['take_profit_pct'])
    if params.get('tp_pct') is not None:
        return float(params['tp_pct'])
    return 1.2


def _session_dates_from_ist(ist_date) -> List:
    """IST session date per bar as ``datetime.date`` objects.

    ``ist_date`` is already ``datetime64[D]``, so one vectorised
    ``astype(object)`` is equivalent to converting each element (which cost
    ~0.5 s on a 94k-bar frame).
    """
    return ist_date.astype(object).tolist()


def _frame_session_dates(df) -> List:
    """IST session date per bar, exactly as the candle adapter sees it."""
    return _session_dates_from_ist(CandleData.from_frame(df).ist_date)


def _build_candle_payload(df, session_dates, entry_window):
    """Chart candles for the entry window plus a short warm-up lead-in.

    The same window gates entries, so a trade marker can never fall outside
    the candle payload's date range. ``entry_window=None`` keeps the full
    frame (days=None).
    """
    start = 0
    if entry_window is not None and len(df):
        for i, day in enumerate(session_dates):
            if day >= entry_window[0]:
                start = max(0, i - 5)
                break
        else:
            start = max(0, len(df) - 1)
    view = df.iloc[start:]
    return {
        'index': [idx.strftime('%Y-%m-%dT%H:%M:%S') if hasattr(idx, 'strftime') else str(idx)[:19] for idx in view.index],
        'open': view['open'].tolist(),
        'high': view['high'].tolist(),
        'low': view['low'].tolist(),
        'close': view['close'].tolist(),
        'volume': view['volume'].tolist() if 'volume' in view.columns else [0] * len(view),
    }


def _legacy_trades_on_frame(df_copy, symbol, or_minutes, sl_pct, tp_pct, trade_size, enable_shorts, cooldown_bars, breakout_buffer_pct, entry_window=None):
    """Legacy nautilus/sim trades production, extracted verbatim from run_single_stock_backtest."""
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

    timeframe = int(df_copy.attrs.get("orb_timeframe", 5)) if hasattr(df_copy, "attrs") else 5

    bar_type = BarType.from_str(f"{instrument_id}-{timeframe}-MINUTE-LAST-EXTERNAL")
    wrangler = BarDataWrangler(bar_type=bar_type, instrument=instrument)
    bars = wrangler.process(df_copy)
    if not bars:
        raise ValueError("No bars")

    config = ORBConfig(
        instrument_id=instrument_id,
        bar_type=bar_type,
        or_minutes=or_minutes,
        sl_pct=sl_pct,
        tp_pct=tp_pct,
        trade_size=trade_size,
        enable_shorts=enable_shorts,
        cooldown_bars=cooldown_bars,
        breakout_buffer_pct=breakout_buffer_pct,
        entry_window_start=entry_window[0].isoformat() if entry_window else None,
        entry_window_end=entry_window[1].isoformat() if entry_window else None,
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
    strategy = ORBNautilusStrategy(config=config)
    engine.add_strategy(strategy=strategy)
    engine.run()

    trades = strategy.trades
    engine.dispose()
    return trades


def run_single_stock_backtest(args):
    """Run backtest for a single stock in isolation."""
    symbol, params, days, access_token = args if len(args) == 4 else (*args, None)
    days_int = int(days) if days is not None else None

    try:
        from backtest.utils import get_upstox_client_from_db, get_upstox_client_with_token

        or_minutes = int(params.get('or_minutes', 45))
        sl_pct = float(params.get('sl_pct', 1.0))
        tp_pct = resolve_take_profit_pct(params)
        trade_size = int(params.get('trade_size', 100))
        timeframe = int(params.get('timeframe', '5'))
        include_costs = bool(params.get('include_costs', True))
        enable_shorts = bool(params.get('enable_shorts', False))
        cooldown_bars = resolve_cooldown_bars(params, timeframe)
        breakout_buffer_pct = float(params.get('breakout_buffer_pct', 0.3))

        today = datetime.now(IST)
        to_date = today.strftime('%Y-%m-%d')
        # Warm-up fetch: the days window plus 30 extra calendar days. The
        # simulation still runs the whole frame; only entries are gated.
        fetch_days = (days_int + 30) if days_int is not None else 120
        from_date = (today - timedelta(days=fetch_days)).strftime('%Y-%m-%d')

        if access_token:
            upstox_api, error = get_upstox_client_with_token(access_token, quiet=True)
        else:
            upstox_api, error = get_upstox_client_from_db(quiet=True)
        
        if error or not upstox_api:
            return {'symbol': symbol, 'success': False, 'error': error or 'Failed to get Upstox client'}

        df = upstox_api.fetch_historical_data_v3(
            symbol=symbol, unit="minutes", interval=timeframe, to_date=to_date, from_date=from_date
        )

        if df is None or df.empty:
            return {'symbol': symbol, 'success': False, 'error': 'No data'}

        try:
            df_intraday = upstox_api.fetch_intraday_data_v3(symbol=symbol, interval=str(timeframe))
            if df_intraday is not None and not df_intraday.empty:
                df = pd.concat([df, df_intraday]).drop_duplicates(keep='last').sort_index()
        except Exception:
            pass

        # Column-select once for both engines. The candle engine normalises the
        # index itself (CandleData.from_frame: naive -> UTC, tz-aware -> UTC),
        # so only the legacy nautilus path needs the explicit conversion below.
        df_copy = df[['open', 'high', 'low', 'close', 'volume']].copy()

        df_copy.attrs["orb_timeframe"] = timeframe

        # One IST session-date row per bar; the entry window is computed once
        # and shared by the candle adapter, the legacy strategy and the chart
        # payload so trades and candles can never disagree.
        # The candle path converts the frame once and reuses it for both the
        # session dates and the adapter (it used to convert twice per symbol).
        engine_is_candle = get_engine_name() == "candle"
        candles_data = CandleData.from_frame(df_copy) if engine_is_candle else None
        session_dates = (
            _session_dates_from_ist(candles_data.ist_date)
            if candles_data is not None
            else _frame_session_dates(df_copy)
        )
        entry_window = orb_entry_window(
            days_int,
            min(session_dates),
            max(session_dates),
        )

        if engine_is_candle:
            trades = get_adapter("orb").run_on_candles(
                candles_data,
                {
                    "or_minutes": or_minutes,
                    "sl_pct": sl_pct,
                    "tp_pct": tp_pct,
                    "trade_size": trade_size,
                    "enable_shorts": enable_shorts,
                    "cooldown_bars": cooldown_bars,
                    "breakout_buffer_pct": breakout_buffer_pct,
                },
                symbol,
                days=days_int,
            )
            if trades is None:
                return {'symbol': symbol, 'success': False, 'error': 'No bars'}
            trades = validate_trades(trades, context="orb")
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
                df_copy, symbol, or_minutes, sl_pct, tp_pct, trade_size, enable_shorts, cooldown_bars, breakout_buffer_pct,
                entry_window=entry_window,
            )

        # Output candles with IST times (from original df, not UTC-localized df_copy)
        candle_data = _build_candle_payload(df, session_dates, entry_window)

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
    class ORBNautilusStrategy(Strategy, NautilusBacktestMixin):
        """Simplified ORB implementation aligned with paper flow.
        Uses shared OR calculation utility from trading.orb_utils."""

        def __init__(self, config: 'ORBConfig'):
            super().__init__(config)
            self._instrument_id = config.instrument_id
            self._bar_type = config.bar_type
            self._or_minutes = config.or_minutes
            self._sl_pct = config.sl_pct
            self._tp_pct = config.tp_pct
            self._trade_size = config.trade_size
            self._enable_shorts = config.enable_shorts
            self._cooldown_bars = config.cooldown_bars
            self._breakout_buffer_pct = config.breakout_buffer_pct
            self._entry_window_start = config.entry_window_start
            self._entry_window_end = config.entry_window_end

            self._current_date = None
            self._or_levels = None  # Dict from calculate_or_levels()
            self._or_candles = []  # Collect OR candles for shared utility
            self._or_defined = False
            self._entry_price = None
            self._position_side = None
            self._last_exit_bar = None
            self._bar_number = 0
            # Opening range frozen at entry: the trade record must report the
            # entry session's OR, even when a carried position exits after the
            # next session has recalculated self._or_levels.
            self._entry_or_high = None
            self._entry_or_low = None

            self.trades = []
            self._current_entry_time = None

            # Track peak and low during position
            self._position_peak = None
            self._position_low = None

        def on_start(self):
            self.subscribe_bars(self._bar_type)

        def on_bar(self, bar):
            hour, minute, date = get_ist_time(bar.ts_event)
            cur_min = hour * 60 + minute
            close_f = float(bar.close)
            high_f = float(bar.high)
            low_f = float(bar.low)
            bar_time = datetime.fromtimestamp(bar.ts_event / 1_000_000_000, tz=timezone.utc)
            bar_time_ist = bar_time.astimezone(IST)

            self._bar_number += 1

            if self._current_date != date:
                self._current_date = date
                self._or_levels = None
                self._or_candles = []
                self._or_defined = False
                self._last_exit_bar = None

            mkt_open = 9 * 60 + 15
            or_end = mkt_open + self._or_minutes

            # Collect OR candles during OR period
            if cur_min < or_end:
                self._or_candles.append({
                    'time': bar_time_ist.isoformat(),
                    'open': float(bar.open),
                    'high': high_f,
                    'low': low_f,
                    'close': close_f,
                })
                return

            # OR period just ended - calculate OR levels using shared utility
            if not self._or_defined and len(self._or_candles) > 0:
                self._or_levels = utils_calculate_or_levels(
                    candles=self._or_candles,
                    or_minutes=self._or_minutes,
                )
                self._or_defined = True

            if not self._or_defined or self._or_levels is None:
                return

            # EOD safety exit
            if cur_min >= 14 * 60 + 45:
                positions = self.cache.positions_open(instrument_id=self._instrument_id)
                if positions:
                    self._exit(bar, positions[0], "EOD", bar_time_ist)
                return

            positions = self.cache.positions_open(instrument_id=self._instrument_id)
            if positions:
                self._manage(bar, positions[0], bar_time_ist)
                return

            self._check_entry(close_f, bar_time_ist)

        def _check_entry(self, close_f: float, bar_time_ist: datetime):
            if self._or_levels is None:
                return

            # Only entries inside the requested days window; the full frame
            # still warms up the opening range and position state.
            if self._entry_window_start and self._entry_window_end:
                session = bar_time_ist.date().isoformat()
                if not (self._entry_window_start <= session <= self._entry_window_end):
                    return

            if self._is_in_cooldown_bars(self._bar_number, self._last_exit_bar, self._cooldown_bars):
                return

            buffer = self._breakout_buffer_pct / 100
            or_high = self._or_levels['or_high']
            or_low = self._or_levels['or_low']
            long_entry = close_f > or_high * (1 + buffer)
            short_entry = close_f < or_low * (1 - buffer)

            if short_entry and self._enable_shorts:
                self._submit_market_entry(is_long=False)
                self._position_side = "SHORT"
                self._entry_price = close_f
                self._sl_price = close_f * (1 + self._sl_pct / 100)
                self._tp_price = close_f * (1 - self._tp_pct / 100)
                self._current_entry_time = bar_time_ist
                self._entry_or_high = or_high
                self._entry_or_low = or_low
                self._position_peak = close_f
                self._position_low = close_f
            elif long_entry:
                self._submit_market_entry(is_long=True)
                self._position_side = "LONG"
                self._entry_price = close_f
                self._sl_price = close_f * (1 - self._sl_pct / 100)
                self._tp_price = close_f * (1 + self._tp_pct / 100)
                self._current_entry_time = bar_time_ist
                self._entry_or_high = or_high
                self._entry_or_low = or_low
                self._position_peak = close_f
                self._position_low = close_f

        def _manage(self, bar, position, bar_time_ist):
            cur_price = float(bar.close)
            high_f = float(bar.high)
            low_f = float(bar.low)

            # Update peak and low prices (via mixin helper)
            self._update_position_peak_low(high_f, low_f)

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

            # Use mixin helpers for duplicated side pnl/costs/hold (preserves raw values and behavior)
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

            # Store the opening range frozen at entry (not the exit session's,
            # which may already have been recalculated for a carried position).
            # getattr: _exit is also exercised on bare instances built via __new__.
            entry_or_high = getattr(self, '_entry_or_high', None)
            entry_or_low = getattr(self, '_entry_or_low', None)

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
                'or_high': entry_or_high,
                'or_low': entry_or_low,
                'side': self._position_side,
                'peak_price': round(self._position_peak, 2) if self._position_peak else cur_price,
                'low_price': round(self._position_low, 2) if self._position_low else cur_price,
                'sl_price': round(_sl_price, 2) if isinstance(_sl_price, (int, float)) else None,
                'tp_price': round(_tp_price, 2) if isinstance(_tp_price, (int, float)) else None,
            })

            self.close_all_positions(self._instrument_id)
            self._position_side = None
            self._entry_price = None
            self._entry_or_high = None
            self._entry_or_low = None
            self._sl_price = None
            self._tp_price = None
            self._current_entry_time = None
            self._last_exit_bar = self._bar_number
            self._position_peak = None
            self._position_low = None

        def on_stop(self):
            pass

        def on_reset(self):
            self._current_date = None
            self._or_levels = None
            self._or_candles = []
            self._or_defined = False
            self._position_side = None
            self._entry_price = None
            self._entry_or_high = None
            self._entry_or_low = None
else:
    ORBNautilusStrategy = None

if _NAUTILUS_AVAILABLE:
    class ORBConfig(StrategyConfig, kw_only=True):
        """Configuration for simplified ORB strategy."""
        instrument_id: InstrumentId
        bar_type: BarType
        or_minutes: int = 45
        sl_pct: float = 1.0
        tp_pct: float = 1.2
        trade_size: int = 100
        enable_shorts: bool = False
        cooldown_bars: int = 3
        breakout_buffer_pct: float = 0.3
        entry_window_start: str | None = None
        entry_window_end: str | None = None
else:
    ORBConfig = None


class ORBStrategy(BaseStrategy):
    """Opening Range Breakout Strategy - API wrapper."""

    @classmethod
    def get_name(cls) -> str:
        return "ORB - Opening Range Breakout"

    @classmethod
    def get_description(cls) -> str:
        return (
            "Simple ORB: wait for opening range, trade breakout side, "
            "manage with SL/TP, optional shorts, optional cooldown."
        )

    @classmethod
    def get_params(cls) -> List[StrategyParam]:
        return [
            StrategyParam(
                key='or_minutes',
                label='OR Period (min)',
                type='number',
                default=45,
                min=15,
                max=120,
                step=5,
            ),
            StrategyParam(
                key='timeframe',
                label='Timeframe',
                type='select',
                default='5',
                options=['1', '5', '15'],
            ),
            StrategyParam(
                key='sl_pct',
                label='Stop Loss %',
                type='number',
                default=1.0,
                min=0.1,
                max=5.0,
                step=0.1,
            ),
            StrategyParam(
                key='take_profit_pct',
                label='Take Profit %',
                type='number',
                default=1.2,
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
            StrategyParam(
                key='breakout_buffer_pct',
                label='Breakout Buffer %',
                type='number',
                default=0.3,
                min=0.0,
                max=1.0,
                step=0.05,
            ),
        ]

    def validate_params(self, params: Dict) -> List[str]:
        errors = []

        try:
            _or_minutes = int(params.get('or_minutes', 45))
        except (TypeError, ValueError):
            _or_minutes = -1  # fails the minimum check below instead of raising
        if _or_minutes < 15:
            errors.append("OR Period must be at least 15 minutes")
        elif _or_minutes > 120:
            errors.append("OR Period must be at most 120 minutes")

        try:
            _sl_pct = float(params.get('sl_pct', 1.0))
        except (TypeError, ValueError):
            _sl_pct = -1.0  # fails the range check below instead of raising
        if not 0.1 <= _sl_pct <= 5.0:
            errors.append("Stop Loss % must be between 0.1 and 5.0")

        try:
            _tp_pct = resolve_take_profit_pct(params)
        except (TypeError, ValueError):
            _tp_pct = -1.0  # fails the range check below instead of raising
        if not 0.2 <= _tp_pct <= 4.0:
            errors.append("Take Profit % must be between 0.2 and 4.0")
        if _sl_pct >= _tp_pct:
            errors.append("Stop Loss must be less than Take Profit")

        try:
            _trade_size = int(params.get('trade_size', 100))
        except (TypeError, ValueError):
            _trade_size = -1  # fails the range check below instead of raising
        if not 1 <= _trade_size <= 5000:
            errors.append("Trade Size must be between 1 and 5000")

        try:
            _cooldown_bars = int(params.get('cooldown_bars', 3))
        except (TypeError, ValueError):
            _cooldown_bars = -1  # fails the range check below instead of raising
        if not 0 <= _cooldown_bars <= 20:
            errors.append("Cooldown Bars must be between 0 and 20")

        try:
            _breakout_buffer_pct = float(params.get('breakout_buffer_pct', 0.3))
        except (TypeError, ValueError):
            _breakout_buffer_pct = -1.0  # fails the range check below instead of raising
        if not 0.0 <= _breakout_buffer_pct <= 1.0:
            errors.append("Breakout Buffer % must be between 0.0 and 1.0")

        if str(params.get('timeframe', '5')) not in {'1', '5', '15'}:
            errors.append("Timeframe must be one of 1, 5, 15")

        return errors

    def run(self, symbols: List[str], days: int, params: Dict, progress_callback=None) -> Dict:
        from api.upstox_token import get_upstox_token

        access_token = get_upstox_token()

        worker_args = [(symbol, params, days, access_token) for symbol in symbols]

        # Use shared helper (DRYs ~60 line boiler vs sr/chaser; note orb always added candles on success path which helper replicates)
        return self.run_backtests(
            symbols=symbols,
            days=days,
            params=params,
            run_single_func=run_single_stock_backtest,
            worker_args=worker_args,
            progress_callback=progress_callback,
            strategy_key='orb',
            use_parallel=None,
            include_config=True,
            include_run_time=True,
        )

    def get_visuals(self, trades: List[Dict], params: Dict) -> List[Dict]:
        """Return ORB zones as chart visuals."""
        if not trades:
            return []

        visuals = []
        # Group trades by date to find OR zones
        dates_seen = set()
        for trade in trades:
            trade_date = trade.get('date')
            if trade_date and trade_date not in dates_seen:
                dates_seen.add(trade_date)
                or_high = trade.get('or_high')
                or_low = trade.get('or_low')
                
                if or_high is not None and or_low is not None:
                    or_minutes = params.get('or_minutes', 45)
                    # Create ORB zone box
                    visuals.append({
                        'id': f"orb_{trade_date}",
                        'type': 'box',
                        'label': f'ORB ({or_minutes}m)',
                        'color': 'rgba(0, 255, 157, 0.05)',
                        'levels': {'top': or_high, 'bottom': or_low},
                        'date': trade_date,
                        'time_range': {'start': '09:15', 'end': f"{9 + (15 + or_minutes) // 60:02d}:{(15 + or_minutes) % 60:02d}"}
                    })
                    # Add boundary lines
                    visuals.append({
                        'id': f"orb_high_{trade_date}",
                        'type': 'line',
                        'label': 'OR High',
                        'color': '#00ff9d',
                        'value': or_high,
                        'date': trade_date,
                        'dash': [2, 2]
                    })
                    visuals.append({
                        'id': f"orb_low_{trade_date}",
                        'type': 'line',
                        'label': 'OR Low',
                        'color': '#ff4757',
                        'value': or_low,
                        'date': trade_date,
                        'dash': [2, 2]
                    })
        
        return visuals

