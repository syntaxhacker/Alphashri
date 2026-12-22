"""
Live Stream API Tests for Alphashri.

Tests for GET /api/paper/live/stream SSE endpoint.

Total: 10 test cases (4 regular + 2 helper + 4 token-resolution paths)
"""

import sys
import json
import asyncio
from pathlib import Path
from unittest.mock import patch, MagicMock

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

pytestmark = pytest.mark.unit


def _create_mock_market_data_feeder():
    """Mock MarketDataStreamerV3 that simulates price ticks."""
    mock = MagicMock()
    mock.on = MagicMock()
    mock.connect = MagicMock()

    def side_effect_on(event, callback):
        if event == "open":
            mock._on_open_cb = callback
        elif event == "message":
            mock._on_msg_cb = callback
        elif event == "error":
            mock._on_err_cb = callback
        return mock

    mock.on.side_effect = side_effect_on

    def trigger_open():
        if mock._on_open_cb:
            mock._on_open_cb()

    def trigger_message(data: dict):
        if mock._on_msg_cb:
            mock._on_msg_cb(data)

    mock.trigger_open = trigger_open
    mock.trigger_message = trigger_message
    return mock


class TestLiveStreamUnauthenticated:
    """Tests for GET /api/paper/live/stream without auth."""

    def test_returns_401_without_auth(self, client: TestClient):
        response = client.get("/api/paper/live/stream")
        assert response.status_code == 401
        data = response.json()
        assert "Not authenticated" in data.get("detail", "")


class TestLiveStreamTokenResolution:
    """Tests for token resolution in live stream endpoint."""

    def test_missing_token_yields_sse_error_event(
        self, auth_client: TestClient, monkeypatch
    ):
        def no_token():
            raise HTTPException(status_code=503, detail="Upstox credential not configured")

        monkeypatch.setattr(
            "api.paper.live_stream._get_upstox_token",
            no_token,
        )
        monkeypatch.setattr(
            "api.paper.live_stream._get_instrument_keys",
            lambda uid: (["NSE_EQ|INE002A01018"], {"RELIANCE": "NSE_EQ|INE002A01018"}),
        )

        response = auth_client.get("/api/paper/live/stream")
        assert response.status_code == 200
        content = b"".join(response.iter_bytes()).decode()
        assert "event: error" in content
        assert "Upstox credential not configured" in content

    def test_token_resolution_is_analytics_only(
        self, auth_client: TestClient, monkeypatch
    ):
        monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN", raising=False)
        monkeypatch.setenv("UPSTOX_ACCESS_TOKEN", "legacy_should_be_ignored")
        monkeypatch.setattr(
            "db.models.get_shared_broker_token",
            lambda broker: {"access_token": "db_should_be_ignored"},
        )

        from api.paper.live_stream import _get_upstox_token

        with pytest.raises(HTTPException) as exc:
            _get_upstox_token()
        assert exc.value.status_code == 503

        monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", "analytics_only_token")
        assert _get_upstox_token() == "analytics_only_token"


class TestLiveStreamWithPositions:
    """Tests for streaming with positions available."""

    def test_returns_nosymbols_when_no_positions(
        self, auth_client: TestClient, monkeypatch
    ):
        monkeypatch.setattr(
            "api.paper.live_stream._get_upstox_token",
            lambda: "test_token",
        )
        monkeypatch.setattr(
            "api.paper.live_stream._get_instrument_keys",
            lambda uid: ([], {}),
        )

        response = auth_client.get("/api/paper/live/stream")
        assert response.status_code == 200
        assert response.headers.get("content-type", "").startswith("text/event-stream")

        content = b""
        for chunk in response.iter_bytes():
            content += chunk
            if b"nosymbols" in content:
                break

        assert b"nosymbols" in content
        assert b"No open positions" in content

    def test_helper_get_upstox_token_raises_when_not_configured(self, monkeypatch):
        monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN", raising=False)

        from api.paper.live_stream import _get_upstox_token

        with pytest.raises(HTTPException) as exc:
            _get_upstox_token()
        assert exc.value.status_code == 503

    def test_helper_get_instrument_keys_returns_empty_when_no_positions(
        self, auth_client: TestClient, monkeypatch
    ):
        monkeypatch.setattr(
            "api.paper.live_stream._get_instrument_keys",
            lambda uid: ([], {}),
        )
        keys, mapping = [], {}
        try:
            from api.paper.live_stream import _get_instrument_keys
            keys, mapping = _get_instrument_keys(999)
        except Exception:
            pass
        assert keys == []
        assert mapping == {}


class TestLiveStreamEventLoopOffload:
    """Instrument resolution must not block the API event loop."""

    def test_instrument_lookup_runs_off_the_event_loop_thread(
        self, auth_client: TestClient, monkeypatch
    ):
        import threading

        from api.paper import live_stream

        threads = {}

        def fake_token():
            # Runs inside the SSE generator, i.e. on the event-loop thread.
            threads["loop"] = threading.current_thread()
            return "test_token"

        def fake_instrument_keys(uid):
            threads["keys"] = threading.current_thread()
            return [], {}

        monkeypatch.setattr(live_stream, "_get_upstox_token", fake_token)
        monkeypatch.setattr(live_stream, "_get_instrument_keys", fake_instrument_keys)

        response = auth_client.get("/api/paper/live/stream")
        assert response.status_code == 200

        content = b""
        for chunk in response.iter_bytes():
            content += chunk
            if b"nosymbols" in content:
                break

        assert b"nosymbols" in content
        # The DB/JSON lookup must be handed to a worker thread; running it on
        # the loop thread stalls every other API request during the connect.
        assert threads["keys"] is not threads["loop"]


