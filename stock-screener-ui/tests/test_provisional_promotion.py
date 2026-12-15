"""Provisional flag promotion tests.

``PatternHit.to_dict`` must surface ``provisional`` (strict ``is True``) so
every read path funneling through it (/results, /results/stream, symbol
detail, /hit/{id}) shows forming-bar detections; and the EOD outcomes row
query must exclude provisional rows from grading. Hermetic: in-memory model
instances + the in-memory ``test_db_engine`` fixture.
"""

from __future__ import annotations

import json

import pytest

from db.models.chart_patterns import PatternHit

pytestmark = pytest.mark.unit


def _hit(payload_json=None):
    return PatternHit(
        job_id="cpj_live_test",
        symbol="AAA",
        timeframe="15m",
        pattern_id="bull_flag",
        pattern_name="Bull Flag",
        family="continuation",
        direction="bullish",
        status="confirmed",
        payload_json=payload_json,
    )


def test_to_dict_provisional_true():
    row = _hit(payload_json=json.dumps({"provisional": True, "trendlines": []}))
    assert row.to_dict()["provisional"] is True


def test_to_dict_provisional_false_and_absent():
    assert _hit(payload_json=json.dumps({"provisional": False})).to_dict()["provisional"] is False
    assert _hit(payload_json=json.dumps({"trendlines": []})).to_dict()["provisional"] is False
    assert _hit(payload_json=None).to_dict()["provisional"] is False


def test_to_dict_provisional_strict_true_only():
    # Truthy-but-not-True payload values do not count as provisional.
    assert _hit(payload_json=json.dumps({"provisional": 1})).to_dict()["provisional"] is False
    assert _hit(payload_json=json.dumps({"provisional": "true"})).to_dict()["provisional"] is False


def test_to_dict_provisional_via_parsed_payload_argument():
    # Read paths pass the once-parsed payload dict positionally.
    row = _hit(payload_json=json.dumps({"provisional": False}))
    assert row.to_dict({"provisional": True})["provisional"] is True


@pytest.fixture
def live_store(test_db_engine):
    from sqlalchemy.orm import sessionmaker

    from chart_patterns import store

    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    store.set_session_factory(factory)
    try:
        yield factory
    finally:
        store.reset_session_factory()


def test_query_live_hit_rows_excludes_provisional(live_store):
    from chart_patterns import store

    store.save_job({
        "job_id": "cpj_live_prov", "universe": "live", "timeframe": "15m",
        "status": "completed",
    })
    store.save_hits_batch([("cpj_live_prov", [
        {
            "symbol": "AAA", "timeframe": "15m", "pattern_id": "bull_flag",
            "start_date": "2026-12-15", "confidence": 90.0, "provisional": True,
        },
        {
            "symbol": "BBB", "timeframe": "15m", "pattern_id": "bull_flag",
            "start_date": "2026-12-15", "confidence": 85.0,
        },
    ])])

    rows = store.query_live_hit_rows()
    assert [(r["symbol"], r["provisional"]) for r in rows] == [("BBB", False)]
