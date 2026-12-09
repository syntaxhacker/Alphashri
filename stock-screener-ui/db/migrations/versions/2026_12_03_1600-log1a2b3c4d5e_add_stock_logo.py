"""add stock_logo table for stored symbol logos

Revision ID: log1a2b3c4d5e
Revises: lvl5a2b3c4d5e
Create Date: 2026-12-03 16:00:00.000000
"""
from alembic import op
import sqlalchemy as sa


revision = 'log1a2b3c4d5e'
down_revision = 'lvl5a2b3c4d5e'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'stock_logo',
        sa.Column('logoid', sa.String(length=128), nullable=False),
        sa.Column('symbol', sa.String(length=64), nullable=True),
        sa.Column('content_type', sa.String(length=64), nullable=False, server_default='image/svg+xml'),
        sa.Column('bytes', sa.LargeBinary(), nullable=False),
        sa.Column('source_url', sa.String(length=1024), nullable=True),
        sa.Column('status', sa.String(length=32), nullable=False, server_default='stored'),
        sa.Column('updated_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.PrimaryKeyConstraint('logoid'),
    )


def downgrade() -> None:
    op.drop_table('stock_logo')
