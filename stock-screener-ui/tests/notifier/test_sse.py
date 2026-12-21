"""SSE transport tests for ``GET /api/notifications/stream`` (Phase-3).

Test shapes (pragmatic, per lane brief):

* Integration smokes go through the real app + ``auth_client`` but only
  ever on *finite* streams: ``STREAM_MAX_SEC`` / ``HEARTBEAT_SEC`` are
  monkeypatched tiny so ``client.get`` consumes connected -> replay ->
  heartbeats -> ``resync/max_lifetime`` and returns. (The chart-patterns
  stream tests use the same finite-stream trick via ``resp.text``.)
* Live-publish, dedupe, heartbeat and overflow behaviour drive
  ``stream.event_stream`` directly under ``asyncio.run`` with direct
  registry publishes (the brief's sanctioned alternative to threading a
  publish through a TestClient portal), plus one real-tick test that
  drives ``tick_index_detectors`` so the post-commit publish hook in
  ``service.py`` is exercised end to end.
* Everything is in-memory SQLite (root conftest fixtures); the live
  ``db/alphashri.db`` is never touched.
"""

import asyncio
import base64
import json
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

import config  # noqa: E402
import api.notifier.stream as notifier_stream  # noqa: E402
from api.auth import get_current_user  # noqa: E402
from api.notifier.router import _decode_cursor, _encode_cursor  # noqa: E402
from api.notifier.service import InMemoryDetectorStateStore, tick_index_detectors  # noqa: E402
from api_server_fastapi import app  # noqa: E402
from db.database import get_db  # noqa: E402
from db.models.notifier import NotifierEvent  # noqa: E402

pytestmark = pytest.mark.unit

IST = config.IST


# --------------------------------------------------------------------------- #
# Fixtures / helpers
# --------------------------------------------------------------------------- #
@pytest.fixture(autouse=True)
def _clean_registry():
    notifier_stream.clear_subscribers()
    yield
    notifier_stream.clear_subscribers()


@pytest.fixture
def finite_stream(monkeypatch):
    """Make integration streams terminate promptly (gate default on)."""
    monkeypatch.setattr(notifier_stream, "STREAM_MAX_SEC", 0.08)
    monkeypatch.setattr(notifier_stream, "HEARTBEAT_SEC", 0.03)
    monkeypatch.delenv("NOTIFIER_SSE_ENABLED", raising=False)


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


@pytest.fixture
def session(test_db_engine):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    db_session = factory()
    try:
        yield db_session
    finally:
        db_session.close()


def _seed_event(db, n: int, minutes_ago: int = 0, **overrides) -> NotifierEvent:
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
        "body": "seeded by test_sse",
        "payload_json": json.dumps({"move_pct": 3.5, "n": n}),
        "dedupe_key": f"sse-test:{n}",
        "user_id": None,
        "source_job_id": None,
        "occurred_at": datetime.now(IST) - timedelta(minutes=minutes_ago),
        "created_at": now_utc_naive - timedelta(minutes=minutes_ago),
    }
    fields.update(overrides)
    event = NotifierEvent(**fields)
    db.add(event)
    db.commit()
    db.refresh(event)
    return event


def _parse_frames(text: str):
    frames = []
    for block in text.strip().split("\n\n") if text.strip() else []:
        name = None
        frame_id = None
        data_lines = []
        for line in block.splitlines():
            if line.startswith("event: "):
                name = line[len("event: "):]
            elif line.startswith("id: "):
                frame_id = line[len("id: "):]
            elif line.startswith("data: "):
                data_lines.append(line[len("data: "):])
        data = json.loads("\n".join(data_lines)) if data_lines else None
        frames.append((name, frame_id, data))
    return frames


def _legacy_cursor(event_id: int) -> str:
    payload = {"created_at": "2026-12-10T04:12:18+00:00", "id": event_id}
    return base64.urlsafe_b64encode(json.dumps(payload).encode("utf-8")).decode("ascii")


def _ev(event_id: int, **overrides) -> dict:
    event = {
        "id": event_id,
        "event_type": "price_move_spike",
        "severity": "warning",
        "user_id": None,
        "title": f"event {event_id}",
    }
    event.update(overrides)
    return event


