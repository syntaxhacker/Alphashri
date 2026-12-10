"""V506 end-to-end notifier flow: migration -> service -> detector -> API.

Composes the landed parts on temp-file SQLite only (never the live
``db/alphashri.db``):

* Temp-DB choice (step 1): the *migration* path, not ``create_all`` for the
  notifier tables. A fresh temp file is built by running migration
  ``ntf1a2b3c4d5e`` ``upgrade()`` through direct Alembic
  ``Operations``/``MigrationContext`` (the ``tests/test_migration_52w_view.py``
  precedent, bypassing ``env.py`` and its live engine), then
  ``create_all`` is used only for the two tables the migration does not own
  (``users``, ``user_saved_configs`` — needed for auth + prefs). A dedicated
  test asserts the migrated columns equal the model columns.
* Auth: real ``create_access_token`` JWTs for two seeded users (the
  ``tests/api/conftest.py`` token-client idiom), with only ``get_db``
  overridden to the temp engine (the ``test_api.py`` idiom) — a fresh
  session per request, exactly like production ``get_db``.
* Service (step 3): ``service.create_event`` emits 3 events (varying
  type/severity), a duplicate re-emit is deduped to a single row.
* Detector (step 4): a pure tick entry *does* exist —
  ``service.tick_snapshot_detectors(db, store=None, *, now, snapshot_fn,
  week52_refs, session_open)`` (service.py) — so one detector is driven
  through it with an injected fake snapshot (signed-turnover sign flip
  sustained across ticks, DB-backed prev-state by default).
* API (step 5): list newest-first / unread 3 -> read one -> 2 -> read-all
  -> 0, prefs PUT roundtrip, and the other user sees only global rows.
"""

import importlib.util
import json
import sys
from datetime import datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

import config  # noqa: E402
from api.auth import create_access_token  # noqa: E402
from api.notifier.service import create_event, tick_snapshot_detectors  # noqa: E402
from api_server_fastapi import app  # noqa: E402
from db.database import Base, get_db  # noqa: E402
from db.models import User, UserSavedConfig  # noqa: E402
from db.models.notifier import (  # noqa: E402
    NotifierDetectorState,
    NotifierEvent,
    NotifierRead,
)

pytestmark = pytest.mark.unit

IST = config.IST
CR = 10_000_000
_NOTIFIER_MODELS = (NotifierEvent, NotifierRead, NotifierDetectorState)


# --------------------------------------------------------------------------- #
# Temp DB via the migration (step 1)
# --------------------------------------------------------------------------- #
class _OperationProxy:
    """Expose ``get_bind`` on an Alembic Operations object (V498 precedent)."""

    def __init__(self, operations: Operations, bind):
        self._operations = operations
        self._bind = bind

    def __getattr__(self, name):
        return getattr(self._operations, name)

    def get_bind(self):
        return self._bind


