"""null-safe unique guards for trades and positions

``uq_trade_bot_strategy_symbol_entry`` / ``uq_bot_strategy_symbol`` do not
fire when ``bot_id`` or ``strategy_id`` is NULL - SQL treats NULLs as distinct
in a UNIQUE constraint. Journal-imported trades, manually opened positions and
legacy rows all have NULLs there, so the duplicate guard silently stopped
working (two open positions for the same symbol = double exposure while the
risk manager counts position rows).

Partial unique indexes cover each NULL pattern instead. Existing duplicates
are deduped first (keep the earliest id, the same policy as s3t4u5v6w7x8) and
the count is logged. Indexes are guarded because CI builds the schema from
the models with ``create_all``.

Revision ID: nug1a2b3c4d5e
Revises: fk1a2b3c4d5e
Create Date: 2026-12-23 13:00:00.000000
"""
import logging

import sqlalchemy as sa
from alembic import op


revision = 'nug1a2b3c4d5e'
down_revision = 'fk1a2b3c4d5e'
branch_labels = None
depends_on = None

log = logging.getLogger("alembic.runtime.migration")

# (table, index name, columns, WHERE clause)
GUARDS = (
    (
        "trades",
        "uq_trades_user_strategy_symbol_entry_no_bot",
        ("user_id", "strategy_id", "symbol", "entry_time"),
        "bot_id IS NULL AND strategy_id IS NOT NULL",
    ),
    (
        "trades",
        "uq_trades_user_bot_symbol_entry_no_strategy",
        ("user_id", "bot_id", "symbol", "entry_time"),
        "bot_id IS NOT NULL AND strategy_id IS NULL",
    ),
    (
        "trades",
        "uq_trades_user_symbol_entry_no_bot_no_strategy",
        ("user_id", "symbol", "entry_time"),
        "bot_id IS NULL AND strategy_id IS NULL",
    ),
    (
        "positions",
        "uq_positions_bot_symbol_no_strategy",
        ("bot_id", "symbol"),
        "strategy_id IS NULL",
    ),
)


def _index_names(bind, table: str) -> set[str]:
    inspector = sa.inspect(bind)
    if table not in inspector.get_table_names():
        return set()
    return {index["name"] for index in inspector.get_indexes(table)}


def _dedupe(bind, table: str, columns, where: str) -> int:
    """Delete exact duplicates in the guard's group, keeping the earliest id."""
    grouped = (
        f"SELECT MIN(id) FROM {table} WHERE {where} "
        f"GROUP BY {', '.join(columns)}"
    )
    duplicates = (
        f"{where} AND id NOT IN ({grouped})"
    )
    count = int(
        bind.execute(sa.text(f"SELECT COUNT(*) FROM {table} WHERE {duplicates}")).scalar() or 0
    )
    if count:
        bind.execute(sa.text(f"DELETE FROM {table} WHERE {duplicates}"))
    return count


def upgrade() -> None:
    bind = op.get_bind()
    for table, name, columns, where in GUARDS:
        if name in _index_names(bind, table):
            continue
        removed = _dedupe(bind, table, columns, where)
        if removed:
            log.warning(
                "unique guard %s: removed %d pre-existing duplicate row(s) from %s",
                name, removed, table,
            )
        op.create_index(
            name,
            table,
            list(columns),
            unique=True,
            sqlite_where=sa.text(where),
            postgresql_where=sa.text(where),
        )


def downgrade() -> None:
    bind = op.get_bind()
    for table, name, _columns, _where in GUARDS:
        if name in _index_names(bind, table):
            op.drop_index(name, table_name=table)