# --------------------------------------------------------------------------- #
# Cursor codec + gate (unit)
# --------------------------------------------------------------------------- #
def test_cursor_codec_id_primary_roundtrip_and_legacy():
    cursor = notifier_stream.encode_cursor_id(42)
    assert json.loads(base64.urlsafe_b64decode(cursor)) == {"id": 42}
    assert notifier_stream.decode_cursor_id(cursor) == 42
    # Legacy tuple wire form decodes by its id component.
    assert notifier_stream.decode_cursor_id(_legacy_cursor(7)) == 7
    # Router wrappers (sync HTTP layer) ride the same codec.
    assert _decode_cursor(_legacy_cursor(9)) == 9
    assert _decode_cursor(_encode_cursor(11)) == 11
    assert _decode_cursor(_encode_cursor(datetime(2026, 1, 1), 13)) == 13


@pytest.mark.parametrize(
    "bad",
    [
        "",
        "not-base64!!",
        base64.urlsafe_b64encode(b"not json").decode(),
        base64.urlsafe_b64encode(json.dumps({"created_at": "2026-01-01"}).encode()).decode(),
        base64.urlsafe_b64encode(json.dumps({"id": True}).encode()).decode(),
        base64.urlsafe_b64encode(json.dumps({"id": 1.5}).encode()).decode(),
        base64.urlsafe_b64encode(json.dumps([1, 2]).encode()).decode(),
    ],
)
def test_cursor_codec_rejects_malformed(bad):
    with pytest.raises(ValueError):
        notifier_stream.decode_cursor_id(bad)


def test_resolve_resume_cursor_query_wins():
    query = notifier_stream.encode_cursor_id(5)
    header = notifier_stream.encode_cursor_id(9)
    assert notifier_stream.resolve_resume_cursor(query, header) == 5
    assert notifier_stream.resolve_resume_cursor(None, header) == 9
    assert notifier_stream.resolve_resume_cursor(query, None) == 5
    assert notifier_stream.resolve_resume_cursor(None, None) is None
    assert notifier_stream.resolve_resume_cursor("", header) == 9
    with pytest.raises(ValueError):
        notifier_stream.resolve_resume_cursor("garbage", header)


@pytest.mark.parametrize("raw", ["0", "false", "no", "off", " FALSE ", "No"])
def test_sse_gate_disabled_values(monkeypatch, raw):
    assert notifier_stream.parse_sse_enabled(raw) is False
    monkeypatch.setenv("NOTIFIER_SSE_ENABLED", raw)
    assert notifier_stream.sse_enabled() is False


@pytest.mark.parametrize("raw", ["1", "true", "yes", "on", ""])
def test_sse_gate_enabled_values(raw):
    assert notifier_stream.parse_sse_enabled(raw) is True


def test_sse_gate_default_on(monkeypatch):
    # User directive (move to push) overrides DESIGN's ship-dark default.
    monkeypatch.delenv("NOTIFIER_SSE_ENABLED", raising=False)
    assert notifier_stream.parse_sse_enabled() is True
    assert notifier_stream.sse_enabled() is True


def test_prefs_and_scope_filters_mirror_router():
    effective = {
        "types": {
            "price_move_spike": {"enabled": True, "min_severity": "high"},
            "pattern_breakout": {"enabled": False, "min_severity": "info"},
        }
    }
    # Below the per-type severity floor -> hidden.
    assert notifier_stream.passes_prefs_filter(_ev(1, severity="warning"), effective) is False
    assert notifier_stream.passes_prefs_filter(_ev(1, severity="critical"), effective) is True
    # Disabled type -> hidden regardless of severity.
    assert notifier_stream.passes_prefs_filter(
        _ev(1, event_type="pattern_breakout", severity="critical"), effective
    ) is False
    # Unknown type passes (SQL filter only constrains known types).
    assert notifier_stream.passes_prefs_filter(_ev(1, event_type="mystery"), effective) is True
    # Scope: global passes, own passes, someone else's is hidden.
    assert notifier_stream.passes_user_scope(_ev(1, user_id=None), 5) is True
    assert notifier_stream.passes_user_scope(_ev(1, user_id=5), 5) is True
    assert notifier_stream.passes_user_scope(_ev(1, user_id=6), 5) is False


# --------------------------------------------------------------------------- #
# HTTP: auth / gate / cursor pre-stream failures
# --------------------------------------------------------------------------- #
def test_stream_unauth_returns_401(anon_client, monkeypatch):
    monkeypatch.delenv("NOTIFIER_SSE_ENABLED", raising=False)
    assert anon_client.get("/api/notifications/stream").status_code == 401


def test_stream_gate_off_returns_404(auth_client, monkeypatch):
    monkeypatch.setenv("NOTIFIER_SSE_ENABLED", "0")
    response = auth_client.get("/api/notifications/stream")
    assert response.status_code == 404
    assert response.json() == {"detail": "notifier_sse_disabled"}


