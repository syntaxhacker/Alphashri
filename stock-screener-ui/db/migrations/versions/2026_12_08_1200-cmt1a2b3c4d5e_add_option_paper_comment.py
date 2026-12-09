"""Add comment column to option paper positions.

Revision ID: cmt1a2b3c4d5e
Revises: fyr1a2b3c4d5e
Create Date: 2026-12-08
"""

from alembic import op
import sqlalchemy as sa


revision = 'cmt1a2b3c4d5e'
down_revision = 'fyr1a2b3c4d5e'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('option_paper_positions', sa.Column('comment', sa.Text(), nullable=True, server_default=''))


def downgrade() -> None:
    op.drop_column('option_paper_positions', 'comment')
