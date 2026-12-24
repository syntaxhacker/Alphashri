"""add_trades_covering_index

Covering composite for the two paper analytics reads on ``trades``:

* ``api/paper/dashboard_analytics.py`` -- user/test equality, exit_time
  range + DESC order, projecting 13 columns; and
* ``api/strategy_performance.py`` -- the same prefix, aggregating
  strategy_id/strategy_name/net_pnl/pnl/costs.

Both already searched ``ix_trades_user_test_exit_time`` but fetched each
matching row from the table. Measured on a seeded 200k-row scratch DB, the
covering plan cut p50 by ~50-65% (dashboard) and ~75-80% (strategy rollup).
The trade-history query still needs full rows, so the narrow index stays.

Idempotent because CI builds the schema from the models and a dev database may
already have the index.

Revision ID: tcidx1a2b3c4d5e
Revises: ridx2a2b3c4d5e
Create Date: 2026-12-22 14:00:00.000000
"""
from alembic import op
import sqlalchemy as sa


revision = 'tcidx1a2b3c4d5e'
down_revision = 'ridx2a2b3c4d5e'
branch_labels = None
depends_on = None


INDEX_NAME = 'ix_trades_user_test_exit_time_cover'
TABLE = 'trades'
COLUMNS = [
    'user_id', 'is_test', 'exit_time',
    'strategy_id', 'strategy_name', 'net_pnl', 'pnl', 'costs',
    'bot_id', 'symbol', 'side', 'entry_time', 'pnl_pct', 'exit_reason',
]


def _index_names(table: str) -> set[str]:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if table not in inspector.get_table_names():
        return set()
    return {idx['name'] for idx in inspector.get_indexes(table)}


def upgrade() -> None:
    if INDEX_NAME not in _index_names(TABLE):
        op.create_index(INDEX_NAME, TABLE, COLUMNS)


def downgrade() -> None:
    if INDEX_NAME in _index_names(TABLE):
        op.drop_index(INDEX_NAME, table_name=TABLE)
