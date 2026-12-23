"""Models for chart-pattern compute jobs and detected pattern hits.

Two tables (see chart_patterns/CONTRACT.md §4):

- ``pattern_compute_jobs`` — one row per bounded scan job (universe + timeframe).
- ``pattern_hits`` — one row per detected pattern for a symbol/job.

The job row is the durable source of truth (jobs.py mirrors live state to Redis).
"""
import json
import math
import uuid

from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    Float,
    Index,
    Integer,
    String,
    Text,
)
from sqlalchemy.sql import func

from .base import Base


class PatternComputeJob(Base):
    """A bounded chart-pattern compute job (universe x timeframe)."""

    __tablename__ = "pattern_compute_jobs"

    id = Column(String(40), primary_key=True)
    universe = Column(String(32), nullable=False)
    timeframe = Column(String(8), nullable=False)
    status = Column(String(16), nullable=False, index=True)
    total = Column(Integer, nullable=False, default=0)
    done = Column(Integer, nullable=False, default=0)
    failed = Column(Integer, nullable=False, default=0)
    skipped = Column(Integer, nullable=False, default=0)
    queue_position = Column(Integer, nullable=True)
    data_through = Column(String(20), nullable=True)
    error = Column(String(500), nullable=True)
    requested_by = Column(Integer, nullable=True)
    params_json = Column(String, nullable=True)
    created_at = Column(DateTime, server_default=func.now(), nullable=False)
    started_at = Column(DateTime, nullable=True)
    finished_at = Column(DateTime, nullable=True)

    __table_args__ = (
        # Last-completed-job lookups filter universe+timeframe+status and order
        # by finished_at; without this the scan stamp does a full table scan.
        Index("ix_pj_universe_tf_status_fin", "universe", "timeframe", "status", "finished_at"),
    )

    def to_dict(self) -> dict:
        return {
            "job_id": self.id,
            "universe": self.universe,
            "timeframe": self.timeframe,
            "status": self.status,
            "total": self.total or 0,
            "done": self.done or 0,
            "failed": self.failed or 0,
            "skipped": self.skipped or 0,
            "queue_position": self.queue_position,
            "data_through": self.data_through,
            "error": self.error,
            "requested_by": self.requested_by,
            "created_at": self.created_at.isoformat() if self.created_at else None,
            "started_at": self.started_at.isoformat() if self.started_at else None,
            "finished_at": self.finished_at.isoformat() if self.finished_at else None,
        }


