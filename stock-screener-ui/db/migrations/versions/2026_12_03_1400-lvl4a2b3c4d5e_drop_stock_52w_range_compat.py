"""drop the stock_52w_range compatibility layer

Revision ID: lvl4a2b3c4d5e
Revises: lvl3a2b3c4d5e
Create Date: 2026-12-03 14:00:00.000000

Stage 3 of the 52W consolidation: every reader now queries
``stock_level_book`` (``timeframe='1D'``) directly, so the compatibility view
from ``lvl3a2b3c4d5e`` is no longer needed. This migration removes the view and
also drops a leftover physical table from an old or test DB. Downgrade restores
the Stage 2 read-only view; it never recreates the writable table.
"""
from alembic import op
import sqlalchemy as sa


revision = 'lvl4a2b3c4d5e'
down_revision = 'lvl3a2b3c4d5e'
branch_labels = None
depends_on = None

OBJECT_NAME = 'stock_52w_range'

VIEW_SQL = """
CREATE VIEW stock_52w_range AS
SELECT
    symbol,
    high_52w,
    low_52w,
    close_52w AS close,
    days_ago_52w AS days_ago,
    COALESCE(computed_at, updated_at) AS updated_at
FROM stock_level_book
WHERE timeframe = '1D'
  AND high_52w IS NOT NULL
  AND low_52w IS NOT NULL
  AND close_52w IS NOT NULL
"""


def _object_kind() -> str | None:
    """Return ``'view'``, ``'table'`` or ``None`` for the compatibility name."""
    inspector = sa.inspect(op.get_bind())
    if OBJECT_NAME in inspector.get_view_names():
        return 'view'
    if OBJECT_NAME in inspector.get_table_names():
        return 'table'
    return None


def _drop_existing() -> str | None:
    kind = _object_kind()
    if kind == 'view':
        op.execute(sa.text(f'DROP VIEW {OBJECT_NAME}'))
    elif kind == 'table':
        op.drop_table(OBJECT_NAME)
    return kind


def upgrade() -> None:
    # Idempotent: the object may already be gone, or a test/old DB may still
    # carry the writable table instead of the view.
    _drop_existing()


def downgrade() -> None:
    # Restore the Stage 2 read-only projection, never the writable table.
    kind = _object_kind()
    if kind == 'view':
        return
    if kind == 'table':
        op.drop_table(OBJECT_NAME)
    op.execute(sa.text(VIEW_SQL))
