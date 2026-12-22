"""Conditional GET (ETag / 304) for the chart-patterns read endpoints.

``/matrix``, ``/results`` and ``/summary`` are not user-scoped (no auth
dependency), so one shared ETag per payload is safe. A future user-scoped
endpoint must fold the user into both its read-cache key and its ETag; the
tests below pin the shared-payload behaviour only.

The ETag is a strong validator over the exact response bytes, so "data
changed" always implies "ETag changed" - the change test simulates the 3 s
read-cache TTL expiring instead of sleeping it out.
"""

from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

import api.chart_patterns as cp_api
from api.chart_patterns import router
from chart_patterns import store
from db.database import get_db

pytestmark = pytest.mark.unit


@pytest.fixture
def cp_client(test_db_engine):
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
        # Per-test store factory: the read-cache keys include it, so payloads
        # never collide across tests, and the stamp probes stay on the
        # isolated engine instead of the real DB.
        store.set_session_factory(factory)
        cp_api._clear_read_caches()
        with TestClient(app) as client:
            yield client
    finally:
        cp_api._clear_read_caches()
        store.reset_session_factory()
        app.dependency_overrides.clear()


def _hit(hit_id: int, timeframe: str = "1D") -> dict:
    return {
        "id": hit_id,
        "symbol": f"SYM{hit_id:03d}",
        "name": f"Symbol {hit_id}",
        "timeframe": timeframe,
        "pattern_id": "falling_wedge",
        "pattern_name": "Falling Wedge",
        "family": "reversal",
        "direction": "bullish",
        "status": "confirmed",
        "quality": "strong",
        "confidence": 50.0 + hit_id,
        "start_date": "2026-04-26",
        "end_date": "2026-09-26",
        "start_price": 100.0,
        "end_price": 110.0,
        "bars_ago": 1,
        "range_pos": 60.0,
    }


def _patch_results_store(monkeypatch, data_by_tf: dict):
    def fake_query(filters, limit=100, offset=0, **_lite):
        items = list(data_by_tf.get(filters.get("timeframe"), []))
        return items, len(items), {"data_through": None, "patterns": len(items)}

    monkeypatch.setattr(cp_api.store, "query_results", fake_query)


def _matrix(client, headers=None, **params):
    return client.get(
        "/api/chart-patterns/matrix",
        params={"universe": "custom", "timeframes": ["1D"], "limit": 50, **params},
        headers=headers or {},
    )


def _results(client, headers=None, **params):
    return client.get(
        "/api/chart-patterns/results",
        params={"limit": 5, **params},
        headers=headers or {},
    )


def _summary(client, headers=None, **params):
    return client.get(
        "/api/chart-patterns/summary", params=params, headers=headers or {}
    )


def _assert_conditional_headers(response):
    etag = response.headers.get("etag")
    assert etag and etag.startswith('"') and etag.endswith('"'), etag
    assert response.headers.get("cache-control") == "private, no-cache"
    return etag


def test_matrix_200_then_304_and_bytes_avoided(cp_client, monkeypatch):
    _patch_results_store(monkeypatch, {"1D": [_hit(i) for i in range(40)]})

    first = _matrix(cp_client)
    assert first.status_code == 200
    etag = _assert_conditional_headers(first)
    assert first.json()["rows"]

    second = _matrix(cp_client, headers={"If-None-Match": etag})
    assert second.status_code == 304
    assert second.content == b""
    assert second.headers["etag"] == etag
    assert second.headers["cache-control"] == "private, no-cache"

    avoided = len(first.content) - len(second.content)
    assert avoided == len(first.content) > 5000
    print(f"matrix ETag avoided {avoided} bytes on the repeat request")


def test_matrix_etag_is_content_derived_not_time_derived(cp_client, monkeypatch):
    """An expired cache entry that rebuilds the same payload keeps the ETag."""
    _patch_results_store(monkeypatch, {"1D": [_hit(1)]})

    first = _matrix(cp_client)
    etag = _assert_conditional_headers(first)
    cp_api._clear_read_caches()  # same as the 3 s TTL expiring
    again = _matrix(cp_client)

    assert again.status_code == 200
    assert again.headers["etag"] == etag


def test_matrix_changed_data_yields_a_new_etag(cp_client, monkeypatch):
    _patch_results_store(monkeypatch, {"1D": [_hit(1)]})
    first = _matrix(cp_client)
    etag = _assert_conditional_headers(first)

    _patch_results_store(monkeypatch, {"1D": [_hit(1), _hit(2)]})
    cp_api._clear_read_caches()  # simulate the TTL expiring
    changed = _matrix(cp_client, headers={"If-None-Match": etag})

    assert changed.status_code == 200
    assert changed.headers["etag"] != etag
    assert len(changed.json()["rows"]) == 2


def test_matrix_stale_or_wrong_etag_still_200(cp_client, monkeypatch):
    _patch_results_store(monkeypatch, {"1D": [_hit(1)]})
    etag = _assert_conditional_headers(_matrix(cp_client))

    for stale in ('"deadbeef"', 'W/"other-validator"', "not-an-etag"):
        response = _matrix(cp_client, headers={"If-None-Match": stale})
        assert response.status_code == 200, stale
        assert response.headers["etag"] == etag


