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
from typing import Dict, List

from .base import BaseStrategy, StrategyParam
from .base_52w import (
    add_project_root_to_path,
    empty_backtest_result,
    get_broker_access_token,
    summarize_trades,
)

add_project_root_to_path(__file__)

from trading.week52.defaults import TargetDefaults

from backtest import generic
from backtest.adapters import register_adapter
from backtest.adapters.week52_target import Week52TargetCandleAdapter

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


def _local_result_extras_hook(result, stats, trades):
    """Local StrategySpec.result_extras_hook: target's 2dp win_rate and exit buckets."""
    exits = stats.get('exits') or {}
    return {
        'symbol': result['symbol'],
        'trades': stats['trades'],
        'wins': stats['wins'],
        'losses': stats['losses'],
        'win_rate': round(stats['win_rate'], 2),
        'gross_pnl': round(stats['gross_pnl'], 2),
        'total_costs': round(stats['total_costs'], 2),
        'net_pnl': round(stats['net_pnl'], 2),
        'pf': round(stats['profit_factor'], 2) if stats['profit_factor'] is not None else None,
        'trailing_exits': exits.get('TRAILING_STOP', 0),
        'sl_exits': exits.get('SL', 0),
        'max_hold_exits': exits.get('MAX_HOLDING', 0),
    }


def _local_envelope_hook(out, symbol):
    """Restore the wrapper-only payload shape produced by the generic pipeline."""
    if not out.get('success'):
        global _backtest_error_log_count
        if _backtest_error_log_count < _BACKTEST_ERROR_LOG_LIMIT:
            logger.error(
                "Backtest failed for %s (first failure in batch; suppressing per-symbol tracebacks): %s",
                symbol, out.get('error'),
            )
            _backtest_error_log_count += 1
        else:
            logger.warning("Backtest failed for %s: %s", symbol, out.get('error'))
        error = out.get('error')
        if error == 'Failed to get Upstox client':
            error = 'No API client'
        return {'symbol': symbol, 'success': False, 'error': error}

    trades = out['trade_list']
    if not trades:
        return {
            'symbol': symbol,
            'success': True,
            'trades': 0,
            'result': None,
            'candles': out['candles'],
        }
    return {
        'symbol': symbol,
        'success': True,
        'trades': out['trades'],
        'result': _local_result_extras_hook(out['result'], out['stats'], trades),
        'candles': out['candles'],
        'trade_list': trades,
    }


def run_single_stock_week52_target(args):
    """Run backtest for a single stock with 52W Target strategy."""
    symbol, params, days, access_token = args if len(args) == 4 else (*args, None)
    params = params or {}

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
        'include_costs': include_costs,
    }
    out = generic.run_single_stock_generic(
        ('52w_target', symbol, resolved_params, days, access_token)
    )
    return _local_envelope_hook(out, symbol)
