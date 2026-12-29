"""
Extended chart endpoint tests for api/paper/endpoints.py.

Covers: cache hit/miss, intraday_only, ORB levels, EMA series,
pivot levels, trade markers, current position, resample edge cases,
_find_last_trading_day, _filter_to_date_or_recent.
"""

import pytest
import sys
import json
import threading
from pathlib import Path
from datetime import datetime, timedelta
from unittest.mock import patch, MagicMock

import pandas as pd

sys.path.insert(0, str(Path(__file__).parent.parent.parent))
sys.path.insert(0, str(Path(__file__).parent.parent.parent.parent))

import config

IST = config.IST



@pytest.fixture
def sample_1min_candles():
    candles = []
    base_time = datetime(2026, 3, 30, 9, 15, 0, tzinfo=IST)
    for i in range(75):
        candles.append({
            "time": (base_time + timedelta(minutes=i)).isoformat(),
            "open": 282.0 + i * 0.1,
            "high": 284.0 + i * 0.1,
            "low": 281.0 + i * 0.1,
            "close": 283.0 + i * 0.1,
            "volume": 10000,
        })
    return candles


@pytest.fixture
def sample_1min_df():
    index = pd.date_range("2026-03-30 09:15:00", periods=75, freq="1min", tz="Asia/Kolkata")
    return pd.DataFrame({
        "open": [282.0 + i * 0.1 for i in range(75)],
        "high": [284.0 + i * 0.1 for i in range(75)],
        "low": [281.0 + i * 0.1 for i in range(75)],
        "close": [283.0 + i * 0.1 for i in range(75)],
        "volume": [10000] * 75,
    }, index=index)


@pytest.fixture
def sample_multi_day_df():
    """Multi-day 1min DataFrame for intraday_only tests."""
    frames = []
    for day_offset in range(3):
        base = datetime(2026, 3, 28 + day_offset, 9, 15, 0, tzinfo=IST)
        idx = pd.date_range(start=base, periods=50, freq="1min")
        df = pd.DataFrame({
            "open": [280.0 + day_offset] * 50,
            "high": [285.0 + day_offset] * 50,
            "low": [275.0 + day_offset] * 50,
            "close": [282.0 + day_offset] * 50,
            "volume": [10000] * 50,
        }, index=idx)
        frames.append(df)
    return pd.concat(frames)


@pytest.fixture
def sample_400day_df():
    dates = pd.date_range("2025-02-24", periods=400, freq="D", tz="Asia/Kolkata")
    return pd.DataFrame({
        "open": [100 + i * 0.5 for i in range(400)],
        "high": [105 + i * 0.5 for i in range(400)],
        "low": [95 + i * 0.5 for i in range(400)],
        "close": [102 + i * 0.5 for i in range(400)],
        "volume": [50000] * 400,
    }, index=dates)


@pytest.fixture
def mock_trading_deps():
    mock_trader = MagicMock()
    mock_trader.positions = {}
    mock_journal = MagicMock()
    mock_journal.trades = []
    return mock_trader, mock_journal


@pytest.fixture
def mock_trader_with_position():
    """Mock trader with an active position for RELIANCE."""
    from trading.paper_trader import OrderSide
    trader = MagicMock()
    pos = MagicMock()
    pos.symbol = "RELIANCE"
    pos.side = MagicMock(value="BUY")
    pos.quantity = 100
    pos.entry_price = 2500.0
    pos.current_price = 2520.0
    pos.entry_time = datetime(2026, 3, 30, 10, 0, 0, tzinfo=IST)
    pos.stop_loss = 2475.0
    pos.take_profit = 2575.0
    pos.pnl = 2000.0
    pos.pnl_pct = 0.8
    pos.margin_used = 250000.0
    pos.order_id = "ORD-1"
    trader.positions = {"RELIANCE": pos}
    return trader


@pytest.fixture
def sample_journal_trade():
    """A mock journal trade for chart trade markers."""
    t = MagicMock()
    t.trade_id = "TRD-001"
    t.symbol = "RELIANCE"
    t.side = "BUY"
    t.quantity = 100
    t.entry_price = 2500.0
    t.exit_price = 2550.0
    t.entry_time = "2026-03-30T10:00:00+05:30"
    t.exit_time = "2026-03-30T11:00:00+05:30"
    t.pnl = 5000.0
    t.pnl_pct = 2.0
    t.exit_reason = "TP"
    t.costs = 50.0
    t.net_pnl = 4950.0
    t.sl_price = 2475.0
    t.tp_price = 2575.0
    t.strategy_id = 0
    t.strategy_name = ""
    t.notes = ""
    t.bot_id = None
    t.bot_name = None
    t.strategy_type = ""
    return t



