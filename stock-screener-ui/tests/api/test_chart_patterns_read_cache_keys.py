"""Read-cache key guards for /matrix, /summary, /patterns/lookup and /results.

The matrix key used to carry every known frame identity (including per-symbol
intraday digests) and re-queried the scan stamp once per timeframe, so it churned
on every market-hours poll and the 3-second cache never hit. The key must instead
be stable while a session is in progress and change only when the completed
session or a scan stamp advances — without altering any response shape.
/results mirrors the summary/matrix contract: a 3s stamp-keyed cache whose key
carries every response-affecting param, plus nifty50/1D defaults for bare calls.
"""
from __future__ import annotations

import copy

import pandas as pd
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import api.chart_patterns as cp_api
from api.auth import get_current_user
from api.chart_patterns import router

pytestmark = pytest.mark.unit


class _FakeUser:
    id = 1
    email = "qa@test.com"


@pytest.fixture(autouse=True)
def _clean_caches():
    cp_api._clear_read_caches()
    yield
    cp_api._clear_read_caches()


def _frame(closes, end: str) -> pd.DataFrame:
    idx = pd.date_range(end=end, periods=len(closes), freq="D", tz="UTC")
    return pd.DataFrame(
        {
            "open": closes,
            "high": [c + 1 for c in closes],
            "low": [c - 1 for c in closes],
            "close": closes,
            "volume": [1000.0] * len(closes),
        },
        index=idx,
    )


def test_matrix_key_stable_across_unrelated_frames_but_tracks_session_and_scan(monkeypatch):
    stamps = {"1D": "2026-11-16T09:00:00"}
    monkeypatch.setattr(
        cp_api, "_scan_stamps_for",
        lambda universe, tf_ids: {tf: stamps.get(tf) for tf in tf_ids},
    )

    cp_api._remember_frame(("KAYNES", "1D"), _frame([3300.0, 3382.0], "2026-11-13"), 3382.0, 2.48)
    before = cp_api._matrix_cache_key("custom", ["1D"], 400)

    # Another symbol's frame advances inside the same completed session: the
    # coarse watermark must not churn the key.
    cp_api._remember_frame(("INFY", "1D"), _frame([100.0, 101.0], "2026-11-13"), 101.0, 1.0)
    assert cp_api._matrix_cache_key("custom", ["1D"], 400) == before

    # A newly published completed session must invalidate.
    cp_api._remember_frame(
        ("KAYNES", "1D"), _frame([3300.0, 3382.0, 3430.0], "2026-11-16"), 3430.0, 1.42
    )
    assert cp_api._matrix_cache_key("custom", ["1D"], 400) != before

    # So must a newer scan, even with the frame stamp held fixed.
    stamps["1D"] = "2026-11-16T10:00:00"
    after_scan = cp_api._matrix_cache_key("custom", ["1D"], 400)
    assert after_scan != before
    assert cp_api._matrix_cache_key("custom", ["1D"], 400) == after_scan


def test_one_scan_stamp_query_covers_every_matrix_timeframe(monkeypatch):
    """The batched helper is called once with all timeframes, not once per tf."""
    calls = []

    def fake_stamps(universe, tf_ids):
        calls.append((universe, tuple(tf_ids)))
        return {tf: "2026-11-16T09:00:00" for tf in tf_ids}

    monkeypatch.setattr(cp_api, "_scan_stamps_for", fake_stamps)
    cp_api._matrix_cache_key("custom", ["1D", "1h", "15m"], 400)
    assert calls == [("custom", ("1D", "1h", "15m"))]


