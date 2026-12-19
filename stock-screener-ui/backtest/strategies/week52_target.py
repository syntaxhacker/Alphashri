"""
52 Week Target Strategy - Long Only Swing Trading

Strategy logic:
- Uses DAILY data (swing strategy)
- Calculate rolling 52-week high from past data
- Entry price = 52W high × (100 - entry_threshold_pct)%
- Enter LONG when today's candle CLOSES >= entry price
- Exit when price CLOSES above 52W high → activate trailing stop
- Trail until stopped out
- Additional exits: SL, Max Holding Days
- Cooldown period after exit
"""

import logging
import math
from datetime import datetime
from typing import Dict, List, Optional

from .base import BaseStrategy, StrategyParam, Week52NautilusMixin
from .base_52w import (
    IST,
    BarType,
    InstrumentId,
    Strategy,
    StrategyConfig,
    _NAUTILUS_AVAILABLE,
    add_project_root_to_path,
    empty_backtest_result,
    get_broker_access_token,
    summarize_trades,
)

add_project_root_to_path(__file__)

from trading.week52.defaults import TargetDefaults
from trading.week52_utils import calculate_52w_high, get_date_from_ns

from backtest.adapters import get_adapter, get_engine_name, register_adapter, validate_trades
from backtest.adapters.week52_target import Week52TargetCandleAdapter
from backtest.candle_engine import CandleData

register_adapter("52w_target", Week52TargetCandleAdapter())

logger = logging.getLogger(__name__)

# Rate-limit noisy per-symbol backtest tracebacks (perf/log-noise finding #6).
# Log the first failure with full traceback, then suppress per-item tracebacks.
_backtest_error_log_count = 0
_BACKTEST_ERROR_LOG_LIMIT = 1


def _reset_backtest_error_log() -> None:
    """Reset per-batch/run traceback logging so the next batch logs once."""
    global _backtest_error_log_count
    _backtest_error_log_count = 0


if _NAUTILUS_AVAILABLE:
    class Week52TargetConfig(StrategyConfig, kw_only=True):
        """Configuration for 52 Week Target Strategy."""
        
        instrument_id: InstrumentId
        bar_type: BarType
        entry_threshold_pct: float = TargetDefaults.entry_threshold_pct  # Entry when price is within this % below 52W high
        trailing_stop_pct: float = TargetDefaults.trailing_stop_pct  # Trailing stop after price closes above 52W high
        stop_loss_pct: float = TargetDefaults.sl_pct  # Stop loss %
        max_holding_days: int = TargetDefaults.max_holding_days  # Max days to hold
        cooldown_days: int = TargetDefaults.cooldown_days  # Days to wait before re-entry after exit
        trade_size: int = 100  # Number of shares per trade
else:
    Week52TargetConfig = None


