"""SQLite write-contention regression tests.

Auth login used to 500 with "database is locked" when a startup migration or
background recorder held SQLite's single write lock past the 5s busy timeout.
The DB layer now waits longer and retries transient lock errors.
"""

import threading
import time

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import sessionmaker

pytestmark = pytest.mark.unit


def test_busy_timeout_is_at_least_the_old_default():
    from db.database import SQLITE_BUSY_TIMEOUT_MS, SQLITE_PRAGMAS

    assert SQLITE_BUSY_TIMEOUT_MS >= 5000
    assert dict(SQLITE_PRAGMAS)["busy_timeout"] == SQLITE_BUSY_TIMEOUT_MS


def test_is_sqlite_locked_error():
    from db.database import is_sqlite_locked_error

    locked = OperationalError("stmt", {}, Exception("database is locked"))
    assert is_sqlite_locked_error(locked)
    assert is_sqlite_locked_error(
        OperationalError("stmt", {}, Exception("database table is locked"))
    )
    assert not is_sqlite_locked_error(
        OperationalError("stmt", {}, Exception("no such table: t"))
    )


def test_retry_on_sqlite_lock_waits_out_a_writer(tmp_path):
    from db.database import retry_on_sqlite_lock

    engine = create_engine(
        f"sqlite:///{tmp_path / 'lock.db'}",
        connect_args={"check_same_thread": False},
    )
    with engine.begin() as conn:
        conn.execute(text("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)"))

    blocker = engine.raw_connection()
    try:
        blocker.execute("BEGIN IMMEDIATE")
        blocker.execute("INSERT INTO t (v) VALUES ('held')")

        Session = sessionmaker(bind=engine)
        session = Session()
        session.execute(text("PRAGMA busy_timeout=100"))

        def release():
            time.sleep(0.25)
            blocker.rollback()
            blocker.close()

        releaser = threading.Thread(target=release)
        releaser.start()

        def work():
            session.execute(text("INSERT INTO t (v) VALUES ('retried')"))
            session.commit()

        try:
            retry_on_sqlite_lock(work, session=session, attempts=6, base_delay=0.05)
            count = session.execute(
                text("SELECT count(*) FROM t WHERE v = 'retried'")
            ).scalar()
            assert count == 1
            # The blocked first attempt is rolled back, never duplicated.
            assert session.execute(
                text("SELECT count(*) FROM t WHERE v = 'retried'")
            ).scalar() == 1
        finally:
            releaser.join()
            session.close()
    finally:
        try:
            blocker.close()
        except Exception:
            pass
        engine.dispose()


def test_non_lock_errors_are_not_retried():
    from db.database import retry_on_sqlite_lock

    calls = []

    def work():
        calls.append(1)
        raise OperationalError("stmt", {}, Exception("no such table: t"))

    with pytest.raises(OperationalError):
        retry_on_sqlite_lock(work, attempts=4, base_delay=0.01)
    assert len(calls) == 1