@pytest.mark.unit
@pytest.mark.slow
class TestResampleTimeframe:

    def test_resample_5min(self, client, auth_headers, sample_1min_df, mock_trading_deps):
        mock_trader, mock_journal = mock_trading_deps
        mock_api = MagicMock()
        mock_api.fetch_intraday_data_v3.return_value = sample_1min_df
        with patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
             patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader), \
             patch("api.paper_trading.get_journal", return_value=mock_journal, create=True):
            response = client.get("/api/paper/chart/ONGC?timeframe=5min", headers=auth_headers)
        assert response.status_code == 200
        data = response.json()
        assert len(data["candles"]) >= 14, f"Expected >=14 candles for 5min, got {len(data['candles'])}"
        assert data["timeframe"] == "5min"

    def test_resample_5min_vs_15min_candle_count(self, client, auth_headers, sample_1min_df, mock_trading_deps):
        """Verify larger timeframe produces fewer candles."""
        mock_trader, mock_journal = mock_trading_deps

        mock_api = MagicMock()
        mock_api.fetch_intraday_data_v3.return_value = sample_1min_df

        with patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
             patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader), \
             patch("api.paper_trading.get_journal", return_value=mock_journal, create=True):
            resp_5min = client.get("/api/paper/chart/ONGC?timeframe=5min", headers=auth_headers)
            resp_15min = client.get("/api/paper/chart/ONGC?timeframe=15min", headers=auth_headers)

        candles_5 = len(resp_5min.json()["candles"])
        candles_15 = len(resp_15min.json()["candles"])

        # 5min should have more candles than 15min
        assert candles_5 > candles_15, f"5min({candles_5}) should have more candles than 15min({candles_15})"
        # If tf_map is wrong (5min mapped to 15min), counts would be similar

    def test_resample_15min(self, client, auth_headers, sample_1min_df, mock_trading_deps):
        mock_trader, mock_journal = mock_trading_deps
        mock_api = MagicMock()
        mock_api.fetch_intraday_data_v3.return_value = sample_1min_df
        with patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
             patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader), \
             patch("api.paper_trading.get_journal", return_value=mock_journal, create=True):
            response = client.get("/api/paper/chart/ONGC?timeframe=15min", headers=auth_headers)
        assert response.status_code == 200
        data = response.json()
        assert len(data["candles"]) > 0

    def test_resample_30min(self, client, auth_headers, sample_1min_df, mock_trading_deps):
        mock_trader, mock_journal = mock_trading_deps
        mock_api = MagicMock()
        mock_api.fetch_intraday_data_v3.return_value = sample_1min_df
        with patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
             patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader), \
             patch("api.paper_trading.get_journal", return_value=mock_journal, create=True):
            response = client.get("/api/paper/chart/ONGC?timeframe=30min", headers=auth_headers)
        assert response.status_code == 200
        assert len(response.json()["candles"]) > 0

    def test_resample_1hour(self, client, auth_headers, sample_1min_df, mock_trading_deps):
        mock_trader, mock_journal = mock_trading_deps
        mock_api = MagicMock()
        mock_api.fetch_intraday_data_v3.return_value = sample_1min_df
        with patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
             patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader), \
             patch("api.paper_trading.get_journal", return_value=mock_journal, create=True):
            response = client.get("/api/paper/chart/ONGC?timeframe=1hour", headers=auth_headers)
        assert response.status_code == 200
        assert len(response.json()["candles"]) > 0

    def test_resample_1hour_today_utc_anchors_at_0915_ist(self, client, auth_headers, mock_trading_deps):
        mock_trader, mock_journal = mock_trading_deps
        idx = pd.date_range("2026-12-02 03:45", periods=375, freq="1min", tz="UTC")
        utc_df = pd.DataFrame({
            "open": [100.0 + i for i in range(375)],
            "high": [102.0 + i for i in range(375)],
            "low": [99.0 + i for i in range(375)],
            "close": [101.0 + i for i in range(375)],
            "volume": [10] * 375,
        }, index=idx)
        mock_api = MagicMock()
        mock_api.fetch_intraday_data_v3.return_value = utc_df
        with patch("api.paper.endpoints.get_cached_candles", return_value=(None, False)), \
             patch("api.paper.endpoints.save_cached_candles"), \
             patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
             patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader), \
             patch("api.paper_trading.get_journal", return_value=mock_journal, create=True):
            response = client.get("/api/paper/chart/ONGC?timeframe=1hour", headers=auth_headers)
        assert response.status_code == 200
        candles = response.json()["candles"]
        ist_labels = [
            pd.Timestamp(c["time"]).tz_convert("Asia/Kolkata").strftime("%H:%M")
            for c in candles
        ]
        assert ist_labels == ["09:15", "10:15", "11:15", "12:15", "13:15", "14:15", "15:15"]
        assert candles[0]["volume"] == 600  # full opening hour
        assert candles[-1]["volume"] == 150  # 15:15 stub stays (25% rule)

    def test_resample_1min_passthrough(self, client, auth_headers, sample_1min_df, mock_trading_deps):
        mock_trader, mock_journal = mock_trading_deps
        mock_api = MagicMock()
        mock_api.fetch_intraday_data_v3.return_value = sample_1min_df
        with patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
             patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader), \
             patch("api.paper_trading.get_journal", return_value=mock_journal, create=True):
            response = client.get("/api/paper/chart/ONGC?timeframe=1min", headers=auth_headers)
        assert response.status_code == 200
        # 1min should have more candles than 5min
        assert len(response.json()["candles"]) >= 75



