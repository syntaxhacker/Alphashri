"""Pattern matrix enrichment for the LevelBook read path."""

from __future__ import annotations

from datetime import datetime

import pytest
from sqlalchemy.orm import sessionmaker

from api.levels_api.service import PATTERN_TIMEFRAMES, load_pattern_matrix
from db.models.chart_patterns import PatternComputeJob, PatternHit

pytestmark = pytest.mark.unit


@pytest.fixture
def session_factory(test_engine, monkeypatch):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_engine)
    import db.database as database

    monkeypatch.setattr(database, "SessionLocal", factory)
    return factory


def _job(job_id: str, timeframe: str, finished: datetime) -> PatternComputeJob:
    return PatternComputeJob(
        id=job_id,
        universe="nifty50",
        timeframe=timeframe,
        status="completed",
        total=50,
        done=50,
        finished_at=finished,
    )


def _hit(job_id: str, timeframe: str, pattern_id: str, confidence: float) -> PatternHit:
    return PatternHit(
        job_id=job_id,
        symbol="RELIANCE",
        timeframe=timeframe,
        pattern_id=pattern_id,
        pattern_name=pattern_id.replace("_", " ").title(),
        family="classic",
        direction="bullish",
        status="confirmed",
        confidence=confidence,
        bars_ago=2,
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
