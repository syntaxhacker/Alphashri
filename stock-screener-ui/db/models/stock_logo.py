"""Stored SVG logos keyed by TradingView ``logoid``."""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import Column, DateTime, LargeBinary, String
from sqlalchemy.sql import func

from ..database import Base


class StockLogo(Base):
    """One cached logo fetched from TradingView's S3 symbol-logo bucket."""

    __tablename__ = "stock_logo"

    logoid = Column(String(128), primary_key=True)
    symbol = Column(String(64), nullable=True, index=True)
    content_type = Column(String(64), nullable=False, default="image/svg+xml")
    bytes = Column(LargeBinary, nullable=False)
    source_url = Column(String(1024), nullable=True)
    status = Column(String(32), nullable=False, default="stored")
    updated_at = Column(
        DateTime,
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    def to_dict(self) -> dict:
        return {
            "logoid": self.logoid,
            "symbol": self.symbol,
            "content_type": self.content_type,
            "size": len(self.bytes or b""),
            "source_url": self.source_url,
            "status": self.status,
            "updated_at": self.updated_at.isoformat() if self.updated_at else None,
        }
