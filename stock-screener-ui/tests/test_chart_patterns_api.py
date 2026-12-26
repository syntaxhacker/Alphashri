"""API tests for /api/chart-patterns (in-memory DB, mocked V3 fetch)."""
import asyncio
import gzip
import json
import logging
import math
import pickle
import sys
import threading
import time as _time
from types import ModuleType, SimpleNamespace

import numpy as np
import pandas as pd
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker
from starlette.middleware.gzip import DEFAULT_EXCLUDED_CONTENT_TYPES, GZipMiddleware

import api.chart_patterns as cp_api
from api.auth import get_current_user
from api.chart_patterns import router
from chart_patterns import config, jobs, store
from db.database import get_db

pytestmark = pytest.mark.unit


class _FakeUser:
    id = 1
    email = "qa@test.com"


@pytest.fixture(autouse=True)
def _closed_market_by_default(monkeypatch):
    """Keep the live-tail branch off unless a test opts into an open market."""
    monkeypatch.setattr(cp_api, "_india_market_open", lambda *a, **k: False)


def _make_df(n: int = 80) -> pd.DataFrame:
    idx = pd.date_range("2026-01-01", periods=n, freq="D", tz="UTC")
    base = np.linspace(100.0, 130.0, n)
    return pd.DataFrame(
        {"open": base, "high": base + 1.0, "low": base - 1.0, "close": base, "volume": 1000.0},
        index=idx,
    )


def _hit(symbol: str, name: str = "Test Co") -> dict:
    return {
        "symbol": symbol,
        "name": name,
        "timeframe": "1D",
        "pattern_id": "falling_wedge",
        "pattern_name": "Falling Wedge",
        "family": "reversal",
        "direction": "bullish",
        "status": "confirmed",
        "quality": "strong",
        "confidence": 78.4,
        "start_date": "2026-04-26",
        "end_date": "2026-09-26",
        "start_price": 129.8,
        "end_price": 112.6,
        "breakout_level": 112.6,
        "target": 129.6,
        "stop": 102.5,
        "rr": 1.7,
        "bars_ago": 1,
        "volume_confirmed": True,
        "trendlines": [[{"t": "2026-04-26", "price": 129.8}, {"t": "2026-09-26", "price": 112.6}]],
        "notes": "synthetic",
    }


_INTRADAY_IDS = {"1m", "3m", "5m", "10m", "15m", "30m", "1h", "2h", "3h", "4h"}


def _assert_chart_extras(body, *, session="Asia/Kolkata"):
    """Every chart branch carries aligned, finite extras (or null/[] if empty)."""
    assert "indicators" in body and "sr_zones" in body
    candles = body.get("candles") or []
    indicators = body["indicators"]
    if not candles:
        assert indicators is None
        assert body["sr_zones"] == []
        return indicators
    assert isinstance(indicators, dict)
    assert indicators["aligned"] == "candles"
    assert indicators["timeframe"] == body["timeframe"]
    assert indicators["session"] == session
    assert indicators["partial_last"] == bool(candles[-1].get("is_partial"))
    ids = [series["id"] for series in indicators["series"]]
    for required in ("sma20", "sma50", "sma200", "bbUpper", "bbMiddle", "bbLower"):
        assert required in ids
    assert ("vwap" in ids) is (body["timeframe"] in _INTRADAY_IDS)
    times = {candle["t"] for candle in candles}
    for series in indicators["series"]:
        assert len(series["values"]) == len(candles)
        assert all(
            value is None or math.isfinite(value) for value in series["values"]
        )
    for cross in indicators["crosses"]:
        assert cross["kind"] in {"golden", "death"}
        assert cross["t"] in times
    assert len(body["sr_zones"]) <= 4
    last_date = str(candles[-1]["t"])[:10]
    for zone in body["sr_zones"]:
        assert zone["kind"] in {"support", "resistance", "sr"}
        assert zone["top"] >= zone["bottom"]
        assert zone["touches"] >= 2
        assert zone["start_date"] <= zone["end_date"] <= last_date
        assert all(math.isfinite(zone[key]) for key in ("top", "bottom", "score"))
    return indicators


@pytest.fixture
def cp_client(test_db_engine, tmp_path, monkeypatch):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    store.set_session_factory(factory)
    jobs.reset()

    # Hermetic disk cache: a warm per-user candle cache would otherwise serve
    # the stale-first path and never call a mocked fetch. Pin every test to its
    # own tmp cache dir (tests that need a specific dir override this later).
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)

    # Hermetic caches: the candles layer keeps a process-global negative
    # cache (90s TTL) for empty fetches — a real fetch earlier in the run
    # would otherwise short-circuit even monkeypatched inner fetches.
    clear_empty = getattr(cp_api.candles, "clear_empty_cache", None)
    if callable(clear_empty):
        clear_empty()
    # The /results enrichment timeout cooldown is process-global too (30s
    # TTL): when an earlier test's real fetch blew the batch budget, later
    # tests would skip even an instant mocked fetch and serve frame-less
    # items (close_bar_date None). Tests must never inherit that mark.
    with cp_api._results_enrich_timeout_lock:
        cp_api._results_enrich_timeout_until.clear()
    cp_api._clear_chart_caches()

    app = FastAPI()
    app.include_router(router)

    def override_get_db():
        session = factory()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_current_user] = lambda: _FakeUser()

    try:
        cp_api._clear_read_caches()
        cp_api._detect_in_flight.reset()
        with TestClient(app) as client:
            yield client
    finally:
        cp_api._detect_in_flight.reset()
        cp_api._clear_read_caches()
        if callable(clear_empty):
            clear_empty()
        cp_api._clear_chart_caches()
        app.dependency_overrides.clear()
        jobs.reset()
        store.reset_session_factory()


def test_timeframes_endpoint(cp_client):
    resp = cp_client.get("/api/chart-patterns/timeframes")
    assert resp.status_code == 200
    data = resp.json()
    ids = [t["id"] for t in data["timeframes"]]
    assert "1D" in ids and "15m" in ids
    assert len(ids) == 11
    assert "3m" not in ids and "2h" not in ids


def test_universes_endpoint(cp_client):
    resp = cp_client.get("/api/chart-patterns/universes")
    assert resp.status_code == 200
    data = resp.json()
    assert data["default"] == "nifty50"
    assert isinstance(data["universes"], list) and data["universes"]
    assert all({"id", "label", "count"} <= set(u) for u in data["universes"])


def test_patterns_endpoint(cp_client):
    resp = cp_client.get("/api/chart-patterns/patterns")
    assert resp.status_code == 200
    data = resp.json()
    families = {f["id"] for f in data["families"]}
    assert {"reversal", "continuation", "curve_cup"} <= families
    patterns = {p["pattern_id"]: p for p in data["patterns"]}
    assert len(patterns) == 49
    assert patterns["symmetric_triangle"]["family"] == "continuation"
    assert patterns["hammer"]["family"] == "candlestick"
    assert patterns["gartley"]["family"] == "harmonic"
    assert patterns["falling_wedge"]["family"] == "reversal"
    assert patterns["falling_wedge"]["direction"] == "bullish"
    assert patterns["consolidation"]["family"] == "continuation"
    assert patterns["consolidation"]["direction"] == "neutral"
    assert patterns["w_pattern"]["name"] == "W Pattern"
    assert patterns["w_pattern"]["family"] == "reversal"
    assert patterns["w_pattern"]["direction"] == "bullish"
    assert "double bottom" in patterns["w_pattern"]["description"].lower()
    assert "neckline breakout" in patterns["w_pattern"]["description"].lower()
    assert patterns["inverse_w"]["name"] == "Inverse W"
    assert patterns["inverse_w"]["family"] == "reversal"
    assert patterns["inverse_w"]["direction"] == "bearish"
    assert "double top" in patterns["inverse_w"]["description"].lower()
    assert "neckline breakdown" in patterns["inverse_w"]["description"].lower()
    ids = [p["pattern_id"] for p in data["patterns"]]
    double_bottom_idx = ids.index("double_bottom")
    assert ids[double_bottom_idx + 1:double_bottom_idx + 3] == ["w_pattern", "inverse_w"]


def test_scan_endpoint_enqueues(cp_client, monkeypatch):
    def fake_submit(universe, timeframe, requested_by=None, params=None):
        return {
            "job_id": "cpj_testsubmit", "universe": universe, "timeframe": timeframe,
            "status": "queued", "queue_position": 0,
        }

    monkeypatch.setattr(cp_api.jobs, "submit", fake_submit)
    resp = cp_client.post(
        "/api/chart-patterns/scan",
        json={"universe": "nifty500", "timeframe": "1D"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["job_id"] == "cpj_testsubmit"
    assert body["status"] == "queued"
    assert "queue_size" in body


def test_scan_endpoint_submits_off_the_event_loop(cp_client, monkeypatch):
    """submit does SQLite/Redis/SSE work; it must never run on the loop."""
    seen = {}

    def fake_submit(*args, **kwargs):
        try:
            asyncio.get_running_loop()
            seen["on_loop"] = True
        except RuntimeError:
            seen["on_loop"] = False
        return {"job_id": "cpj_offloop", "status": "queued", "queue_position": 0}

    monkeypatch.setattr(cp_api.jobs, "submit", fake_submit)
    resp = cp_client.post(
        "/api/chart-patterns/scan",
        json={"universe": "nifty500", "timeframe": "1D"},
    )
    assert resp.status_code == 200
    assert seen["on_loop"] is False


def test_scan_endpoint_queue_full_429(cp_client, monkeypatch):
    def fake_submit(*args, **kwargs):
        raise jobs.QueueFullError("full")

    monkeypatch.setattr(cp_api.jobs, "submit", fake_submit)
    monkeypatch.setattr(cp_api.jobs, "PATTERN_SCAN_MAX_QUEUE", 1)
    resp = cp_client.post(
        "/api/chart-patterns/scan",
        json={"universe": "nifty500", "timeframe": "1D"},
    )
    assert resp.status_code == 429
    body = resp.json()
    assert body["detail"]
    assert body["max_queue"] == 1
    assert "queue_size" in body


def test_scan_endpoint_user_limit_429(cp_client, monkeypatch):
    def fake_submit(*args, **kwargs):
        raise jobs.UserQueueLimitError(in_flight=3, limit=3)

    monkeypatch.setattr(cp_api.jobs, "submit", fake_submit)
    resp = cp_client.post(
        "/api/chart-patterns/scan",
        json={"universe": "nifty500", "timeframe": "1D"},
    )
    assert resp.status_code == 429
    assert resp.headers.get("Retry-After")
    body = resp.json()
    assert body["code"] == "user_scan_limit"
    assert body["in_flight"] == 3
    assert body["max_in_flight"] == 3
    assert "detail" in body


def test_jobs_endpoints(cp_client):
    store.save_job({
        "job_id": "cpj_api1", "universe": "nifty500", "timeframe": "1D",
        "status": "queued", "total": 10,
    })
    active = cp_client.get("/api/chart-patterns/jobs", params={"active": 1})
    assert active.status_code == 200
    ids = [j["job_id"] for j in active.json()["jobs"]]
    assert "cpj_api1" in ids

    single = cp_client.get("/api/chart-patterns/jobs/cpj_api1")
    assert single.status_code == 200
    assert single.json()["universe"] == "nifty500"

    missing = cp_client.get("/api/chart-patterns/jobs/cpj_missing")
    assert missing.status_code == 404


def test_results_and_summary(cp_client):
    store.save_job({
        "job_id": "cpj_res", "universe": "nifty500", "timeframe": "1D",
        "status": "completed", "total": 500, "done": 500,
    })
    store.save_hits("cpj_res", [_hit("IRCON"), _hit("TCS", name="Tata Consultancy")])

    resp = cp_client.get("/api/chart-patterns/results", params={"job_id": "cpj_res"})
    assert resp.status_code == 200
    data = resp.json()
    assert data["total"] == 2
    assert data["data_through"] == "2026-09-26"
    assert all(item["symbol"] in ("IRCON", "TCS") for item in data["items"])
    # breakout_score is a ranking signal the list BO column / Breakout≥ filter
    # consume; only the price-level risk fields stay stripped.
    for item in data["items"]:
        assert item["breakout_score"] == pytest.approx(49.6)
        for key in ("breakout_level", "target", "stop", "rr"):
            assert key not in item
    assert data["summary"]["confirmed"] == 2

    summary = cp_client.get("/api/chart-patterns/summary", params={"job_id": "cpj_res"})
    assert summary.status_code == 200
    s = summary.json()
    assert s["scanned"] == 500
    assert s["patterns"] == 2
    assert s["confirmed"] == 2
    assert s["bullish"] == 2


def test_summary_includes_forming_count(cp_client):
    """/summary must expose the forming counter the store already computes."""
    store.save_job({
        "job_id": "cpj_sum_forming", "universe": "nifty500", "timeframe": "1D",
        "status": "completed",
    })
    store.save_hits("cpj_sum_forming", [
        _hit("CONF"),
        dict(_hit("FORM"), status="forming"),
    ])

    summary = cp_client.get(
        "/api/chart-patterns/summary", params={"job_id": "cpj_sum_forming"},
    )
    assert summary.status_code == 200
    body = summary.json()
    assert body["forming"] == 1
    assert body["confirmed"] == 1


def test_min_breakout_score_filters_results_and_summary(cp_client, monkeypatch):
    """Server-side Breakout ≥ floor applies before paging and to the summary."""
    store.save_job({
        "job_id": "cpj_mb_api", "universe": "nifty500", "timeframe": "1D",
        "status": "completed",
    })
    store.save_hits("cpj_mb_api", [
        dict(
            _hit("STRONG"), range_pos=90.0, confidence=80.0,
            status="confirmed", direction="bullish",
        ),
        dict(
            _hit("WEAK"), range_pos=10.0, confidence=20.0,
            status="forming", direction="bearish",
        ),
    ])
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: _make_df(80))

    results = cp_client.get(
        "/api/chart-patterns/results",
        params={"job_id": "cpj_mb_api", "min_breakout_score": 60},
    )
    assert results.status_code == 200
    body = results.json()
    assert body["total"] == 1
    assert [item["symbol"] for item in body["items"]] == ["STRONG"]
    assert body["summary"]["patterns"] == 1

    summary = cp_client.get(
        "/api/chart-patterns/summary",
        params={"job_id": "cpj_mb_api", "min_breakout_score": 60},
    )
    assert summary.status_code == 200
    assert summary.json()["patterns"] == body["total"]


def test_summary_last_scan_at(cp_client):
    """`last_scan_at` reflects the latest *completed* job for the combo."""
    store.save_job({
        "job_id": "cpj_old", "universe": "nifty500", "timeframe": "1D",
        "status": "completed", "total": 10, "finished_at": "2026-09-20T10:00:00",
    })
    store.save_hits("cpj_old", [_hit("AAA")])
    store.save_job({
        "job_id": "cpj_new", "universe": "nifty500", "timeframe": "1D",
        "status": "completed", "total": 12, "finished_at": "2026-09-30T15:30:00",
    })
    store.save_hits("cpj_new", [_hit("BBB", name="B Co")])

    resp = cp_client.get(
        "/api/chart-patterns/summary",
        params={"universe": "nifty500", "timeframe": "1D"},
    )
    assert resp.status_code == 200
    assert resp.json()["last_scan_at"].startswith("2026-09-30T15:30:00")

    # A newer queued/running job must not count (no usable result set yet).
    store.save_job({
        "job_id": "cpj_running", "universe": "nifty500", "timeframe": "1D",
        "status": "running", "finished_at": "2026-10-01T09:15:00",
    })
    again = cp_client.get(
        "/api/chart-patterns/summary",
        params={"universe": "nifty500", "timeframe": "1D"},
    )
    assert again.json()["last_scan_at"].startswith("2026-09-30T15:30:00")

    # A different timeframe has no completed scan.
    other = cp_client.get(
        "/api/chart-patterns/summary",
        params={"universe": "nifty500", "timeframe": "15m"},
    )
    assert other.json()["last_scan_at"] is None

    # No universe/timeframe in the query → null.
    unscoped = cp_client.get("/api/chart-patterns/summary")
    assert unscoped.json()["last_scan_at"] is None


def test_summary_scanned_uses_latest_completed_job(cp_client):
    """`scanned` is the latest scan's symbol count, not the sum of all jobs."""
    store.save_job({
        "job_id": "cpj_s1", "universe": "nifty500", "timeframe": "1D",
        "status": "completed", "total": 50, "finished_at": "2026-09-20T10:00:00",
    })
    store.save_hits("cpj_s1", [_hit("AAA")])
    store.save_job({
        "job_id": "cpj_s2", "universe": "nifty500", "timeframe": "1D",
        "status": "completed", "total": 50, "finished_at": "2026-09-30T10:00:00",
    })
    store.save_hits("cpj_s2", [_hit("BBB")])

    resp = cp_client.get(
        "/api/chart-patterns/summary",
        params={"universe": "nifty500", "timeframe": "1D"},
    )
    assert resp.status_code == 200
    # Two 50-symbol scans → 50, not 100.
    assert resp.json()["scanned"] == 50

    # A newer running job must not change the reported count.
    store.save_job({
        "job_id": "cpj_s3", "universe": "nifty500", "timeframe": "1D",
        "status": "running", "total": 50, "finished_at": "2026-10-02T10:00:00",
    })
    again = cp_client.get(
        "/api/chart-patterns/summary",
        params={"universe": "nifty500", "timeframe": "1D"},
    )
    assert again.json()["scanned"] == 50


def test_results_filters(cp_client):
    store.save_job({
        "job_id": "cpj_flt", "universe": "nifty500", "timeframe": "1D", "status": "completed",
    })
    bullish = _hit("AAA")
    bearish = dict(_hit("BBB"), direction="bearish", status="forming", bars_ago=50, rr=0.4)
    store.save_hits("cpj_flt", [bullish, bearish])

    resp = cp_client.get(
        "/api/chart-patterns/results",
        params={"job_id": "cpj_flt", "direction": "bearish", "formed_within_bars": 60, "min_rr": 0.0},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] == 1
    assert body["items"][0]["symbol"] == "BBB"


def test_results_sort_newest_and_default(cp_client):
    """`sort=newest` orders by freshness (bars_ago asc); default stays confidence."""
    store.save_job({
        "job_id": "cpj_sort", "universe": "nifty500", "timeframe": "1D", "status": "completed",
    })
    fresh_low = dict(_hit("FRESH"), bars_ago=1, confidence=10.0)
    old_high = dict(_hit("OLD"), bars_ago=50, confidence=99.0)
    mid = dict(_hit("MID"), bars_ago=5, confidence=50.0)
    store.save_hits("cpj_sort", [old_high, fresh_low, mid])

    # Default ordering is confidence desc.
    default = cp_client.get("/api/chart-patterns/results", params={"job_id": "cpj_sort"})
    assert default.status_code == 200
    assert [item["symbol"] for item in default.json()["items"]] == ["OLD", "MID", "FRESH"]

    # `sort=newest` surfaces the freshest formations first.
    newest = cp_client.get(
        "/api/chart-patterns/results",
        params={"job_id": "cpj_sort", "sort": "newest"},
    )
    assert newest.status_code == 200
    bars_ago = [item["bars_ago"] for item in newest.json()["items"]]
    assert bars_ago == sorted(bars_ago)
    assert [item["symbol"] for item in newest.json()["items"]] == ["FRESH", "MID", "OLD"]

    # `formed_within_bars` still filters regardless of sort.
    within = cp_client.get(
        "/api/chart-patterns/results",
        params={"job_id": "cpj_sort", "formed_within_bars": 1},
    )
    assert within.status_code == 200
    within_body = within.json()
    assert within_body["total"] == 1
    assert within_body["items"][0]["symbol"] == "FRESH"

    # /summary accepts (and ignores) the sort param.
    summary = cp_client.get(
        "/api/chart-patterns/summary",
        params={"job_id": "cpj_sort", "sort": "newest"},
    )
    assert summary.status_code == 200
    assert summary.json()["patterns"] == 3


def test_results_filter_single_pattern_id(cp_client):
    store.save_job({
        "job_id": "cpj_pat", "universe": "nifty500", "timeframe": "1D", "status": "completed",
    })
    channel = dict(_hit("AAA"), pattern_id="ascending_channel", pattern_name="Ascending Channel")
    consolidation = dict(_hit("BBB"), pattern_id="consolidation", pattern_name="Consolidation")
    store.save_hits("cpj_pat", [channel, consolidation])

    resp = cp_client.get(
        "/api/chart-patterns/results",
        params={"job_id": "cpj_pat", "pattern_id": "ascending_channel"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] == 1
    assert body["items"][0]["pattern_id"] == "ascending_channel"
    assert body["items"][0]["symbol"] == "AAA"


def test_results_filter_multiple_pattern_ids(cp_client):
    store.save_job({
        "job_id": "cpj_pat2", "universe": "nifty500", "timeframe": "1D", "status": "completed",
    })
    channel = dict(_hit("AAA"), pattern_id="ascending_channel", pattern_name="Ascending Channel")
    consolidation = dict(_hit("BBB"), pattern_id="consolidation", pattern_name="Consolidation")
    wedge = dict(_hit("CCC"), pattern_id="falling_wedge", pattern_name="Falling Wedge")
    store.save_hits("cpj_pat2", [channel, consolidation, wedge])

    resp = cp_client.get(
        "/api/chart-patterns/results",
        params=[
            ("job_id", "cpj_pat2"),
            ("pattern_id", "ascending_channel"),
            ("pattern_id", "consolidation"),
        ],
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] == 2
    ids = {item["pattern_id"] for item in body["items"]}
    assert ids == {"ascending_channel", "consolidation"}

    summary = cp_client.get(
        "/api/chart-patterns/summary",
        params=[("job_id", "cpj_pat2"), ("pattern_id", "ascending_channel"), ("pattern_id", "consolidation")],
    )
    assert summary.status_code == 200
    assert summary.json()["patterns"] == 2


def test_summary_pattern_and_family_counts(cp_client):
    """Counts must cover the whole filtered set, not just one capped page."""
    store.save_job({
        "job_id": "cpj_counts", "universe": "nifty500", "timeframe": "1D", "status": "completed",
    })
    wedges = [dict(_hit(f"W{i:03d}"), pattern_id="falling_wedge", pattern_name="Falling Wedge")
              for i in range(250)]
    channels = [dict(_hit(f"C{i:03d}"), pattern_id="ascending_channel",
                     pattern_name="Ascending Channel", family="continuation")
                for i in range(40)]
    store.save_hits("cpj_counts", wedges + channels)

    # A single /results page is capped well below the total.
    page = cp_client.get(
        "/api/chart-patterns/results",
        params={"job_id": "cpj_counts", "limit": 200},
    )
    assert page.status_code == 200
    assert page.json()["total"] == 290
    assert len(page.json()["items"]) == 200

    summary = cp_client.get("/api/chart-patterns/summary", params={"job_id": "cpj_counts"})
    assert summary.status_code == 200
    s = summary.json()
    assert s["patterns"] == 290
    assert s["pattern_counts"] == {"falling_wedge": 250, "ascending_channel": 40}
    assert s["family_counts"] == {"reversal": 250, "continuation": 40}


def test_summary_counts_respect_filters(cp_client):
    """pattern_counts/family_counts use the same filters as the results query."""
    store.save_job({
        "job_id": "cpj_counts_f", "universe": "nifty500", "timeframe": "1D", "status": "completed",
    })
    store.save_hits("cpj_counts_f", [
        _hit("AAA"),
        _hit("BBB", name="B Co"),
        dict(_hit("CCC"), direction="bearish", status="forming", family="continuation"),
    ])

    bullish = cp_client.get(
        "/api/chart-patterns/summary",
        params={"job_id": "cpj_counts_f", "direction": "bullish"},
    )
    assert bullish.status_code == 200
    s = bullish.json()
    assert s["patterns"] == 2
    assert s["pattern_counts"] == {"falling_wedge": 2}
    assert s["family_counts"] == {"reversal": 2}


def test_results_filter_unknown_pattern_id(cp_client):
    store.save_job({
        "job_id": "cpj_pat3", "universe": "nifty500", "timeframe": "1D", "status": "completed",
    })
    store.save_hits("cpj_pat3", [_hit("AAA"), _hit("BBB", name="B Co")])

    resp = cp_client.get(
        "/api/chart-patterns/results",
        params={"job_id": "cpj_pat3", "pattern_id": "does_not_exist"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] == 0
    assert body["items"] == []


def test_symbol_detail_and_chart(cp_client, monkeypatch):
    store.save_job({
        "job_id": "cpj_sym", "universe": "nifty500", "timeframe": "1D",
        "status": "completed",
    })
    store.save_hits("cpj_sym", [_hit("IRCON")])
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: _make_df(80))

    detail = cp_client.get("/api/chart-patterns/symbol/IRCON", params={"timeframe": "1D"})
    assert detail.status_code == 200
    d = detail.json()
    assert d["symbol"] == "IRCON"
    assert d["history_bars"] == 80
    assert d["last_close"] is not None
    assert d["counts"]["confirmed"] == 1
    assert len(d["patterns"]) == 1

    chart = cp_client.get("/api/chart-patterns/symbol/IRCON/chart", params={"timeframe": "1D", "limit": 50})
    assert chart.status_code == 200
    c = chart.json()
    assert c["symbol"] == "IRCON"
    assert len(c["candles"]) == 50
    assert c["candles"][0]["t"] and "o" in c["candles"][0]
    assert c["overlays"] and c["overlays"][0]["pattern_id"] == "falling_wedge"


@pytest.mark.parametrize(
    ("requested", "resolved"),
    [
        ("BSE:SENSEX", "SENSEX"),
        ("SENSEX.BO", "SENSEX"),
        ("NSE:IRCON", "IRCON"),
        ("IRCON.NS", "IRCON"),
        ("IRCON", "IRCON"),
        # A genuine dotted ticker is not exchange decoration.
        ("BRK.B", "BRK.B"),
    ],
)
def test_symbol_chart_resolves_india_exchange_decoration(
    cp_client, monkeypatch, requested, resolved
):
    """NSE/BSE tags name the same instrument: the feed gets the bare symbol.

    The BSE index is the one BSE instrument this deployment can actually
    serve (its key is static in chart_patterns.indices); a BSE equity still
    resolves to no instrument and answers no_data, which this test does not
    pretend otherwise.
    """
    from urllib.parse import quote

    seen: list = []

    def _fetch(*args, **kwargs):
        seen.append(args[:2])
        return _make_df(80)

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _fetch)
    resp = cp_client.get(
        f"/api/chart-patterns/symbol/{quote(requested, safe='')}/chart",
        params={"timeframe": "1D", "limit": 50},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["symbol"] == resolved
    assert len(body["candles"]) == 50
    assert seen and seen[0] == (resolved, "1D")
    assert {symbol for symbol, _tf in seen} == {resolved}


def test_symbol_detail_fetches_candles_once(cp_client, monkeypatch):
    """Summary fields and pattern enrichment share one candle fetch."""
    store.save_job({
        "job_id": "cpj_sym_once", "universe": "nifty500", "timeframe": "1D",
        "status": "completed",
    })
    store.save_hits("cpj_sym_once", [_hit("IRCON")])
    calls: list = []

    def _fetch(*a, **k):
        calls.append(a[:2])
        return _make_df(80)

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _fetch)

    detail = cp_client.get("/api/chart-patterns/symbol/IRCON", params={"timeframe": "1D"})
    assert detail.status_code == 200
    d = detail.json()
    assert calls == [("IRCON", "1D")]
    assert d["history_bars"] == 80
    assert d["patterns"] and d["patterns"][0]["candles"]
    assert d["patterns"][0]["last_close"] is not None


def _make_daily_frame(last_ts: str) -> pd.DataFrame:
    """Daily frame whose last bar is stamped ``last_ts`` (18:30Z = next IST session)."""
    idx = pd.DatetimeIndex([
        pd.Timestamp("2026-11-11T18:30:00+00:00"),
        pd.Timestamp("2026-11-12T18:30:00+00:00"),
        pd.Timestamp("2026-11-13T18:30:00+00:00"),
        pd.Timestamp(last_ts),
    ])
    close = np.linspace(100.0, 104.0, len(idx))
    return pd.DataFrame(
        {"open": close, "high": close + 1.0, "low": close - 1.0,
         "close": close, "volume": 1000.0},
        index=idx,
    )


def test_close_bar_date_of_1830_utc_daily_bar_is_next_ist_day():
    # 18:30 UTC of 16 Nov is 00:00 IST on 17 Nov — the 17 Nov session.
    assert cp_api._close_bar_date(
        _make_daily_frame("2026-11-16T18:30:00+00:00")
    ) == "2026-11-17"


def test_close_bar_date_accepts_parseable_timestamp_index():
    # A copied/merged frame can carry a string timestamp index; its last bar is
    # still usable, so date derivation must not silently give up on it.
    df = _make_daily_frame("2026-11-16T18:30:00+00:00")
    df.index = pd.Index([t.isoformat() for t in df.index])
    assert cp_api._close_bar_date(df) == "2026-11-17"


def test_close_bar_date_from_results_enrichment_path(cp_client, monkeypatch):
    """The exact frame shape the enrichment tuple receives carries the IST date."""
    store.save_job({
        "job_id": "cpj_bardate", "universe": "nifty500", "timeframe": "1D",
        "status": "completed", "total": 1, "done": 1,
    })
    store.save_hits("cpj_bardate", [_hit("IRCON")])
    monkeypatch.setattr(
        cp_api.candles, "fetch_for_timeframe",
        lambda *a, **k: _make_daily_frame("2026-11-16T18:30:00+00:00"),
    )
    resp = cp_client.get("/api/chart-patterns/results", params={"job_id": "cpj_bardate"})
    assert resp.status_code == 200
    assert resp.json()["items"][0]["close_bar_date"] == "2026-11-17"


def test_symbol_chart_reports_ist_close_bar_date(cp_client, monkeypatch, tmp_path):
    """The chart payload must carry an IST bar date, not a raw UTC one."""
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(
        cp_api.candles, "fetch_for_timeframe",
        lambda *a, **k: _make_daily_frame("2026-11-16T18:30:00+00:00"),
    )
    monkeypatch.setattr(cp_api.candles, "missing_today_bar", lambda *a, **k: False)
    chart = cp_client.get("/api/chart-patterns/symbol/IRCON/chart", params={"timeframe": "1D"})
    assert chart.status_code == 200
    assert chart.json()["close_bar_date"] == "2026-11-17"


def test_symbol_chart_daily_fetch_has_zero_session_lag_tolerance(
    cp_client, monkeypatch, no_stale_first,
):
    """The live chart must not accept a cache one completed session behind.

    The read side defaults to tolerating one lagged session for analytical
    readers; after the close that drew the previous session's bar as current
    (a Monday chart showing Friday until an explicit refresh).
    """
    seen: dict = {}

    def fake_fetch(symbol, timeframe, **kwargs):
        seen.update(kwargs)
        return _make_daily_frame("2026-11-16T18:30:00+00:00")

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", fake_fetch)
    chart = cp_client.get(
        "/api/chart-patterns/symbol/IRCON/chart", params={"timeframe": "1D"},
    )
    assert chart.status_code == 200
    assert seen.get("max_lag_sessions") == 0


def test_symbol_chart_vwap_uses_pre_window_session_bars(
    cp_client, monkeypatch, no_stale_first,
):
    """A tail-clamped 5m chart still anchors VWAP at 09:15 from warm-up bars."""
    idx = pd.date_range(
        "2026-01-05 09:15", periods=24, freq="5min", tz="Asia/Kolkata"
    ).tz_convert("UTC")
    base = np.arange(24, dtype=float) + 100.0
    frame = pd.DataFrame(
        {
            "open": base,
            "high": base + 0.5,
            "low": base - 0.5,
            "close": base,
            "volume": np.full(24, 1000.0),
        },
        index=idx,
    )
    monkeypatch.setattr(
        cp_api.candles, "fetch_for_timeframe", lambda *a, **k: frame
    )

    chart = cp_client.get(
        "/api/chart-patterns/symbol/IRCON/chart",
        params={"timeframe": "5m", "limit": 12},
    )
    assert chart.status_code == 200
    body = chart.json()
    assert len(body["candles"]) == 12
    vwap = next(s for s in body["indicators"]["series"] if s["id"] == "vwap")
    expected = cp_api.indicators_mod.compute_vwap(
        cp_api._fast_candle_series(frame, None), "Asia/Kolkata", "5m"
    )
    assert vwap["values"][0] is not None
    assert vwap["values"][0] == pytest.approx(float(expected[12]))
    for i, value in enumerate(vwap["values"]):
        assert value == pytest.approx(float(expected[12 + i]))


def test_symbol_chart_asof_vwap_uses_pre_window_session_bars(
    cp_client, monkeypatch,
):
    """An as-of replay whose displayed tail starts mid-session still anchors
    VWAP at 09:15 using the full fetched frame's earlier bars."""
    idx = pd.date_range(
        "2026-01-05 09:15", periods=24, freq="15min", tz="Asia/Kolkata"
    ).tz_convert("UTC")
    base = np.arange(24, dtype=float) + 100.0
    frame = pd.DataFrame(
        {
            "open": base,
            "high": base + 0.5,
            "low": base - 0.5,
            "close": base,
            "volume": np.full(24, 1000.0),
        },
        index=idx,
    )
    monkeypatch.setattr(
        cp_api.candles, "fetch_for_timeframe", lambda *a, **k: frame
    )

    chart = cp_client.get(
        "/api/chart-patterns/symbol/IRCON/chart",
        params={
            "timeframe": "15m",
            "limit": 4,
            "as_of_date": "2026-01-05T13:00",
        },
    )
    assert chart.status_code == 200
    body = chart.json()
    assert len(body["candles"]) == 4
    vwap = next(s for s in body["indicators"]["series"] if s["id"] == "vwap")
    full = cp_api._fast_candle_series(frame, None)
    expected = cp_api.indicators_mod.compute_vwap(
        full[:16], "Asia/Kolkata", "15m"
    )
    # Bars 12..15 are 12:15–13:00; the first displayed VWAP must carry the
    # 09:15-anchored session cumulative, not restart at 12:15.
    for offset, value in enumerate(vwap["values"]):
        assert value == pytest.approx(float(expected[12 + offset]))


def test_symbol_chart_asof_vwap_without_warmup_stays_null(
    cp_client, monkeypatch,
):
    """The old no-warm-up path is unchanged: a mid-session first bar cannot
    prove an open-anchored VWAP, so it stays null."""
    idx = pd.date_range(
        "2026-01-05 09:15", periods=24, freq="15min", tz="Asia/Kolkata"
    ).tz_convert("UTC")
    base = np.arange(24, dtype=float) + 100.0
    frame = pd.DataFrame(
        {
            "open": base,
            "high": base + 0.5,
            "low": base - 0.5,
            "close": base,
            "volume": np.full(24, 1000.0),
        },
        index=idx,
    )
    monkeypatch.setattr(
        cp_api.candles, "fetch_for_timeframe", lambda *a, **k: frame
    )
    monkeypatch.setattr(cp_api, "_warmup_candles", lambda *a, **k: [])

    chart = cp_client.get(
        "/api/chart-patterns/symbol/IRCON/chart",
        params={
            "timeframe": "15m",
            "limit": 4,
            "as_of_date": "2026-01-05T13:00",
        },
    )
    assert chart.status_code == 200
    vwap = next(
        s for s in chart.json()["indicators"]["series"] if s["id"] == "vwap"
    )
    assert all(value is None for value in vwap["values"])


def test_symbol_chart_carries_aligned_indicators_and_zones(cp_client, monkeypatch):
    """Live branch: every value is candle-aligned, daily omits VWAP, no NaN."""
    closes = np.array([110, 110, 100, 105, 120, 110] * 40, dtype=float)
    idx = pd.date_range("2026-01-01", periods=len(closes), freq="D")
    frame = pd.DataFrame(
        {
            "open": closes,
            "high": closes + 0.5,
            "low": closes - 0.5,
            "close": closes,
            "volume": 1000.0,
        },
        index=idx,
    )
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: frame)

    chart = cp_client.get(
        "/api/chart-patterns/symbol/IRCON/chart",
        params={"timeframe": "1D", "limit": 120},
    )
    assert chart.status_code == 200
    body = chart.json()
    indicators = _assert_chart_extras(body)
    assert len(body["candles"]) == 120
    assert body["sr_zones"], "repeated pivots must surface zones on the API"
    sma20 = next(s for s in indicators["series"] if s["id"] == "sma20")
    # 120 bars is enough to warm up SMA20 but not SMA200.
    assert sma20["values"][19] is not None
    sma200 = next(s for s in indicators["series"] if s["id"] == "sma200")
    assert all(value is None for value in sma200["values"])
    # Deterministic: a second identical request returns identical extras.
    again = cp_client.get(
        "/api/chart-patterns/symbol/IRCON/chart",
        params={"timeframe": "1D", "limit": 120},
    )
    assert again.json()["indicators"] == indicators
    assert again.json()["sr_zones"] == body["sr_zones"]


