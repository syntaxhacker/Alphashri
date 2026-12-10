"""Notifier service: tick orchestration, prev-state store, event insert.

PLAN §2.1/§2.2 wiring for the pure detectors in :mod:`.detectors`:

- Sampling is in-process only: the same ``build_snapshot`` the
  ``/api/market/snapshot`` route serves (``api/market_screen/snapshot.py``),
  never an HTTP self-call. Stale frames (``stale`` or ``age_sec > 120``) are
  skipped, never alerted on.
- Prev-state is DB-backed via V498's ``NotifierDetectorState``
  (``db/models/notifier.py``) behind :class:`DetectorStateStore`; Redis is
  not consulted (PLAN §2.2: DB is the source of truth, Redis mirror only).
- Events go through :func:`create_event`: insert-or-ignore on the unique
  ``dedupe_key`` (PLAN §2.3), so detector restarts cannot double-fire.
- Session gates reuse the existing helpers verbatim: India via
  ``trading.utils.is_market_open`` (09:15-15:30 IST, holidays aware) and US
  via ``market_data.providers.sessions.is_us_open`` (09:30<=t<16:00 ET).
  The loop ticks only the India ``all_equity`` universe; explicit-universe
  ticks resolve per-universe currency/deadband/session parameters via
  ``detectors.params_for_universe`` (india/INR/IST by default, us/USD/ET),
  threaded into the snapshot detectors from the tick's universe.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import math
import os
import re
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Iterable, Mapping, Optional, Protocol

import config
from sqlalchemy.exc import IntegrityError

from .detectors import (
    PRICE_MOVE_5M_PCT,
    PRICE_MOVE_COOLDOWN_SEC,
    PRICE_MOVE_DAY_PCT,
    PRICE_MOVE_RETREAT_FRACTION,
    SR_TIMEFRAME,
    VOLUME_SPIKE_REARM_RELVOL,
    canonical_index_id,
    detect_52w_eod_reconcile,
    detect_52w_touch,
    detect_index_move,
    detect_pattern_transitions,
    detect_price_move,
    detect_sector_turn,
    detect_sector_velocity_spike,
    detect_sr_levels,
    detect_volume_spike,
    detect_watch_pct_move,
    detect_watch_price,
    detect_watch_sma_daily,
    params_for_universe,
    sr_is_near,
    sr_state_key,
)

logger = logging.getLogger(__name__)

# V498 schema (db/models/notifier.py). Imported defensively so this module
# stays importable while the schema lane is in flight; the Db store and
# create_event raise a clear dependency error if it is unavailable.
try:  # pragma: no cover - exercised only when V498 is absent
    from db.models.notifier import NotifierDetectorState, NotifierEvent
except Exception:  # noqa: BLE001 - dependency note carried by the call sites
    NotifierDetectorState = None  # type: ignore[assignment]
    NotifierEvent = None  # type: ignore[assignment]

__all__ = [
    "SNAPSHOT_TICK_SEC",
    "PATTERN_POLL_SEC",
    "EOD_RECONCILE_POLL_SEC",
    "EOD_RECONCILE_HOUR_IST",
    "MAX_EVENTS_PER_MINUTE",
    "STALE_MAX_AGE_SEC",
    "WEEK52_REF_TTL_SEC",
    "WATCHLIST_SCOPE",
    "WATCHLIST_TTL_SEC",
    "WATCH_MAX_EVALUATED_PER_TICK",
    "load_watch_items",
    "bust_watch_cache",
    "SR_MAX_SYMBOLS_PER_SESSION",
    "SR_BOOK_CACHE_TTL_SEC",
    "SNAPSHOT_UNIVERSE",
    "VELOCITY_ENABLED",
    "DetectorStateStore",
    "DbDetectorStateStore",
    "InMemoryDetectorStateStore",
    "make_detector_state_store",
    "is_universe_open",
    "create_event",
    "tick_snapshot_detectors",
    "tick_index_detectors",
    "tick_pattern_detectors",
    "tick_eod_reconcile",
    "tick_retention_prune",
    "run_notifier_tick",
    "notifier_loop",
    "notifier_task",
]

# Cadences (PLAN §2.1/§2.2). Env overrides are read by notifier_loop.
SNAPSHOT_TICK_SEC = 30
PATTERN_POLL_SEC = 60
EOD_RECONCILE_POLL_SEC = 1800
EOD_RECONCILE_HOUR_IST = 16
MAX_EVENTS_PER_MINUTE = 60  # global insert circuit-breaker (PLAN §2.5)
STALE_MAX_AGE_SEC = 120
WEEK52_REF_TTL_SEC = 300  # EOD reference is stable intraday; refresh >= 5 min
# Watchlist limb (BACKEND §2.1/§1.4): rules are user-edited, so the loader
# TTL is 60 s (not the week-52 300 s); a dedicated PUT busts the in-process
# cache and the TTL is the multi-worker backstop.
WATCHLIST_SCOPE = "notifier.watchlist"
WATCHLIST_VERSION = 1
WATCHLIST_TTL_SEC = 60
WATCH_MAX_EVALUATED_PER_TICK = 5000
_WATCH_SEVERITY_RANK = {"info": 0, "warning": 1, "high": 2, "critical": 3}
_WATCH_PRICE_KINDS = frozenset({"price_above", "price_below", "price_crosses"})
_WATCH_PCT_KINDS = frozenset({"pct_move_5m", "pct_move_day"})
_WATCH_SMA_KINDS = frozenset({"sma_cross"})
_WATCH_KIND_ALIASES = {
    "price_cross": "price_crosses",
    "crosses": "price_crosses",
    "sma20_daily_cross": "sma_cross",
    "sma_daily_cross": "sma_cross",
    "watch_sma_cross": "sma_cross",
}
_WATCH_SUPPORTED_MARKETS = frozenset({"india", "usa"})
_WATCH_MARKET_BY_UNIVERSE_KEY = {"india": "india", "us": "usa"}


def _canonical_watch_market(raw: Any) -> str:
    market = str(raw or "india").strip().lower() or "india"
    return "usa" if market in ("us", "usa", "america") else market


_WATCH_SYMBOL_RE = re.compile(r"^[A-Z0-9&._-]{1,32}$")
_WATCH_CACHE: dict[str, Any] = {
    "grouped": None,
    "at": 0.0,
    "bind": None,
    "failed_at": None,
    "failure_logged": False,
    "last_load_failed": False,
    "missing_fn_logged": set(),
}
# S/R (#9/#10, R5 ratified): F&O 218 measured (V530); cap 300 kept.
SR_MAX_SYMBOLS_PER_SESSION = 300
SR_SYMBOLS_ENV = "NOTIFIER_SR_SYMBOLS"
SR_MAX_SYMBOLS_ENV = "NOTIFIER_SR_MAX_SYMBOLS"
# Present books load once per IST session (stored EOD book is stable all
# session); only *missing* books retry, at most once per TTL window.
SR_BOOK_CACHE_TTL_SEC = 300
SNAPSHOT_UNIVERSE = "all_equity"
# PLAN §5.1/§5.2: sector samples collect every tick for #2 baselines via
# the turn detector; velocity emission enabled (flipped post-merge; gate
# retained for rollback/tests monkeypatch). The pure detector requires
# 2 consecutive qualifying ticks before it emits.
VELOCITY_ENABLED = True

_IST = config.IST


# --------------------------------------------------------------------------- #
# Prev-state store (DB source of truth, small interface for V498 plug-in)
# --------------------------------------------------------------------------- #
class DetectorStateStore(Protocol):
    """Prev-state persistence contract (PLAN §2.2 keys/payloads live here)."""

    def get(self, key: str) -> Optional[dict]: ...

    def put(
        self, key: str, payload: Mapping[str, Any], *, expires_at: Optional[datetime] = None
    ) -> None: ...


def _is_expired(expires_at: Optional[datetime]) -> bool:
    if expires_at is None:
        return False
    exp = expires_at
    if exp.tzinfo is None or exp.utcoffset() is None:
        # SQLite strips tzinfo on storage; expires_at is written aware-IST
        # (_session_state_expires_at), so naive digits are IST wallclock.
        # Anchoring them to UTC would honour the state 5.5h past expiry.
        exp = exp.replace(tzinfo=_IST)
    return exp <= datetime.now(timezone.utc)


class DbDetectorStateStore:
    """``NotifierDetectorState`` upsert; flushes only (the tick commits)."""

    def __init__(self, db: Any) -> None:
        if NotifierDetectorState is None:
            raise RuntimeError(
                "NotifierDetectorState unavailable: V498 db/models/notifier.py "
                "has not landed; prev-state needs the DB store (PLAN §2.2)."
            )
        self._db = db

    def get(self, key: str) -> Optional[dict]:
        row = self._db.get(NotifierDetectorState, key)
        if row is None or _is_expired(row.expires_at):
            return None
        try:
            payload = json.loads(row.payload_json or "{}")
        except (TypeError, ValueError):
            logger.warning("notifier detector state %s payload corrupt; reseeding", key)
            return None
        return payload if isinstance(payload, dict) else None

    def put(
        self, key: str, payload: Mapping[str, Any], *, expires_at: Optional[datetime] = None
    ) -> None:
        row = self._db.get(NotifierDetectorState, key)
        text = json.dumps(dict(payload), default=str)
        if row is None:
            self._db.add(
                NotifierDetectorState(state_key=key, payload_json=text, expires_at=expires_at)
            )
        else:
            row.payload_json = text
            row.expires_at = expires_at
        self._db.flush()


class InMemoryDetectorStateStore:
    """Dict-backed store with the same contract (unit tests / local dev)."""

    def __init__(self, initial: Optional[Mapping[str, Mapping[str, Any]]] = None) -> None:
        self._rows: dict[str, tuple[dict, Optional[datetime]]] = {}
        for key, payload in (initial or {}).items():
            self._rows[key] = (dict(payload), None)

    def get(self, key: str) -> Optional[dict]:
        row = self._rows.get(key)
        if row is None or _is_expired(row[1]):
            return None
        return json.loads(json.dumps(row[0], default=str))

    def put(
        self, key: str, payload: Mapping[str, Any], *, expires_at: Optional[datetime] = None
    ) -> None:
        self._rows[key] = (json.loads(json.dumps(dict(payload), default=str)), expires_at)


def make_detector_state_store(db: Any) -> DetectorStateStore:
    return DbDetectorStateStore(db)


# --------------------------------------------------------------------------- #
# Session gates (existing helpers, quoted in the module docstring)
# --------------------------------------------------------------------------- #
def _now_ist(now: Optional[datetime] = None) -> datetime:
    if now is None:
        return datetime.now(_IST)
    if now.tzinfo is None or now.utcoffset() is None:
        return now.replace(tzinfo=_IST)
    return now.astimezone(_IST)


def is_universe_open(universe: str, now: Optional[datetime] = None) -> bool:
    """Market-open gate chosen by the universe spec's ``tv_market``.

    Mirrors ``api/market_screen/snapshot._universe_is_live``: india ->
    ``trading.utils.is_market_open``; america -> ``is_us_open``. Any failure
    fails safe to closed (a wrong "live" would sample a stale frame).
    """
    uni = (universe or SNAPSHOT_UNIVERSE).strip().lower()
    try:
        from api.market_screen.config import UNIVERSES

        spec = UNIVERSES.get(uni)
        tv_market = spec.tv_market if spec is not None else None
    except Exception:
        tv_market = None
    try:
        if tv_market == "america" or uni in {"us", "usa", "america"}:
            from market_data.providers.sessions import is_us_open

            return bool(is_us_open(now))
        if tv_market == "india" or tv_market is None:
            from trading.utils import is_market_open

            return bool(is_market_open(_now_ist(now)))
    except Exception:
        logger.warning("notifier session gate failed for universe=%s; treating closed", uni)
        return False
    return False


# --------------------------------------------------------------------------- #
# Event insert (insert-or-ignore on the unique dedupe_key, PLAN §2.3)
# --------------------------------------------------------------------------- #
def _bounded_dedupe_key(key: str) -> str:
    if len(key) <= 160:
        return key
    digest = hashlib.sha256(key.encode("utf-8")).hexdigest()[:16]
    return f"{key[:140]}:{digest}"


def create_event(db: Any, candidate: Mapping[str, Any]) -> tuple[Any, bool]:
    """Insert one candidate event; ``(None, False)`` when the dedupe key exists."""
    if NotifierEvent is None:
        raise RuntimeError(
            "NotifierEvent unavailable: V498 db/models/notifier.py has not "
            "landed; events cannot be stored without the notifier schema."
        )
    payload = candidate.get("payload") or {}
    occurred = candidate.get("occurred_at") or _now_ist()
    event = NotifierEvent(
        event_type=str(candidate["event_type"]),
        entity_kind=str(candidate["entity_kind"]),
        entity_id=str(candidate["entity_id"]),
        symbol=candidate.get("symbol"),
        sector=candidate.get("sector"),
        direction=candidate.get("direction"),
        severity=str(candidate.get("severity") or "info"),
        title=str(candidate.get("title") or "")[:200],
        body=(str(candidate["body"])[:500] if candidate.get("body") else None),
        payload_json=json.dumps(dict(payload), sort_keys=True, default=str),
        dedupe_key=_bounded_dedupe_key(str(candidate["dedupe_key"])),
        user_id=candidate.get("user_id"),
        source_job_id=candidate.get("source_job_id"),
        occurred_at=occurred,
    )
    try:
        with db.begin_nested():
            db.add(event)
            db.flush()
    except IntegrityError:
        return None, False
    return event, True


def _emit_candidates(
    db: Any, candidates: list[dict], now: datetime
) -> tuple[int, int, int, list]:
    """Emit with the 60/min circuit-breaker (PLAN §2.5 throttle layer 3).

    Returns the created events alongside the counts so each tick can fan
    out Telegram *after* its own commit succeeds (PLAN §3.3 post-commit):
    :func:`create_event` only flushes inside a savepoint, so dispatching
    here would send alerts for rows a later tick rollback could erase.
    """
    created = duplicates = suppressed = 0
    created_events: list = []
    if NotifierEvent is not None and candidates:
        cutoff = now - timedelta(minutes=1)
        try:
            recent = (
                db.query(NotifierEvent)
                .filter(NotifierEvent.occurred_at >= cutoff)
                .count()
            )
        except Exception:
            recent = 0
    else:
        recent = 0
    for candidate in candidates:
        if recent + created >= MAX_EVENTS_PER_MINUTE:
            suppressed += 1
            continue
        event, ok = create_event(db, candidate)
        if ok:
            created += 1
            created_events.append(event)
        else:
            duplicates += 1
    if suppressed:
        logger.warning(
            "notifier_suppressed_total=%d circuit-breaker at %d events/min",
            suppressed,
            MAX_EVENTS_PER_MINUTE,
        )
    return created, duplicates, suppressed, created_events


# --------------------------------------------------------------------------- #
# Telegram post-commit fan-out (PLAN §3.3; send gates live in .telegram)
# --------------------------------------------------------------------------- #
def _stored_telegram_opted_in(config_blob: Any, event_type: str) -> bool:
    """Cheap pre-check on a stored ``notifier.prefs`` blob (optimisation only).

    The gate of record is ``api/notifier/telegram.py`` at send time; this
    only avoids an ``_effective_prefs`` load for rows that cannot opt in.
    """
    if not isinstance(config_blob, dict):
        return False
    types = config_blob.get("types")
    pref = types.get(event_type) if isinstance(types, dict) else None
    if not isinstance(pref, dict):
        return False
    if pref.get("enabled") is False or pref.get("telegram") is not True:
        return False
    chat_ref = config_blob.get("telegram_chat_ref")
    return (
        isinstance(chat_ref, str)
        and bool(chat_ref.strip())
        and not chat_ref.startswith("••••")
    )


def _event_payload_dict(event: Any) -> dict:
    """Parsed event payload (DB rows store JSON text in ``payload_json``)."""
    if isinstance(event, Mapping):
        raw = event.get("payload")
        if isinstance(raw, Mapping):
            return dict(raw)
        raw = event.get("payload_json")
    else:
        raw = getattr(event, "payload_json", None)
        if raw is None:
            raw = getattr(event, "payload", None)
    if isinstance(raw, Mapping):
        return dict(raw)
    if isinstance(raw, str) and raw.strip():
        try:
            parsed = json.loads(raw)
        except (TypeError, ValueError):
            return {}
        return parsed if isinstance(parsed, dict) else {}
    return {}


def _telegram_recipients(db: Any, event: Any) -> list[tuple[Any, dict]]:
    """``(user_id, effective_prefs)`` pairs that may receive ``event``.

    Enumeration only: global events (``user_id IS NULL``) go to users with
    a ``notifier.prefs`` row; user-scoped events go to their owner alone.
    Authoritative prefs come from ``router._effective_prefs`` (catalog
    defaults overlaid with the stored blob, router.py:306) — never a
    second defaults copy here. Severity is pre-filtered at the channel
    floor (``max(per-type, high)``, telegram.py) so below-high events cost
    no prefs queries at all; ``.telegram`` re-gates every pair regardless.
    """
    from api.notifier.router import PREFS_SCOPE, _effective_prefs
    from api.notifier.telegram import DEFAULT_TELEGRAM_MIN_SEVERITY, SEVERITY_RANK
    from db.models import UserSavedConfig

    event_type = getattr(event, "event_type", None)
    if not event_type:
        return []
    channel_floor = SEVERITY_RANK[DEFAULT_TELEGRAM_MIN_SEVERITY]
    severity_rank = SEVERITY_RANK.get(
        str(getattr(event, "severity", None) or "info").lower(), -1
    )
    if severity_rank < channel_floor:
        return []

    owner_id = getattr(event, "user_id", None)
    if owner_id is not None:
        # BACKEND §2.6.3 watch branch (before the per-type checks): an
        # explicit per-user rule implies enabled, so per-type prefs never
        # gate its rows. The rule flag and severity_floor are read from the
        # event payload (snapshotted at emit), never reloaded from the rule
        # at fan-out, and the high channel floor is kept:
        # recipient = owner iff payload.telegram is True and
        # rank(severity) >= max(rank(payload severity_floor or info),
        # rank(high)) and the owner's telegram_chat_ref resolves. The
        # synthetic pref below lets telegram.py re-gate as defence in depth.
        payload = _event_payload_dict(event)
        if payload.get("watch") is True:
            telegram_flag = payload.get("telegram")
            if telegram_flag is None:
                rule_summary = payload.get("watch_rule")
                if isinstance(rule_summary, Mapping):
                    telegram_flag = rule_summary.get("telegram")
            if telegram_flag is not True:
                return []
            floor_name = payload.get("severity_floor")
            floor_name = (
                str(floor_name).strip().lower()
                if isinstance(floor_name, str) and str(floor_name).strip().lower() in SEVERITY_RANK
                else "info"
            )
            if severity_rank < max(SEVERITY_RANK[floor_name], channel_floor):
                return []
            effective = _effective_prefs(db, owner_id)
            chat_ref = effective.get("telegram_chat_ref")
            if (
                not isinstance(chat_ref, str)
                or not chat_ref.strip()
                or chat_ref.startswith("••••")
            ):
                return []
            synthetic = {
                "types": {
                    str(event_type): {
                        "enabled": True,
                        "telegram": True,
                        "min_severity": floor_name,
                    }
                },
                "telegram_chat_ref": chat_ref,
            }
            return [(owner_id, synthetic)]
        candidate_ids = [owner_id]
    else:
        rows = (
            db.query(UserSavedConfig)
            .filter(
                UserSavedConfig.scope == PREFS_SCOPE,
                UserSavedConfig.name == "",
            )
            .all()
        )
        candidate_ids = [
            row.user_id
            for row in rows
            if _stored_telegram_opted_in(getattr(row, "config", None), str(event_type))
        ]

    recipients: list[tuple[Any, dict]] = []
    for user_id in candidate_ids:
        effective = _effective_prefs(db, user_id)
        type_pref = (effective.get("types") or {}).get(str(event_type))
        if not isinstance(type_pref, dict):
            continue
        if type_pref.get("enabled") is False or type_pref.get("telegram") is not True:
            continue
        per_type_floor = SEVERITY_RANK.get(
            str(type_pref.get("min_severity") or "info").lower(), channel_floor
        )
        if severity_rank < max(per_type_floor, channel_floor):
            continue
        chat_ref = effective.get("telegram_chat_ref")
        if (
            not isinstance(chat_ref, str)
            or not chat_ref.strip()
            or chat_ref.startswith("••••")
        ):
            continue
        recipients.append((user_id, effective))
    return recipients


def _fanout_telegram_after_commit(db: Any, created_events: Any) -> None:
    """Dispatch post-commit Telegram fan-out; never raises into the tick.

    Each tick calls this only after its ``db.commit()`` has succeeded.
    ``.telegram`` never raises per recipient; the per-event guard here
    additionally isolates enumeration/import failures (PLAN §2.6 failure
    isolation, §3.3 best-effort) so fan-out can never fail a detector tick.
    Chat refs are never logged here (telegram.py owns send logging).
    """
    if not created_events:
        return
    try:
        from api.notifier.telegram import fanout_telegram
    except Exception:  # noqa: BLE001 - a broken fan-out lane must not fail ticks
        logger.warning("notifier telegram fanout unavailable post-commit", exc_info=True)
        return
    for event in created_events:
        try:
            recipients = _telegram_recipients(db, event)
            if not recipients:
                continue
            results = fanout_telegram(recipients, event)
            sent = sum(1 for result in results if result.status == "sent")
            errors = sum(1 for result in results if result.status == "error")
            if sent or errors:
                logger.info(
                    "notifier telegram fanout post-commit event_type=%s recipients=%d sent=%d errors=%d",
                    getattr(event, "event_type", None),
                    len(results),
                    sent,
                    errors,
                )
        except Exception:  # noqa: BLE001 - isolate one event, keep fanning out
            logger.warning("notifier telegram fanout failed post-commit", exc_info=True)


def _publish_sse_after_commit(created_events: Any) -> None:
    """Push freshly committed events to live SSE connections; never raises.

    Same post-commit rule as the Telegram fan-out: ``create_event`` only
    flushes inside a savepoint, so publishing happens here, after each
    tick's ``db.commit()``, for created rows only (never duplicates).
    ``.stream.publish_created`` is a no-op when the SSE gate is off or
    nobody is subscribed, and filters per connection by that
    connection's prefs snapshot + user scope. The dict carries an
    internal ``user_id`` for scoping (stripped from the wire frame);
    building it reuses ``router._event_dict`` so the SSE payload can
    never drift from the ``/events`` shape.
    """
    if not created_events:
        return
    try:
        from api.notifier.router import _event_dict
        from api.notifier.stream import publish_created

        event_dicts: list[dict] = []
        for event in created_events:
            try:
                data = _event_dict(event, None)
                data["user_id"] = getattr(event, "user_id", None)
                event_dicts.append(data)
            except Exception:  # noqa: BLE001 - one bad row must not block the rest
                logger.warning("notifier SSE publish skipped one event", exc_info=True)
        publish_created(event_dicts)
    except Exception:  # noqa: BLE001 - SSE must never fail a tick
        logger.warning("notifier SSE publish failed post-commit", exc_info=True)


# --------------------------------------------------------------------------- #
# Input loaders (in-process; no HTTP self-calls)
# --------------------------------------------------------------------------- #
def _default_snapshot(universe: str, limit: int) -> dict:
    from api.market_screen.snapshot import MAX_LIMIT, build_snapshot

    return build_snapshot(universe, MAX_LIMIT if limit is None else limit)


_WEEK52_CACHE: dict[str, Any] = {"rows": None, "date": None, "at": 0.0}


def _cached_week52_refs(now: datetime) -> dict:
    today = _now_ist(now).date().isoformat()
    mono = time.monotonic()
    if (
        _WEEK52_CACHE["rows"] is not None
        and _WEEK52_CACHE["date"] == today
        and mono - float(_WEEK52_CACHE["at"]) < WEEK52_REF_TTL_SEC
    ):
        return _WEEK52_CACHE["rows"]
    try:
        from api.levels_api.service import load_week52_bulk

        bulk = load_week52_bulk() or {}
        rows = bulk.get("rows") if isinstance(bulk, Mapping) else {}
    except Exception:
        logger.warning("notifier 52W reference load failed; detector no-ops", exc_info=True)
        rows = {}
    if not isinstance(rows, Mapping):
        rows = {}
    _WEEK52_CACHE.update({"rows": dict(rows), "date": today, "at": mono})
    return _WEEK52_CACHE["rows"]


def _resolve_week52_refs(
    now: datetime,
    week52_refs: Optional[Mapping[str, Any]],
    week52_bulk_fn: Optional[Callable[[], Any]],
) -> dict:
    if week52_refs is not None:
        return dict(week52_refs)
    if week52_bulk_fn is not None:
        bulk = week52_bulk_fn() or {}
        rows = bulk.get("rows") if isinstance(bulk, Mapping) else bulk
        return dict(rows) if isinstance(rows, Mapping) else {}
    return _cached_week52_refs(now)


# --- Watchlist rules (BACKEND §2.1 loader, §2.3 clone layer, §2.5 dedupe) ----
# Loader output is grouped by (market, symbol): ``{(market, symbol): [entry]}``
# entry is a normalised dict ``{user_id, item_id, symbol, market, alert_id,
# kind, params (effective), cooldown_sec (effective), severity_floor,
# telegram, fingerprint}``. Bounds/fingerprints come from the
# ``watch_rules`` registry (single source); this module only re-applies the
# loader-level rules the registry leaves to it: disabled alerts drop,
# unsupported-market items drop (india + usa admit), and the global
# 5,000-evaluated-per-tick deterministic truncation.


def bust_watch_cache() -> None:
    """Drop the in-process watchlist cache (dedicated PUT + test isolation)."""
    _WATCH_CACHE.update(
        {
            "grouped": None,
            "at": 0.0,
            "bind": None,
            "failed_at": None,
            "failure_logged": False,
            "last_load_failed": False,
            "missing_fn_logged": set(),
        }
    )


def _watch_cache_bind(db: Any) -> Any:
    try:
        return db.get_bind()
    except Exception:  # noqa: BLE001 - fake sessions in tests carry no bind
        return getattr(db, "bind", None)


def _watch_finite(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _watch_fingerprint(kind: str, effective_params: Mapping[str, Any]) -> str:
    canonical = json.dumps(
        {"kind": kind, "params": dict(effective_params)},
        sort_keys=True,
        separators=(",", ":"),
        default=str,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]


def _watch_sort_key(entry: Mapping[str, Any]) -> tuple:
    uid = entry.get("user_id")
    if isinstance(uid, int) and not isinstance(uid, bool):
        uid_key: tuple = (0, uid, "")
    else:
        uid_key = (1, 0, str(uid or ""))
    return (uid_key, str(entry.get("item_id") or ""), str(entry.get("alert_id") or ""))


def _watch_effective_params(
    kind: str, params: Mapping[str, Any]
) -> Optional[dict[str, Any]]:
    """Effective (defaults-filled) params per kind, or ``None`` if invalid.

    Mirrors the ``watch_rules`` bounds (the registry re-validates DB blobs
    upstream in :func:`load_watch_items`; this is the same gate for entries
    injected straight into a tick).
    """
    if kind in _WATCH_PRICE_KINDS:
        threshold = _watch_finite(params.get("threshold"))
        hysteresis = _watch_finite(params.get("hysteresis_pct", 0.0))
        if threshold is None or threshold <= 0:
            return None
        if hysteresis is None or hysteresis < 0 or hysteresis > 50:
            return None
        return {"threshold": threshold, "hysteresis_pct": hysteresis}
    if kind in _WATCH_PCT_KINDS:
        raw_threshold = params.get("threshold_pct")
        if raw_threshold is None:
            threshold_pct = PRICE_MOVE_5M_PCT if kind == "pct_move_5m" else PRICE_MOVE_DAY_PCT
        else:
            threshold_pct = _watch_finite(raw_threshold)
            if threshold_pct is None or threshold_pct < 0.1 or threshold_pct > 50:
                return None
        raw_direction = str(params.get("direction") or "any").strip().lower()
        direction = {
            "any": "any",
            "both": "any",
            "up": "up",
            "bullish": "up",
            "down": "down",
            "bearish": "down",
        }.get(raw_direction)
        if direction is None:
            return None
        return {"threshold_pct": float(threshold_pct), "direction": direction}
    if kind in _WATCH_SMA_KINDS:
        raw_period = _watch_finite(params.get("period", 20))
        if raw_period is None or raw_period != int(raw_period) or not (2 <= raw_period <= 200):
            return None
        timeframe = str(params.get("timeframe") or "1D").strip()
        if timeframe != "1D":  # Phase A admits the daily timeframe only; period {20,50,200}@1D enforced upstream in watch_rules; detector fails closed on missing sma{period}.
            return None
        raw_direction = str(params.get("direction") or "").strip().lower()
        direction = {"above": "above", "up": "above", "below": "below", "down": "below"}.get(
            raw_direction
        )
        if direction is None:
            return None
        hysteresis = _watch_finite(params.get("hysteresis_pct", 0.1))
        if hysteresis is None or hysteresis < 0 or hysteresis > 2:
            return None
        return {
            "period": int(raw_period),
            "timeframe": timeframe,
            "direction": direction,
            "hysteresis_pct": hysteresis,
        }
    return None


def _normalise_watch_alert(
    raw_alert: Any,
    *,
    user_id: Any,
    item_id: str,
    symbol: str,
    market: str,
) -> Optional[dict[str, Any]]:
    """One tolerant alert -> normalised loader entry (``None`` = drop it)."""
    if user_id is None or not isinstance(raw_alert, Mapping):
        return None
    alert_id = str(
        raw_alert.get("id") or raw_alert.get("alert_id") or ""
    ).strip()
    if not alert_id or len(alert_id) > 36:
        return None
    raw_kind = str(raw_alert.get("kind") or "").strip().lower()
    kind = _WATCH_KIND_ALIASES.get(raw_kind, raw_kind)
    if (
        kind not in _WATCH_PRICE_KINDS
        and kind not in _WATCH_PCT_KINDS
        and kind not in _WATCH_SMA_KINDS
    ):
        return None
    if raw_alert.get("enabled") is False:
        return None
    raw_cooldown = raw_alert.get("cooldown_sec")
    if raw_cooldown is None:
        cooldown_sec = (
            PRICE_MOVE_COOLDOWN_SEC if kind in _WATCH_PCT_KINDS else 900
        )
    else:
        cooldown_value = _watch_finite(raw_cooldown)
        if (
            cooldown_value is None
            or cooldown_value != int(cooldown_value)
            or not (60 <= cooldown_value <= 86400)
        ):
            return None
        cooldown_sec = int(cooldown_value)
    floor_raw = (
        raw_alert["severity_floor"]
        if "severity_floor" in raw_alert
        else raw_alert.get("severity")
    )
    if floor_raw is None:
        severity_floor = None
    elif isinstance(floor_raw, str) and floor_raw.strip().lower() in _WATCH_SEVERITY_RANK:
        severity_floor = floor_raw.strip().lower()
    else:
        return None
    telegram_raw = raw_alert.get("telegram", False)
    if not isinstance(telegram_raw, bool):
        return None
    params_raw = raw_alert.get("params")
    params: dict[str, Any] = dict(params_raw) if isinstance(params_raw, Mapping) else {}
    if params_raw is not None and not isinstance(params_raw, Mapping):
        return None
    # Flat param spellings fold into params (watch_rules alias idiom).
    for key in ("threshold", "threshold_pct", "hysteresis_pct", "direction", "timeframe", "period"):
        if key in raw_alert and key not in params:
            params[key] = raw_alert[key]
    effective = _watch_effective_params(kind, params)
    if effective is None:
        return None
    return {
        "user_id": user_id,
        "item_id": str(item_id or ""),
        "symbol": symbol,
        "market": market,
        "alert_id": alert_id,
        "kind": kind,
        "params": effective,
        "cooldown_sec": int(cooldown_sec),
        "severity_floor": severity_floor,
        "telegram": telegram_raw,
        "fingerprint": _watch_fingerprint(kind, effective),
    }


def _normalise_watch_entry(entry: Any, symbol_hint: Optional[str]) -> Optional[dict]:
    """Accept loader entries, ``(uid, item, alert)`` triples, or flat alerts."""
    user_id: Any = None
    item: Mapping[str, Any] = {}
    alert_raw: Any = None
    item_id = ""
    symbol_raw: Any = symbol_hint
    market_raw: Any = "india"
    try:
        if isinstance(entry, (tuple, list)) and len(entry) == 3:
            user_id, item, alert_raw = entry
            if isinstance(item, Mapping):
                item_id = str(item.get("id") or "")
                symbol_raw = symbol_raw or item.get("symbol")
                market_raw = item.get("market") or market_raw
        elif isinstance(entry, Mapping):
            user_id = entry.get("user_id")
            raw_item = entry.get("item")
            if isinstance(raw_item, Mapping):
                item = raw_item
                item_id = str(raw_item.get("id") or "")
                symbol_raw = symbol_raw or raw_item.get("symbol")
                market_raw = raw_item.get("market") or market_raw
            item_id = str(entry.get("item_id") or item_id)
            symbol_raw = entry.get("symbol") or symbol_raw
            market_raw = entry.get("market") or market_raw
            alert_raw = entry.get("alert") if isinstance(entry.get("alert"), Mapping) else entry
            if user_id is None and isinstance(alert_raw, Mapping):
                user_id = alert_raw.get("user_id")
        elif entry is not None and hasattr(entry, "alert"):
            user_id = getattr(entry, "user_id", None)
            raw_item = getattr(entry, "item", None)
            if isinstance(raw_item, Mapping):
                item = raw_item
                item_id = str(raw_item.get("id") or "")
                symbol_raw = symbol_raw or raw_item.get("symbol")
                market_raw = raw_item.get("market") or market_raw
            alert_raw = getattr(entry, "alert")
        else:
            return None
    except Exception:  # noqa: BLE001 - one bad entry never sinks the limb
        return None
    symbol = str(symbol_raw or "").strip().upper()
    if not _WATCH_SYMBOL_RE.fullmatch(symbol):
        return None
    market = _canonical_watch_market(market_raw)
    if market not in _WATCH_SUPPORTED_MARKETS:
        return None
    return _normalise_watch_alert(
        alert_raw, user_id=user_id, item_id=item_id, symbol=symbol, market=market
    )


def _normalise_watch_grouped(raw: Any) -> dict[tuple[str, str], list[dict]]:
    """Grouped-by-(market, symbol) mapping (or flat list) -> normalised entries."""
    grouped: dict[tuple[str, str], list[dict]] = {}
    if raw is None:
        return grouped
    pairs: list[tuple[Any, Any]] = []
    if isinstance(raw, Mapping):
        pairs = list(raw.items())
    elif isinstance(raw, (list, tuple, set)):
        pairs = [(None, list(raw))]
    else:
        return grouped
    for symbol_hint, entries in pairs:
        hint = (
            str(symbol_hint).strip().upper()
            if isinstance(symbol_hint, str) and str(symbol_hint).strip()
            else None
        )
        if isinstance(entries, Mapping) or (
            entries is not None and hasattr(entries, "alert")
        ):
            entries_iter = [entries]
        elif isinstance(entries, (list, tuple, set)):
            entries_iter = list(entries)
        else:
            continue
        for entry in entries_iter:
            normalised = _normalise_watch_entry(entry, hint)
            if normalised is not None:
                grouped.setdefault(
                    (normalised["market"], normalised["symbol"]), []
                ).append(normalised)
    return grouped


def load_watch_items(
    db: Any, now: Optional[datetime] = None
) -> dict[tuple[str, str], list[dict]]:
    """All users' ``notifier.watchlist`` rules, grouped by (market, symbol).

    One indexed sweep over the ``user_saved_configs`` default slots, parsed
    tolerantly through the ``watch_rules`` normaliser (wrong version /
    non-dict blobs contribute zero rules; bad items/alerts drop alone).
    Cached in-process for ``WATCHLIST_TTL_SEC`` (60 s, week-52 idiom);
    :func:`bust_watch_cache` is the dedicated-PUT bust. On any load failure
    the limb is skipped (empty grouping, log-once) and retried after the
    TTL — a broken watchlist must never fail the global tick.
    """
    _now_ist(now)  # signature parity with the week-52 loader; TTL is monotonic
    mono = time.monotonic()
    bind = _watch_cache_bind(db)
    cached_bind = _WATCH_CACHE.get("bind")
    same_bind = bind is None or cached_bind is None or bind is cached_bind
    if (
        same_bind
        and _WATCH_CACHE["grouped"] is not None
        and mono - float(_WATCH_CACHE["at"]) < WATCHLIST_TTL_SEC
    ):
        _WATCH_CACHE["last_load_failed"] = False
        return _WATCH_CACHE["grouped"]
    failed_at = _WATCH_CACHE.get("failed_at")
    if (
        same_bind
        and failed_at is not None
        and mono - float(failed_at) < WATCHLIST_TTL_SEC
    ):
        _WATCH_CACHE["last_load_failed"] = True
        return {}
    try:
        from api.notifier.watch_rules import normalise_watchlist_payload
        from db.models import UserSavedConfig

        rows = (
            db.query(UserSavedConfig)
            .filter(
                UserSavedConfig.scope == WATCHLIST_SCOPE,
                UserSavedConfig.name == "",
            )
            .all()
        )
    except Exception:
        if not _WATCH_CACHE["failure_logged"]:
            _WATCH_CACHE["failure_logged"] = True
            logger.warning(
                "notifier watchlist load failed; skipping watch limb", exc_info=True
            )
        _WATCH_CACHE.update({"failed_at": mono, "bind": bind, "last_load_failed": True})
        return {}

    counts: dict[str, int] = {}
    entries: list[dict] = []
    for row in rows:
        if getattr(row, "version", WATCHLIST_VERSION) != WATCHLIST_VERSION:
            counts["bad_version"] = counts.get("bad_version", 0) + 1
            continue
        try:
            normalised = normalise_watchlist_payload(getattr(row, "config", None))
        except Exception:  # noqa: BLE001 - one corrupt blob contributes zero rules
            counts["bad_blob"] = counts.get("bad_blob", 0) + 1
            continue
        for item in normalised.get("items") or []:
            if not isinstance(item, Mapping):
                counts["bad_item"] = counts.get("bad_item", 0) + 1
                continue
            market = _canonical_watch_market(item.get("market"))
            if market not in _WATCH_SUPPORTED_MARKETS:
                counts["unsupported_market"] = counts.get("unsupported_market", 0) + 1
                continue
            symbol = str(item.get("symbol") or "").strip().upper()
            for alert in item.get("alerts") or []:
                if isinstance(alert, Mapping) and alert.get("enabled") is False:
                    counts["disabled"] = counts.get("disabled", 0) + 1
                    continue
                entry = _normalise_watch_alert(
                    alert,
                    user_id=getattr(row, "user_id", None),
                    item_id=str(item.get("id") or ""),
                    symbol=symbol,
                    market=market,
                )
                if entry is None:
                    counts["invalid_alert"] = counts.get("invalid_alert", 0) + 1
                    continue
                entries.append(entry)

    # Deterministic global truncation (BACKEND §1.4): sort, then cap.
    entries.sort(key=_watch_sort_key)
    cap = WATCH_MAX_EVALUATED_PER_TICK
    if cap > 0 and len(entries) > cap:
        counts["truncated_evaluated"] = len(entries) - cap
        entries = entries[:cap]
        logger.warning(
            "notifier watchlist truncated evaluated=%d dropped=%d",
            cap,
            counts["truncated_evaluated"],
        )
    if counts:
        logger.warning("notifier watchlist load dropped counts=%s", counts)

    grouped: dict[tuple[str, str], list[dict]] = {}
    for entry in entries:
        grouped.setdefault((entry["market"], entry["symbol"]), []).append(entry)
    _WATCH_CACHE.update(
        {
            "grouped": grouped,
            "at": mono,
            "bind": bind,
            "failed_at": None,
            "failure_logged": False,
            "last_load_failed": False,
        }
    )
    return grouped


def _resolve_watch_grouped(
    db: Any,
    now: datetime,
    watch_items: Optional[Any],
    watch_load_fn: Optional[Callable[..., Any]],
) -> tuple[dict[tuple[str, str], list[dict]], bool]:
    """Resolve + normalise the tick's watch rules; ``(grouped, load_failed)``."""
    try:
        if watch_items is not None:
            raw = watch_items
        elif watch_load_fn is not None:
            import inspect as _inspect

            try:
                params = _inspect.signature(watch_load_fn).parameters.values()
                arity = sum(
                    1
                    for p in params
                    if p.kind
                    in (_inspect.Parameter.POSITIONAL_ONLY, _inspect.Parameter.POSITIONAL_OR_KEYWORD)
                )
                has_var = any(
                    p.kind is _inspect.Parameter.VAR_POSITIONAL for p in params
                )
            except (TypeError, ValueError):
                arity, has_var = 2, False
            raw = watch_load_fn(db, now) if (has_var or arity >= 2) else watch_load_fn(db)
        else:
            # The prod loader swallows its own failures into {}; the
            # last-load-failed flag is how this tick still reports it.
            _WATCH_CACHE["last_load_failed"] = False
            raw = load_watch_items(db, now)
            if _WATCH_CACHE.get("last_load_failed"):
                return {}, True
    except Exception:
        logger.warning(
            "notifier watchlist load failed; skipping watch limb", exc_info=True
        )
        return {}, True
    return _normalise_watch_grouped(raw), False


