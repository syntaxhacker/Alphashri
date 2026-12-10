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


# --------------------------------------------------------------------------- #
# Watchlist (W2): GET/PUT /api/notifications/watchlist + prefs exemption.
# The India/USA universe loaders are monkeypatched so tests never depend on
# the instruments table/file or a live TV snapshot of the running machine.
# --------------------------------------------------------------------------- #

WATCHLIST_URL = "/api/notifications/watchlist"


@pytest.fixture
def watch_universe(monkeypatch):
    from api.notifier import router as notifier_router

    monkeypatch.setattr(
        notifier_router,
        "_india_universe_symbols",
        lambda: {"RELIANCE", "TCS", "INFY"},
    )


@pytest.fixture
def watch_usa_universe(monkeypatch):
    from api.notifier import router as notifier_router

    monkeypatch.setattr(
        notifier_router,
        "_usa_universe_symbols",
        lambda: {"AAPL", "NVDA", "BRKB"},
    )


def _watch_alert(alert_id="alert-1", kind="price_above", params=None, **overrides):
    alert = {
        "id": alert_id,
        "kind": kind,
        "enabled": True,
        "cooldown_sec": None,
        "severity_floor": None,
        "telegram": False,
        "params": {"threshold": 2500.0, "hysteresis_pct": 0} if params is None else params,
    }
    alert.update(overrides)
    return alert


def _watch_item(symbol="RELIANCE", item_id="item-1", alerts=None, **overrides):
    item = {
        "id": item_id,
        "symbol": symbol,
        "market": "india",
        "alerts": [_watch_alert()] if alerts is None else alerts,
    }
    item.update(overrides)
    return item


def test_watchlist_unauth_requests_return_401(anon_client):
    assert anon_client.get(WATCHLIST_URL).status_code == 401
    put = anon_client.put(WATCHLIST_URL, json={"items": [_watch_item()]})
    assert put.status_code == 401


def test_watchlist_empty_default_get(auth_client):
    response = auth_client.get(WATCHLIST_URL)
    assert response.status_code == 200
    body = response.json()
    assert body["items"] == []
    assert body["revision"] is None
    assert body["base_revision"] is None


def test_watchlist_put_roundtrip_and_revision_bump(auth_client, watch_universe):
    item = _watch_item()
    saved = auth_client.put(WATCHLIST_URL, json={"items": [item]})
    assert saved.status_code == 200
    saved_body = saved.json()
    assert saved_body["items"] == [item]
    assert saved_body["revision"]
    assert saved_body["base_revision"] == saved_body["revision"]

    reread = auth_client.get(WATCHLIST_URL).json()
    assert reread["items"] == [item]
    assert reread["revision"] == saved_body["revision"]

    # A second write in the same second still advances the µs revision.
    second_item = _watch_item(alerts=[_watch_alert(params={"threshold": 2600.0, "hysteresis_pct": 0})])
    second = auth_client.put(WATCHLIST_URL, json={"items": [second_item]})
    assert second.status_code == 200
    assert second.json()["revision"] != saved_body["revision"]
    assert auth_client.get(WATCHLIST_URL).json()["items"] == [second_item]


def test_watchlist_base_revision_mismatch_returns_409(auth_client, watch_universe):
    saved = auth_client.put(WATCHLIST_URL, json={"items": [_watch_item()]})
    revision = saved.json()["revision"]

    # Correct base_revision is accepted.
    ok = auth_client.put(WATCHLIST_URL, json={"items": [_watch_item()], "base_revision": revision})
    assert ok.status_code == 200
    new_revision = ok.json()["revision"]
    assert new_revision != revision

    # The now-stale revision (and any bogus one) conflicts with the current.
    for stale in (revision, "2000-01-01T00:00:00+00:00"):
        conflict = auth_client.put(
            WATCHLIST_URL, json={"items": [_watch_item()], "base_revision": stale}
        )
        assert conflict.status_code == 409
        body = conflict.json()
        assert body["detail"] == "watchlist_conflict"
        assert body["revision"] == new_revision
        assert body["base_revision"] == new_revision


def test_watchlist_base_revision_without_row_returns_409(auth_client, watch_universe):
    conflict = auth_client.put(
        WATCHLIST_URL,
        json={"items": [_watch_item()], "base_revision": "2026-01-01T00:00:00+00:00"},
    )
    assert conflict.status_code == 409
    assert conflict.json()["detail"] == "watchlist_conflict"
    assert conflict.json()["revision"] is None


