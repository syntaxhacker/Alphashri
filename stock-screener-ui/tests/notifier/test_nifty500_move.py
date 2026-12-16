"""NIFTY 500 5m-move global alert: pure detector, service tick, catalog."""

import json
import sys
from datetime import datetime, timedelta
from pathlib import Path

import pytest
from sqlalchemy.orm import sessionmaker

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

import config  # noqa: E402
import api.notifier.service as notifier_service  # noqa: E402
from api.notifier.catalog import CATALOG_BY_ID, get_event_type  # noqa: E402
from api.notifier.detectors import (  # noqa: E402
    PRICE_MOVE_COOLDOWN_SEC,
    PRICE_MOVE_RETREAT_FRACTION,
    detect_nifty500_move,
)
from api.notifier.service import (  # noqa: E402
    InMemoryDetectorStateStore,
    tick_snapshot_detectors,
)
from db.models.notifier import NotifierEvent  # noqa: E402

pytestmark = pytest.mark.unit

IST = config.IST
_SEED_DAY = 9


def at(day: int, hour: int, minute: int, second: int = 0) -> datetime:
    date = datetime.now(IST).date() + timedelta(days=day - _SEED_DAY)
    return datetime(date.year, date.month, date.day, hour, minute, second, tzinfo=IST)


T0 = at(9, 10, 0)


def row(change_5m, symbol="RELIANCE"):
    return {"symbol": symbol, "change_5m": change_5m}


def member_row(symbol="RELIANCE", change_5m=0.31):
    # change/high/low zeroed so price_move / 52W / S/R stay silent.
    return {
        "symbol": symbol,
        "sector": "ENERGY",
        "change": 0.0,
        "change_5m": change_5m,
        "close": 100.0,
        "high": 100.0,
        "low": 100.0,
    }


# --------------------------------------------------------------------------- #
# Pure detector
# --------------------------------------------------------------------------- #
class TestDetectNifty500Move:
    def test_emit_at_threshold_first_sight(self):
        state, found = detect_nifty500_move(None, row(0.31), T0)
        assert len(found) == 1
        cand = found[0]
        assert cand["event_type"] == "nifty500_move_5m"
        assert cand["entity_kind"] == "symbol"
        assert cand["entity_id"] == "RELIANCE"
        assert cand["symbol"] == "RELIANCE"
        assert cand["direction"] == "bullish"
        assert cand["severity"] == "info"
        assert cand["body"] == "RELIANCE moved +0.31% in 5m"
        assert cand["payload"] == {
            "symbol": "RELIANCE",
            "change_5m": 0.31,
            "threshold_pct": 0.3,
            "direction": "bullish",
            "market": "india",
            "universe": "NIFTY500",
        }
        assert "user_id" not in cand or cand.get("user_id") is None
        assert state["side"] == "bullish"
        assert state["last_emit_at_epoch"] == T0.timestamp()

    def test_emit_negative_first_sight(self):
        state, found = detect_nifty500_move({}, row(-0.31), T0)
        assert len(found) == 1
        assert found[0]["direction"] == "bearish"
        assert found[0]["body"] == "RELIANCE moved -0.31% in 5m"
        assert state["side"] == "bearish"

    def test_no_emit_below_threshold(self):
        state, found = detect_nifty500_move(None, row(0.29), T0)
        assert found == []
        assert not state.get("side")

    def test_missing_change_5m_no_emit(self):
        for bad in ({"symbol": "RELIANCE"}, row(None), row(float("nan"))):
            state, found = detect_nifty500_move(None, bad, T0)
            assert found == []
            assert not state.get("side")

    def test_same_side_refire_blocked_within_cooldown(self):
        state, found = detect_nifty500_move(None, row(0.4), T0)
        assert len(found) == 1
        state, found = detect_nifty500_move(state, row(0.35), T0 + timedelta(seconds=60))
        assert found == []

    def test_retreat_alone_before_cooldown_still_blocked(self):
        state, _ = detect_nifty500_move(None, row(0.4), T0)
        state, found = detect_nifty500_move(state, row(0.1), T0 + timedelta(seconds=60))
        assert found == []
        state, found = detect_nifty500_move(state, row(0.35), T0 + timedelta(seconds=120))
        assert found == []

    def test_retreat_rearm_after_cooldown_emits(self):
        state, _ = detect_nifty500_move(None, row(0.4), T0)
        state, _ = detect_nifty500_move(state, row(0.1), T0 + timedelta(seconds=60))
        when = T0 + timedelta(seconds=PRICE_MOVE_COOLDOWN_SEC + 1)
        state, found = detect_nifty500_move(state, row(0.35), when)
        assert len(found) == 1
        assert found[0]["direction"] == "bullish"
        assert state["last_emit_at_epoch"] == when.timestamp()

    def test_same_side_after_cooldown_without_retreat_blocked(self):
        state, _ = detect_nifty500_move(None, row(0.4), T0)
        when = T0 + timedelta(seconds=PRICE_MOVE_COOLDOWN_SEC + 1)
        state, found = detect_nifty500_move(state, row(0.35), when)
        assert found == []

    def test_side_flip_emits_immediately(self):
        state, _ = detect_nifty500_move(None, row(0.4), T0)
        state, found = detect_nifty500_move(state, row(-0.35), T0 + timedelta(seconds=30))
        assert len(found) == 1
        assert found[0]["direction"] == "bearish"
        assert state["side"] == "bearish"

    def test_custom_threshold(self):
        state, found = detect_nifty500_move(None, row(0.4), T0, threshold_pct=0.5)
        assert found == []
        state, found = detect_nifty500_move(state, row(0.5), T0, threshold_pct=0.5)
        assert len(found) == 1
        assert found[0]["payload"]["threshold_pct"] == 0.5

    def test_retreat_band_uses_price_move_fraction(self):
        # +0.17% is below 0.3*0.6=0.18 (retreat); +0.19% is not.
        state, _ = detect_nifty500_move(None, row(0.4), T0)
        state, _ = detect_nifty500_move(
            state, row(0.3 * PRICE_MOVE_RETREAT_FRACTION + 0.01), T0 + timedelta(seconds=60)
        )
        when = T0 + timedelta(seconds=PRICE_MOVE_COOLDOWN_SEC + 1)
        _, found = detect_nifty500_move(state, row(0.35), when)
        assert found == []


