"""HTTP-level gaps for the additive ``/api/levels`` surface.

The shape/parity contract already lives in ``tests/test_levels_api.py`` and the
snapshot read path in ``tests/test_levels_snapshot.py``. This file pins the
router branches those tests do not reach: source routing (auto/snapshot/live),
query validation, as_of honesty and the per-level invariants of the payload.
"""

from __future__ import annotations

import math
from datetime import datetime

import numpy as np
import pandas as pd
import pytest

from api.levels_api.router import ROUTER_PREFIX, router
from config import IST
from tests.helpers.fastapi_client import client_for

pytestmark = pytest.mark.unit

SYMBOL = "RELIANCE"


def _frame(n: int = 120, end: str = "2026-12-04") -> pd.DataFrame:
    index = pd.date_range(end=pd.Timestamp(end), periods=n, freq="D", tz="UTC")
    x = np.arange(n, dtype=float)
    close = 200.0 + 0.05 * x + 2.0 * np.sin(x / 3.0)
    return pd.DataFrame(
        {
            "open": close - 0.2,
            "high": close + 0.8,
            "low": close - 0.8,
            "close": close,
        },
        index=index,
    )


def _snapshot_payload() -> dict:
    return {
        "schema_version": 1,
        "symbol": SYMBOL,
        "timeframe": "1D",
        "as_of": "2026-12-04",
        "spot": 100.0,
        "candle_count": 60,
        "sources": ["week52"],
        "levels": [],
    }


@pytest.fixture
def client():
    return client_for(router)


@pytest.fixture(autouse=True)
def _isolate(monkeypatch):
    monkeypatch.setattr("api.levels_api.service._load_week52", lambda symbol: None)


def _assert_no_fetch(monkeypatch):
    monkeypatch.setattr(
        "chart_patterns.candles.fetch_for_timeframe",
        lambda *a, **k: (_ for _ in ()).throw(
            AssertionError("candle fetch must not run")
        ),
    )


def test_garbage_source_is_422(client):
    response = client.get(f"{ROUTER_PREFIX}/{SYMBOL}?source=yesterday")
    assert response.status_code == 422
    assert "source" in str(response.json())


@pytest.mark.parametrize("value", ["0", "-1"])
def test_non_positive_lookback_bars_is_422(client, value):
    response = client.get(f"{ROUTER_PREFIX}/{SYMBOL}?lookback_bars={value}")
    assert response.status_code == 422
    assert "lookback_bars" in str(response.json())


def test_snapshot_source_serves_the_stored_book(client, monkeypatch):
    _assert_no_fetch(monkeypatch)
    monkeypatch.setattr(
        "api.levels_api.service.load_snapshot", lambda symbol, timeframe: _snapshot_payload()
    )

    response = client.get(f"{ROUTER_PREFIX}/{SYMBOL}?source=snapshot&include_patterns=false")

    assert response.status_code == 200
    payload = response.json()
    assert payload["as_of"] == "2026-12-04"
    assert payload["candle_count"] == 60
    assert payload["patterns"] == {}
    # Stored books gain display selection at serve time.
    assert payload["display_zones"] == []


def test_snapshot_source_404_without_a_stored_book(client, monkeypatch):
    _assert_no_fetch(monkeypatch)
    monkeypatch.setattr("api.levels_api.service.load_snapshot", lambda symbol, timeframe: None)

    response = client.get(f"{ROUTER_PREFIX}/{SYMBOL}?source=snapshot")

    assert response.status_code == 404
    assert "no stored LevelBook" in response.json()["detail"]


def test_auto_prefers_the_snapshot(client, monkeypatch):
    _assert_no_fetch(monkeypatch)
    monkeypatch.setattr(
        "api.levels_api.service.load_snapshot", lambda symbol, timeframe: _snapshot_payload()
    )

    response = client.get(f"{ROUTER_PREFIX}/{SYMBOL}?source=auto&include_patterns=false")

    assert response.status_code == 200
    assert response.json()["as_of"] == "2026-12-04"