def test_chart_extras_are_recomputed_after_cache_retrieval(cp_client, monkeypatch, tmp_path):
    """A cached payload without extras still gets fresh, aligned extras."""
    df = _make_df(30)
    cached = {
        "symbol": "CACHEX",
        "timeframe": "1D",
        "candles": cp_api._fast_candle_series(df, 30),
        "overlays": [],
        "error": "no_data",
        "note": "cached answer",
    }
    assert "indicators" not in cached
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(cp_api, "_ist_session_date", lambda: "2026-01-15")
    cp_api._chart_neg_cache_put("CACHEX", "1D", "2026-01-15", cached)

    chart = cp_client.get("/api/chart-patterns/symbol/CACHEX/chart", params={"timeframe": "1D"})
    assert chart.status_code == 200
    body = chart.json()
    indicators = _assert_chart_extras(body)
    assert indicators is not None
    assert len(body["candles"]) == 30


def test_chart_extras_usa_session_and_intraday_vwap():
    """US charts use the New York session and keep the intraday VWAP series."""
    candles = cp_api._fast_candle_series(_make_df(25), 25)
    payload = cp_api._with_chart_extras(
        {"symbol": "AAPL", "timeframe": "1m", "candles": candles}, "usa", "1m"
    )
    indicators = _assert_chart_extras(payload, session="America/New_York")
    assert "vwap" in {series["id"] for series in indicators["series"]}


_GLOBAL_INDEX_MAP = {"DJI": "NSE_INDEX|Dow Jones", "SPX": "NSE_INDEX|S&P 500"}


def _stub_global_feed(
    monkeypatch, *, mapping=None, frame=None, fail=False, calls=None,
    latency_seconds=20.0, request_ms=12.5,
):
    """Install the (parallel-lane) global-index modules for one test.

    Mirrors their documented contract: ``global_instrument_key`` maps a
    GLOBAL_INDEX symbol to an Upstox key and ``UpstoxGlobalProvider`` serves
    candles, raising ``UpstoxGlobalError`` when the feed is down. The provider
    advertises the vendor feed delay (``latency_seconds``) separately from the
    wall-clock call time (``request_ms``).
    """
    mapping = dict(_GLOBAL_INDEX_MAP if mapping is None else mapping)
    calls = [] if calls is None else calls
    global_instruments = ModuleType("market_data.global_instruments")
    global_instruments.GLOBAL_INDEX = mapping
    global_instruments.global_instrument_key = (
        lambda symbol: mapping.get(str(symbol).strip().upper())
    )
    monkeypatch.setitem(
        sys.modules, "market_data.global_instruments", global_instruments
    )

    upstox_global = ModuleType("market_data.providers.upstox_global")

    class UpstoxGlobalError(Exception):
        pass

    class UpstoxGlobalProvider:
        feed = "upstox"

        def __init__(self):
            self.latency_seconds = latency_seconds
            self.request_ms = request_ms

        def candles(self, instrument_key, timeframe):
            calls.append((instrument_key, timeframe))
            if fail:
                raise UpstoxGlobalError("global feed down")
            return frame.copy()

    upstox_global.UpstoxGlobalError = UpstoxGlobalError
    upstox_global.UpstoxGlobalProvider = UpstoxGlobalProvider
    monkeypatch.setitem(
        sys.modules, "market_data.providers.upstox_global", upstox_global
    )
    return calls


def _stub_us_session(monkeypatch, *, market_open, session="2026-12-18"):
    """Pin the US session clock used by the chart badge."""
    from market_data.providers import sessions as us_sessions

    monkeypatch.setattr(us_sessions, "session_date", lambda: session)
    monkeypatch.setattr(us_sessions, "is_us_open", lambda now=None: market_open)


def _stub_yahoo_path(monkeypatch, frame, *, cache_frame=None, calls=None):
    """Fake the US Yahoo stack: provider and disk cache."""
    import chart_patterns.us_cache as us_cache
    from market_data.providers import registry as us_registry

    calls = [] if calls is None else calls

    class FakeYahooProvider:
        feed = "yahoo"
        delay_label = "~1 min (forming)"

        def candles(self, symbol, timeframe):
            calls.append((symbol, timeframe))
            return frame.copy()

    monkeypatch.setattr(us_registry, "provider_for", lambda market: FakeYahooProvider())
    monkeypatch.setattr(
        us_cache, "get_us_candles", lambda symbol, timeframe: cache_frame
    )
    monkeypatch.setattr(us_cache, "put_us_candles", lambda *args, **kwargs: None)
    monkeypatch.setattr(cp_api.us_chart_limiter, "check", lambda ip: (True, 0))
    return calls


def test_us_chart_prefers_upstox_global_for_index(cp_client, monkeypatch):
    """A mapped GLOBAL_INDEX symbol is served by Upstox, not Yahoo."""
    import chart_patterns.us_cache as us_cache

    _stub_us_session(monkeypatch, market_open=True)
    upstox_calls = _stub_global_feed(monkeypatch, frame=_make_df(30))

    def _no_cache(*args, **kwargs):
        raise AssertionError("Upstox frame must bypass the Yahoo cache")

    monkeypatch.setattr(us_cache, "get_us_candles", _no_cache)

    resp = cp_client.get(
        "/api/chart-patterns/symbol/DJI/chart",
        params={"market": "usa", "timeframe": "1D"},
    )

    assert resp.status_code == 200
    body = resp.json()
    assert upstox_calls == [("NSE_INDEX|Dow Jones", "1D")]
    assert body["source"] == "upstox"
    assert body["feed"] == "upstox"
    assert body["candles"]
    assert body["as_of"]
    # Vendor delay (20s), not the ~0s wall-clock request time.
    assert body["latency_seconds"] == 20.0
    assert body["request_ms"] == 12.5
    assert body["delay_label"] == "Upstox · 20s delayed"
    assert "live" not in body["delay_label"]


@pytest.mark.parametrize(
    ("latency", "chip"),
    [
        (20.0, "Upstox · 20s delayed"),
        (45.0, "Upstox · 45s delayed"),
        (120.0, "Upstox · 2m delayed"),
        (None, "Upstox · delay unknown"),
        (0.0, "Upstox · live"),
    ],
)
def test_us_chart_upstox_chip_reflects_vendor_delay(
    cp_client, monkeypatch, latency, chip
):
    """The chip shows the vendor delay; request time never makes it live."""
    _stub_us_session(monkeypatch, market_open=True)
    _stub_global_feed(
        monkeypatch, frame=_make_df(15), latency_seconds=latency, request_ms=8.0
    )

    resp = cp_client.get(
        "/api/chart-patterns/symbol/DJI/chart",
        params={"market": "usa", "timeframe": "1D"},
    )

    assert resp.status_code == 200
    body = resp.json()
    assert body["delay_label"] == chip
    assert body["latency_seconds"] == latency
    assert body["request_ms"] == 8.0
    if latency is None or latency > 30:
        assert "live" not in body["delay_label"]


def test_us_chart_falls_back_to_yahoo_on_upstox_global_error(cp_client, monkeypatch):
    """UpstoxGlobalError falls back to the existing Yahoo path, labelled."""
    _stub_us_session(monkeypatch, market_open=True)
    _stub_global_feed(monkeypatch, fail=True)
    yahoo_calls = _stub_yahoo_path(monkeypatch, _make_df(40))

    resp = cp_client.get(
        "/api/chart-patterns/symbol/DJI/chart",
        params={"market": "usa", "timeframe": "1D"},
    )

    assert resp.status_code == 200
    body = resp.json()
    assert yahoo_calls == [("DJI", "1D")]
    assert body["source"] == "yahoo"
    assert body["feed"] == "yahoo"
    assert body["market_open"] is True
    assert body["candles"]
    assert body["as_of"]
    # Yahoo advertises no feed delay: unknown, never the call time.
    assert body["latency_seconds"] is None
    assert body["request_ms"] is not None
    assert body["delay_label"] == "~1 min (forming)"


def test_us_chart_source_label_present_for_non_global_symbol(cp_client, monkeypatch):
    """Every US chart payload carries a source label, even a cached Yahoo one."""
    _stub_us_session(monkeypatch, market_open=True)
    _stub_global_feed(monkeypatch, mapping={})  # pin: AAPL is not a global index
    frame = _make_df(20)
    _stub_yahoo_path(monkeypatch, frame, cache_frame=frame)

    resp = cp_client.get(
        "/api/chart-patterns/symbol/AAPL/chart",
        params={"market": "usa", "timeframe": "1D"},
    )

    assert resp.status_code == 200
    body = resp.json()
    assert body["source"] == "yahoo"
    assert body["candles"]
    assert body["as_of"]
    # A disk-cache serve has neither a vendor delay nor a request time.
    assert body["latency_seconds"] is None
    assert body["request_ms"] is None


def test_us_chart_closed_market_badge_names_last_session(cp_client, monkeypatch):
    """A closed market never claims a forming bar or a live feed delay."""
    _stub_us_session(monkeypatch, market_open=False, session="2026-12-18")
    _stub_global_feed(monkeypatch, mapping={})
    frame = _make_df(20)
    _stub_yahoo_path(monkeypatch, frame, cache_frame=frame)

    resp = cp_client.get(
        "/api/chart-patterns/symbol/AAPL/chart",
        params={"market": "usa", "timeframe": "1D"},
    )

    assert resp.status_code == 200
    body = resp.json()
    assert body["market_open"] is False
    assert body["session_date"] == "2026-12-18"
    assert body["delay_label"] == "last session 2026-12-18 · delayed"
    assert "forming" not in body["delay_label"]
    assert "live" not in body["delay_label"]


def test_chart_extras_partial_last_flag_suppresses_tail_cross_unit():
    """The helper reads the displayed `is_partial` marker for crosses/VWAP state."""
    candles = cp_api._fast_candle_series(_make_df(25), 25)
    candles[-1]["is_partial"] = True
    payload = cp_api._with_chart_extras(
        {"symbol": "IRCON", "timeframe": "1D", "candles": candles}, "india", "1D"
    )
    assert payload["indicators"]["partial_last"] is True


def test_chart_extras_reuse_math_for_unchanged_candles(monkeypatch):
    """An unchanged poll must not recompute indicators/S-R zones (work shape)."""
    cp_api._clear_extras_cache()
    candles = cp_api._fast_candle_series(_make_df(40), 40)
    calls = {"indicators": 0, "zones": 0}
    real_indicators = cp_api.indicators_mod.compute_indicators
    real_zones = cp_api.levels_mod.compute_sr_zones

    def counting_indicators(*args, **kwargs):
        calls["indicators"] += 1
        return real_indicators(*args, **kwargs)

    def counting_zones(*args, **kwargs):
        calls["zones"] += 1
        return real_zones(*args, **kwargs)

    monkeypatch.setattr(cp_api.indicators_mod, "compute_indicators", counting_indicators)
    monkeypatch.setattr(cp_api.levels_mod, "compute_sr_zones", counting_zones)

    def render(rows, **kwargs):
        return cp_api._with_chart_extras(
            {"symbol": "IRCON", "timeframe": "1D", "candles": [dict(c) for c in rows]},
            "india", "1D", **kwargs,
        )

    first = render(candles)
    second = render(candles)
    assert calls == {"indicators": 1, "zones": 1}
    assert second["indicators"] == first["indicators"]
    assert second["sr_zones"] == first["sr_zones"]

    changed = [dict(c) for c in candles]
    changed[-1]["c"] = float(changed[-1]["c"]) + 5.0
    render(changed)
    assert calls == {"indicators": 2, "zones": 2}


def test_chart_extras_cache_key_covers_every_math_input():
    candles = [{"t": "2026-01-01", "o": 1.0, "h": 2.0, "l": 0.5, "c": 1.5, "v": 10.0}]
    base = cp_api._extras_cache_key("india", "1D", candles, None, False)
    assert base == cp_api._extras_cache_key("india", "1D", [dict(candles[0])], None, False)
    assert base != cp_api._extras_cache_key("usa", "1D", candles, None, False)
    assert base != cp_api._extras_cache_key("india", "5m", candles, None, False)
    assert base != cp_api._extras_cache_key("india", "1D", candles, None, True)
    assert base != cp_api._extras_cache_key(
        "india", "1D", candles, [{"t": "2025-12-31", "c": 1.0}], False
    )
    assert base != cp_api._extras_cache_key("india", "1D", candles[:-1], None, False)


def test_chart_extras_cache_is_lru_bounded():
    cp_api._clear_extras_cache()
    for i in range(cp_api._EXTRAS_CACHE_MAX):
        cp_api._extras_cache_put((i,), (i, []))
    assert len(cp_api._extras_cache) == cp_api._EXTRAS_CACHE_MAX
    assert cp_api._extras_cache_get((0,)) == (0, [])  # touch the oldest
    cp_api._extras_cache_put(("new",), ("new", []))
    assert len(cp_api._extras_cache) == cp_api._EXTRAS_CACHE_MAX
    assert cp_api._extras_cache_get((0,)) is not None  # recently used survives
    assert cp_api._extras_cache_get((1,)) is None  # least recent was evicted
    cp_api._clear_extras_cache()


def _wire_candles_from_times(times) -> list:
    """201 flat bars then a jump on the tail, so the last bar forms a cross."""
    out = []
    for i, ts in enumerate(times):
        price = 300.0 if i == len(times) - 1 else 100.0
        out.append(
            {
                "t": ts.isoformat(),
                "o": price,
                "h": price + 1.0,
                "l": price - 1.0,
                "c": price,
                "v": 1000.0,
            }
        )
    return out


def test_chart_extras_marks_forming_intraday_tail_partial_and_suppresses_cross():
    """A live intraday session's last bar is partial → no cross on it."""
    times = pd.date_range(
        end=pd.Timestamp("2026-11-25 10:15", tz="Asia/Kolkata"),
        periods=201,
        freq="5min",
    )
    candles = _wire_candles_from_times(times)
    live = cp_api._with_chart_extras(
        {"symbol": "IRCON", "timeframe": "5m", "candles": candles},
        "india", "5m",
        now=pd.Timestamp("2026-11-25 10:20", tz="Asia/Kolkata"),
    )
    assert live["candles"][-1].get("is_partial") is True
    assert live["indicators"]["partial_last"] is True
    assert live["indicators"]["crosses"] == []

    closed = cp_api._with_chart_extras(
        {"symbol": "IRCON", "timeframe": "5m",
         "candles": _wire_candles_from_times(times)},
        "india", "5m",
        now=pd.Timestamp("2026-11-25 15:35", tz="Asia/Kolkata"),
    )
    assert "is_partial" not in closed["candles"][-1]
    assert closed["indicators"]["partial_last"] is False
    assert closed["indicators"]["crosses"] == [
        {"t": times[-1].isoformat(), "kind": "golden"}
    ]


def test_chart_extras_does_not_mark_historical_intraday_session_partial():
    times = pd.date_range(
        end=pd.Timestamp("2026-11-24 15:15", tz="Asia/Kolkata"),
        periods=10,
        freq="5min",
    )
    payload = cp_api._with_chart_extras(
        {"symbol": "IRCON", "timeframe": "5m",
         "candles": _wire_candles_from_times(times)},
        "india", "5m",
        now=pd.Timestamp("2026-11-25 10:20", tz="Asia/Kolkata"),
    )
    assert "is_partial" not in payload["candles"][-1]
    assert payload["indicators"]["partial_last"] is False


@pytest.mark.parametrize(
    "timeframe,stamp,partial_now,complete_now",
    [
        ("1W", "2026-11-27T00:00:00+05:30",
         "2026-11-25T10:00:00+05:30", "2026-11-28T10:00:00+05:30"),
        ("1M", "2026-11-01T00:00:00+05:30",
         "2026-11-25T10:00:00+05:30", "2026-12-01T10:00:00+05:30"),
    ],
)
def test_chart_extras_marks_current_week_month_bar_partial(
    timeframe, stamp, partial_now, complete_now,
):
    candle = {"t": stamp, "o": 100.0, "h": 101.0, "l": 99.0, "c": 100.0, "v": 1000.0}

    forming = cp_api._with_chart_extras(
        {"symbol": "IRCON", "timeframe": timeframe, "candles": [dict(candle)]},
        "india", timeframe, now=pd.Timestamp(partial_now),
    )
    assert forming["candles"][-1].get("is_partial") is True
    assert forming["indicators"]["partial_last"] is True

    finished = cp_api._with_chart_extras(
        {"symbol": "IRCON", "timeframe": timeframe, "candles": [dict(candle)]},
        "india", timeframe, now=pd.Timestamp(complete_now),
    )
    assert "is_partial" not in finished["candles"][-1]
    assert finished["indicators"]["partial_last"] is False


def test_chart_extras_suppresses_cross_on_forming_weekly_bar():
    times = pd.date_range(
        end=pd.Timestamp("2026-11-27", tz="Asia/Kolkata"),
        periods=201,
        freq="W-FRI",
    )
    forming = cp_api._with_chart_extras(
        {"symbol": "IRCON", "timeframe": "1W",
         "candles": _wire_candles_from_times(times)},
        "india", "1W",
        now=pd.Timestamp("2026-11-25 10:00", tz="Asia/Kolkata"),
    )
    assert forming["indicators"]["partial_last"] is True
    assert forming["indicators"]["crosses"] == []

    completed = cp_api._with_chart_extras(
        {"symbol": "IRCON", "timeframe": "1W",
         "candles": _wire_candles_from_times(times)},
        "india", "1W",
        now=pd.Timestamp("2026-12-05 10:00", tz="Asia/Kolkata"),
    )
    assert completed["indicators"]["partial_last"] is False
    assert completed["indicators"]["crosses"] == [
        {"t": times[-1].isoformat(), "kind": "golden"}
    ]


def test_symbol_chart_overlays_include_pattern_dates(cp_client, monkeypatch):
    """Fullscreen overlays must carry start/end dates (dedupes the selection)."""
    store.save_job({
        "job_id": "cpj_ovdates", "universe": "nifty500", "timeframe": "1D",
        "status": "completed",
    })
    store.save_hits("cpj_ovdates", [_hit("IRCON")])
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: _make_df(80))

    chart = cp_client.get("/api/chart-patterns/symbol/IRCON/chart", params={"timeframe": "1D"})
    assert chart.status_code == 200
    overlays = chart.json()["overlays"]
    assert overlays, "expected at least one overlay"
    for ov in overlays:
        assert ov.get("start_date"), "overlay missing start_date"
        assert ov.get("end_date"), "overlay missing end_date"


def test_symbol_detail_dedupes_hits_across_universe_jobs(cp_client, monkeypatch):
    """A symbol in two scanned universes must not list each pattern twice."""
    store.save_job({
        "job_id": "cpj_u1", "universe": "nifty50", "timeframe": "1D",
        "status": "completed", "total": 50, "finished_at": "2026-09-30T10:00:00",
    })
    store.save_hits("cpj_u1", [_hit("IRCON")])
    store.save_job({
        "job_id": "cpj_u2", "universe": "nifty500", "timeframe": "1D",
        "status": "completed", "total": 501, "finished_at": "2026-09-30T11:00:00",
    })
    store.save_hits("cpj_u2", [_hit("IRCON")])
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: _make_df(80))

    detail = cp_client.get("/api/chart-patterns/symbol/IRCON", params={"timeframe": "1D"})
    assert detail.status_code == 200
    assert len(detail.json()["patterns"]) == 1, "pattern listed once across jobs"
    assert detail.json()["counts"]["confirmed"] == 1

    chart = cp_client.get("/api/chart-patterns/symbol/IRCON/chart", params={"timeframe": "1D"})
    assert chart.status_code == 200
    assert len(chart.json()["overlays"]) == 1, "overlay drawn once across jobs"


def test_results_filter_multiple_symbols(cp_client):
    store.save_job({
        "job_id": "cpj_syms", "universe": "nifty500", "timeframe": "1D", "status": "completed",
    })
    store.save_hits("cpj_syms", [
        _hit("AAA", name="Alpha Co"),
        _hit("BBB", name="Beta Co"),
        _hit("CCC", name="Gamma Co"),
    ])

    # Repeated ?symbol= returns only those (order-independent).
    repeated = cp_client.get(
        "/api/chart-patterns/results",
        params=[("job_id", "cpj_syms"), ("symbol", "AAA"), ("symbol", "CCC")],
    )
    assert repeated.status_code == 200
    body = repeated.json()
    assert body["total"] == 2
    assert {item["symbol"] for item in body["items"]} == {"AAA", "CCC"}

    # Single value still works (FastAPI coerces to a 1-element list).
    single = cp_client.get(
        "/api/chart-patterns/results",
        params={"job_id": "cpj_syms", "symbol": "BBB"},
    )
    assert single.status_code == 200
    single_body = single.json()
    assert single_body["total"] == 1
    assert single_body["items"][0]["symbol"] == "BBB"

    # Lowercase input is uppercased before matching.
    lower = cp_client.get(
        "/api/chart-patterns/results",
        params={"job_id": "cpj_syms", "symbol": "aaa"},
    )
    assert lower.status_code == 200
    assert lower.json()["total"] == 1

    # /summary honors the same multi-symbol filter.
    summary = cp_client.get(
        "/api/chart-patterns/summary",
        params=[("job_id", "cpj_syms"), ("symbol", "AAA"), ("symbol", "CCC")],
    )
    assert summary.status_code == 200
    assert summary.json()["patterns"] == 2


def test_results_filter_text_query(cp_client):
    store.save_job({
        "job_id": "cpj_q", "universe": "nifty500", "timeframe": "1D", "status": "completed",
    })
    store.save_hits("cpj_q", [
        _hit("IRCON", name="Ircon International"),
        _hit("TCS", name="Tata Consultancy Services"),
        _hit("WIPRO", name="Wipro Ltd"),
    ])

    # Match by symbol fragment, case-insensitive.
    by_symbol = cp_client.get(
        "/api/chart-patterns/results",
        params={"job_id": "cpj_q", "q": "ircon"},
    )
    assert by_symbol.status_code == 200
    body = by_symbol.json()
    assert body["total"] == 1
    assert body["items"][0]["symbol"] == "IRCON"

    # Match by name fragment, case-insensitive.
    by_name = cp_client.get(
        "/api/chart-patterns/results",
        params={"job_id": "cpj_q", "q": "CONSULTANCY"},
    )
    assert by_name.status_code == 200
    name_body = by_name.json()
    assert name_body["total"] == 1
    assert name_body["items"][0]["symbol"] == "TCS"

    # No match → empty.
    none = cp_client.get(
        "/api/chart-patterns/results",
        params={"job_id": "cpj_q", "q": "zzz-nope"},
    )
    assert none.status_code == 200
    none_body = none.json()
    assert none_body["total"] == 0
    assert none_body["items"] == []

    # /summary respects the text query.
    summary = cp_client.get(
        "/api/chart-patterns/summary",
        params={"job_id": "cpj_q", "q": "a"},
    )
    assert summary.status_code == 200
    # "Ircon International" (name has 'a') and "Tata Consultancy Services" both
    # contain 'a'; "Wipro Ltd" has none.
    assert summary.json()["patterns"] == 2


def test_scan_rejects_unknown_universe(cp_client, monkeypatch):
    def _boom(*args, **kwargs):
        raise AssertionError("submit must not be called for an invalid universe")

    monkeypatch.setattr(cp_api.jobs, "submit", _boom)
    resp = cp_client.post(
        "/api/chart-patterns/scan",
        json={"universe": "nope_universe", "timeframe": "1D"},
    )
    assert resp.status_code == 422
    assert "universe" in resp.json()["detail"].lower()


def test_scan_rejects_unknown_timeframe(cp_client, monkeypatch):
    def _boom(*args, **kwargs):
        raise AssertionError("submit must not be called for an invalid timeframe")

    monkeypatch.setattr(cp_api.jobs, "submit", _boom)
    resp = cp_client.post(
        "/api/chart-patterns/scan",
        json={"universe": "nifty500", "timeframe": "9D"},
    )
    assert resp.status_code == 422
    assert "timeframe" in resp.json()["detail"].lower()


def test_scan_valid_combo_enqueues_with_normalized_ids(cp_client, monkeypatch):
    captured = {}

    def fake_submit(universe, timeframe, requested_by=None, params=None):
        captured.update(universe=universe, timeframe=timeframe)
        return {
            "job_id": "cpj_valid", "universe": universe, "timeframe": timeframe,
            "status": "queued", "queue_position": 0,
        }

    monkeypatch.setattr(cp_api.jobs, "submit", fake_submit)
    resp = cp_client.post(
        "/api/chart-patterns/scan",
        json={"universe": "nifty500", "timeframe": "1D"},
    )
    assert resp.status_code == 200
    assert captured == {"universe": "nifty500", "timeframe": "1D"}


def test_scan_alias_all_maps_to_all_equity(cp_client, monkeypatch):
    captured = {}

    def fake_submit(universe, timeframe, requested_by=None, params=None):
        captured.update(universe=universe, timeframe=timeframe)
        return {
            "job_id": "cpj_alias", "universe": universe, "timeframe": timeframe,
            "status": "queued", "queue_position": 0,
        }

    monkeypatch.setattr(cp_api.jobs, "submit", fake_submit)
    resp = cp_client.post(
        "/api/chart-patterns/scan",
        json={"universe": "all", "timeframe": "1D"},
    )
    assert resp.status_code == 200
    assert captured["universe"] == "all_equity"


def test_scan_with_symbols_enqueues_custom_scope(cp_client, monkeypatch):
    captured = {}

    def fake_submit(universe, timeframe, requested_by=None, params=None):
        captured.update(universe=universe, timeframe=timeframe, params=params)
        return {
            "job_id": "cpj_scope", "universe": universe, "timeframe": timeframe,
            "status": "queued", "queue_position": 0,
        }

    monkeypatch.setattr(cp_api.jobs, "submit", fake_submit)
    resp = cp_client.post(
        "/api/chart-patterns/scan",
        json={"universe": "", "timeframe": "1D", "symbols": ["bse", " infy ", "BSE"]},
    )
    assert resp.status_code == 200
    assert captured["universe"] == "custom"
    assert captured["params"]["symbols"] == ["BSE", "INFY"]


def test_scan_with_symbols_ignores_unknown_universe(cp_client, monkeypatch):
    def fake_submit(universe, timeframe, requested_by=None, params=None):
        return {
            "job_id": "cpj_scope2", "universe": universe, "timeframe": timeframe,
            "status": "queued", "queue_position": 0,
        }

    monkeypatch.setattr(cp_api.jobs, "submit", fake_submit)
    resp = cp_client.post(
        "/api/chart-patterns/scan",
        json={"universe": "nope_universe", "timeframe": "1D", "symbols": ["BSE"]},
    )
    assert resp.status_code == 200