def _run_notifier_migration(engine) -> None:
    versions = ROOT / "db" / "migrations" / "versions"
    path = next(versions.glob("*ntf1a2b3c4d5e*.py"))
    spec = importlib.util.spec_from_file_location("migration_ntf1a2b3c4d5e", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.revision == "ntf1a2b3c4d5e"
    with engine.begin() as connection:
        operations = Operations(MigrationContext.configure(connection))
        module.op = _OperationProxy(operations, connection)
        module.upgrade()


@pytest.fixture
def e2e_engine(tmp_path):
    db_file = tmp_path / "v506_e2e.db"
    # Guard the hard rule structurally: this fixture can only ever build here.
    assert db_file.name == "v506_e2e.db" and "alphashri.db" not in str(db_file)
    engine = create_engine(
        f"sqlite:///{db_file}", connect_args={"check_same_thread": False}
    )
    try:
        _run_notifier_migration(engine)
        # Tables the migration does not own, needed for auth + prefs.
        Base.metadata.create_all(
            bind=engine, tables=[User.__table__, UserSavedConfig.__table__]
        )
        yield engine
    finally:
        engine.dispose()


@pytest.fixture
def session_factory(e2e_engine):
    return sessionmaker(
        autocommit=False, autoflush=False, bind=e2e_engine, expire_on_commit=False
    )


@pytest.fixture
def db_session(session_factory):
    session = session_factory()
    try:
        yield session
    finally:
        session.close()


@pytest.fixture
def users(db_session):
    """Two seeded users + real JWTs (fixture idiom from tests/api/conftest.py)."""
    user_a = User(
        email="v506-a@test.local",
        hashed_password="fixture-only-placeholder",
        display_name="V506 A",
        is_active=True,
    )
    user_b = User(
        email="v506-b@test.local",
        hashed_password="fixture-only-placeholder",
        display_name="V506 B",
        is_active=True,
    )
    db_session.add_all([user_a, user_b])
    db_session.commit()
    token_a, _ = create_access_token(user_a.id)
    token_b, _ = create_access_token(user_b.id)
    return SimpleNamespace(
        a_id=user_a.id, b_id=user_b.id, token_a=token_a, token_b=token_b
    )


@pytest.fixture
def client(session_factory, users):
    """TestClient with only ``get_db`` overridden to the temp engine (test_api idiom)."""

    def override_get_db():
        session = session_factory()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_db] = override_get_db
    from api.auth import get_current_user

    app.dependency_overrides.pop(get_current_user, None)
    test_client = TestClient(app)
    try:
        yield test_client
    finally:
        test_client.close()
        app.dependency_overrides.pop(get_db, None)