def test_summary_and_lookup_payloads_are_identical_across_key_changes(monkeypatch):
    """Changing a key input only triggers a recompute; it never changes the body."""
    stamps = {"1D": "2026-11-16T09:00:00"}
    monkeypatch.setattr(
        cp_api, "_scan_stamps_for",
        lambda universe, tf_ids: {tf: stamps.get(tf) for tf in tf_ids},
    )
    hit = {
        "symbol": "KAYNES", "timeframe": "1D", "pattern_name": "Bull Flag",
        "pattern_id": "bull_flag", "confidence": 70.0, "status": "confirmed",
        "direction": "bullish", "bars_ago": 2, "end_date": "2026-11-13",
        "end_price": 3430.0,
    }
    monkeypatch.setattr(
        cp_api.store, "query_results",
        lambda *a, **k: ([hit], 1, {"data_through": "2026-11-13"}),
    )
    monkeypatch.setattr(
        cp_api.store, "compute_summary",
        lambda *a, **k: {
            "scanned": 1, "patterns": 1, "in_view": 1, "confirmed": 1,
            "forming": 0, "bullish": 1, "bearish": 0,
            "data_through": "2026-11-13", "last_scan_at": "2026-11-16T09:00:00",
            "pattern_counts": {"bull_flag": 1}, "family_counts": {"continuation": 1},
        },
    )

    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_current_user] = lambda: _FakeUser()
    try:
        with TestClient(app) as client:
            summary_1 = client.get(
                "/api/chart-patterns/summary",
                params={"universe": "custom", "timeframe": "1D"},
            ).json()
            lookup_1 = client.post(
                "/api/chart-patterns/patterns/lookup",
                json={"symbols": ["KAYNES"], "timeframe": "1D", "universe": "custom"},
            ).json()

            stamps["1D"] = "2026-11-16T10:00:00"

            summary_2 = client.get(
                "/api/chart-patterns/summary",
                params={"universe": "custom", "timeframe": "1D"},
            ).json()
            lookup_2 = client.post(
                "/api/chart-patterns/patterns/lookup",
                json={"symbols": ["KAYNES"], "timeframe": "1D", "universe": "custom"},
            ).json()
    finally:
        app.dependency_overrides.clear()

    assert summary_1 == summary_2
    assert lookup_1 == lookup_2


def test_summary_key_without_timeframe_carries_every_enabled_stamp(monkeypatch):
    """No-TF summaries aggregate across TFs, so any TF's scan must move the key."""
    stamps = {"1D": "t1", "15m": "t1", "1h": "t1"}
    calls = []

    def fake_stamps(universe, tf_ids):
        calls.append((universe, tuple(tf_ids)))
        return {tf: stamps.get(tf) for tf in tf_ids}

    monkeypatch.setattr(cp_api, "_scan_stamps_for", fake_stamps)
    monkeypatch.setattr(cp_api, "_valid_timeframe_ids", lambda: {"1D", "15m", "1h"})

    before = cp_api._summary_cache_key({"universe": "nifty50"})
    assert calls == [("nifty50", ("15m", "1D", "1h"))]

    stamps["15m"] = "t2"
    assert cp_api._summary_cache_key({"universe": "nifty50"}) != before


def test_lookup_key_moves_on_activity_even_without_completed_scan(monkeypatch):
    activity = [(10, "2026-11-16T09:00:00")]
    monkeypatch.setattr(
        cp_api, "_scan_stamps_for",
        lambda universe, tf_ids: {tf: "2026-11-16T09:00:00" for tf in tf_ids},
    )
    monkeypatch.setattr(
        cp_api, "_lookup_activity_stamp_for",
        lambda universe, timeframe, scope: activity[0],
    )

    before = cp_api._lookup_cache_key("1D", "nifty50", ("AAA",))
    activity[0] = (11, "2026-11-16T09:00:00")
    assert cp_api._lookup_cache_key("1D", "nifty50", ("AAA",)) != before


