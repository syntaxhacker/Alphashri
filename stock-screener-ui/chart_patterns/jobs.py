"""Bounded in-process compute queue for chart-pattern scans (CONTRACT.md §3).

- Env: ``PATTERN_SCAN_MAX_QUEUE`` (default 8), ``PATTERN_SCAN_MAX_WORKERS`` (default 3),
  ``PATTERN_SCAN_MAX_PER_USER`` (default 3).
- Job id: ``cpj_<uuid4hex>``.
- States: queued | running | completed | failed | cancelled.
- Every transition is persisted to ``pattern_compute_jobs`` and mirrored to
  Redis ``pattern_job:{id}`` (TTL 24h); DB is the source of truth.
- Active jobs are rehydrated from the DB on startup.
"""
from __future__ import annotations

import logging
import os
import threading
import uuid
from collections import deque
from datetime import datetime, timezone
from typing import Any, Callable, Optional

from chart_patterns import store

logger = logging.getLogger(__name__)

PATTERN_SCAN_MAX_QUEUE = int(os.environ.get("PATTERN_SCAN_MAX_QUEUE", "8"))
PATTERN_SCAN_MAX_WORKERS = int(os.environ.get("PATTERN_SCAN_MAX_WORKERS", "3"))
#: One account may hold at most this many active (queued + running, not
#: cancelled) scans. Kept below the global queue size (8) so a single user can
#: never occupy every slot and lock other users out of the queue.
PATTERN_SCAN_MAX_PER_USER = int(os.environ.get("PATTERN_SCAN_MAX_PER_USER", "3"))

REDIS_TTL_SECONDS = 24 * 3600

_UNSET = object()

# Stable client-facing failure codes. The raw exception belongs in the log:
# job DTOs, SSE frames and API responses carry a code plus short human prose so
# a client never renders a provider/SDK traceback or a JSON-ish payload.
ERROR_MARKET_DATA_UNAVAILABLE = "market_data_unavailable"
ERROR_UNIVERSE_UNAVAILABLE = "universe_unavailable"
ERROR_HIT_PERSIST_FAILED = "hit_persist_failed"
ERROR_HIT_CLEANUP_FAILED = "hit_cleanup_failed"
ERROR_SUPERSEDE_FAILED = "supersede_failed"
ERROR_SCAN_FAILED = "scan_failed"

MARKET_DATA_UNAVAILABLE_MESSAGE = (
    "The scan could not finish because market data was unavailable. "
    "Retry in a few minutes; if it keeps failing, contact support."
)
UNIVERSE_UNAVAILABLE_MESSAGE = (
    "The scan could not start because its symbol list was unavailable. "
    "Retry in a few minutes; if it keeps failing, contact support."
)
HIT_PERSIST_FAILED_MESSAGE = (
    "The scan finished but its results could not be saved. "
    "Retry in a few minutes; if it keeps failing, contact support."
)
HIT_CLEANUP_FAILED_MESSAGE = (
    "The scan was cancelled but its partial results could not be cleaned up. "
    "They are ignored; contact support if this keeps happening."
)
SUPERSEDE_FAILED_MESSAGE = (
    "The scan finished but older results could not be replaced. "
    "Retry in a few minutes; if it keeps failing, contact support."
)
SCAN_FAILED_MESSAGE = (
    "The scan could not finish. Retry in a few minutes; "
    "if it keeps failing, contact support."
)


def client_message(
    value: Any = None,
    *,
    fallback: str = SCAN_FAILED_MESSAGE,
    limit: int = 500,
) -> str:
    """Short human prose safe to return to a client.

    Raw exception text and payload-looking strings (starting with ``{`` or
    ``[``) are replaced with ``fallback``. Callers keep the raw value in the
    log instead.
    """
    text = str(value or "").strip()
    if not text or text[0] in "{[":
        text = fallback
    return text[:limit]


class QueueFullError(Exception):
    """Raised when the bounded queue has no free slot."""


class UserQueueLimitError(Exception):
    """Raised when one user already holds the per-user maximum of active scans.

    Distinct from :class:`QueueFullError`: the global queue may still have free
    slots for other users, this caller just may not take them.
    """

    def __init__(self, in_flight: int, limit: int) -> None:
        self.in_flight = int(in_flight)
        self.limit = int(limit)
        super().__init__(f"user scan limit reached ({in_flight}/{limit})")


