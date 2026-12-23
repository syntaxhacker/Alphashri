"""NULL-safe unique guards for trades/positions (``nug1a2b3c4d5e``).

SQL UNIQUE treats NULLs as distinct, so the old constraints allowed unlimited
duplicates whenever ``bot_id``/``strategy_id`` were NULL. The partial indexes
must dedupe pre-existing rows, then reject new duplicates in every NULL
pattern while leaving genuinely distinct rows alone.
"""

from __future__ import annotations

import importlib.util
import logging
from datetime import datetime, timedelta
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy.exc import IntegrityError

from db.models import Base

pytestmark = pytest.mark.unit

ROOT = Path(__file__).resolve().parents[1]
VERSIONS = ROOT / "db" / "migrations" / "versions"
REVISION = "nug1a2b3c4d5e"
NOW = datetime(2026, 12, 23, 9, 30, 0)

GUARD_NAMES = {
    "uq_trades_user_strategy_symbol_entry_no_bot",
    "uq_trades_user_bot_symbol_entry_no_strategy",
    "uq_trades_user_symbol_entry_no_bot_no_strategy",
    "uq_positions_bot_symbol_no_strategy",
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
        return {index["name"] for index in sa.inspect(connection).get_indexes(table)}


def _trade(conn, trades, *, row_id: int, symbol: str, bot_id, strategy_id, entry_time=NOW):
    conn.execute(trades.insert().values(
        id=row_id,
        uuid=f"trade-{row_id}",
        user_id=1,
        bot_id=bot_id,
        strategy_id=strategy_id,
        strategy_name="S",
        symbol=symbol,
        side="BUY",
        quantity=1,
        entry_price=10.0,
        entry_time=entry_time,
        is_test=False,
        created_at=NOW,
    ))


def _position(conn, positions, *, row_id: int, symbol: str):
    conn.execute(positions.insert().values(
        id=row_id,
        uuid=f"pos-{row_id}",
        user_id=1,
        bot_id=1,
        strategy_id=None,
        strategy_name="S",
        symbol=symbol,
        side="BUY",
        quantity=1,
        entry_price=10.0,
        entry_time=NOW,
        is_test=False,
        created_at=NOW,
        updated_at=NOW,
    ))


def test_model_declares_the_guards():
    indexes = {index.name for table in Base.metadata.tables.values() for index in table.indexes}
    assert GUARD_NAMES <= indexes


def test_upgrade_dedupes_then_rejects_duplicates(tmp_path, caplog):
    caplog.set_level(logging.INFO)
    engine = sa.create_engine(
        f"sqlite:///{tmp_path / 'guards.db'}", connect_args={"check_same_thread": False}
    )
    try:
        Base.metadata.create_all(bind=engine)
        # Simulate a database that predates the migration.
        with engine.begin() as connection:
            for name in GUARD_NAMES:
                connection.exec_driver_sql(f"DROP INDEX {name}")

        trades = Base.metadata.tables["trades"]
        positions = Base.metadata.tables["positions"]
        with engine.begin() as connection:
            _trade(connection, trades, row_id=1, symbol="AAA", bot_id=None, strategy_id=None)
            _trade(connection, trades, row_id=2, symbol="AAA", bot_id=None, strategy_id=None)
            _trade(connection, trades, row_id=3, symbol="BBB", bot_id=1, strategy_id=None)
            _trade(connection, trades, row_id=4, symbol="BBB", bot_id=1, strategy_id=None)
            _trade(connection, trades, row_id=5, symbol="CCC", bot_id=None, strategy_id=2)
            _trade(connection, trades, row_id=6, symbol="CCC", bot_id=None, strategy_id=2)
            # Distinct entry_time is a different trade, not a duplicate.
            _trade(connection, trades, row_id=7, symbol="AAA", bot_id=None, strategy_id=None,
                   entry_time=NOW + timedelta(minutes=1))
            _position(connection, positions, row_id=1, symbol="DDD")
            _position(connection, positions, row_id=2, symbol="DDD")

        migration = _load_migration()
        assert migration.down_revision == "fk1a2b3c4d5e"
        _run(engine, migration, "upgrade")

        assert GUARD_NAMES <= _index_names(engine, "trades") | _index_names(engine, "positions")
        with engine.connect() as connection:
            assert connection.execute(sa.text("SELECT COUNT(*) FROM trades")).scalar() == 4
            assert connection.execute(sa.text("SELECT COUNT(*) FROM positions")).scalar() == 1
            assert connection.execute(
                sa.text("SELECT COUNT(*) FROM trades WHERE symbol = 'AAA'")
            ).scalar() == 2
        assert caplog.text.count("pre-existing duplicate row(s)") == 4

        # Every NULL pattern is now guarded.
        duplicates = (
            (trades, {"id": 8, "uuid": "t8", "user_id": 1, "bot_id": None, "strategy_id": None,
                      "strategy_name": "S", "symbol": "AAA", "side": "BUY", "quantity": 1,
                      "entry_price": 10.0, "entry_time": NOW, "is_test": False, "created_at": NOW}),
            (trades, {"id": 9, "uuid": "t9", "user_id": 1, "bot_id": 1, "strategy_id": None,
                      "strategy_name": "S", "symbol": "BBB", "side": "BUY", "quantity": 1,
                      "entry_price": 10.0, "entry_time": NOW, "is_test": False, "created_at": NOW}),
            (trades, {"id": 10, "uuid": "t10", "user_id": 1, "bot_id": None, "strategy_id": 2,
                      "strategy_name": "S", "symbol": "CCC", "side": "BUY", "quantity": 1,
                      "entry_price": 10.0, "entry_time": NOW, "is_test": False, "created_at": NOW}),
            (positions, {"id": 3, "uuid": "p3", "user_id": 1, "bot_id": 1, "strategy_id": None,
                         "strategy_name": "S", "symbol": "DDD", "side": "BUY", "quantity": 1,
                         "entry_price": 10.0, "entry_time": NOW, "is_test": False,
                         "created_at": NOW, "updated_at": NOW}),
        )
        for table, values in duplicates:
            with pytest.raises(IntegrityError):
                with engine.begin() as connection:
                    connection.execute(table.insert().values(**values))

        # Idempotent, and reversible.
        _run(engine, migration, "upgrade")
        _run(engine, migration, "downgrade")
        assert not (GUARD_NAMES & (_index_names(engine, "trades") | _index_names(engine, "positions")))
        _run(engine, migration, "upgrade")
    finally:
        engine.dispose()
