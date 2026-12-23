"""Tests for the bounded chart-pattern compute queue (chart_patterns/jobs.py)."""
import threading
import time
from datetime import datetime, timezone

import pytest
from sqlalchemy.orm import sessionmaker

from chart_patterns import jobs, store
from db.models.chart_patterns import PatternComputeJob

pytestmark = pytest.mark.unit


def _wait_for(pred, timeout=5.0):
    end = time.time() + timeout
    while time.time() < end:
        if pred():
            return True
        time.sleep(0.02)
    return pred()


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


def _seed_job(factory, job_id, status="queued"):
    session = factory()
    try:
        session.add(PatternComputeJob(
            id=job_id, universe="nifty50", timeframe="1D", status=status,
            total=0, done=0, failed=0, skipped=0,
        ))
        session.commit()
    finally:
        session.close()


def test_submit_transitions_and_persist(cp_store):
    started = threading.Event()
    release = threading.Event()

    def runner(job_id):
        started.set()
        release.wait(5)
        jobs.update_state(
            job_id, status="completed",
            finished_at=datetime.now(timezone.utc).isoformat(),
        )

    jobs.configure(max_workers=1, runner=runner)

    dto = jobs.submit("nifty50", "1D", requested_by=7, params={"force": False})
    assert dto["job_id"].startswith("cpj_")
    assert dto["status"] in ("queued", "running")

    assert started.wait(5)
    live = jobs.get_job(dto["job_id"])
    assert live["status"] == "running"
    assert live["requested_by"] == 7

    # persisted as running while in flight
    row = store.get_job(dto["job_id"])
    assert row is not None and row["status"] == "running"

    release.set()
    assert _wait_for(lambda: jobs.get_job(dto["job_id"])["status"] == "completed")
    assert store.get_job(dto["job_id"])["status"] == "completed"


def test_queue_full_raises(cp_store):
    release = threading.Event()

    def runner(job_id):
        release.wait(5)

    jobs.configure(max_queue=1, max_workers=1, runner=runner)
    jobs.submit("nifty50", "1D")

    # A *different* combo isn't coalesced, so it must hit the queue cap.
    with pytest.raises(jobs.QueueFullError):
        jobs.submit("nifty500", "1D")

    assert jobs.queue_size() == 1
    release.set()


def test_submit_coalesces_same_combo(cp_store):
    release = threading.Event()

    def runner(job_id):
        release.wait(5)
        jobs.update_state(job_id, status="completed")

    jobs.configure(max_queue=4, max_workers=1, runner=runner)
    first = jobs.submit("nifty50", "1D")
    again = jobs.submit("nifty50", "1D")

    assert again["job_id"] == first["job_id"], "same combo must coalesce"
    assert jobs.queue_size() == 1
    release.set()


def test_cancel_queued_job(cp_store):
    release = threading.Event()

    def runner(job_id):
        release.wait(5)
        jobs.update_state(job_id, status="completed")

    jobs.configure(max_queue=4, max_workers=1, runner=runner)
    jobs.submit("nifty50", "1D")  # occupies the single worker
    second = jobs.submit("nifty500", "1D")  # distinct combo stays queued

    assert jobs.get_job(second["job_id"])["status"] == "queued"
    cancelled = jobs.cancel(second["job_id"])
    assert cancelled["status"] == "cancelled"
    assert store.get_job(second["job_id"])["status"] == "cancelled"
    release.set()


def test_rehydrate_active_jobs(cp_store):
    _seed_job(cp_store, "cpj_rehydrate1", "queued")
    _seed_job(cp_store, "cpj_rehydrate2", "running")

    release = threading.Event()

    def runner(job_id):
        release.wait(5)

    jobs.configure(max_queue=8, max_workers=1, runner=runner)
    count = jobs.rehydrate()

    assert count == 2
    assert _wait_for(lambda: jobs.get_job("cpj_rehydrate1")["status"] == "running")
    assert jobs.get_job("cpj_rehydrate2")["status"] in ("queued", "running")

    active_ids = {j["job_id"] for j in jobs.list_active()}
    assert {"cpj_rehydrate1", "cpj_rehydrate2"}.issubset(active_ids)
    release.set()


def test_get_job_falls_back_to_db(cp_store):
    _seed_job(cp_store, "cpj_dbonly", "completed")
    dto = jobs.get_job("cpj_dbonly")
    assert dto is not None
    assert dto["status"] == "completed"
    assert dto["universe"] == "nifty50"


