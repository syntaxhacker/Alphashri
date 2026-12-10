"""Notifier retention prune job (PLAN §2.6, §6 decision 7).

Daily job, same slot as the §2.2 EOD tick: deletes ``notifier_events``
older than ``NOTIFIER_RETENTION_DAYS`` (default 30) and expired
``notifier_detector_states`` rows.

Semantics (defined here, pinned by ``tests/notifier/test_retention.py``):

- Events: ``created_at < now - retention_days`` is pruned (strict ``<``,
  mirroring ``purge_old_snapshots`` ``ts < cutoff`` in
  ``api/options_snapshots.py`` and ``st_mtime < cutoff`` in
  ``scripts/backup_db.py``). An event exactly at the cutoff is **kept**.
  ``created_at`` is the retention column (indexed
  ``ix_notifier_events_created_at``); ``NULL`` ages are never pruned.
  Global (``user_id IS NULL``) and user-scoped rows prune identically.
- Reads: deleted explicitly, by ``event_id``, **before** their events.
  The model declares ``ondelete="CASCADE"`` (``db/models/notifier.py``)
  but the prod SQLite engine never enables ``PRAGMA foreign_keys``
  (``SQLITE_PRAGMAS`` in ``db/database.py`` is journal/busy/synchronous/
  cache only), so the cascade cannot be relied on. Explicit deletes are
  engine-independent and make the counts accurate everywhere.
- Detector states: ``expires_at IS NOT NULL AND expires_at <= now`` is
  pruned (mirrors ``service._is_expired``: ``exp <= now``). Exactly at
  ``now`` counts as expired. ``NULL`` expiry means "never expires" and
  is kept (same rule as the state store's ``get``).
- Batching: at most ``batch_size`` events and ``batch_size`` detector
  states per call (oldest events first), so a backlog drains over
  successive daily runs without one long write lock. Reads belonging to
  the selected events are always removed with them.

The core takes a session and ``now`` for testability and commits on
success / rolls back on error (``purge_old_snapshots`` idiom). Wired via
``service.tick_retention_prune``, run by ``notifier_loop`` in the EOD
slot in its own session after reconcile committed in its own.
"""

from __future__ import annotations

import logging
import os
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from db.models.notifier import NotifierDetectorState, NotifierEvent, NotifierRead

try:  # single-source IST (AGENTS.md); fixed offset only if config is absent
    import config as _config

    _IST = _config.IST
except Exception:  # noqa: BLE001
    _IST = timezone(timedelta(hours=5, minutes=30), name="IST")

logger = logging.getLogger(__name__)

__all__ = [
    "DEFAULT_RETENTION_DAYS",
    "DEFAULT_BATCH_SIZE",
    "RETENTION_DAYS_ENV",
    "resolve_retention_days",
    "prune_notifier_retention",
]

# PLAN §2.1/§2.6/§6.7: NOTIFIER_RETENTION_DAYS (default 30), batches of 1000.
DEFAULT_RETENTION_DAYS = 30
DEFAULT_BATCH_SIZE = 1000
RETENTION_DAYS_ENV = "NOTIFIER_RETENTION_DAYS"


def _as_utc(dt: datetime) -> datetime:
    """Naive datetimes are read as UTC: ``now`` bounds the UTC-stored
    ``created_at`` cutoff. Detector-state ``expires_at`` digits are IST
    (see prune body) and are not read this way — cf. ``service._is_expired``,
    which anchors naive to IST."""
    if dt.tzinfo is None or dt.utcoffset() is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def resolve_retention_days(retention_days: Optional[int] = None) -> int:
    """Explicit value wins; else ``NOTIFIER_RETENTION_DAYS``; else 30.

    Env parsing mirrors ``service._env_int`` (invalid or non-positive env
    falls back to the default, so a blank/0 env can never wipe the feed).
    An explicit ``retention_days=0`` is honored (prune everything before
    ``now``); negative values raise ``ValueError``.
    """
    if retention_days is not None:
        days = int(retention_days)
        if days < 0:
            raise ValueError("retention_days must be non-negative")
        return days
    raw = os.getenv(RETENTION_DAYS_ENV)
    if raw is None:
        return DEFAULT_RETENTION_DAYS
    try:
        value = int(raw)
    except ValueError:
        logger.warning(
            "notifier retention: ignoring invalid %s=%r; using default %d",
            RETENTION_DAYS_ENV,
            raw,
            DEFAULT_RETENTION_DAYS,
        )
        return DEFAULT_RETENTION_DAYS
    return value if value > 0 else DEFAULT_RETENTION_DAYS


