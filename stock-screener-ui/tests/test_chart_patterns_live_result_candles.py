"""Live-detection candle snapshots for batch and streamed result cards.

The live loop already has the detection frame in its ring store. These tests
prove that its bounded snapshot survives the real hit-save path and that both
results transports use it without an upstream fetch. Generic scans and legacy
live rows without a snapshot retain the original fetch/fail-soft behaviour.
"""
from __future__ import annotations

import json

import numpy as np
import pandas as pd
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

import api.chart_patterns as cp_api
import api_server_fastapi as srv
from chart_patterns import config, jobs, store
from chart_patterns.live import RingStore

pytestmark = pytest.mark.unit


@pytest.fixture(autouse=True)
def _clear_pattern_state(monkeypatch):
    # These fixtures intentionally use a fixed 2026-12-01 hit date; pin the
    # current-session sink gate to that day so the snapshot tests stay
    # date-independent as the wall clock advances.
    monkeypatch.setattr(srv, "_pattern_live_today_iso", lambda: "2026-12-01")
    srv._pattern_live_reset_sink_state()
    cp_api._clear_read_caches()
    cp_api._reset_results_enrich_timeouts()
    yield
    cp_api._clear_read_caches()
    cp_api._reset_results_enrich_timeouts()
    srv._pattern_live_reset_sink_state()


@pytest.fixture
def cp_client(test_db_engine):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    store.set_session_factory(factory)
    jobs.reset()
    app = FastAPI()
    app.include_router(cp_api.router)
    try:
        with TestClient(app) as client:
            yield client
    finally:
        jobs.reset()
        store.reset_session_factory()


def _make_df(n: int = 200, freq: str = "5min") -> pd.DataFrame:
    index = pd.date_range("2026-12-01 03:45", periods=n, freq=freq, tz="UTC")
    base = np.linspace(100.0, 130.0, n)
    return pd.DataFrame(
        {
            "open": base,
            "high": base + 1.0,
            "low": base - 1.0,
            "close": base,
            "volume": 1000.0,
        },
        index=index,
    )


def _hit(symbol: str, timeframe: str = "5m") -> dict:
    return {
        "symbol": symbol,
        "name": f"{symbol} Co",
        "timeframe": timeframe,
        "pattern_id": "falling_wedge",
        "pattern_name": "Falling Wedge",
        "family": "reversal",
        "direction": "bullish",
        "status": "confirmed",
        "quality": "strong",
        "confidence": 78.4,
        "start_date": "2026-11-26",
        "end_date": "2026-12-01",
        "start_price": 129.8,
        "end_price": 112.6,
        "breakout_level": 112.6,
        "target": 129.6,
        "stop": 102.5,
        "rr": 1.7,
        "bars_ago": 1,
        "volume_confirmed": True,
        "trendlines": [],
        "notes": "synthetic",
    }


def _save_job(job_id: str, universe: str, timeframe: str) -> None:
    store.save_job(
        {
            "job_id": job_id,
            "universe": universe,
            "timeframe": timeframe,
            "status": "completed",
            "total": 1,
            "done": 1,
        }
    )


def _parse_sse(body: str) -> list[tuple[str, dict]]:
    events = []
    for chunk in body.split("\n\n"):
        chunk = chunk.strip()
        if not chunk:
            continue
        name = None
        data = None
        for line in chunk.splitlines():
            if line.startswith("event:"):
                name = line.split(":", 1)[1].strip()
            elif line.startswith("data:"):
                data = line.split(":", 1)[1].strip()
        events.append((name, json.loads(data) if data else {}))
    return events


def test_saved_live_hit_results_and_stream_use_snapshot_without_fetch(
    cp_client, monkeypatch, tmp_path
):
    frame = _make_df(200)
    hit = _hit("ZYDUSLIFE")
    pristine = dict(hit)
    rings = RingStore()
    rings.seed("ZYDUSLIFE", "5m", frame)
    buffered = []
    sink = srv._pattern_live_make_hit_sink(buffered, frame_store=rings)

    sink([hit], "ZYDUSLIFE", "5m")

    assert hit == pristine, "snapshotting must not mutate the detector's hit"
    assert len(buffered) == 1
    snapshot = buffered[0]["live_candles"]
    assert len(snapshot) == config.CARD_MAX_BARS
    assert snapshot[-1]["c"] == pytest.approx(float(frame["close"].iloc[-1]))
    assert srv._pattern_live_save_hits_sync("5m", buffered, tmp_path) == 1

    # The store keeps the persisted payload name; result hydration consumes it.
    stored_dto, _, _ = store.query_results({"universe": "live", "timeframe": "5m"})
    assert stored_dto[0]["live_candles"] == snapshot
    assert "_live_candle_snapshot" not in stored_dto[0]
    assert "candles" not in stored_dto[0]

    def _no_fetch(*args, **kwargs):
        raise AssertionError("live snapshot must not require an upstream fetch")

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _no_fetch)
    batch = cp_client.get(
        "/api/chart-patterns/results",
        params={"universe": "live", "timeframe": "5m", "limit": 2},
    )
    assert batch.status_code == 200
    assert batch.json()["total"] == 1
    card = batch.json()["items"][0]
    assert len(card["candles"]) == config.CARD_MAX_BARS
    assert card["candles"] == snapshot
    assert card["last_close"] == pytest.approx(float(frame["close"].iloc[-1]))
    assert card["day_change_pct"] is not None
    assert card["close_bar_date"] is not None
    assert "_live_candle_snapshot" not in card
    assert "live_candles" not in card

    response = cp_client.get(
        "/api/chart-patterns/results/stream",
        params={"universe": "live", "timeframe": "5m", "limit": 2},
    )
    assert response.status_code == 200
    events = _parse_sse(response.text)
    assert events[0][0] == "meta"
    assert events[-1] == ("done", {})
    streamed = [data for name, data in events if name == "item"]
    assert len(streamed) == 1
    assert streamed[0] == card