def _hdr(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def _candidate(dedupe_key: str, idx: int, **overrides) -> dict:
    fields = {
        "event_type": "price_move_spike",
        "entity_kind": "symbol",
        "entity_id": "RELIANCE",
        "symbol": "RELIANCE",
        "sector": None,
        "direction": "bullish",
        "severity": "warning",
        "title": f"V506 event {idx}",
        "body": "seeded via service.create_event",
        "payload": {"seq": idx, "change_5m": 3.8 + idx},
        "dedupe_key": dedupe_key,
        "user_id": None,
        "source_job_id": None,
        "occurred_at": datetime.now(IST) - timedelta(minutes=3 - idx),
    }
    fields.update(overrides)
    return fields


# --------------------------------------------------------------------------- #
# Migration == models (step 1 proof)
# --------------------------------------------------------------------------- #
def test_migration_schema_matches_notifier_models(e2e_engine):
    inspector = sa.inspect(e2e_engine)
    for model in _NOTIFIER_MODELS:
        migrated = {col["name"] for col in inspector.get_columns(model.__tablename__)}
        modelled = {col.key for col in model.__table__.columns}
        assert migrated == modelled, model.__tablename__
    uniques = {
        frozenset(u["column_names"])
        for u in inspector.get_unique_constraints("notifier_events")
    }
    assert frozenset({"dedupe_key"}) in uniques
    assert frozenset({"uuid"}) in uniques


# --------------------------------------------------------------------------- #
# Steps 2-3 + 5: service.create_event -> API read/prefs/other-user flow
# --------------------------------------------------------------------------- #
def test_e2e_create_event_to_api_read_prefs_and_other_user(client, db_session, users):
    headers_a = _hdr(users.token_a)
    headers_b = _hdr(users.token_b)

    # Step 3: three events via the service layer, varying type/severity.
    candidates = [
        _candidate("v506:e2e:1", 1, severity="warning"),
        _candidate(
            "v506:e2e:2", 2,
            event_type="sector_turn_bullish", entity_kind="sector",
            entity_id="BANKING", symbol=None, sector="BANKING",
            direction="bullish", severity="high",
            payload={"seq": 2, "signed_turnover": 60 * CR},
        ),
        _candidate(
            "v506:e2e:3", 3,
            event_type="pattern_failed", entity_kind="pattern",
            entity_id="INFY", symbol="INFY", direction="bearish",
            severity="critical", source_job_id="v506-job-9",
            payload={"seq": 3, "failure_kind": "transition"},
        ),
    ]
    emitted = []
    for cand in candidates:
        event, created = create_event(db_session, cand)
        assert created is True and event is not None and event.id is not None
        emitted.append(event)
    db_session.commit()

    # Dedupe collision: re-emitting candidate 1 yields no second row.
    dupe, created = create_event(db_session, candidates[0])
    db_session.commit()
    assert (dupe, created) == (None, False)
    assert db_session.query(NotifierEvent).count() == 3
    assert (
        db_session.query(NotifierEvent)
        .filter(NotifierEvent.dedupe_key == "v506:e2e:1")
        .count()
        == 1
    )

    # Step 5: list is newest-first (reverse emission order), payload parsed.
    listed = client.get("/api/notifications/events", headers=headers_a)
    assert listed.status_code == 200
    body = listed.json()
    assert [e["id"] for e in body["events"]] == [c.id for c in reversed(emitted)]
    assert body["unread_count"] == 3
    by_id = {e["id"]: e for e in body["events"]}
    assert by_id[emitted[0].id]["payload"] == {"change_5m": 4.8, "seq": 1}
    assert by_id[emitted[1].id]["payload"] == {"seq": 2, "signed_turnover": 60 * CR}
    assert by_id[emitted[2].id]["event_type"] == "pattern_failed"
    assert by_id[emitted[2].id]["severity"] == "critical"
    assert [e["severity"] for e in body["events"]] == ["critical", "high", "warning"]
    assert all(e["read"] is False for e in body["events"])

    count = client.get("/api/notifications/unread-count", headers=headers_a).json()
    assert count == {"unread": 3, "today_count": 3}

    # Read the middle event -> unread 2.
    ack = client.post(
        f"/api/notifications/events/{emitted[1].id}/read", headers=headers_a
    )
    assert ack.status_code == 200 and ack.json()["read"] is True
    assert (
        client.get("/api/notifications/unread-count", headers=headers_a).json()["unread"]
        == 2
    )

    # Read-all acks the remaining 2 -> unread 0.
    acked = client.post(
        "/api/notifications/events/read-all", json={}, headers=headers_a
    )
    assert acked.status_code == 200 and acked.json() == {"acked": 2}
    assert (
        client.get("/api/notifications/unread-count", headers=headers_a).json()["unread"]
        == 0
    )

    # Prefs PUT roundtrip persists (fresh GET returns the same values).
    saved = client.put(
        "/api/notifications/prefs",
        json={
            "types": {
                "pattern_breakout": {
                    "enabled": False,
                    "min_severity": "high",
                    "toast": True,
                }
            },
            "cooldown_scale": 2.5,
        },
        headers=headers_a,
    )
    assert saved.status_code == 200
    saved_body = saved.json()
    assert saved_body["types"]["pattern_breakout"] == {
        "enabled": False,
        "min_severity": "high",
        "toast": True,
        "telegram": False,
    }
    assert saved_body["cooldown_scale"] == 2.5
    reread = client.get("/api/notifications/prefs", headers=headers_a).json()
    assert reread["types"]["pattern_breakout"] == saved_body["types"]["pattern_breakout"]
    assert reread["cooldown_scale"] == 2.5

    # Other user (real token B) sees only the global rows: seed a private
    # row for A and confirm B's feed is still exactly the 3 globals.
    private, created = create_event(
        db_session,
        _candidate(
            "v506:e2e:private-a", 4,
            entity_id="TCS", symbol="TCS", user_id=users.a_id,
        ),
    )
    assert created is True
    db_session.commit()

    other = client.get("/api/notifications/events", headers=headers_b).json()
    assert [e["id"] for e in other["events"]] == [c.id for c in reversed(emitted)]
    assert private.id not in {e["id"] for e in other["events"]}
    assert other["unread_count"] == 3  # reads are per-user; B never acked
    assert (
        client.post(
            f"/api/notifications/events/{private.id}/read", headers=headers_b
        ).status_code
        == 404
    )

    # A does see the private row (4 events, newest first).
    mine = client.get("/api/notifications/events", headers=headers_a).json()
    assert [e["id"] for e in mine["events"]] == [private.id] + [
        c.id for c in reversed(emitted)
    ]


# --------------------------------------------------------------------------- #
# Step 4: one detector through its service tick entry, fake snapshot injected
# --------------------------------------------------------------------------- #
def test_e2e_detector_tick_sector_flip_emits_exactly_once(
    client, db_session, users
):
    # Detector entry availability verdict: tick_snapshot_detectors exists in
    # api/notifier/service.py and accepts snapshot_fn=/session_open= seams,
    # so this drives the real service tick with an injected fake snapshot
    # (no network, no monkeypatching of prod code needed).
    signed_box = {"signed_cr": -60.0}

    def fake_snapshot(_universe, _limit):
        signed = signed_box["signed_cr"]
        return {
            "rows": [],
            "aggregates": {
                "sector_flow": [
                    {
                        "sector": "BANKING",
                        "signed_turnover": signed * CR,
                        "turnover": 6000 * CR,
                        "median_change": 0.3 if signed > 0 else -0.3,
                    }
                ]
            },
            "stale": False,
            "age_sec": 1,
        }

    def tick(when):
        # store=None -> DbDetectorStateStore (DB-backed prev-state).
        return tick_snapshot_detectors(
            db_session,
            store=None,
            now=when,
            snapshot_fn=fake_snapshot,
            week52_refs={},
            session_open=True,
        )

    # Real IST today: a fixed past date expires DB prev-state against the
    # real clock between ticks, so the sustained flip never confirms.
    today = datetime.now(IST).date()
    start = datetime(today.year, today.month, today.day, 9, 15, tzinfo=IST)
    # 21 sustained negative ticks: seeds the confirmed sign, emits nothing.
    for i in range(21):
        summary = tick(start + timedelta(seconds=30 * i))
        assert summary["emitted"] == 0 and summary["skipped"] is False
    assert db_session.query(NotifierEvent).count() == 0

    # Sustained positive flip: fires on the 3rd tick only.
    signed_box["signed_cr"] = 60.0
    flip_start = start + timedelta(seconds=30 * 21)  # 09:25:30 IST
    summaries = [tick(flip_start + timedelta(seconds=30 * i)) for i in range(3)]
    assert [s["emitted"] for s in summaries] == [0, 0, 1]

    rows = db_session.query(NotifierEvent).all()
    assert len(rows) == 1
    row = rows[0]
    expected_epoch = int(flip_start.timestamp())
    assert row.event_type == "sector_turn_bullish"
    assert row.severity == "warning"
    assert row.dedupe_key == f"sector_turn:BANKING:bullish:{start.date().isoformat()}:{expected_epoch}"
    payload = json.loads(row.payload_json)
    assert payload["previous_confirmed_sign"] == -1
    assert payload["new_confirmed_sign"] == 1
    assert payload["signed_turnover"] == 60 * CR
    assert row.user_id is None

    # DB-backed prev-state persisted by the tick (not in-memory).
    state_row = db_session.get(NotifierDetectorState, "sector:BANKING")
    assert state_row is not None
    assert json.loads(state_row.payload_json)["confirmed_sign"] == 1

    # Second identical tick (same positive snapshot, next 30 s): no new row.
    again = tick(flip_start + timedelta(seconds=90))
    assert again["emitted"] == 0 and again["candidates"] == 0
    assert db_session.query(NotifierEvent).count() == 1
    assert db_session.query(NotifierEvent).one().id == row.id

    # Composed through the API: the detector row is the user's only event.
    listed = client.get(
        "/api/notifications/events", headers=_hdr(users.token_a)
    ).json()
    assert [e["id"] for e in listed["events"]] == [row.id]
    assert listed["events"][0]["payload"]["new_confirmed_sign"] == 1
    assert listed["unread_count"] == 1


# --------------------------------------------------------------------------- #
# Lifespan composition: the factory the lifespan spawns must exist
# --------------------------------------------------------------------------- #
def test_lifespan_notifier_task_factory_exists():
    # api_server_fastapi.py lifespan does
    # ``from api.notifier.service import notifier_task`` and passes it to
    # _spawn_task, which calls ``factory()`` — so the alias must be the
    # coroutine loop itself. (Observed mid-run: the service lane landed
    # this alias at service.py:792 while this file was being written; a
    # strict-xfail probe XPASSed and was converted to this live assert.)
    import inspect

    from api.notifier.service import notifier_loop, notifier_task

    assert callable(notifier_task)
    assert notifier_task is notifier_loop
    assert inspect.iscoroutinefunction(notifier_task)
