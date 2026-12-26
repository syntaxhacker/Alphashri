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
from typing import Dict, List

import config
IST = config.IST

from .base import BaseStrategy, StrategyParam

# Add project root to path for imports
_current_file_dir = os.path.dirname(os.path.abspath(__file__))
_backtest_dir = os.path.dirname(_current_file_dir)
_ui_dir = os.path.dirname(_backtest_dir)
_project_root_dir = os.path.dirname(_ui_dir)

if _project_root_dir not in sys.path:
    sys.path.insert(0, _project_root_dir)

# Import shared ORB utilities (single source of truth for OR calculations) is no
# longer needed here: the candle adapter `backtest.adapters.orb` owns OR maths.

from backtest.adapters import get_adapter, register_adapter
from backtest.adapters.orb import OrbCandleAdapter
from backtest.candle_engine import allows_equal_sl_tp

register_adapter("orb", OrbCandleAdapter())


def resolve_cooldown_bars(params: Dict, timeframe: int) -> int:
    """Resolve the effective ORB cooldown in bars from a raw params dict.

    An explicit ``cooldown_bars`` is used verbatim (backwards compatible).
    Otherwise ``cooldown_minutes`` is converted via ``timeframe``; when
    neither key is present the legacy default of 3 bars applies. Zero means
    no cooldown. Kept pure so callers can convert before building the
    adapter params, which only accept ``cooldown_bars``.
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


def run_single_stock_backtest(args):
    """Run backtest for a single stock through the generic pipeline."""
    from ..generic import legacy_single_stock_envelope, run_single_stock_generic
    from . import adapter_lookup_in_generic

    symbol, params, days, access_token = args if len(args) == 4 else (*args, None)
    with adapter_lookup_in_generic(get_adapter):
        return legacy_single_stock_envelope(
            run_single_stock_generic(('orb', symbol, params, days, access_token))
        )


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
        if _sl_pct > _tp_pct or (_sl_pct == _tp_pct and not allows_equal_sl_tp(params)):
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