def test_stream_invalid_cursor_returns_400(auth_client, monkeypatch, finite_stream):
    response = auth_client.get("/api/notifications/stream", params={"cursor": "garbage!!"})
    assert response.status_code == 400
    assert response.json() == {"detail": "invalid_cursor"}
    # Same blanket rejection on the drawer endpoint.
    listed = auth_client.get("/api/notifications/events", params={"cursor": "garbage!!"})
    assert listed.status_code == 400
    assert listed.json() == {"detail": "invalid_cursor"}


def test_events_accepts_legacy_cursor(auth_client, db):
    seeded = [_seed_event(db, n, minutes_ago=30 - n * 10) for n in range(3)]
    body = auth_client.get(
        "/api/notifications/events",
        params={"limit": 2, "cursor": _legacy_cursor(seeded[-1].id)},
    ).json()
    assert [e["id"] for e in body["events"]] == [seeded[-2].id, seeded[-3].id]


# --------------------------------------------------------------------------- #
# HTTP integration smokes (finite streams)
# --------------------------------------------------------------------------- #
def test_stream_connected_first_headers_and_no_replay_without_cursor(
    auth_client, db, finite_stream, monkeypatch
):
    seeded = [_seed_event(db, n, minutes_ago=20 - n * 10) for n in range(2)]

    # finite_stream's 0.08s lifetime leaves only ~2 heartbeat slots
    # (0.03s apart); if the loop/TestClient wake is delayed past the
    # deadline under CI load, stream.py's timeout branch yields
    # resync/max_lifetime before any heartbeat (PR608 shard4 flake).
    # Widen the server window for this test and collect frames by
    # wall-clock deadline (10s) until the resync frame, so a heartbeat
    # has ample slots in which to land regardless of scheduling jitter.
    monkeypatch.setattr(notifier_stream, "STREAM_MAX_SEC", 2.0)
    deadline = time.monotonic() + 10.0
    text = ""
    frames = []
    with auth_client.stream("GET", "/api/notifications/stream") as response:
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/event-stream")
        assert response.headers["cache-control"] == "no-cache"
        assert response.headers["x-accel-buffering"] == "no"
        for line in response.iter_lines():
            if isinstance(line, bytes):
                line = line.decode("utf-8")
            text += line + "\n"
            if line:
                continue  # blank line completes an SSE frame
            frames = _parse_frames(text)
            if frames and frames[-1][0] == "resync":
                break
            if time.monotonic() >= deadline:
                break

    assert frames[0][0] == "connected"
    assert frames[0][2]["cursor"] == notifier_stream.encode_cursor_id(seeded[-1].id)
    assert frames[0][1] == frames[0][2]["cursor"]  # id: line carries the head cursor
    assert frames[0][2]["heartbeat_sec"] == 0.03
    # No-cursor connect never replays history; bounded by max-lifetime resync.
    assert [name for name, _, _ in frames if name == "notifier"] == []
    assert frames[-1] == ("resync", None, {"reason": "max_lifetime"})
    assert any(name == "heartbeat" for name, _, _ in frames)


def test_stream_replay_after_cursor_query_header_and_query_wins(
    auth_client, db, finite_stream
):
    seeded = [_seed_event(db, n, minutes_ago=40 - n * 10) for n in range(4)]
    listed = {e["id"]: e for e in auth_client.get("/api/notifications/events").json()["events"]}

    def replay_ids(**kwargs):
        response = auth_client.get("/api/notifications/stream", **kwargs)
        assert response.status_code == 200
        frames = _parse_frames(response.text)
        assert frames[0][0] == "connected"
        assert frames[0][2]["cursor"] == notifier_stream.encode_cursor_id(seeded[-1].id)
        notifiers = [(fid, data) for name, fid, data in frames if name == "notifier"]
        # Ascending, and byte-for-byte the /events payload shape (no user_id leak).
        assert [data["id"] for _, data in notifiers] == sorted(data["id"] for _, data in notifiers)
        for frame_id, data in notifiers:
            assert data == listed[data["id"]]
            assert "user_id" not in data
            assert notifier_stream.decode_cursor_id(frame_id) == data["id"]
        return [data["id"] for _, data in notifiers]

    # ?cursor= (new id-primary form)
    assert replay_ids(params={"cursor": notifier_stream.encode_cursor_id(seeded[1].id)}) == [
        seeded[2].id,
        seeded[3].id,
    ]
    # Last-Event-ID header alone
    assert replay_ids(headers={"Last-Event-ID": notifier_stream.encode_cursor_id(seeded[0].id)}) == [
        seeded[1].id,
        seeded[2].id,
        seeded[3].id,
    ]
    # Query wins over a conflicting header
    assert replay_ids(
        params={"cursor": notifier_stream.encode_cursor_id(seeded[1].id)},
        headers={"Last-Event-ID": notifier_stream.encode_cursor_id(seeded[3].id)},
    ) == [seeded[2].id, seeded[3].id]
    # Legacy tuple cursor tolerated on the stream too
    assert replay_ids(params={"cursor": _legacy_cursor(seeded[2].id)}) == [seeded[3].id]