def test_error_code_and_retryable_survive_db_reload(cp_store):
    """The params mirror keeps the stable code across a process restart."""
    _seed_job(cp_store, "cpj_errcode", "running")
    jobs.update_state(
        "cpj_errcode",
        status="failed",
        error=jobs.MARKET_DATA_UNAVAILABLE_MESSAGE,
        error_code=jobs.ERROR_MARKET_DATA_UNAVAILABLE,
        retryable=True,
    )

    # Drop the in-memory DTO: the read must rebuild from the DB row only.
    jobs.reset()
    dto = jobs.get_job("cpj_errcode")

    assert dto["status"] == "failed"
    assert dto["error"] == jobs.MARKET_DATA_UNAVAILABLE_MESSAGE
    assert dto["error_code"] == jobs.ERROR_MARKET_DATA_UNAVAILABLE
    assert dto["retryable"] is True


# ---------------------------------------------------------------------------
# Missing coverage: scope-aware coalescing/supersede, running-cancel,
# queue-full accounting.
# ---------------------------------------------------------------------------


def test_scope_signature_defaults():
    default = ((), None, None, None, None, None, None, False, False, None, "india")
    assert jobs._scope_signature(None) == default
    assert jobs._scope_signature("not-a-dict") == default
    assert jobs._scope_signature({}) == default
    assert jobs._scope_signature({"symbols": ["B", "A"]}) == (("A", "B"), None, None, None, None, None, None, False, False, None, "india")
    # No dedupe at this layer (the API normalizes before submit); sorting only.
    assert jobs._scope_signature({"symbols": ["B", "A", "B"]}) == (("A", "B", "B"), None, None, None, None, None, None, False, False, None, "india")
    assert jobs._scope_signature({"lookback_bars": 250}) == ((), 250, None, None, None, None, None, False, False, None, "india")
    # The TV 10d-avg-volume floor is part of the scope (index 4).
    assert jobs._scope_signature({"min_avg_volume_10d": 150})[4] == 150
    # Market is part of the scope: a US and an India job sharing ``custom``
    # must never coalesce into one another.
    assert jobs._scope_signature({"market": "usa"})[-1] == "usa"
    assert jobs._scope_signature({"market": "usa"}) != jobs._scope_signature({})


def test_same_scope_coalesces_no_new_slot(cp_store):
    release = threading.Event()

    def runner(job_id):
        release.wait(5)

    jobs.configure(max_queue=4, max_workers=1, runner=runner)
    try:
        first = jobs.submit("nifty50", "1D", params={"lookback_bars": 250})
        same = jobs.submit("nifty50", "1D", params={"lookback_bars": 250})
        assert same["job_id"] == first["job_id"]
        assert jobs.queue_size() == 1
    finally:
        release.set()


def test_scope_change_supersedes_and_cancels(cp_store):
    release = threading.Event()

    def runner(job_id):
        release.wait(5)

    jobs.configure(max_queue=4, max_workers=1, runner=runner)
    try:
        first = jobs.submit("nifty50", "1D", params={"lookback_bars": 250})
        changed = jobs.submit("nifty50", "1D", params={"lookback_bars": 500})
        assert changed["job_id"] != first["job_id"]
        assert jobs.get_job(first["job_id"])["status"] == "cancelled"
    finally:
        jobs.configure(max_queue=8, max_workers=3)
        release.set()


def test_symbol_scope_change_supersedes(cp_store):
    release = threading.Event()

    def runner(job_id):
        release.wait(5)

    jobs.configure(max_queue=4, max_workers=1, runner=runner)
    try:
        scoped = jobs.submit("custom", "1D", params={"symbols": ["AAA"]})
        same = jobs.submit("custom", "1D", params={"symbols": ["AAA"]})
        assert same["job_id"] == scoped["job_id"]
        other = jobs.submit("custom", "1D", params={"symbols": ["BBB"]})
        assert other["job_id"] != scoped["job_id"]
        assert jobs.get_job(scoped["job_id"])["status"] == "cancelled"
    finally:
        jobs.configure(max_queue=8, max_workers=3)
        release.set()


def test_cancel_running_job_marks_cancelled(cp_store):
    started = threading.Event()
    release = threading.Event()

    def runner(job_id):
        started.set()
        release.wait(5)

    jobs.configure(max_queue=4, max_workers=1, runner=runner)
    try:
        dto = jobs.submit("nifty50", "1D")
        assert started.wait(5)
        assert jobs.get_job(dto["job_id"])["status"] == "running"
        cancelled = jobs.cancel(dto["job_id"])
        assert cancelled["status"] == "cancelled"
        assert jobs.is_cancelled(dto["job_id"]) is True
    finally:
        release.set()