@pytest.mark.unit
@pytest.mark.slow
class TestCacheHitMiss:

    def test_cache_hit_returns_cached_data(self, client, auth_headers, sample_1min_df, mock_trading_deps):
        mock_trader, mock_journal = mock_trading_deps
        mock_api = MagicMock()
        mock_api.fetch_intraday_data_v3.return_value = sample_1min_df
        cached_df = sample_1min_df.copy()
        with patch("api.paper.endpoints.get_cached_candles", return_value=(cached_df, True)), \
             patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
             patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader), \
             patch("api.paper_trading.get_journal", return_value=mock_journal, create=True):
            response = client.get("/api/paper/chart/ONGC?timeframe=5min", headers=auth_headers)
        assert response.status_code == 200
        data = response.json()
        assert data["cached"] is True
        assert len(data["candles"]) > 0

    def test_cache_miss_fetches_fresh(self, client, auth_headers, sample_1min_df, mock_trading_deps):
        mock_trader, mock_journal = mock_trading_deps
        mock_api = MagicMock()
        mock_api.fetch_intraday_data_v3.return_value = sample_1min_df

        with patch("api.paper.endpoints.get_cached_candles", return_value=(None, False)) as mock_get, \
             patch("api.paper.endpoints.save_cached_candles") as mock_save, \
             patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
             patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader), \
             patch("api.paper_trading.get_journal", return_value=mock_journal, create=True):
            response = client.get("/api/paper/chart/ONGC?timeframe=5min", headers=auth_headers)
        assert response.status_code == 200
        data = response.json()
        assert data["cached"] is False
        assert len(data["candles"]) > 0
        # Verify save was called on cache miss
        assert mock_save.called, "save_cached_candles must be called on cache miss"



@pytest.mark.unit
@pytest.mark.slow
class TestIntradayOnly:

    def test_intraday_only_filters_to_last_day(self, client, auth_headers, sample_multi_day_df, mock_trading_deps):
        mock_trader, mock_journal = mock_trading_deps
        mock_api = MagicMock()
        mock_api.fetch_historical_data_v3.return_value = sample_multi_day_df
        mock_api.fetch_intraday_data_v3.return_value = None
        with patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
             patch("api.paper.endpoints.get_cached_candles", return_value=(None, False)), \
             patch("api.paper.endpoints.save_cached_candles"), \
             patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader), \
             patch("api.paper_trading.get_journal", return_value=mock_journal, create=True):
            response = client.get(
                "/api/paper/chart/ONGC?timeframe=5min&intraday_only=true",
                headers=auth_headers,
            )
        assert response.status_code == 200
        data = response.json()
        # With intraday_only, candles should be from only one day
        if data.get("candles"):
            dates = set(c["time"][:10] for c in data["candles"])
            assert len(dates) <= 2  # at most boundary candles from adjacent day

    def test_actual_date_uses_ist_session_for_daily_utc_stamps(self, client, auth_headers, mock_trading_deps):
        # Daily bars are stamped 18:30Z on the PREVIOUS UTC date; the IST
        # session date is the next day. from_date supplied so the direct-TF
        # path skips _filter_to_date_or_recent (which already IST-converts).
        mock_trader, mock_journal = mock_trading_deps
        daily_df = pd.DataFrame({
            "open": [280.0, 282.0],
            "high": [285.0, 287.0],
            "low": [275.0, 277.0],
            "close": [282.0, 284.0],
            "volume": [10000, 10000],
        }, index=pd.DatetimeIndex(["2026-09-30T18:30:00Z", "2026-10-01T18:30:00Z"]))
        mock_api = MagicMock()
        mock_api.fetch_historical_data_v3.return_value = daily_df
        mock_api.fetch_intraday_data_v3.return_value = None
        with patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
             patch("api.paper.endpoints.get_cached_candles", return_value=(None, False)), \
             patch("api.paper.endpoints.save_cached_candles"), \
             patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader), \
             patch("api.paper_trading.get_journal", return_value=mock_journal, create=True):
            response = client.get(
                "/api/paper/chart/ONGC?date=2026-10-01&from_date=2026-09-01&timeframe=1day",
                headers=auth_headers,
            )
        assert response.status_code == 200
        data = response.json()
        # IST sessions 2026-10-01..2026-10-02, not UTC stamp dates 2026-09-30..2026-10-01
        assert data.get("actual_date") == "2026-10-01 to 2026-10-02"