class PatternHit(Base):
    """A single detected chart pattern for a symbol within a job."""

    __tablename__ = "pattern_hits"

    id = Column(Integer, primary_key=True, autoincrement=True)
    uuid = Column(String(36), nullable=True, unique=True, default=lambda: str(uuid.uuid4()))
    job_id = Column(String(40), nullable=False)
    symbol = Column(String(32), nullable=False)
    name = Column(String(128), nullable=True)
    timeframe = Column(String(8), nullable=False)
    pattern_id = Column(String(48), nullable=False, index=True)
    pattern_name = Column(String(96), nullable=False)
    family = Column(String(24), nullable=False)
    direction = Column(String(12), nullable=False)
    status = Column(String(16), nullable=False)
    quality = Column(String(16), nullable=True)
    confidence = Column(Float, nullable=True)
    start_date = Column(String(20), nullable=True)
    end_date = Column(String(20), nullable=True)
    start_price = Column(Float, nullable=True)
    end_price = Column(Float, nullable=True)
    breakout_level = Column(Float, nullable=True)
    target = Column(Float, nullable=True)
    stop = Column(Float, nullable=True)
    rr = Column(Float, nullable=True)
    bars_ago = Column(Integer, nullable=True)
    volume_confirmed = Column(Boolean, nullable=False, default=False)
    base_days = Column(Integer, nullable=True)
    range_pct = Column(Float, nullable=True)
    range_pos = Column(Float, nullable=True)
    payload_json = Column(Text, nullable=True)
    created_at = Column(DateTime, server_default=func.now(), nullable=False)

    __table_args__ = (
        Index("ix_pattern_hits_job_status", "job_id", "status"),
        # The confidence-first page filters job/timeframe then sorts by
        # (confidence DESC, id DESC) with a LIMIT. These let SQLite walk the
        # index backwards instead of building a temp B-tree for every page.
        Index("ix_ph_job_tf_conf", "job_id", "timeframe", "confidence", "id"),
        Index("ix_ph_tf_conf", "timeframe", "confidence", "id"),
        # Dedupe GROUP BY (MAX(id) per symbol/timeframe/pattern/start_date,
        # store._deduped_base): identity columns in query order, then id;
        # job_id trails so the EXISTS job predicate stays covering.
        Index(
            "ix_ph_dedupe_identity",
            "symbol",
            "timeframe",
            "pattern_id",
            "start_date",
            "id",
            "job_id",
        ),
        # Timeframe-scoped dedupe pages/summaries: same identity walk as above
        # but with the timeframe filter leading, so SQLite never scans every
        # hit of the timeframe into a temp B-tree.
        Index(
            "ix_ph_tf_dedupe",
            "timeframe",
            "symbol",
            "pattern_id",
            "start_date",
            "id",
            "job_id",
        ),
        # Live-storage readers take one created_at window of a job's hits and
        # walk it by id; (job_id, timeframe, confidence, id) still visited every
        # hit of every live job.
        Index("ix_ph_job_created", "job_id", "created_at", "id"),
    )

    def to_dict(self, payload=None) -> dict:
        # ``payload`` is the once-parsed payload_json passed by the read paths;
        # direct callers still get the legacy parse-on-demand behaviour.
        if payload is None:
            payload = {}
            if self.payload_json:
                try:
                    payload = json.loads(self.payload_json)
                except (ValueError, TypeError):
                    payload = {}
        if not isinstance(payload, dict):
            payload = {}
        trendlines = payload.get("trendlines")
        pivots = payload.get("pivots")
        notes = payload.get("notes")
        # Payload promotion for the read-time derived fields (CONTRACT §5):
        # writers currently store none of these, so direct ``to_dict`` callers
        # get the neutral defaults and ``chart_patterns.store`` recomputes the
        # real values on read (they are never persisted — no new columns).
        derived_points = payload.get("key_points")
        derived_display = payload.get("display_status")

        def _payload_number(key):
            value = payload.get(key)
            return (
                float(value)
                if isinstance(value, (int, float))
                and not isinstance(value, bool)
                and math.isfinite(float(value))
                else None
            )
        return {
            "id": self.id,
            "uuid": self.uuid,
            "job_id": self.job_id,
            "symbol": self.symbol,
            "name": self.name,
            "timeframe": self.timeframe,
            "pattern_id": self.pattern_id,
            "pattern_name": self.pattern_name,
            "family": self.family,
            "direction": self.direction,
            "status": self.status,
            "quality": self.quality,
            "confidence": self.confidence,
            "start_date": self.start_date,
            "end_date": self.end_date,
            "start_price": self.start_price,
            "end_price": self.end_price,
            "breakout_level": self.breakout_level,
            "target": self.target,
            "stop": self.stop,
            "rr": self.rr,
            "bars_ago": self.bars_ago,
            "volume_confirmed": bool(self.volume_confirmed),
            "base_days": self.base_days,
            "range_pct": self.range_pct,
            "range_pos": self.range_pos,
            "trendlines": trendlines if isinstance(trendlines, list) else [],
            "notes": notes if isinstance(notes, str) else "",
            "pivots": pivots if isinstance(pivots, list) else [],
            "key_points": derived_points if isinstance(derived_points, list) else [],
            "trigger_upper": _payload_number("trigger_upper"),
            "trigger_lower": _payload_number("trigger_lower"),
            "pct_to_trigger": _payload_number("pct_to_trigger"),
            "display_status": derived_display if isinstance(derived_display, str) else None,
            # Provisional (forming-bar/WS) detections: strict True only, so
            # legacy/absent payloads read False. Promoted here so every read
            # path funneling through to_dict surfaces the flag.
            "provisional": payload.get("provisional") is True,
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }


class PatternImage(Base):
    """Admin-uploaded reference image for a chart pattern (one per pattern).

    Only the stored basename (``<pattern_id>.<ext>``) is persisted; the bytes
    live under ``experiments/data/pattern_images/``. ``to_dict`` exposes the
    public serve URL so the frontend never needs to know the disk layout.
    """

    __tablename__ = "pattern_images"

    pattern_id = Column(String(48), primary_key=True)
    filename = Column(String(255), nullable=False)
    content_type = Column(String(64), nullable=False)
    size = Column(Integer, nullable=False, default=0)
    updated_by = Column(Integer, nullable=True)
    updated_at = Column(
        DateTime,
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    def to_dict(self) -> dict:
        return {
            "pattern_id": self.pattern_id,
            "url": f"/api/chart-patterns/image/{self.pattern_id}",
            "content_type": self.content_type,
            "size": self.size or 0,
            "updated_at": self.updated_at.isoformat() if self.updated_at else None,
        }


class PatternTimeframeConfig(Base):
    """Admin-controlled visibility, ordering and spec for a pattern timeframe."""

    __tablename__ = "pattern_timeframe_config"

    id = Column(String(8), primary_key=True)
    enabled = Column(Boolean, nullable=False, default=True)
    sort_order = Column(Integer, nullable=False, default=0, index=True)
    label = Column(String(16), nullable=True)
    minutes = Column(Integer, nullable=True)
    native = Column(Boolean, nullable=True)
    source_tf = Column(String(8), nullable=True)
    max_lookback_days = Column(Integer, nullable=True)
    min_bars = Column(Integer, nullable=True)
    updated_at = Column(DateTime, server_default=func.now(), onupdate=func.now())
