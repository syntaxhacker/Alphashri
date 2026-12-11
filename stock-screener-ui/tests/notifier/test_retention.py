"""Retention prune tests: age cutoff, cascade reads, expiry, batching.

In-memory only (``test_db_engine`` clone idiom from ``conftest.py``, same
as ``test_service.py``); the live DB is never touched.

Pinned semantics (``api/notifier/retention.py`` docstring):
- events: ``created_at < cutoff`` pruned, exactly at cutoff kept;
- detector states: ``expires_at <= now`` pruned, ``NULL`` expiry kept.
"""

import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from sqlalchemy.orm import sessionmaker

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from api.notifier.retention import (  # noqa: E402
    DEFAULT_BATCH_SIZE,
    DEFAULT_RETENTION_DAYS,
    prune_notifier_retention,
    resolve_retention_days,
)
import config  # noqa: E402
from db.models.notifier import NotifierDetectorState, NotifierEvent, NotifierRead  # noqa: E402
from db.models.user import User  # noqa: E402

IST = config.IST

pytestmark = pytest.mark.unit

NOW = datetime(2026, 12, 9, 16, 30, tzinfo=timezone.utc)
CUTOFF = NOW - timedelta(days=30)  # default retention window edge


@pytest.fixture
def session(test_db_engine):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    db = factory()
    try:
        yield db
    finally:
        db.close()


def make_user(db, email="qa@test.com"):
    user = User(email=email, hashed_password="x")
    db.add(user)
    db.flush()
    return user


def make_event(db, dedupe_key, created_at, *, event_type="price_move_spike", user_id=None):
    event = NotifierEvent(
        event_type=event_type,
        entity_kind="symbol",
        entity_id="RELIANCE",
        symbol="RELIANCE",
        severity="warning",
        title="RELIANCE moved",
        payload_json="{}",
        dedupe_key=dedupe_key,
        user_id=user_id,
        occurred_at=created_at,
        created_at=created_at,
    )
    db.add(event)
    db.flush()
    return event


def make_read(db, user_id, event_id, read_at):
    row = NotifierRead(user_id=user_id, event_id=event_id, read_at=read_at)
    db.add(row)
    db.flush()
    return row


def make_state(db, state_key, expires_at):
    row = NotifierDetectorState(
        state_key=state_key, payload_json="{}", expires_at=expires_at
    )
    db.add(row)
    db.flush()
    return row


def test_old_event_and_read_pruned_fresh_kept(session):
    user = make_user(session)
    old = make_event(session, "old", NOW - timedelta(days=31))
    fresh = make_event(session, "fresh", NOW - timedelta(days=1))
    make_read(session, user.id, old.id, NOW - timedelta(days=1))
    make_read(session, user.id, fresh.id, NOW - timedelta(days=1))
    session.commit()

    counts = prune_notifier_retention(session, now=NOW)

    assert counts["events_deleted"] == 1
    assert counts["reads_deleted"] == 1
    assert counts["detector_states_deleted"] == 0
    assert counts["retention_days"] == DEFAULT_RETENTION_DAYS == 30
    assert session.query(NotifierEvent).filter_by(dedupe_key="old").count() == 0
    assert session.query(NotifierEvent).filter_by(dedupe_key="fresh").count() == 1
    assert session.query(NotifierRead).count() == 1
    assert session.query(NotifierRead).one().event_id == fresh.id


def test_boundary_exactly_at_cutoff_kept_one_second_older_pruned(session):
    make_event(session, "at-cutoff", CUTOFF)
    make_event(session, "before-cutoff", CUTOFF - timedelta(seconds=1))
    make_event(session, "after-cutoff", CUTOFF + timedelta(seconds=1))
    session.commit()

    counts = prune_notifier_retention(session, now=NOW)

    assert counts["events_deleted"] == 1
    kept = {
        row.dedupe_key
        for row in session.query(NotifierEvent).all()
    }
    assert kept == {"at-cutoff", "after-cutoff"}


