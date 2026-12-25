"""align backtest_results JSON column types with model metadata

Revision ID: btc1a2b3c4d5e
Revises: bth1a2b3c4d5e
Create Date: 2026-12-25 15:00:00.000000
"""

from alembic import op
import sqlalchemy as sa


revision = 'btc1a2b3c4d5e'
down_revision = 'bth1a2b3c4d5e'
branch_labels = None
depends_on = None

TABLE = 'backtest_results'
COLUMNS = (
    'candles_json',
    'built_chart_data_json',
    'run_meta_json',
)


def upgrade() -> None:
    with op.batch_alter_table(TABLE) as batch:
        for column in COLUMNS:
            batch.alter_column(
                column,
                existing_type=sa.Text(),
                type_=sa.String(),
                existing_nullable=True,
                nullable=True,
            )


def downgrade() -> None:
    with op.batch_alter_table(TABLE) as batch:
        for column in COLUMNS:
            batch.alter_column(
                column,
                existing_type=sa.String(),
                type_=sa.Text(),
                existing_nullable=True,
                nullable=True,
            )
