"""add_notifier_events

Create the global notifier tables (plan §2.2/§2.3/§2.6):
``notifier_events`` (global feed, plain UNIQUE dedupe_key), ``notifier_reads``
(per-user ack junction, cascade both sides) and ``notifier_detector_states``
(DB-backed detector prev-state). Per-user prefs are NOT a table here: they use
the ``notifier.prefs`` scope of ``user_saved_configs`` (plan §2.5).

Revision ID: ntf1a2b3c4d5e
Revises: evdrop1a2b3c4d5e
Create Date: 2026_12_09 13:00:00.000000
"""
from alembic import op
import sqlalchemy as sa


revision = 'ntf1a2b3c4d5e'
down_revision = 'evdrop1a2b3c4d5e'
branch_labels = None
depends_on = None


EVENTS_TABLE = 'notifier_events'
READS_TABLE = 'notifier_reads'
STATES_TABLE = 'notifier_detector_states'

_EVENT_INDEXES = (
    ('ix_notifier_events_created_at', ['created_at']),
    ('ix_notifier_events_type_created', ['event_type', 'created_at']),
    ('ix_notifier_events_entity_created', ['entity_kind', 'entity_id', 'created_at']),
    ('ix_notifier_events_symbol', ['symbol']),
    ('ix_notifier_events_sector', ['sector']),
    ('ix_notifier_events_user_id', ['user_id']),
)

_READ_INDEXES = (
    ('ix_notifier_reads_user_read', ['user_id', 'read_at']),
)


def _table_exists(name: str) -> bool:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    return name in insp.get_table_names()


def _index_exists(table: str, name: str) -> bool:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    try:
        return name in {idx['name'] for idx in insp.get_indexes(table)}
    except Exception:
        return False


def upgrade():
    if not _table_exists(EVENTS_TABLE):
        op.create_table(
            EVENTS_TABLE,
            sa.Column('id', sa.Integer(), primary_key=True, autoincrement=True),
            sa.Column('uuid', sa.String(36), nullable=False),
            sa.Column('event_type', sa.String(48), nullable=False),
            sa.Column('entity_kind', sa.String(16), nullable=False),
            sa.Column('entity_id', sa.String(64), nullable=False),
            sa.Column('symbol', sa.String(32), nullable=True),
            sa.Column('sector', sa.String(64), nullable=True),
            sa.Column('direction', sa.String(16), nullable=True),
            sa.Column('severity', sa.String(16), nullable=False),
            sa.Column('title', sa.String(200), nullable=False),
            sa.Column('body', sa.String(500), nullable=True),
            sa.Column('payload_json', sa.Text(), nullable=False),
            sa.Column('dedupe_key', sa.String(160), nullable=False),
            sa.Column('user_id', sa.Integer(), nullable=True),
            sa.Column('source_job_id', sa.String(40), nullable=True),
            sa.Column('occurred_at', sa.DateTime(timezone=True), nullable=False),
            sa.Column('created_at', sa.DateTime(timezone=True),
                      server_default=sa.func.now(), nullable=True),
            sa.Column('updated_at', sa.DateTime(timezone=True),
                      server_default=sa.func.now(), nullable=True),
            sa.ForeignKeyConstraint(['user_id'], ['users.id']),
            sa.UniqueConstraint('uuid', name='uq_notifier_events_uuid'),
            sa.UniqueConstraint('dedupe_key', name='uq_notifier_events_dedupe_key'),
        )
    for name, cols in _EVENT_INDEXES:
        if not _index_exists(EVENTS_TABLE, name):
            op.create_index(name, EVENTS_TABLE, cols, unique=False)

    if not _table_exists(READS_TABLE):
        op.create_table(
            READS_TABLE,
            sa.Column('user_id', sa.Integer(), nullable=False),
            sa.Column('event_id', sa.Integer(), nullable=False),
            sa.Column('read_at', sa.DateTime(timezone=True), nullable=False),
            sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
            sa.ForeignKeyConstraint(['event_id'], ['notifier_events.id'], ondelete='CASCADE'),
            sa.PrimaryKeyConstraint('user_id', 'event_id'),
        )
    for name, cols in _READ_INDEXES:
        if not _index_exists(READS_TABLE, name):
            op.create_index(name, READS_TABLE, cols, unique=False)

    if not _table_exists(STATES_TABLE):
        op.create_table(
            STATES_TABLE,
            sa.Column('state_key', sa.String(255), primary_key=True),
            sa.Column('payload_json', sa.Text(), nullable=False),
            sa.Column('updated_at', sa.DateTime(timezone=True),
                      server_default=sa.func.now(), nullable=False),
            sa.Column('expires_at', sa.DateTime(timezone=True), nullable=True),
        )


def downgrade():
    if _table_exists(READS_TABLE):
        name = _READ_INDEXES[0][0]
        if _index_exists(READS_TABLE, name):
            op.drop_index(name, table_name=READS_TABLE)
        op.drop_table(READS_TABLE)
    if _table_exists(STATES_TABLE):
        op.drop_table(STATES_TABLE)
    if _table_exists(EVENTS_TABLE):
        for name, _cols in reversed(_EVENT_INDEXES):
            if _index_exists(EVENTS_TABLE, name):
                op.drop_index(name, table_name=EVENTS_TABLE)
        op.drop_table(EVENTS_TABLE)
