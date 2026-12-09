"""add stock_level_book snapshot table

Revision ID: lvl1a2b3c4d5e
Revises: idxperf1a2b3c4d5e
Create Date: 2026-12-02 12:00:00.000000
"""
from alembic import op
import sqlalchemy as sa


revision = 'lvl1a2b3c4d5e'
down_revision = 'idxperf1a2b3c4d5e'
branch_labels = None
depends_on = None


def _table_names() -> set[str]:
    return set(sa.inspect(op.get_bind()).get_table_names())


def upgrade() -> None:
    if 'stock_level_book' not in _table_names():
        op.create_table(
            'stock_level_book',
            sa.Column('symbol', sa.String(length=32), primary_key=True),
            sa.Column('timeframe', sa.String(length=8), primary_key=True, nullable=False),
            sa.Column('as_of', sa.String(length=10), nullable=False),
            sa.Column('schema_version', sa.Integer(), nullable=False, server_default='1'),
            sa.Column('spot', sa.Float(), nullable=True),
            sa.Column('candle_count', sa.Integer(), nullable=True),
            sa.Column('sources_json', sa.Text(), nullable=False, server_default='[]'),
            sa.Column('levels_json', sa.Text(), nullable=False, server_default='[]'),
            sa.Column('source_hash', sa.String(length=64), nullable=True),
            sa.Column('computed_at', sa.DateTime(), nullable=True),
            sa.Column('updated_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
        )
        op.create_index('ix_stock_level_book_symbol', 'stock_level_book', ['symbol'])
        op.create_index('ix_stock_level_book_as_of', 'stock_level_book', ['as_of'])


def downgrade() -> None:
    if 'stock_level_book' in _table_names():
        op.drop_table('stock_level_book')
