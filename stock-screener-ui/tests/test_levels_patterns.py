"""Pattern matrix enrichment for the LevelBook read path."""

from __future__ import annotations

from datetime import datetime

import pytest
from sqlalchemy.orm import sessionmaker

from api.levels_api.service import (
    PATTERN_TIMEFRAMES,
    _canonical_pattern_jobs,
    load_pattern_matrix,
)
from db.models.chart_patterns import PatternComputeJob, PatternHit

pytestmark = pytest.mark.unit


@pytest.fixture
def session_factory(test_engine, monkeypatch):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_engine)
    import db.database as database

    monkeypatch.setattr(database, "SessionLocal", factory)
    return factory


def _job(
    job_id: str,
    timeframe: str,
    finished: datetime,
    universe: str = "nifty50",
) -> PatternComputeJob:
    return PatternComputeJob(
        id=job_id,
        universe=universe,
        timeframe=timeframe,
        status="completed",
        total=50,
        done=50,
        finished_at=finished,
    )


def _hit(
    job_id: str,
    timeframe: str,
    pattern_id: str,
    confidence: float,
    start_date: str | None = None,
    status: str = "confirmed",
) -> PatternHit:
    return PatternHit(
        job_id=job_id,
        symbol="RELIANCE",
        timeframe=timeframe,
        pattern_id=pattern_id,
        pattern_name=pattern_id.replace("_", " ").title(),
        family="classic",
        direction="bullish",
        status=status,
        confidence=confidence,
        bars_ago=2,
        start_date=start_date,
    )


def test_pattern_matrix_returns_six_timeframes_and_latest_job(session_factory):
    session = session_factory()
    try:
        session.add_all(
            [
                _job("old-15m", "15m", datetime(2026, 11, 28, 15, 30)),
                _job("new-15m", "15m", datetime(2026, 12, 1, 15, 30)),
                # A newer no-hit scan must not erase the last known hit.
                _job("empty-15m", "15m", datetime(2026, 12, 2, 15, 30)),
                _job("day", "1D", datetime(2026, 12, 1, 15, 30)),
            ]
        )
        session.add_all(
            [
                _hit("old-15m", "15m", "old_pattern", 0.9),
                _hit("new-15m", "15m", "ascending_channel", 0.8),
                _hit("new-15m", "15m", "bull_flag", 0.7),
                _hit("day", "1D", "cup_handle", 0.6),
            ]
        )
        session.commit()
    finally:
        session.close()

    matrix = load_pattern_matrix("RELIANCE")

    assert set(matrix) == set(PATTERN_TIMEFRAMES)
    assert matrix["15m"]["job_id"] == "new-15m"
    assert matrix["15m"]["universe"] == "nifty50"
    assert [hit["pattern_id"] for hit in matrix["15m"]["hits"]] == [
        "ascending_channel",
        "bull_flag",
    ]
    assert matrix["1D"]["job_id"] == "day"
    assert matrix["1D"]["hits"][0]["pattern_id"] == "cup_handle"
    assert "pivots" not in matrix["1D"]["hits"][0]
    assert "trendlines" not in matrix["1D"]["hits"][0]
    assert matrix["4h"] == {
        "job_id": None,
        "universe": None,
        "scanned_at": None,
        "hits": [],
    }


def test_pattern_matrix_cross_universe_identity_uses_store_max_id(session_factory):
    """Latest-finished (B) must not beat the higher-id copy (A) for one identity.

    Mirrors F4: both universes store the same (symbol, tf, pattern, start)
    identity. The store's canonical rule is MAX(id) per identity, so the
    all_equity copy — inserted later, hence higher id — wins even though the
    nifty500 job finished later. The universe-scoped store read for
    all_equity and the levels matrix must agree on that copy.
    """
    from chart_patterns import store

    finished_b = datetime(2026, 12, 2, 15, 30)
    finished_a = datetime(2026, 12, 1, 15, 30)
    session = session_factory()
    try:
        session.add_all(
            [
                _job("b-1d", "1D", finished_b, universe="nifty500"),
                _job("a-1d", "1D", finished_a, universe="all_equity"),
            ]
        )
        # B's hit is inserted first (lower id) despite its later finished_at.
        session.add_all(
            [
                _hit("b-1d", "1D", "double_bottom", 0.27,
                     start_date="2026-10-23", status="failed"),
                _hit("a-1d", "1D", "double_bottom", 0.48,
                     start_date="2026-10-23", status="confirmed"),
            ]
        )
        session.commit()
        ids_by_job = {
            hit.job_id: hit.id
            for hit in session.query(PatternHit).order_by(PatternHit.id).all()
        }
    finally:
        session.close()

    matrix = load_pattern_matrix("RELIANCE")
    bucket = matrix["1D"]
    assert [hit["id"] for hit in bucket["hits"]] == [ids_by_job["a-1d"]]
    assert bucket["hits"][0]["status"] == "confirmed"
    assert bucket["job_id"] == "a-1d"
    assert bucket["universe"] == "all_equity"
    assert bucket["scanned_at"] == finished_a.isoformat()

    store.set_session_factory(session_factory)
    try:
        items, total, _ = store.query_results(
            {
                "universe": "all_equity",
                "timeframe": "1D",
                "symbol": "RELIANCE",
                "pattern_id": "double_bottom",
            },
            include_52w=False,
        )
    finally:
        store.reset_session_factory()
    assert total == 1
    assert items[0]["id"] == bucket["hits"][0]["id"]


