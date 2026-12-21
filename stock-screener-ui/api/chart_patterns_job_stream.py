"""Chart-pattern scan job-status SSE: per-job registry, publisher, frames.

Mirrors ``api.market_screen.stream`` / ``api.notifier.stream``: a
process-local set of bounded queues keyed by job id, publishing via
``call_soon_threadsafe`` from wherever a job transition happens
(``chart_patterns.jobs`` worker/update threads) to asyncio consumers.
Payloads are status notifications only -- on a terminal frame the client
refetches results through the existing ``/results`` (stream) path.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import threading
import time
from dataclasses import dataclass
from typing import Any, Mapping, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse

from api.auth import get_current_user
from chart_patterns import jobs

logger = logging.getLogger(__name__)

__all__ = [
    "HEARTBEAT_SEC",
    "QUEUE_MAXSIZE",
    "STREAM_MAX_SEC",
    "PROGRESS_MIN_INTERVAL_SEC",
    "PROGRESS_MIN_PCT_POINTS",
    "TERMINAL_STATUSES",
    "Subscriber",
    "parse_sse_enabled",
    "sse_enabled",
    "format_sse_event",
    "connected_frame",
    "status_frame",
    "heartbeat_frame",
    "resync_frame",
    "status_payload",
    "subscribe",
    "unsubscribe",
    "subscriber_count",
    "clear_subscribers",
    "clear_publish_state",
    "publish_status",
    "event_stream",
    "router",
]

HEARTBEAT_SEC = 15.0
QUEUE_MAXSIZE = 200
STREAM_MAX_SEC = 1800.0
PROGRESS_MIN_INTERVAL_SEC = 1.0
PROGRESS_MIN_PCT_POINTS = 1.0

TERMINAL_STATUSES = frozenset({"completed", "failed", "cancelled"})

_SSE_DISABLED_VALUES = {"0", "false", "no", "off"}
_LAST_PUBLISHED_MAX = 512


def parse_sse_enabled(raw: Optional[str] = None) -> bool:
    if raw is None:
        raw = os.getenv("PATTERN_JOB_SSE_ENABLED")
    if raw is None:
        return True
    return str(raw).strip().lower() not in _SSE_DISABLED_VALUES


def sse_enabled() -> bool:
    return parse_sse_enabled()


def format_sse_event(name: str, payload: Mapping[str, Any]) -> str:
    lines = [f"event: {name}", f"data: {json.dumps(dict(payload), default=str)}"]
    return "\n".join(lines) + "\n\n"


def heartbeat_frame() -> str:
    return "event: heartbeat\ndata: {}\n\n"


def _is_terminal(status: Any) -> bool:
    return str(status or "") in TERMINAL_STATUSES


def _coerce_int(value: Any) -> int:
    if isinstance(value, bool) or value is None:
        return 0
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0


def status_payload(job: Mapping[str, Any]) -> dict:
    payload: dict[str, Any] = {
        "job_id": str(job.get("job_id") or ""),
        "status": str(job.get("status") or ""),
    }
    if job.get("queue_position") is not None:
        payload["queue_position"] = _coerce_int(job.get("queue_position"))
    payload["done"] = _coerce_int(job.get("done"))
    payload["total"] = _coerce_int(job.get("total"))
    if job.get("error"):
        payload["error"] = str(job.get("error"))[:500]
    if job.get("error_code"):
        payload["error_code"] = str(job.get("error_code"))[:100]
    if job.get("retryable") is not None:
        payload["retryable"] = bool(job.get("retryable"))
    # Reuse markers ride along so the client can tell a fresh-scan completion
    # (results changed, reload) from a backend reuse short-circuit (hits
    # unchanged — the visible load already read them, reload would duplicate).
    # Top-level ``reused`` is a strict bool (short-circuit only); the
    # per-symbol reuse count rides as ``reused_hits`` and must never read as
    # the short-circuit flag. Legacy persisted jobs may carry an int under
    # ``reused`` — anything but ``True`` (without ``reused_from``) is not a
    # short-circuit.
    if job.get("reused") is True or job.get("reused_from"):
        payload["reused"] = True
        for key in ("reused_from", "reused_age_sec", "reused_finished_at"):
            if job.get(key) is not None:
                payload[key] = job[key]
    if job.get("reused_hits") is not None:
        payload["reused_hits"] = _coerce_int(job.get("reused_hits"))
    return payload


def connected_frame(job_id: str, status: str, *, heartbeat_sec: Optional[float] = None) -> str:
    return format_sse_event(
        "connected",
        {
            "job_id": str(job_id),
            "status": str(status),
            "heartbeat_sec": HEARTBEAT_SEC if heartbeat_sec is None else heartbeat_sec,
        },
    )


def status_frame(payload: Mapping[str, Any]) -> str:
    return format_sse_event("status", payload)


def resync_frame(reason: str) -> str:
    return format_sse_event("resync", {"reason": reason})


@dataclass(eq=False)
class Subscriber:
    queue: asyncio.Queue
    loop: asyncio.AbstractEventLoop
    job_id: str
    overflowed: bool = False
    resync_reason: Optional[str] = None


_subscribers: set[Subscriber] = set()
_subscribers_lock = threading.Lock()
_last_published: dict[str, tuple[dict, float]] = {}
_publish_lock = threading.Lock()


def subscribe(job_id: str, *, maxsize: int = QUEUE_MAXSIZE) -> Subscriber:
    sub = Subscriber(
        queue=asyncio.Queue(maxsize=int(maxsize)),
        loop=asyncio.get_running_loop(),
        job_id=str(job_id or ""),
    )
    with _subscribers_lock:
        _subscribers.add(sub)
    return sub


def unsubscribe(sub: Subscriber) -> None:
    with _subscribers_lock:
        _subscribers.discard(sub)


def subscriber_count(job_id: Optional[str] = None) -> int:
    with _subscribers_lock:
        if job_id is None:
            return len(_subscribers)
        wanted = str(job_id or "")
        return sum(1 for sub in _subscribers if sub.job_id == wanted)


def clear_subscribers() -> None:
    with _subscribers_lock:
        _subscribers.clear()


def clear_publish_state() -> None:
    with _publish_lock:
        _last_published.clear()


def _offer(sub: Subscriber, item: dict) -> None:
    try:
        sub.queue.put_nowait(item)
    except asyncio.QueueFull:
        sub.overflowed = True
        sub.resync_reason = "slow_consumer"


def _pct(payload: Mapping[str, Any]) -> float:
    total = payload.get("total") or 0
    if not total:
        return 0.0
    return 100.0 * float(payload.get("done") or 0) / float(total)


def publish_status(job: Mapping[str, Any]) -> int:
    """Fan out one job-status payload; never raises, never blocks.

    No-op when the gate is off or nobody subscribed to the job. Status,
    queue-position, error and terminal changes always publish; identical
    payloads are dropped and progress-only changes are throttled to at
    most one frame per ``PROGRESS_MIN_INTERVAL_SEC`` unless the done
    percentage moved by ``PROGRESS_MIN_PCT_POINTS`` points.
    """
    if not sse_enabled():
        return 0
    payload = status_payload(job)
    job_id = payload["job_id"]
    if not job_id:
        return 0
    terminal = _is_terminal(payload["status"])
    now = time.monotonic()
    with _publish_lock:
        prev = _last_published.get(job_id)
        if prev is not None:
            prev_payload, prev_at = prev
            if payload == prev_payload:
                return 0
            progress_only = (
                not terminal
                and payload["status"] == prev_payload["status"]
                and payload.get("queue_position") == prev_payload.get("queue_position")
                and payload.get("error") == prev_payload.get("error")
            )
            if progress_only and now - prev_at < PROGRESS_MIN_INTERVAL_SEC:
                if abs(_pct(payload) - _pct(prev_payload)) < PROGRESS_MIN_PCT_POINTS:
                    return 0
        _last_published[job_id] = (dict(payload), now)
        while len(_last_published) > _LAST_PUBLISHED_MAX:
            _last_published.pop(next(iter(_last_published)), None)
        if terminal:
            _last_published.pop(job_id, None)
    with _subscribers_lock:
        targets = [sub for sub in _subscribers if sub.job_id == job_id]
    scheduled = 0
    for sub in targets:
        try:
            sub.loop.call_soon_threadsafe(_offer, sub, dict(payload))
            scheduled += 1
        except RuntimeError:
            continue
        except Exception:  # noqa: BLE001 - publishing must never fail a job transition
            logger.warning("pattern job SSE publish failed for one connection", exc_info=True)
            continue
    return scheduled


async def event_stream(
    sub: Subscriber,
    initial_job: Mapping[str, Any],
    *,
    heartbeat_sec: Optional[float] = None,
    max_sec: Optional[float] = None,
):
    hb = HEARTBEAT_SEC if heartbeat_sec is None else float(heartbeat_sec)
    limit = STREAM_MAX_SEC if max_sec is None else float(max_sec)
    started = time.monotonic()
    deadline = started + limit if limit and limit > 0 else None
    initial = status_payload(initial_job)
    last_sent = dict(initial)
    try:
        yield connected_frame(initial["job_id"], initial["status"], heartbeat_sec=hb)
        if _is_terminal(initial["status"]):
            yield status_frame(initial)
            return
        while True:
            if sub.overflowed:
                yield resync_frame(sub.resync_reason or "slow_consumer")
                return
            now = time.monotonic()
            if deadline is not None and now >= deadline:
                yield resync_frame("max_lifetime")
                return
            wait_for = hb
            if deadline is not None:
                wait_for = min(wait_for, max(0.0, deadline - now))
            wait_for = max(wait_for, 0.001)
            try:
                item = await asyncio.wait_for(sub.queue.get(), timeout=wait_for)
            except asyncio.TimeoutError:
                if sub.overflowed:
                    yield resync_frame(sub.resync_reason or "slow_consumer")
                    return
                now = time.monotonic()
                if deadline is not None and now >= deadline:
                    yield resync_frame("max_lifetime")
                    return
                yield heartbeat_frame()
                continue
            if sub.overflowed:
                yield resync_frame(sub.resync_reason or "slow_consumer")
                return
            item = dict(item)
            if item == last_sent:
                continue
            last_sent = dict(item)
            yield status_frame(item)
            if _is_terminal(item.get("status")):
                return
    finally:
        unsubscribe(sub)


router = APIRouter(prefix="/api/chart-patterns", tags=["chart-patterns"])


@router.get(
    "/jobs/stream",
    summary="Stream chart-pattern scan job status (SSE)",
    response_model=None,
    dependencies=[Depends(get_current_user)],
)
async def job_status_stream(
    job_id: str = Query(..., description="Scan job id returned by POST /scan."),
):
    """Push job status: ``connected`` first (current ``status``), ``status``
    per transition/progress change, ``heartbeat`` every 15s idle,
    ``resync`` before a deliberate close. A terminal (completed/failed/
    cancelled) ``status`` frame ends the stream; the client then refetches
    results via the existing results path. Pre-stream failures: 401
    (auth), 404 ``pattern_job_sse_disabled`` (gate off), 404
    ``job not found`` (unknown ``job_id``).
    """
    if not sse_enabled():
        raise HTTPException(status_code=404, detail="pattern_job_sse_disabled")
    initial = jobs.get_job(job_id)
    if initial is None:
        raise HTTPException(status_code=404, detail="job not found")
    sub = subscribe(job_id)
    refreshed = jobs.get_job(job_id)
    if refreshed is not None:
        initial = refreshed
    return StreamingResponse(
        event_stream(sub, initial),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
