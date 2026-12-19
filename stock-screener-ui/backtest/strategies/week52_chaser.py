"""
52 Week High Chaser Strategy - Long Only Swing Trading

Backtest behavior:
- Uses DAILY data (not intraday - this is a swing strategy)
- Track 52-week high (rolling 252 trading days)
- Enter LONG when price is within entry_threshold_pct of 52-week high
- Optional filters: ADX, RSI, Volume, Moving Averages
- Exit via: Stop Loss, Take Profit, Trailing Stop (optional), Max Holding Days
- Cooldown period after exit before re-entry
"""

import logging
import math
from datetime import datetime
from typing import Dict, List, Optional

import pandas as pd
import numpy as np

logger = logging.getLogger(__name__)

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

from trading.week52_utils import calculate_52w_high, get_date_from_ns, Week52HighTracker

# Canonical filter defaults shared with the live-signal path. The UI backtest
# page only exposes `enable_filters` (default False here, in get_params(), and
# in the generator). See trading.week52.defaults for the ablation rationale.
from trading.week52.defaults import (
    CHASER_ADX_MIN,
    CHASER_ENABLE_FILTERS_DEFAULT,
    CHASER_RSI_HI,
    CHASER_VOLUME_MULT,
    ChaserDefaults,
)

from backtest.adapters import get_adapter, register_adapter
from backtest.adapters.week52_chaser import Week52ChaserCandleAdapter

register_adapter("52w_chaser", Week52ChaserCandleAdapter())


class Week52HighIndicator(Week52HighTracker):
    """
    Backward-compatible wrapper around calculate_52w_high() / Week52HighTracker.
    Kept for backward compatibility with existing tests.
    (Previously duplicated the tracking logic here.)
    """
    def __init__(self, period: int = 252, min_periods: int = 100):
        super().__init__(period=period, min_periods=min_periods)
        # legacy attr some tests may inspect
        self._count = 0

    def update(self, high_price: float) -> Optional[float]:
        val = super().update(high_price)
        self._count = len(self._high_prices)
        return val

    def is_initialized(self) -> bool:
        return self._count >= self.min_periods


def calculate_adx(high: pd.Series, low: pd.Series, close: pd.Series, period: int = 14) -> pd.Series:
    """ADX — thin wrapper over the canonical indicator (no local math)."""
    from trading.indicators import adx as _adx

    return _adx(high, low, close, period)


def calculate_rsi(close: pd.Series, period: int = 14) -> pd.Series:
    """RSI — thin wrapper over the canonical indicator (no local math)."""
    from trading.indicators import rsi as _rsi

    return _rsi(close, period)


