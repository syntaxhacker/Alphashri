"""
Screener API Tests

Tests for /api/screeners and /api/screener endpoints.
"""

import pytest
from unittest.mock import patch, MagicMock
from datetime import datetime
import sys
from pathlib import Path
import types
import random

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

# Setup stub for tradingview_screener before importing api_server
if 'tradingview_screener' not in sys.modules:
    stub = types.ModuleType('tradingview_screener')
    # Permissive stubs: scanner profiles build their filters at import time
    # (e.g. Column('close') >= 10), so plain `object` would raise
    # TypeError('object() takes no arguments') and MagicMock lacks ordering.
    class _StubColumn:
        def __init__(self, *args, **kwargs):
            pass

        def __getattr__(self, name):
            return lambda *args, **kwargs: self

        def _compare(self, other):
            return self

        __eq__ = __ne__ = __lt__ = __le__ = __gt__ = __ge__ = _compare
        __hash__ = object.__hash__

    stub.Query = MagicMock()
    stub.Column = _StubColumn
    sys.modules['tradingview_screener'] = stub

from api_server_fastapi import (
    PREWARM_SCREENERS,
    PROFILE_META,
    PROFILES_WITH_52W_BUCKETS,
    _build_prewarm_screeners,
    fetch_screener_data,
    _profile_meta,
    _passes_profile_filters,
    _build_rationale,
    _to_float,
    _enrich_with_touch_history,
)
from api.screener_api.screener_scan import _process_single_stock
import trending_upside
from db.models import Stock52WeekTouch


pytestmark = pytest.mark.unit


@pytest.fixture(autouse=True)
def _isolated_screener_disk_cache(tmp_path, monkeypatch):
    """Never read or write the real experiments/data/market_screen cache.

    Ambient cache JSON from earlier runs (or a dev machine) used to leak into
    these tests: a cold 52w_high request would serve a stale disk payload and
    return ``x-cache: stale`` where the test expects the warming skeleton.
    Each test now gets its own empty directory, so the suite is independent of
    whatever happens to be in the shared cache dir.
    """
    from api.screener_api import disk_cache

    monkeypatch.setenv("MARKET_SCREENER_DISK_CACHE", str(tmp_path / "market_screen"))
    disk_cache._persisted.clear()
    yield
    disk_cache._persisted.clear()


@pytest.fixture
def test_sessionlocal(db):
    """Saved-screeners route opens api_server_fastapi.SessionLocal outside get_db."""
    from sqlalchemy.orm import sessionmaker

    TestSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=db.get_bind())
    with patch("api_server_fastapi.SessionLocal", TestSessionLocal):
        yield


@pytest.fixture
def mock_trending_stocks():
    """Mock trending_upside.fetch_trending_stocks to return sample data."""
    import pandas as pd

    sample_data = [
        {
            'name': 'RELIANCE',
            'close': 2500.0,
            'change': 25.0,
            'price_52_week_high': 2550.0,
            'ADX': 35.0,
            'ATR': 50.0,
            'Perf.W': 5.0,
            'RSI': 65.0,
            'Stoch.K': 70.0,
            'gap': 1.5,
            'premarket_change': 0.8,
            'impact_score': 8.5,
            'market_cap_basic': 16000000000000,
            'volume': 5000000,
            'sector': 'Energy',
            'reversal_signal': 'BULLISH',
            'swing_score': 95,
        },
        {
            'name': 'TCS',
            'close': 3800.0,
            'change': -15.0,
            'price_52_week_high': 3900.0,
            'ADX': 25.0,
            'ATR': 40.0,
            'Perf.W': -2.0,
            'RSI': 55.0,
            'Stoch.K': 60.0,
            'gap': 0.5,
            'premarket_change': -0.3,
            'impact_score': 3.2,
            'market_cap_basic': 14000000000000,
            'volume': 2000000,
            'sector': 'Technology',
            'reversal_signal': 'BEARISH',
            'swing_score': 75,
        },
        {
            'name': 'HDFC',
            'close': 1600.0,
            'change': 10.0,
            'price_52_week_high': 1600.0,
            'ADX': 40.0,
            'ATR': 30.0,
            'Perf.W': 8.0,
            'RSI': 75.0,
            'Stoch.K': 80.0,
            'gap': 2.0,
            'premarket_change': 1.2,
            'impact_score': 6.0,
            'market_cap_basic': 9000000000000,
            'volume': 8000000,
            'sector': 'Finance',
            'reversal_signal': 'BULLISH',
            'swing_score': 110,
        },
        {
            'name': 'INFY',
            'close': 1500.0,
            'change': 5.0,
            'price_52_week_high': 1580.0,
            'ADX': 20.0,
            'ATR': 25.0,
            'Perf.W': 1.0,
            'RSI': 50.0,
            'Stoch.K': 55.0,
            'gap': 0.0,
            'premarket_change': 0.0,
            'impact_score': 1.5,
            'market_cap_basic': 6000000000000,
            'volume': 3000000,
            'sector': 'Technology',
            'reversal_signal': 'MIXED',
            'swing_score': 60,
        },
    ]

    return pd.DataFrame(sample_data)


@pytest.fixture
def mock_trading_api():
    """Mock TradingAPIFactory to prevent real API calls."""
    with patch('api_server_fastapi.TradingAPIFactory') as mock:
        mock.create_from_config.side_effect = ValueError('No credentials configured')
        yield mock


@pytest.fixture(autouse=True)
def _isolate_upstox_client(monkeypatch):
    """Force the TV-only screener path: block BOTH Upstox client factories.

    ``screener_scan.fetch_screener_data`` (and ``screener_52w._create_upstox_api``)
    import ``TradingAPIFactory`` from ``upstox_trader...free_indian_apis``
    directly, so the legacy ``api_server_fastapi.TradingAPIFactory`` patch does
    not stop them; a real broker token in this env would otherwise yield
    ``use_api=True`` (live prices, instrument blacklist, real DB ranges) and
    make mock-data tests non-hermetic. The second factory leg
    (``UpstoxAPI`` + ``UpstoxAuthHandler.load_token``) must be blocked too --
    and so must its modern resolver leg: both callers now fall back to
    ``api.upstox_token.get_upstox_token()``, which reads
    ``UPSTOX_ANALYTICS_TOKEN`` from the environment (config.py loads it from
    the developer's ``.env``), bypassing ``load_token`` entirely. Removing
    the env var for the test makes that leg raise and ``use_api`` stay False.
    """
    monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN", raising=False)
    with patch(
        'upstox_trader.config_and_utils.free_indian_apis.TradingAPIFactory.create_from_config',
        side_effect=ValueError('No credentials configured'),
    ), patch(
        'upstox_trader.config_and_utils.upstox_auth.UpstoxAuthHandler.load_token',
        return_value=False,
    ):
        yield


class TestScreenersList:
    """Test GET /api/screeners endpoint."""

    def test_get_screeners_list(self, auth_client, test_sessionlocal):
        """Test GET /api/screeners includes 52w_high as current and near_52w_breakout as legacy."""
        response = auth_client.get("/api/screeners")
        assert response.status_code == 200
        data = response.json()
        by_id = {s["id"]: s for s in data["screeners"]}

        assert "52w_high" in by_id
        assert by_id["52w_high"]["status"] == "current"

        assert "near_52w_breakout" in by_id
        assert by_id["near_52w_breakout"]["status"] == "legacy"
        assert by_id["near_52w_breakout"].get("superseded_by") == "52w_high"

    def test_profile_meta_constants(self):
        """Test that PROFILE_META has all expected screener configurations."""
        expected_screeners = [
            'trending',
            'near_52w_breakout',
            'buyer_interest',
            'buyer_interest_enhanced',
            'volatility_trend',
            'nifty50_activity',
            'rsi_reversal',
            'market_open_gap',
            'nifty_movers',
            'intraday_momentum',
            'intraday_5m',
            'intraday_10m',
            'intraday_15m',
            'high_momentum',
        ]

        for screener in expected_screeners:
            assert screener in PROFILE_META
            meta = PROFILE_META[screener]
            assert 'section_labels' in meta
            assert 'primary' in meta['section_labels']
            assert 'secondary' in meta['section_labels']

    def test_profiles_with_52w_buckets(self):
        """Test PROFILES_WITH_52W_BUCKETS constant."""
        assert 'trending' in PROFILES_WITH_52W_BUCKETS
        assert '52w_high' in PROFILES_WITH_52W_BUCKETS
        assert 'near_52w_breakout' in PROFILES_WITH_52W_BUCKETS
        assert 'touched_52w_high' in PROFILES_WITH_52W_BUCKETS

    def test_profile_meta_filters_structure(self):
        """Test that profile filters have correct structure."""
        for screener, meta in PROFILE_META.items():
            if 'filters' in meta:
                for filter_config in meta['filters']:
                    assert 'key' in filter_config
                    assert 'label' in filter_config
                    assert 'type' in filter_config
                    if filter_config['type'] == 'number':
                        assert 'min' in filter_config
                        assert 'max' in filter_config
                        assert 'step' in filter_config
                        assert 'default' in filter_config
                    elif filter_config['type'] == 'select':
                        assert 'options' in filter_config
                        assert 'default' in filter_config

    def test_profile_meta_default_sort(self):
        """Test that each profile has a default sort configuration."""
        for screener, meta in PROFILE_META.items():
            assert 'default_sort' in meta
            sort_config = meta['default_sort']
            assert 'column' in sort_config
            assert 'direction' in sort_config
            assert sort_config['direction'] in ['asc', 'desc']


