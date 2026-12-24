"""DB-06: scan_interval_secs NULLs are backfilled and the server default installed."""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

pytestmark = pytest.mark.unit

ROOT = Path(__file__).resolve().parents[1]
VERSIONS = ROOT / "db" / "migrations" / "versions"
REVISION = "sif1a2b3c4d5e"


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


def _engine(tmp_path):
    return sa.create_engine(
        f"sqlite:///{tmp_path / 'scan.db'}",
        connect_args={"check_same_thread": False},
    )


def _create_table(engine):
    with engine.begin() as connection:
        connection.execute(sa.text(
            "CREATE TABLE strategy_configs "
            "(id INTEGER PRIMARY KEY, name VARCHAR NOT NULL, scan_interval_secs INTEGER)"
        ))
        connection.execute(sa.text(
            "INSERT INTO strategy_configs (id, name, scan_interval_secs) "
            "VALUES (1, 'legacy', NULL), (2, 'explicit', 15)"
        ))


def _column_default(engine):
    with engine.connect() as connection:
        for col in sa.inspect(connection).get_columns("strategy_configs"):
            if col["name"] == "scan_interval_secs":
                return col["default"]
    return None


def test_upgrade_backfills_nulls_and_installs_default(tmp_path):
    engine = _engine(tmp_path)
    try:
        _create_table(engine)
        migration = _load_migration()

        _run(engine, migration, "upgrade")

        with engine.connect() as connection:
            rows = dict(connection.execute(sa.text(
                "SELECT id, scan_interval_secs FROM strategy_configs"
            )).all())
        assert rows == {1: 5, 2: 15}
        assert str(_column_default(engine)).strip("'") == "5"

        # A later insert that omits the column gets the default, not NULL.
        with engine.begin() as connection:
            connection.execute(sa.text(
                "INSERT INTO strategy_configs (id, name) VALUES (3, 'new')"
            ))
        with engine.connect() as connection:
            assert connection.execute(sa.text(
                "SELECT scan_interval_secs FROM strategy_configs WHERE id = 3"
            )).scalar_one() == 5

        # Re-running is a no-op, downgrade keeps the data but drops the default.
        _run(engine, migration, "upgrade")
        _run(engine, migration, "downgrade")
        assert _column_default(engine) is None
        with engine.connect() as connection:
            assert connection.execute(sa.text(
                "SELECT scan_interval_secs FROM strategy_configs WHERE id = 1"
            )).scalar_one() == 5
    finally:
        engine.dispose()
