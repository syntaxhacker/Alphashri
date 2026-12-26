"""Bounded in-process compute queue for backtest runs.

Mirrors ``chart_patterns/jobs.py``:

- Env: ``BACKTEST_JOB_MAX_QUEUE`` (default 8), ``BACKTEST_JOB_MAX_WORKERS``
  (default 2), ``BACKTEST_JOB_MAX_PER_USER`` (default 3).
- Job id: ``btj_<uuid4hex>``; states: ``queued|running|completed|failed``.
- Every transition is persisted to ``backtest_compute_jobs`` and mirrored to
  Redis ``backtest_job:{id}`` (TTL 24h); the DB is the source of truth.
- Active jobs left by a previous process are rehydrated on first job API use
  (``ensure_rehydrated`` / ``rehydrate``), since the app lifespan lives in a
  different module; calling ``rehydrate()`` from startup is equivalent.
"""
from __future__ import annotations

import json
import logging
import os
import threading
import uuid
from collections import deque
from datetime import datetime, timezone
from typing import Any, Callable, Optional

logger = logging.getLogger(__name__)

BACKTEST_JOB_MAX_QUEUE = int(os.environ.get("BACKTEST_JOB_MAX_QUEUE", "8"))
BACKTEST_JOB_MAX_WORKERS = int(os.environ.get("BACKTEST_JOB_MAX_WORKERS", "2"))
BACKTEST_JOB_MAX_PER_USER = int(os.environ.get("BACKTEST_JOB_MAX_PER_USER", "3"))

REDIS_TTL_SECONDS = 24 * 3600
BACKTEST_FAILED_MESSAGE = (
    "The backtest could not finish. Retry once; if it persists, contact support."
)


def _client_error(exc: Exception) -> str:
    text = str(exc or "").strip()
    if not text or text[0] in "{[" or "Traceback" in text:
        return BACKTEST_FAILED_MESSAGE
    return text[:500]

_UNSET = object()


class QueueFullError(Exception):
    """Raised when the bounded queue has no free slot."""


class UserQueueLimitError(Exception):
    """Raised when one user already holds ``BACKTEST_JOB_MAX_PER_USER`` active jobs."""

    def __init__(self, in_flight: int, limit: int) -> None:
        self.in_flight = int(in_flight)
        self.limit = int(limit)
        super().__init__(f"user backtest job limit reached ({in_flight}/{limit})")


#: Guards in-memory job/queue state only; never held across SQLite or Redis I/O.
_lock = threading.RLock()
_jobs: dict[str, dict] = {}
_pending: deque[str] = deque()
_running: set[str] = set()
_runner: Optional[Callable[[str], None]] = None
_rehydrated = False
_io_locks: dict[str, threading.Lock] = {}
_job_rev: dict[str, int] = {}
_published_rev: dict[str, int] = {}
_TERMINAL_JOBS_MAX = 128
_TERMINAL_STATUSES = ("completed", "failed")
#: SQLite has a single writer; serialize only the store write itself.
_db_lock = threading.Lock()
_rehydrate_lock = threading.Lock()
_session_factory = None


def set_session_factory(factory) -> None:
    global _session_factory
    _session_factory = factory


def reset_session_factory() -> None:
    global _session_factory
    _session_factory = None


def _new_session():
    if _session_factory is not None:
        return _session_factory()
    from db import database as db_database

    return db_database.SessionLocal()


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _dumps(value: Any) -> Optional[str]:
    if value is None:
        return None
    try:
        return json.dumps(value)
    except (TypeError, ValueError):
        return None


def configure(max_queue=None, max_workers=None, max_per_user=None, runner=_UNSET) -> None:
    global BACKTEST_JOB_MAX_QUEUE, BACKTEST_JOB_MAX_WORKERS, BACKTEST_JOB_MAX_PER_USER, _runner
    if max_queue is not None:
        BACKTEST_JOB_MAX_QUEUE = int(max_queue)
    if max_workers is not None:
        BACKTEST_JOB_MAX_WORKERS = int(max_workers)
    if max_per_user is not None:
        BACKTEST_JOB_MAX_PER_USER = int(max_per_user)
    if runner is not _UNSET:
        _runner = runner


def reset() -> None:
    global _runner, _rehydrated
    with _lock:
        io_locks = list(_io_locks.values())
    for io_lock in io_locks:
        io_lock.acquire()
    try:
        with _lock:
            _jobs.clear()
            _pending.clear()
            _running.clear()
            _runner = None
            _rehydrated = False
            _io_locks.clear()
            _job_rev.clear()
            _published_rev.clear()
    finally:
        for io_lock in reversed(io_locks):
            io_lock.release()


def _max_queue() -> int:
    return max(1, int(BACKTEST_JOB_MAX_QUEUE))


