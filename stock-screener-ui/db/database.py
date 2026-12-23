"""
Database connection and session management for Alphashri
"""

import os
import random
import threading
import time

from contextlib import contextmanager

from sqlalchemy import create_engine, event
from sqlalchemy.engine import make_url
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


def _positive_int_env(name: str, default: int, *, allow_zero: bool = False) -> int:
    try:
        value = int(os.environ.get(name, "") or default)
    except ValueError:
        return default
    return value if value > 0 or (allow_zero and value == 0) else default


# WAL maintenance. The WAL file is only recycled, never shrunk, by SQLite's
# automatic checkpoint (wal_autocheckpoint, 1000 pages ~= 4 MiB): a long-lived
# read snapshot pins the WAL and writes keep appending, so it can grow without
# bound (observed multi-GB in a burst; 38 MiB next to the 60 MiB shipped DB).
# Measured on SQLite 3.45.1: journal_size_limit does NOT truncate the WAL on
# PASSIVE/RESTART checkpoints - only `wal_checkpoint(TRUNCATE)` (or the last
# connection closing) reclaims the file. So the policy is:
#   - explicit wal_autocheckpoint (steady state stays ~4 MiB),
#   - throttled PASSIVE checkpoint on pool checkin (never blocks; reclaims
#     frames as soon as a pinning reader finishes),
#   - `python -m db.maintenance --checkpoint truncate` in a quiet window (or
#     after the daily backup) to return the file to 0 bytes,
#   - journal_size_limit caps rollback journals left by VACUUM/DDL.
SQLITE_WAL_AUTOCHECKPOINT_PAGES = _positive_int_env("SQLITE_WAL_AUTOCHECKPOINT_PAGES", 1000)
SQLITE_JOURNAL_SIZE_LIMIT_BYTES = (
    _positive_int_env("SQLITE_JOURNAL_SIZE_LIMIT_MB", 64) * 1024 * 1024
)
SQLITE_WAL_CHECKPOINT_INTERVAL_SEC = _positive_int_env(
    "SQLITE_WAL_CHECKPOINT_INTERVAL_SEC", 300, allow_zero=True
)

SQLITE_PRAGMAS: tuple[tuple[str, str | int], ...] = (
    # SQLite defaults foreign_keys to OFF on every connection, which made
    # every ForeignKey and ON DELETE CASCADE decorative at runtime (only ORM
    # cascades worked). The connect event runs outside a transaction, which is
    # where this pragma takes effect - inside one it is silently a no-op.
    ("foreign_keys", "ON"),
    ("journal_mode", "WAL"),
    ("busy_timeout", SQLITE_BUSY_TIMEOUT_MS),
    ("synchronous", "NORMAL"),
    ("cache_size", -8192),
    ("wal_autocheckpoint", SQLITE_WAL_AUTOCHECKPOINT_PAGES),
    ("journal_size_limit", SQLITE_JOURNAL_SIZE_LIMIT_BYTES),
)

# Throttle state for the checkin checkpoint; tests reset it (last_run=-inf
# makes the first checkin run one immediately).
_wal_checkpoint_state: dict = {"last_run": float("-inf"), "runs": 0, "last_result": None}
_wal_checkpoint_lock = threading.Lock()


def _is_sqlite_url(url: str) -> bool:
    return url.startswith("sqlite")


def _is_memory_sqlite_url(url: str) -> bool:
    """True for every in-memory SQLite spelling (``sqlite://`` included).

    ``sqlite://`` has no database component, so a substring check for
    ``:memory:`` misses it and the pool arguments below then crash engine
    construction on SingletonThreadPool. URI forms (``file::memory:``,
    ``?mode=memory``) are memory too, regardless of the pool class chosen.
    """
    parsed = make_url(url)
    if parsed.get_backend_name() != "sqlite":
        return False
    database = parsed.database or ""
    if database in ("", ":memory:") or database.startswith("file::memory:"):
        return True
    return parsed.query.get("mode") == "memory"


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


