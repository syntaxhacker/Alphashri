"""WAL maintenance policy: throttled passive checkpoint + explicit maintenance CLI.

The WAL file is recycled, never shrunk, by SQLite's automatic checkpoint. A
pinned read snapshot lets it grow without bound; the policy under test is
(a) a throttled PASSIVE checkpoint on pool checkin that reclaims frames as soon
as the reader finishes, and (b) an explicit TRUNCATE checkpoint that returns the
file to zero bytes.
"""

import json
import sqlite3
import sys
import time
from pathlib import Path

import pytest
from sqlalchemy import text

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from db import database as db_database  # noqa: E402
from db import maintenance  # noqa: E402

pytestmark = pytest.mark.unit

BLOB = b"x" * 8192


def _reset_checkpoint_state():
    db_database._wal_checkpoint_state.update(
        last_run=float("-inf"), runs=0, last_result=None
    )


@pytest.fixture
def file_engine(tmp_path):
    _reset_checkpoint_state()
    engine = db_database._build_engine(f"sqlite:///{tmp_path / 'maint.db'}")
    yield engine
    engine.dispose()
    _reset_checkpoint_state()


def _seed(engine, rows=20):
    with engine.connect() as conn:
        conn.exec_driver_sql("CREATE TABLE payload (id INTEGER PRIMARY KEY, blob BLOB)")
        conn.commit()
    _write(engine, rows)


def _write(engine, rows):
    with engine.connect() as conn:
        conn.execute(text("INSERT INTO payload (blob) VALUES (:b)"), [{"b": BLOB}] * rows)
        conn.commit()


def _wal_bytes(path):
    p = Path(str(path) + "-wal")
    return p.stat().st_size if p.exists() else 0


class TestStats:
    def test_reports_sizes_pages_and_effective_pragmas(self, file_engine, tmp_path):
        _seed(file_engine)
        stats = maintenance.collect_stats(file_engine)
        assert stats["sqlite"] is True
        assert stats["journal_mode"] == "wal"
        assert stats["page_size"] == 4096
        assert stats["page_count"] > 0
        assert stats["freelist_count"] >= 0
        assert stats["wal_autocheckpoint"] == db_database.SQLITE_WAL_AUTOCHECKPOINT_PAGES
        assert stats["journal_size_limit"] == db_database.SQLITE_JOURNAL_SIZE_LIMIT_BYTES
        assert stats["files"]["main"] > 0

    def test_cli_check_json(self, file_engine, tmp_path, capsys):
        _seed(file_engine)
        url = f"sqlite:///{tmp_path / 'maint.db'}"
        assert maintenance.main(["--db", url, "--check", "--json"]) == 0
        out = json.loads(capsys.readouterr().out)
        assert out["journal_mode"] == "wal"
        assert "wal_autocheckpoint" in out


class TestWalBounded:
    def test_wal_growth_is_bounded_by_checkpoint_policy(self, file_engine, tmp_path):
        path = tmp_path / "maint.db"
        _seed(file_engine)

        # A read snapshot pins the WAL: writes keep appending to it.
        reader = sqlite3.connect(path)
        reader.execute("BEGIN")
        reader.execute("SELECT count(*) FROM payload").fetchone()
        for _ in range(6):
            _write(file_engine, 100)
        pinned_wal = _wal_bytes(path)
        assert pinned_wal > 1_000_000

        # PASSIVE never blocks and cannot backfill past the pinned reader.
        started = time.monotonic()
        partial = maintenance.checkpoint(file_engine, "PASSIVE")
        assert time.monotonic() - started < 5
        assert partial is not None
        assert partial[2] < partial[1]

        reader.rollback()
        reader.close()

        # With the reader gone the policy reclaims every frame...
        done = maintenance.checkpoint(file_engine, "PASSIVE")
        assert done[0] == 0
        assert done[2] == done[1]
        # ...but PASSIVE alone leaves the file at its high-water mark.
        assert _wal_bytes(path) == pinned_wal

        # The explicit maintenance-window step returns the file to zero.
        assert maintenance.checkpoint(file_engine, "TRUNCATE") == (0, 0, 0)
        assert _wal_bytes(path) == 0

    def test_checkin_checkpoint_is_throttled(self, file_engine):
        if db_database.SQLITE_WAL_CHECKPOINT_INTERVAL_SEC <= 0:
            pytest.skip("periodic checkin checkpoint disabled by env")
        _seed(file_engine)
        assert db_database._wal_checkpoint_state["runs"] == 1

        _write(file_engine, 5)
        assert db_database._wal_checkpoint_state["runs"] == 1  # throttled

        db_database._wal_checkpoint_state["last_run"] = (
            time.monotonic() - db_database.SQLITE_WAL_CHECKPOINT_INTERVAL_SEC - 1
        )
        _write(file_engine, 5)
        assert db_database._wal_checkpoint_state["runs"] == 2

    def test_checkpoint_rejects_unknown_mode(self, file_engine):
        with pytest.raises(ValueError):
            maintenance.checkpoint(file_engine, "bogus")


class TestModes:
    def test_non_sqlite_is_a_noop(self):
        engine = db_database._build_engine("postgresql+psycopg2://u:p@localhost:5432/x")
        try:
            assert maintenance.checkpoint(engine, "PASSIVE") is None
            assert maintenance.optimize(engine) is False
            assert maintenance.sqlite_path(engine) is None
        finally:
            engine.dispose()

    def test_optimize_runs(self, file_engine):
        _seed(file_engine)
        assert maintenance.optimize(file_engine) is True

    def test_vacuum_requires_confirmation(self, file_engine):
        with pytest.raises(ValueError, match="--yes"):
            maintenance.vacuum(file_engine)

    def test_vacuum_reclaims_freed_pages(self, file_engine, tmp_path):
        _seed(file_engine, rows=200)
        with file_engine.connect() as conn:
            conn.exec_driver_sql("DELETE FROM payload WHERE id > 5")
            conn.commit()
        maintenance.checkpoint(file_engine, "TRUNCATE")
        before = (tmp_path / "maint.db").stat().st_size
        assert maintenance.vacuum(file_engine, confirm=True) is True
        assert (tmp_path / "maint.db").stat().st_size < before

    def test_cli_vacuum_requires_yes(self, tmp_path, capsys):
        url = f"sqlite:///{tmp_path / 'v.db'}"
        assert maintenance.main(["--db", url, "--vacuum"]) == 2
        assert "requires --yes" in capsys.readouterr().err
