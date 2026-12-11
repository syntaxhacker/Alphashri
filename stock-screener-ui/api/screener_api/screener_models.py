import os
from typing import Optional

from api.utils import _to_float, _sanitize_for_json
from trading.week52.config import (
    PROFILES_WITH_52W_BUCKETS,
    STALE_52W_BREAKOUT_PCT,
    exclude_etfs_from_screener,
    min_52w_turnover_cr,
    min_52w_volume_m,
    retest_window_days,
    touch_eps_pct,
    touched_52w_gap_threshold_pct,
)
from trading.week52.math import (
    approach_rank,
    classify_approach,
    gap_pct_to_52w_high,
    has_live_data,
    is_likely_etf,
    is_plausible_52w_gap,
    is_within_52w_touch_gap,
)


#: Screener fan-out width.  Each worker resolves Upstox data through the queued
#: rate limiter (``upstox_trader.queued_rate_limiter``), whose own pool is 20;
#: a 10-worker fan-out left half that pool idle and roughly doubled cold scans
#: (~96s for `trending`).  The Redis-backed limiter (120/min for the `api`
#: slice) is the binding constraint on request *rate* — extra workers queue on
#: ``acquire()`` rather than bypass it — so matching the two pools cannot
#: self-inflict 429s.  Overridable via ``SCREENER_MAX_WORKERS``.
DEFAULT_MAX_WORKERS = 20
SCREENER_MAX_WORKERS_ENV_VAR = 'SCREENER_MAX_WORKERS'


def resolve_max_workers(explicit: Optional[int] = None) -> int:
    """Resolve fan-out width: explicit arg > env > default (20)."""
    if explicit is not None:
        return int(explicit)
    try:
        parsed = int(os.environ.get(SCREENER_MAX_WORKERS_ENV_VAR, ''))
        if parsed > 0:
            return parsed
    except (TypeError, ValueError):
        pass
    return DEFAULT_MAX_WORKERS


MAX_WORKERS = resolve_max_workers()


# 52W math, thresholds and the bucket profile set are re-exported from
# trading.week52 so existing `from .screener_models import ...` callers keep
# resolving against one canonical implementation.

