import json
from sqlalchemy import Column, Integer, String, Float, DateTime, ForeignKey, UniqueConstraint, Index, text
from sqlalchemy.orm import relationship

from .base import Base, PaperTradingMixin, PythonUpdatedAtMixin


class Trade(PaperTradingMixin, Base):
    __tablename__ = "trades"

    # id, uuid, user_id, bot_id (nullable), strategy_*, symbol, side, quantity, entry_price, entry_time, created_at,
    # stop_loss, take_profit, peak_price, low_price, is_test
    # are provided by PaperTradingMixin (DRY fix for ~7+ line dup with Position; mixin now also covers sl/tp/peak/low/is_test)

    exit_price = Column(Float, nullable=True)
    exit_time = Column(DateTime(timezone=True), nullable=True)
    pnl = Column(Float, nullable=True, default=0.0)
    pnl_pct = Column(Float, nullable=True, default=0.0)
    costs = Column(Float, nullable=True, default=0.0)
    net_pnl = Column(Float, nullable=True, default=0.0)
    exit_reason = Column(String(50), nullable=True)
    notes = Column(String(500), nullable=True, default="")
    reason = Column(String(500), nullable=True, default="")
    source = Column(String(20), nullable=False, default="live")

    user = relationship("User", backref="trades")
    bot = relationship("BotConfig", backref="trades")

    __table_args__ = (
        UniqueConstraint("bot_id", "strategy_id", "symbol", "entry_time", name="uq_trade_bot_strategy_symbol_entry"),
        # NULL-safe identity guards: SQL treats NULLs as distinct in a UNIQUE
        # constraint, so uq_trade_bot_strategy_symbol_entry never fired for
        # journal-imported/legacy rows without a bot or strategy. Partial
        # unique indexes cover each NULL pattern, scoped to the owning user.
        Index(
            "uq_trades_user_strategy_symbol_entry_no_bot",
            "user_id", "strategy_id", "symbol", "entry_time",
            unique=True,
            sqlite_where=text("bot_id IS NULL AND strategy_id IS NOT NULL"),
            postgresql_where=text("bot_id IS NULL AND strategy_id IS NOT NULL"),
        ),
        Index(
            "uq_trades_user_bot_symbol_entry_no_strategy",
            "user_id", "bot_id", "symbol", "entry_time",
            unique=True,
            sqlite_where=text("bot_id IS NOT NULL AND strategy_id IS NULL"),
            postgresql_where=text("bot_id IS NOT NULL AND strategy_id IS NULL"),
        ),
        Index(
            "uq_trades_user_symbol_entry_no_bot_no_strategy",
            "user_id", "symbol", "entry_time",
            unique=True,
            sqlite_where=text("bot_id IS NULL AND strategy_id IS NULL"),
            postgresql_where=text("bot_id IS NULL AND strategy_id IS NULL"),
        ),
        # Matches the trades-history query: user/test equality then an exit_time
        # range scanned in DESC order (SQLite walks the index backwards, so no
        # TEMP B-TREE sort). Plain composite so SQLite and Postgres share it.
        Index("ix_trades_user_test_exit_time", "user_id", "is_test", "exit_time"),
        # Bot-state daily PnL: filter by bot_id + is_test, range on exit_time.
        Index("ix_trades_bot_test_exit_time", "bot_id", "is_test", "exit_time"),
        # Symbol history lookup: user + symbol + test, optional exit_time range.
        Index("ix_trades_user_symbol_test_exit_time", "user_id", "symbol", "is_test", "exit_time"),
        # Covering index for the two paper analytics reads: user/test equality,
        # exit_time range/sort, and every projected column (dashboard analytics
        # and the strategy-performance rollup) so they stop doing per-row table
        # lookups. Deliberately after the narrow index above: trade-history
        # still needs full rows and keeps using the narrow one.
        Index(
            "ix_trades_user_test_exit_time_cover",
            "user_id", "is_test", "exit_time",
            "strategy_id", "strategy_name", "net_pnl", "pnl", "costs",
            "bot_id", "symbol", "side", "entry_time", "pnl_pct", "exit_reason",
        ),
        # Kept single-column: `paper_portfolio._init_trade_counter` reads
        # `WHERE user_id = ? ORDER BY id DESC LIMIT 1`, which only stays a
        # no-sort index walk while user_id is the sole leading key.
        Index("ix_trades_user_id", "user_id"),
    )

    def to_dict(self):
        hold = None
        if self.entry_time and self.exit_time:
            try:
                hold = int((self.exit_time - self.entry_time).total_seconds() / 60)
            except Exception:
                pass
        d = self._paper_base_to_dict()
        d.update({
            "trade_id": f"TRADE-{self.id:06d}",
            "exit_price": self.exit_price,
            "exit_time": self.exit_time.isoformat() if self.exit_time else None,
            "pnl": self.pnl,
            "pnl_pct": self.pnl_pct,
            "exit_reason": self.exit_reason,
            "costs": self.costs,
            "net_pnl": self.net_pnl,
            "source": self.source,
            "is_test": self.is_test,
            "bot_id": self.bot_id,
            "hold_duration_minutes": hold,
            "notes": self.notes or "",
            "reason": self.reason or "",
        })
        return d