def test_stream_replay_hides_disabled_type(auth_client, db, finite_stream):
    first = _seed_event(db, 1, minutes_ago=20)
    _seed_event(
        db, 2, minutes_ago=10, event_type="pattern_breakout",
        entity_kind="pattern", entity_id="RELIANCE:1D",
    )
    third = _seed_event(db, 3, minutes_ago=0)
    saved = auth_client.put(
        "/api/notifications/prefs",
        json={"types": {"pattern_breakout": {"enabled": False}}},
    )
    assert saved.status_code == 200

    response = auth_client.get(
        "/api/notifications/stream",
        params={"cursor": notifier_stream.encode_cursor_id(first.id)},
    )
    frames = _parse_frames(response.text)
    assert [data["id"] for name, _, data in frames if name == "notifier"] == [third.id]


# --------------------------------------------------------------------------- #
# Generator / registry unit behaviour (asyncio.run, direct publishes)
# --------------------------------------------------------------------------- #
def test_event_stream_live_publish_filters_and_dedupes():
    effective = {
        "types": {
            "price_move_spike": {"enabled": True, "min_severity": "info"},
            "pattern_breakout": {"enabled": False, "min_severity": "info"},
        }
    }

    async def _scenario():
        sub = notifier_stream.subscribe(1, effective)
        gen = notifier_stream.event_stream(
            sub, head_id=100, replay_events=[], cursor_id=100,
            # max_sec widened from 0.3: a wake delayed past max_sec yields
            # resync before heartbeat (see connected-first test above).
            heartbeat_sec=0.05, max_sec=1.0,
        )
        frames = []

        async def _publisher():
            await asyncio.sleep(0.05)
            notifier_stream.publish_created([
                _ev(100),  # at/below cursor floor -> dropped
                _ev(101, event_type="pattern_breakout", severity="critical"),  # disabled
                _ev(102, user_id=999),  # someone else's private event
                _ev(103),  # the one good live event
                _ev(103),  # duplicate delivery -> deduped by id
            ])

        task = asyncio.create_task(_publisher())
        async for frame in gen:
            frames.append(frame)
        await task
        return frames

    frames = _parse_frames("".join(asyncio.run(_scenario())))
    assert frames[0][0] == "connected"
    notifiers = [(fid, data) for name, fid, data in frames if name == "notifier"]
    assert [data["id"] for _, data in notifiers] == [103]
    assert "user_id" not in notifiers[0][1]  # internal scoping key never on the wire
    assert notifier_stream.decode_cursor_id(notifiers[0][0]) == 103
    assert any(name == "heartbeat" for name, _, _ in frames)
    assert frames[-1] == ("resync", None, {"reason": "max_lifetime"})


def test_event_stream_replay_then_buffered_live_deduped_by_id():
    async def _scenario():
        sub = notifier_stream.subscribe(1, {})
        # Live copy of a replay row buffered before replay drains (the
        # subscribe-before-replay overlap) must not double-send.
        notifier_stream.publish_created([_ev(102), _ev(103)])
        gen = notifier_stream.event_stream(
            sub, head_id=103, replay_events=[_ev(101), _ev(102)], cursor_id=100,
            heartbeat_sec=0.05, max_sec=0.2,
        )
        return [frame async for frame in gen]

    frames = _parse_frames("".join(asyncio.run(_scenario())))
    assert [data["id"] for name, _, data in frames if name == "notifier"] == [101, 102, 103]
    assert frames[0][0] == "connected"


def test_event_stream_heartbeat_then_max_lifetime_resync():
    async def _scenario():
        sub = notifier_stream.subscribe(1, {})
        gen = notifier_stream.event_stream(
            sub, head_id=None, replay_events=[], cursor_id=None,
            # max_sec widened from 0.12 (only ~4 heartbeat slots): a wake
            # delayed past max_sec yields resync before heartbeat.
            heartbeat_sec=0.03, max_sec=1.0,
        )
        return [frame async for frame in gen]

    frames = _parse_frames("".join(asyncio.run(_scenario())))
    assert frames[0] == ("connected", None, {"cursor": None, "heartbeat_sec": 0.03})
    assert [name for name, _, _ in frames].count("heartbeat") >= 2
    assert frames[-1] == ("resync", None, {"reason": "max_lifetime"})