#: Guards the in-memory job/queue state ONLY. Never hold it across SQLite,
#: Redis or SSE work: every transition mutates here, snapshots, releases, and
#: only then publishes (see :func:`_publish`).
_lock = threading.RLock()
_jobs: dict[str, dict] = {}
_pending: deque[str] = deque()
_running: set[str] = set()
_runner: Optional[Callable[[str], None]] = None
#: Per-job I/O serialisation and revision bookkeeping for :func:`_publish`.
#: A job's DB/mirror/SSE writes stay in transition order (so the persisted row
#: never regresses), while different jobs write concurrently.
_io_locks: dict[str, threading.Lock] = {}
_job_rev: dict[str, int] = {}
_published_rev: dict[str, int] = {}
#: Terminal jobs kept in memory after their last publish. Every submitted job
#: used to stay in the four registries above for the process lifetime; the DB
#: row (and Redis mirror) is the source of truth, so retaining a small recent
#: window is enough for hot polls and bounds a long-running process.
_TERMINAL_JOBS_MAX = 128
_TERMINAL_STATUSES = ("completed", "failed", "cancelled")
#: SQLite has a single writer (one shared connection per engine in tests), so
#: only the store write itself is serialised here. It is a leaf lock: nothing
#: else is acquired while holding it, and the event loop never takes it.
_db_lock = threading.Lock()


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def configure(max_queue=None, max_workers=None, max_per_user=None, runner=_UNSET) -> None:
    global PATTERN_SCAN_MAX_QUEUE, PATTERN_SCAN_MAX_WORKERS, PATTERN_SCAN_MAX_PER_USER, _runner
    if max_queue is not None:
        PATTERN_SCAN_MAX_QUEUE = int(max_queue)
    if max_workers is not None:
        PATTERN_SCAN_MAX_WORKERS = int(max_workers)
    if max_per_user is not None:
        PATTERN_SCAN_MAX_PER_USER = int(max_per_user)
    if runner is not _UNSET:
        _runner = runner


def reset() -> None:
    global _runner
    with _lock:
        io_locks = list(_io_locks.values())
    # Wait out in-flight publishes: callers (tests) tear the store down right
    # after reset, and a worker still writing would race the teardown.
    for io_lock in io_locks:
        io_lock.acquire()
    try:
        with _lock:
            _jobs.clear()
            _pending.clear()
            _running.clear()
            _runner = None
            _io_locks.clear()
            _job_rev.clear()
            _published_rev.clear()
    finally:
        for io_lock in reversed(io_locks):
            io_lock.release()


def _max_queue() -> int:
    return max(1, int(PATTERN_SCAN_MAX_QUEUE))


def _max_workers() -> int:
    return max(1, int(PATTERN_SCAN_MAX_WORKERS))


def _max_per_user() -> int:
    return max(1, int(PATTERN_SCAN_MAX_PER_USER))


def _occupancy_locked() -> int:
    """Queue slots in use: pending + running ids that are not cancelled.

    A cancelled running job's worker thread may still be unwinding (it
    stays in ``_running`` until the thread exits), but it no longer
    occupies a queue slot for admission purposes.
    """
    count = 0
    for jid in list(_pending) + list(_running):
        job = _jobs.get(jid)
        if job is None or job.get("status") != "cancelled":
            count += 1
    return count


def _user_occupancy_locked(requested_by) -> int:
    """Active queue slots held by one user (same accounting as occupancy).

    Counts from the authoritative pending/running sets instead of a parallel
    counter, so a cancelled, completed or failed job frees its slot with no
    separate release path that could leak or double-release.
    """
    key = str(requested_by)
    count = 0
    for jid in list(_pending) + list(_running):
        job = _jobs.get(jid)
        if job is None or job.get("status") == "cancelled":
            continue
        if str(job.get("requested_by")) == key:
            count += 1
    return count


def queue_size() -> int:
    with _lock:
        return _occupancy_locked()


def _mirror(job: dict) -> None:
    try:
        from cache.redis_client import cache_set

        cache_set(f"pattern_job:{job['job_id']}", job, ttl=REDIS_TTL_SECONDS)
    except Exception:
        pass


def _notify(job: dict) -> None:
    try:
        from api.chart_patterns_job_stream import publish_status

        publish_status(job)
    except Exception:
        pass


def _persist(job: dict) -> None:
    try:
        with _db_lock:
            store.save_job(job)
    except Exception:
        pass


#: One queued publish: (job id, snapshot taken under the lock, revision).
_Publish = tuple[str, dict, int]


def _snapshot_locked(job: dict) -> dict:
    """Copy a job DTO so I/O never reads a dict another thread is mutating."""
    snap = dict(job)
    if isinstance(snap.get("params"), dict):
        snap["params"] = dict(snap["params"])
    return snap


def _rev_locked(job_id: str) -> int:
    rev = _job_rev.get(job_id, 0) + 1
    _job_rev[job_id] = rev
    return rev


