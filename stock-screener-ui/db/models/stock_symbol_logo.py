"""Symbol -> TradingView logoid mapping."""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import Column, DateTime, String
from sqlalchemy.sql import func

from ..database import Base


class StockSymbolLogo(Base):
    """Maps a trading symbol to its stored logo's ``logoid``."""

    __tablename__ = "stock_symbol_logo"

    symbol = Column(String(64), primary_key=True)
    logoid = Column(String(128), nullable=True)
    updated_at = Column(
        DateTime,
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    def to_dict(self) -> dict:
        return {
            "symbol": self.symbol,
            "logoid": self.logoid,
            "updated_at": self.updated_at.isoformat() if self.updated_at else None,
        }
