"""
Tests for Chart Preview API endpoints.

Tests the /api/chart/preview/{symbol} endpoint which provides
lightweight chart data for frontend hover previews and expanded views.

Test cases cover:
- Valid symbol requests with different timeframes
- Invalid symbol handling
- Different date ranges (days parameter)
- ORB zone calculations
- Pivot point calculations
- Data format for frontend charting libraries
- External API mocking (yfinance/upstox)
"""

import sys
from pathlib import Path
from unittest.mock import Mock, patch, MagicMock
from datetime import datetime

import pytest
import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

pytestmark = pytest.mark.unit


def _make_chart_api(return_data=None, side_effect=None):
    mock_api = Mock()
    if side_effect is not None:
        mock_api.fetch_historical_data_v3 = Mock(side_effect=side_effect)
    else:
        mock_api.fetch_historical_data_v3 = Mock(return_value=return_data)
    return mock_api


@pytest.fixture(autouse=True)
def _isolated_chart_cache(monkeypatch):
    """Keep the preview route's Redis cache in memory for a single test.

    The route caches by (symbol, tf, days, or_minutes), so a result written by
    one test would otherwise be served to the next test that reuses the key —
    e.g. the exception case after the successful RELIANCE default case.
    """
    import cache.redis_client as redis_cache

    store = {}

    def _cache_get(key):
        value = store.get(key)
        return dict(value) if value is not None else None

    def _cache_set(key, value, ttl=None):
        store[key] = dict(value)
        return True

    monkeypatch.setattr(redis_cache, "cache_get", _cache_get)
    monkeypatch.setattr(redis_cache, "cache_set", _cache_set)


def _patch_chart_api(mock_api):
    """Patch the one upstream read the market_feed adapter delegates to.

    The adapter contract (routing, provenance, error mapping) is covered by
    ``tests/test_market_feed.py``; here the route only needs the frame.
    """

    def fake_fetch(symbol, timeframe, **kwargs):
        return mock_api.fetch_historical_data_v3(
            symbol=symbol, unit="minutes", interval=1
        )

    return patch("market_data.market_data.fetch_candles_for_timeframe", fake_fetch)


def _get_chart_response(client, symbol, data=None, side_effect=None, **params):
    mock_api = _make_chart_api(data, side_effect)
    with _patch_chart_api(mock_api):
        return client.get(f"/api/chart/preview/{symbol}", params=params)


