import argparse
from datetime import date, datetime
from tradingview_screener import Query, Column
from rich.console import Console
from rich.table import Table
import numpy as np
import pandas as pd
import time
import sys
import os
from pathlib import Path

# Add path to import utils modules
sys.path.append(os.path.join(os.path.dirname(__file__), '..'))
from utils.tv_utils import clean_and_deduplicate, format_change, format_rsi

console = Console()

# Bound lazily by _resolve_tv_scanner_data(); the placeholder keeps
# `import trending_upside` working before stock-screener-ui is on sys.path.
TvCookiesUnavailable = None
_TV_GET_SCANNER_DATA = None


def _resolve_tv_scanner_data():
    """Return api.tv.get_scanner_data, inserting the sibling app dir if needed."""
    global TvCookiesUnavailable, _TV_GET_SCANNER_DATA
    try:
        from api.tv import get_scanner_data, TvCookiesUnavailable as _exc
    except ImportError:
        sibling = Path(__file__).resolve().parent.parent / "stock-screener-ui"
        if str(sibling) not in sys.path:
            sys.path.insert(0, str(sibling))
        from api.tv import get_scanner_data, TvCookiesUnavailable as _exc
    TvCookiesUnavailable = _exc
    _TV_GET_SCANNER_DATA = get_scanner_data
    return _TV_GET_SCANNER_DATA


def _tv_scanner_data(query):
    """Execute a Query through api.tv (cookies required; never anonymous)."""
    return _resolve_tv_scanner_data()(query)

