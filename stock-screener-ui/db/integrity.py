"""Read-only SQLite integrity verification for the Alphashri database.

Why this exists
---------------
``db.maintenance`` owns WAL/file maintenance, ``scripts/restore_db.py`` runs
``integrity_check`` only as part of a restore, and the agri cache has its own
``quick_check`` in ``scripts/market/agri_db_maintenance.py``. Nothing ran the
three SQLite health pragmas - ``integrity_check``, ``quick_check`` and
``foreign_key_check`` - against the app DB on demand, read-only, with a report
a human can act on. The app enables ``foreign_keys=ON`` on every connection,
so orphan rows written by an older or non-app connection are exactly the kind
of silent damage ``foreign_key_check`` catches.

This tool only reports. It never repairs, vacuums or writes: the connection is
opened with ``mode=ro`` and ``PRAGMA query_only=ON``.

Usage::

    python -m db.integrity                        # config.DATABASE_URL
    python -m db.integrity --db db/alphashri.db
    python -m db.integrity --db sqlite:///db/alphashri.db --json

Exit codes: 0 clean, 1 violations found, 2 could not run (missing/invalid DB).
"""
from __future__ import annotations

import argparse
import json
import sqlite3
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

CHECKS = ("integrity_check", "quick_check", "foreign_key_check")
# Rows returned by a clean integrity_check / quick_check.
_OK_ROWS = (("ok",),)

_SUGGEST_RESTORE = (
    "Restore the most recent verified backup (python scripts/restore_db.py "
    "<backup> --yes); if none is clean, recover into a NEW file with "
    "sqlite3 <db> '.recover' - do not VACUUM or repair in place."
)
_SUGGEST_FK = (
    "Inspect the listed child table/rowid pairs, take a backup, then delete or "
    "repoint the orphan rows. The app runs with foreign_keys=ON, so they came "
    "from an older or non-app connection."
)


def resolve_db_path(value: str | None) -> Path:
    """Accept a filesystem path or ``sqlite:///`` URL; default to the app DB."""
    if value is None:
        from db.database import SQLALCHEMY_DATABASE_URL as value
    if value.startswith("sqlite:///"):
        value = value[len("sqlite:///"):]
    elif "://" in value:
        raise ValueError(f"not a SQLite database URL: {value!r}")
    if not value or value == ":memory:":
        raise ValueError("in-memory databases have nothing to verify")
    return Path(value).expanduser()


@dataclass(frozen=True)
class CheckResult:
    name: str
    ok: bool
    duration_ms: float
    rows: tuple[tuple[Any, ...], ...] = ()
    error: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "ok": self.ok,
            "duration_ms": round(self.duration_ms, 3),
            "rows": [list(row) for row in self.rows],
            "error": self.error,
        }

    def summary(self) -> str:
        state = "ok" if self.ok else "FAILED"
        if self.error:
            return f"{state} - {self.error}"
        if self.name == "foreign_key_check":
            return f"{state} - {len(self.rows)} violation(s)"
        return state


@dataclass(frozen=True)
class Report:
    path: str
    size_bytes: int
    results: tuple[CheckResult, ...]

    @property
    def ok(self) -> bool:
        return all(result.ok for result in self.results)

    @property
    def violations(self) -> tuple[CheckResult, ...]:
        return tuple(result for result in self.results if not result.ok)

    def result(self, name: str) -> CheckResult:
        for result in self.results:
            if result.name == name:
                return result
        raise KeyError(name)

    @property
    def suggested_action(self) -> str | None:
        if self.ok:
            return None
        names = {result.name for result in self.violations}
        suggestions = []
        if names & {"integrity_check", "quick_check"}:
            suggestions.append(_SUGGEST_RESTORE)
        if "foreign_key_check" in names:
            suggestions.append(_SUGGEST_FK)
        return " ".join(suggestions)

    def to_dict(self) -> dict[str, Any]:
        return {
            "path": self.path,
            "size_bytes": self.size_bytes,
            "ok": self.ok,
            "results": [result.to_dict() for result in self.results],
            "suggested_action": self.suggested_action,
        }


