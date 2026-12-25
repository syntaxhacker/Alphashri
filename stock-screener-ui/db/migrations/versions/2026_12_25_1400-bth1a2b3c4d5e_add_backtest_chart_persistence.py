"""add chart/candle persistence columns to backtest_results

Revision ID: bth1a2b3c4d5e
Revises: c04p1a2b3c4d5e
Create Date: 2026-12-25 14:00:00.000000
"""

from alembic import op
import sqlalchemy as sa


revision = 'bth1a2b3c4d5e'
down_revision = 'c04p1a2b3c4d5e'
branch_labels = None
depends_on = None

TABLE = 'backtest_results'
COLUMNS = (
    'candles_json',
    'built_chart_data_json',
    'run_meta_json',
)


def _existing_columns():
    return {c['name'] for c in sa.inspect(op.get_bind()).get_columns(TABLE)}


def upgrade() -> None:
    existing = _existing_columns()
    for column in COLUMNS:
        if column not in existing:
            op.add_column(TABLE, sa.Column(column, sa.Text(), nullable=True))


def downgrade() -> None:
    existing = _existing_columns()
    for column in reversed(COLUMNS):
        if column in existing:
            op.drop_column(TABLE, column)