SCREENER_PROFILES = {
    'price_surge': {
        'label': 'Price Surge',
        'description': 'Stocks with abnormal daily price surges (+5% to +40%+)',
        'indicators': ['Day Change', 'Volume'],
        'columns': ['symbol', 'score', 'day_change', 'volume_m', 'rsi', 'volume_surge', 'sector'],
        'default_sort': {'column': 'day_change', 'direction': 'desc'},
        'query': {
            'select': [
                'name', 'close', 'change', 'volume',
                'RSI', 'ADX', 'market_cap_basic', 'sector',
                'relative_volume_10d_calc', 'ATR', 'price_52_week_high',
            ],
            'filters': [
                Column('close') >= 10,
                Column('volume') > 100_000,
                Column('market_cap_basic') >= 5_000_000_000,
            ],
            'order_by': ('change', False),
        },
    },
    'trending': {
        'label': 'Trending',
        'description': 'Balanced trend + momentum candidates',
        'indicators': ['52W High'],
        'columns': ['symbol', 'score', 'touched_52w', 'tv_price', 'upstox_price', 'day_change', 'to_52w_high', 'recent_return_5d', 'perf_w', 'sector'],
        'default_sort': {'column': 'to_52w_high', 'direction': 'asc'},
        'query': {
            'select': [
                'name', 'close', 'change', 'volume',
                'RSI', 'ADX', 'EMA20', 'EMA50', 'Mom',
                'relative_volume_10d_calc', 'sector', 'market_cap_basic',
                'price_52_week_high', 'Perf.W', 'Volatility.D',
                'return_on_equity', 'debt_to_equity',
                'MACD.macd', 'MACD.signal', 'Perf.1M', 'earnings_release_next_date',
                'ATR',
            ],
            'filters': [
                Column('close') > 20,
                Column('close') > Column('EMA20'),
                Column('EMA20') > Column('EMA50'),
                Column('RSI') > 50,
                Column('ADX') > 20,
                Column('relative_volume_10d_calc') > 0.5,
                Column('market_cap_basic') > 50_000_000_000,
                Column('return_on_equity') > 10,
            ],
            'order_by': ('Mom', False),
        },
    },
    'high_momentum': {
        'label': 'High Momentum',
        'description': 'Momentum scanner logic (RSI/MACD/volume)',
        'indicators': ['RSI', 'MACD', 'Volume'],
        'columns': ['symbol', 'score', 'rsi', 'day_change', 'volume_m', 'recent_return_5d', 'perf_w', 'sector'],
        'default_sort': {'column': 'score', 'direction': 'desc'},
        'query': {
            'select': [
                'name', 'close', 'high', 'low', 'change', 'volume',
                'RSI', 'RSI[1]', 'MACD.macd', 'MACD.signal',
                'sector', 'description', 'update_mode', 'market_cap_basic',
                'price_52_week_high', 'Perf.W', 'ATR', 'ADX', 'relative_volume_10d_calc',
            ],
            'filters': [
                Column('close') >= 10,
                Column('market_cap_basic') >= 10_000_000_000,
                Column('volume') > 500_000,
                Column('RSI').between(50, 80),
                Column('change') >= -5,
            ],
            'order_by': ('RSI', False),
        },
    },
    'buyer_interest': {
        'label': 'Buyer Interest',
        'description': 'Wick close + volume surge buyer pressure',
        'indicators': ['Wick%', 'Volume Surge'],
        'columns': ['symbol', 'score', 'wick_close_pct', 'volume_surge', 'rsi', 'day_change', 'volume_m', 'sector'],
        'default_sort': {'column': 'wick_close_pct', 'direction': 'desc'},
        'query': {
            'select': [
                'name', 'close', 'open', 'high', 'low', 'change', 'volume',
                'RSI', 'ADX', 'relative_volume_10d_calc',
                'sector', 'market_cap_basic', 'price_52_week_high',
                'Perf.W', 'ATR',
            ],
            'filters': [
                Column('market_cap_basic') >= 10_000_000_000,
                Column('volume') > 100_000,
                Column('close') > 10,
                Column('RSI') > 40,
            ],
            'order_by': ('volume', False),
        },
    },
    'buyer_interest_enhanced': {
        'label': 'Buyer Interest+',
        'description': 'Enhanced buyer/seller pattern setup',
        'indicators': ['Wick%', 'Volume Surge', 'Score'],
        'columns': ['symbol', 'score', 'rsi', 'wick_close_pct', 'volume_surge', 'adx', 'day_change', 'sector'],
        'default_sort': {'column': 'score', 'direction': 'desc'},
        'query': {
            'select': [
                'name', 'close', 'open', 'high', 'low', 'change', 'volume',
                'gap', 'RSI', 'ADX', 'relative_volume_10d_calc', 'Volatility.D',
                'sector', 'market_cap_basic', 'price_52_week_high',
                'Perf.W', 'ATR',
            ],
            'filters': [
                Column('market_cap_basic') >= 10_000_000_000,
                Column('volume') > 150_000,
                Column('close') > 10,
            ],
            'order_by': ('relative_volume_10d_calc', False),
        },
    },
    'volatility_trend': {
        'label': 'Volatility Trend',
        'description': 'Volatility with trend confirmation',
        'indicators': ['ATR', 'RSI', 'ADX', 'Trend'],
        'columns': ['symbol', 'score', 'atr_pct', 'rsi', 'adx', 'day_change', 'perf_w', 'sector'],
        'default_sort': {'column': 'atr_pct', 'direction': 'desc'},
        'query': {
            'select': [
                'name', 'close', 'change', 'volume',
                'RSI', 'ADX', 'Volatility.D', 'ATR', 'Perf.W',
                'relative_volume_10d_calc', 'sector', 'market_cap_basic',
                'price_52_week_high',
            ],
            'filters': [
                Column('market_cap_basic') >= 10_000_000_000,
                Column('volume') > 200_000,
                Column('close') > 10,
                Column('Volatility.D') > 1.0,
            ],
            'order_by': ('Volatility.D', False),
        },
    },
    'nifty50_activity': {
        'label': 'Nifty50 Activity',
        'description': 'Nifty-style activity scoring',
        'indicators': ['Interest Score'],
        'columns': ['symbol', 'score', 'interest_score', 'day_change', 'volume_m', 'market_cap_b', 'sector'],
        'default_sort': {'column': 'score', 'direction': 'desc'},
        'query': {
            'select': [
                'name', 'close', 'change', 'volume',
                'RSI', 'ADX', 'market_cap_basic', 'sector',
                'price_52_week_high', 'Perf.W', 'ATR', 'relative_volume_10d_calc',
            ],
            'filters': [
                Column('market_cap_basic') >= 10_000_000_000,
                Column('close') > 20,
            ],
            'order_by': ('market_cap_basic', False),
            'limit': 80,
        },
    },
    '52w_high': {
        'label': '52W High',
        'description': 'Upstox 52-week range (recommended)',
        'indicators': ['52W High', '52W Gap %'],
        'columns': [
            'symbol', 'score', 'touched_52w', 'tv_price', 'upstox_price', 'day_change',
            'to_52w_high', 'high_52w', 'low_52w', 'days_ago', 'sector',
        ],
        'default_sort': {'column': 'to_52w_high', 'direction': 'asc'},
        'query': {
            'select': ['name', 'close'],
            'filters': [],
            'order_by': ('volume', False),
        },
    },
    '52w_low': {
        'label': '52W Low',
        'description': 'Upstox 52-week low range',
        'indicators': ['52W Low', '52W Low Gap %'],
        'columns': [
            'symbol', 'score', 'touched_52w', 'tv_price', 'upstox_price', 'day_change',
            'from_52w_low_pct', 'low_52w', 'high_52w', 'days_ago', 'sector',
        ],
        'default_sort': {'column': 'from_52w_low_pct', 'direction': 'asc'},
        'query': {
            'select': ['name', 'close'],
            'filters': [],
            'order_by': ('volume', False),
        },
    },
    'near_52w_breakout': {
        'label': 'Near 52W',
        'description': '52-week high breakout candidate logic',
        'indicators': ['52W Gap %'],
        'columns': ['symbol', 'score', 'rsi', 'adx', 'day_change', 'to_52w_high', 'recent_return_5d', 'perf_w', 'sector'],
        'default_sort': {'column': 'to_52w_high', 'direction': 'asc'},
        'query': {
            'select': [
                'name', 'close', 'high', 'low', 'change', 'volume',
                'price_52_week_high', 'price_52_week_low', 'market_cap_basic',
                'RSI', 'sector', 'description', 'update_mode',
                'average_volume_10d_calc', 'SMA50', 'SMA200', 'Perf.W', 'ATR', 'ADX',
            ],
            'filters': [
                Column('close') >= 10,
                Column('market_cap_basic') >= 10_000_000_000,
                Column('volume') > 1_000_000,
                Column('RSI').between(45, 85),
                Column('change') >= 0.5,
                Column('close') > Column('SMA50'),
                Column('SMA50') > Column('SMA200'),
            ],
            'order_by': ('RSI', False),
        },
    },
    'touched_52w_high': {
        'label': 'Touched 52W',
        'description': 'Stocks that recently touched 52-week high',
        'indicators': ['52W High', 'Days Ago'],
        'columns': ['symbol', 'rsi', 'adx', 'day_change', 'recent_return_5d', 'high_52w', 'days_ago', 'perf_w', 'volume_m'],
        'default_sort': {'column': 'days_ago', 'direction': 'asc'},
        'query': {
            'select': [
                'name', 'close', 'high', 'low', 'change', 'volume',
                'price_52_week_high', 'price_52_week_low', 'market_cap_basic',
                'RSI', 'sector', 'description', 'update_mode',
                'average_volume_10d_calc', 'SMA50', 'SMA200', 'Perf.W', 'ATR', 'ADX',
                'Perf.1M', 'Perf.3M',
            ],
            'filters': [
                Column('close') >= 10,
                Column('market_cap_basic') >= 10_000_000_000,
                Column('volume') > 1_000_000,
                Column('price_52_week_high') > 0,
                Column('close').above_pct('price_52_week_high', 0.98),
            ],
            'order_by': ('volume', False),
        },
    },
    'rsi_reversal': {
        'label': 'RSI Reversal',
        'description': 'Oversold/overbought reversal logic',
        'indicators': ['RSI', 'Stochastic'],
        'columns': ['symbol', 'score', 'rsi', 'stoch_k', 'day_change', 'volume_m', 'sector'],
        'default_sort': {'column': 'score', 'direction': 'desc'},
        'query': {
            'select': [
                'name', 'close', 'change', 'volume', 'RSI', 'Stoch.K', 'Stoch.D',
                'market_cap_basic', 'sector', 'price_52_week_high', 'Perf.W', 'ATR', 'ADX',
            ],
            'filters': [
                Column('market_cap_basic') >= 10_000_000_000,
                Column('volume') > 100_000,
                Column('close') > 20,
            ],
            'order_by': ('volume', False),
        },
    },
    'market_open_gap': {
        'label': 'Gap Open',
        'description': 'Market open gap scanner logic',
        'indicators': ['Gap%', 'Volume'],
        'columns': ['symbol', 'score', 'gap_pct', 'premarket_change', 'day_change', 'volume_m', 'sector'],
        'default_sort': {'column': 'gap_pct', 'direction': 'desc'},
        'query': {
            'select': [
                'name', 'close', 'open', 'gap', 'volume', 'premarket_change',
                'change', 'change_abs', 'market_cap_basic',
                'sector', 'price_52_week_high', 'Perf.W', 'ATR', 'ADX', 'relative_volume_10d_calc',
            ],
            'filters': [
                Column('volume') > 10_000,
                Column('open') > 10,
                Column('market_cap_basic') >= 10_000_000_000,
            ],
            'order_by': ('volume', False),
        },
    },
    'nifty_movers': {
        'label': 'Nifty Movers',
        'description': 'Weighted impact (market-cap × move) logic',
        'indicators': ['Impact Score', 'Market Cap'],
        'columns': ['symbol', 'score', 'impact_score', 'day_change', 'market_cap_b', 'volume_m', 'sector'],
        'default_sort': {'column': 'impact_score', 'direction': 'desc'},
        'query': {
            'select': [
                'name', 'close', 'change', 'market_cap_basic', 'volume',
                'description', 'sector', 'price_52_week_high', 'Perf.W', 'ATR', 'ADX',
            ],
            'filters': [
                Column('market_cap_basic') >= 10_000_000_000,
                Column('close') > 20,
            ],
            'order_by': ('market_cap_basic', False),
        },
    },
    'intraday_5m': {
        'label': '5-Min Movers',
        'description': 'Stocks with biggest price move in last 5 minutes',
        'indicators': ['5-min Move', 'Volume'],
        'columns': ['symbol', 'score', 'move_5m', 'volume_surge', 'rsi', 'day_change', 'volume_m', 'sector'],
        'default_sort': {'column': 'move_5m', 'direction': 'desc'},
        'query': {
            'select': [
                'name', 'close', 'change', 'volume',
                'RSI', 'ADX', 'market_cap_basic', 'sector',
                'relative_volume_10d_calc', 'ATR',
            ],
            'filters': [
                Column('market_cap_basic') >= 10_000_000_000,
                Column('volume') > 500_000,
                Column('close') > 20,
                Column('relative_volume_10d_calc') > 0.5,
            ],
            'order_by': ('volume', False),
        },
    },
    'intraday_10m': {
        'label': '10-Min Movers',
        'description': 'Stocks with biggest price move in last 10 minutes',
        'indicators': ['10-min Move', 'Volume'],
        'columns': ['symbol', 'score', 'move_10m', 'volume_surge', 'rsi', 'day_change', 'volume_m', 'sector'],
        'default_sort': {'column': 'move_10m', 'direction': 'desc'},
        'query': {
            'select': [
                'name', 'close', 'change', 'volume',
                'RSI', 'ADX', 'market_cap_basic', 'sector',
                'relative_volume_10d_calc', 'ATR',
            ],
            'filters': [
                Column('market_cap_basic') >= 10_000_000_000,
                Column('volume') > 500_000,
                Column('close') > 20,
                Column('relative_volume_10d_calc') > 0.5,
            ],
            'order_by': ('volume', False),
        },
    },
    'intraday_15m': {
        'label': '15-Min Movers',
        'description': 'Stocks with biggest price move in last 15 minutes',
        'indicators': ['15-min Move', 'Volume'],
        'columns': ['symbol', 'score', 'move_15m', 'volume_surge', 'rsi', 'day_change', 'volume_m', 'sector'],
        'default_sort': {'column': 'move_15m', 'direction': 'desc'},
        'query': {
            'select': [
                'name', 'close', 'change', 'volume',
                'RSI', 'ADX', 'market_cap_basic', 'sector',
                'relative_volume_10d_calc', 'ATR',
            ],
            'filters': [
                Column('market_cap_basic') >= 10_000_000_000,
                Column('volume') > 500_000,
                Column('close') > 20,
                Column('relative_volume_10d_calc') > 0.5,
            ],
            'order_by': ('volume', False),
        },
    },
    'undervalued': {
        'label': 'Undervalued',
        'description': 'Financially undervalued stocks (low P/E, P/B, strong ROE, low debt)',
        'indicators': ['P/E', 'P/B', 'ROE', 'D/E'],
        'columns': ['symbol', 'score', 'pe', 'pb', 'roe', 'de', 'close', 'day_change', 'mcap_cr', 'div_yield', 'sector'],
        'default_sort': {'column': 'score', 'direction': 'desc'},
        'query': {
            'select': [
                'name', 'close', 'volume', 'market_cap_basic', 'sector',
                'price_earnings_ttm',
                'price_book_ratio',
                'return_on_equity',
                'debt_to_equity',
                'dividend_yield_recent',
            ],
            'filters': [
                Column('close') > 20,
                Column('volume') > 100_000,
                Column('market_cap_basic') > 1_000_000_000,
                Column('price_earnings_ttm').between(3, 25),
                Column('price_book_ratio') < 5,
                Column('return_on_equity') > 6,
                Column('debt_to_equity') < 2,
            ],
            'order_by': ('price_earnings_ttm', True),
        },
    },
}


