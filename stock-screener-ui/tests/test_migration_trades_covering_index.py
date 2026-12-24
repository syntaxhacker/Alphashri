"""Covering composite for the paper analytics reads (``tcidx1a2b3c4d5e``).

The migration is guarded and symmetric, and both endpoint query shapes must
plan as a covering-index search (no table lookups) once it is applied.
"""
from __future__ import annotations

import importlib.util
from datetime import datetime, timedelta
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

from db.models import Base

pytestmark = pytest.mark.unit

ROOT = Path(__file__).resolve().parents[1]
VERSIONS = ROOT / "db" / "migrations" / "versions"
REVISION = "tcidx1a2b3c4d5e"
INDEX = "ix_trades_user_test_exit_time_cover"
COLUMNS = [
    "user_id", "is_test", "exit_time",
    "strategy_id", "strategy_name", "net_pnl", "pnl", "costs",
    "bot_id", "symbol", "side", "entry_time", "pnl_pct", "exit_reason",
]

# Exact shapes of api/paper/dashboard_analytics.py and api/strategy_performance.py.
DASHBOARD = (
    "SELECT id, bot_id, strategy_id, strategy_name, symbol, side, entry_time, "
    "exit_time, pnl, pnl_pct, costs, net_pnl, exit_reason FROM trades "
    "WHERE user_id = 1 AND is_test = 0 AND exit_time IS NOT NULL "
    "AND exit_time <= :end AND exit_time >= :start "
    "ORDER BY exit_time DESC LIMIT 20000"
)
STRATEGY = (
    "SELECT strategy_id, strategy_name, count(id), "
    "coalesce(sum(CASE WHEN net_pnl > 0 THEN 1 ELSE 0 END), 0), "
    "coalesce(sum(CASE WHEN net_pnl < 0 THEN 1 ELSE 0 END), 0), "
    "coalesce(sum(net_pnl), 0.0), coalesce(sum(pnl), 0.0), "
    "coalesce(sum(costs), 0.0) FROM trades "
    "WHERE user_id = 1 AND is_test = 0 AND exit_time IS NOT NULL "
    "AND exit_time >= :start GROUP BY strategy_id, strategy_name"
)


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


def _plan(engine, sql: str, params: dict) -> str:
    with engine.connect() as connection:
        rows = connection.execute(sa.text("EXPLAIN QUERY PLAN " + sql), params).fetchall()
    return " | ".join(str(row[-1]) for row in rows)


def _seed(engine, rows: int = 5_000) -> None:
    trades = Base.metadata.tables["trades"]
    now = datetime(2026, 12, 22, 12, 0, 0)
    payload = []
    for i in range(rows):
        exit_time = now - timedelta(minutes=i)
        payload.append({
            "uuid": f"seed-{i}",
            "user_id": 1,
            "bot_id": 1,
            "strategy_id": i % 4,
            "strategy_name": f"Strat {i % 4}",
            "symbol": f"SYM{i}",
            "side": "BUY",
            "quantity": 1,
            "entry_price": 100.0,
            "entry_time": exit_time - timedelta(minutes=30),
            "is_test": False,
            "created_at": exit_time,
            "exit_time": exit_time,
            "exit_price": 101.0,
            "pnl": 10.0,
            "pnl_pct": 1.0,
            "costs": 1.0,
            "net_pnl": 9.0,
            "exit_reason": "target",
        })
    with engine.begin() as connection:
        connection.execute(trades.insert(), payload)
        connection.execute(sa.text("ANALYZE"))


def test_model_declares_the_covering_index():
    indexes = {idx.name: idx for idx in Base.metadata.tables["trades"].indexes}
    assert INDEX in indexes
    assert [column.name for column in indexes[INDEX].columns] == COLUMNS


def test_migration_creates_and_drops_it(tmp_path):
    engine = sa.create_engine(
        f"sqlite:///{tmp_path / 'covering.db'}", connect_args={"check_same_thread": False}
    )
    try:
        Base.metadata.create_all(bind=engine)
        # Simulate a database that predates the migration.
        with engine.begin() as connection:
            connection.execute(sa.text(f"DROP INDEX {INDEX}"))
        _seed(engine)

        migration = _load_migration()
        assert migration.down_revision == "ridx2a2b3c4d5e"
        params = {
            "end": datetime(2026, 12, 22, 12, 0, 0),
            "start": datetime(2026, 12, 21, 12, 0, 0),
        }
        assert INDEX not in _index_names(engine, "trades")
        assert "COVERING INDEX" not in _plan(engine, DASHBOARD, params)

        _run(engine, migration, "upgrade")
        assert INDEX in _index_names(engine, "trades")
        for label, sql in (("dashboard", DASHBOARD), ("strategy_performance", STRATEGY)):
            plan = _plan(engine, sql, params)
            assert f"COVERING INDEX {INDEX}" in plan, f"{label}: {plan}"

        # A second upgrade must be a no-op.
        _run(engine, migration, "upgrade")
        assert INDEX in _index_names(engine, "trades")

        _run(engine, migration, "downgrade")
        assert INDEX not in _index_names(engine, "trades")

        _run(engine, migration, "upgrade")
        assert INDEX in _index_names(engine, "trades")
    finally:
        engine.dispose()