def test_registry_queue_overflow_marks_slow_consumer_resync():
    async def _scenario():
        sub = notifier_stream.subscribe(1, {}, maxsize=3)
        scheduled = notifier_stream.publish_created([_ev(i) for i in range(1, 11)])
        await asyncio.sleep(0.05)  # let call_soon_threadsafe callbacks run
        assert scheduled == 10
        assert sub.overflowed is True
        assert sub.resync_reason == "slow_consumer"
        gen = notifier_stream.event_stream(
            sub, head_id=0, replay_events=[], cursor_id=0,
            heartbeat_sec=0.05, max_sec=5.0,
        )
        return [frame async for frame in gen]

    frames = _parse_frames("".join(asyncio.run(_scenario())))
    assert frames[0][0] == "connected"
    assert frames[-1] == ("resync", None, {"reason": "slow_consumer"})


def test_publish_created_no_subscribers_and_gate_off(monkeypatch):
    assert notifier_stream.publish_created([_ev(1)]) == 0  # nobody subscribed: no-op

    async def _scenario():
        sub = notifier_stream.subscribe(1, {})
        try:
            assert notifier_stream.publish_created([_ev(1)]) == 1
            await asyncio.sleep(0.02)
            kind, event = sub.queue.get_nowait()
            assert (kind, event["id"]) == ("event", 1)
            monkeypatch.setenv("NOTIFIER_SSE_ENABLED", "0")
            assert notifier_stream.publish_created([_ev(2)]) == 0
            await asyncio.sleep(0.02)
            assert sub.queue.empty()
        finally:
            notifier_stream.unsubscribe(sub)

    asyncio.run(_scenario())


# --------------------------------------------------------------------------- #
# Service hook: a real detector tick publishes post-commit
# --------------------------------------------------------------------------- #
def _index_row(cp, *, symbol="^NSEI"):
    return {
        "symbol": symbol,
        "price": round(25000 * (1 + cp / 100.0), 2),
        "change_percent": cp,
        "prev_close": 25000.0,
        "source": "yahoo",
    }


def _at(hour, minute, second=0):
    # Real IST today: a fixed past date expires index state against the
    # real clock between ticks (see test_service.at).
    date = datetime.now(IST).date()
    return datetime(date.year, date.month, date.day, hour, minute, second, tzinfo=IST)


def test_tick_index_post_commit_publishes_to_subscriber(session, monkeypatch):
    monkeypatch.delenv("NOTIFIER_SSE_ENABLED", raising=False)

    async def _scenario():
        sub = notifier_stream.subscribe(1, {})
        try:
            store = InMemoryDetectorStateStore()
            start = _at(10, 0)
            summary = None
            for i in range(10):
                tick_index_detectors(
                    session, store, now=start + timedelta(seconds=30 * i),
                    index_rows={"NIFTY": _index_row(0.0)}, session_open=True,
                )
            for when, cp in ((_at(10, 5), 0.10), (_at(10, 5, 30), 0.45), (_at(10, 6), 0.50)):
                summary = tick_index_detectors(
                    session, store, now=when,
                    index_rows={"NIFTY": _index_row(cp)}, session_open=True,
                )
            assert summary["emitted"] == 1
            kind, event = await asyncio.wait_for(sub.queue.get(), timeout=2)
            assert kind == "event"
            assert event["event_type"] == "index_move_spike"
            assert event["user_id"] is None  # global event, internal scoping key present
            assert event["read"] is False
            assert event["payload"]  # detector evidence dict, same shape as /events
        finally:
            notifier_stream.unsubscribe(sub)

    asyncio.run(_scenario())

# W5: user-scoped prefs exemption (BACKEND §2.6 site 2 — stream mirror)
# Covers live publish + buffered drain recheck only. HTTP replay is
# router-side (``_apply_prefs_filter``/``_visible_query`` in router.py,
# W2 lane): the replay loop in ``event_stream`` trusts router-filtered
# rows, so user-scoped disabled-type inclusion there depends on W2.
# --------------------------------------------------------------------------- #
_EXEMPT_PREFS = {
    "types": {
        "pattern_breakout": {"enabled": False, "min_severity": "info"},
        "price_move_spike": {"enabled": True, "min_severity": "critical"},
    }
}