def test_cancel_unknown_returns_none(cp_store):
    jobs.configure(max_queue=4, max_workers=1, runner=lambda job_id: None)
    assert jobs.cancel("cpj_nope_missing") is None


def test_queue_full_counts_running_and_coalesced_bypasses(cp_store):
    release = threading.Event()

    def runner(job_id):
        release.wait(5)

    jobs.configure(max_queue=1, max_workers=1, runner=runner)
    try:
        first = jobs.submit("nifty50", "1D")
        # Same combo coalesces: no new slot, no QueueFullError.
        assert jobs.submit("nifty50", "1D")["job_id"] == first["job_id"]
        # A different combo needs a new slot: queue is full.
        with pytest.raises(jobs.QueueFullError):
            jobs.submit("nifty500", "1D")
        assert jobs.queue_size() == 1
    finally:
        jobs.configure(max_queue=8, max_workers=3)
        release.set()


def test_update_state_refuses_any_transition_out_of_cancelled(cp_store):
    release = threading.Event()
    started = threading.Event()

    def runner(job_id):
        started.set()
        release.wait(5)

    jobs.configure(max_queue=4, max_workers=1, runner=runner)
    try:
        dto = jobs.submit("nifty50", "1D")
        assert started.wait(5)
        jobs.cancel(dto["job_id"])
        assert jobs.get_job(dto["job_id"])["status"] == "cancelled"

        # A late worker writing "running" after a slow prefilter must not
        # resurrect the job (the previous guard only refused completed/failed).
        out = jobs.update_state(dto["job_id"], status="running", total=3)
        assert out["status"] == "cancelled"
        assert jobs.get_job(dto["job_id"])["status"] == "cancelled"
        assert store.get_job(dto["job_id"])["status"] == "cancelled"
        out = jobs.update_state(dto["job_id"], status="completed")
        assert out["status"] == "cancelled"
        out = jobs.update_state(dto["job_id"], status="failed", error="late failure")
        assert out["status"] == "cancelled"
        # cancelled->cancelled stays allowed (counters / finish time).
        out = jobs.update_state(dto["job_id"], status="cancelled", done=2)
        assert out["status"] == "cancelled"
        assert out["done"] == 2
        assert store.get_job(dto["job_id"])["status"] == "cancelled"
    finally:
        release.set()


def test_update_state_running_to_completed_still_works(cp_store):
    release = threading.Event()
    started = threading.Event()

    def runner(job_id):
        started.set()
        release.wait(5)

    jobs.configure(max_queue=4, max_workers=1, runner=runner)
    try:
        dto = jobs.submit("nifty50", "1D")
        assert started.wait(5)
        # No cancel: the job's own completion still lands.
        out = jobs.update_state(dto["job_id"], status="completed", done=1)
        assert out["status"] == "completed"
        assert out["done"] == 1
        assert store.get_job(dto["job_id"])["status"] == "completed"
    finally:
        release.set()


def test_submit_supersedes_all_same_combo_actives(cp_store):
    jobs.configure(max_queue=8, max_workers=1, runner=lambda job_id: None)
    # Two actives for the same combo can exist (e.g. rehydrated / inserted
    # out-of-band); a scope change must supersede every one of them.
    for jid, status, lookback in (
        ("cpj_multi_a", "queued", 250),
        ("cpj_multi_b", "running", 300),
    ):
        with jobs._lock:
            jobs._jobs[jid] = {
                "job_id": jid, "universe": "nifty50", "timeframe": "1D",
                "status": status, "params": {"lookback_bars": lookback},
            }

    dto = jobs.submit("nifty50", "1D", params={"lookback_bars": 500})

    assert dto["job_id"] not in ("cpj_multi_a", "cpj_multi_b")
    assert jobs.get_job("cpj_multi_a")["status"] == "cancelled"
    assert jobs.get_job("cpj_multi_b")["status"] == "cancelled"


def _assert_probe_free(label, probe):
    probe.start()
    probe.join(1.0)
    assert not probe.is_alive(), f"{label} blocked while job I/O was in progress"