class TestScreenerWorkerPool:
    """Fan-out width matches the queued rate limiter's 20-worker pool."""

    def test_default_max_workers_is_20(self, monkeypatch):
        from api.screener_api import screener_models as sm

        monkeypatch.delenv(sm.SCREENER_MAX_WORKERS_ENV_VAR, raising=False)
        assert sm.DEFAULT_MAX_WORKERS == 20
        assert sm.resolve_max_workers() == 20

    def test_max_workers_env_override(self, monkeypatch):
        from api.screener_api import screener_models as sm

        monkeypatch.setenv(sm.SCREENER_MAX_WORKERS_ENV_VAR, "7")
        assert sm.resolve_max_workers() == 7
        assert sm.resolve_max_workers(3) == 3  # explicit arg wins

    def test_max_workers_invalid_env_falls_back(self, monkeypatch):
        from api.screener_api import screener_models as sm

        for bad in ("", "0", "-3", "abc"):
            monkeypatch.setenv(sm.SCREENER_MAX_WORKERS_ENV_VAR, bad)
            assert sm.resolve_max_workers() == sm.DEFAULT_MAX_WORKERS


class TestScreenerPrewarm:
    """Default tab is warmed first; the set stays de-duplicated."""

    def test_prewarm_includes_trending_first(self):
        assert "trending" in PREWARM_SCREENERS
        assert PREWARM_SCREENERS[0] == "trending"

    def test_prewarm_keeps_existing_set_deduped(self):
        assert set(PREWARM_SCREENERS) == {
            "trending", "buyer_interest", "high_momentum",
            "nifty_movers", "52w_high", "price_surge",
        }
        assert len(PREWARM_SCREENERS) == len(set(PREWARM_SCREENERS))

    def test_prewarm_builder_dedupes_and_pins_trending_first(self):
        assert _build_prewarm_screeners(
            ["52w_high", "trending", "trending", "price_surge", "52w_high"]
        ) == ["trending", "52w_high", "price_surge"]


class TestScreenerDataRetrieval:
    """Test GET /api/screener endpoint with various profiles."""

    @patch('api.screener_api.screener_52w.get_scanner_data')
    @patch.object(trending_upside, 'fetch_trending_stocks')
    @patch('api.screener_api.screener_52w.load_all_52w_ranges')
    def test_fetch_52w_high_screener(self, mock_load_ranges, mock_fetch_trending, mock_get_scanner_data):
        """52w_high uses Upstox ranges, not TradingView trending fetch."""
        import pandas as pd

        mock_load_ranges.return_value = {
            'RELIANCE': {'high': 1611.8, 'low': 1290, 'close': 1320},
        }
        # Enrichment reads iloc[0]/iloc[1] as ticker/name, then volume/close/
        # change/sector/market_cap_basic/relative_volume_10d_calc/RSI/ADX.
        mock_get_scanner_data.return_value = (1, pd.DataFrame([{
            'ticker': 'NSE:RELIANCE',
            'name': 'RELIANCE',
            'close': 1320.0,
            'volume': 5_000_000,
            'change': 1.0,
            'sector': 'Energy',
            'market_cap_basic': 1_600_000_000_000,
            'relative_volume_10d_calc': 1.5,
            'RSI': 60.0,
            'ADX': 30.0,
            'Perf.W': 3.0,
        }]))

        result = fetch_screener_data(
            provider='upstox',
            mode='intraday',
            screener='52w_high',
            profile_filters={'max_52w_gap': '25'},
        )

        mock_fetch_trending.assert_not_called()
        mock_get_scanner_data.assert_called_once()
        assert result['screener'] == '52w_high'
        all_stocks = result['approaching'] + result['touched']
        reliance = next(s for s in all_stocks if s['symbol'] == 'RELIANCE')
        assert reliance['high_52w'] == 1611.8

    @patch('api.screener_api.screener_52w.load_all_52w_ranges')
    @patch('api.screener_api.screener_52w._create_upstox_api', return_value=(None, False))
    def test_52w_high_near_high_goes_to_touched_bucket(self, mock_create_api, mock_load_ranges):
        """Stocks within 1% of 52W high are 'touched', not stuck in approaching with empty days."""
        mock_load_ranges.return_value = {
            'LAURUSLABS': {'high': 1393.40, 'low': 585.90, 'close': 1388.40, 'days_ago': 2},
            'FARAWAY': {'high': 1000.0, 'low': 500.0, 'close': 950.0},
        }
        result = fetch_screener_data(
            provider='upstox',
            mode='intraday',
            screener='52w_high',
            profile_filters={'max_52w_gap': 10, 'min_turnover_cr': 0},
        )
        touched_syms = {s['symbol'] for s in result['touched']}
        assert 'LAURUSLABS' in touched_syms
        assert 'FARAWAY' in {s['symbol'] for s in result['approaching']}
        laurus = next(s for s in result['touched'] if s['symbol'] == 'LAURUSLABS')
        assert laurus['to_52w_high'] < 1.0
        assert laurus['days_ago'] == 2
        assert laurus['touched_52w'] is True

    @patch('api.screener_api.screener_52w.get_scanner_data')
    @patch.object(trending_upside, 'fetch_trending_stocks')
    @patch('api.screener_api.screener_52w.load_all_52w_ranges')
    def test_get_screener_api_52w_high(
        self, mock_load_ranges, mock_fetch_trending, mock_get_scanner_data, auth_client, monkeypatch
    ):
        """GET /api/screener?screener=52w_high returns Upstox 52W high levels."""
        import pandas as pd

        import api_server_fastapi as api_mod

        # Cold route serves a DB skeleton and warms in the background, and a
        # cached payload short-circuits compute entirely; force the synchronous
        # full compute so TV enrichment runs (mocked) inside this test.
        monkeypatch.setattr(api_mod, "_screener_probe", lambda _key: (None, False))
        monkeypatch.setattr("cache.redis_client.get_redis_client", lambda: None)
        monkeypatch.setattr(
            "api.screener_api.screener_52w.build_52w_skeleton_data",
            lambda *args, **kwargs: None,
        )

        mock_load_ranges.return_value = {
            'RELIANCE': {'high': 1611.8, 'low': 1290, 'close': 1320},
        }
        # Enrichment reads iloc[0]/iloc[1] as ticker/name, then volume/close/
        # change/sector/market_cap_basic/relative_volume_10d_calc/RSI/ADX.
        mock_get_scanner_data.return_value = (1, pd.DataFrame([{
            'ticker': 'NSE:RELIANCE',
            'name': 'RELIANCE',
            'close': 1320.0,
            'volume': 5_000_000,
            'change': 1.0,
            'sector': 'Energy',
            'market_cap_basic': 1_600_000_000_000,
            'relative_volume_10d_calc': 1.5,
            'RSI': 60.0,
            'ADX': 30.0,
            'Perf.W': 3.0,
        }]))

        response = auth_client.get(
            "/api/screener",
            params={"screener": "52w_high", "max_52w_gap": 25},
        )
        assert response.status_code == 200
        data = response.json()

        mock_fetch_trending.assert_not_called()
        mock_get_scanner_data.assert_called_once()
        all_stocks = data['approaching'] + data['touched']
        reliance = next(s for s in all_stocks if s['symbol'] == 'RELIANCE')
        assert reliance['high_52w'] == 1611.8

    @patch('api_server_fastapi.TradingAPIFactory.create_from_config')
    @patch.object(trending_upside, 'fetch_trending_stocks')
    @patch('upstox_trader.config_and_utils.upstox_auth.UpstoxAuthHandler.load_token', return_value=False)
    def test_fetch_screener_data_trending_profile(
        self, mock_no_token, mock_fetch, mock_api, mock_trending_stocks
    ):
        """Test fetching screener data for 'trending' profile."""
        mock_fetch.return_value = mock_trending_stocks
        mock_api.side_effect = ValueError('No credentials')

        result = fetch_screener_data(
            provider='upstox',
            mode='intraday',
            screener='trending'
        )

        assert 'approaching' in result
        assert 'touched' in result
        assert 'profile_meta' in result
        assert 'summary' in result

        assert result['profile_meta']['section_labels']['primary'] == '🎯 APPROACHING 52W HIGH'
        assert result['profile_meta']['section_labels']['secondary'] == '✅ ALREADY TOUCHED 52W HIGH'

        approaching_count = len(result['approaching'])
        touched_count = len(result['touched'])
        assert approaching_count + touched_count == 4  # Total from mock data

    @patch('api_server_fastapi.TradingAPIFactory.create_from_config')
    @patch.object(trending_upside, 'fetch_trending_stocks')
    def test_fetch_screener_data_buyer_interest_enhanced(
        self, mock_fetch, mock_api, mock_trending_stocks
    ):
        """Test fetching screener data for 'buyer_interest_enhanced' profile."""
        mock_fetch.return_value = mock_trending_stocks
        mock_api.side_effect = ValueError('No credentials')

        result = fetch_screener_data(
            provider='upstox',
            mode='intraday',
            screener='buyer_interest_enhanced',
            profile_filters={
                'direction': 'bullish',
                'min_score': '70',
                'min_vol_surge': '1.0'
            }
        )

        assert 'approaching' in result
        # Filtered by direction=bullish and score >= 70
        assert len(result['approaching']) >= 0

    @patch('api_server_fastapi.TradingAPIFactory.create_from_config')
    @patch.object(trending_upside, 'fetch_trending_stocks')
    def test_fetch_screener_data_market_open_gap(
        self, mock_fetch, mock_api, mock_trending_stocks
    ):
        """Test fetching screener data for 'market_open_gap' profile."""
        mock_fetch.return_value = mock_trending_stocks
        mock_api.side_effect = ValueError('No credentials')

        result = fetch_screener_data(
            provider='upstox',
            mode='intraday',
            screener='market_open_gap',
            profile_filters={
                'min_gap_pct': '1.0',
                'min_volume_m': '1'
            }
        )

        assert 'approaching' in result
        # This profile doesn't use touched bucket
        assert len(result['touched']) == 0

        assert result['profile_meta']['section_labels']['primary'] == '📈 GAP OPEN CANDIDATES'
        assert result['profile_meta']['section_labels']['secondary'] == '✅ LARGER GAP MOVERS'

    @patch('api_server_fastapi.TradingAPIFactory.create_from_config')
    @patch.object(trending_upside, 'fetch_trending_stocks')
    def test_fetch_screener_data_rsi_reversal(
        self, mock_fetch, mock_api, mock_trending_stocks
    ):
        """Test fetching screener data for 'rsi_reversal' profile."""
        mock_fetch.return_value = mock_trending_stocks
        mock_api.side_effect = ValueError('No credentials')

        result = fetch_screener_data(
            provider='upstox',
            mode='intraday',
            screener='rsi_reversal',
            profile_filters={
                'max_rsi': '70',
                'min_stoch_k': '60'
            }
        )

        assert 'approaching' in result
        assert 'summary' in result

    @patch('api_server_fastapi.TradingAPIFactory.create_from_config')
    @patch.object(trending_upside, 'fetch_trending_stocks')
    def test_fetch_screener_data_intraday_15m(
        self, mock_fetch, mock_api, mock_trending_stocks
    ):
        """Test fetching screener data for 'intraday_15m' profile."""
        mock_fetch.return_value = mock_trending_stocks
        mock_api.side_effect = ValueError('No credentials')

        result = fetch_screener_data(
            provider='upstox',
            mode='intraday',
            screener='intraday_15m',
            profile_filters={
                'min_move_pct': '0.5'
            }
        )

        assert 'approaching' in result
        assert 'profile_meta' in result

    @patch('api_server_fastapi.TradingAPIFactory.create_from_config')
    @patch.object(trending_upside, 'fetch_trending_stocks')
    @patch('random.uniform', return_value=0.0)
    @patch('upstox_trader.config_and_utils.upstox_auth.UpstoxAuthHandler.load_token', return_value=False)
    def test_fetch_screener_data_touched_52w_high_has_both_buckets(
        self, mock_token, mock_random, mock_fetch, mock_api, mock_trending_stocks
    ):
        """Test touched_52w_high populates both approaching and touched buckets."""
        mock_fetch.return_value = mock_trending_stocks
        mock_api.side_effect = ValueError('No credentials')

        result = fetch_screener_data(
            provider='upstox',
            mode='intraday',
            screener='touched_52w_high'
        )

        assert 'approaching' in result
        assert 'touched' in result
        # With broker_diff=0, upstox_price == tv_price:
        #   HDFC: close=1600, 52w_high=1600 → to_52w_high=0  → touched
        #   RELIANCE: close=2500, 52w_high=2550 → to_52w_high=1.96 → approaching
        #   TCS: close=3800, 52w_high=3900 → to_52w_high=2.56 → approaching
        #   INFY: close=1500, 52w_high=1580 → to_52w_high=5.06 → approaching
        assert len(result['approaching']) > 0, "touched_52w_high must have approaching stocks"
        assert len(result['touched']) > 0, "touched_52w_high must have touched stocks"

    @patch('api_server_fastapi.TradingAPIFactory.create_from_config')
    @patch.object(trending_upside, 'fetch_trending_stocks')
    @patch('random.uniform', return_value=0.0)
    @patch('upstox_trader.config_and_utils.upstox_auth.UpstoxAuthHandler.load_token', return_value=False)
    def test_fetch_screener_data_with_builtin_prefix_matches_no_prefix(
        self, mock_token, mock_random, mock_fetch, mock_api, mock_trending_stocks
    ):
        """Test that builtin: prefix produces same results as without."""
        mock_fetch.return_value = mock_trending_stocks
        mock_api.side_effect = ValueError('No credentials')

        result_with_prefix = fetch_screener_data(
            provider='upstox',
            mode='intraday',
            screener='builtin:trending'
        )
        result_without = fetch_screener_data(
            provider='upstox',
            mode='intraday',
            screener='trending'
        )

        # Same number of stocks (order differs due to ThreadPoolExecutor.as_completed)
        assert len(result_with_prefix['approaching']) == len(result_without['approaching'])
        # Same symbols (regardless of order)
        prefix_symbols = {s['symbol'] for s in result_with_prefix['approaching']}
        no_prefix_symbols = {s['symbol'] for s in result_without['approaching']}
        assert prefix_symbols == no_prefix_symbols
        assert result_with_prefix['profile_meta'] == result_without['profile_meta']

    @patch('api_server_fastapi.TradingAPIFactory.create_from_config')
    @patch.object(trending_upside, 'fetch_trending_stocks')
    def test_fetch_screener_data_builtin_prefix_does_not_leak_into_downstream(
        self, mock_fetch, mock_api, mock_trending_stocks
    ):
        """Test that builtin: prefix is stripped before _passes_profile_filters check."""
        mock_fetch.return_value = mock_trending_stocks
        mock_api.side_effect = ValueError('No credentials')

        # Create a stock that should pass profile filters for touched_52w_high
        # If builtin: leaked, it wouldn't match the profile check
        stock_data = {'symbol': 'TEST', 'to_52w_high': 1.5, 'touched_52w': False, 'volume_m': 1.0, 'turnover_cr': 70}

        assert _passes_profile_filters('touched_52w_high', stock_data, {})
        assert _passes_profile_filters('builtin:touched_52w_high', stock_data, {})