def test_prefs_filter_user_scoped_exemption_unit():
    # Disabled type, user-scoped -> exempt (pure exemption, and owner-arg).
    disabled_user = _ev(1, event_type="pattern_breakout", severity="critical", user_id=5)
    assert notifier_stream.passes_prefs_filter(disabled_user, _EXEMPT_PREFS) is True
    assert notifier_stream.passes_prefs_filter(disabled_user, _EXEMPT_PREFS, 5) is True
    # Same event for a different subscriber -> scope still applies.
    assert notifier_stream.passes_prefs_filter(disabled_user, _EXEMPT_PREFS, 6) is False
    # Below-floor severity, user-scoped -> exempt from the floor too.
    below_floor_user = _ev(2, severity="info", user_id=5)
    assert notifier_stream.passes_prefs_filter(below_floor_user, _EXEMPT_PREFS) is True
    assert notifier_stream.passes_prefs_filter(below_floor_user, _EXEMPT_PREFS, 5) is True
    # Global events keep unchanged semantics: disabled type / below floor hidden.
    assert notifier_stream.passes_prefs_filter(
        _ev(3, event_type="pattern_breakout", severity="critical", user_id=None), _EXEMPT_PREFS
    ) is False
    assert notifier_stream.passes_prefs_filter(
        _ev(4, severity="warning", user_id=None), _EXEMPT_PREFS
    ) is False
    # Absent user_id = global, so no exemption.
    absent = _ev(5, event_type="pattern_breakout", severity="critical")
    del absent["user_id"]
    assert notifier_stream.passes_prefs_filter(absent, _EXEMPT_PREFS) is False


def test_live_user_scoped_disabled_type_reaches_owner_not_other_subscriber():
    async def _scenario():
        owner = notifier_stream.subscribe(5, _EXEMPT_PREFS)
        other = notifier_stream.subscribe(6, _EXEMPT_PREFS)

        async def _collect(sub):
            gen = notifier_stream.event_stream(
                sub, head_id=100, replay_events=[], cursor_id=100,
                heartbeat_sec=0.05, max_sec=0.35,
            )
            return [frame async for frame in gen]

        owner_task = asyncio.create_task(_collect(owner))
        other_task = asyncio.create_task(_collect(other))
        await asyncio.sleep(0.05)
        scheduled = notifier_stream.publish_created([
            _ev(101, event_type="pattern_breakout", severity="critical", user_id=5),
            _ev(102, severity="info", user_id=5),  # below the critical floor
            _ev(103, event_type="pattern_breakout", severity="critical", user_id=None),
            _ev(104, severity="warning", user_id=None),  # global, below floor
        ])
        owner_frames, other_frames = await asyncio.gather(owner_task, other_task)
        return scheduled, owner_frames, other_frames

    scheduled, owner_frames, other_frames = asyncio.run(_scenario())
    # Only the owner's two user-scoped events were scheduled for delivery.
    assert scheduled == 2
    owner_notifiers = [data for name, _, data in _parse_frames("".join(owner_frames)) if name == "notifier"]
    assert [data["id"] for data in owner_notifiers] == [101, 102]
    assert all("user_id" not in data for data in owner_notifiers)
    other_notifiers = [data for name, _, data in _parse_frames("".join(other_frames)) if name == "notifier"]
    assert other_notifiers == []


def test_drain_recheck_user_scoped_exemption_and_scope():
    # Direct-queue items bypass publish_created, so only the drain-time
    # recheck in event_stream (buffered-before-replay path) can filter them.
    async def _scenario():
        sub = notifier_stream.subscribe(5, _EXEMPT_PREFS)
        sub.queue.put_nowait(("event", _ev(201, event_type="pattern_breakout", severity="critical", user_id=5)))
        sub.queue.put_nowait(("event", _ev(202, severity="info", user_id=5)))  # below floor, exempt
        sub.queue.put_nowait(("event", _ev(203, event_type="pattern_breakout", severity="critical", user_id=None)))
        sub.queue.put_nowait(("event", _ev(204, event_type="pattern_breakout", severity="critical", user_id=6)))
        gen = notifier_stream.event_stream(
            sub, head_id=200, replay_events=[], cursor_id=200,
            heartbeat_sec=0.05, max_sec=0.3,
        )
        return [frame async for frame in gen]

    frames = _parse_frames("".join(asyncio.run(_scenario())))
    assert [data["id"] for name, _, data in frames if name == "notifier"] == [201, 202]


