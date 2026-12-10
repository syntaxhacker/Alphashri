"""API tests for the global notifier router (plan §2.4).

Fixture idiom mirrors ``tests/api/conftest.py``: the function-scoped
``test_engine``/``db`` in-memory session is injected by overriding the
``get_db`` dependency on the real app, and ``get_current_user`` is overridden
only for authenticated calls (root ``conftest.py`` ``auth_client``). The
anonymous client below overrides ``get_db`` alone so the real auth dependency
answers 401.
"""

import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

import config  # noqa: E402
from api.auth import get_current_user  # noqa: E402
from api_server_fastapi import app  # noqa: E402
from db.database import get_db  # noqa: E402
from db.models.notifier import NotifierEvent  # noqa: E402

pytestmark = pytest.mark.unit


@pytest.fixture(scope="function")
def anon_client(db):
    def override_get_db():
        yield db

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides.pop(get_current_user, None)
    client = TestClient(app)
    try:
        yield client
    finally:
        client.close()
        app.dependency_overrides.pop(get_db, None)


def _seed_event(db, n: int, minutes_ago: int, **overrides) -> NotifierEvent:
    now_utc_naive = datetime.now(timezone.utc).replace(tzinfo=None)
    fields = {
        "event_type": "price_move_spike",
        "entity_kind": "symbol",
        "entity_id": "RELIANCE",
        "symbol": "RELIANCE",
        "sector": None,
        "direction": "up",
        "severity": "warning",
        "title": f"Test event {n}",
        "body": "seeded by test_api",
        "payload_json": json.dumps({"move_pct": 3.5, "n": n}),
        "dedupe_key": f"test:{n}",
        "user_id": None,
        "source_job_id": None,
        "occurred_at": datetime.now(config.IST) - timedelta(minutes=minutes_ago),
        "created_at": now_utc_naive - timedelta(minutes=minutes_ago),
    }
    fields.update(overrides)
    event = NotifierEvent(**fields)
    db.add(event)
    db.commit()
    db.refresh(event)
    return event


def test_unauth_requests_return_401(anon_client):
    assert anon_client.get("/api/notifications/events").status_code == 401
    assert anon_client.get("/api/notifications/unread-count").status_code == 401
    assert anon_client.get("/api/notifications/prefs").status_code == 401
    assert anon_client.get("/api/notifications/catalog").status_code == 401


def test_list_empty(auth_client):
    response = auth_client.get("/api/notifications/events")
    assert response.status_code == 200
    body = response.json()
    assert body["events"] == []
    assert body["unread_count"] == 0
    assert body["next_cursor"] is None


def test_list_cursor_pagination(auth_client, db):
    seeded = [_seed_event(db, n, minutes_ago=50 - n * 10) for n in range(5)]

    page1 = auth_client.get("/api/notifications/events", params={"limit": 2}).json()
    assert [e["id"] for e in page1["events"]] == [seeded[-1].id, seeded[-2].id]
    assert page1["next_cursor"]
    assert page1["unread_count"] == 5
    assert page1["events"][0]["read"] is False
    assert page1["events"][0]["payload"] == {"move_pct": 3.5, "n": 4}

    page2 = auth_client.get(
        "/api/notifications/events",
        params={"limit": 2, "cursor": page1["next_cursor"]},
    ).json()
    assert [e["id"] for e in page2["events"]] == [seeded[-3].id, seeded[-4].id]
    assert page2["next_cursor"]

    page3 = auth_client.get(
        "/api/notifications/events",
        params={"limit": 2, "cursor": page2["next_cursor"]},
    ).json()
    assert [e["id"] for e in page3["events"]] == [seeded[0].id]
    assert page3["next_cursor"] is None

    seen = [e["id"] for e in page1["events"] + page2["events"] + page3["events"]]
    assert sorted(seen) == sorted(e.id for e in seeded)