def test_scan_with_symbols_still_validates_timeframe(cp_client, monkeypatch):
    def _boom(*args, **kwargs):
        raise AssertionError("submit must not be called for an invalid timeframe")

    monkeypatch.setattr(cp_api.jobs, "submit", _boom)
    resp = cp_client.post(
        "/api/chart-patterns/scan",
        json={"universe": "", "timeframe": "9D", "symbols": ["BSE"]},
    )
    assert resp.status_code == 422
    assert "timeframe" in resp.json()["detail"].lower()


def test_normalize_symbol_list_dedupes_uppercases_and_caps():
    assert cp_api._normalize_symbol_list([" a ", "A", "", None, "b"]) == ["A", "B"]
    assert cp_api._normalize_symbol_list(None) == []
    capped = cp_api._normalize_symbol_list([f"S{i}" for i in range(cp_api.MAX_CUSTOM_SYMBOLS + 50)])
    assert len(capped) == cp_api.MAX_CUSTOM_SYMBOLS


def test_fallback_universe_ids_match_registry():
    from chart_patterns import universes as u

    registry = {d["id"] for d in u.list_universes()}
    fallback = {x["id"] for x in cp_api._FALLBACK_UNIVERSES}
    assert "all" not in fallback
    assert fallback <= registry


def test_slice_keeps_pattern_head_when_window_exceeds_cap():
    # Pattern starts on the very first bar: under the old tail(max_bars)
    # truncation the window head — and with it the pattern start — was cut.
    df = _make_df(500)
    start = df.index[0].strftime("%Y-%m-%d")
    end = df.index[306].strftime("%Y-%m-%d")

    series = cp_api._slice_candles(df, start, end, max_bars=160)

    assert len(series) <= 160
    times = [bar["t"][:10] for bar in series]
    assert start in times
    assert end in times


def test_submit_coalesces_duplicate_same_combo(cp_client):
    release = threading.Event()

    def runner(job_id):
        release.wait(5)

    jobs.configure(max_queue=4, max_workers=1, runner=runner)
    try:
        first = jobs.submit("nifty50", "1D")
        assert jobs.get_job(first["job_id"])["status"] in ("queued", "running")

        second = jobs.submit("nifty50", "1D")
        assert second["job_id"] == first["job_id"]
        assert jobs.queue_size() == 1

        other_tf = jobs.submit("nifty50", "15m")
        assert other_tf["job_id"] != first["job_id"]
        other_uni = jobs.submit("nifty500", "1D")
        assert other_uni["job_id"] != first["job_id"]
        assert jobs.queue_size() == 3
    finally:
        release.set()


def test_submit_same_scope_coalesces_scope_change_supersedes(cp_client):
    """Same (universe, timeframe, scope) coalesces; a scope change cancels."""
    release = threading.Event()

    def runner(job_id):
        release.wait(5)

    jobs.configure(max_queue=4, max_workers=1, runner=runner)
    try:
        first = jobs.submit("nifty50", "1D", params={"lookback_bars": 250})
        same = jobs.submit("nifty50", "1D", params={"lookback_bars": 250})
        assert same["job_id"] == first["job_id"]

        changed = jobs.submit("nifty50", "1D", params={"lookback_bars": 500})
        assert changed["job_id"] != first["job_id"]
        assert jobs.get_job(first["job_id"])["status"] == "cancelled"

        scoped = jobs.submit("custom", "1D", params={"symbols": ["AAA"]})
        scoped_same = jobs.submit("custom", "1D", params={"symbols": ["AAA"]})
        assert scoped_same["job_id"] == scoped["job_id"]

        scoped_other = jobs.submit("custom", "1D", params={"symbols": ["BBB"]})
        assert scoped_other["job_id"] != scoped["job_id"]
        assert jobs.get_job(scoped["job_id"])["status"] == "cancelled"
    finally:
        jobs.configure(max_queue=8, max_workers=3)
        release.set()


@pytest.fixture()
def no_stale_first(monkeypatch):
    """Disable the disk stale-first path for tests that exercise the network path."""
    monkeypatch.setattr(cp_api, "_stale_first_frame", lambda *a, **k: None)




def test_scan_with_lookback_bars_enqueues_param(cp_client, monkeypatch):
    captured = {}

    def fake_submit(universe, timeframe, requested_by=None, params=None):
        captured.update(universe=universe, timeframe=timeframe, params=params)
        return {
            "job_id": "cpj_lb", "universe": universe, "timeframe": timeframe,
            "status": "queued", "queue_position": 0,
        }

    monkeypatch.setattr(cp_api.jobs, "submit", fake_submit)
    resp = cp_client.post(
        "/api/chart-patterns/scan",
        json={"universe": "nifty500", "timeframe": "1D", "lookback_bars": 250},
    )
    assert resp.status_code == 200
    assert captured["params"]["lookback_bars"] == 250


def test_scan_with_lookback_bars_too_small_422(cp_client, monkeypatch):
    def _boom(*args, **kwargs):
        raise AssertionError("submit must not be called for an invalid lookback_bars")

    monkeypatch.setattr(cp_api.jobs, "submit", _boom)
    resp = cp_client.post(
        "/api/chart-patterns/scan",
        json={"universe": "nifty500", "timeframe": "1D", "lookback_bars": 10},
    )
    assert resp.status_code == 422
    assert "lookback_bars" in resp.json()["detail"]


def test_scan_with_lookback_bars_too_large_422(cp_client, monkeypatch):
    def _boom(*args, **kwargs):
        raise AssertionError("submit must not be called for an invalid lookback_bars")

    monkeypatch.setattr(cp_api.jobs, "submit", _boom)
    resp = cp_client.post(
        "/api/chart-patterns/scan",
        json={"universe": "nifty500", "timeframe": "1D", "lookback_bars": 99999},
    )
    assert resp.status_code == 422
    assert "lookback_bars" in resp.json()["detail"]


def test_lookback_per_timeframe_caps():
    # Achievable bars in the 3650d fetch window (candles-lane mapping);
    # intraday stays at the global cap.
    assert cp_api._lookback_max_for_timeframe("1D") == 2607
    assert cp_api._lookback_max_for_timeframe("1W") == 521
    assert cp_api._lookback_max_for_timeframe("1M") == 121
    assert cp_api._lookback_max_for_timeframe("5m") == 5000
    assert cp_api._lookback_max_for_timeframe("15m") == 5000


def test_scan_lookback_exceeds_per_timeframe_cap_1m_422(cp_client, monkeypatch):
    def _boom(*args, **kwargs):
        raise AssertionError("submit must not be called for an invalid lookback_bars")

    monkeypatch.setattr(cp_api.jobs, "submit", _boom)
    resp = cp_client.post(
        "/api/chart-patterns/scan",
        json={"universe": "nifty500", "timeframe": "1M", "lookback_bars": 5000},
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == (
        "lookback_bars exceeds per-timeframe maximum 121 for 1M"
    )


def test_scan_lookback_within_per_timeframe_cap_ok(cp_client, monkeypatch):
    captured = {}

    def fake_submit(universe, timeframe, requested_by=None, params=None):
        captured.update(universe=universe, timeframe=timeframe, params=params)
        return {
            "job_id": "cpj_lb_cap", "universe": universe, "timeframe": timeframe,
            "status": "queued", "queue_position": 0,
        }

    monkeypatch.setattr(cp_api.jobs, "submit", fake_submit)
    # 1D lb500 is well under its 2607 cap.
    resp = cp_client.post(
        "/api/chart-patterns/scan",
        json={"universe": "nifty500", "timeframe": "1D", "lookback_bars": 500},
    )
    assert resp.status_code == 200
    assert captured["params"]["lookback_bars"] == 500
    # Intraday lb5000 stays allowed at the global cap.
    resp = cp_client.post(
        "/api/chart-patterns/scan",
        json={"universe": "nifty500", "timeframe": "5m", "lookback_bars": 5000},
    )
    assert resp.status_code == 200
    assert captured["params"]["lookback_bars"] == 5000


def test_chart_and_results_lookback_exceeds_per_timeframe_cap_422(cp_client):
    chart = cp_client.get(
        "/api/chart-patterns/symbol/IRCON/chart",
        params={"timeframe": "1M", "lookback_bars": 5000},
    )
    assert chart.status_code == 422
    assert chart.json()["detail"] == (
        "lookback_bars exceeds per-timeframe maximum 121 for 1M"
    )

    results = cp_client.get(
        "/api/chart-patterns/results",
        params={"timeframe": "1M", "lookback_bars": 5000},
    )
    assert results.status_code == 422
    assert results.json()["detail"] == (
        "lookback_bars exceeds per-timeframe maximum 121 for 1M"
    )


def test_symbol_chart_lookback_shortfall_fields(cp_client, monkeypatch, no_stale_first):
    """Returned < 50% of requested lookback flags `lookback_shortfall`."""
    store.save_hits("cpj_chartshort", [_hit("IRCON")])

    def _fetch_short(symbol, timeframe, **kwargs):
        return _make_df(40)

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _fetch_short)
    chart = cp_client.get(
        "/api/chart-patterns/symbol/IRCON/chart",
        params={"timeframe": "1D", "lookback_bars": 200},
    )
    assert chart.status_code == 200
    body = chart.json()
    assert len(body["candles"]) == 40
    assert body["lookback_bars"] == 200
    assert body["bars_returned"] == 40
    assert body["lookback_shortfall"] is True

    def _fetch_full(symbol, timeframe, **kwargs):
        return _make_df(250)

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _fetch_full)
    chart = cp_client.get(
        "/api/chart-patterns/symbol/IRCON/chart",
        params={"timeframe": "1D", "lookback_bars": 250},
    )
    assert chart.status_code == 200
    body = chart.json()
    assert body["bars_returned"] == 250
    assert body["lookback_shortfall"] is False




def test_enrich_fetches_bounded_lookback(monkeypatch):
    """An Auto card fetch still covers the configured detection headroom."""
    seen = {}

    def _fetch(symbol, timeframe, **kwargs):
        seen.update(kwargs)
        return _make_df(80)

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _fetch)

    out = cp_api._enrich_with_candles([_hit("AAA")], "1D")

    assert seen.get("lookback_bars") == 500
    assert out[0]["candles"], "candle window is still attached"


def test_results_lookback_bars_spans_full_window(cp_client, monkeypatch, no_stale_first):
    """`/results?lookback_bars=250` fetches 250 bars, card series stays capped.

    The fetch must still cover the requested Lookback (detection headroom and
    the fullscreen chart), but a card is a ~300px sparkline: shipping all 250
    bars per item was most of the 12.5 MB body, so the card series is capped at
    ``CARD_MAX_BARS`` while ``/symbol/{sym}/chart`` keeps the whole window.
    """
    store.save_job({
        "job_id": "cpj_lbl", "universe": "nifty500", "timeframe": "1D",
        "status": "completed", "total": 10, "done": 10,
    })
    store.save_hits("cpj_lbl", [_hit("AAA")])
    seen = {}

    def _fetch(symbol, timeframe, **kwargs):
        seen.update(kwargs)
        return _make_df(250)

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _fetch)

    resp = cp_client.get("/api/chart-patterns/results", params={"job_id": "cpj_lbl", "lookback_bars": 250})
    assert resp.status_code == 200
    assert seen.get("lookback_bars") == 250
    candles = resp.json()["items"][0]["candles"]
    assert len(candles) == config.CARD_MAX_BARS, "card series is capped"
    assert candles[-1]["t"] > candles[0]["t"], "the cap keeps the newest bars"




def test_symbol_chart_with_lookback_bars_forwards_and_returns_all(cp_client, monkeypatch, no_stale_first):
    """`lookback_bars=250` is forwarded to the fetch and nothing is truncated."""
    store.save_hits("cpj_chartlb", [_hit("IRCON")])
    seen = {}

    def _fetch(symbol, timeframe, **kwargs):
        seen.update({"symbol": symbol, "timeframe": timeframe, **kwargs})
        return _make_df(250)

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _fetch)

    chart = cp_client.get(
        "/api/chart-patterns/symbol/IRCON/chart",
        params={"timeframe": "1D", "lookback_bars": 250},
    )
    assert chart.status_code == 200
    assert seen.get("lookback_bars") == 250
    assert len(chart.json()["candles"]) == 250


def test_symbol_chart_without_lookback_bars_uses_default(cp_client, monkeypatch, no_stale_first):
    """Omitting `lookback_bars` keeps the previous 500-bar default fetch."""
    store.save_hits("cpj_chartlb_def", [_hit("IRCON")])
    seen = {}

    def _fetch(symbol, timeframe, **kwargs):
        seen.update(kwargs)
        return _make_df(120)

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _fetch)

    chart = cp_client.get("/api/chart-patterns/symbol/IRCON/chart", params={"timeframe": "1D"})
    assert chart.status_code == 200
    assert seen.get("lookback_bars") == 500
    # Default limit (2000) exceeds the fetched window: all bars are returned.
    assert len(chart.json()["candles"]) == 120


def test_symbol_chart_live_from_date_filters_display_only(
    cp_client, monkeypatch, no_stale_first
):
    """`from_date` clips live candles; detection still sees the full history."""
    from types import SimpleNamespace

    seen = {}

    def _fetch(symbol, timeframe, **kwargs):
        seen.update(kwargs)
        return _make_df(80)

    def _detect(df, timeframe, symbol):
        seen["detection_bars"] = len(df)
        return []

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _fetch)
    monkeypatch.setattr(cp_api, "engine_mod", SimpleNamespace(detect_patterns=_detect))

    chart = cp_client.get(
        "/api/chart-patterns/symbol/IRCON/chart",
        params={"timeframe": "1D", "from_date": "2026-02-01", "detect_patterns": 1},
    )
    assert chart.status_code == 200
    body = chart.json()
    assert body["candles"], "the from-window still has bars"
    assert body["candles"][0]["t"].startswith("2026-02-01")
    assert all(candle["t"][:10] >= "2026-02-01" for candle in body["candles"])
    # Display-only clip: the engine keeps the pre-from bars for detection.
    assert seen["detection_bars"] == 80
    assert len(body["indicators"]["series"][0]["values"]) == len(body["candles"])

    # No `from_date`: the current default window is unchanged.
    plain = cp_client.get(
        "/api/chart-patterns/symbol/IRCON/chart", params={"timeframe": "1D"}
    )
    assert plain.status_code == 200
    assert len(plain.json()["candles"]) == 80
    assert plain.json()["candles"][0]["t"].startswith("2026-01-01")


def test_symbol_chart_live_from_date_and_lookback_intersect(
    cp_client, monkeypatch, no_stale_first
):
    """Both bounds: newest `lookback_bars` bars inside the from-window."""
    frame = _make_df(80)
    seen = {}

    def _fetch(symbol, timeframe, **kwargs):
        seen.update(kwargs)
        return frame

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _fetch)

    chart = cp_client.get(
        "/api/chart-patterns/symbol/IRCON/chart",
        params={
            "timeframe": "1D", "from_date": "2026-02-01",
            "lookback_bars": config.LOOKBACK_MIN,
        },
    )
    assert chart.status_code == 200
    body = chart.json()
    assert seen.get("lookback_bars") == config.LOOKBACK_MIN
    assert seen.get("from_date") == "2026-02-01"
    # Newest LOOKBACK_MIN bars, then the from-window clip.
    expected_days = [
        day.date().isoformat()
        for day in frame.index[-config.LOOKBACK_MIN:]
        if day.date().isoformat() >= "2026-02-01"
    ]
    assert len(body["candles"]) == len(expected_days)
    expected_first = expected_days[0]
    assert body["candles"][0]["t"].startswith(expected_first)
    assert body["candles"][-1]["t"].startswith(frame.index[-1].date().isoformat())
    assert all(candle["t"][:10] >= "2026-02-01" for candle in body["candles"])


def test_scan_params_carry_no_trendline_flag(cp_client, monkeypatch):
    captured = {}

    def fake_submit(universe, timeframe, requested_by=None, params=None):
        captured.update(params=params)
        return {
            "job_id": "cpj_tlflag", "universe": universe, "timeframe": timeframe,
            "status": "queued", "queue_position": 0,
        }

    monkeypatch.setattr(cp_api.jobs, "submit", fake_submit)
    resp = cp_client.post(
        "/api/chart-patterns/scan",
        json={"universe": "nifty500", "timeframe": "1D"},
    )
    assert resp.status_code == 200
    assert "compute_trendlines" not in captured["params"]
    assert "trend_lines" not in captured["params"]


def test_scan_lookback_boundaries_accepted(cp_client, monkeypatch):
    captured = []

    def fake_submit(universe, timeframe, requested_by=None, params=None):
        captured.append(params.get("lookback_bars"))
        return {
            "job_id": "cpj_lb_edge", "universe": universe, "timeframe": timeframe,
            "status": "queued", "queue_position": 0,
        }

    monkeypatch.setattr(cp_api.jobs, "submit", fake_submit)
    # 1D's accepted ceiling is its per-TF achievable cap (2607), not the
    # global max; intraday keeps the global boundary.
    for timeframe, edge in (
        ("1D", config.LOOKBACK_MIN),
        ("1D", cp_api._lookback_max_for_timeframe("1D")),
        ("5m", config.LOOKBACK_MAX),
    ):
        resp = cp_client.post(
            "/api/chart-patterns/scan",
            json={"universe": "nifty500", "timeframe": timeframe, "lookback_bars": edge},
        )
        assert resp.status_code == 200
    assert captured == [
        config.LOOKBACK_MIN,
        cp_api._lookback_max_for_timeframe("1D"),
        config.LOOKBACK_MAX,
    ]
    # The global max on 1D now exceeds its per-TF cap.
    resp = cp_client.post(
        "/api/chart-patterns/scan",
        json={"universe": "nifty500", "timeframe": "1D", "lookback_bars": config.LOOKBACK_MAX},
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == (
        "lookback_bars exceeds per-timeframe maximum "
        f"{cp_api._lookback_max_for_timeframe('1D')} for 1D"
    )


def test_scan_missing_timeframe_422(cp_client, monkeypatch):
    def _boom(*args, **kwargs):
        raise AssertionError("submit must not be called without a timeframe")

    monkeypatch.setattr(cp_api.jobs, "submit", _boom)
    resp = cp_client.post("/api/chart-patterns/scan", json={"universe": "nifty500"})
    assert resp.status_code == 422


def test_results_limit_over_max_422(cp_client):
    resp = cp_client.get(
        "/api/chart-patterns/results",
        params={"job_id": "cpj_any", "limit": config.RESULTS_MAX_LIMIT + 1},
    )
    assert resp.status_code == 422


def test_chart_limit_over_max_422(cp_client):
    resp = cp_client.get(
        "/api/chart-patterns/symbol/IRCON/chart",
        params={"timeframe": "1D", "limit": config.CHART_MAX_BARS + 1},
    )
    assert resp.status_code == 422


@pytest.mark.parametrize("bad", [0, -5, 999999])
def test_results_lookback_out_of_range_422(cp_client, bad):
    """A public /results lookback outside scan bounds is rejected, not silent."""
    resp = cp_client.get(
        "/api/chart-patterns/results",
        params={"job_id": "cpj_any", "lookback_bars": bad},
    )
    assert resp.status_code == 422
    assert "lookback_bars" in resp.json()["detail"]


@pytest.mark.parametrize("bad", [0, -5, 999999])
def test_symbol_chart_lookback_out_of_range_422(cp_client, bad):
    """A public chart lookback outside scan bounds is rejected, not silent."""
    resp = cp_client.get(
        "/api/chart-patterns/symbol/IRCON/chart",
        params={"timeframe": "1D", "lookback_bars": bad},
    )
    assert resp.status_code == 422
    assert "lookback_bars" in resp.json()["detail"]




def test_scan_refresh_universe_scope_clears_timeframe_cache(cp_client, monkeypatch):
    clear_calls = []
    captured = {}

    def fake_clear_cache(*args, **kwargs):
        clear_calls.append((args, kwargs))
        return 3

    def fake_submit(universe, timeframe, requested_by=None, params=None):
        captured.update(universe=universe, params=params)
        return {
            "job_id": "cpj_refresh", "universe": universe, "timeframe": timeframe,
            "status": "queued", "queue_position": 0,
        }

    monkeypatch.setattr(cp_api.candles, "clear_cache", fake_clear_cache)
    monkeypatch.setattr(cp_api.jobs, "submit", fake_submit)
    resp = cp_client.post(
        "/api/chart-patterns/scan",
        json={"universe": "nifty500", "timeframe": "1D", "refresh": True},
    )
    assert resp.status_code == 200
    assert len(clear_calls) == 1
    _, kwargs = clear_calls[0]
    assert kwargs == {"timeframe": "1D"}
    assert captured["params"]["force"] is True
    assert captured["params"]["refresh"] is True


def test_scan_refresh_custom_scope_clears_symbol_cache(cp_client, monkeypatch):
    clear_calls = []
    captured = {}

    def fake_clear_cache(*args, **kwargs):
        clear_calls.append((args, kwargs))
        return 2

    def fake_submit(universe, timeframe, requested_by=None, params=None):
        captured.update(universe=universe, params=params)
        return {
            "job_id": "cpj_refresh_custom", "universe": universe, "timeframe": timeframe,
            "status": "queued", "queue_position": 0,
        }

    monkeypatch.setattr(cp_api.candles, "clear_cache", fake_clear_cache)
    monkeypatch.setattr(cp_api.jobs, "submit", fake_submit)
    resp = cp_client.post(
        "/api/chart-patterns/scan",
        json={"universe": "", "timeframe": "1D", "symbols": ["infy", "bse"], "refresh": True},
    )
    assert resp.status_code == 200
    assert len(clear_calls) == 1
    _, kwargs = clear_calls[0]
    assert kwargs == {"symbols": ["INFY", "BSE"], "timeframe": "1D"}
    assert captured["universe"] == "custom"
    assert captured["params"]["force"] is True
    assert captured["params"]["refresh"] is True


def test_scan_without_refresh_does_not_clear_cache(cp_client, monkeypatch):
    def _boom(*args, **kwargs):
        raise AssertionError("clear_cache must not be called when refresh is false")

    captured = {}

    def fake_submit(universe, timeframe, requested_by=None, params=None):
        captured.update(params=params)
        return {
            "job_id": "cpj_no_refresh", "universe": universe, "timeframe": timeframe,
            "status": "queued", "queue_position": 0,
        }

    monkeypatch.setattr(cp_api.candles, "clear_cache", _boom)
    monkeypatch.setattr(cp_api.jobs, "submit", fake_submit)
    resp = cp_client.post(
        "/api/chart-patterns/scan",
        json={"universe": "nifty500", "timeframe": "1D"},
    )
    assert resp.status_code == 200
    assert captured["params"]["force"] is False
    assert "refresh" not in captured["params"]




def _seed_52w_ranges(engine, rows):
    """Seed LevelBook 52W columns: ``[(symbol, high_52w, close), ...]``."""
    from sqlalchemy.orm import sessionmaker

    from db.models.level_book import StockLevelBook

    factory = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    session = factory()
    try:
        for symbol, high, close in rows:
            session.merge(StockLevelBook(
                symbol=symbol, timeframe="1D", as_of="2026-12-01",
                high_52w=high, low_52w=close, close_52w=close,
            ))
        session.commit()
    finally:
        session.close()


def test_results_max_52w_gap_filter(cp_client, test_db_engine):
    # NEAR gap = 2.0, FAR gap = 50.0.
    _seed_52w_ranges(test_db_engine, [("NEAR", 100.0, 98.0), ("FAR", 100.0, 50.0)])
    store.save_job({
        "job_id": "cpj_52w", "universe": "nifty500", "timeframe": "1D", "status": "completed",
    })
    store.save_hits("cpj_52w", [_hit("NEAR"), _hit("FAR")])

    resp = cp_client.get(
        "/api/chart-patterns/results",
        params={"job_id": "cpj_52w", "max_52w_gap": 3},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] == 1
    assert body["items"][0]["symbol"] == "NEAR"
    assert body["items"][0]["to_52w_high"] == 2.0

    unfiltered = cp_client.get("/api/chart-patterns/results", params={"job_id": "cpj_52w"})
    assert unfiltered.status_code == 200
    assert unfiltered.json()["total"] == 2


def test_summary_max_52w_gap_filter(cp_client, test_db_engine):
    _seed_52w_ranges(test_db_engine, [("NEAR", 100.0, 98.0), ("FAR", 100.0, 50.0)])
    store.save_job({
        "job_id": "cpj_52ws", "universe": "nifty500", "timeframe": "1D", "status": "completed",
    })
    store.save_hits("cpj_52ws", [_hit("NEAR"), _hit("FAR")])

    summary = cp_client.get(
        "/api/chart-patterns/summary",
        params={"job_id": "cpj_52ws", "max_52w_gap": 3},
    )
    assert summary.status_code == 200
    assert summary.json()["patterns"] == 1

    unfiltered = cp_client.get("/api/chart-patterns/summary", params={"job_id": "cpj_52ws"})
    assert unfiltered.status_code == 200
    assert unfiltered.json()["patterns"] == 2


def test_results_items_carry_tags(cp_client, monkeypatch):
    """Every /results item carries F&O / ETF tags computed from its symbol."""
    # CI has no generated instruments dump; pin the membership this test asserts.
    monkeypatch.setattr(
        cp_api,
        "tags_for",
        lambda symbol: {
            "NIFTYBEES": ["ETF"],
            "RELIANCE": ["F&O"],
        }.get(str(symbol).upper(), []),
    )
    store.save_job({
        "job_id": "cpj_tags", "universe": "nifty500", "timeframe": "1D",
        "status": "completed", "total": 3, "done": 3,
    })
    store.save_hits("cpj_tags", [_hit("NIFTYBEES"), _hit("RELIANCE"), _hit("AAA")])
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: _make_df(80))
    resp = cp_client.get("/api/chart-patterns/results", params={"job_id": "cpj_tags"})
    assert resp.status_code == 200
    by_symbol = {item["symbol"]: item for item in resp.json()["items"]}
    assert set(by_symbol) == {"NIFTYBEES", "RELIANCE", "AAA"}
    assert by_symbol["NIFTYBEES"]["tags"] == ["ETF"]
    assert by_symbol["RELIANCE"]["tags"] == ["F&O"]
    assert by_symbol["AAA"]["tags"] == []




def _hit_with_range_pos(symbol: str, range_pos) -> dict:
    return dict(_hit(symbol), range_pos=range_pos)


def test_results_min_range_pos_filter(cp_client):
    store.save_job({
        "job_id": "cpj_rp", "universe": "nifty500", "timeframe": "1D", "status": "completed",
    })
    store.save_hits("cpj_rp", [
        _hit_with_range_pos("HIGH", 90.0),
        _hit_with_range_pos("LOW", 40.0),
        _hit("NULLRP"),
    ])

    resp = cp_client.get(
        "/api/chart-patterns/results",
        params={"job_id": "cpj_rp", "min_range_pos": 80},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] == 1
    assert body["items"][0]["symbol"] == "HIGH"

    unfiltered = cp_client.get("/api/chart-patterns/results", params={"job_id": "cpj_rp"})
    assert unfiltered.status_code == 200
    assert unfiltered.json()["total"] == 3


def test_summary_min_range_pos_filter(cp_client):
    store.save_job({
        "job_id": "cpj_rps", "universe": "nifty500", "timeframe": "1D", "status": "completed",
    })
    store.save_hits("cpj_rps", [
        _hit_with_range_pos("HIGH", 90.0),
        _hit_with_range_pos("LOW", 40.0),
        _hit("NULLRP"),
    ])

    summary = cp_client.get(
        "/api/chart-patterns/summary",
        params={"job_id": "cpj_rps", "min_range_pos": 80},
    )
    assert summary.status_code == 200
    assert summary.json()["patterns"] == 1

    unfiltered = cp_client.get("/api/chart-patterns/summary", params={"job_id": "cpj_rps"})
    assert unfiltered.status_code == 200
    assert unfiltered.json()["patterns"] == 3


def test_results_sort_range_pos(cp_client):
    """`sort=range_pos` orders by range_pos desc, NULLs last."""
    store.save_job({
        "job_id": "cpj_rpsort", "universe": "nifty500", "timeframe": "1D", "status": "completed",
    })
    low = dict(_hit_with_range_pos("LOW", 40.0), confidence=99.0)
    high = dict(_hit_with_range_pos("HIGH", 90.0), confidence=10.0)
    null = dict(_hit("NULLRP"), confidence=95.0)
    store.save_hits("cpj_rpsort", [low, high, null])

    resp = cp_client.get(
        "/api/chart-patterns/results",
        params={"job_id": "cpj_rpsort", "sort": "range_pos"},
    )
    assert resp.status_code == 200
    assert [item["symbol"] for item in resp.json()["items"]] == ["HIGH", "LOW", "NULLRP"]


# ---------------------------------------------------------------------------
# lookback_bars clamping: chart + cards span exactly N bars when the frame
# fetched for detection headroom is longer.
# ---------------------------------------------------------------------------


def test_symbol_chart_lookback_bars_clamps_to_exactly_n(cp_client, monkeypatch):
    """Fetch returns 300 bars but `lookback_bars=200` shows exactly 200."""
    store.save_hits("cpj_chartclamp", [_hit("IRCON")])
    seen = {}

    def _fetch(symbol, timeframe, **kwargs):
        seen.update(kwargs)
        return _make_df(300)

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _fetch)

    chart = cp_client.get(
        "/api/chart-patterns/symbol/IRCON/chart",
        params={"timeframe": "1D", "lookback_bars": 200},
    )
    assert chart.status_code == 200
    assert seen.get("lookback_bars") == 200
    assert len(chart.json()["candles"]) == 200


def test_results_cards_lookback_bars_clamps_to_exactly_n(cp_client, monkeypatch):
    """Card series are clamped to ``min(lookback, CARD_MAX_BARS)`` bars.

    ``lookback_bars`` still sizes the *fetch* (detection sees exactly N bars),
    but the drawn series is capped: a card is ~300px wide.
    """
    store.save_job({
        "job_id": "cpj_cardclamp", "universe": "nifty500", "timeframe": "1D",
        "status": "completed", "total": 10, "done": 10,
    })
    store.save_hits("cpj_cardclamp", [_hit("AAA")])
    seen = {}

    def _fetch(symbol, timeframe, **kwargs):
        seen.update(kwargs)
        return _make_df(300)

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _fetch)

    resp = cp_client.get(
        "/api/chart-patterns/results",
        params={"job_id": "cpj_cardclamp", "lookback_bars": 200},
    )
    assert resp.status_code == 200
    assert seen.get("lookback_bars") == 200
    assert len(resp.json()["items"][0]["candles"]) == config.CARD_MAX_BARS


def test_results_card_series_capped_at_card_max_bars(cp_client, monkeypatch):
    """A 713-bar frame yields a card series of at most ``CARD_MAX_BARS`` bars.

    The card payload was 12.5 MB / 200 items because every sparkline shipped
    the whole lookback (median 713 bars). The cap is applied to the series
    only — the close/change/date and the pattern geometry are unchanged.
    """
    store.save_job({
        "job_id": "cpj_cardcap", "universe": "nifty500", "timeframe": "1D",
        "status": "completed", "total": 10, "done": 10,
    })
    store.save_hits("cpj_cardcap", [_hit("AAA")])
    df = _make_df(713)
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: df)

    resp = cp_client.get("/api/chart-patterns/results", params={"job_id": "cpj_cardcap"})
    assert resp.status_code == 200
    item = resp.json()["items"][0]
    assert len(item["candles"]) <= config.CARD_MAX_BARS
    assert item["candles"][-1]["c"] == pytest.approx(float(df["close"].iloc[-1]))
    assert item["last_close"] == pytest.approx(float(df["close"].iloc[-1]))
    assert item["day_change_pct"] is not None
    assert item["close_bar_date"] is not None, "the close still carries its bar date"


def test_results_card_cap_does_not_touch_the_full_chart(cp_client, monkeypatch, no_stale_first):
    """The same 713-bar frame is returned in full by ``/symbol/{sym}/chart``."""
    store.save_hits("cpj_cardcap_chart", [_hit("IRCON")])
    df = _make_df(713)
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: df)

    chart = cp_client.get(
        "/api/chart-patterns/symbol/IRCON/chart", params={"timeframe": "1D"},
    )
    assert chart.status_code == 200
    assert len(chart.json()["candles"]) == 713