def test_expired_detector_state_pruned_unexpired_and_null_kept(session):
    make_state(session, "sector:OLD", NOW - timedelta(seconds=1))
    make_state(session, "sector:AT-NOW", NOW)  # <= semantics: expired
    make_state(session, "sector:FRESH", NOW + timedelta(days=1))
    make_state(session, "pattern:KEEP", None)  # NULL = never expires
    session.commit()

    counts = prune_notifier_retention(session, now=NOW)

    assert counts["detector_states_deleted"] == 2
    assert counts["events_deleted"] == 0
    kept = {
        row.state_key
        for row in session.query(NotifierDetectorState).all()
    }
    assert kept == {"sector:FRESH", "pattern:KEEP"}


def test_ist_digits_state_expiry_pruned_at_intended_instant(session):
    # V620 B1: detector-state expires_at is written aware-IST but SQLite
    # strips tzinfo, leaving naive IST digits in the column. NOW is
    # 16:30 UTC == 22:00 IST, so the states branch must bind IST digits:
    # 21:00 IST (1h past) and 22:00 IST (exactly at now) prune, 23:00 IST
    # stays. Binding UTC digits (16:30) would keep all three 5.5h late.
    make_state(session, "sector:IST-PAST", datetime(2026, 12, 9, 21, 0, tzinfo=IST))
    make_state(session, "sector:IST-AT-NOW", datetime(2026, 12, 9, 22, 0, tzinfo=IST))
    make_state(session, "sector:IST-FRESH", datetime(2026, 12, 9, 23, 0, tzinfo=IST))
    session.commit()

    counts = prune_notifier_retention(session, now=NOW)

    assert counts["detector_states_deleted"] == 2
    kept = {
        row.state_key
        for row in session.query(NotifierDetectorState).all()
    }
    assert kept == {"sector:IST-FRESH"}


def test_batch_limit_respected_remainder_stays(session):
    old_at = NOW - timedelta(days=40)
    for i in range(3):
        make_event(session, f"old-{i}", old_at + timedelta(days=i))
        make_state(session, f"sector:EXP-{i}", NOW - timedelta(hours=i + 1))
    session.commit()

    counts = prune_notifier_retention(session, now=NOW, batch_size=2)

    assert counts["events_deleted"] == 2
    assert counts["detector_states_deleted"] == 2
    assert session.query(NotifierEvent).count() == 1
    assert session.query(NotifierDetectorState).count() == 1
    # Oldest first: the two pruned are the two oldest events.
    assert session.query(NotifierEvent).one().dedupe_key == "old-2"

    drained = prune_notifier_retention(session, now=NOW, batch_size=2)
    assert drained["events_deleted"] == 1
    assert drained["detector_states_deleted"] == 1
    assert session.query(NotifierEvent).count() == 0


def test_second_run_is_idempotent(session):
    user = make_user(session)
    old = make_event(session, "old", NOW - timedelta(days=31))
    make_read(session, user.id, old.id, NOW - timedelta(days=30))
    make_state(session, "sector:OLD", NOW - timedelta(minutes=1))
    session.commit()

    first = prune_notifier_retention(session, now=NOW)
    second = prune_notifier_retention(session, now=NOW)

    assert first["events_deleted"] == 1
    assert second == {
        "events_deleted": 0,
        "reads_deleted": 0,
        "detector_states_deleted": 0,
        "retention_days": 30,
        "batch_size": DEFAULT_BATCH_SIZE,
        "cutoff": second["cutoff"],
    }
    assert session.query(NotifierEvent).count() == 0
    assert session.query(NotifierRead).count() == 0


def test_user_scoped_events_pruned_same_as_global(session):
    user = make_user(session)
    global_old = make_event(session, "global-old", NOW - timedelta(days=31))
    scoped_old = make_event(
        session, "scoped-old", NOW - timedelta(days=31), user_id=user.id
    )
    scoped_fresh = make_event(
        session, "scoped-fresh", NOW - timedelta(days=2), user_id=user.id
    )
    make_read(session, user.id, global_old.id, NOW - timedelta(days=1))
    make_read(session, user.id, scoped_old.id, NOW - timedelta(days=1))
    session.commit()

    counts = prune_notifier_retention(session, now=NOW)

    assert counts["events_deleted"] == 2
    assert counts["reads_deleted"] == 2
    kept = {row.dedupe_key for row in session.query(NotifierEvent).all()}
    assert kept == {"scoped-fresh"}
    assert session.query(NotifierRead).count() == 0


