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
from sqlalchemy import or_
from sqlalchemy.exc import IntegrityError

from .detectors import (
    CONSTITUENT_MOVE_DEFAULT_THRESHOLD_PCT,
    CONSTITUENT_MOVE_MAX_EMITS_PER_TICK,
    CONSTITUENT_MOVE_MAX_EVALUATED_PER_TICK,
    CONSTITUENT_MOVE_MAX_THRESHOLD_PCT,
    CONSTITUENT_MOVE_SUPPORTED_WINDOWS,
    CONSTITUENT_MOVE_WINDOW_MIN,
    NIFTY500_MOVE_5M_PCT,
    PATTERN_BREAKOUT_HIGH_SCORE,
    PATTERN_BREAKOUT_MIN_SCORE,
    PRICE_MOVE_1M_COOLDOWN_SEC,
    PRICE_MOVE_1M_PCT,
    PRICE_MOVE_5M_PCT,
    PRICE_MOVE_COOLDOWN_SEC,
    PRICE_MOVE_DAY_PCT,
    PRICE_MOVE_RETREAT_FRACTION,
    SR_TIMEFRAME,
    VOLUME_SPIKE_REARM_RELVOL,
    WATCH_SMA_COMPLETED_SOURCE,
    WATCH_SMA_TIMEFRAME_MINUTES,
    canonical_index_id,
    detect_watch_sma_completed,
    detect_52w_eod_reconcile,
    detect_52w_touch,
    detect_constituent_move,
    detect_index_move,
    detect_index_level_cross,
    index_constituent_fingerprint,
    index_level_fingerprint,
    detect_pattern_transitions,
    detect_nifty500_move,
    detect_pattern_trigger_cross,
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
    watch_sma_completed_bars,
)

logger = logging.getLogger(__name__)
# Root stays WARNING (alembic.ini fileConfig installs the handler, not an
# INFO level), so INFO lines (e.g. the pattern-tick skip below) are dropped
# at this logger live. Scope INFO to this logger only — mirrors
# api/news/news_poller.py's poller_logger.setLevel(logging.INFO).
logger.setLevel(logging.INFO)

# Bounded bulk reads (#3): loaders that must still see every row fetch in
# fixed windows instead of materialising one unbounded ``.all()``.
_READ_WINDOW = 1000


def _stream_rows(query: Any, batch_size: Optional[int] = None) -> Iterable[Any]:
    """Iterate ``query`` in bounded fetch windows (all rows, no truncation).

    ``yield_per`` caps the rows fetched per round trip (driver cursor /
    ``fetchmany``), so peak fetched rows stay O(window) instead of O(table)
    while every row is consumed exactly once. Test doubles without the
    option fall back to plain iteration.
    """
    size = _READ_WINDOW if batch_size is None else int(batch_size)
    try:
        streamed = query.execution_options(yield_per=size)
    except (AttributeError, TypeError):
        streamed = query
    yield from streamed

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
    "NIFTY500_MEMBERS_TTL_SEC",
    "NIFTY500_MOVE_5M_PCT_ENV",
    "NIFTY500_DIGEST_ENV",
    "aggregate_candidates",
    "bust_nifty500_digest_buffer",
    "WATCHLIST_SCOPE",
    "WATCHLIST_TTL_SEC",
    "WATCH_MAX_EVALUATED_PER_TICK",
    "load_watch_items",
    "bust_watch_cache",
    "INDEX_ALERTS_SCOPE",
    "INDEX_ALERTS_VERSION",
    "INDEX_LEVEL_MAX_EVALUATED_PER_TICK",
    "INDEX_ALERT_MAX_EVALUATED_PER_TICK",
    "load_index_alerts",
    "bust_index_alert_cache",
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
    "WATCH_SMA_MAX_SEEDS_PER_TICK",
    "tick_watch_sma_detectors",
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
# Index level alerts (V854): per-user level rules on the whitelisted indexes.
# Loader is cached in-process for a short TTL (like the watchlist loader) to
# avoid an unbounded full-table read on every tick (#18); bust resets it.
INDEX_ALERTS_SCOPE = "notifier.index_alerts"
INDEX_ALERTS_VERSION = 1
INDEX_ALERT_TTL_SEC = 60
INDEX_LEVEL_MAX_EVALUATED_PER_TICK = 1000
INDEX_ALERT_MAX_EVALUATED_PER_TICK = INDEX_LEVEL_MAX_EVALUATED_PER_TICK
_INDEX_ALERT_CACHE: dict[str, Any] = {
    "entries": None,
    "at": 0.0,
    "bind": None,
    "failed_at": None,
    "failure_logged": False,
    "last_load_failed": False,
}
_WATCH_SEVERITY_RANK = {"info": 0, "warning": 1, "high": 2, "critical": 3}
_WATCH_PRICE_KINDS = frozenset({"price_above", "price_below", "price_crosses"})
_WATCH_PCT_KINDS = frozenset({"pct_move_1m", "pct_move_5m", "pct_move_day"})
_WATCH_PCT_DEFAULT_THRESHOLD = {
    "pct_move_1m": PRICE_MOVE_1M_PCT,
    "pct_move_5m": PRICE_MOVE_5M_PCT,
    "pct_move_day": PRICE_MOVE_DAY_PCT,
}
_WATCH_PCT_TRIGGER_KIND = {"pct_move_1m": "1m", "pct_move_5m": "5m", "pct_move_day": "day"}
_WATCH_PCT_ROW_KEY = {"pct_move_1m": "change_1m", "pct_move_5m": "change_5m"}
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
# Watch SMA (V737, BACKEND §2.4 budget): cold candle seeds are the only
# broker-costly step; cap distinct (symbol, timeframe) seeds per tick and
# back off failed seeds like the S/R missing-book cache (300 s).
WATCH_SMA_MAX_SEEDS_PER_TICK = 5
WATCH_SMA_MAX_SEEDS_ENV = "NOTIFIER_WATCH_SMA_MAX_SEEDS_PER_TICK"
WATCH_SMA_SEED_RETRY_SEC = 300
WATCH_SMA_CACHE_KEEP_BARS = 260  # > max period (200) + prior-bar evidence
# PLAN §5.1/§5.2: sector samples collect every tick for #2 baselines via
# the turn detector; velocity emission enabled (flipped post-merge; gate
# retained for rollback/tests monkeypatch). The pure detector requires
# 2 consecutive qualifying ticks before it emits.
VELOCITY_ENABLED = True
# Pattern trigger monitor (snapshot tick): last tick (close, side) per
# (pattern state key, identity), tagged with the job id that seeded it.
# In-memory only — a job rebuild re-seeds from the persisted job-time
# last_close, and trigger_emitted persists at emit time — so a restart
# can miss at most the cross between the last job and the first tick
# after restart, never double-fire (side + dedupe + flag are layered).
_PATTERN_TRIGGER_CLOSE_CACHE: dict[tuple[str, str], dict[str, Any]] = {}

_IST = config.IST


# --------------------------------------------------------------------------- #
# Prev-state store (DB source of truth, small interface for V498 plug-in)
# --------------------------------------------------------------------------- #
class DetectorStateStore(Protocol):
    """Prev-state persistence contract (PLAN §2.2 keys/payloads live here)."""

    def get(self, key: str, *, now: Optional[datetime] = None) -> Optional[dict]: ...

    def put(
        self, key: str, payload: Mapping[str, Any], *, expires_at: Optional[datetime] = None
    ) -> None: ...


def _is_expired(expires_at: Optional[datetime], now: Optional[datetime] = None) -> bool:
    if expires_at is None:
        return False
    exp = expires_at
    if exp.tzinfo is None or exp.utcoffset() is None:
        # SQLite strips tzinfo on storage; expires_at is written aware-IST
        # (_session_state_expires_at), so naive digits are IST wallclock.
        # Anchoring them to UTC would honour the state 5.5h past expiry.
        exp = exp.replace(tzinfo=_IST)
    # ``now`` defaults to wall clock (prod); a tick's logical now wins so
    # state seeded under it is judged in that tick's own timeline.
    return exp <= _now_ist(now)


class DbDetectorStateStore:
    """``NotifierDetectorState`` upsert; flushes only (the tick commits).

    ``preload`` turns a tick's per-key reads into one namespace query: the
    rows are kept in memory and ``get``/``put`` are served from that map.
    ``put`` then records the change instead of flushing per key, and
    ``flush_pending`` writes the batch with a single flush (the tick
    commits). Without a preload the store keeps its original per-key
    get/flush behaviour.
    """

    def __init__(self, db: Any) -> None:
        if NotifierDetectorState is None:
            raise RuntimeError(
                "NotifierDetectorState unavailable: V498 db/models/notifier.py "
                "has not landed; prev-state needs the DB store (PLAN §2.2)."
            )
        self._db = db
        # key -> {"payload_json", "expires_at", "row"}; row is None until the
        # key is first written. Values are snapshotted so a read-txn commit
        # (which expires ORM instances) never turns a get into a reload.
        self._preloaded: Optional[dict[str, dict[str, Any]]] = None
        self._preload_prefixes: tuple[str, ...] = ()
        self._pending: dict[str, tuple[str, Optional[datetime]]] = {}

    def preload(self, prefixes: Iterable[str]) -> None:
        """Load every state row whose key starts with one of ``prefixes``.

        Keyset windows over the ``state_key`` PK: each fetch is capped at
        ``_READ_WINDOW`` rows instead of materialising the whole namespace.
        """
        wanted = tuple(str(prefix) for prefix in prefixes if prefix)
        if not wanted:
            return
        preloaded: dict[str, dict[str, Any]] = {}
        last_key: Optional[str] = None
        while True:
            query = self._db.query(NotifierDetectorState).filter(
                or_(*[NotifierDetectorState.state_key.startswith(prefix) for prefix in wanted])
            )
            if last_key is not None:
                query = query.filter(NotifierDetectorState.state_key > last_key)
            rows = (
                query.order_by(NotifierDetectorState.state_key)
                .limit(_READ_WINDOW)
                .all()
            )
            for row in rows:
                preloaded[str(row.state_key)] = {
                    "payload_json": row.payload_json,
                    "expires_at": row.expires_at,
                    "row": row,
                }
            if len(rows) < _READ_WINDOW:
                break
            last_key = str(rows[-1].state_key)
        self._preloaded = preloaded
        self._preload_prefixes = wanted
        self._pending = {}

    def _preload_covers(self, key: str) -> bool:
        return self._preloaded is not None and any(
            key.startswith(prefix) for prefix in self._preload_prefixes
        )

    @staticmethod
    def _decode_payload(key: str, payload_json: Any) -> Optional[dict]:
        try:
            payload = json.loads(payload_json or "{}")
        except (TypeError, ValueError):
            logger.warning("notifier detector state %s payload corrupt; reseeding", key)
            return None
        return payload if isinstance(payload, dict) else None

    def get(self, key: str, *, now: Optional[datetime] = None) -> Optional[dict]:
        if self._preload_covers(key):
            entry = (self._preloaded or {}).get(key)
            if entry is None:
                return None
            if _is_expired(entry["expires_at"], now):
                return None
            return self._decode_payload(key, entry["payload_json"])
        row = self._db.get(NotifierDetectorState, key)
        if row is None or _is_expired(row.expires_at, now):
            return None
        return self._decode_payload(key, row.payload_json)

    def put(
        self, key: str, payload: Mapping[str, Any], *, expires_at: Optional[datetime] = None
    ) -> None:
        text = json.dumps(dict(payload), default=str)
        if self._preload_covers(key):
            entry = (self._preloaded or {}).get(key)
            if entry is None:
                entry = {"payload_json": text, "expires_at": expires_at, "row": None}
                assert self._preloaded is not None
                self._preloaded[key] = entry
            else:
                entry["payload_json"] = text
                entry["expires_at"] = expires_at
            self._pending[key] = (text, expires_at)
            return
        row = self._db.get(NotifierDetectorState, key)
        if row is None:
            self._db.add(
                NotifierDetectorState(state_key=key, payload_json=text, expires_at=expires_at)
            )
        else:
            row.payload_json = text
            row.expires_at = expires_at
        self._db.flush()

    def flush_pending(self) -> None:
        """Persist preload-served puts with one flush (no per-key flush)."""
        if not self._pending:
            return
        preloaded = self._preloaded or {}
        for key, (text, expires_at) in self._pending.items():
            entry = preloaded.get(key)
            row = entry.get("row") if entry is not None else None
            if row is None:
                row = NotifierDetectorState(
                    state_key=key, payload_json=text, expires_at=expires_at
                )
                self._db.add(row)
                if entry is not None:
                    entry["row"] = row
            else:
                # Assignment on an expired instance records the change
                # without reloading the old value; flush uses the cached PK.
                row.payload_json = text
                row.expires_at = expires_at
        self._pending.clear()
        self._db.flush()


class InMemoryDetectorStateStore:
    """Dict-backed store with the same contract (unit tests / local dev)."""

    def __init__(self, initial: Optional[Mapping[str, Mapping[str, Any]]] = None) -> None:
        self._rows: dict[str, tuple[dict, Optional[datetime]]] = {}
        for key, payload in (initial or {}).items():
            self._rows[key] = (dict(payload), None)

    def get(self, key: str, *, now: Optional[datetime] = None) -> Optional[dict]:
        row = self._rows.get(key)
        if row is None or _is_expired(row[1], now):
            return None
        return json.loads(json.dumps(row[0], default=str))

    def put(
        self, key: str, payload: Mapping[str, Any], *, expires_at: Optional[datetime] = None
    ) -> None:
        self._rows[key] = (json.loads(json.dumps(dict(payload), default=str)), expires_at)


def _release_read_txn(db: Any) -> None:
    # A read-only commit ends the SELECT txn without discarding flushed
    # caller rows, so pure detector work runs with no DB txn open; the
    # tick's write lock is then held only for the closing replay+emit.
    try:
        if db is None or not hasattr(db, "in_transaction"):
            return
        if getattr(db, "new", None) or getattr(db, "dirty", None) or getattr(db, "deleted", None):
            return
        if db.in_transaction():
            db.commit()
    except Exception:
        logger.warning("notifier read-txn release failed; continuing with open txn", exc_info=True)