@pytest.mark.unit
@pytest.mark.slow
class TestORBLevels:

    def test_orb_levels_present(self, client, auth_headers, sample_1min_df, mock_trading_deps):
        mock_trader, mock_journal = mock_trading_deps
        mock_api = MagicMock()
        mock_api.fetch_intraday_data_v3.return_value = sample_1min_df
        with patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
             patch("api.paper.endpoints.get_cached_candles", return_value=(None, False)), \
             patch("api.paper.endpoints.save_cached_candles"), \
             patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader), \
             patch("api.paper_trading.get_journal", return_value=mock_journal, create=True):
            response = client.get("/api/paper/chart/ONGC?timeframe=5min", headers=auth_headers)
        assert response.status_code == 200
        data = response.json()
        orb = data.get("orb_levels")
        assert orb is not None
        assert "or_high" in orb
        assert "or_low" in orb
        assert "or_range" in orb
        assert "or_range_pct" in orb
        assert "or_minutes" in orb
        assert orb["or_high"] > orb["or_low"], f"or_high({orb['or_high']}) must be > or_low({orb['or_low']})"
        assert orb["or_range"] > 0, f"or_range must be positive, got {orb['or_range']}"

    def test_orb_levels_with_strategy_id(self, client, auth_headers, sample_1min_df, mock_trading_deps):
        mock_trader, mock_journal = mock_trading_deps
        mock_api = MagicMock()
        mock_api.fetch_intraday_data_v3.return_value = sample_1min_df
        mock_cfg = MagicMock()
        mock_cfg.or_minutes = 30
        mock_cfg.ema_fast_period = 9
        mock_cfg.ema_slow_period = 21
        mock_cfg.strategy_type = "EMA_CROSS"

        # SessionLocal is used as `with SessionLocal() as db:` with local import
        mock_session = MagicMock()
        mock_session.__enter__ = MagicMock(return_value=mock_session)
        mock_session.__exit__ = MagicMock(return_value=False)
        mock_session.query.return_value.filter.return_value.first.return_value = mock_cfg

        def session_factory():
            return mock_session

        with patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
             patch("api.paper.endpoints.get_cached_candles", return_value=(None, False)), \
             patch("api.paper.endpoints.save_cached_candles"), \
             patch("db.database.SessionLocal", side_effect=session_factory), \
             patch("api.paper.endpoints.SessionLocal", side_effect=session_factory), \
             patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader), \
             patch("api.paper_trading.get_journal", return_value=mock_journal, create=True):
            response = client.get(
                "/api/paper/chart/ONGC?timeframe=5min&strategy_id=1",
                headers=auth_headers,
            )
        assert response.status_code == 200
        data = response.json()
        orb = data.get("orb_levels")
        assert orb is not None
        assert orb["or_minutes"] == 30



@pytest.mark.unit
@pytest.mark.slow
class TestEMASeries:

    def test_ema_series_computed(self, client, auth_headers, sample_1min_df, sample_400day_df, mock_trading_deps):
        mock_trader, mock_journal = mock_trading_deps
        mock_api = MagicMock()
        mock_api.fetch_intraday_data_v3.return_value = sample_1min_df
        mock_api.fetch_historical_data_v3.return_value = sample_400day_df

        # Mock strategy config for both ORB (strategy_id lookup) and EMA (EMA_CROSS lookup)
        mock_orb_cfg = MagicMock()
        mock_orb_cfg.or_minutes = 30
        mock_ema_cfg = MagicMock()
        mock_ema_cfg.ema_fast_period = 9
        mock_ema_cfg.ema_slow_period = 21
        mock_ema_cfg.strategy_type = "EMA_CROSS"

        call_count = {"n": 0}
        def mock_first():
            call_count["n"] += 1
            if call_count["n"] == 1:
                return mock_orb_cfg  # First call: ORB strategy_id lookup
            return mock_ema_cfg  # Second call: EMA_CROSS lookup

        mock_session = MagicMock()
        mock_session.__enter__ = MagicMock(return_value=mock_session)
        mock_session.__exit__ = MagicMock(return_value=False)
        mock_session.query.return_value.filter.return_value.first.side_effect = mock_first

        def session_factory():
            return mock_session

        with patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
             patch("api.paper.endpoints.get_cached_candles", return_value=(None, False)), \
             patch("api.paper.endpoints.save_cached_candles"), \
             patch("db.database.SessionLocal", side_effect=session_factory), \
             patch("api.paper.endpoints.SessionLocal", side_effect=session_factory), \
             patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader), \
             patch("api.paper_trading.get_journal", return_value=mock_journal, create=True):
            response = client.get("/api/paper/chart/ONGC?timeframe=5min&strategy_id=1", headers=auth_headers)
        assert response.status_code == 200
        data = response.json()
        ema = data.get("ema_series")
        assert ema is not None
        assert "ema_fast" in ema
        assert "ema_slow" in ema
        assert len(ema["ema_fast"]["data"]) > 0
        assert len(ema["ema_slow"]["data"]) > 0

    def test_ema_series_graceful_on_db_error(self, client, auth_headers, sample_1min_df, sample_400day_df, mock_trading_deps):
        mock_trader, mock_journal = mock_trading_deps
        mock_api = MagicMock()
        mock_api.fetch_intraday_data_v3.return_value = sample_1min_df
        mock_api.fetch_historical_data_v3.return_value = sample_400day_df
        # Pass strategy_id so the local import of SessionLocal runs,
        # then make it fail to test graceful fallback
        with patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
             patch("api.paper.endpoints.get_cached_candles", return_value=(None, False)), \
             patch("api.paper.endpoints.save_cached_candles"), \
             patch("api.paper.endpoints._get_symbol_trades_from_db", return_value=[]), \
             patch("db.database.SessionLocal", side_effect=Exception("DB error")), \
             patch("api.paper.endpoints.SessionLocal", side_effect=Exception("DB error")), \
             patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader), \
             patch("api.paper_trading.get_journal", return_value=mock_journal, create=True):
            response = client.get("/api/paper/chart/ONGC?timeframe=5min&strategy_id=1", headers=auth_headers)
        assert response.status_code == 200
        data = response.json()
        assert len(data["candles"]) > 0