def get_screener_profiles():
    return [
        {
            'id': key,
            'label': value['label'],
            'description': value['description'],
            'indicators': value.get('indicators', []),
            'columns': value.get('columns', []),
            'default_sort': value.get('default_sort', {}),
        }
        for key, value in SCREENER_PROFILES.items()
    ]


def _safe_float(row, key, default=0.0):
    try:
        val = row.get(key, default)
        if pd.isna(val):
            return float(default)
        return float(val)
    except Exception:
        return float(default)


def _numeric_col(df, key, default):
    """Vectorised ``_safe_float``: numeric column with a per-element fallback.

    Mirrors ``_safe_float`` exactly: missing columns, NaN and values ``float()``
    rejects (e.g. strings, ``None``, Timestamps) all fall back to ``default``.
    Datetime-like values are masked out because ``pd.to_numeric`` would
    otherwise turn them into epoch numbers, which ``float()`` never does.
    """
    if key not in df.columns:
        return pd.Series(float(default), index=df.index, dtype='float64')

    col = df[key]
    if pd.api.types.is_datetime64_any_dtype(col):
        values = pd.Series(np.nan, index=df.index, dtype='float64')
    else:
        values = pd.to_numeric(col, errors='coerce')
        if col.dtype == object:
            datetime_like = col.map(lambda v: isinstance(v, (pd.Timestamp, datetime, date)))
            values = values.mask(datetime_like)
    return values.fillna(float(default)).astype(float)