def test_watchlist_absent_revision_overwrites(auth_client, watch_universe):
    assert auth_client.put(WATCHLIST_URL, json={"items": [_watch_item()]}).status_code == 200
    replacement = _watch_item(symbol="TCS", item_id="item-2", alerts=[])
    saved = auth_client.put(WATCHLIST_URL, json={"items": [replacement]})
    assert saved.status_code == 200
    assert auth_client.get(WATCHLIST_URL).json()["items"] == [replacement]


def test_watchlist_unknown_symbol_422(auth_client, watch_universe):
    response = auth_client.put(WATCHLIST_URL, json={"items": [_watch_item(symbol="NOPEXYZ")]})
    assert response.status_code == 422
    body = response.json()
    assert body["detail"] == "unknown_symbol"
    assert body["symbol"] == "NOPEXYZ"


def test_watchlist_instruments_unavailable_503(auth_client, monkeypatch):
    from api.notifier import router as notifier_router

    monkeypatch.setattr(notifier_router, "_india_universe_symbols", lambda: None)
    response = auth_client.put(WATCHLIST_URL, json={"items": [_watch_item()]})
    assert response.status_code == 503
    assert response.json()["detail"] == "instruments_unavailable"


def test_watchlist_caps_and_shape_rejected_via_schema(auth_client, watch_universe):
    too_many_items = [
        _watch_item(symbol="RELIANCE", item_id=f"item-{n}") for n in range(101)
    ]
    assert auth_client.put(WATCHLIST_URL, json={"items": too_many_items}).status_code == 422

    too_many_alerts = _watch_item(
        alerts=[
            _watch_alert(alert_id=f"a-{n}", params={"threshold": 1000.0 + n, "hysteresis_pct": 0})
            for n in range(11)
        ]
    )
    assert auth_client.put(WATCHLIST_URL, json={"items": [too_many_alerts]}).status_code == 422

    # extra="forbid" at every level.
    assert auth_client.put(WATCHLIST_URL, json={"items": [], "bogus": 1}).status_code == 422
    assert (
        auth_client.put(WATCHLIST_URL, json={"items": [_watch_item(bogus=1)]}).status_code == 422
    )
    assert (
        auth_client.put(
            WATCHLIST_URL, json={"items": [_watch_item(alerts=[_watch_alert(bogus=1)])]}
        ).status_code
        == 422
    )


def test_watchlist_semantic_validation_codes(auth_client, watch_universe):
    duplicate_symbol = auth_client.put(
        WATCHLIST_URL,
        json={"items": [_watch_item(), _watch_item(item_id="item-2")]},
    )
    assert duplicate_symbol.status_code == 422
    assert duplicate_symbol.json()["detail"] == "duplicate_symbol"

    bad_params = auth_client.put(
        WATCHLIST_URL,
        json={"items": [_watch_item(alerts=[_watch_alert(params={"threshold": 0})])]},
    )
    assert bad_params.status_code == 422
    assert bad_params.json()["detail"] == "invalid_alert_params"

    unknown_kind = auth_client.put(
        WATCHLIST_URL,
        json={"items": [_watch_item(alerts=[_watch_alert(kind="rsi_cross", params={})])]},
    )
    assert unknown_kind.status_code == 422
    assert unknown_kind.json()["detail"] == "unknown_alert_kind"

    # sma_cross intraday is admitted since Phase B (V850): SMA computed
    # from completed intraday candles, any period 2..200.
    sma_intraday = auth_client.put(
        WATCHLIST_URL,
        json={
            "items": [
                _watch_item(
                    alerts=[
                        _watch_alert(
                            kind="sma_cross",
                            params={"period": 9, "timeframe": "5m", "direction": "above"},
                        )
                    ]
                )
            ]
        },
    )
    assert sma_intraday.status_code == 200

    sma_daily = auth_client.put(
        WATCHLIST_URL,
        json={
            "items": [
                _watch_item(
                    alerts=[
                        _watch_alert(
                            kind="sma_cross",
                            params={"period": 20, "timeframe": "1D", "direction": "above"},
                        )
                    ]
                )
            ]
        },
    )
    assert sma_daily.status_code == 200

    unsupported = auth_client.put(
        WATCHLIST_URL, json={"items": [_watch_item(market="mars")]}
    )
    assert unsupported.status_code == 422
    assert unsupported.json()["detail"] == "unsupported_market"


def test_watchlist_usa_unknown_symbol_422(auth_client, watch_usa_universe):
    response = auth_client.put(
        WATCHLIST_URL,
        json={"items": [_watch_item(symbol="BOGUSXYZ", market="usa", alerts=[])]},
    )
    assert response.status_code == 422
    body = response.json()
    assert body["detail"] == "unknown_symbol"
    assert body["symbol"] == "BOGUSXYZ"