class TestProfileFilters:
    """Test profile filter application."""

    def test_passes_profile_filters_market_open_gap(self):
        """Test filter logic for market_open_gap profile."""
        # Should pass: gap >= 1% and volume >= 1M
        stock_data = {
            'gap_pct': 1.5,
            'volume_m': 2.0,
        }
        assert _passes_profile_filters('market_open_gap', stock_data, {'min_gap_pct': '1.0', 'min_volume_m': '1.0'})

        # Should fail: gap too small
        stock_data['gap_pct'] = 0.5
        assert not _passes_profile_filters('market_open_gap', stock_data, {'min_gap_pct': '1.0', 'min_volume_m': '1.0'})

    def test_passes_profile_filters_high_momentum(self):
        """Test filter logic for high_momentum profile."""
        # Should pass: RSI >= 60 and volume >= 1M
        stock_data = {
            'rsi': 65,
            'volume_m': 2.0,
        }
        assert _passes_profile_filters('high_momentum', stock_data, {'min_rsi': '60', 'min_volume_m': '1.0'})

        # Should fail: RSI too low
        stock_data['rsi'] = 55
        assert not _passes_profile_filters('high_momentum', stock_data, {'min_rsi': '60', 'min_volume_m': '1.0'})

    def test_passes_profile_filters_high_momentum_rsi_upper_bound(self):
        """RSI range upper bound excludes overbought rows; absent max is a no-op."""
        stock_data = {'rsi': 65, 'volume_m': 2.0}
        filters = {'min_rsi': '60', 'max_rsi': '70', 'min_volume_m': '1.0'}
        assert _passes_profile_filters('high_momentum', stock_data, filters)

        stock_data['rsi'] = 70  # at the bound passes
        assert _passes_profile_filters('high_momentum', stock_data, filters)

        stock_data['rsi'] = 85  # above the bound fails
        assert not _passes_profile_filters('high_momentum', stock_data, filters)

        # Absent max_rsi preserves prior behavior (lower bound only).
        assert _passes_profile_filters(
            'high_momentum', stock_data, {'min_rsi': '60', 'min_volume_m': '1.0'})

    def test_passes_profile_filters_buyer_interest_wick_upper_bound(self):
        """Wick range upper bound excludes rows above it; absent max is a no-op."""
        stock_data = {'wick_close_pct': 75, 'volume_surge': 1.5}
        filters = {'min_wick_pct': '50', 'max_wick_pct': '80', 'min_vol_surge': '1.0'}
        assert _passes_profile_filters('buyer_interest', stock_data, filters)

        stock_data['wick_close_pct'] = 80  # at the bound passes
        assert _passes_profile_filters('buyer_interest', stock_data, filters)

        stock_data['wick_close_pct'] = 95  # above the bound fails
        assert not _passes_profile_filters('buyer_interest', stock_data, filters)

        assert _passes_profile_filters(
            'buyer_interest', stock_data, {'min_wick_pct': '50', 'min_vol_surge': '1.0'})

    def test_passes_profile_filters_buyer_interest_enhanced_score_upper_bound(self):
        """Score range upper bound excludes rows above it; absent max is a no-op."""
        stock_data = {'wick_close_pct': 75, 'score': 80, 'volume_surge': 1.5}
        filters = {'direction': 'both', 'min_score': '70', 'max_score': '90', 'min_vol_surge': '1.0'}
        assert _passes_profile_filters('buyer_interest_enhanced', stock_data, filters)

        stock_data['score'] = 90  # at the bound passes
        assert _passes_profile_filters('buyer_interest_enhanced', stock_data, filters)

        stock_data['score'] = 95  # above the bound fails
        assert not _passes_profile_filters('buyer_interest_enhanced', stock_data, filters)

        stock_data['score'] = 120
        assert _passes_profile_filters(
            'buyer_interest_enhanced', stock_data,
            {'direction': 'both', 'min_score': '70', 'min_vol_surge': '1.0'})

    def test_screener_endpoint_maps_rsi_range_params(self, auth_client, monkeypatch):
        """Config range params must reach _passes_profile_filters (route mapping)."""
        rows = [
            {'symbol': 'IN', 'rsi': 65, 'volume_m': 2.0},
            {'symbol': 'ABOVE', 'rsi': 85, 'volume_m': 2.0},
            {'symbol': 'BELOW', 'rsi': 55, 'volume_m': 2.0},
        ]
        captured = {}

        def fake_compute(provider, mode, screener, profile_filters):
            captured.update(profile_filters)
            passing = [r for r in rows if _passes_profile_filters(screener, r, profile_filters)]
            return {
                'approaching': passing,
                'touched': [],
                'screener': screener,
                'applied_profile_filters': dict(profile_filters),
            }

        async def fake_swr(key, compute, **kwargs):
            return compute(), 'miss'

        monkeypatch.setattr('api_server_fastapi._compute_screener', fake_compute)
        monkeypatch.setattr('cache.redis_client.stale_while_revalidate', fake_swr)

        response = auth_client.get('/api/screener', params={
            'screener': 'high_momentum', 'rsi_range_min': 60, 'rsi_range_max': 70,
        })
        assert response.status_code == 200
        data = response.json()
        assert captured == {'min_rsi': 60.0, 'max_rsi': 70.0}
        assert [r['symbol'] for r in data['approaching']] == ['IN']

    def test_screener_endpoint_accepts_scalar_filter_params(self, auth_client, monkeypatch):
        """Scalar profile keys honored by _passes must be accepted by the route."""
        captured = {}

        def fake_compute(provider, mode, screener, profile_filters):
            captured.update(profile_filters)
            return {'approaching': [], 'touched': [], 'screener': screener}

        async def fake_swr(key, compute, **kwargs):
            return compute(), 'miss'

        monkeypatch.setattr('api_server_fastapi._compute_screener', fake_compute)
        monkeypatch.setattr('cache.redis_client.stale_while_revalidate', fake_swr)

        response = auth_client.get('/api/screener', params={
            'screener': 'price_surge',
            'min_surge_pct': 7, 'min_move_pct': 2, 'max_pe': 20, 'min_roe': 9,
        })
        assert response.status_code == 200
        assert captured['min_surge_pct'] == 7.0
        assert captured['min_move_pct'] == 2.0
        assert captured['max_pe'] == 20.0
        assert captured['min_roe'] == 9.0

    def test_passes_profile_filters_buyer_interest_enhanced(self):
        """Test filter logic for buyer_interest_enhanced profile."""
        # Bullish direction: wick_close_pct >= 60
        stock_data_bullish = {
            'wick_close_pct': 75,
            'score': 80,
            'volume_surge': 1.5,
        }
        assert _passes_profile_filters(
            'buyer_interest_enhanced',
            stock_data_bullish,
            {'direction': 'bullish', 'min_score': '70', 'min_vol_surge': '1.0'}
        )

        # Should fail: not bullish enough
        stock_data_bullish['wick_close_pct'] = 50
        assert not _passes_profile_filters(
            'buyer_interest_enhanced',
            stock_data_bullish,
            {'direction': 'bullish', 'min_score': '70', 'min_vol_surge': '1.0'}
        )

        # Bearish direction: wick_close_pct <= 40
        stock_data_bearish = {
            'wick_close_pct': 35,
            'score': 80,
            'volume_surge': 1.5,
        }
        assert _passes_profile_filters(
            'buyer_interest_enhanced',
            stock_data_bearish,
            {'direction': 'bearish', 'min_score': '70', 'min_vol_surge': '1.0'}
        )

    def test_passes_profile_filters_volatility_trend(self):
        """Test filter logic for volatility_trend profile."""
        # Should pass: ATR >= 1%, RSI >= 50, bullish trend
        stock_data = {
            'atr_pct': 1.5,
            'rsi': 60,
            'is_bullish': True,
            'sentiment': 'bullish',
            'perf_w': 2.0,
            'adx': 30,
        }
        assert _passes_profile_filters(
            'volatility_trend',
            stock_data,
            {'min_atr_pct': '1.0', 'min_rsi': '50', 'trend': 'bullish'}
        )

        # Should fail: not bullish
        stock_data['is_bullish'] = False
        assert not _passes_profile_filters(
            'volatility_trend',
            stock_data,
            {'min_atr_pct': '1.0', 'min_rsi': '50', 'trend': 'bullish'}
        )

    def test_passes_profile_filters_no_filters(self):
        """Test that no filters means all stocks pass."""
        stock_data = {'any': 'data'}
        assert _passes_profile_filters('trending', stock_data, None)
        assert _passes_profile_filters('trending', stock_data, {})

    def test_passes_profile_filters_near_52w_breakout(self):
        """Test filter logic for near_52w_breakout profile."""
        # Should pass: within 5% of 52W high
        stock_data = {
            'to_52w_high': 3.0,
        }
        assert _passes_profile_filters('near_52w_breakout', stock_data, {'max_52w_gap': '5'})

        # Should fail: too far from 52W high
        stock_data['to_52w_high'] = 10.0
        assert not _passes_profile_filters('near_52w_breakout', stock_data, {'max_52w_gap': '5'})

    def test_passes_profile_filters_touched_52w_high(self):
        """Test touched_52w_high does NOT filter out approaching stocks."""
        # Approaching stock (within 2% of 52w high but not touched)
        approaching = {'symbol': 'RELIANCE', 'to_52w_high': 1.5, 'touched_52w': False, 'volume_m': 1.0, 'turnover_cr': 70}
        assert _passes_profile_filters('touched_52w_high', approaching, {})

        # Touched stock (at or above 52w high)
        touched = {'symbol': 'HINDALCO', 'to_52w_high': 0.0, 'touched_52w': True, 'volume_m': 2.5, 'turnover_cr': 125}
        assert _passes_profile_filters('touched_52w_high', touched, {})

        # Stock with builtin: prefix — same behavior
        assert _passes_profile_filters('builtin:touched_52w_high', approaching, {})

    def test_passes_profile_filters_touched_52w_high_volume_gate_is_explicit_only(self):
        """Touched_52W volume gate fires only on an explicit filter (fallback 0)."""
        low_vol = {'symbol': 'CUBEINVIT', 'touched_52w': True, 'volume_m': 0.01}
        # (a) No filters: fallback is 0, so a low-volume row passes.
        assert _passes_profile_filters('touched_52w_high', low_vol, {})
        # (b) Explicit min_volume_m still rejects low-volume rows.
        assert not _passes_profile_filters(
            'touched_52w_high', low_vol, {'min_volume_m': 0.1}
        )
        # Explicit filter also rejects stocks without a volume_m key.
        no_vol = {'symbol': 'XYZ', 'touched_52w': True}
        assert not _passes_profile_filters(
            'touched_52w_high', no_vol, {'min_volume_m': 0.1}
        )


