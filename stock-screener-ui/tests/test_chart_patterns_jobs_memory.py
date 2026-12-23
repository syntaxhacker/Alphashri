"""Terminal chart-pattern jobs are pruned from memory; the DB stays authoritative.

The four per-job registries (``_jobs``, ``_io_locks``, ``_job_rev``,
``_published_rev``) used to keep every submitted job for the process lifetime.
A long-running API therefore grew with each scan. A small recent window is
kept for hot polls, and ``get_job`` falls back to the persisted row.
"""
from __future__ import annotations

import time
from datetime import datetime, timezone

import pytest
from sqlalchemy.orm import sessionmaker

from chart_patterns import jobs, store

pytestmark = pytest.mark.unit


@pytest.fixture
def cp_store(test_db_engine):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    store.set_session_factory(factory)
    jobs.reset()
    try:
        yield factory
    finally:
        jobs.reset()
        store.reset_session_factory()


def _wait_completed(job_id: str, timeout: float = 5.0) -> None:
    end = time.time() + timeout
    while time.time() < end:
        if jobs.get_job(job_id)["status"] == "completed":
            return
        time.sleep(0.01)
    raise AssertionError(f"job {job_id} did not complete")


def _wait_pruned(timeout: float = 2.0) -> None:
    """The worker prunes in its ``finally`` just after the status flips."""
    end = time.time() + timeout
    while time.time() < end and len(jobs._jobs) > jobs._TERMINAL_JOBS_MAX:
        time.sleep(0.01)


def test_terminal_jobs_are_pruned_from_memory_but_stay_readable(cp_store):
    def runner(job_id):
        jobs.update_state(
            job_id,
            status="completed",
            finished_at=datetime.now(timezone.utc).isoformat(),
        )

    jobs.configure(max_queue=10_000, max_workers=4, runner=runner)
    total = jobs._TERMINAL_JOBS_MAX + 40
    ids = []
    for i in range(total):
        # Sequential + distinct scope: a still-active same-combo job would be
        # superseded (cancelled) instead of completing.
        job_id = jobs.submit(
            "nifty50", "1D", params={"symbols": [f"SYM{i}"]},
        )["job_id"]
        _wait_completed(job_id)
        ids.append(job_id)

    _wait_pruned()
    assert len(jobs._jobs) <= jobs._TERMINAL_JOBS_MAX
    assert len(jobs._io_locks) <= jobs._TERMINAL_JOBS_MAX
    assert len(jobs._job_rev) <= jobs._TERMINAL_JOBS_MAX
    assert len(jobs._published_rev) <= jobs._TERMINAL_JOBS_MAX

    # The oldest job was evicted from memory and is still served from the DB.
    oldest = ids[0]
    assert oldest not in jobs._jobs
    assert jobs.get_job(oldest)["status"] == "completed"
    # Newest job is still a memory hit.
    assert ids[-1] in jobs._jobs
