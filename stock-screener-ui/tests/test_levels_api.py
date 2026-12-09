"""Parity guard + well-formedness for the additive /api/levels endpoint.

Guards:
1. The endpoint is additive: it runs in complete isolation from the 52W
   screener (``fetch_screener_data`` is never called) and its payload never
   redefines the existing 52W columns.
2. Importing / using the endpoint never replaces the existing functions it
   wraps (the original chart S/R and the 52W row builder keep their identity).
3. The additive LevelBook response is well-formed.
"""

from __future__ import annotations

from copy import deepcopy
from unittest.mock import patch

import numpy as np
import pandas as pd
import pytest

from api.screener_api import screener_scan
from api.levels_api.router import ROUTER_PREFIX, router
from chart_patterns import levels as chart_levels
from tests.helpers.fastapi_client import client_for

pytestmark = pytest.mark.unit

SYMBOL = "RELIANCE"
TIMEFRAME = "1D"

_REQUIRED_RESPONSE_KEYS = {
    "schema_version", "symbol", "timeframe", "as_of", "spot",
    "candle_count", "sources", "levels", "patterns", "display_zones",
}
_REQUIRED_LEVEL_KEYS = {
    "id", "symbol", "timeframe", "as_of", "kind", "role", "label", "source",
    "geometry", "side", "strength", "distance_pct", "touches", "price",
    "bottom", "top", "start_price", "end_price", "start_as_of", "end_as_of",
    "evidence", "detector_version", "schema_version", "level_key", "touch",
}
# The existing 52W columns the screener emits. The additive endpoint must not
# redefine them and must not be needed to produce them.
_EXISTING_52W_COLUMNS = ("high_52w", "to_52w_high", "touched_52w", "days_ago")


def _synthetic_frame(n: int = 120) -> pd.DataFrame:
    """A rising, oscillating daily frame that yields S/R zones + trendlines."""
    x = np.arange(n, dtype=float)
    close = 200.0 + 0.05 * x + 2.0 * np.sin(x / 3.0)
    return pd.DataFrame(
        {
            "open": close - 0.2,
            "high": close + 0.8,
            "low": close - 0.8,
            "close": close,
        },
        index=pd.date_range("2026-01-01", periods=n, freq="D", tz="UTC"),
    )


def _client():
    return client_for(router)


@pytest.fixture(autouse=True)
def _patch_candles(monkeypatch):
    # The live path reads the 52W view too; keep this contract test isolated
    # from whatever the developer's local database happens to contain.
    monkeypatch.setattr(
        "api.levels_api.service._load_week52", lambda symbol: None
    )
    # Use monkeypatch, not unittest.mock.patch: tests below re-patch the same
    # attribute via monkeypatch, and mixing the two leaks the fixture's mock
    # into later modules (patch restores first, then monkeypatch restores the
    # mock it saw when the test started).
    monkeypatch.setattr(
        "chart_patterns.candles.fetch_for_timeframe",
        lambda *args, **kwargs: _synthetic_frame(),
    )
    yield


@pytest.fixture
def existing_column_identity():
    """Snapshot the functions the endpoint must never replace."""
    return {
        "compute_sr_zones": chart_levels.compute_sr_zones,
        "build_stock_data": screener_scan._build_stock_data,
        "fetch_screener_data": screener_scan.fetch_screener_data,
    }