def test_pattern_matrix_finished_at_tie_does_not_pool_universes(session_factory):
    """An exact finished_at tie across universes yields one canonical copy."""
    finished = datetime(2026, 12, 1, 15, 30)
    session = session_factory()
    try:
        session.add_all(
            [
                _job("a-1d", "1D", finished, universe="all_equity"),
                _job("b-1d", "1D", finished, universe="nifty500"),
            ]
        )
        session.add_all(
            [
                _hit("a-1d", "1D", "double_bottom", 0.48,
                     start_date="2026-10-23"),
                _hit("b-1d", "1D", "double_bottom", 0.27,
                     start_date="2026-10-23", status="failed"),
            ]
        )
        session.commit()
        ids_by_job = {
            hit.job_id: hit.id
            for hit in session.query(PatternHit).order_by(PatternHit.id).all()
        }
    finally:
        session.close()

    bucket = load_pattern_matrix("RELIANCE")["1D"]
    # MAX(id) copy only (the nifty500 one, inserted second) — never both
    # universes pooled under a single label.
    assert [hit["id"] for hit in bucket["hits"]] == [ids_by_job["b-1d"]]
    assert bucket["job_id"] == "b-1d"
    assert bucket["universe"] == "nifty500"


def test_pattern_matrix_merges_distinct_patterns_across_universes(session_factory):
    """Distinct identities from each universe's canonical job both survive.

    When the retained hits span jobs/universes the bucket must not claim a
    single job/universe: job_id/universe are null and scanned_at is the
    newest contributing job's finish.
    """
    finished_b = datetime(2026, 12, 2, 15, 30)
    session = session_factory()
    try:
        session.add_all(
            [
                _job("a-1d", "1D", datetime(2026, 12, 1, 15, 30),
                     universe="all_equity"),
                _job("b-1d", "1D", finished_b, universe="nifty500"),
            ]
        )
        session.add_all(
            [
                _hit("a-1d", "1D", "bull_flag", 0.7, start_date="2026-11-18"),
                _hit("b-1d", "1D", "cup_handle", 0.6, start_date="2026-11-20"),
            ]
        )
        session.commit()
    finally:
        session.close()

    bucket = load_pattern_matrix("RELIANCE")["1D"]
    assert [hit["pattern_id"] for hit in bucket["hits"]] == [
        "bull_flag",
        "cup_handle",
    ]
    assert bucket["job_id"] is None
    assert bucket["universe"] is None
    assert bucket["scanned_at"] == finished_b.isoformat()


def test_canonical_pattern_jobs_is_bounded_by_partitions_not_history(session_factory):
    """20 superseded jobs per partition must still yield one candidate row each.

    Job rows are never pruned, so an unbounded candidate read would grow with
    every scan. The windowed query returns only the rank-1 job per
    (timeframe, universe) -- here 6 timeframes x 2 universes, newest first.
    """
    session = session_factory()
    try:
        jobs = []
        hits = []
        for timeframe in PATTERN_TIMEFRAMES:
            for universe in ("nifty50", "all_equity"):
                for day in range(1, 21):
                    job_id = f"{timeframe}-{universe}-{day}"
                    jobs.append(_job(job_id, timeframe, datetime(2026, 11, day), universe=universe))
                    hits.append(_hit(job_id, timeframe, f"pattern_{day}", 0.5))
        session.add_all(jobs)
        session.add_all(hits)
        session.commit()

        rows = _canonical_pattern_jobs(session, "RELIANCE")
    finally:
        session.close()

    assert len(rows) == len(PATTERN_TIMEFRAMES) * 2
    picked = {(row.hit_timeframe, row.universe): row.job_id for row in rows}
    for timeframe in PATTERN_TIMEFRAMES:
        for universe in ("nifty50", "all_equity"):
            assert picked[(timeframe, universe)] == f"{timeframe}-{universe}-20"


def test_canonical_pattern_jobs_ranks_a_null_finished_at_last(session_factory):
    """An undated completed job keeps the old rank (finished_at or min)."""
    session = session_factory()
    try:
        session.add_all(
            [
                _job("dated", "1D", datetime(2026, 11, 1)),
                _job("undated", "1D", None),
            ]
        )
        session.add_all(
            [
                _hit("dated", "1D", "cup_handle", 0.4),
                # Higher hit id, but no finished_at: must not win the rank.
                _hit("undated", "1D", "bull_flag", 0.9),
            ]
        )
        session.commit()

        rows = _canonical_pattern_jobs(session, "RELIANCE")
    finally:
        session.close()

    assert [(row.hit_timeframe, row.job_id) for row in rows] == [("1D", "dated")]
