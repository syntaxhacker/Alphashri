"""drop redundant pattern_hits indexes

`pattern_hits` carried three single-column indexes that are strict left
prefixes of wider indexes already on the table, so every insert/update
maintained them for no read benefit:

- ``ix_pattern_hits_job_id``    -> prefix of ``ix_pattern_hits_job_status`` / ``ix_ph_job_tf_conf``
- ``ix_pattern_hits_symbol``    -> prefix of ``ix_pattern_hits_symbol_timeframe`` / ``ix_ph_dedupe_identity``
- ``ix_pattern_hits_timeframe`` -> prefix of ``ix_ph_tf_conf``

SQLite serves a ``WHERE col = ?`` lookup from any index whose leading column is
``col``, so the narrow copies are pure write amplification (scan results insert
thousands of hits per job).

Revision ID: rdi1a2b3c4d5e
Revises: adr1a2b3c4d5e
"""

from alembic import op

revision = "rdi1a2b3c4d5e"
down_revision = "adr1a2b3c4d5e"
branch_labels = None
depends_on = None

TABLE = "pattern_hits"

# redundant index -> wider indexes that cover its leading column
_REDUNDANT = {
    "ix_pattern_hits_job_id": ("ix_pattern_hits_job_status", "ix_ph_job_tf_conf"),
    "ix_pattern_hits_symbol": ("ix_pattern_hits_symbol_timeframe", "ix_ph_dedupe_identity"),
    "ix_pattern_hits_timeframe": ("ix_ph_tf_conf",),
}

_RESTORE = (
    ("ix_pattern_hits_job_id", "job_id"),
    ("ix_pattern_hits_symbol", "symbol"),
    ("ix_pattern_hits_timeframe", "timeframe"),
)


def _index_names() -> set[str]:
    import sqlalchemy as sa

    return {idx["name"] for idx in sa.inspect(op.get_bind()).get_indexes(TABLE)}


def upgrade() -> None:
    existing = _index_names()
    for name, covering in _REDUNDANT.items():
        # Never drop the only index for a column: require a covering index.
        if name in existing and any(c in existing for c in covering):
            op.drop_index(name, table_name=TABLE)


def downgrade() -> None:
    existing = _index_names()
    for name, column in _RESTORE:
        if name not in existing:
            op.create_index(name, TABLE, [column])