# --------------------------------------------------------------------------- #
# W5fix (V742 D1/D2): malformed owner/subscriber fail closed, never raise
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize("bad_owner", [True, False, 5.9, "abc", [], {}])
def test_malformed_owner_rejected_in_scope_and_prefs(bad_owner):
    event = _ev(1, event_type="pattern_breakout", severity="critical", user_id=bad_owner)
    for subscriber in (0, 1, 5):
        # bool must not alias 0/1 and 5.9 must not truncate to 5.
        assert notifier_stream.passes_user_scope(event, subscriber) is False
        assert notifier_stream.passes_prefs_filter(event, _EXEMPT_PREFS, subscriber) is False


@pytest.mark.parametrize("bad_subscriber", [True, False, 5.9, "abc", [], {}])
def test_malformed_subscriber_rejected_in_scope_and_prefs(bad_subscriber):
    for owner in (0, 1, 5):
        event = _ev(1, user_id=owner)
        assert notifier_stream.passes_user_scope(event, bad_subscriber) is False
        assert notifier_stream.passes_prefs_filter(event, _EXEMPT_PREFS, bad_subscriber) is False


def test_int_and_decimal_str_owner_accepted():
    assert notifier_stream.passes_user_scope(_ev(1, user_id=5), 5) is True
    assert notifier_stream.passes_user_scope(_ev(1, user_id="5"), 5) is True
    assert notifier_stream.passes_user_scope(_ev(1, user_id=5), "5") is True
    assert notifier_stream.passes_user_scope(_ev(1, user_id=None), 5) is True
    disabled = _ev(1, event_type="pattern_breakout", severity="critical", user_id="5")
    assert notifier_stream.passes_prefs_filter(disabled, _EXEMPT_PREFS, 5) is True
    assert notifier_stream.passes_prefs_filter(disabled, _EXEMPT_PREFS, "5") is True


def test_drain_malformed_owner_skipped_no_crash_then_good_delivered():
    async def _scenario():
        sub = notifier_stream.subscribe(5, {})
        sub.queue.put_nowait(("event", _ev(301, user_id="abc")))
        sub.queue.put_nowait(("event", _ev(302, user_id=True)))
        sub.queue.put_nowait(("event", _ev(303, user_id=5)))
        gen = notifier_stream.event_stream(
            sub, head_id=300, replay_events=[], cursor_id=300,
            heartbeat_sec=0.05, max_sec=0.3,
        )
        return [frame async for frame in gen]

    frames = _parse_frames("".join(asyncio.run(_scenario())))
    assert frames[0][0] == "connected"
    assert [data["id"] for name, _, data in frames if name == "notifier"] == [303]
    assert frames[-1] == ("resync", None, {"reason": "max_lifetime"})


def test_event_stream_disconnect_aclose_unsubscribes():
    async def _scenario():
        sub = notifier_stream.subscribe(1, {})
        assert notifier_stream.subscriber_count() == 1
        gen = notifier_stream.event_stream(
            sub, head_id=10, replay_events=[], cursor_id=10,
            heartbeat_sec=5.0, max_sec=60.0,
        )
        first = await anext(gen)
        assert _parse_frames(first)[0][0] == "connected"
        await gen.aclose()  # client disconnect: generator finally runs
        assert notifier_stream.subscriber_count() == 0
        assert notifier_stream.publish_created([_ev(11)]) == 0

    asyncio.run(_scenario())


def test_event_stream_heartbeat_equal_to_max_lifetime_resyncs_without_heartbeat():
    async def _scenario():
        sub = notifier_stream.subscribe(1, {})
        gen = notifier_stream.event_stream(
            sub, head_id=None, replay_events=[], cursor_id=None,
            heartbeat_sec=0.25, max_sec=0.25,
        )
        return [frame async for frame in gen]

    frames = _parse_frames("".join(asyncio.run(_scenario())))
    assert [name for name, _, _ in frames] == ["connected", "resync"]
    assert frames[-1] == ("resync", None, {"reason": "max_lifetime"})
    assert notifier_stream.subscriber_count() == 0


def test_publish_created_to_closed_loop_subscriber_is_dropped():
    async def _make():
        return notifier_stream.subscribe(1, {})

    sub = asyncio.run(_make())  # loop is closed once run() returns
    try:
        assert notifier_stream.subscriber_count() == 1
        assert notifier_stream.publish_created([_ev(1)]) == 0  # never raises
    finally:
        notifier_stream.unsubscribe(sub)
    assert notifier_stream.subscriber_count() == 0