def test_levels_payload_is_additive_and_wellformed(existing_column_identity):
    response = _client().get(
        f"{ROUTER_PREFIX}/{SYMBOL}?timeframe={TIMEFRAME}&source=live"
    )
    assert response.status_code == 200
    payload = response.json()

    # Additive response shape: the 52W columns are not part of it, and it is
    # keyed by its own levels/sources contract rather than existing columns.
    assert _REQUIRED_RESPONSE_KEYS.issubset(payload)
    assert payload["symbol"] == SYMBOL
    assert payload["timeframe"] == TIMEFRAME
    assert payload["as_of"]
    assert payload["spot"] is not None
    assert payload["candle_count"] > 0
    assert set(payload["patterns"]) == {"15m", "1h", "4h", "1D", "1W", "1M"}
    # no 52W column names leak into the additive payload
    assert not (set(_EXISTING_52W_COLUMNS) & set(payload))

    # Every level is well-formed.
    assert isinstance(payload["levels"], list) and len(payload["levels"]) > 0
    for level in payload["levels"]:
        assert _REQUIRED_LEVEL_KEYS.issubset(level)
        assert level["source"] in (
            "price_action", "pivot", "session", "vwap", "week52", "trendline",
        )
        assert level["geometry"] in ("horizontal", "zone", "segment")
        assert level["side"] in ("below", "above", "inside", None)
        assert level["evidence"] is not None
        assert level["role"] is None or isinstance(level["role"], str)
        assert isinstance(level["label"], str) and level["label"]
        assert level["distance_pct"] is None or isinstance(
            level["distance_pct"], (int, float)
        )

    # display_zones references full levels (by id) and stays within the
    # strongest-per-kind budget while levels keeps the complete book.
    level_ids = {level["id"] for level in payload["levels"]}
    assert len(payload["display_zones"]) <= 2
    assert {zone["id"] for zone in payload["display_zones"]} <= level_ids
    # Only zone geometry is rectified for display; horizontal levels never win.
    assert all(zone["geometry"] == "zone" for zone in payload["display_zones"])

    # The existing functions were not replaced by importing/using the endpoint.
    assert chart_levels.compute_sr_zones is existing_column_identity["compute_sr_zones"]
    assert screener_scan._build_stock_data is existing_column_identity["build_stock_data"]
    assert screener_scan.fetch_screener_data is existing_column_identity["fetch_screener_data"]

    # Cumulative sources include the additive trendline lane on top of S/R.
    assert "trendline" in payload["sources"]


def test_live_daily_fetch_has_zero_session_lag(monkeypatch):
    """as_of/spot and the levels are published as the current book."""
    from api.levels_api import service

    seen: dict = {}

    def fake_fetch(*args, **kwargs):
        seen.update(kwargs)
        return _synthetic_frame()

    monkeypatch.setattr("chart_patterns.candles.fetch_for_timeframe", fake_fetch)
    payload = service.build_levels_payload(
        SYMBOL, TIMEFRAME, source="live", include_patterns=False,
    )
    assert payload is not None
    assert seen.get("max_lag_sessions") == 0


def test_live_intraday_fetch_keeps_reader_default(monkeypatch):
    from api.levels_api import service

    seen: dict = {}

    def fake_fetch(*args, **kwargs):
        seen.update(kwargs)
        return _synthetic_frame()

    monkeypatch.setattr("chart_patterns.candles.fetch_for_timeframe", fake_fetch)
    payload = service.build_levels_payload(
        SYMBOL, "15m", source="live", include_patterns=False,
    )
    assert payload is not None
    assert "max_lag_sessions" not in seen


def test_levels_payload_can_skip_the_pattern_matrix():
    response = _client().get(
        f"{ROUTER_PREFIX}/{SYMBOL}?timeframe={TIMEFRAME}&source=live&include_patterns=false"
    )
    assert response.status_code == 200
    assert response.json()["patterns"] == {}


def test_week52_overlay_returns_the_synced_range(monkeypatch):
    monkeypatch.setattr(
        "api.levels_api.service._load_week52",
        lambda symbol: {
            "high": 120.0,
            "low": 80.0,
            "close": 110.0,
            "days_ago": 4,
        },
    )
    response = _client().get(f"{ROUTER_PREFIX}/{SYMBOL}/week52")
    assert response.status_code == 200
    assert response.json() == {
        "symbol": SYMBOL,
        "high": 120.0,
        "low": 80.0,
        "close": 110.0,
        "days_ago": 4,
    }


