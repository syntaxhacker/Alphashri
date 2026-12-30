"""create abnormal-radar persistence tables

Revision ID: abn1a2b3c4d5e
Revises: btc1a2b3c4d5e
Create Date: 2026-12-30 15:00:00.000000
"""
import sqlalchemy as sa
from alembic import op


revision = 'abn1a2b3c4d5e'
down_revision = 'btc1a2b3c4d5e'
branch_labels = None
depends_on = None

# (table, indexes) pairs mirror db/models/abnormal_radar.py; CI_MODE builds the
# schema from models, so upgrade() must stay idempotent on existing tables.
TABLES = (
    (
        'abnormal_quote_snapshots',
        (
            ('ix_abnormal_quote_snapshots_instrument_key', ['instrument_key']),
            ('ix_abnormal_quote_snapshots_symbol', ['symbol']),
            ('ix_abnormal_quote_snapshots_ts', ['ts']),
            ('ix_aqs_symbol_ts', ['symbol', 'ts']),
            ('ix_aqs_instrument_key_ts', ['instrument_key', 'ts']),
        ),
    ),
    (
        'abnormal_events',
        (
            ('ix_abnormal_events_dedupe_key', ['dedupe_key']),
            ('ix_abnormal_events_symbol', ['symbol']),
            ('ix_abnormal_events_session_date', ['session_date']),
            ('ix_abnormal_events_occurred_at', ['occurred_at']),
            ('ix_abnormal_events_symbol_occurred_at', ['symbol', 'occurred_at']),
        ),
    ),
    (
        'fno_debut_cohorts',
        (
            ('ix_fno_debut_cohorts_effective_date', ['effective_date']),
        ),
    ),
    (
        'linked_holding_edges',
        (
            ('ix_linked_holding_edges_source_symbol', ['source_symbol']),
            ('ix_linked_holding_edges_linked_symbol', ['linked_symbol']),
            ('ix_linked_holding_edges_relation', ['relation']),
        ),
    ),
)


def _tables() -> set:
    return set(sa.inspect(op.get_bind()).get_table_names())


def _index_names(table: str) -> set:
    return {idx['name'] for idx in sa.inspect(op.get_bind()).get_indexes(table)}


def upgrade() -> None:
    present = _tables()

    if 'abnormal_quote_snapshots' not in present:
        op.create_table(
            'abnormal_quote_snapshots',
            sa.Column('id', sa.Integer(), primary_key=True, autoincrement=True),
            sa.Column('instrument_key', sa.String(64), nullable=False),
            sa.Column('symbol', sa.String(32), nullable=False),
            sa.Column('ts', sa.DateTime(timezone=True), nullable=False),
            sa.Column('source', sa.String(32), nullable=False, server_default='upstox'),
            sa.Column('as_of', sa.String(32), nullable=True),
            sa.Column('latency_seconds', sa.Float(), nullable=True),
            sa.Column('delayed', sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column('ltp', sa.Float(), nullable=True),
            sa.Column('prev_close', sa.Float(), nullable=True),
            sa.Column('open', sa.Float(), nullable=True),
            sa.Column('high', sa.Float(), nullable=True),
            sa.Column('low', sa.Float(), nullable=True),
            sa.Column('close', sa.Float(), nullable=True),
            sa.Column('volume', sa.Float(), nullable=True),
            sa.Column('vwap', sa.Float(), nullable=True),
            sa.Column('net_change', sa.Float(), nullable=True),
            sa.Column('change_pct', sa.Float(), nullable=True),
            sa.Column('lower_circuit_limit', sa.Float(), nullable=True),
            sa.Column('upper_circuit_limit', sa.Float(), nullable=True),
            sa.Column('circuit_status', sa.String(16), nullable=True),
            sa.Column('total_buy_quantity', sa.Float(), nullable=True),
            sa.Column('total_sell_quantity', sa.Float(), nullable=True),
            sa.Column('best_bid_qty', sa.Float(), nullable=True),
            sa.Column('best_ask_qty', sa.Float(), nullable=True),
            sa.Column('buy_levels_json', sa.Text(), nullable=True),
            sa.Column('sell_levels_json', sa.Text(), nullable=True),
            sa.Column('oi', sa.Float(), nullable=True),
            sa.Column('previous_oi', sa.Float(), nullable=True),
            sa.Column('year_high', sa.Float(), nullable=True),
            sa.Column('year_low', sa.Float(), nullable=True),
            sa.Column('cas_eligible', sa.Boolean(), nullable=True),
            sa.Column('indicative_imbalance_quantity_total', sa.Float(), nullable=True),
        )

    if 'abnormal_events' not in present:
        op.create_table(
            'abnormal_events',
            sa.Column('id', sa.Integer(), primary_key=True, autoincrement=True),
            sa.Column('dedupe_key', sa.String(160), nullable=False),
            sa.Column('symbol', sa.String(32), nullable=False),
            sa.Column('instrument_key', sa.String(64), nullable=True),
            sa.Column('rule_id', sa.String(64), nullable=False),
            sa.Column('severity', sa.String(16), nullable=False),
            sa.Column('direction', sa.String(16), nullable=True),
            sa.Column('state', sa.String(16), nullable=False, server_default='active'),
            sa.Column('title', sa.String(200), nullable=False),
            sa.Column('body', sa.Text(), nullable=True),
            sa.Column('evidence_json', sa.Text(), nullable=True),
            sa.Column('score', sa.Float(), nullable=True),
            sa.Column('session_date', sa.String(10), nullable=True),
            sa.Column('occurred_at', sa.DateTime(timezone=True), nullable=False),
            sa.Column('resolved_at', sa.DateTime(timezone=True), nullable=True),
            sa.UniqueConstraint('dedupe_key', name='uq_abnormal_events_dedupe_key'),
        )

    if 'fno_debut_cohorts' not in present:
        op.create_table(
            'fno_debut_cohorts',
            sa.Column('id', sa.Integer(), primary_key=True, autoincrement=True),
            sa.Column('symbol', sa.String(32), nullable=False),
            sa.Column('instrument_key', sa.String(64), nullable=True),
            sa.Column('effective_date', sa.String(10), nullable=False),
            sa.Column('lot_size', sa.Integer(), nullable=True),
            sa.Column('source', sa.String(32), nullable=False, server_default='upstox'),
            sa.Column('as_of', sa.String(32), nullable=True),
            sa.UniqueConstraint('symbol', name='uq_fno_debut_cohorts_symbol'),
        )

    if 'linked_holding_edges' not in present:
        op.create_table(
            'linked_holding_edges',
            sa.Column('id', sa.Integer(), primary_key=True, autoincrement=True),
            sa.Column('source_symbol', sa.String(32), nullable=False),
            sa.Column('linked_symbol', sa.String(32), nullable=False),
            sa.Column('relation', sa.String(32), nullable=False),
            sa.Column('detail', sa.Text(), nullable=True),
            sa.Column('source', sa.String(32), nullable=False, server_default='upstox'),
            sa.Column('as_of', sa.String(32), nullable=True),
            sa.UniqueConstraint(
                'source_symbol', 'linked_symbol', 'relation',
                name='uq_linked_holding_edges',
            ),
        )

    for table, indexes in TABLES:
        existing = _index_names(table)
        for name, columns in indexes:
            if name not in existing:
                op.create_index(name, table, columns)


def downgrade() -> None:
    present = _tables()
    for table, _indexes in reversed(TABLES):
        if table in present:
            op.drop_table(table)
