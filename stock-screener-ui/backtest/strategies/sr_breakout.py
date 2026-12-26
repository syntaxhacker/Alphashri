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
from datetime import datetime, timedelta
from typing import Dict, List, Optional

import config
IST = config.IST

import pandas as pd

from .base import BaseStrategy, StrategyParam

# Add project root to path for imports
_current_file_dir = os.path.dirname(os.path.abspath(__file__))
_backtest_dir = os.path.dirname(_current_file_dir)
_ui_dir = os.path.dirname(_backtest_dir)
_project_root_dir = os.path.dirname(_ui_dir)

if _project_root_dir not in sys.path:
    sys.path.insert(0, _project_root_dir)

from backtest.adapters import get_adapter, register_adapter
from backtest.adapters.sr_breakout import SrBreakoutCandleAdapter
from backtest.candle_engine import allows_equal_sl_tp

register_adapter("sr_breakout", SrBreakoutCandleAdapter())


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


def run_single_stock_backtest(args):
    """Run backtest for a single stock through the generic pipeline."""
    from ..generic import legacy_single_stock_envelope, run_single_stock_generic
    from . import adapter_lookup_in_generic

    symbol, params, days, access_token = args if len(args) == 4 else (*args, None)
    with adapter_lookup_in_generic(get_adapter):
        return legacy_single_stock_envelope(
            run_single_stock_generic(('sr_breakout', symbol, params, days, access_token))
        )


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
        _sl_pct = float(params.get('stop_loss_pct', 0.5))
        _tp_pct = float(params.get('take_profit_pct', 1.5))
        if _sl_pct > _tp_pct or (_sl_pct == _tp_pct and not allows_equal_sl_tp(params)):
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