if _NAUTILUS_AVAILABLE:
    class Week52TargetNautilusStrategy(Strategy, Week52NautilusMixin):
        """
        52 Week Target Strategy - Nautilus Implementation
        
        Entry: When today's candle closes >= entry price (52W high × (100 - entry_threshold_pct)%)
        Exit: When price closes above 52W high → activate trailing stop → trail out
        Additional: SL, Max Holding, Cooldown
        """
        
        params: Week52TargetConfig

        def __init__(self, config: Week52TargetConfig):
            super().__init__(config)
            
            # Strategy parameters
            self._entry_threshold_pct = config.entry_threshold_pct
            self._trailing_stop_pct = config.trailing_stop_pct
            self._stop_loss_pct = config.stop_loss_pct
            self._max_holding_days = config.max_holding_days
            self._cooldown_days = config.cooldown_days
            self._trade_size = config.trade_size
            
            # Instrument
            self._instrument_id = config.instrument_id
            self._bar_type = config.bar_type
            
            # Bars conversions
            self._cooldown_bars = self._cooldown_days
            self._max_holding_bars = self._max_holding_days
            
            # State - set bars_since_exit to cooldown_bars so we're not in cooldown at start
            self._in_position = False
            self._entry_price: Optional[float] = None
            self._entry_52w_high: Optional[float] = None  # 52W high at time of entry
            self._entry_time: Optional[datetime] = None  # Entry timestamp
            self._bars_in_trade = 0
            self._bars_since_exit = self._cooldown_bars  # Start at cooldown so we can enter immediately
            self._highest_price_since_entry: Optional[float] = None
            
            # Track 52W high - initialize containers + tracker (mixin will keep in sync)
            self._52w_high: Optional[float] = None
            self._price_history: List[float] = []
            self._init_52w_tracker(min_periods=20)  # target historically had no explicit min, calc returned None early
            
            # Trade tracking
            self.trades: List[Dict] = []
        
        # Store bar_type for subscription (note: also set on self.config.bar_type)

        def on_start(self):
            """Initialize strategy on start."""
            self._price_history = []
            self._52w_high = None
            # Use mixin init (safe if called again)
            self._init_52w_tracker(min_periods=20)
            # Subscribe to daily bars from config
            self.subscribe_bars(self.config.bar_type)
            print(f"[52W Target] Strategy started, subscribed to {self.config.bar_type}")

        def on_bar(self, bar):
            """Process each bar."""
            bar_time = get_date_from_ns(bar.ts_event)
            close_price = bar.close
            high_price = bar.high
            
            # Use shared tracker (syncs _price_history and _52w_high for compat)
            self._update_52w_high(high_price)
            
            # Debug logging
            if len(self._price_history) % 50 == 0:
                print(f"[52W Target] Bar {len(self._price_history)}: close={close_price}, 52w_high={self._52w_high}")
            
            # Skip if no 52W high calculated yet
            if self._52w_high is None:
                return
            
            # Calculate entry price (52W high × (100 - entry_threshold_pct)%)
            entry_price_threshold = self._52w_high * (1 - self._entry_threshold_pct / 100)
            
            print(f"[52W Target] DEBUG: close={close_price}, threshold={entry_price_threshold}, 52w_high={self._52w_high}, in_pos={self._in_position}, cooldown={self._bars_since_exit}")
            
            # Check cooldown (pre-inc, per original target logic)
            in_cooldown = self._is_in_cooldown()
            if not self._in_position:
                self._increment_cooldown_if_not_in_position()
            
            # ENTRY: use skeleton + hook (the >= check + ENTER print live in _should_enter to keep print timing)
            self._try_enter_position(close_price, self._52w_high, bar_time, in_cooldown=in_cooldown)
            
            # EXIT: use skeleton (this replaces the duplicated inc/update/chained if-not-reason block internally and vs chaser)
            self._check_and_exit_if_needed(close_price, high_price, self._52w_high, bar_time)

        def _should_enter(self, close_price: float, high_52w: Optional[float], bar_time: datetime) -> bool:
            """Target entry condition: close >= 52W * (1 - thresh%). Includes the ENTER debug print for exact behavior."""
            if high_52w is None:
                return False
            entry_price_threshold = high_52w * (1 - self._entry_threshold_pct / 100)
            if close_price >= entry_price_threshold:
                print(f"[52W Target] ENTER: close={close_price}, threshold={entry_price_threshold}, 52w_high={high_52w}")
                return True
            return False

        def _determine_exit_reason(self, close_price: float, high_price: float, high_52w: Optional[float], bar_time: datetime) -> Optional[str]:
            """Exact target exit logic (chained if-not for priority, trailing only after cross, no NEW_52W etc)."""
            if not self._in_position:
                return None
            # peak update already performed by skeleton caller
            exit_reason = None

            # 1. Check if price closed above 52W high (target reached)
            if self._entry_52w_high and close_price > self._entry_52w_high:
                # Price closed above 52W high - activate trailing
                if self._highest_price_since_entry:
                    trailing_stop_price = self._highest_price_since_entry * (1 - self._trailing_stop_pct / 100)
                    if close_price <= trailing_stop_price:
                        exit_reason = 'TRAILING_STOP'

            # 2. Stop Loss - if price closes below entry × (100 - stop_loss_pct)%
            if not exit_reason and self._entry_price:
                sl_price = self._entry_price * (1 - self._stop_loss_pct / 100)
                if close_price <= sl_price:
                    exit_reason = 'SL'

            # 3. Max Holding Period
            if not exit_reason and self._bars_in_trade >= self._max_holding_bars:
                exit_reason = 'MAX_HOLDING'

            return exit_reason

        def _enter_long(self, price: float, high_52w: float, bar_time: datetime):
            """Enter a long position. Delegates to shared mixin (preserves target state names)."""
            # Convert to float if Decimal (kept for exact prior compat)
            price = float(price)
            # Delegate - mixin will set _entry_time because we have the attr, and _bars_since_exit=0
            self._common_enter_long(price, high_52w if high_52w is not None else self._52w_high, bar_time)
            # No extra after; target didn't set trailing flag

        def _exit_long(self, price: float, reason: str, bar_time: datetime):
            """Exit the long position. Delegates to shared (uses reset_cooldown_to=1 to preserve target's prior cooldown timing)."""
            if not self._in_position:
                return
            # Delegate handles P&L, append (with both 52w_high keys), close, most resets.
            # We pass reset=1 to match target's original "self._bars_since_exit = 1"
            self._common_exit_long(price, reason, bar_time, reset_cooldown_to=1)
            # Note: mixin already did the close_all_positions; original did it after append but order of side-effects preserved for practical purposes.

        def on_stop(self):
            """Clean up on stop."""
            pass

        def on_reset(self):
            """Reset strategy state."""
            self._reset_common_state()
            # target specific containers already handled in _reset_52w_common via hasattr