class Week52ChaserNautilusStrategy(Strategy, Week52NautilusMixin):
    """52-Week High Chaser implementation for NautilusTrader."""

    def __init__(self, config: 'Week52ChaserConfig'):
        super().__init__(config)

        # Strategy parameters
        self._entry_threshold_pct = config.entry_threshold_pct
        self._stop_loss_pct = config.stop_loss_pct
        self._take_profit_pct = config.take_profit_pct
        self._enable_trailing_stop = config.enable_trailing_stop
        self._trailing_stop_pct = config.trailing_stop_pct
        self._trailing_activation_pct = config.trailing_activation_pct
        self._max_holding_bars = config.max_holding_days
        self._cooldown_bars = config.cooldown_days
        self._trade_size = config.trade_size
        self._enable_filters = config.enable_filters
        self._historical_df = config.historical_df
        # Filter thresholds mirror the canonical live-signal defaults so both
        # paths screen identically (see trading/week52_chaser_signals.py).
        self._adx_min = CHASER_ADX_MIN
        self._rsi_hi = CHASER_RSI_HI
        self._volume_mult = CHASER_VOLUME_MULT

        # 52W high tracking - use shared tracker (mixin inits containers)
        self._high_prices: List[float] = []
        self._current_52w_high: Optional[float] = None
        self._min_periods: int = 20
        self._init_52w_tracker(min_periods=20)

        # State tracking
        self._instrument_id = config.instrument_id
        self._bar_type = config.bar_type
        self._entry_price: Optional[float] = None
        self._entry_52w_high: Optional[float] = None
        self._highest_price_since_entry: Optional[float] = None
        self._bars_in_trade: int = 0
        self._bars_since_exit: int = 0
        self._in_position: bool = False
        self._trailing_stop_active: bool = False
        self._current_entry_time: Optional[datetime] = None

        # Pre-calculated indicators from historical data
        self._precalc_adx: Optional[pd.Series] = None
        self._precalc_rsi: Optional[pd.Series] = None
        self._precalc_ma50: Optional[pd.Series] = None
        self._precalc_ma200: Optional[pd.Series] = None
        self._precalc_vol_avg: Optional[pd.Series] = None

        # Per-run log rate-limit guards (avoid per-bar spam in tight loops).
        self._filter_veto_log_seen: set[str] = set()
        self._filter_exc_log_seen: set[type] = set()

        # Trade history
        self.trades: List[Dict] = []

    def on_start(self):
        """Initialize strategy."""
        self.subscribe_bars(self._bar_type)
        # ensure tracker (in case)
        self._init_52w_tracker(min_periods=self._min_periods)

        # Pre-calculate indicators from historical data for filtering.
        # All series are causal: pandas rolling windows only use data ≤ each
        # bar. The volume baseline is additionally shift(1)'d so the entry
        # bar's own volume never inflates its comparison average.
        if self._historical_df is not None and not self._historical_df.empty and self._enable_filters:
            df = self._historical_df.copy()
            self._precalc_adx = calculate_adx(df['high'], df['low'], df['close'])
            self._precalc_rsi = calculate_rsi(df['close'])
            self._precalc_ma50 = None  # removed: ablation showed ~100% pass (zero discrimination)
            self._precalc_ma200 = None  # removed: see above
            self._precalc_vol_avg = df['volume'].rolling(window=20).mean().shift(1)

    def on_bar(self, bar):
        """Process incoming bar."""
        bar_time = get_date_from_ns(bar.ts_event)
        close_price = float(bar.close)
        high_price = float(bar.high)

        # Use shared tracker (updates _high_prices + _current_52w_high, etc)
        high_52w = self._update_52w_high(high_price)

        # Wait for indicator to initialize
        if len(self._high_prices) < self._min_periods or high_52w is None:
            return

        # Update cooldown counter FIRST then check (exact prior chaser ordering)
        if not self._in_position:
            self._increment_cooldown_if_not_in_position()
        in_cooldown = self._is_in_cooldown()

        # Use mixin's skeleton for entry block (DRY; _should_enter holds the distance logic)
        self._try_enter_position(close_price, high_52w, bar_time, in_cooldown=in_cooldown)

        # Use mixin's skeleton for exit block (DRY the update/inc/peak + reason chain)
        self._check_and_exit_if_needed(close_price, high_price, high_52w, bar_time)

    def _should_enter(self, close_price: float, high_52w: Optional[float], bar_time: datetime) -> bool:
        """Chaser entry: within threshold (incl. at/above 52W)."""
        if high_52w is None:
            return False
        distance_to_52w_pct = ((high_52w - close_price) / close_price) * 100
        return distance_to_52w_pct <= self._entry_threshold_pct

    def _determine_exit_reason(self, close_price: float, high_price: float, high_52w: Optional[float], bar_time: datetime) -> Optional[str]:
        """Exact chaser exit priority/conditions (incl. trailing activation mutation, NEW_52W_HIGH etc)."""
        if not self._in_position:
            return None

        # Update highest already done by skeleton's _update_peak before calling this.
        pnl_pct = ((close_price - self._entry_price) / self._entry_price) * 100
        exit_reason = None

        # Check if trailing stop should activate (after reaching 52W high)
        if self._enable_trailing_stop and not self._trailing_stop_active:
            if close_price >= self._entry_52w_high:
                self._trailing_stop_active = True

        # 1. Take Profit (if trailing disabled or before activation)
        if not self._trailing_stop_active and pnl_pct >= self._take_profit_pct:
            exit_reason = 'TP'

        # 2. Trailing Stop (if enabled and activated)
        elif self._enable_trailing_stop and self._trailing_stop_active and self._highest_price_since_entry:
            trailing_stop_price = self._highest_price_since_entry * (1 - self._trailing_stop_pct / 100)
            if close_price <= trailing_stop_price:
                exit_reason = 'TRAILING_STOP'

        # 3. Initial Stop Loss (only if trailing not active)
        elif not self._trailing_stop_active and pnl_pct <= -self._stop_loss_pct:
            exit_reason = 'SL'

        # 4. Max Holding Period
        elif self._bars_in_trade >= self._max_holding_bars:
            exit_reason = 'MAX_HOLDING'

        # 5. New 52W high formed far above entry (momentum fading)
        elif high_52w is not None and self._entry_52w_high is not None and high_52w > self._entry_52w_high * 1.10:
            exit_reason = 'NEW_52W_HIGH'

        return exit_reason

    def _log_filter_veto_once(self, key: str, msg: str, *args) -> None:
        # Rate-limit per-bar veto debug logs: emit first occurrence per reason
        # per run to avoid tight-loop spam while preserving observability.
        if key in self._filter_veto_log_seen:
            return
        self._filter_veto_log_seen.add(key)
        logger.debug(msg, *args)

    def _check_entry_filters(self, close_price: float, bar_time: datetime) -> bool:
        """Check optional entry filters. Fail CLOSED: any missing/NaN input
        or lookup failure vetoes the entry (never silently passes).

        Active gates mirror the live-signal path: ADX >= _adx_min,
        RSI <= _rsi_hi (no lower bound), volume >= _volume_mult * 20d average
        where the average excludes the entry bar itself. MA50/MA200/RSI-low
        gates were removed (ablation: ~100% pass, zero discrimination).
        """
        if self._precalc_adx is None:
            self._log_filter_veto_once(
                "indicators_not_precalculated",
                "chaser backtest filter veto: indicators not precalculated",
            )
            return False

        try:
            bar_date = bar_time.date()
            df_index = self._historical_df.index
            if not isinstance(df_index, pd.DatetimeIndex):
                df_index = pd.to_datetime(df_index)

            # Positional match on normalized dates. Duplicate dates (e.g. from
            # overlapping fetch windows) previously resolved via
            # mask.argmax(), which silently picks the FIRST match; take the
            # LAST match instead so the freshest bar wins.
            dates = df_index.normalize()
            target = pd.Timestamp(bar_date).tz_localize(dates.tz) if dates.tz is not None else pd.Timestamp(bar_date)
            positions = np.flatnonzero(dates == target)
            if len(positions) == 0:
                self._log_filter_veto_once(
                    "no_bar",
                    "chaser backtest filter veto: no bar for %s",
                    bar_date,
                )
                return False
            idx = int(positions[-1])

            adx_val = self._precalc_adx.iloc[idx] if idx < len(self._precalc_adx) else np.nan
            rsi_val = self._precalc_rsi.iloc[idx] if idx < len(self._precalc_rsi) else np.nan
            vol_avg_val = self._precalc_vol_avg.iloc[idx] if idx < len(self._precalc_vol_avg) else np.nan
            volume_val = self._historical_df['volume'].iloc[idx] if idx < len(self._historical_df) else np.nan

            # NaN fails closed — every gate requires a real value.
            if pd.isna(adx_val):
                self._log_filter_veto_once(
                    "adx_nan",
                    "chaser backtest filter veto: adx NaN at %s",
                    bar_date,
                )
                return False
            if adx_val < self._adx_min:
                return False

            if pd.isna(rsi_val):
                self._log_filter_veto_once(
                    "rsi_nan",
                    "chaser backtest filter veto: rsi NaN at %s",
                    bar_date,
                )
                return False
            if rsi_val > self._rsi_hi:
                return False

            if pd.isna(vol_avg_val) or pd.isna(volume_val):
                self._log_filter_veto_once(
                    "volume_nan",
                    "chaser backtest filter veto: volume NaN at %s",
                    bar_date,
                )
                return False
            if volume_val < vol_avg_val * self._volume_mult:
                return False

            return True
        except Exception as exc:
            exc_type = type(exc)
            if exc_type in self._filter_exc_log_seen:
                return False
            self._filter_exc_log_seen.add(exc_type)
            logger.exception("chaser backtest filter veto: lookup error (fail closed)")
            return False

    def _enter_long(self, price: float, high_52w: float, bar_time: datetime):
        """Enter long position. Delegates to mixin (chaser has trailing attr so gets correct keys)."""
        self._common_enter_long(price, high_52w, bar_time)
        # trailing already reset in common; entry sets were covered

    def _exit_long(self, price: float, reason: str, bar_time: datetime):
        """Exit long position. Delegates to mixin (reset_cooldown_to=0 to match chaser prior)."""
        # Delegate will close early (chaser did close first), compute, append with chaser keys, reset.
        self._common_exit_long(price, reason, bar_time, reset_cooldown_to=0)
        # Note: original computed entry_date_str with None check; mixin replicates that logic.

    def on_stop(self):
        pass

    def on_reset(self):
        self._reset_common_state()
        # chaser specific already covered by _reset_52w_common (high_prices, current_...)
        self._filter_veto_log_seen.clear()
        self._filter_exc_log_seen.clear()


