"""W10 watchlist E2E slice (BACKEND.md §4.4 + §2/§3 contracts).

Composes the real pieces on in-memory SQLite only (root conftest
``test_db_engine`` create_all schema; never the live DB):

* PUT ``/api/notifications/watchlist`` (real JWT auth, ``get_db`` overridden
  like ``test_e2e_flow.py``) -> ``tick_snapshot_detectors`` with an injected
  fake snapshot -> ``notifier_events`` row(s) -> events API / SSE registry.

Contract pinned here (BACKEND.md, not the brief's shorthand):
* ``price_above`` emits the NEW catalog type ``watch_price_cross`` (§1.3/§2.3);
  ``pct_move_*`` would reuse ``price_move_spike`` — not exercised here.
* Dedupe (§2.5): ``watch:{uid}:{alert_id}:pcross:{n}`` (n = per-rule emit count).
* Payload (§2.3 clone layer + FRONTEND §3.5): ``watch=true``,
  ``watch_rule_id=<alert id>``, ``kind``, threshold evidence; the row's
  ``occurred_at`` is the tick ``as_of``. (Brief shorthand "watch_rule/alert_id/
  as_of" maps to ``watch_rule_id`` + ``occurred_at`` under BACKEND naming;
  the helper below also accepts the alias keys if a lane stamps them.)
* Prefs exemption (§2.6): a per-user watch row stays list/SSE-visible even
  when its type is disabled with a higher severity floor; globals hide.
* SMA: BACKEND §2.4 chose candle-seeded snapshot buckets (option D) in an
  isolated ``tick_watch_sma_detectors`` limb and explicitly rejected the
  snapshot ``sma20`` readout (option A). The landed detector lane instead
  ships ``detect_watch_sma_daily`` over the TV snapshot daily fields
  (``sma_source="tv_snapshot_daily"``, 1D only) evaluated inside the
  snapshot tick — test 5 pins that landed seam and the deviation is
  reported, not hidden.
"""

import asyncio
import json
import sys
from datetime import datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

import config  # noqa: E402
import api.notifier.stream as notifier_stream  # noqa: E402
import api.notifier.service as notifier_service  # noqa: E402
from api.auth import create_access_token, get_current_user  # noqa: E402
from api.notifier.service import tick_snapshot_detectors  # noqa: E402
from api_server_fastapi import app  # noqa: E402
from db.database import get_db  # noqa: E402
from db.models import User  # noqa: E402
from db.models.notifier import NotifierEvent  # noqa: E402

pytestmark = pytest.mark.unit

IST = config.IST
ALERT_ID = "w10-alert-0001"
ITEM_ID = "w10-item-0001"
THRESHOLD = 2500.0


# --------------------------------------------------------------------------- #
# Fixtures (test_e2e_flow / test_sse idiom, in-memory engine)
# --------------------------------------------------------------------------- #
def _bust_watch_cache():
    """Best-effort cache bust across whatever lane names landed."""
    for mod in (notifier_service,):
        bust = getattr(mod, "bust_watch_cache", None)
        if callable(bust):
            bust()
        for attr in ("_watch_cache", "_watch_items_cache", "_watchlist_cache"):
            cache = getattr(mod, attr, None)
            if isinstance(cache, dict):
                cache.clear()


@pytest.fixture(autouse=True)
def _clean_stream_and_watch_cache():
    notifier_stream.clear_subscribers()
    _bust_watch_cache()
    yield
    notifier_stream.clear_subscribers()
    _bust_watch_cache()


