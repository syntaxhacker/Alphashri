"""
Utilities for backtest strategies.
"""
import os
from typing import Optional, Tuple

import config as root_config


def _resolve_api_key() -> Optional[str]:
    return (
        root_config.UPSTOX_API_KEY
        or os.getenv("UPSTOX_API_KEY")
        or os.getenv("UPSTOX_CLIENT_ID")
    )


def _resolve_api_secret() -> Optional[str]:
    return (
        root_config.UPSTOX_API_SECRET
        or os.getenv("UPSTOX_API_SECRET")
        or os.getenv("UPSTOX_CLIENT_SECRET")
    )


def _get_api_credentials() -> Tuple[Optional[str], Optional[str]]:
    key, secret = _resolve_api_key(), _resolve_api_secret()
    if not key or not secret:
        return None, "UPSTOX_API_KEY and UPSTOX_API_SECRET environment variables are not set"
    return key, secret


def get_upstox_client_from_db(quiet: bool = True):
    """Build a read-only client with the single analytics token attached.

    The analytics token is the only credential. API key/secret are optional
    constructor values and may legitimately be empty.
    """
    from api.upstox_token import get_upstox_token
    from upstox_trader.config_and_utils.upstox_api import UpstoxAPI

    try:
        client = UpstoxAPI(
            api_key=_resolve_api_key() or "",
            api_secret=_resolve_api_secret() or "",
            quiet=quiet,
        )
        auth = getattr(client, 'auth_handler', None)
        if auth is not None:
            auth.access_token = get_upstox_token()
        return client, None

    except Exception as e:
        return None, f"Failed to initialize Upstox client: {str(e)}"


def get_upstox_client_with_token(access_token: str, quiet: bool = True):
    """Build a read-only client from an explicit access token.

    No order/write credential is involved: the backtest only reads candles.
    """
    from upstox_trader.config_and_utils.upstox_api import UpstoxAPI

    if not access_token:
        return None, "No access token provided and no broker connection found"

    try:
        client = UpstoxAPI(
            api_key=_resolve_api_key() or "",
            api_secret=_resolve_api_secret() or "",
            quiet=quiet,
        )
        auth = getattr(client, 'auth_handler', None)
        if auth is not None:
            auth.access_token = access_token

        return client, None

    except Exception as e:
        return None, f"Failed to initialize Upstox client: {str(e)}"


# =============================================================================
# Shared helpers to DRY the duplicated run_single_stock_* logic in
# backtest/strategies/week52_chaser.py and week52_target.py (and potentially others)
# =============================================================================

from typing import Optional, Dict, Any, Tuple
from datetime import datetime, timedelta
import pandas as pd

IST = root_config.IST


def get_52w_backtest_dates(days: int) -> Tuple[str, str, int]:
    """Return (to_date, from_date, fetch_days) for data fetch."""
    today = datetime.now(IST)
    to_date = today.strftime('%Y-%m-%d')
    fetch_days = max(days + 400, 500)
    from_date = (today - timedelta(days=fetch_days)).strftime('%Y-%m-%d')
    return to_date, from_date, fetch_days


def normalize_ohlcv_utc(df: pd.DataFrame) -> pd.DataFrame:
    """Normalize raw Upstox OHLCV df to UTC index + required columns.

    Shared by the candle dispatch and the 52W wrappers.
    """
    df_copy = df[['open', 'high', 'low', 'close', 'volume']].copy()
    if not isinstance(df_copy.index, pd.DatetimeIndex):
        df_copy.index = pd.to_datetime(df_copy.index)
    if df_copy.index.tz is None:
        df_copy.index = df_copy.index.tz_localize('UTC')
    else:
        df_copy.index = df_copy.index.tz_convert('UTC')
    df_copy.sort_index(inplace=True)
    return df_copy


def filter_df_to_requested_range(df_utc: pd.DataFrame, days: int) -> Tuple[pd.DataFrame, Any]:
    """Return (df_for_backtest, cutoff_date) for the 'days' window."""
    today = datetime.now(IST)
    cutoff_date = (today - timedelta(days=days)).date()
    tz = df_utc.index.tz
    cutoff_ts = pd.Timestamp(cutoff_date, tz=tz) if tz is not None else pd.Timestamp(cutoff_date)
    df_for = df_utc[df_utc.index >= cutoff_ts]
    return df_for, cutoff_date


def filter_trades_by_cutoff(trades: list, cutoff_date: Any) -> list:
    """Filter trades whose entry_time (iso) >= cutoff in IST date."""
    if not trades:
        return trades
    filtered = []
    for t in trades:
        if t.get('entry_time'):
            try:
                entry_dt = datetime.fromisoformat(t['entry_time'].replace('Z', '+00:00'))
                if entry_dt.astimezone(IST).date() >= cutoff_date:
                    filtered.append(t)
            except Exception:
                # if parse fails keep or skip; prior code kept only parsable
                pass
    return filtered


def build_candle_data(df: pd.DataFrame) -> Dict[str, list]:
    """Build the candles dict shape expected by callers."""
    idx = df.index
    return {
        'index': [i.strftime('%Y-%m-%d') if hasattr(i, 'strftime') else str(i)[:10] for i in idx],
        'open': df['open'].tolist(),
        'high': df['high'].tolist(),
        'low': df['low'].tolist(),
        'close': df['close'].tolist(),
        'volume': df['volume'].tolist() if 'volume' in df.columns else [0] * len(df),
    }


def compute_52w_result_metrics(trades: list, include_costs: bool = True, strategy_kind: str = 'generic') -> Dict[str, Any]:
    """
    Common aggregation for the 'result' subdict + top counts.
    strategy_kind can be 'chaser' or 'target' to include appropriate exit buckets (harmless extra ok).
    """
    if not trades:
        return {}
    from .stats import compute_stats

    s = compute_stats(trades, include_costs=include_costs)
    pf = round(s['profit_factor'], 2) if s['profit_factor'] is not None else None

    res = {
        'trades': s['trades'],
        'wins': s['wins'],
        'losses': s['losses'],
        'breakeven': s['breakeven'],
        'win_rate': round(s['win_rate'], 1 if strategy_kind == 'chaser' else 2),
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
    }

    # exit buckets (both strategies emit some; include what we can detect)
    for reason, key in [('TP', 'tp_exits'), ('SL', 'sl_exits'), ('TRAILING_STOP', 'trailing_exits'), ('MAX_HOLDING', 'max_hold_exits'), ('NEW_52W_HIGH', 'new_52w_exits')]:
        cnt = s['exits'].get(reason, 0)
        if cnt or key in ('tp_exits', 'sl_exits', 'trailing_exits', 'max_hold_exits'):  # always emit common ones
            res[key] = cnt

    return res
