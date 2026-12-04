"""replace stock_52w_range table with a read-only view over stock_level_book

Revision ID: lvl3a2b3c4d5e
Revises: lvl2a2b3c4d5e
Create Date: 2026-12-03 13:00:00.000000

Stage 2 of the 52W consolidation: the LevelBook row owns the 52W summary, and
``stock_52w_range`` becomes a compatibility view so existing screener/strategy
readers keep working without a rewrite. Nothing should write through the view.
"""
from alembic import op
import sqlalchemy as sa


revision = 'lvl3a2b3c4d5e'
down_revision = 'lvl2a2b3c4d5e'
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
    # Idempotent for a DB that still has the old table, one that already has
    # the view, or one where neither survived a previous partial run.
    _drop_existing()
    op.execute(sa.text(VIEW_SQL))


def downgrade() -> None:
    kind = _object_kind()
    if kind == 'table':
        # Already the old shape; leave it in place, never drop it here.
        return
    if kind == 'view':
        op.execute(sa.text(f'DROP VIEW {OBJECT_NAME}'))
    op.create_table(
        OBJECT_NAME,
        sa.Column('symbol', sa.String(32), primary_key=True),
        sa.Column('high_52w', sa.Float(), nullable=False),
        sa.Column('low_52w', sa.Float(), nullable=False),
        sa.Column('close', sa.Float(), nullable=False),
        sa.Column('days_ago', sa.Integer(), nullable=True),
        sa.Column('updated_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
    )
    op.create_index(
        'ix_stock_52w_range_symbol',
        OBJECT_NAME,
        ['symbol'],
        unique=False,
    )