def test_global_lock_is_not_held_across_persist(cp_store, monkeypatch):
    """A slow SQLite/Redis write must not freeze every other job operation."""
    entered = threading.Event()
    release = threading.Event()

    def blocking_persist(job):
        entered.set()
        release.wait(5)

    monkeypatch.setattr(jobs, "_persist", blocking_persist)
    jobs.configure(max_queue=4, max_workers=1, runner=lambda job_id: None)

    worker = threading.Thread(target=jobs.submit, args=("nifty50", "1D"))
    worker.start()
    try:
        assert entered.wait(5)
        _assert_probe_free("queue_size", threading.Thread(target=jobs.queue_size))
        _assert_probe_free("get_job", threading.Thread(target=jobs.get_job, args=("cpj_any",)))
    finally:
        release.set()
        worker.join(5)
    assert not worker.is_alive()


def test_global_lock_is_not_held_across_db_reload(cp_store, monkeypatch):
    """The DB read on a cache miss happens outside the jobs lock."""
    entered = threading.Event()
    release = threading.Event()
    real_get = store.get_job

    def blocking_get(job_id):
        entered.set()
        release.wait(5)
        return real_get(job_id)

    monkeypatch.setattr(store, "get_job", blocking_get)
    jobs.configure(max_queue=4, max_workers=1, runner=lambda job_id: None)

    worker = threading.Thread(target=jobs.update_state, args=("cpj_dbmiss",), kwargs={"done": 1})
    worker.start()
    try:
        assert entered.wait(5)
        _assert_probe_free("queue_size", threading.Thread(target=jobs.queue_size))
    finally:
        release.set()
        worker.join(5)
    assert not worker.is_alive()


def test_queue_size_excludes_cancelled_running(cp_store):
    release = threading.Event()
    started = threading.Event()

    def runner(job_id):
        started.set()
        release.wait(5)

    jobs.configure(max_queue=4, max_workers=1, runner=runner)
    try:
        dto = jobs.submit("nifty50", "1D")
        assert started.wait(5)
        assert jobs.queue_size() == 1
        jobs.cancel(dto["job_id"])
        # The worker thread is still unwinding, but a cancelled job no
        # longer occupies a queue slot.
        assert jobs.queue_size() == 0
    finally:
        release.set()


# ---------------------------------------------------------------------------
# Per-user admission: one account cannot monopolize the global queue.
# ---------------------------------------------------------------------------


def test_per_user_cap_bounds_one_user_while_another_gets_slots(cp_store):
    release = threading.Event()

    def runner(job_id):
        release.wait(5)

    jobs.configure(max_queue=8, max_workers=1, max_per_user=2, runner=runner)
    try:
        first = jobs.submit("nifty50", "1D", requested_by=1)
        second = jobs.submit("nifty500", "1D", requested_by=1)
        with pytest.raises(jobs.UserQueueLimitError) as excinfo:
            jobs.submit("nifty100", "1D", requested_by=1)
        assert excinfo.value.in_flight == 2
        assert excinfo.value.limit == 2

        # User 1 is at its cap but the global queue is not: user 2 is admitted.
        other = jobs.submit("nifty200", "1D", requested_by=2)
        assert other["job_id"] not in (first["job_id"], second["job_id"])
        assert jobs.queue_size() == 3
    finally:
        jobs.configure(max_queue=8, max_workers=3, max_per_user=3)
        release.set()


def test_per_user_slot_frees_when_scan_finishes_and_queue_drains(cp_store):
    release = threading.Event()

    def runner(job_id):
        release.wait(5)
        jobs.update_state(job_id, status="completed")

    jobs.configure(max_queue=4, max_workers=2, max_per_user=1, runner=runner)
    try:
        first = jobs.submit("nifty50", "1D", requested_by=1)
        with pytest.raises(jobs.UserQueueLimitError):
            jobs.submit("nifty500", "1D", requested_by=1)

        release.set()
        assert _wait_for(lambda: jobs.queue_size() == 0)
        assert jobs.get_job(first["job_id"])["status"] == "completed"

        again = jobs.submit("nifty500", "1D", requested_by=1)
        assert again["status"] in ("queued", "running")
    finally:
        jobs.configure(max_queue=8, max_workers=3, max_per_user=3)


def test_single_scan_with_requested_by_is_unchanged(cp_store):
    release = threading.Event()

    def runner(job_id):
        release.wait(5)

    jobs.configure(max_queue=8, max_workers=1, max_per_user=3, runner=runner)
    try:
        dto = jobs.submit("nifty50", "1D", requested_by=1)
        assert dto["status"] in ("queued", "running")
        assert jobs.queue_size() == 1
    finally:
        jobs.configure(max_queue=8, max_workers=3, max_per_user=3)
        release.set()
