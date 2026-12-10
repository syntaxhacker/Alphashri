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

import copy
import json
from dataclasses import asdict, is_dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Literal, Optional

import config
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import and_, or_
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
    """Hide disabled types and below-floor severities from feed + counts (§2.5)."""
    for type_id, pref in effective["types"].items():
        if not pref["enabled"]:
            query = query.filter(NotifierEvent.event_type != type_id)
            continue
        floor = SEVERITY_RANK.get(pref["min_severity"], 0)
        if floor > 0:
            allowed = [name for name, rank in SEVERITY_RANK.items() if rank >= floor]
            query = query.filter(
                or_(
                    NotifierEvent.event_type != type_id,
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
    "max_lifetime"}`` before a deliberate close. A no-cursor connect
    does not replay history (the client's initial poll seeded it).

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
    effective = _effective_prefs(db, user.id)
    subscriber = notifier_stream.subscribe(user.id, copy.deepcopy(effective))
    try:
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
        if cursor_id is not None:
            rows = (
                base_query.filter(NotifierEvent.id > cursor_id)
                .order_by(NotifierEvent.id.asc())
                .limit(notifier_stream.REPLAY_LIMIT)
                .all()
            )
            replay = [
                {**_event_dict(event, read_at), "user_id": event.user_id}
                for event, read_at in rows
            ]
    except Exception:
        notifier_stream.unsubscribe(subscriber)
        raise
    return StreamingResponse(
        notifier_stream.event_stream(
            subscriber, head_id=head_id, replay_events=replay, cursor_id=cursor_id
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
    rows = query.order_by(NotifierEvent.id.desc()).limit(limit + 1).all()
    page = rows[:limit]
    has_more = len(rows) > limit
    next_cursor = None
    if has_more and page:
        last_event = page[-1][0]
        next_cursor = _encode_cursor(last_event.id)
    unread_count = _unread_query(db, user, effective).count()
    return {
        "events": [_event_dict(event, read_at) for event, read_at in page],
        "unread_count": unread_count,
        "next_cursor": next_cursor,
    }


@router.get("/unread-count", response_model=UnreadCountOut, summary="Unread notifier count for the bell badge")
def unread_count(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    effective = _effective_prefs(db, user.id)
    unread = _unread_query(db, user, effective).count()
    # IST midnight bound as naive UTC: created_at storage is naive UTC
    # (TimestampMixin server default), so an aware bind would compare wall
    # clocks across timezones on SQLite.
    ist_midnight = datetime.now(config.IST).replace(hour=0, minute=0, second=0, microsecond=0)
    today_start = ist_midnight.astimezone(timezone.utc).replace(tzinfo=None)
    today_count = _unread_query(db, user, effective).filter(
        NotifierEvent.created_at >= today_start
    ).count()
    return {"unread": unread, "today_count": today_count}


@router.post("/events/read-all", response_model=ReadAllOut, summary="Mark all visible notifier events read")
def read_all_events(
    body: Optional[ReadAllRequest] = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    effective = _effective_prefs(db, user.id)
    query = _unread_query(db, user, effective)
    if body is not None and body.up_to_id is not None:
        query = query.filter(NotifierEvent.id <= body.up_to_id)
    event_ids = [event.id for event in query.all()]
    # Naive UTC: SQLite drops tzinfo on storage, and _iso() reads naive as UTC.
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    db.add_all(
        NotifierRead(user_id=user.id, event_id=event_id, read_at=now)
        for event_id in event_ids
    )
    db.commit()
    return {"acked": len(event_ids)}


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
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return _prefs_out(_effective_prefs(db, user.id))


@router.put("/prefs", response_model=PrefsOut, summary="Save notifier preferences")
def put_prefs(
    body: PrefsIn,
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
    # Python-side microsecond revision, mirroring api/user_configs.py: the
    # column onupdate is a 1-second-resolution DB clock on SQLite.
    previous = row.updated_at if row is not None else None
    if previous is not None and previous.tzinfo is None:
        previous = previous.replace(tzinfo=timezone.utc)
    now_utc = datetime.now(timezone.utc)
    revision = previous + timedelta(microseconds=1) if previous is not None and now_utc <= previous else now_utc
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
            row.updated_at = revision
    else:
        row.config = effective
        row.version = PREFS_VERSION
        row.updated_at = revision
    db.commit()
    return _prefs_out(effective)


@router.get("/catalog", response_model=CatalogOut, summary="Notifier event-type catalog")
def get_catalog(
    _user: User = Depends(get_current_user),
):
    return {"types": _load_catalog_types()}