def test_watchlist_usa_brk_b_accepted_and_stored_normalized(auth_client, watch_usa_universe):
    # Snapshot rows carry BRKB (tv_name_to_symbol deletes the dot), so the
    # candidate is membership-tested and stored under that normalized key.
    item = _watch_item(symbol="BRK.B", market="usa", alerts=[])
    saved = auth_client.put(WATCHLIST_URL, json={"items": [item]})
    assert saved.status_code == 200
    stored = auth_client.get(WATCHLIST_URL).json()["items"]
    assert len(stored) == 1
    assert stored[0]["symbol"] == "BRKB"
    assert stored[0]["market"] == "usa"


def test_watchlist_usa_us_alias_accepted(auth_client, watch_usa_universe):
    item = _watch_item(symbol="NVDA", market="us", alerts=[])
    saved = auth_client.put(WATCHLIST_URL, json={"items": [item]})
    assert saved.status_code == 200
    stored = auth_client.get(WATCHLIST_URL).json()["items"]
    assert len(stored) == 1
    assert stored[0]["symbol"] == "NVDA"
    assert stored[0]["market"] == "usa"


def test_watchlist_usa_universe_none_503(auth_client, monkeypatch):
    from api.notifier import router as notifier_router

    monkeypatch.setattr(notifier_router, "_usa_universe_symbols", lambda: None)
    response = auth_client.put(
        WATCHLIST_URL,
        json={"items": [_watch_item(symbol="AAPL", market="usa", alerts=[])]},
    )
    assert response.status_code == 503
    assert response.json()["detail"] == "instruments_unavailable"
    assert auth_client.get(WATCHLIST_URL).json()["items"] == []


def test_watchlist_usa_universe_raises_503(auth_client, monkeypatch):
    from api.notifier import router as notifier_router

    def _boom():
        raise RuntimeError("snapshot unavailable")

    monkeypatch.setattr(notifier_router, "_usa_universe_symbols", _boom)
    response = auth_client.put(
        WATCHLIST_URL,
        json={"items": [_watch_item(symbol="AAPL", market="usa", alerts=[])]},
    )
    assert response.status_code == 503
    assert response.json()["detail"] == "instruments_unavailable"


def test_usa_universe_symbols_reads_us_snapshot_rows(monkeypatch):
    from api.market_screen import snapshot as snapshot_mod
    from api.market_screen.snapshot import MAX_LIMIT
    from api.notifier import router as notifier_router

    calls = []

    def fake_build_snapshot(*args):
        calls.append(args)
        return {
            "rows": [
                {"symbol": "aapl"},
                {"symbol": "BRKB"},
                {"symbol": ""},
                {"name": "no-symbol-key"},
                "junk-row",
            ]
        }

    monkeypatch.setattr(snapshot_mod, "build_snapshot", fake_build_snapshot)
    assert notifier_router._usa_universe_symbols() == {"AAPL", "BRKB"}
    assert calls == [("us", MAX_LIMIT, False, None)]


def test_usa_universe_symbols_swallows_snapshot_error(monkeypatch):
    from api.market_screen import snapshot as snapshot_mod
    from api.notifier import router as notifier_router

    def _boom(*args):
        raise RuntimeError("tv scan down")

    monkeypatch.setattr(snapshot_mod, "build_snapshot", _boom)
    assert notifier_router._usa_universe_symbols() is None


def test_watchlist_unsupported_market_eu_before_universe_load(auth_client, monkeypatch):
    from api.notifier import router as notifier_router

    calls = []

    def _record(name, symbols):
        def _loader():
            calls.append(name)
            return symbols

        return _loader

    monkeypatch.setattr(
        notifier_router, "_india_universe_symbols", _record("india", {"RELIANCE"})
    )
    monkeypatch.setattr(
        notifier_router, "_usa_universe_symbols", _record("usa", {"AAPL"})
    )
    response = auth_client.put(
        WATCHLIST_URL,
        json={"items": [_watch_item(symbol="AAPL", market="eu", alerts=[])]},
    )
    assert response.status_code == 422
    body = response.json()
    assert body["detail"] == "unsupported_market"
    assert body["market"] == "eu"
    assert calls == []


