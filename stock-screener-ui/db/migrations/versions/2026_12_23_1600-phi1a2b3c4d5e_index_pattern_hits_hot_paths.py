"""index pattern_hits for deduped pages and live-storage reads

Both indexes were picked from measured plans on a seeded scratch DB
(300k pattern_hits, 2.4k jobs), not from guesswork:

- ``ix_ph_tf_dedupe``: the timeframe page/summary dedupe GROUP BY
  (symbol, timeframe, pattern_id, start_date) with MAX(id) can walk one
  covering index in identity order instead of scanning every hit of the
  timeframe and building a temp B-tree. Results page 1035 -> 165 ms,
  summary 2053 -> 300 ms, lookup activity stamp 173 -> 2 ms.
- ``ix_ph_job_created``: the live paths read one created_at window of a
  job's hits; the old (job_id, timeframe, confidence, id) index still
  visited every hit of every live job. Day-live rows 248 -> 5 ms,
  recent-live ids 154 -> 5 ms.

Guarded on purpose, like the other migrations in this directory: a database
that already carries an index keeps it and is simply marked as migrated.

Revision ID: phi1a2b3c4d5e
Revises: sif1a2b3c4d5e
Create Date: 2026-12-23 16:00:00.000000
"""
from alembic import op
import sqlalchemy as sa


revision = 'phi1a2b3c4d5e'
down_revision = 'sif1a2b3c4d5e'
branch_labels = None
depends_on = None


TABLE = 'pattern_hits'


def _index_names() -> set:
    return {idx['name'] for idx in sa.inspect(op.get_bind()).get_indexes(TABLE)}


def upgrade() -> None:
    indexes = _index_names()
    if 'ix_ph_tf_dedupe' not in indexes:
        op.create_index(
            'ix_ph_tf_dedupe',
            TABLE,
            ['timeframe', 'symbol', 'pattern_id', 'start_date', 'id', 'job_id'],
        )
    if 'ix_ph_job_created' not in indexes:
        op.create_index(
            'ix_ph_job_created',
            TABLE,
            ['job_id', 'created_at', 'id'],
        )


def downgrade() -> None:
    indexes = _index_names()
    if 'ix_ph_job_created' in indexes:
        op.drop_index('ix_ph_job_created', table_name=TABLE)
    if 'ix_ph_tf_dedupe' in indexes:
        op.drop_index('ix_ph_tf_dedupe', table_name=TABLE)