def _build_query(query_config, limit):
    fetch_limit = query_config.get('limit', max(limit * 4, 120))
    q = Query().select(*query_config['select'])
    q = q.set_markets('india')
    if query_config.get('filters'):
        q = q.where(*query_config['filters'])
    order_col, order_asc = query_config.get('order_by', ('volume', False))
    q = q.order_by(order_col, ascending=order_asc)
    q = q.limit(fetch_limit)
    return q


def _query_by_profile(profile, limit):
    config = SCREENER_PROFILES.get(profile)
    if config is None:
        config = SCREENER_PROFILES['trending']
    return _build_query(config['query'], limit)


def _score_trending(df):
    df['dist_52w'] = ((df['price_52_week_high'] - df['close']) / df['price_52_week_high']) * 100

    rsi = _numeric_col(df, 'RSI', 50)
    adx = _numeric_col(df, 'ADX', 20)
    rvol = _numeric_col(df, 'relative_volume_10d_calc', 0.5)
    dist = _numeric_col(df, 'dist_52w', 10)

    score = pd.Series(0, index=df.index, dtype='int64')
    score += np.select(
        [(rsi >= 50) & (rsi <= 70), (rsi > 70) & (rsi <= 80)],
        [30, 25],
        default=10,
    )
    score += np.select(
        [adx > 30, adx > 25, adx > 20],
        [20, 15, 10],
        default=0,
    )
    score += np.select(
        [rvol > 2.0, rvol > 1.5],
        [20, 15],
        default=10,
    )
    score += np.select(
        [dist < 2, dist < 5, dist < 10],
        [30, 25, 15],
        default=5,
    )
    score += 10 * (_numeric_col(df, 'MACD.macd', 0) > _numeric_col(df, 'MACD.signal', 0)).astype(int)
    score += 10 * (_numeric_col(df, 'Perf.1M', 0) > 5).astype(int)

    days_to_earnings = (_numeric_col(df, 'earnings_release_next_date', 0) - time.time()) / 86400
    score -= 50 * ((days_to_earnings >= 0) & (days_to_earnings < 3)).astype(int)

    df['swing_score'] = score
    return df.sort_values('swing_score', ascending=False)


