"""
Database connection and session management for Alphashri
"""

import os
import random
import time

from sqlalchemy import create_engine, event
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import sessionmaker, declarative_base

# Bot subprocesses can end up importing the parent project's config.py (the
# repo root /Alphashri/config.py) because runner_core prepends the repo root to
# sys.path for scanner access. That root config points DATABASE_URL at an empty
# SQLite file -> "no such table: bot_configs" crash. Resolve the UI config
# deterministically by importing from this package's own parent directory.
import sys
from pathlib import Path

_UI_DIR = Path(__file__).resolve().parent.parent  # stock-screener-ui/
if str(_UI_DIR) not in sys.path:
    sys.path.insert(0, str(_UI_DIR))

# Force import of the UI's config (stock-screener-ui/config.py), overriding any
# root config already cached under the same module name.
import importlib
import config as _cfg
if Path(_cfg.__file__).resolve().parent != _UI_DIR:
    # A non-UI config was cached; reload the UI one and re-seed the module.
    import importlib.util
    spec = importlib.util.spec_from_file_location("config", _UI_DIR / "config.py")
    _ui_cfg = importlib.util.module_from_spec(spec)
    sys.modules["config"] = _ui_cfg
    spec.loader.exec_module(_ui_cfg)
    _cfg = _ui_cfg

SQLALCHEMY_DATABASE_URL = _cfg.DATABASE_URL

# WAL lets readers keep reading the last committed snapshot while a writer
# commits, instead of the whole DB waiting on a rollback-journal lock. The batch
# jobs commit ~3k rows at a time against a 185MB file, and in `journal_mode=delete`
# that lock showed up as 3-7s stalls on the auth/config reads.
# synchronous=NORMAL is the usual WAL pairing: it can lose the last transaction
# on an OS crash, but not corrupt the file. cache_size is negative = KiB.
# 8MB per connection, not 64MB: at the tuned pool ceiling (DB_POOL_SIZE +
# DB_POOL_OVERFLOW, default 10 + 20) that bounds worst-case cache memory,
# whereas 64MB each reaches ~1GB on a long-running API. Local reads are
# served by the OS page cache anyway.
# busy_timeout: a writer queued behind a long startup/backfill transaction used
# to fail with "database is locked" after 5s and surface as a 500 on auth login.
# 30s comfortably outlives those transactions; SQLITE_BUSY_TIMEOUT_MS overrides.
def _busy_timeout_ms() -> int:
    try:
        value = int(os.environ.get("SQLITE_BUSY_TIMEOUT_MS", "") or 30000)
    except ValueError:
        return 30000
    return value if value > 0 else 30000


SQLITE_BUSY_TIMEOUT_MS = _busy_timeout_ms()

SQLITE_PRAGMAS: tuple[tuple[str, str | int], ...] = (
    ("journal_mode", "WAL"),
    ("busy_timeout", SQLITE_BUSY_TIMEOUT_MS),
    ("synchronous", "NORMAL"),
    ("cache_size", -8192),
)


def _is_sqlite_url(url: str) -> bool:
    return url.startswith("sqlite")


def apply_sqlite_pragmas(dbapi_connection, _connection_record=None) -> None:
    """Set the SQLite pragmas on every new DBAPI connection."""
    cursor = dbapi_connection.cursor()
    try:
        for pragma, value in SQLITE_PRAGMAS:
            cursor.execute(f"PRAGMA {pragma}={value}")
            # PRAGMA journal_mode returns a row; drain it so the statement is
            # fully stepped before the next pragma runs.
            cursor.fetchall()
    finally:
        cursor.close()


def _attach_sqlite_pragmas(target_engine) -> None:
    event.listen(target_engine, "connect", apply_sqlite_pragmas)


def is_sqlite_locked_error(exc: BaseException) -> bool:
    """True for SQLite's transient write-contention errors."""
    orig = getattr(exc, "orig", exc)
    message = str(orig).lower()
    return "database is locked" in message or "database table is locked" in message


def retry_on_sqlite_lock(
    fn,
    *,
    session=None,
    attempts: int = 4,
    base_delay: float = 0.1,
):
    """Run ``fn``, retrying transient SQLite lock errors with jittered backoff.

    SQLite has one writer: a request can legitimately lose the race with a
    startup migration, a background recorder flush or a VACUUM. ``busy_timeout``
    covers most of it; this covers the rest (and the short lock-upgrade cases
    the busy handler does not wait on). ``session`` (when given) is rolled back
    between attempts so a half-open transaction cannot poison the retry.

    Non-lock exceptions (including HTTPException) propagate immediately.
    """
    last_exc: BaseException | None = None
    for attempt in range(max(1, attempts)):
        try:
            return fn()
        except OperationalError as exc:
            if session is not None:
                try:
                    session.rollback()
                except Exception:
                    pass
            if not is_sqlite_locked_error(exc) or attempt + 1 >= attempts:
                raise
            last_exc = exc
            time.sleep(base_delay * (2 ** attempt) + random.uniform(0, base_delay))
    if last_exc is not None:  # pragma: no cover - loop always returns/raises
        raise last_exc


def _pool_int(name: str, default: int) -> int:
    import os

    try:
        value = int(os.environ.get(name, "") or default)
    except ValueError:
        return default
    return value if value > 0 else default


def _build_engine(url: str):
    engine_args = {}
    if _is_sqlite_url(url):
        # The driver-level timeout is the fallback for statements outside a
        # transaction; PRAGMA busy_timeout governs lock waits inside one.
        engine_args["connect_args"] = {
            "check_same_thread": False,
            "timeout": SQLITE_BUSY_TIMEOUT_MS / 1000.0,
        }
        # In-memory SQLite uses SingletonThreadPool, which rejects pool_size.
        if ":memory:" not in url:
            engine_args["pool_size"] = _pool_int("DB_POOL_SIZE", 10)
            engine_args["max_overflow"] = _pool_int("DB_POOL_OVERFLOW", 20)
            engine_args["pool_timeout"] = _pool_int("DB_POOL_TIMEOUT", 30)
        built = create_engine(url, **engine_args)
        _attach_sqlite_pragmas(built)
        return built
    engine_args["pool_pre_ping"] = True
    engine_args["pool_recycle"] = 300
    engine_args["pool_size"] = _pool_int("DB_POOL_SIZE", 10)
    engine_args["max_overflow"] = _pool_int("DB_POOL_OVERFLOW", 20)
    engine_args["pool_timeout"] = _pool_int("DB_POOL_TIMEOUT", 30)
    return create_engine(url, **engine_args)


engine = _build_engine(SQLALCHEMY_DATABASE_URL)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()


def get_db():
    """Dependency to get database session."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def init_db():
    """Initialize database tables and run pending migrations."""
    import os
    if os.getenv("SKIP_ALEMBIC"):
        return
    _run_alembic_migrations()


def _run_alembic_migrations():
    """Run Alembic migrations using the app's engine."""
    from pathlib import Path

    from alembic.config import Config
    from alembic import command

    alembic_ini = Path(__file__).resolve().parent.parent / "alembic.ini"
    alembic_cfg = Config(str(alembic_ini))
    alembic_cfg.set_main_option("sqlalchemy.url", SQLALCHEMY_DATABASE_URL)
    command.upgrade(alembic_cfg, "head")
