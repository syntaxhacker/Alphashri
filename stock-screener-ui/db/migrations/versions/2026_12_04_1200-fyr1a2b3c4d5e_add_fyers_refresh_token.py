"""Add Fyers refresh token storage columns.

Revision ID: fyr1a2b3c4d5e
Revises: ssl1a2b3c4d5e
Create Date: 2026-12-04
"""

from alembic import op
import sqlalchemy as sa


revision = 'fyr1a2b3c4d5e'
down_revision = 'ssl1a2b3c4d5e'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('broker_connections', sa.Column('refresh_token', sa.Text(), nullable=True))
    op.add_column('broker_connections', sa.Column('refresh_token_timestamp', sa.DateTime(), nullable=True))


def downgrade() -> None:
    op.drop_column('broker_connections', 'refresh_token_timestamp')
    op.drop_column('broker_connections', 'refresh_token')
