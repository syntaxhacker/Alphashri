"""SQLite maintenance for the local Alphashri database (check / checkpoint / optimize / vacuum).

Why this exists
---------------
The app enables WAL on every connection (``db.database.SQLITE_PRAGMAS``) but
had no checkpoint policy. A WAL file is only *recycled*, never shrunk, by
SQLite's automatic checkpoint: a long-lived read snapshot pins it while writes
keep appending, so it can grow without bound (measured multi-GB in a write
burst; the shipped DB has been seen at 60 MB with a 38 MB WAL). On SQLite
3.45.1 ``journal_size_limit`` does not truncate the WAL on PASSIVE/RESTART
checkpoints - only ``wal_checkpoint(TRUNCATE)`` (or the last connection
closing) reclaims the file.

Policy (all env-tunable in ``db.database``)
------------------------------------------
- steady state: ``wal_autocheckpoint`` (default 1000 pages, ~4 MiB),
- continuous: throttled PASSIVE checkpoint on pool checkin
  (``SQLITE_WAL_CHECKPOINT_INTERVAL_SEC``, default 300 s, 0 disables),
- quiet window / after the daily backup::

      python -m db.maintenance --check                # sizes, pages, pragmas
      python -m db.maintenance --checkpoint truncate  # reclaim the WAL file
      python -m db.maintenance --optimize             # PRAGMA optimize (ANALYZE)
      python -m db.maintenance --vacuum --yes         # offline only

``--checkpoint truncate`` may wait up to ``busy_timeout`` if a reader is
active; it is meant for a quiet window. ``--vacuum`` rebuilds the file and
needs free space plus no other users.
"""
from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from pathlib import Path
from typing import Any

from sqlalchemy.engine import Engine

CHECKPOINT_MODES = ("PASSIVE", "FULL", "RESTART", "TRUNCATE")


def _is_sqlite(engine: Engine) -> bool:
    return engine.dialect.name == "sqlite"


def sqlite_path(engine: Engine) -> Path | None:
    """File backing a SQLite engine, or None for in-memory/non-SQLite."""
    if not _is_sqlite(engine):
        return None
    database = engine.url.database
    if not database or database == ":memory:":
        return None
    return Path(database)


def file_sizes(engine: Engine) -> dict[str, int]:
    """Main / WAL / SHM byte sizes (zeros when a file does not exist)."""
    path = sqlite_path(engine)
    if path is None:
        return {"main": 0, "wal": 0, "shm": 0}
    sizes = {}
    for key, suffix in (("main", ""), ("wal", "-wal"), ("shm", "-shm")):
        try:
            sizes[key] = Path(str(path) + suffix).stat().st_size
        except OSError:
            sizes[key] = 0
    return sizes


def collect_stats(engine: Engine) -> dict[str, Any]:
    """Read-only snapshot: file sizes, page accounting and effective pragmas."""
    stats: dict[str, Any] = {"url": engine.url.render_as_string(hide_password=True)}
    stats["files"] = file_sizes(engine)
    if not _is_sqlite(engine):
        stats["sqlite"] = False
        return stats
    stats["sqlite"] = True
    with engine.connect() as conn:
        for pragma in (
            "auto_vacuum",
            "page_size",
            "page_count",
            "freelist_count",
            "journal_mode",
            "synchronous",
            "wal_autocheckpoint",
            "journal_size_limit",
            "busy_timeout",
        ):
            stats[pragma] = conn.exec_driver_sql(f"PRAGMA {pragma}").scalar()
    return stats