if _NAUTILUS_AVAILABLE:
    class Week52ChaserConfig(StrategyConfig, kw_only=True):
        """Configuration for 52-Week High Chaser strategy."""
        instrument_id: InstrumentId
        bar_type: BarType
        entry_threshold_pct: float = ChaserDefaults.entry_threshold_pct
        stop_loss_pct: float = ChaserDefaults.sl_pct
        take_profit_pct: float = ChaserDefaults.tp_pct
        enable_trailing_stop: bool = ChaserDefaults.enable_trailing_stop
        trailing_stop_pct: float = ChaserDefaults.trailing_stop_pct
        trailing_activation_pct: float = ChaserDefaults.trailing_activation_pct
        max_holding_days: int = ChaserDefaults.max_holding_days
        cooldown_days: int = ChaserDefaults.cooldown_days
        trade_size: int = 100
        enable_filters: bool = ChaserDefaults.enable_filters
        historical_df: Optional[pd.DataFrame] = None
else:
    Week52ChaserConfig = None


def _legacy_trades_on_frame(df_copy, symbol, resolved_params):
    """Legacy sim/nautilus engine block, extracted verbatim from run_single_stock_backtest."""
    from backtest.utils import (
        build_nautilus_equity_instrument, create_daily_bar_type, wrangle_bars,
        make_backtest_engine, setup_venue_and_instrument, add_bars_and_strategy,
    )

    venue, instrument_id, instrument = build_nautilus_equity_instrument(symbol)
    bar_type = create_daily_bar_type(instrument_id)
    bars = wrangle_bars(bar_type, instrument, df_copy)

    if not bars:
        raise ValueError('No bars')

    strategy_config = Week52ChaserConfig(
        instrument_id=instrument_id,
        bar_type=bar_type,
        entry_threshold_pct=resolved_params['entry_threshold_pct'],
        stop_loss_pct=resolved_params['stop_loss_pct'],
        take_profit_pct=resolved_params['take_profit_pct'],
        enable_trailing_stop=resolved_params['enable_trailing_stop'],
        trailing_stop_pct=resolved_params['trailing_stop_pct'],
        trailing_activation_pct=resolved_params['trailing_activation_pct'],
        max_holding_days=resolved_params['max_holding_days'],
        cooldown_days=resolved_params['cooldown_days'],
        trade_size=resolved_params['trade_size'],
        enable_filters=resolved_params['enable_filters'],
        historical_df=df_copy,
    )

    engine = make_backtest_engine(trader_id="BACKTESTER-001")
    setup_venue_and_instrument(engine, venue, instrument)
    strategy = Week52ChaserNautilusStrategy(config=strategy_config)
    add_bars_and_strategy(engine, bars, strategy)
    engine.run()

    trades = strategy.trades
    engine.dispose()
    return trades


