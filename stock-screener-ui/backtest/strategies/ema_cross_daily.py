"""EMA 9/21 LongHold 1D strategy (HTTP/UI-facing wrapper).

First-class daily strategy id ``ema_cross_daily`` (distinct from the intraday
``ema_cross`` C04 id in ``INTRADAY_ONLY_IDS``). Fetches native 1D bars
(``unit="days", interval=1``) and dispatches to ``EmaCrossDailyCandleAdapter``
with the locked, verified long-hold parameter set.
"""

from datetime import datetime, timedelta
from typing import Dict, List

import config
import pandas as pd

IST = config.IST

from .base import BaseStrategy, RISK_REWARD_PARAM, StrategyParam, validate_risk_reward
from .ema_cross import _chart_inputs
from ..candle_engine import allows_equal_sl_tp
from ..stats import compute_stats
from backtest.adapters import (
    DAILY_EMA_CROSS_ID,
    get_adapter,
    register_adapter,
    validate_trades,
)
from backtest.adapters.ema_cross_daily import (
    DAILY_COOLDOWN_BARS,
    DAILY_EMA_FAST_PERIOD,
    DAILY_EMA_SLOW_PERIOD,
    DAILY_MAX_HOLD_BARS,
    DAILY_SL_PCT,
    DAILY_TP_PCT,
    DAILY_TRAIL_ARM_PCT,
    DAILY_TRAIL_GIVEBACK_PCT,
    EmaCrossDailyCandleAdapter,
)
from trading.indicators import ema_sma_seed as _calculate_ema_sma_seed

register_adapter(DAILY_EMA_CROSS_ID, EmaCrossDailyCandleAdapter())

_PARAMS = (
    StrategyParam(key='ema_fast_period', label='Fast EMA Period', type='number',
                  default=DAILY_EMA_FAST_PERIOD, min=3, max=50, step=1),
    StrategyParam(key='ema_slow_period', label='Slow EMA Period', type='number',
                  default=DAILY_EMA_SLOW_PERIOD, min=10, max=200, step=1),
    StrategyParam(key='stop_loss_pct', label='Stop Loss %', type='number',
                  default=DAILY_SL_PCT, min=0.1, max=10.0, step=0.1),
    StrategyParam(key='take_profit_pct', label='Take Profit %', type='number',
                  default=DAILY_TP_PCT, min=0.3, max=20.0, step=0.1),
    RISK_REWARD_PARAM,
    StrategyParam(key='trail_arm_pct', label='Trailing Arm %', type='number',
                  default=DAILY_TRAIL_ARM_PCT, min=0.0, max=10.0, step=0.1),
    StrategyParam(key='trail_giveback_pct', label='Trailing Giveback %', type='number',
                  default=DAILY_TRAIL_GIVEBACK_PCT, min=0.0, max=10.0, step=0.1),
    StrategyParam(key='exit_on_reverse_cross', label='Exit on Reverse Cross',
                  type='boolean', default=True),
    StrategyParam(key='cooldown_bars', label='Cooldown Bars After Exit', type='number',
                  default=DAILY_COOLDOWN_BARS, min=1, max=20, step=1),
    StrategyParam(key='max_hold_bars', label='Max Hold Bars', type='number',
                  default=DAILY_MAX_HOLD_BARS, min=0, max=200, step=1),
    StrategyParam(key='enable_shorts', label='Enable Short Trades',
                  type='boolean', default=False),
    StrategyParam(key='timeframe', label='Candle Timeframe (min)', type='number',
                  default=1440, min=1440, max=10080, step=1440),
    StrategyParam(key='trade_size', label='Trade Size', type='number',
                  default=100, min=1, max=10000, step=1),
    StrategyParam(key='include_costs', label='Include Trading Costs',
                  type='boolean', default=True),
)
DEFAULTS: Dict = {p.key: p.default for p in _PARAMS}


def _int_or_default(raw, default: int) -> int:
    try:
        return int(raw)
    except (TypeError, ValueError, OverflowError):
        return default


def _float_or_default(raw, default: float) -> float:
    try:
        return float(raw)
    except (TypeError, ValueError, OverflowError):
        return default