# --------------------------------------------------------------------------- #
# Catalog + prefs defaults
# --------------------------------------------------------------------------- #
def test_catalog_contains_type_default_on():
    entry = get_event_type("nifty500_move_5m")
    assert entry is not None
    assert CATALOG_BY_ID["nifty500_move_5m"] is entry
    assert entry.label == "NIFTY 500 · 5m move"
    assert entry.entity_kind == "symbol"
    assert entry.default_enabled is True
    assert entry.default_severity == "info"
    assert entry.thresholds["change_5m_pct"] == 0.3
    assert entry.thresholds["cooldown_sec"] == PRICE_MOVE_COOLDOWN_SEC
    assert entry.thresholds["retreat_fraction"] == PRICE_MOVE_RETREAT_FRACTION

    from api.notifier.router import _default_prefs

    pref = _default_prefs()["types"]["nifty500_move_5m"]
    assert pref["enabled"] is True
    assert pref["telegram"] is False


# --------------------------------------------------------------------------- #
# Service tick
# --------------------------------------------------------------------------- #
@pytest.fixture
def session(test_db_engine):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    db = factory()
    try:
        yield db
    finally:
        db.close()


@pytest.fixture(autouse=True)
def _isolation(monkeypatch):
    def _reset():
        notifier_service._SR_BOOK_CACHE.update(
            {"date": None, "books": {}, "missing_at": {}, "logged_missing": set()}
        )
        notifier_service.bust_nifty500_members_cache()
        notifier_service.bust_nifty500_digest_buffer()

    _reset()
    monkeypatch.delenv("NOTIFIER_NIFTY500_MOVE_5M_PCT", raising=False)
    monkeypatch.delenv("NOTIFIER_NIFTY500_DIGEST", raising=False)
    yield
    _reset()


def _envelope(rows):
    return {"rows": rows, "aggregates": {"sector_flow": []}, "stale": False, "age_sec": 1}


def _tick(session, store, rows, when=None):
    return tick_snapshot_detectors(
        session,
        store,
        now=when or T0,
        snapshot_fn=lambda _u, _l: _envelope(rows),
        week52_refs={},
        session_open=True,
    )


