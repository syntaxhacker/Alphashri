"""
Fresh vs retest approach-classification tests.

A row is 'touched' (at the high now), 'retest' (touched within the window,
now below), or 'fresh' (no touch in window). Touch = daily high within eps
of the SAME high the gap is measured against.
Fresh vs retest approach-classification + ETF exclusion tests.

A row is 'touched' (at the high now), 'retest' (touched within the window,
now below), or 'fresh' (no touch in window). Touch = daily high within eps
of the SAME high the gap is measured against. ETFs never reach output.
"""

import sys
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch

import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

import config
from api.screener_api.screener_models import (
    classify_approach,
    has_live_data,
    exclude_etfs_from_screener,
    has_live_data,
    is_likely_etf,
    retest_window_days,
    touch_eps_pct,
)
from api.screener_api.screener_scan import _touch_stats_from_df
import pytest

pytestmark = pytest.mark.unit


def _df(highs, end_days_ago=1):
    """Daily-bar frame ending end_days_ago days back with given highs."""
    base = datetime.now(config.IST).replace(hour=0, minute=0, second=0, microsecond=0)
    idx = [base - timedelta(days=end_days_ago + len(highs) - 1 - i) for i in range(len(highs))]
    return pd.DataFrame(
        {'high': highs, 'low': [h * 0.98 for h in highs], 'close': [h * 0.99 for h in highs]},
        index=pd.DatetimeIndex(idx),
    )


class FakeAPI:
    """Upstox stub serving one synthetic daily frame per symbol."""

    def __init__(self, frames):
        self.frames = frames

    def fetch_historical_data_v3(self, symbol, **kwargs):
        return self.frames.get(symbol)


class TestThresholds:
    def test_defaults(self, monkeypatch):
        monkeypatch.delenv('SCREENER_52W_TOUCH_EPS_PCT', raising=False)
        monkeypatch.delenv('SCREENER_RETEST_WINDOW_DAYS', raising=False)
        assert touch_eps_pct() == 0.5
        assert retest_window_days() == 5

    def test_env_override(self, monkeypatch):
        monkeypatch.setenv('SCREENER_52W_TOUCH_EPS_PCT', '1.0')
        monkeypatch.setenv('SCREENER_RETEST_WINDOW_DAYS', '10')
        assert touch_eps_pct() == 1.0
        assert retest_window_days() == 10


class TestClassifyApproach:
    def test_touched_now_wins(self):
        assert classify_approach(True, 0) == 'touched'
        assert classify_approach(True, None) == 'touched'

    def test_recent_touch_is_retest(self):
        for d in (0, 1, 5):
            assert classify_approach(False, d) == 'retest', d

    def test_old_touch_is_fresh(self):
        assert classify_approach(False, 6) == 'fresh'
        assert classify_approach(False, 60) == 'fresh'

    def test_no_touch_in_lookback_is_fresh(self):
        assert classify_approach(False, None) == 'fresh'

    def test_custom_window(self):
        assert classify_approach(False, 7, window_days=10) == 'retest'
        assert classify_approach(False, 11, window_days=10) == 'fresh'

    def test_old_or_missing_touch_is_fresh(self):
        assert classify_approach(False, 6) == 'fresh'
        assert classify_approach(False, None) == 'fresh'


class TestApproachRank:
    """approach_rank is the single source for the approaching-section order:
    fresh first, unknown middle, retest last (former ScreenerContent logic)."""

    def test_rank_mapping(self):
        from trading.week52.math import approach_rank

        assert approach_rank('fresh') == 0
        assert approach_rank('retest') == 2
        # 'touched' and anything unknown/missing sit between (old else branch).
        assert approach_rank('touched') == 1
        assert approach_rank(None) == 1
        assert approach_rank('bogus') == 1


def test_build_stock_data_defaults_approach_rank_to_1():
    """Rows never classified (non-52W profiles) carry the old else-branch rank."""
    from api.screener_api.screener_scan import _build_stock_data

    stock = _build_stock_data(
        symbol='X', tv_price=100.0, upstox_price=100.0, tv_52w_high=120.0,
        to_52w_high=16.67, recent_return_5d=1.0, perf_w=1.0, sector='Tech',
        touched_52w=False, days_ago=None, day_change=1.0, rsi=60.0, stoch_k=50.0,
        wick_close_pct=50.0, volume_surge=1.0, atr_pct=1.0, adx=25.0,
        interest_score=1.0, gap_pct=0.0, premarket_change=0.0, impact_score=1.0,
        market_cap_b=1.0, volume_m=1.0, turnover_cr=1.0, reversal_signal='',
        is_bullish=True, sentiment='bullish', score=50, broker_diff=0.0,
    )
    assert stock['approach_rank'] == 1
    assert 'approach_type' not in stock