class Position(PaperTradingMixin, PythonUpdatedAtMixin, Base):
    __tablename__ = "positions"

    # id, uuid, user_id, bot_id, strategy_*, symbol, side, quantity, entry_price, entry_time, created_at,
    # stop_loss, take_profit, peak_price, low_price, is_test
    # from PaperTradingMixin (DRY).
    # bot_id redeclared below for nullable=False (stricter).
    # updated_at from PythonUpdatedAtMixin (DRY).

    bot_id = Column(Integer, ForeignKey("bot_configs.id"), nullable=False)  # stricter than mixin's True; ix_positions_bot_test covers lookups

    current_price = Column(Float, nullable=True, default=0.0)
    unrealized_pnl = Column(Float, nullable=True, default=0.0)
    unrealized_pnl_pct = Column(Float, nullable=True, default=0.0)
    strategy_type = Column(String(20), nullable=True, default="")
    metadata_json = Column(String(2000), nullable=True, default="")

    user = relationship("User", backref="positions")
    bot = relationship("BotConfig", backref="positions")

    __table_args__ = (
        UniqueConstraint("bot_id", "strategy_id", "symbol", name="uq_bot_strategy_symbol"),
        # NULL-safe guard for the open-position (double exposure) case:
        # uq_bot_strategy_symbol does not fire when strategy_id is NULL.
        Index(
            "uq_positions_bot_symbol_no_strategy",
            "bot_id", "symbol",
            unique=True,
            sqlite_where=text("strategy_id IS NULL"),
            postgresql_where=text("strategy_id IS NULL"),
        ),
        # Position lookup by user + symbol (optional strategy_id filter).
        Index("ix_positions_user_symbol", "user_id", "symbol"),
        # Bot-state open positions filter bot_id + is_test together; the plain
        # bot_id index still fetched every paper row before discarding test ones.
        Index("ix_positions_bot_test", "bot_id", "is_test"),
    )

    def to_dict(self):
        metadata = {}
        if self.metadata_json:
            try:
                metadata = json.loads(self.metadata_json)
            except (json.JSONDecodeError, TypeError):
                pass
        entry_reason = metadata.get("entry_reason", "") if isinstance(metadata, dict) else ""
        notes = metadata.get("notes", "") if isinstance(metadata, dict) else ""
        order_id = metadata.get("upstox_order_id", "") if isinstance(metadata, dict) else ""
        d = self._paper_base_to_dict()
        d.update({
            "current_price": self.current_price,
            "unrealized_pnl": self.unrealized_pnl,
            "unrealized_pnl_pct": self.unrealized_pnl_pct,
            "strategy_type": self.strategy_type or "",
            "entry_reason": entry_reason,
            "notes": notes,
            "order_id": order_id,
        })
        return d
