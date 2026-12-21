"""Notifier SSE transport: per-connection registry, publisher, frames.

Phase-3 push transport per DESIGN.md §3 (deviations noted in the lane
report). Single-process registry: a process-local set of bounded queues,
exactly like ``api/reports_api/nifty_stream.py`` subscribers. Detector
ticks run on ``asyncio.to_thread`` worker threads while stream consumers
are asyncio tasks, so publishing bridges through the loop captured at
subscribe time (``call_soon_threadsafe``) and never raises into a tick.

Deployment assumption: one uvicorn worker (``start.sh``). Events created
by another process would not reach these queues until a client
reconnects and replays from its cursor.

Cursors are id-primary (V670 fix): ``{"id": n}`` base64url JSON. Legacy
``{"created_at": ..., "id": n}`` cursors decode by their ``id`` component
(the created_at component is ignored, which is the point: live SQLite
``created_at`` text is second-resolution and a fractional bind never
equals it, so the old tuple tie-break degenerated).
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import os
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Mapping, Optional, Sequence

logger = logging.getLogger(__name__)

__all__ = [
    "HEARTBEAT_SEC",
    "QUEUE_MAXSIZE",
    "REPLAY_LIMIT",
    "STREAM_MAX_SEC",
    "Subscriber",
    "encode_cursor_id",
    "decode_cursor_id",
    "resolve_resume_cursor",
    "parse_sse_enabled",
    "sse_enabled",
    "passes_user_scope",
    "passes_prefs_filter",
    "format_sse_event",
    "connected_frame",
    "notifier_frame",
    "heartbeat_frame",
    "resync_frame",
    "subscribe",
    "unsubscribe",
    "subscriber_count",
    "clear_subscribers",
    "publish_created",
    "publish",
    "event_stream",
]

#: Idle keep-alive as a *named* frame (the client parser drops ``:``
#: comments). Chart-patterns precedent: 15 s (``api/chart_patterns.py``).
HEARTBEAT_SEC = 15.0

#: Per-connection queue bound (``nifty_stream.subscribe`` maxsize=200).
QUEUE_MAXSIZE = 200

#: Bounded catch-up replay on connect (DESIGN §3.3: one queueful).
REPLAY_LIMIT = 200

#: Max stream lifetime; close with ``resync/max_lifetime`` so the bearer
#: token and prefs snapshot are periodically re-validated (DESIGN §3.8).
STREAM_MAX_SEC = 1800.0

_SSE_DISABLED_VALUES = {"0", "false", "no", "off"}

# Mirror of ``api/notifier/router.py`` SEVERITY_RANK (kept local so this
# module stays importable without the router; values must stay in step).
SEVERITY_RANK = {"info": 0, "warning": 1, "high": 2, "critical": 3}


# --------------------------------------------------------------------------- #
# Gate: NOTIFIER_SSE_ENABLED, default ON (user directive: move to push).
# Only 0/false/no/off disable; unset or anything else enables. This is a
# deliberate deviation from DESIGN §3.7 (default off / ships dark) — the
# lane brief overrides it, rollback stays an env flip to 0.
# --------------------------------------------------------------------------- #
def parse_sse_enabled(raw: Optional[str] = None) -> bool:
    if raw is None:
        raw = os.getenv("NOTIFIER_SSE_ENABLED")
    if raw is None:
        return True
    return str(raw).strip().lower() not in _SSE_DISABLED_VALUES


def sse_enabled() -> bool:
    return parse_sse_enabled()


# --------------------------------------------------------------------------- #
# Id-primary cursor codec
# --------------------------------------------------------------------------- #
def encode_cursor_id(event_id: int) -> str:
    if isinstance(event_id, bool):
        raise ValueError("bool is not an event id")
    payload = {"id": int(event_id)}
    return base64.urlsafe_b64encode(json.dumps(payload).encode("utf-8")).decode("ascii")


def decode_cursor_id(raw: str) -> int:
    """Decode an id-primary cursor; legacy ``{created_at, id}`` tolerated.

    Raises :class:`ValueError` on any malformation (the router maps that
    to ``400 invalid_cursor``).
    """
    if not isinstance(raw, str) or not raw.strip():
        raise ValueError("empty cursor")
    text = raw.strip()
    text += "=" * (-len(text) % 4)  # tolerate stripped padding
    decoded = base64.urlsafe_b64decode(text.encode("ascii"))
    payload = json.loads(decoded.decode("utf-8"))
    if not isinstance(payload, dict) or "id" not in payload:
        raise ValueError("cursor payload has no id")
    raw_id = payload["id"]
    if isinstance(raw_id, bool):
        raise ValueError("bool is not an event id")
    if isinstance(raw_id, float) and raw_id != int(raw_id):
        raise ValueError("non-integral event id")
    return int(raw_id)


def resolve_resume_cursor(
    query_cursor: Optional[str], last_event_id: Optional[str]
) -> Optional[int]:
    """``?cursor=`` wins over ``Last-Event-ID``; validated, returns id."""
    chosen = query_cursor if query_cursor else last_event_id
    if not chosen:
        return None
    return decode_cursor_id(chosen)


# --------------------------------------------------------------------------- #
# Visibility mirrors (router._visible_query semantics, in-memory form)
# --------------------------------------------------------------------------- #
def _coerce_user_id(value: Any) -> Optional[int]:
    """Strict id coercion mirroring the cursor codec's bool rejection.

    Only a non-bool ``int`` or a decimal string is accepted; bool, float
    (even integral), and every other type return ``None`` (invalid) so
    callers fail closed instead of aliasing/truncating via ``int()``.
    """
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return int(value)
    if isinstance(value, str):
        text = value.strip()
        digits = text[1:] if text[:1] in ("+", "-") else text
        if digits and digits.isascii() and digits.isdigit():
            return int(text, 10)
    return None


def passes_user_scope(event: Mapping[str, Any], user_id: Optional[int]) -> bool:
    """Visible iff ``user_id IS NULL OR user_id = :me`` (absent = global)."""
    if user_id is None:
        return True
    subscriber_id = _coerce_user_id(user_id)
    if subscriber_id is None:
        return False
    owner = event.get("user_id")
    if owner is None:
        return True
    owner_id = _coerce_user_id(owner)
    if owner_id is None:
        return False
    return owner_id == subscriber_id


def passes_prefs_filter(
    event: Mapping[str, Any],
    effective_prefs: Optional[Mapping[str, Any]],
    user_id: Optional[int] = None,
) -> bool:
    """Mirror ``router._apply_prefs_filter`` for one in-memory event.

    A type absent from prefs passes (the SQL filter only constrains known
    types); a disabled type or a severity below its floor is hidden.

    Exemption (BACKEND §2.6 site 2): a user-scoped event (internal
    ``user_id`` non-null; present at filter time, stripped only from the
    wire frame) bypasses the enabled/severity prefs — an explicit
    per-user rule implies enabled. Scope is not waived: callers
    scope-check via :func:`passes_user_scope` first, and stream callers
    pass the subscriber's ``user_id`` so a non-owner is rejected here
    too. A two-arg caller (scope already checked by the caller) gets
    the pure prefs exemption. Global events (``user_id`` null/absent)
    keep the unchanged prefs semantics.
    """
    owner = event.get("user_id")
    if owner is not None:
        owner_id = _coerce_user_id(owner)
        if owner_id is None:
            return False
        if user_id is None:
            return True
        subscriber_id = _coerce_user_id(user_id)
        if subscriber_id is None:
            return False
        return owner_id == subscriber_id
    if not effective_prefs:
        return True
    types = effective_prefs.get("types") or {}
    pref = types.get(str(event.get("event_type")))
    if not isinstance(pref, Mapping):
        return True
    if not pref.get("enabled", True):
        return False
    floor = SEVERITY_RANK.get(str(pref.get("min_severity", "info")), 0)
    rank = SEVERITY_RANK.get(str(event.get("severity", "info")), 0)
    return rank >= floor


# --------------------------------------------------------------------------- #
# Frames (chart_patterns._sse_event / paper live_stream shapes)
# --------------------------------------------------------------------------- #
def format_sse_event(
    name: str,
    payload: Mapping[str, Any],
    *,
    event_id_cursor: Optional[str] = None,
) -> str:
    lines = [f"event: {name}"]
    if event_id_cursor is not None:
        lines.append(f"id: {event_id_cursor}")
    lines.append(f"data: {json.dumps(dict(payload), default=str)}")
    return "\n".join(lines) + "\n\n"


def heartbeat_frame() -> str:
    return "event: heartbeat\ndata: {}\n\n"


def connected_frame(head_id: Optional[int], *, heartbeat_sec: Optional[float] = None) -> str:
    cursor = encode_cursor_id(head_id) if head_id is not None else None
    return format_sse_event(
        "connected",
        {"cursor": cursor, "heartbeat_sec": HEARTBEAT_SEC if heartbeat_sec is None else heartbeat_sec},
        event_id_cursor=cursor,
    )


def notifier_frame(event_out: Mapping[str, Any]) -> str:
    """One event frame; payload is the EventOut dict (no internal keys)."""
    payload = {k: v for k, v in dict(event_out).items() if k != "user_id"}
    cursor = encode_cursor_id(int(event_out["id"]))
    return format_sse_event("notifier", payload, event_id_cursor=cursor)


def resync_frame(reason: str) -> str:
    return format_sse_event("resync", {"reason": reason})


# --------------------------------------------------------------------------- #
# Registry / publisher
# --------------------------------------------------------------------------- #
@dataclass(eq=False)  # identity: subscribers live in a set by connection
class Subscriber:
    queue: asyncio.Queue
    loop: asyncio.AbstractEventLoop
    user_id: int
    effective_prefs: dict = field(default_factory=dict)
    overflowed: bool = False
    resync_reason: Optional[str] = None


_subscribers: set[Subscriber] = set()
_subscribers_lock = threading.Lock()


def subscribe(user_id: int, effective_prefs: Optional[dict] = None, *, maxsize: int = QUEUE_MAXSIZE) -> Subscriber:
    """Register a connection; captures the running loop for thread-safe publish."""
    sub = Subscriber(
        queue=asyncio.Queue(maxsize=int(maxsize)),
        loop=asyncio.get_running_loop(),
        user_id=int(user_id),
        effective_prefs=dict(effective_prefs or {}),
    )
    with _subscribers_lock:
        _subscribers.add(sub)
    return sub


def unsubscribe(sub: Subscriber) -> None:
    with _subscribers_lock:
        _subscribers.discard(sub)


def subscriber_count() -> int:
    with _subscribers_lock:
        return len(_subscribers)


def clear_subscribers() -> None:
    """Test isolation helper; production unsubscribe is per-connection."""
    with _subscribers_lock:
        _subscribers.clear()


def _offer(sub: Subscriber, item: tuple) -> None:
    """Run on the subscriber's loop; overflow marks the connection resync."""
    try:
        sub.queue.put_nowait(item)
    except asyncio.QueueFull:
        sub.overflowed = True
        sub.resync_reason = "slow_consumer"