@pytest.mark.unit
@pytest.mark.slow
class TestPivotLevels:

    def test_pivot_levels_present(self, client, auth_headers, sample_1min_df, sample_400day_df, mock_trading_deps):
        mock_trader, mock_journal = mock_trading_deps
        mock_api = MagicMock()
        mock_api.fetch_intraday_data_v3.return_value = sample_1min_df
        mock_api.fetch_historical_data_v3.return_value = sample_400day_df
        with patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
             patch("api.paper.endpoints.get_cached_candles", return_value=(None, False)), \
             patch("api.paper.endpoints.save_cached_candles"), \
             patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader), \
             patch("api.paper_trading.get_journal", return_value=mock_journal, create=True):
            response = client.get("/api/paper/chart/ONGC?timeframe=5min", headers=auth_headers)
        assert response.status_code == 200
        data = response.json()
        pivots = data.get("pivot_levels")
        assert pivots is not None
        assert "pp" in pivots
        assert pivots["r1"] > pivots["pp"], f"r1({pivots['r1']}) must be > pp({pivots['pp']})"
        assert pivots["pp"] > pivots["s1"], f"pp({pivots['pp']}) must be > s1({pivots['s1']})"
        # If formula flipped (2*pp + prev_l instead of 2*pp - prev_l), these would fail
        assert "r1" in pivots
        assert "r2" in pivots
        assert "s1" in pivots
        assert "s2" in pivots
        assert pivots["r1"] >= pivots["pp"]
        assert pivots["pp"] >= pivots["s1"]



@pytest.mark.unit
@pytest.mark.slow
class TestTradeMarkers:

    def test_trades_from_db(self, client, auth_headers, sample_1min_df, mock_trading_deps, sample_journal_trade):
        mock_trader, mock_journal = mock_trading_deps
        mock_api = MagicMock()
        mock_api.fetch_intraday_data_v3.return_value = sample_1min_df
        with patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
             patch("api.paper.endpoints.get_cached_candles", return_value=(None, False)), \
             patch("api.paper.endpoints.save_cached_candles"), \
             patch("api.paper.endpoints._get_symbol_trades_from_db", return_value=[sample_journal_trade]), \
             patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader), \
             patch("api.paper.endpoints.get_journal", return_value=mock_journal, create=True):
            response = client.get("/api/paper/chart/RELIANCE?timeframe=5min", headers=auth_headers)
        assert response.status_code == 200
        data = response.json()
        assert len(data["trades"]) >= 1
        trade = data["trades"][0]
        assert trade["symbol"] == "RELIANCE"
        assert "entry_price" in trade
        assert "exit_price" in trade





@pytest.mark.unit
@pytest.mark.slow
class TestCurrentPosition:

    def test_position_from_in_memory_trader(self, client, auth_headers, sample_1min_df, mock_trading_deps, mock_trader_with_position):
        _, mock_journal = mock_trading_deps
        mock_api = MagicMock()
        mock_api.fetch_intraday_data_v3.return_value = sample_1min_df
        with patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
             patch("api.paper.endpoints.get_cached_candles", return_value=(None, False)), \
             patch("api.paper.endpoints.save_cached_candles"), \
             patch("api.paper.endpoints._get_symbol_trades_from_db", return_value=[]), \
             patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader_with_position), \
             patch("api.paper_trading.get_journal", return_value=mock_journal, create=True):
            response = client.get("/api/paper/chart/RELIANCE?timeframe=5min", headers=auth_headers)
        assert response.status_code == 200
        data = response.json()
        pos = data.get("current_position")
        assert pos is not None
        assert pos["symbol"] == "RELIANCE"

    def test_no_position(self, client, auth_headers, sample_1min_df, mock_trading_deps):
        mock_trader, mock_journal = mock_trading_deps
        mock_api = MagicMock()
        mock_api.fetch_intraday_data_v3.return_value = sample_1min_df
        with patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
             patch("api.paper.endpoints.get_cached_candles", return_value=(None, False)), \
             patch("api.paper.endpoints.save_cached_candles"), \
             patch("api.paper.endpoints._get_symbol_trades_from_db", return_value=[]), \
             patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader), \
             patch("api.paper_trading.get_journal", return_value=mock_journal, create=True):
            response = client.get("/api/paper/chart/RELIANCE?timeframe=5min", headers=auth_headers)
        assert response.status_code == 200
        data = response.json()
        assert data.get("current_position") is None



@pytest.mark.unit
@pytest.mark.slow
class TestFindLastTradingDay:

    def test_finds_data_on_first_try(self):
        import api.paper.endpoints as ep
        from api.paper.endpoints import _find_last_trading_day
        mock_api = MagicMock()
        df = pd.DataFrame({
            "open": [100], "high": [105], "low": [95], "close": [102],
        }, index=pd.DatetimeIndex([datetime(2026, 3, 30, 9, 15, tzinfo=IST)]))
        mock_api.fetch_historical_data_v3.return_value = df
        # Inject pd into endpoints module (not imported at module level)
        old_pd = getattr(ep, 'pd', None)
        ep.pd = pd
        try:
            with patch("api.paper.endpoints.console"):
                result = _find_last_trading_day(mock_api, "ONGC", "2026-03-30", max_days=5)
        finally:
            if old_pd is None:
                delattr(ep, 'pd')
        assert result == "2026-03-30"

    def test_iterates_back_multiple_days(self):
        import api.paper.endpoints as ep
        from api.paper.endpoints import _find_last_trading_day
        mock_api = MagicMock()
        empty_df = pd.DataFrame()
        good_df = pd.DataFrame({
            "open": [100], "high": [105], "low": [95], "close": [102],
        }, index=pd.DatetimeIndex([datetime(2026, 3, 28, 9, 15, tzinfo=IST)]))
        mock_api.fetch_historical_data_v3.side_effect = [empty_df, empty_df, good_df]
        ep.pd = pd
        try:
            with patch("api.paper.endpoints.console"):
                result = _find_last_trading_day(mock_api, "ONGC", "2026-03-30", max_days=5)
        finally:
            delattr(ep, 'pd')
        assert result == "2026-03-28"

    def test_returns_original_date_on_failure(self):
        import api.paper.endpoints as ep
        from api.paper.endpoints import _find_last_trading_day
        mock_api = MagicMock()
        mock_api.fetch_historical_data_v3.return_value = None
        ep.pd = pd
        try:
            with patch("api.paper.endpoints.console"):
                result = _find_last_trading_day(mock_api, "ONGC", "2026-03-30", max_days=3)
        finally:
            delattr(ep, 'pd')
        assert result == "2026-03-30"



