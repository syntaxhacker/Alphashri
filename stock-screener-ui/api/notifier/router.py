"""HTTP surface for the global notifier (plan §2.4).

Second router on the existing ``/api/notifications`` prefix (tag
``Notifications``), next to the legacy surge router. Every route requires
``get_current_user``; handlers are sync ``def`` so SQLite work runs on the
anyio worker pool (precedent ``api/notifications_api.py``), and the session
comes from the ``get_db`` dependency (precedent ``api/user_configs.py``) so
tests can override it with an in-memory engine.

Events are global facts (``user_id IS NULL``) plus optional per-user rows;
queries always scope to ``user_id IS NULL OR user_id = :me`` and read state
lives in the ``notifier_reads`` junction (plan §2.3). Prefs live in the
``notifier.prefs`` slot of ``user_saved_configs`` (plan §2.5) — strict writes,
tolerant reads, exactly the ``api/user_configs.py`` contract.
"""

from __future__ import annotations

import asyncio
import copy
import json
import logging
import math
import re
import time
from dataclasses import asdict, is_dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Literal, Optional

import config
from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import and_, case, func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from api.auth import get_current_user
from api.notifier import stream as notifier_stream
from db.database import get_db
from db.models import User, UserSavedConfig
from db.models.notifier import NotifierEvent, NotifierRead

router = APIRouter(prefix="/api/notifications", tags=["Notifications"])

PREFS_SCOPE = "notifier.prefs"
PREFS_VERSION = 1
# Watchlist (BACKEND.md §1/§3): direct UserSavedConfig slot, same RW idiom as
# prefs. Per-kind bounds/uniqueness/canonicalisation delegate to the W1
# registry (``api/notifier/watch_rules.py``, landed mid-lane) when importable;
# the §1.2/§1.4 local copies below are the fallback if it is absent.
WATCHLIST_SCOPE = "notifier.watchlist"
WATCHLIST_VERSION = 1
WATCHLIST_MAX_BYTES = 64 * 1024
# Index level alerts (V854): same slot RW idiom as watchlist.
INDEX_ALERTS_SCOPE = "notifier.index_alerts"
INDEX_ALERTS_VERSION = 1
INDEX_ALERTS_MAX_BYTES = 65536
_LOG = logging.getLogger(__name__)
SEVERITY_RANK = {"info": 0, "warning": 1, "high": 2, "critical": 3}
SEVERITY_BY_RANK = {rank: name for name, rank in SEVERITY_RANK.items()}
_MASK_PREFIX = "••••"

# --------------------------------------------------------------------------- #
# Catalog (plan §1 taxonomy; plan §2.1 catalog.py is the shared registry —
# the single source for UI, prefs defaults and detectors, so they cannot
# drift. There is deliberately no in-router fallback copy any more: a
# missing/broken catalog must fail loudly in tests, not silently serve a
# stale duplicate taxonomy).
# --------------------------------------------------------------------------- #


def _catalog_entry(raw: Any) -> Optional[dict[str, Any]]:
    """Normalise one catalog registry entry (dict / dataclass / object)."""
    if isinstance(raw, dict):
        entry: dict[str, Any] = dict(raw)
    elif is_dataclass(raw):
        entry = asdict(raw)
    else:
        entry = {
            key: getattr(raw, key)
            for key in (
                "id", "type", "event_type", "name", "label", "entity_kind",
                "default_enabled", "enabled", "default_severity", "severity",
                "description", "thresholds", "threshold",
            )
            if hasattr(raw, key)
        }
        if callable(getattr(entry.get("thresholds"), "items", None)) is False and entry.get("thresholds") is not None and is_dataclass(entry["thresholds"]):
            entry["thresholds"] = asdict(entry["thresholds"])
    type_id = entry.get("id") or entry.get("type") or entry.get("event_type") or entry.get("name")
    if not type_id:
        return None
    thresholds = entry.get("thresholds", entry.get("threshold"))
    if is_dataclass(thresholds):
        thresholds = asdict(thresholds)
    return {
        "id": str(type_id),
        "label": str(entry.get("label") or type_id),
        "entity_kind": str(entry.get("entity_kind") or ""),
        "default_enabled": bool(entry.get("default_enabled", entry.get("enabled", True))),
        "default_severity": str(entry.get("default_severity") or entry.get("severity") or "info"),
        "description": entry.get("description"),
        "thresholds": thresholds if isinstance(thresholds, dict) else None,
    }


def _load_catalog_types() -> list[dict[str, Any]]:
    try:
        from api.notifier import catalog as _catalog
    except Exception:
        return []
    candidates: list[Any] = []
    for attr in ("EVENT_TYPES", "CATALOG", "TYPES", "REGISTRY", "EVENT_CATALOG", "CATALOG_TYPES"):
        value = getattr(_catalog, attr, None)
        if value:
            candidates.append(value)
            break
    if not candidates:
        for fn_name in ("catalog_types", "list_types", "all_types", "get_catalog", "build_catalog"):
            fn = getattr(_catalog, fn_name, None)
            if callable(fn):
                try:
                    value = fn()
                except Exception:
                    continue
                if value:
                    candidates.append(value)
                    break
    if not candidates:
        return []
    raw = candidates[0]
    if isinstance(raw, dict):
        items: list[Any] = []
        for key, value in raw.items():
            if isinstance(value, dict) and "id" not in value and "type" not in value:
                value = {**value, "id": key}
            items.append(value)
    else:
        items = list(raw)
    normalized = [entry for entry in (_catalog_entry(item) for item in items) if entry]
    return normalized


def _catalog_by_id() -> dict[str, dict[str, Any]]:
    return {entry["id"]: entry for entry in _load_catalog_types()}


# --------------------------------------------------------------------------- #
# Pydantic models (request/response shapes)
# --------------------------------------------------------------------------- #


class EventOut(BaseModel):
    id: int
    uuid: Optional[str] = None
    event_type: str
    entity_kind: str
    entity_id: str
    symbol: Optional[str] = None
    sector: Optional[str] = None
    direction: Optional[str] = None
    severity: str
    title: str
    body: Optional[str] = None
    payload: dict[str, Any] = Field(default_factory=dict)
    source_job_id: Optional[str] = None
    occurred_at: Optional[str] = None
    created_at: Optional[str] = None
    read: bool = False
    read_at: Optional[str] = None


class EventsListOut(BaseModel):
    events: list[EventOut]
    unread_count: int
    next_cursor: Optional[str] = None


class UnreadCountOut(BaseModel):
    unread: int
    today_count: int


class ReadOut(BaseModel):
    id: int
    read: bool = True
    read_at: Optional[str] = None


class ReadAllRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    up_to_id: Optional[int] = Field(default=None, ge=1)


class ReadAllOut(BaseModel):
    acked: int


class TypePrefIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: Optional[bool] = None
    min_severity: Optional[Literal["info", "warning", "high", "critical"]] = None
    toast: Optional[bool] = None
    telegram: Optional[bool] = None


class PrefsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    types: dict[str, TypePrefIn] = Field(default_factory=dict)
    cooldown_scale: Optional[float] = Field(default=None, ge=0.05, le=20)
    telegram_chat_ref: Optional[str] = Field(default=None, max_length=128)


class TypePrefOut(BaseModel):
    enabled: bool
    min_severity: str = "info"
    toast: bool = False
    telegram: bool = False


class PrefsOut(BaseModel):
    types: dict[str, TypePrefOut]
    cooldown_scale: float = 1.0
    telegram_chat_ref: Optional[str] = None


class CatalogTypeOut(BaseModel):
    id: str
    label: str
    entity_kind: str = ""
    default_enabled: bool = True
    default_severity: str = "info"
    description: Optional[str] = None
    thresholds: Optional[dict[str, Any]] = None


class CatalogOut(BaseModel):
    types: list[CatalogTypeOut]


class WatchAlertIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: Optional[str] = Field(default=None, max_length=36)
    kind: str = Field(min_length=1, max_length=64)
    enabled: bool = True
    cooldown_sec: Optional[int] = None
    severity_floor: Optional[Literal["info", "warning", "high", "critical"]] = None
    telegram: bool = False
    params: dict[str, Any] = Field(default_factory=dict)


class WatchItemIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: Optional[str] = Field(default=None, max_length=36)
    symbol: str = Field(min_length=1, max_length=32)
    market: str = Field(default="india", max_length=16)
    alerts: list[WatchAlertIn] = Field(default_factory=list, max_length=10)


class WatchlistIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[WatchItemIn] = Field(default_factory=list, max_length=100)
    # BACKEND §3.1: optional body-carried guard; absent = last-write-wins.
    # `revision` is accepted as an alias because WatchlistOut exposes the
    # current revision under that name; `base_revision` wins when both given.
    base_revision: Optional[str] = None
    revision: Optional[str] = None


class WatchAlertOut(BaseModel):
    id: Optional[str] = None
    kind: str
    enabled: bool = True
    cooldown_sec: Optional[int] = None
    severity_floor: Optional[str] = None
    telegram: bool = False
    params: dict[str, Any] = Field(default_factory=dict)


class WatchItemOut(BaseModel):
    id: Optional[str] = None
    symbol: str
    market: str = "india"
    alerts: list[WatchAlertOut] = Field(default_factory=list)