def test_results_card_and_stream_agree_on_the_capped_series(cp_client, monkeypatch):
    """``/results`` and ``/results/stream`` ship byte-identical cards.

    The stream is the page's real transport, so a cap applied on one side only
    would make the same card render differently depending on how it arrived.
    """
    store.save_job({
        "job_id": "cpj_cardcap_stream", "universe": "nifty500", "timeframe": "1D",
        "status": "completed", "total": 10, "done": 10,
    })
    store.save_hits("cpj_cardcap_stream", [_hit("AAA")])
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: _make_df(713))

    batch = cp_client.get("/api/chart-patterns/results", params={"job_id": "cpj_cardcap_stream"})
    assert batch.status_code == 200
    item = batch.json()["items"][0]
    assert len(item["candles"]) <= config.CARD_MAX_BARS

    async def _collect():
        gen = cp_api._results_sse_events(
            [dict(item)], default_timeframe="1D", lookback_bars=None,
            total=1, summary={}, data_through=None,
            request=None, max_bars=config.CARD_MAX_BARS,
        )
        out = []
        async for frame in gen:
            out.append(frame)
        return out

    frames = asyncio.run(_collect())
    streamed = [f for f in frames if f.startswith("event: item")]
    assert streamed, "expected at least one streamed item"
    payload = json.loads(streamed[0].split("data: ", 1)[1].strip())
    assert len(payload["candles"]) == len(item["candles"])


# ---------------------------------------------------------------------------
# 1D chart partial-today bar: today's in-progress session bar is appended and
# the trailing series item is marked `is_partial` for distinct UI rendering.
# ---------------------------------------------------------------------------


def _partial_daily_base():
    idx = pd.DatetimeIndex([
        pd.Timestamp("2020-01-01", tz="UTC"),
        pd.Timestamp("2020-01-02", tz="UTC"),
        pd.Timestamp("2020-01-03", tz="UTC"),
    ])
    base = np.arange(len(idx), dtype=float) + 100.0
    return pd.DataFrame(
        {"open": base, "high": base + 1.0, "low": base - 1.0,
         "close": base, "volume": np.full(len(idx), 1000.0)},
        index=idx,
    )


def _partial_tape(day: str = "2020-06-01", n: int = 5):
    from types import SimpleNamespace

    idx = pd.date_range(f"{day} 09:15", periods=n, freq="min",
                        tz="Asia/Kolkata").tz_convert("UTC")
    base = np.arange(n, dtype=float) + 200.0
    tape = pd.DataFrame(
        {"open": base, "high": base + 0.5, "low": base - 0.5,
         "close": base, "volume": np.full(n, 500.0)},
        index=idx,
    )
    return SimpleNamespace(fetch_intraday_data_v3=lambda **kwargs: tape)


def test_symbol_chart_1d_forwards_partial_flag(cp_client, monkeypatch, no_stale_first):
    """The chart passes `include_partial_today=True` for 1D only."""
    store.save_hits("cpj_pflag", [_hit("IRCON")])
    seen = {}

    def _fetch(symbol, timeframe, **kwargs):
        seen.update(symbol=symbol, timeframe=timeframe, **kwargs)
        return _make_df(80)

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _fetch)

    chart = cp_client.get("/api/chart-patterns/symbol/IRCON/chart", params={"timeframe": "1D"})
    assert chart.status_code == 200
    assert seen.get("include_partial_today") is True

    chart15 = cp_client.get("/api/chart-patterns/symbol/IRCON/chart", params={"timeframe": "15m"})
    assert chart15.status_code == 200
    assert seen.get("include_partial_today") is False


def test_symbol_chart_1d_marks_synthetic_last_bar(cp_client, monkeypatch, tmp_path):
    """An in-progress 1-min tape adds one `is_partial` bar to the display."""
    from datetime import date as _date, datetime as _dt, timedelta as _td
    from trading.timezone import IST

    store.save_hits("cpj_pmark", [_hit("IRCON")])
    base = _partial_daily_base()
    today = _dt.now(IST).strftime("%Y-%m-%d")
    y, m, d = (int(p) for p in today.split("-"))
    monkeypatch.setattr(cp_api.candles, "_today_is_session", lambda: True)
    monkeypatch.setattr(
        cp_api.candles, "_last_completed_session", lambda now=None: _date(y, m, d) - _td(days=1)
    )
    # The fixture frame is deliberately old; the append gate has its own tests,
    # so force the "today's bar is missing" path this test is about.
    monkeypatch.setattr(cp_api.candles, "missing_today_bar", lambda df: True)
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    cp_api.candles._PARTIAL_CACHE.clear()
    monkeypatch.setattr(
        "market_data.market_data.fetch_candles_for_timeframe",
        lambda symbol, timeframe, **kwargs: base,
    )
    monkeypatch.setattr(
        "market_data.market_data.get_api_client", lambda: _partial_tape(day=today)
    )

    chart = cp_client.get("/api/chart-patterns/symbol/IRCON/chart", params={"timeframe": "1D"})
    assert chart.status_code == 200
    series = chart.json()["candles"]
    assert len(series) == len(base) + 1
    assert series[-1].get("is_partial") is True
    assert all("is_partial" not in bar for bar in series[:-1])


def test_symbol_chart_1d_empty_tape_has_no_partial_mark(cp_client, monkeypatch, tmp_path):
    """An empty tape (pre-market/holiday) leaves the chart frame unchanged."""
    from types import SimpleNamespace

    store.save_hits("cpj_pempty", [_hit("IRCON")])
    base = _partial_daily_base()
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    # The synthetic-today bar is process-cached for 30s; drop any bar the
    # preceding test pinned for this symbol or the tape never gets consulted.
    cp_api.candles._PARTIAL_CACHE.clear()
    monkeypatch.setattr(
        "market_data.market_data.fetch_candles_for_timeframe",
        lambda symbol, timeframe, **kwargs: base,
    )
    empty = _partial_tape().fetch_intraday_data_v3().iloc[0:0]
    monkeypatch.setattr(
        "market_data.market_data.get_api_client",
        lambda: SimpleNamespace(fetch_intraday_data_v3=lambda **kwargs: empty),
    )

    chart = cp_client.get("/api/chart-patterns/symbol/IRCON/chart", params={"timeframe": "1D"})
    assert chart.status_code == 200
    series = chart.json()["candles"]
    assert len(series) == len(base)
    assert all("is_partial" not in bar for bar in series)





def test_scan_forwards_volume_prefilter_params(cp_client, monkeypatch):
    captured = {}

    def fake_submit(universe, timeframe, requested_by=None, params=None):
        captured.update(params=params)
        return {
            "job_id": "cpj_tv", "universe": universe, "timeframe": timeframe,
            "status": "queued", "queue_position": 0,
        }

    monkeypatch.setattr(cp_api.jobs, "submit", fake_submit)
    resp = cp_client.post(
        "/api/chart-patterns/scan",
        json={"universe": "nifty500", "timeframe": "1D",
              "min_rel_volume": 1.5, "min_volume_m": 2.0},
    )
    assert resp.status_code == 200
    assert captured["params"]["min_rel_volume"] == 1.5
    assert captured["params"]["min_volume_m"] == 2.0


def test_scan_without_volume_params_omits_them(cp_client, monkeypatch):
    captured = {}

    def fake_submit(universe, timeframe, requested_by=None, params=None):
        captured.update(params=params)
        return {
            "job_id": "cpj_tvnone", "universe": universe, "timeframe": timeframe,
            "status": "queued", "queue_position": 0,
        }

    monkeypatch.setattr(cp_api.jobs, "submit", fake_submit)
    resp = cp_client.post(
        "/api/chart-patterns/scan",
        json={"universe": "nifty500", "timeframe": "1D"},
    )
    assert resp.status_code == 200
    assert "min_rel_volume" not in captured["params"]
    assert "min_volume_m" not in captured["params"]




def _live_hit(symbol: str = "IRCON"):
    from chart_patterns.detectors.common import PatternHit

    return PatternHit(
        pattern_id="double_bottom",
        pattern_name="Double Bottom",
        family="reversal",
        direction="bullish",
        status="confirmed",
        quality="strong",
        confidence=70.0,
        start_date="2026-01-01",
        end_date="2026-02-01",
        start_price=100.0,
        end_price=110.0,
        breakout_level=110.0,
        target=120.0,
        stop=95.0,
        rr=2.0,
        bars_ago=1,
        volume_confirmed=True,
        trendlines=[[{"t": "2026-01-01", "price": 100.0}, {"t": "2026-02-01", "price": 110.0}]],
        notes="live",
        pivots=[{"t": "2026-01-10", "price": 98.0, "kind": "low"}],
        symbol=symbol,
        timeframe="1D",
    )


def test_symbol_chart_detect_patterns_returns_hits(cp_client, monkeypatch, no_stale_first):
    from types import SimpleNamespace

    store.save_job({
        "job_id": "cpj_live", "universe": "nifty500", "timeframe": "1D",
        "status": "completed",
    })
    store.save_hits("cpj_live", [_hit("IRCON")])
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: _make_df(80))
    seen = {}

    def fake_detect(df, timeframe, symbol):
        seen.update(timeframe=timeframe, symbol=symbol, bars=len(df))
        return [_live_hit(symbol)]

    monkeypatch.setattr(cp_api, "engine_mod", SimpleNamespace(detect_patterns=fake_detect))

    chart = cp_client.get(
        "/api/chart-patterns/symbol/IRCON/chart",
        params={"timeframe": "1D", "detect_patterns": 1},
    )
    assert chart.status_code == 200
    body = chart.json()
    assert seen["symbol"] == "IRCON" and seen["timeframe"] == "1D"
    assert seen["bars"] == 80
    assert "hits" in body and len(body["hits"]) == 1
    live = body["hits"][0]
    for key in ("pattern_id", "trendlines", "pivots", "breakout_level", "target",
                "stop", "rr", "confidence", "status"):
        assert key in live, f"live hit missing {key}"
    assert live["pattern_id"] == "double_bottom"
    assert live["trendlines"][0][0]["price"] == 100.0
    assert live["pivots"] == [{"t": "2026-01-10", "price": 98.0, "kind": "low"}]
    # Overlays gain one entry built from the live hit (stored overlay + live).
    assert len(body["overlays"]) == 2
    assert body["overlays"][-1]["pattern_id"] == "double_bottom"
    assert body["overlays"][-1]["start_date"] == "2026-01-01"
    assert body["overlays"][-1]["end_date"] == "2026-02-01"
    # Candles are unchanged.
    assert len(body["candles"]) == 80


@pytest.mark.parametrize("cached_path", [False, True])
def test_symbol_chart_detect_patterns_dedupes_stored_and_live_overlays(
    cp_client, monkeypatch, cached_path,
):
    """A stored hit and a matching live detection emit one overlay (the stored one)."""
    from dataclasses import replace

    stored = _hit("HDFCBANK")
    stored.update({
        "pattern_id": "rounding_bottom",
        "pattern_name": "Rounding Bottom",
        "start_date": "2026-06-19",
        "end_date": "2026-12-24",
        "trendlines": [[
            {"t": "2026-06-19", "price": 129.8},
            {"t": "2026-12-24", "price": 112.6},
        ]],
    })
    store.save_job({
        "job_id": "cpj_dedupe_ov", "universe": "nifty500", "timeframe": "1D",
        "status": "completed",
    })
    store.save_hits("cpj_dedupe_ov", [stored])
    stored_id = store.get_symbol_detail("HDFCBANK", "1D")["patterns"][0]["id"]
    assert stored_id is not None

    duplicate = replace(
        _live_hit("HDFCBANK"),
        pattern_id="rounding_bottom",
        pattern_name="Rounding Bottom",
        start_date="2026-06-19",
        end_date="2026-12-24",
        trendlines=[[
            {"t": "2026-06-19", "price": 129.8},
            {"t": "2026-12-24", "price": 112.6},
        ]],
    )
    distinct = _live_hit("HDFCBANK")
    monkeypatch.setattr(
        cp_api, "engine_mod",
        SimpleNamespace(detect_patterns=lambda *a, **k: [duplicate, distinct]),
    )
    if cached_path:
        df = _make_df(80)
        monkeypatch.setattr(cp_api, "_stale_first_frame", lambda *a, **k: (df, "2026-03-11", 1.0))
        _pin_last_completed_session(monkeypatch, "2026-03-11")
        monkeypatch.setattr(cp_api, "_kick_stale_first_refresh", lambda *a, **k: True)
        monkeypatch.setattr(cp_api.candles, "missing_today_bar", lambda _df: False)
    else:
        monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: _make_df(80))

    chart = cp_client.get(
        "/api/chart-patterns/symbol/HDFCBANK/chart",
        params={"timeframe": "1D", "detect_patterns": "true"},
    )
    assert chart.status_code == 200
    overlays = chart.json()["overlays"]
    assert len(overlays) == 2
    by_pattern = {o["pattern_id"]: o for o in overlays}
    assert set(by_pattern) == {"rounding_bottom", "double_bottom"}
    # The stored hit wins over the duplicate live detection, keeping /hit/{id}.
    assert by_pattern["rounding_bottom"]["id"] == stored_id
    assert by_pattern["double_bottom"]["id"] is None
    keys = [cp_api._overlay_identity(o) for o in overlays]
    assert len(set(keys)) == len(keys)


def test_symbol_chart_without_detect_patterns_returns_stored_hits(cp_client, monkeypatch, no_stale_first):
    from types import SimpleNamespace

    def _boom(df, timeframe, symbol):
        raise AssertionError("engine must not run when detect_patterns is absent")

    store.save_job({
        "job_id": "cpj_livedef", "universe": "nifty500", "timeframe": "1D",
        "status": "completed",
    })
    store.save_hits("cpj_livedef", [_hit("IRCON")])
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: _make_df(80))
    monkeypatch.setattr(cp_api, "engine_mod", SimpleNamespace(detect_patterns=_boom))

    chart = cp_client.get("/api/chart-patterns/symbol/IRCON/chart", params={"timeframe": "1D"})
    assert chart.status_code == 200
    body = chart.json()
    # Detection off: the stored scan's hit is returned, not an empty/omitted one.
    assert len(body["hits"]) == 1
    stored = body["hits"][0]
    assert stored["pattern_id"] == "falling_wedge"
    assert stored["pattern_name"] == "Falling Wedge"
    assert stored["id"] is not None
    assert stored["source"] == "stored"
    # Risk sizing is the trader's job — it is stripped from chart hits too.
    # breakout_score survives because it drives ranking, not position sizing.
    assert "breakout_score" in stored
    for key in cp_api._RISK_FIELDS:
        assert key not in stored
    assert set(cp_api._RISK_FIELDS) == {"breakout_level", "target", "stop", "rr"}
    # A successful network-path chart now carries the same freshness keys as a
    # cache serve; only the optional expected_as_of may additionally appear.
    assert set(body) - {"expected_as_of"} == {
        "symbol", "timeframe", "candles", "overlays",
        "as_of", "stale", "detection_as_of", "hits", "close_bar_date",
        "indicators", "sr_zones", "data_source", "market_open",
        "lookback_bars", "bars_returned", "lookback_shortfall",
    }
    _assert_chart_extras(body)
    assert len(body["overlays"]) == 1


def test_symbol_chart_universe_scopes_stored_hit_identity(cp_client, monkeypatch, no_stale_first):
    """Same pattern/start stored under two universes: `?universe=` must return
    that universe's row (the /results row), absent keeps the newest overall."""
    store.save_job({
        "job_id": "cpj_ch50", "universe": "nifty50", "timeframe": "1D",
        "status": "completed",
    })
    store.save_job({
        "job_id": "cpj_ch100", "universe": "nifty100", "timeframe": "1D",
        "status": "completed",
    })
    store.save_hits("cpj_ch50", [{**_hit("IRCON"), "pivots": [{"price": 1.0}]}])
    store.save_hits("cpj_ch100", [{**_hit("IRCON"), "pivots": [{"price": 2.0}]}])
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: _make_df(80))

    scoped = cp_client.get(
        "/api/chart-patterns/symbol/IRCON/chart",
        params={"timeframe": "1D", "universe": "nifty50"},
    )
    assert scoped.status_code == 200
    scoped_body = scoped.json()
    assert len(scoped_body["hits"]) == 1
    assert scoped_body["hits"][0]["job_id"] == "cpj_ch50"
    assert scoped_body["hits"][0]["pivots"] == [{"price": 1.0}]
    assert len(scoped_body["overlays"]) == 1
    assert scoped_body["overlays"][0]["id"] == scoped_body["hits"][0]["id"]

    unscoped = cp_client.get(
        "/api/chart-patterns/symbol/IRCON/chart", params={"timeframe": "1D"}
    )
    assert unscoped.status_code == 200
    unscoped_body = unscoped.json()
    assert len(unscoped_body["hits"]) == 1
    assert unscoped_body["hits"][0]["job_id"] == "cpj_ch100"


def test_symbol_detail_universe_scopes_patterns_and_timeframes(cp_client, monkeypatch):
    """Mirror of the chart test for GET /symbol/{symbol}: `?universe=` must
    return that universe's row (the /results row for the symbol), absent
    keeps the newest overall, and the timeframe list follows the same scope."""
    store.save_job({
        "job_id": "cpj_dt50", "universe": "nifty50", "timeframe": "1D",
        "status": "completed",
    })
    store.save_job({
        "job_id": "cpj_dt100", "universe": "nifty100", "timeframe": "1D",
        "status": "completed",
    })
    store.save_hits("cpj_dt50", [{**_hit("IRCON"), "pivots": [{"price": 1.0}]}])
    store.save_hits("cpj_dt100", [
        {**_hit("IRCON"), "pivots": [{"price": 2.0}]},
        {**_hit("IRCON"), "timeframe": "15m"},
    ])
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: _make_df(80))

    scoped = cp_client.get(
        "/api/chart-patterns/symbol/IRCON",
        params={"timeframe": "1D", "universe": "nifty50"},
    )
    assert scoped.status_code == 200
    scoped_body = scoped.json()
    assert len(scoped_body["patterns"]) == 1
    assert scoped_body["patterns"][0]["job_id"] == "cpj_dt50"
    assert scoped_body["patterns"][0]["pivots"] == [{"price": 1.0}]
    assert scoped_body["timeframes"] == ["1D"]

    results = cp_client.get(
        "/api/chart-patterns/results",
        params={"universe": "nifty50", "timeframe": "1D", "symbol": "IRCON"},
    )
    assert results.status_code == 200
    items = results.json()["items"]
    assert len(items) == 1
    assert scoped_body["patterns"][0]["id"] == items[0]["id"]

    unscoped = cp_client.get(
        "/api/chart-patterns/symbol/IRCON", params={"timeframe": "1D"}
    )
    assert unscoped.status_code == 200
    unscoped_body = unscoped.json()
    assert len(unscoped_body["patterns"]) == 1
    assert unscoped_body["patterns"][0]["job_id"] == "cpj_dt100"
    assert unscoped_body["timeframes"] == ["15m", "1D"]


def test_symbol_chart_detect_patterns_engine_error_still_200(cp_client, monkeypatch, no_stale_first):
    from types import SimpleNamespace

    def _boom(df, timeframe, symbol):
        raise RuntimeError("detector exploded")

    store.save_hits("cpj_liveerr", [_hit("IRCON")])
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: _make_df(80))
    monkeypatch.setattr(cp_api, "engine_mod", SimpleNamespace(detect_patterns=_boom))

    chart = cp_client.get(
        "/api/chart-patterns/symbol/IRCON/chart",
        params={"timeframe": "1D", "detect_patterns": "true"},
    )
    assert chart.status_code == 200
    body = chart.json()
    assert body["hits"] == []
    assert len(body["candles"]) == 80


def test_symbol_chart_stale_first_returns_stored_hits(cp_client, monkeypatch):
    """The stale-first branch also serves stored hits when detection is off."""
    from types import SimpleNamespace

    store.save_job({
        "job_id": "cpj_storedsf", "universe": "nifty500", "timeframe": "1D",
        "status": "completed",
    })
    store.save_hits("cpj_storedsf", [_hit("IRCON")])
    df = _make_df(80)
    monkeypatch.setattr(cp_api, "_stale_first_frame", lambda *a, **k: (df, "2026-03-11", 1.0))
    _pin_last_completed_session(monkeypatch, "2026-03-11")
    monkeypatch.setattr(cp_api, "_kick_stale_first_refresh", lambda *a, **k: True)
    monkeypatch.setattr(cp_api.candles, "missing_today_bar", lambda _df: False)

    def _boom(*a, **k):
        raise AssertionError("engine must not run when detect_patterns is absent")

    monkeypatch.setattr(cp_api, "engine_mod", SimpleNamespace(detect_patterns=_boom))

    chart = cp_client.get("/api/chart-patterns/symbol/IRCON/chart", params={"timeframe": "1D"})
    assert chart.status_code == 200
    body = chart.json()
    assert body["cached"] is True
    assert len(body["hits"]) == 1
    assert body["hits"][0]["pattern_id"] == "falling_wedge"
    assert body["hits"][0]["source"] == "stored"


def test_symbol_chart_no_stored_hits_returns_empty_list(cp_client, monkeypatch, no_stale_first):
    """No stored hits → empty list with no error and no live detection."""
    from types import SimpleNamespace

    def _boom(df, timeframe, symbol):
        raise AssertionError("engine must not run when detect_patterns is absent")

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: _make_df(80))
    monkeypatch.setattr(cp_api, "engine_mod", SimpleNamespace(detect_patterns=_boom))

    chart = cp_client.get("/api/chart-patterns/symbol/NOHITS/chart", params={"timeframe": "1D"})
    assert chart.status_code == 200
    body = chart.json()
    assert body["hits"] == []
    assert body["overlays"] == []


def test_aplapollo_stored_and_live_paths_are_distinguishable(cp_client, monkeypatch, no_stale_first):
    """Stored Consolidation (table) vs live Ascending Triangle (detector).

    Regression for APLAPOLLO: detection-off must return the stored hit instead
    of none (which forced the chart to live-detect a different pattern), while
    detection-on must keep the live hit as the primary list. The two paths are
    distinguishable by their ``source`` tag and pattern name.
    """
    from types import SimpleNamespace

    from chart_patterns.detectors.common import PatternHit

    stored = dict(_hit("APLAPOLLO", name="Apollo Pipes"))
    stored.update(pattern_id="consolidation", pattern_name="Consolidation")
    store.save_job({
        "job_id": "cpj_apollo", "universe": "nifty500", "timeframe": "1D",
        "status": "completed",
    })
    store.save_hits("cpj_apollo", [stored])
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: _make_df(80))

    live_hit = PatternHit(
        pattern_id="ascending_triangle", pattern_name="Ascending Triangle",
        family="continuation", direction="bullish", status="forming",
        quality="strong", confidence=65.0,
        start_date="2026-01-01", end_date="2026-02-01",
        start_price=100.0, end_price=110.0,
        breakout_level=110.0, target=120.0, stop=95.0, rr=2.0,
        bars_ago=1, volume_confirmed=True,
        symbol="APLAPOLLO", timeframe="1D", notes="live",
    )
    engine_calls = []

    def fake_detect(df, timeframe, symbol):
        engine_calls.append(symbol)
        return [live_hit]

    monkeypatch.setattr(cp_api, "engine_mod", SimpleNamespace(detect_patterns=fake_detect))

    off = cp_client.get(
        "/api/chart-patterns/symbol/APLAPOLLO/chart",
        params={"timeframe": "1D", "detect_patterns": 0},
    )
    assert off.status_code == 200
    off_body = off.json()
    assert engine_calls == [], "live detection must not run when detect_patterns=0"
    assert len(off_body["hits"]) == 1
    assert off_body["hits"][0]["pattern_name"] == "Consolidation"
    assert off_body["hits"][0]["source"] == "stored"

    on = cp_client.get(
        "/api/chart-patterns/symbol/APLAPOLLO/chart",
        params={"timeframe": "1D", "detect_patterns": 1},
    )
    assert on.status_code == 200
    on_body = on.json()
    assert engine_calls == ["APLAPOLLO"]
    assert len(on_body["hits"]) == 1
    assert on_body["hits"][0]["pattern_name"] == "Ascending Triangle"
    assert on_body["hits"][0]["source"] == "live"
    assert on_body["hits"][0]["pattern_name"] != off_body["hits"][0]["pattern_name"]




def _seed_hit_row(job_id: str = "cpj_hit") -> int:
    store.save_job({
        "job_id": job_id, "universe": "nifty500", "timeframe": "1D", "status": "completed",
    })
    store.save_hits(job_id, [_hit("IRCON", name="Ircon International")])
    items, _, _ = store.query_results({"job_id": job_id})
    assert len(items) == 1
    return items[0]["id"]


def test_get_hit_returns_stored_row(cp_client, test_db_engine, monkeypatch):
    # ``get_hit`` imports SessionLocal directly instead of using ``get_db``, so
    # bind the module-level session factory to the in-memory test engine.
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    monkeypatch.setattr("db.database.SessionLocal", factory)
    hit_id = _seed_hit_row()
    # /hit enriches from the candle frame like /results — keep it hermetic.
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: _make_df(80))

    resp = cp_client.get(f"/api/chart-patterns/hit/{hit_id}")
    assert resp.status_code == 200
    row = resp.json()

    assert row["id"] == hit_id
    assert row["job_id"] == "cpj_hit"
    assert row["symbol"] == "IRCON"
    assert row["name"] == "Ircon International"
    assert row["timeframe"] == "1D"
    assert row["pattern_id"] == "falling_wedge"
    assert row["pattern_name"] == "Falling Wedge"
    assert row["family"] == "reversal"
    assert row["direction"] == "bullish"
    assert row["status"] == "confirmed"
    assert row["quality"] == "strong"
    assert row["confidence"] == pytest.approx(78.4)
    assert row["start_date"] == "2026-04-26"
    assert row["end_date"] == "2026-09-26"
    assert row["start_price"] == pytest.approx(129.8)
    assert row["end_price"] == pytest.approx(112.6)
    assert row["breakout_level"] == pytest.approx(112.6)
    assert row["target"] == pytest.approx(129.6)
    assert row["stop"] == pytest.approx(102.5)
    assert row["rr"] == pytest.approx(1.7)
    assert row["bars_ago"] == 1
    assert row["volume_confirmed"] is True
    assert row["trendlines"] == _hit("IRCON")["trendlines"]
    assert row["notes"] == "synthetic"


def test_get_hit_enriches_like_results(cp_client, test_db_engine, monkeypatch):
    """`/hit/{id}` carries the `/results` enrichment (audit P1-1).

    A TECHM-like base hit: last close 998 vs trigger 1000 → pct_to_trigger
    −0.2 and display_status ``armed`` — the values the list row showed. An
    unenriched `/hit` left both None, so the dock pill flipped to raw status.
    """
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    monkeypatch.setattr("db.database.SessionLocal", factory)
    store.save_job({
        "job_id": "cpj_hit_enriched", "universe": "nifty500", "timeframe": "15m",
        "status": "completed",
    })
    store.save_hits("cpj_hit_enriched", [dict(
        _hit("TECHM", name="Tech Mahindra"),
        timeframe="15m",
        pattern_id="consolidation", pattern_name="Consolidation",
        family="continuation", status="forming", confidence=85.0,
        base_days=60, range_pct=2.5, range_pos=95.0,
        trendlines=[
            [{"t": "2026-12-01", "price": 1000.0}, {"t": "2026-12-11", "price": 1000.0}],
            [{"t": "2026-12-01", "price": 975.0}, {"t": "2026-12-11", "price": 975.0}],
        ],
        pivots=[
            {"t": "2026-12-01", "price": 1000.0, "kind": "high"},
            {"t": "2026-12-05", "price": 975.0, "kind": "low"},
        ],
    )])
    items, _, _ = store.query_results({"job_id": "cpj_hit_enriched"})
    assert len(items) == 1
    hit_id = items[0]["id"]

    # LevelBook 52W row -> to_52w_high = (1100 - 1000) / 1100 * 100 = 9.09.
    from db.models.level_book import StockLevelBook

    session = factory()
    try:
        session.add(StockLevelBook(
            symbol="TECHM", timeframe="1D", as_of="2026-12-11",
            high_52w=1100.0, close_52w=1000.0,
        ))
        session.commit()
    finally:
        session.close()

    # Last close 998 vs previous bar 990 -> day_change_pct +0.81.
    idx = pd.date_range("2026-12-11 09:15", periods=10, freq="15min", tz="UTC")
    closes = [990.0] * 9 + [998.0]
    frame = pd.DataFrame(
        {
            "open": closes,
            "high": [c + 2.0 for c in closes],
            "low": [c - 2.0 for c in closes],
            "close": closes,
            "volume": [1000.0] * 10,
        },
        index=idx,
    )
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: frame)

    resp = cp_client.get(f"/api/chart-patterns/hit/{hit_id}")
    assert resp.status_code == 200
    row = resp.json()

    assert row["symbol"] == "TECHM"
    assert row["last_close"] == pytest.approx(998.0)
    assert row["day_change_pct"] == pytest.approx(0.81)
    # 0.45*95 + 0.25*85 + 0.20*60 (forming) + 0.10*100 (bullish).
    assert row["breakout_score"] == pytest.approx(86.0)
    assert row["to_52w_high"] == pytest.approx(9.09)
    assert row["trigger_upper"] == pytest.approx(1000.0)
    assert row["pct_to_trigger"] == pytest.approx(-0.2)
    assert row["display_status"] == "armed"
    assert row["candles"], "enriched hit carries the frame window"
    assert row["candles"][-1]["c"] == pytest.approx(998.0)
    # Superset only: the stored fields are still there.
    assert row["status"] == "forming"
    assert len(row["trendlines"]) == 2


def test_get_hit_unknown_id_404(cp_client, test_db_engine, monkeypatch):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    monkeypatch.setattr("db.database.SessionLocal", factory)
    _seed_hit_row()

    resp = cp_client.get("/api/chart-patterns/hit/999999")
    assert resp.status_code == 404
    assert resp.json()["detail"] == "Pattern hit not found"


def test_get_hit_non_integer_id_422(cp_client):
    resp = cp_client.get("/api/chart-patterns/hit/not-an-id")
    assert resp.status_code == 422
    detail = resp.json()["detail"]
    assert isinstance(detail, list) and detail
    assert any("hit_id" in err.get("loc", []) for err in detail)


def test_get_hit_requires_auth(cp_client, test_db_engine, monkeypatch):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    monkeypatch.setattr("db.database.SessionLocal", factory)
    hit_id = _seed_hit_row()
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: _make_df(80))

    override = cp_client.app.dependency_overrides.pop(get_current_user, None)
    try:
        unauth = cp_client.get(f"/api/chart-patterns/hit/{hit_id}")
        assert unauth.status_code == 401
    finally:
        if override is not None:
            cp_client.app.dependency_overrides[get_current_user] = override

    auth = cp_client.get(f"/api/chart-patterns/hit/{hit_id}")
    assert auth.status_code == 200
    row = auth.json()
    assert row["id"] == hit_id
    assert row["symbol"] == "IRCON"
    assert row["job_id"] == "cpj_hit"
    assert row["pattern_id"] == "falling_wedge"
    # Same payload shape as before the gate (incl. the risk fields /hit
    # intentionally returns to the authenticated dock).
    assert row["breakout_level"] == pytest.approx(112.6)
    assert row["target"] == pytest.approx(129.6)
    assert row["stop"] == pytest.approx(102.5)
    assert row["rr"] == pytest.approx(1.7)

    missing = cp_client.get("/api/chart-patterns/hit/999999")
    assert missing.status_code == 404
    assert missing.json()["detail"] == "Pattern hit not found"