def test_frame_watermark_tracks_per_tf_timestamp_not_only_date():
    def hourly(closes, end):
        idx = pd.date_range(end=end, periods=len(closes), freq="h", tz="UTC")
        return pd.DataFrame(
            {
                "open": closes,
                "high": [c + 1 for c in closes],
                "low": [c - 1 for c in closes],
                "close": closes,
                "volume": [1000.0] * len(closes),
            },
            index=idx,
        )

    cp_api._remember_frame(("KAYNES", "1h"), hourly([100.0, 101.0], "2026-11-16T08:45:00"), 101.0, 1.0)
    before = cp_api._frame_watermark(["1h"])

    # Same-date bar roll on another symbol advances the per-TF max timestamp.
    cp_api._remember_frame(("INFY", "1h"), hourly([100.0, 102.0], "2026-11-16T09:45:00"), 102.0, 2.0)
    rolled = cp_api._frame_watermark(["1h"])
    assert rolled != before

    # A same-timestamp frame with a different close/interior does not churn.
    cp_api._remember_frame(("TCS", "1h"), hourly([200.0, 999.0], "2026-11-16T09:45:00"), 999.0, 9.0)
    assert cp_api._frame_watermark(["1h"]) == rolled


# --- /results scan-stamp cache + bare defaults -------------------------------


def _results_hit():
    return {
        "symbol": "KAYNES", "timeframe": "1D", "pattern_name": "Bull Flag",
        "pattern_id": "bull_flag", "confidence": 70.0, "status": "confirmed",
        "direction": "bullish", "bars_ago": 2, "end_date": "2026-11-13",
        "end_price": 3430.0, "breakout_level": 3400.0, "target": 3600.0,
        "stop": 3300.0, "rr": 1.5,
    }


def _install_results_spies(monkeypatch, stamps):
    """Count store/enrichment calls; the stamp fake drives the cache key."""
    calls = {"query": [], "enrich": 0}

    def fake_query_results(filters, limit=100, offset=0, **kwargs):
        calls["query"].append((copy.deepcopy(filters), limit, offset))
        return ([_results_hit()], 1, {"data_through": "2026-11-13"})

    def fake_enrich(items, timeframe=None, **kwargs):
        calls["enrich"] += 1
        for item in items:
            item["candles"] = []

    monkeypatch.setattr(cp_api.store, "query_results", fake_query_results)
    monkeypatch.setattr(cp_api, "_enrich_with_candles", fake_enrich)
    monkeypatch.setattr(
        cp_api, "_scan_stamps_for",
        lambda universe, tf_ids: {tf: stamps.get(tf) for tf in tf_ids},
    )
    return calls


def _results_client():
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_current_user] = lambda: _FakeUser()
    return TestClient(app), app


def test_results_second_identical_call_served_from_cache(monkeypatch):
    """Within one scan stamp the store + enrichment run once (3s TTL cache)."""
    calls = _install_results_spies(monkeypatch, {"1D": "t1"})
    client, app = _results_client()
    params = {"universe": "nifty50", "timeframe": "1D", "limit": 200, "offset": 0}
    try:
        first = client.get("/api/chart-patterns/results", params=params)
        second = client.get("/api/chart-patterns/results", params=params)
    finally:
        app.dependency_overrides.clear()

    assert first.status_code == 200 and second.status_code == 200
    assert first.json() == second.json()
    assert len(calls["query"]) == 1
    assert calls["enrich"] == 1
    # Response shape is unchanged by caching: risk fields stay stripped.
    item = first.json()["items"][0]
    for key in ("breakout_level", "target", "stop", "rr"):
        assert key not in item


def test_results_cache_invalidates_when_scan_stamp_advances(monkeypatch):
    """A newer completed scan moves the key, so the next call recomputes."""
    stamps = {"1D": "t1"}
    calls = _install_results_spies(monkeypatch, stamps)
    client, app = _results_client()
    params = {"universe": "nifty50", "timeframe": "1D"}
    try:
        client.get("/api/chart-patterns/results", params=params)
        client.get("/api/chart-patterns/results", params=params)
        assert len(calls["query"]) == 1

        stamps["1D"] = "t2"
        client.get("/api/chart-patterns/results", params=params)
        assert len(calls["query"]) == 2
        client.get("/api/chart-patterns/results", params=params)
        assert len(calls["query"]) == 2
    finally:
        app.dependency_overrides.clear()


