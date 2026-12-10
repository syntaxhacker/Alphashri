from datetime import datetime
from sqlalchemy import Column, String, Float, DateTime, Index

import config

from ..database import Base
from .base import IdMixin


class PriceSurgeEvent(IdMixin, Base):
    __tablename__ = "price_surge_events"

    symbol = Column(String(20), nullable=False, index=True)
    move_pct = Column(Float, nullable=False)
    direction = Column(String(4), nullable=False)
    price = Column(Float, nullable=True)
    screener_id = Column(String(50), nullable=False)
    screen_label = Column(String(100), nullable=False)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(config.IST), nullable=False)

    # The feed is read newest-first with a "today" filter, so the sort/filter
    # column needs its own index (the default is a full scan + sort).
    __table_args__ = (
        Index("ix_price_surge_events_created_at", "created_at"),
    )

    def to_dict(self) -> dict:
        dt = self.created_at
        if dt and (dt.tzinfo is None or dt.utcoffset() is None):
            # Naive is IST wallclock: created_at defaults to
            # datetime.now(config.IST) but SQLite strips tzinfo on reload.
            # Anchor to IST to preserve the true instant (cf.
            # api/notifier/legacy.py _ist_dt); reading as UTC shifted +5:30.
            dt = dt.replace(tzinfo=config.IST)
        return {
            "id": self.id,
            "symbol": self.symbol,
            "move_pct": self.move_pct,
            "direction": self.direction,
            "price": self.price,
            "screener_id": self.screener_id,
            "screen_label": self.screen_label,
            "created_at": dt.isoformat() if dt else None,
        }