def checkpoint(engine: Engine, mode: str = "PASSIVE") -> tuple[int, int, int] | None:
    """Run ``PRAGMA wal_checkpoint(mode)``.

    Returns ``(busy, log_frames, checkpointed_frames)``, or None for a
    non-SQLite engine / in-memory DB. PASSIVE never blocks; TRUNCATE waits for
    readers up to ``busy_timeout`` and then returns ``busy=1`` harmlessly.
    """
    mode = mode.upper()
    if mode not in CHECKPOINT_MODES:
        raise ValueError(f"mode must be one of {CHECKPOINT_MODES}, got {mode!r}")
    if not _is_sqlite(engine):
        return None
    with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
        row = conn.exec_driver_sql(f"PRAGMA wal_checkpoint({mode})").fetchone()
    return tuple(row) if row else None


def optimize(engine: Engine) -> bool:
    """``PRAGMA optimize`` (ANALYZE where the planner asks). False when unsupported."""
    if not _is_sqlite(engine):
        return False
    with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
        conn.exec_driver_sql("PRAGMA optimize")
    return True


def vacuum(engine: Engine, *, confirm: bool = False) -> bool:
    """Rebuild the DB file. Offline only; requires ``confirm=True``."""
    if not confirm:
        raise ValueError("VACUUM rebuilds the whole file and requires --yes")
    if not _is_sqlite(engine):
        return False
    with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
        conn.exec_driver_sql("VACUUM")
        if conn.exec_driver_sql("PRAGMA journal_mode").scalar() == "wal":
            conn.exec_driver_sql("PRAGMA wal_checkpoint(PASSIVE)").fetchone()
    return True


def _print_stats(stats: dict[str, Any]) -> None:
    files = stats["files"]
    print(f"DB: {stats['url']}")
    print(f"Files: main {files['main']} B, WAL {files['wal']} B, SHM {files['shm']} B")
    if not stats.get("sqlite"):
        return
    print(
        f"Pages: {stats['page_count']} x {stats['page_size']} B "
        f"(freelist {stats['freelist_count']})"
    )
    print(
        f"Pragmas: auto_vacuum={stats['auto_vacuum']} journal_mode={stats['journal_mode']} "
        f"synchronous={stats['synchronous']} "
        f"wal_autocheckpoint={stats['wal_autocheckpoint']} "
        f"journal_size_limit={stats['journal_size_limit']} busy_timeout={stats['busy_timeout']}"
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m db.maintenance",
        description="SQLite maintenance for the local Alphashri DB.",
    )
    parser.add_argument("--db", help="SQLAlchemy URL (default: config.DATABASE_URL)")
    parser.add_argument("--json", action="store_true", help="machine-readable output")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="report sizes/pages/pragmas (default)")
    mode.add_argument(
        "--checkpoint", metavar="MODE", type=str.lower, choices=[m.lower() for m in CHECKPOINT_MODES],
        help="PASSIVE (safe, never blocks) | FULL | RESTART | TRUNCATE (reclaim WAL file)",
    )
    mode.add_argument("--optimize", action="store_true", help="PRAGMA optimize (ANALYZE)")
    mode.add_argument("--vacuum", action="store_true", help="offline VACUUM (requires --yes)")
    parser.add_argument("--yes", action="store_true", help="required confirmation for --vacuum")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    from db.database import _build_engine, engine as default_engine

    engine = _build_engine(args.db) if args.db else default_engine
    try:
        if args.vacuum:
            if not args.yes:
                print("ERROR: --vacuum requires --yes (offline maintenance only)", file=sys.stderr)
                return 2
            vacuum(engine, confirm=True)
            print("VACUUM done (logical contents unchanged).")
        elif args.optimize:
            optimize(engine)
            print("PRAGMA optimize done.")
        elif args.checkpoint:
            result = checkpoint(engine, args.checkpoint)
            print(f"wal_checkpoint({args.checkpoint.upper()}): {result}")
        else:
            stats = collect_stats(engine)
            if args.json:
                print(json.dumps(stats, indent=2, default=str))
            else:
                _print_stats(stats)
    except (sqlite3.Error, OSError, ValueError) as exc:
        print(f"ERROR: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 2
    finally:
        if args.db:
            engine.dispose()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
