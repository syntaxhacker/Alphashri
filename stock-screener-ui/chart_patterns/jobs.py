"""Bounded in-process compute queue for chart-pattern scans (CONTRACT.md §3).

- Env: ``PATTERN_SCAN_MAX_QUEUE`` (default 8), ``PATTERN_SCAN_MAX_WORKERS`` (default 3).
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


_lock = threading.RLock()
_jobs: dict[str, dict] = {}
_pending: deque[str] = deque()
_running: set[str] = set()
_runner: Optional[Callable[[str], None]] = None


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def configure(max_queue=None, max_workers=None, runner=_UNSET) -> None:
    global PATTERN_SCAN_MAX_QUEUE, PATTERN_SCAN_MAX_WORKERS, _runner
    if max_queue is not None:
        PATTERN_SCAN_MAX_QUEUE = int(max_queue)
    if max_workers is not None:
        PATTERN_SCAN_MAX_WORKERS = int(max_workers)
    if runner is not _UNSET:
        _runner = runner


def reset() -> None:
    global _runner
    with _lock:
        _jobs.clear()
        _pending.clear()
        _running.clear()
        _runner = None


def _max_queue() -> int:
    return max(1, int(PATTERN_SCAN_MAX_QUEUE))


def _max_workers() -> int:
    return max(1, int(PATTERN_SCAN_MAX_WORKERS))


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
        store.save_job(job)
    except Exception:
        pass


def _refresh_positions_locked() -> None:
    for idx, jid in enumerate(_pending):
        job = _jobs.get(jid)
        if job is None:
            continue
        job["queue_position"] = idx
        _persist(job)
        _mirror(job)
        _notify(job)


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

    A ``queued``/``running`` job for the same ``(universe, timeframe)`` combo
    with the same scope signature (symbols, lookback, volume filters, replay
    window, force/refresh, partial-today flag) is coalesced:
    the existing job is returned instead of enqueuing a second scan
    (concurrent same-combo scans race in scan.py's delete/save_hits). A
    same-combo job with a *different* scope is cancelled and superseded by
    the new job, so a param change is never silently dropped (the
    cancelled job stops at its next per-symbol check).
    """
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
            cancel(supersede_id)
        if matched_id is not None:
            return dict(_jobs[matched_id])
        occupancy = _occupancy_locked()
        if occupancy >= _max_queue():
            raise QueueFullError(
                f"queue full ({occupancy}/{_max_queue()})"
            )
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
        _refresh_positions_locked()
        _persist(job)
        _mirror(job)
        _notify(job)
        _maybe_start_locked()
        return dict(job)


def _maybe_start_locked() -> None:
    while _pending and len(_running) < _max_workers():
        job_id = _pending.popleft()
        job = _jobs.get(job_id)
        if job is None or job.get("status") != "queued":
            continue
        job["status"] = "running"
        job["started_at"] = job.get("started_at") or _now_iso()
        job["queue_position"] = None
        _running.add(job_id)
        _refresh_positions_locked()
        _persist(job)
        _mirror(job)
        _notify(job)
        thread = threading.Thread(target=_run_worker, args=(job_id,), daemon=True)
        thread.start()


def _run_worker(job_id: str) -> None:
    try:
        _runner_fn()(job_id)
    except Exception:  # pragma: no cover - defensive
        # Raw exception (with traceback) stays in the log; the job DTO gets a
        # stable code plus short human prose.
        logger.exception("pattern job %s failed", job_id)
        with _lock:
            job = _jobs.get(job_id)
            if job is not None and job.get("status") not in ("cancelled", "completed"):
                job["status"] = "failed"
                job["error"] = SCAN_FAILED_MESSAGE
                job["error_code"] = ERROR_SCAN_FAILED
                job["retryable"] = True
                _mirror_error_extras(job)
                job["finished_at"] = _now_iso()
                _persist(job)
                _mirror(job)
                _notify(job)
    finally:
        with _lock:
            _running.discard(job_id)
            _maybe_start_locked()


def update_state(job_id: str, persist: bool = True, **fields: Any) -> Optional[dict]:
    with _lock:
        job = _jobs.get(job_id)
        if job is None:
            row = store.get_job(job_id)
            if row is None:
                return None
            row.pop("created_at", None)
            job = _overlay_persisted_extras(row)
            _jobs[job_id] = job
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
        _mirror(job)
        if persist:
            _persist(job)
        _notify(job)
        return dict(job)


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


def cancel(job_id: str) -> Optional[dict]:
    with _lock:
        job = _jobs.get(job_id)
        if job is None:
            job = store.get_job(job_id)
            if job is None:
                return None
            job.pop("created_at", None)
            _overlay_persisted_extras(job)
            _jobs[job_id] = job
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
            _refresh_positions_locked()
            _persist(job)
            _mirror(job)
        else:
            job["status"] = "cancelled"
            job["queue_position"] = None
            job["finished_at"] = _now_iso()
            _persist(job)
            _mirror(job)
        _notify(job)
        return dict(job)


def rehydrate(limit: int = 200) -> int:
    count = 0
    with _lock:
        for row in store.list_jobs(active_only=True, limit=limit):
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
        _refresh_positions_locked()
        _maybe_start_locked()
    return count