class TestChartPreview:

    def test_chart_preview_valid_symbol_default_params(
        self, client, sample_candles_data
    ):
        mock_api = _make_chart_api(sample_candles_data)

        with _patch_chart_api(mock_api), \
             patch('config.UPSTOX_API_KEY', 'test_key'), \
             patch('config.UPSTOX_API_SECRET', 'test_secret'):

            response = client.get("/api/chart/preview/RELIANCE")

            assert response.status_code == 200
            data = response.json()

            assert data['symbol'] == 'RELIANCE'
            assert 'candles' in data
            assert 'orb_zones' in data
            assert 'pivot_levels' in data
            assert data['timeframe'] == 15
            assert data['or_minutes'] == 45
            assert 'total_candles' in data

            for candle in data['candles']:
                assert 'time' in candle
                assert 'open' in candle
                assert 'high' in candle
                assert 'low' in candle
                assert 'close' in candle
                assert 'volume' in candle

            mock_api.fetch_historical_data_v3.assert_called_once()

    def test_chart_preview_custom_timeframe(self, client, sample_candles_data):
        response = _get_chart_response(client, "TCS", data=sample_candles_data, tf=5)
        assert response.status_code == 200
        assert response.json()['timeframe'] == 5

        response = _get_chart_response(client, "TCS", data=sample_candles_data, tf=30)
        assert response.status_code == 200
        assert response.json()['timeframe'] == 30

    def test_chart_preview_invalid_timeframe(self, client, sample_candles_data):
        response = _get_chart_response(client, "INFY", data=sample_candles_data, tf=2000)
        assert response.status_code == 422

        response = _get_chart_response(client, "INFY", data=sample_candles_data, tf=0)
        assert response.status_code == 422

    def test_chart_preview_custom_days(self, client, sample_candles_data):
        response = _get_chart_response(client, "HDFCBANK", data=sample_candles_data, days=5)
        assert response.status_code == 200
        assert 'candles' in response.json()

        response = _get_chart_response(client, "HDFCBANK", data=sample_candles_data, days=30)
        assert response.status_code == 200

    def test_chart_preview_invalid_days(self, client, sample_candles_data):
        response = _get_chart_response(client, "INFY", data=sample_candles_data, days=50)
        assert response.status_code == 422

        response = _get_chart_response(client, "INFY", data=sample_candles_data, days=0)
        assert response.status_code == 422

    def test_chart_preview_custom_or_minutes(self, client, sample_candles_data):
        response = _get_chart_response(client, "TATAMOTORS", data=sample_candles_data, or_minutes=30)
        assert response.status_code == 200
        assert response.json()['or_minutes'] == 30

        response = _get_chart_response(client, "TATAMOTORS", data=sample_candles_data, or_minutes=60)
        assert response.status_code == 200
        assert response.json()['or_minutes'] == 60

    def test_chart_preview_empty_data(self, client):
        response = _get_chart_response(client, "NONEXISTENT", data=pd.DataFrame())
        assert response.status_code == 200
        data = response.json()

        assert data['symbol'] == 'NONEXISTENT'
        assert data['candles'] == []
        assert data['orb_zones'] == []
        assert data['pivot_levels'] == []

    def test_chart_preview_provider_returns_no_data(self, client):
        response = _get_chart_response(client, "RELIANCE", data=None)
        assert response.status_code == 200
        data = response.json()

        assert data['symbol'] == 'RELIANCE'
        assert data['candles'] == []
        assert data['orb_zones'] == []
        assert data['pivot_levels'] == []

    def test_chart_preview_exception_handling(self, client):
        mock_api = _make_chart_api(side_effect=Exception("Network error"))

        with _patch_chart_api(mock_api), \
             patch('config.UPSTOX_API_KEY', 'test_key'), \
             patch('config.UPSTOX_API_SECRET', 'test_secret'):

            response = client.get("/api/chart/preview/RELIANCE")
            assert response.status_code == 200
            data = response.json()

            assert 'error' in data
            assert 'Network error' in data['error']
            assert data['candles'] == []

    def test_chart_response_data_format(self, client, sample_candles_data):
        response = _get_chart_response(client, "INFY", data=sample_candles_data, days=5)
        assert response.status_code == 200
        candles = response.json()['candles']

        for candle in candles:
            # Contract (src/types/backtest.ts:82): time is the comparable ISO
            # string "YYYY-MM-DDTHH:MM", which the chart converts with toTime().
            # It has never been epoch-ms — asserting an int could only ever pass
            # when `candles` was EMPTY, which is what happened when the patch
            # targeted free_indian_apis.UpstoxAPI instead of the module the
            # endpoint imports (upstox_api.UpstoxAPI).
            assert isinstance(candle['time'], str) and len(candle['time']) >= 16
            assert isinstance(candle['open'], (int, float))
            assert isinstance(candle['high'], (int, float))
            assert isinstance(candle['low'], (int, float))
            assert isinstance(candle['close'], (int, float))
            assert isinstance(candle['volume'], (int, float))

            assert candle['high'] >= candle['low']
            assert candle['high'] >= candle['open']
            assert candle['high'] >= candle['close']
            assert candle['low'] <= candle['open']
            assert candle['low'] <= candle['close']

            assert candle['high'] != float('inf')
            assert candle['low'] != float('-inf')
            assert candle['open'] != float('nan')

        times = [c['time'] for c in candles]
        assert times == sorted(times)

    def test_chart_orb_zones_structure(self, client, sample_candles_data):
        response = _get_chart_response(client, "RELIANCE", data=sample_candles_data)
        assert response.status_code == 200

        for zone in response.json()['orb_zones']:
            assert 'date' in zone
            assert 'date_raw' in zone
            assert 'or_end_time' in zone
            assert 'or_high' in zone
            assert 'or_low' in zone
            assert zone['or_high'] >= zone['or_low']

    def test_chart_pivot_levels_structure(self, client, sample_candles_data):
        response = _get_chart_response(client, "RELIANCE", data=sample_candles_data)
        assert response.status_code == 200

        for level in response.json()['pivot_levels']:
            assert 'level' in level
            assert 'price' in level
            assert isinstance(level['price'], (int, float))
            assert level['price'] > 0

    def test_chart_total_candles_count(self, client, sample_candles_data):
        response = _get_chart_response(client, "SBIN", data=sample_candles_data)
        assert response.status_code == 200
        data = response.json()
        assert data['total_candles'] == len(data['candles'])

    def test_chart_multiple_symbols(self, client, sample_candles_data):
        symbols = ['RELIANCE', 'TCS', 'INFY', 'HDFCBANK', 'TATAMOTORS']

        for symbol in symbols:
            response = _get_chart_response(client, symbol, data=sample_candles_data)
            assert response.status_code == 200
            data = response.json()
            assert data['symbol'] == symbol
            assert 'candles' in data

    def test_chart_preview_symbol_case_sensitivity(self, client, sample_candles_data):
        response_upper = _get_chart_response(client, "RELIANCE", data=sample_candles_data)
        assert response_upper.status_code == 200

        response_lower = _get_chart_response(client, "reliance", data=sample_candles_data)
        assert response_lower.status_code == 200


