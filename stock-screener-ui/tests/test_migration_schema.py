"""The full Alembic chain must reproduce ``Base.metadata`` exactly.

Regression guard for two classes of drift found by the data-integrity audit:

* tables that existed only through ``create_all`` / ad-hoc DDL
  (``news_analysis_queue``, ``price_surge_events``), so a fresh production
  deploy was missing them while tests never noticed; and
* model/migration drift (nullability, missing indexes, FK ondelete).

A scratch SQLite database is built from the migrations in a temp directory
(never the dev DB) and ``alembic check`` must report no diff. Each of the new
revisions is also downgraded one at a time to prove it is reversible.
"""

from __future__ import annotations

import os
import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]

pytestmark = pytest.mark.unit


def _alembic(db_path: Path, *args: str) -> subprocess.CompletedProcess:
    env = os.environ.copy()
    env["DATABASE_URL"] = f"sqlite:///{db_path}"
    return subprocess.run(
        [sys.executable, "-m", "alembic", *args],
        cwd=ROOT,
        env=env,
        capture_output=True,
        text=True,
    )


def _tables(db_path: Path) -> set[str]:
    with sqlite3.connect(db_path) as connection:
        return {
            row[0]
            for row in connection.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table'"
            )
        }


def _current_revision(db_path: Path) -> str:
    with sqlite3.connect(db_path) as connection:
        return connection.execute("SELECT version_num FROM alembic_version").fetchone()[0]


def test_migration_chain_matches_models_and_roundtrips(tmp_path):
    db_path = tmp_path / "migrated.db"

    upgrade = _alembic(db_path, "upgrade", "head")
    assert upgrade.returncode == 0, upgrade.stderr
    assert {"news_analysis_queue", "price_surge_events"} <= _tables(db_path)

    check = _alembic(db_path, "check")
    assert check.returncode == 0, check.stderr
    assert "No new upgrade operations detected" in check.stdout + check.stderr

    # abn -> btc -> bth -> c04p -> btj -> phi -> sif -> ixhyg -> nug -> fk ->
    # tcidx -> ridx -> rdi -> adr -> ps -> nq -> dbp: one revision at a time,
    # ending below the revisions that create the queue/surge tables.
    # Newer head revisions must be listed first.
    for expected in (
        "btc1a2b3c4d5e", "bth1a2b3c4d5e", "c04p1a2b3c4d5e", "btj1a2b3c4d5e", "phi1a2b3c4d5e",
        "sif1a2b3c4d5e", "ixhyg1a2b3c4d5e", "nug1a2b3c4d5e", "fk1a2b3c4d5e", "tcidx1a2b3c4d5e",
        "ridx2a2b3c4d5e", "rdi1a2b3c4d5e", "adr1a2b3c4d5e",
        "ps1a2b3c4d5e", "nq1a2b3c4d5e", "dbp1a2b3c4d5e",
    ):
        downgrade = _alembic(db_path, "downgrade", "-1")
        assert downgrade.returncode == 0, downgrade.stderr
        assert _current_revision(db_path) == expected

    tables = _tables(db_path)
    assert "news_analysis_queue" not in tables
    assert "price_surge_events" not in tables

    # Downgrades must leave a chain that upgrades cleanly again.
    reupgrade = _alembic(db_path, "upgrade", "head")
    assert reupgrade.returncode == 0, reupgrade.stderr
    recheck = _alembic(db_path, "check")
    assert recheck.returncode == 0, recheck.stderr
