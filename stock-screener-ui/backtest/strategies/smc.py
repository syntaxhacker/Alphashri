"""
SMC Strategy — Smart Money Concepts, biggest RR.

Uses same SMC logic as trading/smc_signals.py:
BOS short, sweep long, demand DB, OB, inside-bar, HL.
RR filtered to >= min_rr (default 2.0), SL swing ±8, TP 1.5* risk.
"""

import math
import sys
import os
from datetime import datetime
from typing import Dict, List

import config
IST = config.IST
import pandas as pd

from .base import BaseStrategy, StrategyParam

_current_file_dir = os.path.dirname(os.path.abspath(__file__))
_backtest_dir = os.path.dirname(_current_file_dir)
_ui_dir = os.path.dirname(_backtest_dir)
_project_root_dir = os.path.dirname(_ui_dir)
if _project_root_dir not in sys.path:
    sys.path.insert(0, _project_root_dir)

from backtest.adapters import get_adapter, register_adapter, validate_trades
from backtest.adapters.smc import SmcCandleAdapter
from backtest.candle_engine import CandleData

register_adapter("smc", SmcCandleAdapter())


def _max_smc_bars_per_session(df: pd.DataFrame) -> int:
    """Largest count of SMC-eligible bars in one IST session.

    SMC history (highs/lows/closes/candles) resets on every IST date and the
    entry check only runs once a session has ``swing_lookback + 2`` bars.
    17:xx bars and 15:30+ bars are skipped before being counted, so a session
    can never exceed its in-window bar count.
    """
    if df is None or len(df) == 0:
        return 0
    index = df.index
    if not isinstance(index, pd.DatetimeIndex):
        index = pd.to_datetime(index)
    if index.tz is None:
        index = index.tz_localize('UTC')
    ist = index.tz_convert(IST)
    eligible = ~((ist.hour == 17) | ((ist.hour == 15) & (ist.minute >= 30)))
    if not eligible.any():
        return 0
    per_session = pd.Series(1, index=ist.date[eligible]).groupby(level=0).sum()
    return int(per_session.max())


def _parse_risk_reward(value) -> float:
    """Accept numeric or numeric-string RR; reject preset tokens cleanly."""
    if value is None or isinstance(value, bool):
        return 1.5
    try:
        ratio = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid risk_reward {value!r}: expected a numeric ratio") from exc
    if not math.isfinite(ratio) or ratio <= 0:
        raise ValueError(f"Invalid risk_reward {value!r}: must be a positive finite number")
    return ratio


def run_single_stock_backtest(args):
    symbol, params, days, access_token = args if len(args) == 4 else (*args, None)
    try:
        from backtest.utils import get_upstox_client_from_db, get_upstox_client_with_token
        timeframe = int(params.get('timeframe', '5'))
        sl_pct = float(params.get('sl_pct', 1.2))
        tp_pct = float(params.get('tp_pct', 2.5))
        risk_reward = _parse_risk_reward(params.get('risk_reward', 1.5))
        swing_lookback = int(params.get('swing_lookback', 12))
        min_rr = float(params.get('min_rr', 2.0))
        trade_size = int(params.get('trade_size', 100))
        include_costs = bool(params.get('include_costs', True))

        from datetime import timedelta
        today = datetime.now(IST)
        to_date = today.strftime('%Y-%m-%d')
        from_date = (today - timedelta(days=days + 30)).strftime('%Y-%m-%d')
        if access_token:
            upstox_api, error = get_upstox_client_with_token(access_token, quiet=True)
        else:
            upstox_api, error = get_upstox_client_from_db(quiet=True)
        if error or not upstox_api:
            return {'symbol': symbol, 'success': False, 'error': error or 'Failed to get Upstox client'}
        df = upstox_api.fetch_historical_data_v3(symbol=symbol, unit="minutes", interval=timeframe, to_date=to_date, from_date=from_date)
        if df is None or df.empty:
            return {'symbol': symbol, 'success': False, 'error': 'No data'}
        try:
            df_intraday = upstox_api.fetch_intraday_data_v3(symbol=symbol, interval=str(timeframe))
            if df_intraday is not None and not df_intraday.empty:
                df = pd.concat([df, df_intraday]).drop_duplicates(keep='last').sort_index()
        except Exception:
            pass
        df_copy = df[['open', 'high', 'low', 'close', 'volume']].copy()
        # A session that cannot hold swing_lookback + 2 bars never reaches
        # SMC's entry check; without this the run was a silent
        # success=True/trades=0 with skipped_stocks=[] for every symbol.
        max_session_bars = _max_smc_bars_per_session(df_copy)
        if max_session_bars < swing_lookback + 2:
            return {
                'symbol': symbol,
                'success': False,
                'error': (
                    f"Insufficient bars for SMC: {timeframe}m candles give at most "
                    f"{max_session_bars} bars per IST session but swing_lookback={swing_lookback} "
                    f"needs {swing_lookback + 2} (swing_lookback + 2); "
                    "use a smaller swing lookback or timeframe"
                ),
            }
        trades = get_adapter("smc").run_on_candles(CandleData.from_frame(df_copy), {'timeframe': timeframe, 'sl_pct': sl_pct, 'tp_pct': tp_pct, 'risk_reward': risk_reward, 'swing_lookback': swing_lookback, 'min_rr': min_rr, 'trade_size': trade_size}, symbol)
        if trades is None:
            return {'symbol': symbol, 'success': False, 'error': 'No bars'}
        trades = validate_trades(trades, context="smc")
        candle_data = {'index': [idx.strftime('%Y-%m-%dT%H:%M:%S') for idx in df.index], 'open': df['open'].tolist(), 'high': df['high'].tolist(), 'low': df['low'].tolist(), 'close': df['close'].tolist(), 'volume': df['volume'].tolist() if 'volume' in df.columns else [0]*len(df)}
        if not trades:
            return {'symbol': symbol, 'success': True, 'trades': 0, 'result': None, 'candles': candle_data, 'trade_list': []}
        from ..stats import compute_stats

        stats = compute_stats(trades, include_costs=include_costs)
        profit_factor = stats['profit_factor']
        result = {
            'symbol': symbol,
            'trades': stats['trades'],
            'wins': stats['wins'],
            'losses': stats['losses'],
            'win_rate': round(stats['win_rate'], 1),
            'gross_pnl': stats['gross_pnl'],
            'total_costs': stats['total_costs'],
            'net_pnl': stats['net_pnl'],
            'pf': round(profit_factor, 2) if profit_factor is not None else None,
            'profit_factor': round(profit_factor, 2) if profit_factor is not None else None,
        }
        return {'symbol': symbol, 'success': True, 'trades': stats['trades'], 'result': result, 'candles': candle_data, 'trade_list': trades}
    except Exception as e:
        return {'symbol': symbol, 'success': False, 'error': str(e)}



