"""Model for bounded asynchronous backtest compute jobs.

``backtest_compute_jobs`` is the durable source of truth for the queue in
``backtest/jobs.py``; live state is mirrored to Redis ``backtest_job:{id}``.
"""
import json

from sqlalchemy import Column, DateTime, Index, Integer, String, Text
from sqlalchemy.sql import func

from .base import Base


def _utc_stamp(value) -> str | None:
    """Stamp naive UTC DateTime columns with +00:00 on the API boundary."""
    if value is None:
        return None
    iso = value.isoformat() if hasattr(value, "isoformat") else str(value)
    if getattr(value, "tzinfo", None) is None and not iso.endswith("Z"):
        return f"{iso}+00:00"
    return iso


def _parse_json(raw):
    if not raw:
        return None
    if isinstance(raw, (dict, list)):
        return raw
    try:
        return json.loads(raw)
    except (TypeError, ValueError):
        return None


class BacktestComputeJob(Base):
    """One bounded backtest run submitted through ``/api/backtest/jobs``."""

    __tablename__ = "backtest_compute_jobs"

    id = Column(String(40), primary_key=True)
    status = Column(String(16), nullable=False)
    progress = Column(Integer, nullable=False, default=0)
    stage = Column(String(128), nullable=True)
    error = Column(String(500), nullable=True)
    user_id = Column(Integer, nullable=True)
    include_chart_data = Column(Integer, nullable=False, default=0)
    queue_position = Column(Integer, nullable=True)
    request_json = Column(Text, nullable=True)
    result_json = Column(Text, nullable=True)
    created_at = Column(DateTime, server_default=func.now(), nullable=False)
    started_at = Column(DateTime, nullable=True)
    finished_at = Column(DateTime, nullable=True)

    __table_args__ = (
        Index("ix_btj_status", "status"),
        Index("ix_btj_user_id", "user_id"),
        Index("ix_btj_status_created", "status", "created_at"),
        Index("ix_btj_user_status_created", "user_id", "status", "created_at"),
    )

    def to_dict(self, *, include_result: bool = False) -> dict:
        dto = {
            "job_id": self.id,
            "status": self.status,
            "progress": int(self.progress or 0),
            "stage": self.stage,
            "error": self.error,
            "requested_by": self.user_id,
            "include_chart_data": bool(self.include_chart_data),
            "queue_position": self.queue_position,
            "created_at": _utc_stamp(self.created_at),
            "started_at": _utc_stamp(self.started_at),
            "finished_at": _utc_stamp(self.finished_at),
        }
        if include_result:
            dto["result"] = _parse_json(self.result_json)
            dto["request"] = _parse_json(self.request_json)
        return dto