def test_old_watch_price_cross_user_scoped_pruned_fresh_kept(session):
    user = make_user(session)
    make_event(
        session,
        "watch-price-old",
        NOW - timedelta(days=31),
        event_type="watch_price_cross",
        user_id=user.id,
    )
    fresh = make_event(
        session,
        "watch-price-fresh",
        NOW - timedelta(days=1),
        event_type="watch_price_cross",
        user_id=user.id,
    )
    session.commit()

    counts = prune_notifier_retention(session, now=NOW)

    assert counts["events_deleted"] == 1
    assert counts["detector_states_deleted"] == 0
    kept = {row.dedupe_key for row in session.query(NotifierEvent).all()}
    assert kept == {"watch-price-fresh"}
    assert session.query(NotifierEvent).one().id == fresh.id
    assert session.query(NotifierEvent).one().event_type == "watch_price_cross"
    assert session.query(NotifierEvent).one().user_id == user.id


def test_old_watch_sma_cross_pruned(session):
    user = make_user(session)
    make_event(
        session,
        "watch-sma-old",
        NOW - timedelta(days=31),
        event_type="watch_sma_cross",
        user_id=user.id,
    )
    make_event(
        session,
        "watch-sma-fresh",
        NOW - timedelta(days=1),
        event_type="watch_sma_cross",
        user_id=user.id,
    )
    session.commit()

    counts = prune_notifier_retention(session, now=NOW)

    assert counts["events_deleted"] == 1
    assert counts["detector_states_deleted"] == 0
    kept = {row.dedupe_key for row in session.query(NotifierEvent).all()}
    assert kept == {"watch-sma-fresh"}
    assert session.query(NotifierEvent).one().event_type == "watch_sma_cross"
    assert session.query(NotifierEvent).one().user_id == user.id


def test_expired_watch_detector_state_pruned_unexpired_kept(session):
    make_state(session, "watch:7:alert-1:price_cross", NOW - timedelta(seconds=1))
    make_state(session, "watch:7:alert-1:sma_cross", NOW + timedelta(days=1))
    session.commit()

    counts = prune_notifier_retention(session, now=NOW)

    assert counts["detector_states_deleted"] == 1
    assert counts["events_deleted"] == 0
    kept = {
        row.state_key
        for row in session.query(NotifierDetectorState).all()
    }
    assert kept == {"watch:7:alert-1:sma_cross"}


def test_retention_days_resolution(monkeypatch):
    monkeypatch.delenv("NOTIFIER_RETENTION_DAYS", raising=False)
    assert resolve_retention_days() == 30
    assert DEFAULT_BATCH_SIZE == 1000

    monkeypatch.setenv("NOTIFIER_RETENTION_DAYS", "7")
    assert resolve_retention_days() == 7

    # Invalid / non-positive env falls back (service._env_int idiom) so a
    # blank env can never wipe the feed; explicit values win outright.
    monkeypatch.setenv("NOTIFIER_RETENTION_DAYS", "not-a-number")
    assert resolve_retention_days() == 30
    monkeypatch.setenv("NOTIFIER_RETENTION_DAYS", "0")
    assert resolve_retention_days() == 30
    assert resolve_retention_days(0) == 0
    assert resolve_retention_days(90) == 90
    with pytest.raises(ValueError):
        resolve_retention_days(-1)


def test_explicit_retention_days_overrides_window(session):
    make_event(session, "ten-days-old", NOW - timedelta(days=10))
    session.commit()

    kept = prune_notifier_retention(session, now=NOW)  # default 30d
    assert kept["events_deleted"] == 0
    assert kept["retention_days"] == 30

    pruned = prune_notifier_retention(session, now=NOW, retention_days=7)
    assert pruned["events_deleted"] == 1
    assert pruned["retention_days"] == 7
    assert session.query(NotifierEvent).count() == 0


def test_invalid_batch_size_rejected(session):
    with pytest.raises(ValueError):
        prune_notifier_retention(session, now=NOW, batch_size=0)
