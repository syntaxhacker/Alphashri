"""Persistence for the abnormal-activity radar.

Stores raw depth/quote observations separately from deduplicated detector events
so a rule can be retuned or re-evaluated without losing the upstream evidence.
Timestamps are IST-aware; ``as_of`` and ``effective_date`` stay strings because
feed provenance and exchange effective dates arrive in mixed date/datetime shapes.
"""
from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    Float,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.sql import false as sa_false

from .base import Base, IdMixin


class AbnormalQuoteSnapshot(Base, IdMixin):
    """One Upstox full-depth quote observation for a single instrument."""

    __tablename__ = "abnormal_quote_snapshots"

    instrument_key = Column(String(64), nullable=False, index=True)
    symbol = Column(String(32), nullable=False, index=True)
    ts = Column(DateTime(timezone=True), nullable=False, index=True)
    source = Column(String(32), nullable=False, default="upstox", server_default="upstox")
    as_of = Column(String(32), nullable=True)
    latency_seconds = Column(Float, nullable=True)
    delayed = Column(Boolean, nullable=False, default=False, server_default=sa_false())

    ltp = Column(Float, nullable=True)
    prev_close = Column(Float, nullable=True)
    open = Column(Float, nullable=True)
    high = Column(Float, nullable=True)
    low = Column(Float, nullable=True)
    close = Column(Float, nullable=True)
    volume = Column(Float, nullable=True)
    vwap = Column(Float, nullable=True)
    net_change = Column(Float, nullable=True)
    change_pct = Column(Float, nullable=True)
    lower_circuit_limit = Column(Float, nullable=True)
    upper_circuit_limit = Column(Float, nullable=True)
    circuit_status = Column(String(16), nullable=True)
    total_buy_quantity = Column(Float, nullable=True)
    total_sell_quantity = Column(Float, nullable=True)
    best_bid_qty = Column(Float, nullable=True)
    best_ask_qty = Column(Float, nullable=True)
    buy_levels_json = Column(Text, nullable=True)
    sell_levels_json = Column(Text, nullable=True)
    oi = Column(Float, nullable=True)
    previous_oi = Column(Float, nullable=True)
    year_high = Column(Float, nullable=True)
    year_low = Column(Float, nullable=True)
    cas_eligible = Column(Boolean, nullable=True)
    indicative_imbalance_quantity_total = Column(Float, nullable=True)

    __table_args__ = (
        Index("ix_aqs_symbol_ts", "symbol", "ts"),
        Index("ix_aqs_instrument_key_ts", "instrument_key", "ts"),
    )

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "instrument_key": self.instrument_key,
            "symbol": self.symbol,
            "ts": self.ts.isoformat() if self.ts else None,
            "source": self.source,
            "as_of": self.as_of,
            "latency_seconds": self.latency_seconds,
            "delayed": bool(self.delayed),
            "ltp": self.ltp,
            "prev_close": self.prev_close,
            "open": self.open,
            "high": self.high,
            "low": self.low,
            "close": self.close,
            "volume": self.volume,
            "vwap": self.vwap,
            "net_change": self.net_change,
            "change_pct": self.change_pct,
            "lower_circuit_limit": self.lower_circuit_limit,
            "upper_circuit_limit": self.upper_circuit_limit,
            "circuit_status": self.circuit_status,
            "total_buy_quantity": self.total_buy_quantity,
            "total_sell_quantity": self.total_sell_quantity,
            "best_bid_qty": self.best_bid_qty,
            "best_ask_qty": self.best_ask_qty,
            "buy_levels_json": self.buy_levels_json,
            "sell_levels_json": self.sell_levels_json,
            "oi": self.oi,
            "previous_oi": self.previous_oi,
            "year_high": self.year_high,
            "year_low": self.year_low,
            "cas_eligible": self.cas_eligible,
            "indicative_imbalance_quantity_total": self.indicative_imbalance_quantity_total,
        }


class AbnormalEvent(Base, IdMixin):
    """A deduplicated detector finding with its rule evidence and lifecycle."""

    __tablename__ = "abnormal_events"

    dedupe_key = Column(String(160), nullable=False, index=True)
    symbol = Column(String(32), nullable=False, index=True)
    instrument_key = Column(String(64), nullable=True)
    rule_id = Column(String(64), nullable=False)
    severity = Column(String(16), nullable=False)
    direction = Column(String(16), nullable=True)
    state = Column(String(16), nullable=False, default="active", server_default="active")
    title = Column(String(200), nullable=False)
    body = Column(Text, nullable=True)
    evidence_json = Column(Text, nullable=True)
    score = Column(Float, nullable=True)
    session_date = Column(String(10), nullable=True, index=True)
    occurred_at = Column(DateTime(timezone=True), nullable=False, index=True)
    resolved_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        UniqueConstraint("dedupe_key", name="uq_abnormal_events_dedupe_key"),
        Index("ix_abnormal_events_symbol_occurred_at", "symbol", "occurred_at"),
    )

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "dedupe_key": self.dedupe_key,
            "symbol": self.symbol,
            "instrument_key": self.instrument_key,
            "rule_id": self.rule_id,
            "severity": self.severity,
            "direction": self.direction,
            "state": self.state,
            "title": self.title,
            "body": self.body,
            "evidence_json": self.evidence_json,
            "score": self.score,
            "session_date": self.session_date,
            "occurred_at": self.occurred_at.isoformat() if self.occurred_at else None,
            "resolved_at": self.resolved_at.isoformat() if self.resolved_at else None,
        }


class FnoDebutCohort(Base, IdMixin):
    """A stock entering the F&O segment on a given exchange effective date."""

    __tablename__ = "fno_debut_cohorts"

    symbol = Column(String(32), nullable=False)
    instrument_key = Column(String(64), nullable=True)
    effective_date = Column(String(10), nullable=False)
    lot_size = Column(Integer, nullable=True)
    source = Column(String(32), nullable=False, default="upstox", server_default="upstox")
    as_of = Column(String(32), nullable=True)

    __table_args__ = (
        UniqueConstraint("symbol", name="uq_fno_debut_cohorts_symbol"),
        Index("ix_fno_debut_cohorts_effective_date", "effective_date"),
    )

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "symbol": self.symbol,
            "instrument_key": self.instrument_key,
            "effective_date": self.effective_date,
            "lot_size": self.lot_size,
            "source": self.source,
            "as_of": self.as_of,
        }


class LinkedHoldingEdge(Base, IdMixin):
    """A directional link between a source symbol and a holding-company symbol."""

    __tablename__ = "linked_holding_edges"

    source_symbol = Column(String(32), nullable=False, index=True)
    linked_symbol = Column(String(32), nullable=False, index=True)
    relation = Column(String(32), nullable=False)
    detail = Column(Text, nullable=True)
    source = Column(String(32), nullable=False, default="upstox", server_default="upstox")
    as_of = Column(String(32), nullable=True)

    __table_args__ = (
        UniqueConstraint(
            "source_symbol", "linked_symbol", "relation",
            name="uq_linked_holding_edges",
        ),
        Index("ix_linked_holding_edges_relation", "relation"),
    )

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "source_symbol": self.source_symbol,
            "linked_symbol": self.linked_symbol,
            "relation": self.relation,
            "detail": self.detail,
            "source": self.source,
            "as_of": self.as_of,
        }


__all__ = [
    "AbnormalQuoteSnapshot",
    "AbnormalEvent",
    "FnoDebutCohort",
    "LinkedHoldingEdge",
]