def test_list_cursor_pagination_same_second_batch(auth_client, db):
    # V670 D-V670-1: live created_at is SQLite CURRENT_TIMESTAMP text at
    # second resolution, but the cursor bound a fractional datetime, so the
    # (created_at, id) tie-break equality never matched and page 2 repeated
    # page 1. Force the stored second-text form (an ORM bind of a
    # microsecond=0 datetime would store fractional text and mask it).
    import sqlalchemy as sa

    second_text = "2026-12-10 04:12:18"
    seeded = []
    for n in range(5):
        event = _seed_event(
            db,
            100 + n,
            minutes_ago=0,
            created_at=datetime(2026, 12, 10, 4, 12, 18),
            dedupe_key=f"same-second:{n}",
        )
        db.execute(
            sa.text("UPDATE notifier_events SET created_at = :ts WHERE id = :id"),
            {"ts": second_text, "id": event.id},
        )
        db.commit()
        seeded.append(event)
    db.expire_all()
    stored = db.execute(
        sa.text("SELECT created_at FROM notifier_events WHERE id = :id"),
        {"id": seeded[0].id},
    ).scalar()
    assert str(stored) == second_text

    pages: list[list[int]] = []
    cursor = None
    for _ in range(10):  # bounded: a looping cursor must fail, not hang
        params = {"limit": 2}
        if cursor:
            params["cursor"] = cursor
        body = auth_client.get("/api/notifications/events", params=params).json()
        pages.append([e["id"] for e in body["events"]])
        cursor = body["next_cursor"]
        if cursor is None:
            break
    assert cursor is None
    flat = [event_id for page in pages for event_id in page]
    assert pages == [
        [seeded[-1].id, seeded[-2].id],
        [seeded[-3].id, seeded[-4].id],
        [seeded[-5].id],
    ]
    assert flat == [e.id for e in reversed(seeded)]  # disjoint + complete


def test_list_type_and_entity_filters(auth_client, db):
    _seed_event(db, 1, minutes_ago=5, event_type="price_move_spike", entity_kind="symbol")
    _seed_event(
        db, 2, minutes_ago=4,
        event_type="sector_turn_bullish", entity_kind="sector",
        entity_id="BANKING", symbol=None, sector="BANKING", direction="bullish",
    )
    by_type = auth_client.get(
        "/api/notifications/events", params={"type": "sector_turn_bullish"}
    ).json()
    assert len(by_type["events"]) == 1
    assert by_type["events"][0]["entity_kind"] == "sector"

    by_kind = auth_client.get(
        "/api/notifications/events", params={"entity_kind": "symbol"}
    ).json()
    assert len(by_kind["events"]) == 1
    assert by_kind["events"][0]["event_type"] == "price_move_spike"


def test_ack_marks_read_and_unread_count_drops(auth_client, db):
    first = _seed_event(db, 1, minutes_ago=5)
    second = _seed_event(db, 2, minutes_ago=4)

    before = auth_client.get("/api/notifications/unread-count").json()
    assert before == {"unread": 2, "today_count": 2}

    ack = auth_client.post(f"/api/notifications/events/{first.id}/read")
    assert ack.status_code == 200
    ack_body = ack.json()
    assert ack_body["id"] == first.id
    assert ack_body["read"] is True
    assert ack_body["read_at"]

    # Idempotent: re-ack returns the same read_at.
    again = auth_client.post(f"/api/notifications/events/{first.id}/read").json()
    assert again["read_at"] == ack_body["read_at"]

    after = auth_client.get("/api/notifications/unread-count").json()
    assert after == {"unread": 1, "today_count": 1}

    listed = auth_client.get("/api/notifications/events").json()
    by_id = {e["id"]: e for e in listed["events"]}
    assert by_id[first.id]["read"] is True
    assert by_id[second.id]["read"] is False

    unread_only = auth_client.get(
        "/api/notifications/events", params={"unread_only": True}
    ).json()
    assert [e["id"] for e in unread_only["events"]] == [second.id]

    assert auth_client.post("/api/notifications/events/99999/read").status_code == 404


def test_read_all_up_to_id(auth_client, db):
    seeded = [_seed_event(db, n, minutes_ago=30 - n * 5) for n in range(3)]

    acked = auth_client.post(
        "/api/notifications/events/read-all", json={"up_to_id": seeded[1].id}
    )
    assert acked.status_code == 200
    assert acked.json() == {"acked": 2}

    count = auth_client.get("/api/notifications/unread-count").json()
    assert count["unread"] == 1

    again = auth_client.post("/api/notifications/events/read-all", json={}).json()
    assert again == {"acked": 1}
    assert auth_client.get("/api/notifications/unread-count").json()["unread"] == 0