def test_watchlist_validation_order_unknown_duplicate_unsupported(auth_client, watch_universe):
    # BACKEND §3.2 global phases: unknown (2) before duplicate (3) before
    # unsupported_market (4), regardless of item position.
    unknown_first = auth_client.put(
        WATCHLIST_URL,
        json={
            "items": [
                _watch_item(symbol="RELIANCE", item_id="item-1", alerts=[]),
                _watch_item(symbol="RELIANCE", item_id="item-2", alerts=[]),
                _watch_item(symbol="NOPEXYZ", item_id="item-3", alerts=[]),
            ]
        },
    )
    assert unknown_first.status_code == 422
    assert unknown_first.json()["detail"] == "unknown_symbol"
    assert unknown_first.json()["symbol"] == "NOPEXYZ"

    duplicate_before_unsupported = auth_client.put(
        WATCHLIST_URL,
        json={
            "items": [
                _watch_item(symbol="AAPL", item_id="item-1", market="eu", alerts=[]),
                _watch_item(symbol="RELIANCE", item_id="item-2", alerts=[]),
                _watch_item(symbol="RELIANCE", item_id="item-3", alerts=[]),
            ]
        },
    )
    assert duplicate_before_unsupported.status_code == 422
    assert duplicate_before_unsupported.json()["detail"] == "duplicate_symbol"

    unsupported_before_kind = auth_client.put(
        WATCHLIST_URL,
        json={
            "items": [
                _watch_item(alerts=[_watch_alert(kind="rsi_cross", params={})]),
                _watch_item(symbol="AAPL", item_id="item-2", market="eu", alerts=[]),
            ]
        },
    )
    assert unsupported_before_kind.status_code == 422
    assert unsupported_before_kind.json()["detail"] == "unsupported_market"

    unknown_before_unsupported = auth_client.put(
        WATCHLIST_URL,
        json={
            "items": [
                _watch_item(symbol="AAPL", item_id="item-1", market="eu", alerts=[]),
                _watch_item(symbol="NOPEXYZ", item_id="item-2", alerts=[]),
            ]
        },
    )
    assert unknown_before_unsupported.status_code == 422
    assert unknown_before_unsupported.json()["detail"] == "unknown_symbol"


def test_watchlist_validation_order_kind_params_before_duplicate_alert(auth_client, watch_universe):
    # kind/params (phase 5) beats duplicate_alert (phase 6), even when the
    # duplicate pair sits on earlier alerts of the same item.
    unknown_kind = auth_client.put(
        WATCHLIST_URL,
        json={
            "items": [
                _watch_item(
                    alerts=[
                        _watch_alert(alert_id="a-1"),
                        _watch_alert(alert_id="a-2"),
                        _watch_alert(alert_id="a-3", kind="rsi_cross", params={}),
                    ]
                )
            ]
        },
    )
    assert unknown_kind.status_code == 422
    assert unknown_kind.json()["detail"] == "unknown_alert_kind"

    # An invalid sma_cross on item 1 (1D period outside {20,50,200}) is no
    # longer masked by item 2's unknown kind (sma params validate in the
    # phase-5 loop, in order).
    sma_first = auth_client.put(
        WATCHLIST_URL,
        json={
            "items": [
                _watch_item(
                    alerts=[
                        _watch_alert(
                            alert_id="sma-1",
                            kind="sma_cross",
                            params={"period": 30, "timeframe": "1D", "direction": "above"},
                        )
                    ]
                ),
                _watch_item(
                    symbol="TCS",
                    item_id="item-2",
                    alerts=[_watch_alert(alert_id="bad-1", kind="rsi_cross", params={})],
                ),
            ]
        },
    )
    assert sma_first.status_code == 422
    body = sma_first.json()
    assert body["detail"] == "invalid_alert_params"
    assert body["alert_id"] == "sma-1"


def test_watchlist_validation_order_duplicate_alert_before_too_many(auth_client, monkeypatch):
    from api.notifier import router as notifier_router

    monkeypatch.setattr(
        notifier_router,
        "_india_universe_symbols",
        lambda: {f"SYM{n}" for n in range(22)},
    )
    items = []
    seq = 0
    for n in range(20):
        alerts = []
        for _ in range(10):
            alerts.append(
                _watch_alert(
                    alert_id=f"a-{seq}", params={"threshold": 1000.0 + seq, "hysteresis_pct": 0}
                )
            )
            seq += 1
        items.append(_watch_item(symbol=f"SYM{n}", item_id=f"item-{n}", alerts=alerts))
    # 201st alert crosses the total cap here; the duplicate pair in the next
    # item must still win because too_many_alerts is the last phase.
    items.append(
        _watch_item(
            symbol="SYM20",
            item_id="item-20",
            alerts=[
                _watch_alert(
                    alert_id=f"a-{seq}", params={"threshold": 1000.0 + seq, "hysteresis_pct": 0}
                )
            ],
        )
    )
    dup_params = {"threshold": 9999.0, "hysteresis_pct": 0}
    items.append(
        _watch_item(
            symbol="SYM21",
            item_id="item-21",
            alerts=[
                _watch_alert(alert_id="dup-1", params=dict(dup_params)),
                _watch_alert(alert_id="dup-2", params=dict(dup_params)),
            ],
        )
    )
    response = auth_client.put(WATCHLIST_URL, json={"items": items})
    assert response.status_code == 422
    body = response.json()
    assert body["detail"] == "duplicate_alert"
    assert body["alert_id"] == "dup-2"


