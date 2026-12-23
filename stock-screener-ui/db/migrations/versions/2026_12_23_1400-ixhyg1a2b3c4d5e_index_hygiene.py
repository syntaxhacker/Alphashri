"""index hygiene: drop prefix/duplicate indexes, add missing FK indexes

Drops (each is either a duplicate of a UNIQUE constraint/index or a strict
left prefix of a wider index, so every lookup it served still has a covering
index):

- ``ix_market_holidays_date``          duplicate of ``uq_market_holiday_date``
- ``ix_stock_52week_touches_symbol_touched_date`` duplicate of
  ``uq_symbol_touched_date``
- ``ix_instruments_segment``           prefix of the two segment composites
- ``ix_news_articles_source``          prefix of ``ix_news_articles_source_fetched``
- ``ix_option_paper_positions_user_id`` prefix of ``ix_opp_user_status``
- ``ix_replay_saved_configs_user_id``  prefix of ``ix_replay_saved_configs_user_updated``
- ``ix_user_saved_configs_user_id``    prefix of ``ix_user_saved_configs_user_scope``
- ``ix_user_saved_configs_scope``      prefix of ``ix_user_saved_configs_scope_name``

Adds (SQLite does not auto-index FK columns; reverse lookups would scan):

- ``ix_bot_strategies_strategy_id`` (composite PK leads with bot_id)
- ``ix_notifier_reads_event_id`` (composite PK leads with user_id)
- ``ix_strategy_configs_parent_id``
- ``ix_strategy_runtime_states_user_id``

Revision ID: ixhyg1a2b3c4d5e
Revises: nug1a2b3c4d5e
"""

from alembic import op
import sqlalchemy as sa

revision = "ixhyg1a2b3c4d5e"
down_revision = "nug1a2b3c4d5e"
branch_labels = None
depends_on = None

# name -> (table, columns, unique)
_DROP = {
    "ix_market_holidays_date": ("market_holidays", ["date"], True),
    "ix_stock_52week_touches_symbol_touched_date": (
        "stock_52week_touches", ["symbol", "touched_date"], False,
    ),
    "ix_instruments_segment": ("instruments", ["segment"], False),
    "ix_news_articles_source": ("news_articles", ["source"], False),
    "ix_option_paper_positions_user_id": ("option_paper_positions", ["user_id"], False),
    "ix_replay_saved_configs_user_id": ("replay_saved_configs", ["user_id"], False),
    "ix_user_saved_configs_user_id": ("user_saved_configs", ["user_id"], False),
    "ix_user_saved_configs_scope": ("user_saved_configs", ["scope"], False),
}

_ADD = (
    ("ix_bot_strategies_strategy_id", "bot_strategies", ["strategy_id"]),
    ("ix_notifier_reads_event_id", "notifier_reads", ["event_id"]),
    ("ix_strategy_configs_parent_id", "strategy_configs", ["parent_id"]),
    ("ix_strategy_runtime_states_user_id", "strategy_runtime_states", ["user_id"]),
)


def _index_names(table: str) -> set[str]:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if table not in inspector.get_table_names():
        return set()
    return {idx["name"] for idx in inspector.get_indexes(table)}


def upgrade() -> None:
    for name, (table, _columns, _unique) in _DROP.items():
        if name in _index_names(table):
            op.drop_index(name, table_name=table)
    for name, table, columns in _ADD:
        if name not in _index_names(table):
            op.create_index(name, table, columns)


def downgrade() -> None:
    for name, table, _columns in reversed(_ADD):
        if name in _index_names(table):
            op.drop_index(name, table_name=table)
    for name, (table, columns, unique) in _DROP.items():
        if name not in _index_names(table):
            op.create_index(name, table, columns, unique=unique)