def _max_workers() -> int:
    return max(1, int(BACKTEST_JOB_MAX_WORKERS))


def _max_per_user() -> int:
    return max(1, int(BACKTEST_JOB_MAX_PER_USER))


def _occupancy_locked() -> int:
    return sum(
        1 for jid in list(_pending) + list(_running)
        if (job := _jobs.get(jid)) is not None and job.get("status") in ("queued", "running")
    )


def _user_occupancy_locked(requested_by) -> int:
    key = str(requested_by)
    return sum(
        1 for jid in list(_pending) + list(_running)
        if (job := _jobs.get(jid)) is not None
        and job.get("status") in ("queued", "running")
        and str(job.get("requested_by")) == key
    )


def queue_size() -> int:
    with _lock:
        return _occupancy_locked()


def _coerce_datetime(value):
    if value is None or not isinstance(value, str):
        return value
    try:
        return datetime.fromisoformat(value)
    except ValueError:
        return None


def _row_to_dto(row, *, include_result: bool = False) -> dict:
    dto = row.to_dict(include_result=include_result)
    dto.pop("created_at", None)
    return dto


def _persist(job: dict) -> None:
    from db.models.backtest import BacktestComputeJob

    session = _new_session()
    try:
        row = session.query(BacktestComputeJob).filter(
            BacktestComputeJob.id == job["job_id"]
        ).first()
        if row is None:
            row = BacktestComputeJob(id=job["job_id"])
            session.add(row)
        fields = (
            "status", "progress", "stage", "error", "user_id",
            "include_chart_data", "queue_position", "started_at", "finished_at",
        )
        for field in fields:
            if field in job:
                value = job[field]
                if field in ("started_at", "finished_at"):
                    value = _coerce_datetime(value)
                setattr(row, field, value)
        row.progress = int(row.progress or 0)
        row.include_chart_data = int(bool(job.get("include_chart_data", row.include_chart_data)))
        if job.get("request") is not None:
            row.request_json = _dumps(job["request"])
        if job.get("result") is not None:
            row.result_json = _dumps(job["result"])
        if row.status is None:
            row.status = "queued"
        session.commit()
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()


def _load_row(job_id: str, *, include_result: bool = False) -> Optional[dict]:
    from db.models.backtest import BacktestComputeJob

    session = _new_session()
    try:
        row = session.query(BacktestComputeJob).filter(
            BacktestComputeJob.id == job_id
        ).first()
        return _row_to_dto(row, include_result=include_result) if row else None
    except Exception:
        return None
    finally:
        session.close()


def _list_rows(limit: int = 50, active_only: bool = False) -> list[dict]:
    from db.models.backtest import BacktestComputeJob

    session = _new_session()
    try:
        query = session.query(BacktestComputeJob)
        if active_only:
            query = query.filter(BacktestComputeJob.status.in_(("queued", "running")))
        rows = query.order_by(BacktestComputeJob.created_at.desc()).limit(limit).all()
        return [_row_to_dto(row) for row in rows]
    except Exception:
        return []
    finally:
        session.close()


def _mirror(job: dict) -> None:
    try:
        from cache.redis_client import cache_set

        cache_set(f"backtest_job:{job['job_id']}", job, ttl=REDIS_TTL_SECONDS)
    except Exception:
        pass


def _cached(job_id: str) -> Optional[dict]:
    try:
        from cache.redis_client import cache_get

        value = cache_get(f"backtest_job:{job_id}")
        return value if isinstance(value, dict) else None
    except Exception:
        return None


_Publish = tuple[str, dict, int]


def _snapshot_locked(job: dict) -> dict:
    return dict(job)


def _rev_locked(job_id: str) -> int:
    rev = _job_rev.get(job_id, 0) + 1
    _job_rev[job_id] = rev
    return rev


def _queue_publish_locked(pubs: list[_Publish], job: dict) -> None:
    pubs.append((job["job_id"], _snapshot_locked(job), _rev_locked(job["job_id"])))


def _io_lock_for(job_id: str) -> threading.Lock:
    with _lock:
        io_lock = _io_locks.get(job_id)
        if io_lock is None:
            io_lock = _io_locks[job_id] = threading.Lock()
        return io_lock


def _publish(job_id: str, snapshot: dict, rev: int, persist: bool = True) -> None:
    io_lock = _io_lock_for(job_id)
    with io_lock:
        with _lock:
            stale = rev < _published_rev.get(job_id, 0)
            if not stale:
                _published_rev[job_id] = rev
            job = _jobs.get(job_id)
            latest = _snapshot_locked(job) if job is not None else None
        if latest is None:
            return
        if persist:
            with _db_lock:
                _persist(latest)
        _mirror(latest)


def _flush(pubs: list[_Publish]) -> None:
    for job_id, snapshot, rev in pubs:
        _publish(job_id, snapshot, rev)