def test_get_hit_slow_enrichment_fails_soft_within_budget(
    cp_client, test_db_engine, monkeypatch, caplog
):
    """A hung candle fetch is bounded by the chart budget (`_CHART_FETCH_TIMEOUT_SEC`).

    Regression for the 30.2s hit spot-check (hit-latency diagnosis fix #1):
    `/hit/{id}` enriched via the unbounded retry path, so a saturated
    rate-limit queue could hold one dock click for ~30s. On budget exhaustion
    the stored payload comes back fail-soft — the `_finalize_item` None-frame
    markers (``candles=[]``, ``last_close``/``day_change_pct``/
    ``close_bar_date`` null) plus the chart timeout markers
    (``error="fetch_timeout"``/``note``) — with the stored risk fields intact.
    """
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    monkeypatch.setattr("db.database.SessionLocal", factory)
    hit_id = _seed_hit_row()
    release = threading.Event()

    def _blocked(symbol, timeframe, **kwargs):
        # Long enough to blow the 1s budget below; released by the test's
        # finally so the orphaned worker thread can finish and exit.
        release.wait(3)
        return _make_df(80)

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _blocked)
    monkeypatch.setattr(cp_api, "_CHART_FETCH_TIMEOUT_SEC", 1.0)

    started = _time.monotonic()
    try:
        with caplog.at_level(logging.WARNING, logger="api.chart_patterns"):
            resp = cp_client.get(f"/api/chart-patterns/hit/{hit_id}")
    finally:
        release.set()
    elapsed = _time.monotonic() - started

    assert resp.status_code == 200
    # Generous slack over the 1s budget: completion + shape, not tight ms.
    assert elapsed < 5, f"hit enrichment was not bounded: {elapsed:.1f}s"
    row = resp.json()
    assert row["id"] == hit_id
    assert row["symbol"] == "IRCON"
    assert row["candles"] == []
    assert row["last_close"] is None
    assert row["day_change_pct"] is None
    assert row["close_bar_date"] is None
    assert row["error"] == "fetch_timeout"
    assert "exceeded" in row["note"] and "1s" in row["note"]
    # Stored risk fields survive the fail-soft (they are DB columns, not
    # enrichment-derived).
    assert row["breakout_level"] == pytest.approx(112.6)
    assert row["target"] == pytest.approx(129.6)
    assert row["stop"] == pytest.approx(102.5)
    assert row["rr"] == pytest.approx(1.7)
    joined = [rec.getMessage() for rec in caplog.records]
    assert any("hit enrich" in m and "fetch_timeout" in m for m in joined), joined


def test_get_hit_fast_enrichment_unchanged_within_budget(
    cp_client, test_db_engine, monkeypatch
):
    """Fast enrichment keeps the exact enriched shape: candles + closes, and
    no timeout markers leak onto the success path."""
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    monkeypatch.setattr("db.database.SessionLocal", factory)
    hit_id = _seed_hit_row()
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: _make_df(80))

    resp = cp_client.get(f"/api/chart-patterns/hit/{hit_id}")
    assert resp.status_code == 200
    row = resp.json()
    assert row["id"] == hit_id
    assert row["candles"], "enriched hit carries the frame window"
    assert row["candles"][-1]["c"] == pytest.approx(130.0)
    assert row["last_close"] == pytest.approx(130.0)
    assert "error" not in row
    assert "note" not in row
    assert row["target"] == pytest.approx(129.6)
    assert row["stop"] == pytest.approx(102.5)
    assert row["rr"] == pytest.approx(1.7)


# ---------------------------------------------------------------------------
# /results consolidation filters (base_days / range_pct) — store-level filters
# exist in test_chart_patterns_consolidation.py; this pins the endpoint contract.
# ---------------------------------------------------------------------------


def test_results_consolidation_filters(cp_client):
    store.save_job({
        "job_id": "cpj_cons_api", "universe": "nifty500", "timeframe": "1D",
        "status": "completed",
    })
    store.save_hits("cpj_cons_api", [
        dict(_hit("LONG_TIGHT"), base_days=180, range_pct=6.0),
        dict(_hit("SHORT_TIGHT"), base_days=30, range_pct=5.0),
        dict(_hit("LONG_WIDE"), base_days=150, range_pct=18.0),
    ])

    base_only = cp_client.get(
        "/api/chart-patterns/results",
        params={"job_id": "cpj_cons_api", "min_base_days": 90},
    )
    assert base_only.status_code == 200
    assert {item["symbol"] for item in base_only.json()["items"]} == {"LONG_TIGHT", "LONG_WIDE"}

    range_only = cp_client.get(
        "/api/chart-patterns/results",
        params={"job_id": "cpj_cons_api", "max_range_pct": 10.0},
    )
    assert range_only.status_code == 200
    assert {item["symbol"] for item in range_only.json()["items"]} == {"LONG_TIGHT", "SHORT_TIGHT"}

    both = cp_client.get(
        "/api/chart-patterns/results",
        params={"job_id": "cpj_cons_api", "min_base_days": 90, "max_range_pct": 10.0},
    )
    assert both.status_code == 200
    body = both.json()
    assert body["total"] == 1
    assert body["items"][0]["symbol"] == "LONG_TIGHT"

    summary = cp_client.get(
        "/api/chart-patterns/summary",
        params={"job_id": "cpj_cons_api", "min_base_days": 90, "max_range_pct": 10.0},
    )
    assert summary.status_code == 200
    assert summary.json()["patterns"] == 1


def test_sanitize_for_json_exotic_leaves(cp_client):
    """np.generic, uuid.UUID, decimal.Decimal, set/frozenset, pd.NaT sanitize so
    ``json.dumps(..., allow_nan=False)`` succeeds (no 500 under JSONResponse)."""
    import decimal
    import json
    import uuid

    from api.utils import _sanitize_for_json

    uid = uuid.uuid4()
    payload = {
        "np_float32_nan": np.float32("nan"),
        "np_float64": np.float64(2.5),
        "np_int32": np.int32(7),
        "uuid": uid,
        "decimal": decimal.Decimal("1.5"),
        "decimal_nan": decimal.Decimal("NaN"),
        "set": {1, 2, 3},
        "frozenset": frozenset(["a", "b"]),
        "nat": pd.NaT,
        "nested": {"np_inf": np.float32(float("inf")), "s": {5}},
    }

    result = _sanitize_for_json(payload)

    assert result["np_float32_nan"] is None
    assert result["np_float64"] == 2.5
    assert result["np_int32"] == 7
    assert result["uuid"] == str(uid)
    assert result["decimal"] == 1.5
    assert result["decimal_nan"] is None
    assert sorted(result["set"]) == [1, 2, 3]
    assert sorted(result["frozenset"]) == ["a", "b"]
    assert result["nat"] is None
    assert result["nested"]["np_inf"] is None
    assert sorted(result["nested"]["s"]) == [5]

    # Round-trips through strict JSON (allow_nan=False) without raising.
    json.dumps(result, allow_nan=False)


def test_sanitize_for_json_preserves_existing_behaviour(cp_client):
    """NaN/Inf floats -> None, datetime -> ISO, tuples/lists -> lists, keys stringified."""
    import json
    from datetime import datetime

    from api.utils import _sanitize_for_json

    payload = {
        "nan": float("nan"),
        "inf": float("inf"),
        "dt": datetime(2026, 1, 2, 3, 4, 5),
        "tup": (1, 2),
        1: "int-key",  # non-string key
        "nested": [{"a": float("-inf")}],
    }

    result = _sanitize_for_json(payload)

    assert result["nan"] is None
    assert result["inf"] is None
    assert result["dt"] == "2026-01-02T03:04:05"
    assert result["tup"] == [1, 2]
    assert result["1"] == "int-key"
    assert result["nested"] == [{"a": None}]

    json.dumps(result, allow_nan=False)




@pytest.fixture
def gz_app(test_db_engine):
    """Router app with production gzip wiring, driven at ASGI level.

    TestClient transparently decodes gzip, so it cannot observe wire bytes;
    driving the ASGI app directly can (``http.response.body`` bytes).
    """
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    store.set_session_factory(factory)
    jobs.reset()

    app = FastAPI()
    app.include_router(router)
    app.add_middleware(
        GZipMiddleware,
        minimum_size=1024,
        compresslevel=5,
        exclude_content_types=DEFAULT_EXCLUDED_CONTENT_TYPES,
    )

    def override_get_db():
        session = factory()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_current_user] = lambda: _FakeUser()

    try:
        cp_api._clear_read_caches()
        yield app
    finally:
        cp_api._clear_read_caches()
        app.dependency_overrides.clear()
        jobs.reset()
        store.reset_session_factory()


async def _raw_asgi_get(app, path, accept_encoding):
    """Drive the ASGI app; return (status, headers, raw wire body)."""
    sent = []
    scope = {
        "type": "http",
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": path.split("?")[0],
        "raw_path": path.split("?")[0].encode(),
        "query_string": (path.split("?", 1)[1].encode() if "?" in path else b""),
        "root_path": "",
        "headers": [(b"accept-encoding", accept_encoding.encode()),
                    (b"host", b"testserver")],
        "state": {},
        "client": ("testclient", 50000),
        "server": ("testserver", 80),
    }

    async def receive():
        return {"type": "http.request", "body": b""}

    async def send(message):
        sent.append(message)

    await app(scope, receive, send)
    start = next(m for m in sent if m["type"] == "http.response.start")
    body = b"".join(
        m.get("body", b"") for m in sent if m["type"] == "http.response.body"
    )
    return start["status"], dict(start["headers"]), body


@pytest.fixture
def gz_client(test_db_engine):
    """Router app with the production gzip wiring (minimum_size=1024).

    Mirrors ``api_server_fastapi``'s registration so the wire contracts
    (header on large JSON, identical parsed body, tiny stays uncompressed)
    are tested rather than assumed.
    """
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    store.set_session_factory(factory)
    jobs.reset()

    app = FastAPI()
    app.include_router(router)
    app.add_middleware(
        GZipMiddleware,
        minimum_size=1024,
        compresslevel=5,
        exclude_content_types=DEFAULT_EXCLUDED_CONTENT_TYPES,
    )

    def override_get_db():
        session = factory()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_current_user] = lambda: _FakeUser()

    try:
        cp_api._clear_read_caches()
        with TestClient(app) as client:
            yield client
    finally:
        cp_api._clear_read_caches()
        app.dependency_overrides.clear()
        jobs.reset()
        store.reset_session_factory()


def test_gzip_middleware_registered_on_production_app():
    """The full app registers the size-aware gzip middleware (level 5 base)."""
    from api.gzip_middleware import SizeAwareGZipMiddleware
    from api_server_fastapi import app

    by_cls = {getattr(m, "cls", type(m)): m.kwargs for m in app.user_middleware}
    assert SizeAwareGZipMiddleware in by_cls
    assert by_cls[SizeAwareGZipMiddleware]["minimum_size"] == 1024
    assert by_cls[SizeAwareGZipMiddleware]["compresslevel"] == 5
    assert "text/event-stream" in by_cls[SizeAwareGZipMiddleware]["exclude_content_types"]


def test_large_results_response_is_gzipped_with_identical_body(gz_client, monkeypatch):
    """A multi-MB ``/results`` body is gzipped; the parsed body is unchanged."""
    store.save_job({
        "job_id": "cpj_gz", "universe": "nifty500", "timeframe": "1D",
        "status": "completed", "total": 10,
    })
    store.save_hits("cpj_gz", [_hit(f"GZ{i:03d}") for i in range(10)])
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: _make_df(500))

    plain = gz_client.get(
        "/api/chart-patterns/results",
        params={"job_id": "cpj_gz"},
        headers={"Accept-Encoding": "identity"},
    )
    assert plain.status_code == 200
    assert "content-encoding" not in plain.headers
    assert len(plain.content) > 1024

    gz = gz_client.get(
        "/api/chart-patterns/results",
        params={"job_id": "cpj_gz"},
        headers={"Accept-Encoding": "gzip"},
    )
    assert gz.status_code == 200
    assert gz.headers.get("content-encoding") == "gzip"
    assert gz.json() == plain.json()
    assert len(gz.json()["items"]) == 10


def test_small_summary_response_is_not_gzipped(gz_client):
    """Bodies under ``minimum_size`` stay uncompressed (no Content-Encoding)."""
    store.save_job({
        "job_id": "cpj_gz_small", "universe": "nifty500", "timeframe": "1D",
        "status": "completed",
    })
    store.save_hits("cpj_gz_small", [_hit("AAA")])

    resp = gz_client.get(
        "/api/chart-patterns/summary",
        params={"job_id": "cpj_gz_small"},
        headers={"Accept-Encoding": "gzip"},
    )
    assert resp.status_code == 200
    assert "content-encoding" not in resp.headers


def test_results_auto_returns_whole_fetched_window(cp_client, monkeypatch):
    """Auto (no ``lookback_bars``) still shows the whole window — range unchanged."""
    store.save_job({
        "job_id": "cpj_auto", "universe": "nifty500", "timeframe": "1D",
        "status": "completed",
    })
    store.save_hits("cpj_auto", [_hit("AAA")])
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: _make_df(80))

    resp = cp_client.get("/api/chart-patterns/results", params={"job_id": "cpj_auto"})
    assert resp.status_code == 200
    assert len(resp.json()["items"][0]["candles"]) == 80


def test_gzip_wire_bytes_decompress_to_identical_payload(gz_app, monkeypatch):
    """Raw ASGI wire bytes: gzipped is smaller and inflates to the identity body."""
    store.save_job({
        "job_id": "cpj_gz_wire", "universe": "nifty500", "timeframe": "1D",
        "status": "completed", "total": 10,
    })
    store.save_hits("cpj_gz_wire", [_hit(f"GZ{i:03d}") for i in range(10)])
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: _make_df(500))
    path = "/api/chart-patterns/results?job_id=cpj_gz_wire"

    _, plain_headers, plain_body = asyncio.run(_raw_asgi_get(gz_app, path, "identity"))
    _, gz_headers, gz_body = asyncio.run(_raw_asgi_get(gz_app, path, "gzip"))

    assert b"content-encoding" not in plain_headers
    assert gz_headers[b"content-encoding"] == b"gzip"
    assert gz_body[:2] == b"\x1f\x8b", "expected gzip magic bytes on the wire"
    assert gzip.decompress(gz_body) == plain_body
    assert len(gz_body) < 0.5 * len(plain_body)


# ---------------------------------------------------------------------------
# Extracted helper parity (DRY refactor) — these guard the shared implementations
# that replaced duplicated inline blocks in the batch and SSE paths.
# ---------------------------------------------------------------------------


def test_json_response_sanitizes_and_serializes_strictly():
    import json

    resp = cp_api._json_response({"nan": float("nan"), "inf": float("inf"), "ok": 1})

    assert resp.status_code == 200
    body = json.loads(resp.body)
    assert body == {"nan": None, "inf": None, "ok": 1}
    assert resp.media_type == "application/json"


def test_last_close_change_edge_cases():
    assert cp_api._last_close_change(None) == (None, None)
    assert cp_api._last_close_change(pd.DataFrame()) == (None, None)

    single = _make_df(1)
    assert cp_api._last_close_change(single) == (100.0, 0.0)

    two = pd.DataFrame({"close": [100.0, 110.0]})
    assert cp_api._last_close_change(two) == (110.0, 10.0)

    prev_zero = pd.DataFrame({"close": [0.0, 5.0]})
    assert cp_api._last_close_change(prev_zero) == (5.0, 0.0)


def test_clamped_candle_series_matches_reference_across_limits():
    from chart_patterns import candles

    df = _make_df(20)
    for lookback, limit in [(None, None), (5, 3), (5, None), (None, 4), (50, 50), (0, 2)]:
        expected = candles.candles_to_series(
            cp_api._clamp_to_lookback(df, lookback), limit
        )
        assert cp_api._clamped_candle_series(df, lookback, limit) == expected, (
            lookback,
            limit,
        )

    assert cp_api._clamped_candle_series(None, 10, 10) == []
    assert cp_api._clamped_candle_series(pd.DataFrame(), 10, 10) == []


def test_item_fetch_key_and_distinct_keys():
    items = [
        {"symbol": "AAA", "timeframe": "1D"},
        {"symbol": "AAA", "timeframe": "1D"},
        {"symbol": "AAA"},                       # falls back to default
        {"symbol": "BBB", "timeframe": "1h"},
        {"symbol": None},                        # no symbol -> None
        {"timeframe": "1D"},                     # no symbol -> None
        "not-a-dict",
    ]
    assert cp_api._item_fetch_key(items[0], "1h") == ("AAA", "1D")
    assert cp_api._item_fetch_key(items[2], "1h") == ("AAA", "1h")
    assert cp_api._item_fetch_key(items[4], "1D") is None
    assert cp_api._item_fetch_key(items[6], "1D") is None

    assert cp_api._distinct_fetch_keys(items, "1h") == [
        ("AAA", "1D"),
        ("AAA", "1h"),
        ("BBB", "1h"),
    ]
    # No default and no per-item timeframe -> nothing fetchable.
    assert cp_api._distinct_fetch_keys([{"symbol": "AAA"}], None) == []


def test_cache_setdefault_first_writer_wins_with_and_without_lock():
    cache = {}
    cp_api._cache_setdefault(cache, "k", 1)
    cp_api._cache_setdefault(cache, "k", 2)
    assert cache == {"k": 1}

    lock = threading.Lock()
    cache2 = {}
    cp_api._cache_setdefault(cache2, "k", "first", lock)
    cp_api._cache_setdefault(cache2, "k", "second", lock)
    assert cache2 == {"k": "first"}


def test_fetch_candles_retry_success_after_transient_failure(monkeypatch):
    from chart_patterns import candles

    calls = []

    def _flaky(symbol, timeframe, lookback_bars=None, **kwargs):
        calls.append((symbol, timeframe, lookback_bars))
        if len(calls) == 1:
            raise RuntimeError("429")
        return "df"

    monkeypatch.setattr(candles, "fetch_for_timeframe", _flaky)
    monkeypatch.setattr(cp_api._time, "sleep", lambda _s: None)

    assert cp_api._fetch_candles_retry("AAA", "1D", 100) == "df"
    assert calls == [("AAA", "1D", 100), ("AAA", "1D", 100)]


def test_fetch_candles_retry_returns_none_after_two_failures(monkeypatch, caplog):
    from chart_patterns import candles

    calls = []

    def _always_fail(symbol, timeframe, lookback_bars=None, **kwargs):
        calls.append(1)
        raise RuntimeError("down")

    monkeypatch.setattr(candles, "fetch_for_timeframe", _always_fail)
    monkeypatch.setattr(cp_api._time, "sleep", lambda _s: None)

    assert cp_api._fetch_candles_retry("AAA", "1D", 100) is None
    assert len(calls) == 2

    with caplog.at_level("WARNING"):
        assert cp_api._fetch_candles_retry("AAA", "1D", 100, log_failure=True) is None
    assert any("candle fetch failed" in rec.message for rec in caplog.records)


def test_iter_completed_results_yields_values():
    import queue
    from concurrent.futures import ThreadPoolExecutor

    with ThreadPoolExecutor(max_workers=2) as pool:
        futs = [pool.submit(lambda v=v: v) for v in (1, 2, 3)]
        out = queue.Queue()
        got = list(cp_api._iter_completed_results(futs, threading.Event(), out))

    assert sorted(got) == [1, 2, 3]
    assert out.empty()


def test_iter_completed_results_enqueues_error_and_stops():
    import queue
    from concurrent.futures import ThreadPoolExecutor

    def _boom():
        raise ValueError("nope")

    with ThreadPoolExecutor(max_workers=2) as pool:
        futs = [pool.submit(_boom), pool.submit(lambda: 99)]
        out = queue.Queue()
        got = list(cp_api._iter_completed_results(futs, threading.Event(), out))

    assert got == []
    kind, msg = out.get_nowait()
    assert kind == "error"
    assert msg == "enrichment failed"


def test_iter_completed_results_honours_stop():
    import queue
    from concurrent.futures import ThreadPoolExecutor

    stop = threading.Event()
    stop.set()
    with ThreadPoolExecutor(max_workers=1) as pool:
        futs = [pool.submit(lambda: 1)]
        out = queue.Queue()
        got = list(cp_api._iter_completed_results(futs, stop, out))

    assert got == []
    assert out.empty()


def test_candle_fields_delegates_to_last_close_change(monkeypatch):
    df = pd.DataFrame({"close": [100.0, 110.0]})
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: df)

    fields = cp_api._candle_fields("AAA", "1D")

    assert fields == {"last_close": 110.0, "day_change_pct": 10.0, "history_bars": 2}




def test_chart_fetch_timeout_default_fits_the_request_budget():
    """The candle fetch cap defaults to 8s (bounded, env-overridable).

    The upstream fetch normally takes 1-3s, so 8s leaves headroom for a slow
    provider while a saturated rate-limit queue can no longer hold the chart
    for 30s before the stale fallback runs. A 7s cap historically aborted a
    7.01s refresh; 8s keeps that case inside the budget.
    """
    assert cp_api._CHART_FETCH_TIMEOUT_SEC == 8.0


def _hanging_fetch(symbol, timeframe, **kwargs):
    """Simulate a hung Upstox/TV feed that never returns."""
    import threading as _threading

    _threading.Event().wait(30)
    return None


def _seed_live_edge_disk_cache(symbol, timeframe, df, variant=None):
    """Write ``df`` to the default live-edge cache entry (CACHE_DIR must be pinned first)."""
    path = cp_api.candles._cache_path(timeframe, symbol, None, variant=variant)
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "wb") as f:
        pickle.dump(df, f)
    return path


def test_symbol_chart_fetch_timeout_returns_empty_200(cp_client, monkeypatch, tmp_path):
    """A hung upstream fetch is aborted at the timeout: HTTP 200 with
    ``{"candles":[]}`` plus a clear ``error``/``note``, never 500, and the
    wait is bounded well below the hung call's 30s."""
    store.save_hits("cpj_timeout", [_hit("POWERMECH")])
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _hanging_fetch)
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(cp_api, "_CHART_FETCH_TIMEOUT_SEC", 0.2)
    cp_api._chart_neg_cache.clear()

    started = _time.monotonic()
    chart = cp_client.get(
        "/api/chart-patterns/symbol/POWERMECH/chart",
        params={"timeframe": "1D", "detect_patterns": 1},
    )
    elapsed = _time.monotonic() - started

    assert chart.status_code == 200
    body = chart.json()
    assert body["candles"] == []
    assert body["error"] == "fetch_timeout"
    assert "exceeded" in body["note"] and "0s" in body["note"]
    assert body["symbol"] == "POWERMECH" and body["timeframe"] == "1D"
    assert body["indicators"] is None
    assert body["sr_zones"] == []
    assert set(body) >= {"symbol", "timeframe", "candles", "overlays", "error", "note"}
    # The timeout bound the wait: nowhere near the 30s hang.
    assert elapsed < 5, f"fetch was not bounded: {elapsed:.1f}s"


def test_symbol_chart_fetch_timeout_is_not_retried(cp_client, monkeypatch, tmp_path):
    """A timed-out fetch is still running/queued upstream: retrying it would
    only add load behind it, so the endpoint serves the fallback instead."""
    import threading as _threading

    store.save_hits("cpj_timeout_retry", [_hit("POWERMECH")])
    calls: list = []
    release = _threading.Event()

    def _blocked(symbol, timeframe, **kwargs):
        calls.append(1)
        release.wait(2)
        return None

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _blocked)
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(cp_api, "_CHART_FETCH_TIMEOUT_SEC", 0.05)
    cp_api._chart_neg_cache.clear()
    try:
        chart = cp_client.get(
            "/api/chart-patterns/symbol/POWERMECH/chart",
            params={"timeframe": "1D"},
        )
    finally:
        release.set()

    assert chart.status_code == 200
    assert chart.json()["error"] == "fetch_timeout"
    assert len(calls) == 1


def test_symbol_chart_fetch_retries_a_fast_failure_once(cp_client, monkeypatch, tmp_path):
    """A fast transient failure leaves budget unused, so one backed-off retry
    runs inside the same request and can still return candles."""
    store.save_hits("cpj_fast_retry", [_hit("POWERMECH")])
    calls: list = []

    def _flaky(symbol, timeframe, **kwargs):
        calls.append(1)
        if len(calls) == 1:
            raise RuntimeError("temporary upstream failure")
        return _make_df(40)

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _flaky)
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(cp_api, "_CHART_RETRY_BACKOFF_SEC", 0.01)
    cp_api._chart_neg_cache.clear()

    chart = cp_client.get(
        "/api/chart-patterns/symbol/POWERMECH/chart",
        params={"timeframe": "1D"},
    )

    assert chart.status_code == 200
    assert len(chart.json()["candles"]) == 40
    assert len(calls) == 2


def test_symbol_chart_fetch_error_returns_empty_200(cp_client, monkeypatch, tmp_path):
    """A transient upstream failure (DNS, 429...) returns 200 + empty candles
    with error/note and is not negative-cached, so a recovered feed retries."""
    store.save_hits("cpj_err", [_hit("POWERMECH")])
    calls = []

    def _flaky(symbol, timeframe, **kwargs):
        calls.append(1)
        raise RuntimeError("Temporary failure in name resolution")

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _flaky)
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(cp_api, "_CHART_FETCH_TIMEOUT_SEC", 7.0)
    cp_api._chart_neg_cache.clear()

    first = cp_client.get("/api/chart-patterns/symbol/POWERMECH/chart", params={"timeframe": "1D"})
    assert first.status_code == 200
    assert first.json()["candles"] == []
    assert first.json()["error"] == "fetch_error"
    assert first.json()["note"] == "fetch_error"
    assert "name resolution" not in first.text
    # Transient errors are not cached: the next click retries the fetch.
    # Each click also gets its own bounded in-request retry (fast failure,
    # budget left), so a persistently failing feed costs two attempts per click.
    second = cp_client.get("/api/chart-patterns/symbol/POWERMECH/chart", params={"timeframe": "1D"})
    assert second.status_code == 200
    assert len(calls) == 4, "fetch must be retried for transient errors"


def test_symbol_chart_empty_result_negative_cache(cp_client, monkeypatch, tmp_path):
    """An empty fetch is cached per (symbol, timeframe, session): the repeat
    click is answered instantly without calling the upstream fetch again."""
    store.save_hits("cpj_neg", [_hit("POWERMECH")])
    calls = []

    def _empty(symbol, timeframe, **kwargs):
        calls.append((symbol, timeframe))
        return None

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _empty)
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    cp_api._chart_neg_cache.clear()

    first = cp_client.get("/api/chart-patterns/symbol/POWERMECH/chart", params={"timeframe": "1D"})
    assert first.status_code == 200
    assert first.json()["candles"] == []
    assert first.json()["error"] == "no_data"

    # Same symbol/timeframe/session → cache hit, upstream not re-called.
    second = cp_client.get("/api/chart-patterns/symbol/POWERMECH/chart", params={"timeframe": "1D"})
    assert second.status_code == 200
    assert second.json() == first.json()
    assert calls == [("POWERMECH", "1D")], "negative cache must skip the re-fetch"

    # A different symbol is not covered by this cache entry.
    third = cp_client.get("/api/chart-patterns/symbol/RELIANCE/chart", params={"timeframe": "1D"})
    assert third.status_code == 200
    assert calls == [("POWERMECH", "1D"), ("RELIANCE", "1D")]


def test_symbol_chart_negative_cache_keyed_by_session(cp_client, monkeypatch, tmp_path):
    """Negative-cache entries never outlive the IST session: a new session
    date re-fetches even within the TTL."""
    store.save_hits("cpj_neg_sess", [_hit("POWERMECH")])
    calls = []
    sessions = iter(["2026-01-01", "2026-01-01", "2026-01-02"])

    def _empty(symbol, timeframe, **kwargs):
        calls.append((symbol, timeframe))
        return None

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _empty)
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(cp_api, "_ist_session_date", lambda: next(sessions))
    cp_api._chart_neg_cache.clear()

    cp_client.get("/api/chart-patterns/symbol/POWERMECH/chart", params={"timeframe": "1D"})
    cp_client.get("/api/chart-patterns/symbol/POWERMECH/chart", params={"timeframe": "1D"})
    assert calls == [("POWERMECH", "1D")]
    cp_client.get("/api/chart-patterns/symbol/POWERMECH/chart", params={"timeframe": "1D"})
    assert calls == [("POWERMECH", "1D"), ("POWERMECH", "1D")], "new session re-fetches"


def test_symbol_chart_normal_path_unchanged(cp_client, monkeypatch, no_stale_first):
    """A symbol with data returns the usual payload with no error/note fields,
    and the upstream fetch is called exactly as before (no caching of hits)."""
    store.save_job({
        "job_id": "cpj_normal", "universe": "nifty500", "timeframe": "1D",
        "status": "completed",
    })
    store.save_hits("cpj_normal", [_hit("RELIANCE")])
    calls = []

    def _df(symbol, timeframe, **kwargs):
        calls.append((symbol, timeframe))
        return _make_df(80)

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _df)
    cp_api._chart_neg_cache.clear()

    chart = cp_client.get("/api/chart-patterns/symbol/RELIANCE/chart", params={"timeframe": "1D", "limit": 50})
    assert chart.status_code == 200
    body = chart.json()
    assert body["symbol"] == "RELIANCE"
    assert len(body["candles"]) == 50
    assert body["candles"][0]["t"] and "o" in body["candles"][0]
    assert "error" not in body and "note" not in body
    assert set(body) - {"expected_as_of"} == {
        "symbol", "timeframe", "candles", "overlays",
        "as_of", "stale", "detection_as_of", "hits", "close_bar_date",
        "indicators", "sr_zones", "data_source", "market_open",
        "lookback_bars", "bars_returned", "lookback_shortfall",
    }
    _assert_chart_extras(body)
    assert body["hits"][0]["pattern_id"] == "falling_wedge"
    assert body["hits"][0]["source"] == "stored"
    # Every click re-fetches (successful results are not negative-cached).
    again = cp_client.get("/api/chart-patterns/symbol/RELIANCE/chart", params={"timeframe": "1D", "limit": 50})
    assert again.status_code == 200
    assert calls == [("RELIANCE", "1D"), ("RELIANCE", "1D")]


# ---------------------------------------------------------------------------
# Symbol chart fetch: stale disk-cache fallback on upstream failure.
#
# When the upstream fetch times out / errors / returns nothing, the endpoint
# serves the default live-edge disk cache entry (a completed-session frame)
# marked cached/stale with as_of pinned to the frame's last session — never
# as current data, and only for the live-edge file the fetch itself uses.
# ---------------------------------------------------------------------------


def _disk_cache_variant() -> str:
    return f"lb{config.READ_LOOKBACK_BARS}"


def test_symbol_chart_fetch_timeout_stale_fallback_returns_cached_frame(
    cp_client, monkeypatch, tmp_path, caplog,
):
    """Timeout + a live-edge disk frame → 200 with the cached candles marked
    stale/cached and as_of = the frame's last session; never passed off as
    current, and the wait stays bounded by the timeout."""
    store.save_hits("cpj_stale_to", [_hit("POWERMECH")])
    df = _make_df(80)
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    _seed_live_edge_disk_cache("POWERMECH", "1D", df, variant=_disk_cache_variant())
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _hanging_fetch)
    monkeypatch.setattr(cp_api, "_CHART_FETCH_TIMEOUT_SEC", 0.2)
    cp_api._chart_neg_cache.clear()
    expected_as_of = cp_api.candles.frame_last_date(df)

    with caplog.at_level(logging.INFO, logger="api.chart_patterns"):
        started = _time.monotonic()
        chart = cp_client.get(
            "/api/chart-patterns/symbol/POWERMECH/chart",
            params={"timeframe": "1D", "detect_patterns": 1},
        )
        elapsed = _time.monotonic() - started

    assert chart.status_code == 200
    body = chart.json()
    assert body["symbol"] == "POWERMECH" and body["timeframe"] == "1D"
    assert body["cached"] is True and body["stale"] is True
    assert body["as_of"] == expected_as_of
    assert body["detection_as_of"] == expected_as_of
    assert "served last cached frame" in body["note"]
    assert "timed out" in body["note"]
    assert "error" not in body
    assert len(body["candles"]) == 80
    assert body["candles"][-1]["c"] == pytest.approx(float(df["close"].iloc[-1]))
    assert body["overlays"] == []
    _assert_chart_extras(body)
    assert elapsed < 5, f"fetch was not bounded: {elapsed:.1f}s"
    joined = [rec.getMessage() for rec in caplog.records]
    assert any("chart_fetch" in m and "stale_fallback=true" in m for m in joined), joined
    # A stale serve is a data serve, not an empty result: must not neg-cache.
    assert cp_api._chart_neg_cache == {}


