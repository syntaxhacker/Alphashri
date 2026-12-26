"""
SMC Strategy — Smart Money Concepts, biggest RR.

Uses same SMC logic as trading/smc_signals.py:
BOS short, sweep long, demand DB, OB, inside-bar, HL.
RR filtered to >= min_rr (default 2.0), SL swing ±8, TP 1.5* risk.
"""

import math
import sys
import os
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

from backtest.adapters import get_adapter, register_adapter
from backtest.adapters.smc import SmcCandleAdapter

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
    """Run backtest for a single stock through the generic pipeline."""
    from ..generic import legacy_single_stock_envelope, run_single_stock_generic
    from . import adapter_lookup_in_generic

    symbol, params, days, access_token = args if len(args) == 4 else (*args, None)
    with adapter_lookup_in_generic(get_adapter):
        return legacy_single_stock_envelope(
            run_single_stock_generic(('smc', symbol, params, days, access_token))
        )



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