@pytest.mark.parametrize("header", ["*", "W/{etag}"])
def test_matrix_if_none_match_weak_forms(cp_client, monkeypatch, header):
    """RFC 7232 weak comparison: ``*`` and ``W/`` around our tag match."""
    _patch_results_store(monkeypatch, {"1D": [_hit(1)]})
    etag = _assert_conditional_headers(_matrix(cp_client))

    response = _matrix(cp_client, headers={"If-None-Match": header.format(etag=etag)})

    assert response.status_code == 304
    assert response.content == b""


def test_results_200_then_304(cp_client, monkeypatch):
    _patch_results_store(monkeypatch, {"1D": []})

    first = _results(cp_client)
    assert first.status_code == 200
    etag = _assert_conditional_headers(first)

    second = _results(cp_client, headers={"If-None-Match": etag})
    assert second.status_code == 304
    assert second.content == b""


def test_results_changed_summary_yields_a_new_etag(cp_client, monkeypatch):
    _patch_results_store(monkeypatch, {"1D": []})
    first = _results(cp_client)
    etag = _assert_conditional_headers(first)

    def fake_query(filters, limit=100, offset=0, **_lite):
        return [], 3, {"data_through": "2026-09-26"}

    monkeypatch.setattr(cp_api.store, "query_results", fake_query)
    cp_api._clear_read_caches()
    changed = _results(cp_client, headers={"If-None-Match": etag})

    assert changed.status_code == 200
    assert changed.headers["etag"] != etag
    assert changed.json()["total"] == 3


def test_summary_200_then_304(cp_client, monkeypatch):
    monkeypatch.setattr(
        cp_api.store,
        "compute_summary",
        lambda filters: {"scanned": 12, "patterns": 4, "data_through": "2026-09-26"},
    )

    first = _summary(cp_client)
    assert first.status_code == 200
    etag = _assert_conditional_headers(first)

    second = _summary(cp_client, headers={"If-None-Match": etag})
    assert second.status_code == 304
    assert second.content == b""
    assert second.headers["etag"] == etag


# ---------------------------------------------------------------------------
# Version-aware TTL: an expired entry is revalidated before it is rebuilt
# ---------------------------------------------------------------------------

def _zero_ttl(monkeypatch):
    """Make every entry expire immediately so each read takes the TTL path."""
    monkeypatch.setattr(cp_api, "_READ_CACHE_TTL_SEC", 0)


def test_summary_expired_ttl_reuses_payload_when_version_unchanged(cp_client, monkeypatch):
    _zero_ttl(monkeypatch)
    builds: list[int] = []

    def fake_summary(filters):
        builds.append(1)
        return {"scanned": 12, "patterns": 4, "data_through": "2026-09-26"}

    monkeypatch.setattr(cp_api.store, "compute_summary", fake_summary)

    first = _summary(cp_client)
    etag = _assert_conditional_headers(first)
    second = _summary(cp_client, headers={"If-None-Match": etag})

    assert second.status_code == 304
    assert second.headers["etag"] == etag
    assert len(builds) == 1, "an unchanged data version must extend, not rebuild"


def test_summary_version_change_rebuilds_and_changes_etag(cp_client, monkeypatch):
    _zero_ttl(monkeypatch)
    builds: list[int] = []

    def fake_summary(filters):
        builds.append(1)
        return {"scanned": len(builds), "patterns": 4}

    monkeypatch.setattr(cp_api.store, "compute_summary", fake_summary)
    versions = iter([("summary", 1, "t1")])
    monkeypatch.setattr(
        cp_api, "_read_data_version",
        lambda: next(versions, ("summary", 2, "t2")),
    )

    first = _summary(cp_client)
    etag = _assert_conditional_headers(first)

    second = _summary(cp_client, headers={"If-None-Match": etag})

    assert second.status_code == 200
    assert second.headers["etag"] != etag
    assert len(builds) == 2


def test_summary_failed_version_probe_never_extends(cp_client, monkeypatch):
    _zero_ttl(monkeypatch)
    builds: list[int] = []

    def fake_summary(filters):
        builds.append(1)
        return {"scanned": 12}

    monkeypatch.setattr(cp_api.store, "compute_summary", fake_summary)
    monkeypatch.setattr(cp_api, "_read_data_version", lambda: None)

    first = _summary(cp_client)
    etag = _assert_conditional_headers(first)
    second = _summary(cp_client, headers={"If-None-Match": etag})

    # The rebuilt payload is byte-identical, so the conditional layer still
    # answers 304; the proof of the rebuild is the build count, not the status.
    assert second.status_code == 304
    assert second.headers["etag"] == etag
    assert len(builds) == 2, "a failed probe must fall back to the TTL"


def test_read_data_version_moves_on_new_hit_and_job(test_db_engine):
    """The real probe: append-only hits move it, and so does job activity."""
    from datetime import datetime as _datetime

    from db.models.chart_patterns import PatternComputeJob, PatternHit

    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    store.set_session_factory(factory)
    try:
        before = cp_api._read_data_version()
        assert before is not None

        with factory() as session:
            session.add(PatternHit(
                job_id="parity-job", symbol="AAA", timeframe="1D",
                pattern_id="falling_wedge", pattern_name="Falling Wedge",
                family="reversal", direction="bullish", status="confirmed",
            ))
            session.commit()
        after_hit = cp_api._read_data_version()
        assert after_hit != before

        with factory() as session:
            session.add(PatternComputeJob(
                id="parity-job", universe="nifty50", timeframe="1D",
                status="completed", total=1, done=1,
                finished_at=_datetime(2026, 1, 1, 12, 0),
            ))
            session.commit()
        after_job = cp_api._read_data_version()
        assert after_job != after_hit
    finally:
        store.reset_session_factory()