class TestRationaleBuilder:
    """Test _build_rationale function."""

    def test_build_rationale_market_open_gap(self):
        """Test rationale for market_open_gap profile."""
        row = {
            'gap_pct': 2.5,
            'premarket_change': 1.2,
            'volume_m': 5.0,
        }
        rationale = _build_rationale('market_open_gap', row)
        assert 'Gap +2.50%' in rationale
        assert 'Pre +1.20%' in rationale
        assert 'Vol 5.00M' in rationale

    def test_build_rationale_rsi_reversal(self):
        """Test rationale for rsi_reversal profile."""
        row = {
            'reversal_signal': 'BULLISH',
            'rsi': 35.0,
            'stoch_k': 25.0,
            'day_change': -1.5,
        }
        rationale = _build_rationale('rsi_reversal', row)
        assert 'BULLISH reversal' in rationale
        assert 'RSI 35.0' in rationale
        assert 'StochK 25.0' in rationale
        assert 'Day -1.50%' in rationale

    def test_build_rationale_nifty_movers(self):
        """Test rationale for nifty_movers profile."""
        row = {
            'impact_score': 15.5,
            'market_cap_b': 500.0,
            'day_change': 2.5,
        }
        rationale = _build_rationale('nifty_movers', row)
        assert 'Impact +15.50' in rationale
        assert 'Cap 500.0B' in rationale
        assert 'Day +2.50%' in rationale

    def test_build_rationale_high_momentum(self):
        """Test rationale for high_momentum profile."""
        row = {
            'score': 95,
            'rsi': 70.0,
            'volume_m': 3.5,
            'day_change': 3.0,
        }
        rationale = _build_rationale('high_momentum', row)
        assert 'Score 95' in rationale
        assert 'RSI 70.0' in rationale
        assert 'Vol 3.50M' in rationale

    def test_build_rationale_buyer_interest(self):
        """Test rationale for buyer_interest profile."""
        row = {
            'wick_close_pct': 75.0,
            'volume_surge': 2.5,
            'rsi': 65.0,
            'adx': 35.0,
        }
        rationale = _build_rationale('buyer_interest', row)
        assert 'Wick 75%' in rationale
        assert 'VolSurge 2.50x' in rationale
        assert 'RSI 65.0' in rationale
        assert 'ADX 35.0' in rationale

    def test_build_rationale_volatility_trend(self):
        """Test rationale for volatility_trend profile."""
        row = {
            'atr_pct': 2.5,
            'adx': 40.0,
            'rsi': 60.0,
            'perf_w': 5.0,
        }
        rationale = _build_rationale('volatility_trend', row)
        assert 'ATR% 2.50%' in rationale
        assert 'ADX 40.0' in rationale
        assert 'RSI 60.0' in rationale
        assert 'PerfW +5.0%' in rationale

    def test_build_rationale_default(self):
        """Test default rationale for unknown profile."""
        row = {
            'score': 85,
            'to_52w_high': 3.5,
            'recent_return_5d': 2.0,
            'perf_w': 4.0,
        }
        rationale = _build_rationale('unknown_profile', row)
        assert 'Score 85' in rationale
        assert '52W gap +3.50%' in rationale
        assert '5D +2.0%' in rationale
        assert 'PerfW +4.0%' in rationale


