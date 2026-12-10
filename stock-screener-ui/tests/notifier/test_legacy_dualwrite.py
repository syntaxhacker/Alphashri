"""Legacy surge dual-write (Phase 1 shadow) tests.

Mirrors ``tests/api/test_notifications_api.py`` (get_current_user override,
market-open pin) but patches ``SessionLocal`` to real in-memory sessions so
the POST -> dual-write -> ``notifier_events`` path runs end to end.
"""

import calendar
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

import config  # noqa: E402
import api.notifier.legacy as legacy  # noqa: E402
from api.auth import get_current_user  # noqa: E402
from api_server_fastapi import app  # noqa: E402
from db.models.notifier import NotifierEvent  # noqa: E402
from db.models.price_surge import PriceSurgeEvent  # noqa: E402

pytestmark = pytest.mark.unit

ENV = "NOTIFIER_SURGE_DUALWRITE"

PAYLOAD = {
    "symbol": "TCS",
    "move_pct": 5.2,
    "direction": "up",
    "price": 3200.5,
    "screener_id": "intraday_5m",
    "screen_label": "Intraday 5m",
}


@pytest.fixture
def session_factory(test_db_engine):
    return sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)


@pytest.fixture
def surge_client(session_factory):
    user = MagicMock()
    user.id = 1
    user.email = "qa@test.com"
    app.dependency_overrides[get_current_user] = lambda: user
    try:
        with patch("api.notifications_api.is_market_open", return_value=True), \
                patch(
                    "api.notifications_api.SessionLocal",
                    side_effect=lambda: session_factory(),
                ), TestClient(app) as client:
            yield client
    finally:
        app.dependency_overrides.clear()


def _notifier_events(session_factory):
    db = session_factory()
    try:
        return db.query(NotifierEvent).order_by(NotifierEvent.id).all()
    finally:
        db.close()


def _legacy_rows(session_factory):
    db = session_factory()
    try:
        return db.query(PriceSurgeEvent).order_by(PriceSurgeEvent.id).all()
    finally:
        db.close()


def _expected_dedupe(row, direction: str) -> str:
    # Same convention as the builder: tz-naive created_at is IST wallclock
    # (SQLite strips tzinfo from the IST-aware ORM default on reload).
    dt = row.created_at
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=config.IST)
    ist = dt.astimezone(config.IST)
    return (
        f"legacy_surge:{row.symbol}:{direction}:"
        f"{ist.date().isoformat()}:{int(ist.timestamp()) // 300}"
    )


# --------------------------------------------------------------------------- #
# Env gate semantics
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize("value", [None, "", "0", "false", "no", "FALSE", " No "])
def test_gate_off_values(monkeypatch, value):
    if value is None:
        monkeypatch.delenv(ENV, raising=False)
    else:
        monkeypatch.setenv(ENV, value)
    assert legacy.is_enabled() is False


@pytest.mark.parametrize("value", ["1", "true", "TRUE", "on", "yes", " Yes "])
def test_gate_on_values(monkeypatch, value):
    monkeypatch.setenv(ENV, value)
    assert legacy.is_enabled() is True


# --------------------------------------------------------------------------- #
# Candidate builder (dict + model shapes, tz convention)
# --------------------------------------------------------------------------- #
def test_candidate_from_dict_to_dict_shape():
    payload_row = {
        "id": 9,
        "symbol": "infy",
        "move_pct": -4.2,
        "direction": "down",
        "price": 1500.0,
        "screener_id": "intraday_10m",
        "screen_label": "10m",
        # to_dict() shape: ISO string, tz-aware IST.
        "created_at": "2026-01-01T20:00:00+05:30",
    }
    cand = legacy.legacy_candidate(payload_row)
    assert cand["event_type"] == "price_surge_legacy"
    assert cand["entity_kind"] == "symbol"
    assert cand["entity_id"] == "INFY"
    assert cand["symbol"] == "INFY"
    assert cand["direction"] == "bearish"
    assert cand["severity"] == "warning"
    assert cand["user_id"] is None
    bucket = int(datetime(2026, 1, 1, 20, 0, tzinfo=config.IST).timestamp()) // 300
    assert cand["dedupe_key"] == f"legacy_surge:INFY:bearish:2026-01-01:{bucket}"
    assert cand["payload"]["legacy_id"] == 9
    assert cand["payload"]["legacy_direction"] == "down"
    assert cand["payload"]["move_pct"] == -4.2
    assert cand["payload"]["price"] == 1500.0
    assert cand["payload"]["screener_id"] == "intraday_10m"
    assert cand["payload"]["screen_label"] == "10m"