def _watch_row_price(row: Mapping[str, Any]) -> Optional[float]:
    for key in ("close", "last", "last_close"):
        value = _watch_finite(row.get(key))
        if value is not None and value > 0:
            return value
    return None


def _watch_state_emit_count(state: Any) -> int:
    if not isinstance(state, Mapping):
        return 0
    raw = state.get("emit_count")
    return raw if isinstance(raw, int) and not isinstance(raw, bool) and raw >= 0 else 0


def _watch_fingerprint_mismatch(state: Any, fingerprint: str) -> bool:
    if not isinstance(state, Mapping):
        return False
    stored = state.get("watch_fingerprint")
    return isinstance(stored, str) and stored != fingerprint


def _near_watch_price_move(row: Mapping[str, Any], kind: str, threshold_pct: float) -> bool:
    """Pct seed-persistence guard (``_near_price_move`` at rule thresholds)."""
    key = "change_5m" if kind == "pct_move_5m" else "change"
    value = _watch_finite(row.get(key))
    return (
        value is not None
        and abs(value) >= threshold_pct * PRICE_MOVE_RETREAT_FRACTION
    )


def _watch_rule_for_detector(entry: Mapping[str, Any], universe_key: str) -> dict:
    """Rule dict for the W3 pure fns (flat fields + nested effective params)."""
    rule = {
        "id": entry["alert_id"],
        "alert_id": entry["alert_id"],
        "kind": entry["kind"],
        "symbol": entry["symbol"],
        "market": entry.get("market") or "india",
        "enabled": True,
        "cooldown_sec": entry["cooldown_sec"],
        "severity_floor": entry.get("severity_floor"),
        "telegram": entry["telegram"] is True,
        "universe": universe_key,
        "params": dict(entry["params"]),
    }
    rule.update(dict(entry["params"]))
    return rule


