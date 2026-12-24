"""Index coverage for the chart-pattern read paths (SQLite query plans).

The confidence-first page sorts per timeframe and the matrix cache key needs the
latest completed scan stamp. Without covering indexes SQLite builds a temp
B-tree for every sorted page and scans the job table for the stamp; the model
indexes (mirrored by alembic) must remove both.
"""
from __future__ import annotations

import pytest
from sqlalchemy import inspect, text
from sqlalchemy.orm import sessionmaker

from chart_patterns import store

pytestmark = pytest.mark.unit

_HIT_QUERIES = (
    # job-scoped page (results with an explicit job id)
    "SELECT id FROM pattern_hits WHERE job_id='j' AND timeframe='1D' "
    "ORDER BY confidence DESC NULLS LAST, id DESC LIMIT 100",
    # timeframe-scoped page (the /matrix per-timeframe read)
    "SELECT id FROM pattern_hits WHERE timeframe='1D' "
    "ORDER BY confidence DESC NULLS LAST, id DESC LIMIT 100",
)

_STAMP_QUERY = (
    "SELECT max(finished_at) FROM pattern_compute_jobs "
    "WHERE status='completed' AND universe='nifty500' AND timeframe='1D'"
)


def test_read_indexes_exist(test_db_engine):
    with test_db_engine.connect() as conn:
        hit_indexes = {idx["name"] for idx in inspect(conn).get_indexes("pattern_hits")}
        job_indexes = {idx["name"] for idx in inspect(conn).get_indexes("pattern_compute_jobs")}
    assert {"ix_ph_job_tf_conf", "ix_ph_tf_conf"} <= hit_indexes
    assert "ix_pj_universe_tf_status_fin" in job_indexes


def test_sorted_pages_have_no_temp_btree(test_db_engine):
    with test_db_engine.connect() as conn:
        for query in _HIT_QUERIES:
            plan = " | ".join(
                str(row[3]) for row in conn.execute(text("EXPLAIN QUERY PLAN " + query))
            )
            assert "TEMP B-TREE" not in plan.upper(), query
            assert "USING COVERING INDEX" in plan.upper(), query


def test_dedupe_covering_index_exists_with_identity_columns(test_db_engine):
    with test_db_engine.connect() as conn:
        indexes = {idx["name"]: idx for idx in inspect(conn).get_indexes("pattern_hits")}
    assert "ix_ph_dedupe_identity" in indexes
    # Identity GROUP BY columns first (in query order), then MAX(id); job_id
    # trails so the job predicate is covered without a table lookup.
    assert indexes["ix_ph_dedupe_identity"]["column_names"] == [
        "symbol",
        "timeframe",
        "pattern_id",
        "start_date",
        "id",
        "job_id",
    ]


def test_dedupe_group_by_uses_covering_index_without_temp_btree(test_db_engine):
    session = sessionmaker(bind=test_db_engine)()
    try:
        for filters in ({}, {"universe": "nifty500"}):
            query = store._deduped_base(session, filters)
            sql = str(
                query.statement.compile(
                    compile_kwargs={"literal_binds": True},
                    dialect=test_db_engine.dialect,
                )
            )
            with test_db_engine.connect() as conn:
                plan = " | ".join(
                    str(row[3])
                    for row in conn.execute(text("EXPLAIN QUERY PLAN " + sql))
                )
            assert "USE TEMP B-TREE FOR GROUP BY" not in plan.upper(), filters
            # Either identity-ordered covering index is correct: the
            # symbol-leading one for symbol-scoped reads, the timeframe-leading
            # one for page/summary reads. Both avoid the temp B-tree.
            assert (
                "ix_ph_dedupe_identity" in plan or "ix_ph_tf_dedupe" in plan
            ), filters
    finally:
        session.close()


def test_scan_stamp_lookup_uses_covering_index(test_db_engine):
    with test_db_engine.connect() as conn:
        plan = " | ".join(
            str(row[3]) for row in conn.execute(text("EXPLAIN QUERY PLAN " + _STAMP_QUERY))
        )
    assert "ix_pj_universe_tf_status_fin" in plan
    assert "TEMP B-TREE" not in plan.upper()


def test_live_day_window_uses_job_created_index(test_db_engine):
    # The live readers bind created_at to one window and walk a job's hits by
    # id; without (job_id, created_at, id) every hit of every live job is read.
    query = (
        "SELECT id FROM pattern_hits WHERE job_id='j' "
        "AND created_at >= '2026-01-01' AND created_at < '2026-01-02' "
        "AND id > 0 ORDER BY id"
    )
    with test_db_engine.connect() as conn:
        plan = " | ".join(
            str(row[3]) for row in conn.execute(text("EXPLAIN QUERY PLAN " + query))
        )
    assert "ix_ph_job_created" in plan, plan