def _score_high_momentum(df):
    rsi = _numeric_col(df, 'RSI', 50)
    rsi_prev = _numeric_col(df, 'RSI[1]', np.nan).fillna(rsi)
    macd = _numeric_col(df, 'MACD.macd', 0)
    signal = _numeric_col(df, 'MACD.signal', 0)
    change = _numeric_col(df, 'change', 0)
    vol_m = _numeric_col(df, 'volume', 0) / 1_000_000

    score = pd.Series(0, index=df.index, dtype='int64')
    score += np.select(
        [rsi > 70, rsi > 60, rsi > 50, rsi > 40],
        [20, 15, 10, 5],
        default=0,
    )
    score += np.select(
        [(macd > signal) & (macd > 0), macd > signal],
        [15, 10],
        default=0,
    )
    score += np.select(
        [(rsi > rsi_prev) & (rsi > 50), rsi > 50],
        [10, 5],
        default=0,
    )
    score += np.select(
        [vol_m > 10, vol_m > 5, vol_m > 2, vol_m > 1],
        [15, 12, 8, 4],
        default=0,
    )
    score += 5 * (change > 0).astype(int)
    score += np.select(
        [(rsi >= 55) & (rsi <= 70), (rsi >= 50) & (rsi <= 75), rsi > 75],
        [10, 5, -5],
        default=0,
    )
    abs_change = change.abs()
    score += np.select(
        [abs_change < 3, abs_change > 8],
        [5, -5],
        default=0,
    )

    df['swing_score'] = (score + 10).clip(upper=100)
    return df.sort_values(['swing_score', 'RSI'], ascending=[False, False])


def _score_buyer_interest(df):
    out = df.copy()
    day_range = (out['high'] - out['low']).replace(0, pd.NA)
    out['wick_close_pct'] = (((out['close'] - out['low']) / day_range) * 100).fillna(50).clip(0, 100)
    out['volume_surge'] = out['relative_volume_10d_calc'].fillna(1).clip(lower=0)
    out = out[out['wick_close_pct'] >= 60].copy()
    if out.empty:
        return out

    out['swing_score'] = (
        (out['wick_close_pct'] * 0.55)
        + (out['volume_surge'].clip(upper=5) * 12)
        + (out['ADX'].fillna(20).clip(lower=0, upper=50) * 0.5)
        + (out['change'].fillna(0).clip(lower=-10, upper=10) * 1.2)
    ).clip(lower=0, upper=99)
    return out.sort_values(['swing_score', 'wick_close_pct', 'volume'], ascending=[False, False, False])


def _score_buyer_interest_enhanced(df):
    out = _score_buyer_interest(df)
    if out.empty:
        return out

    body = (out['close'] - out['open']).abs()
    rng = (out['high'] - out['low']).replace(0, pd.NA)
    out['body_pct'] = ((body / rng) * 100).fillna(20)
    out['upper_shadow_pct'] = ((out['high'] - out[['open', 'close']].max(axis=1)) / rng * 100).fillna(0)
    out['pattern_signal'] = 'NEUTRAL'
    out.loc[(out['body_pct'] >= 55) & (out['wick_close_pct'] >= 75), 'pattern_signal'] = 'STRONG_BULL'
    out.loc[(out['upper_shadow_pct'] >= 40) & (out['wick_close_pct'] <= 35), 'pattern_signal'] = 'STRONG_BEAR'
    out['swing_score'] += out['pattern_signal'].map({'STRONG_BULL': 15, 'STRONG_BEAR': -8, 'NEUTRAL': 0}).fillna(0)
    gap_series = out['gap'] if 'gap' in out.columns else pd.Series([0] * len(out), index=out.index)
    out['swing_score'] += (gap_series.fillna(0).abs().clip(upper=5) * 1.5)
    out['swing_score'] = out['swing_score'].clip(lower=0, upper=99)
    return out.sort_values(['swing_score', 'wick_close_pct', 'volume'], ascending=[False, False, False])


def _score_volatility_trend(df):
    out = df.copy()
    out['volatility_d'] = out['Volatility.D'].fillna(0)
    out['volume_surge'] = out['relative_volume_10d_calc'].fillna(1).clip(lower=0)
    out['trend_bias'] = ((out['ADX'].fillna(0) >= 20).astype(int) + (out['RSI'].fillna(50) >= 50).astype(int))
    out = out[(out['volatility_d'] >= 1.5) & (out['trend_bias'] >= 1)].copy()
    if out.empty:
        return out
    out['swing_score'] = (
        out['volatility_d'].clip(upper=12) * 7
        + out['ADX'].fillna(0).clip(upper=45) * 0.9
        + out['volume_surge'].clip(upper=5) * 6
        + out['Perf.W'].fillna(0).clip(lower=-20, upper=20) * 0.8
    ).clip(lower=0, upper=99)
    return out.sort_values(['swing_score', 'volatility_d'], ascending=[False, False])


def _score_nifty50_activity(df):
    out = df.copy()
    out = out.sort_values('market_cap_basic', ascending=False).head(50).copy()
    out['volume_m'] = out['volume'].fillna(0) / 1_000_000
    out['volume_surge'] = out['relative_volume_10d_calc'].fillna(1).clip(lower=0)
    out['interest_score'] = 0
    out.loc[out['volume_surge'] >= 2.0, 'interest_score'] += 100
    out.loc[out['volume_surge'] >= 1.2, 'interest_score'] += 20
    out.loc[(out['RSI'].fillna(50) >= 65) | (out['RSI'].fillna(50) <= 35), 'interest_score'] += 10
    out.loc[out['ADX'].fillna(0) >= 25, 'interest_score'] += 10
    out['swing_score'] = (
        out['interest_score']
        + out['change'].fillna(0).abs().clip(upper=8) * 3
        + out['volume_m'].clip(upper=20) * 1.2
    ).clip(lower=0, upper=99)
    return out.sort_values(['swing_score', 'market_cap_basic'], ascending=[False, False])