class TestHasLiveData:
    def test_zero_row_is_thin(self):
        assert has_live_data({'rsi': 0.0, 'adx': 0.0, 'volume_m': 0.0}) is False
        assert has_live_data({}) is False

    def test_instrumented_row(self):
        assert has_live_data({'rsi': 62.0, 'adx': 25.0, 'volume_m': 1.2}) is True
        assert has_live_data({'rsi': 0.0, 'adx': 0.0, 'volume_m': 2.5}) is True


class TestTouchStatsFromDf:
    def test_touch_three_days_ago(self):
        df = _df([90, 90, 90, 90, 90, 90, 90, 100, 90, 90])
        near, touch = _touch_stats_from_df(df, ref_high=100.0)
        assert touch == 3
        assert near == 3

    def test_no_touch_in_frame(self):
        df = _df([90] * 10)
        _, touch = _touch_stats_from_df(df, ref_high=100.0)
        assert touch is None

    def test_today_high_counts_as_touch(self):
        df = _df([90] * 10)
        _, touch = _touch_stats_from_df(df, ref_high=100.0, today_high=99.6)
        assert touch == 0

    def test_today_high_below_eps_not_touch(self):
        df = _df([90] * 10)
        _, touch = _touch_stats_from_df(df, ref_high=100.0, today_high=99.0)
        assert touch is None

    def test_gap_and_touch_share_reference(self):
        # breakout above ref: touch is 1 day ago even though period high > ref
        df = _df([90, 90, 90, 90, 90, 90, 90, 90, 102, 101])
        _, touch = _touch_stats_from_df(df, ref_high=100.0)
        assert touch == 1


class TestCalendarDayTouchAge:
    """Screener touch age is calendar days from the touch DATE to as_of.

    Business-day frames put a weekend between Friday's bar and Monday's, so a
    bar count (1) and a calendar count (3) differ: the published
    ``days_ago`` / ``days_since_touch`` must be the calendar count, exactly
    like ``trading.week52.math.calendar_days_between``.
    """

    def _bday_frame(self, highs, start="2026-11-23"):
        idx = pd.bdate_range(start, periods=len(highs))
        return pd.DataFrame(
            {'high': highs, 'low': [h * 0.98 for h in highs], 'close': [h * 0.99 for h in highs]},
            index=idx,
        )

    def test_touch_across_weekend_is_calendar_not_bars(self):
        # Mon 23 .. Fri 27 (touch) .. Mon 30: 1 bar back, 3 calendar days back.
        df = self._bday_frame([90, 90, 90, 90, 100, 90])
        near, touch = _touch_stats_from_df(df, ref_high=100.0, as_of="2026-11-30")
        assert (near, touch) == (3, 3)

    def test_naive_utc_stamps_use_ist_session_date(self):
        # Daily bars stamp 18:30 UTC of the prior day; naive stamps are UTC
        # candle indexes, so 2026-11-26 18:30 is the Fri 27 IST session.
        idx = pd.DatetimeIndex([
            pd.Timestamp("2026-11-24 18:30"),
            pd.Timestamp("2026-11-26 18:30"),
            pd.Timestamp("2026-11-29 18:30"),
        ])
        df = pd.DataFrame(
            {'high': [90.0, 100.0, 90.0], 'low': [88.0, 98.0, 88.0], 'close': [89.0, 99.0, 89.0]},
            index=idx,
        )
        near, touch = _touch_stats_from_df(df, ref_high=100.0, as_of="2026-11-30")
        assert (near, touch) == (3, 3)

    def test_touch_stamp_time_of_day_does_not_floor_the_age(self):
        # Session-close stamps (15:30 IST): date subtraction, not elapsed
        # 24h periods, so Fri -> Mon is 3 even at Monday 00:00.
        idx = pd.DatetimeIndex([
            pd.Timestamp("2026-11-27 15:30", tz=config.IST),
            pd.Timestamp("2026-11-30 15:30", tz=config.IST),
        ])
        df = pd.DataFrame(
            {'high': [100.0, 90.0], 'low': [98.0, 88.0], 'close': [99.0, 89.0]},
            index=idx,
        )
        _, touch = _touch_stats_from_df(df, ref_high=100.0, as_of="2026-11-30")
        assert touch == 3

    def test_retest_window_stays_five_calendar_days(self):
        # Window parity: 5 calendar days back is a retest, 6 is fresh, even
        # though the 6-calendar-day touch is only 4 bars back from Monday.
        for touch_pos, expected_touch, expected_bucket in ((2, 5, 'retest'), (1, 6, 'fresh')):
            highs = [90] * 6
            highs[touch_pos] = 100
            df = self._bday_frame(highs)
            _, touch = _touch_stats_from_df(df, ref_high=100.0, as_of="2026-11-30")
            assert touch == expected_touch
            assert classify_approach(False, touch) == expected_bucket

    def test_no_usable_date_never_substitutes_bars(self):
        df = pd.DataFrame(
            {'high': [90.0, 100.0, 90.0], 'low': [88.0, 98.0, 88.0], 'close': [89.0, 99.0, 89.0]},
            index=pd.RangeIndex(3),
        )
        near, touch = _touch_stats_from_df(df, ref_high=100.0, as_of="2026-11-30")
        assert near is None
        assert touch is None

