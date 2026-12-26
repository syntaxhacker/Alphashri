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

import math
from typing import Dict, List, Optional

import pandas as pd

from .base import BaseStrategy, StrategyParam
from .base_52w import (
    add_project_root_to_path,
    empty_backtest_result,
    get_broker_access_token,
    summarize_trades,
)

add_project_root_to_path(__file__)

from trading.week52_utils import Week52HighTracker

# Canonical filter defaults shared with the live-signal path. The UI backtest
# page only exposes `enable_filters` (default False here, in get_params(), and
# in the generator). See trading.week52.defaults for the ablation rationale.
from trading.week52.defaults import ChaserDefaults
from trading.week52.swing_defaults import HighSwingDefaults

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


def _run_chaser_candle_trades(df_copy, symbol, resolved_params):
    from backtest.candle_engine import CandleData

    return get_adapter("52w_chaser").run_on_candles(
        CandleData.from_frame(df_copy), resolved_params, symbol
    )


def run_single_stock_backtest(args):
    """Run backtest for a single stock in isolation."""
    symbol, params, days, access_token = args if len(args) == 4 else (*args, None)

    try:
        from backtest.utils import (
            get_upstox_client_from_db, get_upstox_client_with_token,
            get_52w_backtest_dates, normalize_ohlcv_utc,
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
        # Opt-in Phase-1 swing gates default OFF (HighSwingDefaults.enable_swing_gates)
        # so every existing backtest golden stays exact.
        enable_swing_gates = bool(
            params.get('enable_swing_gates') or HighSwingDefaults.enable_swing_gates
        )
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
        df_copy = normalize_ohlcv_utc(df)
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
            'enable_swing_gates': enable_swing_gates,
        }
        from backtest.adapters import validate_trades

        trades = _run_chaser_candle_trades(df_copy, symbol, resolved_params)
        if trades is None:
            raise ValueError("No bars")
        trades = validate_trades(trades, context="week52_chaser")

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
