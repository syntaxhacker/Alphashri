"""Snapshot version-notify SSE: per-connection registry, publisher, frames.

Mirrors ``api.notifier.stream``: a process-local set of bounded queues,
publishing via ``call_soon_threadsafe`` from wherever a frame finishes
computing (snapshot singleflight threads) to asyncio stream consumers,
named heartbeat frames, gate env default ON. Payloads are version
notifications only -- the client conditional-GETs ``/api/market/snapshot``
on ``snapshot`` (the endpoint ETag is a hash of the whole encoded frame,
so it cannot be derived from ``as_of`` here; the client's stored response
ETag is what revalidates).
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
from .config import ALLOWED_UNIVERSES

logger = logging.getLogger(__name__)

__all__ = [
    "HEARTBEAT_SEC",
    "QUEUE_MAXSIZE",
    "STREAM_MAX_SEC",
    "Subscriber",
    "parse_sse_enabled",
    "sse_enabled",
    "format_sse_event",
    "connected_frame",
    "snapshot_frame",
    "heartbeat_frame",
    "resync_frame",
    "current_version",
    "subscribe",
    "unsubscribe",
    "subscriber_count",
    "clear_subscribers",
    "publish",
    "publish_frame",
    "event_stream",
    "router",
]

HEARTBEAT_SEC = 15.0
QUEUE_MAXSIZE = 200
STREAM_MAX_SEC = 1800.0

_SSE_DISABLED_VALUES = {"0", "false", "no", "off"}


def parse_sse_enabled(raw: Optional[str] = None) -> bool:
    if raw is None:
        raw = os.getenv("MARKET_SNAPSHOT_SSE_ENABLED")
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


def connected_frame(universe: str, version: Optional[str], *, heartbeat_sec: Optional[float] = None) -> str:
    return format_sse_event(
        "connected",
        {
            "universe": universe,
            "version": version,
            "as_of": version,
            "heartbeat_sec": HEARTBEAT_SEC if heartbeat_sec is None else heartbeat_sec,
        },
    )


def snapshot_frame(item: Mapping[str, Any]) -> str:
    return format_sse_event(
        "snapshot",
        {"universe": item["universe"], "version": item["version"], "as_of": item["as_of"]},
    )


_RESYNC_MESSAGES = {
    "slow_consumer": (
        "This connection fell behind the live market stream. "
        "Reconnecting to resync."
    ),
    "max_lifetime": (
        "This live connection reached its maximum lifetime. "
        "Reconnecting to continue receiving updates."
    ),
}


def resync_frame(reason: str) -> str:
    return format_sse_event(
        "resync",
        {
            "reason": reason,
            "message": _RESYNC_MESSAGES.get(
                reason, "Reconnecting to resync live market updates."
            ),
            "reconnect": True,
        },
    )


def current_version(universe: str) -> Optional[str]:
    """Newest cached ``as_of`` for ``universe`` (any scan window), else None."""
    from api.market_screen.snapshot import _cache, _cache_lock

    with _cache_lock:
        entries = [
            entry
            for (cached_universe, _window), entry in list(_cache.items())
            if cached_universe == universe and entry.get("as_of")
        ]
    if not entries:
        return None
    newest = max(entries, key=lambda entry: entry.get("stored_at") or 0)
    return str(newest["as_of"])


@dataclass(eq=False)
class Subscriber:
    queue: asyncio.Queue
    loop: asyncio.AbstractEventLoop
    universe: str
    overflowed: bool = False
    resync_reason: Optional[str] = None


_subscribers: set[Subscriber] = set()
_subscribers_lock = threading.Lock()

# Per-universe publish sequence. One counter orders *every* data
# notification for the universe — version-only publishes (``publish``) and
# data frames (``publish_frame``) alike — assigned under this lock at
# publish time. Legacy ``snapshot`` frames do not carry the field (old hubs
# parse version only), so a version-only publish consumes a sequence number
# silently; clients must therefore treat ``sequence`` as strictly
# increasing, never consecutive. In the production path every completion
# goes through ``publish_frame``, so data-frame sequences are consecutive
# unless an external ``publish`` call interleaves.
_sequences: dict[str, int] = {}
_sequence_lock = threading.Lock()


def _next_sequence(universe: str) -> int:
    with _sequence_lock:
        value = _sequences.get(universe, 0) + 1
        _sequences[universe] = value
        return value


def _norm_universe(universe: str) -> str:
    return str(universe or "").strip().lower()


def subscribe(universe: str, *, maxsize: int = QUEUE_MAXSIZE) -> Subscriber:
    sub = Subscriber(
        queue=asyncio.Queue(maxsize=int(maxsize)),
        loop=asyncio.get_running_loop(),
        universe=_norm_universe(universe),
    )
    with _subscribers_lock:
        _subscribers.add(sub)
    return sub


def unsubscribe(sub: Subscriber) -> None:
    with _subscribers_lock:
        _subscribers.discard(sub)


def subscriber_count(universe: Optional[str] = None) -> int:
    with _subscribers_lock:
        if universe is None:
            return len(_subscribers)
        wanted = _norm_universe(universe)
        return sum(1 for sub in _subscribers if sub.universe == wanted)


def clear_subscribers() -> None:
    with _subscribers_lock:
        _subscribers.clear()


def _offer(sub: Subscriber, item: dict) -> None:
    try:
        sub.queue.put_nowait(item)
    except asyncio.QueueFull:
        sub.overflowed = True
        sub.resync_reason = "slow_consumer"


def _deliver(wanted: str, item: dict) -> int:
    """Schedule ``item`` onto every subscriber queue for ``wanted``."""
    with _subscribers_lock:
        targets = [sub for sub in _subscribers if sub.universe == wanted]
    scheduled = 0
    for sub in targets:
        try:
            sub.loop.call_soon_threadsafe(_offer, sub, item)
            scheduled += 1
        except RuntimeError:
            continue
        except Exception:  # noqa: BLE001 - publishing must never fail a scan
            logger.warning("snapshot SSE publish failed for one connection", exc_info=True)
            continue
    return scheduled


def publish(universe: str, version: Any) -> int:
    """Fan out one version notification; never raises, never blocks.

    No-op when the gate is off or nobody subscribed to ``universe``.
    Returns the number of deliveries scheduled. Consumes one per-universe
    sequence number (see ``_sequences``) even though the legacy wire frame
    does not expose it.
    """
    if version is None or not sse_enabled():
        return 0
    wanted = _norm_universe(universe)
    item = {
        "universe": wanted,
        "version": str(version),
        "as_of": str(version),
        "sequence": _next_sequence(wanted),
    }
    return _deliver(wanted, item)


def publish_frame(universe: str, event: str, data: Mapping[str, Any]) -> int:
    """Fan out one data frame (``snapshot`` full / ``snapshot_delta``).

    ``data`` is the frame payload (``version``/``as_of``/``total``/``rows``
    or ``upserts``/``deletes``/``aggregates``/``facets``); the next
    per-universe ``sequence`` is assigned here and merged in (any caller
    supplied ``sequence`` is overwritten). Same no-op/never-raise contract
    as ``publish``; when gated off no sequence is consumed.
    """
    if data is None or not sse_enabled():
        return 0
    wanted = _norm_universe(universe)
    payload = dict(data)
    payload["sequence"] = _next_sequence(wanted)
    return _deliver(wanted, {"event": event, "payload": payload})


async def event_stream(
    sub: Subscriber,
    *,
    initial_version: Optional[str] = None,
    heartbeat_sec: Optional[float] = None,
    max_sec: Optional[float] = None,
):
    hb = HEARTBEAT_SEC if heartbeat_sec is None else float(heartbeat_sec)
    limit = STREAM_MAX_SEC if max_sec is None else float(max_sec)
    started = time.monotonic()
    deadline = started + limit if limit and limit > 0 else None
    last_version = str(initial_version) if initial_version is not None else None
    try:
        yield connected_frame(sub.universe, last_version, heartbeat_sec=hb)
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
            payload = item.get("payload")
            has_payload = isinstance(payload, dict)
            version = str(payload["version"] if has_payload else item["version"])
            if version == last_version:
                continue
            last_version = version
            if has_payload:
                yield format_sse_event(str(item.get("event") or "snapshot"), payload)
            else:
                # Legacy version-only publish: wire shape unchanged for old hubs.
                yield snapshot_frame(item)
    finally:
        unsubscribe(sub)


router = APIRouter(prefix="/api/market", tags=["market"])

_UNIVERSE_DESCRIPTION = (
    f"Universe: {', '.join(ALLOWED_UNIVERSES)} (default all_equity)."
)


@router.get(
    "/snapshot/stream",
    summary="Stream market snapshot version notifications (SSE)",
    response_model=None,
    dependencies=[Depends(get_current_user)],
)
async def snapshot_stream(
    universe: str = Query(default="all_equity", description=_UNIVERSE_DESCRIPTION),
):
    """Notify on each newly computed frame: ``connected`` first (current
    ``version``/``as_of``, possibly null), ``snapshot`` per new frame,
    ``heartbeat`` every 15s idle, ``resync`` before a deliberate close.
    Pre-stream failures: 401 (auth), 404 ``market_stream_disabled``
    (gate off), 422 ``invalid_universe``.
    """
    if not sse_enabled():
        raise HTTPException(
            status_code=404,
            detail={
                "code": "market_stream_disabled",
                "message": (
                    "Live market updates are turned off on this server. "
                    "Poll the snapshot endpoint for fresh data, or ask an "
                    "administrator to enable live updates."
                ),
            },
        )
    wanted = _norm_universe(universe) or "all_equity"
    if wanted not in ALLOWED_UNIVERSES:
        raise HTTPException(
            status_code=422,
            detail={
                "code": "invalid_universe",
                "message": (
                    f"unknown universe '{wanted}'; expected one of "
                    + ", ".join(ALLOWED_UNIVERSES)
                ),
            },
        )
    sub = subscribe(wanted)
    initial_version = current_version(wanted)
    return StreamingResponse(
        event_stream(sub, initial_version=initial_version),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
