"""add params_json to strategy_configs for locked strategy variations

Revision ID: c04p1a2b3c4d5e
Revises: btj1a2b3c4d5e
Create Date: 2026-12-25 13:00:00.000000
"""

from alembic import op
import sqlalchemy as sa


revision = 'c04p1a2b3c4d5e'
down_revision = 'btj1a2b3c4d5e'
branch_labels = None
depends_on = None

TABLE = 'strategy_configs'
COLUMN = 'params_json'


def _column_exists() -> bool:
    return COLUMN in {c['name'] for c in sa.inspect(op.get_bind()).get_columns(TABLE)}


def upgrade() -> None:
    if not _column_exists():
        op.add_column(TABLE, sa.Column(COLUMN, sa.Text(), nullable=True))


def downgrade() -> None:
    if _column_exists():
        op.drop_column(TABLE, COLUMN)