def test_watchlist_sma_period_restricted_to_snapshot_fields(auth_client, watch_universe):
    for period in (30, 2):
        rejected = auth_client.put(
            WATCHLIST_URL,
            json={
                "items": [
                    _watch_item(
                        alerts=[
                            _watch_alert(
                                kind="sma_cross",
                                params={"period": period, "timeframe": "1D", "direction": "above"},
                            )
                        ]
                    )
                ]
            },
        )
        assert rejected.status_code == 422
        assert rejected.json()["detail"] == "invalid_alert_params"

    for period in (50, 200):
        accepted = auth_client.put(
            WATCHLIST_URL,
            json={
                "items": [
                    _watch_item(
                        alerts=[
                            _watch_alert(
                                kind="sma_cross",
                                params={"period": period, "timeframe": "1D", "direction": "above"},
                            )
                        ]
                    )
                ]
            },
        )
        assert accepted.status_code == 200
        stored = auth_client.get(WATCHLIST_URL).json()["items"]
        assert stored[0]["alerts"][0]["params"]["period"] == period


def test_watchlist_config_too_large_rechecked_after_canonicalisation(
    auth_client, watch_universe, monkeypatch
):
    from api.notifier import watch_rules

    # At the caps (100 items x 2 pct alerts, max-length ids/symbol, empty
    # params) the measured sizes are pre 42511 -> canonical 50111 bytes:
    # defaults alone cannot cross 64 KB under current caps, so the
    # post-canonical branch is pinned via a byte fn that only trips on the
    # default-filled (canonical) payload shape.
    max_items = [
        _watch_item(
            symbol=(f"SYM{n:03d}" + "X" * 26)[:32],
            item_id=(f"item-{n:03d}" + "i" * 31)[:36],
            alerts=[
                _watch_alert(
                    alert_id=(f"a{n:03d}-0" + "a" * 31)[:36], kind="pct_move_5m", params={}
                ),
                _watch_alert(
                    alert_id=(f"a{n:03d}-1" + "a" * 31)[:36], kind="pct_move_day", params={}
                ),
            ],
        )
        for n in range(100)
    ]
    cap = watch_rules.WATCHLIST_MAX_BYTES
    pre = watch_rules.watchlist_payload_bytes({"items": max_items})
    canonical = watch_rules.validate_watchlist_payload({"items": max_items}).model_dump()
    post = watch_rules.watchlist_payload_bytes(canonical)
    assert pre < cap
    assert post < cap
    assert post > pre

    real_bytes = watch_rules.watchlist_payload_bytes

    def fake_bytes(payload):
        filled = any(
            "threshold_pct" in alert.get("params", {})
            for item in payload.get("items", [])
            for alert in item.get("alerts", [])
        )
        return cap + 1 if filled else real_bytes(payload)

    monkeypatch.setattr(watch_rules, "watchlist_payload_bytes", fake_bytes)
    response = auth_client.put(
        WATCHLIST_URL,
        json={"items": [_watch_item(alerts=[_watch_alert(kind="pct_move_5m", params={})])]},
    )
    assert response.status_code == 422
    body = response.json()
    assert body["detail"] == "config_too_large"
    assert body["max_bytes"] == cap
    assert auth_client.get(WATCHLIST_URL).json()["items"] == []


def test_watchlist_bulk_100_items_one_1m_alert_each_under_byte_cap(
    auth_client, monkeypatch
):
    from api.notifier import router as notifier_router
    from api.notifier.watch_rules import watchlist_payload_bytes

    symbols = {f"BULK{n:03d}" for n in range(100)}
    monkeypatch.setattr(notifier_router, "_india_universe_symbols", lambda: symbols)
    items = [
        _watch_item(
            symbol=f"BULK{n:03d}",
            item_id=f"item-{n:03d}",
            alerts=[
                _watch_alert(
                    alert_id=f"a{n:03d}",
                    kind="pct_move_1m",
                    params={"threshold_pct": 0.5, "direction": "any"},
                )
            ],
        )
        for n in range(100)
    ]
    assert watchlist_payload_bytes({"items": items}) < 64 * 1024
    response = auth_client.put(WATCHLIST_URL, json={"items": items})
    assert response.status_code == 200
    stored = auth_client.get(WATCHLIST_URL).json()["items"]
    assert len(stored) == 100
    assert stored[0]["alerts"][0]["kind"] == "pct_move_1m"
    assert stored[0]["alerts"][0]["params"] == {"threshold_pct": 0.5, "direction": "any"}