class TestIsLikelyEtf:
    def test_flags_etfs(self):
        for sym in ('LIQUIDBEES', 'NIFTYBEES', 'LIQUIDETF', 'EBBETF0430',
                    'AONELIQUID', 'GROWWLIQID', 'CASHIETF', 'LIQUID1'):
            assert is_likely_etf(sym) is True, sym

    def test_keeps_equities(self):
        for sym in ('RELIANCE', 'BHEL', 'DBOL', 'ZIMLAB', 'GLOBAL', 'BOSCH-HCIL'):
            assert is_likely_etf(sym) is False, sym

    def test_exclude_flag(self, monkeypatch):
        monkeypatch.delenv('SCREENER_EXCLUDE_ETFS', raising=False)
        assert exclude_etfs_from_screener() is True
        monkeypatch.setenv('SCREENER_EXCLUDE_ETFS', '0')
        assert exclude_etfs_from_screener() is False


class TestFillTouchAndApproach:
    def _stock(self, symbol, high_52w, price, **kw):
        row = {
            'symbol': symbol, 'high_52w': high_52w, 'upstox_price': price,
            'tv_price': price, 'to_52w_high': round((high_52w - price) / high_52w * 100, 2),
            'touched_52w': False, 'days_ago': None,
            'rsi': 60.0, 'adx': 25.0, 'volume_m': 1.0,
        }
        row.update(kw)
        return row

    def test_retest_and_price_refresh(self):
        from api.screener_api.screener_52w import _fill_days_ago_from_upstox

        # touched 2 sessions ago at 100, now closed at 99*0.99
        api = FakeAPI({'RETEST': _df([90, 90, 90, 90, 90, 90, 90, 99, 100, 99])})
        stock = self._stock('RETEST', 100.0, 98.0)
        _fill_days_ago_from_upstox([stock], api, True, 1.0)
        assert stock['approach_type'] == 'retest'
        assert stock['approach_rank'] == 2
        assert stock['days_since_touch'] == 2
        # price refreshed from latest daily close (99 * 0.99)
        assert stock['upstox_price'] == round(99 * 0.99, 2)

    def test_fresh_when_no_touch_in_frame(self):
        from api.screener_api.screener_52w import _fill_days_ago_from_upstox

        api = FakeAPI({'FRESH': _df([90] * 10)})
        stock = self._stock('FRESH', 100.0, 97.0)
        _fill_days_ago_from_upstox([stock], api, True, 1.0)
        assert stock['approach_type'] == 'fresh'
        assert stock['approach_rank'] == 0
        assert stock['days_since_touch'] is None

    def test_touched_rank_is_default(self):
        from api.screener_api.screener_52w import _fill_days_ago_from_upstox

        api = FakeAPI({'TOUCHED': _df([90] * 10)})
        # ltp_fresh keeps the hand-set touched flag (no price sync overwrites it).
        stock = self._stock('TOUCHED', 100.0, 99.6, touched_52w=True, ltp_fresh=True)
        _fill_days_ago_from_upstox([stock], api, True, 1.0)
        assert stock['approach_type'] == 'touched'
        assert stock['approach_rank'] == 1

    def test_intraday_ltp_kept(self):
        from api.screener_api.screener_52w import _fill_days_ago_from_upstox

        api = FakeAPI({'LTP': _df([90] * 10)})
        stock = self._stock('LTP', 100.0, 99.5, ltp_fresh=True)
        _fill_days_ago_from_upstox([stock], api, True, 1.0)
        assert stock['upstox_price'] == 99.5
        # 99.5 is within eps of 100 -> touched today (Days Ago=0) -> touched
        # class, consistent with touched-by-recency bucketing; LTP still kept
        assert stock['approach_type'] == 'touched'
        assert stock['touched_52w'] is True
        assert stock['days_since_touch'] == 0

    def test_no_api_leaves_rows_untouched(self):
        from api.screener_api.screener_52w import _fill_days_ago_from_upstox

        stock = self._stock('X', 100.0, 98.0)
        _fill_days_ago_from_upstox([stock], None, False, 1.0)
        assert 'approach_type' not in stock