def _log_watch_fn_missing(kind: str) -> None:
    logged = _WATCH_CACHE.setdefault("missing_fn_logged", set())
    if kind not in logged:
        logged.add(kind)
        logger.warning(
            "notifier watch detector unavailable kind=%s; skipping watch alerts of this kind",
            kind,
        )


def _stamp_watch_candidate(
    cand: Mapping[str, Any], entry: Mapping[str, Any], dedupe_key: str, now: datetime
) -> dict:
    """Clone-layer stamp (BACKEND §2.3): user scope + payload evidence."""
    out = dict(cand)
    out["user_id"] = entry["user_id"]
    out["dedupe_key"] = dedupe_key
    payload = dict(out.get("payload")) if isinstance(out.get("payload"), Mapping) else {}
    payload["watch"] = True
    payload["watch_rule_id"] = entry["alert_id"]
    payload["kind"] = entry["kind"]
    payload["telegram"] = entry["telegram"] is True
    payload["severity_floor"] = entry.get("severity_floor")
    out["payload"] = payload
    if not out.get("symbol"):
        out["symbol"] = entry["symbol"]
    if not out.get("entity_id"):
        out["entity_id"] = entry["symbol"]
    if not out.get("entity_kind"):
        out["entity_kind"] = "symbol"
    if not out.get("occurred_at"):
        out["occurred_at"] = now
    return out


