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

from backtest.adapters import get_adapter, register_adapter, validate_trades
from backtest.adapters.sr_breakout import SrBreakoutCandleAdapter
from backtest.candle_engine import CandleData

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

        # Column-select once. The candle engine normalises the index itself
        # (CandleData.from_frame: naive -> UTC, tz-aware -> UTC).
        df_copy = df[['open', 'high', 'low', 'close', 'volume']].copy()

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
