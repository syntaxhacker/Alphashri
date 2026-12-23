"""Results retention for chart-pattern hits + jobs (``chart_patterns/store.py``).

``pattern_hits`` grows with the live daily cap and ``pattern_compute_jobs``
with every scan, and nothing evicted them by age. These tests pin the policy:
old ungraded rows are pruned first, graded rows survive until their longer cap,
recent rows are protected, the hard row cap is respected with the same order,
and pruning keeps live job totals / job references consistent.
Hermetic: in-memory SQLite via ``test_db_engine``, no network/redis.
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta

import pytest

from chart_patterns import store
from db.models.chart_patterns import PatternComputeJob, PatternHit

pytestmark = pytest.mark.unit

#: Pinned "now" (naive UTC, the column convention) so ages are deterministic.
NOW = datetime(2026, 12, 23, 12, 0, 0)


@pytest.fixture
def retention_store(test_db_engine, monkeypatch):
    from sqlalchemy.orm import sessionmaker

    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    store.set_session_factory(factory)
    monkeypatch.setattr(store, "_last_retention_monotonic", 0.0)
    monkeypatch.setattr(store, "_monotonic", lambda: 10_000.0)
    try:
        yield factory
    finally:
        store.reset_session_factory()


def _policy(monkeypatch, *, ungraded=30, graded=180, max_rows=0, job_days=0):
    monkeypatch.setenv(store.RETENTION_DAYS_ENV, str(ungraded))
    monkeypatch.setenv(store.GRADED_RETENTION_DAYS_ENV, str(graded))
    monkeypatch.setenv(store.MAX_ROWS_ENV, str(max_rows))
    monkeypatch.setenv(store.JOB_RETENTION_DAYS_ENV, str(job_days))


def _job(factory, job_id, *, days_old=0, status="completed", universe="nifty500",
         tf="1D", total=0, done=0):
    session = factory()
    try:
        session.add(
            PatternComputeJob(
                id=job_id,
                universe=universe,
                timeframe=tf,
                status=status,
                total=total,
                done=done,
                failed=0,
                skipped=0,
                created_at=NOW - timedelta(days=days_old),
            )
        )
        session.commit()
    finally:
        session.close()


def _hit(factory, job_id, symbol, *, days_old=0, graded=False, tf="1D", pid="bull_flag"):
    session = factory()
    try:
        row = store._build_hit_row(
            job_id,
            {
                "symbol": symbol,
                "timeframe": tf,
                "pattern_id": pid,
                "pattern_name": "Bull Flag",
                "family": "continuation",
                "direction": "bullish",
                "status": "confirmed",
                "confidence": 80.0,
                "start_date": "2026-12-01",
                "end_date": "2026-12-10",
            },
        )
        row.created_at = NOW - timedelta(days=days_old)
        session.add(row)
        session.commit()
        row_id = row.id
    finally:
        session.close()
    if graded:
        assert store.update_hit_payloads(
            {row_id: {"outcome": "target_hit", "outcome_at": "2026-12-10 10:00"}}
        ) == 1
    return row_id


def _symbols(factory):
    session = factory()
    try:
        return [
            row[0]
            for row in session.query(PatternHit.symbol).order_by(PatternHit.id.asc())
        ]
    finally:
        session.close()


def _job_ids(factory):
    session = factory()
    try:
        return sorted(row[0] for row in session.query(PatternComputeJob.id))
    finally:
        session.close()


def _job_row(factory, job_id):
    session = factory()
    try:
        return session.query(PatternComputeJob).filter_by(id=job_id).one()
    finally:
        session.close()


# --- age caps ---------------------------------------------------------------

def test_old_ungraded_pruned_graded_and_recent_kept(retention_store, monkeypatch):
    factory = retention_store
    _policy(monkeypatch)
    _job(factory, "cpj_old")
    _hit(factory, "cpj_old", "OLD_UNGRADED", days_old=60)
    _hit(factory, "cpj_old", "OLD_GRADED", days_old=60, graded=True)
    _hit(factory, "cpj_old", "NEW_UNGRADED", days_old=1)
    _hit(factory, "cpj_old", "NEW_GRADED", days_old=1, graded=True)

    stats = store.prune_results(force=True, now=NOW)

    assert stats["deleted_hits"] == 1
    assert _symbols(factory) == ["OLD_GRADED", "NEW_UNGRADED", "NEW_GRADED"]


def test_graded_age_cap_only_touches_graded(retention_store, monkeypatch):
    factory = retention_store
    _policy(monkeypatch, ungraded=0, graded=30)
    _job(factory, "cpj_old")
    _hit(factory, "cpj_old", "OLD_UNGRADED", days_old=60)
    _hit(factory, "cpj_old", "OLD_GRADED", days_old=60, graded=True)
    _hit(factory, "cpj_old", "NEW_GRADED", days_old=1, graded=True)

    stats = store.prune_results(force=True, now=NOW)

    assert stats["deleted_hits"] == 1
    assert _symbols(factory) == ["OLD_UNGRADED", "NEW_GRADED"]


def test_zero_disables_every_bound(retention_store, monkeypatch):
    factory = retention_store
    _policy(monkeypatch, ungraded=0, graded=0, max_rows=0, job_days=0)
    _job(factory, "cpj_old", days_old=400)
    _hit(factory, "cpj_old", "ANCIENT", days_old=400)

    stats = store.prune_results(force=True, now=NOW)

    assert stats["skipped"] is False
    assert stats["deleted_hits"] == 0 and stats["deleted_jobs"] == 0
    assert _symbols(factory) == ["ANCIENT"]
    assert _job_ids(factory) == ["cpj_old"]


# --- hard row cap -----------------------------------------------------------

def _seed_cap_rows(factory):
    _job(factory, "cpj_cap")
    _hit(factory, "cpj_cap", "U1", days_old=10, pid="u1")
    _hit(factory, "cpj_cap", "U2", days_old=9, pid="u2")
    _hit(factory, "cpj_cap", "G1", days_old=8, graded=True, pid="g1")
    _hit(factory, "cpj_cap", "G2", days_old=7, graded=True, pid="g2")
    _hit(factory, "cpj_cap", "R1", days_old=0, pid="r1")


def test_row_cap_respected_old_ungraded_first(retention_store, monkeypatch):
    factory = retention_store
    _policy(monkeypatch, ungraded=0, graded=0, max_rows=3)
    _seed_cap_rows(factory)

    stats = store.prune_results(force=True, now=NOW)

    assert stats["deleted_hits"] == 2
    assert stats["remaining_hits"] == 3
    assert _symbols(factory) == ["G1", "G2", "R1"]  # both old ungraded went first


def test_row_cap_falls_back_to_old_graded_before_recent(retention_store, monkeypatch):
    factory = retention_store
    _policy(monkeypatch, ungraded=0, graded=0, max_rows=2)
    _seed_cap_rows(factory)

    store.prune_results(force=True, now=NOW)

    assert _symbols(factory) == ["G2", "R1"]  # U1,U2 then oldest graded G1


def test_row_cap_is_hard_even_when_only_recent_rows_remain(retention_store, monkeypatch):
    factory = retention_store
    _policy(monkeypatch, ungraded=0, graded=0, max_rows=1)
    _job(factory, "cpj_cap")
    _hit(factory, "cpj_cap", "R1", days_old=0, pid="r1")
    _hit(factory, "cpj_cap", "R2", days_old=0, pid="r2")

    store.prune_results(force=True, now=NOW)

    assert _symbols(factory) == ["R2"]  # newest kept, cap still enforced


# --- job consistency --------------------------------------------------------

def test_live_job_totals_refreshed_after_hit_prune(retention_store, monkeypatch):
    factory = retention_store
    _policy(monkeypatch, job_days=0)
    job_id = "cpj_live_20261001_15m"
    _job(factory, job_id, days_old=60, universe="live", tf="15m", total=2, done=2)
    _hit(factory, job_id, "AAA", days_old=60, tf="15m", pid="p1")
    _hit(factory, job_id, "BBB", days_old=60, tf="15m", pid="p2")

    store.prune_results(force=True, now=NOW)

    job = _job_row(factory, job_id)
    assert (job.total, job.done) == (0, 0)


def test_job_retention_only_deletes_old_hitless_finished_jobs(retention_store, monkeypatch):
    factory = retention_store
    _policy(monkeypatch, job_days=90)
    _job(factory, "cpj_old_empty", days_old=120)
    _job(factory, "cpj_old_with_hit", days_old=120)
    _hit(factory, "cpj_old_with_hit", "KEPT", days_old=60, graded=True)
    _job(factory, "cpj_recent", days_old=5)
    _job(factory, "cpj_old_running", days_old=120, status="running")

    stats = store.prune_results(force=True, now=NOW)

    assert stats["deleted_jobs"] == 1
    assert _job_ids(factory) == [
        "cpj_old_running",
        "cpj_old_with_hit",
        "cpj_recent",
    ]
    assert _symbols(factory) == ["KEPT"]


# --- throttle / fail-soft / wiring ------------------------------------------

def test_throttled_unless_forced(retention_store, monkeypatch):
    _policy(monkeypatch)
    monkeypatch.setenv(store.PRUNE_INTERVAL_ENV, "3600")

    assert store.prune_results(now=NOW)["skipped"] is False
    assert store.prune_results(now=NOW)["skipped"] is True
    assert store.prune_results(force=True, now=NOW)["skipped"] is False


def test_db_failure_is_fail_soft(retention_store):
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    store.set_session_factory(sessionmaker(bind=create_engine("sqlite://")))

    stats = store.prune_results(force=True, now=NOW)

    assert stats["deleted_hits"] == 0 and stats["deleted_jobs"] == 0
    assert stats["skipped"] is False
    assert stats["remaining_hits"] is None


def test_save_hits_batch_runs_retention(retention_store, monkeypatch):
    factory = retention_store
    calls = []
    monkeypatch.setattr(
        store, "prune_results", lambda **kwargs: calls.append(kwargs) or {}
    )
    _job(factory, "cpj_scan")

    store.save_hits_batch(
        [("cpj_scan", [{"symbol": "AAA", "timeframe": "1D", "pattern_id": "p1"}])]
    )

    assert calls == [{}]


# --- space reclamation ------------------------------------------------------
# A prune frees pages into SQLite's freelist; the file only shrinks when an
# explicit maintenance step reclaims them. These tests pin that the prune
# reports the freed space, never vacuums itself, and that the CLI's reclaim
# does truncate (full VACUUM, or incremental_vacuum on an INCREMENTAL DB).

@pytest.fixture
def retention_file_store(tmp_path, monkeypatch):
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    engine = create_engine(f"sqlite:///{tmp_path / 'retention.db'}")
    PatternComputeJob.__table__.create(engine)
    PatternHit.__table__.create(engine)
    factory = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    store.set_session_factory(factory)
    monkeypatch.setattr(store, "_last_retention_monotonic", 0.0)
    monkeypatch.setattr(store, "_monotonic", lambda: 10_000.0)
    try:
        yield engine, factory, tmp_path / "retention.db"
    finally:
        store.reset_session_factory()
        engine.dispose()


def _seed_space_rows(factory, n=300, days_old=60):
    session = factory()
    try:
        session.add(
            PatternComputeJob(
                id="cpj_space",
                universe="nifty500",
                timeframe="1D",
                status="completed",
                total=n,
                done=n,
                failed=0,
                skipped=0,
                created_at=NOW - timedelta(days=days_old),
            )
        )
        for i in range(n):
            row = store._build_hit_row(
                "cpj_space",
                {
                    "symbol": f"SYM{i:03d}",
                    "timeframe": "1D",
                    "pattern_id": f"p{i}",
                    "pattern_name": "P",
                    "family": "trend",
                    "direction": "bullish",
                    "status": "confirmed",
                    "notes": "x" * 2048,
                },
            )
            row.created_at = NOW - timedelta(days=days_old)
            session.add(row)
        session.commit()
    finally:
        session.close()


def test_prune_reports_freelist_and_reclaimable_bytes(retention_file_store, monkeypatch):
    _engine, factory, _path = retention_file_store
    _policy(monkeypatch)
    _seed_space_rows(factory)

    stats = store.prune_results(force=True, now=NOW)

    assert stats["deleted_hits"] == 300
    assert stats["freelist_before"] == 0
    assert stats["freelist_after"] > 0
    assert stats["reclaimable_bytes"] == stats["freelist_after"] * 4096


def test_prune_never_reclaims_on_write_path(retention_store, monkeypatch):
    from sqlalchemy import event

    factory = retention_store
    engine = factory.kw["bind"]
    _policy(monkeypatch)
    _job(factory, "cpj_write")
    _hit(factory, "cpj_write", "OLD", days_old=60)

    seen = []

    def _record(conn, cursor, statement, parameters, context, executemany):
        seen.append(statement)

    event.listen(engine, "before_cursor_execute", _record)
    try:
        store.prune_results(force=True, now=NOW)
    finally:
        event.remove(engine, "before_cursor_execute", _record)

    assert seen  # the prune did run SQL
    assert not [
        s for s in seen if s.upper().startswith("VACUUM") or "INCREMENTAL_VACUUM" in s.upper()
    ]


def test_reclaim_below_threshold_keeps_file(retention_file_store, monkeypatch):
    _engine, factory, path = retention_file_store
    _policy(monkeypatch)
    _seed_space_rows(factory)
    store.prune_results(force=True, now=NOW)
    before = path.stat().st_size

    out = store.reclaim_space(min_bytes=10**12)

    assert out["vacuumed"] is False
    assert out["reason"] == "below-threshold"
    assert path.stat().st_size == before


def test_reclaim_full_vacuum_shrinks_file(retention_file_store, monkeypatch):
    _engine, factory, path = retention_file_store
    _policy(monkeypatch)
    _seed_space_rows(factory)
    store.prune_results(force=True, now=NOW)
    before = path.stat().st_size

    out = store.reclaim_space(min_bytes=0)

    assert out["vacuumed"] is True
    assert out["mode"] == "full"
    assert out["freelist_after"] == 0
    assert out["reclaimable_bytes_after"] == 0
    assert path.stat().st_size < before


def test_reclaim_incremental_when_auto_vacuum_enabled(tmp_path, monkeypatch):
    import sqlite3

    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    path = tmp_path / "incremental.db"
    conn = sqlite3.connect(path)
    conn.execute("PRAGMA auto_vacuum=INCREMENTAL")
    conn.execute("PRAGMA journal_mode=WAL")
    conn.close()
    engine = create_engine(f"sqlite:///{path}")
    PatternComputeJob.__table__.create(engine)
    PatternHit.__table__.create(engine)
    factory = sessionmaker(bind=engine)
    store.set_session_factory(factory)
    monkeypatch.setattr(store, "_last_retention_monotonic", 0.0)
    monkeypatch.setattr(store, "_monotonic", lambda: 10_000.0)
    _policy(monkeypatch)
    try:
        _seed_space_rows(factory)
        stats = store.prune_results(force=True, now=NOW)
        assert stats["reclaimable_bytes"] > 0

        out = store.reclaim_space(min_bytes=0)

        assert out["mode"] == "incremental"
        assert out["vacuumed"] is True
        assert out["freelist_after"] == 0
        assert out["page_count_after"] < out["page_count_before"]
    finally:
        store.reset_session_factory()
        engine.dispose()


def test_cli_reports_reclaimable_and_vacuums_on_flag(retention_file_store, monkeypatch, capsys):
    from chart_patterns import retention

    _engine, factory, path = retention_file_store
    _policy(monkeypatch)
    _seed_space_rows(factory)

    assert retention.main([]) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["reclaimable_bytes"] > 0
    assert "reclaim" not in out
    before = path.stat().st_size

    assert retention.main(["--vacuum", "--min-reclaim-mb", "0"]) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["reclaim"]["vacuumed"] is True
    assert path.stat().st_size < before
