"""Latest daily LevelBook snapshot per symbol/timeframe.

The daily batch publishes one LevelBook per NSE symbol. The API reads this
table first, so a symbol page does not refetch candles or re-run detectors.
Touch history stays inside the payload (the batch already computes it from the
same bars); a separate history table is only needed once cross-snapshot
analytics are added.
"""

from __future__ import annotations

from sqlalchemy import Column, DateTime, Float, Integer, String, Text, func

from .base import Base


class StockLevelBook(Base):
    __tablename__ = "stock_level_book"

    symbol = Column(String(32), primary_key=True, index=True)
    timeframe = Column(String(8), primary_key=True, default="1D")
    as_of = Column(String(10), nullable=False, index=True)
    schema_version = Column(Integer, nullable=False, default=1)
    spot = Column(Float)
    candle_count = Column(Integer)
    sources_json = Column(Text, nullable=False, default="[]")
    levels_json = Column(Text, nullable=False, default="[]")
    source_hash = Column(String(64), nullable=True)
    # Trailing-252 snapshot incl. latest completed bar (trading/week52/math.py):
    # high = max intraday high, low = min intraday low, close_52w = latest bar
    # close, so low_52w <= close_52w <= high_52w by construction.
    high_52w = Column(Float, nullable=True)
    low_52w = Column(Float, nullable=True)
    close_52w = Column(Float, nullable=True)
    days_ago_52w = Column(Integer, nullable=True)
    low_days_ago_52w = Column(Integer, nullable=True)
    high_touches_52w = Column(Integer, nullable=True)
    low_touches_52w = Column(Integer, nullable=True)
    high_last_touch_52w = Column(String(10), nullable=True)
    low_last_touch_52w = Column(String(10), nullable=True)
    computed_at = Column(DateTime, nullable=True)
    updated_at = Column(DateTime, server_default=func.now(), onupdate=func.now(), nullable=False)

    def to_dict(self) -> dict:
        return {
            "symbol": self.symbol,
            "timeframe": self.timeframe,
            "as_of": self.as_of,
            "schema_version": self.schema_version,
            "spot": self.spot,
            "candle_count": self.candle_count,
            "sources": self.sources_json,
            "levels": self.levels_json,
            "source_hash": self.source_hash,
            "high_52w": self.high_52w,
            "low_52w": self.low_52w,
            "close_52w": self.close_52w,
            "days_ago_52w": self.days_ago_52w,
            "low_days_ago_52w": self.low_days_ago_52w,
            "high_touches_52w": self.high_touches_52w,
            "low_touches_52w": self.low_touches_52w,
            "high_last_touch_52w": self.high_last_touch_52w,
            "low_last_touch_52w": self.low_last_touch_52w,
            "computed_at": self.computed_at.isoformat() if self.computed_at else None,
            "updated_at": self.updated_at.isoformat() if self.updated_at else None,
        }