def test_prefs_defaults_and_put_roundtrip(auth_client):
    defaults = auth_client.get("/api/notifications/prefs")
    assert defaults.status_code == 200
    body = defaults.json()
    assert body["types"]["price_move_spike"]["enabled"] is True
    assert body["types"]["pattern_breakout"]["min_severity"] == "info"
    assert body["cooldown_scale"] == 1.0
    assert body["telegram_chat_ref"] is None

    saved = auth_client.put(
        "/api/notifications/prefs",
        json={
            "types": {
                "pattern_breakout": {"enabled": False, "min_severity": "high", "toast": True},
            },
            "cooldown_scale": 2.5,
            "telegram_chat_ref": "123456789",
        },
    )
    assert saved.status_code == 200
    saved_body = saved.json()
    assert saved_body["types"]["pattern_breakout"] == {
        "enabled": False, "min_severity": "high", "toast": True, "telegram": False,
    }
    assert saved_body["cooldown_scale"] == 2.5
    # Chat ref is returned masked (§3.3), never the raw stored value.
    assert saved_body["telegram_chat_ref"].endswith("6789")
    assert saved_body["telegram_chat_ref"] != "123456789"

    reread = auth_client.get("/api/notifications/prefs").json()
    assert reread["types"]["pattern_breakout"]["enabled"] is False
    assert reread["cooldown_scale"] == 2.5


def test_prefs_put_rejects_unknown_type_and_keys(auth_client):
    unknown_type = auth_client.put(
        "/api/notifications/prefs", json={"types": {"nope_type": {"enabled": True}}}
    )
    assert unknown_type.status_code == 422

    unknown_key = auth_client.put("/api/notifications/prefs", json={"bogus": 1})
    assert unknown_key.status_code == 422

    bad_severity = auth_client.put(
        "/api/notifications/prefs",
        json={"types": {"pattern_breakout": {"min_severity": "urgent"}}},
    )
    assert bad_severity.status_code == 422


def test_disabled_type_hidden_from_feed_and_unread(auth_client, db):
    _seed_event(db, 1, minutes_ago=5)
    _seed_event(db, 2, minutes_ago=4, event_type="pattern_breakout",
                entity_kind="pattern", entity_id="RELIANCE:1D", symbol="RELIANCE")

    saved = auth_client.put(
        "/api/notifications/prefs",
        json={"types": {"pattern_breakout": {"enabled": False}}},
    )
    assert saved.status_code == 200

    count = auth_client.get("/api/notifications/unread-count").json()
    assert count["unread"] == 1

    listed = auth_client.get("/api/notifications/events").json()
    assert [e["event_type"] for e in listed["events"]] == ["price_move_spike"]
    assert listed["unread_count"] == 1


def test_other_users_event_is_invisible(auth_client, db):
    _seed_event(db, 1, minutes_ago=5, user_id=999)
    _seed_event(db, 2, minutes_ago=4)

    listed = auth_client.get("/api/notifications/events").json()
    assert len(listed["events"]) == 1
    assert listed["events"][0]["entity_id"] == "RELIANCE"

    other = db.query(NotifierEvent).filter(NotifierEvent.dedupe_key == "test:1").one()
    assert auth_client.post(f"/api/notifications/events/{other.id}/read").status_code == 404


def test_catalog_lists_taxonomy_types(auth_client):
    response = auth_client.get("/api/notifications/catalog")
    assert response.status_code == 200
    types = {entry["id"]: entry for entry in response.json()["types"]}
    assert "pattern_breakout" in types
    assert "sector_turn_bullish" in types
    for entry in types.values():
        assert entry["label"]
        assert "default_enabled" in entry
        assert entry["default_severity"] in ("info", "warning", "high", "critical")