def publish_created(events: Sequence[Mapping[str, Any]]) -> int:
    """Fan out newly created events to live connections; never raises.

    Thread-safe: called from tick worker threads, hands each item to the
    subscriber's loop via ``call_soon_threadsafe``. No-op when the gate
    is off or there are no subscribers. Returns the number of
    (connection, event) deliveries scheduled. Each event dict may carry
    an internal ``user_id`` for scoping; it is stripped from the wire
    payload by :func:`notifier_frame`.
    """
    if not events or not sse_enabled():
        return 0
    with _subscribers_lock:
        targets = list(_subscribers)
    if not targets:
        return 0
    scheduled = 0
    for event in events:
        event_id = event.get("id")
        for sub in targets:
            try:
                if event_id is None:
                    continue
                if not passes_user_scope(event, sub.user_id):
                    continue
                if not passes_prefs_filter(event, sub.effective_prefs, sub.user_id):
                    continue
                sub.loop.call_soon_threadsafe(_offer, sub, ("event", dict(event)))
                scheduled += 1
            except RuntimeError:
                # Loop closed (connection going away); drop this delivery.
                continue
            except Exception:  # noqa: BLE001 - publishing must never fail a tick
                logger.warning("notifier SSE publish failed for one connection", exc_info=True)
                continue
    return scheduled