class TestTouchRecorderUniverse:
    def test_covers_full_52w_universe(self):
        from scripts.record_52w_touches import TOUCH_SCREENER_UNIVERSE

        assert '52w_high' in TOUCH_SCREENER_UNIVERSE
        assert 'trending' in TOUCH_SCREENER_UNIVERSE


class TestScreenerReadCounts:
    """One 90d frame and one bulk range payload per cold screen."""

    def _row(self, symbol, price):
        return {
            'name': symbol, 'close': price, 'change': 1.0,
            'price_52_week_high': 1000.0, 'ADX': 25.0, 'ATR': 10.0,
            'Perf.W': 1.0, 'RSI': 60.0, 'Stoch.K': 60.0, 'gap': 0.0,
            'premarket_change': 0.0, 'impact_score': 5.0,
            'market_cap_basic': 1_000_000_000_000, 'volume': 5_000_000,
            'sector': 'Tech', 'reversal_signal': 'BULLISH',
        }

    def test_one_daily_frame_and_one_bulk_range_load(self):
        import pandas as pd
        from api.screener_api import screener_scan as scan
        from upstox_trader.config_and_utils.free_indian_apis import TradingAPIFactory
        import trading.week52.ranges as ranges
        import trending_upside

        base = datetime.now(config.IST).replace(hour=0, minute=0, second=0, microsecond=0)

        def daily(touch_day):
            n = 90
            highs = [970.0] * n
            highs[-1 - touch_day] = 1000.0
            idx = [base - timedelta(days=n - 1 - i) for i in range(n)]
            return pd.DataFrame({'high': highs}, index=pd.DatetimeIndex(idx))

        frames = {'TODAY': daily(0), 'SIX': daily(6)}
        prices = {'TODAY': 999.5, 'SIX': 980.0}

        class Api:
            def get_instrument_key(self, symbol):
                return f'NSE_EQ|{symbol}'

            def _minutes(self, symbol):
                closes = [prices[symbol]] * 20
                return pd.DataFrame({
                    'open': closes, 'high': [p + 1 for p in closes],
                    'low': [p - 1 for p in closes], 'close': closes,
                    'volume': [100000] * 20,
                })

            def fetch_historical_data_v3(self, symbol, unit='minutes', **kwargs):
                return frames[symbol] if unit == 'days' else self._minutes(symbol)

            def fetch_intraday_data_v3(self, symbol, **kwargs):
                return self._minutes(symbol)

        bulk = {sym: {'high': 1000.0, 'low': 900.0, 'close': p}
                for sym, p in prices.items()}
        daily_calls = []
        bulk_calls = []
        per_symbol_calls = []
        real_fetch = scan._fetch_90d_daily

        def counted_fetch(*args, **kwargs):
            daily_calls.append(1)
            return real_fetch(*args, **kwargs)

        def counted_bulk():
            bulk_calls.append(1)
            return bulk

        def counted_per_symbol(symbol):
            per_symbol_calls.append(symbol)
            return bulk.get(symbol)

        tv_df = pd.DataFrame([self._row('TODAY', 999.5), self._row('SIX', 980.0)])
        with patch.object(scan, '_fetch_90d_daily', counted_fetch), \
             patch.object(ranges, 'load_all_52w_ranges', counted_bulk), \
             patch.object(ranges, 'get_52w_range', counted_per_symbol), \
             patch.object(trending_upside, 'fetch_trending_stocks', return_value=tv_df), \
             patch.object(TradingAPIFactory, 'create_from_config', return_value=Api()):
            data = scan.fetch_screener_data(
                provider='upstox', mode='intraday', screener='touched_52w_high',
            )

        assert len(daily_calls) == 2
        assert len(bulk_calls) == 1
        assert per_symbol_calls == []
        touched = {s['symbol']: s for s in data['touched']}
        approaching = {s['symbol']: s for s in data['approaching']}
        assert touched['TODAY']['days_ago'] == 0
        assert touched['TODAY']['days_since_touch'] == 0
        assert touched['TODAY']['touched_52w'] is True
        assert touched['TODAY']['approach_type'] == 'touched'
        assert touched['TODAY']['approach_rank'] == 1
        assert approaching['SIX']['approach_type'] == 'fresh'
        assert approaching['SIX']['approach_rank'] == 0
        assert approaching['SIX']['days_ago'] == 6
        assert approaching['SIX']['days_since_touch'] == 6
        assert approaching['SIX']['touched_52w'] is False