def _events(session):
    return session.query(NotifierEvent).order_by(NotifierEvent.id).all()


def test_service_member_above_threshold_emits_one_global_event(session, monkeypatch):
    monkeypatch.setattr(
        notifier_service, "_cached_nifty500_members", lambda: {"RELIANCE"}
    )
    store = InMemoryDetectorStateStore()
    summary = _tick(session, store, [member_row(change_5m=0.31)])
    assert summary["skipped"] is False
    assert summary["by_type"].get("nifty500_move_5m") == 1

    events = _events(session)
    assert len(events) == 1
    event = events[0]
    assert event.event_type == "nifty500_move_5m"
    assert event.user_id is None
    assert event.symbol == "RELIANCE"
    assert event.direction == "bullish"
    assert event.severity == "info"
    assert event.body == "RELIANCE moved +0.31% in 5m"
    payload = json.loads(event.payload_json)
    assert payload["change_5m"] == 0.31
    assert payload["threshold_pct"] == 0.3
    assert payload["direction"] == "bullish"
    assert payload["market"] == "india"
    assert payload["universe"] == "NIFTY500"
    assert store.get("symbol:RELIANCE:nifty500_5m", now=T0)["side"] == "bullish"


def test_service_member_below_threshold_none(session, monkeypatch):
    monkeypatch.setattr(
        notifier_service, "_cached_nifty500_members", lambda: {"RELIANCE"}
    )
    summary = _tick(session, InMemoryDetectorStateStore(), [member_row(change_5m=0.29)])
    assert summary["by_type"].get("nifty500_move_5m", 0) == 0
    assert _events(session) == []


def test_service_non_member_none(session, monkeypatch):
    monkeypatch.setattr(notifier_service, "_cached_nifty500_members", lambda: {"TCS"})
    summary = _tick(session, InMemoryDetectorStateStore(), [member_row(change_5m=2.0)])
    assert summary["by_type"].get("nifty500_move_5m", 0) == 0
    assert _events(session) == []


def test_service_member_missing_change_5m_none(session, monkeypatch):
    monkeypatch.setattr(
        notifier_service, "_cached_nifty500_members", lambda: {"RELIANCE"}
    )
    row = member_row()
    del row["change_5m"]
    summary = _tick(session, InMemoryDetectorStateStore(), [row])
    assert summary["by_type"].get("nifty500_move_5m", 0) == 0
    assert _events(session) == []


def test_service_real_membership_loader(session):
    from chart_patterns.index_members import members_for_index

    assert "RELIANCE" in members_for_index("NIFTY500")
    summary = _tick(session, InMemoryDetectorStateStore(), [member_row(change_5m=-0.31)])
    assert summary["by_type"].get("nifty500_move_5m") == 1
    event = _events(session)[0]
    assert event.direction == "bearish"
    assert event.body == "RELIANCE moved -0.31% in 5m"


def test_service_membership_load_failure_skips_limb(session, monkeypatch):
    def _boom(_index_id):
        raise RuntimeError("constituents unavailable")

    monkeypatch.setattr("chart_patterns.index_members.members_for_index", _boom)
    notifier_service.bust_nifty500_members_cache()
    summary = _tick(session, InMemoryDetectorStateStore(), [member_row(change_5m=0.31)])
    assert summary["skipped"] is False
    assert summary["by_type"].get("nifty500_move_5m", 0) == 0
    assert _events(session) == []