def _queue_publish_locked(pubs: list[_Publish], job: dict) -> None:
    job_id = job["job_id"]
    pubs.append((job_id, _snapshot_locked(job), _rev_locked(job_id)))


def _io_lock_for(job_id: str) -> threading.Lock:
    with _lock:
        io_lock = _io_locks.get(job_id)
        if io_lock is None:
            io_lock = _io_locks[job_id] = threading.Lock()
        return io_lock


def _publish(job_id: str, snapshot: dict, rev: int, persist: bool = True) -> None:
    """Persist/mirror/notify one job transition outside the global lock.

    Per job, snapshots are applied in revision order: a late older snapshot is
    never allowed to regress the DB row, the Redis mirror or the SSE frame.
    The DB/mirror write uses the latest in-memory state (so a skipped older
    persist can never lose a terminal status), while the SSE frame keeps the
    transition's own snapshot exactly once.
    """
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
            _persist(latest)
        _mirror(latest)
        if not stale:
            _notify(snapshot)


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
    """Drop the oldest fully-published terminal jobs past ``_TERMINAL_JOBS_MAX``.

    Only in-memory state is released; the persisted row and the Redis mirror
    stay, and :func:`get_job` falls back to them, so a pruned job is still
    readable. A job stays while it is active, while any of its publishes is
    still queued (revision not yet published), or while its I/O lock is held --
    removing the lock under its holder would let a later publish run out of
    order.
    """
    excess = len(_jobs) - _TERMINAL_JOBS_MAX
    if excess <= 0:
        return
    for job_id in list(_jobs):
        if excess <= 0:
            break
        job = _jobs.get(job_id)
        if job is None:
            continue
        if job_id in _running or job_id in _pending:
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


# Extra job-state fields mirrored into ``params`` so they survive a restart.
# ``store.save_job`` only persists ``_JOB_FIELDS`` + ``params_json`` for
# extras, so ``scan.py`` records reuse/signature/provenance state in both
# places and this module overlays the params mirror back onto the top-level
# DTO on read (which is what ``GET /jobs/{id}`` returns).
_PERSISTED_EXTRA_FIELDS = (
    "reused", "reused_hits", "reused_from", "reused_age_sec", "reused_finished_at",
    "reused_signature", "scan_signature", "provenance", "error_code", "retryable",
)


def _mirror_error_extras(job: dict) -> None:
    """Keep ``error_code``/``retryable`` in the params mirror for DB reloads.

    ``store.save_job`` persists only the fixed job columns plus ``params_json``;
    without this mirror the code would be lost after a process restart even
    though the human ``error`` survives in its own column.
    """
    params = job.get("params")
    if not isinstance(params, dict):
        params = {}
        job["params"] = params
    for key in ("error_code", "retryable"):
        if job.get(key) is not None:
            params[key] = job[key]


def _overlay_persisted_extras(job: Optional[dict]) -> Optional[dict]:
    """Copy reuse/signature/provenance fields from the ``params`` mirror to top level.

    After a process restart the in-memory DTO (and Redis mirror) are gone and
    the DB row carries these fields only inside ``params_json``; without this
    overlay ``GET /jobs/{id}`` would drop them. Never overwrites a top-level
    value that is already set. Mutates and returns ``job``.
    """
    if not isinstance(job, dict):
        return job
    params = job.get("params")
    if not isinstance(params, dict):
        return job
    for key in _PERSISTED_EXTRA_FIELDS:
        if job.get(key) is None and params.get(key) is not None:
            # Top-level ``reused`` is a strict bool (whole-scan short-circuit
            # only). Legacy persisted params carried the per-symbol count as
            # an int under the same key; overlaying it would make a normal
            # completion read as reused to truthiness-checking clients.
            if key == "reused":
                if params.get(key) is True or params.get("reused_from"):
                    job[key] = True
                continue
            job[key] = params[key]
    return job


def _runner_fn() -> Callable[[str], None]:
    if _runner is not None:
        return _runner

    def _default(job_id: str) -> None:
        from chart_patterns import scan

        scan.run_job(job_id)

    return _default


def _scope_signature(params: Optional[dict] = None) -> tuple:
    """Coalescing scope: every scan param that changes the result.

    Two jobs for the same ``(universe, timeframe)`` coalesce only when their
    scopes match; a scope change supersedes the in-flight job instead of
    being silently dropped. ``universe``/``timeframe`` are matched separately
    in :func:`submit` (they are top-level job fields, not params).
    """
    p = params if isinstance(params, dict) else {}
    symbols = p.get("symbols") or []
    return (
        tuple(sorted(symbols)),
        p.get("lookback_bars"),
        p.get("min_rel_volume"),
        p.get("min_volume_m"),
        p.get("min_avg_volume_10d"),
        p.get("as_of_date"),
        p.get("from_date"),
        bool(p.get("force", False)),
        bool(p.get("refresh", False)),
        p.get("include_partial_today"),
        # Market is derived from the universe by /scan and stored for
        # provenance; including it keeps a US and an India job that share the
        # ``custom`` universe from coalescing into one another.
        str(p.get("market") or "india").strip().lower(),
    )


