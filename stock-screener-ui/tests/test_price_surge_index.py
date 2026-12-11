"""price_surge model: created_at index + to_dict() tz convention."""

import sys
from datetime import datetime
from pathlib import Path

import pytest
from sqlalchemy import create_engine, inspect
from sqlalchemy.orm import sessionmaker

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import config
from db.models.price_surge import PriceSurgeEvent

pytestmark = pytest.mark.unit


def test_created_at_index_is_declared_on_the_model():
    names = {idx.name for idx in PriceSurgeEvent.__table__.indexes}
    assert "ix_price_surge_events_created_at" in names


def test_created_at_index_is_created_with_the_table(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'surge.db'}")
    try:
        PriceSurgeEvent.__table__.create(bind=engine)
        indexes = {idx["name"] for idx in inspect(engine).get_indexes("price_surge_events")}
        assert "ix_price_surge_events_created_at" in indexes
    finally:
        engine.dispose()


def _event(created_at):
    event = PriceSurgeEvent(
        symbol="TCS",
        move_pct=5.0,
        direction="up",
        price=100.0,
        screener_id="s1",
        screen_label="L1",
        created_at=created_at,
    )
    event.id = 1
    return event


# created_at defaults to datetime.now(config.IST); SQLite strips tzinfo on
# reload, so a naive value here is IST wallclock, never UTC (cf.
# api/notifier/legacy.py _ist_dt). Reading it as UTC shifted the feed +5:30.
def test_to_dict_aware_ist_created_at_keeps_true_instant():
    aware = datetime(2026, 1, 15, 10, 2, 17, tzinfo=config.IST)
    assert _event(aware).to_dict()["created_at"] == "2026-01-15T10:02:17+05:30"


def test_to_dict_naive_created_at_is_ist_wallclock():
    naive = datetime(2026, 1, 15, 10, 2, 17)  # IST wallclock as reloaded from SQLite
    assert _event(naive).to_dict()["created_at"] == "2026-01-15T10:02:17+05:30"


def test_to_dict_aware_and_naive_same_wallclock_are_equivalent():
    aware = datetime(2026, 1, 15, 10, 2, 17, tzinfo=config.IST)
    naive = datetime(2026, 1, 15, 10, 2, 17)
    assert (
        _event(aware).to_dict()["created_at"]
        == _event(naive).to_dict()["created_at"]
        == "2026-01-15T10:02:17+05:30"
    )


def test_to_dict_none_created_at_stays_none():
    assert _event(None).to_dict()["created_at"] is None


def test_to_dict_after_sqlite_reload_keeps_true_instant():
    # End-to-end reload path: aware IST in, naive IST wallclock back out of
    # SQLite, to_dict must still emit the original instant.
    engine = create_engine("sqlite://")
    try:
        PriceSurgeEvent.__table__.create(bind=engine)
        session_factory = sessionmaker(bind=engine)
        db = session_factory()
        try:
            db.add(_event(datetime(2026, 1, 15, 10, 2, 17, tzinfo=config.IST)))
            db.commit()
        finally:
            db.close()
        db = session_factory()
        try:
            row = db.query(PriceSurgeEvent).one()
            assert row.created_at == datetime(2026, 1, 15, 10, 2, 17)
            assert row.created_at.tzinfo is None
            assert row.to_dict()["created_at"] == "2026-01-15T10:02:17+05:30"
        finally:
            db.close()
    finally:
        engine.dispose()
