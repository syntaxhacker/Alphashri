"""add stock_symbol_logo table for symbol->logoid mapping

Revision ID: ssl1a2b3c4d5e
Revises: log1a2b3c4d5e
Create Date: 2026-12-03 17:00:00.000000
"""
from alembic import op
import sqlalchemy as sa


revision = 'ssl1a2b3c4d5e'
down_revision = 'log1a2b3c4d5e'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'stock_symbol_logo',
        sa.Column('symbol', sa.String(length=64), nullable=False),
        sa.Column('logoid', sa.String(length=128), nullable=True),
        sa.Column('updated_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.PrimaryKeyConstraint('symbol'),
    )


def downgrade() -> None:
    op.drop_table('stock_symbol_logo')
