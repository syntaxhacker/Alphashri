from datetime import datetime, timezone

from sqlalchemy import Column, Integer, String, Text, DateTime, ForeignKey, Index
from sqlalchemy.sql import func

import config

from ..database import Base
from .base import IdMixin, TimestampMixin, UUIDMixin


class NotifierEvent(IdMixin, UUIDMixin, TimestampMixin, Base):
    __tablename__ = "notifier_events"

    event_type = Column(String(48), nullable=False)
    entity_kind = Column(String(16), nullable=False)  # sector|symbol|index|pattern|level
    entity_id = Column(String(64), nullable=False)  # sector name | symbol | index key
    symbol = Column(String(32), nullable=True)
    sector = Column(String(64), nullable=True)
    direction = Column(String(16), nullable=True)  # bullish|bearish|up|down
    severity = Column(String(16), nullable=False)  # info|warning|high|critical
    title = Column(String(200), nullable=False)
    body = Column(String(500), nullable=True)
    payload_json = Column(Text, nullable=False)  # detector evidence: values, thresholds, job ids, level ids
    dedupe_key = Column(String(160), nullable=False, unique=True)
    # NULL = global feed; non-null reserved for per-user rows (plan §2.3).
    user_id = Column(Integer, ForeignKey("users.id"), nullable=True, index=True)
    source_job_id = Column(String(40), nullable=True)  # pattern job provenance
    occurred_at = Column(DateTime(timezone=True), nullable=False)  # trigger time (detector tick ts, IST)
    # created_at/updated_at from TimestampMixin (server-default tz-aware).

    __table_args__ = (
        Index("ix_notifier_events_created_at", "created_at"),
        Index("ix_notifier_events_type_created", "event_type", "created_at"),
        Index("ix_notifier_events_entity_created", "entity_kind", "entity_id", "created_at"),
        Index("ix_notifier_events_symbol", "symbol"),
        Index("ix_notifier_events_sector", "sector"),
        # Rate-limit / recency counts filter by occurred_at.
        Index("ix_notifier_events_occurred_at", "occurred_at"),
    )

    def to_dict(self) -> dict:
        def _ist(dt, naive_is_ist=False):
            if dt and dt.tzinfo is None:
                # Naive anchor is per-field storage convention: created_at/
                # updated_at are UTC (TimestampMixin func.now()), while
                # occurred_at is IST-aware in Python (detectors/service
                # _now_ist) but SQLite strips tzinfo on reload, leaving the
                # naive IST wallclock. Anchoring occurred_at to UTC would
                # shift it +5:30.
                anchor = config.IST if naive_is_ist else timezone.utc
                dt = dt.replace(tzinfo=anchor).astimezone(config.IST)
            return dt.isoformat() if dt else None

        return {
            "id": self.id,
            "uuid": self.uuid,
            "event_type": self.event_type,
            "entity_kind": self.entity_kind,
            "entity_id": self.entity_id,
            "symbol": self.symbol,
            "sector": self.sector,
            "direction": self.direction,
            "severity": self.severity,
            "title": self.title,
            "body": self.body,
            "payload_json": self.payload_json,
            "dedupe_key": self.dedupe_key,
            "user_id": self.user_id,
            "source_job_id": self.source_job_id,
            "occurred_at": _ist(self.occurred_at, naive_is_ist=True),
            "created_at": _ist(self.created_at),
            "updated_at": _ist(self.updated_at),
        }


class NotifierRead(Base):
    """Per-user acknowledgement of a (usually global) notifier event."""

    __tablename__ = "notifier_reads"

    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    event_id = Column(Integer, ForeignKey("notifier_events.id", ondelete="CASCADE"), primary_key=True)
    read_at = Column(DateTime(timezone=True), nullable=False)

    __table_args__ = (
        Index("ix_notifier_reads_user_read", "user_id", "read_at"),
        # The composite PK leads with user_id; reverse lookups by event
        # (e.g. deleting an event) need their own index.
        Index("ix_notifier_reads_event_id", "event_id"),
    )


class NotifierDetectorState(Base):
    """DB-backed detector prev-state (plan §2.2); DB is source of truth, Redis mirror only."""

    __tablename__ = "notifier_detector_states"

    state_key = Column(String(255), primary_key=True)
    payload_json = Column(Text, nullable=False)
    updated_at = Column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )
    expires_at = Column(DateTime(timezone=True), nullable=True)