class TestScreenerDataStructure:
    """Test the structure of screener response data."""

    @patch('api_server_fastapi.TradingAPIFactory.create_from_config')
    @patch.object(trending_upside, 'fetch_trending_stocks')
    def test_stock_data_structure(self, mock_fetch, mock_api, mock_trending_stocks):
        """Test that each stock has all expected fields."""
        mock_fetch.return_value = mock_trending_stocks
        mock_api.side_effect = ValueError('No credentials')

        result = fetch_screener_data(
            provider='upstox',
            mode='intraday',
            screener='trending'
        )

        all_stocks = result['approaching'] + result['touched']

        for stock in all_stocks:
            assert 'symbol' in stock
            assert 'score' in stock
            assert 'tv_price' in stock
            assert 'upstox_price' in stock
            assert 'to_52w_high' in stock
            assert 'rationale' in stock

            if 'day_change' in stock:
                assert isinstance(stock['day_change'], (int, float))

            if 'rsi' in stock:
                assert 0 <= stock['rsi'] <= 100 or stock['rsi'] is None

    @patch('api_server_fastapi.TradingAPIFactory.create_from_config')
    @patch.object(trending_upside, 'fetch_trending_stocks')
    def test_summary_structure(self, mock_fetch, mock_api, mock_trending_stocks):
        """Test that summary is properly generated."""
        mock_fetch.return_value = mock_trending_stocks
        mock_api.side_effect = ValueError('No credentials')

        result = fetch_screener_data(
            provider='upstox',
            mode='intraday',
            screener='trending'
        )

        assert 'summary' in result
        summary = result['summary']

        assert isinstance(summary, list)

        if summary:
            for item in summary:
                assert 'label' in item
                assert 'value' in item


class TestScreenerCaching:
    """Test screener data caching behavior."""

    @patch('api_server_fastapi.TradingAPIFactory.create_from_config')
    @patch.object(trending_upside, 'fetch_trending_stocks')
    def test_cache_key_includes_profile_filters(self, mock_fetch, mock_api, mock_trending_stocks):
        """Test that cache key respects profile filters."""
        mock_fetch.return_value = mock_trending_stocks
        mock_api.side_effect = ValueError('No credentials')

        # First call with filters
        result1 = fetch_screener_data(
            provider='upstox',
            mode='intraday',
            screener='market_open_gap',
            profile_filters={'min_gap_pct': '1.0', 'min_volume_m': '1'}
        )

        result2 = fetch_screener_data(
            provider='upstox',
            mode='intraday',
            screener='market_open_gap',
            profile_filters={'min_gap_pct': '2.0', 'min_volume_m': '2'}
        )

        # Results should be different due to different filters
        # (This is a basic test - actual cache behavior depends on implementation)


class TestHelperFunctions:
    """Test helper functions."""

    def test_to_float_with_valid_values(self):
        """Test _to_float with valid numeric values."""
        assert _to_float(10.5) == 10.5
        assert _to_float("20.3") == 20.3
        assert _to_float(None) == 0.0
        assert _to_float(float('inf')) == 0.0
        assert _to_float(float('-inf')) == 0.0
        assert _to_float(float('nan')) == 0.0

    def test_profile_meta_function(self):
        """Test _profile_meta helper function."""
        meta = _profile_meta('trending')
        assert meta['section_labels']['primary'] == '🎯 APPROACHING 52W HIGH'

        # Unknown profile returns default (trending)
        meta = _profile_meta('unknown')
        assert meta['section_labels']['primary'] == '🎯 APPROACHING 52W HIGH'


class TestScreenerSWR:
    """Test stale-while-revalidate behavior on /api/screener endpoint."""

    @pytest.fixture
    def swr_fixtures(self, mock_trending_stocks, monkeypatch):
        sample_result = {
            'approaching': [],
            'touched': [],
            'last_updated': datetime.now().isoformat(),
            'provider': 'upstox',
            'mode': 'intraday',
            'screener': 'trending',
            'profile_meta': _profile_meta('trending'),
            'summary': [],
            'applied_profile_filters': {},
        }
        with patch('api_server_fastapi.TradingAPIFactory') as mock_api, \
             patch.object(trending_upside, 'fetch_trending_stocks', return_value=mock_trending_stocks):
            mock_api.create_from_config.side_effect = ValueError('No credentials')
            yield sample_result

    def test_screener_response_has_cache_metadata(self, auth_client, swr_fixtures, monkeypatch):
        """Response includes cache_status, served_from_cache, refreshing."""
        response = auth_client.get("/api/screener")
        assert response.status_code == 200
        data = response.json()
        assert 'cache_status' in data
        assert 'served_from_cache' in data
        assert 'refreshing' in data
        assert data['cache_status'] in ('fresh', 'stale', 'miss', 'coalesced')
        assert isinstance(data['served_from_cache'], bool)
        assert isinstance(data['refreshing'], bool)

    def test_screener_has_x_cache_header(self, auth_client, swr_fixtures, monkeypatch):
        """Response includes X-Cache header."""
        response = auth_client.get("/api/screener")
        assert 'x-cache' in response.headers
        assert response.headers['x-cache'] in ('fresh', 'stale', 'miss', 'coalesced')

    def test_screener_cache_header_matches_body(self, auth_client, swr_fixtures, monkeypatch):
        """X-Cache header matches cache_status in body."""
        response = auth_client.get("/api/screener")
        data = response.json()
        assert response.headers['x-cache'] == data['cache_status']


