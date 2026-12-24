"""Tests for scripts/backup_db.py — SQLite snapshot + retention."""
import os
import sqlite3
import time

import pytest

from scripts.backup_db import (
    BACKUP_PREFIX,
    has_backup_today,
    prune,
    prune_keep,
    resolve_sqlite_path,
    run_backup,
)

pytestmark = pytest.mark.unit


def _make_db(path):
    con = sqlite3.connect(path)
    con.execute("create table t (id integer primary key, v text)")
    con.execute("insert into t (v) values ('hello')")
    con.commit()
    con.close()


def test_run_backup_creates_consistent_copy(tmp_path):
    db = tmp_path / "src.db"
    _make_db(db)
    bdir = tmp_path / "bk"

    dest = run_backup(db=str(db), backup_dir=bdir, retention_days=7, quiet=True)

    assert dest is not None and dest.exists()
    assert has_backup_today(bdir)
    con = sqlite3.connect(dest)
    try:
        assert con.execute("select v from t").fetchone()[0] == "hello"
    finally:
        con.close()


def test_skip_if_today_creates_only_one(tmp_path):
    db = tmp_path / "src.db"
    _make_db(db)
    bdir = tmp_path / "bk"

    first = run_backup(db=str(db), backup_dir=bdir, quiet=True)
    second = run_backup(db=str(db), backup_dir=bdir, skip_if_today=True, quiet=True)

    assert first is not None
    assert second is None
    assert len(list(bdir.glob(f"{BACKUP_PREFIX}*.db"))) == 1


def test_prune_removes_backups_older_than_retention(tmp_path):
    bdir = tmp_path / "bk"
    bdir.mkdir()
    old = bdir / f"{BACKUP_PREFIX}20200101_000000.db"
    old.write_bytes(b"old")
    old_ts = time.time() - 10 * 86400
    os.utime(old, (old_ts, old_ts))

    removed = prune(bdir, retention_days=7)

    assert old in removed
    assert not old.exists()


def test_prune_keeps_recent(tmp_path):
    bdir = tmp_path / "bk"
    bdir.mkdir()
    recent = bdir / f"{BACKUP_PREFIX}29990101_000000.db"
    recent.write_bytes(b"new")

    removed = prune(bdir, retention_days=7)

    assert removed == []
    assert recent.exists()


def test_resolve_non_sqlite_returns_none(monkeypatch):
    import config

    monkeypatch.setattr(config, "DATABASE_URL", "postgresql://user:pass@host/db", raising=False)
    assert resolve_sqlite_path() is None


def test_run_backup_missing_source_returns_none(tmp_path):
    dest = run_backup(db=str(tmp_path / "nope.db"), backup_dir=tmp_path / "bk", quiet=True)
    assert dest is None


def test_run_backup_creates_missing_destination_dir(tmp_path):
    db = tmp_path / "src.db"
    _make_db(db)

    dest = run_backup(db=str(db), backup_dir=tmp_path / "a" / "b" / "bk", quiet=True)

    assert dest is not None and dest.parent.is_dir()


def test_failed_backup_keeps_existing_backup_and_leaves_no_partial(monkeypatch, tmp_path):
    db = tmp_path / "src.db"
    _make_db(db)
    bdir = tmp_path / "bk"
    existing = run_backup(db=str(db), backup_dir=bdir, quiet=True)

    def disk_full(source, dest):
        dest.write_bytes(b"partial garbage")
        raise OSError(28, "No space left on device")

    monkeypatch.setattr("scripts.backup_db._snapshot", disk_full)
    with pytest.raises(OSError, match="No space left"):
        run_backup(db=str(db), backup_dir=bdir, quiet=True)

    assert existing.exists()
    con = sqlite3.connect(f"file:{existing}?mode=ro", uri=True)
    try:
        assert con.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        assert con.execute("select v from t").fetchone()[0] == "hello"
    finally:
        con.close()
    assert list(bdir.iterdir()) == [existing]


def test_prune_keep_keeps_newest_n(tmp_path):
    bdir = tmp_path / "bk"
    bdir.mkdir()
    files = []
    for i in range(5):
        f = bdir / f"{BACKUP_PREFIX}2026010{i}_000000.db"
        f.write_bytes(b"x")
        os.utime(f, (1000 + i, 1000 + i))
        files.append(f)

    removed = prune_keep(bdir, keep=2)

    assert sorted(removed) == sorted(files[:3])
    assert sorted(bdir.iterdir()) == sorted(files[3:])


def test_prune_keep_disabled_keeps_everything(tmp_path):
    bdir = tmp_path / "bk"
    bdir.mkdir()
    for i in range(3):
        (bdir / f"{BACKUP_PREFIX}2026010{i}_000000.db").write_bytes(b"x")

    assert prune_keep(bdir, keep=0) == []
    assert len(list(bdir.glob(f"{BACKUP_PREFIX}*.db"))) == 3


def test_run_backup_applies_count_retention(tmp_path):
    db = tmp_path / "src.db"
    _make_db(db)
    bdir = tmp_path / "bk"
    bdir.mkdir()
    now = time.time()
    for i in range(6):
        old = bdir / f"{BACKUP_PREFIX}2026010{i}_000000.db"
        old.write_bytes(b"x")
        os.utime(old, (now - (i + 1) * 3600, now - (i + 1) * 3600))

    run_backup(db=str(db), backup_dir=bdir, retention_days=7, keep=3, quiet=True)

    assert len(list(bdir.glob(f"{BACKUP_PREFIX}*.db"))) == 3


def test_run_backup_while_a_wal_writer_is_open(tmp_path):
    db = tmp_path / "src.db"
    _make_db(db)
    writer = sqlite3.connect(db)
    try:
        writer.execute("PRAGMA journal_mode=WAL")
        writer.execute("insert into t (v) values ('committed-in-wal')")
        writer.commit()
        assert (tmp_path / "src.db-wal").exists()

        dest = run_backup(db=str(db), backup_dir=tmp_path / "bk", quiet=True)

        copy = sqlite3.connect(f"file:{dest}?mode=ro", uri=True)
        try:
            assert copy.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
            assert [r[0] for r in copy.execute("select v from t order by id")] == [
                "hello",
                "committed-in-wal",
            ]
        finally:
            copy.close()
    finally:
        writer.close()


def test_backup_copy_matches_source_table_counts_read_only(tmp_path):
    db = tmp_path / "src.db"
    con = sqlite3.connect(db)
    con.executescript(
        """
        create table a (id integer primary key);
        create table b (id integer primary key);
        insert into a default values;
        insert into b default values;
        insert into b default values;
        """
    )
    con.commit()
    con.close()

    dest = run_backup(db=str(db), backup_dir=tmp_path / "bk", quiet=True)

    def counts(path):
        c = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        try:
            return {
                t: c.execute(f"select count(*) from {t}").fetchone()[0]
                for (t,) in c.execute(
                    "select name from sqlite_master where type='table' order by name"
                )
            }
        finally:
            c.close()

    assert counts(dest) == counts(db) == {"a": 1, "b": 2}