@pytest.mark.unit
@pytest.mark.slow
class TestWeekendFallback:

    def test_weekend_returns_last_trading_day(self, client, auth_headers, mock_trading_deps):
        mock_trader, mock_journal = mock_trading_deps
        friday = datetime(2026, 3, 27, 9, 15, 0, tzinfo=IST)
        idx = pd.date_range(start=friday, periods=50, freq="1min")
        df = pd.DataFrame({
            "open": [280.0] * 50, "high": [285.0] * 50,
            "low": [275.0] * 50, "close": [282.0] * 50,
            "volume": [10000] * 50,
        }, index=idx)
        mock_api = MagicMock()
        mock_api.fetch_intraday_data_v3.return_value = None
        mock_api.fetch_historical_data_v3.return_value = df
        with patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
             patch("api.paper.endpoints.get_cached_candles", return_value=(None, False)), \
             patch("api.paper.endpoints.save_cached_candles"), \
             patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader), \
             patch("api.paper_trading.get_journal", return_value=mock_journal, create=True):
            response = client.get(
                "/api/paper/chart/ONGC?timeframe=5min&date=2026-03-28",
                headers=auth_headers,
            )
        assert response.status_code == 200
        data = response.json()
        assert len(data["candles"]) > 0



@pytest.mark.unit
@pytest.mark.slow
class TestChartErrors:

    def test_no_data_returns_error(self, client, auth_headers, mock_trading_deps):
        mock_trader, mock_journal = mock_trading_deps
        mock_api = MagicMock()
        mock_api.fetch_intraday_data_v3.return_value = None
        mock_api.fetch_historical_data_v3.return_value = None
        with patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
             patch("api.paper.endpoints.get_cached_candles", return_value=(None, False)), \
             patch("api.paper.endpoints.save_cached_candles"), \
             patch("api.paper.endpoints._find_last_trading_day", return_value="2026-03-28"), \
             patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader), \
             patch("api.paper_trading.get_journal", return_value=mock_journal, create=True):
            response = client.get(
                "/api/paper/chart/INVALID?timeframe=5min&date=2026-03-28",
                headers=auth_headers,
            )
        # The no-data branch is a structured 404, matching the surrounding
        # chart error contract (see the generic 500 branch below).
        assert response.status_code == 404
        detail = response.json()["detail"]
        assert detail["code"] == "no_candles"
        assert detail["details"] == {"symbol": "INVALID", "date": "2026-03-28"}
        assert "No price data for INVALID on 2026-03-28" in detail["message"]
        assert "error" not in response.json()

    def test_non_nse_symbol_without_yahoo_data_falls_back_to_india_error(
        self, client, auth_headers, mock_trading_deps
    ):
        """Auto-detected US symbols with no Yahoo candles keep the India error contract."""
        from market_data.providers.base import ProviderNoData

        mock_trader, mock_journal = mock_trading_deps
        mock_api = MagicMock()
        mock_api.fetch_intraday_data_v3.return_value = None
        mock_api.fetch_historical_data_v3.return_value = None
        provider = MagicMock()
        provider.candles.side_effect = ProviderNoData("no data")
        with patch(
            "api.symbols._load_instruments",
            return_value=[{"trading_symbol": "RELIANCE", "segment": "NSE_EQ"}],
        ), \
             patch("market_data.providers.registry.provider_for", return_value=provider), \
             patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
             patch("api.paper.endpoints.get_cached_candles", return_value=(None, False)), \
             patch("api.paper.endpoints.save_cached_candles"), \
             patch("api.paper.endpoints._find_last_trading_day", return_value="2026-03-28"), \
             patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader), \
             patch("api.paper_trading.get_journal", return_value=mock_journal, create=True):
            response = client.get(
                "/api/paper/chart/INVALID?timeframe=5min&date=2026-03-28",
                headers=auth_headers,
            )
        provider.candles.assert_called_once_with("INVALID", "5m")
        assert response.status_code == 404
        detail = response.json()["detail"]
        assert detail["code"] == "no_candles"
        assert detail["details"] == {"symbol": "INVALID", "date": "2026-03-28"}

    def test_api_exception_handled(self, client, auth_headers):
        with patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", side_effect=Exception("API down")):
            response = client.get("/api/paper/chart/ONGC?timeframe=5min", headers=auth_headers)
        assert response.status_code == 500
        detail = response.json()["detail"]
        assert detail["code"] == "chart_data_unavailable"
        # The raw exception text stays in the server log, never the response.
        assert "API down" not in response.text