def publish(event_or_events: Any) -> int:
    """Singular/plural convenience over :func:`publish_created`."""
    if isinstance(event_or_events, Mapping):
        return publish_created([event_or_events])
    return publish_created(list(event_or_events or []))


# --------------------------------------------------------------------------- #
# Stream generator (no DB in here: router snapshots replay before calling)
# --------------------------------------------------------------------------- #
async def event_stream(
    sub: Subscriber,
    *,
    head_id: Optional[int] = None,
    replay_events: Sequence[Mapping[str, Any]] = (),
    cursor_id: Optional[int] = None,
    replay_has_more: bool = False,
    heartbeat_sec: Optional[float] = None,
    max_sec: Optional[float] = None,
):
    """Yield ``connected`` -> replay (ascending) -> live, deduped by id.

    Live items with ``id <=`` the last sent id are dropped: covers the
    subscribe-before-replay overlap (a buffered live copy of a replayed
    row) and, for a fresh no-cursor connect, anything at or below the
    head the client's initial poll already seeded.

    ``replay_has_more`` means the resume cursor missed more events than the
    replay window could carry. The stream then yields ``resync`` (reason
    ``replay_truncated``) and closes instead of jumping to the live tail:
    the client refetches from its cursor and reconnects, so no gap is
    silently skipped.
    """
    hb = HEARTBEAT_SEC if heartbeat_sec is None else float(heartbeat_sec)
    limit = STREAM_MAX_SEC if max_sec is None else float(max_sec)
    started = time.monotonic()
    deadline = started + limit if limit and limit > 0 else None
    floor_id = cursor_id if cursor_id is not None else (head_id or 0)
    last_sent_id = floor_id
    seen: set[int] = set()
    last_emit = started
    try:
        yield connected_frame(head_id, heartbeat_sec=hb)
        for event in replay_events:
            event_id = int(event["id"])
            if event_id in seen or event_id <= floor_id:
                continue
            seen.add(event_id)
            last_sent_id = max(last_sent_id, event_id)
            yield notifier_frame(event)
        if replay_has_more:
            yield resync_frame("replay_truncated")
            return
        last_emit = time.monotonic()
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
            # Never busy-spin on a zero/negative computed wait.
            wait_for = max(wait_for, 0.001)
            try:
                _kind, event = await asyncio.wait_for(sub.queue.get(), timeout=wait_for)
            except asyncio.TimeoutError:
                if sub.overflowed:
                    yield resync_frame(sub.resync_reason or "slow_consumer")
                    return
                now = time.monotonic()
                if deadline is not None and now >= deadline:
                    yield resync_frame("max_lifetime")
                    return
                yield heartbeat_frame()
                last_emit = time.monotonic()
                continue
            if sub.overflowed:
                yield resync_frame(sub.resync_reason or "slow_consumer")
                return
            event_id = int(event["id"])
            if event_id in seen or event_id <= last_sent_id:
                continue
            # Re-check scope/prefs at drain time too (snapshot prefs): the
            # publisher already filtered, this keeps direct-queue use safe.
            # The user-scoped prefs exemption lives in passes_prefs_filter;
            # the scope check above still confines it to its owner.
            if not passes_user_scope(event, sub.user_id):
                continue
            if not passes_prefs_filter(event, sub.effective_prefs, sub.user_id):
                continue
            seen.add(event_id)
            last_sent_id = event_id
            yield notifier_frame(event)
            last_emit = time.monotonic()
    finally:
        unsubscribe(sub)