def _below_watch_floor(severity: Any, floor: Optional[str]) -> bool:
    if not floor:
        return False
    rank = _WATCH_SEVERITY_RANK.get(str(severity or "").strip().lower(), -1)
    return rank < _WATCH_SEVERITY_RANK[floor]


def _evaluate_watch_alert(
    store: DetectorStateStore,
    entry: Mapping[str, Any],
    row: Mapping[str, Any],
    symbol: str,
    now_ist: datetime,
    expires: datetime,
    *,
    universe_key: str,
    price_fn: Optional[Callable[..., Any]],
    pct_fn: Optional[Callable[..., Any]],
    sma_fn: Optional[Callable[..., Any]],
) -> list[dict]:
    """Evaluate one watch alert against one snapshot row (BACKEND §2.3 clone).

    The W3 pure fn owns side/cooldown/emit-count semantics and fingerprint
    reseeding on its native fields; the service owns the state key, the
    canonical-params fingerprint (reseed across detector generations),
    emit-count monotonicity across reseeds, the severity-floor/direction
    clone gates, the stored dedupe rewrite, and payload stamping.
    """
    kind = str(entry["kind"])
    uid = entry["user_id"]
    alert_id = str(entry["alert_id"])
    fingerprint = str(entry["fingerprint"])
    floor = entry.get("severity_floor")
    rule = _watch_rule_for_detector(entry, universe_key)

    if kind in _WATCH_PRICE_KINDS or kind in _WATCH_SMA_KINDS:
        if kind in _WATCH_PRICE_KINDS and _watch_row_price(row) is None:
            return []  # no usable price: skip without advancing state
        fn = price_fn if kind in _WATCH_PRICE_KINDS else sma_fn
        if fn is None:
            _log_watch_fn_missing(kind)
            return []
        suffix = "price_cross" if kind in _WATCH_PRICE_KINDS else "sma_cross"
        key = f"watch:{uid}:{alert_id}:{suffix}"
        prev = store.get(key)
        prev_emit = _watch_state_emit_count(prev)
        detector_prev = None if _watch_fingerprint_mismatch(prev, fingerprint) else prev
        new_state, found = fn(detector_prev, row, rule, now_ist)
        if not isinstance(new_state, Mapping) or not new_state:
            return []
        found_list = (
            [found] if isinstance(found, Mapping) else list(found or [])
        )
        stem = "pcross" if kind in _WATCH_PRICE_KINDS else "smacross"
        service_emit = prev_emit
        out: list[dict] = []
        for cand in found_list:
            if not isinstance(cand, Mapping):
                continue
            if _below_watch_floor(cand.get("severity"), floor):
                continue  # consumed: detector state advances, no row
            service_emit += 1
            clone = _stamp_watch_candidate(
                cand, entry, f"watch:{uid}:{alert_id}:{stem}:{service_emit}", now_ist
            )
            clone["payload"]["emit_count"] = service_emit
            out.append(clone)
        state_to_put = dict(new_state)
        state_to_put["watch_fingerprint"] = fingerprint
        # Monotonic across reseeds: a detector seed resets its counter to 0,
        # which would reuse a stored dedupe key on the next genuine cross.
        state_to_put["emit_count"] = service_emit
        store.put(key, state_to_put, expires_at=expires)
        return out

    # pct_move_5m / pct_move_day: threaded detect_price_move via W3 wrapper.
    if pct_fn is None:
        _log_watch_fn_missing(kind)
        return []
    key = f"symbol:{symbol}:watch:{uid}:{alert_id}"
    prev = store.get(key)
    detector_prev = None if _watch_fingerprint_mismatch(prev, fingerprint) else prev
    new_state, found = pct_fn(detector_prev, row, rule, now_ist)
    if not isinstance(new_state, Mapping) or not new_state:
        return []
    found_list = [found] if isinstance(found, Mapping) else list(found or [])
    threshold_pct = float(entry["params"]["threshold_pct"])
    direction_param = entry["params"].get("direction", "any")
    expected_trigger = "5m" if kind == "pct_move_5m" else "day"
    global_threshold = PRICE_MOVE_5M_PCT if kind == "pct_move_5m" else PRICE_MOVE_DAY_PCT
    out = []
    for cand in found_list:
        if not isinstance(cand, Mapping):
            continue
        cand_payload = cand.get("payload") if isinstance(cand.get("payload"), Mapping) else {}
        trigger = cand_payload.get("trigger_kind") if cand_payload else None
        if trigger is not None and trigger != expected_trigger:
            continue  # belt-and-braces: wrong leg for this alert
        cand_direction = str(cand.get("direction") or "")
        if direction_param == "up" and cand_direction != "bullish":
            continue
        if direction_param == "down" and cand_direction != "bearish":
            continue
        if _below_watch_floor(cand.get("severity"), floor):
            continue
        provisional = str(cand.get("dedupe_key") or "")
        tail = provisional.rsplit(":", 1)[-1]
        bucket = int(tail) if tail.isdigit() else int(now_ist.timestamp()) // 300
        clone = _stamp_watch_candidate(
            cand,
            entry,
            f"watch:{uid}:move:{symbol}:{cand_direction}:{bucket}",
            now_ist,
        )
        clone["payload"]["threshold"] = threshold_pct
        clone["payload"]["threshold_pct"] = threshold_pct
        clone["payload"]["global_threshold_pct"] = global_threshold
        out.append(clone)
    if prev is not None or found_list or _near_watch_price_move(row, kind, threshold_pct):
        state_to_put = dict(new_state)
        state_to_put["watch_fingerprint"] = fingerprint
        store.put(key, state_to_put, expires_at=expires)
    return out


