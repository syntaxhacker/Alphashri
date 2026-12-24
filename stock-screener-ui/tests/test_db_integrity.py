"""db.integrity: read-only integrity_check / quick_check / foreign_key_check.

The CLI is report-only, so the tests pin three things: a clean DB passes all
three pragmas, a seeded defect (orphan FK row, corrupted b-tree page) is
detected and surfaced with a suggested action, and the checks never write to
the file they inspect.
"""
from __future__ import annotations

import hashlib
import json
import sqlite3
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from db import integrity  # noqa: E402

pytestmark = pytest.mark.unit

GOOD_SCHEMA = """
CREATE TABLE parent (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE child (
    id INTEGER PRIMARY KEY,
    parent_id INTEGER REFERENCES parent(id)
);
INSERT INTO parent (id, name) VALUES (1, 'one'), (2, 'two');
INSERT INTO child (id, parent_id) VALUES (10, 1), (11, 2);
"""


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


@pytest.fixture
def good_db(tmp_path) -> Path:
    path = tmp_path / "good.db"
    con = sqlite3.connect(path)
    con.executescript(GOOD_SCHEMA)
    con.commit()
    con.close()
    return path


def _add_orphan_fk(path: Path, child_id: int = 12, parent_id: int = 999) -> None:
    con = sqlite3.connect(path)  # foreign_keys defaults to OFF: the orphan lands
    con.execute("INSERT INTO child (id, parent_id) VALUES (?, ?)", (child_id, parent_id))
    con.commit()
    con.close()


def _break_first_table_page(path: Path) -> None:
    """Overwrite a live b-tree page header with an invalid page type."""
    con = sqlite3.connect(path)
    con.execute("CREATE TABLE payload (id INTEGER PRIMARY KEY, body TEXT)")
    con.executemany("INSERT INTO payload (body) VALUES (?)", [("x" * 200,)] * 300)
    con.commit()
    root = con.execute(
        "SELECT rootpage FROM sqlite_schema WHERE name = 'payload'"
    ).fetchone()[0]
    page_size = con.execute("PRAGMA page_size").fetchone()[0]
    con.close()
    with open(path, "r+b") as handle:
        handle.seek(root * page_size)
        handle.write(b"\xff")


class TestCleanDatabase:
    def test_all_three_checks_ok(self, good_db):
        report = integrity.run_checks(good_db)
        assert report.ok is True
        assert [r.name for r in report.results] == list(integrity.CHECKS)
        assert report.result("integrity_check").rows == (("ok",),)
        assert report.result("quick_check").rows == (("ok",),)
        assert report.result("foreign_key_check").rows == ()
        assert all(r.duration_ms >= 0 for r in report.results)
        assert report.suggested_action is None

    def test_cli_clean_report_exits_zero(self, good_db, capsys):
        assert integrity.main(["--db", str(good_db)]) == 0
        out = capsys.readouterr().out
        for name in integrity.CHECKS:
            assert name in out
        assert "Result: ok" in out
        assert "Suggested action" not in out

    def test_cli_json_output(self, good_db, capsys):
        assert integrity.main(["--db", str(good_db), "--json"]) == 0
        payload = json.loads(capsys.readouterr().out)
        assert payload["ok"] is True
        assert [r["name"] for r in payload["results"]] == list(integrity.CHECKS)
        assert payload["suggested_action"] is None

    def test_accepts_sqlite_url(self, good_db, capsys):
        assert integrity.main(["--db", f"sqlite:///{good_db}"]) == 0
        assert "Result: ok" in capsys.readouterr().out


class TestSeededDefects:
    def test_orphan_foreign_key_detected(self, good_db):
        _add_orphan_fk(good_db)
        report = integrity.run_checks(good_db)
        assert report.ok is False
        assert report.result("integrity_check").ok is True
        assert report.result("foreign_key_check").rows == (("child", 12, "parent", 0),)
        assert "orphan" in report.suggested_action

    def test_orphan_foreign_key_cli_exits_one(self, good_db, capsys):
        _add_orphan_fk(good_db)
        assert integrity.main(["--db", str(good_db)]) == 1
        out = capsys.readouterr().out
        assert "foreign_key_check" in out and "FAILED" in out
        assert "table=child rowid=12 parent=parent" in out
        assert "Suggested action:" in out

    def test_broken_page_detected(self, tmp_path):
        path = tmp_path / "broken.db"
        _break_first_table_page(path)
        report = integrity.run_checks(path)
        assert report.ok is False
        broken = report.result("integrity_check")
        assert broken.ok is False
        assert broken.rows or broken.error  # row-level messages or malformed error
        assert "restore" in report.suggested_action.lower()

    def test_broken_page_cli_exits_one(self, tmp_path, capsys):
        path = tmp_path / "broken.db"
        _break_first_table_page(path)
        assert integrity.main(["--db", str(path)]) == 1
        out = capsys.readouterr().out
        assert "FAILED" in out
        assert "Result: VIOLATIONS FOUND" in out
        assert "Suggested action:" in out

    def test_violations_are_truncated(self, good_db, capsys):
        for child_id in (20, 21, 22):
            _add_orphan_fk(good_db, child_id=child_id)
        assert integrity.main(["--db", str(good_db), "--max-violations", "1"]) == 1
        out = capsys.readouterr().out
        assert "rowid=20" in out
        assert "rowid=21" not in out
        assert "... 2 more" in out


class TestSafetyAndErrors:
    def test_checks_never_modify_the_file(self, good_db):
        _add_orphan_fk(good_db)
        before = _sha256(good_db)
        integrity.run_checks(good_db)
        assert _sha256(good_db) == before
        assert not Path(str(good_db) + "-wal").exists()
        assert not Path(str(good_db) + "-shm").exists()

    def test_missing_file_exits_two(self, tmp_path, capsys):
        assert integrity.main(["--db", str(tmp_path / "missing.db")]) == 2
        assert "ERROR: FileNotFoundError" in capsys.readouterr().err

    @pytest.mark.parametrize("value", [":memory:", "postgresql://host/db", ""])
    def test_rejects_non_sqlite_targets(self, value):
        with pytest.raises(ValueError):
            integrity.resolve_db_path(value)