def run_single_stock_daily_backtest(args):
    """Fetch native 1D candles and run the daily EMA cross adapter for one symbol."""
    symbol, params, days = args[:3]
    access_token = args[3] if len(args) > 3 else None
    params = params or {}

    try:
        from backtest.utils import get_upstox_client_from_db, get_upstox_client_with_token

        if access_token:
            api, error = get_upstox_client_with_token(access_token, quiet=True)
        else:
            api, error = get_upstox_client_from_db(quiet=True)
        if error or not api:
            return {'symbol': symbol, 'success': False, 'error': error or 'Failed to get Upstox client'}

        today = datetime.now(IST)
        to_date = today.strftime('%Y-%m-%d')
        from_date = (today - timedelta(days=days + 30)).strftime('%Y-%m-%d')
        df = api.fetch_historical_data_v3(
            symbol=symbol, unit="days", interval=1, to_date=to_date, from_date=from_date
        )
        if df is None or df.empty:
            return {'symbol': symbol, 'success': False, 'error': 'No data'}

        df_copy = df[['open', 'high', 'low', 'close', 'volume']].copy()
        if not isinstance(df_copy.index, pd.DatetimeIndex):
            df_copy.index = pd.to_datetime(df_copy.index)
        df_copy.index = (
            df_copy.index.tz_localize('UTC') if df_copy.index.tz is None
            else df_copy.index.tz_convert('UTC')
        )

        from ..candle_engine import CandleData

        resolved = {
            'ema_fast_period': _int_or_default(params.get('ema_fast_period'), DEFAULTS['ema_fast_period']),
            'ema_slow_period': _int_or_default(params.get('ema_slow_period'), DEFAULTS['ema_slow_period']),
            'stop_loss_pct': _float_or_default(params.get('stop_loss_pct'), DEFAULTS['stop_loss_pct']),
            'take_profit_pct': _float_or_default(params.get('take_profit_pct'), DEFAULTS['take_profit_pct']),
            'risk_reward': params.get('risk_reward', DEFAULTS['risk_reward']),
            'trade_size': _int_or_default(params.get('trade_size'), DEFAULTS['trade_size']),
            'cooldown_bars': _int_or_default(params.get('cooldown_bars'), DEFAULTS['cooldown_bars']),
            'max_hold_bars': _int_or_default(params.get('max_hold_bars'), DEFAULTS['max_hold_bars']),
            'min_day_return_pct': 0.0,
            'exit_on_reverse_cross': bool(params.get('exit_on_reverse_cross', DEFAULTS['exit_on_reverse_cross'])),
            'trail_arm_pct': _float_or_default(params.get('trail_arm_pct'), DEFAULTS['trail_arm_pct']),
            'trail_giveback_pct': _float_or_default(params.get('trail_giveback_pct'), DEFAULTS['trail_giveback_pct']),
            'timeframe': 1440,
        }
        trades = get_adapter(DAILY_EMA_CROSS_ID).run_on_candles(
            CandleData.from_frame(df_copy), resolved, symbol
        )
        if trades is None:
            return {'symbol': symbol, 'success': False, 'error': 'No bars'}
        trades = validate_trades(trades, context=DAILY_EMA_CROSS_ID)

        candle_data = {
            'index': [
                idx.isoformat() if getattr(idx, 'tzinfo', None) is not None
                else (idx.strftime('%Y-%m-%dT%H:%M:%S') if hasattr(idx, 'strftime') else str(idx)[:19])
                for idx in df.index
            ],
            'open': df['open'].tolist(),
            'high': df['high'].tolist(),
            'low': df['low'].tolist(),
            'close': df['close'].tolist(),
            'volume': df['volume'].tolist() if 'volume' in df.columns else [0] * len(df),
        }
        if not trades:
            return {
                'symbol': symbol, 'success': True, 'trades': 0,
                'result': None, 'candles': candle_data, 'trade_list': [],
            }

        include_costs = bool(params.get('include_costs', True))
        s = compute_stats(trades, include_costs=include_costs)
        pf = round(s['profit_factor'], 2) if s['profit_factor'] is not None else None
        result = {
            'symbol': symbol,
            'trades': s['trades'],
            'wins': s['wins'],
            'losses': s['losses'],
            'breakeven': s['breakeven'],
            'win_rate': round(s['win_rate'], 1),
            'gross_pnl': s['gross_pnl'],
            'total_costs': s['total_costs'],
            'net_pnl': s['net_pnl'],
            'pf': pf,
            'profit_factor': pf,
            'expectancy': s['expectancy'],
            'avg_win': s['avg_win'],
            'avg_loss': s['avg_loss'],
            'gross_profit': s['gross_profit'],
            'gross_loss': s['gross_loss'],
            'max_drawdown': s['max_drawdown'],
            'maxdd': s['max_drawdown']['abs_inr'],
            'max_drawdown_pct': s['max_drawdown']['pct'],
            'sharpe_ratio': s['sharpe_ratio'],
            'net_pnl_pct': s['net_pnl_pct'],
            'stats': s,
            'tp_exits': s['exits'].get('TP', 0),
            'sl_exits': s['exits'].get('SL', 0),
            'trail_exits': s['exits'].get('TRAIL', 0),
            'reverse_cross_exits': s['exits'].get('REVERSE_CROSS', 0),
            'max_hold_exits': s['exits'].get('MAX_HOLD', 0),
        }
        return {
            'symbol': symbol, 'success': True, 'trades': s['trades'],
            'result': result, 'candles': candle_data, 'trade_list': trades,
        }
    except Exception as e:
        return {'symbol': symbol, 'success': False, 'error': str(e)}


