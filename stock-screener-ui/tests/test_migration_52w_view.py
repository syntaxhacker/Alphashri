"""Final 52W cutover: the last migration removes the compatibility object.

``lvl3a2b3c4d5e`` still creates the read-only ``stock_52w_range`` view; the
final ``lvl4a2b3c4d5e`` migration drops it (and any leftover physical table).
After the final upgrade only ``stock_level_book`` remains, and its 52W columns
read correctly.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy.orm import Session

from db.models.level_book import StockLevelBook

ROOT = Path(__file__).resolve().parents[1]
VERSIONS = ROOT / "db" / "migrations" / "versions"

_LEVELBOOK_INSERT = """
INSERT INTO stock_level_book
    (symbol, timeframe, as_of, schema_version, sources_json, levels_json,
     high_52w, low_52w, close_52w, days_ago_52w, computed_at, updated_at)
VALUES
    ('RELIANCE', '1D', '2026-12-01', 1, '[]', '[]', 120.0, 80.0, 100.0, 3,
     '2026-12-01 10:00:00', '2026-12-01 10:00:00'),
    ('TCS', '1D', '2026-12-01', 1, '[]', '[]', NULL, NULL, 50.0, NULL,
     '2026-12-01 10:00:00', '2026-12-01 10:00:00'),
    ('RELIANCE', '15m', '2026-12-01', 1, '[]', '[]', 121.0, 79.0, 101.0, 1,
     '2026-12-01 10:00:00', '2026-12-01 10:00:00')
"""

_LEGACY_TABLE_DDL = """
CREATE TABLE stock_52w_range (
    symbol VARCHAR(32) NOT NULL PRIMARY KEY,
    high_52w FLOAT NOT NULL,
    low_52w FLOAT NOT NULL,
    close FLOAT NOT NULL,
    days_ago INTEGER,
    updated_at DATETIME
)
"""


class _OperationProxy:
    """Expose ``get_bind`` on an Alembic Operations object for these migrations."""

    def __init__(self, operations: Operations, bind):
        self._operations = operations
        self._bind = bind

    def __getattr__(self, name):
        return getattr(self._operations, name)

    def get_bind(self):
        return self._bind


def _load_migration(revision: str):
    path = next(VERSIONS.glob(f"*{revision}*.py"))
    spec = importlib.util.spec_from_file_location(f"migration_{revision}", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _run(engine, module, direction: str) -> None:
    with engine.begin() as connection:
        operations = Operations(MigrationContext.configure(connection))
        module.op = _OperationProxy(operations, connection)
        getattr(module, direction)()


def _make_engine(tmp_path):
    engine = sa.create_engine(
        f"sqlite:///{tmp_path / 'scratch.db'}",
        connect_args={"check_same_thread": False},
    )
    StockLevelBook.__table__.create(bind=engine)
    with engine.begin() as connection:
        connection.execute(sa.text(_LEVELBOOK_INSERT))
    return engine


def _object_kinds(engine):
    with engine.connect() as connection:
        inspector = sa.inspect(connection)
        return set(inspector.get_view_names()), set(inspector.get_table_names())


def _read_reliance(engine):
    with Session(engine) as session:
        row = (
            session.query(StockLevelBook)
            .filter(
                StockLevelBook.symbol == "RELIANCE",
                StockLevelBook.timeframe == "1D",
            )
            .one()
        )
        return row.high_52w, row.low_52w, row.close_52w, row.days_ago_52w


def test_final_upgrade_drops_the_lvl3_view(tmp_path):
    engine = _make_engine(tmp_path)
    try:
        _run(engine, _load_migration("lvl3a2b3c4d5e"), "upgrade")
        views, tables = _object_kinds(engine)
        assert "stock_52w_range" in views
        assert "stock_52w_range" not in tables

        final = _load_migration("lvl4a2b3c4d5e")
        _run(engine, final, "upgrade")

        views, tables = _object_kinds(engine)
        assert "stock_52w_range" not in views
        assert "stock_52w_range" not in tables

        # The LevelBook row (including its 52W columns) is untouched.
        assert _read_reliance(engine) == (120.0, 80.0, 100.0, 3)
    finally:
        engine.dispose()


def test_final_upgrade_drops_a_leftover_physical_table(tmp_path):
    engine = _make_engine(tmp_path)
    try:
        with engine.begin() as connection:
            connection.execute(sa.text(_LEGACY_TABLE_DDL))
            connection.execute(
                sa.text(
                    "INSERT INTO stock_52w_range "
                    "(symbol, high_52w, low_52w, close, days_ago) VALUES "
                    "('OLD', 1.0, 0.5, 0.75, 2)"
                )
            )

        _run(engine, _load_migration("lvl4a2b3c4d5e"), "upgrade")

        views, tables = _object_kinds(engine)
        assert "stock_52w_range" not in views
        assert "stock_52w_range" not in tables
        assert _read_reliance(engine) == (120.0, 80.0, 100.0, 3)
    finally:
        engine.dispose()


def test_final_upgrade_is_idempotent_with_no_compatibility_object(tmp_path):
    engine = _make_engine(tmp_path)
    try:
        final = _load_migration("lvl4a2b3c4d5e")
        _run(engine, final, "upgrade")
        _run(engine, final, "upgrade")

        views, tables = _object_kinds(engine)
        assert "stock_52w_range" not in views
        assert "stock_52w_range" not in tables
        assert _read_reliance(engine) == (120.0, 80.0, 100.0, 3)
    finally:
        engine.dispose()


def test_final_downgrade_restores_only_the_read_only_view(tmp_path):
    engine = _make_engine(tmp_path)
    try:
        final = _load_migration("lvl4a2b3c4d5e")
        _run(engine, final, "upgrade")
        _run(engine, final, "downgrade")

        views, tables = _object_kinds(engine)
        assert "stock_52w_range" in views
        assert "stock_52w_range" not in tables

        # The restored projection is still read-only.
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