class _BufferedDetectorStateStore:
    """Per-limb buffer over a DetectorStateStore (prod: DbDetectorStateStore).

    ``put`` records in memory only, so no flush upgrades the session to a
    write txn during detector computation / snapshot shaping; ``replay``
    writes the batch in the limb's short closing txn (states + events
    commit together, so a limb failure rolls back only this limb).
    """

    def __init__(self, underlying: Any, db: Any = None) -> None:
        self._underlying = underlying
        self._db = db
        self._puts: dict[str, tuple[dict, Optional[datetime]]] = {}
        self._reads: dict[tuple[str, Optional[datetime]], Optional[dict]] = {}

    @staticmethod
    def _copy(payload: Optional[Mapping[str, Any]]) -> Optional[dict]:
        if payload is None:
            return None
        return json.loads(json.dumps(dict(payload), default=str))

    def get(self, key: str, *, now: Optional[datetime] = None) -> Optional[dict]:
        if key in self._puts:
            payload, expires_at = self._puts[key]
            return None if _is_expired(expires_at, now) else self._copy(payload)
        cache_key = (key, now)
        if cache_key in self._reads:
            return self._copy(self._reads[cache_key])
        result = self._underlying.get(key, now=now)
        if isinstance(self._underlying, DbDetectorStateStore):
            _release_read_txn(self._db)
        self._reads[cache_key] = self._copy(result)
        return self._copy(result)

    def put(
        self, key: str, payload: Mapping[str, Any], *, expires_at: Optional[datetime] = None
    ) -> None:
        self._puts[key] = (self._copy(payload) or {}, expires_at)

    def preload(self, prefixes: Iterable[str]) -> None:
        """Forward a namespace preload to the underlying store when supported."""
        preload = getattr(self._underlying, "preload", None)
        if callable(preload):
            preload(tuple(prefixes))
            self._reads.clear()

    def replay(self) -> None:
        for key in list(self._puts):
            payload, expires_at = self._puts[key]
            self._underlying.put(key, payload, expires_at=expires_at)
            del self._puts[key]
        # A preloaded Db store batches its writes: one flush for the batch
        # instead of one flush per key. Plain stores have no such hook.
        flush_pending = getattr(self._underlying, "flush_pending", None)
        if callable(flush_pending):
            flush_pending()


def _buffered_store(db: Any, store: Optional[DetectorStateStore]) -> _BufferedDetectorStateStore:
    return _BufferedDetectorStateStore(store or make_detector_state_store(db), db)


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