@pytest.mark.unit
@pytest.mark.slow
class TestDirectTimeframeFiltering:
    """Tests that direct TF timeframes (2h, 4h, 12h) filter to target date when no from_date."""

    def _make_multi_day_4h_df(self):
        """Build a 4-hour candle DataFrame spanning multiple days."""
        frames = []
        for day_offset in range(5):
            base = datetime(2026, 3, 24 + day_offset, 9, 15, 0, tzinfo=IST)
            idx = pd.date_range(start=base, periods=2, freq="4h")
            df = pd.DataFrame({
                "open": [280.0 + day_offset] * 2,
                "high": [285.0 + day_offset] * 2,
                "low": [275.0 + day_offset] * 2,
                "close": [282.0 + day_offset] * 2,
                "volume": [50000] * 2,
            }, index=idx)
            frames.append(df)
        return pd.concat(frames)

    def test_4h_filters_to_single_day_without_from_date(self, client, auth_headers, mock_trading_deps):
        mock_trader, mock_journal = mock_trading_deps
        mock_api = MagicMock()
        multi_day_df = self._make_multi_day_4h_df()
        mock_api.fetch_historical_data_v3.return_value = multi_day_df
        with patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
             patch("api.paper.endpoints.get_cached_candles", return_value=(None, False)), \
             patch("api.paper.endpoints.save_cached_candles"), \
             patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader), \
             patch("api.paper_trading.get_journal", return_value=mock_journal, create=True):
            response = client.get(
                "/api/paper/chart/ONGC?timeframe=4hour&date=2026-03-26",
                headers=auth_headers,
            )
        assert response.status_code == 200
        data = response.json()
        assert "error" not in data, f"Got error: {data}"
        # All candles should be from a single day (or at most a very small range due to timezone)
        dates = set()
        for c in data["candles"]:
            dt = pd.to_datetime(c["time"]).date()
            dates.add(dt)
        assert len(dates) <= 2, f"Expected ≤2 dates for 4h single-day, got {len(dates)}: {dates}"

    def test_2h_filters_to_single_day_without_from_date(self, client, auth_headers, mock_trading_deps):
        mock_trader, mock_journal = mock_trading_deps
        mock_api = MagicMock()
        frames = []
        for day_offset in range(5):
            base = datetime(2026, 3, 24 + day_offset, 9, 15, 0, tzinfo=IST)
            idx = pd.date_range(start=base, periods=4, freq="2h")
            df = pd.DataFrame({
                "open": [280.0 + day_offset] * 4,
                "high": [285.0 + day_offset] * 4,
                "low": [275.0 + day_offset] * 4,
                "close": [282.0 + day_offset] * 4,
                "volume": [30000] * 4,
            }, index=idx)
            frames.append(df)
        multi_day_df = pd.concat(frames)
        mock_api.fetch_historical_data_v3.return_value = multi_day_df
        with patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
             patch("api.paper.endpoints.get_cached_candles", return_value=(None, False)), \
             patch("api.paper.endpoints.save_cached_candles"), \
             patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader), \
             patch("api.paper_trading.get_journal", return_value=mock_journal, create=True):
            response = client.get(
                "/api/paper/chart/ONGC?timeframe=2hour&date=2026-03-26",
                headers=auth_headers,
            )
        assert response.status_code == 200
        data = response.json()
        assert "error" not in data, f"Got error: {data}"
        dates = set(pd.to_datetime(c["time"]).date() for c in data["candles"])
        assert len(dates) <= 2, f"Expected ≤2 dates for 2h single-day, got {len(dates)}: {dates}"

    def test_4h_with_from_date_keeps_all_days(self, client, auth_headers, mock_trading_deps):
        mock_trader, mock_journal = mock_trading_deps
        mock_api = MagicMock()
        multi_day_df = self._make_multi_day_4h_df()
        mock_api.fetch_historical_data_v3.return_value = multi_day_df
        with patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
             patch("api.paper.endpoints.get_cached_candles", return_value=(None, False)), \
             patch("api.paper.endpoints.save_cached_candles"), \
             patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader), \
             patch("api.paper_trading.get_journal", return_value=mock_journal, create=True):
            response = client.get(
                "/api/paper/chart/ONGC?timeframe=4hour&date=2026-03-28&from_date=2026-03-24",
                headers=auth_headers,
            )
        assert response.status_code == 200
        data = response.json()
        assert "error" not in data, f"Got error: {data}"
        dates = set(pd.to_datetime(c["time"]).date() for c in data["candles"])
        assert len(dates) > 1, f"Expected multiple dates with from_date, got {dates}"

    def test_4h_fallback_to_recent_when_no_data_for_date(self, client, auth_headers, mock_trading_deps):
        mock_trader, mock_journal = mock_trading_deps
        mock_api = MagicMock()
        # Data only from March 24, but requesting March 28 (no data)
        base = datetime(2026, 3, 24, 9, 15, 0, tzinfo=IST)
        idx = pd.date_range(start=base, periods=2, freq="4h")
        single_day_df = pd.DataFrame({
            "open": [280.0] * 2, "high": [285.0] * 2,
            "low": [275.0] * 2, "close": [282.0] * 2,
            "volume": [50000] * 2,
        }, index=idx)
        mock_api.fetch_historical_data_v3.return_value = single_day_df
        with patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
             patch("api.paper.endpoints.get_cached_candles", return_value=(None, False)), \
             patch("api.paper.endpoints.save_cached_candles"), \
             patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader), \
             patch("api.paper_trading.get_journal", return_value=mock_journal, create=True):
            response = client.get(
                "/api/paper/chart/ONGC?timeframe=4hour&date=2026-03-28",
                headers=auth_headers,
            )
        assert response.status_code == 200
        data = response.json()
        assert "error" not in data, f"Should fallback to recent data, got: {data}"
        assert len(data["candles"]) > 0