def test_watchlist_bulk_101_items_rejected_422(auth_client, monkeypatch):
    from api.notifier import router as notifier_router

    symbols = {f"BULK{n:03d}" for n in range(101)}
    monkeypatch.setattr(notifier_router, "_india_universe_symbols", lambda: symbols)
    items = [
        _watch_item(
            symbol=f"BULK{n:03d}",
            item_id=f"item-{n:03d}",
            alerts=[
                _watch_alert(
                    alert_id=f"a{n:03d}",
                    kind="pct_move_1m",
                    params={"threshold_pct": 0.5, "direction": "any"},
                )
            ],
        )
        for n in range(101)
    ]
    assert auth_client.put(WATCHLIST_URL, json={"items": items}).status_code == 422


def test_watchlist_get_version_mismatch_and_non_dict_config_return_empty_with_revision(
    auth_client, db
):
    from db.models import UserSavedConfig

    row = UserSavedConfig(
        user_id=1,
        scope="notifier.watchlist",
        name="",
        config={"items": [_watch_item()]},
        version=99,
        updated_at=datetime(2026, 1, 2, 3, 4, 5),
    )
    db.add(row)
    db.commit()
    db.refresh(row)

    body = auth_client.get(WATCHLIST_URL).json()
    assert body["items"] == []
    assert body["revision"] is not None
    assert body["base_revision"] == body["revision"]
    # The row's stored updated_at (DB default may override the seed value).
    assert body["revision"].startswith(row.updated_at.strftime("%Y-%m-%dT%H:%M:%S"))

    row.version = 1
    row.config = ["not-a-dict"]
    db.commit()
    db.expire_all()

    body = auth_client.get(WATCHLIST_URL).json()
    assert body["items"] == []
    assert body["revision"] is not None
    assert body["base_revision"] == body["revision"]


def test_watchlist_other_user_isolation(auth_client, db, watch_universe):
    from db.models import User

    item_a = _watch_item()
    assert auth_client.put(WATCHLIST_URL, json={"items": [item_a]}).status_code == 200
    own_event = _seed_event(db, 1, minutes_ago=5, user_id=1)

    user_b = User(
        email="watch-b@example.com",
        hashed_password="hashed",
        display_name="User B",
        is_active=True,
        id=2,
    )
    db.add(user_b)
    db.commit()

    app.dependency_overrides[get_current_user] = lambda: user_b
    try:
        assert auth_client.get(WATCHLIST_URL).json()["items"] == []
        listed_b = auth_client.get("/api/notifications/events").json()
        assert all(e["id"] != own_event.id for e in listed_b["events"])
        assert auth_client.get("/api/notifications/unread-count").json()["unread"] == 0
        # B's PUT never touches A's blob.
        item_b = _watch_item(symbol="TCS", item_id="item-b", alerts=[])
        assert auth_client.put(WATCHLIST_URL, json={"items": [item_b]}).status_code == 200
    finally:
        user_a = db.query(User).filter(User.id == 1).one()
        app.dependency_overrides[get_current_user] = lambda: user_a

    assert auth_client.get(WATCHLIST_URL).json()["items"] == [item_a]


def test_user_scoped_event_exempt_from_prefs_filter(auth_client, db):
    # Disabled-type GLOBAL row stays hidden; a user-scoped row of the same
    # type (explicit opt-in, BACKEND §2.6) stays visible in list + unread.
    global_event = _seed_event(db, 1, minutes_ago=5)
    user_event = _seed_event(db, 2, minutes_ago=4, user_id=1)

    saved = auth_client.put(
        "/api/notifications/prefs",
        json={"types": {"price_move_spike": {"enabled": False}}},
    )
    assert saved.status_code == 200

    listed = auth_client.get("/api/notifications/events").json()
    listed_ids = [e["id"] for e in listed["events"]]
    assert user_event.id in listed_ids
    assert global_event.id not in listed_ids
    assert listed["unread_count"] == 1
    assert auth_client.get("/api/notifications/unread-count").json()["unread"] == 1

    # Severity-floor clause exempts user-scoped rows the same way.
    floored = auth_client.put(
        "/api/notifications/prefs",
        json={"types": {"price_move_spike": {"enabled": True, "min_severity": "critical"}}},
    )
    assert floored.status_code == 200
    listed = auth_client.get("/api/notifications/events").json()
    listed_ids = [e["id"] for e in listed["events"]]
    assert user_event.id in listed_ids  # warning-severity user row still visible
    assert global_event.id not in listed_ids
    assert auth_client.get("/api/notifications/unread-count").json()["unread"] == 1