def prune_notifier_retention(
    db: Any,
    *,
    now: Optional[datetime] = None,
    retention_days: Optional[int] = None,
    batch_size: int = DEFAULT_BATCH_SIZE,
) -> dict:
    """Prune one retention batch; returns a counts dict.

    ``db`` is a SQLAlchemy session (committed here on success, rolled
    back on error). ``now`` defaults to the current UTC time; a naive
    ``now`` is read as UTC (``created_at`` is UTC-stored). Detector-state
    expiry digits are IST — see below. At most ``batch_size`` events (oldest
    ``created_at`` first) and ``batch_size`` detector states are deleted
    per call — call again (next daily run) to drain a larger backlog.
    """
    if batch_size <= 0:
        raise ValueError("batch_size must be positive")
    days = resolve_retention_days(retention_days)
    now_utc = _as_utc(now) if now is not None else datetime.now(timezone.utc)
    cutoff = now_utc - timedelta(days=days)

    try:
        event_ids = [
            row[0]
            for row in db.query(NotifierEvent.id)
            .filter(NotifierEvent.created_at < cutoff)
            .order_by(NotifierEvent.created_at.asc(), NotifierEvent.id.asc())
            .limit(batch_size)
            .all()
        ]
        reads_deleted = 0
        events_deleted = 0
        if event_ids:
            # Explicit first: prod SQLite has no FK pragma, so CASCADE
            # would orphan these reads (see module docstring).
            reads_deleted = int(
                db.query(NotifierRead)
                .filter(NotifierRead.event_id.in_(event_ids))
                .delete(synchronize_session=False)
                or 0
            )
            events_deleted = int(
                db.query(NotifierEvent)
                .filter(NotifierEvent.id.in_(event_ids))
                .delete(synchronize_session=False)
                or 0
            )

        # Detector-state expires_at is written aware-IST but SQLite strips
        # tzinfo on storage, leaving naive IST digits in the column; bind
        # IST digits so <= hits the intended instant (mirrors
        # service._is_expired). Events created_at above is UTC digits and
        # keeps the aware-UTC cutoff unchanged.
        states_cutoff = now_utc.astimezone(_IST).replace(tzinfo=None)
        state_keys = [
            row[0]
            for row in db.query(NotifierDetectorState.state_key)
            .filter(
                NotifierDetectorState.expires_at.isnot(None),
                NotifierDetectorState.expires_at <= states_cutoff,
            )
            .order_by(
                NotifierDetectorState.expires_at.asc(),
                NotifierDetectorState.state_key.asc(),
            )
            .limit(batch_size)
            .all()
        ]
        states_deleted = 0
        if state_keys:
            states_deleted = int(
                db.query(NotifierDetectorState)
                .filter(NotifierDetectorState.state_key.in_(state_keys))
                .delete(synchronize_session=False)
                or 0
            )
        db.commit()
    except Exception:
        db.rollback()
        raise

    counts = {
        "events_deleted": events_deleted,
        "reads_deleted": reads_deleted,
        "detector_states_deleted": states_deleted,
        "retention_days": days,
        "batch_size": batch_size,
        "cutoff": cutoff.isoformat(),
    }
    logger.info(
        "notifier retention prune: events=%d reads=%d detector_states=%d "
        "retention_days=%d batch_size=%d cutoff=%s",
        counts["events_deleted"],
        counts["reads_deleted"],
        counts["detector_states_deleted"],
        days,
        batch_size,
        counts["cutoff"],
    )
    return counts
