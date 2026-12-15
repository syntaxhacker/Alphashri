"""add scan_interval_secs to strategy_configs

The column exists on the SQLAlchemy model but no migration ever added it,
so databases created before the model field landed (including the shipped
SQLite DB, stamped at ntf1a2b3c4d5e) fail every StrategyConfig query with
"no such column: strategy_configs.scan_interval_secs" — which also breaks
scripts/seed_qa_data.py on a fresh checkout.

Revision ID: sisc1a2b3c4d5e
Revises: ntf1a2b3c4d5e
Create Date: 2026-12-15
"""

from alembic import op
import sqlalchemy as sa


revision = 'sisc1a2b3c4d5e'
down_revision = 'ntf1a2b3c4d5e'
branch_labels = None
depends_on = None


def _column_exists(table: str, column: str) -> bool:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    return column in {c['name'] for c in insp.get_columns(table)}


def upgrade() -> None:
    # Guarded: DBs built from the current models (create_all) already have it.
    if not _column_exists('strategy_configs', 'scan_interval_secs'):
        op.add_column('strategy_configs', sa.Column('scan_interval_secs', sa.Integer(), nullable=True))


def downgrade() -> None:
    if _column_exists('strategy_configs', 'scan_interval_secs'):
        op.drop_column('strategy_configs', 'scan_interval_secs')