else:
    Week52TargetNautilusStrategy = None


def _coerce_param_number(value):
    """Return (number, None) for a numeric value, else (None, reason).

    Booleans are rejected explicitly: bool is an int subclass, so True would
    otherwise pass a range check as 1.
    """
    if isinstance(value, bool):
        return None, "must be a number, not a boolean"
    if isinstance(value, str):
        try:
            number = float(value.strip())
        except ValueError:
            return None, f"must be a number, got {value!r}"
    else:
        try:
            number = float(value)
        except (TypeError, ValueError):
            return None, f"must be a number, got {value!r}"
    if not math.isfinite(number):
        return None, "must be a finite number"
    return number, None


def _bounds_text(low, high) -> str:
    if low is not None and high is not None:
        return f"between {low:g} and {high:g}"
    if low is not None:
        return f"at least {low:g}"
    return f"at most {high:g}"


def _validate_declared_params(specs, values):
    """Coerce and range-check numeric params against their get_params() bounds.

    Returns (coerced, errors). ``coerced`` keeps a numeric value even when it
    is out of range so cross-field checks still see it; ``errors`` carries one
    user-facing message per violation.
    """
    coerced = {}
    errors = []
    for spec in specs:
        if spec.type != 'number':
            continue
        raw = values.get(spec.key, spec.default)
        number, reason = _coerce_param_number(raw)
        if reason is not None:
            errors.append(f"{spec.label} ({spec.key}) {reason}")
            continue
        coerced[spec.key] = number
        if (spec.min is not None and number < spec.min) or (
            spec.max is not None and number > spec.max
        ):
            errors.append(
                f"{spec.label} ({spec.key}) must be {_bounds_text(spec.min, spec.max)}"
            )
    return coerced, errors