@pytest.fixture
def session_factory(test_db_engine):
    return sessionmaker(
        autocommit=False, autoflush=False, bind=test_db_engine, expire_on_commit=False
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
    user_a = User(
        email="w10-a@test.local",
        hashed_password="fixture-only-placeholder",
        display_name="W10 A",
        is_active=True,
    )
    user_b = User(
        email="w10-b@test.local",
        hashed_password="fixture-only-placeholder",
        display_name="W10 B",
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
    def override_get_db():
        session = session_factory()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides.pop(get_current_user, None)
    test_client = TestClient(app)
    try:
        yield test_client
    finally:
        test_client.close()
        app.dependency_overrides.pop(get_db, None)


@pytest.fixture
def india_universe(monkeypatch):
    """RELIANCE is a valid write-side symbol: patch the router canonical seam.

    The PUT handler validates via ``_india_universe_symbols()`` (router.py),
    which loads ``api.symbols._current_instruments()`` List[Dict] rows and
    keeps only dict rows — SimpleNamespace fakes are dropped there, yielding
    an empty universe -> 503 ``instruments_unavailable``. Patch the seam
    itself to return the symbol set (test_api.py ``watch_universe`` precedent).
    All 5 e2e cases PUT india/RELIANCE only; no USA items, so no USA seam.
    """
    import api.notifier.router as router_mod

    symbols = {"RELIANCE", "TCS"}
    monkeypatch.setattr(
        router_mod, "_india_universe_symbols", lambda: set(symbols)
    )
    return symbols


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #
def _hdr(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def _at(hour, minute, second=0, *, day=None):
    # Default: real IST today. A fixed past date expires seeded watch
    # state against the real clock between ticks (see test_service.at).
    if day is None:
        date = datetime.now(IST).date()
    else:
        date = datetime(2026, 12, day, tzinfo=IST).date()
    return datetime(date.year, date.month, date.day, hour, minute, second, tzinfo=IST)


def _alert(**overrides) -> dict:
    alert = {
        "id": ALERT_ID,
        "kind": "price_above",
        "enabled": True,
        "cooldown_sec": 60,
        "severity_floor": None,
        "telegram": False,
        "params": {"threshold": THRESHOLD, "hysteresis_pct": 0.0},
    }
    alert.update(overrides)
    return alert


def _items(alert=None, symbol="RELIANCE") -> list:
    return [
        {
            "id": ITEM_ID,
            "symbol": symbol,
            "market": "india",
            "alerts": [alert or _alert()],
        }
    ]


def _put_watchlist(client, token, items):
    response = client.put(
        "/api/notifications/watchlist",
        json={"items": items},
        headers=_hdr(token),
    )
    assert response.status_code == 200, response.text
    return response.json()


def _row(close, **overrides):
    # change/change_5m zeroed + no volume/fno fields: every GLOBAL detector
    # stays silent, so any emitted row is the watch limb's.
    row = {
        "symbol": "RELIANCE",
        "sector": "ENERGY",
        "change": 0.0,
        "change_5m": 0.0,
        "close": close,
        "high": close,
        "low": close,
    }
    row.update(overrides)
    return row


def _envelope(rows):
    return {
        "rows": rows,
        "aggregates": {"sector_flow": []},
        "stale": False,
        "age_sec": 1,
    }


def _tick(db, when, rows):
    return tick_snapshot_detectors(
        db,
        store=None,  # DbDetectorStateStore: state persists in the temp DB
        now=when,
        snapshot_fn=lambda _u, _l: _envelope(rows),
        week52_refs={},
        session_open=True,
    )


def _watch_rows(db, user_id=None):
    db.expire_all()
    query = db.query(NotifierEvent).order_by(NotifierEvent.id)
    if user_id is not None:
        query = query.filter(NotifierEvent.user_id == user_id)
    return query.all()


def _payload(row) -> dict:
    raw = row.payload_json
    return json.loads(raw) if isinstance(raw, str) else dict(raw or {})


def _rule_id(payload) -> object:
    for key in ("watch_rule_id", "watch_rule", "alert_id", "rule_id"):
        if payload.get(key) is not None:
            return payload[key]
    return None


def _as_of(payload, row):
    if payload.get("as_of") is not None:
        return payload["as_of"]
    occurred = row.occurred_at
    return occurred.isoformat() if occurred is not None else None


def _assert_price_cross_row(row, *, user_id, n, when):
    payload = _payload(row)
    assert row.user_id == user_id
    assert row.event_type == "watch_price_cross"
    assert row.dedupe_key == f"watch:{user_id}:{ALERT_ID}:pcross:{n}"
    assert payload.get("watch") is True
    assert _rule_id(payload) == ALERT_ID
    assert payload.get("kind") == "price_above"
    assert float(payload.get("threshold")) == THRESHOLD
    # as_of evidence: payload stamp when present, else the row occurrence.
    as_of = _as_of(payload, row)
    assert as_of is not None and when.date().isoformat() in str(as_of)
    return payload


# --------------------------------------------------------------------------- #
# 1. CRUD -> tick emit
# --------------------------------------------------------------------------- #
def test_watchlist_put_then_tick_cross_emits_one_user_row(
    client, db_session, users, india_universe
):
    body = _put_watchlist(client, users.token_a, _items())
    assert body["items"][0]["symbol"] == "RELIANCE"
    assert body["items"][0]["alerts"][0]["id"] == ALERT_ID
    assert body["items"][0]["alerts"][0]["kind"] == "price_above"

    reread = client.get("/api/notifications/watchlist", headers=_hdr(users.token_a))
    assert reread.status_code == 200
    assert reread.json()["items"][0]["alerts"][0]["params"]["threshold"] == THRESHOLD

    # First sight below threshold seeds silently (no backfill fire).
    _tick(db_session, _at(9, 15), [_row(2400.0)])
    assert _watch_rows(db_session) == []

    # Up-cross -> exactly one per-user row.
    cross_at = _at(9, 15, 30)
    summary = _tick(db_session, cross_at, [_row(2600.0)])
    assert summary["emitted"] >= 1
    rows = _watch_rows(db_session, user_id=users.a_id)
    assert len(rows) == 1
    assert len(_watch_rows(db_session)) == 1  # globals stayed silent
    _assert_price_cross_row(rows[0], user_id=users.a_id, n=1, when=cross_at)

    # Still above next tick: no flip, no second row.
    _tick(db_session, _at(9, 16), [_row(2600.0)])
    assert len(_watch_rows(db_session, user_id=users.a_id)) == 1

    # Composed through the API list for the owner.
    listed = client.get(
        "/api/notifications/events", headers=_hdr(users.token_a)
    ).json()
    mine = [e for e in listed["events"] if e["id"] == rows[0].id]
    assert len(mine) == 1
    assert mine[0]["event_type"] == "watch_price_cross"
    assert mine[0]["payload"].get("watch") is True
    assert _rule_id(mine[0]["payload"]) == ALERT_ID


# --------------------------------------------------------------------------- #
# 2. SSE delivery + prefs exemption (BACKEND §2.6 sites 1+2)
# --------------------------------------------------------------------------- #
def test_watch_sse_delivery_despite_type_disabled_in_prefs(
    client, db_session, users, india_universe, monkeypatch
):
    monkeypatch.delenv("NOTIFIER_SSE_ENABLED", raising=False)
    _put_watchlist(client, users.token_a, _items())

    # Owner disables the watch type outright (and price_move_spike, the
    # pct-kind type) with a critical floor: per BACKEND §2.6 the per-user
    # watch row must still be list-visible and SSE-delivered.
    saved = client.put(
        "/api/notifications/prefs",
        json={
            "types": {
                "watch_price_cross": {"enabled": False, "min_severity": "critical"},
                "price_move_spike": {"enabled": False, "min_severity": "critical"},
            }
        },
        headers=_hdr(users.token_a),
    )
    assert saved.status_code == 200, saved.text
    effective = client.get(
        "/api/notifications/prefs", headers=_hdr(users.token_a)
    ).json()
    assert effective["types"]["watch_price_cross"]["enabled"] is False

    async def _scenario():
        sub = notifier_stream.subscribe(users.a_id, effective)
        try:
            kindless = []
            _tick(db_session, _at(9, 15), [_row(2400.0)])
            _tick(db_session, _at(9, 15, 30), [_row(2600.0)])
            kind, event = await asyncio.wait_for(sub.queue.get(), timeout=2)
            kindless.append((kind, event))
            return kindless
        finally:
            notifier_stream.unsubscribe(sub)

    [(kind, event)] = asyncio.run(_scenario())
    assert kind == "event"
    assert event["event_type"] == "watch_price_cross"
    assert event["user_id"] == users.a_id  # internal scoping key present pre-frame
    assert event["payload"].get("watch") is True
    assert _rule_id(event["payload"]) == ALERT_ID

    # SQL-site exemption: the row is owner-list-visible despite the prefs.
    rows = _watch_rows(db_session, user_id=users.a_id)
    assert len(rows) == 1
    listed = client.get(
        "/api/notifications/events", headers=_hdr(users.token_a)
    ).json()
    assert [e["id"] for e in listed["events"]] == [rows[0].id]
    unread = client.get(
        "/api/notifications/unread-count", headers=_hdr(users.token_a)
    ).json()
    assert unread["unread"] == 1


# --------------------------------------------------------------------------- #
# 3. Cooldown consumes; genuine re-cross after cooldown re-fires with n+1
# --------------------------------------------------------------------------- #
def test_watch_cooldown_consumes_then_recross_after_cooldown_fires(
    client, db_session, users, india_universe
):
    _put_watchlist(
        client, users.token_a, _items(_alert(cooldown_sec=120))
    )

    _tick(db_session, _at(9, 15), [_row(2400.0)])  # seed below
    _tick(db_session, _at(9, 15, 30), [_row(2600.0)])  # EMIT 1, cd until 09:17:30
    assert len(_watch_rows(db_session, user_id=users.a_id)) == 1

    _tick(db_session, _at(9, 16), [_row(2400.0)])  # dip below (side flips down)
    _tick(db_session, _at(9, 16, 30), [_row(2600.0)])  # re-cross INSIDE cooldown
    rows = _watch_rows(db_session, user_id=users.a_id)
    assert len(rows) == 1  # consumed, not deferred, no new row

    _tick(db_session, _at(9, 17), [_row(2400.0)])  # dip again (still in cooldown)
    _tick(db_session, _at(9, 18), [_row(2600.0)])  # re-cross AFTER cooldown
    rows = _watch_rows(db_session, user_id=users.a_id)
    assert len(rows) == 2
    _assert_price_cross_row(rows[0], user_id=users.a_id, n=1, when=_at(9, 15, 30))
    _assert_price_cross_row(rows[1], user_id=users.a_id, n=2, when=_at(9, 18))


# --------------------------------------------------------------------------- #
# 4. Isolation: B has no rules, sees nothing, gets no stream frame
# --------------------------------------------------------------------------- #
def test_watch_isolation_user_b_gets_no_rules_rows_or_stream(
    client, db_session, users, india_universe, monkeypatch
):
    monkeypatch.delenv("NOTIFIER_SSE_ENABLED", raising=False)
    _put_watchlist(client, users.token_a, _items())

    # B's watchlist is the empty default; A never leaks into it.
    b_list = client.get("/api/notifications/watchlist", headers=_hdr(users.token_b))
    assert b_list.status_code == 200
    assert b_list.json()["items"] == []

    async def _scenario():
        sub_a = notifier_stream.subscribe(users.a_id, {})
        sub_b = notifier_stream.subscribe(users.b_id, {})
        try:
            _tick(db_session, _at(9, 15), [_row(2400.0)])
            _tick(db_session, _at(9, 15, 30), [_row(2600.0)])
            kind, event = await asyncio.wait_for(sub_a.queue.get(), timeout=2)
            await asyncio.sleep(0.05)  # let any (wrong) B delivery land
            return (kind, event), sub_b.queue.empty()
        finally:
            notifier_stream.unsubscribe(sub_a)
            notifier_stream.unsubscribe(sub_b)

    (kind, event), b_queue_empty = asyncio.run(_scenario())
    assert kind == "event"
    assert event["user_id"] == users.a_id
    assert b_queue_empty is True

    # DB + API isolation: exactly A's row exists; B's feed/counts are empty.
    assert len(_watch_rows(db_session, user_id=users.a_id)) == 1
    assert _watch_rows(db_session, user_id=users.b_id) == []
    b_events = client.get(
        "/api/notifications/events", headers=_hdr(users.token_b)
    ).json()
    assert b_events["events"] == []
    assert b_events["unread_count"] == 0


# --------------------------------------------------------------------------- #
# 5. Daily SMA cross emits once (landed snapshot-daily seam; see docstring)
# --------------------------------------------------------------------------- #
def test_watch_daily_sma_cross_emits_once(
    client, db_session, users, india_universe
):
    sma_alert = _alert(
        id="w10-sma-0001",
        kind="sma_cross",
        cooldown_sec=60,
        params={
            "period": 20,
            "timeframe": "1D",
            "direction": "above",
            "hysteresis_pct": 0.1,
        },
    )
    sma_alert_id = sma_alert["id"]
    _put_watchlist(client, users.token_a, _items(sma_alert))

    # Landed seam: detect_watch_sma_daily over snapshot sma20/above_sma20
    # (BACKEND §2.4 option D / tick_watch_sma_detectors did not land — see
    # module docstring deviation). Below-SMA tick seeds silently; the flip
    # tick crosses above SMA20 (hysteresis 0.1% band exit) and fires once.
    _tick(db_session, _at(9, 15), [_row(2400.0, sma20=2500.0, above_sma20=False)])
    assert _watch_rows(db_session, user_id=users.a_id) == []
    _tick(db_session, _at(9, 15, 30), [_row(2600.0, sma20=2500.0, above_sma20=True)])

    rows = _watch_rows(db_session, user_id=users.a_id)
    assert len(rows) == 1
    row = rows[0]
    payload = _payload(row)
    assert row.event_type == "watch_sma_cross"
    assert row.dedupe_key.startswith(f"watch:{users.a_id}:{sma_alert_id}:")
    assert row.dedupe_key.endswith(":1")
    assert payload.get("watch") is True
    assert _rule_id(payload) == sma_alert_id

    # Same position next tick: no flip, no second row.
    _tick(db_session, _at(9, 16), [_row(2600.0, sma20=2500.0, above_sma20=True)])
    assert len(_watch_rows(db_session, user_id=users.a_id)) == 1