class TestUnmappedSymbolsDropped:
    def test_unmapped_symbol_excluded_when_api_available(self):
        from api.screener_api.screener_52w import fetch_52w_high_data

        class ApiWithKeys:
            def get_instrument_key(self, symbol):
                return None if symbol == 'DAICHI' else f'NSE_EQ|{symbol}'
                return None if symbol == 'DAICHI' else 'NSE_EQ|%s' % symbol

        ranges = {
            'DAICHI': {'high': 369.9, 'low': 200.0, 'close': 364.8},
            'RELIANCE': {'high': 2550.0, 'low': 2000.0, 'close': 2500.0},
        }
        with patch(
            'api.screener_api.screener_52w.load_all_52w_ranges', return_value=ranges,
        ), patch(
            'api.screener_api.screener_52w._create_upstox_api', return_value=(ApiWithKeys(), True),
        ), patch(
            'api.screener_api.screener_52w._enrich_with_touch_history',
        ), patch(
            'api.screener_api.screener_52w._fetch_90d_daily', return_value=None,
        ):
            data = fetch_52w_high_data(provider='upstox', profile_filters={'min_turnover_cr': 0})
        symbols = [s['symbol'] for s in data['approaching'] + data['touched']]
        assert 'DAICHI' not in symbols
        assert 'RELIANCE' in symbols

    def test_all_kept_without_api(self):
        from api.screener_api.screener_52w import fetch_52w_high_data

        ranges = {
            'DAICHI': {'high': 369.9, 'low': 200.0, 'close': 364.8},
        }
        with patch(
            'api.screener_api.screener_52w.load_all_52w_ranges', return_value=ranges,
        ), patch(
            'api.screener_api.screener_52w._create_upstox_api', return_value=(None, False),
        ), patch(
            'api.screener_api.screener_52w._enrich_with_touch_history',
        ):
            data = fetch_52w_high_data(provider='other', profile_filters={'min_turnover_cr': 0})
        symbols = [s['symbol'] for s in data['approaching'] + data['touched']]
        assert 'DAICHI' in symbols


def test_fetch_90d_daily_is_strict_for_completed_session(monkeypatch):
    """The touch/price refresh must not accept a completed session behind."""
    import market_feed
    from api.screener_api import screener_scan as scan

    seen: dict = {}

    def fake_frame(symbol, timeframe, **kwargs):
        seen.update(kwargs)
        return pd.DataFrame(
            {'high': [100.0], 'low': [90.0], 'close': [95.0]},
            index=pd.date_range('2026-01-01', periods=1, tz='UTC'),
        )

    monkeypatch.setattr(market_feed, 'frame', fake_frame)
    df = scan._fetch_90d_daily(None, 'AAA')
    assert df is not None
    assert seen.get('max_lag_sessions') == 0