def test_prefs_put_nested_nulls_are_no_change(auth_client, db):
    from db.models import UserSavedConfig

    # Seed a non-default floor so "preserved" is distinguishable from "default".
    seeded = auth_client.put(
        "/api/notifications/prefs",
        json={"types": {"pattern_failed": {"min_severity": "high"}}},
    )
    assert seeded.status_code == 200
    before = auth_client.get("/api/notifications/prefs").json()["types"]["pattern_failed"]
    assert before["min_severity"] == "high"
    assert all(value is not None for value in before.values())

    saved = auth_client.put(
        "/api/notifications/prefs",
        json={
            "types": {
                "pattern_failed": {
                    "enabled": None,
                    "min_severity": None,
                    "toast": None,
                    "telegram": None,
                }
            }
        },
    )
    assert saved.status_code == 200
    assert saved.json()["types"]["pattern_failed"] == before

    reread = auth_client.get("/api/notifications/prefs").json()
    assert reread["types"]["pattern_failed"] == before

    db.expire_all()
    row = (
        db.query(UserSavedConfig)
        .filter(
            UserSavedConfig.user_id == 1,
            UserSavedConfig.scope == "notifier.prefs",
            UserSavedConfig.name == "",
        )
        .one()
    )
    stored = row.config["types"]["pattern_failed"]
    assert stored == before
    assert all(value is not None for value in stored.values())

    # Partial null: explicit False/"info" still apply, nulls preserve.
    partial = auth_client.put(
        "/api/notifications/prefs",
        json={
            "types": {
                "pattern_failed": {"enabled": None, "min_severity": "info", "toast": False}
            }
        },
    )
    assert partial.status_code == 200
    partial_body = partial.json()["types"]["pattern_failed"]
    assert partial_body["toast"] is False
    assert partial_body["min_severity"] == "info"
    assert partial_body["enabled"] == before["enabled"]
    assert partial_body["telegram"] == before["telegram"]

    assert (
        auth_client.get("/api/notifications/prefs").json()["types"]["pattern_failed"]
        == partial_body
    )

    # Empty nested pref remains a no-op.
    noop = auth_client.put(
        "/api/notifications/prefs", json={"types": {"pattern_failed": {}}}
    )
    assert noop.status_code == 200
    assert noop.json()["types"]["pattern_failed"] == partial_body


def test_api_occurred_at_ist_wallclock_preserved_after_sqlite_reload(auth_client, db):
    # occurred_at is stored IST-aware (detectors/service _now_ist) but SQLite
    # strips tzinfo, so the reloaded value is naive IST wallclock. It must be
    # re-anchored to IST, not UTC (which would shift it +5:30 after reload).
    _seed_event(
        db,
        1,
        minutes_ago=5,
        occurred_at=datetime(2026, 1, 15, 10, 2, 17, tzinfo=config.IST),
        # created_at is stored naive UTC (TimestampMixin func.now()).
        created_at=datetime(2026, 1, 15, 4, 32, 17),
    )
    db.expire_all()  # force reload from SQLite storage (tz stripped)

    listed = auth_client.get("/api/notifications/events").json()
    assert len(listed["events"]) == 1
    event = listed["events"][0]
    assert event["occurred_at"] == "2026-01-15T10:02:17+05:30"
    # Same output string, different anchor: 04:32:17 naive UTC -> 10:02:17 IST.
    assert event["created_at"] == "2026-01-15T10:02:17+05:30"


def test_to_dict_occurred_at_naive_is_ist_created_at_naive_is_utc():
    event = NotifierEvent(
        event_type="price_move_spike",
        entity_kind="symbol",
        entity_id="RELIANCE",
        symbol="RELIANCE",
        severity="warning",
        title="tz anchor pin",
        payload_json=json.dumps({"move_pct": 3.5}),
        dedupe_key="test:tz-anchor",
        # Naive values as reloaded from SQLite: occurred_at keeps the IST
        # wallclock, created_at/updated_at keep the UTC wallclock.
        occurred_at=datetime(2026, 1, 15, 10, 2, 17),
        created_at=datetime(2026, 1, 15, 4, 32, 17),
        updated_at=datetime(2026, 1, 15, 4, 32, 17),
    )

    data = event.to_dict()

    # IST-naive occurred_at: wallclock preserved (a UTC anchor would give
    # 15:32:17+05:30). UTC-naive created/updated: converted +5:30 (an IST
    # anchor would give 04:32:17+05:30). Same string, different anchors.
    assert data["occurred_at"] == "2026-01-15T10:02:17+05:30"
    assert data["created_at"] == "2026-01-15T10:02:17+05:30"
    assert data["updated_at"] == "2026-01-15T10:02:17+05:30"
