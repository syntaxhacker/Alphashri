"""drop redundant indexes on pattern_hits, positions and trades

Second batch of prefix-redundant indexes (the first, ``rdi1a2b3c4d5e``, covered
three single-column ``pattern_hits`` indexes). Each index below is a strict
left prefix of a wider index on the same table, so SQLite serves every
equality lookup it served from the wider index while each INSERT/UPDATE stops
maintaining a duplicate b-tree. These are the highest-churn tables
(scan-result inserts, per-tick position updates, per-trade writes).

- ``ix_pattern_hits_symbol_timeframe`` -> prefix of ``ix_ph_dedupe_identity``
- ``ix_positions_bot_id``             -> prefix of ``ix_positions_bot_test``
- ``ix_positions_user_id``            -> prefix of ``ix_positions_user_symbol``
- ``ix_trades_bot_id``                -> prefix of ``ix_trades_bot_test_exit_time``
- ``ix_trades_user_id``               -> prefix of ``ix_trades_user_test_exit_time``

EXPLAIN QUERY PLAN before/after is identical for the prefix shapes
(``col = ?``, ``col = ? ORDER BY rowid``, ``col = ? AND second = ?``): all stay
SEARCH on the wider index, no SCAN and no new temp B-tree.

Revision ID: ridx2a2b3c4d5e
Revises: rdi1a2b3c4d5e
"""

from alembic import op

revision = "ridx2a2b3c4d5e"
down_revision = "rdi1a2b3c4d5e"
branch_labels = None
depends_on = None

# redundant index -> (table, covering indexes, column to restore)
_REDUNDANT = {
    "ix_pattern_hits_symbol_timeframe": (
        "pattern_hits",
        ("ix_ph_dedupe_identity",),
        "symbol",
    ),
    "ix_positions_bot_id": ("positions", ("ix_positions_bot_test",), "bot_id"),
    "ix_positions_user_id": ("positions", ("ix_positions_user_symbol",), "user_id"),
    "ix_trades_bot_id": ("trades", ("ix_trades_bot_test_exit_time",), "bot_id"),
}

# downgrade order: recreate each index with its original leading column
_RESTORE = {
    "ix_pattern_hits_symbol_timeframe": ("pattern_hits", ["symbol", "timeframe"]),
    "ix_positions_bot_id": ("positions", ["bot_id"]),
    "ix_positions_user_id": ("positions", ["user_id"]),
    "ix_trades_bot_id": ("trades", ["bot_id"]),
}


def _index_names(table: str) -> set[str]:
    import sqlalchemy as sa

    return {idx["name"] for idx in sa.inspect(op.get_bind()).get_indexes(table)}


def upgrade() -> None:
    by_table: dict[str, set[str]] = {}
    for name, (table, covering, _column) in _REDUNDANT.items():
        existing = by_table.setdefault(table, _index_names(table))
        # Never drop the only index for a column: require a covering index.
        if name in existing and any(c in existing for c in covering):
            op.drop_index(name, table_name=table)


def downgrade() -> None:
    for name, (table, columns) in _RESTORE.items():
        if name not in _index_names(table):
            op.create_index(name, table, columns)
