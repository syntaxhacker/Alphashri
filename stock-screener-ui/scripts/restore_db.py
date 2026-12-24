#!/usr/bin/env python3
"""Restore the SQLite database from a backup written by backup_db.py.

The backup half of the story existed with no tested restore path. This script
makes the restore explicit and safe:

1. verify the backup with ``PRAGMA integrity_check`` (read-only, before
   anything is touched);
2. refuse to continue while a writer holds the database (stop the API/bots
   first - ``BEGIN IMMEDIATE`` fails fast otherwise);
3. take a fresh pre-restore snapshot of the current database;
4. atomically replace the database (copy to a temp file + ``os.replace``) and
   drop the stale ``-wal``/``-shm`` sidecars;
5. re-run ``integrity_check`` and a sanity query on the restored file.

Restore is destructive, so it does nothing without ``--yes`` (or
``restore(..., yes=True)``); without it the script only reports what it found.

Usage:
    python scripts/restore_db.py backups/db/alphashri_20261223_120000.db --dry-run
    python scripts/restore_db.py backups/db/alphashri_20261223_120000.db --yes
    python scripts/restore_db.py <backup> --db db/alphashri.db --yes
"""
from __future__ import annotations

import argparse
import os
import shutil
import sqlite3
import sys
from pathlib import Path

_UI_DIR = Path(__file__).resolve().parent.parent
if str(_UI_DIR) not in sys.path:
    sys.path.insert(0, str(_UI_DIR))

from scripts.backup_db import default_backup_dir, resolve_sqlite_path, run_backup

PRE_RESTORE_PREFIX = "pre-restore_"


def integrity_check(path: Path) -> tuple[bool, str]:
    """Run PRAGMA integrity_check read-only; return (ok, message)."""
    try:
        con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        try:
            row = con.execute("PRAGMA integrity_check").fetchone()
        finally:
            con.close()
    except sqlite3.DatabaseError as exc:
        return False, str(exc)
    message = row[0] if row else "no result"
    return message == "ok", message


def _table_names(path: Path) -> set[str]:
    con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        return {
            name
            for (name,) in con.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table'"
            )
        }
    finally:
        con.close()


def ensure_no_writers(target: Path) -> None:
    """Fail fast when another connection holds a write lock.

    ``BEGIN IMMEDIATE`` takes the database's RESERVED lock: it succeeds when
    only readers are connected and fails when a writer is active. Readers are
    still a reason to stop the app (their old file handle would keep seeing
    the pre-restore inode), which the runbook and the ``--yes`` gate cover.
    """
    con = sqlite3.connect(str(target), timeout=0.5, isolation_level=None)
    try:
        con.execute("BEGIN IMMEDIATE")
        con.execute("ROLLBACK")
    except sqlite3.OperationalError as exc:
        raise RuntimeError(
            f"{target} is in use ({exc}). Stop the API and bots, then retry."
        ) from exc
    finally:
        con.close()


def _remove_sidecars(target: Path) -> None:
    # A -wal left from the old database would be replayed into the restored
    # one and corrupt it; only safe after writers are confirmed gone.
    for suffix in ("-wal", "-shm"):
        sidecar = Path(str(target) + suffix)
        if sidecar.exists():
            sidecar.unlink()


def restore(
    backup: Path,
    *,
    db: str | None = None,
    backup_dir: Path | None = None,
    yes: bool = False,
) -> dict:
    """Restore ``backup`` over the configured database. Returns a report dict."""
    backup = Path(backup).expanduser().resolve()
    target = resolve_sqlite_path(db)
    if target is None:
        raise RuntimeError("DATABASE_URL is not SQLite - this restore only handles SQLite")

    if not backup.exists():
        raise RuntimeError(f"backup not found: {backup}")

    ok, message = integrity_check(backup)
    if not ok:
        raise RuntimeError(f"backup failed integrity_check: {message}")

    report = {
        "backup": backup,
        "target": target,
        "backup_tables": len(_table_names(backup)),
        "restored": False,
        "pre_restore_snapshot": None,
    }

    if not yes:
        return report

    ensure_no_writers(target)

    if target.exists():
        pre_dir = (backup_dir or default_backup_dir()) / "pre-restore"
        report["pre_restore_snapshot"] = run_backup(
            db=str(target), backup_dir=pre_dir, quiet=True
        )

    tmp = Path(str(target) + ".restore-tmp")
    shutil.copy2(backup, tmp)
    _remove_sidecars(target)
    os.replace(tmp, target)
    report["restored"] = True

    ok, message = integrity_check(target)
    if not ok:
        raise RuntimeError(
            f"restored database failed integrity_check: {message} "
            f"(pre-restore snapshot: {report['pre_restore_snapshot']})"
        )
    report["tables"] = sorted(_table_names(target))
    report["has_alembic_version"] = "alembic_version" in report["tables"]
    return report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Restore the SQLite database from a backup.")
    parser.add_argument("backup", help="Backup file to restore")
    parser.add_argument("--db", help="SQLite DB path (default: config.DATABASE_URL)")
    parser.add_argument("--backup-dir", help="Where the pre-restore snapshot goes")
    parser.add_argument("--yes", action="store_true", help="Actually overwrite the database")
    parser.add_argument("--dry-run", action="store_true", help="Verify only (default without --yes)")
    args = parser.parse_args(argv)

    try:
        report = restore(
            Path(args.backup),
            db=args.db,
            backup_dir=Path(args.backup_dir) if args.backup_dir else None,
            yes=args.yes and not args.dry_run,
        )
    except Exception as exc:  # noqa: BLE001
        print(f"❌ Restore failed: {exc}")
        return 1

    print(f"Backup: {report['backup']} ({report['backup_tables']} tables, integrity ok)")
    print(f"Target: {report['target']}")
    if report["restored"]:
        print(f"✅ Restored. Pre-restore snapshot: {report['pre_restore_snapshot']}")
        if not report["has_alembic_version"]:
            print("⚠️  Restored DB has no alembic_version - it will replay all migrations")
    else:
        print("Dry run only - pass --yes to overwrite the database.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