def _refresh_positions_locked(pubs: list[_Publish]) -> None:
    for idx, jid in enumerate(_pending):
        job = _jobs.get(jid)
        if job is None:
            continue
        job["queue_position"] = idx
        _queue_publish_locked(pubs, job)


def _prune_terminal_locked() -> None:
    excess = len(_jobs) - _TERMINAL_JOBS_MAX
    if excess <= 0:
        return
    for job_id in list(_jobs):
        if excess <= 0:
            break
        job = _jobs.get(job_id)
        if job is None or job_id in _running or job_id in _pending:
            continue
        if job.get("status") not in _TERMINAL_STATUSES:
            continue
        if _job_rev.get(job_id, 0) != _published_rev.get(job_id, 0):
            continue
        io_lock = _io_locks.get(job_id)
        if io_lock is not None and getattr(io_lock, "locked", lambda: True)():
            continue
        _jobs.pop(job_id, None)
        _io_locks.pop(job_id, None)
        _job_rev.pop(job_id, None)
        _published_rev.pop(job_id, None)
        excess -= 1


def _runner_fn() -> Callable[[str], None]:
    if _runner is not None:
        return _runner

    def _default(job_id: str) -> None:
        run_job(job_id)

    return _default


def _scope_signature(request: Optional[dict], include_chart_data: bool, user_id=None) -> tuple:
    req = request if isinstance(request, dict) else {}
    return (
        str(user_id) if user_id is not None else None,
        bool(include_chart_data),
        req.get("strategy"),
        req.get("variation_id"),
        tuple(sorted(req.get("symbols") or [])),
        json.dumps(req.get("params") or {}, sort_keys=True, default=str),
        req.get("days"),
        bool(req.get("include_costs", True)),
    )


def submit(request: dict, requested_by=None, include_chart_data: bool = False) -> dict:
    """Enqueue one backtest job; raises QueueFullError / UserQueueLimitError.

    Identical active requests coalesce when they have no history/journal side
    effects, so two clients asking for the same expensive run share one job.
    """
    ensure_rehydrated()
    pubs: list[_Publish] = []
    admission_error: Optional[Exception] = None
    with _lock:
        req = dict(request or {})
        coalescable = not (req.get("save_to_history") or req.get("log_to_journal"))
        signature = _scope_signature(req, include_chart_data, requested_by)
        matched_id: Optional[str] = None
        if coalescable:
            for job_id, job in list(_jobs.items()):
                if job.get("status") in ("queued", "running") and (
                    _scope_signature(job.get("request"), job.get("include_chart_data"), job.get("requested_by"))
                    == signature
                ):
                    matched_id = job_id
                    break
        if matched_id is not None:
            dto = dict(_jobs[matched_id])
        else:
            occupancy = _occupancy_locked()
            user_occupancy = (
                _user_occupancy_locked(requested_by) if requested_by is not None else 0
            )
            if occupancy >= _max_queue():
                admission_error = QueueFullError(f"queue full ({occupancy}/{_max_queue()})")
                dto = None
            elif requested_by is not None and user_occupancy >= _max_per_user():
                admission_error = UserQueueLimitError(
                    in_flight=user_occupancy, limit=_max_per_user()
                )
                dto = None
            else:
                job_id = f"btj_{uuid.uuid4().hex}"
                job = {
                    "job_id": job_id,
                    "status": "queued",
                    "progress": 0,
                    "stage": "queued",
                    "error": None,
                    "result": None,
                    "requested_by": requested_by,
                    "include_chart_data": bool(include_chart_data),
                    "queue_position": None,
                    "started_at": None,
                    "finished_at": None,
                    "request": req,
                }
                _jobs[job_id] = job
                _pending.append(job_id)
                _refresh_positions_locked(pubs)
                _queue_publish_locked(pubs, job)
                _maybe_start_locked(pubs)
                dto = dict(job)
    _flush(pubs)
    if admission_error is not None:
        raise admission_error
    return dto


def _maybe_start_locked(pubs: list[_Publish]) -> None:
    while _pending and len(_running) < _max_workers():
        job_id = _pending.popleft()
        job = _jobs.get(job_id)
        if job is None or job.get("status") != "queued":
            continue
        job["status"] = "running"
        job["progress"] = max(int(job.get("progress") or 0), 5)
        job["stage"] = "running"
        job["started_at"] = job.get("started_at") or _now_iso()
        job["queue_position"] = None
        _running.add(job_id)
        _refresh_positions_locked(pubs)
        _queue_publish_locked(pubs, job)
        thread = threading.Thread(target=_run_worker, args=(job_id,), daemon=True)
        thread.start()