@pytest.mark.unit
@pytest.mark.slow
class TestResponseShape:

    def test_response_has_all_fields(self, client, auth_headers, sample_1min_df, mock_trading_deps):
        mock_trader, mock_journal = mock_trading_deps
        mock_api = MagicMock()
        mock_api.fetch_intraday_data_v3.return_value = sample_1min_df
        with patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
             patch("api.paper.endpoints.get_cached_candles", return_value=(None, False)), \
             patch("api.paper.endpoints.save_cached_candles"), \
             patch("api.paper.endpoints._get_symbol_trades_from_db", return_value=[]), \
             patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader), \
             patch("api.paper_trading.get_journal", return_value=mock_journal, create=True):
            response = client.get("/api/paper/chart/ONGC?timeframe=5min", headers=auth_headers)
        assert response.status_code == 200
        data = response.json()
        assert "symbol" in data
        assert "date" in data
        assert "timeframe" in data
        assert "candles" in data
        assert "trades" in data
        assert "cached" in data

    def test_candle_structure(self, client, auth_headers, sample_1min_df, mock_trading_deps):
        mock_trader, mock_journal = mock_trading_deps
        mock_api = MagicMock()
        mock_api.fetch_intraday_data_v3.return_value = sample_1min_df
        with patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
             patch("api.paper.endpoints.get_cached_candles", return_value=(None, False)), \
             patch("api.paper.endpoints.save_cached_candles"), \
             patch("api.paper.endpoints._get_symbol_trades_from_db", return_value=[]), \
             patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader), \
             patch("api.paper_trading.get_journal", return_value=mock_journal, create=True):
            response = client.get("/api/paper/chart/ONGC?timeframe=5min", headers=auth_headers)
        data = response.json()
        candle = data["candles"][0]
        assert "time" in candle
        assert "open" in candle
        assert "high" in candle
        assert "low" in candle
        assert "close" in candle
        assert "volume" in candle


@pytest.mark.unit
@pytest.mark.slow
class TestCurrentPositionRace:
    """The chart's in-memory position read must be atomic with a close.

    Old code did ``if symbol in trader.positions: pos = trader.positions[symbol]``
    outside the trader lock: a close landing between the two lines raised
    KeyError (500). The events below force exactly that interleaving.
    """

    def test_position_read_cannot_race_a_close(
        self, client, auth_headers, sample_1min_df, mock_trading_deps,
    ):
        from trading.paper_trader import ExitReason, OrderSide, PaperTrader

        _, mock_journal = mock_trading_deps
        trader = PaperTrader(
            initial_capital=100_000,
            brokerage_pct=0, min_brokerage=0, stt_pct=0, exchange_pct=0,
            sebi_pct=0, stamp_pct=0, gst_pct=0,
        )
        trader.place_order("RELIANCE", OrderSide.BUY, 10, 100.0, 90.0, 110.0)

        close_ready = threading.Event()
        close_done = threading.Event()

        class RacingPositions(dict):
            def __getitem__(self, key):
                # Only the first (unlocked) read pauses; the closer's own
                # lookup inside close_position must pass straight through.
                if not close_ready.is_set():
                    close_ready.set()
                    assert close_done.wait(timeout=5)
                return super().__getitem__(key)

        trader.positions = RacingPositions(trader.positions)

        def closer():
            close_ready.wait()
            trader.close_position("RELIANCE", 100.0, ExitReason.MANUAL)
            close_done.set()

        thread = threading.Thread(target=closer)
        thread.start()
        try:
            mock_api = MagicMock()
            mock_api.fetch_intraday_data_v3.return_value = sample_1min_df
            with patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api), \
                 patch("api.paper.endpoints.get_cached_candles", return_value=(None, False)), \
                 patch("api.paper.endpoints.save_cached_candles"), \
                 patch("api.paper.endpoints._get_symbol_trades_from_db", return_value=[]), \
                 patch("api.paper.endpoints.get_paper_trader", return_value=trader), \
                 patch("api.paper_trading.get_journal", return_value=mock_journal, create=True):
                response = client.get("/api/paper/chart/RELIANCE?timeframe=5min", headers=auth_headers)
            assert response.status_code == 200
            assert response.json()["current_position"]["symbol"] == "RELIANCE"
        finally:
            # In the fixed path the racing read never happens: release the
            # closer so the test always joins its thread.
            close_ready.set()
            close_done.set()
            thread.join()