def _score_near_52w_breakout(df):
    out = df.copy()
    out['distance_to_high_pct'] = ((out['price_52_week_high'] - out['close']) / out['price_52_week_high']) * 100
    out = out[out['distance_to_high_pct'] <= 10].copy()
    if out.empty:
        return out

    out['volume_in_millions'] = (out['volume'] / 1_000_000).round(2)
    out['market_cap_billions'] = (out['market_cap_basic'] / 1_000_000_000).round(2)
    out['average_volume_10d_calc'] = out['average_volume_10d_calc'].fillna(out['volume'])
    out['rvol'] = (out['volume'] / out['average_volume_10d_calc']).round(2)
    out['swing_score'] = 0
    out.loc[out['distance_to_high_pct'] <= 3, 'swing_score'] += 50
    out['swing_score'] += (out['volume_in_millions'] * 2).astype(int)
    out.loc[out['rvol'] > 1.5, 'swing_score'] += 25
    out.loc[out['rvol'] > 2.0, 'swing_score'] += 15
    out['swing_score'] += (out['market_cap_billions'] * 3).astype(int)
    out.loc[out['RSI'] >= 60, 'swing_score'] += 30
    out.loc[out['change'] >= 2, 'swing_score'] += 20
    out['dist_52w'] = out['distance_to_high_pct']
    return out.sort_values(['swing_score', 'distance_to_high_pct'], ascending=[False, True])


def _score_rsi_reversal(df):
    bullish = df[(df['RSI'] < 35) & (df['Stoch.K'] < 25) & (df['change'] > 0)].copy()
    bearish = df[(df['RSI'] > 65) & (df['Stoch.K'] > 75) & (df['change'] < 0)].copy()
    if not bullish.empty:
        bullish['reversal_signal'] = 'BULLISH'
    if not bearish.empty:
        bearish['reversal_signal'] = 'BEARISH'
    out = pd.concat([bullish, bearish], ignore_index=True)
    if out.empty:
        return out
    out['dist_52w'] = ((out['price_52_week_high'] - out['close']) / out['price_52_week_high']) * 100
    out['swing_score'] = (
        (100 - (out['RSI'] - 50).abs() * 1.2)
        + out['change'].abs() * 2
    ).clip(lower=40, upper=95)
    return out.sort_values(['swing_score', 'volume'], ascending=[False, False])


def _score_market_open_gap(df):
    out = df.copy()
    out = out[out['gap'].abs() >= 1.0].copy()
    if out.empty:
        return out
    out['abs_gap'] = out['gap'].abs()
    out['dist_52w'] = ((out['price_52_week_high'] - out['close']) / out['price_52_week_high']) * 100
    out['swing_score'] = (
        out['abs_gap'] * 15
        + out['volume'].clip(lower=0) / 1_000_000
        + out['relative_volume_10d_calc'].fillna(1) * 8
    ).clip(upper=99)
    return out.sort_values(['abs_gap', 'volume'], ascending=[False, False])


def _score_nifty_movers(df):
    out = df.copy()
    out['market_cap_B'] = out['market_cap_basic'] / 1_000_000_000
    out['impact_score'] = (out['market_cap_basic'] * out['change']) / 100_000_000_000
    out['abs_impact'] = out['impact_score'].abs()
    out['dist_52w'] = ((out['price_52_week_high'] - out['close']) / out['price_52_week_high']) * 100
    out['swing_score'] = (out['abs_impact'] * 12).clip(lower=10, upper=99)
    return out.sort_values(['abs_impact', 'market_cap_basic'], ascending=[False, False])


def _normalize_for_verifier(df):
    if df.empty:
        return df

    out = df.copy()
    defaults = {
        'sector': '-',
        'price_52_week_high': out['close'] * 1.1,
        'ADX': out.get('RSI', pd.Series([25] * len(out), index=out.index)).fillna(25) * 0.5,
        'ATR': out['close'] * 0.012,
        'Perf.W': out.get('change', pd.Series([0] * len(out), index=out.index)).fillna(0),
        'change': out.get('change', pd.Series([0] * len(out), index=out.index)).fillna(0),
    }
    for key, val in defaults.items():
        if key not in out.columns:
            out[key] = val
        out[key] = out[key].fillna(val)
    return out


def _score_intraday_momentum(df):
    """Score for intraday momentum - base scoring, actual momentum calculated via API."""
    out = df.copy()
    out['volume_m'] = out['volume'].fillna(0) / 1_000_000
    out['volume_surge'] = out['relative_volume_10d_calc'].fillna(1).clip(lower=0)
    # Base score from TradingView data; real momentum calculated in API server
    out['swing_score'] = (
        out['volume_surge'].clip(upper=5) * 10
        + out['change'].fillna(0).abs().clip(upper=10) * 3
        + out['volume_m'].clip(upper=50) * 0.5
    ).clip(lower=0, upper=50).astype(int)
    return out.sort_values(['swing_score', 'volume'], ascending=[False, False])