def test_service_env_threshold_override_and_clamp(session, monkeypatch):
    monkeypatch.setattr(
        notifier_service, "_cached_nifty500_members", lambda: {"RELIANCE"}
    )
    monkeypatch.setenv("NOTIFIER_NIFTY500_MOVE_5M_PCT", "0.5")
    summary = _tick(session, InMemoryDetectorStateStore(), [member_row(change_5m=0.4)])
    assert summary["by_type"].get("nifty500_move_5m", 0) == 0
    assert _events(session) == []

    summary = _tick(
        session,
        InMemoryDetectorStateStore(),
        [member_row(change_5m=0.6)],
        when=T0 + timedelta(seconds=30),
    )
    assert summary["by_type"].get("nifty500_move_5m") == 1
    assert json.loads(_events(session)[0].payload_json)["threshold_pct"] == 0.5

    resolve = notifier_service._nifty500_move_threshold_pct
    monkeypatch.setenv("NOTIFIER_NIFTY500_MOVE_5M_PCT", "10")
    assert resolve() == 2.0
    monkeypatch.setenv("NOTIFIER_NIFTY500_MOVE_5M_PCT", "0.001")
    assert resolve() == 0.05
    monkeypatch.setenv("NOTIFIER_NIFTY500_MOVE_5M_PCT", "bogus")
    assert resolve() == 0.3
    monkeypatch.delenv("NOTIFIER_NIFTY500_MOVE_5M_PCT")
    assert resolve() == 0.3


# --------------------------------------------------------------------------- #
# Digest mode (env NOTIFIER_NIFTY500_DIGEST=1; default off)
# --------------------------------------------------------------------------- #
def _enable_digest(monkeypatch):
    monkeypatch.setenv("NOTIFIER_NIFTY500_DIGEST", "1")


def test_digest_env_parsing(monkeypatch):
    enabled = notifier_service._nifty500_digest_enabled
    monkeypatch.delenv("NOTIFIER_NIFTY500_DIGEST", raising=False)
    assert enabled() is False
    for raw, expected in (("1", True), ("true", True), ("0", False), ("bogus", False)):
        monkeypatch.setenv("NOTIFIER_NIFTY500_DIGEST", raw)
        assert enabled() is expected


class TestAggregateCandidates:
    def test_sorts_by_abs_dedupes_last_wins_and_windows(self):
        cands = [
            {"symbol": "RELIANCE", "change_5m": 0.31, "direction": "bullish"},
            {
                "symbol": "TCS",
                "direction": "bearish",
                "payload": {"symbol": "TCS", "change_5m": -0.5, "direction": "bearish"},
            },
            {"symbol": "TCS", "change_5m": -0.9, "direction": "bearish"},
            {"symbol": "INFY", "change_5m": 0.5},
            {"symbol": "BAD", "change_5m": float("nan")},
            {"change_5m": 1.0},
        ]
        payload = notifier_service.aggregate_candidates(
            cands, window_start=T0, window_end=T0 + timedelta(seconds=300)
        )
        assert payload["digest"] is True
        assert payload["window_start"] == T0.isoformat()
        assert payload["window_end"] == (T0 + timedelta(seconds=300)).isoformat()
        assert payload["count"] == 3
        assert payload["movers"] == [
            {"symbol": "TCS", "change_5m": -0.9, "direction": "bearish"},
            {"symbol": "INFY", "change_5m": 0.5, "direction": "bullish"},
            {"symbol": "RELIANCE", "change_5m": 0.31, "direction": "bullish"},
        ]

    def test_top_n_limit_keeps_total_count(self):
        cands = [
            {"symbol": f"SYM{i:02d}", "change_5m": 0.31 + i * 0.01, "direction": "bullish"}
            for i in range(12)
        ]
        payload = notifier_service.aggregate_candidates(cands)
        assert payload["count"] == 12
        assert len(payload["movers"]) == 10
        assert payload["movers"][0]["symbol"] == "SYM11"
        assert payload["movers"][-1]["symbol"] == "SYM02"
        assert payload["window_start"] is None


