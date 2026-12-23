"""DB-18: restore verifies the backup, snapshots the current DB, swaps atomically."""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from scripts.backup_db import run_backup
from scripts.restore_db import restore

pytestmark = pytest.mark.unit


def _make_db(path: Path, value: str) -> None:
    con = sqlite3.connect(path)
    try:
        con.execute("create table t (id integer primary key, v text)")
        con.execute("insert into t (v) values (?)", (value,))
        con.commit()
    finally:
        con.close()


def _value(path: Path) -> str:
    con = sqlite3.connect(path)
    try:
        return con.execute("select v from t").fetchone()[0]
    finally:
        con.close()


def _mutate(path: Path, value: str) -> None:
    con = sqlite3.connect(path)
    try:
        con.execute("update t set v = ?", (value,))
        con.commit()
    finally:
        con.close()


def test_restore_roundtrip_swaps_and_keeps_a_pre_restore_copy(tmp_path):
    db = tmp_path / "app.db"
    _make_db(db, "original")
    backup = run_backup(db=str(db), backup_dir=tmp_path / "bk", quiet=True)
    _mutate(db, "mutated")

    report = restore(backup, db=str(db), backup_dir=tmp_path / "bk", yes=True)

    assert report["restored"] is True
    assert _value(db) == "original"
    assert _value(report["pre_restore_snapshot"]) == "mutated"
    assert not Path(str(db) + ".restore-tmp").exists()


def test_restore_without_yes_only_verifies(tmp_path):
    db = tmp_path / "app.db"
    _make_db(db, "original")
    backup = run_backup(db=str(db), backup_dir=tmp_path / "bk", quiet=True)
    _mutate(db, "mutated")

    report = restore(backup, db=str(db), yes=False)

    assert report["restored"] is False
    assert _value(db) == "mutated"


def test_restore_rejects_a_corrupt_backup(tmp_path):
    db = tmp_path / "app.db"
    _make_db(db, "original")
    bad = tmp_path / "bad.db"
    bad.write_bytes(b"not a sqlite database")

    with pytest.raises(RuntimeError, match="integrity_check"):
        restore(bad, db=str(db), yes=True)

    assert _value(db) == "original"


def test_restore_refuses_while_a_writer_holds_the_db(tmp_path):
    db = tmp_path / "app.db"
    _make_db(db, "original")
    backup = run_backup(db=str(db), backup_dir=tmp_path / "bk", quiet=True)

    holder = sqlite3.connect(db, isolation_level=None)
    try:
        holder.execute("BEGIN IMMEDIATE")
        with pytest.raises(RuntimeError, match="in use"):
            restore(backup, db=str(db), yes=True)
    finally:
        holder.execute("ROLLBACK")
        holder.close()

    assert _value(db) == "original"


def test_restored_db_is_readable_by_the_app_engine(tmp_path):
    from db import database

    db = tmp_path / "app.db"
    _make_db(db, "original")
    backup = run_backup(db=str(db), backup_dir=tmp_path / "bk", quiet=True)
    _mutate(db, "mutated")

    restore(backup, db=str(db), backup_dir=tmp_path / "bk", yes=True)

    engine = database._build_engine(f"sqlite:///{db}")
    try:
        with engine.connect() as conn:
            assert conn.exec_driver_sql("select v from t").scalar() == "original"
            assert conn.exec_driver_sql("PRAGMA integrity_check").scalar() == "ok"
    finally:
        engine.dispose()