# --- S/R (#9/#10) level books: session-scoped cache, week52 idiom above ------
# ``market_feed.snapshots.load_level_snapshot(symbol, timeframe="1D")``
# (snapshots.py:18) returns the precomputed projected payload dict (with a
# ``levels`` list), or ``None`` on a missing row *or any read failure* — the
# loader swallows its own errors, so ``None`` here means "no snapshot".
_SR_BOOK_CACHE: dict[str, Any] = {
    "date": None,
    "books": {},
    "missing_at": {},
    "logged_missing": set(),
}


def _default_sr_level_fn(symbol: str, timeframe: str) -> Any:
    from market_feed.snapshots import load_level_snapshot

    return load_level_snapshot(symbol, timeframe)


def _sr_levels_from_book(book: Any) -> Optional[list]:
    """Projected levels list from a loader payload (or bare list in tests)."""
    if book is None:
        return None
    if isinstance(book, list):
        return book
    if isinstance(book, Mapping):
        levels = book.get("levels")
        return levels if isinstance(levels, list) else []
    return None


def _cached_sr_levels(
    symbol: str,
    now: datetime,
    level_fn: Optional[Callable[[str, str], Any]] = None,
) -> Optional[list]:
    """Load-once-per-session level book; ``None`` = skip S/R for the symbol.

    Mirrors :func:`_cached_week52_refs` (date-keyed dict cache): an IST date
    rollover resets everything. A present book is cached for the session; a
    missing book retries at most once per ``SR_BOOK_CACHE_TTL_SEC`` and logs
    once per session.
    """
    today = _now_ist(now).date().isoformat()
    if _SR_BOOK_CACHE["date"] != today:
        _SR_BOOK_CACHE.update(
            {"date": today, "books": {}, "missing_at": {}, "logged_missing": set()}
        )
    books = _SR_BOOK_CACHE["books"]
    if symbol in books:
        return books[symbol]
    mono = time.monotonic()
    missing_at = _SR_BOOK_CACHE["missing_at"]
    last_miss = missing_at.get(symbol)
    if last_miss is not None and mono - float(last_miss) < SR_BOOK_CACHE_TTL_SEC:
        return None
    fn = level_fn or _default_sr_level_fn
    try:
        payload = fn(symbol, SR_TIMEFRAME)
    except Exception:
        logger.warning("notifier SR level load failed symbol=%s", symbol, exc_info=True)
        payload = None
    levels = _sr_levels_from_book(payload)
    if levels is None:
        missing_at[symbol] = mono
        if symbol not in _SR_BOOK_CACHE["logged_missing"]:
            _SR_BOOK_CACHE["logged_missing"].add(symbol)
            logger.warning(
                "notifier SR level book missing symbol=%s timeframe=%s; "
                "skipping S/R this session",
                symbol,
                SR_TIMEFRAME,
            )
        return None
    books[symbol] = levels
    missing_at.pop(symbol, None)
    return levels


def _resolve_sr_levels(
    symbol: str,
    *,
    now: datetime,
    sr_books: Optional[Mapping[str, Any]],
    sr_level_fn: Optional[Callable[[str, str], Any]],
) -> Optional[list]:
    """Injected ``sr_books`` (tests) bypass the cache; else cached loader."""
    if sr_books is not None:
        if not isinstance(sr_books, Mapping):
            return None
        return _sr_levels_from_book(sr_books.get(symbol))
    return _cached_sr_levels(symbol, now, sr_level_fn)


def _sr_allowlist_symbols(explicit: Optional[Iterable[str]] = None) -> list[str]:
    """Operator allowlist: explicit arg, else ``NOTIFIER_SR_SYMBOLS`` env.

    Comma/whitespace separated, upper-cased, de-duplicated in order.
    """
    if explicit is not None:
        raw_items: Iterable[Any] = (
            [p for chunk in explicit for p in str(chunk).replace(",", " ").split()]
            if not isinstance(explicit, str)
            else str(explicit).replace(",", " ").split()
        )
    else:
        raw_items = os.getenv(SR_SYMBOLS_ENV, "").replace(",", " ").split()
    out: list[str] = []
    seen: set[str] = set()
    for item in raw_items:
        sym = str(item or "").strip().upper()
        if sym and sym not in seen:
            seen.add(sym)
            out.append(sym)
    return out


def _sr_resolve_cap(explicit: Optional[int] = None) -> int:
    """Cap precedence: explicit arg > ``NOTIFIER_SR_MAX_SYMBOLS`` env > 300."""
    if explicit is not None:
        try:
            value = int(explicit)
        except (TypeError, ValueError):
            value = 0
        if value > 0:
            return value
    raw = os.getenv(SR_MAX_SYMBOLS_ENV)
    if raw is not None:
        try:
            value = int(raw)
        except ValueError:
            value = 0
        if value > 0:
            return value
    return SR_MAX_SYMBOLS_PER_SESSION


def _finite_traded(value: Any) -> float:
    if value is None or isinstance(value, bool):
        return 0.0
    try:
        number = float(value)
    except (TypeError, ValueError):
        return 0.0
    return number if math.isfinite(number) else 0.0


def _sr_universe_symbols(
    rows: Any,
    *,
    allowlist: Iterable[str],
    cap: int,
) -> tuple[list[str], int]:
    """R5 order: allowlist first, then F&O rows by ``value_traded`` desc.

    Returns ``(capped_symbols_in_priority_order, dropped_count)``. Ties break
    by symbol for determinism. Duplicate snapshot symbols keep their best
    ``value_traded``.
    """
    allow: list[str] = []
    seen: set[str] = set()
    for item in allowlist or []:
        sym = str(item or "").strip().upper()
        if sym and sym not in seen:
            seen.add(sym)
            allow.append(sym)
    best_traded: dict[str, float] = {}
    for row in rows or []:
        if not isinstance(row, Mapping) or row.get("fno") is not True:
            continue
        sym = str(row.get("symbol") or "").strip().upper()
        if not sym or sym in seen:
            continue
        traded = _finite_traded(row.get("value_traded"))
        if sym not in best_traded or traded > best_traded[sym]:
            best_traded[sym] = traded
    ranked = sorted(best_traded, key=lambda s: (-best_traded[s], s))
    ordered = allow + ranked
    dropped = max(0, len(ordered) - cap)
    return ordered[:cap], dropped


_INDEX_TICKER_MAP = {"^NSEI": "NIFTY", "^NSEBANK": "BANKNIFTY"}
_INDEX_CANONICAL_IDS = frozenset(_INDEX_TICKER_MAP.values())


def _ticker_row_dict(raw: Any) -> Optional[dict]:
    """Dict view of a Mapping row or a TickerItem-shaped object.

    ``get_all_tickers`` returns TickerItem objects on a fresh fetch but
    ``model_dump`` dicts from its cache (market_ticker.py:138-139,190-194),
    so both shapes must read identically here.
    """
    if isinstance(raw, Mapping):
        return dict(raw)
    model_dump = getattr(raw, "model_dump", None)
    if callable(model_dump):
        try:
            dumped = model_dump()
        except Exception:
            return None
        return dict(dumped) if isinstance(dumped, Mapping) else None
    row: dict[str, Any] = {}
    for key in (
        "symbol",
        "index",
        "entity_id",
        "price",
        "close",
        "last",
        "change_percent",
        "change_pct",
        "prev_close",
        "change",
        "source",
        "error",
        "stale",
    ):
        if hasattr(raw, key):
            row[key] = getattr(raw, key)
    return row or None


def _has_usable_index_price(row: Mapping[str, Any]) -> bool:
    for key in ("price", "close", "last", "last_price", "last_close"):
        value = row.get(key)
        if value is None or isinstance(value, bool):
            continue
        try:
            price = float(value)
        except (TypeError, ValueError):
            continue
        if math.isfinite(price) and price > 0:
            return True
    return False


def _normalize_index_rows(index_rows: Any) -> dict[str, dict]:
    """Whitelist + belt filter -> ``{canonical: detector row}``.

    Accepts a canonical-keyed map, a raw ``^NSEI``-keyed ticker map, ticker
    objects, or an iterable of rows. Rows missing an identity or a usable
    price are dropped (the pre-V550 ``market_ticker`` error shape: no
    symbol, no price); non-whitelisted symbols (``GC=F`` etc.) are dropped.
    The pure detector re-validates stale/error/change_percent itself.
    """
    if index_rows is None:
        return {}
    if isinstance(index_rows, Mapping):
        items: list[tuple[Any, Any]] = list(index_rows.items())
    else:
        try:
            items = [(None, row) for row in index_rows]
        except TypeError:
            return {}
    normalized: dict[str, dict] = {}
    for key, raw in items:
        row = _ticker_row_dict(raw)
        if row is None:
            continue
        if not (row.get("index") or row.get("symbol") or row.get("entity_id")) and key:
            row["symbol"] = key
        if not _has_usable_index_price(row):
            continue
        canonical = canonical_index_id(row)
        if canonical is None or canonical not in _INDEX_CANONICAL_IDS:
            continue
        row["index"] = canonical
        normalized[canonical] = row
    return normalized


def _index_rows_from_tickers(tickers: Any) -> dict[str, dict]:
    """Map one ``get_all_tickers()`` result onto detector rows (whitelist only)."""
    return _normalize_index_rows(tickers)


async def _fetch_index_rows() -> dict[str, dict]:
    """One shared-cache ``get_all_tickers()`` await, mapped for the sync tick.

    Local import (snapshot-loader idiom): a patched/raising provider — e.g.
    the pre-V550 ``market_ticker`` KeyError shape — propagates to the loop's
    isolated limb instead of breaking service import.
    """
    from api.market_ticker import get_all_tickers

    return _index_rows_from_tickers(await get_all_tickers())


def _session_state_expires_at(now: datetime) -> datetime:
    """Session-end + ~1 day (PLAN §2.2): midnight two IST days out."""
    ist_now = _now_ist(now)
    day = ist_now.date() + timedelta(days=2)
    return datetime(day.year, day.month, day.day, tzinfo=_IST)


def _last_close_by_symbol_from_rows(rows: Any) -> dict[str, float]:
    """{symbol: close} from one snapshot envelope's rows (same tick only).

    Shaped snapshot rows carry the live price as ``close``; ``last`` /
    ``last_close`` are accepted for test doubles / alternate row shapes.
    Non-finite or non-positive prices are dropped so they can never
    satisfy the read-time ``pct_to_trigger`` gate on fabricated evidence.
    """
    closes: dict[str, float] = {}
    for row in rows or []:
        if not isinstance(row, Mapping):
            continue
        symbol = str(row.get("symbol") or "").strip().upper()
        if not symbol:
            continue
        for key in ("close", "last", "last_close"):
            value = row.get(key)
            if value is None or isinstance(value, bool):
                continue
            try:
                price = float(value)
            except (TypeError, ValueError):
                continue
            if math.isfinite(price) and price > 0:
                closes[symbol] = price
                break
    return closes


def _near_price_move(row: Mapping[str, Any]) -> bool:
    """Persist a first-sight price-move seed only near the retreat band.

    Below the band a missing prev-state and an armed seed behave identically
    (no emit), so skipping the write keeps state rows off all ~4000 symbols
    every tick; above it the seed must survive to the crossing tick.
    """
    change_5m = row.get("change_5m")
    change = row.get("change")
    if isinstance(change_5m, (int, float)) and abs(change_5m) >= (
        PRICE_MOVE_5M_PCT * PRICE_MOVE_RETREAT_FRACTION
    ):
        return True
    if isinstance(change, (int, float)) and abs(change) >= (
        PRICE_MOVE_DAY_PCT * PRICE_MOVE_RETREAT_FRACTION
    ):
        return True
    return False


