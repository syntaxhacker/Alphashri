"""``scan_interval_secs`` was added to the StrategyConfig model without a
migration, so pre-existing databases 500 on every ``/api/strategies*`` read
(``no such column: strategy_configs.scan_interval_secs``). The
``sci1a2b3c4d5e`` migration must add the column (backfilling the model
default of 5), be idempotent on ``create_all``-built schemas, and remove
it cleanly on downgrade.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

from db.database import get_db
from db.models import StrategyConfig, User

pytestmark = pytest.mark.unit

ROOT = Path(__file__).resolve().parents[1]
VERSIONS = ROOT / "db" / "migrations" / "versions"
REVISION = "sci1a2b3c4d5e"


class _OperationProxy:
    """Expose ``get_bind`` on an Alembic Operations object for these migrations."""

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


def _columns(engine, table="strategy_configs"):
    with engine.connect() as connection:
        inspector = sa.inspect(connection)
        return {col["name"]: col for col in inspector.get_columns(table)}


def _make_engine(tmp_path):
    return sa.create_engine(
        f"sqlite:///{tmp_path / 'drifted.db'}",
        connect_args={"check_same_thread": False},
    )


def test_upgrade_adds_column_and_backfills_model_default(tmp_path):
    engine = _make_engine(tmp_path)
    try:
        with engine.begin() as connection:
            connection.execute(sa.text(
                "CREATE TABLE strategy_configs "
                "(id INTEGER PRIMARY KEY, name VARCHAR NOT NULL)"
            ))
            connection.execute(sa.text(
                "INSERT INTO strategy_configs (id, name) VALUES (1, 'legacy')"
            ))

        migration = _load_migration()
        assert migration.down_revision == "ntf1a2b3c4d5e"
        _run(engine, migration, "upgrade")

        cols = _columns(engine)
        assert "scan_interval_secs" in cols
        assert str(cols["scan_interval_secs"]["type"]).upper().startswith("INTEGER")
        with engine.connect() as connection:
            value = connection.execute(sa.text(
                "SELECT scan_interval_secs FROM strategy_configs WHERE id = 1"
            )).scalar_one()
        assert value == 5
    finally:
        engine.dispose()


def test_upgrade_and_downgrade_are_idempotent(tmp_path):
    engine = _make_engine(tmp_path)
    try:
        # A create_all-built DB already carries the column; upgrade must not fail.
        StrategyConfig.__table__.create(bind=engine)
        migration = _load_migration()

        _run(engine, migration, "upgrade")
        _run(engine, migration, "upgrade")
        assert "scan_interval_secs" in _columns(engine)

        _run(engine, migration, "downgrade")
        _run(engine, migration, "downgrade")
        assert "scan_interval_secs" not in _columns(engine)
    finally:
        engine.dispose()


def test_strategies_endpoints_500_before_and_200_after_upgrade(tmp_path):
    engine = _make_engine(tmp_path)
    try:
        StrategyConfig.__table__.create(bind=engine)
        with engine.begin() as connection:
            connection.execute(sa.text(
                "ALTER TABLE strategy_configs DROP COLUMN scan_interval_secs"
            ))
            connection.execute(sa.text(
                "INSERT INTO strategy_configs (uuid, name, strategy_type, is_template, is_active) "
                "VALUES ('tpl-1', 'Tpl', 'ORB', 1, 1), ('var-1', 'Var', 'ORB', 0, 1)"
            ))

        session_factory = sessionmaker(bind=engine, autocommit=False, autoflush=False)

        def override_get_db():
            db = session_factory()
            try:
                yield db
            finally:
                db.close()

        from api.auth import get_current_user
        from api.strat_api import router as strategies_router

        app = FastAPI()
        app.include_router(strategies_router)
        app.dependency_overrides[get_db] = override_get_db
        app.dependency_overrides[get_current_user] = lambda: User(id=1, email="t@t.t")

        client = TestClient(app, raise_server_exceptions=False)
        # Drifted schema: the reported failure.
        try:
            assert client.get("/api/strategies").status_code == 500
        finally:
            client.close()

        _run(engine, _load_migration(), "upgrade")

        client = TestClient(app, raise_server_exceptions=False)
        try:
            listed = client.get("/api/strategies")
            assert listed.status_code == 200
            assert listed.json()["count"] == 1
            assert listed.json()["strategies"][0]["scan_interval_secs"] == 5

            templates = client.get("/api/strategies/templates")
            assert templates.status_code == 200
            assert templates.json()["count"] == 1

            variations = client.get("/api/strategies/variations")
            assert variations.status_code == 200
            assert len(variations.json()) == 2
        finally:
            client.close()
    finally:
        engine.dispose()
