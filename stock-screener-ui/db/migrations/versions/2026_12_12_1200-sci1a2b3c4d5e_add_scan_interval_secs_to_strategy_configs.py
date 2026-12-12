"""add_scan_interval_secs_to_strategy_configs

``StrategyConfig.scan_interval_secs`` was added to the model (python-side
default 5) without a migration, so databases created before it existed
never gained the column: ``create_all`` only builds missing tables and
Alembic had nothing to apply. Every ``/api/strategies*`` ORM query then
failed with ``no such column: strategy_configs.scan_interval_secs``.

The upgrade is idempotent: CI builds the schema straight from the models
(``CI_MODE``/``SKIP_ALEMBIC``), so a database that already has the column
must not fail the migration.

Revision ID: sci1a2b3c4d5e
Revises: ntf1a2b3c4d5e
Create Date: 2026-12-12 12:00:00.000000
"""
from alembic import op
import sqlalchemy as sa


revision = 'sci1a2b3c4d5e'
down_revision = 'ntf1a2b3c4d5e'
branch_labels = None
depends_on = None

TABLE = 'strategy_configs'
COLUMN = 'scan_interval_secs'


def _has_column() -> bool:
    inspector = sa.inspect(op.get_bind())
    if TABLE not in inspector.get_table_names():
        return False
    return any(col['name'] == COLUMN for col in inspector.get_columns(TABLE))


def upgrade() -> None:
    if not _has_column():
        # server_default backfills existing rows with the model's default (5)
        # instead of leaving NULLs that leak into the runner config.
        op.add_column(
            TABLE,
            sa.Column(COLUMN, sa.Integer(), nullable=True, server_default='5'),
        )


def downgrade() -> None:
    if _has_column():
        op.drop_column(TABLE, COLUMN)