def test_generic_fetch_and_legacy_live_fail_soft_are_unchanged(cp_client, monkeypatch):
    _save_job("cpj_generic_candles", "nifty50", "1D")
    store.save_hits("cpj_generic_candles", [_hit("AAA", "1D")])
    _save_job("cpj_live_20261224_5m", "live", "5m")
    store.save_hits("cpj_live_20261224_5m", [_hit("LEGACY", "5m")])
    calls = []
    frame = _make_df(80, freq="D")

    def _fetch(symbol, timeframe, **kwargs):
        calls.append((symbol, timeframe))
        return None if symbol == "LEGACY" else frame

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _fetch)

    generic = cp_client.get(
        "/api/chart-patterns/results",
        params={"universe": "nifty50", "timeframe": "1D"},
    )
    assert generic.status_code == 200
    generic_card = generic.json()["items"][0]
    assert generic_card["candles"]
    assert generic_card["last_close"] == pytest.approx(float(frame["close"].iloc[-1]))

    legacy = cp_client.get(
        "/api/chart-patterns/results",
        params={"universe": "live", "timeframe": "5m"},
    )
    assert legacy.status_code == 200
    legacy_card = legacy.json()["items"][0]
    assert legacy_card["candles"] == []
    assert legacy_card["last_close"] is None
    assert legacy_card["day_change_pct"] is None
    assert legacy_card["close_bar_date"] is None
    assert sorted(calls) == [("AAA", "1D"), ("LEGACY", "5m")]


def test_snapshot_lookback_clamp_and_malformed_snapshot_fallback(monkeypatch):
    frame = _make_df(200)
    series = cp_api._fast_candle_series(frame, config.CARD_MAX_BARS)
    item = dict(_hit("CLAMP"), live_candles=series)

    def _no_fetch(*args, **kwargs):
        raise AssertionError("valid snapshot should satisfy the card")

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _no_fetch)
    assert cp_api._hydrate_live_result_candles(
        item, "5m", 60, config.CARD_MAX_BARS
    )
    assert item["candles"] == series[-60:]
    assert "live_candles" not in item

    malformed = dict(_hit("BADSNAP"), live_candles=[{"t": "not-a-time"}])
    assert not cp_api._hydrate_live_result_candles(
        malformed, "5m", 60, config.CARD_MAX_BARS
    )
    assert "live_candles" not in malformed
    calls = []

    def _fetch(symbol, timeframe, **kwargs):
        calls.append((symbol, timeframe))
        return frame

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _fetch)
    fallback = cp_api._enrich_with_candles(
        [malformed], "5m", lookback_bars=60, for_cards=True
    )[0]
    assert calls == [("BADSNAP", "5m")]
    assert len(fallback["candles"]) == 60


def test_generic_enrichment_ignores_live_snapshot_fields(monkeypatch):
    snapshot = cp_api._fast_candle_series(_make_df(20), config.CARD_MAX_BARS)
    fetched = _make_df(80, freq="D")
    item = dict(_hit("GENERIC", "1D"), live_candles=snapshot)
    calls = []

    def _fetch(symbol, timeframe, **kwargs):
        calls.append((symbol, timeframe))
        return fetched

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _fetch)
    enriched = cp_api._enrich_with_candles(
        [item], "1D", lookback_bars=60, for_cards=True
    )[0]

    assert calls == [("GENERIC", "1D")]
    assert enriched["candles"] == cp_api._fast_candle_series(fetched.iloc[-60:], None)
    assert enriched["candles"] != snapshot


def test_live_sink_without_a_frame_keeps_the_legacy_hit():
    hit = _hit("NOFRAME")
    buffered = []
    sink = srv._pattern_live_make_hit_sink(buffered, frame_store=RingStore())

    sink([hit], "NOFRAME", "5m")

    assert buffered == [hit]
    assert "live_candles" not in buffered[0]


def test_provisional_hit_does_not_use_the_closed_ring_snapshot():
    hit = dict(_hit("FORMING"), provisional=True)
    rings = RingStore()
    rings.seed("FORMING", "5m", _make_df(200))
    buffered = []
    sink = srv._pattern_live_make_hit_sink(buffered, frame_store=rings)

    sink([hit], "FORMING", "5m")

    assert buffered == [hit]
    assert "live_candles" not in buffered[0]