def _run_worker(job_id: str) -> None:
    try:
        _runner_fn()(job_id)
    except Exception:
        logger.exception("backtest job %s failed", job_id)
        update_state(
            job_id,
            status="failed",
            error=BACKTEST_FAILED_MESSAGE,
            stage="failed",
            finished_at=_now_iso(),
        )
    finally:
        pubs: list[_Publish] = []
        with _lock:
            _running.discard(job_id)
            _maybe_start_locked(pubs)
        _flush(pubs)
        with _lock:
            _prune_terminal_locked()


def _update_locked(job: dict, fields: dict, pubs: list[_Publish]) -> dict:
    if job.get("status") in _TERMINAL_STATUSES and "status" in fields:
        return dict(job)
    job.update(fields)
    _queue_publish_locked(pubs, job)
    return dict(job)


def update_state(job_id: str, **fields: Any) -> Optional[dict]:
    pubs: list[_Publish] = []
    with _lock:
        job = _jobs.get(job_id)
        if job is not None:
            dto = _update_locked(job, fields, pubs)
            _flush(pubs)
            return dto
    with _db_lock:
        row = _load_row(job_id, include_result=True)
    if row is None:
        row = _cached(job_id)
    if row is None:
        return None
    with _lock:
        job = _jobs.get(job_id)
        if job is None:
            job = row
            _jobs[job_id] = job
        dto = _update_locked(job, fields, pubs)
    _flush(pubs)
    return dto


def get_job(job_id: str) -> Optional[dict]:
    ensure_rehydrated()
    with _lock:
        job = _jobs.get(job_id)
        if job is not None:
            return dict(job)
    row = _load_row(job_id, include_result=True)
    if row is not None:
        return row
    return _cached(job_id)


def list_jobs(limit: int = 50, active_only: bool = False) -> list[dict]:
    ensure_rehydrated()
    with _lock:
        memory = [
            dict(job) for job in _jobs.values()
            if not active_only or job.get("status") in ("queued", "running")
        ]
    rows = {row["job_id"]: row for row in _list_rows(limit=max(limit * 2, 100), active_only=active_only)}
    # Strip the heavy result payload from list entries.
    for job in memory:
        job.pop("result", None)
    rows.update({job["job_id"]: job for job in memory})
    ordered = sorted(
        rows.values(),
        key=lambda j: (j.get("created_at") or "", j.get("job_id") or ""),
        reverse=True,
    )
    return ordered[:limit]


def rehydrate(limit: int = 200) -> int:
    """Requeue active jobs left over from a previous process."""
    with _db_lock:
        rows = _list_rows(limit=limit, active_only=True)
    count = 0
    pubs: list[_Publish] = []
    with _lock:
        _rehydrated = True
        for row in rows:
            job_id = row["job_id"]
            if job_id in _jobs and _jobs[job_id].get("status") in ("queued", "running"):
                continue
            job = dict(row)
            job["result"] = None
            job["status"] = "queued"
            job["progress"] = 0
            job["stage"] = "queued"
            job["queue_position"] = None
            job["started_at"] = None
            job["finished_at"] = None
            _jobs[job_id] = job
            if job_id not in _pending:
                _pending.append(job_id)
            count += 1
        _refresh_positions_locked(pubs)
        _maybe_start_locked(pubs)
    _flush(pubs)
    return count


def ensure_rehydrated() -> None:
    global _rehydrated
    with _lock:
        if _rehydrated:
            return
    with _rehydrate_lock:
        with _lock:
            if _rehydrated:
                return
            _rehydrated = True
        try:
            rehydrate()
        except Exception:
            logger.exception("backtest job rehydration failed")
            with _lock:
                _rehydrated = False


def run_job(job_id: str) -> None:
    """Default runner: execute the real backtest and persist its result/error."""
    from api import backtest_routes

    job = get_job(job_id)
    if job is None:
        return
    request = job.get("request") or {}
    include_chart_data = bool(job.get("include_chart_data"))
    last_progress = -1

    def _progress(current, total, message):
        nonlocal last_progress
        try:
            pct = int(5 + 90 * (float(current) / float(total))) if total else 5
            pct = max(5, min(95, pct))
        except (TypeError, ValueError, ZeroDivisionError):
            pct = 5
        if pct == last_progress:
            return
        last_progress = pct
        update_state(job_id, progress=pct, stage=str(message or "running")[:128])

    try:
        result = backtest_routes.execute_queued_run(
            request, include_chart_data=include_chart_data, progress_callback=_progress
        )
    except Exception as exc:
        logger.exception("backtest job %s execution failed", job_id)
        update_state(
            job_id,
            status="failed",
            error=_client_error(exc),
            stage="failed",
            finished_at=_now_iso(),
        )
        return
    update_state(
        job_id,
        status="completed",
        progress=100,
        stage="completed",
        result=result,
        finished_at=_now_iso(),
    )
