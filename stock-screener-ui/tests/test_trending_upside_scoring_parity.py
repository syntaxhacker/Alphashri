"""Parity tests for the vectorised scoring helpers in ``scanners/trending_upside.py``.

The row-wise reference implementations below are frozen copies of the original
``df.apply(..., axis=1)`` logic.  They are the oracle: a vectorised rewrite must
produce the same frame (same values, order and dtypes) on numeric, NaN, None,
non-numeric and missing-column inputs.
"""

from __future__ import annotations

import sys
import time
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

_UI_DIR = Path(__file__).resolve().parent.parent
_ROOT = _UI_DIR.parent
for _p in (str(_ROOT), str(_UI_DIR), str(_ROOT / "scanners")):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from tests.tv_stub import install as _install_tv_stub  # noqa: E402

_install_tv_stub()

import trending_upside as tu  # noqa: E402

pytestmark = pytest.mark.unit


# ---------------------------------------------------------------------------
# Frozen row-wise oracle (copied verbatim from the pre-vectorisation code)
# ---------------------------------------------------------------------------

def _safe_float(row, key, default=0.0):
    try:
        val = row.get(key, default)
        if pd.isna(val):
            return float(default)
        return float(val)
    except Exception:
        return float(default)


def _oracle_trending(df):
    df['dist_52w'] = ((df['price_52_week_high'] - df['close']) / df['price_52_week_high']) * 100

    def calculate_score(row):
        score = 0
        rsi = _safe_float(row, 'RSI', 50)
        adx = _safe_float(row, 'ADX', 20)
        rvol = _safe_float(row, 'relative_volume_10d_calc', 0.5)
        dist = _safe_float(row, 'dist_52w', 10)

        if 50 <= rsi <= 70:
            score += 30
        elif 70 < rsi <= 80:
            score += 25
        else:
            score += 10

        if adx > 30:
            score += 20
        elif adx > 25:
            score += 15
        elif adx > 20:
            score += 10

        if rvol > 2.0:
            score += 20
        elif rvol > 1.5:
            score += 15
        else:
            score += 10

        if dist < 2:
            score += 30
        elif dist < 5:
            score += 25
        elif dist < 10:
            score += 15
        else:
            score += 5

        if _safe_float(row, 'MACD.macd', 0) > _safe_float(row, 'MACD.signal', 0):
            score += 10
        if _safe_float(row, 'Perf.1M', 0) > 5:
            score += 10

        if pd.notnull(row.get('earnings_release_next_date')):
            days_to_earnings = (_safe_float(row, 'earnings_release_next_date', 0) - time.time()) / 86400
            if 0 <= days_to_earnings < 3:
                score -= 50
        return score

    df['swing_score'] = df.apply(calculate_score, axis=1)
    return df.sort_values('swing_score', ascending=False)


def _oracle_high_momentum(df):
    def calculate_momentum(row):
        score = 0
        rsi = _safe_float(row, 'RSI', 50)
        rsi_prev = _safe_float(row, 'RSI[1]', rsi)
        macd = _safe_float(row, 'MACD.macd', 0)
        signal = _safe_float(row, 'MACD.signal', 0)
        change = _safe_float(row, 'change', 0)
        vol_m = _safe_float(row, 'volume', 0) / 1_000_000

        if rsi > 70:
            score += 20
        elif rsi > 60:
            score += 15
        elif rsi > 50:
            score += 10
        elif rsi > 40:
            score += 5

        if macd > signal and macd > 0:
            score += 15
        elif macd > signal:
            score += 10

        if rsi > rsi_prev and rsi > 50:
            score += 10
        elif rsi > 50:
            score += 5

        if vol_m > 10:
            score += 15
        elif vol_m > 5:
            score += 12
        elif vol_m > 2:
            score += 8
        elif vol_m > 1:
            score += 4

        if change > 0:
            score += 5
        if 55 <= rsi <= 70:
            score += 10
        elif 50 <= rsi <= 75:
            score += 5
        elif rsi > 75:
            score -= 5

        abs_change = abs(change)
        if abs_change < 3:
            score += 5
        elif abs_change > 8:
            score -= 5

        score += 10
        return min(score, 100)

    df['swing_score'] = df.apply(calculate_momentum, axis=1)
    return df.sort_values(['swing_score', 'RSI'], ascending=[False, False])


def _oracle_undervalued(df):
    def calc_score(row):
        pe = _safe_float(row, 'price_earnings_ttm', 25)
        pb = _safe_float(row, 'price_book_ratio', 3)
        roe = _safe_float(row, 'return_on_equity', 0)
        de = _safe_float(row, 'debt_to_equity', 1)
        dy = _safe_float(row, 'dividend_yield_recent', 0)
        return (
            max(0, (25 - min(pe, 25))) * 0.30 +
            max(0, (4 - min(pb, 4))) * 0.20 +
            min(max(roe, 0), 40) * 0.25 +
            max(0, (2 - min(de, 2))) * 0.15 +
            min(max(dy, 0), 10) * 0.10
        )

    df['value_score'] = df.apply(calc_score, axis=1)
    return df.sort_values('value_score', ascending=False)


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------