# API Wrapper Class
class Week52TargetStrategy(BaseStrategy):
    """52-Week Target Strategy - API wrapper."""

    @classmethod
    def get_name(cls) -> str:
        return "52W Target - Hold Until 52W High"

    @classmethod
    def get_description(cls) -> str:
        return (
            "Swing trading strategy: Enter LONG when price is within X% below 52-week high, "
            "hold until price closes above 52W high, then trail with trailing stop. "
            "Uses daily data."
        )

    @classmethod
    def get_params(cls) -> List[StrategyParam]:
        return [
            StrategyParam(
                key='entry_threshold_pct',
                label='Entry Threshold %',
                type='number',
                default=TargetDefaults.entry_threshold_pct,
                min=1.0,
                max=10.0,
                step=0.5,
            ),
            StrategyParam(
                key='stop_loss_pct',
                label='Stop Loss %',
                type='number',
                default=TargetDefaults.sl_pct,
                min=1.0,
                max=5.0,
                step=0.5,
            ),
            StrategyParam(
                key='trailing_stop_pct',
                label='Trailing Stop %',
                type='number',
                default=TargetDefaults.trailing_stop_pct,
                min=0.1,
                max=2.0,
                step=0.1,
            ),
            StrategyParam(
                key='max_holding_days',
                label='Max Holding Days',
                type='number',
                default=TargetDefaults.max_holding_days,
                min=5,
                max=30,
                step=5,
            ),
            StrategyParam(
                key='cooldown_days',
                label='Cooldown Days',
                type='number',
                default=TargetDefaults.cooldown_days,
                min=1,
                max=15,
                step=1,
            ),
            StrategyParam(
                key='trade_size',
                label='Trade Size (Shares)',
                type='number',
                default=100,
                min=10,
                max=1000,
                step=10,
            ),
        ]

    def validate_params(self, params: Dict) -> List[str]:
        """Type- and range-check params against the get_params() declarations."""
        params = params if isinstance(params, dict) else {}

        # Canonical fallbacks stay literal here: the defaults-parity guard
        # reads them from this function's source.
        canonical = {
            'entry_threshold_pct': params.get('entry_threshold_pct', TargetDefaults.entry_threshold_pct),
            'stop_loss_pct': params.get('stop_loss_pct', TargetDefaults.sl_pct),
            'trailing_stop_pct': params.get('trailing_stop_pct', TargetDefaults.trailing_stop_pct),
        }

        _coerced, errors = _validate_declared_params(self.get_params(), {**canonical, **params})
        return errors

    def run(self, symbols: List[str], days: int, params: Dict, progress_callback=None) -> Dict:
        """Run backtest for the strategy."""
        _reset_backtest_error_log()
        access_token = get_broker_access_token()

        worker_args = [(symbol, params, days, access_token) for symbol in symbols]

        logger.info(f"[52W Target] Running for {symbols}, params={params}, days={days}")

        # Use shared helper with parallel forced off (cleans the ~15 line if/else internal dup in this run()).
        base_out = self.run_backtests(
            symbols=symbols,
            days=days,
            params=params,
            run_single_func=run_single_stock_week52_target,
            worker_args=worker_args,
            progress_callback=progress_callback,
            strategy_key='52w_target',
            use_parallel=False,
            include_config=False,
            include_run_time=False,
        )

        # Preserve target's unique shape (no top config/run_time, extra summary, recomputed totals match prior)
        total_trades = base_out['totals']['trades']
        total_pnl = base_out['totals']['net_pnl']
        base_out['summary'] = {
            'total_trades': total_trades,
            'total_pnl': total_pnl,
        }
        return base_out

    def get_visuals(self, trades: List[Dict], params: Dict) -> List[Dict]:
        """Return chart visuals."""
        return []


def _legacy_trades_on_frame(df_copy, symbol, resolved_params):
    """Legacy nautilus/sim trades block, extracted mechanically from run_single_stock_week52_target.

    Returns the strategy's trade list, or None when no bars could be built
    (the caller preserves the legacy 'No bars' error shape).
    """
    from backtest.utils import (
        build_nautilus_equity_instrument, create_daily_bar_type, wrangle_bars,
        make_backtest_engine, setup_venue_and_instrument, add_bars_and_strategy,
    )

    venue, instrument_id, instrument = build_nautilus_equity_instrument(symbol)

    # bars via shared
    bar_type = create_daily_bar_type(instrument_id)
    bars = wrangle_bars(bar_type, instrument, df_copy)

    if not bars:
        return None

    # Create strategy config
    strategy_config = Week52TargetConfig(
        instrument_id=instrument_id,
        bar_type=bar_type,
        entry_threshold_pct=resolved_params['entry_threshold_pct'],
        stop_loss_pct=resolved_params['stop_loss_pct'],
        trailing_stop_pct=resolved_params['trailing_stop_pct'],
        max_holding_days=resolved_params['max_holding_days'],
        cooldown_days=resolved_params['cooldown_days'],
        trade_size=resolved_params['trade_size'],
    )

    engine = make_backtest_engine()  # target used plain config (no trader_id)
    setup_venue_and_instrument(engine, venue, instrument)
    strategy = Week52TargetNautilusStrategy(config=strategy_config)
    add_bars_and_strategy(engine, bars, strategy)
    engine.run()

    trades = strategy.trades
    engine.dispose()
    return trades