def test_symbol_chart_fetch_timeout_no_cache_stays_empty(cp_client, monkeypatch, tmp_path, caplog):
    """Timeout + no disk frame → the current ``error:"fetch_timeout"`` empty
    response, logged with stale_fallback=false."""
    store.save_hits("cpj_stale_miss", [_hit("POWERMECH")])
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)  # empty: no cache
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _hanging_fetch)
    monkeypatch.setattr(cp_api, "_CHART_FETCH_TIMEOUT_SEC", 0.2)
    cp_api._chart_neg_cache.clear()

    with caplog.at_level(logging.INFO, logger="api.chart_patterns"):
        chart = cp_client.get(
            "/api/chart-patterns/symbol/POWERMECH/chart",
            params={"timeframe": "1D"},
        )

    assert chart.status_code == 200
    body = chart.json()
    assert body["candles"] == []
    assert body["error"] == "fetch_timeout"
    assert "stale" not in body and "cached" not in body
    joined = [rec.getMessage() for rec in caplog.records]
    assert any("chart_fetch" in m and "stale_fallback=false" in m for m in joined), joined


def test_symbol_chart_fetch_error_stale_fallback_returns_cached_frame(
    cp_client, monkeypatch, tmp_path,
):
    """A transient upstream exception also falls back to the cached frame, and
    — like the empty response — is not negative-cached, so the next click
    retries upstream (and serves stale again while it fails)."""
    store.save_hits("cpj_stale_err", [_hit("POWERMECH")])
    df = _make_df(60)
    calls = []

    def _boom(symbol, timeframe, **kwargs):
        calls.append(1)
        raise RuntimeError("Temporary failure in name resolution")

    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    _seed_live_edge_disk_cache("POWERMECH", "1D", df, variant=_disk_cache_variant())
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _boom)
    cp_api._chart_neg_cache.clear()

    for _ in range(2):
        resp = cp_client.get("/api/chart-patterns/symbol/POWERMECH/chart", params={"timeframe": "1D"})
        assert resp.status_code == 200
        body = resp.json()
        assert body["stale"] is True and body["cached"] is True
        assert body["as_of"] == cp_api.candles.frame_last_date(df)
        assert "served last cached frame" in body["note"]
        assert len(body["candles"]) == 60
    # Two clicks x (attempt + one bounded retry) — the stale serve never
    # suppresses the retry of a fast failure.
    assert len(calls) == 4, "stale fallback must not suppress the retry"


def test_symbol_chart_empty_result_stale_fallback_returns_cached_frame(
    cp_client, monkeypatch, tmp_path,
):
    """An empty upstream frame falls back to the cached frame and is not
    negative-cached (the neg cache is for genuinely empty answers)."""
    store.save_hits("cpj_stale_nd", [_hit("POWERMECH")])
    df = _make_df(50)
    calls = []

    def _empty(symbol, timeframe, **kwargs):
        calls.append((symbol, timeframe))
        return None

    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    _seed_live_edge_disk_cache("POWERMECH", "1D", df, variant=_disk_cache_variant())
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _empty)
    cp_api._chart_neg_cache.clear()

    for _ in range(2):
        resp = cp_client.get("/api/chart-patterns/symbol/POWERMECH/chart", params={"timeframe": "1D"})
        assert resp.status_code == 200
        body = resp.json()
        assert body["stale"] is True
        assert len(body["candles"]) == 50
    assert calls == [("POWERMECH", "1D"), ("POWERMECH", "1D")]
    assert cp_api._chart_neg_cache == {}


def test_symbol_chart_stale_fallback_ignores_historical_namespace(
    cp_client, monkeypatch, tmp_path,
):
    """A frame cached only under an as-of/historical namespace is a different
    session window — it must never be served for the live-edge request, even
    on upstream timeout (no cross-session fallback)."""
    store.save_hits("cpj_stale_xs", [_hit("POWERMECH")])
    df = _make_df(70)
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    historical = cp_api.candles._cache_path(
        "1D", "POWERMECH", "2026-01-14", variant=_disk_cache_variant(),
    )
    historical.parent.mkdir(parents=True, exist_ok=True)
    with open(historical, "wb") as f:
        pickle.dump(df, f)

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _hanging_fetch)
    monkeypatch.setattr(cp_api, "_CHART_FETCH_TIMEOUT_SEC", 0.2)
    cp_api._chart_neg_cache.clear()

    chart = cp_client.get(
        "/api/chart-patterns/symbol/POWERMECH/chart",
        params={"timeframe": "1D"},
    )

    assert chart.status_code == 200
    body = chart.json()
    assert body["candles"] == []
    assert body["error"] == "fetch_timeout"
    assert "stale" not in body and "cached" not in body


# ---------------------------------------------------------------------------
# Symbol chart fetch: stale-first serving + pattern-hit cache.
#
# Live requests check the default live-edge disk cache before the network and
# serve a session-current frame marked cached/stale (with as_of) while a
# background refresh rewrites the cache. Pattern detections/trend lines are
# cached per (symbol, timeframe, IST session) for ~5 minutes.
# ---------------------------------------------------------------------------


def _make_df_session_current(n: int = 80, end: str = "2026-11-09") -> pd.DataFrame:
    idx = pd.date_range(end=pd.Timestamp(end, tz="UTC"), periods=n, freq="D")
    base = np.linspace(100.0, 130.0, n)
    return pd.DataFrame(
        {"open": base, "high": base + 1.0, "low": base - 1.0, "close": base, "volume": 1000.0},
        index=idx,
    )


def _kick_spy(monkeypatch) -> list:
    calls: list = []
    monkeypatch.setattr(
        cp_api, "_kick_stale_first_refresh",
        lambda symbol, timeframe, lb: calls.append((symbol, timeframe, lb)) or True,
    )
    return calls


def _no_intraday_tape(monkeypatch) -> None:
    """No 1-minute tape → no today bar, so the served series ends on its frame.

    Without this the live market data appends today's bar and these tests assert
    lags that the displayed series no longer has.
    """
    from types import SimpleNamespace

    monkeypatch.setattr(
        "market_data.market_data.get_api_client",
        lambda: SimpleNamespace(fetch_intraday_data_v3=lambda **kwargs: pd.DataFrame()),
    )
    cp_api.candles._PARTIAL_CACHE.clear()


def _pin_last_completed_session(monkeypatch, day: str = "2026-11-09"):
    from datetime import date as _date

    year, month, dom = (int(p) for p in day.split("-"))
    monkeypatch.setattr(
        cp_api.candles, "_last_completed_session", lambda now=None: _date(year, month, dom)
    )


def _freeze_chart_now(monkeypatch, day: str = "2026-11-09", hh: int = 10, mm: int = 30):
    from datetime import datetime as _dt

    from trading.timezone import IST

    year, month, dom = (int(p) for p in day.split("-"))
    monkeypatch.setattr(
        cp_api, "_chart_now_ist",
        lambda: _dt(year, month, dom, hh, mm, tzinfo=IST),
    )


def _open_market_tail_fails(monkeypatch, message: str = "tail down"):
    """Open-market stale-first path whose live tail provider always fails."""
    monkeypatch.setattr(cp_api, "_india_market_open", lambda *a, **k: True)

    def _fail(*args, **kwargs):
        raise RuntimeError(message)

    monkeypatch.setattr(cp_api, "fetch_live_tail", _fail)


def test_symbol_chart_stale_first_serves_cached_frame_immediately(
    cp_client, monkeypatch, tmp_path,
):
    """Session-current disk frame → instant 200, no network call, cached flags
    with as_of, a background refresh is kicked, and the pattern engine is
    consulted only once (hits cached for the rest of the session TTL).

    The served frame already ends on the last completed session, so the chart is
    ``cached`` but **not** stale — ``stale`` tracks the displayed bar."""
    from types import SimpleNamespace

    store.save_hits("cpj_sf_hit", [_hit("POWERMECH")])
    df = _make_df_session_current(80)
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    _seed_live_edge_disk_cache("POWERMECH", "1D", df, variant=_disk_cache_variant())
    _pin_last_completed_session(monkeypatch, "2026-11-09")
    fetch_calls: list = []

    def _recorder(symbol, timeframe, **kwargs):
        fetch_calls.append((symbol, timeframe))
        return _make_df_session_current(80)

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _recorder)
    kicks = _kick_spy(monkeypatch)
    engine_calls: list = []

    def fake_detect(df_, timeframe, symbol):
        engine_calls.append(1)
        return [_live_hit(symbol)]

    monkeypatch.setattr(cp_api, "engine_mod", SimpleNamespace(detect_patterns=fake_detect))

    started = _time.monotonic()
    chart = cp_client.get(
        "/api/chart-patterns/symbol/POWERMECH/chart",
        params={"timeframe": "1D", "detect_patterns": 1},
    )
    elapsed = _time.monotonic() - started

    assert chart.status_code == 200
    body = chart.json()
    assert body["cached"] is True and body["stale"] is False
    assert body["as_of"] == "2026-11-09"
    assert body["detection_as_of"] == "2026-11-09"
    assert body["data_source"] == "cache"
    assert body["market_open"] is False
    assert body["refreshing"] is False
    assert "expected_as_of" not in body
    assert "served cached frame" in body["note"] and "market closed" in body["note"]
    assert "error" not in body
    assert len(body["candles"]) == 80
    _assert_chart_extras(body)
    assert fetch_calls == [], "stale-first must not touch the network"
    assert kicks == [], "a closed market serves the cache without a refresh"
    assert body["hits"] and body["hits"][0]["pattern_id"] == "double_bottom"
    assert len(engine_calls) == 1
    assert elapsed < 2.0, f"stale-first was not instant: {elapsed:.1f}s"

    again = cp_client.get(
        "/api/chart-patterns/symbol/POWERMECH/chart",
        params={"timeframe": "1D", "detect_patterns": 1},
    )
    assert again.status_code == 200
    assert again.json()["hits"] == body["hits"]
    assert len(engine_calls) == 1, "second call must be served from the pattern-hit cache"
    assert fetch_calls == []
    assert len(kicks) == 0


def test_symbol_chart_stale_first_miss_uses_network_path(cp_client, monkeypatch, tmp_path):
    """No disk frame (or a frame from an older session) → the normal network
    path runs unchanged: no cached/stale fields, fetch called, no refresh kick."""
    store.save_hits("cpj_sf_miss", [_hit("POWERMECH")])
    df = _make_df(80)  # 2026-01 window: not session-current
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    _seed_live_edge_disk_cache("POWERMECH", "1D", df, variant=_disk_cache_variant())
    _pin_last_completed_session(monkeypatch, "2026-11-09")
    fetch_calls: list = []

    def _recorder(symbol, timeframe, **kwargs):
        fetch_calls.append((symbol, timeframe))
        return _make_df_session_current(80)

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _recorder)
    kicks = _kick_spy(monkeypatch)

    chart = cp_client.get(
        "/api/chart-patterns/symbol/POWERMECH/chart",
        params={"timeframe": "1D"},
    )
    assert chart.status_code == 200
    body = chart.json()
    assert "cached" not in body
    assert {"as_of", "stale", "detection_as_of"} <= set(body)
    assert fetch_calls == [("POWERMECH", "1D")]
    assert kicks == []


def test_symbol_chart_replay_as_of_skips_stale_first(cp_client, monkeypatch, tmp_path):
    """Replay/as-of requests never take the stale-first path, even when a
    session-current disk frame exists."""
    store.save_hits("cpj_sf_replay", [_hit("POWERMECH")])
    df = _make_df_session_current(80)
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    _seed_live_edge_disk_cache("POWERMECH", "1D", df, variant=_disk_cache_variant())
    _pin_last_completed_session(monkeypatch, "2026-11-09")
    fetch_calls: list = []

    def _recorder(symbol, timeframe, **kwargs):
        fetch_calls.append(kwargs)
        return _make_df_session_current(80)

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _recorder)
    kicks = _kick_spy(monkeypatch)

    chart = cp_client.get(
        "/api/chart-patterns/symbol/POWERMECH/chart",
        params={"timeframe": "1D", "as_of_date": "2026-11-05"},
    )
    assert chart.status_code == 200
    body = chart.json()
    assert "cached" not in body and "stale" not in body
    _assert_chart_extras(body)
    assert kicks == [], "replay must not kick a background refresh"
    assert fetch_calls and fetch_calls[0].get("as_of_date") == "2026-11-05"


def test_symbol_chart_stale_first_intraday_requires_today(cp_client, monkeypatch, tmp_path):
    """An intraday frame whose last bar is not today (IST) is not served
    stale-first; a frame ending today is."""
    store.save_hits("cpj_sf_5m", [_hit("POWERMECH")])
    monkeypatch.setattr(cp_api, "_ist_session_date", lambda: "2026-11-09")
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    yesterday = _make_df_session_current(80, end="2026-11-08")
    _seed_live_edge_disk_cache("POWERMECH", "5m", yesterday, variant=_disk_cache_variant())
    fetch_calls: list = []

    def _recorder(symbol, timeframe, **kwargs):
        fetch_calls.append((symbol, timeframe))
        return _make_df_session_current(80)

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _recorder)
    kicks = _kick_spy(monkeypatch)

    chart = cp_client.get(
        "/api/chart-patterns/symbol/POWERMECH/chart",
        params={"timeframe": "5m"},
    )
    assert chart.status_code == 200
    body = chart.json()
    assert "cached" not in body
    assert {"as_of", "stale", "detection_as_of"} <= set(body)
    assert fetch_calls == [("POWERMECH", "5m")]
    assert kicks == []


def test_symbol_chart_stale_first_intraday_today_frame_served(cp_client, monkeypatch, tmp_path):
    store.save_hits("cpj_sf_5m_hit", [_hit("POWERMECH")])
    monkeypatch.setattr(cp_api, "_ist_session_date", lambda: "2026-11-09")
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    today = _make_df_session_current(80, end="2026-11-09")
    _seed_live_edge_disk_cache("POWERMECH", "5m", today, variant=_disk_cache_variant())
    fetch_calls: list = []

    def _recorder(symbol, timeframe, **kwargs):
        fetch_calls.append((symbol, timeframe))
        return _make_df_session_current(80, end="2026-11-09")

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _recorder)
    kicks = _kick_spy(monkeypatch)

    chart = cp_client.get(
        "/api/chart-patterns/symbol/POWERMECH/chart",
        params={"timeframe": "5m"},
    )
    assert chart.status_code == 200
    body = chart.json()
    assert body["cached"] is True and body["stale"] is True
    assert body["as_of"] == "2026-11-09"
    assert fetch_calls == []
    assert kicks == []


def test_symbol_chart_stale_first_uses_lookback_variant(cp_client, monkeypatch, tmp_path):
    """A frame cached under a lb250 variant serves only lookback_bars=250
    requests; the default lookback variant is a separate entry."""
    store.save_hits("cpj_sf_lb", [_hit("POWERMECH")])
    df = _make_df_session_current(80)
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    _seed_live_edge_disk_cache("POWERMECH", "1D", df, variant="lb250")
    _pin_last_completed_session(monkeypatch, "2026-11-09")
    fetch_calls: list = []

    def _recorder(symbol, timeframe, **kwargs):
        fetch_calls.append((symbol, timeframe))
        return _make_df_session_current(80)

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _recorder)
    kicks = _kick_spy(monkeypatch)

    hit = cp_client.get(
        "/api/chart-patterns/symbol/POWERMECH/chart",
        params={"timeframe": "1D", "lookback_bars": 250},
    )
    assert hit.status_code == 200
    assert hit.json()["cached"] is True
    assert hit.json()["stale"] is False, "the frame ends on the last session"
    assert fetch_calls == []
    miss = cp_client.get(
        "/api/chart-patterns/symbol/POWERMECH/chart",
        params={"timeframe": "1D"},
    )
    assert miss.status_code == 200
    assert "cached" not in miss.json()
    assert fetch_calls == [("POWERMECH", "1D")]
    assert len(kicks) == 0


def test_symbol_chart_stale_first_clamps_to_requested_lookback(
    cp_client, monkeypatch, tmp_path,
):
    """The warm-cache serve path returns exactly N bars for lookback_bars=N."""
    store.save_hits("cpj_sf_clamp", [_hit("POWERMECH")])
    df = _make_df_session_current(300)
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    _seed_live_edge_disk_cache("POWERMECH", "1D", df, variant="lb250")
    _pin_last_completed_session(monkeypatch, "2026-11-09")
    fetch_calls: list = []

    def _recorder(symbol, timeframe, **kwargs):
        fetch_calls.append((symbol, timeframe))
        return _make_df_session_current(300)

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _recorder)
    kicks = _kick_spy(monkeypatch)

    chart = cp_client.get(
        "/api/chart-patterns/symbol/POWERMECH/chart",
        params={"timeframe": "1D", "lookback_bars": 250},
    )
    assert chart.status_code == 200
    body = chart.json()
    assert body["cached"] is True
    assert body["data_source"] == "cache"
    assert len(body["candles"]) == 250
    assert fetch_calls == []
    assert kicks == []


def test_symbol_chart_stale_first_oversized_frame_falls_back_to_network(
    cp_client, monkeypatch, tmp_path,
):
    """An on-disk frame bigger than the byte cap is never read by the
    stale-first path."""
    store.save_hits("cpj_sf_big", [_hit("POWERMECH")])
    df = _make_df_session_current(80)
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    _seed_live_edge_disk_cache("POWERMECH", "1D", df, variant=_disk_cache_variant())
    _pin_last_completed_session(monkeypatch, "2026-11-09")
    monkeypatch.setattr(cp_api, "_STALE_FIRST_MAX_BYTES", 10)
    fetch_calls: list = []

    def _recorder(symbol, timeframe, **kwargs):
        fetch_calls.append((symbol, timeframe))
        return _make_df_session_current(80)

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _recorder)
    kicks = _kick_spy(monkeypatch)

    chart = cp_client.get(
        "/api/chart-patterns/symbol/POWERMECH/chart",
        params={"timeframe": "1D"},
    )
    assert chart.status_code == 200
    body = chart.json()
    assert "cached" not in body
    assert {"as_of", "stale", "detection_as_of"} <= set(body)
    assert fetch_calls == [("POWERMECH", "1D")]
    assert kicks == []


def test_symbol_chart_stale_first_takes_precedence_over_neg_cache(
    cp_client, monkeypatch, tmp_path,
):
    """A session-current frame is served even if an empty result was negative
    cached earlier — real (stale) data beats an empty answer."""
    store.save_hits("cpj_sf_neg", [_hit("POWERMECH")])
    df = _make_df_session_current(80)
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    _seed_live_edge_disk_cache("POWERMECH", "1D", df, variant=_disk_cache_variant())
    _pin_last_completed_session(monkeypatch, "2026-11-09")
    cp_api._chart_neg_cache_put(
        "POWERMECH", "1D", cp_api._ist_session_date(),
        {"symbol": "POWERMECH", "timeframe": "1D", "candles": [],
         "overlays": [], "error": "no_data", "note": "cached empty"},
    )
    fetch_calls: list = []

    def _recorder(symbol, timeframe, **kwargs):
        fetch_calls.append((symbol, timeframe))
        return _make_df_session_current(80)

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _recorder)
    _kick_spy(monkeypatch)

    chart = cp_client.get(
        "/api/chart-patterns/symbol/POWERMECH/chart",
        params={"timeframe": "1D"},
    )
    assert chart.status_code == 200
    body = chart.json()
    assert body["cached"] is True and body["stale"] is False
    assert body["as_of"] == "2026-11-09"
    assert len(body["candles"]) == 80
    assert fetch_calls == []


def _daily_df_business_days(start: str, end: str, base: float = 100.0) -> pd.DataFrame:
    idx = pd.date_range(start, end, freq="B", tz="UTC")
    close = np.arange(len(idx), dtype=float) + base
    return pd.DataFrame(
        {"open": close, "high": close + 1.0, "low": close - 1.0, "close": close, "volume": 1000.0},
        index=idx,
    )


def test_symbol_chart_1w_stale_first_resamples_daily_cache(cp_client, monkeypatch, tmp_path):
    """No exact 1W cache: the default 1D cache is resampled locally (W-FRI),
    served cached/stale with as_of, no network fetch, background refresh kicked."""
    store.save_hits("cpj_1w_res", [_hit("POWERMECH")])
    df = _daily_df_business_days("2026-10-01", "2026-10-09")
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    _seed_live_edge_disk_cache("POWERMECH", "1D", df)  # default 1D entry, no 1W cache
    _pin_last_completed_session(monkeypatch, "2026-10-09")
    monkeypatch.setattr(cp_api, "_ist_session_date", lambda: "2026-10-09")
    fetch_calls: list = []

    def _recorder(symbol, timeframe, **kwargs):
        fetch_calls.append((symbol, timeframe))
        raise AssertionError("stale-first resample must not call fetch_for_timeframe")

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _recorder)
    kicks = _kick_spy(monkeypatch)

    chart = cp_client.get(
        "/api/chart-patterns/symbol/POWERMECH/chart", params={"timeframe": "1W"}
    )
    assert chart.status_code == 200
    body = chart.json()
    assert body["cached"] is True and body["stale"] is False
    assert body["as_of"] == "2026-10-09"
    assert fetch_calls == [], "resample serve must not touch the network"
    assert kicks == []
    candles = body["candles"]
    assert len(candles) == 2  # weeks ending Fri Oct 2 and Fri Oct 9
    assert candles[0]["o"] == 100.0 and candles[0]["h"] == 102.0
    assert candles[0]["l"] == 99.0 and candles[0]["c"] == 101.0 and candles[0]["v"] == 2000.0
    assert candles[1]["o"] == 102.0 and candles[1]["c"] == 106.0
    assert candles[1]["h"] == 107.0 and candles[1]["l"] == 101.0 and candles[1]["v"] == 5000.0


def test_symbol_chart_1w_exact_cache_takes_precedence_over_resample(
    cp_client, monkeypatch, tmp_path,
):
    """A fresh exact 1W cache is served as-is; the 1D resample fallback only
    runs when no exact 1W/1M cache exists."""
    store.save_hits("cpj_1w_exact", [_hit("POWERMECH")])
    df = _daily_df_business_days("2026-10-01", "2026-10-09")
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    _seed_live_edge_disk_cache("POWERMECH", "1D", df)
    _seed_live_edge_disk_cache("POWERMECH", "1W", df)  # exact 1W entry, session-current
    _pin_last_completed_session(monkeypatch, "2026-10-09")
    monkeypatch.setattr(cp_api, "_ist_session_date", lambda: "2026-10-09")
    fetch_calls: list = []

    def _recorder(symbol, timeframe, **kwargs):
        fetch_calls.append((symbol, timeframe))
        raise AssertionError("no fetch when an exact cache is served")

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _recorder)
    kicks = _kick_spy(monkeypatch)

    chart = cp_client.get(
        "/api/chart-patterns/symbol/POWERMECH/chart", params={"timeframe": "1W"}
    )
    assert chart.status_code == 200
    body = chart.json()
    assert body["cached"] is True and body["stale"] is False
    assert body["as_of"] == "2026-10-09"
    assert len(body["candles"]) == len(df)  # exact cache served un-resampled
    assert fetch_calls == []


def test_symbol_chart_1w_no_daily_cache_uses_network(cp_client, monkeypatch, tmp_path):
    """No 1D cache at all: the resample fallback has nothing to read, so the
    normal (bounded) network path runs for 1W."""
    store.save_hits("cpj_1w_net", [_hit("POWERMECH")])
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    _pin_last_completed_session(monkeypatch, "2026-10-09")
    monkeypatch.setattr(cp_api, "_ist_session_date", lambda: "2026-10-09")
    cp_api._chart_neg_cache.clear()
    fetch_calls: list = []

    def _recorder(symbol, timeframe, **kwargs):
        fetch_calls.append((symbol, timeframe))
        return _daily_df_business_days("2026-10-01", "2026-10-09")

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _recorder)
    kicks = _kick_spy(monkeypatch)

    chart = cp_client.get(
        "/api/chart-patterns/symbol/POWERMECH/chart", params={"timeframe": "1W"}
    )
    assert chart.status_code == 200
    body = chart.json()
    assert "cached" not in body
    assert {"as_of", "stale", "detection_as_of"} <= set(body)
    assert fetch_calls == [("POWERMECH", "1W")], "no 1D cache -> network fetch for 1W"
    assert kicks == []
    assert len(body["candles"]) == 7


@pytest.mark.parametrize(
    "timeframe,label",
    [("1W", "2026-10-02"), ("1M", "2026-09-30")],
)
def test_symbol_chart_period_exact_cache_served_on_wednesday(
    timeframe, label, cp_client, monkeypatch, tmp_path,
):
    """A warm weekly/monthly cache is valid before the next period label:
    on Wednesday it still covers the last completed week/month, so it is served
    exactly instead of falling back to the daily resample."""
    store.save_hits("cpj_period_warm", [_hit("POWERMECH")])
    df = _make_df_session_current(80, end=label)
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    _seed_live_edge_disk_cache("POWERMECH", timeframe, df)
    _pin_last_completed_session(monkeypatch, "2026-10-07")
    monkeypatch.setattr(cp_api, "_ist_session_date", lambda: "2026-10-07")

    def _no_fetch(symbol, tf, **kwargs):
        raise AssertionError("a covering exact cache must not fetch or resample")

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _no_fetch)
    kicks = _kick_spy(monkeypatch)

    chart = cp_client.get(
        "/api/chart-patterns/symbol/POWERMECH/chart", params={"timeframe": timeframe}
    )
    assert chart.status_code == 200
    body = chart.json()
    assert body["cached"] is True
    assert body["as_of"] == label
    assert len(body["candles"]) == len(df), "exact cache served un-resampled"
    assert kicks == [], "a closed market serves the cache without a refresh"


@pytest.mark.parametrize(
    "timeframe,label",
    [("1W", "2026-10-09"), ("1M", "2026-10-31")],
)
def test_stale_first_period_cache_with_future_label_rejected(
    timeframe, label, monkeypatch, tmp_path,
):
    """A bar labelled in the still-open period (this Friday / this month-end)
    must not be served as a completed weekly/monthly candle."""
    df = _make_df_session_current(80, end=label)
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    _seed_live_edge_disk_cache("POWERMECH", timeframe, df)
    _pin_last_completed_session(monkeypatch, "2026-10-07")

    assert cp_api._stale_first_frame("POWERMECH", timeframe, None) is None


def test_stale_first_period_cache_within_staleness_tolerance_served(
    monkeypatch, tmp_path,
):
    """A label at most MAX_STALE_DAYS behind the last completed period is kept;
    a full period behind is refused so the caller falls through to the network."""
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    _pin_last_completed_session(monkeypatch, "2026-10-07")

    fresh_enough = _make_df_session_current(80, end="2026-10-01")  # expected Fri 10/02
    _seed_live_edge_disk_cache("POWERMECH", "1W", fresh_enough)
    result = cp_api._stale_first_frame("POWERMECH", "1W", None)
    assert result is not None
    assert result[1] == "2026-10-01"

    _seed_live_edge_disk_cache(
        "POWERMECH", "1W", _make_df_session_current(80, end="2026-09-24")
    )
    assert cp_api._stale_first_frame("POWERMECH", "1W", None) is None


@pytest.mark.parametrize("lcs", ["2026-10-30", "2026-11-02"])
def test_stale_first_monthly_cache_accepts_month_end_label(
    lcs, monkeypatch, tmp_path,
):
    """Monthly provider bars label the calendar month end (Sat 2026-10-31),
    which can be after the last trading session but still closes the month."""
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    _seed_live_edge_disk_cache(
        "POWERMECH", "1M", _make_df_session_current(80, end="2026-10-31")
    )
    _pin_last_completed_session(monkeypatch, lcs)

    result = cp_api._stale_first_frame("POWERMECH", "1M", None)
    assert result is not None
    assert result[1] == "2026-10-31"

    _seed_live_edge_disk_cache(
        "POWERMECH", "1M", _make_df_session_current(80, end="2026-11-30")
    )
    assert cp_api._stale_first_frame("POWERMECH", "1M", None) is None


@pytest.mark.parametrize(
    "timeframe,expected_last",
    [("1W", "2026-10-02"), ("1M", "2026-09-30")],
)
def test_stale_first_resampled_daily_drops_incomplete_current_period(
    timeframe, expected_last, monkeypatch, tmp_path,
):
    """A Wednesday daily frame must not emit a Friday/month-end candle newer
    than the data. The partial current period is dropped."""
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    df = _daily_df_business_days("2026-08-03", "2026-10-07")  # Wed end
    _seed_live_edge_disk_cache("POWERMECH", "1D", df)
    _pin_last_completed_session(monkeypatch, "2026-10-07")

    result = cp_api._stale_first_resampled_daily("POWERMECH", timeframe)
    assert result is not None
    out, as_of, _, path = result
    assert as_of == "2026-10-07"
    assert path == cp_api.candles._cache_path("1D", "POWERMECH", None)

    dates = cp_api._ist_session_dates(out.index)
    assert dates, "completed periods must remain"
    assert all(stamp <= as_of for stamp in dates)
    assert max(dates) <= as_of
    assert dates[-1] == expected_last


@pytest.mark.parametrize(
    "timeframe,expected_last",
    [("1W", "2026-10-02"), ("1M", "2026-09-30")],
)
def test_symbol_chart_weekly_monthly_on_wednesday_has_no_future_candle(
    timeframe, expected_last, cp_client, monkeypatch, tmp_path,
):
    """The wire payload never carries a candle stamped after the source data."""
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    df = _daily_df_business_days("2026-08-03", "2026-10-07")
    _seed_live_edge_disk_cache("POWERMECH", "1D", df)
    _pin_last_completed_session(monkeypatch, "2026-10-07")
    monkeypatch.setattr(cp_api, "_ist_session_date", lambda: "2026-10-07")
    _kick_spy(monkeypatch)

    def _no_fetch(symbol, timeframe, **kwargs):
        raise AssertionError("stale-first resample must not fetch")

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _no_fetch)

    chart = cp_client.get(
        "/api/chart-patterns/symbol/POWERMECH/chart",
        params={"timeframe": timeframe},
    )
    assert chart.status_code == 200
    candles = chart.json()["candles"]
    dates = [
        pd.Timestamp(candle["t"]).tz_convert("Asia/Kolkata").date().isoformat()
        for candle in candles
    ]
    assert dates, "resampled chart should serve completed periods"
    assert all(stamp <= "2026-10-07" for stamp in dates)
    assert dates[-1] == expected_last


def test_pattern_hit_cache_hit_skips_engine_and_detector(cp_client, monkeypatch):
    """detect_patterns=1 caches hits/trend lines for the session: repeat
    calls neither re-run the engine nor the trendline detector."""
    from types import SimpleNamespace

    store.save_hits("cpj_patcache", [_hit("IRCON")])
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: _make_df(80))
    engine_calls: list = []

    def fake_detect(df_, timeframe, symbol):
        engine_calls.append(1)
        return [_live_hit(symbol)]

    monkeypatch.setattr(cp_api, "engine_mod", SimpleNamespace(detect_patterns=fake_detect))

    first = cp_client.get(
        "/api/chart-patterns/symbol/IRCON/chart",
        params={"timeframe": "1D", "detect_patterns": 1},
    )
    second = cp_client.get(
        "/api/chart-patterns/symbol/IRCON/chart",
        params={"timeframe": "1D", "detect_patterns": 1},
    )
    assert first.status_code == second.status_code == 200
    assert first.json()["hits"] == second.json()["hits"]
    assert len(engine_calls) == 1