@pytest.fixture
def market_df():
    n = 60
    rng = np.random.default_rng(11)
    df = pd.DataFrame({
        'name': [f'SYM{i}' for i in range(n)],
        'close': rng.uniform(10, 5000, n),
        'price_52_week_high': rng.uniform(20, 6000, n),
        'RSI': rng.uniform(20, 90, n),
        'RSI[1]': rng.uniform(20, 90, n),
        'ADX': rng.uniform(5, 60, n),
        'relative_volume_10d_calc': rng.uniform(0.1, 5, n),
        'MACD.macd': rng.uniform(-50, 50, n),
        'MACD.signal': rng.uniform(-50, 50, n),
        'Perf.1M': rng.uniform(-30, 30, n),
        'change': rng.uniform(-10, 10, n),
        'volume': rng.uniform(1e4, 1e8, n),
        'earnings_release_next_date': rng.uniform(
            time.time() - 5 * 86400, time.time() + 10 * 86400, n),
        'price_earnings_ttm': rng.uniform(2, 80, n),
        'price_book_ratio': rng.uniform(0.2, 10, n),
        'return_on_equity': rng.uniform(-10, 60, n),
        'debt_to_equity': rng.uniform(0, 4, n),
        'dividend_yield_recent': rng.uniform(0, 8, n),
    })
    # NaN / None / non-numeric / datetime / division-by-zero rows.
    df.loc[3:6, 'RSI'] = np.nan
    df.loc[7:9, 'ADX'] = np.nan
    df.loc[10:12, 'relative_volume_10d_calc'] = np.nan
    df.loc[13:14, 'MACD.macd'] = np.nan
    df.loc[15, 'Perf.1M'] = np.nan
    df.loc[16:17, 'earnings_release_next_date'] = np.nan
    df['earnings_release_next_date'] = df['earnings_release_next_date'].astype(object)
    df.loc[18, 'earnings_release_next_date'] = pd.Timestamp('2026-06-01')
    df.loc[19, 'price_52_week_high'] = 0
    df.loc[20, 'change'] = np.nan
    df.loc[21, 'volume'] = np.nan
    df.loc[22, 'price_earnings_ttm'] = np.nan
    df.loc[23, 'return_on_equity'] = np.nan
    df.loc[24, 'debt_to_equity'] = np.nan
    df.loc[25, 'dividend_yield_recent'] = np.nan

    df['RSI'] = df['RSI'].astype(object)
    df.loc[26, 'RSI'] = 'bad'
    df['ADX'] = df['ADX'].astype(object)
    df.loc[27, 'ADX'] = None
    df['price_earnings_ttm'] = df['price_earnings_ttm'].astype(object)
    df.loc[28, 'price_earnings_ttm'] = 'n/a'
    df['volume'] = df['volume'].astype(object)
    df.loc[29, 'volume'] = '1.5e6'
    return df


DROPPABLE = {
    '_score_trending': ['RSI', 'ADX', 'relative_volume_10d_calc', 'MACD.macd', 'MACD.signal', 'Perf.1M', 'earnings_release_next_date'],
    '_score_high_momentum': ['RSI[1]', 'MACD.macd', 'MACD.signal', 'change', 'volume'],
    '_score_undervalued': ['price_earnings_ttm', 'price_book_ratio', 'return_on_equity', 'debt_to_equity', 'dividend_yield_recent'],
}

ORACLES = {
    '_score_trending': _oracle_trending,
    '_score_high_momentum': _oracle_high_momentum,
    '_score_undervalued': _oracle_undervalued,
}


@pytest.mark.parametrize('name', sorted(ORACLES))
def test_vectorised_score_matches_rowwise_oracle(name, market_df):
    actual = getattr(tu, name)(market_df.copy())
    expected = ORACLES[name](market_df.copy())
    pd.testing.assert_frame_equal(actual, expected, check_exact=True)


@pytest.mark.parametrize('name', sorted(ORACLES))
@pytest.mark.parametrize('dropped', [None, 'all'])
def test_vectorised_score_matches_oracle_with_missing_columns(name, dropped, market_df):
    df = market_df.copy()
    if dropped == 'all':
        df = df.drop(columns=DROPPABLE[name])
    else:
        df = df.drop(columns=[DROPPABLE[name][0]])
    actual = getattr(tu, name)(df.copy())
    expected = ORACLES[name](df.copy())
    pd.testing.assert_frame_equal(actual, expected, check_exact=True)


@pytest.mark.parametrize('name', sorted(ORACLES))
def test_vectorised_score_handles_empty_frame(name):
    base = pd.DataFrame({
        'close': pd.Series(dtype=float),
        'price_52_week_high': pd.Series(dtype=float),
        'RSI': pd.Series(dtype=float),
    })
    result = getattr(tu, name)(base.copy())
    assert result.empty