def test_results_cache_key_covers_limit_offset_lookback_and_filters(monkeypatch):
    """Every response-affecting param differentiates the cache entry."""
    calls = _install_results_spies(monkeypatch, {"1D": "t1"})
    client, app = _results_client()
    base = {"universe": "nifty50", "timeframe": "1D"}
    try:
        client.get("/api/chart-patterns/results", params=base)
        client.get("/api/chart-patterns/results", params=base)
        assert len(calls["query"]) == 1

        client.get("/api/chart-patterns/results", params={**base, "limit": 50})
        assert len(calls["query"]) == 2
        client.get("/api/chart-patterns/results", params={**base, "offset": 50})
        assert len(calls["query"]) == 3
        client.get("/api/chart-patterns/results", params={**base, "lookback_bars": 250})
        assert len(calls["query"]) == 4
        client.get("/api/chart-patterns/results", params={**base, "direction": "bullish"})
        assert len(calls["query"]) == 5

        # The original entry is still cached under its own key.
        client.get("/api/chart-patterns/results", params=base)
        assert len(calls["query"]) == 5
    finally:
        app.dependency_overrides.clear()


def test_bare_results_defaults_to_nifty50_1d(monkeypatch):
    """Bare /results resolves to the registry/UI default scope before querying."""
    calls = _install_results_spies(monkeypatch, {"1D": "t1", "5m": "t1"})
    client, app = _results_client()
    try:
        bare = client.get("/api/chart-patterns/results")
        assert bare.status_code == 200
        filters, _limit, _offset = calls["query"][-1]
        assert filters["universe"] == "nifty50"
        assert filters["timeframe"] == "1D"

        # Bare and explicit-default resolve to the same cache entry.
        explicit = client.get(
            "/api/chart-patterns/results",
            params={"universe": "nifty50", "timeframe": "1D"},
        )
        assert explicit.status_code == 200
        assert len(calls["query"]) == 1

        # Partially bare: only the absent side defaults (deep-link race:
        # timeframe-scoped but universe-less still defaults the universe).
        tf_only = client.get("/api/chart-patterns/results", params={"timeframe": "5m"})
        assert tf_only.status_code == 200
        filters, _limit, _offset = calls["query"][-1]
        assert filters["universe"] == "nifty50"
        assert filters["timeframe"] == "5m"

        universe_only = client.get(
            "/api/chart-patterns/results", params={"universe": "nifty500"},
        )
        assert universe_only.status_code == 200
        filters, _limit, _offset = calls["query"][-1]
        assert filters["universe"] == "nifty500"
        assert filters["timeframe"] == "1D"

        # A job_id already pins one scan's universe/timeframe — defaults must
        # not fight it.
        by_job = client.get("/api/chart-patterns/results", params={"job_id": "cpj_x"})
        assert by_job.status_code == 200
        filters, _limit, _offset = calls["query"][-1]
        assert filters["job_id"] == "cpj_x"
        assert filters["universe"] is None
        assert filters["timeframe"] is None
    finally:
        app.dependency_overrides.clear()


def test_explicit_results_params_pass_through_unchanged(monkeypatch):
    """Explicit universe/timeframe/limit reach the store exactly as sent."""
    calls = _install_results_spies(monkeypatch, {"15m": "t1"})
    client, app = _results_client()
    try:
        resp = client.get(
            "/api/chart-patterns/results",
            params={"universe": "nifty500", "timeframe": "15m", "limit": 10, "offset": 20},
        )
    finally:
        app.dependency_overrides.clear()

    assert resp.status_code == 200
    filters, limit, offset = calls["query"][-1]
    assert filters["universe"] == "nifty500"
    assert filters["timeframe"] == "15m"
    assert (limit, offset) == (10, 20)
