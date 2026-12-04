"""add low-side recency/touch fields to stock_level_book

Revision ID: lvl5a2b3c4d5e
Revises: lvl4a2b3c4d5e
Create Date: 2026-12-03 15:00:00.000000
"""
from alembic import op
import sqlalchemy as sa


revision = 'lvl5a2b3c4d5e'
down_revision = 'lvl4a2b3c4d5e'
branch_labels = None
depends_on = None

_COLUMNS = (
    ('low_days_ago_52w', sa.Integer()),
    ('high_touches_52w', sa.Integer()),
    ('low_touches_52w', sa.Integer()),
    ('high_last_touch_52w', sa.String(length=10)),
    ('low_last_touch_52w', sa.String(length=10)),
)


def _existing_columns() -> set[str]:
    inspector = sa.inspect(op.get_bind())
    if 'stock_level_book' not in inspector.get_table_names():
        return set()
    return {column['name'] for column in inspector.get_columns('stock_level_book')}


def upgrade() -> None:
    existing = _existing_columns()
    for name, column_type in _COLUMNS:
        if name not in existing:
            op.add_column('stock_level_book', sa.Column(name, column_type, nullable=True))


def downgrade() -> None:
    existing = _existing_columns()
    for name, _ in reversed(_COLUMNS):
        if name in existing:
            op.drop_column('stock_level_book', name)
