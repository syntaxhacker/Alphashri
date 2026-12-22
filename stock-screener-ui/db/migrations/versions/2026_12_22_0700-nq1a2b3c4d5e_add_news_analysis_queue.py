"""add news_analysis_queue

The model existed but the table was only ever created outside Alembic:
``create_all`` on dev databases and ad-hoc ``CREATE TABLE IF NOT EXISTS`` in
``api/admin_routes.py`` / ``scripts/news_analysis_queue.py``. A fresh
production deploy therefore 500'd on ``GET /api/news/recent`` with
``no such table: news_analysis_queue`` until an admin opened the queue page.
Alembic now owns the table.

Guarded on purpose: a database that already has the table from the old
ad-hoc DDL keeps its data and is simply marked as migrated (same style as
the other migrations in this directory).

Revision ID: nq1a2b3c4d5e
Revises: dbp1a2b3c4d5e
Create Date: 2026-12-22 07:00:00.000000
"""
from alembic import op
import sqlalchemy as sa


revision = 'nq1a2b3c4d5e'
down_revision = 'dbp1a2b3c4d5e'
branch_labels = None
depends_on = None


def _table_names() -> set:
    return set(sa.inspect(op.get_bind()).get_table_names())


def _index_names(table: str) -> set:
    return {idx['name'] for idx in sa.inspect(op.get_bind()).get_indexes(table)}


def upgrade() -> None:
    if 'news_analysis_queue' not in _table_names():
        op.create_table(
            'news_analysis_queue',
            sa.Column('id', sa.Integer(), nullable=False),
            sa.Column('article_id', sa.Integer(), nullable=False),
            sa.Column('status', sa.String(length=20), nullable=True),
            sa.Column('attempt', sa.Integer(), nullable=True),
            sa.Column('error', sa.Text(), nullable=True),
            sa.Column('created_at', sa.DateTime(), server_default=sa.func.now(), nullable=True),
            sa.Column('updated_at', sa.DateTime(), server_default=sa.func.now(), nullable=True),
            sa.ForeignKeyConstraint(['article_id'], ['news_articles.id']),
            sa.PrimaryKeyConstraint('id'),
        )
    indexes = _index_names('news_analysis_queue')
    if 'ix_news_analysis_queue_article_id' not in indexes:
        op.create_index('ix_news_analysis_queue_article_id', 'news_analysis_queue', ['article_id'])
    if 'ix_news_analysis_queue_status' not in indexes:
        op.create_index('ix_news_analysis_queue_status', 'news_analysis_queue', ['status'])


def downgrade() -> None:
    if 'news_analysis_queue' in _table_names():
        op.drop_table('news_analysis_queue')
