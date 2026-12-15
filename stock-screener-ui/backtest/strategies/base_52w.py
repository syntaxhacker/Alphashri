"""Behavior-neutral boilerplate shared by the 52W backtest strategies.

Only module bootstrap, trade-stat aggregation and the empty-result payload live
here. Entry/exit math and the per-strategy result shapes stay in the strategy
modules: chaser and target intentionally differ there.
"""

import os
import sys
from typing import Any, Dict, List, Optional


def add_project_root_to_path(module_file: str) -> str:
    """Make the project root importable for ``config`` / ``trading`` from a strategy file."""
    current_file_dir = os.path.dirname(os.path.abspath(module_file))
    backtest_dir = os.path.dirname(current_file_dir)
    ui_dir = os.path.dirname(backtest_dir)
    project_root_dir = os.path.dirname(ui_dir)
    if project_root_dir not in sys.path:
        sys.path.insert(0, project_root_dir)
    return project_root_dir


# The strategy modules call this too, but config must be importable before they
# finish evaluating their own imports.
add_project_root_to_path(__file__)

import config

IST = config.IST

# Both strategies bind their Nautilus base classes at import time; the sim shim
# installs the nautilus_trader modules before either strategy is imported.
try:
    from nautilus_trader.model import BarType, InstrumentId
    from nautilus_trader.trading.strategy import Strategy
    from nautilus_trader.config import StrategyConfig
    _NAUTILUS_AVAILABLE = True
except ImportError:
    Strategy = object  # type: ignore
    StrategyConfig = object  # type: ignore
    BarType = None  # type: ignore
    InstrumentId = None  # type: ignore
    _NAUTILUS_AVAILABLE = False

# An importable nautilus_trader whose StrategyConfig rejects kw_only
# subclassing (e.g. a partial test stub) must count as unavailable:
# otherwise the guarded *Config classes below fail module import.
if _NAUTILUS_AVAILABLE:
    try:
        class _StrategyConfigKwOnlyProbe(StrategyConfig, kw_only=True):
            pass
    except TypeError:
        _NAUTILUS_AVAILABLE = False
        StrategyConfig = object  # type: ignore
    else:
        del _StrategyConfigKwOnlyProbe

if not _NAUTILUS_AVAILABLE:
    class _SafeNautilusBase: pass
    Strategy = _SafeNautilusBase


def get_broker_access_token() -> Optional[str]:
    """Resolve the single Upstox analytics token; import stays lazy for patches."""
    from api.upstox_token import get_upstox_token

    return get_upstox_token()


def summarize_trades(trades: List[Dict], include_costs: bool) -> Dict[str, Any]:
    """Raw per-run trade stats via canonical compute_stats; legacy key set preserved.

    Canonical changes vs the former bespoke math: per-trade net is recomputed
    from gross/costs under include_costs, total_trades includes breakeven,
    and profit_factor is None (not inf) when there are profits but no losses.
    """
    from ..stats import compute_stats

    s = compute_stats(trades, include_costs=include_costs)
    return {
        'gross_pnl': s['gross_pnl'],
        'total_costs': s['total_costs'],
        'net_pnl': s['net_pnl'],
        'wins': s['wins'],
        'losses': s['losses'],
        'total_trades': s['trades'],
        'win_rate': s['win_rate'],
        'profit_factor': s['profit_factor'],
    }


def empty_backtest_result(symbol: str, df_for_backtest) -> Dict[str, Any]:
    """Shared success/no-trade payload used before and after the cutoff filter."""
    from backtest.utils import build_candle_data

    return {
        'symbol': symbol,
        'success': True,
        'trades': 0,
        'result': None,
        'candles': build_candle_data(df_for_backtest),
    }