def test_usa_universe_symbols_evil_symbol_str_returns_none(monkeypatch):
    # V809/D-USAV-1: no exception may escape the seam, including from the
    # post-import extraction block (row["symbol"] str()/upper()).
    from api.market_screen import snapshot as snapshot_mod
    from api.notifier import router as notifier_router

    class EvilStr:
        def __str__(self):
            raise RuntimeError("evil str")

        __repr__ = __str__

    def fake_build_snapshot(*args):
        return {"rows": [{"symbol": "AAPL"}, {"symbol": EvilStr()}]}

    monkeypatch.setattr(snapshot_mod, "build_snapshot", fake_build_snapshot)
    assert notifier_router._usa_universe_symbols() is None


def test_usa_universe_symbols_normal_rows_still_return_set(monkeypatch):
    from api.market_screen import snapshot as snapshot_mod
    from api.notifier import router as notifier_router

    def fake_build_snapshot(*args):
        return {"rows": [{"symbol": "aapl"}, {"symbol": "BRKB"}]}

    monkeypatch.setattr(snapshot_mod, "build_snapshot", fake_build_snapshot)
    assert notifier_router._usa_universe_symbols() == {"AAPL", "BRKB"}


def test_usa_universe_symbols_memoizes_success_per_loader(monkeypatch):
    from api.market_screen import snapshot as snapshot_mod
    from api.notifier import router as notifier_router

    calls = []

    def fake_build_snapshot(*args):
        calls.append(args)
        return {"rows": [{"symbol": "AAPL"}]}

    monkeypatch.setattr(snapshot_mod, "build_snapshot", fake_build_snapshot)
    assert notifier_router._usa_universe_symbols() == {"AAPL"}
    assert notifier_router._usa_universe_symbols() == {"AAPL"}
    assert len(calls) == 1

    def _boom(*args):
        calls.append(args)
        raise RuntimeError("tv scan down")

    monkeypatch.setattr(snapshot_mod, "build_snapshot", _boom)
    assert notifier_router._usa_universe_symbols() is None
    assert notifier_router._usa_universe_symbols() is None
    assert len(calls) == 3


def test_india_universe_symbols_memoizes_per_instruments_list(monkeypatch):
    from api import symbols as symbols_mod
    from api.notifier import router as notifier_router

    class CountingList(list):
        iter_count = 0

        def __iter__(self):
            self.iter_count += 1
            return super().__iter__()

    instruments = CountingList(
        [{"trading_symbol": "reliance", "segment": "NSE_EQ"}]
    )
    monkeypatch.setattr(symbols_mod, "_current_instruments", lambda: instruments)
    assert notifier_router._india_universe_symbols() == {"RELIANCE"}
    assert notifier_router._india_universe_symbols() == {"RELIANCE"}
    assert instruments.iter_count == 1

    other = [{"trading_symbol": "TCS", "segment": "NSE_EQ"}]
    monkeypatch.setattr(symbols_mod, "_current_instruments", lambda: other)
    assert notifier_router._india_universe_symbols() == {"TCS"}


def test_watchlist_usa_symbol_key_raises_returns_503(
    auth_client, watch_usa_universe, monkeypatch
):
    # _usa_symbol_key imports api.tv.tv_name_to_symbol locally, so patching
    # that attribute is the seam the PUT branch must fail closed on.
    from api import tv as tv_mod

    def _boom(name):
        raise RuntimeError("tv normalize down")

    monkeypatch.setattr(tv_mod, "tv_name_to_symbol", _boom)
    response = auth_client.put(
        WATCHLIST_URL,
        json={"items": [_watch_item(symbol="AAPL", market="usa", alerts=[])]},
    )
    assert response.status_code == 503
    assert response.json()["detail"] == "instruments_unavailable"
    assert auth_client.get(WATCHLIST_URL).json()["items"] == []


# --------------------------------------------------------------------------- #
# V854 index level alerts: GET/PUT /api/notifications/index-alerts
# --------------------------------------------------------------------------- #
INDEX_ALERTS_URL = "/api/notifications/index-alerts"


def _index_alert(alert_id="idx-alert-1", index="NIFTY", level=25790.0, direction="any", **overrides):
    item = {
        "id": alert_id,
        "index": index,
        "level": level,
        "direction": direction,
        "enabled": True,
        "cooldown_sec": None,
    }
    item.update(overrides)
    return item


def test_index_alerts_unauth_requests_return_401(anon_client):
    assert anon_client.get(INDEX_ALERTS_URL).status_code == 401
    assert anon_client.put(INDEX_ALERTS_URL, json={"items": [_index_alert()]}).status_code == 401


