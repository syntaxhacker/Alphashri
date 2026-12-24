"""Model <-> migration drift gate (DB-03).

CI builds the schema with ``Base.metadata.create_all`` while production runs
Alembic, so drift between the two is invisible until a manual audit - it has
shipped twice already. This gate upgrades a scratch SQLite database through
the whole Alembic chain and diffs it against ``Base.metadata`` with Alembic's
own ``compare_metadata`` (the same comparison as ``alembic check``): any
table, column, nullability, FK, unique constraint or index difference fails.

``tests/test_migration_schema.py`` covers the same chain round-trip; this is
the explicit drift gate (plus the FK check the audit asked for).
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext

ROOT = Path(__file__).resolve().parents[1]

pytestmark = pytest.mark.unit


def _migrated_db(tmp_path: Path) -> Path:
    db_path = tmp_path / "drift.db"
    env = os.environ.copy()
    env["DATABASE_URL"] = f"sqlite:///{db_path}"
    # The app config fails closed outside a dev/test environment without a
    # JWT secret; CI sets it, local runs may not.
    env.setdefault("JWT_SECRET_KEY", "drift-gate-test-secret")
    result = subprocess.run(
        [sys.executable, "-m", "alembic", "upgrade", "head"],
        cwd=ROOT,
        env=env,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stderr
    return db_path


@pytest.fixture(scope="module")
def migrated_db(tmp_path_factory):
    return _migrated_db(tmp_path_factory.mktemp("drift"))


def test_migrated_schema_matches_base_metadata(migrated_db):
    import db.models  # noqa: F401 - register every model on Base.metadata
    from db.database import Base

    engine = sa.create_engine(f"sqlite:///{migrated_db}")
    try:
        with engine.connect() as connection:
            diff = compare_metadata(
                MigrationContext.configure(connection), Base.metadata
            )
            assert diff == [], "\n".join(str(item) for item in diff)

            # The DB-level cascade is real in the migrated schema, not just
            # in the model metadata (the audit's DB-01 example).
            inspector = sa.inspect(connection)
            chat_fk = next(
                fk
                for fk in inspector.get_foreign_keys("chat_messages")
                if fk["referred_table"] == "chat_conversations"
            )
            assert chat_fk["options"].get("ondelete", "").upper() == "CASCADE"
    finally:
        engine.dispose()
