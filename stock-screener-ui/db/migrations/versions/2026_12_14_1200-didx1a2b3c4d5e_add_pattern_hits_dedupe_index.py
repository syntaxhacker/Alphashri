"""add_pattern_hits_dedupe_index

The read-side dedupe (``chart_patterns/store.py:_deduped_base``) collapses
hits to ``MAX(id)`` per ``(symbol, timeframe, pattern_id, start_date)``
after the completed/universe job predicates. No existing index covers that
identity, so every deduped read (results, summary, matrix per timeframe)
paid a ``USE TEMP B-TREE FOR GROUP BY`` sort. This covering index walks the
identity in GROUP BY order; ``job_id`` trails so the job EXISTS stays
covering. Mirrors the model ``__table_args__``.

Idempotent: CI builds the schema straight from the models
(``SKIP_ALEMBIC``/``CI_MODE``) and a database that already carries the
index must not fail the migration.

Revision ID: didx1a2b3c4d5e
Revises: sci1a2b3c4d5e
Create Date: 2026-12-14 12:00:00.000000
"""
from alembic import op
import sqlalchemy as sa


revision = 'didx1a2b3c4d5e'
down_revision = 'sci1a2b3c4d5e'
branch_labels = None
depends_on = None

INDEXES = (
    (
        "ix_ph_dedupe_identity",
        "pattern_hits",
        ["symbol", "timeframe", "pattern_id", "start_date", "id", "job_id"],
    ),
)


def _index_names(table: str) -> set:
    insp = sa.inspect(op.get_bind())
    if table not in insp.get_table_names():
        return set()
    return {idx["name"] for idx in insp.get_indexes(table)}


def upgrade() -> None:
    for name, table, columns in INDEXES:
        if name not in _index_names(table):
            op.create_index(name, table, columns)


def downgrade() -> None:
    for name, table, _columns in INDEXES:
        if name in _index_names(table):
            op.drop_index(name, table_name=table)
