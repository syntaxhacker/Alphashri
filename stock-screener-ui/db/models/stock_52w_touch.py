"""Model for tracking when stocks touch 52-week highs/lows."""
import uuid
from sqlalchemy import Column, Integer, String, Float, Boolean, DateTime, UniqueConstraint, Index
from sqlalchemy.sql import func

from .base import Base


class Stock52WeekRange(Base):
    """Read-only 52-week high/low projection over ``stock_level_book``.

    ``stock_52w_range`` is a compatibility VIEW over the LevelBook 1D rows, not
    a writable table. Read through this model; write the four ``*_52w`` columns
    on ``StockLevelBook`` instead and never insert/update/delete here.
    """
    __tablename__ = "stock_52w_range"
    __table_args__ = {"info": {"source_view": "stock_52w_range", "read_only": True}}

    symbol = Column(String(32), primary_key=True, index=True)
    high_52w = Column(Float, nullable=False)
    low_52w = Column(Float, nullable=False)
    close = Column(Float, nullable=False)
    days_ago = Column(Integer, nullable=True)
    updated_at = Column(DateTime, server_default=func.now(), nullable=False)

    def to_dict(self) -> dict:
        return {
            "symbol": self.symbol,
            "high_52w": self.high_52w,
            "low_52w": self.low_52w,
            "close": self.close,
            "days_ago": self.days_ago,
            "updated_at": self.updated_at.isoformat() if self.updated_at else None,
        }


class Stock52WeekTouch(Base):
    """Tracks when a stock touches its 52-week high or low.

    This provides historical memory so the screener UI can show
    "touched 52w 2 days ago" instead of just "No".

    Each symbol has at most one record per date (unique constraint on symbol + date).
    """
    __tablename__ = "stock_52week_touches"

    id = Column(Integer, primary_key=True, autoincrement=True)
    uuid = Column(String(36), nullable=True, unique=True, default=lambda: str(uuid.uuid4()))
    symbol = Column(String(32), nullable=False, index=True)
    touched_date = Column(DateTime, nullable=False, index=True)
    touched_price = Column(Float, nullable=False)
    is_high = Column(Boolean, default=True, nullable=False)
    is_current_52w_high = Column(Boolean, default=False, nullable=False)
    created_at = Column(DateTime, server_default=func.now(), nullable=False)

    __table_args__ = (
        UniqueConstraint('symbol', 'touched_date', name='uq_symbol_touched_date'),
        Index('ix_stock_52week_touches_symbol_touched_date', 'symbol', 'touched_date'),
    )

    def __repr__(self):
        return (f"<Stock52WeekTouch(symbol='{self.symbol}', "
                f"touched_date='{self.touched_date}', "
                f"touched_price={self.touched_price}, is_high={self.is_high})>")

    def to_dict(self) -> dict:
        return {
            "id": self.uuid,
            "symbol": self.symbol,
            "touched_date": self.touched_date.isoformat() if self.touched_date else None,
            "touched_price": self.touched_price,
            "is_high": self.is_high,
            "is_current_52w_high": self.is_current_52w_high,
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }