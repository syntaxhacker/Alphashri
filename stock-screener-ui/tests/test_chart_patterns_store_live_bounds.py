"""Bounded live-hit storage (``chart_patterns/store.py``).

The live loop flushes every poll under a daily ``universe="live"`` job. These
tests pin the two bounds added to that write path -- short-window dedupe of an
identical ``(symbol, timeframe, pattern_id, direction)`` and the per-IST-day
row cap with oldest-first pruning -- plus the job-total refresh afterwards.
Hermetic: in-memory SQLite via ``test_db_engine``, no network/redis.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from chart_patterns import store
from db.models.chart_patterns import PatternComputeJob, PatternHit

pytestmark = pytest.mark.unit


@pytest.fixture
def live_store(test_db_engine):
    from sqlalchemy.orm import sessionmaker

    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    store.set_session_factory(factory)
    try:
        yield factory
    finally:
        store.reset_session_factory()


def _today_ist() -> str:
    return (datetime.now(timezone.utc) + timedelta(hours=5, minutes=30)).strftime("%Y%m%d")


def _live_job_id(tf: str = "15m") -> str:
    return f"cpj_live_{_today_ist()}_{tf}"


def _job(job_id: str, *, universe: str = "live", tf: str = "15m", total=None) -> None:
    job = {
        "job_id": job_id,
        "universe": universe,
        "timeframe": tf,
        "status": "completed",
    }
    if total is not None:
        job["total"] = total
        job["done"] = total
    store.save_job(job)


def _hit(sym: str, *, tf: str = "15m", pid: str = "bull_flag", direction: str = "",
         start_date: str = "2026-12-15", confidence: float = 90.0) -> dict:
    return {
        "symbol": sym,
        "timeframe": tf,
        "pattern_id": pid,
        "direction": direction,
        "start_date": start_date,
        "end_date": start_date,
        "confidence": confidence,
        "status": "confirmed",
    }


def _rows(factory) -> list[PatternHit]:
    session = factory()
    try:
        return session.query(PatternHit).order_by(PatternHit.id.asc()).all()
    finally:
        session.close()


def _job_row(factory, job_id: str):
    session = factory()
    try:
        return session.query(PatternComputeJob).filter_by(id=job_id).one()
    finally:
        session.close()


# --- dedupe ------------------------------------------------------------------

def test_short_window_dedupe_returns_existing_row_id(live_store, monkeypatch):
    monkeypatch.setenv(store.LIVE_HIT_DEDUPE_ENV, "300")
    job_id = _live_job_id()
    _job(job_id)

    first = store.save_live_hits(job_id, [_hit("AAA")])
    # Same identity (start_date/confidence deliberately differ): the existing
    # row id is returned and no second row is written.
    second = store.save_live_hits(
        job_id, [_hit("AAA", start_date="2026-12-14", confidence=50.0)]
    )

    assert first["stored"] == 1 and first["deduped"] == 0
    assert second["stored"] == 0 and second["deduped"] == 1
    assert second["ids"] == first["ids"]
    rows = _rows(live_store)
    assert len(rows) == 1 and rows[0].id == first["ids"][0]


def test_dedupe_window_expiry_stores_a_new_row(live_store, monkeypatch):
    monkeypatch.setenv(store.LIVE_HIT_DEDUPE_ENV, "300")
    job_id = _live_job_id()
    _job(job_id)
    now = datetime.now(timezone.utc)

    first = store.save_live_hits(job_id, [_hit("AAA")], now=now)
    later = store.save_live_hits(job_id, [_hit("AAA")], now=now + timedelta(hours=1))

    assert first["stored"] == 1
    assert later["stored"] == 1 and later["deduped"] == 0
    assert later["ids"] != first["ids"]
    assert len(_rows(live_store)) == 2


def test_dedupe_disabled_at_zero(live_store, monkeypatch):
    monkeypatch.setenv(store.LIVE_HIT_DEDUPE_ENV, "0")
    job_id = _live_job_id()
    _job(job_id)

    store.save_live_hits(job_id, [_hit("AAA")])
    second = store.save_live_hits(job_id, [_hit("AAA")])

    assert second["stored"] == 1 and second["deduped"] == 0
    assert len(_rows(live_store)) == 2


def test_dedupe_never_collapses_distinct_hits(live_store, monkeypatch):
    monkeypatch.setenv(store.LIVE_HIT_DEDUPE_ENV, "300")
    monkeypatch.setenv(store.LIVE_HIT_DAILY_CAP_ENV, "100")
    job_id = _live_job_id()
    _job(job_id)

    hits = [
        _hit("AAA", pid="p1", direction="bullish"),
        _hit("AAA", pid="p1", direction="bearish"),  # direction differs
        _hit("AAA", pid="p2", direction="bullish"),  # pattern differs
        _hit("AAA", tf="1h", pid="p1", direction="bullish"),  # timeframe differs
        _hit("BBB", pid="p1", direction="bullish"),  # symbol differs
    ]
    stats = store.save_live_hits(job_id, hits)

    assert stats["stored"] == 5 and stats["deduped"] == 0 and stats["pruned"] == 0
    assert len(_rows(live_store)) == 5


# --- per-day cap -------------------------------------------------------------

def test_daily_cap_prunes_oldest_first_and_refreshes_job_totals(live_store, monkeypatch):
    monkeypatch.setenv(store.LIVE_HIT_DEDUPE_ENV, "300")
    monkeypatch.setenv(store.LIVE_HIT_DAILY_CAP_ENV, "3")
    job_id = _live_job_id()
    _job(job_id, total=5)

    pruned = 0
    for index in range(5):
        stats = store.save_live_hits(job_id, [_hit(f"S{index}", pid=f"p{index}")])
        pruned += stats["pruned"]

    rows = _rows(live_store)
    assert [row.symbol for row in rows] == ["S2", "S3", "S4"]  # oldest-first
    assert pruned == 2
    job = _job_row(live_store, job_id)
    assert (job.total, job.done) == (3, 3)  # stale 5 refreshed to rows left


def test_cap_counts_across_timeframes_of_the_day(live_store, monkeypatch):
    monkeypatch.setenv(store.LIVE_HIT_DEDUPE_ENV, "300")
    monkeypatch.setenv(store.LIVE_HIT_DAILY_CAP_ENV, "2")
    tf1, tf2 = _live_job_id("15m"), _live_job_id("1h")
    _job(tf1, tf="15m")
    _job(tf2, tf="1h")

    store.save_live_hits(tf1, [_hit("AAA")])
    store.save_live_hits(tf2, [_hit("BBB", tf="1h")])
    stats = store.save_live_hits(tf2, [_hit("CCC", tf="1h", pid="p2")])

    assert stats["pruned"] == 1  # the day's oldest row (AAA), not per-job
    assert [row.symbol for row in _rows(live_store)] == ["BBB", "CCC"]
    assert _job_row(live_store, tf1).total == 0
    assert _job_row(live_store, tf2).total == 2


def _mark_graded(row_id: int, outcome: str = "target_hit") -> None:
    assert store.update_hit_payloads(
        {row_id: {"outcome": outcome, "outcome_at": "2026-12-15 10:00"}}
    ) == 1


def test_graded_prefilter_matches_json_dumps_spacing(live_store):
    """Regression: outcome payloads are `"outcome": "..."` (space after colon)."""
    job_id = _live_job_id()
    _job(job_id)
    row_id = store.save_live_hits(job_id, [_hit("AAA")])["ids"][0]
    _mark_graded(row_id)

    session = live_store()
    try:
        raw = session.query(PatternHit.payload_json).filter_by(id=row_id).scalar()
        assert '"outcome": ' in raw  # default json.dumps separator
        assert store._is_graded_payload(raw)
        graded = store._day_live_rows(
            session, *store._ist_day_window_utc(_today_ist()), graded_only=True
        )
    finally:
        session.close()
    assert [row[0] for row in graded] == [row_id]


def test_cap_prunes_graded_before_ungraded(live_store, monkeypatch):
    monkeypatch.setenv(store.LIVE_HIT_DEDUPE_ENV, "0")
    monkeypatch.setenv(store.LIVE_HIT_DAILY_CAP_ENV, "100")  # room during setup
    job_id = _live_job_id()
    _job(job_id, total=4)

    store.save_live_hits(job_id, [_hit("U1", pid="u1")])
    store.save_live_hits(job_id, [_hit("U2", pid="u2")])
    g1 = store.save_live_hits(job_id, [_hit("G1", pid="g1")])["ids"][0]
    g2 = store.save_live_hits(job_id, [_hit("G2", pid="g2")])["ids"][0]
    _mark_graded(g1)
    _mark_graded(g2)

    monkeypatch.setenv(store.LIVE_HIT_DAILY_CAP_ENV, "3")
    stats = store.save_live_hits(job_id, [_hit("U3", pid="u3")])

    assert stats["pruned"] == 2  # both graded rows, though they are the newest
    # The graded G1/G2 rows are gone; every ungraded row survived.
    assert [row.symbol for row in _rows(live_store)] == ["U1", "U2", "U3"]
    job = _job_row(live_store, job_id)
    assert (job.total, job.done) == (3, 3)


def test_cap_falls_back_to_oldest_ungraded_keeping_newest(live_store, monkeypatch):
    monkeypatch.setenv(store.LIVE_HIT_DEDUPE_ENV, "0")
    monkeypatch.setenv(store.LIVE_HIT_DAILY_CAP_ENV, "100")
    job_id = _live_job_id()
    _job(job_id, total=4)

    store.save_live_hits(job_id, [_hit("U1", pid="u1")])
    graded_id = store.save_live_hits(job_id, [_hit("G", pid="g")])["ids"][0]
    store.save_live_hits(job_id, [_hit("U2", pid="u2")])
    store.save_live_hits(job_id, [_hit("U3", pid="u3")])
    _mark_graded(graded_id)

    monkeypatch.setenv(store.LIVE_HIT_DAILY_CAP_ENV, "2")
    stats = store.save_live_hits(job_id, [_hit("U4", pid="u4")])

    # Graded G goes first; the two oldest ungraded follow; newest two survive.
    assert stats["pruned"] == 3
    assert [row.symbol for row in _rows(live_store)] == ["U3", "U4"]
    job = _job_row(live_store, job_id)
    assert (job.total, job.done) == (2, 2)


def test_cap_disabled_at_zero_keeps_everything(live_store, monkeypatch):
    monkeypatch.setenv(store.LIVE_HIT_DEDUPE_ENV, "0")
    monkeypatch.setenv(store.LIVE_HIT_DAILY_CAP_ENV, "0")
    job_id = _live_job_id()
    _job(job_id)

    for index in range(5):
        store.save_live_hits(job_id, [_hit(f"S{index}", pid=f"p{index}")])

    assert len(_rows(live_store)) == 5


# --- the live write path already in production -------------------------------

def test_save_hits_batch_applies_bounds_to_live_jobs_only(live_store, monkeypatch):
    monkeypatch.setenv(store.LIVE_HIT_DEDUPE_ENV, "300")
    monkeypatch.setenv(store.LIVE_HIT_DAILY_CAP_ENV, "2")
    live_id, scan_id = _live_job_id(), "cpj_scan_bounds"
    _job(live_id)
    _job(scan_id, universe="nifty500")

    assert store.save_hits_batch([(live_id, [_hit("AAA")])]) == 1
    assert store.save_hits_batch([(live_id, [_hit("AAA")])]) == 0  # deduped
    assert store.save_hits_batch(
        [(live_id, [_hit("BBB", pid="p2"), _hit("CCC", pid="p3")])]
    ) == 2
    # Non-live universes keep the plain insert path (cap/dedupe do not apply).
    three = [_hit("XXX", pid="x1"), _hit("XXX", pid="x1"), _hit("YYY", pid="x2")]
    assert store.save_hits_batch([(scan_id, three)]) == 3

    live_rows = [row for row in _rows(live_store) if row.job_id == live_id]
    assert [row.symbol for row in live_rows] == ["BBB", "CCC"]  # AAA pruned
    assert len([row for row in _rows(live_store) if row.job_id == scan_id]) == 3
