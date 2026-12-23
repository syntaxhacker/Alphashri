"""``pattern_hits`` keeps only non-redundant indexes (``rdi1a2b3c4d5e``).

The three dropped indexes were strict left prefixes of wider ones, so SQLite
serves the same equality lookups from the wider index while every write stops
maintaining a duplicate b-tree. The test also pins the query plans: the
prefix lookups must stay index searches after the drop.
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
REVISION = "rdi1a2b3c4d5e"

TABLE = "pattern_hits"
# dropped index -> column it served (and the wider indexes that still lead with it).
# ix_ph_job_created / ix_ph_tf_dedupe were added later (phi1a2b3c4d5e) and also
# lead with job_id / timeframe, so the planner is free to pick them for the
# prefix lookup instead of the older wider indexes.
REDUNDANT = {
    "ix_pattern_hits_job_id": (
        "job_id",
        ("ix_pattern_hits_job_status", "ix_ph_job_tf_conf", "ix_ph_job_created"),
    ),
    "ix_pattern_hits_symbol": ("symbol", ("ix_pattern_hits_symbol_timeframe", "ix_ph_dedupe_identity")),
    "ix_pattern_hits_timeframe": ("timeframe", ("ix_ph_tf_conf", "ix_ph_tf_dedupe")),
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


def _index_names(engine) -> set[str]:
    with engine.connect() as connection:
        return {idx["name"] for idx in sa.inspect(connection).get_indexes(TABLE)}


def _plan_for(engine, column: str) -> str:
    with engine.connect() as connection:
        rows = connection.execute(
            sa.text(f"EXPLAIN QUERY PLAN SELECT * FROM {TABLE} WHERE {column} = 'x'")
        ).fetchall()
    return " | ".join(str(row[-1]) for row in rows)


def test_model_no_longer_declares_the_redundant_indexes():
    declared = {idx.name for idx in Base.metadata.tables[TABLE].indexes}
    assert declared.isdisjoint(REDUNDANT), declared & set(REDUNDANT)
    for _, (_, covering) in REDUNDANT.items():
        assert any(name in declared for name in covering), covering


def test_migration_drops_and_restores_them(tmp_path):
    engine = sa.create_engine(
        f"sqlite:///{tmp_path / 'drop.db'}", connect_args={"check_same_thread": False}
    )
    try:
        Base.metadata.create_all(bind=engine)
        migration = _load_migration()
        assert migration.down_revision == "adr1a2b3c4d5e"

        # Simulate a database that predates the migration.
        with engine.begin() as connection:
            for name, (column, _covering) in REDUNDANT.items():
                connection.execute(sa.text(f"CREATE INDEX {name} ON {TABLE} ({column})"))

        _run(engine, migration, "upgrade")
        assert _index_names(engine).isdisjoint(REDUNDANT)
        # The widened indexes still serve the prefix lookups: SEARCH, not SCAN.
        for column, covering in REDUNDANT.values():
            plan = _plan_for(engine, column)
            assert "SCAN" not in plan, plan
            assert any(name in plan for name in covering), plan

        # A second upgrade must be a no-op.
        _run(engine, migration, "upgrade")
        assert _index_names(engine).isdisjoint(REDUNDANT)

        _run(engine, migration, "downgrade")
        assert set(REDUNDANT) <= _index_names(engine)

        _run(engine, migration, "upgrade")
        assert _index_names(engine).isdisjoint(REDUNDANT)
    finally:
        engine.dispose()
