"""add price_surge_events

The model existed but the table was only created at API startup via
``Base.metadata.create_all(...)`` plus an ad-hoc ``CREATE INDEX IF NOT EXISTS``
in ``api_server_fastapi.py`` (wrapped in a swallowed exception). A fresh
production deploy had no table until the app happened to start once, and any
failure was invisible. Alembic now owns the table.

Guarded on purpose: a database that already has the table from the old
startup workaround keeps its data and is simply marked as migrated (same
style as the other migrations in this directory).

Revision ID: ps1a2b3c4d5e
Revises: nq1a2b3c4d5e
Create Date: 2026-12-22 07:10:00.000000
"""
from alembic import op
import sqlalchemy as sa


revision = 'ps1a2b3c4d5e'
down_revision = 'nq1a2b3c4d5e'
branch_labels = None
depends_on = None


def _table_names() -> set:
    return set(sa.inspect(op.get_bind()).get_table_names())


def _index_names(table: str) -> set:
    return {idx['name'] for idx in sa.inspect(op.get_bind()).get_indexes(table)}


def upgrade() -> None:
    if 'price_surge_events' not in _table_names():
        op.create_table(
            'price_surge_events',
            sa.Column('symbol', sa.String(length=20), nullable=False),
            sa.Column('move_pct', sa.Float(), nullable=False),
            sa.Column('direction', sa.String(length=4), nullable=False),
            sa.Column('price', sa.Float(), nullable=True),
            sa.Column('screener_id', sa.String(length=50), nullable=False),
            sa.Column('screen_label', sa.String(length=100), nullable=False),
            sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
            sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
            sa.PrimaryKeyConstraint('id'),
        )
    indexes = _index_names('price_surge_events')
    if 'ix_price_surge_events_symbol' not in indexes:
        op.create_index('ix_price_surge_events_symbol', 'price_surge_events', ['symbol'])
    if 'ix_price_surge_events_created_at' not in indexes:
        op.create_index('ix_price_surge_events_created_at', 'price_surge_events', ['created_at'])


def downgrade() -> None:
    if 'price_surge_events' in _table_names():
        op.drop_table('price_surge_events')