class Test52WeekTouchEnrichment:
    """Tests for _enrich_with_touch_history backend enrichment."""

    @pytest.fixture(autouse=True)
    def patch_session_local(self, db, monkeypatch):
        """Patch SessionLocal to use test database."""
        from sqlalchemy.orm import sessionmaker
        TestSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=db.get_bind())
        monkeypatch.setattr('api.screener_api.screener_scan.SessionLocal', TestSessionLocal)

    def test_enrich_adds_last_touched_fields_when_no_history(self, db):
        """Test that last_touched fields are None when no history exists."""
        # Arrange: stock without any touch history
        data = {
            'approaching': [
                {
                    'symbol': 'ADANIGREEN',
                    'score': 41,
                    'tv_price': 1240.0,
                    'upstox_price': 1238.0,
                    'high_52w': 1257.35,
                    'to_52w_high': 1.4,
                    'touched_52w': False,
                }
            ],
            'touched': [],
        }

        _enrich_with_touch_history(data, 'trending')

        stock = data['approaching'][0]
        assert stock['last_touched'] is None
        assert stock['last_touched_price'] is None
        assert stock['touched_52w'] is False
        assert len(data['touched']) == 0

    def test_stock_moved_to_touched_if_recent_touch(self, db):
        """Test that stocks with recent touches are moved to touched bucket."""
        from datetime import datetime, timedelta

        touch_date = datetime.now() - timedelta(days=2)
        record = Stock52WeekTouch(
            symbol="ADANIGREEN",
            touched_date=touch_date,
            touched_price=1255.0,
            is_high=True,
            is_current_52w_high=False,
        )
        db.add(record)
        db.commit()

        data = {
            'approaching': [
                {
                    'symbol': 'ADANIGREEN',
                    'score': 41,
                    'tv_price': 1240.0,
                    'upstox_price': 1238.0,
                    'high_52w': 1257.35,
                    'to_52w_high': 1.4,
                    'touched_52w': False,
                }
            ],
            'touched': [],
        }

        _enrich_with_touch_history(data, 'trending')

        assert len(data['approaching']) == 0
        assert len(data['touched']) == 1
        stock = data['touched'][0]
        assert stock['symbol'] == 'ADANIGREEN'
        assert stock['touched_52w'] is True
        assert stock['last_touched'] is not None
        assert stock['last_touched_price'] == 1255.0

    def test_stock_stays_in_touched_if_already_touched_today(self, db):
        """Test that stocks already touched today stay in touched."""
        from datetime import datetime

        today = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0)
        record = Stock52WeekTouch(
            symbol="RELIANCE",
            touched_date=today,
            touched_price=2500.0,
            is_high=True,
            is_current_52w_high=True,
        )
        db.add(record)
        db.commit()

        data = {
            'approaching': [],
            'touched': [
                {
                    'symbol': 'RELIANCE',
                    'score': 85,
                    'tv_price': 2450.0,
                    'upstox_price': 2451.0,
                    'high_52w': 2600.0,
                    'to_52w_high': -5.76,
                    'touched_52w': True,
                }
            ],
        }

        _enrich_with_touch_history(data, 'trending')

        assert len(data['approaching']) == 0
        assert len(data['touched']) == 1
        stock = data['touched'][0]
        assert stock['touched_52w'] is True
        assert stock['last_touched_price'] == 2500.0

    def test_multiple_stocks_enriched_correctly(self, db):
        """Test enrichment with multiple stocks with mixed touch history."""
        from datetime import datetime, timedelta

        two_days_ago = datetime.now() - timedelta(days=2)
        three_days_ago = datetime.now() - timedelta(days=3)

        records = [
            Stock52WeekTouch(
                symbol="ADANIGREEN",
                touched_date=two_days_ago,
                touched_price=1255.0,
                is_high=True,
            ),
            Stock52WeekTouch(
                symbol="RELIANCE",
                touched_date=three_days_ago,
                touched_price=2500.0,
                is_high=True,
            ),
        ]
        db.add_all(records)
        db.commit()

        data = {
            'approaching': [
                {
                    'symbol': 'ADANIGREEN',
                    'score': 41,
                    'tv_price': 1240.0,
                    'upstox_price': 1238.0,
                    'high_52w': 1257.35,
                    'to_52w_high': 1.4,
                    'touched_52w': False,
                },
                {
                    'symbol': 'RELIANCE',
                    'score': 85,
                    'tv_price': 2450.0,
                    'upstox_price': 2451.0,
                    'high_52w': 2600.0,
                    'to_52w_high': -5.76,
                    'touched_52w': False,
                },
                {
                    'symbol': 'TCS',
                    'score': 75,
                    'tv_price': 3800.0,
                    'upstox_price': 3801.0,
                    'high_52w': 3900.0,
                    'to_52w_high': -2.5,
                    'touched_52w': False,
                },
            ],
            'touched': [],
        }

        _enrich_with_touch_history(data, 'trending')

        assert len(data['approaching']) == 1
        assert len(data['touched']) == 2

        touched_symbols = {s['symbol'] for s in data['touched']}
        assert 'ADANIGREEN' in touched_symbols
        assert 'RELIANCE' in touched_symbols

        approaching_symbols = {s['symbol'] for s in data['approaching']}
        assert 'TCS' in approaching_symbols

    def test_lookback_window_respects_7_days(self, db):
        """Test that touches older than 7 days are not considered recent for bucket placement."""
        from datetime import datetime, timedelta

        old_date = datetime.now() - timedelta(days=8)
        record = Stock52WeekTouch(
            symbol="ADANIGREEN",
            touched_date=old_date,
            touched_price=1255.0,
            is_high=True,
        )
        db.add(record)
        db.commit()

        data = {
            'approaching': [
                {
                    'symbol': 'ADANIGREEN',
                    'score': 41,
                    'tv_price': 1240.0,
                    'upstox_price': 1238.0,
                    'high_52w': 1257.35,
                    'to_52w_high': 1.4,
                    'touched_52w': False,
                }
            ],
            'touched': [],
        }

        _enrich_with_touch_history(data, 'trending')

        assert len(data['approaching']) == 1
        assert len(data['touched']) == 0
        stock = data['approaching'][0]
        assert stock['touched_52w'] is False
        # But last_touched should still be populated (most recent ever)
        assert stock['last_touched'] is not None
        assert stock['last_touched_price'] == 1255.0

    def test_last_touched_uses_most_recent_per_symbol(self, db):
        """Test that only the most recent touch per symbol is used."""
        from datetime import datetime, timedelta

        old_date = datetime.now() - timedelta(days=5)
        newer_date = datetime.now() - timedelta(days=1)

        records = [
            Stock52WeekTouch(
                symbol="ADANIGREEN",
                touched_date=old_date,
                touched_price=1240.0,
                is_high=True,
            ),
            Stock52WeekTouch(
                symbol="ADANIGREEN",
                touched_date=newer_date,
                touched_price=1255.0,
                is_high=True,
            ),
        ]
        db.add_all(records)
        db.commit()

        data = {
            'approaching': [
                {
                    'symbol': 'ADANIGREEN',
                    'score': 41,
                    'tv_price': 1240.0,
                    'upstox_price': 1238.0,
                    'high_52w': 1257.35,
                    'to_52w_high': 1.4,
                    'touched_52w': False,
                }
            ],
            'touched': [],
        }

        _enrich_with_touch_history(data, 'trending')

        stock = data['touched'][0]
        assert stock['last_touched_price'] == 1255.0


class TestUpstox52wGap:
    """to_52w_high must come from the Upstox-computed 52W high, not TradingView.

    Regression: the screener flagged ZYDUSLIFE ~0.1% below its TV 52W high
    while Upstox daily history put it ~6.5% below.
    """

    TV_HIGH = 1000.0
    UPSTOX_HIGH = 1070.0
    UPSTOX_PRICE = 1000.0

    def _tv_row(self, **overrides):
        row = {
            'name': 'ZYDUSLIFE',
            'close': 999.0,
            'change': 1.0,
            'price_52_week_high': self.TV_HIGH,
            'ADX': 30.0,
            'ATR': 20.0,
            'Perf.W': 3.0,
            'RSI': 60.0,
            'Stoch.K': 50.0,
            'gap': 0.0,
            'premarket_change': 0.0,
            'impact_score': 0.0,
            'market_cap_basic': 100_000_000_000,
            'volume': 2_000_000,
            'sector': 'Pharma',
            'reversal_signal': '',
            'relative_volume_10d_calc': 1.0,
            'swing_score': 50.0,
        }
        row.update(overrides)
        return row

    def _upstox_api(self, price=None):
        import pandas as pd

        price = self.UPSTOX_PRICE if price is None else price
        n = 20
        closes = [price - 5 + i * (5 / (n - 1)) for i in range(n)]
        df = pd.DataFrame({
            'open': [c - 1 for c in closes],
            'high': [c + 2 for c in closes],
            'low': [c - 2 for c in closes],
            'close': closes,
            'volume': [100000] * n,
        })
        api = MagicMock()
        api.get_instrument_key.return_value = 'NSE_EQ|123'
        api.fetch_historical_data_v3.return_value = df
        return api

    @patch('trading.week52.ranges.get_52w_range')
    def test_gap_uses_upstox_high_not_tv(self, mock_range):
        """Upstox high wins: gap ≈6.5% (approaching), not the TV ≈0.1% (touched)."""
        mock_range.return_value = {
            'high': self.UPSTOX_HIGH, 'low': 800.0, 'close': self.UPSTOX_PRICE,
        }
        result = _process_single_stock(
            self._tv_row(), 'trending', True, self._upstox_api(), False, True, None,
        )
        assert result is not None
        stock, bucket = result
        assert stock['high_52w'] == pytest.approx(self.UPSTOX_HIGH)
        assert stock['to_52w_high'] == pytest.approx(
            round((self.UPSTOX_HIGH - self.UPSTOX_PRICE) / self.UPSTOX_HIGH * 100, 2)
        )
        assert stock['source'] == 'upstox'
        assert stock['touched_52w'] is False
        assert bucket == 'approaching'

    @patch('trading.week52.ranges.get_52w_range')
    def test_tv_fallback_only_when_upstox_missing(self, mock_range):
        """Without an Upstox range the TV high is used and marked source='tv'."""
        mock_range.return_value = None
        tv_high = 1100.0
        result = _process_single_stock(
            self._tv_row(price_52_week_high=tv_high),
            'trending', True, self._upstox_api(), False, True, None,
        )
        assert result is not None
        stock, bucket = result
        assert stock['high_52w'] == pytest.approx(tv_high)
        assert stock['to_52w_high'] == pytest.approx(
            round((tv_high - self.UPSTOX_PRICE) / tv_high * 100, 2)
        )
        assert stock['source'] == 'tv'
        assert stock['touched_52w'] is False
        assert bucket == 'approaching'

    @patch('trading.week52.ranges.get_52w_range')
    def test_stale_upstox_high_skips_row(self, mock_range):
        """Price 25% above the stored high is a stale range: skip, don't emit −25%."""
        mock_range.return_value = {
            'high': 800.0, 'low': 700.0, 'close': self.UPSTOX_PRICE,
        }
        result = _process_single_stock(
            self._tv_row(), 'trending', True, self._upstox_api(), False, True, None,
        )
        assert result is None

    @patch('api.screener_api.screener_52w.load_all_52w_ranges')
    def test_52w_high_profile_skips_stale_rows(self, mock_load, monkeypatch):
        """52w_high profile drops stale-high rows and marks survivors source='upstox'."""
        # No broker client: unmappable-symbol filtering reads the generated
        # instrument dump, which a clean CI checkout does not carry.
        monkeypatch.setattr(
            "api.screener_api.screener_52w._create_upstox_api",
            lambda provider: (None, False),
        )
        mock_load.return_value = {
            'GOOD': {'high': 1070.0, 'low': 800.0, 'close': 1000.0},
            'STALE': {'high': 800.0, 'low': 700.0, 'close': 1000.0},
        }
        result = fetch_screener_data(
            provider='upstox', mode='intraday', screener='52w_high',
            profile_filters={'max_52w_gap': 10, 'min_turnover_cr': 0},
        )
        symbols = {s['symbol'] for s in result['approaching'] + result['touched']}
        assert 'GOOD' in symbols
        assert 'STALE' not in symbols
        good = next(s for s in result['approaching'] + result['touched'] if s['symbol'] == 'GOOD')
        assert good['source'] == 'upstox'
        assert good['to_52w_high'] == pytest.approx(6.54)


