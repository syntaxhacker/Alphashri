"""The perf indexes from ``dbp1a2b3c4d5e`` stay declared and the migration is
idempotent on a ``create_all``-built schema.

Covers the three paths that motivated the change: the symbols cache cold load
(covering projection), bot-state open positions (bot_id + is_test) and the
screener recent 52w-high lookup (symbol + is_high + touched_date).
"""
from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

from db.models import Base

pytestmark = pytest.mark.unit

ROOT = Path(__file__).resolve().parents[1]
VERSIONS = ROOT / "db" / "migrations" / "versions"
REVISION = "dbp1a2b3c4d5e"

INDEXES = {
    "ix_instruments_segment_symbol_name_isin": "instruments",
    "ix_positions_bot_test": "positions",
    "ix_stock52_touches_symbol_high_date": "stock_52week_touches",
}


class _OperationProxy:
    def __init__(self, operations: Operations, bind):
        self._operations = operations
        self._bind = bind

    def __getattr__(self, name):
        return getattr(self._operations, name)

    def get_bind(self):
        return self._bind


def _load_migration():
    path = next(VERSIONS.glob(f"*{REVISION}*.py"))
    spec = importlib.util.spec_from_file_location(f"migration_{REVISION}", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _run(engine, module, direction: str) -> None:
    with engine.begin() as connection:
        operations = Operations(MigrationContext.configure(connection))
        module.op = _OperationProxy(operations, connection)
        getattr(module, direction)()


def _index_names(engine, table: str) -> set[str]:
    with engine.connect() as connection:
        return {idx["name"] for idx in sa.inspect(connection).get_indexes(table)}


def test_models_declare_the_perf_indexes():
    for name, table in INDEXES.items():
        assert name in {idx.name for idx in Base.metadata.tables[table].indexes}, (name, table)


def test_migration_is_idempotent_and_reversible(tmp_path):
    engine = sa.create_engine(
        f"sqlite:///{tmp_path / 'perf.db'}", connect_args={"check_same_thread": False}
    )
    try:
        Base.metadata.create_all(bind=engine)
        migration = _load_migration()
        assert migration.down_revision == "ixgap1a2b3c4d5e"

        # Simulate a database that predates the migration.
        with engine.begin() as connection:
            for name in INDEXES:
                connection.execute(sa.text(f"DROP INDEX {name}"))

        _run(engine, migration, "upgrade")
        for name, table in INDEXES.items():
            assert name in _index_names(engine, table)

        # create_all already carried them: a second upgrade must be a no-op.
        _run(engine, migration, "upgrade")
        for name, table in INDEXES.items():
            assert name in _index_names(engine, table)

        _run(engine, migration, "downgrade")
        for name, table in INDEXES.items():
            assert name not in _index_names(engine, table)

        _run(engine, migration, "upgrade")
        for name, table in INDEXES.items():
            assert name in _index_names(engine, table)
    finally:
        engine.dispose()