def _near_vol_spike(row: Mapping[str, Any]) -> bool:
    """Persist a first-sight vol-spike seed only at/above the re-arm band.

    Mirrors :func:`_near_price_move`: below ``VOLUME_SPIKE_REARM_RELVOL``
    (3.0) a missing prev-state and an armed seed behave identically (no
    emit), so skipping the write keeps state rows off all ~4000 symbols
    every tick; at/above it the seed must survive to the crossing tick.
    A missing/non-numeric ``relative_volume`` never persists a seed.
    """
    relative_volume = row.get("relative_volume")
    return (
        isinstance(relative_volume, (int, float))
        and relative_volume >= VOLUME_SPIKE_REARM_RELVOL
    )


# --------------------------------------------------------------------------- #
# Ticks
# --------------------------------------------------------------------------- #
def tick_snapshot_detectors(
    db: Any,
    store: Optional[DetectorStateStore] = None,
    *,
    now: Optional[datetime] = None,
    universe: str = SNAPSHOT_UNIVERSE,
    snapshot_fn: Optional[Callable[[str, int], dict]] = None,
    week52_refs: Optional[Mapping[str, Any]] = None,
    week52_bulk_fn: Optional[Callable[[], Any]] = None,
    session_open: Optional[bool] = None,
    sr_books: Optional[Mapping[str, Any]] = None,
    sr_level_fn: Optional[Callable[[str, str], Any]] = None,
    sr_max_symbols: Optional[int] = None,
    sr_allowlist: Optional[Iterable[str]] = None,
    watch_items: Optional[Any] = None,
    watch_load_fn: Optional[Callable[..., Any]] = None,
    watch_price_fn: Optional[Callable[..., Any]] = None,
    watch_pct_fn: Optional[Callable[..., Any]] = None,
    watch_sma_fn: Optional[Callable[..., Any]] = None,
    watch_max_evaluated: Optional[int] = None,
    watch_only: bool = False,
) -> dict:
    """One 30 s snapshot tick: sector turn (#1), price move (#5), 52W (#3), volume spike (#4, India universes only), S/R (#9/#10), watchlist rules (per-user, per-row after the globals; watch candidates emit first under the shared breaker).

    Sector samples are collected every tick (velocity baselines, PLAN §5.1);
    velocity candidates emit only when ``VELOCITY_ENABLED`` is on.
    ``watch_only=True`` (US prod limb) skips every global limb (sector/
    velocity, price-move, volume, 52W, S/R) and runs only the watch limb,
    so US rows never enter the universe-less global state keys. The returned
    summary carries ``last_close_by_symbol`` derived from this tick's rows
    (empty when skipped/stale) so the pattern tick in the same cycle can
    use server closes for read-time ``pct_to_trigger``.
    """
    now_ist = _now_ist(now)
    store = store or make_detector_state_store(db)
    summary: dict[str, Any] = {
        "skipped": False,
        "reason": None,
        "universe": universe,
        "rows": 0,
        "candidates": 0,
        "emitted": 0,
        "duplicates": 0,
        "suppressed": 0,
        "by_type": {},
        "last_close_by_symbol": {},
        "sr_universe": 0,
        "sr_dropped": 0,
        "sr_near": 0,
        "sr_candidates": 0,
        "sr_missing_books": 0,
        "watch_candidates": 0,
        "watch_emitted": 0,
        "watch_suppressed": 0,
        "watch_evaluated": 0,
        "watch_load_failed": False,
    }
    # Resolve (and validate) the tick's universe parameters once. An unknown
    # universe is a clean skip here — never a per-sector detector exception
    # storm, and never a silent fall-back to india parameters.
    try:
        params = params_for_universe(universe)
    except ValueError:
        logger.warning("notifier snapshot tick unknown universe=%s; skipping", universe)
        summary.update({"skipped": True, "reason": "unknown_universe"})
        return summary
    if session_open is None:
        session_open = is_universe_open(universe, now_ist)
    if not session_open:
        summary.update({"skipped": True, "reason": "market_closed"})
        return summary

    fn = snapshot_fn or _default_snapshot
    try:
        from api.market_screen.snapshot import MAX_LIMIT

        limit = MAX_LIMIT
    except Exception:  # pragma: no cover - snapshot module is a hard dep
        limit = 4000
    try:
        envelope = fn(universe, limit)
    except TypeError:
        envelope = fn(universe)  # tolerate one-arg test doubles
    except Exception:
        logger.warning("notifier snapshot tick failed for universe=%s", universe, exc_info=True)
        summary.update({"skipped": True, "reason": "snapshot_error"})
        return summary

    if not isinstance(envelope, Mapping):
        summary.update({"skipped": True, "reason": "snapshot_error"})
        return summary
    age_sec = envelope.get("age_sec")
    if envelope.get("stale") or (isinstance(age_sec, (int, float)) and age_sec > STALE_MAX_AGE_SEC):
        summary.update({"skipped": True, "reason": "stale_snapshot"})
        return summary

    rows = envelope.get("rows") or []
    last_close_by_symbol = _last_close_by_symbol_from_rows(rows)
    aggregates = envelope.get("aggregates") or {}
    sector_flow = aggregates.get("sector_flow") or [] if isinstance(aggregates, Mapping) else []
    # 52W references are an India-only source today; the explicit
    # week52_enabled gate (not reference-set absence) decides the no-op.
    run_globals = not watch_only
    refs = (
        _resolve_week52_refs(now_ist, week52_refs, week52_bulk_fn)
        if params.week52_enabled and run_globals
        else {}
    )
    expires = _session_state_expires_at(now_ist)
    # Volume-spike value gate is INR-denominated: India tick universes only.
    # params.key is the canonical key ("india"/"us") already resolved (and
    # validated) once at tick entry above, so "india" literals resolve here.
    vol_india = run_globals and params.key == "india"

    # S/R universe (R5): India-only via the resolved universe params (no US
    # LevelBook source, V503), allowlist-first then F&O by value_traded desc,
    # capped (default 300). Built from this tick's rows; books load lazily
    # per universe symbol via the session cache (never HTTP/live).
    sr_india = run_globals and params.key == "india"
    sr_universe: set[str] = set()
    sr_dropped = 0
    sr_cap = _sr_resolve_cap(sr_max_symbols)
    if sr_india:
        ordered_sr, sr_dropped = _sr_universe_symbols(
            rows,
            allowlist=_sr_allowlist_symbols(sr_allowlist),
            cap=sr_cap,
        )
        sr_universe = set(ordered_sr)
        if sr_dropped:
            logger.warning(
                "notifier SR universe truncated dropped=%d cap=%d universe=%s",
                sr_dropped,
                sr_cap,
                universe,
            )
    today_str = now_ist.date().isoformat()
    sr_near_count = 0
    sr_candidate_count = 0
    sr_missing_count = 0

    # Watchlist limb (BACKEND §2.1/§2.2): india + us watches, market-keyed;
    # a loader failure skips the limb and never the globals.
    watch_grouped: dict[tuple[str, str], list[dict]] = {}
    watch_load_failed = False
    watch_market = _WATCH_MARKET_BY_UNIVERSE_KEY.get(params.key)
    if params.key in _WATCH_MARKET_BY_UNIVERSE_KEY:
        watch_grouped, watch_load_failed = _resolve_watch_grouped(
            db, now_ist, watch_items, watch_load_fn
        )
    watch_cap = watch_max_evaluated if (
        isinstance(watch_max_evaluated, int)
        and not isinstance(watch_max_evaluated, bool)
        and watch_max_evaluated > 0
    ) else WATCH_MAX_EVALUATED_PER_TICK
    watch_price_fn = watch_price_fn or globals().get("detect_watch_price")
    watch_pct_fn = watch_pct_fn or globals().get("detect_watch_pct_move")
    watch_sma_fn = watch_sma_fn or globals().get("detect_watch_sma_daily")
    watch_candidates: list[dict] = []
    watch_evaluated = 0
    watch_cap_logged = False

    candidates: list[dict] = []
    for sector_row in (sector_flow if run_globals else ()):
        if not isinstance(sector_row, Mapping):
            continue
        sector = str(sector_row.get("sector") or "").strip()
        if not sector:
            continue
        key = f"sector:{sector}"
        try:
            new_state, found = detect_sector_turn(
                store.get(key), sector_row, now_ist, universe=params.key
            )
        except Exception:
            logger.warning("notifier sector detector failed sector=%s", sector, exc_info=True)
            continue
        store.put(key, new_state, expires_at=expires)
        candidates.extend(found)
        # #2 samples already appended by detect_sector_turn above; velocity
        # reads that same state (same-timestamp sample is not re-appended).
        if VELOCITY_ENABLED:
            try:
                vel_state, vel_found = detect_sector_velocity_spike(
                    new_state, sector_row, now_ist, universe=params.key
                )
            except Exception:
                logger.warning(
                    "notifier velocity detector failed sector=%s", sector, exc_info=True
                )
            else:
                store.put(key, vel_state, expires_at=expires)
                candidates.extend(vel_found)

    for row in rows:
        if not isinstance(row, Mapping):
            continue
        symbol = str(row.get("symbol") or "").strip().upper()
        if not symbol:
            continue
        key = f"symbol:{symbol}"
        if run_globals:
            prev = store.get(key)
            try:
                new_state, found = detect_price_move(prev, row, now_ist, universe=params.key)
            except Exception:
                logger.warning("notifier price-move detector failed symbol=%s", symbol, exc_info=True)
                found = []
                new_state = None
            if new_state is not None and (prev is not None or found or _near_price_move(row)):
                store.put(key, new_state, expires_at=expires)
            candidates.extend(found)
        if vol_india:
            vol_key = f"symbol:{symbol}:vol_spike"
            vol_prev = store.get(vol_key)
            try:
                vol_state, vol_found = detect_volume_spike(
                    vol_prev, row, now_ist, universe=params.key
                )
            except Exception:
                logger.warning(
                    "notifier vol-spike detector failed symbol=%s", symbol, exc_info=True
                )
                vol_found, vol_state = [], None
            if vol_state is not None and (
                vol_prev is not None or vol_found or _near_vol_spike(row)
            ):
                store.put(vol_key, vol_state, expires_at=expires)
            candidates.extend(vol_found)
        reference = refs.get(symbol)
        if reference is not None and params.week52_enabled and run_globals:
            try:
                candidates.extend(detect_52w_touch(row, reference, now_ist))
            except Exception:
                logger.warning("notifier 52W detector failed symbol=%s", symbol, exc_info=True)
        # --- #9/#10 S/R: own isolation, single entry point, AFTER #5/#3 ---
        # R3 (accepted v1): week52-sourced levels stay eligible; sr_touch/
        # sr_break dedupe differs from 52w_touch, so both may fire same tick.
        if sr_india and symbol in sr_universe:
            try:
                levels = _resolve_sr_levels(
                    symbol, now=now_ist, sr_books=sr_books, sr_level_fn=sr_level_fn
                )
                if levels is None:
                    sr_missing_count += 1
                else:
                    # Prefilter BEFORE state get/put (mirrors _near_price_move
                    # write guard): far symbols get no state row and the
                    # machine does not advance on far ticks.
                    sr_near = sr_is_near(
                        row.get("close"), levels, today=today_str, symbol=symbol
                    )
                    if sr_near:
                        sr_near_count += 1
                        sr_key = sr_state_key(symbol)
                        prev_sr = store.get(sr_key)
                        new_sr_state, sr_found = detect_sr_levels(
                            prev_sr, row, levels, now_ist
                        )
                        if new_sr_state is not None and (
                            prev_sr is not None or sr_found or sr_near
                        ):
                            store.put(sr_key, new_sr_state, expires_at=expires)
                        candidates.extend(sr_found)
                        sr_candidate_count += len(sr_found)
            except Exception:
                logger.warning("notifier S/R detector failed symbol=%s", symbol, exc_info=True)
        # --- Watchlist limb: per-row, AFTER this row's global detectors ---
        # (BACKEND §2.2 placement; own try/except per alert so one bad rule
        # never blocks the row or other rules. Candidates collect separately
        # and emit FIRST under the shared breaker, §2.5.)
        watch_entries = (
            watch_grouped.get((watch_market, symbol)) if watch_market else None
        )
        if watch_entries:
            for watch_entry in watch_entries:
                if watch_evaluated >= watch_cap:
                    if not watch_cap_logged:
                        watch_cap_logged = True
                        logger.warning(
                            "notifier watchlist evaluated cap reached evaluated=%d cap=%d universe=%s",
                            watch_evaluated,
                            watch_cap,
                            universe,
                        )
                    break
                watch_evaluated += 1
                try:
                    watch_candidates.extend(
                        _evaluate_watch_alert(
                            store,
                            watch_entry,
                            row,
                            symbol,
                            now_ist,
                            expires,
                            universe_key=params.key,
                            price_fn=watch_price_fn,
                            pct_fn=watch_pct_fn,
                            sma_fn=watch_sma_fn,
                        )
                    )
                except Exception:
                    logger.warning(
                        "notifier watch detector failed symbol=%s user_id=%s alert_id=%s",
                        symbol,
                        watch_entry.get("user_id"),
                        watch_entry.get("alert_id"),
                        exc_info=True,
                    )

    emit_candidates = watch_candidates + candidates
    # Watch emit/suppress accounting mirrors _emit_candidates' breaker walk
    # (watch-first order) so the summary can attribute both counts exactly.
    watch_emitted = 0
    watch_suppressed = 0
    _watch_sim_ok = False
    if watch_candidates and NotifierEvent is not None:
        try:
            _cutoff = now_ist - timedelta(minutes=1)
            _recent = (
                db.query(NotifierEvent)
                .filter(NotifierEvent.occurred_at >= _cutoff)
                .count()
            )
            _watch_keys = [
                _bounded_dedupe_key(str(c.get("dedupe_key")))
                for c in watch_candidates
            ]
            _existing_keys = {
                str(k)
                for (k,) in db.query(NotifierEvent.dedupe_key)
                .filter(NotifierEvent.dedupe_key.in_(_watch_keys))
                .all()
            }
            _seen = set(_existing_keys)
            _created_sim = 0
            for _idx, _cand in enumerate(emit_candidates):
                if _recent + _created_sim >= MAX_EVENTS_PER_MINUTE:
                    if _idx < len(watch_candidates):
                        watch_suppressed += 1
                    continue
                _dk = _bounded_dedupe_key(str(_cand.get("dedupe_key")))
                if _dk in _seen:
                    continue
                _seen.add(_dk)
                _created_sim += 1
                if _idx < len(watch_candidates):
                    watch_emitted += 1
            _watch_sim_ok = True
        except Exception:  # noqa: BLE001 - accounting must never fail a tick
            watch_emitted = 0
            watch_suppressed = 0
    created, duplicates, suppressed, created_events = _emit_candidates(
        db, emit_candidates, now_ist
    )
    if watch_candidates and not _watch_sim_ok:
        # Mirror the primary sim walk over this tick's actual outcomes, in
        # emit order (watch first, breaker before dedupe): _emit_candidates
        # suppresses a suffix once the breaker trips, so breaker-dropped
        # watch candidates are the watch prefix inside that suffix. Own
        # duplicates drop silently -- never counted as watch_suppressed,
        # and globals' duplicates never enter the arithmetic.
        _created_keys = {
            _bounded_dedupe_key(str(getattr(e, "dedupe_key", ""))) for e in created_events
        }
        _suppressed_start = len(emit_candidates) - suppressed
        _seen_created: set[str] = set()
        watch_emitted = 0
        watch_suppressed = 0
        for _idx, _cand in enumerate(emit_candidates):
            if _idx >= _suppressed_start:
                if _idx < len(watch_candidates):
                    watch_suppressed += 1
                continue
            _dk = _bounded_dedupe_key(str(_cand.get("dedupe_key")))
            if _dk in _created_keys and _dk not in _seen_created:
                _seen_created.add(_dk)
                if _idx < len(watch_candidates):
                    watch_emitted += 1
    try:
        db.commit()
    except Exception:
        db.rollback()
        raise
    _fanout_telegram_after_commit(db, created_events)
    _publish_sse_after_commit(created_events)
    by_type: dict[str, int] = {}
    for cand in emit_candidates:
        by_type[str(cand.get("event_type"))] = by_type.get(str(cand.get("event_type")), 0) + 1
    summary.update(
        {
            "rows": len(rows),
            "candidates": len(emit_candidates),
            "emitted": created,
            "duplicates": duplicates,
            "suppressed": suppressed,
            "by_type": by_type,
            "last_close_by_symbol": last_close_by_symbol,
            "sr_universe": len(sr_universe),
            "sr_dropped": sr_dropped,
            "sr_near": sr_near_count,
            "sr_candidates": sr_candidate_count,
            "sr_missing_books": sr_missing_count,
            "watch_candidates": len(watch_candidates),
            "watch_emitted": watch_emitted,
            "watch_suppressed": watch_suppressed,
            "watch_evaluated": watch_evaluated,
            "watch_load_failed": watch_load_failed,
        }
    )
    return summary


