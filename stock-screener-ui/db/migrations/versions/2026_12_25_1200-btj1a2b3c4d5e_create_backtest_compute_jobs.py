"""create backtest_compute_jobs for the bounded backtest job queue

Revision ID: btj1a2b3c4d5e
Revises: phi1a2b3c4d5e
Create Date: 2026-12-25 12:00:00.000000
"""
from alembic import op
import sqlalchemy as sa

revision = 'btj1a2b3c4d5e'
down_revision = 'phi1a2b3c4d5e'
branch_labels = None
depends_on = None

TABLE = 'backtest_compute_jobs'


def upgrade() -> None:
    if TABLE in sa.inspect(op.get_bind()).get_table_names():
        return
    op.create_table(
        TABLE,
        sa.Column('id', sa.String(length=40), primary_key=True),
        sa.Column('status', sa.String(length=16), nullable=False),
        sa.Column('progress', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('stage', sa.String(length=128), nullable=True),
        sa.Column('error', sa.String(length=500), nullable=True),
        sa.Column('user_id', sa.Integer(), nullable=True),
        sa.Column('include_chart_data', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('queue_position', sa.Integer(), nullable=True),
        sa.Column('request_json', sa.Text(), nullable=True),
        sa.Column('result_json', sa.Text(), nullable=True),
        sa.Column('created_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.Column('started_at', sa.DateTime(), nullable=True),
        sa.Column('finished_at', sa.DateTime(), nullable=True),
    )
    op.create_index('ix_btj_status', TABLE, ['status'])
    op.create_index('ix_btj_user_id', TABLE, ['user_id'])
    op.create_index('ix_btj_status_created', TABLE, ['status', 'created_at'])
    op.create_index('ix_btj_user_status_created', TABLE, ['user_id', 'status', 'created_at'])


def downgrade() -> None:
    if TABLE not in sa.inspect(op.get_bind()).get_table_names():
        return
    op.drop_table(TABLE)