def test_candidate_tz_naive_created_at_is_ist():
    row = {
        "id": 3,
        "symbol": "TCS",
        "move_pct": 5.0,
        "direction": "up",
        "price": None,
        "screener_id": "s1",
        "screen_label": "L1",
        "created_at": datetime(2026, 1, 1, 20, 0),  # naive == IST wallclock
    }
    cand = legacy.legacy_candidate(row)
    ist = datetime(2026, 1, 1, 20, 0, tzinfo=config.IST)
    bucket = int(ist.timestamp()) // 300
    assert ist.date().isoformat() == "2026-01-01"
    assert cand["dedupe_key"] == f"legacy_surge:TCS:bullish:2026-01-01:{bucket}"
    assert cand["occurred_at"] == ist


def test_candidate_same_instant_aware_and_naive_identical():
    # V568 regression (V543-01/V562 Case C): naive timestamps fed to the
    # legacy dual-write are IST wallclock — SQLite strips tz from the
    # IST-aware PriceSurgeEvent default on reload, so reading naive as UTC
    # shifted occurred_at +5:30 (bucket +66). Same instant in every
    # representation must yield the identical dedupe_key/occurred_at.
    base = {
        "id": 7,
        "symbol": "TCS",
        "move_pct": 5.2,
        "direction": "up",
        "price": 3200.5,
        "screener_id": "intraday_5m",
        "screen_label": "Intraday 5m",
    }
    # True instant 2026-01-15 10:02:17 IST == 04:32:17 UTC (hand-computed).
    epoch = calendar.timegm((2026, 1, 15, 4, 32, 17, 0, 0, 0))
    expected_dedupe = f"legacy_surge:TCS:bullish:2026-01-15:{epoch // 300}"
    forms = [
        datetime(2026, 1, 15, 10, 2, 17, tzinfo=config.IST),  # aware IST
        datetime(2026, 1, 15, 4, 32, 17, tzinfo=timezone.utc),  # aware UTC
        datetime(2026, 1, 15, 10, 2, 17),  # naive IST wallclock (ORM reload)
        "2026-01-15T10:02:17",  # naive ISO string (IST wallclock)
    ]
    cands = [legacy.legacy_candidate({**base, "created_at": form}) for form in forms]
    assert [c["dedupe_key"] for c in cands] == [expected_dedupe] * len(forms)
    assert all(c["occurred_at"] == cands[0]["occurred_at"] for c in cands)
    assert cands[0]["occurred_at"] == datetime(2026, 1, 15, 10, 2, 17, tzinfo=config.IST)

    # Midnight boundary: naive IST 19:00 stays on 2026-01-01 (no next-day
    # +5:30 shift); 19:00 IST == 13:30 UTC (hand-computed epoch bucket).
    epoch_1900 = calendar.timegm((2026, 1, 1, 13, 30, 0, 0, 0, 0))
    midnight = legacy.legacy_candidate(
        {**base, "created_at": datetime(2026, 1, 1, 19, 0)}
    )
    assert midnight["occurred_at"] == datetime(2026, 1, 1, 19, 0, tzinfo=config.IST)
    assert midnight["occurred_at"].isoformat() == "2026-01-01T19:00:00+05:30"
    assert (
        midnight["dedupe_key"]
        == f"legacy_surge:TCS:bullish:2026-01-01:{epoch_1900 // 300}"
    )


def test_dualwrite_never_raises_on_garbage(monkeypatch, session_factory):
    monkeypatch.setenv(ENV, "1")
    db = session_factory()
    try:
        assert legacy.dualwrite_legacy_surge(db, None) is False
        assert legacy.dualwrite_legacy_surge(db, {"symbol": ""}) is False
    finally:
        db.close()
    assert _notifier_events(session_factory) == []


def test_dualwrite_flag_off_short_circuits_garbage(monkeypatch, session_factory):
    monkeypatch.delenv(ENV, raising=False)
    db = session_factory()
    try:
        assert legacy.dualwrite_legacy_surge(db, None) is False
    finally:
        db.close()


# --------------------------------------------------------------------------- #
# HTTP: POST /api/notifications/surge with the shadow on/off
# --------------------------------------------------------------------------- #
def test_flag_off_no_notifier_event(surge_client, session_factory, monkeypatch):
    monkeypatch.setenv(ENV, "0")
    r = surge_client.post("/api/notifications/surge", json=PAYLOAD)
    assert r.status_code == 200
    assert r.json()["accepted"] is True
    assert len(_legacy_rows(session_factory)) == 1
    assert _notifier_events(session_factory) == []