def run_single_stock_week52_target(args):
    """Run backtest for a single stock with 52W Target strategy."""
    symbol, params, days, access_token = args if len(args) == 4 else (*args, None)

    try:
        from backtest.utils import (
            get_upstox_client_from_db, get_upstox_client_with_token,
            get_52w_backtest_dates, normalize_df_for_nautilus,
            filter_df_to_requested_range,
            filter_trades_by_cutoff, build_candle_data, compute_52w_result_metrics,
        )


        entry_threshold_pct = float(params.get('entry_threshold_pct', TargetDefaults.entry_threshold_pct))
        stop_loss_pct = float(params.get('stop_loss_pct', TargetDefaults.sl_pct))
        trailing_stop_pct = float(params.get('trailing_stop_pct', TargetDefaults.trailing_stop_pct))
        max_holding_days = int(params.get('max_holding_days', TargetDefaults.max_holding_days))
        cooldown_days = int(params.get('cooldown_days', TargetDefaults.cooldown_days))
        trade_size = int(params.get('trade_size', 100))
        include_costs = bool(params.get('include_costs', True))

        resolved_params = {
            'entry_threshold_pct': entry_threshold_pct,
            'stop_loss_pct': stop_loss_pct,
            'trailing_stop_pct': trailing_stop_pct,
            'max_holding_days': max_holding_days,
            'cooldown_days': cooldown_days,
            'trade_size': trade_size,
        }

        to_date, from_date, _fetch_days = get_52w_backtest_dates(days)

        if access_token:
            api, error = get_upstox_client_with_token(access_token, quiet=True)
        else:
            api, error = get_upstox_client_from_db(quiet=True)
        
        if error or not api:
            return {'symbol': symbol, 'success': False, 'error': error or 'No API client'}

        df = api.fetch_historical_data_v3(
            symbol=symbol, unit="days", interval=1, to_date=to_date, from_date=from_date
        )

        if df is None or df.empty:
            return {'symbol': symbol, 'success': False, 'error': 'No data'}

        # Normalize + filter using shared
        df_copy = normalize_df_for_nautilus(df)
        df_for_backtest, cutoff_date = filter_df_to_requested_range(df_copy, days)

        if df_for_backtest.empty:
            return {'symbol': symbol, 'success': False, 'error': 'No data in date range'}

        if get_engine_name() == "candle":
            trades = get_adapter("52w_target").run_on_candles(
                CandleData.from_frame(df_copy), resolved_params, symbol
            )
            if trades is None:
                return {'symbol': symbol, 'success': False, 'error': 'No bars'}
            trades = validate_trades(trades, context="week52_target")
        else:
            if not _NAUTILUS_AVAILABLE:
                return {'symbol': symbol, 'success': False, 'error': 'nautilus_trader not available (requires Rust toolchain)'}
            trades = _legacy_trades_on_frame(df_copy, symbol, resolved_params)
            if trades is None:
                return {'symbol': symbol, 'success': False, 'error': 'No bars'}

        if not trades:
            return empty_backtest_result(symbol, df_for_backtest)

        trades = filter_trades_by_cutoff(trades, cutoff_date)

        if not trades:
            return empty_backtest_result(symbol, df_for_backtest)

        stats = summarize_trades(trades, include_costs)

        # use shared metrics (it will emit the keys target expects + some extras harmlessly)
        # Canonical PF is None (not inf) when there are profits but no losses; keep None rather than round(None).
        metrics = compute_52w_result_metrics(trades, include_costs=include_costs, strategy_kind='target')
        result = {
            'symbol': symbol,
            'trades': metrics.get('trades', stats['total_trades']),
            'wins': metrics.get('wins', stats['wins']),
            'losses': metrics.get('losses', stats['losses']),
            'win_rate': round(stats['win_rate'], 2),
            'gross_pnl': round(stats['gross_pnl'], 2),
            'total_costs': round(stats['total_costs'], 2),
            'net_pnl': round(stats['net_pnl'], 2),
            'pf': round(stats['profit_factor'], 2) if stats['profit_factor'] is not None else None,
            'trailing_exits': metrics.get('trailing_exits', 0),
            'sl_exits': metrics.get('sl_exits', 0),
            'max_hold_exits': metrics.get('max_hold_exits', 0),
        }

        # Use only the backtest period data for charting
        candle_data = build_candle_data(df_for_backtest)

        return {
            'symbol': symbol,
            'success': True,
            'trades': stats['total_trades'],
            'result': result,
            'candles': candle_data,
            'trade_list': trades,
        }

    except Exception as e:
        global _backtest_error_log_count
        if _backtest_error_log_count < _BACKTEST_ERROR_LOG_LIMIT:
            logger.exception(
                "Backtest failed for %s (first failure in batch; suppressing per-symbol tracebacks)",
                symbol,
            )
            _backtest_error_log_count += 1
        else:
            logger.warning("Backtest failed for %s: %s", symbol, e)
        return {'symbol': symbol, 'success': False, 'error': str(e)}

if not _NAUTILUS_AVAILABLE:
    Week52TargetNautilusStrategy = None
