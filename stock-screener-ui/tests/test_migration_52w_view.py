"""The 52W compatibility view migration: upgrade creates a view, downgrade a table."""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

ROOT = Path(__file__).resolve().parents[1]
MIGRATION_PATH = next(
    (ROOT / "db" / "migrations" / "versions").glob("*lvl3a2b3c4d5e*.py")
)

_LEVELBOOK_DDL = """
CREATE TABLE stock_level_book (
    symbol VARCHAR(32) NOT NULL,
    timeframe VARCHAR(8) NOT NULL,
    as_of VARCHAR(10) NOT NULL,
    high_52w FLOAT,
    low_52w FLOAT,
    close_52w FLOAT,
    days_ago_52w INTEGER,
    computed_at DATETIME,
    updated_at DATETIME,
    PRIMARY KEY (symbol, timeframe)
)
"""

_SEED_SQL = """
INSERT INTO stock_level_book
    (symbol, timeframe, as_of, high_52w, low_52w, close_52w, days_ago_52w,
     computed_at, updated_at)
VALUES
    ('RELIANCE', '1D', '2026-12-01', 120.0, 80.0, 100.0, 3,
     '2026-12-01 10:00:00', '2026-12-01 10:00:00'),
    ('TCS', '1D', '2026-12-01', NULL, NULL, 50.0, NULL,
     '2026-12-01 10:00:00', '2026-12-01 10:00:00'),
    ('RELIANCE', '15m', '2026-12-01', 121.0, 79.0, 101.0, 1,
     '2026-12-01 10:00:00', '2026-12-01 10:00:00'),
    ('INFY', '1D', '2026-12-01', 200.0, 100.0, 150.0, NULL,
     NULL, '2026-12-02 09:00:00')
"""


class _OperationProxy:
    """Expose ``get_bind`` on an Alembic Operations object for this migration."""

    def __init__(self, operations: Operations, bind):
        self._operations = operations
        self._bind = bind

    def __getattr__(self, name):
        return getattr(self._operations, name)

    def get_bind(self):
        return self._bind


def _load_migration():
    spec = importlib.util.spec_from_file_location("migration_52w_view", MIGRATION_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _run(engine, direction: str) -> None:
    module = _load_migration()
    with engine.begin() as connection:
        operations = Operations(MigrationContext.configure(connection))
        module.op = _OperationProxy(operations, connection)
        getattr(module, direction)()


def _make_engine(tmp_path):
    engine = sa.create_engine(
        f"sqlite:///{tmp_path / 'scratch.db'}",
        connect_args={"check_same_thread": False},
    )
    with engine.begin() as connection:
        connection.execute(sa.text(_LEVELBOOK_DDL))
        connection.execute(sa.text(_SEED_SQL))
    return engine


def _object_names(engine):
    with engine.connect() as connection:
        inspector = sa.inspect(connection)
        return set(inspector.get_view_names()), set(inspector.get_table_names())


def _columns(engine, name):
    with engine.connect() as connection:
        return {
            column["name"] for column in sa.inspect(connection).get_columns(name)
        }


def test_upgrade_creates_a_view_backed_by_levelbook(tmp_path):
    engine = _make_engine(tmp_path)
    try:
        _run(engine, "upgrade")

        views, tables = _object_names(engine)
        assert "stock_52w_range" in views
        assert "stock_52w_range" not in tables
        assert _columns(engine, "stock_52w_range") == {
            "symbol",
            "high_52w",
            "low_52w",
            "close",
            "days_ago",
            "updated_at",
        }
        with engine.connect() as connection:
            rows = connection.execute(
                sa.text(
                    "SELECT symbol, high_52w, low_52w, close, days_ago, updated_at "
                    "FROM stock_52w_range ORDER BY symbol"
                )
            ).mappings().all()

        assert [row["symbol"] for row in rows] == ["INFY", "RELIANCE"]
        reliance = rows[1]
        assert reliance["high_52w"] == 120.0
        assert reliance["low_52w"] == 80.0
        assert reliance["close"] == 100.0
        assert reliance["days_ago"] == 3
        assert reliance["updated_at"] == "2026-12-01 10:00:00"
        assert rows[0]["updated_at"] == "2026-12-02 09:00:00"

        # Re-running the migration is safe whether the object is already the
        # view or still the old table.
        _run(engine, "upgrade")
        with engine.connect() as connection:
            count = connection.execute(
                sa.text("SELECT COUNT(*) FROM stock_52w_range")
            ).scalar_one()
        assert count == 2

        # The compatibility view is read-only: no insert should succeed.
        with pytest.raises(sa.exc.DatabaseError):
            with engine.begin() as connection:
                connection.execute(
                    sa.text(
                        "INSERT INTO stock_52w_range "
                        "(symbol, high_52w, low_52w, close) VALUES "
                        "('NEW', 1.0, 0.5, 0.75)"
                    )
                )
    finally:
        engine.dispose()


def test_downgrade_recreates_the_old_table_shape(tmp_path):
    engine = _make_engine(tmp_path)
    try:
        _run(engine, "upgrade")
        _run(engine, "downgrade")

        views, tables = _object_names(engine)
        assert "stock_52w_range" not in views
        assert "stock_52w_range" in tables
        assert _columns(engine, "stock_52w_range") == {
            "symbol",
            "high_52w",
            "low_52w",
            "close",
            "days_ago",
            "updated_at",
        }

        # Downgrade is idempotent and upgrade can run again from the table.
        _run(engine, "downgrade")
        views, tables = _object_names(engine)
        assert "stock_52w_range" not in views
        assert "stock_52w_range" in tables
        _run(engine, "upgrade")
        views, tables = _object_names(engine)
        assert "stock_52w_range" in views
        assert "stock_52w_range" not in tables
    finally:
        engine.dispose()


def test_round_trip_view_table_view_keeps_the_table_on_downgrade(tmp_path):
    engine = _make_engine(tmp_path)
    try:
        _run(engine, "upgrade")
        views, tables = _object_names(engine)
        assert "stock_52w_range" in views
        assert "stock_52w_range" not in tables

        _run(engine, "downgrade")
        views, tables = _object_names(engine)
        assert "stock_52w_range" not in views
        assert "stock_52w_range" in tables
        assert _columns(engine, "stock_52w_range") == {
            "symbol",
            "high_52w",
            "low_52w",
            "close",
            "days_ago",
            "updated_at",
        }

        # A second downgrade must leave the existing old table alone.
        _run(engine, "downgrade")
        views, tables = _object_names(engine)
        assert "stock_52w_range" not in views
        assert "stock_52w_range" in tables
        assert _columns(engine, "stock_52w_range") == {
            "symbol",
            "high_52w",
            "low_52w",
            "close",
            "days_ago",
            "updated_at",
        }

        _run(engine, "upgrade")
        views, tables = _object_names(engine)
        assert "stock_52w_range" in views
        assert "stock_52w_range" not in tables
    finally:
        engine.dispose()