def test_flag_unset_no_notifier_event(surge_client, session_factory, monkeypatch):
    monkeypatch.delenv(ENV, raising=False)
    r = surge_client.post("/api/notifications/surge", json=PAYLOAD)
    assert r.status_code == 200
    assert r.json()["accepted"] is True
    assert _notifier_events(session_factory) == []


def test_flag_on_accepted_creates_one_legacy_event(
    surge_client, session_factory, monkeypatch
):
    monkeypatch.setenv(ENV, "1")
    r = surge_client.post("/api/notifications/surge", json=PAYLOAD)
    assert r.status_code == 200
    body = r.json()
    assert body["accepted"] is True and body["duplicate"] is False

    legacy_rows = _legacy_rows(session_factory)
    assert len(legacy_rows) == 1
    events = _notifier_events(session_factory)
    assert len(events) == 1
    event = events[0]
    assert event.event_type == "price_surge_legacy"
    assert event.entity_kind == "symbol"
    assert event.entity_id == "TCS"
    assert event.symbol == "TCS"
    assert event.direction == "bullish"
    assert event.severity == "warning"
    assert event.user_id is None
    assert event.dedupe_key == _expected_dedupe(legacy_rows[0], "bullish")
    payload = json.loads(event.payload_json)
    assert payload["legacy_id"] == legacy_rows[0].id == body["id"]
    assert payload["legacy_direction"] == "up"
    assert payload["move_pct"] == 5.2
    assert payload["price"] == 3200.5
    assert payload["screener_id"] == "intraday_5m"
    assert payload["screen_label"] == "Intraday 5m"


def test_flag_on_duplicate_post_still_one_notifier_event(
    surge_client, session_factory, monkeypatch
):
    monkeypatch.setenv(ENV, "true")
    first = surge_client.post("/api/notifications/surge", json=PAYLOAD)
    assert first.json()["accepted"] is True
    second = surge_client.post("/api/notifications/surge", json=PAYLOAD)
    assert second.status_code == 200
    body = second.json()
    assert body["accepted"] is False and body["duplicate"] is True
    assert body["id"] == first.json()["id"]
    assert len(_legacy_rows(session_factory)) == 1
    assert len(_notifier_events(session_factory)) == 1


def test_flag_on_duplicate_branch_backfills_twin(
    surge_client, session_factory, monkeypatch
):
    # Row accepted while the flag is off gets its twin on the next
    # (duplicate-branch) attempt after the flag flips on.
    monkeypatch.setenv(ENV, "0")
    first = surge_client.post("/api/notifications/surge", json=PAYLOAD)
    assert first.json()["accepted"] is True
    assert _notifier_events(session_factory) == []

    monkeypatch.setenv(ENV, "1")
    second = surge_client.post("/api/notifications/surge", json=PAYLOAD)
    assert second.json()["duplicate"] is True
    events = _notifier_events(session_factory)
    assert len(events) == 1
    assert events[0].event_type == "price_surge_legacy"


def test_forced_dualwrite_failure_keeps_verdict(
    surge_client, session_factory, monkeypatch
):
    monkeypatch.setenv(ENV, "1")

    def boom(db, candidate):  # noqa: ARG001
        raise RuntimeError("forced twin failure")

    monkeypatch.setattr(legacy, "create_event", boom)
    r = surge_client.post("/api/notifications/surge", json=PAYLOAD)
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    assert body["accepted"] is True and body["duplicate"] is False
    assert len(_legacy_rows(session_factory)) == 1
    assert _notifier_events(session_factory) == []


def test_direction_down_maps_to_bearish(surge_client, session_factory, monkeypatch):
    monkeypatch.setenv(ENV, "yes")
    payload = {**PAYLOAD, "move_pct": -4.2, "direction": "down"}
    r = surge_client.post("/api/notifications/surge", json=payload)
    assert r.status_code == 200
    assert r.json()["accepted"] is True

    events = _notifier_events(session_factory)
    assert len(events) == 1
    event = events[0]
    assert event.direction == "bearish"
    assert ":bearish:" in event.dedupe_key
    payload_json = json.loads(event.payload_json)
    assert payload_json["legacy_direction"] == "down"
    assert payload_json["move_pct"] == -4.2
    legacy_rows = _legacy_rows(session_factory)
    assert event.dedupe_key == _expected_dedupe(legacy_rows[0], "bearish")