def _score_undervalued(df):
    """Score stocks by value metrics — low P/E, P/B, strong ROE, low debt."""
    pe = _numeric_col(df, 'price_earnings_ttm', 25)
    pb = _numeric_col(df, 'price_book_ratio', 3)
    roe = _numeric_col(df, 'return_on_equity', 0)
    de = _numeric_col(df, 'debt_to_equity', 1)
    dy = _numeric_col(df, 'dividend_yield_recent', 0)
    df['value_score'] = (
        (25 - pe.clip(upper=25)).clip(lower=0) * 0.30 +
        (4 - pb.clip(upper=4)).clip(lower=0) * 0.20 +
        roe.clip(lower=0).clip(upper=40) * 0.25 +
        (2 - de.clip(upper=2)).clip(lower=0) * 0.15 +
        dy.clip(lower=0).clip(upper=10) * 0.10
    )
    return df.sort_values('value_score', ascending=False)

def _score_price_surge(df):
    out = df.copy()
    out['volume_m'] = out['volume'].fillna(0) / 1_000_000
    out['volume_surge'] = out['relative_volume_10d_calc'].fillna(1).clip(lower=0)
    change_abs = out['change'].fillna(0).abs()
    out['swing_score'] = (
        change_abs.clip(upper=40) * 10
        + out['volume_surge'].clip(upper=5) * 8
        + out['volume_m'].clip(upper=100) * 0.3
    ).clip(lower=0, upper=99).astype(int)
    return out.sort_values(['change', 'volume'], ascending=[False, False])


def _score_by_profile(df, profile):
    if profile == 'price_surge':
        return _score_price_surge(df)
    if profile in ('intraday_momentum', 'intraday_5m', 'intraday_10m', 'intraday_15m'):
        return _score_intraday_momentum(df)
    if profile == 'high_momentum':
        return _score_high_momentum(df)
    if profile == 'buyer_interest':
        return _score_buyer_interest(df)
    if profile == 'buyer_interest_enhanced':
        return _score_buyer_interest_enhanced(df)
    if profile == 'volatility_trend':
        return _score_volatility_trend(df)
    if profile == 'nifty50_activity':
        return _score_nifty50_activity(df)
    if profile == 'near_52w_breakout':
        return _score_near_52w_breakout(df)
    if profile == 'rsi_reversal':
        return _score_rsi_reversal(df)
    if profile == 'market_open_gap':
        return _score_market_open_gap(df)
    if profile == 'nifty_movers':
        return _score_nifty_movers(df)
    if profile == 'undervalued':
        return _score_undervalued(df)
    return _score_trending(df)


def fetch_trending_stocks(limit=50, profile='trending'):
    """Unified query engine for all screener profiles."""
    _resolve_tv_scanner_data()
    try:
        profile = profile if profile in SCREENER_PROFILES else 'trending'
        query = _query_by_profile(profile, limit)
        _, df = _tv_scanner_data(query)
        if df.empty:
            return df

        df = clean_and_deduplicate(df)
        df = _score_by_profile(df, profile)
        if df.empty:
            return df

        df = _normalize_for_verifier(df)
        return df.head(limit)
    except TvCookiesUnavailable:
        raise
    except Exception as e:
        console.print(f"[red]Error fetching data: {e}[/red]")
        return pd.DataFrame()


def fetch_intraday_snapshot(limit=120, min_cap=50_000_000_000, min_rvol=0.5, min_price=20):
    """Fetch a single intraday snapshot for India stocks."""
    _resolve_tv_scanner_data()
    try:
        query = (
            Query()
            .select(
                'name', 'close', 'change', 'volume',
                'RSI', 'ADX', 'relative_volume_10d_calc',
                'sector', 'market_cap_basic'
            )
            .set_markets('india')
            .where(
                Column('market_cap_basic') > min_cap,
                Column('relative_volume_10d_calc') > min_rvol,
                Column('close') > min_price
            )
            .order_by('volume', ascending=False)
            .limit(limit)
        )

        _, df = _tv_scanner_data(query)
        if df.empty:
            return df
        return clean_and_deduplicate(df)
    except TvCookiesUnavailable:
        raise
    except Exception as e:
        console.print(f"[red]Error fetching intraday snapshot: {e}[/red]")
        return pd.DataFrame()


def scan_intraday_3m(limit=120, lookback_seconds=180, min_move=0.2):
    """Compare two snapshots to find top 3-minute upside momentum stocks."""
    snap_1 = fetch_intraday_snapshot(limit=limit)
    if snap_1.empty:
        return pd.DataFrame()

    console.print(
        f"[dim]Captured baseline snapshot for {len(snap_1)} stocks. "
        f"Waiting {lookback_seconds}s for 3-minute momentum window...[/dim]"
    )
    time.sleep(lookback_seconds)

    snap_2 = fetch_intraday_snapshot(limit=limit)
    if snap_2.empty:
        return pd.DataFrame()

    merged = snap_1[['name', 'close', 'volume']].rename(
        columns={'close': 'close_t0', 'volume': 'volume_t0'}
    ).merge(
        snap_2,
        on='name',
        how='inner'
    )

    if merged.empty:
        return merged

    merged['move_3m_pct'] = ((merged['close'] - merged['close_t0']) / merged['close_t0']) * 100
    merged['vol_delta'] = merged['volume'] - merged['volume_t0']
    merged = merged[merged['move_3m_pct'] >= min_move].copy()

    if merged.empty:
        return merged

    merged['momentum_score'] = (
        (merged['move_3m_pct'] * 60)
        + (merged['relative_volume_10d_calc'].clip(lower=0, upper=5) * 8)
        + ((merged['RSI'] - 50).clip(lower=0) * 0.5)
        + ((merged['ADX'] - 20).clip(lower=0) * 0.5)
    )
    merged = merged.sort_values(['momentum_score', 'move_3m_pct', 'vol_delta'], ascending=False)

    return merged