def submit(universe: str, timeframe: str, requested_by=None, params: Optional[dict] = None) -> dict:
    """Enqueue a job. Raises :class:`QueueFullError` when the queue is full.

    Also raises :class:`UserQueueLimitError` when ``requested_by`` already holds
    ``PATTERN_SCAN_MAX_PER_USER`` active scans; the global queue may still have
    room for other users. A job cancelled, completed or failed frees its slot.

    A ``queued``/``running`` job for the same ``(universe, timeframe)`` combo
    with the same scope signature (symbols, lookback, volume filters, replay
    window, force/refresh, partial-today flag) is coalesced:
    the existing job is returned instead of enqueuing a second scan
    (concurrent same-combo scans race in scan.py's delete/save_hits). A
    same-combo job with a *different* scope is cancelled and superseded by
    the new job, so a param change is never silently dropped (the
    cancelled job stops at its next per-symbol check).
    """
    pubs: list[_Publish] = []
    admission_error: Optional[Exception] = None
    with _lock:
        new_scope = _scope_signature(params)
        matched_id: Optional[str] = None
        supersede_ids: list[str] = []
        for job_id, job in list(_jobs.items()):
            if (
                job.get("status") in ("queued", "running")
                and job.get("universe") == universe
                and job.get("timeframe") == timeframe
            ):
                if _scope_signature(job.get("params")) == new_scope and matched_id is None:
                    matched_id = job_id
                else:
                    supersede_ids.append(job_id)
        # Every same-combo active with a different scope is superseded:
        # leaving one running would race this job's hit writes.
        for supersede_id in supersede_ids:
            _cancel_locked(supersede_id, pubs)
        if matched_id is not None:
            dto = dict(_jobs[matched_id])
        else:
            occupancy = _occupancy_locked()
            user_occupancy = (
                _user_occupancy_locked(requested_by)
                if requested_by is not None
                else 0
            )
            if occupancy >= _max_queue():
                admission_error = QueueFullError(
                    f"queue full ({occupancy}/{_max_queue()})"
                )
                dto = None
            elif requested_by is not None and user_occupancy >= _max_per_user():
                admission_error = UserQueueLimitError(
                    in_flight=user_occupancy, limit=_max_per_user()
                )
                dto = None
            else:
                job_id = f"cpj_{uuid.uuid4().hex}"
                job = {
                    "job_id": job_id,
                    "universe": universe,
                    "timeframe": timeframe,
                    "status": "queued",
                    "total": 0,
                    "done": 0,
                    "failed": 0,
                    "skipped": 0,
                    "queue_position": None,
                    "started_at": None,
                    "finished_at": None,
                    "data_through": None,
                    "error": None,
                    "requested_by": requested_by,
                    "params": params or {},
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
    except Exception:  # pragma: no cover - defensive
        # Raw exception (with traceback) stays in the log; the job DTO gets a
        # stable code plus short human prose.
        logger.exception("pattern job %s failed", job_id)
        pubs: list[_Publish] = []
        with _lock:
            job = _jobs.get(job_id)
            if job is not None and job.get("status") not in ("cancelled", "completed"):
                job["status"] = "failed"
                job["error"] = SCAN_FAILED_MESSAGE
                job["error_code"] = ERROR_SCAN_FAILED
                job["retryable"] = True
                _mirror_error_extras(job)
                job["finished_at"] = _now_iso()
                _queue_publish_locked(pubs, job)
        _flush(pubs)
    finally:
        pubs = []
        with _lock:
            _running.discard(job_id)
            _maybe_start_locked(pubs)
        _flush(pubs)
        with _lock:
            _prune_terminal_locked()


def _update_locked(job: dict, persist: bool, fields: dict, pubs: list[_Publish]) -> dict:
    # A cancelled job is terminal: no later write may move it out of
    # cancelled. A late worker's "running" (written after a slow prefilter)
    # would resurrect the job, let it complete and supersede the previous
    # job's hits — so every status except "cancelled" is refused, not just
    # completed/failed. A cancelled→cancelled touch (counters, finish time)
    # stays allowed. The check runs under the same lock as cancel(), so the
    # refusal is atomic against a racing cancel — either cancel landed first
    # (refused here) or this update landed first (cancel() then sees a
    # terminal status).
    if job.get("status") == "cancelled" and "status" in fields and fields["status"] != "cancelled":
        return dict(job)
    job.update(fields)
    if "error_code" in fields or "retryable" in fields:
        _mirror_error_extras(job)
    _queue_publish_locked(pubs, job)
    return dict(job)


def update_state(job_id: str, persist: bool = True, **fields: Any) -> Optional[dict]:
    pubs: list[_Publish] = []
    with _lock:
        job = _jobs.get(job_id)
        dto = _update_locked(job, persist, fields, pubs) if job is not None else None
    if job is not None:
        _flush(pubs)
        return dto
    # Not in memory: read the DB outside the lock, then re-check under it so a
    # concurrent insert/update wins instead of being overwritten.
    with _db_lock:
        row = store.get_job(job_id)
    if row is None:
        return None
    row.pop("created_at", None)
    row = _overlay_persisted_extras(row)
    with _lock:
        job = _jobs.get(job_id)
        if job is None:
            job = row
            _jobs[job_id] = job
        dto = _update_locked(job, persist, fields, pubs)
    _flush(pubs)
    return dto


def get_job(job_id: str) -> Optional[dict]:
    with _lock:
        job = _jobs.get(job_id)
        if job is not None:
            return dict(job)
    row = store.get_job(job_id)
    if row is not None:
        return _overlay_persisted_extras(row)
    try:
        from cache.redis_client import cache_get

        cached = cache_get(f"pattern_job:{job_id}")
        if isinstance(cached, dict):
            return cached
    except Exception:
        pass
    return None


def list_active() -> list[dict]:
    with _lock:
        memory = {jid: dict(job) for jid, job in _jobs.items() if job.get("status") in ("queued", "running")}
    rows = {row["job_id"]: _overlay_persisted_extras(row) for row in store.list_jobs(active_only=True, limit=200)}
    rows.update(memory)
    # running first, then by created/start order
    def _key(job: dict):
        return (0 if job.get("status") == "running" else 1, job.get("queue_position") if job.get("queue_position") is not None else 0)

    return sorted(rows.values(), key=_key)


def is_cancelled(job_id: str) -> bool:
    with _lock:
        job = _jobs.get(job_id)
        return bool(job and job.get("status") == "cancelled")


def _cancel_locked(job_id: str, pubs: list[_Publish]) -> Optional[dict]:
    """Mark a job cancelled in memory; the caller publishes after unlocking."""
    job = _jobs.get(job_id)
    if job is None:
        return None
    status = job.get("status")
    if status not in ("queued", "running"):
        return dict(job)
    if status == "queued":
        try:
            _pending.remove(job_id)
        except ValueError:
            pass
        job["status"] = "cancelled"
        job["queue_position"] = None
        job["finished_at"] = _now_iso()
        _refresh_positions_locked(pubs)
    else:
        job["status"] = "cancelled"
        job["queue_position"] = None
        job["finished_at"] = _now_iso()
    _queue_publish_locked(pubs, job)
    return dict(job)


def cancel(job_id: str) -> Optional[dict]:
    pubs: list[_Publish] = []
    with _lock:
        dto = _cancel_locked(job_id, pubs)
    if dto is not None:
        _flush(pubs)
        with _lock:
            _prune_terminal_locked()
        return dto
    with _db_lock:
        row = store.get_job(job_id)
    if row is None:
        return None
    row.pop("created_at", None)
    _overlay_persisted_extras(row)
    with _lock:
        if _jobs.get(job_id) is None:
            _jobs[job_id] = row
        dto = _cancel_locked(job_id, pubs)
    _flush(pubs)
    with _lock:
        _prune_terminal_locked()
    return dto


def rehydrate(limit: int = 200) -> int:
    with _db_lock:
        rows = store.list_jobs(active_only=True, limit=limit)
    count = 0
    pubs: list[_Publish] = []
    with _lock:
        for row in rows:
            job_id = row["job_id"]
            if job_id in _jobs and _jobs[job_id].get("status") in ("queued", "running"):
                continue
            row = dict(row)
            row.pop("created_at", None)
            _overlay_persisted_extras(row)
            # A "running" row means the previous process died mid-job -> requeue.
            row["status"] = "queued"
            row["queue_position"] = None
            row["started_at"] = None
            _jobs[job_id] = row
            if job_id not in _pending:
                _pending.append(job_id)
            count += 1
        _refresh_positions_locked(pubs)
        _maybe_start_locked(pubs)
    _flush(pubs)
    return count