def _is_ok(name: str, rows: tuple[tuple[Any, ...], ...], error: str | None) -> bool:
    if error is not None:
        return False
    if name == "foreign_key_check":
        return not rows
    return rows == _OK_ROWS


def run_checks(path: Path, checks: tuple[str, ...] = CHECKS) -> Report:
    """Run the health pragmas against ``path`` read-only; never writes."""
    if not path.is_file():
        raise FileNotFoundError(f"database file not found: {path}")
    connection = sqlite3.connect(f"file:{path.as_posix()}?mode=ro", uri=True)
    try:
        connection.execute("PRAGMA query_only=ON")
        connection.execute("PRAGMA busy_timeout=5000")
        results = []
        for name in checks:
            if name not in CHECKS:
                raise ValueError(f"unknown check {name!r}; choose from {CHECKS}")
            started = time.perf_counter()
            error: str | None = None
            try:
                rows = tuple(connection.execute(f"PRAGMA {name}").fetchall())
            except sqlite3.DatabaseError as exc:
                rows = ()
                error = f"{type(exc).__name__}: {exc}"
            elapsed_ms = (time.perf_counter() - started) * 1000.0
            results.append(
                CheckResult(
                    name=name,
                    ok=_is_ok(name, rows, error),
                    duration_ms=elapsed_ms,
                    rows=rows,
                    error=error,
                )
            )
    finally:
        connection.close()
    return Report(path=str(path), size_bytes=path.stat().st_size, results=tuple(results))


def _format_row(name: str, row: tuple[Any, ...]) -> str:
    if name == "foreign_key_check":
        table, rowid, parent, fkid = (list(row) + [None] * 4)[:4]
        return f"table={table} rowid={rowid} parent={parent} fk_index={fkid}"
    return " ".join(str(value) for value in row)


def format_report(report: Report, *, max_violations: int = 20) -> str:
    label_width = max((len(result.name) for result in report.results), default=0)
    lines = [f"DB: {report.path} ({report.size_bytes / (1024 * 1024):.1f} MiB)"]
    for result in report.results:
        lines.append(
            f"{result.name.ljust(label_width)} : "
            f"{result.summary()} ({result.duration_ms:.0f} ms)"
        )
        if result.ok:
            continue
        shown = result.rows if max_violations <= 0 else result.rows[:max_violations]
        for row in shown:
            lines.append(f"  - {_format_row(result.name, row)}")
        hidden = len(result.rows) - len(shown)
        if hidden > 0:
            lines.append(f"  ... {hidden} more (raise --max-violations to see them)")
    lines.append(f"Result: {'ok' if report.ok else 'VIOLATIONS FOUND'}")
    if report.suggested_action:
        lines.append(f"Suggested action: {report.suggested_action}")
    return "\n".join(lines)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m db.integrity",
        description=(
            "Read-only SQLite health check (integrity_check, quick_check, "
            "foreign_key_check). Reports only; never repairs."
        ),
    )
    parser.add_argument(
        "--db",
        metavar="PATH_OR_URL",
        help="SQLite file path or sqlite:/// URL (default: config.DATABASE_URL)",
    )
    parser.add_argument("--json", action="store_true", help="machine-readable output")
    parser.add_argument(
        "--max-violations",
        type=int,
        default=20,
        metavar="N",
        help="violation rows printed per check, 0 = all (default: 20)",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        path = resolve_db_path(args.db)
        report = run_checks(path)
    except (FileNotFoundError, ValueError, sqlite3.Error) as exc:
        print(f"ERROR: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 2
    if args.json:
        print(json.dumps(report.to_dict(), indent=2, default=str))
    else:
        print(format_report(report, max_violations=args.max_violations))
    return 0 if report.ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