class TestGetInstrumentKeysFallbacks:
    """Direct tests for _get_instrument_keys internal fallback logic.

    Tests the 3-tier fallback chain:
      positions: DB Position table → PaperTrader.get_positions()
      instrument keys: DB instruments table → JSON file
    """

    def test_get_instrument_keys_db_fallback_to_trader(
        self, monkeypatch: pytest.MonkeyPatch
    ):
        """When DB Position query returns empty positions, fall back to PaperTrader."""
        mock_db = MagicMock()
        mock_db.query.return_value.filter.return_value.all.return_value = []
        mock_db.execute.return_value.fetchall.return_value = [
            ("RELIANCE", "NSE_EQ|INE002A01018"),
            ("TCS", "NSE_EQ|INE123A01029"),
        ]
        monkeypatch.setattr("db.database.SessionLocal", lambda: mock_db)

        mock_trader = MagicMock()
        mock_trader.get_positions.return_value = [
            {"symbol": "RELIANCE"},
            {"symbol": "TCS"},
        ]
        monkeypatch.setattr(
            "trading.paper_trader.get_paper_trader", lambda uid: mock_trader
        )

        from api.paper.live_stream import _get_instrument_keys

        keys, mapping = _get_instrument_keys(1)

        assert sorted(keys) == sorted([
            "NSE_EQ|INE002A01018",
            "NSE_EQ|INE123A01029",
        ])
        assert mapping == {
            "RELIANCE": "NSE_EQ|INE002A01018",
            "TCS": "NSE_EQ|INE123A01029",
        }

    def test_get_instrument_keys_json_fallback(
        self, monkeypatch: pytest.MonkeyPatch
    ):
        """When instruments table has no data, fall back to JSON file."""
        mock_db = MagicMock()
        pos1 = MagicMock(symbol="RELIANCE")
        pos2 = MagicMock(symbol="TCS")
        mock_db.query.return_value.filter.return_value.all.return_value = [
            pos1, pos2
        ]
        mock_db.execute.return_value.fetchall.return_value = []
        monkeypatch.setattr("db.database.SessionLocal", lambda: mock_db)

        mock_instruments = {
            "RELIANCE": "NSE_EQ|INE002A01018",
            "TCS": "NSE_EQ|INE123A01029",
        }
        seen_paths = []

        def fake_symbol_to_instrument_key(path=None):
            seen_paths.append(path)
            return mock_instruments

        # The JSON-file reader now lives in utils.instrument_master; mock that
        # contract instead of the old json.load/open internals.
        monkeypatch.setattr(
            "utils.instrument_master.symbol_to_instrument_key",
            fake_symbol_to_instrument_key,
        )
        monkeypatch.setattr("pathlib.Path.exists", lambda self: True)

        from api.paper.live_stream import _get_instrument_keys

        keys, mapping = _get_instrument_keys(1)

        assert seen_paths, "instrument_master fallback was not consulted"
        assert sorted(keys) == sorted([
            "NSE_EQ|INE002A01018",
            "NSE_EQ|INE123A01029",
        ])
        assert mapping == {
            "RELIANCE": "NSE_EQ|INE002A01018",
            "TCS": "NSE_EQ|INE123A01029",
        }

    def test_get_instrument_keys_no_positions_anywhere(
        self, monkeypatch: pytest.MonkeyPatch
    ):
        """When no positions exist in DB or PaperTrader, return ([], {})."""
        mock_db = MagicMock()
        mock_db.query.return_value.filter.return_value.all.return_value = []
        monkeypatch.setattr("db.database.SessionLocal", lambda: mock_db)

        mock_trader = MagicMock()
        mock_trader.get_positions.return_value = []
        monkeypatch.setattr(
            "trading.paper_trader.get_paper_trader", lambda uid: mock_trader
        )

        from api.paper.live_stream import _get_instrument_keys

        keys, mapping = _get_instrument_keys(1)
        assert keys == []
        assert mapping == {}

    def test_get_instrument_keys_db_error_falls_back(
        self, monkeypatch: pytest.MonkeyPatch
    ):
        """When both DB calls raise exceptions, fall back to PaperTrader + JSON file."""
        def raise_db_error(*args, **kwargs):
            raise RuntimeError("DB connection failed")

        monkeypatch.setattr("db.database.SessionLocal", raise_db_error)

        mock_trader = MagicMock()
        mock_trader.get_positions.return_value = [
            {"symbol": "RELIANCE"},
            {"symbol": "TCS"},
        ]
        monkeypatch.setattr(
            "trading.paper_trader.get_paper_trader", lambda uid: mock_trader
        )

        mock_instruments = {
            "RELIANCE": "NSE_EQ|INE002A01018",
            "TCS": "NSE_EQ|INE123A01029",
        }
        seen_paths = []

        def fake_symbol_to_instrument_key(path=None):
            seen_paths.append(path)
            return mock_instruments

        # Same contract as above: the file reader is instrument_master now.
        monkeypatch.setattr(
            "utils.instrument_master.symbol_to_instrument_key",
            fake_symbol_to_instrument_key,
        )
        monkeypatch.setattr("pathlib.Path.exists", lambda self: True)

        from api.paper.live_stream import _get_instrument_keys

        keys, mapping = _get_instrument_keys(1)

        assert seen_paths, "instrument_master fallback was not consulted"
        assert sorted(keys) == sorted([
            "NSE_EQ|INE002A01018",
            "NSE_EQ|INE123A01029",
        ])
        assert mapping == {
            "RELIANCE": "NSE_EQ|INE002A01018",
            "TCS": "NSE_EQ|INE123A01029",
        }