def test_auto_falls_back_to_live_when_no_snapshot(client, monkeypatch):
    monkeypatch.setattr("api.levels_api.service.load_snapshot", lambda symbol, timeframe: None)
    monkeypatch.setattr(
        "chart_patterns.candles.fetch_for_timeframe", lambda *a, **k: _frame()
    )

    response = client.get(f"{ROUTER_PREFIX}/{SYMBOL}?source=auto&include_patterns=false")

    assert response.status_code == 200
    payload = response.json()
    assert payload["candle_count"] == len(_frame())
    # The live projection carries no precomputed-snapshot marker.
    assert "snapshot" not in payload


def test_empty_frame_is_404_not_a_misleading_200(client, monkeypatch):
    monkeypatch.setattr("api.levels_api.service.load_snapshot", lambda symbol, timeframe: None)
    monkeypatch.setattr(
        "chart_patterns.candles.fetch_for_timeframe", lambda *a, **k: pd.DataFrame()
    )

    response = client.get(f"{ROUTER_PREFIX}/{SYMBOL}?source=live")

    assert response.status_code == 404
    assert "no candle data" in response.json()["detail"]


def test_frame_without_ohlc_columns_is_404(client, monkeypatch):
    monkeypatch.setattr("api.levels_api.service.load_snapshot", lambda symbol, timeframe: None)
    monkeypatch.setattr(
        "chart_patterns.candles.fetch_for_timeframe",
        lambda *a, **k: pd.DataFrame({"close": [1.0, 2.0]}),
    )

    response = client.get(f"{ROUTER_PREFIX}/{SYMBOL}?source=live")

    assert response.status_code == 404


def test_lookback_bars_trims_the_projected_candle_count(client, monkeypatch):
    monkeypatch.setattr("api.levels_api.service.load_snapshot", lambda symbol, timeframe: None)
    monkeypatch.setattr(
        "chart_patterns.candles.fetch_for_timeframe", lambda *a, **k: _frame()
    )

    response = client.get(
        f"{ROUTER_PREFIX}/{SYMBOL}?source=live&include_patterns=false&lookback_bars=30"
    )

    assert response.status_code == 200
    assert response.json()["candle_count"] == 30


def test_as_of_is_the_last_candle_session_never_a_future_date(client, monkeypatch):
    frame = _frame()
    monkeypatch.setattr("api.levels_api.service.load_snapshot", lambda symbol, timeframe: None)
    monkeypatch.setattr(
        "chart_patterns.candles.fetch_for_timeframe", lambda *a, **k: frame
    )

    response = client.get(f"{ROUTER_PREFIX}/{SYMBOL}?source=live&include_patterns=false")

    assert response.status_code == 200
    payload = response.json()
    expected = frame.index[-1].tz_convert(IST).date().isoformat()
    today = datetime.now(IST).date().isoformat()
    assert payload["as_of"] == expected
    assert payload["as_of"] <= today
    for level in payload["levels"]:
        assert level["as_of"] == payload["as_of"]
        assert level["as_of"] <= today


def test_every_level_keeps_the_projection_invariants(client, monkeypatch):
    monkeypatch.setattr("api.levels_api.service.load_snapshot", lambda symbol, timeframe: None)
    monkeypatch.setattr(
        "chart_patterns.candles.fetch_for_timeframe", lambda *a, **k: _frame()
    )

    response = client.get(f"{ROUTER_PREFIX}/{SYMBOL}?source=live&include_patterns=false")

    assert response.status_code == 200
    payload = response.json()
    assert math.isfinite(payload["spot"]) and payload["spot"] > 0
    assert payload["candle_count"] > 0
    assert payload["levels"], "synthetic frame must yield at least one level"
    for level in payload["levels"]:
        geometry = level["geometry"]
        assert geometry in ("horizontal", "zone", "segment")
        if geometry == "horizontal":
            assert level["price"] is not None
        elif geometry == "zone":
            assert level["bottom"] is not None and level["top"] is not None
            assert level["bottom"] <= level["top"]
        else:
            assert level["start_price"] is not None and level["end_price"] is not None
            assert level["start_as_of"] is not None and level["end_as_of"] is not None
        for key in ("price", "bottom", "top", "start_price", "end_price"):
            value = level[key]
            assert value is None or math.isfinite(value)
        assert level["strength"] is None or 0.0 <= level["strength"] <= 1.0
        assert level["touches"] is None or level["touches"] >= 0
        assert level["side"] in (None, "below", "above", "inside")
        assert level["touch"]["count"] == level["touches"]
        assert level["role"] is None or isinstance(level["role"], str)
        assert isinstance(level["label"], str) and level["label"]
        distance = level["distance_pct"]
        assert distance is None or math.isfinite(distance)
        if level["side"] == "below" and distance is not None:
            assert distance <= 0.0
        elif level["side"] == "above" and distance is not None:
            assert distance >= 0.0
    assert len(payload["display_zones"]) <= 2
    assert all(zone["geometry"] == "zone" for zone in payload["display_zones"])
    assert {zone["id"] for zone in payload["display_zones"]} <= {
        level["id"] for level in payload["levels"]
    }