def test_pattern_hit_cache_keyed_by_session(cp_client, monkeypatch):
    """Pattern entries never apply across IST sessions."""
    from types import SimpleNamespace

    store.save_hits("cpj_patsess", [_hit("IRCON")])
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: _make_df(80))
    sessions = {"cur": "2026-11-09"}
    monkeypatch.setattr(cp_api, "_ist_session_date", lambda: sessions["cur"])
    engine_calls: list = []

    def fake_detect(df_, timeframe, symbol):
        engine_calls.append(1)
        return [_live_hit(symbol)]

    monkeypatch.setattr(cp_api, "engine_mod", SimpleNamespace(detect_patterns=fake_detect))

    cp_client.get(
        "/api/chart-patterns/symbol/IRCON/chart",
        params={"timeframe": "1D", "detect_patterns": 1},
    )
    assert len(engine_calls) == 1
    sessions["cur"] = "2026-11-10"
    cp_client.get(
        "/api/chart-patterns/symbol/IRCON/chart",
        params={"timeframe": "1D", "detect_patterns": 1},
    )
    assert len(engine_calls) == 2, "a new session must recompute"
    # The original session's entry is still valid within its TTL.
    sessions["cur"] = "2026-11-09"
    cp_client.get(
        "/api/chart-patterns/symbol/IRCON/chart",
        params={"timeframe": "1D", "detect_patterns": 1},
    )
    assert len(engine_calls) == 2


def test_symbol_chart_stale_first_serves_one_session_behind(
    cp_client, monkeypatch, tmp_path,
):
    """After the close a frame behind the last completed session is no longer
    served stale-first: it is repaired on the network path. The freshness fields
    still describe the lagging frame the fetch returned."""
    df = _make_df_session_current(80, end="2026-11-08")
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    _seed_live_edge_disk_cache("POWERMECH", "1D", df, variant=_disk_cache_variant())
    _pin_last_completed_session(monkeypatch, "2026-11-09")
    _no_intraday_tape(monkeypatch)
    fetch_calls: list = []

    def _recorder(symbol, timeframe, **kwargs):
        fetch_calls.append((symbol, timeframe))
        return df

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _recorder)
    _kick_spy(monkeypatch)

    chart = cp_client.get(
        "/api/chart-patterns/symbol/POWERMECH/chart",
        params={"timeframe": "1D", "detect_patterns": 0},
    )

    assert chart.status_code == 200
    body = chart.json()
    assert "cached" not in body
    assert body["data_source"] == "provider"
    assert body["stale"] is True
    assert body["as_of"] == "2026-11-08"
    assert body["detection_as_of"] == "2026-11-08"
    assert body["expected_as_of"] == "2026-11-09"
    assert fetch_calls == [("POWERMECH", "1D")]


def test_kick_stale_first_refresh_refetches_with_force_refresh(cp_client, monkeypatch):
    """The background refresh bypasses the disk cache and fetches today's bar
    for 1D; the synthetic bar is still not written to the disk cache (the write
    happens before the append inside fetch_for_timeframe)."""
    calls: list = []

    def _recorder(symbol, timeframe, **kwargs):
        calls.append({"symbol": symbol, "timeframe": timeframe, **kwargs})
        return _make_df(10)

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _recorder)

    class _SyncThread:
        def __init__(self, target, name=None, daemon=None):
            self._target = target

        def start(self):
            self._target()

    import types as _types

    monkeypatch.setattr(cp_api, "threading", _types.SimpleNamespace(Thread=_SyncThread))
    ok = cp_api._kick_stale_first_refresh("powermech", "1D", 500)
    assert ok is True
    assert calls == [{
        "symbol": "POWERMECH", "timeframe": "1D",
        "lookback_bars": 500, "include_partial_today": True, "force_refresh": True,
    }]
    assert cp_api._refresh_inflight == set()


def test_kick_stale_first_refresh_dedupes_inflight(cp_client):
    cp_api._refresh_inflight.add(("POWERMECH", "1D"))
    try:
        assert cp_api._kick_stale_first_refresh("POWERMECH", "1D", 500) is False
    finally:
        cp_api._clear_chart_caches()


def test_kick_stale_first_refresh_retries_then_gives_up(cp_client, monkeypatch):
    """A failing refresh retries with bounded backoff, then gives up without
    crashing and without leaving the pair stuck in-flight."""
    calls = []

    def _boom(symbol, timeframe, **kwargs):
        calls.append(1)
        raise RuntimeError("feed down")

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _boom)
    monkeypatch.setattr(cp_api._time, "sleep", lambda _s: None)  # bounded backoff must not sleep in tests

    import types as _types

    class _SyncThread:
        def __init__(self, target, name=None, daemon=None):
            self._target = target

        def start(self):
            self._target()

    monkeypatch.setattr(cp_api, "threading", _types.SimpleNamespace(Thread=_SyncThread))
    ok = cp_api._kick_stale_first_refresh("POWERMECH", "5m", None)
    assert ok is True
    assert len(calls) == cp_api._MAX_REFRESH_ATTEMPTS, "refresh must retry, not fail once"
    assert cp_api._refresh_inflight == set()


# ---------------------------------------------------------------------------
# Background refresh: success updates cache/meta and as_of advances;
# failure keeps the stale frame with retry; max-staleness refuses old frames;
# no duplicate refresh storms.
# ---------------------------------------------------------------------------


def _sync_threading(monkeypatch):
    """Make threading.Thread run targets synchronously (deterministic refresh)."""
    import types as _types

    class _SyncThread:
        def __init__(self, target, name=None, daemon=None):
            self._target = target

        def start(self):
            self._target()

    monkeypatch.setattr(cp_api.threading, "Thread", _SyncThread)


def _seed_stale_cache(candles_mod, tmp_path, symbol, as_of, session_pin=None, variant=None):
    """Write a 1D live-edge cache entry ending on ``as_of`` with an old ts."""
    path = candles_mod._cache_path("1D", symbol, variant=variant)
    df = _make_df_session_current(80, end=as_of)
    candles_mod._write_cached(path, df, is_today=True, session_pin=session_pin or as_of)
    return path, df


def test_refresh_success_updates_cache_and_meta(cp_client, monkeypatch, tmp_path):
    """A successful background refresh rewrites the disk cache + .meta with the
    fresh frame's session so the served as_of advances."""
    import market_data.market_data as md
    from chart_patterns import candles

    monkeypatch.setattr(candles, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(candles, "_is_today", lambda *a, **k: True)
    _pin_last_completed_session(monkeypatch, "2026-11-09")
    fresh = _make_df_session_current(500, end="2026-11-09")
    monkeypatch.setattr(
        md, "fetch_candles_for_timeframe",
        lambda symbol, timeframe, **kwargs: fresh,
    )
    # The refresh is kicked with lookback_bars=500 -> lb500 variant cache path.
    path, _stale = _seed_stale_cache(candles, tmp_path, "POWERMECH", "2026-11-08", variant="lb500")
    old_meta_ts = json.loads(path.with_suffix(".meta").read_text())["ts"]

    started = []
    class _SyncThread:
        def __init__(self, target, name=None, daemon=None):
            self._target = target
        def start(self):
            started.append(1); self._target()
    import types as _types
    monkeypatch.setattr(cp_api, "threading", _types.SimpleNamespace(Thread=_SyncThread))

    ok = cp_api._kick_stale_first_refresh("POWERMECH", "1D", 500)
    assert ok is True and len(started) == 1
    assert cp_api._refresh_inflight == set()

    meta = json.loads(path.with_suffix(".meta").read_text())
    assert meta["session"] == "2026-11-09", meta
    assert meta["ts"] > old_meta_ts, "meta ts must advance"
    served = candles._read_pickle_any(path)
    assert candles.frame_last_date(served) == "2026-11-09"


def test_stale_first_as_of_advances_after_refresh(cp_client, monkeypatch, tmp_path):
    """End to end: first poll serves the lagging frame (as_of 2026-11-08) with
    expected_as_of=2026-11-09 and no today bar; the background refresh writes
    the fresh frame and the next poll serves as_of=2026-11-09, not stale."""
    import market_data.market_data as md

    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(cp_api.candles, "_is_today", lambda *a, **k: True)
    _pin_last_completed_session(monkeypatch, "2026-11-09")
    _freeze_chart_now(monkeypatch, "2026-11-09", 10, 30)
    _open_market_tail_fails(monkeypatch)
    fresh = _make_df_session_current(500, end="2026-11-09")
    monkeypatch.setattr(
        md, "fetch_candles_for_timeframe",
        lambda symbol, timeframe, **kwargs: fresh,
    )
    _seed_stale_cache(cp_api.candles, tmp_path, "POWERMECH", "2026-11-08")
    _sync_threading(monkeypatch)
    _no_intraday_tape(monkeypatch)

    store.save_hits("cpj_advance", [_hit("POWERMECH")])
    first = cp_client.get("/api/chart-patterns/symbol/POWERMECH/chart", params={"timeframe": "1D"})
    assert first.status_code == 200
    b1 = first.json()
    assert b1["cached"] is True and b1["stale"] is True
    assert b1["as_of"] == "2026-11-08"
    assert b1.get("expected_as_of") == "2026-11-09"
    assert b1["refreshing"] is True
    assert "live tail unavailable" in b1["note"]

    # Once the refresh has written the current frame, a working tail confirms
    # it (no new bar) and the chart is no longer stale.
    monkeypatch.setattr(
        cp_api, "fetch_live_tail",
        lambda symbol, timeframe, cached, **kwargs: SimpleNamespace(
            frame=cached, appended=0, updated=0,
            cache_through=cached.index[-1], latest_bar=cached.index[-1],
            provider_called=True, error=None,
        ),
    )
    second = cp_client.get("/api/chart-patterns/symbol/POWERMECH/chart", params={"timeframe": "1D"})
    assert second.status_code == 200
    b2 = second.json()
    assert b2["as_of"] == "2026-11-09", b2
    assert b2["stale"] is False
    assert "expected_as_of" not in b2


def test_refresh_failure_keeps_stale_with_retry(cp_client, monkeypatch, tmp_path):
    """A failing background refresh retries _MAX_REFRESH_ATTEMPTS times, keeps
    the stale cache, and clears the in-flight marker."""
    import market_data.market_data as md

    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(cp_api.candles, "_is_today", lambda *a, **k: True)
    _pin_last_completed_session(monkeypatch, "2026-11-09")
    _freeze_chart_now(monkeypatch, "2026-11-09", 10, 30)
    _open_market_tail_fails(monkeypatch)
    _seed_stale_cache(cp_api.candles, tmp_path, "POWERMECH", "2026-11-08")
    _no_intraday_tape(monkeypatch)

    calls = []
    def _boom(symbol, timeframe, **kwargs):
        calls.append(1)
        raise RuntimeError("feed down")
    monkeypatch.setattr(md, "fetch_candles_for_timeframe", _boom)
    monkeypatch.setattr(cp_api._time, "sleep", lambda _s: None)
    _sync_threading(monkeypatch)

    store.save_hits("cpj_retry", [_hit("POWERMECH")])
    first = cp_client.get("/api/chart-patterns/symbol/POWERMECH/chart", params={"timeframe": "1D"})
    assert first.status_code == 200
    b1 = first.json()
    assert b1["as_of"] == "2026-11-08"
    assert b1.get("expected_as_of") == "2026-11-09"
    assert len(calls) == cp_api._MAX_REFRESH_ATTEMPTS, "refresh retries on failure"

    # Cache untouched: the next poll still serves the stale frame.
    second = cp_client.get("/api/chart-patterns/symbol/POWERMECH/chart", params={"timeframe": "1D"})
    assert second.status_code == 200
    assert second.json()["as_of"] == "2026-11-08"
    assert len(calls) == 2 * cp_api._MAX_REFRESH_ATTEMPTS


def test_stale_first_too_stale_falls_to_network(cp_client, monkeypatch, tmp_path):
    """A frame older than the max-staleness cap is not served stale-first;
    the request falls through to the normal network path (no refresh kick).
    With the market open, raising the cap makes the same frame eligible again."""
    import market_data.market_data as md

    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(cp_api.candles, "_is_today", lambda *a, **k: True)
    _pin_last_completed_session(monkeypatch, "2026-11-09")
    _no_intraday_tape(monkeypatch)

    fresh = _make_df_session_current(80, end="2026-11-09")
    fetch_calls = []
    monkeypatch.setattr(
        md, "fetch_candles_for_timeframe",
        lambda symbol, timeframe, **kwargs: (fetch_calls.append((symbol, timeframe)), fresh)[1],
    )
    kicks = _kick_spy(monkeypatch)

    # Phase 1: 4 sessions behind, default cap is 3 days -> stale-first refuses,
    # the network fetch serves fresh 2026-11-09 (no cached/stale badge).
    _seed_stale_cache(cp_api.candles, tmp_path, "POWERMECH", "2026-11-05")
    store.save_hits("cpj_stale_refuse", [_hit("POWERMECH")])
    resp = cp_client.get("/api/chart-patterns/symbol/POWERMECH/chart", params={"timeframe": "1D"})
    assert resp.status_code == 200
    body = resp.json()
    assert "cached" not in body
    assert {"as_of", "stale", "detection_as_of"} <= set(body)
    assert "expected_as_of" not in body
    assert fetch_calls == [("POWERMECH", "1D")]
    assert kicks == [], "no refresh kick on the network path"

    # Phase 2: with the market open the cap governs. Raising it makes the same
    # (still-cached) 2026-11-05 frame eligible again; no new network fetch. Seed
    # the lb500 variant too, since _stale_first_frame reads it before the default.
    from types import SimpleNamespace

    _seed_stale_cache(cp_api.candles, tmp_path, "POWERMECH", "2026-11-05")
    _seed_stale_cache(cp_api.candles, tmp_path, "POWERMECH", "2026-11-05", variant="lb500")
    monkeypatch.setattr(cp_api, "_MAX_STALE_DAYS", 10)
    monkeypatch.setattr(cp_api, "_india_market_open", lambda *a, **k: True)
    _freeze_chart_now(monkeypatch, "2026-11-09", 10, 30)
    monkeypatch.setattr(
        cp_api, "fetch_live_tail",
        lambda *a, **k: SimpleNamespace(
            frame=a[2], appended=0, updated=0,
            cache_through=None, latest_bar=None,
            provider_called=False, error=None,
        ),
    )
    again = cp_client.get("/api/chart-patterns/symbol/POWERMECH/chart", params={"timeframe": "1D"})
    b = again.json()
    assert b["cached"] is True and b["stale"] is True
    assert b["as_of"] == "2026-11-05"
    assert b.get("expected_as_of") == "2026-11-09"
    assert b["data_source"] == "cache"
    assert fetch_calls == [("POWERMECH", "1D")]  # stale-first served, no re-fetch


def test_refresh_dedupes_no_storm(cp_client, monkeypatch, tmp_path):
    """Concurrent refresh kicks for the same (symbol, timeframe) do not launch
    duplicate fetches; the second kick is deduped while one is in flight."""
    import market_data.market_data as md
    from chart_patterns import candles

    monkeypatch.setattr(candles, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(candles, "_is_today", lambda *a, **k: True)
    _pin_last_completed_session(monkeypatch, "2026-11-09")
    _open_market_tail_fails(monkeypatch)
    _seed_stale_cache(candles, tmp_path, "POWERMECH", "2026-11-08")

    gate = threading.Event()
    calls = []
    def _slow(symbol, timeframe, **kwargs):
        calls.append(1)
        gate.wait(5)
        return _make_df_session_current(80, end="2026-11-09")
    monkeypatch.setattr(md, "fetch_candles_for_timeframe", _slow)

    store.save_hits("cpj_nostorm", [_hit("POWERMECH")])
    resp = cp_client.get("/api/chart-patterns/symbol/POWERMECH/chart", params={"timeframe": "1D"})
    assert resp.status_code == 200

    deadline = _time.monotonic() + 5
    while _time.monotonic() < deadline and ("POWERMECH", "1D") not in cp_api._refresh_inflight:
        _time.sleep(0.02)
    assert ("POWERMECH", "1D") in cp_api._refresh_inflight, "background refresh did not start"

    assert cp_api._kick_stale_first_refresh("POWERMECH", "1D", 500) is False

    gate.set()
    deadline = _time.monotonic() + 10
    while _time.monotonic() < deadline and len(calls) < 1:
        _time.sleep(0.02)
    assert len(calls) == 1, "no duplicate refresh storm: exactly one fetch"
    deadline = _time.monotonic() + 5
    while _time.monotonic() < deadline and cp_api._refresh_inflight:
        _time.sleep(0.02)
    assert cp_api._refresh_inflight == set()


# --- Setup-state filtering is client-authoritative --------------------------
# The server ignores display_statuses; the client mirrors the pill derivation
# and filters the fetched page so the filter and the card pill always agree.


def test_results_and_summary_ignore_display_statuses(cp_client, test_db_engine):
    store.save_job({
        "job_id": "cpj_display_ignored", "universe": "nifty500", "timeframe": "1D", "status": "completed",
    })
    store.save_hits("cpj_display_ignored", [_hit("A1"), _hit("A2"), _hit("EXT")])

    results = cp_client.get(
        "/api/chart-patterns/results",
        params={"job_id": "cpj_display_ignored", "display_statuses": ["armed"]},
    )
    unfiltered = cp_client.get(
        "/api/chart-patterns/results", params={"job_id": "cpj_display_ignored"},
    )
    summary = cp_client.get(
        "/api/chart-patterns/summary",
        params={"job_id": "cpj_display_ignored", "display_statuses": ["armed"]},
    )

    assert results.status_code == 200
    assert results.json()["total"] == 3
    assert {item["symbol"] for item in results.json()["items"]} == {"A1", "A2", "EXT"}
    assert results.json()["total"] == unfiltered.json()["total"]
    # Ignored server-side, but echoed honestly instead of silently dropped.
    assert results.json()["ignored_filters"] == {"display_statuses": ["armed"]}
    assert unfiltered.json()["ignored_filters"] == {}
    assert summary.status_code == 200
    assert summary.json()["patterns"] == 3
    assert summary.json()["in_view"] == 3
    assert summary.json()["ignored_filters"] == {"display_statuses": ["armed"]}


# ---------------------------------------------------------------------------
# Cycle-2 audit: P2-6 _finalize_item copies, P2-7 /detect, P2-9 symbol
# timeframe, P2-10 jobs list overlay, P2-13 universe/scan validation.
# ---------------------------------------------------------------------------

def test_finalize_item_cache_hit_returns_copied_candles(cp_client):
    cp_api._clear_chart_caches()
    df = _make_df(80)
    item_a = cp_api._finalize_item(
        {"symbol": "AAA"}, df, key=("AAA", "1D"), lookback_bars=None, max_bars=10,
    )
    pristine = [dict(c) for c in item_a["candles"]]
    item_a["candles"][0]["c"] = -999.0

    item_b = cp_api._finalize_item(
        {"symbol": "AAA"}, df, key=("AAA", "1D"), lookback_bars=None, max_bars=10,
    )

    assert item_b["candles"] == pristine
    item_b["candles"][0]["c"] = -111.0
    item_c = cp_api._finalize_item(
        {"symbol": "AAA"}, df, key=("AAA", "1D"), lookback_bars=None, max_bars=10,
    )
    assert item_c["candles"] == pristine


def test_detect_requires_auth(test_db_engine):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    app = FastAPI()
    app.include_router(router)

    def override_get_db():
        session = factory()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_db] = override_get_db
    try:
        with TestClient(app, raise_server_exceptions=False) as client:
            resp = client.post(
                "/api/chart-patterns/detect",
                json={"symbol": "AAA", "timeframe": "1D"},
            )
    finally:
        app.dependency_overrides.clear()

    assert resp.status_code == 401


def test_detect_blank_symbol_and_unknown_timeframe_422(cp_client):
    resp = cp_client.post("/api/chart-patterns/detect", json={"symbol": "  ", "timeframe": "1D"})
    assert resp.status_code == 422
    resp = cp_client.post("/api/chart-patterns/detect", json={"symbol": "AAA", "timeframe": "bogus"})
    assert resp.status_code == 422


@pytest.mark.parametrize("symbol", ["AA/BB", "AA\\BB", "AA BB", "AA\tBB", "../EVIL"])
def test_detect_rejects_path_or_whitespace_symbols(cp_client, symbol):
    resp = cp_client.post(
        "/api/chart-patterns/detect", json={"symbol": symbol, "timeframe": "1D"},
    )
    assert resp.status_code == 422


def test_detect_lookback_out_of_range_422(cp_client, monkeypatch):
    calls: list = []

    def fake_fetch(symbol, timeframe, lookback_bars=None, **kw):
        calls.append(lookback_bars)
        return _make_df(80)

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", fake_fetch)
    resp = cp_client.post("/api/chart-patterns/detect", json={
        "symbol": "AAA", "timeframe": "1D", "lookback_bars": 1,
    })
    assert resp.status_code == 422
    assert calls == []


def test_detect_none_lookback_defaults_to_150(cp_client, monkeypatch):
    calls: dict = {}

    def fake_fetch(symbol, timeframe, lookback_bars=None, **kw):
        calls["lookback"] = lookback_bars
        return pd.DataFrame()

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", fake_fetch)
    resp = cp_client.post("/api/chart-patterns/detect", json={
        "symbol": "AAA", "timeframe": "1D", "lookback_bars": None,
    })

    assert resp.status_code == 200
    assert calls["lookback"] == 150
    body = resp.json()
    assert body["hits"] == [] and body["count"] == 0 and body["data_through"] is None


def test_detect_empty_frame_returns_no_hits(cp_client, monkeypatch):
    monkeypatch.setattr(
        cp_api.candles, "fetch_for_timeframe",
        lambda *a, **k: pd.DataFrame(),
    )
    resp = cp_client.post("/api/chart-patterns/detect", json={"symbol": "AAA", "timeframe": "1D"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["symbol"] == "AAA" and body["timeframe"] == "1D"
    assert body["hits"] == [] and body["count"] == 0


def test_detect_daily_fetch_has_zero_session_lag_tolerance(cp_client, monkeypatch):
    """data_through/close_bar_date are published as current, so 1D is strict."""
    seen: dict = {}

    def fake_fetch(symbol, timeframe, **kwargs):
        seen.update(kwargs)
        return pd.DataFrame()

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", fake_fetch)
    resp = cp_client.post("/api/chart-patterns/detect", json={"symbol": "AAA", "timeframe": "1D"})
    assert resp.status_code == 200
    assert seen.get("max_lag_sessions") == 0


def test_detect_intraday_fetch_keeps_reader_default(cp_client, monkeypatch):
    seen: dict = {}

    def fake_fetch(symbol, timeframe, **kwargs):
        seen.update(kwargs)
        return pd.DataFrame()

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", fake_fetch)
    resp = cp_client.post("/api/chart-patterns/detect", json={"symbol": "AAA", "timeframe": "15m"})
    assert resp.status_code == 200
    assert "max_lag_sessions" not in seen


def test_detect_burst_bounded_per_user_and_other_user_still_enters(cp_client, monkeypatch):
    """A burst fills one account's cap; another account is admitted, then all drain."""
    from concurrent.futures import ThreadPoolExecutor

    release = threading.Event()
    entered: list[str] = []
    lock = threading.Lock()

    def fake_fetch(symbol, timeframe, **kwargs):
        with lock:
            entered.append(symbol)
        release.wait(10)
        return pd.DataFrame()

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", fake_fetch)

    class _User:
        def __init__(self, uid):
            self.id = uid

    def _wait_until(pred, timeout=5.0):
        end = _time.monotonic() + timeout
        while _time.monotonic() < end:
            if pred():
                return True
            _time.sleep(0.01)
        return pred()

    burst = 6
    with ThreadPoolExecutor(max_workers=burst + 1) as pool:
        futures = [
            pool.submit(
                cp_api.detect_one,
                cp_api.DetectRequest(symbol=f"S{i}", timeframe="1D"),
                _User(1),
            )
            for i in range(burst)
        ]
        assert _wait_until(lambda: len(entered) == cp_api.DETECT_MAX_IN_FLIGHT)
        assert cp_api._detect_in_flight.in_flight("1") == cp_api.DETECT_MAX_IN_FLIGHT

        other = pool.submit(
            cp_api.detect_one,
            cp_api.DetectRequest(symbol="OTHER", timeframe="1D"),
            _User(2),
        )
        assert _wait_until(lambda: cp_api._detect_in_flight.in_flight("2") == 1)

        release.set()
        responses = [future.result(10) for future in futures]
        other_response = other.result(10)

    statuses = sorted(resp.status_code for resp in responses)
    assert statuses == [200] * cp_api.DETECT_MAX_IN_FLIGHT + [429] * (
        burst - cp_api.DETECT_MAX_IN_FLIGHT
    )
    refused = [resp for resp in responses if resp.status_code == 429]
    for resp in refused:
        body = json.loads(resp.body)
        assert body["code"] == "too_many_detects"
        assert body["max_in_flight"] == cp_api.DETECT_MAX_IN_FLIGHT
    assert other_response.status_code == 200
    assert cp_api._detect_in_flight.in_flight("1") == 0
    assert cp_api._detect_in_flight.in_flight("2") == 0


def test_card_enrichment_daily_fetch_has_zero_session_lag_tolerance(monkeypatch):
    """Cards draw the frame and publish its close_bar_date/day change."""
    seen: dict = {}

    def fake_fetch(symbol, timeframe, **kwargs):
        seen.update(kwargs)
        return None

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", fake_fetch)
    assert cp_api._fetch_candles_retry("AAA", "1D", 150) is None
    assert seen.get("max_lag_sessions") == 0


def test_card_enrichment_intraday_fetch_keeps_reader_default(monkeypatch):
    seen: dict = {}

    def fake_fetch(symbol, timeframe, **kwargs):
        seen.update(kwargs)
        return None

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", fake_fetch)
    assert cp_api._fetch_candles_retry("AAA", "15m", 150) is None
    assert "max_lag_sessions" not in seen


def test_symbol_detail_candle_fields_daily_fetch_has_zero_session_lag_tolerance(monkeypatch):
    """The detail matrix publishes last_close/day_change/close_bar_date."""
    seen: dict = {}

    def fake_fetch(symbol, timeframe, **kwargs):
        seen.update(kwargs)
        return None

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", fake_fetch)
    fields = cp_api._candle_fields("AAA", "1D")
    assert fields["last_close"] is None
    assert seen.get("max_lag_sessions") == 0


def test_symbol_detail_unknown_timeframe_422(cp_client):
    resp = cp_client.get("/api/chart-patterns/symbol/AAA", params={"timeframe": "bogus"})
    assert resp.status_code == 422


@pytest.mark.parametrize("timeframe", ["3m", "2h", "99m", "bogus"])
def test_symbol_chart_unknown_or_disabled_timeframe_422(cp_client, monkeypatch, timeframe):
    def _boom(*args, **kwargs):
        raise AssertionError("fetch must not run for an invalid timeframe")

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _boom)
    resp = cp_client.get(
        "/api/chart-patterns/symbol/AAA/chart", params={"timeframe": timeframe},
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == (
        f"unknown timeframe {timeframe!r}. "
        f"Known: {sorted(cp_api._valid_timeframe_ids())}"
    )


def test_jobs_endpoints_require_auth(cp_client):
    override = cp_client.app.dependency_overrides.pop(get_current_user, None)
    try:
        assert cp_client.get("/api/chart-patterns/jobs").status_code == 401
        assert cp_client.get("/api/chart-patterns/jobs/cpj_any").status_code == 401
    finally:
        if override is not None:
            cp_client.app.dependency_overrides[get_current_user] = override
    assert cp_client.get("/api/chart-patterns/jobs").status_code == 200


def test_detect_candles_failure_fixed_detail(cp_client, monkeypatch):
    def _boom(*args, **kwargs):
        raise RuntimeError("secret upstream DNS detail")

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _boom)
    resp = cp_client.post(
        "/api/chart-patterns/detect", json={"symbol": "AAA", "timeframe": "1D"},
    )
    assert resp.status_code == 502
    assert resp.json()["detail"] == "candles unavailable"
    assert "secret upstream DNS detail" not in resp.text


def test_detect_detector_failure_fixed_detail(cp_client, monkeypatch):
    monkeypatch.setattr(
        cp_api.candles, "fetch_for_timeframe", lambda *a, **k: _make_df(80),
    )

    def _boom(*args, **kwargs):
        raise RuntimeError("secret detector boom")

    monkeypatch.setattr(cp_api.scan_mod, "_detect", _boom)
    resp = cp_client.post(
        "/api/chart-patterns/detect", json={"symbol": "AAA", "timeframe": "1D"},
    )
    assert resp.status_code == 500
    assert resp.json()["detail"] == "detector failed"
    assert "secret detector boom" not in resp.text


def test_india_chart_refresh_rate_limited(cp_client, monkeypatch, no_stale_first):
    calls = []

    def _fetch(*args, **kwargs):
        calls.append(1)
        return _make_df(80)

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _fetch)
    limiter = cp_api._india_chart_limiter
    allowed, _retry = limiter.check("testclient", cost=limiter.capacity)
    assert allowed

    blocked = cp_client.get(
        "/api/chart-patterns/symbol/AAA/chart",
        params={"timeframe": "1D", "refresh": 1},
    )
    assert blocked.status_code == 429
    assert blocked.json()["detail"] == {
        "code": "rate_limited", "detail": cp_api._INDIA_CHART_RATE_DETAIL,
    }
    assert int(blocked.headers["retry-after"]) >= 1
    assert calls == []
    # A plain chart read spends no token and still succeeds.
    plain = cp_client.get(
        "/api/chart-patterns/symbol/AAA/chart", params={"timeframe": "1D"},
    )
    assert plain.status_code == 200


def test_symbol_chart_fetches_stored_detail_once(cp_client, monkeypatch, no_stale_first):
    store.save_job({
        "job_id": "cpj_once", "universe": "nifty500", "timeframe": "1D",
        "status": "completed",
    })
    store.save_hits("cpj_once", [_hit("IRCON")])
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: _make_df(80))
    real_detail = store.get_symbol_detail
    calls = []

    def _counting(symbol, timeframe=None, **kwargs):
        calls.append((symbol, timeframe))
        return real_detail(symbol, timeframe, **kwargs)

    monkeypatch.setattr(cp_api.store, "get_symbol_detail", _counting)
    chart = cp_client.get("/api/chart-patterns/symbol/IRCON/chart", params={"timeframe": "1D"})
    assert chart.status_code == 200
    assert len(chart.json()["hits"]) == 1
    assert len(chart.json()["overlays"]) == 1
    assert calls == [("IRCON", "1D")]


def test_jobs_list_overlays_persisted_extras(cp_client):
    store.save_job({
        "job_id": "cpj_list_overlay", "universe": "nifty50", "timeframe": "1D",
        "status": "completed", "total": 3, "done": 3,
        "params": {
            "reused": True, "reused_from": "cpj_prev", "reused_age_sec": 12,
            "reused_finished_at": "2026-12-07T00:00:00+00:00",
            "reused_signature": "v6", "scan_signature": "v6",
            "provenance": {"reused": 1},
        },
    })

    resp = cp_client.get("/api/chart-patterns/jobs")

    assert resp.status_code == 200
    row = next(j for j in resp.json()["jobs"] if j["job_id"] == "cpj_list_overlay")
    assert row["reused"] is True
    assert row["reused_from"] == "cpj_prev"
    assert row["reused_age_sec"] == 12
    assert row["scan_signature"] == "v6"
    assert row["provenance"] == {"reused": 1}


def test_normalize_universe_returns_canonical_id():
    assert cp_api._normalize_universe("all") == "all_equity"
    assert cp_api._normalize_universe("ALL_EQUITY") == "all_equity"
    assert cp_api._normalize_universe(" NIFTY50 ") == "nifty50"
    assert cp_api._normalize_universe("custom") == "custom"


