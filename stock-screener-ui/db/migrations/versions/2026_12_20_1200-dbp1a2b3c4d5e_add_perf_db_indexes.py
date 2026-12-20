"""add_perf_db_indexes

Indexes for the three hottest read paths that were still doing avoidable work:

* ``instruments``: the symbol cache cold load projects
  ``(trading_symbol, name, isin, segment)`` for one segment. The existing
  ``ix_instruments_segment`` found the rows but then read the table for every
  one of them; the covering index turns ~30k row reads into an index scan.
* ``positions``: bot state filters ``bot_id`` + ``is_test`` together, while the
  model only had single-column indexes, so paper rows were fetched and thrown
  away. ``(bot_id, is_test)`` matches the predicate exactly.
* ``stock_52week_touches``: the screener recent-high lookup filters
  ``symbol IN (...)`` + ``is_high`` and ranges on ``touched_date``. Ordering
  ``is_high`` before the date keeps the scanned range tight.

Idempotent: CI builds the schema from the models, and a database that already
carries any of these indexes must not fail the migration.

Revision ID: dbp1a2b3c4d5e
Revises: ixgap1a2b3c4d5e
Create Date: 2026-12-20 12:00:00.000000
"""
from alembic import op
import sqlalchemy as sa


revision = 'dbp1a2b3c4d5e'
down_revision = 'ixgap1a2b3c4d5e'
branch_labels = None
depends_on = None


INDEXES = (
    (
        'ix_instruments_segment_symbol_name_isin',
        'instruments',
        ['segment', 'trading_symbol', 'name', 'isin'],
    ),
    ('ix_positions_bot_test', 'positions', ['bot_id', 'is_test']),
    (
        'ix_stock52_touches_symbol_high_date',
        'stock_52week_touches',
        ['symbol', 'is_high', 'touched_date'],
    ),
)


def _index_names(table: str) -> set:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if table not in inspector.get_table_names():
        return set()
    return {idx['name'] for idx in inspector.get_indexes(table)}


def upgrade() -> None:
    for name, table, columns in INDEXES:
        if name not in _index_names(table):
            op.create_index(name, table, columns)


def downgrade() -> None:
    for name, table, _columns in reversed(INDEXES):
        if name in _index_names(table):
            op.drop_index(name, table_name=table)
