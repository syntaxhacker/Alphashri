"""Parity tests for the per-scan history cache in ``technical_analysis.py``.

The cache may only ever return frames byte-identical to the uncached path:
same columns, index, tz, dtypes, row order and NaN handling.  The fake Upstox
API below is a pure function of the requested date range (values derive from
the candle date), so a slice of a wider fetch must equal a direct fetch of the
narrower range exactly.  Every scenario is checked with a call-count spy and
``pandas.testing.assert_frame_equal``.
"""

from __future__ import annotations

import ast
import sys
import threading
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

_UI_DIR = Path(__file__).resolve().parent.parent
_ROOT = _UI_DIR.parent
for _p in (str(_ROOT), str(_UI_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from upstox_trader.screeners.core.technical_analysis import (  # noqa: E402
    TechnicalAnalysis,
    _SCAN_HISTORY_TTL_SECONDS,
    _ScanHistoryCache,
)
from upstox_trader.screeners.tv_configs import TVTradingConfig  # noqa: E402

pytestmark = pytest.mark.unit

TODAY = '2026-12-22'


def _frame(from_date, to_date, tz='Asia/Kolkata'):
    """Deterministic OHLCV frame for a date range, filtered like the API."""
    start = pd.Timestamp(from_date)
    end = pd.Timestamp(to_date)
    if end < start:
        return pd.DataFrame()
    index = pd.date_range(start, end, freq='B', tz=tz) + pd.Timedelta(hours=9, minutes=15)
    if index.empty:
        return pd.DataFrame()
    # Values depend only on the candle date, so any wider fetch contains the
    # exact same rows for the narrower range (NaN pattern included).
    base = np.array([float(d.year * 1000 + d.dayofyear) for d in index])
    volume = base * 1000
    volume[[d.dayofyear % 7 == 0 for d in index]] = np.nan  # NaN handling
    frame = pd.DataFrame(
        {
            'open': base,
            'high': base + 1.5,
            'low': base - 1.0,
            'close': base + 0.25,
            'volume': volume,
            'oi': base * 10,
        },
        index=index,
    )
    frame.index.name = 'datetime'
    return frame


class _SpyAPI:
    def __init__(self, tz='Asia/Kolkata'):
        self.calls = []
        self._tz = tz

    def fetch_historical_data_v3(self, symbol, unit, interval, to_date, from_date):
        self.calls.append((symbol, unit, interval, from_date, to_date))
        return _frame(from_date, to_date, tz=self._tz)


class _Parent:
    def __init__(self, api=None, config=None):
        self.upstox_api = api if api is not None else _SpyAPI()
        self.config = config if config is not None else TVTradingConfig()


def _days_ago(n):
    return (pd.Timestamp(TODAY) - pd.Timedelta(days=n)).strftime('%Y-%m-%d')


def _analysis(api=None, config=None):
    return TechnicalAnalysis(_Parent(api, config))


def _assert_matches_direct(analysis, symbol, unit, interval, from_date, to_date=TODAY):
    """The cached call must equal a direct, uncached fetch of the same range."""
    api = analysis.parent.upstox_api
    result = analysis._fetch_history(symbol, unit, interval, to_date, from_date)
    expected = _SpyAPI(tz=api._tz).fetch_historical_data_v3(symbol, unit, interval, to_date, from_date)
    pd.testing.assert_frame_equal(result, expected, check_exact=True)


# ---------------------------------------------------------------------------
# Range-subsumption parity matrix
# ---------------------------------------------------------------------------

@pytest.mark.parametrize(
    'label,prime_from,request_from',
    [
        ('identical', _days_ago(40), _days_ago(40)),
        ('narrower', _days_ago(120), _days_ago(5)),
        ('narrower_boundary', _days_ago(120), _days_ago(120)),
        ('overlapping_not_covered', _days_ago(10), _days_ago(20)),
        ('wider', _days_ago(5), _days_ago(90)),
        ('disjoint', _days_ago(5), _days_ago(60)),
    ],
)
def test_cached_range_matches_direct_fetch(label, prime_from, request_from):
    api = _SpyAPI()
    cache = _ScanHistoryCache(lambda **kw: api.fetch_historical_data_v3(**kw))

    cache.get('RELIANCE', 'days', 1, TODAY, prime_from)
    calls_after_prime = len(api.calls)

    result = cache.get('RELIANCE', 'days', 1, TODAY, request_from)

    pd.testing.assert_frame_equal(result, _frame(request_from, TODAY), check_exact=True)
    if request_from >= prime_from:
        assert len(api.calls) == calls_after_prime, f'{label}: covered range must not refetch'
    else:
        assert len(api.calls) == calls_after_prime + 1, f'{label}: uncovered range must refetch'


def test_empty_range_falls_back_and_matches_direct_fetch():
    analysis = _analysis()
    api = analysis.parent.upstox_api

    # Wider range primed for the same to_date; the weekend window has no candles.
    analysis._fetch_history('RELIANCE', 'days', 1, '2026-01-04', '2025-12-01')
    calls_after_prime = len(api.calls)

    result = analysis._fetch_history('RELIANCE', 'days', 1, '2026-01-04', '2026-01-03')

    assert len(api.calls) == calls_after_prime + 1, 'an empty slice falls back to one exact fetch'
    assert api.calls[-1][3] == '2026-01-03', api.calls[-1]
    pd.testing.assert_frame_equal(result, _frame('2026-01-03', '2026-01-04'), check_exact=True)
    assert result.empty


def test_empty_upstream_response_is_not_used_for_a_subrange():
    calls = []

    def fetch(symbol, unit, interval, to_date, from_date):
        calls.append(from_date)
        if len(calls) == 1:
            return pd.DataFrame()  # first response empty
        return _frame(from_date, to_date)

    cache = _ScanHistoryCache(fetch)
    first = cache.get('X', 'days', 1, TODAY, _days_ago(10))
    assert first.empty

    second = cache.get('X', 'days', 1, TODAY, _days_ago(5))
    assert len(calls) == 2, 'empty cached response must not cover a subrange'
    pd.testing.assert_frame_equal(second, _frame(_days_ago(5), TODAY), check_exact=True)


def test_different_to_date_is_a_different_entry():
    analysis = _analysis()
    api = analysis.parent.upstox_api

    analysis._fetch_history('RELIANCE', 'days', 1, TODAY, _days_ago(60))
    calls_after_prime = len(api.calls)

    _assert_matches_direct(analysis, 'RELIANCE', 'days', 1, _days_ago(5), to_date=_days_ago(1))
    assert len(api.calls) == calls_after_prime + 1


def test_prefetch_miss_returns_only_the_requested_range():
    analysis = _analysis()

    result = analysis._fetch_history('RELIANCE', 'days', 1, TODAY, _days_ago(5))

    expected = _frame(_days_ago(5), TODAY)
    pd.testing.assert_frame_equal(result, expected, check_exact=True)
    assert len(result) == len(expected), 'prefetch must not leak extra history to the caller'


def test_different_timeframe_is_a_different_entry():
    analysis = _analysis()
    api = analysis.parent.upstox_api

    analysis._fetch_history('RELIANCE', 'days', 1, TODAY, _days_ago(60))
    calls_after_prime = len(api.calls)

    _assert_matches_direct(analysis, 'RELIANCE', 'minutes', 15, _days_ago(2))
    assert len(api.calls) == calls_after_prime + 1


def test_naive_datetime_index_slices_match_direct_fetch():
    analysis = _analysis(api=_SpyAPI(tz=None))
    analysis._fetch_history('RELIANCE', 'days', 1, TODAY, _days_ago(120))
    _assert_matches_direct(analysis, 'RELIANCE', 'days', 1, _days_ago(5))


def test_non_datetime_index_serves_only_the_identical_request():
    calls = []

    def fetch(symbol, unit, interval, to_date, from_date):
        calls.append(from_date)
        return pd.DataFrame({'close': [1.0, 2.0, 3.0]})  # RangeIndex

    cache = _ScanHistoryCache(fetch)
    cache.get('X', 'days', 1, TODAY, _days_ago(10))
    cache.get('X', 'days', 1, TODAY, _days_ago(10))
    assert len(calls) == 1, 'identical request may be served even without a datetime index'

    cache.get('X', 'days', 1, TODAY, _days_ago(5))
    assert len(calls) == 2, 'cannot slice a non-datetime index'


def test_narrower_than_prefetch_still_uses_the_requested_range():
    api = _SpyAPI()
    cache = _ScanHistoryCache(lambda **kw: api.fetch_historical_data_v3(**kw))
    cache.get('X', 'days', 1, TODAY, _days_ago(500), prefetch_days=120)
    assert api.calls[0][3] == _days_ago(500), 'prefetch must never narrow an explicit request'

    cache.get('X', 'days', 1, TODAY, _days_ago(5), prefetch_days=120)
    assert len(api.calls) == 1


# ---------------------------------------------------------------------------
# Scan scoping
# ---------------------------------------------------------------------------

def test_entries_expire_after_ttl():
    now = [0.0]
    api = _SpyAPI()
    cache = _ScanHistoryCache(
        lambda **kw: api.fetch_historical_data_v3(**kw), ttl=15.0, clock=lambda: now[0]
    )

    cache.get('X', 'days', 1, TODAY, _days_ago(120))
    cache.get('X', 'days', 1, TODAY, _days_ago(5))
    assert len(api.calls) == 1

    now[0] = 16.0
    cache.get('X', 'days', 1, TODAY, _days_ago(5))
    assert len(api.calls) == 2, 'an expired entry must never be served'


def test_default_ttl_is_shorter_than_any_scan_cadence():
    # The fastest scan loop refreshes every 30 s; the TTL must be well below it
    # so entry points without begin_scan() cannot reuse a previous scan's data.
    assert _SCAN_HISTORY_TTL_SECONDS < 30


def test_callers_get_independent_column_frames():
    api = _SpyAPI()
    cache = _ScanHistoryCache(lambda **kw: api.fetch_historical_data_v3(**kw))

    first = cache.get('X', 'days', 1, TODAY, _days_ago(60))  # fresh store
    first['returns'] = first['close'].pct_change()
    first['marker'] = 'first'

    second = cache.get('X', 'days', 1, TODAY, _days_ago(5))  # range hit
    assert 'returns' not in second.columns
    assert 'marker' not in second.columns

    third = cache.get('X', 'days', 1, TODAY, _days_ago(5))  # identical hit
    assert 'returns' not in third.columns
    assert 'marker' not in third.columns


def test_concurrent_readers_can_add_columns_without_corruption():
    api = _SpyAPI()
    cache = _ScanHistoryCache(lambda **kw: api.fetch_historical_data_v3(**kw))
    cache.get('X', 'days', 1, TODAY, _days_ago(120))

    errors = []
    barrier = threading.Barrier(8)

    def worker(i):
        try:
            barrier.wait(timeout=10)
            for _ in range(20):
                frame = cache.get('X', 'days', 1, TODAY, _days_ago(5 + i))
                # Same in-place column additions the TA helpers perform.
                frame['returns'] = frame['close'].pct_change()
                frame['daily_range_pct'] = ((frame['high'] - frame['low']) / frame['close']) * 100
                frame[f'worker_{i}'] = i
        except BaseException as exc:  # noqa: BLE001 - asserted below
            errors.append(exc)

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)

    assert not errors
    final = cache.get('X', 'days', 1, TODAY, _days_ago(5))
    assert 'returns' not in final.columns
    assert 'daily_range_pct' not in final.columns
    assert not any(column.startswith('worker_') for column in final.columns)


def test_begin_scan_drops_previous_scan_entries():
    analysis = _analysis()
    api = analysis.parent.upstox_api

    analysis._fetch_history('RELIANCE', 'days', 1, TODAY, _days_ago(120))
    analysis.begin_scan()

    analysis._fetch_history('RELIANCE', 'days', 1, TODAY, _days_ago(5))
    assert len(api.calls) == 2


def test_get_watch_data_starts_a_scan():
    source = Path(_ROOT) / 'upstox_trader' / 'screeners' / 'modes' / 'watch_mode.py'
    tree = ast.parse(source.read_text(encoding='utf-8'), filename=str(source))
    func = next(
        node for node in tree.body
        if isinstance(node, ast.FunctionDef) and node.name == '_get_watch_data'
    )
    begin_scan_calls = [
        node for node in ast.walk(func)
        if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute)
        and node.func.attr == 'begin_scan'
    ]
    assert begin_scan_calls, '_get_watch_data must reset the per-scan history cache'


# ---------------------------------------------------------------------------
# The actual win: five helpers on one symbol -> one upstream call
# ---------------------------------------------------------------------------

def test_five_helpers_on_one_symbol_make_one_upstream_call():
    cached = _analysis()
    api = cached.parent.upstox_api

    helpers = [
        lambda ta: ta._detect_volatility_level('RELIANCE', 2500.0),
        lambda ta: ta._calculate_atr_based_stop('RELIANCE', 2500.0),
        lambda ta: ta._check_historical_upside('RELIANCE', 2500.0),
        lambda ta: ta._check_historical_trend('RELIANCE', timeframe='daily', lookback_days=15),
        lambda ta: ta._detect_support_resistance_levels('RELIANCE', lookback_days=60),
    ]

    results = [helper(cached) for helper in helpers]

    assert len(api.calls) == 1, api.calls
    assert api.calls[0][1:3] == ('days', 1)

    # Baseline: without a shared cache each helper fetches on its own (5 calls),
    # and every result is unchanged.
    uncached_results = []
    uncached_calls = 0
    for helper in helpers:
        fresh = _analysis()
        uncached_results.append(helper(fresh))
        uncached_calls += len(fresh.parent.upstox_api.calls)
    assert uncached_calls == 5
    assert results == uncached_results