def test_scan_custom_scope_over_max_symbols_422(cp_client, monkeypatch):
    monkeypatch.setattr(cp_api.candles, "clear_cache", lambda **k: None)
    symbols = [f"SYM{i:04d}" for i in range(cp_api.MAX_CUSTOM_SYMBOLS + 1)]
    resp = cp_client.post("/api/chart-patterns/scan", json={
        "timeframe": "1D", "symbols": symbols,
    })
    assert resp.status_code == 422


def test_scan_from_date_after_as_of_date_422(cp_client):
    resp = cp_client.post("/api/chart-patterns/scan", json={
        "universe": "nifty50", "timeframe": "1D",
        "from_date": "2026-02-01", "as_of_date": "2026-01-01",
    })
    assert resp.status_code == 422


# --- Read-time derived fields (lane13): key_points/trigger/pct/display -----

def _frame_with_last_close(last_close: float) -> pd.DataFrame:
    df = _make_df(80)
    closes = df["close"].to_numpy(dtype=float).copy()
    closes[-1] = last_close
    df = df.assign(close=closes)
    return df


def _hs_pivots():
    return [
        {"t": "2026-05-04", "price": 234.4, "kind": "high"},
        {"t": "2026-05-11", "price": 208.03, "kind": "low"},
        {"t": "2026-05-14", "price": 229.0, "kind": "high"},
        {"t": "2026-05-19", "price": 216.19, "kind": "low"},
        {"t": "2026-05-28", "price": 254.2, "kind": "high"},
        {"t": "2026-06-01", "price": 227.41, "kind": "low"},
        {"t": "2026-06-10", "price": 214.8, "kind": "low"},
        {"t": "2026-06-14", "price": 227.0, "kind": "high"},
        {"t": "2026-06-22", "price": 235.5, "kind": "high"},
    ]


def test_results_derived_fields_and_risk_strip(cp_client, monkeypatch):
    store.save_job({
        "job_id": "cpj_derived", "universe": "nifty500", "timeframe": "1D",
        "status": "completed",
    })
    hs = _hit("AAA")
    hs.update({
        "pattern_id": "head_shoulders", "pattern_name": "Head & Shoulders",
        "pivots": _hs_pivots(),
        "trendlines": [
            [{"t": "2026-05-04", "price": 250.0}],
            [{"t": "2026-05-04", "price": 210.0}],
        ],
    })
    box = _hit("BBB")
    box.update({
        "pattern_id": "consolidation", "pattern_name": "Consolidation",
        "base_days": 80, "trendlines": [],
        "pivots": [
            {"t": "2026-01-01", "price": 130, "kind": "high"},
            {"t": "2026-01-02", "price": 120, "kind": "high"},
            {"t": "2026-01-03", "price": 110, "kind": "low"},
            {"t": "2026-01-04", "price": 100, "kind": "low"},
        ],
    })
    store.save_hits("cpj_derived", [hs, box])
    monkeypatch.setattr(
        cp_api.candles, "fetch_for_timeframe",
        lambda *a, **k: _frame_with_last_close(260.0),
    )

    resp = cp_client.get("/api/chart-patterns/results", params={"job_id": "cpj_derived"})

    assert resp.status_code == 200
    items = {item["symbol"]: item for item in resp.json()["items"]}
    assert set(items) == {"AAA", "BBB"}
    # Risk sizing stays stripped on stored hits; derived geometry survives.
    for item in items.values():
        for key in ("breakout_level", "target", "stop", "rr"):
            assert key not in item
    hs_item = items["AAA"]
    by_label = {p["label"]: p for p in hs_item["key_points"]}
    assert by_label["LS"]["price"] == 234.4
    assert by_label["H"] == {
        "t": "2026-05-28", "price": 254.2, "label": "H",
        "tone": "bear", "kind": "high",
    }
    assert by_label["N1"]["price"] == 208.03
    assert by_label["N2"]["price"] == 214.8
    assert hs_item["trigger_upper"] == 250.0
    assert hs_item["trigger_lower"] == 210.0
    assert hs_item["pct_to_trigger"] == pytest.approx(((260.0 - 250.0) / 250.0) * 100.0)
    # Non-base: no setup state even with a live close.
    assert hs_item["display_status"] is None
    box_item = items["BBB"]
    # Trendline box absent -> pivot-extreme fallback.
    assert box_item["trigger_upper"] == 130.0
    assert box_item["trigger_lower"] == 100.0
    assert box_item["pct_to_trigger"] == pytest.approx(((260.0 - 130.0) / 130.0) * 100.0)
    assert box_item["display_status"] == "extended"


def test_results_pct_and_display_null_without_enrichment_close(cp_client, monkeypatch):
    store.save_job({
        "job_id": "cpj_derived_null", "universe": "nifty500", "timeframe": "1D",
        "status": "completed",
    })
    hit = _hit("AAA")
    hit.update({
        "pattern_id": "consolidation", "pattern_name": "Consolidation",
        "base_days": 80, "end_price": 115.0,  # would-be fallback — must be ignored
        "trendlines": [
            [{"t": "2026-01-01", "price": 130.0}],
            [{"t": "2026-01-01", "price": 100.0}],
        ],
        "pivots": [],
    })
    store.save_hits("cpj_derived_null", [hit])
    monkeypatch.setattr(
        cp_api.candles, "fetch_for_timeframe", lambda *a, **k: None,
    )

    resp = cp_client.get("/api/chart-patterns/results", params={"job_id": "cpj_derived_null"})

    assert resp.status_code == 200
    item = resp.json()["items"][0]
    assert item["last_close"] is None
    assert item["trigger_upper"] == 130.0
    assert item["pct_to_trigger"] is None
    assert item["display_status"] is None


@pytest.mark.parametrize(
    "last_close,expected,gap",
    [
        (90.0, "invalid", -30.769231),
        (120.0, "armed", -7.692308),
        (130.0, "breakout", 0.0),
        (140.0, "extended", 7.692308),
    ],
)
def test_finalize_item_display_status_transitions(last_close, expected, gap):
    cp_api._clear_chart_caches()
    item = {
        "symbol": "AAA", "timeframe": "1D", "pattern_id": "consolidation",
        "base_days": 80, "status": "forming",
        "trendlines": [
            [{"t": "2026-01-01", "price": 130.0}],
            [{"t": "2026-01-01", "price": 100.0}],
        ],
        "pivots": [], "end_price": 999.0,
    }
    out = cp_api._finalize_item(
        item, _frame_with_last_close(last_close),
        key=("AAA", "1D"), lookback_bars=None, max_bars=10,
    )
    assert out["last_close"] == pytest.approx(last_close)
    assert out["display_status"] == expected
    assert out["pct_to_trigger"] == pytest.approx(gap, abs=1e-5)


@pytest.mark.parametrize(
    "last_close,expected",
    [
        (90.0, None),      # below the box bottom: suppressed, raw FAILED shows
        (120.0, "armed"),  # intact in-box base: geometry wins over raw failed
        (130.0, "breakout"),
        (140.0, "extended"),
    ],
)
def test_finalize_item_failed_raw_base_uses_box_geometry(last_close, expected):
    cp_api._clear_chart_caches()
    item = {
        "symbol": "AAA", "timeframe": "1D", "pattern_id": "consolidation",
        "base_days": 80, "status": "failed",
        "trendlines": [
            [{"t": "2026-01-01", "price": 130.0}],
            [{"t": "2026-01-01", "price": 100.0}],
        ],
        "pivots": [], "end_price": 999.0,
    }
    out = cp_api._finalize_item(
        item, _frame_with_last_close(last_close),
        key=("AAA", "1D"), lookback_bars=None, max_bars=10,
    )
    assert out["display_status"] == expected
    assert out["pct_to_trigger"] == pytest.approx(
        ((last_close - 130.0) / 130.0) * 100.0, abs=1e-5
    )


def test_live_hit_to_dict_attaches_derived_fields_uniformly():
    hit = {
        "pattern_id": "consolidation", "pattern_name": "Consolidation",
        "base_days": 80, "end_price": 115.0, "status": "forming",
        "trendlines": [
            [{"t": "2026-01-01", "price": 130.0}],
            [{"t": "2026-01-01", "price": 100.0}],
        ],
        "pivots": [{"t": "2026-01-02", "price": 131.0, "kind": "high"}],
    }
    with_close = cp_api._live_hit_to_dict(
        dict(hit), "AAA", "1D", last_close=120.0,
    )
    assert with_close["source"] == "live"
    assert with_close["trigger_upper"] == 130.0
    assert with_close["pct_to_trigger"] == pytest.approx(((120.0 - 130.0) / 130.0) * 100.0)
    assert with_close["display_status"] == "armed"
    assert [p["label"] for p in with_close["key_points"]] == ["H1"]

    without_close = cp_api._live_hit_to_dict(dict(hit), "AAA", "1D")
    assert without_close["pct_to_trigger"] is None
    assert without_close["display_status"] is None
    assert without_close["trigger_upper"] == 130.0


def test_matrix_slim_excludes_key_points_carries_trigger_scalars():
    # Matrix slim contract: key_points/trendlines/pivots stay out (payload
    # size), the four trigger scalars travel. Matrix-path truth: hits come
    # from store.query_results with no last_close enrichment, so trigger
    # levels are populated but pct/display_status are null.
    trendline_hit = store.attach_derived_fields({
        "symbol": "AAA", "tags": ["FNO"],
        "pattern_id": "consolidation", "base_days": 80, "end_price": 115.0,
        "trendlines": [
            [{"t": "2026-01-01", "price": 130.0}],
            [{"t": "2026-01-01", "price": 100.0}],
        ],
        "pivots": [{"t": "2026-01-02", "price": 131.0, "kind": "high"}],
    })
    slim = cp_api._matrix_slim(trendline_hit)
    for banned in ("key_points", "trendlines", "pivots"):
        assert banned not in slim
    assert slim["trigger_upper"] == 130.0
    assert slim["trigger_lower"] == 100.0
    assert slim["pct_to_trigger"] is None
    assert slim["display_status"] is None
    assert slim["tags"] == ["FNO"]

    pivot_hit = store.attach_derived_fields({
        "symbol": "BBB", "tags": [],
        "pattern_id": "falling_wedge", "trendlines": [],
        "pivots": [
            {"t": "2026-01-01", "price": 130, "kind": "high"},
            {"t": "2026-01-04", "price": 100, "kind": "low"},
        ],
    })
    pivot_slim = cp_api._matrix_slim(pivot_hit)
    assert "key_points" not in pivot_slim
    assert pivot_slim["trigger_upper"] == 130.0
    assert pivot_slim["trigger_lower"] == 100.0
    assert pivot_slim["pct_to_trigger"] is None
    assert pivot_slim["display_status"] is None


# --- Frontend/backend contract parity pins ---------------------------------
# FE references (not imported — backend lists are pinned explicitly below):
#   * TFSpec + PatternHitDTO + ScanResponse + PatternSummary + matrix types:
#     src/types/chartPatterns.ts
#   * FALLBACK_TIMEFRAMES (11 enabled-by-default TFs) and TIMEFRAME_ORDER
#     (matrix ladder, which adds 6M/1Y): src/config/patterns.ts

# chart_patterns/timeframes.py builtins, in ladder order.
_BACKEND_TF_IDS = [
    "1m", "3m", "5m", "10m", "15m", "30m", "1h", "2h", "3h", "4h", "1D", "1W", "1M",
]
# Enabled by default: builtins minus timeframe_config.DEFAULT_DISABLED
# ({"3m", "2h"}). This is the set GET /timeframes serves and the FE fallback
# ladder mirrors; TIMEFRAME_ORDER's extra 6M/1Y are NOT builtins and exist
# only as admin-created custom timeframes.
_BACKEND_ENABLED_TF_IDS = [
    "1m", "5m", "10m", "15m", "30m", "1h", "3h", "4h", "1D", "1W", "1M",
]


def test_timeframe_registry_ids_pinned():
    from chart_patterns.timeframes import TIMEFRAME_IDS, TIMEFRAMES

    assert TIMEFRAME_IDS == _BACKEND_TF_IDS
    assert [spec.id for spec in TIMEFRAMES] == _BACKEND_TF_IDS
    minutes = [spec.minutes for spec in TIMEFRAMES]
    assert minutes == sorted(minutes)
    assert len(set(minutes)) == len(minutes)
    assert len(set(TIMEFRAME_IDS)) == len(TIMEFRAME_IDS)


def test_fallback_timeframes_match_enabled_builtin_specs():
    """The router fallback (served when the registry is unavailable) must be
    field-for-field identical to the enabled builtin specs — a drift here
    changes what /timeframes, /scan validation and the FE fallback ladder
    all agree on."""
    from chart_patterns import timeframe_config
    from chart_patterns.timeframes import TIMEFRAMES

    assert set(timeframe_config.DEFAULT_DISABLED) == {"3m", "2h"}
    assert set(_BACKEND_TF_IDS) - set(timeframe_config.DEFAULT_DISABLED) == set(
        _BACKEND_ENABLED_TF_IDS
    )
    by_id = {spec.id: spec.to_dict() for spec in TIMEFRAMES}
    assert [row["id"] for row in cp_api._FALLBACK_TIMEFRAMES] == _BACKEND_ENABLED_TF_IDS
    for row in cp_api._FALLBACK_TIMEFRAMES:
        assert row == by_id[row["id"]]


def test_timeframes_endpoint_shape_and_enabled_ids(cp_client):
    """Public /timeframes rows are bare TFSpec (no enabled/sort_order/custom
    leakage — those belong to the admin endpoint) with FE-declared types."""
    resp = cp_client.get("/api/chart-patterns/timeframes")

    assert resp.status_code == 200
    rows = resp.json()["timeframes"]
    assert {row["id"] for row in rows} == set(_BACKEND_ENABLED_TF_IDS)
    assert "3m" not in {row["id"] for row in rows}
    assert "2h" not in {row["id"] for row in rows}
    for row in rows:
        assert set(row) == {
            "id", "label", "minutes", "native", "source_tf",
            "max_lookback_days", "min_bars",
        }
        assert isinstance(row["id"], str) and isinstance(row["label"], str)
        assert type(row["minutes"]) is int
        assert isinstance(row["native"], bool)
        assert row["source_tf"] is None or isinstance(row["source_tf"], str)
        assert type(row["max_lookback_days"]) is int
        assert type(row["min_bars"]) is int
        assert (row["native"] is True) == (row["source_tf"] is None)


def test_scan_response_field_presence_and_types(cp_client, monkeypatch):
    """POST /scan answers exactly the FE ScanResponse core fields
    (job_id/status/queue_position/queue_size); reused/provenance extras are
    absent on a fresh submit and ride on GET /jobs/{id} instead."""

    def fake_submit(universe, timeframe, requested_by=None, params=None):
        return {
            "job_id": "cpj_shape", "universe": universe, "timeframe": timeframe,
            "status": "queued", "queue_position": 2, "total": 0, "params": params or {},
        }

    monkeypatch.setattr(cp_api.jobs, "submit", fake_submit)
    monkeypatch.setattr(cp_api.jobs, "queue_size", lambda: 7)
    resp = cp_client.post(
        "/api/chart-patterns/scan", json={"universe": "nifty500", "timeframe": "1D"},
    )

    assert resp.status_code == 200
    body = resp.json()
    assert set(body) == {"job_id", "status", "queue_position", "queue_size"}
    assert isinstance(body["job_id"], str) and body["job_id"] == "cpj_shape"
    assert isinstance(body["status"], str) and body["status"] == "queued"
    assert type(body["queue_position"]) is int and body["queue_position"] == 2
    assert type(body["queue_size"]) is int and body["queue_size"] == 7


def test_scan_banana_timeframe_422_detail_shape(cp_client, monkeypatch):
    def _boom(*args, **kwargs):
        raise AssertionError("submit must not be called for an invalid timeframe")

    monkeypatch.setattr(cp_api.jobs, "submit", _boom)
    monkeypatch.setattr(
        cp_api, "_valid_timeframe_ids", lambda: set(_BACKEND_ENABLED_TF_IDS),
    )
    resp = cp_client.post(
        "/api/chart-patterns/scan", json={"universe": "nifty500", "timeframe": "banana"},
    )

    assert resp.status_code == 422
    assert set(resp.json()) == {"detail"}
    detail = resp.json()["detail"]
    assert detail.startswith("unknown timeframe 'banana'")
    assert ". Known:" in detail
    assert "'1D'" in detail


def test_scan_disabled_builtin_timeframe_422(cp_client, monkeypatch):
    """Validity is the ENABLED set, not the builtin registry: 3m/2h are
    builtins but disabled by default, so a scan on them rejects like any
    other unknown timeframe."""
    def _boom(*args, **kwargs):
        raise AssertionError("submit must not be called for a disabled timeframe")

    monkeypatch.setattr(cp_api.jobs, "submit", _boom)
    monkeypatch.setattr(
        cp_api, "_valid_timeframe_ids", lambda: set(_BACKEND_ENABLED_TF_IDS),
    )
    for tf in ("3m", "2h"):
        resp = cp_client.post(
            "/api/chart-patterns/scan", json={"universe": "nifty500", "timeframe": tf},
        )
        assert resp.status_code == 422, tf
        assert resp.json()["detail"].startswith(f"unknown timeframe '{tf}'")


@pytest.mark.parametrize("universe", ["us", "usa"])
def test_scan_usa_universe_422(cp_client, monkeypatch, universe):
    """Patterns scans are India-only: neither USA wire id (market `us`, nor
    the chart-market vocab `usa`) is a scan universe. The FE patterns lane
    never sends them; the Market USA lane consumes /patterns/lookup's
    empty-200 instead (see tests/api/test_pattern_lookup.py)."""
    def _boom(*args, **kwargs):
        raise AssertionError("submit must not be called for a USA universe")

    monkeypatch.setattr(cp_api.jobs, "submit", _boom)
    resp = cp_client.post(
        "/api/chart-patterns/scan", json={"universe": universe, "timeframe": "1D"},
    )

    assert resp.status_code == 422
    detail = resp.json()["detail"]
    assert detail.startswith(f"unknown universe '{universe}'")
    assert "'nifty50'" in detail


def test_results_item_envelope_and_field_types(cp_client, monkeypatch):
    """GET /results envelope + PatternHitDTO required-field types, as the FE
    declares them (src/types/chartPatterns.ts). Nullable columns stay
    nullable on the wire (name/quality/confidence/prices/bars_ago)."""
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: None)
    store.save_job({
        "job_id": "cpj_shape", "universe": "nifty500", "timeframe": "1D",
        "status": "completed", "total": 2, "done": 2,
    })
    store.save_hits("cpj_shape", [_hit("IRCON"), _hit("TCS", name="Tata Consultancy")])

    resp = cp_client.get("/api/chart-patterns/results", params={"job_id": "cpj_shape"})

    assert resp.status_code == 200
    body = resp.json()
    assert set(body) == {"items", "total", "summary", "data_through", "ignored_filters"}
    assert body["ignored_filters"] == {}
    assert type(body["total"]) is int and body["total"] == 2
    assert isinstance(body["data_through"], str)
    summary = body["summary"]
    assert set(summary) == {
        "scanned", "patterns", "in_view", "confirmed", "forming", "bullish",
        "bearish", "data_through", "last_scan_at", "pattern_counts", "family_counts",
    }
    for key in ("scanned", "patterns", "in_view", "confirmed", "forming", "bullish", "bearish"):
        assert type(summary[key]) is int, key
    assert summary["data_through"] is None or isinstance(summary["data_through"], str)
    assert summary["last_scan_at"] is None or isinstance(summary["last_scan_at"], str)
    assert isinstance(summary["pattern_counts"], dict)
    assert isinstance(summary["family_counts"], dict)
    assert all(type(v) is int for v in summary["pattern_counts"].values())
    assert all(type(v) is int for v in summary["family_counts"].values())

    assert len(body["items"]) == 2
    for item in body["items"]:
        assert type(item["id"]) is int
        assert isinstance(item["symbol"], str)
        assert item["name"] is None or isinstance(item["name"], str)
        assert isinstance(item["timeframe"], str)
        assert isinstance(item["pattern_id"], str)
        assert isinstance(item["pattern_name"], str)
        assert isinstance(item["family"], str)
        assert item["direction"] in ("bullish", "bearish", "neutral")
        assert item["status"] in ("forming", "confirmed", "failed", "marginal")
        assert item["quality"] is None or isinstance(item["quality"], str)
        assert item["confidence"] is None or type(item["confidence"]) in (int, float)
        assert isinstance(item["start_date"], str)
        assert isinstance(item["end_date"], str)
        assert item["start_price"] is None or type(item["start_price"]) in (int, float)
        assert item["end_price"] is None or type(item["end_price"]) in (int, float)
        assert item["bars_ago"] is None or type(item["bars_ago"]) is int
        assert isinstance(item["volume_confirmed"], bool)
        assert isinstance(item["trendlines"], list)
        assert isinstance(item["notes"], str)
        # Read-time derived fields are always attached (values may be null).
        for key in ("trigger_upper", "trigger_lower", "pct_to_trigger"):
            assert key in item
            assert item[key] is None or type(item[key]) in (int, float)
        assert "display_status" in item
        assert item["display_status"] is None or isinstance(item["display_status"], str)
        assert isinstance(item["key_points"], list)
        assert item["breakout_score"] is None or type(item["breakout_score"]) in (int, float)
        # Enrichment-absent shape (fetch returned no frame): empty candles,
        # honest null close fields — never fabricated from end_price.
        assert item["candles"] == []
        assert item["last_close"] is None
        assert item["day_change_pct"] is None


def test_results_unknown_timeframe_and_usa_universe_are_empty_filters(cp_client, monkeypatch):
    """Unlike /scan (422), /results+/summary treat timeframe/universe as
    store filters: an unknown value matches nothing and answers an empty
    200. Pinned so the asymmetry is a decision, not an accident."""
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: None)
    store.save_job({
        "job_id": "cpj_filter", "universe": "nifty500", "timeframe": "1D",
        "status": "completed", "total": 1, "done": 1,
    })
    store.save_hits("cpj_filter", [_hit("IRCON")])

    for params in ({"timeframe": "banana"}, {"universe": "us"}, {"universe": "usa"}):
        resp = cp_client.get("/api/chart-patterns/results", params=params)
        assert resp.status_code == 200, params
        body = resp.json()
        assert body["items"] == [] and body["total"] == 0, params
        assert body["summary"]["patterns"] == 0, params

    summary = cp_client.get("/api/chart-patterns/summary", params={"timeframe": "banana"})
    assert summary.status_code == 200
    assert summary.json()["patterns"] == 0


# --- P2-1/P2-2/P2-5 read-contract honesty ------------------------------------


def test_build_filters_normalizes_universe_and_validates_sort():
    from fastapi import HTTPException

    assert cp_api._build_filters(universe=" ALL ")["universe"] == "all_equity"
    assert cp_api._build_filters(universe="all")["universe"] == "all_equity"
    assert cp_api._build_filters(universe="NIFTY50")["universe"] == "nifty50"
    # Genuinely unknown stays a (non-matching) filter, never a 422 rewrite.
    assert cp_api._build_filters(universe="usa")["universe"] == "usa"
    assert cp_api._build_filters(universe=None)["universe"] is None
    for valid in ("confidence", "newest", "range_pos", "breakout"):
        assert cp_api._build_filters(sort=valid)["sort"] == valid
    with pytest.raises(HTTPException) as excinfo:
        cp_api._build_filters(sort="bogus")
    assert excinfo.value.status_code == 422


def test_results_summary_stream_normalize_universe_spellings(cp_client, monkeypatch):
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: None)
    store.save_job({
        "job_id": "cpj_norm_all", "universe": "all_equity", "timeframe": "1D",
        "status": "completed", "total": 1, "done": 1,
    })
    store.save_hits("cpj_norm_all", [_hit("ALLCO")])
    store.save_job({
        "job_id": "cpj_norm_n50", "universe": "nifty50", "timeframe": "1D",
        "status": "completed", "total": 1, "done": 1,
    })
    store.save_hits("cpj_norm_n50", [_hit("N50CO")])

    for spelling in ("ALL", "all"):
        results = cp_client.get("/api/chart-patterns/results", params={"universe": spelling})
        assert results.status_code == 200, spelling
        assert {i["symbol"] for i in results.json()["items"]} == {"ALLCO"}
        summary = cp_client.get("/api/chart-patterns/summary", params={"universe": spelling})
        assert summary.status_code == 200, spelling
        assert summary.json()["patterns"] == 1

    for spelling in ("NIFTY50", "nifty50"):
        results = cp_client.get("/api/chart-patterns/results", params={"universe": spelling})
        assert results.status_code == 200, spelling
        assert {i["symbol"] for i in results.json()["items"]} == {"N50CO"}

    stream = cp_client.get("/api/chart-patterns/results/stream", params={"universe": "ALL"})
    assert stream.status_code == 200
    payloads = [
        json.loads(line[len("data: "):])
        for line in stream.text.splitlines() if line.startswith("data: ")
    ]
    assert payloads[0]["total"] == 1
    assert {p["symbol"] for p in payloads if isinstance(p, dict) and "symbol" in p} == {"ALLCO"}


def test_results_and_summary_reject_bogus_sort_422(cp_client):
    # A stale saved config carrying sort=distance (client-only) or any bogus
    # value is a loud 422, not a silent confidence-order fallback.
    for path in ("/api/chart-patterns/results", "/api/chart-patterns/summary",
                 "/api/chart-patterns/results/stream"):
        for bogus in ("bogus", "distance"):
            resp = cp_client.get(path, params={"sort": bogus})
            assert resp.status_code == 422, (path, bogus, resp.text)
            assert resp.json()["detail"].startswith(f"unknown sort '{bogus}'")
    for valid in ("confidence", "newest", "range_pos", "breakout"):
        resp = cp_client.get("/api/chart-patterns/results", params={"sort": valid})
        assert resp.status_code == 200, valid


def test_results_and_summary_echo_ignored_min_confidence(cp_client, monkeypatch):
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: None)
    store.save_job({
        "job_id": "cpj_minconf", "universe": "nifty500", "timeframe": "1D",
        "status": "completed", "total": 1, "done": 1,
    })
    store.save_hits("cpj_minconf", [_hit("LOWCO")])  # confidence 78.4 < 99

    params = {"job_id": "cpj_minconf", "min_confidence": 99, "display_statuses": ["armed"]}
    results = cp_client.get("/api/chart-patterns/results", params=params)
    assert results.status_code == 200
    # Still not applied server-side (the client filters), but echoed.
    assert results.json()["total"] == 1
    assert results.json()["ignored_filters"] == {
        "display_statuses": ["armed"], "min_confidence": 99,
    }

    summary = cp_client.get("/api/chart-patterns/summary", params=params)
    assert summary.status_code == 200
    assert summary.json()["ignored_filters"] == {
        "display_statuses": ["armed"], "min_confidence": 99,
    }

    stream = cp_client.get("/api/chart-patterns/results/stream", params=params)
    assert stream.status_code == 200
    payloads = [
        json.loads(line[len("data: "):])
        for line in stream.text.splitlines() if line.startswith("data: ")
    ]
    assert payloads[0]["ignored_filters"] == {
        "display_statuses": ["armed"], "min_confidence": 99,
    }


def test_results_summary_symbol_detail_store_failure_is_503(cp_client, monkeypatch):
    def _boom(*args, **kwargs):
        raise RuntimeError("store exploded")

    monkeypatch.setattr(store, "query_results", _boom)
    results = cp_client.get("/api/chart-patterns/results", params={"job_id": "cpj_any"})
    assert results.status_code == 503
    assert results.json()["detail"] == "Failed to load pattern results"
    assert "store exploded" not in results.text

    monkeypatch.setattr(store, "compute_summary", _boom)
    summary = cp_client.get("/api/chart-patterns/summary", params={"job_id": "cpj_any"})
    assert summary.status_code == 503
    assert summary.json()["detail"] == "Failed to load pattern summary"
    assert "store exploded" not in summary.text

    monkeypatch.setattr(store, "get_symbol_detail", _boom)
    detail = cp_client.get("/api/chart-patterns/symbol/AAA", params={"timeframe": "1D"})
    assert detail.status_code == 503
    assert detail.json()["detail"] == "Failed to load symbol detail"
    assert "store exploded" not in detail.text


def test_results_and_summary_share_default_scope(cp_client, monkeypatch):
    """/results and /summary resolve the same default universe/timeframe."""
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: None)
    store.save_job({
        "job_id": "cpj_scope_default", "universe": "nifty50", "timeframe": "1D",
        "status": "completed", "total": 50, "done": 50,
        "finished_at": "2026-09-30T10:00:00",
    })
    store.save_hits("cpj_scope_default", [_hit("AAA"), _hit("BBB", name="B Co")])
    store.save_job({
        "job_id": "cpj_scope_other", "universe": "nifty500", "timeframe": "1D",
        "status": "completed", "total": 251, "done": 251,
        "finished_at": "2026-10-01T10:00:00",
    })
    store.save_hits("cpj_scope_other", [_hit("X1"), _hit("X2"), _hit("X3")])

    for params, expected_patterns, expected_scanned in (
        ({}, 2, 50),
        ({"timeframe": "1D"}, 2, 50),
        ({"universe": "nifty500"}, 3, 251),
    ):
        results = cp_client.get("/api/chart-patterns/results", params=params)
        summary = cp_client.get("/api/chart-patterns/summary", params=params)
        assert results.status_code == 200 and summary.status_code == 200, params
        assert results.json()["total"] == expected_patterns, params
        assert results.json()["summary"]["patterns"] == expected_patterns, params
        assert summary.json()["patterns"] == expected_patterns, params
        assert results.json()["summary"]["scanned"] == expected_scanned, params
        assert summary.json()["scanned"] == expected_scanned, params


def test_failed_job_does_not_count_as_scanned(cp_client, monkeypatch):
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: None)
    store.save_job({
        "job_id": "cpj_failed_scan", "universe": "nifty500", "timeframe": "1D",
        "status": "failed", "total": 50, "done": 3,
        "finished_at": "2026-10-02T10:00:00",
    })

    results = cp_client.get("/api/chart-patterns/results", params={"job_id": "cpj_failed_scan"})
    assert results.status_code == 200
    assert results.json()["total"] == 0
    assert results.json()["data_through"] is None
    summary = cp_client.get("/api/chart-patterns/summary", params={"job_id": "cpj_failed_scan"})
    assert summary.status_code == 200
    assert summary.json()["scanned"] == 0
    assert summary.json()["patterns"] == 0
    scoped = cp_client.get(
        "/api/chart-patterns/summary",
        params={"universe": "nifty500", "timeframe": "1D"},
    )
    assert scoped.json()["scanned"] == 0


def test_matrix_live_pseudo_universe_matches_results(cp_client, monkeypatch):
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: None)
    results = cp_client.get("/api/chart-patterns/results", params={"universe": "live"})
    summary = cp_client.get("/api/chart-patterns/summary", params={"universe": "live"})
    matrix = cp_client.get("/api/chart-patterns/matrix", params={"universe": "live"})
    assert results.status_code == 200
    assert summary.status_code == 200
    assert matrix.status_code == 200
    assert results.json()["total"] == 0
    assert summary.json()["patterns"] == 0
    assert matrix.json()["rows"] == []

    store.save_job({
        "job_id": "cpj_live_matrix", "universe": "live", "timeframe": "1D",
        "status": "completed", "total": 1, "done": 1,
        "finished_at": "2026-10-02T10:00:00",
    })
    store.save_hits("cpj_live_matrix", [_hit("LIVECO")])
    results = cp_client.get("/api/chart-patterns/results", params={"universe": "live"})
    matrix = cp_client.get("/api/chart-patterns/matrix", params={"universe": "live"})
    assert results.status_code == 200 and matrix.status_code == 200
    assert results.json()["total"] == 1
    assert [row["symbol"] for row in matrix.json()["rows"]] == ["LIVECO"]
