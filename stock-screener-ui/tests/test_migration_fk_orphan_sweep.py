"""Orphan sweep before FK enforcement (``fk1a2b3c4d5e``).

Enabling ``PRAGMA foreign_keys`` does not validate existing rows, so the
one-off sweep repairs nullable FK orphans, deletes NOT NULL ones, protects
history tables and reports every count.
"""

from __future__ import annotations

import importlib.util
import logging
from datetime import datetime
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

from db.models import Base

pytestmark = pytest.mark.unit

ROOT = Path(__file__).resolve().parents[1]
VERSIONS = ROOT / "db" / "migrations" / "versions"
REVISION = "fk1a2b3c4d5e"
NOW = datetime(2026, 12, 23, 9, 15, 0)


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


def _make_engine(tmp_path):
    return sa.create_engine(
        f"sqlite:///{tmp_path / 'orphans.db'}",
        connect_args={"check_same_thread": False},
    )


def _trade(conn, trades, *, row_id: int, user_id: int, bot_id, strategy_id) -> None:
    conn.execute(trades.insert().values(
        id=row_id,
        uuid=f"trade-{row_id}",
        user_id=user_id,
        bot_id=bot_id,
        strategy_id=strategy_id,
        strategy_name="S",
        symbol=f"SYM{row_id}",
        side="BUY",
        quantity=1,
        entry_price=10.0,
        entry_time=NOW,
        is_test=False,
        created_at=NOW,
    ))


def test_sweep_repairs_deletes_and_protects(tmp_path, caplog):
    caplog.set_level(logging.INFO)
    engine = _make_engine(tmp_path)
    try:
        Base.metadata.create_all(bind=engine)
        tables = Base.metadata.tables
        with engine.begin() as conn:
            conn.execute(tables["users"].insert().values(
                id=1, email="owner@example.com", hashed_password="x"
            ))
            conn.execute(tables["chat_conversations"].insert().values(
                id=1, uuid="conv-1", user_id=1, title="ok"
            ))
            conn.execute(tables["chat_messages"].insert().values(
                id=1, uuid="msg-ok", conversation_id=1, role="user", content="ok"
            ))
            conn.execute(tables["chat_messages"].insert().values(
                id=2, uuid="msg-orphan", conversation_id=99999, role="user", content="orphan"
            ))
            _trade(conn, tables["trades"], row_id=1, user_id=1, bot_id=99999, strategy_id=1)
            _trade(conn, tables["trades"], row_id=2, user_id=99999, bot_id=99999, strategy_id=None)

        migration = _load_migration()
        assert migration.down_revision == "tcidx1a2b3c4d5e"
        _run(engine, migration, "upgrade")

        with engine.connect() as conn:
            assert conn.execute(sa.text("SELECT COUNT(*) FROM chat_messages WHERE id = 2")).scalar() == 0
            assert conn.execute(sa.text("SELECT COUNT(*) FROM chat_messages WHERE id = 1")).scalar() == 1
            # Nullable FK is repaired, not deleted.
            assert conn.execute(sa.text("SELECT bot_id FROM trades WHERE id = 1")).scalar() is None
            # Protected history row is kept (only its nullable bot_id was repaired).
            assert conn.execute(sa.text("SELECT user_id FROM trades WHERE id = 2")).scalar() == 99999

        assert "orphan sweep: deleted 1 row(s) chat_messages -> chat_conversations" in caplog.text
        assert "orphan sweep: repaired 2 row(s) trades -> bot_configs" in caplog.text
        assert "orphan sweep: LEFT 1 orphan row(s) trades -> users" in caplog.text

        # Idempotent: a second run changes nothing and does not fail.
        _run(engine, migration, "upgrade")
        _run(engine, migration, "downgrade")
    finally:
        engine.dispose()


def test_sweep_is_clean_on_a_fresh_schema(tmp_path):
    engine = _make_engine(tmp_path)
    try:
        Base.metadata.create_all(bind=engine)
        migration = _load_migration()
        with engine.begin() as connection:
            operations = Operations(MigrationContext.configure(connection))
            migration.op = _OperationProxy(operations, connection)
            result = migration._sweep(connection)
        assert result == {"repaired": {}, "deleted": {}, "kept": {}}
    finally:
        engine.dispose()