def _chaser_engine_name() -> str:
    """Current BACKTEST_ENGINE via the registry; bogus values raise ValueError."""
    from backtest.adapters import get_engine_name

    return get_engine_name()


def _run_chaser_candle_trades(df_copy, symbol, resolved_params):
    from backtest.candle_engine import CandleData

    return get_adapter("52w_chaser").run_on_candles(
        CandleData.from_frame(df_copy), resolved_params, symbol
    )


def run_single_stock_backtest(args):
    """Run backtest for a single stock in isolation."""
    symbol, params, days, access_token = args if len(args) == 4 else (*args, None)

    if _chaser_engine_name() != "candle" and not _NAUTILUS_AVAILABLE:
        return {'symbol': symbol, 'success': False, 'error': 'nautilus_trader not available (requires Rust toolchain)'}

    try:
        from backtest.utils import (
            get_upstox_client_from_db, get_upstox_client_with_token,
            get_52w_backtest_dates, normalize_df_for_nautilus,
            filter_df_to_requested_range,
            filter_trades_by_cutoff, build_candle_data, compute_52w_result_metrics,
        )


        entry_threshold_pct = float(params.get('entry_threshold_pct', ChaserDefaults.entry_threshold_pct))
        stop_loss_pct = float(params.get('stop_loss_pct', ChaserDefaults.sl_pct))
        take_profit_pct = float(params.get('take_profit_pct', ChaserDefaults.tp_pct))
        enable_trailing_stop = bool(params.get('enable_trailing_stop', ChaserDefaults.enable_trailing_stop))
        trailing_stop_pct = float(params.get('trailing_stop_pct', ChaserDefaults.trailing_stop_pct))
        trailing_activation_pct = float(params.get('trailing_activation_pct', ChaserDefaults.trailing_activation_pct))
        max_holding_days = int(params.get('max_holding_days', ChaserDefaults.max_holding_days))
        cooldown_days = int(params.get('cooldown_days', ChaserDefaults.cooldown_days))
        trade_size = int(params.get('trade_size', 100))
        enable_filters = bool(params.get('enable_filters', ChaserDefaults.enable_filters))
        include_costs = bool(params.get('include_costs', True))

        to_date, from_date, _fetch_days = get_52w_backtest_dates(days)

        if access_token:
            api, error = get_upstox_client_with_token(access_token)
        else:
            api, error = get_upstox_client_from_db()
        
        if error or not api:
            return {'symbol': symbol, 'success': False, 'error': error or 'No API client'}

        df = api.fetch_historical_data_v3(
            symbol=symbol, unit="days", interval=1, to_date=to_date, from_date=from_date
        )

        if df is None or df.empty:
            return {'symbol': symbol, 'success': False, 'error': 'No data'}

        # Normalize + filter using shared (keeps extra warmup data in df_copy)
        df_copy = normalize_df_for_nautilus(df)
        df_for_backtest, cutoff_date = filter_df_to_requested_range(df_copy, days)

        if df_for_backtest.empty:
            return {'symbol': symbol, 'success': False, 'error': 'No data in date range'}

        resolved_params = {
            'entry_threshold_pct': entry_threshold_pct,
            'stop_loss_pct': stop_loss_pct,
            'take_profit_pct': take_profit_pct,
            'enable_trailing_stop': enable_trailing_stop,
            'trailing_stop_pct': trailing_stop_pct,
            'trailing_activation_pct': trailing_activation_pct,
            'max_holding_days': max_holding_days,
            'cooldown_days': cooldown_days,
            'trade_size': trade_size,
            'enable_filters': enable_filters,
        }
        if _chaser_engine_name() == "candle":
            from backtest.adapters import validate_trades

            trades = _run_chaser_candle_trades(df_copy, symbol, resolved_params)
            if trades is None:
                raise ValueError("No bars")
            trades = validate_trades(trades, context="week52_chaser")
        else:
            trades = _legacy_trades_on_frame(df_copy, symbol, resolved_params)

        if not trades:
            return empty_backtest_result(symbol, df_for_backtest)

        trades = filter_trades_by_cutoff(trades, cutoff_date)

        if not trades:
            return empty_backtest_result(symbol, df_for_backtest)

        stats = summarize_trades(trades, include_costs)

        # shared gives the exit counts + base metrics (we force chaser rounding/fields for exact output)
        # Canonical PF is None (not inf) when there are profits but no losses; keep None rather than round(None).
        metrics = compute_52w_result_metrics(trades, include_costs=include_costs, strategy_kind='chaser')
        result = {
            'symbol': symbol,
            'trades': stats['total_trades'],
            'wins': stats['wins'],
            'losses': stats['losses'],
            'win_rate': round(stats['win_rate'], 1),
            'gross_pnl': round(stats['gross_pnl'], 2),
            'total_costs': round(stats['total_costs'], 2),
            'net_pnl': round(stats['net_pnl'], 2),
            'pf': round(stats['profit_factor'], 2) if stats['profit_factor'] is not None else None,
            'tp_exits': metrics.get('tp_exits', 0),
            'sl_exits': metrics.get('sl_exits', 0),
            'trailing_exits': metrics.get('trailing_exits', 0),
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
        import traceback
        return {'symbol': symbol, 'success': False, 'error': str(e), 'traceback': traceback.format_exc()}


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


class Week52ChaserStrategy(BaseStrategy):
    """52-Week High Chaser Strategy - API wrapper."""

    @classmethod
    def get_name(cls) -> str:
        return "52W Chaser - 52-Week High Breakout (Swing)"

    @classmethod
    def get_description(cls) -> str:
        return (
            "Swing trading strategy: Enter LONG when price is within X% of 52-week high, "
            "use fixed TP/SL or optional trailing stop after 52W high reached. "
            "Uses daily data. Optional trend/momentum filters available."
        )

    @classmethod
    def get_params(cls) -> List[StrategyParam]:
        return [
            StrategyParam(
                key='entry_threshold_pct',
                label='Entry Threshold %',
                type='number',
                default=ChaserDefaults.entry_threshold_pct,
                min=1.0,
                max=10.0,
                step=0.5,
            ),
            StrategyParam(
                key='stop_loss_pct',
                label='Stop Loss %',
                type='number',
                default=ChaserDefaults.sl_pct,
                min=1.0,
                max=8.0,
                step=0.5,
            ),
            StrategyParam(
                key='take_profit_pct',
                label='Take Profit %',
                type='number',
                default=ChaserDefaults.tp_pct,
                min=1.0,
                max=15.0,
                step=0.5,
            ),
            StrategyParam(
                key='enable_trailing_stop',
                label='Enable Trailing Stop',
                type='boolean',
                default=ChaserDefaults.enable_trailing_stop,
            ),
            StrategyParam(
                key='trailing_stop_pct',
                label='Trailing Stop %',
                type='number',
                default=ChaserDefaults.trailing_stop_pct,
                min=1.0,
                max=5.0,
                step=0.5,
            ),
            StrategyParam(
                key='trailing_activation_pct',
                label='Trailing Activation %',
                type='number',
                default=ChaserDefaults.trailing_activation_pct,
                min=0.5,
                max=5.0,
                step=0.5,
            ),
            StrategyParam(
                key='max_holding_days',
                label='Max Holding Days',
                type='number',
                default=ChaserDefaults.max_holding_days,
                min=10,
                max=60,
                step=5,
            ),
            StrategyParam(
                key='cooldown_days',
                label='Cooldown Days',
                type='number',
                default=ChaserDefaults.cooldown_days,
                min=10,
                max=60,
                step=5,
            ),
            StrategyParam(
                key='trade_size',
                label='Trade Size',
                type='number',
                default=100,
                min=1,
                max=1000,
                step=1,
            ),
            StrategyParam(
                key='enable_filters',
                label='Enable Filters',
                type='boolean',
                default=ChaserDefaults.enable_filters,
            ),
        ]

    def validate_params(self, params: Dict) -> List[str]:
        """Type- and range-check params against get_params(); SL must stay below TP."""
        params = params if isinstance(params, dict) else {}

        # Canonical fallbacks stay literal here: the defaults-parity guard
        # reads them from this function's source.
        canonical = {
            'entry_threshold_pct': params.get('entry_threshold_pct', ChaserDefaults.entry_threshold_pct),
            'stop_loss_pct': params.get('stop_loss_pct', ChaserDefaults.sl_pct),
            'take_profit_pct': params.get('take_profit_pct', ChaserDefaults.tp_pct),
            'enable_trailing_stop': params.get('enable_trailing_stop', ChaserDefaults.enable_trailing_stop),
            'trailing_stop_pct': params.get('trailing_stop_pct', ChaserDefaults.trailing_stop_pct),
        }

        coerced, errors = _validate_declared_params(self.get_params(), {**canonical, **params})

        stop_loss_pct = coerced.get('stop_loss_pct')
        take_profit_pct = coerced.get('take_profit_pct')
        if stop_loss_pct is not None and take_profit_pct is not None and stop_loss_pct >= take_profit_pct:
            errors.append("Stop Loss should be less than Take Profit")

        return errors

    def run(self, symbols: List[str], days: int, params: Dict, progress_callback=None) -> Dict:
        access_token = get_broker_access_token()

        worker_args = [(symbol, params, days, access_token) for symbol in symbols]

        # Use shared helper (eliminates ~50 lines of duplicated pool/agg logic vs sr/orb/target)
        return self.run_backtests(
            symbols=symbols,
            days=days,
            params=params,
            run_single_func=run_single_stock_backtest,
            worker_args=worker_args,
            progress_callback=progress_callback,
            strategy_key='52w_chaser',
            use_parallel=None,  # auto
            include_config=True,
            include_run_time=True,
        )

    def get_visuals(self, trades: List[Dict], params: Dict) -> List[Dict]:
        """Return 52-week high levels as chart visuals."""
        if not trades:
            return []

        visuals = []
        # Group trades by date to find 52W high levels
        dates_seen = set()
        for trade in trades:
            trade_date = trade.get('date')
            if trade_date and trade_date not in dates_seen:
                dates_seen.add(trade_date)
                high_52w = trade.get('52w_high')
                
                if high_52w is not None:
                    # 52W High line
                    visuals.append({
                        'id': f"h52w_{trade_date}",
                        'type': 'line',
                        'label': '52W High',
                        'color': '#ff9f43',
                        'value': high_52w,
                        'date': trade_date,
                        'dash': [4, 4]
                    })
        
        return visuals

if not _NAUTILUS_AVAILABLE:
    Week52ChaserNautilusStrategy = None