def test_cursor_codec_tolerant_forms_and_encode_bool_rejected():
    padded = notifier_stream.encode_cursor_id(123)
    assert padded.endswith("=")
    assert notifier_stream.decode_cursor_id(padded.rstrip("=")) == 123
    assert notifier_stream.decode_cursor_id(f"  {padded}  ") == 123
    integral_float = base64.urlsafe_b64encode(json.dumps({"id": 42.0}).encode()).decode()
    assert notifier_stream.decode_cursor_id(integral_float) == 42
    legacy_null = base64.urlsafe_b64encode(
        json.dumps({"created_at": None, "id": 9}).encode()
    ).decode()
    assert notifier_stream.decode_cursor_id(legacy_null) == 9
    with pytest.raises(ValueError):
        notifier_stream.encode_cursor_id(True)


def test_float_integral_ids_rejected_but_signed_decimal_strings_accepted():
    assert notifier_stream.passes_user_scope(_ev(1, user_id=5.0), 5) is False
    assert notifier_stream.passes_user_scope(_ev(1, user_id=5), 5.0) is False
    assert notifier_stream.passes_prefs_filter(_ev(1, user_id=5.0), _EXEMPT_PREFS, 5) is False
    assert notifier_stream.passes_prefs_filter(_ev(1, user_id=5), _EXEMPT_PREFS, 5.0) is False
    assert notifier_stream.passes_user_scope(_ev(1, user_id=" +5 "), 5) is True
    assert notifier_stream.passes_user_scope(_ev(1, user_id=5), "05") is True
    assert notifier_stream.passes_prefs_filter(
        _ev(1, user_id="05"), _EXEMPT_PREFS, " +5 "
    ) is True


# --------------------------------------------------------------------------- #
# Audit fixes: connection lifetime + truncated resume replay
# --------------------------------------------------------------------------- #
def test_stream_releases_db_session_before_stream_body_starts(
    auth_client, db, finite_stream, monkeypatch
):
    order = []
    real_close = db.close

    def tracking_close():
        order.append("db_close")
        return real_close()

    monkeypatch.setattr(db, "close", tracking_close)
    real_event_stream = notifier_stream.event_stream

    async def tracking_event_stream(*args, **kwargs):
        order.append("stream_start")
        async for frame in real_event_stream(*args, **kwargs):
            yield frame
        order.append("stream_end")

    monkeypatch.setattr(notifier_stream, "event_stream", tracking_event_stream)
    response = auth_client.get("/api/notifications/stream")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    # The generator never touches the DB: the pooled connection must be
    # released before the stream body runs, not at dependency teardown
    # (which for StreamingResponse is after the body, up to 1800 s later).
    assert order.index("db_close") < order.index("stream_start")
    assert order.index("stream_start") < order.index("stream_end")


def test_stream_resume_truncated_replay_signals_resync(
    auth_client, db, finite_stream, monkeypatch
):
    monkeypatch.setattr(notifier_stream, "REPLAY_LIMIT", 3)
    cursor_event = _seed_event(db, 0, minutes_ago=60)
    seeded = [_seed_event(db, n, minutes_ago=50 - n * 10) for n in range(1, 6)]
    response = auth_client.get(
        "/api/notifications/stream",
        params={"cursor": notifier_stream.encode_cursor_id(cursor_event.id)},
    )
    frames = _parse_frames(response.text)
    assert frames[0][0] == "connected"
    replayed = [data["id"] for name, _, data in frames if name == "notifier"]
    assert replayed == [event.id for event in seeded[:3]]  # oldest page only
    assert frames[-1] == ("resync", None, {"reason": "replay_truncated"})


def test_stream_resume_exact_replay_limit_does_not_signal_truncation(
    auth_client, db, finite_stream, monkeypatch
):
    monkeypatch.setattr(notifier_stream, "REPLAY_LIMIT", 3)
    cursor_event = _seed_event(db, 0, minutes_ago=60)
    seeded = [_seed_event(db, n, minutes_ago=50 - n * 10) for n in range(1, 4)]
    response = auth_client.get(
        "/api/notifications/stream",
        params={"cursor": notifier_stream.encode_cursor_id(cursor_event.id)},
    )
    frames = _parse_frames(response.text)
    replayed = [data["id"] for name, _, data in frames if name == "notifier"]
    assert replayed == [event.id for event in seeded]
    assert ("resync", None, {"reason": "replay_truncated"}) not in frames
    assert frames[-1] == ("resync", None, {"reason": "max_lifetime"})