def test_week52_overlay_is_404_without_a_synced_row():
    response = _client().get(f"{ROUTER_PREFIX}/MISSING/week52")
    assert response.status_code == 404
    assert "no synced 52W range" in response.json()["detail"]


def test_week52_bulk_returns_rows_with_as_of_and_source_hash(db, monkeypatch):
    from datetime import datetime

    from sqlalchemy.orm import sessionmaker

    from db.models import StockLevelBook

    TestSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=db.get_bind())
    monkeypatch.setattr("db.database.SessionLocal", TestSessionLocal)

    db.add(StockLevelBook(
        symbol="RELIANCE", timeframe="1D", as_of="2026-12-02",
        high_52w=1611.8, low_52w=1290.0, close_52w=1580.0,
        days_ago_52w=3, low_days_ago_52w=9,
        high_touches_52w=4, low_touches_52w=2,
        high_last_touch_52w="2026-11-28", low_last_touch_52w="2026-11-15",
        source_hash="abc123",
        computed_at=datetime(2026, 12, 2, 16, 0, 0),
    ))
    db.add(StockLevelBook(
        symbol="TCS", timeframe="1D", as_of="2026-12-02",
        high_52w=4000.0, low_52w=3000.0, close_52w=3999.0,
        days_ago_52w=None, source_hash="abc123",
        computed_at=datetime(2026, 12, 2, 16, 5, 0),
    ))
    # A LevelBook row without the 52W fields must not leak into the bulk read.
    db.add(StockLevelBook(symbol="NODATA", timeframe="1D", as_of="2026-12-02"))
    db.commit()

    response = _client().get(f"{ROUTER_PREFIX}/bulk/week52")

    assert response.status_code == 200
    payload = response.json()
    assert payload["as_of"] == "2026-12-02"
    assert payload["as_of_min"] == "2026-12-02"
    assert payload["as_of_max"] == "2026-12-02"
    assert payload["as_of_mixed"] is False
    assert payload["source_hash"] == "abc123"
    assert set(payload["rows"]) == {"RELIANCE", "TCS"}
    reliance = payload["rows"]["RELIANCE"]
    assert {k: reliance[k] for k in (
        "high", "low", "close", "days_ago", "low_days_ago", "high_touches",
        "low_touches", "high_last_touch", "low_last_touch", "updated_at",
    )} == {
        "high": 1611.8,
        "low": 1290.0,
        "close": 1580.0,
        "days_ago": 3,
        "low_days_ago": 9,
        "high_touches": 4,
        "low_touches": 2,
        "high_last_touch": "2026-11-28",
        "low_last_touch": "2026-11-15",
        "updated_at": "2026-12-02T16:00:00",
    }
    # Per-row derived fields, computed from that row's high/low/close.
    assert reliance["as_of"] == "2026-12-02"
    # Percentages are rounded to 4dp in the payload.
    assert reliance["distance_to_high_pct"] == round(
        (1611.8 - 1580.0) / 1611.8 * 100, 4
    )
    assert reliance["distance_from_low_pct"] == round(
        (1580.0 - 1290.0) / 1290.0 * 100, 4
    )
    assert reliance["pos_pct"] == round(
        (1580.0 - 1290.0) / (1611.8 - 1290.0) * 100, 4
    )
    assert payload["rows"]["TCS"]["days_ago"] is None
    assert payload["rows"]["TCS"]["low_days_ago"] is None
    assert payload["rows"]["TCS"]["high_touches"] is None
    assert payload["rows"]["TCS"]["low_touches"] is None
    assert payload["rows"]["TCS"]["high_last_touch"] is None
    assert payload["rows"]["TCS"]["low_last_touch"] is None
    assert set(payload["rows"]["TCS"]) == {
        "high", "low", "close", "as_of", "distance_to_high_pct",
        "distance_from_low_pct", "pos_pct", "days_ago", "low_days_ago",
        "high_touches", "low_touches", "high_last_touch", "low_last_touch",
        "updated_at",
    }