def test_week52_lane_projects_the_stored_range(client, monkeypatch):
    stored = {
        "high": 120.0,
        "low": 80.0,
        "close": 100.0,
        "days_ago": 4,
        "low_days_ago": 9,
    }
    monkeypatch.setattr("api.levels_api.service._load_week52", lambda symbol: stored)
    monkeypatch.setattr("api.levels_api.service.load_snapshot", lambda symbol, timeframe: None)
    monkeypatch.setattr(
        "chart_patterns.candles.fetch_for_timeframe", lambda *a, **k: _frame()
    )

    response = client.get(f"{ROUTER_PREFIX}/{SYMBOL}?source=live&include_patterns=false")

    assert response.status_code == 200
    payload = response.json()
    assert stored["high"] >= stored["close"] >= stored["low"]
    week52 = {
        level["evidence"]["role"]: level
        for level in payload["levels"]
        if level["source"] == "week52"
    }
    assert week52["52w_high"]["price"] == stored["high"]
    assert week52["52w_low"]["price"] == stored["low"]
    assert week52["52w_high"]["evidence"]["days_ago"] == 4
    assert week52["52w_low"]["evidence"]["days_ago"] == 9
    # Role/label are promoted to the top level; evidence keeps its copy.
    assert week52["52w_high"]["role"] == "52w_high"
    assert week52["52w_high"]["label"] == "52W High"
    assert week52["52w_low"]["role"] == "52w_low"
    assert week52["52w_low"]["label"] == "52W Low"


def test_timeframe_and_lookback_are_forwarded_to_the_fetch(client, monkeypatch):
    seen: dict = {}
    monkeypatch.setattr("api.levels_api.service.load_snapshot", lambda symbol, timeframe: None)

    def fake_fetch(*args, **kwargs):
        seen.update(kwargs)
        return _frame()

    monkeypatch.setattr("chart_patterns.candles.fetch_for_timeframe", fake_fetch)

    response = client.get(
        f"{ROUTER_PREFIX}/{SYMBOL}?source=live&include_patterns=false"
        "&timeframe=1h&lookback_bars=40"
    )

    assert response.status_code == 200
    assert response.json()["timeframe"] == "1h"
    assert seen["tf_id"] == "1h"
    assert seen["lookback_bars"] == 40
    # Only the daily read pins the session; intraday keeps the reader default.
    assert "max_lag_sessions" not in seen


def test_symbol_is_normalised_to_upper_case(client, monkeypatch):
    monkeypatch.setattr("api.levels_api.service.load_snapshot", lambda symbol, timeframe: None)
    monkeypatch.setattr(
        "chart_patterns.candles.fetch_for_timeframe", lambda *a, **k: _frame()
    )

    response = client.get(f"{ROUTER_PREFIX}/reliance?source=live&include_patterns=false")

    assert response.status_code == 200
    assert response.json()["symbol"] == "RELIANCE"


def test_week52_overlay_blank_symbol_is_400(client):
    response = client.get(f"{ROUTER_PREFIX}/%20/week52")
    assert response.status_code == 400