class WatchlistOut(BaseModel):
    items: list[WatchItemOut]
    # BACKEND §3.1 names the output `revision`; the W2 lane wording names it
    # `base_revision`. Both carry the same µs revision so either client works.
    revision: Optional[str] = None
    base_revision: Optional[str] = None


class IndexAlertIn(BaseModel):
    # Loose field types on purpose: semantic validation (unsupported_index /
    # invalid_level / invalid_kind / invalid_threshold / unsupported_window /
    # invalid_alert_params) is hand-rolled in the PUT handler so the spec'd
    # detail codes win over FastAPI's generic schema errors.
    model_config = ConfigDict(extra="forbid")

    id: Optional[str] = Field(default=None, max_length=36)
    index: Any = None
    kind: Any = "level"
    level: Any = None
    direction: Any = "any"
    enabled: Any = True
    cooldown_sec: Any = None
    threshold_pct: Any = None
    window_min: Any = None


class IndexAlertsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[IndexAlertIn] = Field(default_factory=list)
    base_revision: Optional[str] = None
    revision: Optional[str] = None


class IndexAlertOut(BaseModel):
    id: Optional[str] = None
    index: str
    level: Optional[float] = None
    direction: str = "any"
    enabled: bool = True
    cooldown_sec: Optional[int] = None
    # Unset for level alerts (response_model_exclude_unset keeps the legacy
    # payload byte-identical); present for constituent_move rows.
    kind: Optional[str] = None
    threshold_pct: Optional[float] = None
    window_min: Optional[int] = None


class IndexAlertsOut(BaseModel):
    items: list[IndexAlertOut]
    revision: Optional[str] = None
    base_revision: Optional[str] = None


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #


def _iso(dt: Optional[datetime], *, naive_tz: timezone = timezone.utc) -> Optional[str]:
    """IST-normalised ISO string (mirror of PriceSurgeEvent.to_dict).

    The naive anchor is per-field storage convention: the default UTC suits
    created_at (TimestampMixin func.now(), UTC on SQLite) and read_at (stored
    naive-UTC). occurred_at is IST-aware in Python (detectors/service
    _now_ist) but SQLite strips tzinfo on reload, so its callers pass
    ``naive_tz=config.IST`` to preserve the IST wallclock instead of
    shifting it +5:30.
    """
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=naive_tz)
    return dt.astimezone(config.IST).isoformat()


