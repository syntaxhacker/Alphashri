"""add_query_gap_indexes

Cover verified query-path index gaps:

* ``trades``: bot-state daily PnL filters (bot_id, is_test, exit_time).
* ``trades``: symbol history lookup filters (user_id, symbol, is_test, exit_time).
* ``notifier_events``: rate-limit/recency counts filter by occurred_at.
* ``user_saved_configs``: global scans by (scope, name).
* ``positions``: position lookup by (user_id, symbol).

Idempotent: CI builds the schema from the models, and a database that
already carries any of these indexes must not fail the migration.

Revision ID: ixgap1a2b3c4d5e
Revises: mergeheads20261215
Create Date: 2026-12-16 12:00:00.000000
"""
from alembic import op
import sqlalchemy as sa


revision = 'ixgap1a2b3c4d5e'
down_revision = 'mergeheads20261215'
branch_labels = None
depends_on = None


INDEXES = (
    ('ix_trades_bot_test_exit_time', 'trades', ['bot_id', 'is_test', 'exit_time']),
    (
        'ix_trades_user_symbol_test_exit_time',
        'trades',
        ['user_id', 'symbol', 'is_test', 'exit_time'],
    ),
    ('ix_notifier_events_occurred_at', 'notifier_events', ['occurred_at']),
    ('ix_user_saved_configs_scope_name', 'user_saved_configs', ['scope', 'name']),
    ('ix_positions_user_symbol', 'positions', ['user_id', 'symbol']),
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
