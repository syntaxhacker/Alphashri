"""Screener recompute-freshness SSE: per-connection registry, publisher, frames.

Mirrors ``api.market_screen.stream`` (bounded queues, ``call_soon_threadsafe``
fan-out from compute threads, named heartbeat, terminal ``resync``). That
registry is universe/version-shaped, so this is a copy-adapted sibling keyed
by screener instead of a generalization of it. Payloads are freshness
notifications only -- the client re-GETs ``/api/screener`` on
``snapshot-freshness``.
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
    "freshness_frame",
    "heartbeat_frame",
    "resync_frame",
    "latest_freshness",
    "subscribe",
    "unsubscribe",
    "subscriber_count",
    "clear_subscribers",
    "publish",
    "publish_payload",
    "event_stream",
    "router",
]

HEARTBEAT_SEC = 15.0
QUEUE_MAXSIZE = 200
STREAM_MAX_SEC = 1800.0

_SSE_DISABLED_VALUES = {"0", "false", "no", "off"}


def parse_sse_enabled(raw: Optional[str] = None) -> bool:
    if raw is None:
        raw = os.getenv("SCREENER_SSE_ENABLED")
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


def _norm_screener(screener: Optional[str]) -> Optional[str]:
    if screener is None:
        return None
    text = str(screener).strip().lower()
    if text.startswith("builtin:"):
        text = text[len("builtin:"):]
    return text or None


def connected_frame(
    screener: Optional[str],
    latest: Optional[Mapping[str, Mapping[str, Any]]] = None,
    *,
    heartbeat_sec: Optional[float] = None,
) -> str:
    hb = HEARTBEAT_SEC if heartbeat_sec is None else heartbeat_sec
    wanted = _norm_screener(screener)
    items = dict(latest or {})
    if wanted is not None:
        item = items.get(wanted)
        last_updated: Any = item.get("last_updated") if item else None
    else:
        last_updated = {
            key: item.get("last_updated") for key, item in sorted(items.items())
        }
    return format_sse_event(
        "connected",
        {"screener": wanted, "last_updated": last_updated, "heartbeat_sec": hb},
    )


def freshness_frame(item: Mapping[str, Any]) -> str:
    return format_sse_event(
        "snapshot-freshness",
        {
            "screener": item.get("screener"),
            "provider": item.get("provider"),
            "mode": item.get("mode"),
            "last_updated": item.get("last_updated"),
        },
    )


def resync_frame(reason: str) -> str:
    return format_sse_event("resync", {"reason": reason})


@dataclass(eq=False)
class Subscriber:
    queue: asyncio.Queue
    loop: asyncio.AbstractEventLoop
    screener: Optional[str]
    overflowed: bool = False
    resync_reason: Optional[str] = None


_subscribers: set[Subscriber] = set()
_subscribers_lock = threading.Lock()
_latest: dict[str, dict[str, Any]] = {}


def latest_freshness(screener: Optional[str] = None) -> dict[str, dict[str, Any]]:
    wanted = _norm_screener(screener)
    with _subscribers_lock:
        if wanted is None:
            return {key: dict(item) for key, item in _latest.items()}
        item = _latest.get(wanted)
        return {wanted: dict(item)} if item else {}


def subscribe(screener: Optional[str] = None, *, maxsize: int = QUEUE_MAXSIZE) -> Subscriber:
    sub = Subscriber(
        queue=asyncio.Queue(maxsize=int(maxsize)),
        loop=asyncio.get_running_loop(),
        screener=_norm_screener(screener),
    )
    with _subscribers_lock:
        _subscribers.add(sub)
    return sub


def unsubscribe(sub: Subscriber) -> None:
    with _subscribers_lock:
        _subscribers.discard(sub)


def subscriber_count(screener: Optional[str] = None) -> int:
    with _subscribers_lock:
        if screener is None:
            return len(_subscribers)
        wanted = _norm_screener(screener)
        return sum(1 for sub in _subscribers if sub.screener == wanted)


def clear_subscribers() -> None:
    with _subscribers_lock:
        _subscribers.clear()
        _latest.clear()


def _offer(sub: Subscriber, item: dict) -> None:
    try:
        sub.queue.put_nowait(item)
    except asyncio.QueueFull:
        sub.overflowed = True
        sub.resync_reason = "slow_consumer"


def publish(screener: Any, last_updated: Any, provider: Any = None, mode: Any = None) -> int:
    """Fan out one freshness notification; never raises, never blocks.

    Returns the number of deliveries scheduled (0 when the gate is off).
    """
    wanted = _norm_screener(screener)
    if wanted is None or last_updated is None or str(last_updated) == "":
        return 0
    item = {
        "screener": wanted,
        "provider": provider,
        "mode": mode,
        "last_updated": str(last_updated),
    }
    with _subscribers_lock:
        # Recorded even gate-off so a later connect can seed its connected frame.
        _latest[wanted] = dict(item)
        targets = [
            sub for sub in _subscribers if sub.screener is None or sub.screener == wanted
        ]
    if not sse_enabled():
        return 0
    scheduled = 0
    for sub in targets:
        try:
            sub.loop.call_soon_threadsafe(_offer, sub, dict(item))
            scheduled += 1
        except RuntimeError:
            continue
        except Exception:  # noqa: BLE001 - publishing must never fail a scan
            logger.warning("screener SSE publish failed for one connection", exc_info=True)
            continue
    return scheduled


def publish_payload(payload: Mapping[str, Any]) -> int:
    """Publish freshness fields already computed on a screener payload."""
    if not isinstance(payload, Mapping):
        return 0
    return publish(
        payload.get("screener"),
        payload.get("last_updated"),
        provider=payload.get("provider"),
        mode=payload.get("mode"),
    )


async def event_stream(
    sub: Subscriber,
    *,
    initial_latest: Optional[Mapping[str, Mapping[str, Any]]] = None,
    heartbeat_sec: Optional[float] = None,
    max_sec: Optional[float] = None,
):
    hb = HEARTBEAT_SEC if heartbeat_sec is None else float(heartbeat_sec)
    limit = STREAM_MAX_SEC if max_sec is None else float(max_sec)
    started = time.monotonic()
    deadline = started + limit if limit and limit > 0 else None
    initial = dict(initial_latest or {})
    seen = {
        (str(item.get("screener")), str(item.get("last_updated")))
        for item in initial.values()
    }
    try:
        yield connected_frame(sub.screener, initial, heartbeat_sec=hb)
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
            key = (str(item.get("screener")), str(item.get("last_updated")))
            if key in seen:
                continue
            seen.add(key)
            yield freshness_frame(item)
    finally:
        unsubscribe(sub)


router = APIRouter(prefix="/api/screeners", tags=["screener"])


@router.get(
    "/stream",
    summary="Stream screener recompute freshness notifications (SSE)",
    response_model=None,
    dependencies=[Depends(get_current_user)],
)
async def screener_stream(
    screener: Optional[str] = Query(
        default=None,
        description="Optional screener key (e.g. 52w_high, trending); omit for all screeners.",
    ),
):
    """Notify on each recompute: ``connected`` first (current ``last_updated``,
    a scalar when scoped, a map when not), ``snapshot-freshness`` per recompute,
    ``heartbeat`` every 15s idle, ``resync`` before a deliberate close.
    Pre-stream failures: 401 (auth), 404 ``screener_stream_disabled`` (gate off).
    """
    if not sse_enabled():
        raise HTTPException(
            status_code=404,
            detail={
                "code": "screener_stream_disabled",
                "message": (
                    "Live updates aren't enabled. Use Refresh, or ask an "
                    "administrator to enable live updates."
                ),
            },
        )
    wanted = _norm_screener(screener)
    sub = subscribe(wanted)
    initial_latest = latest_freshness(wanted)
    return StreamingResponse(
        event_stream(sub, initial_latest=initial_latest),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