def _parse_payload(raw: Any) -> dict[str, Any]:
    if isinstance(raw, dict):
        return raw
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except (TypeError, ValueError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _encode_cursor(created_at_or_id: Any, event_id: Optional[int] = None) -> str:
    """Id-primary cursor (V670 fix). The two-arg legacy call shape
    ``_encode_cursor(created_at, id)`` is still accepted; only the id is
    encoded now. Live ``created_at`` is second-resolution text, so the old
    ``(created_at, id)`` tuple bind never matched its own stored text and
    paging looped on same-second batches (D-V670-1)."""
    cursor_id = event_id if event_id is not None else created_at_or_id
    return notifier_stream.encode_cursor_id(cursor_id)


def _decode_cursor_id(raw: str) -> int:
    """Decode to the resume id; legacy ``{created_at, id}`` uses its id."""
    try:
        return notifier_stream.decode_cursor_id(raw)
    except Exception:
        raise HTTPException(status_code=400, detail="invalid_cursor")


def _decode_cursor(raw: str) -> int:
    # Back-compat name for internal callers; now id-primary (see above).
    return _decode_cursor_id(raw)


def _mask_chat_ref(value: Optional[str]) -> Optional[str]:
    if not value:
        return None
    if value.startswith(_MASK_PREFIX):
        return value
    return _MASK_PREFIX + value[-4:] if len(value) > 4 else _MASK_PREFIX


def _default_prefs() -> dict[str, Any]:
    types: dict[str, Any] = {}
    for entry in _load_catalog_types():
        types[entry["id"]] = {
            "enabled": entry["default_enabled"],
            "min_severity": "info",
            "toast": entry["default_enabled"]
            and SEVERITY_RANK.get(entry["default_severity"], 0) >= SEVERITY_RANK["high"],
            "telegram": False,
        }
    return {"types": types, "cooldown_scale": 1.0, "telegram_chat_ref": None}


def _get_prefs_row(db: Session, user_id: int) -> Optional[UserSavedConfig]:
    return (
        db.query(UserSavedConfig)
        .filter(
            UserSavedConfig.user_id == user_id,
            UserSavedConfig.scope == PREFS_SCOPE,
            UserSavedConfig.name == "",
        )
        .first()
    )


def _effective_prefs(db: Session, user_id: int) -> dict[str, Any]:
    """Defaults overlaid with the stored blob; corrupt stored data degrades."""
    effective = _default_prefs()
    row = _get_prefs_row(db, user_id)
    if row is None or row.version != PREFS_VERSION or not isinstance(row.config, dict):
        return effective
    stored_types = row.config.get("types")
    if isinstance(stored_types, dict):
        for type_id, pref in stored_types.items():
            if type_id not in effective["types"] or not isinstance(pref, dict):
                continue
            for field in ("enabled", "toast", "telegram"):
                if isinstance(pref.get(field), bool):
                    effective["types"][type_id][field] = pref[field]
            floor = pref.get("min_severity")
            if floor in SEVERITY_RANK:
                effective["types"][type_id]["min_severity"] = floor
    scale = row.config.get("cooldown_scale")
    if isinstance(scale, (int, float)) and not isinstance(scale, bool) and 0.05 <= scale <= 20:
        effective["cooldown_scale"] = float(scale)
    chat_ref = row.config.get("telegram_chat_ref")
    if isinstance(chat_ref, str) and chat_ref:
        effective["telegram_chat_ref"] = chat_ref
    return effective


def _prefs_out(effective: dict[str, Any]) -> dict[str, Any]:
    return {
        "types": {tid: TypePrefOut(**pref).model_dump() for tid, pref in effective["types"].items()},
        "cooldown_scale": effective["cooldown_scale"],
        "telegram_chat_ref": _mask_chat_ref(effective.get("telegram_chat_ref")),
    }


def _apply_prefs_filter(query, effective: dict[str, Any]):
    """Hide disabled types and below-floor severities from feed + counts (§2.5).

    BACKEND §2.6.1 exemption (router site only; stream/telegram are W5/W4):
    per-user rows (``user_id IS NOT NULL`` — already scoped to the caller by
    ``_visible_query``) bypass the per-type enabled/severity prefs, because a
    watch rule is an explicit opt-in whose own severity_floor governs
    emission. Global rows (``user_id IS NULL``) are filtered exactly as before.
    """
    for type_id, pref in effective["types"].items():
        if not pref["enabled"]:
            query = query.filter(
                or_(
                    NotifierEvent.event_type != type_id,
                    NotifierEvent.user_id.is_not(None),
                )
            )
            continue
        floor = SEVERITY_RANK.get(pref["min_severity"], 0)
        if floor > 0:
            allowed = [name for name, rank in SEVERITY_RANK.items() if rank >= floor]
            query = query.filter(
                or_(
                    NotifierEvent.event_type != type_id,
                    NotifierEvent.user_id.is_not(None),
                    NotifierEvent.severity.in_(allowed),
                )
            )
    return query


def _visible_query(db: Session, user: User, effective: dict[str, Any]):
    query = db.query(NotifierEvent).filter(
        or_(NotifierEvent.user_id.is_(None), NotifierEvent.user_id == user.id)
    )
    return _apply_prefs_filter(query, effective)


def _unread_query(db: Session, user: User, effective: dict[str, Any]):
    return (
        _visible_query(db, user, effective)
        .outerjoin(
            NotifierRead,
            and_(NotifierRead.event_id == NotifierEvent.id, NotifierRead.user_id == user.id),
        )
        .filter(NotifierRead.user_id.is_(None))
    )


def _event_dict(event: NotifierEvent, read_at: Optional[datetime]) -> dict[str, Any]:
    data = event.to_dict()
    return {
        "id": data["id"],
        "uuid": data.get("uuid"),
        "event_type": data["event_type"],
        "entity_kind": data["entity_kind"],
        "entity_id": data["entity_id"],
        "symbol": data.get("symbol"),
        "sector": data.get("sector"),
        "direction": data.get("direction"),
        "severity": data["severity"],
        "title": data["title"],
        "body": data.get("body"),
        "payload": _parse_payload(data.get("payload_json")),
        "source_job_id": data.get("source_job_id"),
        # occurred_at reloads naive IST (see _iso); created_at stays on the
        # UTC anchor via to_dict above.
        "occurred_at": _iso(event.occurred_at, naive_tz=config.IST),
        "created_at": data.get("created_at"),
        "read": read_at is not None,
        "read_at": _iso(read_at),
    }


# --------------------------------------------------------------------------- #
# Routes — read order matters not here, but read-all is declared before the
# {id} ack so the literal segment can never be swallowed by it.
# --------------------------------------------------------------------------- #


def _load_stream_head_and_replay(
    db: Session,
    user: User,
    effective: dict[str, Any],
    cursor_id: Optional[int],
) -> tuple[Optional[int], list[dict[str, Any]], bool]:
    base_query = (
        db.query(NotifierEvent, NotifierRead.read_at)
        .outerjoin(
            NotifierRead,
            and_(NotifierRead.event_id == NotifierEvent.id, NotifierRead.user_id == user.id),
        )
        .filter(or_(NotifierEvent.user_id.is_(None), NotifierEvent.user_id == user.id))
    )
    base_query = _apply_prefs_filter(base_query, effective)
    head_row = base_query.order_by(NotifierEvent.id.desc()).first()
    head_id = head_row[0].id if head_row is not None else None
    replay: list[dict[str, Any]] = []
    has_more = False
    if cursor_id is not None:
        # One extra row distinguishes "exactly a full page" from "truncated":
        # a truncated replay must not silently jump to the live tail.
        rows = (
            base_query.filter(NotifierEvent.id > cursor_id)
            .order_by(NotifierEvent.id.asc())
            .limit(notifier_stream.REPLAY_LIMIT + 1)
            .all()
        )
        has_more = len(rows) > notifier_stream.REPLAY_LIMIT
        replay = [
            {**_event_dict(event, read_at), "user_id": event.user_id}
            for event, read_at in rows[: notifier_stream.REPLAY_LIMIT]
        ]
    return head_id, replay, has_more


@router.get("/stream", summary="Stream notifier events (SSE push transport)")
async def stream_events(
    request: Request,
    cursor: Optional[str] = Query(default=None),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """SSE push transport (DESIGN §3). Frames:

    ``event: connected`` (``id:`` + ``data: {"cursor": <head id cursor>,
    "heartbeat_sec": 15}``) first, then ascending ``event: notifier``
    replay frames (``id: <event id cursor>``, ``data:`` = the EventOut
    dict) when a resume cursor is supplied, then live ``notifier``
    frames as ticks commit new rows. ``event: heartbeat`` every 15 s
    idle; ``event: resync`` with ``{"reason": "slow_consumer" |
    "max_lifetime" | "replay_truncated"}`` before a deliberate close
    (``replay_truncated`` when the resume cursor missed more than one
    replay window, so the client refetches instead of skipping the gap).
    A no-cursor connect does not replay history (the client's initial
    poll seeded it).

    Pre-stream failures are ordinary HTTP errors: 401 (auth dependency),
    404 ``notifier_sse_disabled`` (gate off), 400 ``invalid_cursor``.
    Resume cursor: ``?cursor=`` wins over the ``Last-Event-ID`` header;
    either wire form (new id-primary or legacy tuple) decodes by id.
    The registry/prefs snapshot is taken in ``api.notifier.stream``;
    this handler only snapshots prefs + head + replay (in that order:
    subscribe *before* the replay query, so live events landing during
    replay buffer in the queue and are deduped by id at drain) and the
    generator never touches the DB.
    """
    if not notifier_stream.sse_enabled():
        raise HTTPException(status_code=404, detail="notifier_sse_disabled")
    try:
        cursor_id = notifier_stream.resolve_resume_cursor(
            cursor, request.headers.get("Last-Event-ID")
        )
    except Exception:
        raise HTTPException(status_code=400, detail="invalid_cursor")
    effective = await asyncio.to_thread(_effective_prefs, db, user.id)
    subscriber = notifier_stream.subscribe(user.id, copy.deepcopy(effective))
    try:
        head_id, replay, replay_has_more = await asyncio.to_thread(
            _load_stream_head_and_replay, db, user, effective, cursor_id
        )
    except Exception:
        notifier_stream.unsubscribe(subscriber)
        raise
    # The generator never touches the DB, so release the pooled connection
    # before the response starts. The get_db finalizer would otherwise keep
    # it checked out for the whole stream (up to STREAM_MAX_SEC), and enough
    # concurrent streams would exhaust DB_POOL_SIZE + overflow and block
    # every other request.
    await asyncio.to_thread(db.close)
    return StreamingResponse(
        notifier_stream.event_stream(
            subscriber,
            head_id=head_id,
            replay_events=replay,
            cursor_id=cursor_id,
            replay_has_more=replay_has_more,
        ),
        media_type="text/event-stream",
        # Same headers as api/paper/live_stream.py StreamingResponse.
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.get("/events", response_model=EventsListOut, summary="List notifier events (cursor paginated)")
def list_events(
    cursor: Optional[str] = Query(default=None),
    limit: int = Query(50, ge=1, le=100),
    type_filter: Optional[str] = Query(default=None, alias="type"),
    entity_kind: Optional[str] = Query(default=None),
    unread_only: bool = Query(default=False),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    effective = _effective_prefs(db, user.id)
    query = (
        db.query(NotifierEvent, NotifierRead.read_at)
        .outerjoin(
            NotifierRead,
            and_(NotifierRead.event_id == NotifierEvent.id, NotifierRead.user_id == user.id),
        )
        .filter(or_(NotifierEvent.user_id.is_(None), NotifierEvent.user_id == user.id))
    )
    query = _apply_prefs_filter(query, effective)
    if type_filter:
        query = query.filter(NotifierEvent.event_type == type_filter)
    if entity_kind:
        query = query.filter(NotifierEvent.entity_kind == entity_kind)
    if unread_only:
        query = query.filter(NotifierRead.user_id.is_(None))
    if cursor:
        # Id-primary paging (V670): created_at order == id order for
        # sequential inserts, and id has no second-resolution text trap.
        # First page (id DESC) is therefore the same newest-first order
        # the old (created_at, id) DESC gave for monotonic inserts.
        query = query.filter(NotifierEvent.id < _decode_cursor_id(cursor))
    # The unread badge is independent of the page filters (type/entity/cursor/
    # unread_only), so it rides along as a scalar subquery instead of a second
    # round trip; SQLite hoists the uncorrelated subquery out of the row loop.
    unread_count_sq = (
        _unread_query(db, user, effective)
        .with_entities(func.count(NotifierEvent.id))
        .scalar_subquery()
    )
    rows = (
        query.add_columns(unread_count_sq.label("unread_count"))
        .order_by(NotifierEvent.id.desc())
        .limit(limit + 1)
        .all()
    )
    page = rows[:limit]
    has_more = len(rows) > limit
    next_cursor = None
    if has_more and page:
        last_event = page[-1][0]
        next_cursor = _encode_cursor(last_event.id)
    # An empty page can still have unread events (cursor past the oldest id),
    # so the count only comes free when at least one row was returned.
    unread_count = int(rows[0][2]) if rows else _unread_query(db, user, effective).count()
    return {
        "events": [_event_dict(event, read_at) for event, read_at, _ in page],
        "unread_count": unread_count,
        "next_cursor": next_cursor,
    }


@router.get("/unread-count", response_model=UnreadCountOut, summary="Unread notifier count for the bell badge")
def unread_count(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    effective = _effective_prefs(db, user.id)
    # IST midnight bound as naive UTC: created_at storage is naive UTC
    # (TimestampMixin server default), so an aware bind would compare wall
    # clocks across timezones on SQLite.
    ist_midnight = datetime.now(config.IST).replace(hour=0, minute=0, second=0, microsecond=0)
    today_start = ist_midnight.astimezone(timezone.utc).replace(tzinfo=None)
    # today_count is a subset of unread, so one conditional aggregate over the
    # same query replaces the second full count scan.
    unread, today_count = (
        _unread_query(db, user, effective)
        .with_entities(
            func.count(NotifierEvent.id),
            func.count(case((NotifierEvent.created_at >= today_start, NotifierEvent.id))),
        )
        .one()
    )
    return {"unread": int(unread or 0), "today_count": int(today_count or 0)}


@router.post("/events/read-all", response_model=ReadAllOut, summary="Mark all visible notifier events read")
def read_all_events(
    body: Optional[ReadAllRequest] = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    effective = _effective_prefs(db, user.id)
    batch_size = 500

    def pending_ids(limit: int) -> list[int]:
        query = _unread_query(db, user, effective)
        if body is not None and body.up_to_id is not None:
            query = query.filter(NotifierEvent.id <= body.up_to_id)
        return [
            event.id
            for event in query.order_by(NotifierEvent.id.asc()).limit(limit).all()
        ]

    # Naive UTC: SQLite drops tzinfo on storage, and _iso() reads naive as UTC.
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    total_acked = 0
    # Same concurrent-ack race read_event already tolerates: a row acked
    # between this SELECT and COMMIT (double "Mark all read", or ack-on-view
    # racing the button) would otherwise fail the whole batch. A failed
    # INSERT rolls back the transaction only — the batch's rows stay pending
    # and would be flushed again by the re-select — so expunge them
    # explicitly, re-select (ids another ack already landed are now read and
    # drop out), then insert what is left once.
    while True:
        event_ids = pending_ids(batch_size)
        if not event_ids:
            break
        attempt = 0
        while True:
            rows = [
                NotifierRead(user_id=user.id, event_id=event_id, read_at=now)
                for event_id in event_ids
            ]
            try:
                db.add_all(rows)
                db.commit()
                total_acked += len(rows)
                break
            except IntegrityError:
                db.rollback()
                for row in rows:
                    if row in db:
                        db.expunge(row)
                attempt += 1
                if attempt > 1:
                    raise
                event_ids = pending_ids(batch_size)
                if not event_ids:
                    break
        if not event_ids:
            break
    return {"acked": total_acked}


@router.post("/events/{id}/read", response_model=ReadOut, summary="Mark one notifier event read")
def read_event(
    id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    event = (
        db.query(NotifierEvent)
        .filter(
            NotifierEvent.id == id,
            or_(NotifierEvent.user_id.is_(None), NotifierEvent.user_id == user.id),
        )
        .first()
    )
    if event is None:
        raise HTTPException(status_code=404, detail="not_found")
    existing = (
        db.query(NotifierRead)
        .filter(NotifierRead.user_id == user.id, NotifierRead.event_id == id)
        .first()
    )
    if existing is not None:
        return {"id": id, "read": True, "read_at": _iso(existing.read_at)}
    read_at = datetime.now(timezone.utc).replace(tzinfo=None)
    db.add(NotifierRead(user_id=user.id, event_id=id, read_at=read_at))
    try:
        db.commit()
    except IntegrityError:
        # Lost a concurrent-ack race: the winner's row is the idempotent answer.
        db.rollback()
        existing = (
            db.query(NotifierRead)
            .filter(NotifierRead.user_id == user.id, NotifierRead.event_id == id)
            .first()
        )
        if existing is not None:
            return {"id": id, "read": True, "read_at": _iso(existing.read_at)}
        raise
    return {"id": id, "read": True, "read_at": _iso(read_at)}


@router.get("/prefs", response_model=PrefsOut, summary="Read notifier preferences")
def get_prefs(
    response: Response,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    revision = _watch_revision(_get_prefs_row(db, user.id))
    if revision is not None:
        response.headers["ETag"] = revision
    return _prefs_out(_effective_prefs(db, user.id))


@router.put("/prefs", response_model=PrefsOut, summary="Save notifier preferences")
def put_prefs(
    body: PrefsIn,
    response: Response,
    # Same guard as the other slots, carried as If-Match instead of a body
    # field so the checked-in OpenAPI schema (and the frontend PrefsIn) is
    # unchanged. include_in_schema keeps the header out of the generated spec.
    if_match: Optional[str] = Header(default=None, alias="If-Match", include_in_schema=False),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    known_ids = set(_catalog_by_id())
    unknown = sorted(set(body.types) - known_ids)
    if unknown:
        return JSONResponse(
            status_code=422,
            content={"detail": "unknown_event_type", "types": unknown},
        )
    effective = _effective_prefs(db, user.id)
    for type_id, pref in body.types.items():
        # Explicit null = no-change (mirrors the client's `!= null` omit):
        # TypePrefIn accepts null, but stored prefs / TypePrefOut are
        # non-nullable, so filter before merging. False/"info" are not
        # None and still apply. Top-level fields keep their own guards
        # below ("only if not None"; "" clears telegram_chat_ref there).
        updates = {
            key: value
            for key, value in pref.model_dump(exclude_unset=True).items()
            if value is not None
        }
        effective["types"][type_id].update(updates)
    if body.cooldown_scale is not None:
        effective["cooldown_scale"] = body.cooldown_scale
    if body.telegram_chat_ref is not None:
        # A masked echo (••••1234 from a GET) means "unchanged", never store it.
        if not body.telegram_chat_ref.startswith(_MASK_PREFIX):
            effective["telegram_chat_ref"] = body.telegram_chat_ref or None
    row = _get_prefs_row(db, user.id)
    candidate = if_match.strip() if isinstance(if_match, str) else None
    if candidate in ("", "*"):
        candidate = None
    if candidate is not None and not _watch_revision_matches(candidate, row):
        return _slot_conflict("prefs_conflict", _watch_revision(row))
    # Python-side microsecond revision, mirroring api/user_configs.py: the
    # column onupdate is a 1-second-resolution DB clock on SQLite.
    revision = _next_watch_revision(row.updated_at if row is not None else None)
    if row is None:
        row = UserSavedConfig(
            user_id=user.id,
            scope=PREFS_SCOPE,
            name="",
            config=effective,
            version=PREFS_VERSION,
            updated_at=revision,
        )
        savepoint = db.begin_nested()
        db.add(row)
        try:
            db.flush()
        except IntegrityError:
            savepoint.rollback()
            row = _get_prefs_row(db, user.id)
            if row is None:
                raise
            row.config = effective
            row.version = PREFS_VERSION
            revision = _next_watch_revision(row.updated_at)
            row.updated_at = revision
    elif candidate is not None:
        # CAS over the merge base: two tabs merging from the same revision
        # cannot both commit, so neither silently drops the other's change.
        revision = _cas_slot(
            db,
            user_id=user.id,
            scope=PREFS_SCOPE,
            expected=row.updated_at,
            config=effective,
            version=PREFS_VERSION,
        )
        if revision is None:
            db.rollback()
            return _slot_conflict("prefs_conflict", _watch_revision(_get_prefs_row(db, user.id)))
    else:
        row.config = effective
        row.version = PREFS_VERSION
        row.updated_at = revision
    db.commit()
    aware = _watch_as_utc(revision)
    if aware is not None:
        response.headers["ETag"] = aware.isoformat()
    return _prefs_out(effective)


# --------------------------------------------------------------------------- #
# Watchlist (BACKEND.md §1/§3). Slot RW mirrors prefs (``_get_prefs_row`` /
# ``put_prefs`` savepoint + µs revision); revision mechanics reuse
# ``api.user_configs._next_revision``/``_parse_dt``/``_as_utc`` (BACKEND §3.1:
# import, don't copy a third implementation).
# --------------------------------------------------------------------------- #

_WATCH_PRICE_KINDS = frozenset({"price_above", "price_below", "price_crosses"})
_WATCH_PCT_KINDS = frozenset({"pct_move_1m", "pct_move_5m", "pct_move_day"})
_WATCH_ACTIVE_KINDS = _WATCH_PRICE_KINDS | _WATCH_PCT_KINDS | frozenset({"sma_cross"})
# Fallback only (no watch_rules module): no kind is phase-rejected since
# the Phase-B flip (V850) — sma_cross now fires on 1D daily fields and on
# intraday completed candles, so the fallback admits it too.
_WATCH_PHASE_REJECTED_KINDS = frozenset()
_WATCH_PARAMS_BY_KIND = {
    **{kind: frozenset({"threshold", "hysteresis_pct"}) for kind in _WATCH_PRICE_KINDS},
    **{kind: frozenset({"threshold_pct", "direction"}) for kind in _WATCH_PCT_KINDS},
}
_WATCH_SYMBOL_RE = re.compile(r"^[A-Z0-9&._-]{1,32}$")
_WATCH_MAX_ITEMS = 100
_WATCH_MAX_ALERTS_PER_ITEM = 10
_WATCH_MAX_ALERTS_TOTAL = 200


def _watch_rules():
    """The W1 registry module, or ``None`` when it has not landed."""
    try:
        from api.notifier import watch_rules as _wr

        return _wr
    except Exception:
        return None


def _validation_messages(exc: Exception) -> list[str]:
    errors = getattr(exc, "errors", None)
    if callable(errors):
        try:
            return [
                f"{'.'.join(str(part) for part in err.get('loc', ()))}: {err.get('msg')}"
                for err in errors()
            ]
        except Exception:
            pass
    return [str(exc)]


def _get_watchlist_row(db: Session, user_id: int) -> Optional[UserSavedConfig]:
    return (
        db.query(UserSavedConfig)
        .filter(
            UserSavedConfig.user_id == user_id,
            UserSavedConfig.scope == WATCHLIST_SCOPE,
            UserSavedConfig.name == "",
        )
        .first()
    )


def _watch_as_utc(value: Optional[datetime]) -> Optional[datetime]:
    try:
        from api.user_configs import _as_utc

        return _as_utc(value)
    except Exception:
        if value is None:
            return None
        return (
            value.replace(tzinfo=timezone.utc)
            if value.tzinfo is None
            else value.astimezone(timezone.utc)
        )


def _watch_revision(row: Optional[UserSavedConfig]) -> Optional[str]:
    if row is None or row.updated_at is None:
        return None
    aware = _watch_as_utc(row.updated_at)
    return aware.isoformat() if aware is not None else None


def _next_watch_revision(previous: Optional[datetime]) -> datetime:
    try:
        from api.user_configs import _next_revision

        return _next_revision(previous)
    except Exception:
        prior = _watch_as_utc(previous)
        now = datetime.now(timezone.utc)
        return prior + timedelta(microseconds=1) if prior is not None and now <= prior else now


def _watch_revision_matches(candidate: str, row: Optional[UserSavedConfig]) -> bool:
    """Exact-µs compare (never truncated), mirroring ``_etag_matches``."""
    if row is None or row.updated_at is None:
        return False
    stored = _watch_as_utc(row.updated_at)
    if stored is None:
        return False
    text = candidate.strip()
    if len(text) >= 2 and text.startswith('"') and text.endswith('"'):
        text = text[1:-1]
    if text == _watch_revision(row):
        return True
    try:
        from api.user_configs import _parse_dt

        sent = _parse_dt(text)
    except Exception:
        try:
            sent = datetime.fromisoformat(text[:-1] + "+00:00" if text.endswith("Z") else text)
            if sent.tzinfo is None:
                sent = sent.replace(tzinfo=timezone.utc)
        except ValueError:
            return False
    return sent is not None and sent == stored


def _cas_slot(
    db: Session,
    *,
    user_id: int,
    scope: str,
    expected: datetime,
    config: dict[str, Any],
    version: int,
) -> Optional[datetime]:
    """One conditional UPDATE on a notifier slot; ``None`` = another tab won.

    Shares ``api.user_configs._cas_write`` so the revision mechanics (and the
    compare-and-swap) have one implementation, per BACKEND §3.1.
    """
    from api.user_configs import _cas_write

    return _cas_write(
        db,
        user_id=user_id,
        scope=scope,
        name="",
        expected=expected,
        config=config,
        version=version,
    )


def _slot_conflict(detail: str, revision: Optional[str]) -> JSONResponse:
    """The standard 409 envelope: current revision first, so the client can
    refetch and retry once (same shape as the pre-CAS conflicts)."""
    return JSONResponse(
        status_code=409,
        content={"detail": detail, "revision": revision, "base_revision": revision},
    )


# Identity keys are stable for the real loaders but distinct per test fake,
# so a monkeypatched seam can never hit a stale entry; failures never cache.
_india_universe_cache: Optional[tuple[Any, int, set[str]]] = None
_USA_UNIVERSE_TTL_SEC = 30.0
_usa_universe_cache: Optional[tuple[Any, float, set[str]]] = None


def _india_universe_symbols() -> Optional[set[str]]:
    """India (NSE_EQ) trading symbols; ``None`` = universe unavailable.

    The loader seam tests monkeypatch. Fail-closed on write only (BACKEND
    §3.2): an empty/raising loader is ``instruments_unavailable`` (503), never
    a blanket ``unknown_symbol``. USA items use ``_usa_universe_symbols``
    (the TV ``us`` snapshot — no US source exists in ``api/symbols.py``).
    """
    global _india_universe_cache
    try:
        from api import symbols as _symbols

        instruments = _symbols._current_instruments()
        if not instruments:
            return None
        cache = _india_universe_cache
        if cache is not None and cache[0] is instruments and cache[1] == len(instruments):
            return set(cache[2])
        universe = {
            str(inst.get("trading_symbol") or "").strip().upper()
            for inst in instruments
            if isinstance(inst, dict) and inst.get("segment") == "NSE_EQ"
        }
        universe.discard("")
        if universe:
            _india_universe_cache = (instruments, len(instruments), universe)
            return set(universe)
        return universe or None
    except Exception:
        return None


def _usa_symbol_key(symbol: str) -> str:
    """USA candidate key in snapshot-row spelling (same fn the rows use)."""
    from api.tv import tv_name_to_symbol

    return tv_name_to_symbol(symbol.strip().upper())


def _usa_universe_symbols() -> Optional[set[str]]:
    """USA symbols from the TV ``us`` snapshot; ``None`` = unavailable.

    The loader seam tests monkeypatch. Snapshot rows are shaped through
    ``tv_name_to_symbol`` (snapshot.py), so this set carries that normalized
    spelling (``BRKB``, never ``BRK.B``) and PUT membership-tests candidates
    under ``_usa_symbol_key``. Fail-closed like India: any exception or an
    empty/non-dict envelope is ``instruments_unavailable`` (503), never a
    blanket ``unknown_symbol``, and no exception escapes this seam.
    """
    global _usa_universe_cache
    try:
        from api.market_screen.snapshot import MAX_LIMIT, build_snapshot

        cache = _usa_universe_cache
        if (
            cache is not None
            and cache[0] is build_snapshot
            and time.monotonic() - cache[1] < _USA_UNIVERSE_TTL_SEC
        ):
            return set(cache[2])
        envelope = build_snapshot("us", MAX_LIMIT, False, None)
        if not isinstance(envelope, dict):
            return None
        rows = envelope.get("rows")
        if not isinstance(rows, list) or not rows:
            return None
        universe = {
            str(row.get("symbol") or "").strip().upper()
            for row in rows
            if isinstance(row, dict)
        }
        universe.discard("")
        if universe:
            _usa_universe_cache = (build_snapshot, time.monotonic(), universe)
            return set(universe)
        return universe or None
    except Exception:
        return None


def _is_finite_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))


def _watch_alert_params_errors(kind: str, params: Any) -> list[str]:
    """Per-kind bounds from BACKEND §1.2 (W1 registry table when it lands)."""
    if not isinstance(params, dict):
        return ["params must be an object"]
    if kind not in _WATCH_PARAMS_BY_KIND:
        return []  # W1-only kind (sma_cross): whole-payload validation decides.
    errors: list[str] = []
    for key in params:
        if key not in _WATCH_PARAMS_BY_KIND[kind]:
            errors.append(f"unknown param: {key}")
    if kind in _WATCH_PRICE_KINDS:
        threshold = params.get("threshold")
        if threshold is None:
            errors.append("threshold is required")
        elif not _is_finite_number(threshold) or float(threshold) <= 0:
            errors.append("threshold must be a positive finite number")
        hysteresis = params.get("hysteresis_pct", 0)
        if not _is_finite_number(hysteresis) or not 0 <= float(hysteresis) < 100:
            errors.append("hysteresis_pct must be a finite number in [0, 100)")
    else:
        threshold_pct = params.get("threshold_pct")
        if threshold_pct is not None and (
            not _is_finite_number(threshold_pct) or not 0.1 <= float(threshold_pct) <= 50
        ):
            errors.append("threshold_pct must be null or in [0.1, 50]")
        if params.get("direction", "any") not in ("any", "up", "down"):
            errors.append("direction must be any|up|down")
    return errors


def _watch_cooldown_error(cooldown_sec: Any) -> Optional[str]:
    if cooldown_sec is None:
        return None
    if isinstance(cooldown_sec, bool) or not isinstance(cooldown_sec, int) or not 60 <= cooldown_sec <= 86400:
        return "cooldown_sec must be null or an integer in [60, 86400]"
    return None


def _normalise_stored_watch_alert(raw: Any) -> Optional[dict[str, Any]]:
    """One tolerant-read alert (§3.1/§2.1): bad kind/params ⇒ drop alert only."""
    if not isinstance(raw, dict):
        return None
    kind = raw.get("kind")
    if kind not in _WATCH_ACTIVE_KINDS:
        return None
    params = raw.get("params") if isinstance(raw.get("params"), dict) else {}
    if _watch_alert_params_errors(kind, params):
        return None
    cooldown = raw.get("cooldown_sec")
    if cooldown is not None and _watch_cooldown_error(cooldown) is not None:
        return None
    alert_id = raw.get("id")
    severity_floor = raw.get("severity_floor")
    return {
        "id": alert_id if isinstance(alert_id, str) and len(alert_id) <= 36 else None,
        "kind": kind,
        "enabled": raw.get("enabled") if isinstance(raw.get("enabled"), bool) else True,
        "cooldown_sec": cooldown if isinstance(cooldown, int) and not isinstance(cooldown, bool) else None,
        "severity_floor": severity_floor if severity_floor in SEVERITY_RANK else None,
        "telegram": raw.get("telegram") if isinstance(raw.get("telegram"), bool) else False,
        "params": params,
    }


def _legacy_watch_items(raw_rules: Any) -> list[dict[str, Any]]:
    """BACKEND §1.5 shim: group legacy ``rules[]`` by symbol (order-preserving)."""
    if not isinstance(raw_rules, list):
        return []
    grouped: dict[str, dict[str, Any]] = {}
    dropped = 0
    for rule in raw_rules:
        if not isinstance(rule, dict):
            dropped += 1
            continue
        symbol = str(rule.get("symbol") or "").strip().upper()
        rule_type = rule.get("event_type") or rule.get("type") or rule.get("kind")
        if not _WATCH_SYMBOL_RE.match(symbol) or rule_type != "price_move_spike":
            dropped += 1
            continue
        item = grouped.setdefault(
            symbol, {"id": None, "symbol": symbol, "market": "india", "alerts": []}
        )
        rule_id = rule.get("id") if isinstance(rule.get("id"), str) else None
        item["alerts"].append(
            {
                "id": rule_id,
                "kind": "pct_move_5m",
                "enabled": rule.get("enabled") if isinstance(rule.get("enabled"), bool) else True,
                "cooldown_sec": None,
                "severity_floor": None,
                "telegram": False,
                "params": {
                    "threshold_pct": rule.get("threshold_5m_pct", rule.get("threshold_pct")),
                    "direction": "any",
                },
            }
        )
        if "day_threshold_pct" in rule:
            item["alerts"].append(
                {
                    "id": f"{rule_id}-day"[:36] if rule_id else None,
                    "kind": "pct_move_day",
                    "enabled": True,
                    "cooldown_sec": None,
                    "severity_floor": None,
                    "telegram": False,
                    "params": {"threshold_pct": rule.get("day_threshold_pct"), "direction": "any"},
                }
            )
    if dropped:
        _LOG.warning("watchlist legacy normaliser dropped %s rules", dropped)
    return list(grouped.values())


def _normalise_stored_watch_items(config: Any) -> list[dict[str, Any]]:
    """Tolerant GET normaliser: never 5xx on a stored blob (BACKEND §3.1)."""
    if not isinstance(config, dict):
        return []
    raw_items = config.get("items")
    if not isinstance(raw_items, list):
        raw_items = _legacy_watch_items(config.get("rules"))
    items: list[dict[str, Any]] = []
    for raw in raw_items[:_WATCH_MAX_ITEMS]:
        if not isinstance(raw, dict):
            continue
        symbol = str(raw.get("symbol") or "").strip().upper()
        if not _WATCH_SYMBOL_RE.match(symbol):
            continue
        raw_alerts = raw.get("alerts") if isinstance(raw.get("alerts"), list) else []
        alerts = [
            alert
            for alert in (_normalise_stored_watch_alert(a) for a in raw_alerts[:_WATCH_MAX_ALERTS_PER_ITEM])
            if alert is not None
        ]
        item_id = raw.get("id")
        market = str(raw.get("market") or "india").strip().lower()
        items.append(
            {
                "id": item_id if isinstance(item_id, str) and len(item_id) <= 36 else None,
                "symbol": symbol,
                "market": "usa" if market == "us" else market or "india",
                "alerts": alerts,
            }
        )
    return items


@router.get("/watchlist", response_model=WatchlistOut, summary="Read user watchlist")
def get_watchlist(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    row = _get_watchlist_row(db, user.id)
    revision = _watch_revision(row)
    if row is None or row.version != WATCHLIST_VERSION or not isinstance(row.config, dict):
        return {"items": [], "revision": revision, "base_revision": revision}
    wr = _watch_rules()
    if wr is not None:
        try:
            stored_items = wr.normalise_watchlist_payload(row.config).get("items", [])
        except Exception:
            stored_items = _normalise_stored_watch_items(row.config)
    else:
        stored_items = _normalise_stored_watch_items(row.config)
    return {
        "items": stored_items,
        "revision": revision,
        "base_revision": revision,
    }


@router.put("/watchlist", response_model=WatchlistOut, summary="Save user watchlist")
def put_watchlist(
    body: WatchlistIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    items: list[dict[str, Any]] = []
    for item in body.items:
        market = (item.market or "india").strip().lower()
        items.append(
            {
                "id": item.id,
                "symbol": item.symbol.strip().upper(),
                "market": "usa" if market == "us" else market,
                "alerts": [alert.model_dump() for alert in item.alerts],
            }
        )
    payload = {"items": items}
    wr = _watch_rules()
    # PHASE_A_KINDS admits sma_cross on 1D and intraday (Phase B, V850);
    # the local fallback sets below mirror that (see _WATCH_ACTIVE_KINDS).
    active_kinds = frozenset(wr.PHASE_A_KINDS) if wr is not None else _WATCH_ACTIVE_KINDS
    phase_rejected = frozenset() if wr is not None else _WATCH_PHASE_REJECTED_KINDS

    # BACKEND §3.2 numbered order, as global phases (first failure wins
    # within a phase, in item/alert order): 1 config_too_large →
    # 2 unknown_symbol (503 when the universe itself is unavailable) →
    # 3 duplicate_symbol → 4 unsupported_market → 5 unknown_alert_kind /
    # invalid_alert_params → 6 duplicate_alert → 7 too_many_alerts.
    # The byte cap is checked again on the canonicalised payload below.
    # Unsupported-market items are skipped by phase 2, so an eu-only
    # payload never burns an instruments/snapshot load before phase 4.
    size = (
        wr.watchlist_payload_bytes(payload)
        if wr is not None
        else len(json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8"))
    )
    if size > WATCHLIST_MAX_BYTES:
        return JSONResponse(
            status_code=422, content={"detail": "config_too_large", "max_bytes": WATCHLIST_MAX_BYTES}
        )

    def _canonical_kind(alert: dict[str, Any]) -> str:
        raw_kind = alert["kind"]
        return (wr.canonical_kind(raw_kind) or raw_kind) if wr is not None else raw_kind

    # Phase 2: symbol format + universe membership (india/usa only).
    universe: Optional[set[str]] = None
    universe_loaded = False
    usa_universe: Optional[set[str]] = None
    usa_universe_loaded = False
    for item in items:
        symbol = item["symbol"]
        market = item["market"]
        if not _WATCH_SYMBOL_RE.match(symbol):
            return JSONResponse(status_code=422, content={"detail": "unknown_symbol", "symbol": symbol})
        if market == "india":
            if not universe_loaded:
                try:
                    universe = _india_universe_symbols()
                except Exception:
                    universe = None
                universe_loaded = True
            if universe is None:
                return JSONResponse(status_code=503, content={"detail": "instruments_unavailable"})
            if symbol not in universe:
                return JSONResponse(status_code=422, content={"detail": "unknown_symbol", "symbol": symbol})
        elif market == "usa":
            if not usa_universe_loaded:
                try:
                    usa_universe = _usa_universe_symbols()
                except Exception:
                    usa_universe = None
                usa_universe_loaded = True
            if usa_universe is None:
                return JSONResponse(status_code=503, content={"detail": "instruments_unavailable"})
            try:
                candidate = _usa_symbol_key(symbol)
            except Exception:
                return JSONResponse(status_code=503, content={"detail": "instruments_unavailable"})
            if candidate not in usa_universe:
                return JSONResponse(status_code=422, content={"detail": "unknown_symbol", "symbol": candidate})
            # Store the normalized key for USA only (BRK.B -> BRKB): snapshot
            # rows carry that spelling, so a future US tick can match it.
            # India above keeps the exact picker/DB spelling unchanged.
            item["symbol"] = candidate

    # Phase 3: duplicate_symbol (payload-only; runs before any market check).
    seen_symbols: set[str] = set()
    for item in items:
        symbol = item["symbol"]
        if symbol in seen_symbols:
            return JSONResponse(status_code=422, content={"detail": "duplicate_symbol", "symbol": symbol})
        seen_symbols.add(symbol)

    # Phase 4: unsupported_market (after duplicate, before kind checks).
    for item in items:
        if item["market"] not in ("india", "usa"):
            return JSONResponse(
                status_code=422, content={"detail": "unsupported_market", "market": item["market"]}
            )

    # Phase 5: kind known + per-kind bounds (incl. cooldown), in alert order.
    # sma_cross is validated here too — with the client's original kind
    # spelling so the sma20_daily_cross alias defaults apply — instead of
    # being deferred to the whole-payload validation below, which let a
    # later item's unknown kind mask an earlier item's intraday-sma error.
    for item in items:
        for alert in item["alerts"]:
            kind = _canonical_kind(alert)
            if kind in phase_rejected:
                return JSONResponse(
                    status_code=422,
                    content={
                        "detail": "unknown_alert_kind",
                        "kind": kind,
                        "kinds": sorted(active_kinds),
                        "phase": "B",
                    },
                )
            if kind not in active_kinds:
                return JSONResponse(
                    status_code=422,
                    content={"detail": "unknown_alert_kind", "kind": kind, "kinds": sorted(active_kinds)},
                )
            if wr is not None:
                try:
                    wr.validate_alert_params(alert["kind"], alert["params"])
                    errors = []
                except Exception as exc:
                    errors = _validation_messages(exc)
            else:
                errors = _watch_alert_params_errors(kind, alert["params"])
            cooldown_error = _watch_cooldown_error(alert["cooldown_sec"])
            if cooldown_error:
                errors.append(cooldown_error)
            if errors:
                return JSONResponse(
                    status_code=422,
                    content={"detail": "invalid_alert_params", "alert_id": alert["id"], "errors": errors},
                )

    # Phase 6: duplicate_alert (same-item fingerprint, global alert id).
    seen_alert_ids: set[str] = set()
    for item in items:
        fingerprints: set[str] = set()
        for alert in item["alerts"]:
            fingerprint = json.dumps(
                {"kind": _canonical_kind(alert), "params": alert["params"]},
                sort_keys=True,
                separators=(",", ":"),
                default=str,
            )
            if fingerprint in fingerprints:
                return JSONResponse(
                    status_code=422, content={"detail": "duplicate_alert", "alert_id": alert["id"]}
                )
            fingerprints.add(fingerprint)
            alert_id = alert["id"]
            if alert_id:
                if alert_id in seen_alert_ids:
                    return JSONResponse(
                        status_code=422, content={"detail": "duplicate_alert", "alert_id": alert_id}
                    )
                seen_alert_ids.add(alert_id)

    # Phase 7: too_many_alerts (last, per BACKEND §3.2 step 8).
    if sum(len(item["alerts"]) for item in items) > _WATCH_MAX_ALERTS_TOTAL:
        return JSONResponse(status_code=422, content={"detail": "too_many_alerts"})

    if wr is not None:
        # Canonical strict-write validation (W1 entry point): fills params
        # defaults, folds flat/alias spellings, enforces required ids,
        # duplicate item ids, total-alert cap and the sma_cross 1D rule.
        # Runs before the revision guard, mirroring the generic surface
        # (schema validated before If-Match, user_configs.py:821-847).
        try:
            payload = wr.validate_watchlist_payload(payload).model_dump()
            items = payload["items"]
            # D4: canonicalisation fills params defaults, which can grow the
            # blob past the pre-canonical check above — recheck the
            # normalised payload before save (BACKEND §3.2 step 1).
            if wr.watchlist_payload_bytes(payload) > WATCHLIST_MAX_BYTES:
                return JSONResponse(
                    status_code=422,
                    content={"detail": "config_too_large", "max_bytes": WATCHLIST_MAX_BYTES},
                )
        except Exception as exc:
            messages = _validation_messages(exc)
            joined = " ".join(messages).lower()
            if "duplicate symbol" in joined:
                seen: set[str] = set()
                dup = next((i["symbol"] for i in items if i["symbol"] in seen or seen.add(i["symbol"])), "")
                return JSONResponse(status_code=422, content={"detail": "duplicate_symbol", "symbol": dup})
            if "duplicate alert" in joined or "duplicate item id" in joined:
                return JSONResponse(status_code=422, content={"detail": "duplicate_alert", "errors": messages})
            if "too many alerts" in joined:
                return JSONResponse(status_code=422, content={"detail": "too_many_alerts"})
            if "unknown alert kind" in joined:
                return JSONResponse(
                    status_code=422,
                    content={"detail": "unknown_alert_kind", "kinds": sorted(active_kinds), "errors": messages},
                )
            return JSONResponse(
                status_code=422,
                content={"detail": "invalid_alert_params", "alert_id": None, "errors": messages},
            )

    # Revision guard (BACKEND §3.1): present ⇒ must match exactly or 409;
    # absent/empty ⇒ unguarded last-write-wins (generic If-Match-absent mirror).
    candidate_raw = body.base_revision if body.base_revision is not None else body.revision
    candidate = candidate_raw.strip() if isinstance(candidate_raw, str) else None
    if candidate == "":
        candidate = None
    row = _get_watchlist_row(db, user.id)
    if candidate is not None and not _watch_revision_matches(candidate, row):
        return _slot_conflict("watchlist_conflict", _watch_revision(row))

    revision_dt = _next_watch_revision(row.updated_at if row is not None else None)
    if row is None:
        row = UserSavedConfig(
            user_id=user.id,
            scope=WATCHLIST_SCOPE,
            name="",
            config=payload,
            version=WATCHLIST_VERSION,
            updated_at=revision_dt,
        )
        savepoint = db.begin_nested()
        db.add(row)
        try:
            db.flush()
        except IntegrityError:
            # Lost the first-write race: unwind only our INSERT, re-read the
            # winner, re-check the guard, then overwrite (BACKEND §3.1).
            savepoint.rollback()
            row = _get_watchlist_row(db, user.id)
            if row is None:
                raise
            if candidate is not None and not _watch_revision_matches(candidate, row):
                return _slot_conflict("watchlist_conflict", _watch_revision(row))
            row.config = payload
            row.version = WATCHLIST_VERSION
            row.updated_at = _next_watch_revision(row.updated_at)
    elif candidate is not None:
        # CAS: the revision guard is the UPDATE's WHERE, so a commit from the
        # other tab between our read and our write yields rowcount 0, not a
        # silent overwrite.
        revision_dt = _cas_slot(
            db,
            user_id=user.id,
            scope=WATCHLIST_SCOPE,
            expected=row.updated_at,
            config=payload,
            version=WATCHLIST_VERSION,
        )
        if revision_dt is None:
            db.rollback()
            return _slot_conflict(
                "watchlist_conflict", _watch_revision(_get_watchlist_row(db, user.id))
            )
    else:
        row.config = payload
        row.version = WATCHLIST_VERSION
        row.updated_at = revision_dt
    db.commit()
    db.refresh(row)
    revision = _watch_revision(row)
    return {"items": items, "revision": revision, "base_revision": revision}


# --------------------------------------------------------------------------- #
# Index level alerts (V854). Slot RW + µs revision mirror watchlist above
# (``_get_watchlist_row``/``_watch_revision``/``_next_watch_revision`` reuse).
# --------------------------------------------------------------------------- #
_INDEX_ALLOWED = ("NIFTY", "BANKNIFTY")


def _get_index_alerts_row(db: Session, user_id: int) -> Optional[UserSavedConfig]:
    return (
        db.query(UserSavedConfig)
        .filter(
            UserSavedConfig.user_id == user_id,
            UserSavedConfig.scope == INDEX_ALERTS_SCOPE,
            UserSavedConfig.name == "",
        )
        .first()
    )


def _index_canonical(raw: Any) -> Any:
    wr = _watch_rules()
    if wr is not None and hasattr(wr, "normalise_index_name"):
        return wr.normalise_index_name(raw)
    if not isinstance(raw, str):
        return raw
    text = raw.strip().upper().lstrip("^")
    return {"NSEI": "NIFTY", "NSEBANK": "BANKNIFTY"}.get(text, text)


def _index_allowed_set() -> frozenset:
    wr = _watch_rules()
    allowed = getattr(wr, "ALLOWED_INDEX_SET", None) if wr is not None else None
    return frozenset(allowed) if allowed else frozenset(_INDEX_ALLOWED)


def _index_level_value(raw: Any) -> Optional[float]:
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        return None
    value = float(raw)
    return value if math.isfinite(value) and value > 0 else None


def _normalise_stored_index_items(config: Any) -> list[dict[str, Any]]:
    """Tolerant GET normaliser: never 5xx on a stored blob."""
    wr = _watch_rules()
    if wr is not None and hasattr(wr, "normalise_index_alerts_payload"):
        try:
            return wr.normalise_index_alerts_payload(config).get("items", [])
        except Exception:
            pass
    if not isinstance(config, dict) or not isinstance(config.get("items"), list):
        return []
    out: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    seen_keys: set[tuple[Any, ...]] = set()
    for raw in config["items"][:20]:
        if not isinstance(raw, dict):
            continue
        idx = _index_canonical(raw.get("index"))
        kind = str(raw.get("kind") or "level").strip().lower().replace("-", "_")
        kind = {"constituent": "constituent_move", "move": "constituent_move"}.get(kind, kind)
        direction = str(raw.get("direction") or "any").strip().lower()
        alert_id = raw.get("id")
        cooldown = raw.get("cooldown_sec")
        if (
            kind not in ("level", "constituent_move")
            or idx not in _index_allowed_set()
            or not isinstance(alert_id, str)
            or not alert_id.strip()
            or len(alert_id) > 36
            or (cooldown is not None and _watch_cooldown_error(cooldown) is not None)
        ):
            continue
        enabled = raw.get("enabled") if isinstance(raw.get("enabled"), bool) else True
        stored_cooldown = (
            cooldown
            if isinstance(cooldown, int) and not isinstance(cooldown, bool)
            else None
        )
        if kind == "level":
            level = _index_level_value(raw.get("level"))
            direction = {"up": "above", "down": "below"}.get(direction, direction)
            if level is None or direction not in ("any", "above", "below"):
                continue
            key = (idx, level, direction)
            item = {
                "id": alert_id,
                "index": idx,
                "level": level,
                "direction": direction,
                "enabled": enabled,
                "cooldown_sec": stored_cooldown,
            }
        else:
            threshold = _index_level_value(raw.get("threshold_pct")) or 0.02
            window = raw.get("window_min")
            window = 5 if window is None else window
            direction = {"above": "up", "below": "down"}.get(direction, direction)
            if (
                not (0 < threshold <= 50.0)
                or window != 5
                or direction not in ("any", "up", "down")
            ):
                continue
            key = (idx, kind, direction, threshold, window)
            item = {
                "id": alert_id,
                "index": idx,
                "kind": kind,
                "direction": direction,
                "enabled": enabled,
                "cooldown_sec": stored_cooldown,
                "threshold_pct": threshold,
                "window_min": window,
            }
        if alert_id in seen_ids or key in seen_keys:
            continue
        seen_ids.add(alert_id)
        seen_keys.add(key)
        out.append(item)
    return out


@router.get(
    "/index-alerts",
    response_model=IndexAlertsOut,
    response_model_exclude_unset=True,
    summary="Read user index alerts",
)
def get_index_alerts(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    row = _get_index_alerts_row(db, user.id)
    revision = _watch_revision(row)
    if row is None or row.version != INDEX_ALERTS_VERSION or not isinstance(row.config, dict):
        return {"items": [], "revision": revision, "base_revision": revision}
    return {
        "items": _normalise_stored_index_items(row.config),
        "revision": revision,
        "base_revision": revision,
    }


@router.put(
    "/index-alerts",
    response_model=IndexAlertsOut,
    response_model_exclude_unset=True,
    summary="Save user index alerts",
)
def put_index_alerts(
    body: IndexAlertsIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    raw_items = [item.model_dump(exclude_unset=True) for item in body.items]
    wr = _watch_rules()
    payload: dict[str, Any] = {"items": raw_items}
    size = (
        wr.index_alerts_payload_bytes(payload)
        if wr is not None and hasattr(wr, "index_alerts_payload_bytes")
        else len(json.dumps(payload, separators=(",", ":"), ensure_ascii=False, default=str).encode("utf-8"))
    )
    if size > INDEX_ALERTS_MAX_BYTES:
        return JSONResponse(
            status_code=422, content={"detail": "config_too_large", "max_bytes": INDEX_ALERTS_MAX_BYTES}
        )

    allowed = _index_allowed_set()
    default_threshold = getattr(wr, "INDEX_ALERT_DEFAULT_THRESHOLD_PCT", 0.02)
    max_threshold = getattr(wr, "INDEX_ALERT_MAX_THRESHOLD_PCT", 50.0)
    default_window = getattr(wr, "INDEX_ALERT_WINDOW_MIN", 5)
    supported_windows = tuple(getattr(wr, "INDEX_ALERT_SUPPORTED_WINDOWS", (5,)))
    items: list[dict[str, Any]] = []
    for raw in raw_items:
        alert_id = raw.get("id")
        idx = _index_canonical(raw.get("index"))
        if idx not in allowed:
            return JSONResponse(
                status_code=422,
                content={"detail": "unsupported_index", "alert_id": alert_id if isinstance(alert_id, str) else None},
            )
        kind_raw = raw.get("kind")
        if kind_raw is None:
            kind = "level"
        elif isinstance(kind_raw, str):
            kind = kind_raw.strip().lower().replace("-", "_")
            kind = {"constituent": "constituent_move", "move": "constituent_move"}.get(kind, kind)
        else:
            kind = ""
        if kind not in ("level", "constituent_move"):
            return JSONResponse(
                status_code=422,
                content={"detail": "invalid_kind", "alert_id": alert_id if isinstance(alert_id, str) else None},
            )
        direction_raw = raw.get("direction")
        if direction_raw is None:
            direction = "any"
        elif isinstance(direction_raw, str):
            direction = direction_raw.strip().lower()
        else:
            direction = ""
        errors: list[str] = []
        level: Optional[float] = None
        threshold: Optional[float] = None
        window: Optional[int] = None
        if kind == "level":
            level = _index_level_value(raw.get("level"))
            if level is None:
                return JSONResponse(
                    status_code=422,
                    content={"detail": "invalid_level", "alert_id": alert_id if isinstance(alert_id, str) else None},
                )
            direction = {"up": "above", "down": "below", "both": "any", "crosses": "any"}.get(
                direction, direction
            )
            if direction not in ("any", "above", "below"):
                errors.append("direction must be any|above|below")
            if raw.get("threshold_pct") is not None:
                errors.append("threshold_pct is only valid for constituent_move")
            if raw.get("window_min") is not None:
                errors.append("window_min is only valid for constituent_move")
        else:
            direction = {"above": "up", "below": "down", "both": "any", "crosses": "any"}.get(
                direction, direction
            )
            if direction not in ("any", "up", "down"):
                errors.append("direction must be any|up|down")
            threshold_raw = raw.get("threshold_pct")
            if threshold_raw is None:
                threshold = float(default_threshold)
            elif isinstance(threshold_raw, bool) or not isinstance(threshold_raw, (int, float)):
                return JSONResponse(
                    status_code=422,
                    content={"detail": "invalid_threshold", "alert_id": alert_id if isinstance(alert_id, str) else None},
                )
            else:
                threshold = float(threshold_raw)
            if (
                threshold is None
                or not math.isfinite(threshold)
                or threshold <= 0
                or threshold > max_threshold
            ):
                return JSONResponse(
                    status_code=422,
                    content={"detail": "invalid_threshold", "alert_id": alert_id if isinstance(alert_id, str) else None},
                )
            window_raw = raw.get("window_min")
            if window_raw is None:
                window = int(default_window)
            elif isinstance(window_raw, bool):
                window = None
            elif isinstance(window_raw, int):
                window = window_raw
            elif (
                isinstance(window_raw, float)
                and math.isfinite(window_raw)
                and window_raw == int(window_raw)
            ):
                window = int(window_raw)
            else:
                window = None
            if window not in supported_windows:
                return JSONResponse(
                    status_code=422,
                    content={"detail": "unsupported_window", "alert_id": alert_id if isinstance(alert_id, str) else None},
                )
        enabled = raw.get("enabled", True)
        if not isinstance(enabled, bool):
            errors.append("enabled must be a boolean")
        cooldown_raw = raw.get("cooldown_sec")
        cooldown: Optional[int] = None
        if cooldown_raw is None:
            cooldown = None
        elif isinstance(cooldown_raw, bool):
            errors.append("cooldown_sec must be null or an integer in [60, 86400]")
        elif isinstance(cooldown_raw, int):
            cooldown = cooldown_raw
        elif isinstance(cooldown_raw, float) and math.isfinite(cooldown_raw) and cooldown_raw == int(cooldown_raw):
            cooldown = int(cooldown_raw)
        else:
            errors.append("cooldown_sec must be null or an integer in [60, 86400]")
        if cooldown is not None and not 60 <= cooldown <= 86400:
            errors.append("cooldown_sec must be null or an integer in [60, 86400]")
        if not isinstance(alert_id, str) or not alert_id.strip() or len(alert_id) > 36:
            errors.append("id is required (max 36 chars)")
        if errors:
            return JSONResponse(
                status_code=422,
                content={
                    "detail": "invalid_alert_params",
                    "alert_id": alert_id if isinstance(alert_id, str) else None,
                    "errors": errors,
                },
            )
        item: dict[str, Any] = {
            "id": alert_id.strip(),  # type: ignore[union-attr]
            "index": idx,
            "direction": direction,
            "enabled": enabled,
            "cooldown_sec": cooldown,
        }
        if kind == "level":
            item["level"] = level
        else:
            item["kind"] = kind
            item["threshold_pct"] = threshold
            item["window_min"] = window
        items.append(item)

    seen_ids: set[str] = set()
    seen_keys: set[tuple[Any, ...]] = set()
    for item in items:
        if item["id"] in seen_ids:
            return JSONResponse(
                status_code=422, content={"detail": "duplicate_alert", "alert_id": item["id"]}
            )
        seen_ids.add(item["id"])
        if item.get("kind") == "constituent_move":
            key = (
                item["index"],
                item["kind"],
                item["direction"],
                item["threshold_pct"],
                item["window_min"],
            )
        else:
            key = (item["index"], item["level"], item["direction"])
        if key in seen_keys:
            return JSONResponse(
                status_code=422, content={"detail": "duplicate_alert", "alert_id": item["id"]}
            )
        seen_keys.add(key)

    if len(items) > 20:
        return JSONResponse(status_code=422, content={"detail": "too_many_alerts"})

    payload = {"items": items}
    if wr is not None and hasattr(wr, "validate_index_alerts_payload"):
        try:
            payload = wr.validate_index_alerts_payload(payload).model_dump()
            items = payload["items"]
            if wr.index_alerts_payload_bytes(payload) > INDEX_ALERTS_MAX_BYTES:
                return JSONResponse(
                    status_code=422,
                    content={"detail": "config_too_large", "max_bytes": INDEX_ALERTS_MAX_BYTES},
                )
        except Exception as exc:
            messages = _validation_messages(exc)
            joined = " ".join(messages).lower()
            if "duplicate" in joined:
                return JSONResponse(
                    status_code=422, content={"detail": "duplicate_alert", "errors": messages}
                )
            if "too many" in joined or "at most 20" in joined:
                return JSONResponse(status_code=422, content={"detail": "too_many_alerts"})
            if "unsupported_index" in joined:
                return JSONResponse(status_code=422, content={"detail": "unsupported_index"})
            if "unsupported_window" in joined:
                return JSONResponse(status_code=422, content={"detail": "unsupported_window"})
            if "invalid_threshold" in joined:
                return JSONResponse(status_code=422, content={"detail": "invalid_threshold"})
            if "invalid_kind" in joined:
                return JSONResponse(status_code=422, content={"detail": "invalid_kind"})
            if "invalid_level" in joined or "finite" in joined:
                return JSONResponse(status_code=422, content={"detail": "invalid_level"})
            return JSONResponse(
                status_code=422,
                content={"detail": "invalid_alert_params", "alert_id": None, "errors": messages},
            )

    candidate_raw = body.base_revision if body.base_revision is not None else body.revision
    candidate = candidate_raw.strip() if isinstance(candidate_raw, str) else None
    if candidate == "":
        candidate = None
    row = _get_index_alerts_row(db, user.id)
    if candidate is not None and not _watch_revision_matches(candidate, row):
        return _slot_conflict("index_alerts_conflict", _watch_revision(row))

    revision_dt = _next_watch_revision(row.updated_at if row is not None else None)
    if row is None:
        row = UserSavedConfig(
            user_id=user.id,
            scope=INDEX_ALERTS_SCOPE,
            name="",
            config=payload,
            version=INDEX_ALERTS_VERSION,
            updated_at=revision_dt,
        )
        savepoint = db.begin_nested()
        db.add(row)
        try:
            db.flush()
        except IntegrityError:
            savepoint.rollback()
            row = _get_index_alerts_row(db, user.id)
            if row is None:
                raise
            if candidate is not None and not _watch_revision_matches(candidate, row):
                return _slot_conflict("index_alerts_conflict", _watch_revision(row))
            row.config = payload
            row.version = INDEX_ALERTS_VERSION
            row.updated_at = _next_watch_revision(row.updated_at)
    elif candidate is not None:
        # CAS, same as the watchlist: the revision is the UPDATE's WHERE.
        revision_dt = _cas_slot(
            db,
            user_id=user.id,
            scope=INDEX_ALERTS_SCOPE,
            expected=row.updated_at,
            config=payload,
            version=INDEX_ALERTS_VERSION,
        )
        if revision_dt is None:
            db.rollback()
            return _slot_conflict(
                "index_alerts_conflict",
                _watch_revision(_get_index_alerts_row(db, user.id)),
            )
    else:
        row.config = payload
        row.version = INDEX_ALERTS_VERSION
        row.updated_at = revision_dt
    db.commit()
    try:
        from api.notifier.service import bust_index_alert_cache

        bust_index_alert_cache()
    except Exception:
        pass
    db.refresh(row)
    revision = _watch_revision(row)
    return {"items": items, "revision": revision, "base_revision": revision}


@router.get("/catalog", response_model=CatalogOut, summary="Notifier event-type catalog")
def get_catalog(
    _user: User = Depends(get_current_user),
):
    return {"types": _load_catalog_types()}