def display_trending(df):
    """Display the trending stocks."""
    if df.empty:
        console.print("[yellow]No trending stocks found matching criteria.[/yellow]")
        return

    table = Table(title="🎯 TOP SWING TRADE CANDIDATES (Scored)", style="blue")
    
    table.add_column("Rank", style="dim", width=4)
    table.add_column("Symbol", style="cyan", width=12)
    table.add_column("Price ₹", justify="right")
    table.add_column("Change %", justify="right")
    table.add_column("Score", justify="center", style="bold magenta")
    table.add_column("52W Dist", justify="right")
    table.add_column("RSI", justify="right")
    table.add_column("MACD", justify="center")
    table.add_column("Perf.1M", justify="right")
    table.add_column("ROE", justify="right")
    table.add_column("Sector", style="dim")

    rank = 1
    for _, row in df.iterrows():
        # Color code change
        change_str = format_change(row['change'])
        
        # Score visual
        score = row['swing_score']
        score_str = f"{score}/100"
        if score >= 80: score_str = f"[bold green]{score_str}[/bold green]"
        elif score >= 60: score_str = f"[yellow]{score_str}[/yellow]"
        
        # 52W Dist visual
        dist = row['dist_52w']
        dist_str = f"{dist:.1f}%"
        if dist < 2: dist_str = f"[bold green]🚀 {dist_str}[/bold green]"
        
        # RSI visual
        rsi_str = format_rsi(row['RSI'])

        # MACD visual
        macd_val = "Bullish" if row['MACD.macd'] > row['MACD.signal'] else "Bearish"
        macd_str = f"[green]{macd_val}[/green]" if macd_val == "Bullish" else f"[red]{macd_val}[/red]"

        # Perf 1M visual
        perf_1m = row['Perf.1M']
        perf_str = f"[green]+{perf_1m:.1f}%[/green]" if perf_1m > 0 else f"[red]{perf_1m:.1f}%[/red]"

        table.add_row(
            f"#{rank}",
            row['name'],
            f"{row['close']:.2f}",
            change_str,
            score_str,
            dist_str,
            rsi_str,
            macd_str,
            perf_str,
            f"{row['return_on_equity']:.1f}%",
            str(row['sector'])
        )
        rank += 1

    console.print(table)
    console.print(f"\n[dim]Score based on: Trend (ADX, MACD), Momentum (RSI, Perf.1M), Volume, and 52W Proximity.[/dim]")
    console.print(f"[dim]Filters: Market Cap > 5000Cr | ROE > 10% | Earnings Penalty applied (<3 days)[/dim]")


def display_intraday_3m(df):
    """Display 3-minute upside momentum results."""
    if df.empty:
        console.print("[yellow]No Indian stocks met the 3-minute upside momentum threshold.[/yellow]")
        return

    table = Table(title="⚡ INDIA: TOP UPSIDE MOMENTUM (LAST 3 MINUTES)", style="blue")
    table.add_column("Rank", style="dim", width=4)
    table.add_column("Symbol", style="cyan", width=12)
    table.add_column("3m Move %", justify="right")
    table.add_column("Price ₹", justify="right")
    table.add_column("Day Chg %", justify="right")
    table.add_column("Vol Δ", justify="right")
    table.add_column("RVol", justify="right")
    table.add_column("RSI", justify="right")
    table.add_column("ADX", justify="right")
    table.add_column("Sector", style="dim")

    for idx, (_, row) in enumerate(df.head(30).iterrows(), start=1):
        move_3m = f"[bold green]+{row['move_3m_pct']:.2f}%[/bold green]"
        day_change = format_change(row['change'])
        rsi_str = format_rsi(row['RSI'])

        table.add_row(
            f"#{idx}",
            row['name'],
            move_3m,
            f"{row['close']:.2f}",
            day_change,
            f"{int(row['vol_delta']):,}",
            f"{row['relative_volume_10d_calc']:.2f}",
            rsi_str,
            f"{row['ADX']:.1f}",
            str(row['sector']),
        )

    console.print(table)
    console.print("[dim]Method: Snapshot-to-snapshot price change over 180s (approx. last 3 minutes).[/dim]")

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description='Trending Upside Scanner')
    parser.add_argument('--limit', type=int, default=50, help='Number of stocks to display')
    parser.add_argument(
        '--mode',
        choices=['swing', 'intraday-3m'],
        default='swing',
        help='Scan mode: swing (default) or intraday-3m snapshot comparison'
    )
    parser.add_argument(
        '--lookback-seconds',
        type=int,
        default=180,
        help='Lookback window in seconds for intraday-3m mode (default: 180)'
    )
    parser.add_argument(
        '--min-move',
        type=float,
        default=0.2,
        help='Minimum 3-minute upside move percent for intraday-3m mode (default: 0.2)'
    )
    args = parser.parse_args()

    if args.mode == 'intraday-3m':
        with console.status("[bold green]Running 3-minute intraday momentum scan...[/bold green]"):
            df = scan_intraday_3m(
                limit=args.limit,
                lookback_seconds=args.lookback_seconds,
                min_move=args.min_move
            )
        display_intraday_3m(df)
    else:
        with console.status("[bold green]Scanning for trending stocks...[/bold green]"):
            df = fetch_trending_stocks(args.limit)
        display_trending(df)
