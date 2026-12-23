"""DB-13 / DB-16: migration file lock and in-memory SQLite URL handling."""

from __future__ import annotations

import threading
import time

import pytest
from sqlalchemy.pool import QueuePool, SingletonThreadPool

pytestmark = pytest.mark.unit


class TestInMemoryUrls:
    @pytest.mark.parametrize(
        "url",
        [
            "sqlite://",
            "sqlite:///:memory:",
            "sqlite+pysqlite://",
            "sqlite:///file:memdb1?mode=memory&cache=shared&uri=true",
        ],
    )
    def test_every_memory_spelling_uses_singleton_pool(self, url):
        from db.database import _build_engine

        engine = _build_engine(url)
        try:
            assert engine.dialect.name == "sqlite"
            assert isinstance(engine.pool, SingletonThreadPool)
        finally:
            engine.dispose()

    def test_file_url_keeps_queue_pool(self, tmp_path):
        from db.database import _build_engine

        engine = _build_engine(f"sqlite:///{tmp_path / 'file.db'}")
        try:
            assert isinstance(engine.pool, QueuePool)
        finally:
            engine.dispose()


class TestMigrationLock:
    def test_memory_url_has_no_lock_path(self, monkeypatch):
        import db.database as database

        monkeypatch.setattr(database, "SQLALCHEMY_DATABASE_URL", "sqlite:///:memory:")
        assert database._migration_lock_path() is None

    def test_file_url_lock_path_sits_beside_database(self, monkeypatch, tmp_path):
        import db.database as database

        monkeypatch.setattr(
            database, "SQLALCHEMY_DATABASE_URL", f"sqlite:///{tmp_path / 'app.db'}"
        )
        assert database._migration_lock_path() == tmp_path / "app.db.migrate.lock"

    def test_concurrent_upgrades_serialize(self, monkeypatch, tmp_path):
        import alembic.command

        import db.database as database

        monkeypatch.setattr(
            database, "SQLALCHEMY_DATABASE_URL", f"sqlite:///{tmp_path / 'app.db'}"
        )
        state = {"active": 0, "max_active": 0}
        guard = threading.Lock()

        def fake_upgrade(_cfg, _revision):
            with guard:
                state["active"] += 1
                state["max_active"] = max(state["max_active"], state["active"])
            time.sleep(0.1)
            with guard:
                state["active"] -= 1

        monkeypatch.setattr(alembic.command, "upgrade", fake_upgrade)

        threads = [
            threading.Thread(target=database._run_alembic_migrations)
            for _ in range(2)
        ]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=10)

        assert not any(thread.is_alive() for thread in threads)
        assert state["max_active"] == 1