def maybe_checkpoint_wal(dbapi_connection, _connection_record=None, *, now=None):
    """Run a throttled PASSIVE WAL checkpoint on pool checkin.

    PASSIVE never waits on readers or a writer: if the WAL is pinned it simply
    checkpoints what it can and returns. The throttle keeps it off the hot path
    (one checkpoint per ``SQLITE_WAL_CHECKPOINT_INTERVAL_SEC``, default 5 min;
    0 disables it). Returns the (busy, log, checkpointed) row when it ran.
    """
    if SQLITE_WAL_CHECKPOINT_INTERVAL_SEC <= 0:
        return None
    now = time.monotonic() if now is None else now
    with _wal_checkpoint_lock:
        if now - _wal_checkpoint_state["last_run"] < SQLITE_WAL_CHECKPOINT_INTERVAL_SEC:
            return None
        _wal_checkpoint_state["last_run"] = now
    cursor = dbapi_connection.cursor()
    result = None
    try:
        cursor.execute("PRAGMA wal_checkpoint(PASSIVE)")
        row = cursor.fetchone()
        result = tuple(row) if row else None
    except Exception:  # never let maintenance break a request's checkin
        result = None
    finally:
        cursor.close()
        _wal_checkpoint_state["runs"] += 1
        _wal_checkpoint_state["last_result"] = result
    return result


def _attach_sqlite_pragmas(target_engine) -> None:
    event.listen(target_engine, "connect", apply_sqlite_pragmas)
    if SQLITE_WAL_CHECKPOINT_INTERVAL_SEC > 0:
        event.listen(target_engine, "checkin", maybe_checkpoint_wal)


def is_sqlite_locked_error(exc: BaseException) -> bool:
    """True for SQLite's transient write-contention errors."""
    orig = getattr(exc, "orig", exc)
    message = str(orig).lower()
    return "database is locked" in message or "database table is locked" in message


#: Driver messages that mean the database cannot serve requests *right now*
#: (unreachable, read-only, out of space, overloaded) as opposed to a schema or
#: query bug. Matched as substrings against the DBAPI error text.
_DB_UNAVAILABLE_FRAGMENTS = (
    "attempt to write a readonly database",
    "unable to open database file",
    "database is locked",
    "database table is locked",
    "disk i/o error",
    "database or disk is full",
    "database disk image is malformed",
    "connection refused",
    "could not connect",
    "connection reset by peer",
    "server closed the connection",
    "the database system is starting up",
    "too many connections",
    "connection already closed",
    "connection is closed",
)


def is_db_unavailable_error(exc: BaseException) -> bool:
    """True when ``exc`` means the database cannot serve requests right now.

    Covers SQLite's read-only/missing/locked file errors and driver-level
    connection failures (Postgres included), so the HTTP layer can answer a
    retryable 503 instead of a generic 500. Schema errors ("no such
    table/column") are deliberately not matched: those are bugs, not
    availability. A pool checkout timeout is included: every pooled
    connection is busy or broken.
    """
    from sqlalchemy.exc import DBAPIError, TimeoutError as PoolTimeoutError

    if isinstance(exc, PoolTimeoutError):
        return True
    if not isinstance(exc, DBAPIError):
        return False
    orig = getattr(exc, "orig", exc)
    message = str(orig).lower()
    return any(fragment in message for fragment in _DB_UNAVAILABLE_FRAGMENTS)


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
    return _positive_int_env(name, default)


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
        if not _is_memory_sqlite_url(url):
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


def _migration_lock_path():
    """File-lock path beside the SQLite database, or None when not applicable.

    In-memory databases and non-SQLite backends have no shared file to lock
    (Postgres serializes DDL itself), so they run unlocked.
    """
    from pathlib import Path

    try:
        parsed = make_url(SQLALCHEMY_DATABASE_URL)
    except Exception:
        return None
    if parsed.get_backend_name() != "sqlite":
        return None
    database = parsed.database
    if not database or database == ":memory:":
        return None
    db_path = Path(database).expanduser()
    return db_path.parent / f"{db_path.name}.migrate.lock"


@contextmanager
def _migration_lock():
    """Serialize Alembic upgrades across processes with an advisory file lock.

    Two processes starting while a revision is pending (API startup, a seed
    script) would otherwise both run the same migration; SQLite serializes the
    writers but the loser fails on locks or replays half-applied DDL. The lock
    is taken before ``command.upgrade`` computes the current revision, so the
    alembic_version re-read happens inside the critical section.
    """
    path = _migration_lock_path()
    if path is None:
        yield
        return
    try:
        import fcntl
    except ImportError:  # non-POSIX: no advisory lock available
        yield
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "a+") as handle:
        fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


def _run_alembic_migrations():
    """Run Alembic migrations using the app's engine."""
    from pathlib import Path

    from alembic.config import Config
    from alembic import command

    alembic_ini = Path(__file__).resolve().parent.parent / "alembic.ini"
    alembic_cfg = Config(str(alembic_ini))
    alembic_cfg.set_main_option("sqlalchemy.url", SQLALCHEMY_DATABASE_URL)
    with _migration_lock():
        # upgrade() reads alembic_version after the lock is held, so a
        # concurrent process that just finished is seen and skipped.
        command.upgrade(alembic_cfg, "head")
