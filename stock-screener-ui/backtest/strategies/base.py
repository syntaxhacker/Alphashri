"""
Base Strategy Class

Abstract interface for all trading strategies.
"""

import config

from ..candle_engine import (
    DEFAULT_RISK_REWARD,
    INCLUDE_TRADE_METRICS_FLAG,
    parse_risk_reward,
    resolve_adapter_sl_tp,
    resolve_sl_tp_params,
)

from abc import ABC, abstractmethod
from contextvars import ContextVar
from datetime import datetime, timezone
from typing import Dict, List, Any, Optional
from dataclasses import dataclass, asdict

IST = config.IST

# When False, multi-symbol backtests run sequentially instead of forking a process
# Pool. The API sets this False for each request: the server process is itself a
# multiprocessing spawn child (uvicorn --reload), and nesting a spawn Pool inside a
# request thread recursively spawns/hangs. CLI/tests leave it True.
PROCESS_POOL_ENABLED: ContextVar[bool] = ContextVar("backtest_process_pool", default=True)


@dataclass
class StrategyParam:
    """Configuration parameter for a strategy."""
    key: str
    label: str
    type: str  # 'number', 'select', 'boolean'
    default: Any
    min: Optional[float] = None
    max: Optional[float] = None
    step: Optional[float] = None
    options: Optional[List[str]] = None

    def to_dict(self):
        return asdict(self)


RISK_REWARD_PARAM = StrategyParam(
    key='risk_reward',
    label='Risk Reward',
    type='select',
    default=DEFAULT_RISK_REWARD,
    options=['1:1', '1:2', 'custom'],
)


def validate_risk_reward(value) -> List[str]:
    """Return validation errors for a ``risk_reward`` param (empty when valid)."""
    try:
        parse_risk_reward(value)
    except ValueError as exc:
        return [str(exc)]
    return []