PROFILE_META = {
    'price_surge': {
        'section_labels': {'primary': '🚀 PRICE SURGE', 'secondary': '✅ BIGGEST MOVERS'},
        'section_descriptions': {'primary': 'Stocks with abnormal daily price surges (+5% to +40%+). Catches sudden spikes, breakouts, and news-driven moves.', 'secondary': 'Stocks with the highest surge scores combining price change and volume confirmation'},
        'filters': [
            {'key': 'min_surge_pct', 'label': 'Min Surge %', 'type': 'number', 'min': 1, 'max': 50, 'step': 1, 'default': 5},
            {'key': 'min_volume_m', 'label': 'Vol M ≥', 'type': 'number', 'min': 0, 'max': 200, 'step': 0.5, 'default': 0.1}
        ],
        'default_sort': {'column': 'day_change', 'direction': 'desc'},
        'score_formula': 'Change% × 10 + Volume Surge × 8 + Volume (M) × 0.3'
    },
    'trending': {
        'section_labels': {'primary': '🎯 APPROACHING 52W HIGH', 'secondary': '✅ ALREADY TOUCHED 52W HIGH'},
        'section_descriptions': {'primary': 'Stocks nearing their 52-week high with strong momentum and volume confirmation', 'secondary': 'Stocks that have touched or broken out of their 52-week high'},
        'filters': [],
        'default_sort': {'column': 'to_52w_high', 'direction': 'asc'},
        'score_formula': 'RSI (30pts) + ADX (20pts) + RVOL (20pts) + 52W distance (30pts) + MACD cross (10pts) + 1M perf (10pts)'
    },
    'high_momentum': {
        'section_labels': {'primary': '🚀 MOMENTUM CANDIDATES', 'secondary': '✅ STRONGER MOMENTUM SETUPS'},
        'section_descriptions': {'primary': 'Stocks with strong RSI, MACD and volume momentum signals', 'secondary': 'High-conviction momentum setups with the highest composite scores'},
        'filters': [
            {'key': 'rsi_range', 'label': 'RSI Range', 'type': 'range', 'min': 0, 'max': 100, 'step': 1, 'rangeDefault': [30, 80]},
            {'key': 'min_volume_m', 'label': 'Vol M ≥', 'type': 'number', 'min': 0, 'max': 200, 'step': 0.5, 'default': 1}
        ],
        'default_sort': {'column': 'score', 'direction': 'desc'},
        'score_formula': 'RSI tier + MACD signal cross + RSI rising + Volume tier + Change bonus + RSI sweet spot bonus'
    },
    'buyer_interest': {
        'section_labels': {'primary': '🟢 BUYER INTEREST', 'secondary': '✅ STRONGER BUYER SETUPS'},
        'section_descriptions': {'primary': 'Stocks showing aggressive buyer interest identified by wick close and volume surge patterns', 'secondary': 'Top buyer conviction setups with the strongest combined signals'},
        'filters': [
            {'key': 'wick_pct_range', 'label': 'Wick % Range', 'type': 'range', 'min': 0, 'max': 100, 'step': 1, 'rangeDefault': [50, 100]},
            {'key': 'min_vol_surge', 'label': 'Vol Surge ≥', 'type': 'number', 'min': 0, 'max': 10, 'step': 0.1, 'default': 1.0}
        ],
        'default_sort': {'column': 'wick_close_pct', 'direction': 'desc'},
        'score_formula': 'Wick/Close × 0.55 + Vol Surge × 12 + ADX × 0.5 + Price Change × 1.2'
    },
    'buyer_interest_enhanced': {
        'section_labels': {'primary': '🟢 BUYER/SELLER INTEREST+', 'secondary': '✅ TOP CONVICTION SETUPS'},
        'section_descriptions': {'primary': 'Enhanced detection of buyer and seller interest with directional filtering', 'secondary': 'Highest conviction setups combining buyer and seller strength signals'},
        'filters': [
            {'key': 'direction', 'label': 'Direction', 'type': 'select', 'options': ['both', 'bullish', 'bearish'], 'default': 'both'},
            {'key': 'score_range', 'label': 'Score Range', 'type': 'range', 'min': 0, 'max': 100, 'step': 5, 'rangeDefault': [40, 100]},
            {'key': 'min_vol_surge', 'label': 'Vol Surge ≥', 'type': 'number', 'min': 0, 'max': 10, 'step': 0.1, 'default': 1.0}
        ],
        'default_sort': {'column': 'score', 'direction': 'desc'},
        'score_formula': 'Buyer/Base score + Pattern signal adjustment + Gap boost'
    },
    'volatility_trend': {
        'section_labels': {'primary': '⚡ VOLATILITY TREND', 'secondary': '✅ HIGH QUALITY VOLATILITY SETUPS'},
        'section_descriptions': {'primary': 'High ATR stocks with strong trending behavior and volume confirmation', 'secondary': 'Best volatility-based setups with trend alignment and quality filters'},
        'filters': [
            {'key': 'trend', 'label': 'Trend', 'type': 'select', 'options': ['all', 'bullish', 'bearish', 'strong_trend'], 'default': 'all'},
            {'key': 'min_atr_pct', 'label': 'ATR% ≥', 'type': 'number', 'min': 0, 'max': 20, 'step': 0.1, 'default': 2.0},
            {'key': 'min_rsi', 'label': 'RSI ≥', 'type': 'number', 'min': 0, 'max': 100, 'step': 1, 'default': 45}
        ],
        'default_sort': {'column': 'atr_pct', 'direction': 'desc'},
        'score_formula': 'ATR% + Trend strength + RSI + Volume confirmation + Bollinger squeeze'
    },
    'nifty50_activity': {
        'section_labels': {'primary': '🔥 NIFTY50 ACTIVITY', 'secondary': '✅ MOST ACTIVE NIFTY SETUPS'},
        'section_descriptions': {'primary': 'Most active Nifty 50 stocks ranked by interest score and market activity', 'secondary': 'Nifty 50 stocks with the strongest activity and interest signals'},
        'filters': [
            {'key': 'min_interest_score', 'label': 'Interest ≥', 'type': 'number', 'min': 0, 'max': 100, 'step': 1, 'default': 20}
        ],
        'default_sort': {'column': 'score', 'direction': 'desc'},
        'score_formula': 'Volume score + Price change score + ATR contribution + Relative strength'
    },
    '52w_high': {
        'section_labels': {'primary': '🎯 APPROACHING 52W HIGH', 'secondary': '✅ TOUCHED 52W HIGH'},
        'section_descriptions': {
            'primary': 'Stocks nearing 52-week high using Upstox-computed ranges (no TradingView)',
            'secondary': 'Touched = within 1% of Upstox 52-week high at close OR Days Ago = 0 (touched today); Days Ago = calendar days since last within 2% of the high',
        },
        'filters': [
            {'key': 'max_52w_gap', 'label': '52W Gap ≤', 'type': 'number', 'min': -5, 'max': 20, 'step': 0.1, 'default': 10},
            {'key': 'min_volume_m', 'label': 'Vol M ≥', 'type': 'number', 'min': 0, 'max': 200, 'step': 0.05, 'default': 0.0},
            {'key': 'min_turnover_cr', 'label': 'Turnover Cr ≥', 'type': 'number', 'min': 0, 'max': 5000, 'step': 0.5, 'default': 0},
        ],
        'default_sort': {'column': 'to_52w_high', 'direction': 'asc'},
        'score_formula': 'Proximity to 52W high (100 − gap%) + optional volume',
    },
    '52w_low': {
        'section_labels': {'primary': '🎯 NEAR 52W LOW', 'secondary': '✅ TOUCHED 52W LOW'},
        'section_descriptions': {
            'primary': 'Stocks nearing 52-week low using Upstox-computed ranges (no TradingView)',
            'secondary': 'Touched = within 1% of Upstox 52-week low at close OR Days Ago = 0 (touched today); Days Ago = calendar days since last touch of the 52-week low',
        },
        'filters': [
            {'key': 'max_52w_low_gap', 'label': '52W Low Gap ≤', 'type': 'number', 'min': 0, 'max': 20, 'step': 0.1, 'default': 10},
            {'key': 'min_volume_m', 'label': 'Vol M ≥', 'type': 'number', 'min': 0, 'max': 200, 'step': 0.05, 'default': 0},
            {'key': 'min_turnover_cr', 'label': 'Turnover Cr ≥', 'type': 'number', 'min': 0, 'max': 5000, 'step': 0.5, 'default': 0},
        ],
        'default_sort': {'column': 'from_52w_low_pct', 'direction': 'asc'},
        'score_formula': 'Proximity to 52W low (100 − from_52w_low_pct%) + optional volume',
    },
    'near_52w_breakout': {
        'section_labels': {'primary': '🎯 NEAR 52W BREAKOUT', 'secondary': '✅ TOUCHED 52W HIGH'},
        'section_descriptions': {'primary': 'Stocks within striking distance of their 52-week high with breakout potential', 'secondary': 'Stocks that have successfully broken out to new 52-week highs'},
        'filters': [
            {'key': 'max_52w_gap', 'label': '52W Gap ≤', 'type': 'number', 'min': -5, 'max': 20, 'step': 0.1, 'default': 3}
        ],
        'default_sort': {'column': 'to_52w_high', 'direction': 'asc'},
        'score_formula': '52W proximity + Volume surge + RSI momentum + ADX trend strength'
    },
    'touched_52w_high': {
        'section_labels': {'primary': '✅ ALREADY TOUCHED 52W', 'secondary': '📈 AT 52-WEEK HIGH'},
        'section_descriptions': {'primary': 'Stocks that have recently touched or crossed their 52-week high', 'secondary': 'Stocks currently trading at or very near their 52-week high'},
        'filters': [
            {'key': 'min_volume_m', 'label': 'Vol M ≥', 'type': 'number', 'min': 0, 'max': 200, 'step': 0.1, 'default': 0},
            {'key': 'min_turnover_cr', 'label': 'Turnover Cr ≥', 'type': 'number', 'min': 0, 'max': 50000, 'step': 10, 'default': 0},
        ],
        'default_sort': {'column': 'days_ago', 'direction': 'asc'},
        'score_formula': 'Return 5D + Volume surge + RSI momentum + Days since touched recency'
    },
    'rsi_reversal': {
        'section_labels': {'primary': '🔄 REVERSAL CANDIDATES', 'secondary': '✅ STRONGER REVERSAL SETUPS'},
        'section_descriptions': {'primary': 'Oversold or overbought stocks showing potential reversal patterns via RSI and stochastic', 'secondary': 'Reversal candidates with the strongest technical confirmation signals'},
        'filters': [
            {'key': 'max_rsi', 'label': 'RSI ≤', 'type': 'number', 'min': 0, 'max': 100, 'step': 1, 'default': 70},
            {'key': 'min_stoch_k', 'label': 'Stoch K ≥', 'type': 'number', 'min': 0, 'max': 100, 'step': 1, 'default': 0}
        ],
        'default_sort': {'column': 'score', 'direction': 'desc'},
        'score_formula': 'RSI reversal + Stochastic crossover + Volume divergence + Price change'
    },
    'market_open_gap': {
        'section_labels': {'primary': '📈 GAP OPEN CANDIDATES', 'secondary': '✅ LARGER GAP MOVERS'},
        'section_descriptions': {'primary': 'Stocks with significant gap-up or gap-down openings in the current session', 'secondary': 'Top gap movers ranked by gap percentage and volume confirmation'},
        'filters': [
            {'key': 'min_gap_pct', 'label': 'Gap % ≥', 'type': 'number', 'min': 0, 'max': 25, 'step': 0.1, 'default': 1},
            {'key': 'min_volume_m', 'label': 'Vol M ≥', 'type': 'number', 'min': 0, 'max': 200, 'step': 0.5, 'default': 1}
        ],
        'default_sort': {'column': 'gap_pct', 'direction': 'desc'},
        'score_formula': 'Gap% + Premarket volume + Premarket change intensity + Gap direction'
    },
    'nifty_movers': {
        'section_labels': {'primary': '📊 NIFTY MOVERS', 'secondary': '✅ HIGHEST IMPACT MOVERS'},
        'section_descriptions': {'primary': 'Stocks with the highest impact on Nifty index movement sorted by impact score', 'secondary': 'Nifty movers with the strongest index impact and market capitalization'},
        'filters': [
            {'key': 'min_impact', 'label': 'Impact ≥', 'type': 'number', 'min': 0, 'max': 200, 'step': 0.1, 'default': 1},
            {'key': 'min_cap_b', 'label': 'Cap B ≥', 'type': 'number', 'min': 0, 'max': 5000, 'step': 1, 'default': 50}
        ],
        'default_sort': {'column': 'impact_score', 'direction': 'desc'},
        'score_formula': 'Impact score + Price change + Market cap weight + Volume intensity'
    },
    'intraday_momentum': {
        'section_labels': {'primary': '⚡ INTRADAY MOMENTUM', 'secondary': '✅ TOP MOMENTUM RUNS'},
        'section_descriptions': {'primary': 'Stocks with strong price movement within the current trading session', 'secondary': 'Best intraday momentum runs with the highest move percentage'},
        'filters': [
            {'key': 'min_move_pct', 'label': 'Move % ≥', 'type': 'number', 'min': 0, 'max': 20, 'step': 0.1, 'default': 0.5}
        ],
        'default_sort': {'column': 'move_pct', 'direction': 'desc'},
        'score_formula': 'Move% × 2 + RSI acceleration + Volume surge + ADX trend'
    },
    'intraday_5m': {
        'section_labels': {'primary': '⚡ 5-MIN MOVERS', 'secondary': '✅ TOP 5-MIN RUNS'},
        'section_descriptions': {'primary': 'Stocks with biggest price move in the last 5 minutes', 'secondary': 'Top 5-minute momentum runs with the highest move percentage'},
        'filters': [
            {'key': 'min_move_pct', 'label': 'Move % ≥', 'type': 'number', 'min': 0, 'max': 20, 'step': 0.1, 'default': 0.3}
        ],
        'default_sort': {'column': 'move_5m', 'direction': 'desc'},
        'score_formula': '5-min Move% × 15 + Volume Surge × 5 + RSI(50+)'
    },
    'intraday_10m': {
        'section_labels': {'primary': '⚡ 10-MIN MOVERS', 'secondary': '✅ TOP 10-MIN RUNS'},
        'section_descriptions': {'primary': 'Stocks with biggest price move in the last 10 minutes', 'secondary': 'Top 10-minute momentum runs with the highest move percentage'},
        'filters': [
            {'key': 'min_move_pct', 'label': 'Move % ≥', 'type': 'number', 'min': 0, 'max': 20, 'step': 0.1, 'default': 0.3}
        ],
        'default_sort': {'column': 'move_10m', 'direction': 'desc'},
        'score_formula': '10-min Move% × 15 + Volume Surge × 5 + RSI(50+)'
    },
    'intraday_15m': {
        'section_labels': {'primary': '⚡ 15-MIN MOVERS', 'secondary': '✅ TOP 15-MIN RUNS'},
        'section_descriptions': {'primary': 'Stocks with biggest price move in the last 15 minutes', 'secondary': 'Top 15-minute momentum runs with the highest move percentage'},
        'filters': [
            {'key': 'min_move_pct', 'label': 'Move % ≥', 'type': 'number', 'min': 0, 'max': 20, 'step': 0.1, 'default': 0.3}
        ],
        'default_sort': {'column': 'move_15m', 'direction': 'desc'},
        'score_formula': '15-min Move% × 15 + Volume Surge × 5 + RSI(50+)'
    },
    'undervalued': {
        'section_labels': {'primary': '💎 UNDERVALUED', 'secondary': '✅ TOP VALUE PICKS'},
        'section_descriptions': {'primary': 'Financially undervalued NSE stocks with low P/E, P/B, strong ROE, and low debt', 'secondary': 'Highest value-ranked stocks based on composite fundamental score'},
        'filters': [
            {'key': 'max_pe', 'label': 'Max P/E', 'type': 'number', 'min': 1, 'max': 50, 'step': 1, 'default': 25},
            {'key': 'min_roe', 'label': 'Min ROE %', 'type': 'number', 'min': 0, 'max': 50, 'step': 1, 'default': 6},
        ],
        'default_sort': {'column': 'score', 'direction': 'desc'},
        'score_formula': 'Low P/E (30pts) + Low P/B (20pts) + High ROE (25pts) + Low D/E (15pts) + Div Yield (10pts)'
    }
}


# _to_float and _sanitize_for_json are now centralized in api/utils.py
# (imported at top of this file for re-export via screener_api and api.screener)