def test_chart_labels_and_orb_use_ist_not_utc():
    """The gateway frame is UTC; the chart contract is IST wall-clock time."""
    from api.chart import _to_exchange_time, build_chart_payload

    idx = pd.date_range(
        "2026-12-02 03:45", periods=30, freq="1min", tz="UTC"
    )
    df = pd.DataFrame(
        {
            "open": [100.0] * 30,
            "high": [101.0] * 30,
            "low": [99.0] * 30,
            "close": [100.5] * 30,
            "volume": [1000.0] * 30,
        },
        index=idx,
    )
    exchange = _to_exchange_time(df)
    assert exchange.index[0].hour == 9
    assert exchange.index[0].minute == 15
    assert exchange.index[0].date().isoformat() == "2026-12-02"

    payload = build_chart_payload("RELIANCE", exchange, 15, 45)
    assert payload["candles"][0]["time"] == "2026-12-02T09:15"
    assert payload["candles"][0]["time_str"] == "09:15"


def test_chart_preview_60m_anchors_at_session_open():
    from api.chart import _resample_candles

    idx = pd.date_range("2026-12-02 09:15", periods=375, freq="1min", tz="Asia/Kolkata")
    df = pd.DataFrame(
        {
            "open": [100.0 + i for i in range(375)],
            "high": [102.0 + i for i in range(375)],
            "low": [99.0 + i for i in range(375)],
            "close": [101.0 + i for i in range(375)],
            "volume": [10.0] * 375,
        },
        index=idx,
    )
    out = _resample_candles(df, 60)
    assert [ts.strftime("%H:%M") for ts in out.index] == [
        "09:15", "10:15", "11:15", "12:15", "13:15", "14:15", "15:15",
    ]
    assert out["volume"].iloc[0] == 600.0  # full opening hour
    assert out["volume"].iloc[-1] == 150.0  # 15:15 stub stays (25% rule)

    out15 = _resample_candles(df.iloc[:75], 15)
    assert [ts.strftime("%H:%M") for ts in out15.index] == [
        "09:15", "09:30", "09:45", "10:00", "10:15",
    ]
    assert out15["volume"].iloc[0] == 150.0