class EmaCrossDailyStrategy(BaseStrategy):
    """EMA 9/21 long-hold 1D crossover - API wrapper."""

    @classmethod
    def get_name(cls) -> str:
        return "EMA 9/21 LongHold 1D"

    @classmethod
    def get_description(cls) -> str:
        return (
            "Verified 1D long-hold EMA 9/21 crossover: continuous EMAs, long-only, "
            "3%/6% close SL/TP, +2%/-1% trailing stop, reverse-cross and 20-bar "
            "max-hold exits, 6-bar cooldown; no EOD flatten."
        )

    @classmethod
    def get_params(cls) -> List[StrategyParam]:
        return list(_PARAMS)

    def validate_params(self, params: Dict) -> List[str]:
        errors = []
        ema_fast = _int_or_default(params.get('ema_fast_period'), DEFAULTS['ema_fast_period'])
        ema_slow = _int_or_default(params.get('ema_slow_period'), DEFAULTS['ema_slow_period'])
        sl_pct = _float_or_default(params.get('stop_loss_pct'), DEFAULTS['stop_loss_pct'])
        tp_pct = _float_or_default(params.get('take_profit_pct'), DEFAULTS['take_profit_pct'])
        trail_arm = _float_or_default(params.get('trail_arm_pct'), DEFAULTS['trail_arm_pct'])
        trail_gb = _float_or_default(params.get('trail_giveback_pct'), DEFAULTS['trail_giveback_pct'])
        cooldown = _int_or_default(params.get('cooldown_bars'), DEFAULTS['cooldown_bars'])
        max_hold = _int_or_default(params.get('max_hold_bars'), DEFAULTS['max_hold_bars'])
        trade_size = _int_or_default(params.get('trade_size'), DEFAULTS['trade_size'])
        timeframe = _int_or_default(params.get('timeframe'), DEFAULTS['timeframe'])

        if ema_fast >= ema_slow:
            errors.append("Fast EMA Period must be less than Slow EMA Period")
        if ema_fast < 3 or ema_fast > 50:
            errors.append("Fast EMA Period must be between 3 and 50")
        if ema_slow < 10 or ema_slow > 200:
            errors.append("Slow EMA Period must be between 10 and 200")
        if sl_pct < 0.1 or sl_pct > 10.0:
            errors.append("Stop Loss % must be between 0.1 and 10.0")
        if tp_pct < 0.3 or tp_pct > 20.0:
            errors.append("Take Profit % must be between 0.3 and 20.0")
        if sl_pct > tp_pct or (sl_pct == tp_pct and not allows_equal_sl_tp(params)):
            errors.append("Stop Loss must be less than Take Profit")
        errors.extend(validate_risk_reward(params.get('risk_reward', DEFAULTS['risk_reward'])))
        if trail_arm < 0.0 or trail_arm > 10.0:
            errors.append("Trailing Arm % must be between 0.0 and 10.0")
        if trail_gb < 0.0 or trail_gb > 10.0:
            errors.append("Trailing Giveback % must be between 0.0 and 10.0")
        if cooldown < 1 or cooldown > 20:
            errors.append("Cooldown Bars must be between 1 and 20")
        if max_hold < 0 or max_hold > 200:
            errors.append("Max Hold Bars must be between 0 and 200")
        if timeframe < 1440 or timeframe > 10080:
            errors.append("Timeframe must be between 1440 and 10080 minutes")
        if trade_size < 1 or trade_size > 10000:
            errors.append("Trade Size must be between 1 and 10000")
        if bool(params.get('enable_shorts', False)):
            errors.append("Short trades are not supported for EMA Cross Daily")
        return errors

    def run(self, symbols: List[str], days: int, params: Dict, progress_callback=None) -> Dict:
        results = []
        chart_data = {}
        all_candles = {}
        skipped_stocks = []
        tested_count = 0
        total = len(symbols)

        for completed, symbol in enumerate(symbols, 1):
            result = run_single_stock_daily_backtest((symbol, params, days))
            if progress_callback:
                progress_callback(completed, total, f"Completed {result['symbol']}...")
            if not result['success']:
                skipped_stocks.append({'symbol': result['symbol'], 'error': result.get('error', 'Unknown')})
                continue
            if result.get('candles'):
                all_candles[result['symbol']] = result['candles']
            tested_count += 1
            if result.get('result'):
                results.append(result['result'])
            if result.get('trade_list'):
                chart_data[result['symbol']] = {
                    'trades': result['trade_list'],
                    'visuals': self.get_visuals(result['trade_list'], params, all_candles.get(result['symbol'])),
                }

        pooled_trades: List[Dict] = []
        for _data in chart_data.values():
            pooled_trades.extend((_data or {}).get('trades') or [])
        include_costs = bool(params.get('include_costs', True)) if isinstance(params, dict) else True
        pooled = compute_stats(pooled_trades, include_costs=include_costs)
        _pf = round(pooled['profit_factor'], 2) if pooled['profit_factor'] is not None else None

        return {
            'strategy': DAILY_EMA_CROSS_ID,
            'config': {'symbols': symbols, 'days': days, 'params': params},
            'results': results,
            'totals': {
                'gross_pnl': pooled['gross_pnl'],
                'total_costs': pooled['total_costs'],
                'net_pnl': pooled['net_pnl'],
                'trades': pooled['trades'],
                'win_rate': round(pooled['win_rate'], 1),
                'stocks_tested': tested_count,
                'wins': pooled['wins'],
                'losses': pooled['losses'],
                'breakeven': pooled['breakeven'],
                'gross_profit': pooled['gross_profit'],
                'gross_loss': pooled['gross_loss'],
                'profit_factor': _pf,
                'pf': _pf,
                'expectancy': pooled['expectancy'],
                'avg_win': pooled['avg_win'],
                'avg_loss': pooled['avg_loss'],
                'max_drawdown': pooled['max_drawdown'],
                'maxdd': pooled['max_drawdown']['abs_inr'],
                'max_drawdown_pct': pooled['max_drawdown']['pct'],
                'sharpe_ratio': pooled['sharpe_ratio'],
                'exits': pooled['exits'],
                'net_pnl_pct': pooled['net_pnl_pct'],
                'stats': pooled,
            },
            'chart_data': chart_data,
            'candles': all_candles,
            'skipped_stocks': skipped_stocks,
            'run_time': datetime.now(IST).isoformat(),
        }

    def get_visuals(self, trades: List[Dict], params: Dict, candles_df=None) -> List[Dict]:
        if candles_df is None:
            return {}
        closes, _ = _chart_inputs(candles_df)
        if not closes:
            return {}
        fast_period = _int_or_default(params.get('ema_fast_period'), DEFAULTS['ema_fast_period'])
        slow_period = _int_or_default(params.get('ema_slow_period'), DEFAULTS['ema_slow_period'])
        return {
            'ema_series': [
                {'label': f'EMA {fast_period}', 'color': '#10ac84',
                 'data': _calculate_ema_sma_seed(closes, fast_period, full=True)},
                {'label': f'EMA {slow_period}', 'color': '#ee5253',
                 'data': _calculate_ema_sma_seed(closes, slow_period, full=True)},
            ]
        }