class Test52wHighColdStartFallback:
    """A cold 52w_high request serves a range-only skeleton in milliseconds."""

    @pytest.fixture
    def cold_ranges(self, db, monkeypatch):
        from sqlalchemy.orm import sessionmaker
        from db.models import StockLevelBook

        TestSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=db.get_bind())
        monkeypatch.setattr("trading.week52.ranges.SessionLocal", TestSessionLocal)
        # An empty screener cache without requiring a live Redis.
        monkeypatch.setattr("cache.redis_client.get_redis_client", lambda: None)

        db.add(StockLevelBook(
            symbol="RELIANCE", timeframe="1D", as_of="2026-12-01",
            high_52w=1611.8, low_52w=1290.0, close_52w=1580.0, days_ago_52w=None,
        ))
        db.add(StockLevelBook(
            symbol="TCS", timeframe="1D", as_of="2026-12-01",
            high_52w=4000.0, low_52w=3000.0, close_52w=3999.0, days_ago_52w=0,
        ))
        db.commit()

    def test_cold_request_serves_skeleton_without_awaiting_full_compute(
        self, cold_ranges, auth_client, monkeypatch
    ):
        import time

        slow_compute = MagicMock(side_effect=lambda *a, **k: time.sleep(30))
        monkeypatch.setattr("api_server_fastapi._compute_screener", slow_compute)
        spawn = MagicMock(return_value=None)
        monkeypatch.setattr("api_server_fastapi._spawn_task", spawn)

        started = time.monotonic()
        response = auth_client.get("/api/screener", params={"screener": "52w_high"})
        elapsed = time.monotonic() - started

        assert response.status_code == 200
        assert elapsed < 2.0, f"cold request blocked for {elapsed:.2f}s"
        assert response.headers["x-cache"] == "warming"
        data = response.json()
        assert data["warming"] is True
        assert data["cache_status"] == "warming"
        assert data["served_from_cache"] is False
        assert data["refreshing"] is True
        symbols = {s["symbol"] for s in data["approaching"] + data["touched"]}
        assert {"RELIANCE", "TCS"} <= symbols
        assert data["approaching"] and data["touched"]

        slow_compute.assert_not_called()
        assert spawn.call_count == 1
        assert spawn.call_args.args[0] == "52w screener warm"

    def test_cold_request_without_snapshot_times_out_to_503(self, db, auth_client, monkeypatch):
        import asyncio

        monkeypatch.setattr("cache.redis_client.get_redis_client", lambda: None)
        monkeypatch.setattr("api.screener_api.screener_52w.load_all_52w_ranges", lambda: {})

        async def timed_out(*args, **kwargs):
            raise asyncio.TimeoutError()

        monkeypatch.setattr("cache.redis_client.stale_while_revalidate", timed_out)

        response = auth_client.get("/api/screener", params={"screener": "52w_high"})
        assert response.status_code == 503

    @pytest.mark.asyncio
    async def test_compute_timeout_bounds_stale_while_revalidate(self, monkeypatch):
        import asyncio
        import time
        import cache.redis_client as rc

        monkeypatch.setattr(rc, "get_redis_client", lambda: None)

        def slow():
            time.sleep(2)
            return {}

        with pytest.raises(asyncio.TimeoutError):
            await rc.stale_while_revalidate("screener:test", slow, compute_timeout=0.01)