def test_week52_overlay_includes_touch_columns(db, monkeypatch):
    from datetime import datetime

    from sqlalchemy.orm import sessionmaker

    from db.models import StockLevelBook

    # Undo the module-wide ``_load_week52`` stub so the real DB read runs.
    monkeypatch.undo()
    TestSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=db.get_bind())
    monkeypatch.setattr("db.database.SessionLocal", TestSessionLocal)

    db.add(StockLevelBook(
        symbol="RELIANCE", timeframe="1D", as_of="2026-12-02",
        high_52w=1611.8, low_52w=1290.0, close_52w=1580.0,
        days_ago_52w=3, low_days_ago_52w=9,
        high_touches_52w=4, low_touches_52w=2,
        high_last_touch_52w="2026-11-28", low_last_touch_52w="2026-11-15",
        source_hash="abc123",
        computed_at=datetime(2026, 12, 2, 16, 0, 0),
    ))
    db.commit()

    response = _client().get(f"{ROUTER_PREFIX}/RELIANCE/week52")

    assert response.status_code == 200
    assert response.json() == {
        "symbol": "RELIANCE",
        "high": 1611.8,
        "low": 1290.0,
        "close": 1580.0,
        "days_ago": 3,
        "low_days_ago": 9,
        "high_touches": 4,
        "low_touches": 2,
        "high_last_touch": "2026-11-28",
        "low_last_touch": "2026-11-15",
    }


def _build_52w_stock_data():
    """One canonical screener row with every 52W column populated."""
    return screener_scan._build_stock_data(
        symbol=SYMBOL, tv_price=100.0, upstox_price=100.5, tv_52w_high=120.0,
        to_52w_high=20.0, recent_return_5d=1.5, perf_w=3.0, sector="Tech",
        touched_52w=True, days_ago=0, day_change=0.5, rsi=60.0, stoch_k=55.0,
        wick_close_pct=50.0, volume_surge=1.2, atr_pct=1.0, adx=30.0,
        interest_score=5.0, gap_pct=0.1, premarket_change=0.0,
        impact_score=1.0, market_cap_b=10.0, volume_m=5.0, turnover_cr=700.0,
        reversal_signal="", is_bullish=True, sentiment="bullish", score=70,
        broker_diff=0.5,
    )


def test_levels_endpoint_never_touches_the_52w_screener(existing_column_identity):
    """The additive read must not consult or alter the 52W/scan or raw S/R path."""
    frame = _synthetic_frame()
    before_row = deepcopy(_build_52w_stock_data())
    before_zones = deepcopy(chart_levels.compute_sr_zones(frame, timeframe=TIMEFRAME))

    with patch.object(
        screener_scan, "fetch_screener_data",
        side_effect=AssertionError("levels endpoint must not hit the screener"),
    ) as mock_scan:
        response = _client().get(f"{ROUTER_PREFIX}/{SYMBOL}")
        assert response.status_code == 200
        mock_scan.assert_not_called()

    # Both existing paths produce byte-identical results after the additive
    # endpoint has run: the LevelBook is fused on top, never swapped in.
    assert _build_52w_stock_data() == before_row
    assert chart_levels.compute_sr_zones(frame, timeframe=TIMEFRAME) == before_zones


def test_levels_52w_columns_still_built_unchanged():
    """`_build_stock_data` still emits the existing 52W columns untouched."""
    stock = _build_52w_stock_data()
    for column in _EXISTING_52W_COLUMNS:
        assert column in stock


def test_levels_wellformed_unknown_symbol_is_404():
    with patch("chart_patterns.candles.fetch_for_timeframe", return_value=None):
        # source=live bypasses a snapshot another test may have stored for SYMBOL.
        response = _client().get(f"{ROUTER_PREFIX}/{SYMBOL}?source=live")
    assert response.status_code == 404
    assert "no candle data" in response.json()["detail"]


def test_levels_blank_symbol_is_400():
    assert _client().get(f"{ROUTER_PREFIX}/%20").status_code == 400