class BaseStrategy(ABC):
    """Abstract base class for all trading strategies."""

    @classmethod
    @abstractmethod
    def get_name(cls) -> str:
        """Return strategy display name."""
        pass

    @classmethod
    @abstractmethod
    def get_description(cls) -> str:
        """Return strategy description."""
        pass

    @classmethod
    @abstractmethod
    def get_params(cls) -> List[StrategyParam]:
        """Return list of configurable parameters."""
        pass

    @abstractmethod
    def validate_params(self, params: Dict) -> List[str]:
        """
        Validate strategy parameters.

        Returns:
            List of error messages (empty if valid)
        """
        pass

    @abstractmethod
    def run(self, symbols: List[str], days: int, params: Dict,
            progress_callback=None) -> Dict:
        """
        Run backtest for given symbols and parameters.

        Args:
            symbols: List of stock symbols to backtest
            days: Number of days of historical data
            params: Strategy-specific parameters
            progress_callback: Optional callback for progress updates

        Returns:
            Dict with results, chart_data, and metadata
        """
        pass

    def get_visuals(self, trades: List[Dict], params: Dict) -> List[Dict]:
        """
        Return a list of chart visuals (overlays) for the given trades.
        Each overlay is a dict with type, id, label, color, levels, etc.
        """
        return []

    def get_default_params(self) -> Dict:
        """Get default parameter values."""
        return {p.key: p.default for p in self.get_params()}

    # --- Common multi-stock run execution to DRY the near-identical pool/sequential + aggregation
    # boilerplate in chaser/target/sr/orb Strategy.run() methods (addresses 20-60 line clones).
    # Subclasses call this from their run(), supplying prebuilt worker_args (to support token passing) and flags for shape.
    def run_backtests(
        self,
        symbols: List[str],
        days: int,
        params: Dict,
        run_single_func,
        worker_args: List[tuple],
        progress_callback=None,
        strategy_key: str = 'unknown',
        use_parallel: Optional[bool] = None,
        include_config: bool = True,
        include_run_time: bool = True,
        extra_result_fields: Optional[Dict] = None,
    ) -> Dict:
        """
        Executes per-symbol backtests (parallel if requested and >1 symbols), aggregates,
        builds chart_data etc. Keeps exact prior output shapes via flags.
        Pass worker_args already built (e.g. with access_token) so run_single unpacking works as before.
        """
        from multiprocessing import Pool, cpu_count

        results = []
        chart_data = {}
        all_candles = {}
        skipped_stocks = []
        # Tested means fetched + simulated: incremented on the success path
        # before the trades filter, so a zero-trade simulation counts even
        # though it appends no result; fetch failures `continue` into
        # skipped_stocks above and never reach the increment.
        tested_count = 0

        total = len(symbols)
        completed = 0
        num_workers = min(4, cpu_count() or 4, max(1, total))
        do_parallel = (
            use_parallel
            if use_parallel is not None
            else (PROCESS_POOL_ENABLED.get() and total > 1 and num_workers > 1)
        )

        if do_parallel:
            if progress_callback:
                progress_callback(0, total, f"Starting parallel backtest with {num_workers} workers...")
            with Pool(processes=num_workers) as pool:
                for result in pool.imap_unordered(run_single_func, worker_args, chunksize=2):
                    completed += 1
                    if progress_callback:
                        progress_callback(completed, total, f"Completed {result.get('symbol', '?')}...")
                    if not result.get('success', False):
                        skipped_stocks.append({'symbol': result.get('symbol'), 'error': result.get('error', 'Unknown')})
                        continue
                    if result.get('candles'):
                        all_candles[result['symbol']] = result['candles']
                    tested_count += 1
                    if result.get('result'):
                        results.append(result['result'])
                    if result.get('trade_list'):
                        chart_data[result['symbol']] = {
                            'trades': result['trade_list'],
                            'visuals': self.get_visuals(result['trade_list'], params)
                        }
        else:
            for args in worker_args:
                completed += 1
                result = run_single_func(args)
                if progress_callback:
                    progress_callback(completed, total, f"Completed {result.get('symbol', '?')}...")
                if not result.get('success', False):
                    skipped_stocks.append({'symbol': result.get('symbol'), 'error': result.get('error', 'Unknown')})
                    continue
                if result.get('candles'):
                    all_candles[result['symbol']] = result['candles']
                tested_count += 1
                if result.get('result'):
                    results.append(result['result'])
                if result.get('trade_list'):
                    chart_data[result['symbol']] = {
                        'trades': result['trade_list'],
                        'visuals': self.get_visuals(result['trade_list'], params)
                    }

        # Canonical trade-level aggregation (pinned in backtest/stats.py).
        from ..stats import compute_stats

        _include_costs = bool(params.get('include_costs', True)) if isinstance(params, dict) else True
        pooled_trades: List[Dict] = []
        per_symbol_stats: Dict[str, Dict[str, Any]] = {}
        for _sym, _data in chart_data.items():
            _sym_trades = (_data or {}).get('trades') or []
            if not _sym_trades:
                continue
            pooled_trades.extend(_sym_trades)
            per_symbol_stats[_sym] = compute_stats(_sym_trades, include_costs=_include_costs)
        pooled = compute_stats(pooled_trades, include_costs=_include_costs)

        def _pf2(value):
            return round(value, 2) if value is not None else None

        for r in results:
            s = per_symbol_stats.get(r.get('symbol'))
            if s is None:
                continue
            # Canonicalise legacy per-symbol fields from the same trade
            # list the result was built from (chart_data[symbol].trades
            # is run_single's trade_list), so per-symbol wins/losses/
            # trades/win_rate agree with pooled totals under either
            # include_costs setting — stored net_pnl may not.
            pf2 = _pf2(s['profit_factor'])
            r['wins'] = s['wins']
            r['losses'] = s['losses']
            r['breakeven'] = s['breakeven']
            r['trades'] = s['trades']
            r['win_rate'] = round(s['win_rate'], 1)
            r['gross_pnl'] = s['gross_pnl']
            r['total_costs'] = s['total_costs']
            r['net_pnl'] = s['net_pnl']
            r['pf'] = pf2
            r['profit_factor'] = pf2
            r['expectancy'] = s['expectancy']
            r['avg_win'] = s['avg_win']
            r['avg_loss'] = s['avg_loss']
            r['gross_profit'] = s['gross_profit']
            r['gross_loss'] = s['gross_loss']
            r['max_drawdown'] = s['max_drawdown']
            r['maxdd'] = s['max_drawdown']['abs_inr']
            r['max_drawdown_pct'] = s['max_drawdown']['pct']
            r['sharpe_ratio'] = s['sharpe_ratio']
            r['net_pnl_pct'] = s['net_pnl_pct']
            r['stats'] = s
            # FE BacktestResult requires tp/sl/eod counts; producers that
            # already set them (orb/sr/chaser/target) keep their values.
            # Canonical exits keys are the engine exit_reason strings:
            # TP/TARGET -> tp, SL -> sl, EOD/WEEK_END -> eod.
            _exits = s.get('exits') or {}
            r.setdefault('tp_exits', int(_exits.get('TP', 0) + _exits.get('TARGET', 0)))
            r.setdefault('sl_exits', int(_exits.get('SL', 0)))
            r.setdefault('eod_exits', int(_exits.get('EOD', 0) + _exits.get('WEEK_END', 0)))

        _totals_pf = _pf2(pooled['profit_factor'])
        out: Dict[str, Any] = {
            'strategy': strategy_key,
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
                'profit_factor': _totals_pf,
                'pf': _totals_pf,
                'expectancy': pooled['expectancy'],
                'avg_win': pooled['avg_win'],
                'avg_loss': pooled['avg_loss'],
                'max_drawdown': pooled['max_drawdown'],
                'maxdd': pooled['max_drawdown']['abs_inr'],
                'max_drawdown_pct': pooled['max_drawdown']['pct'],
                'sharpe_ratio': pooled['sharpe_ratio'],
                'exits': pooled['exits'],
                'net_pnl_pct': pooled['net_pnl_pct'],
                # Canonical pooled stats (incl. edge buckets); routes promote
                # this to response top-level `stats`.
                'stats': pooled,
            },
            'chart_data': chart_data,
            'candles': all_candles,
            'skipped_stocks': skipped_stocks,
        }
        if include_config:
            out['config'] = {
                'symbols': symbols,
                'days': days,
                'params': params,
            }
        if include_run_time:
            out['run_time'] = datetime.now().isoformat()
        if extra_result_fields:
            out.update(extra_result_fields)
        return out


def get_ist_time(ts_ns: int) -> tuple:
    """Convert nanosecond timestamp to IST time components. Shared to eliminate dup in sr_breakout/orb (and ema)."""
    ts_sec = ts_ns / 1_000_000_000
    dt_utc = datetime.fromtimestamp(ts_sec, tz=timezone.utc)
    dt_ist = dt_utc.astimezone(IST)
    return dt_ist.hour, dt_ist.minute, dt_ist.date()
