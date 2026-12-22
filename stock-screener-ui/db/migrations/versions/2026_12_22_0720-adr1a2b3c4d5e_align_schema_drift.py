"""align schema drift found by the data-integrity audit

One revision for the leftover model/migration drift. Only the missing index
needs a database change; the other items were resolved on the model side
because the migrated schema is the stricter (production) one and SQLite would
require a full table rebuild to loosen it:

* ``stock_logo.symbol`` - migration log1a2b3c4d5e never created the index the
  model declares (``index=True``); added here (guarded, some dev databases
  already have it from ``create_all``).
* ``chat_messages.conversation_id`` - migration k0e1f2g3h4b5 created the FK
  with ``ON DELETE CASCADE``; the model now declares ``ondelete="CASCADE"``
  too instead of silently relying on the ORM-level cascade.
* ``bot_configs.live_trading``, ``strategy_configs.max_distance_from_r1_pct``,
  ``stock_level_book.updated_at`` - the migrations created these NOT NULL
  (with server defaults) while the models said nullable; the models were
  tightened to ``nullable=False`` to match the real schema.
* ``bot_runtime_states.bot_id`` - already unique in both (unique index from
  the snapshot-to-db migration and ``unique=True, index=True`` in the model);
  verified, no operation needed.
* ``pattern_timeframe_config.sort_order`` - the tf1a2b3c4d5e migration
  created this index but the model did not declare it; the model now does.

Revision ID: adr1a2b3c4d5e
Revises: ps1a2b3c4d5e
Create Date: 2026-12-22 07:20:00.000000
"""
from alembic import op
import sqlalchemy as sa


revision = 'adr1a2b3c4d5e'
down_revision = 'ps1a2b3c4d5e'
branch_labels = None
depends_on = None

INDEX_NAME = 'ix_stock_logo_symbol'


def _index_names(table: str) -> set:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if table not in inspector.get_table_names():
        return set()
    return {idx['name'] for idx in inspector.get_indexes(table)}


def upgrade() -> None:
    if INDEX_NAME not in _index_names('stock_logo'):
        op.create_index(INDEX_NAME, 'stock_logo', ['symbol'], unique=False)


def downgrade() -> None:
    if INDEX_NAME in _index_names('stock_logo'):
        op.drop_index(INDEX_NAME, table_name='stock_logo')