def _event_from_candidate(candidate: Mapping[str, Any]) -> Any:
    """Build one ``NotifierEvent`` row from a candidate (shared by both paths)."""
    payload = candidate.get("payload") or {}
    occurred = candidate.get("occurred_at") or _now_ist()
    return NotifierEvent(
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


def create_event(db: Any, candidate: Mapping[str, Any]) -> tuple[Any, bool]:
    """Insert one candidate event; ``(None, False)`` when the dedupe key exists."""
    if NotifierEvent is None:
        raise RuntimeError(
            "NotifierEvent unavailable: V498 db/models/notifier.py has not "
            "landed; events cannot be stored without the notifier schema."
        )
    event = _event_from_candidate(candidate)
    try:
        with db.begin_nested():
            db.add(event)
            db.flush()
    except IntegrityError:
        return None, False
    return event, True


# IN-query chunk for the pre-emit dedupe pre-check (SQLite's bound-parameter
# limit is the tightest supported backend).
_EVENT_DEDUPE_CHUNK = 500


def _existing_dedupe_keys(db: Any, keys: Iterable[str]) -> set[str]:
    """Existing dedupe keys for ``keys`` via chunked IN queries (one batch)."""
    existing: set[str] = set()
    chunk: list[str] = []
    for key in keys:
        chunk.append(key)
        if len(chunk) >= _EVENT_DEDUPE_CHUNK:
            existing.update(_existing_dedupe_chunk(db, chunk))
            chunk = []
    if chunk:
        existing.update(_existing_dedupe_chunk(db, chunk))
    return existing


def _existing_dedupe_chunk(db: Any, chunk: list[str]) -> set[str]:
    # NotifierEvent-first query keeps the shape of a model query (the
    # dedupe column is projected via with_entities, not queried directly).
    rows = (
        db.query(NotifierEvent)
        .with_entities(NotifierEvent.dedupe_key)
        .filter(NotifierEvent.dedupe_key.in_(chunk))
        .all()
    )
    return {str(key) for (key,) in rows}


def _insert_events(db: Any, candidates: list[dict]) -> Optional[list]:
    """Insert a batch in one savepoint/flush; ``None`` when a unique key raced."""
    events = [_event_from_candidate(candidate) for candidate in candidates]
    try:
        with db.begin_nested():
            db.add_all(events)
            db.flush()
    except IntegrityError:
        return None
    return events


def _emit_candidates(
    db: Any, candidates: list[dict], now: datetime
) -> tuple[int, int, int, list]:
    """Emit with the 60/min circuit-breaker (PLAN §2.5 throttle layer 3).

    Returns the created events alongside the counts so each tick can fan
    out Telegram *after* its own commit succeeds (PLAN §3.3 post-commit):
    events only flush inside a savepoint, so dispatching here would send
    alerts for rows a later tick rollback could erase.

    Dedupe keys are pre-checked in one IN batch and eligible events are
    inserted with a single savepoint/flush. The breaker walk (suppress
    before dedupe) is unchanged; a unique-key race falls back to the
    original per-candidate path so the counts stay exact.
    """
    created = duplicates = suppressed = 0
    created_events: list = []
    recent = 0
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
    existing_keys: Optional[set[str]] = None
    if NotifierEvent is not None and candidates:
        try:
            existing_keys = _existing_dedupe_keys(
                db,
                (_bounded_dedupe_key(str(c.get("dedupe_key"))) for c in candidates),
            )
        except Exception:
            existing_keys = None
    if existing_keys is None:
        # Original per-candidate path (and the no-schema path, where
        # create_event raises its dependency error).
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
    else:
        seen = set(existing_keys)
        eligible: list[dict] = []
        for candidate in candidates:
            if recent + created >= MAX_EVENTS_PER_MINUTE:
                suppressed += 1
                continue
            dedupe_key = _bounded_dedupe_key(str(candidate.get("dedupe_key")))
            if dedupe_key in seen:
                duplicates += 1
                continue
            seen.add(dedupe_key)
            eligible.append(candidate)
            created += 1
        if eligible:
            events = _insert_events(db, eligible)
            if events is None:
                # A concurrent insert took a key between the pre-check and
                # the batch flush: the savepoint rolled the batch back, so
                # replay the sequential path to keep breaker/dedupe
                # accounting identical to the pre-bulk behaviour.
                created = duplicates = suppressed = 0
                created_events = []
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
            else:
                created_events.extend(events)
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
    only avoids building effective prefs for rows that cannot opt in.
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


def _effective_prefs_from_row(row: Any, defaults: Optional[dict] = None) -> dict:
    """Catalog defaults overlaid with one already-fetched prefs row.

    Field-for-field mirror of ``router._effective_prefs`` without its
    per-user query: fan-out already holds the rows, so it derives the same
    effective dict in one pass instead of re-querying each candidate.
    """
    from api.notifier.router import PREFS_VERSION, _default_prefs
    from api.notifier.telegram import SEVERITY_RANK

    base = defaults if defaults is not None else _default_prefs()
    effective = {
        "types": {type_id: dict(pref) for type_id, pref in base["types"].items()},
        "cooldown_scale": base["cooldown_scale"],
        "telegram_chat_ref": base["telegram_chat_ref"],
    }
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


def _telegram_recipients(
    db: Any, event: Any, *, cache: Optional[dict[str, Any]] = None
) -> list[tuple[Any, dict]]:
    """``(user_id, effective_prefs)`` pairs that may receive ``event``.

    Enumeration only: global events (``user_id IS NULL``) go to users with
    a ``notifier.prefs`` row; user-scoped events go to their owner alone.
    Effective prefs are the catalog defaults overlaid with the stored blob
    (the same overlay as ``router._effective_prefs``) derived from the rows
    fetched here in one pass, never a per-user query. Severity is
    pre-filtered at the channel floor (``max(per-type, high)``, telegram.py)
    so below-high events cost no prefs queries at all; ``.telegram``
    re-gates every pair regardless.

    ``cache`` is a per-batch memo from the caller: a tick fans out several
    events and every one of them needs the same prefs rows and catalog
    defaults, so without it a batch of N events runs N identical queries.
    """
    from api.notifier.router import PREFS_SCOPE, _default_prefs, _get_prefs_row
    from api.notifier.telegram import DEFAULT_TELEGRAM_MIN_SEVERITY, SEVERITY_RANK
    from db.models import UserSavedConfig

    def prefs_row(user_id: Any) -> Any:
        """The user's prefs row, loaded at most once per batch."""
        if cache is None:
            return _get_prefs_row(db, user_id)
        rows = cache.setdefault("prefs_rows", {})
        if user_id not in rows:
            rows[user_id] = _get_prefs_row(db, user_id)
        return rows[user_id]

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
    rows_by_user: dict[Any, Any] = {}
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
            effective = _effective_prefs_from_row(prefs_row(owner_id))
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
        rows_by_user[owner_id] = prefs_row(owner_id)
    else:
        rows = cache.get("global_rows") if cache is not None else None
        if rows is None:
            # One row per user: the window bounds each fetch, the recipient
            # set itself is inherently O(users) (it is the fan-out target).
            rows = list(
                _stream_rows(
                    db.query(UserSavedConfig)
                    .with_entities(
                        UserSavedConfig.user_id,
                        UserSavedConfig.version,
                        UserSavedConfig.config,
                    )
                    .filter(
                        UserSavedConfig.scope == PREFS_SCOPE,
                        UserSavedConfig.name == "",
                    )
                )
            )
            if cache is not None:
                # Every global event in the batch sees the same table read.
                cache["global_rows"] = rows
        for row in rows:
            # .first() semantics: the first stored row per user wins.
            rows_by_user.setdefault(row.user_id, row)
        candidate_ids = [
            row.user_id
            for row in rows
            if _stored_telegram_opted_in(getattr(row, "config", None), str(event_type))
        ]

    recipients: list[tuple[Any, dict]] = []
    defaults = cache.get("defaults") if cache is not None else None
    if defaults is None:
        # The catalog defaults are identical for every event in the batch.
        defaults = _default_prefs()
        if cache is not None:
            cache["defaults"] = defaults
    for user_id in candidate_ids:
        effective = _effective_prefs_from_row(rows_by_user.get(user_id), defaults)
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
    # One memo for the whole batch: the prefs rows and catalog defaults are
    # the same for every event, so a tick loads them once, not once per event.
    cache: dict[str, Any] = {}
    for event in created_events:
        try:
            recipients = _telegram_recipients(db, event, cache=cache)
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
_TV_COOKIES_WARNED_UNIVERSES: set[str] = set()
# A missing-cookie config fault does not heal within a tick, so a failed
# universe backs off for _TV_COOKIES_RETRY_SEC instead of re-running the
# snapshot every interval (the wasted-work half of #10). One warning per
# failure episode; the detailed traceback stays at debug level.
_TV_COOKIES_BACKOFF: dict[str, float] = {}
_TV_COOKIES_RETRY_SEC = 300


def _is_tv_cookies_unavailable(exc: BaseException) -> bool:
    """True for the TradingView no-cookies config fault.

    Matches by isinstance when importable, else falls back to class-name
    matching so the guard does not hard-depend on the api.tv import path.
    """
    try:
        from api.tv.client import TvCookiesUnavailable
    except Exception:
        TvCookiesUnavailable = None  # type: ignore[assignment,misc]
    if TvCookiesUnavailable is not None and isinstance(exc, TvCookiesUnavailable):
        return True
    return type(exc).__name__ == "TvCookiesUnavailable"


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


# --- NIFTY 500 5m move (global limb): membership + env threshold ------------
NIFTY500_MEMBERS_TTL_SEC = 3600
NIFTY500_MOVE_5M_PCT_ENV = "NOTIFIER_NIFTY500_MOVE_5M_PCT"
_NIFTY500_MEMBERS_CACHE: dict[str, Any] = {"members": None, "at": 0.0}


def bust_nifty500_members_cache() -> None:
    """Drop the cached NIFTY 500 member set (test isolation)."""
    _NIFTY500_MEMBERS_CACHE.update({"members": None, "at": 0.0})


def _cached_nifty500_members() -> set[str]:
    """Member symbols via the canonical loader, cached for the TTL window.

    A load failure (exception/None/empty) caches an empty set for the TTL
    and logs once for that window; the limb then skips without failing ticks.
    """
    mono = time.monotonic()
    cached = _NIFTY500_MEMBERS_CACHE.get("members")
    if cached is not None and mono - float(_NIFTY500_MEMBERS_CACHE["at"]) < NIFTY500_MEMBERS_TTL_SEC:
        return cached
    try:
        from chart_patterns.index_members import members_for_index

        symbols = members_for_index("NIFTY500")
    except Exception:
        symbols = None
    members = {
        str(s).strip().upper() for s in (symbols or []) if str(s).strip()
    }
    if not members:
        logger.warning("notifier NIFTY500 membership load failed; skipping nifty500 limb")
    _NIFTY500_MEMBERS_CACHE.update({"members": members, "at": mono})
    return members


def _nifty500_move_threshold_pct() -> float:
    """``NOTIFIER_NIFTY500_MOVE_5M_PCT`` clamped to [0.05, 2.0]; default 0.3."""
    raw = os.getenv(NIFTY500_MOVE_5M_PCT_ENV)
    if raw is None:
        return float(NIFTY500_MOVE_5M_PCT)
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return float(NIFTY500_MOVE_5M_PCT)
    if not math.isfinite(value):
        return float(NIFTY500_MOVE_5M_PCT)
    return min(2.0, max(0.05, value))


NIFTY500_DIGEST_ENV = "NOTIFIER_NIFTY500_DIGEST"
NIFTY500_DIGEST_TOP_N = 10
_NIFTY500_DIGEST_BUCKET_SEC = 300
_NIFTY500_DIGEST_BUFFER: dict[int, dict[str, dict[str, Any]]] = {}


def _nifty500_digest_enabled() -> bool:
    return str(os.getenv(NIFTY500_DIGEST_ENV) or "").strip().lower() in {
        "1",
        "true",
        "yes",
        "on",
    }


def bust_nifty500_digest_buffer() -> None:
    _NIFTY500_DIGEST_BUFFER.clear()


def _nifty500_mover_of(cand: Any) -> Optional[dict[str, Any]]:
    if not isinstance(cand, Mapping):
        return None
    payload = cand.get("payload") if isinstance(cand.get("payload"), Mapping) else {}
    symbol = str(payload.get("symbol") or cand.get("symbol") or "").strip().upper()
    change = _watch_finite(
        payload.get("change_5m") if "change_5m" in payload else cand.get("change_5m")
    )
    if not symbol or change is None:
        return None
    direction = payload.get("direction") or cand.get("direction")
    if direction not in ("bullish", "bearish"):
        direction = "bullish" if change > 0 else "bearish"
    return {"symbol": symbol, "change_5m": change, "direction": direction}


def _digest_window_iso(value: Any) -> Optional[str]:
    if value is None or isinstance(value, str):
        return value
    if isinstance(value, datetime):
        return _now_ist(value).isoformat()
    epoch = _watch_finite(value)
    return datetime.fromtimestamp(epoch, tz=_IST).isoformat() if epoch is not None else None


def aggregate_candidates(
    cands: Iterable[Any],
    *,
    window_start: Any = None,
    window_end: Any = None,
    limit: int = NIFTY500_DIGEST_TOP_N,
) -> dict[str, Any]:
    by_symbol: dict[str, dict[str, Any]] = {}
    for cand in cands or []:
        mover = _nifty500_mover_of(cand)
        if mover is not None:
            by_symbol[mover["symbol"]] = mover
    ordered = sorted(
        by_symbol.values(), key=lambda m: (-abs(m["change_5m"]), m["symbol"])
    )
    cap = _watch_finite(limit)
    top = ordered[: int(cap)] if cap is not None and cap > 0 else ordered
    return {
        "digest": True,
        "window_start": _digest_window_iso(window_start),
        "window_end": _digest_window_iso(window_end),
        "movers": top,
        "count": len(ordered),
    }


def _buffer_nifty500_digest_candidate(cand: Mapping[str, Any], now: datetime) -> None:
    mover = _nifty500_mover_of(cand)
    if mover is None:
        return
    bucket = int(_now_ist(now).timestamp()) // _NIFTY500_DIGEST_BUCKET_SEC
    _NIFTY500_DIGEST_BUFFER.setdefault(bucket, {})[mover["symbol"]] = mover


def _nifty500_digest_candidate(
    bucket: int, movers: Iterable[Any], now: datetime
) -> dict[str, Any]:
    start = datetime.fromtimestamp(bucket * _NIFTY500_DIGEST_BUCKET_SEC, tz=_IST)
    end = datetime.fromtimestamp((bucket + 1) * _NIFTY500_DIGEST_BUCKET_SEC, tz=_IST)
    payload = aggregate_candidates(movers, window_start=start, window_end=end)
    listed = payload["movers"]
    body = "NIFTY 500 movers: " + ", ".join(
        f"{m['symbol']} {m['change_5m']:+.2f}%" for m in listed
    )
    extra = payload["count"] - len(listed)
    if extra > 0:
        body += f" (+{extra} more)"
    return {
        "event_type": "nifty500_move_5m",
        "entity_kind": "index",
        "entity_id": "NIFTY500",
        "symbol": None,
        "sector": None,
        "direction": None,
        "severity": "info",
        "title": "NIFTY 500 movers",
        "body": body[:500],
        "payload": payload,
        "dedupe_key": f"digest:{bucket}",
        "occurred_at": now,
    }


def _pending_nifty500_digests(
    now: datetime,
) -> tuple[list[dict[str, Any]], list[int]]:
    now_epoch = _now_ist(now).timestamp()
    ready = sorted(
        bucket
        for bucket, movers in _NIFTY500_DIGEST_BUFFER.items()
        if movers and (bucket + 1) * _NIFTY500_DIGEST_BUCKET_SEC <= now_epoch
    )
    candidates = [
        _nifty500_digest_candidate(bucket, _NIFTY500_DIGEST_BUFFER[bucket].values(), now)
        for bucket in ready
    ]
    return candidates, ready


def _drop_nifty500_digest_buckets(buckets: Iterable[int]) -> None:
    for bucket in buckets:
        _NIFTY500_DIGEST_BUFFER.pop(int(bucket), None)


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
            threshold_pct = _WATCH_PCT_DEFAULT_THRESHOLD[kind]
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
        if timeframe not in ("1m", "5m", "15m", "1D"):
            return None
        if timeframe == "1D" and int(raw_period) not in (20, 50, 200):
            # Mirror watch_rules (V808 conditional): the daily snapshot
            # supplies only sma20/50/200, so other 1D periods would be
            # saved-but-inert. Intraday computes from completed bars (any
            # period 2..200, Phase B).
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
            PRICE_MOVE_1M_COOLDOWN_SEC
            if kind == "pct_move_1m"
            else PRICE_MOVE_COOLDOWN_SEC
            if kind in _WATCH_PCT_KINDS
            else 900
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

        rows = list(
            _stream_rows(
                db.query(UserSavedConfig)
                .with_entities(
                    UserSavedConfig.user_id,
                    UserSavedConfig.version,
                    UserSavedConfig.config,
                )
                .filter(
                    UserSavedConfig.scope == WATCHLIST_SCOPE,
                    UserSavedConfig.name == "",
                )
            )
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


def bust_index_alert_cache() -> None:
    """Reset the index-alerts loader cache (test isolation / explicit bust)."""
    _INDEX_ALERT_CACHE.update(
        {
            "entries": None,
            "at": 0.0,
            "bind": None,
            "failed_at": None,
            "failure_logged": False,
            "last_load_failed": False,
        }
    )


def _index_alert_sort_key(entry: Mapping[str, Any]) -> tuple:
    uid = entry.get("user_id")
    uid_key: tuple = (0, uid, "") if isinstance(uid, int) and not isinstance(uid, bool) else (1, 0, str(uid or ""))
    return (
        uid_key,
        str(entry.get("index") or ""),
        str(entry.get("kind") or "level"),
        float(entry.get("level") or 0.0),
        str(entry.get("direction") or ""),
        str(entry.get("alert_id") or ""),
    )


def _normalise_index_alert_entries(raw: Any) -> list[dict[str, Any]]:
    """Tolerant entry normaliser for loader output / injected tick entries.

    Accepts loader-shaped entry dicts, stored alert items carrying a
    ``user_id``, ``(user_id, item)`` pairs, a ``{"items": [...]}`` payload,
    or a ``{user_id: [items]}`` mapping. Bad entries drop alone; disabled
    alerts drop; output is deterministically sorted (the tick then shares its
    caps fairly across the sorted alerts).
    """
    candidates: list[tuple[Any, Any]] = []

    def _collect(value: Any, uid_hint: Any = None) -> None:
        if value is None:
            return
        if isinstance(value, Mapping) and isinstance(value.get("items"), list):
            for item in value["items"]:
                _collect(item, uid_hint)
            return
        if isinstance(value, Mapping) and value and all(
            isinstance(v, (list, tuple)) for v in value.values()
        ) and not any(k in value for k in ("level", "threshold", "index")):
            for uid_key, group in value.items():
                for item in group:
                    _collect(item, uid_key)
            return
        if isinstance(value, (list, tuple, set)):
            for item in value:
                _collect(item, uid_hint)
            return
        candidates.append((uid_hint, value))

    _collect(raw)
    entries: list[dict[str, Any]] = []
    seen_ids: set[tuple[Any, str]] = set()
    for uid_hint, item in candidates:
        uid = uid_hint
        alert_map: Any = item
        if isinstance(item, (list, tuple)) and len(item) == 2 and isinstance(item[1], Mapping):
            uid, alert_map = item[0], item[1]
        if not isinstance(alert_map, Mapping):
            continue
        if uid is None:
            uid = alert_map.get("user_id", alert_map.get("uid", alert_map.get("owner_id")))
        if uid is None:
            continue
        if alert_map.get("enabled") is False:
            continue
        alert_id = str(alert_map.get("alert_id") or alert_map.get("id") or "").strip()
        if not alert_id or len(alert_id) > 36:
            continue
        canonical = canonical_index_id(alert_map)
        if canonical is None or canonical not in _INDEX_CANONICAL_IDS:
            continue
        kind_raw = alert_map.get("kind")
        kind = str(kind_raw or "level").strip().lower().replace("-", "_")
        kind = {"constituent": "constituent_move", "move": "constituent_move"}.get(kind, kind)
        if kind not in ("level", "constituent_move"):
            continue
        level: Optional[float] = None
        threshold_pct: Optional[float] = None
        window_min: Optional[int] = None
        if kind == "level":
            level = _watch_finite(alert_map.get("level", alert_map.get("threshold")))
            if level is None or level <= 0:
                continue
            dir_raw = str(alert_map.get("direction") or "any").strip().lower()
            direction = {"up": "above", "down": "below", "both": "any", "crosses": "any"}.get(
                dir_raw, dir_raw
            )
            if direction not in ("any", "above", "below"):
                continue
            fingerprint = index_level_fingerprint(canonical, float(level), direction)
        else:
            threshold_raw = alert_map.get("threshold_pct")
            if threshold_raw is None:
                threshold_pct = CONSTITUENT_MOVE_DEFAULT_THRESHOLD_PCT
            else:
                threshold_pct = _watch_finite(threshold_raw)
                if threshold_pct is None:
                    continue
            if not (0 < threshold_pct <= CONSTITUENT_MOVE_MAX_THRESHOLD_PCT):
                continue
            window_raw = alert_map.get("window_min")
            if window_raw is None:
                window_min = CONSTITUENT_MOVE_WINDOW_MIN
            else:
                window_value = _watch_finite(window_raw)
                if window_value is None or window_value != int(window_value):
                    continue
                window_min = int(window_value)
            if window_min not in CONSTITUENT_MOVE_SUPPORTED_WINDOWS:
                continue
            dir_raw = str(alert_map.get("direction") or "any").strip().lower()
            direction = {"above": "up", "below": "down", "both": "any", "crosses": "any"}.get(
                dir_raw, dir_raw
            )
            if direction not in ("any", "up", "down"):
                continue
            fingerprint = index_constituent_fingerprint(
                canonical, direction, threshold_pct, window_min
            )
        cooldown_raw = alert_map.get("cooldown_sec")
        if cooldown_raw is None:
            cooldown_sec = 900
        else:
            cooldown_value = _watch_finite(cooldown_raw)
            if (
                cooldown_value is None
                or cooldown_value != int(cooldown_value)
                or not (60 <= cooldown_value <= 86400)
            ):
                continue
            cooldown_sec = int(cooldown_value)
        dedupe_id = (uid, alert_id)
        if dedupe_id in seen_ids:
            continue
        seen_ids.add(dedupe_id)
        entries.append(
            {
                "user_id": uid,
                "alert_id": alert_id,
                "index": canonical,
                "kind": kind,
                "level": float(level) if level is not None else None,
                "direction": direction,
                "enabled": True,
                "cooldown_sec": cooldown_sec,
                "threshold_pct": threshold_pct,
                "window_min": window_min,
                "fingerprint": fingerprint,
            }
        )
    entries.sort(key=_index_alert_sort_key)
    return entries


def load_index_alerts(db: Any, now: Optional[datetime] = None) -> list[dict[str, Any]]:
    """All users' ``notifier.index_alerts`` rules as flat loader entries.

    Cached in-process for ``INDEX_ALERT_TTL_SEC`` (60 s, like the watchlist
    loader) to avoid a full-table read on every tick (#18). Projects only
    the columns needed for normalisation. Stored blobs parse tolerantly
    through ``watch_rules`` — wrong version / non-dict / bad items
    contribute zero rules, bad items drop alone, disabled alerts drop. On
    any load failure the limb is skipped (empty list, log-once until the
    next success) and retried after the TTL — a broken loader must never
    fail the index tick.
    """
    _now_ist(now)  # signature parity / deterministic clock hook
    mono = time.monotonic()
    bind = _watch_cache_bind(db)
    cached_bind = _INDEX_ALERT_CACHE.get("bind")
    same_bind = bind is None or cached_bind is None or bind is cached_bind
    if (
        same_bind
        and _INDEX_ALERT_CACHE.get("entries") is not None
        and mono - float(_INDEX_ALERT_CACHE.get("at") or 0.0) < INDEX_ALERT_TTL_SEC
    ):
        _INDEX_ALERT_CACHE["last_load_failed"] = False
        return _INDEX_ALERT_CACHE["entries"]
    failed_at = _INDEX_ALERT_CACHE.get("failed_at")
    if (
        same_bind
        and failed_at is not None
        and mono - float(failed_at) < INDEX_ALERT_TTL_SEC
    ):
        _INDEX_ALERT_CACHE["last_load_failed"] = True
        return []
    try:
        from api.notifier.watch_rules import normalise_index_alerts_payload
        from db.models import UserSavedConfig

        rows = list(
            _stream_rows(
                db.query(UserSavedConfig)
                .with_entities(
                    UserSavedConfig.user_id,
                    UserSavedConfig.version,
                    UserSavedConfig.config,
                )
                .filter(
                    UserSavedConfig.scope == INDEX_ALERTS_SCOPE,
                    UserSavedConfig.name == "",
                )
            )
        )
    except Exception:
        if not _INDEX_ALERT_CACHE.get("failure_logged"):
            _INDEX_ALERT_CACHE["failure_logged"] = True
            logger.warning(
                "notifier index alerts load failed; skipping index level limb", exc_info=True
            )
        _INDEX_ALERT_CACHE.update(
            {"failed_at": mono, "bind": bind, "last_load_failed": True}
        )
        return []

    raw_entries: list[dict[str, Any]] = []
    for row in rows or []:
        version = getattr(row, "version", INDEX_ALERTS_VERSION)
        if version != INDEX_ALERTS_VERSION:
            continue
        uid = getattr(row, "user_id", None)
        if uid is None:
            continue
        config = getattr(row, "config", None)
        try:
            normalised = normalise_index_alerts_payload(config)
        except Exception:  # noqa: BLE001 - one corrupt blob contributes zero rules
            continue
        for item in normalised.get("items") or []:
            if isinstance(item, Mapping):
                raw_entries.append({**dict(item), "user_id": uid})
    entries = _normalise_index_alert_entries(raw_entries)
    _INDEX_ALERT_CACHE.update(
        {
            "entries": entries,
            "at": mono,
            "bind": bind,
            "failed_at": None,
            "failure_logged": False,
            "last_load_failed": False,
        }
    )
    return entries


#: Canonical index id -> chart_patterns universe id. This is the existing
#: static constituent source used by the rest of the backend; the notifier
#: never keeps its own symbol list.
_INDEX_CONSTITUENT_UNIVERSE = {"NIFTY": "nifty50", "BANKNIFTY": "banknifty"}


def _constituent_symbols_for_index(index: Any) -> set[str]:
    """Constituent symbols for a canonical index id (empty on load failure)."""
    key = str(index or "").strip().upper()
    universe_id = _INDEX_CONSTITUENT_UNIVERSE.get(key)
    if not universe_id:
        return set()
    try:
        from chart_patterns.universes import get_universe

        symbols = get_universe(universe_id)
    except Exception:
        logger.warning(
            "notifier index constituent load failed index=%s", key, exc_info=True
        )
        return set()
    return {str(s).strip().upper() for s in (symbols or []) if str(s).strip()}


def _normalise_constituent_changes(raw: Any) -> dict[str, float]:
    """``{symbol: change_5m}`` from a mapping (floats or rows) or row iterable."""
    changes: dict[str, float] = {}
    if raw is None:
        return changes
    if isinstance(raw, Mapping):
        for symbol, value in raw.items():
            sym = str(symbol or "").strip().upper()
            raw_value = value.get("change_5m") if isinstance(value, Mapping) else value
            change = _watch_finite(raw_value)
            if sym and change is not None:
                changes[sym] = change
        return changes
    for row in raw:
        if not isinstance(row, Mapping):
            continue
        sym = str(row.get("symbol") or "").strip().upper()
        change = _watch_finite(row.get("change_5m"))
        if sym and change is not None:
            changes[sym] = change
    return changes


def _fair_alert_order(entries: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Round-robin alerts across owners so one user cannot monopolise a tick.

    Entries arrive deterministically sorted (owner, index, kind, ...). Grouping
    preserves that order inside each owner; interleaving then gives every owner
    a turn before any owner gets a second one.
    """
    by_owner: dict[Any, list[dict[str, Any]]] = {}
    for entry in entries:
        by_owner.setdefault(entry.get("user_id"), []).append(entry)
    groups = list(by_owner.values())
    ordered: list[dict[str, Any]] = []
    depth = max((len(group) for group in groups), default=0)
    for position in range(depth):
        for group in groups:
            if position < len(group):
                ordered.append(group[position])
    return ordered


def _fair_share(total: int, slots: int, offset: int = 0) -> list[int]:
    """Split ``total`` as evenly as possible over ``slots``.

    The one-unit remainder rotates with ``offset`` so that, when the budget is
    smaller than the number of slots, every slot is first in line eventually
    instead of the same low-sorted ones starving forever.
    """
    if slots <= 0:
        return []
    total = max(0, int(total))
    base, extra = divmod(total, slots)
    offset %= slots
    return [base + (1 if (i - offset) % slots < extra else 0) for i in range(slots)]


def _fair_job_shares(
    total: int, jobs: list[tuple[dict[str, Any], list[str]]], bucket: int
) -> list[int]:
    """Per-alert share of ``total``: split across owners, then inside each owner.

    Two levels keep a scarce budget from landing on one user's alerts just
    because that user sorts first: every owner gets a share before any owner
    gets a second one, then that owner's alerts split it evenly. The remainder
    rotates per bucket so consecutive ticks do not always favour the same ones.
    """
    positions_by_owner: dict[Any, list[int]] = {}
    for position, (entry, _symbols) in enumerate(jobs):
        positions_by_owner.setdefault(entry.get("user_id"), []).append(position)
    groups = list(positions_by_owner.values())
    shares = [0] * len(jobs)
    owner_shares = _fair_share(
        total, len(groups), bucket % len(groups) if groups else 0
    )
    for group, owner_share in zip(groups, owner_shares):
        alert_shares = _fair_share(owner_share, len(group), bucket % len(group))
        for position, share in zip(group, alert_shares):
            shares[position] = share
    return shares


def _evaluate_constituent_move_alerts(
    store: Any,
    entries: list[dict[str, Any]],
    changes: Mapping[str, float],
    now_ist: datetime,
    expires: datetime,
    *,
    max_evaluated: Optional[int] = None,
    max_emits: Optional[int] = None,
) -> tuple[list[dict], int, bool]:
    """Evaluate ``constituent_move`` index alerts against this tick's 5m changes.

    One state row per (user, alert, symbol) carries the cooldown and the
    canonical-params fingerprint (a changed rule reseeds). Candidates are
    stamped with ``indexconst:{user}:{alert}:{symbol}:{5m bucket}`` so the
    unique dedupe key is the cross-process backstop. Returns ``(candidates,
    evaluated, capped)``.

    The caps are a shared budget, not a first-come prize: alerts are ordered
    round-robin across owners and each alert gets an equal share of both
    ``max_evaluated`` and ``max_emits`` (the remainder rotates per 5m bucket).
    An alert that exhausts its share keeps its detector state untouched, so
    the crossing is retried on a later tick instead of being lost behind a
    higher-ranked alert. A single alert still receives the full caps.
    """
    if max_evaluated is None:
        max_evaluated = CONSTITUENT_MOVE_MAX_EVALUATED_PER_TICK
    if max_emits is None:
        max_emits = CONSTITUENT_MOVE_MAX_EMITS_PER_TICK
    candidates: list[dict] = []
    evaluated = 0
    capped = False
    members_by_index: dict[str, set[str]] = {}
    jobs: list[tuple[dict[str, Any], list[str]]] = []
    for entry in _fair_alert_order(entries):
        index = str(entry.get("index") or "")
        if index not in members_by_index:
            members_by_index[index] = _constituent_symbols_for_index(index)
        members = members_by_index[index]
        if not members:
            continue
        symbols = [symbol for symbol in sorted(members) if symbol in changes]
        if symbols:
            jobs.append((entry, symbols))
    bucket = int(now_ist.timestamp()) // 300
    eval_shares = _fair_job_shares(max_evaluated, jobs, bucket)
    emit_shares = _fair_job_shares(max_emits, jobs, bucket)
    starved: list[tuple[Any, str, int]] = []
    for (entry, symbols), eval_share, emit_share in zip(jobs, eval_shares, emit_shares):
        index = str(entry.get("index") or "")
        uid = entry["user_id"]
        alert_id = str(entry["alert_id"])
        threshold = float(entry["threshold_pct"])
        rule = {
            "id": alert_id,
            "alert_id": alert_id,
            "index": index,
            "kind": "constituent_move",
            "threshold_pct": threshold,
            "direction": entry["direction"],
            "window_min": entry["window_min"],
            "cooldown_sec": entry["cooldown_sec"],
            "enabled": True,
        }
        used_eval = 0
        used_emit = 0
        hit_cap = False
        for symbol in symbols:
            if used_eval >= eval_share or used_emit >= emit_share:
                hit_cap = True
                break
            used_eval += 1
            evaluated += 1
            change = changes[symbol]
            state_key = f"indexconst:{uid}:{alert_id}:{symbol}"
            prev = store.get(state_key, now=now_ist)
            if isinstance(prev, Mapping) and prev.get("fingerprint") != entry["fingerprint"]:
                prev = None
            try:
                new_state, found = detect_constituent_move(
                    prev,
                    {"symbol": symbol, "change_5m": change},
                    rule,
                    now_ist,
                )
            except Exception:
                logger.warning(
                    "notifier index constituent detector failed index=%s user_id=%s alert_id=%s symbol=%s",
                    index,
                    uid,
                    alert_id,
                    symbol,
                    exc_info=True,
                )
                continue
            if not isinstance(new_state, Mapping) or not new_state:
                continue
            found_list = [found] if isinstance(found, Mapping) else list(found or [])
            if len(found_list) > emit_share - used_emit:
                # Never advance state for a crossing we cannot emit: the next
                # tick re-detects it instead of silently losing it.
                hit_cap = True
                break
            # No seed row for a non-crossing first sight: the detector emits on
            # the first crossing anyway, so persisting a seed for every
            # constituent on every tick would only add writes.
            if prev is not None or found_list:
                state_to_put = dict(new_state)
                state_to_put["fingerprint"] = entry["fingerprint"]
                store.put(state_key, state_to_put, expires_at=expires)
            for cand in found_list:
                if not isinstance(cand, Mapping):
                    continue
                clone = dict(cand)
                clone["user_id"] = uid
                clone["dedupe_key"] = f"indexconst:{uid}:{alert_id}:{symbol}:{bucket}"
                clone["event_type"] = "index_constituent_move"
                clone["entity_kind"] = "symbol"
                clone["entity_id"] = symbol
                clone["symbol"] = symbol
                payload = (
                    dict(clone.get("payload"))
                    if isinstance(clone.get("payload"), Mapping)
                    else {}
                )
                payload.setdefault("index", index)
                payload["alert_id"] = alert_id
                payload["threshold_pct"] = threshold
                payload["window_min"] = entry["window_min"]
                payload["direction_rule"] = entry["direction"]
                payload["bucket"] = bucket
                clone["payload"] = payload
                if not clone.get("occurred_at"):
                    clone["occurred_at"] = now_ist
                candidates.append(clone)
                used_emit += 1
        if hit_cap:
            capped = True
            starved.append((uid, alert_id, len(symbols) - used_eval))
    if capped:
        detail = ",".join(f"{uid}:{aid}" for uid, aid, _left in starved[:20])
        if len(starved) > 20:
            detail += f",...(+{len(starved) - 20})"
        logger.warning(
            "notifier index constituent alerts capped evaluated=%d emitted=%d "
            "max_evaluated=%d max_emits=%d starved_alerts=%d starved=%s",
            evaluated,
            len(candidates),
            max_evaluated,
            max_emits,
            len(starved),
            detail,
        )
    return candidates, evaluated, capped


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


#: Companion state suffix for the per-rule emit high-water mark. Detector
#: state expires at the next session boundary (``_session_state_expires_at``)
#: while events live for the retention window, so a counter reset after a
#: weekend/holiday gap would reuse a dedupe suffix that is still stored and
#: ``create_event`` would insert-or-ignore the new alert as a duplicate. The
#: mirror shares the detector key prefix (so a namespace preload covers it)
#: and expires with the events instead.
_EMIT_HWM_SUFFIX = ":emit_hwm"


def _emit_hwm_key(state_key: str) -> str:
    return f"{state_key}{_EMIT_HWM_SUFFIX}"


def _emit_hwm_expires_at(now: datetime) -> datetime:
    """Event-retention horizon (+1 day margin) for the emit-counter mirror."""
    from api.notifier.retention import resolve_retention_days

    return _now_ist(now) + timedelta(days=resolve_retention_days() + 1)


def _emit_hwm(store: DetectorStateStore, state_key: str, now: datetime) -> int:
    return _watch_state_emit_count(store.get(_emit_hwm_key(state_key), now=now))


def _remember_emit_hwm(
    store: DetectorStateStore,
    state_key: str,
    emit_count: int,
    now: datetime,
    *,
    prior_hwm: Optional[int] = None,
) -> None:
    """Persist ``emit_count`` when it exceeds the stored high-water mark.

    ``prior_hwm`` is the HWM the caller already read for this key (the same
    value it used for its ``prev_emit`` floor): re-reading it here was a
    second identical store round-trip per evaluated alert.
    """
    if emit_count <= 0:
        return
    hwm = _emit_hwm(store, state_key, now) if prior_hwm is None else prior_hwm
    if emit_count <= hwm:
        return
    store.put(
        _emit_hwm_key(state_key),
        {"emit_count": emit_count},
        expires_at=_emit_hwm_expires_at(now),
    )


def _watch_fingerprint_mismatch(state: Any, fingerprint: str) -> bool:
    if not isinstance(state, Mapping):
        return False
    stored = state.get("watch_fingerprint")
    return isinstance(stored, str) and stored != fingerprint


def _near_watch_price_move(row: Mapping[str, Any], kind: str, threshold_pct: float) -> bool:
    """Pct seed-persistence guard (``_near_price_move`` at rule thresholds)."""
    key = _WATCH_PCT_ROW_KEY.get(kind, "change")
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

    if kind in _WATCH_SMA_KINDS and str(
        (entry.get("params") or {}).get("timeframe") or "1D"
    ).strip() != "1D":
        # Routing split (Phase B, V850): intraday sma_cross is owned solely
        # by tick_watch_sma_detectors. Exactly one owner per rule/tf — the
        # smacross dedupe stem is shared with the daily limb.
        return []

    if kind in _WATCH_PRICE_KINDS or kind in _WATCH_SMA_KINDS:
        if kind in _WATCH_PRICE_KINDS and _watch_row_price(row) is None:
            return []  # no usable price: skip without advancing state
        fn = price_fn if kind in _WATCH_PRICE_KINDS else sma_fn
        if fn is None:
            _log_watch_fn_missing(kind)
            return []
        suffix = "price_cross" if kind in _WATCH_PRICE_KINDS else "sma_cross"
        key = f"watch:{uid}:{alert_id}:{suffix}"
        prev = store.get(key, now=now_ist)
        hwm = _emit_hwm(store, key, now_ist)
        prev_emit = max(_watch_state_emit_count(prev), hwm)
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
        _remember_emit_hwm(store, key, service_emit, now_ist, prior_hwm=hwm)
        return out

    # pct_move_1m / pct_move_5m / pct_move_day: threaded detect_price_move via W3 wrapper.
    if pct_fn is None:
        _log_watch_fn_missing(kind)
        return []
    key = f"symbol:{symbol}:watch:{uid}:{alert_id}"
    prev = store.get(key, now=now_ist)
    detector_prev = None if _watch_fingerprint_mismatch(prev, fingerprint) else prev
    new_state, found = pct_fn(detector_prev, row, rule, now_ist)
    if not isinstance(new_state, Mapping) or not new_state:
        return []
    found_list = [found] if isinstance(found, Mapping) else list(found or [])
    threshold_pct = float(entry["params"]["threshold_pct"])
    direction_param = entry["params"].get("direction", "any")
    expected_trigger = _WATCH_PCT_TRIGGER_KIND[kind]
    global_threshold = _WATCH_PCT_DEFAULT_THRESHOLD[kind]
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


def _change_5m_by_symbol_from_rows(rows: Any) -> dict[str, float]:
    """{symbol: change_5m} from one snapshot envelope's rows (same tick only)."""
    changes: dict[str, float] = {}
    for row in rows or []:
        if not isinstance(row, Mapping):
            continue
        symbol = str(row.get("symbol") or "").strip().upper()
        if not symbol:
            continue
        value = _watch_finite(row.get("change_5m"))
        if value is not None:
            changes[symbol] = value
    return changes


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


# Bound the completed-job scan used for combo discovery (#22): recent rows
# cover all active (universe,timeframe) combos without scanning full history.
_PATTERN_COMBO_DISCOVERY_LIMIT = 200


def _recent_completed_pattern_combos(db: Any) -> list[tuple[str, str]]:
    """Distinct (universe, timeframe) combos from recent completed jobs.

    Bounded to the newest ``_PATTERN_COMBO_DISCOVERY_LIMIT`` completed rows so
    discovery does not scan the full completed ``pattern_compute_jobs`` history
    (#22). Recent jobs cover active combos; the known-key fallback in
    ``_pattern_state_keys`` keeps the core 1D universes covered.
    """
    from db.models.chart_patterns import PatternComputeJob

    recent = (
        db.query(PatternComputeJob.universe, PatternComputeJob.timeframe)
        .filter(PatternComputeJob.status == "completed")
        .order_by(
            PatternComputeJob.finished_at.desc().nullslast(),
            PatternComputeJob.id.desc(),
        )
        .limit(_PATTERN_COMBO_DISCOVERY_LIMIT)
        .all()
    )
    seen: set[tuple[str, str]] = set()
    combos: list[tuple[str, str]] = []
    for universe, timeframe in recent:
        if not universe or not timeframe:
            continue
        key = (str(universe), str(timeframe))
        if key in seen:
            continue
        seen.add(key)
        combos.append(key)
    return combos


def _pattern_state_keys(db: Any) -> list[str]:
    """Pattern job-diff state keys to monitor on the snapshot tick.

    Known scan universes at 1D (the seeded-store fallback) unioned with
    the distinct completed ``(universe, timeframe)`` combos the job diff
    actually persists (``tick_pattern_detectors``), pattern-disabled
    universes excluded. Discovery failures degrade to the known keys.
    """
    keys = {
        f"pattern:{universe}:1D"
        for universe in ("nifty50", "nifty100", "nifty200", "nifty500", "all_equity")
    }
    try:
        for universe, timeframe in _recent_completed_pattern_combos(db):
            try:
                if not params_for_universe(universe).patterns_enabled:
                    continue
            except ValueError:
                pass  # unknown combo ids keep the historical proceed behaviour
            keys.add(f"pattern:{universe}:{timeframe}")
    except Exception:
        logger.warning(
            "notifier pattern-trigger state discovery failed; using known keys",
            exc_info=True,
        )
    return sorted(keys)


def _finite_float_or_none(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _evaluate_pattern_trigger_crosses(
    db: Any,
    store: DetectorStateStore,
    closes_by_symbol: Mapping[str, float],
    now_ist: datetime,
) -> tuple[list[dict], int]:
    """Continuous trigger monitoring for confirmed pattern identities.

    Runs post-loop on the snapshot tick with this tick's closes (zero
    extra fetches). Only identities persisted by the last completed job
    with status confirmed, job-time ``breakout_score >=`` the breakout
    minimum, a finite level, and no ``trigger_emitted`` flag are
    evaluated. Prev close/side: the in-memory cache when it was seeded
    under the same job id, else the persisted job-time ``last_close``
    with no side (``None`` seeds silently this tick). On a cross,
    ``trigger_emitted`` is merged into the persisted job state (get/put
    that one key, emit-time only)
    so restarts and the next job diff never re-fire the same crossing;
    the dedupe key is the second guard.
    """
    candidates: list[dict] = []
    evaluated = 0
    if not closes_by_symbol:
        return candidates, evaluated
    # Match tick_pattern_detectors' 7-day pattern-state expiry.
    expires = now_ist + timedelta(days=7)
    _pattern_keys = _pattern_state_keys(db)
    _release_read_txn(db)
    for state_key in _pattern_keys:
        try:
            state = store.get(state_key, now=now_ist)
        except Exception:
            logger.warning(
                "notifier pattern-trigger state load failed key=%s", state_key, exc_info=True
            )
            continue
        if not isinstance(state, Mapping):
            continue
        identities = state.get("identities")
        if not isinstance(identities, Mapping) or not identities:
            continue
        for cache_key in [
            key
            for key in _PATTERN_TRIGGER_CLOSE_CACHE
            if key[0] == state_key and key[1] not in identities
        ]:
            del _PATTERN_TRIGGER_CLOSE_CACHE[cache_key]
        state_job_id = str(state.get("job_id") or "")
        emitted: dict[str, float] = {}
        for ident, rec in identities.items():
            if not isinstance(rec, Mapping):
                continue
            if str(rec.get("status") or "") != "confirmed":
                continue
            if rec.get("trigger_emitted"):
                continue
            score = _finite_float_or_none(rec.get("breakout_score"))
            if score is None or score < PATTERN_BREAKOUT_MIN_SCORE:
                continue
            level = _finite_float_or_none(rec.get("breakout_level"))
            if level is None or level <= 0:
                continue
            symbol = str(rec.get("symbol") or "").strip().upper()
            close = _finite_float_or_none(closes_by_symbol.get(symbol)) if symbol else None
            if close is None or close <= 0:
                continue
            evaluated += 1
            cache_key = (state_key, str(ident))
            entry = _PATTERN_TRIGGER_CLOSE_CACHE.get(cache_key)
            if entry is not None and str(entry.get("job_id") or "") == state_job_id:
                prev_close = _finite_float_or_none(entry.get("close"))
                prev_side = entry.get("side")
            else:
                prev_close = _finite_float_or_none(rec.get("last_close"))
                prev_side = None
            direction = str(rec.get("direction") or "")
            crossed, new_side = detect_pattern_trigger_cross(
                prev_close,
                close,
                level,
                direction,
                already_emitted=bool(rec.get("trigger_emitted")),
                prev_side=prev_side,
            )
            _PATTERN_TRIGGER_CLOSE_CACHE[cache_key] = {
                "job_id": state_job_id,
                "close": close,
                "side": new_side,
            }
            if not crossed:
                continue
            # Direction-aware signed pct vs the level (bullish close above
            # is positive; bearish close below is positive), mirroring
            # _status_from_close distance in chart_patterns detectors.
            if direction.strip().lower() == "bearish":
                pct = (level - close) / level * 100.0
            else:
                pct = (close - level) / level * 100.0
            pattern_name = str(rec.get("pattern_name") or "pattern")
            timeframe = str(rec.get("timeframe") or "")
            severity = "high" if score >= PATTERN_BREAKOUT_HIGH_SCORE else "warning"
            candidates.append(
                {
                    "event_type": "pattern_breakout",
                    "entity_kind": "pattern",
                    "entity_id": symbol,
                    "symbol": symbol,
                    "sector": None,
                    "direction": direction or None,
                    "severity": severity,
                    "title": f"{symbol} {pattern_name} breakout"[:200],
                    "body": (
                        f"{symbol} {pattern_name} ({timeframe}) confirmed "
                        f"with breakout score {score:.1f} "
                        f"(pct_to_trigger {pct:+.2f}%)."
                    )[:500],
                    "payload": {
                        "identity_hash": str(ident),
                        "pattern_id": rec.get("pattern_id"),
                        "pattern_name": pattern_name,
                        "timeframe": timeframe,
                        "direction": rec.get("direction"),
                        "previous_status": "confirmed",
                        "status": "confirmed",
                        "breakout_level": level,
                        "trigger_upper": _finite_float_or_none(rec.get("trigger_upper")),
                        "start_date": rec.get("start_date"),
                        "breakout_score": score,
                        "pct_to_trigger": pct,
                        "previous_job_id": state_job_id or None,
                        "curr_job_id": None,
                        "trigger": "continuous_cross",
                        "previous_close": prev_close,
                        "close": close,
                    },
                    "dedupe_key": f"pattern_breakout:{ident}:trigger:{level:g}",
                    "source_job_id": state_job_id or None,
                    "occurred_at": now_ist,
                }
            )
            emitted[str(ident)] = close
        if emitted:
            try:
                fresh = store.get(state_key, now=now_ist)
                if isinstance(fresh, Mapping) and isinstance(fresh.get("identities"), Mapping):
                    fresh_ids = {
                        key: (dict(value) if isinstance(value, Mapping) else value)
                        for key, value in fresh["identities"].items()
                    }
                    changed = False
                    for ident, close in emitted.items():
                        if isinstance(fresh_ids.get(ident), dict):
                            fresh_ids[ident]["trigger_emitted"] = True
                            fresh_ids[ident]["last_close"] = close
                            changed = True
                    if changed:
                        merged = dict(fresh)
                        merged["identities"] = fresh_ids
                        store.put(state_key, merged, expires_at=expires)
            except Exception:
                logger.warning(
                    "notifier pattern-trigger flag persist failed key=%s",
                    state_key,
                    exc_info=True,
                )
    return candidates, evaluated


# --------------------------------------------------------------------------- #
# Abnormal-radar Tier-0 shortlist (pure; reuse this tick's snapshot rows only)
# --------------------------------------------------------------------------- #
_ABNORMAL_PREFILTER_PREFIX = "abnormal_prefilter:"


def _abnormal_tier0_candidates(rows: Any) -> list[dict[str, Any]]:
    """Shortlist abnormal symbols from snapshot rows using ``change`` only.

    Pure adapter: no clock, DB or upstream calls. Repeats across ticks are
    deduped by the caller via the ``abnormal_prefilter:<symbol>`` state keys,
    so this shortlist never enters ``emit_candidates`` or the shared breaker.
    """
    from api.abnormal_radar.config import THRESHOLDS as _abnormal_thresholds

    gate = float(_abnormal_thresholds["MIN_ABS_CHANGE_PCT"])
    shortlist: list[dict[str, Any]] = []
    for row in rows or []:
        if not isinstance(row, Mapping):
            continue
        symbol = str(row.get("symbol") or "").strip().upper()
        if not symbol:
            continue
        change = _watch_finite(row.get("change"))
        if change is None or abs(change) < gate:
            continue
        shortlist.append(
            {
                "event_type": "abnormal_tier0",
                "entity_kind": "symbol",
                "entity_id": symbol,
                "symbol": symbol,
                "change": change,
                "dedupe_key": f"{_ABNORMAL_PREFILTER_PREFIX}{symbol}",
            }
        )
    return shortlist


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
    """One 30 s snapshot tick: sector turn (#1), price move (#5), 52W (#3), volume spike (#4, India universes only), S/R (#9/#10), watchlist rules (per-user, per-row after the globals; watch candidates emit first under the shared breaker), pattern trigger crosses (post-loop, confirmed job identities vs this tick's closes).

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
    store = _buffered_store(db, store)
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
        "pattern_trigger_candidates": 0,
        "pattern_trigger_evaluated": 0,
        "abnormal_prefilter": [],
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
    if time.monotonic() < float(_TV_COOKIES_BACKOFF.get(universe) or 0.0):
        # Backoff after a missing-cookie fault: skip before any snapshot work.
        summary.update({"skipped": True, "reason": "tv_cookies_unavailable"})
        return summary

    fn = snapshot_fn or _default_snapshot
    try:
        from api.market_screen.snapshot import MAX_LIMIT

        limit = MAX_LIMIT
    except Exception:  # pragma: no cover - snapshot module is a hard dep
        limit = 4000
    try:
        try:
            envelope = fn(universe, limit)
        except TypeError:  # tolerate one-arg test doubles
            envelope = fn(universe)
    except Exception as exc:
        if _is_tv_cookies_unavailable(exc):
            _TV_COOKIES_BACKOFF[universe] = time.monotonic() + _TV_COOKIES_RETRY_SEC
            if universe not in _TV_COOKIES_WARNED_UNIVERSES:
                _TV_COOKIES_WARNED_UNIVERSES.add(universe)
                logger.warning(
                    "notifier snapshot tick skipped for universe=%s: TradingView cookies unavailable; "
                    "retrying in %ds and suppressing repeats until they are configured",
                    universe,
                    _TV_COOKIES_RETRY_SEC,
                )
            # Full detail (including the traceback) stays at debug: the
            # warning above is the only operator-facing line per episode.
            logger.debug(
                "notifier snapshot TV cookies detail universe=%s", universe, exc_info=True
            )
            summary.update({"skipped": True, "reason": "tv_cookies_unavailable"})
            return summary
        logger.warning("notifier snapshot tick failed for universe=%s", universe, exc_info=True)
        summary.update({"skipped": True, "reason": "snapshot_error"})
        return summary
    # Cookies worked: a later failure starts a fresh warning episode.
    _TV_COOKIES_BACKOFF.pop(universe, None)
    _TV_COOKIES_WARNED_UNIVERSES.discard(universe)

    if not isinstance(envelope, Mapping):
        summary.update({"skipped": True, "reason": "snapshot_error"})
        return summary
    age_sec = envelope.get("age_sec")
    if envelope.get("stale") or (isinstance(age_sec, (int, float)) and age_sec > STALE_MAX_AGE_SEC):
        summary.update({"skipped": True, "reason": "stale_snapshot"})
        return summary

    rows = envelope.get("rows") or []
    last_close_by_symbol = _last_close_by_symbol_from_rows(rows)
    change_5m_by_symbol = _change_5m_by_symbol_from_rows(rows)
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
    nifty500_india = run_globals and params.key == "india"
    nifty500_members = _cached_nifty500_members() if nifty500_india else set()
    nifty500_thr = _nifty500_move_threshold_pct() if nifty500_india else None
    nifty500_digest = nifty500_india and _nifty500_digest_enabled()
    nifty500_flushed_buckets: list[int] = []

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

    # One namespace preload for every state key this tick touches (symbol
    # incl. S/R, nifty500, volume and watch sub-keys; watch keys; sector and
    # pattern states when the global limbs run): the row loop then serves
    # get/put from memory, and replay persists the changed rows with one
    # flush instead of a PK get + flush per key.
    state_prefixes = ["symbol:", "watch:", _ABNORMAL_PREFILTER_PREFIX]
    if run_globals:
        state_prefixes.append("sector:")
        if params.key == "india":
            state_prefixes.append("pattern:")
    store.preload(state_prefixes)
    _release_read_txn(db)
    candidates: list[dict] = []
    if nifty500_digest:
        digest_candidates, nifty500_flushed_buckets = _pending_nifty500_digests(now_ist)
        candidates.extend(digest_candidates)
    for sector_row in (sector_flow if run_globals else ()):
        if not isinstance(sector_row, Mapping):
            continue
        sector = str(sector_row.get("sector") or "").strip()
        if not sector:
            continue
        key = f"sector:{sector}"
        try:
            new_state, found = detect_sector_turn(
                store.get(key, now=now_ist), sector_row, now_ist, universe=params.key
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
            prev = store.get(key, now=now_ist)
            try:
                new_state, found = detect_price_move(prev, row, now_ist, universe=params.key)
            except Exception:
                logger.warning("notifier price-move detector failed symbol=%s", symbol, exc_info=True)
                found = []
                new_state = None
            if new_state is not None and (prev is not None or found or _near_price_move(row)):
                store.put(key, new_state, expires_at=expires)
            candidates.extend(found)
        if (
            nifty500_india
            and symbol in nifty500_members
            and _watch_finite(row.get("change_5m")) is not None
        ):
            nifty_key = f"symbol:{symbol}:nifty500_5m"
            nifty_prev = store.get(nifty_key, now=now_ist)
            try:
                nifty_state, nifty_found = detect_nifty500_move(
                    nifty_prev, row, now_ist, threshold_pct=nifty500_thr
                )
            except Exception:
                logger.warning(
                    "notifier nifty500-move detector failed symbol=%s", symbol, exc_info=True
                )
                nifty_found, nifty_state = [], None
            if nifty_state is not None and (nifty_prev is not None or nifty_found):
                store.put(nifty_key, nifty_state, expires_at=expires)
            if nifty500_digest:
                for cand in nifty_found:
                    _buffer_nifty500_digest_candidate(cand, now_ist)
            else:
                candidates.extend(nifty_found)
        if vol_india:
            vol_key = f"symbol:{symbol}:vol_spike"
            vol_prev = store.get(vol_key, now=now_ist)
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
                        prev_sr = store.get(sr_key, now=now_ist)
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
                if (
                    watch_entry.get("kind") in _WATCH_SMA_KINDS
                    and str((watch_entry.get("params") or {}).get("timeframe") or "1D")
                    != "1D"
                ):
                    # Routing split (Phase B, V850): intraday sma_cross runs
                    # only in tick_watch_sma_detectors; this per-row limb
                    # owns 1D sma_cross (shared smacross dedupe stem).
                    continue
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

    # Pattern trigger monitor (continuous cross): post-loop over the
    # confirmed identities persisted by the last completed pattern jobs,
    # using this tick's closes. India globals only (US watch_only ticks
    # carry no india pattern closes); own isolation — a failure here
    # never blocks the tick's other limbs or its emit/commit.
    pattern_trigger_candidates: list[dict] = []
    pattern_trigger_evaluated = 0
    if run_globals and params.key == "india":
        try:
            pattern_trigger_candidates, pattern_trigger_evaluated = (
                _evaluate_pattern_trigger_crosses(
                    db, store, last_close_by_symbol, now_ist
                )
            )
        except Exception:
            logger.warning("notifier pattern-trigger limb failed", exc_info=True)
            pattern_trigger_candidates, pattern_trigger_evaluated = [], 0
        candidates.extend(pattern_trigger_candidates)

    # Tier-0 abnormal shortlist: own store namespace, no new upstream calls,
    # and deliberately excluded from emit_candidates / breaker / dedupe.
    abnormal_shortlist: list[dict] = []
    try:
        for cand in _abnormal_tier0_candidates(rows):
            key = cand["dedupe_key"]
            prev = store.get(key, now=now_ist)
            if (
                isinstance(prev, Mapping)
                and _watch_finite(prev.get("change")) == cand["change"]
            ):
                continue
            store.put(
                key,
                {"change": cand["change"], "seen_at": now_ist.isoformat()},
                expires_at=expires,
            )
            abnormal_shortlist.append(cand)
    except Exception:
        logger.warning("notifier abnormal Tier-0 prefilter failed", exc_info=True)
        abnormal_shortlist = []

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
            # Chunked IN windows (_EVENT_DEDUPE_CHUNK), same bound as the
            # pre-emit dedupe check: the watch candidate list is capped at
            # WATCH_MAX_EVALUATED_PER_TICK, but one flat IN() would still be a
            # single unbounded fetch (and a SQLite parameter-limit risk).
            _existing_keys = _existing_dedupe_keys(db, _watch_keys)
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
    store.replay()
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
    if nifty500_flushed_buckets:
        _drop_nifty500_digest_buckets(nifty500_flushed_buckets)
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
            "change_5m_by_symbol": change_5m_by_symbol,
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
            "pattern_trigger_candidates": len(pattern_trigger_candidates),
            "pattern_trigger_evaluated": pattern_trigger_evaluated,
            "abnormal_prefilter": abnormal_shortlist,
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
    index_alerts: Optional[Any] = None,
    index_alert_load_fn: Optional[Callable[..., Any]] = None,
    index_level_fn: Optional[Callable[..., Any]] = None,
    constituent_changes: Optional[Any] = None,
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

    After the index-move limb, per-user index alerts (V854) evaluate against
    the same normalized rows: entries resolve from ``index_alerts`` /
    ``index_alert_load_fn`` when injected, else :func:`load_index_alerts`;
    any loader failure skips only this limb that tick.

    ``constituent_changes`` ({symbol: change_5m}, or snapshot rows) feeds the
    ``constituent_move`` alert kind: each constituent of the alert's index is
    checked against its threshold/direction with a per-(alert, symbol)
    cooldown and the user/alert/symbol/5m-bucket dedupe key.
    """
    now_ist = _now_ist(now)
    store = _buffered_store(db, store)
    # One namespace preload for every index state key this tick touches: the
    # limbs then serve get/put from memory and flush the changed rows once,
    # instead of a PK get + commit per (alert, constituent).
    store.preload(["index:", "indexlevel:", "indexconst:"])
    summary: dict[str, Any] = {
        "skipped": False,
        "reason": None,
        "indexes": 0,
        "candidates": 0,
        "emitted": 0,
        "duplicates": 0,
        "suppressed": 0,
        "by_type": {},
        "index_level_candidates": 0,
        "index_level_evaluated": 0,
        "index_alerts_evaluated": 0,
        "index_alert_load_failed": False,
        "index_level_load_failed": False,
        "index_constituent_candidates": 0,
        "index_constituent_evaluated": 0,
        "index_constituent_capped": False,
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
            new_state, found = detect_index_move(store.get(key, now=now_ist), row, now_ist)
        except Exception:
            logger.warning("notifier index detector failed index=%s", canonical, exc_info=True)
            continue
        store.put(key, new_state, expires_at=expires)
        candidates.extend(found)

    # --- Index level alerts (V854): after the index-move limb, own isolation.
    # Loader/evaluation failures skip only this limb; index-move candidates
    # above still emit below.
    level_candidates: list[dict] = []
    level_evaluated = 0
    level_load_failed = False
    try:
        if index_alerts is not None:
            raw_level_entries: Any = index_alerts
        elif index_alert_load_fn is not None:
            import inspect as _inspect

            try:
                _params = _inspect.signature(index_alert_load_fn).parameters.values()
                _arity = sum(
                    1
                    for _p in _params
                    if _p.kind
                    in (_inspect.Parameter.POSITIONAL_ONLY, _inspect.Parameter.POSITIONAL_OR_KEYWORD)
                )
                _has_var = any(_p.kind is _inspect.Parameter.VAR_POSITIONAL for _p in _params)
            except (TypeError, ValueError):
                _arity, _has_var = 2, False
            raw_level_entries = (
                index_alert_load_fn(db, now_ist) if (_has_var or _arity >= 2) else index_alert_load_fn(db)
            )
        else:
            raw_level_entries = load_index_alerts(db, now_ist)
        alert_entries = _normalise_index_alert_entries(raw_level_entries)
    except Exception:
        logger.warning(
            "notifier index alerts load failed; skipping index level limb", exc_info=True
        )
        alert_entries = []
        level_load_failed = True

    level_entries = [e for e in alert_entries if e.get("kind", "level") == "level"]
    constituent_entries = [e for e in alert_entries if e.get("kind") == "constituent_move"]
    _release_read_txn(db)
    if level_entries and not level_load_failed:
        level_fn = index_level_fn or globals().get("detect_index_level_cross")
        by_index: dict[str, list[dict[str, Any]]] = {}
        for _entry in level_entries:
            by_index.setdefault(str(_entry["index"]), []).append(_entry)
        cap = INDEX_LEVEL_MAX_EVALUATED_PER_TICK
        cap_logged = False
        stop = False
        for canonical, row in normalized.items():
            if stop:
                break
            if row.get("stale") or row.get("error"):
                continue
            for entry in by_index.get(canonical, []):
                if level_evaluated >= cap:
                    if not cap_logged:
                        cap_logged = True
                        logger.warning(
                            "notifier index alerts evaluated cap reached evaluated=%d cap=%d",
                            level_evaluated,
                            cap,
                        )
                    stop = True
                    break
                level_evaluated += 1
                uid = entry["user_id"]
                alert_id = str(entry["alert_id"])
                level_value = float(entry["level"])
                direction_value = str(entry["direction"])
                fingerprint = str(
                    entry.get("fingerprint")
                    or index_level_fingerprint(canonical, level_value, direction_value)
                )
                rule = {
                    "id": alert_id,
                    "alert_id": alert_id,
                    "index": canonical,
                    "level": level_value,
                    "direction": direction_value,
                    "enabled": True,
                    "cooldown_sec": entry["cooldown_sec"],
                    "fingerprint": fingerprint,
                }
                state_key = f"indexlevel:{uid}:{alert_id}"
                try:
                    prev_level_state = store.get(state_key, now=now_ist)
                    level_hwm = _emit_hwm(store, state_key, now_ist)
                    prev_emit = max(
                        _watch_state_emit_count(prev_level_state),
                        level_hwm,
                    )
                    new_level_state, level_found = level_fn(prev_level_state, row, rule, now_ist)
                except Exception:
                    logger.warning(
                        "notifier index level detector failed index=%s user_id=%s alert_id=%s",
                        canonical,
                        uid,
                        alert_id,
                        exc_info=True,
                    )
                    continue
                if not isinstance(new_level_state, Mapping) or not new_level_state:
                    continue
                found_list = (
                    [level_found] if isinstance(level_found, Mapping) else list(level_found or [])
                )
                service_emit = max(prev_emit, _watch_state_emit_count(new_level_state))
                floor_emit = prev_emit
                for cand in found_list:
                    if not isinstance(cand, Mapping):
                        continue
                    cand_payload = (
                        dict(cand.get("payload")) if isinstance(cand.get("payload"), Mapping) else {}
                    )
                    raw_emit = cand_payload.get("emit_count")
                    emit_num = (
                        raw_emit
                        if isinstance(raw_emit, int) and not isinstance(raw_emit, bool) and raw_emit > 0
                        else service_emit + 1
                    )
                    emit_num = max(emit_num, service_emit if raw_emit is None else emit_num)
                    # Never reuse a suffix the retention-window mirror still
                    # remembers (detector state may have just reseeded to 0).
                    if emit_num <= floor_emit:
                        emit_num = floor_emit + 1
                    floor_emit = emit_num
                    service_emit = max(service_emit, emit_num)
                    clone = dict(cand)
                    clone["user_id"] = uid
                    clone["dedupe_key"] = f"indexlevel:{uid}:{alert_id}:{emit_num}"
                    clone["event_type"] = "index_level_cross"
                    clone["entity_kind"] = "symbol"
                    clone["entity_id"] = canonical
                    clone["symbol"] = canonical
                    side_value = cand_payload.get("side") or new_level_state.get("side")
                    payload = dict(cand_payload)
                    payload.setdefault("index", canonical)
                    payload.setdefault("level", level_value)
                    payload.setdefault("direction", direction_value)
                    payload.setdefault("price", _watch_finite(row.get("price")) or _watch_finite(row.get("close")))
                    payload.setdefault("side", side_value)
                    payload["alert_id"] = alert_id
                    payload["emit_count"] = emit_num
                    clone["payload"] = payload
                    if not clone.get("occurred_at"):
                        clone["occurred_at"] = now_ist
                    level_candidates.append(clone)
                state_to_put = dict(new_level_state)
                state_to_put["fingerprint"] = fingerprint
                state_to_put["index_fingerprint"] = fingerprint
                state_to_put["emit_count"] = service_emit
                store.put(state_key, state_to_put, expires_at=expires)
                _remember_emit_hwm(store, state_key, service_emit, now_ist, prior_hwm=level_hwm)
    candidates.extend(level_candidates)

    # --- Index constituent-move alerts: same loader, own cap/state ----------
    constituent_candidates: list[dict] = []
    constituent_evaluated = 0
    constituent_capped = False
    if constituent_entries and not level_load_failed:
        constituent_changes_map = _normalise_constituent_changes(constituent_changes)
        if constituent_changes_map:
            constituent_candidates, constituent_evaluated, constituent_capped = (
                _evaluate_constituent_move_alerts(
                    store,
                    constituent_entries,
                    constituent_changes_map,
                    now_ist,
                    expires,
                )
            )
    candidates.extend(constituent_candidates)

    store.replay()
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
            "index_level_candidates": len(level_candidates),
            "index_level_evaluated": level_evaluated,
            "index_alerts_evaluated": level_evaluated + constituent_evaluated,
            "index_alert_load_failed": level_load_failed,
            "index_level_load_failed": level_load_failed,
            "index_constituent_candidates": len(constituent_candidates),
            "index_constituent_evaluated": constituent_evaluated,
            "index_constituent_capped": constituent_capped,
        }
    )
    return summary


def _pattern_job_is_reuse(job: Any) -> bool:
    """True when a completed pattern job *reuses* an earlier scan's result.

    ``chart_patterns/scan.py`` short-circuits a rescan into a reuse whenever
    the completed session has not changed (weekends/holidays) or the previous
    scan is younger than the freshness TTL. The reused job row is written
    ``completed`` with the source job's counts but carries **no hit rows of
    its own**, so diffing it against the prev state reports every confirmed
    pattern as "vanished" — a false alert storm on every closed-market
    rescan. A reuse carries no new hit information: never diff it.
    """
    raw = getattr(job, "params_json", None)
    if not raw:
        return False
    try:
        params = json.loads(raw) if isinstance(raw, str) else raw
    except (TypeError, ValueError):
        return False
    if not isinstance(params, dict):
        return False
    # Mirror chart_patterns/jobs.py::_overlay_persisted_extras: legacy
    # persisted params carried the per-symbol *count* (int) under ``reused``,
    # so truthiness alone would misread a normal completion as a reuse.
    return params.get("reused") is True or bool(params.get("reused_from"))


def tick_pattern_detectors(
    db: Any,
    store: Optional[DetectorStateStore] = None,
    *,
    now: Optional[datetime] = None,
    last_close_by_symbol: Optional[Mapping[str, float]] = None,
    session_open: Optional[bool] = None,
) -> dict:
    """Poll for new completed pattern jobs and diff them (#7/#8, 60 s cadence).

    Watermark = last processed job id per ``(universe, timeframe)`` in the
    detector state; the first processed job only seeds the baseline.
    ``last_close_by_symbol`` (e.g. from the snapshot tick) is the server
    enrichment close for read-time ``pct_to_trigger`` — never stored.

    ``session_open`` overrides the per-combo market-session gate (``None`` =
    derive it from the combo universe, exactly like the snapshot / index /
    watch-SMA limbs). A closed session skips the combo outright: no diff, no
    event and no state write, so the baseline survives the closed window and
    the diff resumes at the next open.
    """
    now_ist = _now_ist(now)
    store = _buffered_store(db, store)
    summary: dict[str, Any] = {
        "skipped": False,
        "reason": None,
        "combos": 0,
        "candidates": 0,
        "emitted": 0,
        "duplicates": 0,
        "suppressed": 0,
        "skipped_closed": 0,
        "skipped_reused": 0,
    }
    from db.models.chart_patterns import PatternComputeJob, PatternHit

    combos = _recent_completed_pattern_combos(db)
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
        # Market-session gate (same helper as the snapshot/index/watch-SMA
        # limbs): a closed market must not produce pattern notifications —
        # the diff resumes at the next open, with the baseline untouched.
        open_now = (
            session_open if session_open is not None else is_universe_open(universe, now_ist)
        )
        if not open_now:
            summary["skipped_closed"] += 1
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
        if _pattern_job_is_reuse(job):
            # A reuse job carries no hits of its own — diffing it would
            # report every confirmed pattern as "vanished". Leave the
            # baseline on the last real scan and wait for fresh hits.
            summary["skipped_reused"] += 1
            continue
        key = f"pattern:{universe}:{timeframe}"
        prev_state = store.get(key, now=now_ist)
        if prev_state is not None and prev_state.get("job_id") == job.id:
            continue
        # Project only transition-relevant columns (#21): avoids loading full
        # ORM PatternHit objects and to_dict() overhead per job. payload_json is
        # included only so trigger_levels/pct_to_trigger can read trendlines/pivots
        # (used by detect_pattern_transitions) without materializing ORM entities.
        hit_rows = _stream_rows(
            db.query(
                PatternHit.symbol,
                PatternHit.timeframe,
                PatternHit.pattern_id,
                PatternHit.pattern_name,
                PatternHit.direction,
                PatternHit.status,
                PatternHit.breakout_level,
                PatternHit.start_date,
                PatternHit.end_date,
                PatternHit.confidence,
                PatternHit.range_pos,
                PatternHit.payload_json,
            ).filter(PatternHit.job_id == job.id)
        )
        hit_dicts: list[dict] = []
        for row in hit_rows:
            symbol = str(row.symbol or "").strip().upper()
            payload = {}
            raw_payload = row.payload_json
            if raw_payload:
                try:
                    parsed = json.loads(raw_payload)
                    if isinstance(parsed, dict):
                        payload = parsed
                except (ValueError, TypeError):
                    payload = {}
            trendlines = payload.get("trendlines")
            pivots = payload.get("pivots")
            dto = {
                "symbol": symbol,
                "timeframe": row.timeframe,
                "pattern_id": row.pattern_id,
                "pattern_name": row.pattern_name,
                "direction": row.direction,
                "status": row.status,
                "breakout_level": row.breakout_level,
                "start_date": row.start_date,
                "end_date": row.end_date,
                "confidence": row.confidence,
                "range_pos": row.range_pos,
                # Needed by store trigger_levels()/pct_to_trigger() used by the
                # detector; extracted from payload without full to_dict().
                "trendlines": trendlines if isinstance(trendlines, list) else [],
                "pivots": pivots if isinstance(pivots, list) else [],
                "trigger_upper": payload.get("trigger_upper")
                if isinstance(payload.get("trigger_upper"), (int, float))
                and not isinstance(payload.get("trigger_upper"), bool)
                else None,
                "pct_to_trigger": payload.get("pct_to_trigger")
                if isinstance(payload.get("pct_to_trigger"), (int, float))
                and not isinstance(payload.get("pct_to_trigger"), bool)
                else None,
                "last_close": None,
            }
            if last_close_by_symbol:
                close = last_close_by_symbol.get(symbol)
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
        _release_read_txn(db)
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

    store.replay()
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
    if summary["skipped_closed"] and processed == 0:
        summary.update({"skipped": True, "reason": "market_closed"})
    return summary

# --------------------------------------------------------------------------- #
# Watch SMA (V737): completed-candle limb. BACKEND §2.4 chose snapshot-bucket
# synthesis (D); FRESHNESS §5 option B + §6 labelling win here — see the
# artifact README decision note. Snapshot rows are a *presence gate only*:
# no snapshot price ever enters the SMA. True completed closes come from
# the injectable candle_fn (default: fetch_for_timeframe default window).
# --------------------------------------------------------------------------- #
_WATCH_SMA_INTRADAY_TIMEFRAMES = frozenset({"1m", "5m", "15m"})
_WATCH_SMA_SYMBOL_RE = re.compile(r"^[A-Z0-9&._-]{1,32}$")
_WATCH_SMA_MAX_RULES = 5000  # BACKEND §1.4 loader truncation cap
_WATCH_SMA_SEVERITY_RANK = {"info": 0, "warning": 1, "high": 2, "critical": 3}
_WATCH_SMA_PAIR_CACHE: dict[str, Any] = {
    "date": None,
    "pairs": {},  # (symbol, tf) -> {"bars": [...], "bar_time": iso|None, "attempt_at": mono}
    "missing_at": {},  # (symbol, tf) -> mono of last failed/insufficient seed or refresh fetch
    "logged_missing": set(),
}


def _watch_sma_pair_cache_for(now: datetime) -> dict[str, Any]:
    """Date-keyed pair cache (``_SR_BOOK_CACHE`` idiom): a new IST date reseeds."""
    today = _now_ist(now).date().isoformat()
    if _WATCH_SMA_PAIR_CACHE["date"] != today:
        _WATCH_SMA_PAIR_CACHE.update(
            {"date": today, "pairs": {}, "missing_at": {}, "logged_missing": set()}
        )
    return _WATCH_SMA_PAIR_CACHE


def _default_watch_sma_candle_fn(symbol: str, timeframe: str) -> Any:
    """Default-window ``fetch_for_timeframe`` (BACKEND §2.4: no lookback
    variant, so chart-populated cache entries are reused; tail-sliced later)."""
    from chart_patterns.candles import fetch_for_timeframe

    return fetch_for_timeframe(symbol, timeframe)


def _watch_sma_parse_bar_time(value: Any) -> Optional[datetime]:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return _now_ist(parsed)


def _watch_sma_rule_info(user_id: Any, item: Any, alert: Any) -> Optional[dict[str, Any]]:
    """Validate one stored alert into a detector rule + clone metadata.

    Tolerant by design (tick-side): a malformed alert drops alone. 1D
    ``sma_cross`` is *not* handled here — the daily snapshot detector
    (:func:`detectors.detect_watch_sma_daily`) owns that timeframe.
    """
    if not isinstance(item, Mapping) or not isinstance(alert, Mapping):
        return None
    kind = str(alert.get("kind") or "").strip().lower()
    if kind not in ("sma_cross", "watch_sma_cross"):
        return None
    symbol = str(item.get("symbol") or "").strip().upper()
    if not _WATCH_SMA_SYMBOL_RE.match(symbol):
        return None
    market = str(item.get("market") or "india").strip().lower()
    if market != "india":
        return None
    alert_id = str(alert.get("id") or alert.get("alert_id") or "").strip()
    if not alert_id or len(alert_id) > 36:
        return None
    params_raw = alert.get("params") if isinstance(alert.get("params"), Mapping) else {}
    merged: dict[str, Any] = {}
    for key in ("period", "timeframe", "direction", "hysteresis_pct"):
        if alert.get(key) is not None:
            merged[key] = alert.get(key)
    merged.update(dict(params_raw))

    timeframe = str(merged.get("timeframe") or "").strip()
    tf_norm = "1D" if timeframe.lower() in ("1d", "daily", "day", "1day") else timeframe
    if tf_norm not in _WATCH_SMA_INTRADAY_TIMEFRAMES:
        return None
    period_raw = merged.get("period", 20)
    if isinstance(period_raw, bool):
        return None
    try:
        period_float = float(period_raw)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(period_float) or period_float != int(period_float) or not 2 <= int(period_float) <= 200:
        return None
    period = int(period_float)
    direction = str(merged.get("direction") or "above").strip().lower()
    if direction not in ("above", "below", "any"):
        return None
    hysteresis_raw = merged.get("hysteresis_pct", 0.1)
    if isinstance(hysteresis_raw, bool):
        return None
    try:
        hysteresis = float(hysteresis_raw)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(hysteresis) or not 0 <= hysteresis <= 2:
        return None
    cooldown_raw = alert.get("cooldown_sec")
    cooldown = (
        int(cooldown_raw)
        if isinstance(cooldown_raw, int) and not isinstance(cooldown_raw, bool) and 60 <= cooldown_raw <= 86400
        else 900
    )
    floor_raw = alert.get("severity_floor") or alert.get("severity")
    severity_floor = (
        str(floor_raw).strip().lower()
        if isinstance(floor_raw, str) and str(floor_raw).strip().lower() in _WATCH_SMA_SEVERITY_RANK
        else None
    )
    params = {
        "period": period,
        "timeframe": tf_norm,
        "direction": direction,
        "hysteresis_pct": hysteresis,
    }
    rule = {
        "id": alert_id,
        "alert_id": alert_id,
        "kind": "sma_cross",
        "symbol": symbol,
        "market": market,
        "enabled": alert.get("enabled") is not False,
        "cooldown_sec": cooldown,
        "telegram": alert.get("telegram") is True,
        **params,
        "params": dict(params),
    }
    return {
        "user_id": user_id,
        "alert_id": alert_id,
        "symbol": symbol,
        "market": market,
        "timeframe": tf_norm,
        "period": period,
        "direction": direction,
        "severity_floor": severity_floor,
        "telegram": alert.get("telegram") is True,
        "item_id": str(item.get("id") or ""),
        "rule": rule,
    }


def _load_watch_sma_rules(db: Any) -> tuple[list[dict[str, Any]], int]:
    """All enabled intraday ``sma_cross`` rules, deterministic order.

    Reads ``notifier.watchlist`` rows with projected columns (no full ORM
    rows, #19/#20) using the existing tolerant raw parser (the normalised
    watchlist payload does not emit sma_cross rules). Kept uncached so
    direct DB edits apply next tick (matches existing SMA-tick contract);
    the read is lighter via column projection. Query failures propagate to
    the caller's isolated loader guard.
    """
    from db.models import UserSavedConfig

    rows = _stream_rows(
        db.query(UserSavedConfig)
        .with_entities(
            UserSavedConfig.user_id,
            UserSavedConfig.version,
            UserSavedConfig.config,
        )
        .filter(
            UserSavedConfig.scope == WATCHLIST_SCOPE,
            UserSavedConfig.name == "",
        )
        .order_by(UserSavedConfig.user_id)
    )
    infos: list[dict[str, Any]] = []
    dropped = 0
    seen: set[tuple[Any, str]] = set()
    for row in rows:
        user_id = getattr(row, "user_id", None)
        config = getattr(row, "config", None)
        if user_id is None or not isinstance(config, Mapping):
            dropped += 1
            continue
        items = config.get("items")
        if not isinstance(items, list):
            continue
        for item in items:
            if not isinstance(item, Mapping):
                dropped += 1
                continue
            alerts = item.get("alerts")
            if not isinstance(alerts, list):
                continue
            for alert in alerts:
                if isinstance(alert, Mapping):
                    kind = str(alert.get("kind") or "").strip().lower()
                    if kind not in ("sma_cross", "watch_sma_cross", "sma20_daily_cross"):
                        continue
                info = _watch_sma_rule_info(user_id, item, alert)
                if info is None:
                    dropped += 1
                    continue
                if not info["rule"]["enabled"]:
                    continue
                key = (user_id, info["alert_id"])
                if key in seen:
                    dropped += 1
                    continue
                seen.add(key)
                infos.append(info)
    infos.sort(key=lambda i: (str(i["user_id"]), i["symbol"], i["timeframe"], i["alert_id"]))
    if len(infos) > _WATCH_SMA_MAX_RULES:
        dropped += len(infos) - _WATCH_SMA_MAX_RULES
        infos = infos[:_WATCH_SMA_MAX_RULES]
    return infos, dropped


def _watch_sma_presence(snapshot_rows: Any) -> Optional[set[str]]:
    """Symbols present with a usable price; ``None`` disables the gate."""
    if snapshot_rows is None:
        return None
    present: set[str] = set()
    items: Iterable[Any]
    if isinstance(snapshot_rows, Mapping):
        items = [{"symbol": k, "close": v} for k, v in snapshot_rows.items()]
    else:
        try:
            items = list(snapshot_rows)
        except TypeError:
            return set()
    for row in items:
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
                present.add(symbol)
                break
    return present


def _watch_sma_clone_candidate(
    candidate: Mapping[str, Any], info: Mapping[str, Any], *, min_emit: int = 0
) -> Optional[dict]:
    """User-scope + dedupe rewrite + severity floor (BACKEND §2.3/§2.5).

    ``min_emit`` is the retention-window emit high-water mark: a detector
    state that reseeded after its session expiry restarts at 1, which would
    reuse a stored dedupe suffix, so the suffix is bumped past the mark.

    Returns ``None`` when the candidate severity is below the rule floor —
    state has already advanced by then, so a floored cross is consumed.
    """
    severity_floor = info.get("severity_floor")
    if severity_floor:
        try:
            from api.notifier.telegram import SEVERITY_RANK

            rank = SEVERITY_RANK
        except Exception:  # pragma: no cover - telegram rank is the source when present
            rank = _WATCH_SMA_SEVERITY_RANK
        cand_rank = rank.get(str(candidate.get("severity") or "info").lower(), -1)
        if cand_rank < rank.get(str(severity_floor).lower(), 0):
            return None
    cand = dict(candidate)
    payload = dict(cand.get("payload") or {})
    alert_id = str(info["alert_id"])
    emit_count = payload.get("emit_count")
    n = emit_count if isinstance(emit_count, int) and not isinstance(emit_count, bool) else 0
    if min_emit and n <= min_emit:
        n = min_emit + 1
        payload["emit_count"] = n
    payload.update(
        {
            "watch": True,
            "watch_rule_id": alert_id,
            "kind": "sma_cross",
            "telegram": info.get("telegram") is True,
            "severity_floor": severity_floor,
            "sma_source": WATCH_SMA_COMPLETED_SOURCE,
        }
    )
    cand["payload"] = payload
    cand["user_id"] = info["user_id"]
    cand["dedupe_key"] = f"watch:{info['user_id']}:{alert_id}:smacross:{n}"
    return cand


def _watch_sma_fetch_bars(
    candle_fn: Callable[[str, str], Any], symbol: str, timeframe: str, now: datetime
) -> tuple[Any, list[dict]]:
    """One candle_fn call -> (raw, completed bars trimmed to the tail cap)."""
    raw = candle_fn(symbol, timeframe)
    if raw is None:
        return None, []
    try:
        if len(raw) == 0:  # type: ignore[arg-type]
            return raw, []
    except TypeError:
        pass
    bars = watch_sma_completed_bars(raw, timeframe, now)
    return raw, bars[-WATCH_SMA_CACHE_KEEP_BARS:]


def tick_watch_sma_detectors(
    db: Any,
    store: Optional[DetectorStateStore] = None,
    *,
    now: Optional[datetime] = None,
    snapshot_rows: Any = None,
    candle_fn: Optional[Callable[[str, str], Any]] = None,
    session_open: Optional[bool] = None,
) -> dict:
    """One completed-bar SMA cross tick (own-session limb; caller isolates).

    Seeds each needed ``(symbol, timeframe)`` pair once per IST date via
    ``candle_fn`` (default ``fetch_for_timeframe``), capped at
    ``NOTIFIER_WATCH_SMA_MAX_SEEDS_PER_TICK`` (default 5) distinct seeds
    per tick with 300 s backoff on failed/empty/insufficient seed *and*
    refresh fetches (``missing_at``, SR-cache idiom), then evaluates a rule only when
    a *new* completed bar appears for its pair (per-rule
    ``last_bar_time`` in state ``watch-sma:{uid}:{alert_id}``; the pure
    detector re-checks idempotently). Commits + fans out like the other
    tick limbs — wrap in ``_run_tick_in_session`` from the loop so a
    seed stall or failure here can never roll back global detection.
    ``snapshot_rows`` is a presence gate only (see section header).
    """
    now_ist = _now_ist(now)
    store = _buffered_store(db, store)
    summary: dict[str, Any] = {
        "skipped": False,
        "reason": None,
        "rules": 0,
        "pairs": 0,
        "watch_sma_seeded": 0,
        "watch_sma_seed_deferred": 0,
        "watch_sma_seed_failed": 0,
        "watch_sma_seed_backoff": 0,
        "watch_sma_refreshes": 0,
        "watch_sma_refresh_failed": 0,
        "watch_sma_evaluated": 0,
        "watch_sma_candidates": 0,
        "watch_sma_floor_dropped": 0,
        "watch_sma_absent": 0,
        "watch_sma_load_dropped": 0,
        "candidates": 0,
        "emitted": 0,
        "duplicates": 0,
        "suppressed": 0,
        "by_type": {},
    }
    if session_open is None:
        session_open = is_universe_open(SNAPSHOT_UNIVERSE, now_ist)
    if not session_open:
        summary.update({"skipped": True, "reason": "market_closed"})
        return summary
    presence = _watch_sma_presence(snapshot_rows)
    if presence is not None and not presence:
        summary.update({"skipped": True, "reason": "no_snapshot_rows"})
        return summary
    try:
        infos, dropped = _load_watch_sma_rules(db)
    except Exception:
        logger.warning("notifier watch SMA rule load failed", exc_info=True)
        summary.update({"skipped": True, "reason": "load_error"})
        return summary
    summary["watch_sma_load_dropped"] = dropped
    summary["rules"] = len(infos)
    if not infos:
        return summary

    _release_read_txn(db)
    fn = candle_fn or _default_watch_sma_candle_fn
    cache = _watch_sma_pair_cache_for(now_ist)
    pairs: dict[str, Any] = cache["pairs"]
    missing_at: dict[tuple[str, str], float] = cache["missing_at"]
    seed_cap = _env_int(WATCH_SMA_MAX_SEEDS_ENV, WATCH_SMA_MAX_SEEDS_PER_TICK)
    expires = _session_state_expires_at(now_ist)

    grouped: dict[tuple[str, str], list[dict[str, Any]]] = {}
    for info in infos:
        grouped.setdefault((info["symbol"], info["timeframe"]), []).append(info)
    summary["pairs"] = len(grouped)

    candidates: list[dict] = []
    seeds_used = 0
    deferred_pairs = 0
    for (symbol, timeframe), pair_infos in grouped.items():
        if presence is not None and symbol not in presence:
            summary["watch_sma_absent"] += len(pair_infos)
            continue
        pair = (symbol, timeframe)
        entry = pairs.get(pair)
        mono = time.monotonic()
        # A fetch only succeeds for this pair once it yields at least the
        # largest period among its rules; fewer completed bars (or none)
        # pace the next fetch via missing_at instead of refetching per tick.
        required_bars = max(int(info["period"]) for info in pair_infos)
        last_miss = missing_at.get(pair)
        in_backoff = (
            last_miss is not None
            and mono - float(last_miss) < WATCH_SMA_SEED_RETRY_SEC
        )
        if entry is None:
            if in_backoff:
                summary["watch_sma_seed_backoff"] += 1
                continue
            if seeds_used >= seed_cap:
                deferred_pairs += 1
                continue
            seeds_used += 1
            try:
                raw, bars = _watch_sma_fetch_bars(fn, symbol, timeframe, now_ist)
            except Exception:
                logger.warning(
                    "notifier watch SMA seed failed symbol=%s timeframe=%s",
                    symbol, timeframe, exc_info=True,
                )
                raw, bars = None, []
            if (
                raw is None
                or (isinstance(raw, (list, tuple)) and len(raw) == 0)
                or not bars
            ):
                missing_at[pair] = mono
                summary["watch_sma_seed_failed"] += 1
                if pair not in cache["logged_missing"]:
                    cache["logged_missing"].add(pair)
                    logger.warning(
                        "notifier watch SMA seed empty symbol=%s timeframe=%s; "
                        "retrying after %ds",
                        symbol, timeframe, WATCH_SMA_SEED_RETRY_SEC,
                    )
                continue
            if len(bars) < required_bars:
                # Cache the bars (smaller-period rules may still evaluate)
                # but pace the next fetch like a failed seed.
                missing_at[pair] = mono
            else:
                missing_at.pop(pair, None)
            entry = {
                "bars": bars,
                "bar_time": bars[-1]["bar_time"] if bars else None,
                "attempt_at": mono,
            }
            pairs[pair] = entry
            summary["watch_sma_seeded"] += 1
        else:
            bar_time = entry.get("bar_time")
            bar_dt = _watch_sma_parse_bar_time(bar_time) if bar_time else None
            minutes = WATCH_SMA_TIMEFRAME_MINUTES[timeframe]
            due = bar_dt is None or bar_dt + timedelta(minutes=minutes) <= now_ist
            if due and in_backoff:
                summary["watch_sma_seed_backoff"] += 1
            elif due:
                try:
                    raw, bars = _watch_sma_fetch_bars(fn, symbol, timeframe, now_ist)
                except Exception:
                    logger.warning(
                        "notifier watch SMA refresh failed symbol=%s timeframe=%s",
                        symbol, timeframe, exc_info=True,
                    )
                    raw, bars = None, []
                entry["attempt_at"] = mono
                if bars and bars[-1]["bar_time"] != bar_time:
                    entry["bars"] = bars
                    entry["bar_time"] = bars[-1]["bar_time"]
                    summary["watch_sma_refreshes"] += 1
                fetch_ok = (
                    raw is not None
                    and not (isinstance(raw, (list, tuple)) and len(raw) == 0)
                    and bool(bars)
                    and len(bars) >= required_bars
                )
                if fetch_ok:
                    missing_at.pop(pair, None)
                else:
                    missing_at[pair] = mono
                    summary["watch_sma_refresh_failed"] += 1
        bars = entry.get("bars") or []
        if not bars:
            continue
        curr_bar_time = bars[-1].get("bar_time")
        for info in pair_infos:
            key = f"watch-sma:{info['user_id']}:{info['alert_id']}"
            prev_state = store.get(key, now=now_ist)
            if (
                isinstance(prev_state, Mapping)
                and curr_bar_time is not None
                and prev_state.get("last_bar_time") == curr_bar_time
                and prev_state.get("symbol") == symbol
                and prev_state.get("period") == info["period"]
                and prev_state.get("timeframe") == timeframe
                and prev_state.get("direction") == info["direction"]
            ):
                continue
            try:
                new_state, found = detect_watch_sma_completed(
                    prev_state, bars, info["rule"], now_ist
                )
            except Exception:
                logger.warning(
                    "notifier watch SMA detector failed symbol=%s timeframe=%s alert=%s",
                    symbol, timeframe, info["alert_id"], exc_info=True,
                )
                continue
            summary["watch_sma_evaluated"] += 1
            if new_state and new_state != prev_state:
                store.put(key, new_state, expires_at=expires)
            hwm = _emit_hwm(store, key, now_ist)
            for cand in found:
                stamped = _watch_sma_clone_candidate(cand, info, min_emit=hwm)
                if stamped is None:
                    summary["watch_sma_floor_dropped"] += 1
                    continue
                emitted_n = _watch_state_emit_count(stamped.get("payload"))
                if emitted_n > hwm:
                    _remember_emit_hwm(store, key, emitted_n, now_ist, prior_hwm=hwm)
                    hwm = emitted_n
                candidates.append(stamped)

    summary["watch_sma_seed_deferred"] = deferred_pairs
    if deferred_pairs:
        logger.warning(
            "notifier watch SMA seed budget exhausted deferred_pairs=%d cap=%d",
            deferred_pairs, seed_cap,
        )
    store.replay()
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
            "watch_sma_candidates": len(candidates),
            "candidates": len(candidates),
            "emitted": created,
            "duplicates": duplicates,
            "suppressed": suppressed,
            "by_type": by_type,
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
    store = _buffered_store(db, store)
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
    prev = store.get(key, now=now_ist)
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
    store.replay()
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
    # Phase-B completed-candle limb (V850): raw candle fetcher + presence
    # rows. NAME TRAP: watch_sma_fn above is the *daily-detector* fn for
    # tick_snapshot_detectors; watch_candle_fn here is the fetcher.
    watch_snapshot_rows: Any = None,
    watch_candle_fn: Optional[Callable[[str, str], Any]] = None,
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
    # The snapshot tick's change_5m map feeds constituent_move index alerts.
    snapshot_result = results.get("snapshot")
    constituent_changes: dict[str, float] = {}
    if isinstance(snapshot_result, Mapping):
        raw_changes = snapshot_result.get("change_5m_by_symbol")
        if isinstance(raw_changes, Mapping):
            constituent_changes = dict(raw_changes)
    try:
        results["index"] = tick_index_detectors(
            db,
            store,
            now=now_ist,
            index_rows=index_rows,
            ticker_fn=ticker_fn,
            session_open=session_open,
            constituent_changes=constituent_changes,
        )
    except Exception:
        db.rollback()
        logger.warning("notifier index tick failed", exc_info=True)
        results["index"] = {"skipped": True, "reason": "error"}
    # Same-cycle closes from the snapshot limb feed the pattern gate; an
    # explicitly injected map (direct callers/tests) still wins per symbol.
    derived_close: dict[str, float] = {}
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
            db,
            store,
            now=now_ist,
            last_close_by_symbol=effective_close,
            session_open=session_open,
        )
    except Exception:
        db.rollback()
        logger.warning("notifier pattern tick failed", exc_info=True)
        results["patterns"] = {"skipped": True, "reason": "error"}
    # Watch SMA limb: presence rows only (prices never enter the SMA). The
    # loop path runs this in its own session; this sync runner shares the
    # tick session like the other limbs above.
    try:
        presence_rows = watch_snapshot_rows
        if presence_rows is None:
            presence_rows = [
                {"symbol": s, "close": v} for s, v in effective_close.items()
            ]
        results["watch_sma"] = tick_watch_sma_detectors(
            db,
            store,
            now=now_ist,
            snapshot_rows=presence_rows,
            candle_fn=watch_candle_fn,
            session_open=session_open,
        )
    except Exception:
        db.rollback()
        logger.warning("notifier watch SMA tick failed", exc_info=True)
        results["watch_sma"] = {"skipped": True, "reason": "error"}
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
            change_5m_by_symbol: dict[str, float] = {}
            if isinstance(snapshot_summary, Mapping):
                derived = snapshot_summary.get("last_close_by_symbol")
                if isinstance(derived, Mapping):
                    last_close_by_symbol = dict(derived)
                derived_changes = snapshot_summary.get("change_5m_by_symbol")
                if isinstance(derived_changes, Mapping):
                    change_5m_by_symbol = dict(derived_changes)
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
                        lambda db, _rows=fetched_index_rows, _changes=change_5m_by_symbol: tick_index_detectors(
                            db, index_rows=_rows, constituent_changes=_changes
                        ),
                    )
                except Exception:
                    logger.warning("notifier index tick failed", exc_info=True)
            # Watch SMA limb (V737): own session every tick, presence rows
            # from the snapshot summary closes (prices are gate-only here).
            # Isolated like the index limb: seed stalls/failures must not
            # skip the pattern/EOD timers below.
            try:
                await asyncio.to_thread(
                    _run_tick_in_session,
                    factory,
                    lambda db, _rows=[{"symbol": s, "close": v} for s, v in last_close_by_symbol.items()]: tick_watch_sma_detectors(
                        db, snapshot_rows=_rows
                    ),
                )
            except Exception:
                logger.warning("notifier watch SMA tick failed", exc_info=True)
            mono = time.monotonic()
            if mono >= next_pattern:
                pattern_summary = await asyncio.to_thread(
                    _run_tick_in_session,
                    factory,
                    lambda db, _closes=last_close_by_symbol: tick_pattern_detectors(
                        db, last_close_by_symbol=_closes
                    ),
                )
                # Skip-only observability: the loop is otherwise silent on
                # success, so a closed/reused tick needs one info line or the
                # market_closed skip is invisible in logs (restart verify).
                # 60s cadence caps this at <=1/min; open ticks log nothing.
                if isinstance(pattern_summary, Mapping):
                    skipped_reused = pattern_summary.get("skipped_reused") or 0
                    if pattern_summary.get("skipped") or skipped_reused:
                        skip_reason = pattern_summary.get("reason")
                        if not skip_reason and skipped_reused:
                            skip_reason = "skipped_reused"
                        logger.info(
                            "notifier pattern tick skipped reason=%s "
                            "skipped_closed=%s skipped_reused=%s combos=%s",
                            skip_reason,
                            pattern_summary.get("skipped_closed", 0),
                            skipped_reused,
                            pattern_summary.get("combos", 0),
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