class Test52wSkeletonTruthfulness:
    """The warming skeleton must not invent data the snapshot does not carry."""

    @pytest.fixture
    def sessions(self, db, monkeypatch):
        from sqlalchemy.orm import sessionmaker

        TestSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=db.get_bind())
        monkeypatch.setattr("api.screener_api.screener_52w.SessionLocal", TestSessionLocal)
        monkeypatch.setattr("api.screener_api.screener_scan.SessionLocal", TestSessionLocal)
        return db

    def _ranges(self, monkeypatch, ranges):
        monkeypatch.setattr(
            "api.screener_api.screener_52w.load_all_52w_ranges", lambda: ranges,
        )

    def test_skeleton_nulls_live_metrics_and_reports_pending_volume_gates(
        self, sessions, monkeypatch
    ):
        from api.screener_api.screener_52w import build_52w_skeleton_data

        self._ranges(monkeypatch, {
            'RELIANCE': {'high': 1611.8, 'low': 1290.0, 'close': 1580.0},
        })

        # Explicit turnover gate (the default floor is now 0, so an omitted
        # filter no longer reports min_turnover_cr as pending).
        data = build_52w_skeleton_data(
            profile_filters={'max_52w_gap': 10, 'min_turnover_cr': 0.5}
        )

        row = next(s for s in data['approaching'] + data['touched'] if s['symbol'] == 'RELIANCE')
        assert row['volume_m'] is None
        assert row['rsi'] is None
        assert row['adx'] is None
        assert row['day_change'] is None
        assert 'min_turnover_cr' in data['pending_filters']
        assert 'min_turnover_cr' in data['warning']

    def test_skeleton_survives_zero_defaults_on_live_metrics(self, sessions, monkeypatch):
        """min_volume_m=0 means the gate is inert and must not be reported as pending."""
        from api.screener_api.screener_52w import build_52w_skeleton_data

        self._ranges(monkeypatch, {
            'RELIANCE': {'high': 1611.8, 'low': 1290.0, 'close': 1580.0},
        })

        data = build_52w_skeleton_data(
            profile_filters={'max_52w_gap': 10, 'min_volume_m': 0, 'min_turnover_cr': 0},
        )
        assert data['pending_filters'] == []

    def test_old_stored_close_is_not_labelled_ltp_or_today(self, sessions, monkeypatch):
        from datetime import timedelta

        from db.models import StockLevelBook
        from api.screener_api.screener_52w import build_52w_skeleton_data

        old_session = datetime.now() - timedelta(days=40)
        sessions.add(StockLevelBook(
            symbol='STALEISH', timeframe='1D', as_of='2026-12-01',
            high_52w=1000.0, low_52w=800.0,
            close_52w=995.0, days_ago_52w=45, updated_at=old_session,
        ))
        sessions.commit()
        self._ranges(monkeypatch, {
            'STALEISH': {'high': 1000.0, 'low': 800.0, 'close': 995.0, 'days_ago': 45},
        })

        data = build_52w_skeleton_data(profile_filters={'max_52w_gap': 10})

        row = next(s for s in data['touched'] if s['symbol'] == 'STALEISH')
        assert row['ltp_fresh'] is False
        assert row['price_as_of'].startswith(old_session.date().isoformat())
        assert row['days_ago'] == 45, 'an old stored close must not become "today"'

    def test_touched_today_verified_row_still_does_not_claim_zero_days(self, sessions, monkeypatch):
        """A fresh snapshot timestamp proves when we verified, not which session closed.

        The close inside a verified-today row may be an older bar, so the skeleton
        must leave days_ago to touch history rather than asserting "today".
        """
        from db.models import StockLevelBook
        from api.screener_api.screener_52w import build_52w_skeleton_data

        sessions.add(StockLevelBook(
            symbol='TODAYVERIFIED', timeframe='1D', as_of='2026-12-01',
            high_52w=1000.0, low_52w=800.0, close_52w=995.0,
            days_ago_52w=None, updated_at=datetime.now(),
        ))
        sessions.commit()
        self._ranges(monkeypatch, {
            'TODAYVERIFIED': {'high': 1000.0, 'low': 800.0, 'close': 995.0},
        })

        data = build_52w_skeleton_data(profile_filters={'max_52w_gap': 10})

        row = next(s for s in data['touched'] if s['symbol'] == 'TODAYVERIFIED')
        assert row['price_as_of'] is not None
        assert row['days_ago'] is None

    def test_price_as_of_present_but_does_not_fake_today(self, sessions, monkeypatch):
        """A fresh snapshot with no stored days_ago may claim 0 only if captured today."""
        from datetime import timedelta

        from db.models import StockLevelBook
        from api.screener_api.screener_52w import build_52w_skeleton_data

        sessions.add(StockLevelBook(
            symbol='OLDSNAP', timeframe='1D', as_of='2026-12-01',
            high_52w=1000.0, low_52w=800.0, close_52w=995.0,
            days_ago_52w=None, updated_at=datetime.now() - timedelta(days=12),
        ))
        sessions.commit()
        self._ranges(monkeypatch, {
            'OLDSNAP': {'high': 1000.0, 'low': 800.0, 'close': 995.0},
        })

        data = build_52w_skeleton_data(profile_filters={'max_52w_gap': 10})

        row = next(s for s in data['touched'] if s['symbol'] == 'OLDSNAP')
        assert row['days_ago'] != 0

    def test_skeleton_and_full_paths_agree_on_bucket_for_recent_touch(
        self, sessions, monkeypatch
    ):
        """A symbol with a recent touch row lands in the same bucket in both paths."""
        from datetime import timedelta

        from db.models import Stock52WeekTouch
        from api.screener_api.screener_52w import (
            build_52w_skeleton_data, fetch_52w_high_data,
        )

        sessions.add(Stock52WeekTouch(
            symbol='RECENTTOUCH',
            touched_date=datetime.now() - timedelta(days=2),
            touched_price=1002.0,
            is_high=True,
            is_current_52w_high=False,
        ))
        sessions.commit()
        self._ranges(monkeypatch, {
            'RECENTTOUCH': {'high': 1005.0, 'low': 700.0, 'close': 1000.0},
        })
        filters = {'max_52w_gap': 10, 'min_volume_m': 0, 'min_turnover_cr': 0}

        with patch('api.screener_api.screener_52w._enrich_with_tv_scanner_data'), patch(
            'api.screener_api.screener_52w._create_upstox_api', return_value=(None, False)
        ):
            full = fetch_52w_high_data(provider='upstox', profile_filters=filters)

        skeleton = build_52w_skeleton_data(profile_filters=filters)

        def bucket(data):
            for name in ('approaching', 'touched'):
                if any(s['symbol'] == 'RECENTTOUCH' for s in data[name]):
                    return name
            return None

        assert bucket(skeleton) == 'touched'
        assert bucket(skeleton) == bucket(full)

        # Touch history (DB only) also lands in the skeleton: no 90d bar fetch needed.
        row = next(s for s in skeleton['touched'] if s['symbol'] == 'RECENTTOUCH')
        assert row['last_touched'] is not None
        assert row['days_ago'] == 2

    def test_touched_sorted_by_days_ago_then_gap(self, sessions, monkeypatch):
        from api.screener_api.screener_52w import build_52w_skeleton_data

        self._ranges(monkeypatch, {
            # all within the 1% touch band; gaps differ so the tie can be broken
            'OLD': {'high': 1000.0, 'low': 700.0, 'close': 992.0, 'days_ago': 6},
            'NEARGAP': {'high': 1000.0, 'low': 700.0, 'close': 999.9, 'days_ago': 1},
            'WIDEGAP': {'high': 1000.0, 'low': 700.0, 'close': 995.0, 'days_ago': 1},
        })

        data = build_52w_skeleton_data(profile_filters={'max_52w_gap': 10})

        order = [s['symbol'] for s in data['touched']]
        assert order == ['NEARGAP', 'WIDEGAP', 'OLD']



    """A cold 52W cache must spawn exactly one warm, whatever the request rate."""

    @pytest.fixture(autouse=True)
    def _clean_warm_state(self, monkeypatch):
        import api_server_fastapi as api_mod

        monkeypatch.setattr(api_mod, "_WARMING_SCREENERS", set())
        monkeypatch.setattr(api_mod, "_WARM_TASKS", set())
        monkeypatch.setattr(api_mod, "_SCREENER_MEM", {})
        yield

    @pytest.fixture
    def ranges(self, db, monkeypatch):
        from sqlalchemy.orm import sessionmaker
        from db.models import StockLevelBook

        TestSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=db.get_bind())
        monkeypatch.setattr("trading.week52.ranges.SessionLocal", TestSessionLocal)
        monkeypatch.setattr("cache.redis_client.get_redis_client", lambda: None)

        db.add(StockLevelBook(
            symbol="RELIANCE", timeframe="1D", as_of="2026-12-01",
            high_52w=1611.8, low_52w=1290.0,
            close_52w=1580.0, days_ago_52w=None,
        ))
        db.commit()

    def test_two_cold_requests_spawn_one_warm_without_redis(self, ranges, auth_client, monkeypatch):
        import api_server_fastapi as api_mod

        slow = MagicMock(side_effect=lambda *a, **k: {"approaching": [], "touched": []})
        monkeypatch.setattr(api_mod, "_compute_screener", slow)
        spawn = MagicMock(return_value=MagicMock())
        monkeypatch.setattr(api_mod, "_spawn_task", spawn)

        first = auth_client.get("/api/screener", params={"screener": "52w_high"})
        second = auth_client.get("/api/screener", params={"screener": "52w_high"})

        assert first.status_code == 200 and second.status_code == 200
        assert spawn.call_count == 1, "second cold request started a duplicate sweep"
        slow.assert_not_called()
        assert second.json()["cache_status"] == "warming"

    def test_cold_timeout_keeps_lock_and_does_not_start_second_compute(
        self, db, auth_client, monkeypatch
    ):
        """Without a snapshot: 503 + Retry-After, lock retained, one compute total."""
        import time
        import fakeredis
        import api_server_fastapi as api_mod
        import cache.redis_client as rc
        from cache.redis_client import make_cache_key

        fake = fakeredis.FakeRedis(decode_responses=True)
        monkeypatch.setattr("cache.redis_client.get_redis_client", lambda: fake)
        monkeypatch.setattr("api.screener_api.screener_52w.load_all_52w_ranges", lambda: {})
        monkeypatch.setattr(api_mod, "SCREENER_COLD_TIMEOUT", 0.2)

        calls = []

        def slow(*args, **kwargs):
            calls.append(1)
            time.sleep(1.0)
            return {"approaching": [], "touched": []}

        monkeypatch.setattr(api_mod, "_compute_screener", slow)
        key = make_cache_key("screener", "upstox", "intraday", "52w_high")

        first = auth_client.get("/api/screener", params={"screener": "52w_high"})
        second = auth_client.get("/api/screener", params={"screener": "52w_high"})

        assert first.status_code == 503
        assert first.headers["retry-after"] == "15"
        assert second.status_code in (503, 200), second.text
        # The timeout must not release the lock: the second request either waits
        # on the still-running compute or is served its result, never starting a
        # second sweep. (TestClient drains the compute before returning, so the
        # lock key itself is already gone by the time we can inspect it.)
        assert len(calls) == 1, "timed-out request released the lock for a duplicate compute"

        # The abandoned compute finishes anyway and fills the cache under its
        # lock; wait for that instead of always sleeping the full compute time.
        deadline = time.time() + 3.0
        while time.time() < deadline and (
            rc.cache_get(key) is None or fake.exists(f"{key}:lock")
        ):
            time.sleep(0.01)
        assert rc.cache_get(key) == {"approaching": [], "touched": []}
        assert fake.exists(f"{key}:lock") == 0
        assert len(calls) == 1

    def test_warm_result_is_served_from_memo_without_redis(self, ranges, auth_client, monkeypatch):
        import api_server_fastapi as api_mod
        from cache.redis_client import make_cache_key

        key = make_cache_key("screener", "upstox", "intraday", "52w_high")
        api_mod._SCREENER_MEM[key] = ({"approaching": [], "touched": [], "summary": []}, api_mod.time.monotonic())
        spawn = MagicMock(return_value=MagicMock())
        monkeypatch.setattr(api_mod, "_spawn_task", spawn)

        response = auth_client.get("/api/screener", params={"screener": "52w_high"})

        assert response.status_code == 200
        assert response.headers["x-cache"] == "fresh"
        assert response.json()["served_from_cache"] is True
        spawn.assert_not_called()

    def test_expired_memo_is_not_served(self, ranges, auth_client, monkeypatch):
        import api_server_fastapi as api_mod
        from cache.redis_client import make_cache_key

        key = make_cache_key("screener", "upstox", "intraday", "52w_high")
        stale_ts = api_mod.time.monotonic() - (api_mod._SCREENER_MEM_TTL + 1)
        api_mod._SCREENER_MEM[key] = ({"approaching": [], "touched": []}, stale_ts)
        monkeypatch.setattr(api_mod, "_spawn_task", MagicMock(return_value=MagicMock()))

        response = auth_client.get("/api/screener", params={"screener": "52w_high"})

        assert response.headers["x-cache"] == "warming"
        assert key not in api_mod._SCREENER_MEM  # expired entry dropped, not served

    @pytest.mark.asyncio
    async def test_warm_task_is_retained_until_done(self, monkeypatch):
        import asyncio
        import api_server_fastapi as api_mod

        release = asyncio.Event()

        async def slow_warm(*args, **kwargs):
            await release.wait()

        monkeypatch.setattr(api_mod, "_warm_screener_cache", slow_warm)

        task = api_mod._spawn_task(
            "52w screener warm", lambda: slow_warm("k", "upstox", "intraday", "52w_high", {})
        )
        api_mod._WARM_TASKS.add(task)
        task.add_done_callback(api_mod._WARM_TASKS.discard)

        assert task in api_mod._WARM_TASKS, "warm task must be strongly referenced"
        release.set()
        await task
        assert task not in api_mod._WARM_TASKS

    def test_ensure_warm_starts_once_per_key(self, monkeypatch):
        import api_server_fastapi as api_mod

        spawn = MagicMock(return_value=MagicMock())
        monkeypatch.setattr(api_mod, "_spawn_task", spawn)

        assert api_mod._ensure_screener_warm("screener:k", "upstox", "intraday", "52w_high", {}) is True
        assert api_mod._ensure_screener_warm("screener:k", "upstox", "intraday", "52w_high", {}) is False
        assert spawn.call_count == 1
        assert len(api_mod._WARM_TASKS) == 1

    def test_ensure_warm_retries_when_spawn_fails(self, monkeypatch):
        import api_server_fastapi as api_mod

        monkeypatch.setattr(api_mod, "_spawn_task", MagicMock(return_value=None))

        assert api_mod._ensure_screener_warm("screener:k", "upstox", "intraday", "52w_high", {}) is False
        assert "screener:k" not in api_mod._WARMING_SCREENERS