def test_index_alerts_empty_default_get(auth_client):
    body = auth_client.get(INDEX_ALERTS_URL).json()
    assert body["items"] == []
    assert body["revision"] is None
    assert body["base_revision"] is None


def test_index_alerts_put_roundtrip_revision_bump_and_two_levels(auth_client):
    items = [
        _index_alert(alert_id="nifty-25790", level=25790.0),
        _index_alert(alert_id="nifty-25810", level=25810.0),
    ]
    saved = auth_client.put(INDEX_ALERTS_URL, json={"items": items})
    assert saved.status_code == 200
    saved_body = saved.json()
    assert saved_body["items"] == items
    assert saved_body["revision"]
    assert saved_body["base_revision"] == saved_body["revision"]

    reread = auth_client.get(INDEX_ALERTS_URL).json()
    assert reread["items"] == items
    assert reread["revision"] == saved_body["revision"]

    second = auth_client.put(INDEX_ALERTS_URL, json={"items": items[:1]})
    assert second.status_code == 200
    assert second.json()["revision"] != saved_body["revision"]


def test_index_alerts_stale_base_revision_returns_409(auth_client):
    saved = auth_client.put(INDEX_ALERTS_URL, json={"items": [_index_alert()]})
    revision = saved.json()["revision"]
    ok = auth_client.put(
        INDEX_ALERTS_URL, json={"items": [_index_alert()], "base_revision": revision}
    )
    assert ok.status_code == 200
    new_revision = ok.json()["revision"]
    assert new_revision != revision
    for stale in (revision, "2000-01-01T00:00:00+00:00"):
        conflict = auth_client.put(
            INDEX_ALERTS_URL, json={"items": [_index_alert()], "base_revision": stale}
        )
        assert conflict.status_code == 409
        body = conflict.json()
        assert body["detail"] == "index_alerts_conflict"
        assert body["revision"] == new_revision
        assert body["base_revision"] == new_revision


def test_index_alerts_base_revision_without_row_returns_409(auth_client):
    conflict = auth_client.put(
        INDEX_ALERTS_URL,
        json={"items": [_index_alert()], "base_revision": "2026-01-01T00:00:00+00:00"},
    )
    assert conflict.status_code == 409
    body = conflict.json()
    assert body["detail"] == "index_alerts_conflict"
    assert body["revision"] is None
    assert body["base_revision"] is None


def test_index_alerts_invalid_index_and_level_422(auth_client):
    bad_index = auth_client.put(
        INDEX_ALERTS_URL, json={"items": [_index_alert(index="SENSEX")]}
    )
    assert bad_index.status_code == 422
    assert bad_index.json()["detail"] == "unsupported_index"

    for bad_level in (0, -5.0):
        bad = auth_client.put(
            INDEX_ALERTS_URL, json={"items": [_index_alert(level=bad_level)]}
        )
        assert bad.status_code == 422
        assert bad.json()["detail"] == "invalid_level"


def test_index_alerts_duplicate_and_too_many_422(auth_client):
    duplicate = auth_client.put(
        INDEX_ALERTS_URL,
        json={"items": [_index_alert(alert_id="a-1"), _index_alert(alert_id="a-2")]},
    )
    assert duplicate.status_code == 422
    assert duplicate.json()["detail"] == "duplicate_alert"

    too_many = [
        _index_alert(alert_id=f"a-{n}", level=25000.0 + n) for n in range(21)
    ]
    response = auth_client.put(INDEX_ALERTS_URL, json={"items": too_many})
    assert response.status_code == 422
    assert response.json()["detail"] == "too_many_alerts"


def test_index_alerts_other_user_isolation(auth_client, db):
    from db.models import User

    item_a = _index_alert()
    assert auth_client.put(INDEX_ALERTS_URL, json={"items": [item_a]}).status_code == 200

    user_b = User(
        email="idxlevel-b@example.com",
        hashed_password="hashed",
        display_name="User B",
        is_active=True,
        id=2,
    )
    db.add(user_b)
    db.commit()

    app.dependency_overrides[get_current_user] = lambda: user_b
    try:
        assert auth_client.get(INDEX_ALERTS_URL).json()["items"] == []
        item_b = _index_alert(alert_id="b-1", index="BANKNIFTY", level=51000.0)
        assert auth_client.put(INDEX_ALERTS_URL, json={"items": [item_b]}).status_code == 200
    finally:
        user_a = db.query(User).filter(User.id == 1).one()
        app.dependency_overrides[get_current_user] = lambda: user_a

    assert auth_client.get(INDEX_ALERTS_URL).json()["items"] == [item_a]
