"""DB-14 / DB-15: redundant indexes are gone and FK reverse lookups are indexed.

The drift gate proves model == migrated schema; this pins the actual outcome
so a future edit cannot put a duplicate index back on both sides.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest
import sqlalchemy as sa

ROOT = Path(__file__).resolve().parents[1]

pytestmark = pytest.mark.unit

DROPPED = (
    ("market_holidays", "ix_market_holidays_date"),
    ("stock_52week_touches", "ix_stock_52week_touches_symbol_touched_date"),
    ("instruments", "ix_instruments_segment"),
    ("news_articles", "ix_news_articles_source"),
    ("option_paper_positions", "ix_option_paper_positions_user_id"),
    ("replay_saved_configs", "ix_replay_saved_configs_user_id"),
    ("user_saved_configs", "ix_user_saved_configs_user_id"),
    ("user_saved_configs", "ix_user_saved_configs_scope"),
)
ADDED = (
    ("bot_strategies", "ix_bot_strategies_strategy_id"),
    ("notifier_reads", "ix_notifier_reads_event_id"),
    ("strategy_configs", "ix_strategy_configs_parent_id"),
    ("strategy_runtime_states", "ix_strategy_runtime_states_user_id"),
)


@pytest.fixture(scope="module")
def migrated_engine(tmp_path_factory):
    db_path = tmp_path_factory.mktemp("indexhyg") / "migrated.db"
    env = os.environ.copy()
    env["DATABASE_URL"] = f"sqlite:///{db_path}"
    env.setdefault("JWT_SECRET_KEY", "index-hygiene-test")
    result = subprocess.run(
        [sys.executable, "-m", "alembic", "upgrade", "head"],
        cwd=ROOT,
        env=env,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stderr
    engine = sa.create_engine(f"sqlite:///{db_path}")
    yield engine
    engine.dispose()


def _indexes(connection, table: str) -> set[str]:
    return {idx["name"] for idx in sa.inspect(connection).get_indexes(table)}


def test_index_hygiene_outcome(migrated_engine):
    with migrated_engine.connect() as connection:
        for table, name in DROPPED:
            assert name not in _indexes(connection, table), f"{name} still on {table}"
        for table, name in ADDED:
            assert name in _indexes(connection, table), f"{name} missing on {table}"
