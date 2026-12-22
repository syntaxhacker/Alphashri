"""Second prefix-redundant index batch (``ridx2a2b3c4d5e``).

Each dropped index is a strict left prefix of a wider index, so the prefix
lookups must keep the same index-search plan while writes stop maintaining a
duplicate b-tree. The migration is guarded and symmetric.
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
REVISION = "ridx2a2b3c4d5e"

# dropped index -> (table, column, wider indexes that still lead with it)
REDUNDANT = {
    "ix_pattern_hits_symbol_timeframe": (
        "pattern_hits",
        "symbol",
        ("ix_ph_dedupe_identity",),
    ),
    "ix_positions_bot_id": ("positions", "bot_id", ("ix_positions_bot_test",)),
    "ix_positions_user_id": ("positions", "user_id", ("ix_positions_user_symbol",)),
    "ix_trades_bot_id": ("trades", "bot_id", ("ix_trades_bot_test_exit_time",)),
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


def _plan_for(engine, table: str, column: str) -> str:
    with engine.connect() as connection:
        rows = connection.execute(
            sa.text(f"EXPLAIN QUERY PLAN SELECT * FROM {table} WHERE {column} = 'x'")
        ).fetchall()
    return " | ".join(str(row[-1]) for row in rows)


def test_model_no_longer_declares_the_redundant_indexes():
    for name, (table, _column, covering) in REDUNDANT.items():
        declared = {idx.name for idx in Base.metadata.tables[table].indexes}
        assert name not in declared, (name, table)
        assert any(c in declared for c in covering), (name, covering)


def test_migration_drops_and_restores_them(tmp_path):
    engine = sa.create_engine(
        f"sqlite:///{tmp_path / 'drop2.db'}", connect_args={"check_same_thread": False}
    )
    try:
        Base.metadata.create_all(bind=engine)
        migration = _load_migration()
        assert migration.down_revision == "rdi1a2b3c4d5e"

        # Simulate a database that predates the migration.
        with engine.begin() as connection:
            for name, (table, column, _covering) in REDUNDANT.items():
                suffix = (
                    f"{column}, timeframe" if name == "ix_pattern_hits_symbol_timeframe" else column
                )
                connection.execute(sa.text(f"CREATE INDEX {name} ON {table} ({suffix})"))

        _run(engine, migration, "upgrade")
        for name, (table, column, covering) in REDUNDANT.items():
            assert name not in _index_names(engine, table)
            # Prefix lookups stay index searches on a wider index.
            plan = _plan_for(engine, table, column)
            assert "SCAN" not in plan, plan
            assert any(c in plan for c in covering), plan

        # A second upgrade must be a no-op.
        _run(engine, migration, "upgrade")
        for name, (table, _column, _covering) in REDUNDANT.items():
            assert name not in _index_names(engine, table)

        _run(engine, migration, "downgrade")
        for name, (table, _column, _covering) in REDUNDANT.items():
            assert name in _index_names(engine, table)

        _run(engine, migration, "upgrade")
        for name, (table, _column, _covering) in REDUNDANT.items():
            assert name not in _index_names(engine, table)
    finally:
        engine.dispose()