def tick_index_detectors(
    db: Any,
    store: Optional[DetectorStateStore] = None,
    *,
    now: Optional[datetime] = None,
    index_rows: Optional[Any] = None,
    ticker_fn: Optional[Callable[[], Any]] = None,
    session_open: Optional[bool] = None,
) -> dict:
    """One tick of #6: sample whitelisted index ``change_percent`` rows.

    Rows arrive pre-fetched: ``index_rows`` (canonical map, raw ticker map,
    or iterable — see :func:`_normalize_index_rows`) from the async loop
    limb, or a sync ``ticker_fn`` in tests. With neither, the tick skips
    (``no_index_rows``) and never fetches — sync contexts such as
    ``run_notifier_tick`` must not await the async ticker provider.
    Session gate reuses the snapshot idiom: ``is_universe_open`` on
    ``SNAPSHOT_UNIVERSE`` (its spec's ``tv_market`` is india) unless
    ``session_open`` is injected.
    """
    now_ist = _now_ist(now)
    store = store or make_detector_state_store(db)
    summary: dict[str, Any] = {
        "skipped": False,
        "reason": None,
        "indexes": 0,
        "candidates": 0,
        "emitted": 0,
        "duplicates": 0,
        "suppressed": 0,
        "by_type": {},
    }
    if session_open is None:
        # Index session is the India equity session.
        session_open = is_universe_open(SNAPSHOT_UNIVERSE, now_ist)
    if not session_open:
        summary.update({"skipped": True, "reason": "market_closed"})
        return summary

    provided = index_rows is not None or ticker_fn is not None
    if index_rows is None and ticker_fn is not None:
        try:
            index_rows = ticker_fn()
        except Exception:
            logger.warning("notifier index ticker fetch failed", exc_info=True)
            summary.update({"skipped": True, "reason": "ticker_error"})
            return summary
    normalized = _normalize_index_rows(index_rows)
    if not normalized:
        summary.update(
            {
                "skipped": True,
                "reason": "no_valid_index_rows" if provided else "no_index_rows",
            }
        )
        return summary

    expires = _session_state_expires_at(now_ist)
    candidates: list[dict] = []
    for canonical, row in normalized.items():
        key = f"index:{canonical}"
        try:
            new_state, found = detect_index_move(store.get(key), row, now_ist)
        except Exception:
            logger.warning("notifier index detector failed index=%s", canonical, exc_info=True)
            continue
        store.put(key, new_state, expires_at=expires)
        candidates.extend(found)

    created, duplicates, suppressed, created_events = _emit_candidates(
        db, candidates, now_ist
    )
    try:
        db.commit()
    except Exception:
        db.rollback()
        raise
    _fanout_telegram_after_commit(db, created_events)
    _publish_sse_after_commit(created_events)
    by_type: dict[str, int] = {}
    for cand in candidates:
        by_type[str(cand.get("event_type"))] = by_type.get(str(cand.get("event_type")), 0) + 1
    summary.update(
        {
            "indexes": len(normalized),
            "candidates": len(candidates),
            "emitted": created,
            "duplicates": duplicates,
            "suppressed": suppressed,
            "by_type": by_type,
        }
    )
    return summary


def tick_pattern_detectors(
    db: Any,
    store: Optional[DetectorStateStore] = None,
    *,
    now: Optional[datetime] = None,
    last_close_by_symbol: Optional[Mapping[str, float]] = None,
) -> dict:
    """Poll for new completed pattern jobs and diff them (#7/#8, 60 s cadence).

    Watermark = last processed job id per ``(universe, timeframe)`` in the
    detector state; the first processed job only seeds the baseline.
    ``last_close_by_symbol`` (e.g. from the snapshot tick) is the server
    enrichment close for read-time ``pct_to_trigger`` — never stored.
    """
    now_ist = _now_ist(now)
    store = store or make_detector_state_store(db)
    summary: dict[str, Any] = {
        "skipped": False,
        "reason": None,
        "combos": 0,
        "candidates": 0,
        "emitted": 0,
        "duplicates": 0,
        "suppressed": 0,
    }
    from db.models.chart_patterns import PatternComputeJob, PatternHit

    combos = (
        db.query(PatternComputeJob.universe, PatternComputeJob.timeframe)
        .filter(PatternComputeJob.status == "completed")
        .distinct()
        .all()
    )
    candidates: list[dict] = []
    processed = 0
    expires = now_ist + timedelta(days=7)
    for universe, timeframe in combos:
        # Explicit data-availability gate: no US pattern universe/candle
        # source exists today (PROBE.md §3), so a hypothetical us job must
        # not diff against an india baseline. Unknown (non-us) combo ids
        # keep the historical proceed behaviour — they arrive from DB job
        # rows, not user input.
        try:
            combo_params = params_for_universe(universe)
        except ValueError:
            combo_params = None
        if combo_params is not None and not combo_params.patterns_enabled:
            logger.info(
                "notifier pattern tick skipping universe=%s: patterns disabled",
                universe,
            )
            continue
        job = (
            db.query(PatternComputeJob)
            .filter(
                PatternComputeJob.universe == universe,
                PatternComputeJob.timeframe == timeframe,
                PatternComputeJob.status == "completed",
            )
            .order_by(PatternComputeJob.finished_at.desc().nullslast(), PatternComputeJob.id.desc())
            .first()
        )
        if job is None:
            continue
        key = f"pattern:{universe}:{timeframe}"
        prev_state = store.get(key)
        if prev_state is not None and prev_state.get("job_id") == job.id:
            continue
        hit_rows = db.query(PatternHit).filter(PatternHit.job_id == job.id).all()
        hit_dicts: list[dict] = []
        for hit_row in hit_rows:
            dto = hit_row.to_dict()
            if last_close_by_symbol:
                close = last_close_by_symbol.get(str(dto.get("symbol") or "").upper())
                if close is not None:
                    dto["last_close"] = close
            hit_dicts.append(dto)
        curr_job = {
            "job_id": job.id,
            "id": job.id,
            "universe": universe,
            "timeframe": timeframe,
            "total": job.total or 0,
            "done": job.done or 0,
        }
        try:
            new_state, found = detect_pattern_transitions(prev_state, hit_dicts, curr_job, now_ist)
        except Exception:
            logger.warning(
                "notifier pattern detector failed universe=%s timeframe=%s",
                universe,
                timeframe,
                exc_info=True,
            )
            continue
        store.put(key, new_state, expires_at=expires)
        candidates.extend(found)
        processed += 1

    created, duplicates, suppressed, created_events = _emit_candidates(
        db, candidates, now_ist
    )
    db.commit()
    _fanout_telegram_after_commit(db, created_events)
    _publish_sse_after_commit(created_events)
    summary.update(
        {
            "combos": processed,
            "candidates": len(candidates),
            "emitted": created,
            "duplicates": duplicates,
            "suppressed": suppressed,
        }
    )
    return summary


def tick_eod_reconcile(
    db: Any,
    store: Optional[DetectorStateStore] = None,
    *,
    now: Optional[datetime] = None,
    week52_refs: Optional[Mapping[str, Any]] = None,
    week52_bulk_fn: Optional[Callable[[], Any]] = None,
) -> dict:
    """Daily after-16:00 IST 52W backfill (#3 EOD reconcile, PLAN §2.2)."""
    now_ist = _now_ist(now)
    store = store or make_detector_state_store(db)
    summary: dict[str, Any] = {
        "skipped": False,
        "reason": None,
        "candidates": 0,
        "emitted": 0,
        "duplicates": 0,
        "suppressed": 0,
    }
    if now_ist.hour < EOD_RECONCILE_HOUR_IST:
        summary.update({"skipped": True, "reason": "before_eod_window"})
        return summary
    key = "eod_reconcile:52w_touch"
    today = now_ist.date().isoformat()
    prev = store.get(key)
    if prev is not None and prev.get("date") == today:
        summary.update({"skipped": True, "reason": "already_reconciled_today"})
        return summary
    refs = _resolve_week52_refs(now_ist, week52_refs, week52_bulk_fn)
    if not refs:
        summary.update({"skipped": True, "reason": "empty_bulk"})
        return summary
    candidates = detect_52w_eod_reconcile(refs, now_ist)
    created, duplicates, suppressed, created_events = _emit_candidates(
        db, candidates, now_ist
    )
    store.put(
        key,
        {"date": today, "candidates": len(candidates)},
        expires_at=_session_state_expires_at(now_ist),
    )
    db.commit()
    _fanout_telegram_after_commit(db, created_events)
    _publish_sse_after_commit(created_events)
    summary.update(
        {
            "candidates": len(candidates),
            "emitted": created,
            "duplicates": duplicates,
            "suppressed": suppressed,
        }
    )
    return summary