class SMCStrategy(BaseStrategy):
    @classmethod
    def get_name(cls) -> str: return "SMC — Smart Money (Biggest RR)"
    @classmethod
    def get_description(cls) -> str: return "BOS, liquidity sweep, demand DB, OB, inside-bar with 1.5-11R, halt filter, history-only swing"
    @classmethod
    def get_params(cls) -> List[StrategyParam]:
        return [
            StrategyParam(key='timeframe', label='Timeframe', type='select', default='5', options=['1','5','15']),
            StrategyParam(key='sl_pct', label='SL %', type='number', default=1.2, min=0.1, max=5, step=0.1),
            StrategyParam(key='tp_pct', label='TP %', type='number', default=2.5, min=0.1, max=5, step=0.1),
            StrategyParam(key='risk_reward', label='Risk Reward', type='number', default=1.5, min=1.0, max=5, step=0.1),
            StrategyParam(key='swing_lookback', label='Swing Lookback', type='number', default=12, min=5, max=30, step=1),
            StrategyParam(key='min_rr', label='Min RR', type='number', default=2.0, min=1.0, max=5, step=0.1),
            StrategyParam(key='trade_size', label='Trade Size', type='number', default=100, min=1, max=5000, step=1),
        ]
    def validate_params(self, params: Dict) -> List[str]:
        errs=[]
        try:
            _parse_risk_reward(params.get('risk_reward', 1.5))
        except ValueError as exc:
            errs.append(str(exc))
        if float(params.get('sl_pct',1.2)) >= float(params.get('tp_pct',2.5)):
            errs.append("SL must be < TP")
        _tf = params.get('timeframe', '5')
        if isinstance(_tf, bool):
            _tf_s = str(_tf)
        else:
            try:
                _tf_s = str(int(_tf))
            except (TypeError, ValueError):
                _tf_s = str(_tf)
        if _tf_s not in {'1', '5', '15'}:
            errs.append("Timeframe must be one of 1, 5, 15")
        return errs
    def run(self, symbols: List[str], days: int, params: Dict, progress_callback=None) -> Dict:
        from api.upstox_token import get_upstox_token
        access_token = get_upstox_token()
        worker_args = [(symbol, params, days, access_token) for symbol in symbols]
        return self.run_backtests(symbols=symbols, days=days, params=params, run_single_func=run_single_stock_backtest, worker_args=worker_args, progress_callback=progress_callback, strategy_key='smc', use_parallel=None, include_config=True, include_run_time=True)
    def get_visuals(self, trades: List[Dict], params: Dict) -> List[Dict]:
        visuals=[]
        for t in trades:
            if t.get('note'):
                visuals.append({'id': f"smc_{t.get('date')}_{t.get('entry_time')}", 'type': 'line', 'label': t['note'][:30], 'color': '#FFD700', 'value': t.get('entry_price'), 'date': t.get('date')})
        return visuals