def test_digest_on_buffers_then_emits_once_on_bucket_close(session, monkeypatch):
    _enable_digest(monkeypatch)
    monkeypatch.setattr(
        notifier_service,
        "_cached_nifty500_members",
        lambda: {"RELIANCE", "TCS", "INFY"},
    )
    store = InMemoryDetectorStateStore()
    summary = _tick(
        session,
        store,
        [
            member_row(change_5m=0.31),
            member_row("INFY", change_5m=0.10),
            member_row("OUTSIDER", change_5m=2.0),
        ],
    )
    assert summary["by_type"].get("nifty500_move_5m", 0) == 0
    assert _events(session) == []
    assert store.get("symbol:RELIANCE:nifty500_5m", now=T0)["side"] == "bullish"

    summary = _tick(
        session,
        store,
        [member_row("TCS", change_5m=-0.50)],
        when=T0 + timedelta(seconds=60),
    )
    assert summary["by_type"].get("nifty500_move_5m", 0) == 0
    assert _events(session) == []

    summary = _tick(session, store, [], when=T0 + timedelta(seconds=300))
    assert summary["by_type"].get("nifty500_move_5m") == 1
    events = _events(session)
    assert len(events) == 1
    event = events[0]
    assert event.event_type == "nifty500_move_5m"
    assert event.user_id is None
    assert event.entity_kind == "index"
    assert event.entity_id == "NIFTY500"
    assert event.symbol is None
    assert event.direction is None
    assert event.severity == "info"
    assert event.title == "NIFTY 500 movers"
    assert event.body == "NIFTY 500 movers: TCS -0.50%, RELIANCE +0.31%"
    payload = json.loads(event.payload_json)
    assert payload == {
        "digest": True,
        "window_start": T0.isoformat(),
        "window_end": (T0 + timedelta(seconds=300)).isoformat(),
        "movers": [
            {"symbol": "TCS", "change_5m": -0.5, "direction": "bearish"},
            {"symbol": "RELIANCE", "change_5m": 0.31, "direction": "bullish"},
        ],
        "count": 2,
    }
    assert event.dedupe_key == f"digest:{int(T0.timestamp()) // 300}"

    summary = _tick(session, store, [], when=T0 + timedelta(seconds=360))
    assert summary["emitted"] == 0
    assert summary["by_type"].get("nifty500_move_5m", 0) == 0
    assert len(_events(session)) == 1


def test_digest_on_tick_gap_flushes_missed_bucket(session, monkeypatch):
    _enable_digest(monkeypatch)
    monkeypatch.setattr(
        notifier_service, "_cached_nifty500_members", lambda: {"RELIANCE"}
    )
    store = InMemoryDetectorStateStore()
    _tick(session, store, [member_row(change_5m=0.31)], when=T0 + timedelta(seconds=60))
    assert _events(session) == []

    summary = _tick(session, store, [], when=T0 + timedelta(seconds=17 * 60))
    assert summary["by_type"].get("nifty500_move_5m") == 1
    events = _events(session)
    assert len(events) == 1
    payload = json.loads(events[0].payload_json)
    assert payload["window_start"] == T0.isoformat()
    assert payload["window_end"] == (T0 + timedelta(seconds=300)).isoformat()
    assert payload["count"] == 1
    assert payload["movers"] == [
        {"symbol": "RELIANCE", "change_5m": 0.31, "direction": "bullish"}
    ]


def test_digest_on_top10_count_and_more_suffix(session, monkeypatch):
    _enable_digest(monkeypatch)
    symbols = {f"SYM{i:02d}" for i in range(12)}
    monkeypatch.setattr(notifier_service, "_cached_nifty500_members", lambda: set(symbols))
    store = InMemoryDetectorStateStore()
    rows = [
        member_row(symbol, change_5m=0.31 + i * 0.01)
        for i, symbol in enumerate(sorted(symbols))
    ]
    _tick(session, store, rows)
    assert _events(session) == []

    _tick(session, store, [], when=T0 + timedelta(seconds=300))
    events = _events(session)
    assert len(events) == 1
    payload = json.loads(events[0].payload_json)
    assert payload["count"] == 12
    assert len(payload["movers"]) == 10
    assert payload["movers"][0] == {
        "symbol": "SYM11",
        "change_5m": 0.31 + 11 * 0.01,
        "direction": "bullish",
    }
    assert events[0].body.startswith("NIFTY 500 movers: SYM11 +0.42%")
    assert events[0].body.endswith("(+2 more)")


def test_digest_off_emits_immediately(session, monkeypatch):
    monkeypatch.setenv("NOTIFIER_NIFTY500_DIGEST", "0")
    monkeypatch.setattr(
        notifier_service, "_cached_nifty500_members", lambda: {"RELIANCE"}
    )
    summary = _tick(session, InMemoryDetectorStateStore(), [member_row(change_5m=0.31)])
    assert summary["by_type"].get("nifty500_move_5m") == 1
    events = _events(session)
    assert len(events) == 1
    assert events[0].symbol == "RELIANCE"
    assert events[0].body == "RELIANCE moved +0.31% in 5m"