def tick_retention_prune(
    db: Any,
    *,
    now: Optional[datetime] = None,
    retention_days: Optional[int] = None,
    batch_size: Optional[int] = None,
) -> dict:
    """EOD-slot retention prune (PLAN §2.6): one batch via retention.py.

    Gated like :func:`tick_eod_reconcile`: before 16:00 IST this is a
    no-op summary. ``prune_notifier_retention`` owns commit/rollback on
    ``db`` (retention.py:168-171), so callers must not share this session
    with half-tick state — ``notifier_loop`` runs it in its own session
    (``_run_tick_in_session``) after the EOD reconcile tick committed in
    its own. ``retention_days=None`` reads ``NOTIFIER_RETENTION_DAYS``
    (default 30) inside retention.py; failures propagate after retention's
    rollback (the loop isolates them).
    """
    now_ist = _now_ist(now)
    if now_ist.hour < EOD_RECONCILE_HOUR_IST:
        return {
            "skipped": True,
            "reason": "before_eod_window",
            "events_deleted": 0,
            "reads_deleted": 0,
            "detector_states_deleted": 0,
        }
    from api.notifier.retention import DEFAULT_BATCH_SIZE, prune_notifier_retention

    counts = prune_notifier_retention(
        db,
        now=now_ist,
        retention_days=retention_days,
        batch_size=DEFAULT_BATCH_SIZE if batch_size is None else batch_size,
    )
    return {"skipped": False, "reason": None, **counts}


def run_notifier_tick(
    db: Any,
    store: Optional[DetectorStateStore] = None,
    *,
    now: Optional[datetime] = None,
    universe: str = SNAPSHOT_UNIVERSE,
    snapshot_fn: Optional[Callable[[str, int], dict]] = None,
    week52_refs: Optional[Mapping[str, Any]] = None,
    week52_bulk_fn: Optional[Callable[[], Any]] = None,
    index_rows: Optional[Any] = None,
    ticker_fn: Optional[Callable[[], Any]] = None,
    last_close_by_symbol: Optional[Mapping[str, float]] = None,
    session_open: Optional[bool] = None,
    sr_books: Optional[Mapping[str, Any]] = None,
    sr_level_fn: Optional[Callable[[str, str], Any]] = None,
    sr_max_symbols: Optional[int] = None,
    sr_allowlist: Optional[Iterable[str]] = None,
    watch_items: Optional[Any] = None,
    watch_load_fn: Optional[Callable[..., Any]] = None,
    watch_price_fn: Optional[Callable[..., Any]] = None,
    watch_pct_fn: Optional[Callable[..., Any]] = None,
    watch_sma_fn: Optional[Callable[..., Any]] = None,
    watch_max_evaluated: Optional[int] = None,
) -> dict:
    """All detectors once, each isolated (PLAN §2.6 failure isolation)."""
    now_ist = _now_ist(now)
    store = store or make_detector_state_store(db)
    results: dict[str, Any] = {}
    try:
        results["snapshot"] = tick_snapshot_detectors(
            db,
            store,
            now=now_ist,
            universe=universe,
            snapshot_fn=snapshot_fn,
            week52_refs=week52_refs,
            week52_bulk_fn=week52_bulk_fn,
            session_open=session_open,
            sr_books=sr_books,
            sr_level_fn=sr_level_fn,
            sr_max_symbols=sr_max_symbols,
            sr_allowlist=sr_allowlist,
            watch_items=watch_items,
            watch_load_fn=watch_load_fn,
            watch_price_fn=watch_price_fn,
            watch_pct_fn=watch_pct_fn,
            watch_sma_fn=watch_sma_fn,
            watch_max_evaluated=watch_max_evaluated,
        )
    except Exception:
        db.rollback()
        logger.warning("notifier snapshot tick failed", exc_info=True)
        results["snapshot"] = {"skipped": True, "reason": "error"}
    # Index limb shares the snapshot cadence; with no rows injected it skips
    # without fetching, so sync callers/tests never await the async provider.
    try:
        results["index"] = tick_index_detectors(
            db,
            store,
            now=now_ist,
            index_rows=index_rows,
            ticker_fn=ticker_fn,
            session_open=session_open,
        )
    except Exception:
        db.rollback()
        logger.warning("notifier index tick failed", exc_info=True)
        results["index"] = {"skipped": True, "reason": "error"}
    # Same-cycle closes from the snapshot limb feed the pattern gate; an
    # explicitly injected map (direct callers/tests) still wins per symbol.
    derived_close: dict[str, float] = {}
    snapshot_result = results.get("snapshot")
    if isinstance(snapshot_result, Mapping):
        derived = snapshot_result.get("last_close_by_symbol")
        if isinstance(derived, Mapping):
            derived_close = dict(derived)
    effective_close: Mapping[str, float] = (
        {**derived_close, **dict(last_close_by_symbol)}
        if last_close_by_symbol is not None
        else derived_close
    )
    try:
        results["patterns"] = tick_pattern_detectors(
            db, store, now=now_ist, last_close_by_symbol=effective_close
        )
    except Exception:
        db.rollback()
        logger.warning("notifier pattern tick failed", exc_info=True)
        results["patterns"] = {"skipped": True, "reason": "error"}
    try:
        results["eod_reconcile"] = tick_eod_reconcile(
            db, store, now=now_ist, week52_refs=week52_refs, week52_bulk_fn=week52_bulk_fn
        )
    except Exception:
        db.rollback()
        logger.warning("notifier EOD reconcile failed", exc_info=True)
        results["eod_reconcile"] = {"skipped": True, "reason": "error"}
    return results


# --------------------------------------------------------------------------- #
# Loop (spawned by V500 via the lifespan _spawn_task precedent, PLAN §2.1)
# --------------------------------------------------------------------------- #
def _env_int(name: str, default: int) -> int:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except ValueError:
        return default
    return value if value > 0 else default


US_WATCH_ENABLED_ENV = "NOTIFIER_US_WATCH_ENABLED"
_US_WATCH_DISABLED_VALUES = frozenset({"0", "false", "no", "off"})


def _us_watch_enabled() -> bool:
    raw = os.getenv(US_WATCH_ENABLED_ENV)
    if raw is None:
        return True
    return str(raw).strip().lower() not in _US_WATCH_DISABLED_VALUES


def _session_factory_or_default(factory: Optional[Callable[[], Any]]) -> Callable[[], Any]:
    if factory is not None:
        return factory
    from db.database import SessionLocal

    return SessionLocal


def _run_tick_in_session(factory: Callable[[], Any], tick: Callable[[Any], Any]) -> Any:
    db = factory()
    try:
        return tick(db)
    finally:
        db.close()


async def notifier_loop(
    *,
    session_factory: Optional[Callable[[], Any]] = None,
    snapshot_tick_sec: Optional[int] = None,
    pattern_poll_sec: Optional[int] = None,
    eod_poll_sec: Optional[int] = None,
) -> None:
    """Single-task loop with internal cadence timers (PLAN §2.2).

    Snapshot tick every ``NOTIFIER_SNAPSHOT_TICK_SEC`` (default 30), US
    watch-only tick on the same cadence (``NOTIFIER_US_WATCH_ENABLED``,
    default ON), index
    tick on the same cadence (one awaited ``get_all_tickers()`` mapped to
    whitelisted rows, then the sync tick in its own session), pattern
    poll every 60 s, EOD reconcile poll every 1800 s (gated to after 16:00
    IST and once/day inside ``tick_eod_reconcile``). Skipped entirely when
    ``NOTIFIER_ENABLED=0``. V500 spawns this from the lifespan; a failed
    spawn must never block startup (the ``_spawn_task`` precedent).
    """
    if os.getenv("NOTIFIER_ENABLED", "1") == "0":
        return
    tick_sec = snapshot_tick_sec or _env_int("NOTIFIER_SNAPSHOT_TICK_SEC", SNAPSHOT_TICK_SEC)
    pattern_sec = pattern_poll_sec or _env_int("NOTIFIER_PATTERN_POLL_SEC", PATTERN_POLL_SEC)
    eod_sec = eod_poll_sec or _env_int("NOTIFIER_EOD_POLL_SEC", EOD_RECONCILE_POLL_SEC)
    factory = _session_factory_or_default(session_factory)
    next_pattern = 0.0
    next_eod = 0.0
    while True:
        try:
            snapshot_summary = await asyncio.to_thread(
                _run_tick_in_session,
                factory,
                lambda db: tick_snapshot_detectors(db),
            )
            # Plain dict carried across the pattern tick's own session:
            # same-cycle snapshot closes are the only live evidence the
            # breakout pct gate may use (empty when skipped/stale).
            last_close_by_symbol: dict[str, float] = {}
            if isinstance(snapshot_summary, Mapping):
                derived = snapshot_summary.get("last_close_by_symbol")
                if isinstance(derived, Mapping):
                    last_close_by_symbol = dict(derived)
            # US watch limb only (V807): own session + own isolation, like
            # the index limb below. Its summary is deliberately discarded:
            # US closes must never feed tick_pattern_detectors (india
            # last_close_by_symbol above stays the pattern tick's input).
            if _us_watch_enabled():
                try:
                    await asyncio.to_thread(
                        _run_tick_in_session,
                        factory,
                        lambda db: tick_snapshot_detectors(
                            db, universe="us", watch_only=True
                        ),
                    )
                except Exception:
                    logger.warning("notifier US watch tick failed", exc_info=True)
            # Index limb (#6): one awaited ticker fetch per tick -> sync tick
            # in its own session. Isolated like retention: a provider failure
            # (incl. the pre-V550 market_ticker KeyError shape) must not skip
            # the pattern/EOD timers below or stall the loop.
            # CancelledError is not an Exception and still breaks cleanly.
            try:
                fetched_index_rows = await _fetch_index_rows()
            except Exception:
                logger.warning(
                    "notifier index tick skipped: ticker fetch failed", exc_info=True
                )
            else:
                try:
                    await asyncio.to_thread(
                        _run_tick_in_session,
                        factory,
                        lambda db, _rows=fetched_index_rows: tick_index_detectors(
                            db, index_rows=_rows
                        ),
                    )
                except Exception:
                    logger.warning("notifier index tick failed", exc_info=True)
            mono = time.monotonic()
            if mono >= next_pattern:
                await asyncio.to_thread(
                    _run_tick_in_session,
                    factory,
                    lambda db, _closes=last_close_by_symbol: tick_pattern_detectors(
                        db, last_close_by_symbol=_closes
                    ),
                )
                next_pattern = mono + pattern_sec
            if mono >= next_eod:
                await asyncio.to_thread(
                    _run_tick_in_session,
                    factory,
                    lambda db: tick_eod_reconcile(db),
                )
                next_eod = mono + eod_sec
                # Retention prune (PLAN §2.6): own session, after reconcile
                # committed in its own — prune commits itself, so it must
                # never share a session with half-tick state. Isolated so a
                # prune failure cannot undo/skip reconcile (already done)
                # or stall the EOD timer (next_eod advanced above).
                # CancelledError is not an Exception and still breaks cleanly.
                try:
                    await asyncio.to_thread(
                        _run_tick_in_session,
                        factory,
                        lambda db: tick_retention_prune(db),
                    )
                except Exception:
                    logger.warning("notifier retention prune failed", exc_info=True)
        except asyncio.CancelledError:
            break
        except Exception:
            logger.warning("notifier loop tick failed", exc_info=True)
        await asyncio.sleep(tick_sec)


# Back-compat aliases for the spawn sites: the lifespan in
# api_server_fastapi.py imports ``notifier_task`` and passes it to
# ``_spawn_task``, which calls ``factory()`` with no arguments.
start_notifier_loop = notifier_loop
notifier_task = notifier_loop
