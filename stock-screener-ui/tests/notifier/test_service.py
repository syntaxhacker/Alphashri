"""Service tick tests: stores, dedupe insert, gating, orchestration wiring."""

import asyncio
import json
import logging
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy.orm import sessionmaker

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

import config  # noqa: E402
import api.notifier.service as notifier_service  # noqa: E402
from api.notifier.service import (  # noqa: E402
    DbDetectorStateStore,
    InMemoryDetectorStateStore,
    create_event,
    is_universe_open,
    notifier_loop,
    run_notifier_tick,
    tick_eod_reconcile,
    tick_index_detectors,
    tick_pattern_detectors,
    tick_retention_prune,
    tick_snapshot_detectors,
)
from api.notifier.telegram import reset_rate_limiter  # noqa: E402
from db.models import UserSavedConfig  # noqa: E402
from db.models.chart_patterns import PatternComputeJob, PatternHit  # noqa: E402
from db.models.notifier import NotifierEvent, NotifierRead  # noqa: E402
from db.models.user import User  # noqa: E402
import trading.telegram_notifier as tgn  # noqa: E402

pytestmark = pytest.mark.unit

IST = config.IST
ET = ZoneInfo("America/New_York")
CR = 10_000_000
M = 1_000_000


# Seed-day anchor: the suite was authored with 2026-12-09 as "today", so
# day=9 means real IST today and larger days are offsets from it (10 =
# tomorrow). A fixed past date broke once real IST passed Dec 11: session
# state expiry (tick date + 2d) is compared to the real clock in
# _is_expired, so seeded state expired between ticks and detectors
# re-seeded forever instead of emitting. Weekday-pinned fixtures (the
# Sunday gates) stay absolute datetimes at their call sites.
_SEED_DAY = 9


def at(day: int, hour: int, minute: int, second: int = 0) -> datetime:
    date = datetime.now(IST).date() + timedelta(days=day - _SEED_DAY)
    return datetime(date.year, date.month, date.day, hour, minute, second, tzinfo=IST)


def at_et(hour: int, minute: int, second: int = 0) -> datetime:
    date = datetime.now(ET).date()
    return datetime(date.year, date.month, date.day, hour, minute, second, tzinfo=ET)


@pytest.fixture
def session(test_db_engine):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    db = factory()
    try:
        yield db
    finally:
        db.close()


@pytest.fixture(autouse=True)
def _sr_isolation(monkeypatch):
    # Module-level SR book cache persists across tests (the week52 cache has
    # the same latent shape); reset it and neutralize operator env so no
    # other test inherits books or an allowlist/cap from a previous case.
    def _reset():
        notifier_service._SR_BOOK_CACHE.update(
            {"date": None, "books": {}, "missing_at": {}, "logged_missing": set()}
        )
        notifier_service.bust_nifty500_members_cache()

    _reset()
    monkeypatch.delenv("NOTIFIER_SR_SYMBOLS", raising=False)
    monkeypatch.delenv("NOTIFIER_SR_MAX_SYMBOLS", raising=False)
    # NIFTY500 limb is covered in test_nifty500_move.py; stub membership empty
    # here so legacy tick expectations (RELIANCE rows) stay focused.
    monkeypatch.setattr(notifier_service, "_cached_nifty500_members", lambda: set())
    yield
    _reset()


def candidate(dedupe_key="move:RELIANCE:bullish:1", **overrides):
    fields = {
        "event_type": "price_move_spike",
        "entity_kind": "symbol",
        "entity_id": "RELIANCE",
        "symbol": "RELIANCE",
        "sector": None,
        "direction": "bullish",
        "severity": "warning",
        "title": "RELIANCE moved",
        "body": "seeded candidate",
        "payload": {"change_5m": 3.5},
        "dedupe_key": dedupe_key,
        "source_job_id": None,
        "occurred_at": at(9, 10, 0),
    }
    fields.update(overrides)
    return fields


def event_types(db):
    return [
        row.event_type
        for row in db.query(NotifierEvent).order_by(NotifierEvent.id).all()
    ]


def test_create_event_insert_or_ignore_on_dedupe_key(session):
    event, created = create_event(session, candidate())
    assert created is True and event.id is not None
    session.commit()

    again, created = create_event(session, candidate())
    assert again is None and created is False
    session.commit()
    assert db_count(session) == 1


def db_count(db) -> int:
    return db.query(NotifierEvent).count()


def test_db_detector_state_store_roundtrip_overwrite_and_expiry(session):
    store = DbDetectorStateStore(session)
    store.put("sector:BANKING", {"confirmed_sign": -1, "samples": []})
    session.commit()
    assert store.get("sector:BANKING") == {"confirmed_sign": -1, "samples": []}

    store.put("sector:BANKING", {"confirmed_sign": 1, "samples": []})
    session.commit()
    assert store.get("sector:BANKING")["confirmed_sign"] == 1

    past = datetime.now(timezone.utc) - timedelta(minutes=1)
    store.put("sector:EXPIRED", {"x": 1}, expires_at=past)
    session.commit()
    assert store.get("sector:EXPIRED") is None


def test_inmemory_detector_state_store_expiry():
    store = InMemoryDetectorStateStore({"k": {"v": 1}})
    assert store.get("k") == {"v": 1}
    store.put("k", {"v": 2}, expires_at=datetime.now(timezone.utc) - timedelta(seconds=1))
    assert store.get("k") is None


def test_stream_rows_applies_yield_per_window_and_consumes_all():
    class _FakeQuery:
        def __init__(self, rows):
            self.rows = rows
            self.options = {}

        def execution_options(self, **kwargs):
            self.options.update(kwargs)
            return self

        def __iter__(self):
            return iter(self.rows)

    query = _FakeQuery(list(range(7)))
    assert list(notifier_service._stream_rows(query, batch_size=3)) == list(range(7))
    assert query.options == {"yield_per": 3}  # bounded fetch, no truncation


def test_stream_rows_falls_back_for_plain_iterables():
    assert list(notifier_service._stream_rows([1, 2, 3])) == [1, 2, 3]


def test_db_reloaded_naive_ist_expiry_expires_at_intended_instant(session):
    # V620 B1: expires_at is written aware-IST (see _session_state_expires_at)
    # but SQLite strips tzinfo on storage, so a reloaded row carries naive
    # IST digits. Anchoring those digits to UTC honoured the state 5.5h
    # past its intended expiry; anchor naive->IST instead.
    store = DbDetectorStateStore(session)
    now_ist = datetime.now(IST)
    store.put(
        "sector:IST-EXPIRED", {"x": 1}, expires_at=now_ist - timedelta(hours=1)
    )
    session.commit()
    session.expunge_all()
    assert store.get("sector:IST-EXPIRED") is None

    store.put(
        "sector:IST-FRESH", {"x": 2}, expires_at=now_ist + timedelta(hours=1)
    )
    session.commit()
    session.expunge_all()
    assert store.get("sector:IST-FRESH") == {"x": 2}


def test_detector_state_expiry_honours_logical_now_at_session_boundary(session):
    # V914: a Dec-9 logical tick seeds session state expiring 2026-12-11
    # 00:00 IST. Under that logical now the state lives even once wall
    # clock passes the boundary; at expiry (<=) it dies.
    # Pinned, not at(): at() is absolute here but relative on develop (merge drift).
    logical = datetime(2026, 12, 9, 10, 0, tzinfo=IST)
    expires = notifier_service._session_state_expires_at(logical)
    assert expires == datetime(2026, 12, 11, 0, 0, tzinfo=IST)

    memory = InMemoryDetectorStateStore()
    memory.put("sector:BOUNDARY", {"x": 1}, expires_at=expires)
    assert memory.get("sector:BOUNDARY", now=logical) == {"x": 1}
    assert memory.get("sector:BOUNDARY", now=expires - timedelta(seconds=1)) == {"x": 1}
    assert memory.get("sector:BOUNDARY", now=expires) is None

    db_store = DbDetectorStateStore(session)
    db_store.put("sector:BOUNDARY", {"x": 1}, expires_at=expires)
    session.commit()
    session.expunge_all()  # naive-IST reload path, as in prod SQLite reads
    assert db_store.get("sector:BOUNDARY", now=logical) == {"x": 1}
    assert db_store.get("sector:BOUNDARY", now=expires) is None


def test_session_gates_india_and_us_helpers():
    sunday = datetime(2026, 12, 13, 10, 0, tzinfo=IST)  # 2026-12-13 is a Sunday
    assert is_universe_open("all_equity", sunday) is False
    assert is_universe_open("us", sunday) is False
    # Wednesday 15:00 UTC == 10:00 ET, inside the US session (no DB needed).
    wed_us_morning = datetime(2026, 12, 9, 15, 0, tzinfo=timezone.utc)
    assert is_universe_open("us", wed_us_morning) is True


def snapshot_envelope(rows, sector_flow=None, *, stale=False, age_sec=1):
    return {
        "rows": rows,
        "aggregates": {"sector_flow": sector_flow or []},
        "stale": stale,
        "age_sec": age_sec,
    }


def reliance_row(**overrides):
    row = {
        "symbol": "RELIANCE",
        "sector": "ENERGY",
        "change": 6.0,
        "change_5m": 4.0,
        "close": 2550.0,
        "high": 2600.0,
        "low": 2400.0,
    }
    row.update(overrides)
    return row


def _sr_resistance_level(**overrides):
    level = {
        "level_key": "lvlR100", "id": "r100id", "symbol": "RELIANCE",
        "timeframe": "1D", "as_of": "2026-12-08", "kind": "resistance",
        "source": "price_action", "geometry": "horizontal", "side": "above",
        "price": 100.0, "strength": 0.8, "touches": 2, "label": "Resistance",
    }
    level.update(overrides)
    return level


SR_RES = _sr_resistance_level()


def _sr_row(close, **overrides):
    # change/change_5m zeroed so price_move stays silent unless a case says
    # otherwise; high/low track close unless overridden (52W cases).
    row = reliance_row(
        change=0.0, change_5m=0.0, close=close, high=close, low=close,
        fno=True, value_traded=50 * CR,
    )
    row.update(overrides)
    return row


def _sr_tick(session, store, when, rows, **overrides):
    kwargs = {
        "now": when,
        "snapshot_fn": lambda _u, _l: snapshot_envelope(rows),
        "week52_refs": {},
        "session_open": True,
    }
    kwargs.update(overrides)
    return tick_snapshot_detectors(session, store, **kwargs)


def vol_spike_row(**overrides):
    # Override reliance_row defaults so price_move cannot also fire.
    row = reliance_row(
        change=2.0,
        change_5m=0.5,
        relative_volume=6.0,
        value_traded=50 * CR,
        volume=1_000_000.0,
        avg_volume=150_000.0,
    )
    row.update(overrides)
    return row


def index_row(cp, *, symbol="^NSEI", price=None, **extra):
    row = {
        "symbol": symbol,
        "price": price if price is not None else round(25000 * (1 + cp / 100.0), 2),
        "change_percent": cp,
        "prev_close": 25000.0,
        "source": "yahoo",
    }
    row.update(extra)
    return row


def _drive_index_timeline(session, store):
    """§A.3 spike timeline through the sync tick; returns the final summary."""
    start = at(9, 10, 0)
    summary = None
    for i in range(10):  # 10:00..10:04:30 flat
        summary = tick_index_detectors(
            session, store, now=start + timedelta(seconds=30 * i),
            index_rows={"NIFTY": index_row(0.0)}, session_open=True,
        )
    for when, cp in ((at(9, 10, 5), 0.10), (at(9, 10, 5, 30), 0.45), (at(9, 10, 6), 0.50)):
        summary = tick_index_detectors(
            session, store, now=when,
            index_rows={"NIFTY": index_row(cp)}, session_open=True,
        )
    return summary


def test_tick_snapshot_closed_market_is_noop(session):
    def exploding_snapshot(_universe, _limit):
        raise AssertionError("snapshot must not be sampled while closed")

    store = InMemoryDetectorStateStore()
    summary = tick_snapshot_detectors(
        session, store, now=datetime(2026, 12, 13, 10, 0, tzinfo=IST), snapshot_fn=exploding_snapshot
    )
    assert summary["skipped"] is True
    assert summary["reason"] == "market_closed"
    assert summary["emitted"] == 0
    assert store.get("sector:BANKING") is None
    assert db_count(session) == 0


def test_tick_snapshot_stale_envelope_skipped(session):
    envelope = snapshot_envelope([reliance_row()], stale=True, age_sec=999)
    summary = tick_snapshot_detectors(
        session,
        InMemoryDetectorStateStore(),
        now=at(9, 10, 20),
        snapshot_fn=lambda _u, _l: envelope,
        week52_refs={},
        session_open=True,
    )
    assert summary["skipped"] is True
    assert summary["reason"] == "stale_snapshot"
    assert db_count(session) == 0


def test_tick_snapshot_tv_cookies_warn_once_backoff_and_no_traceback(
    session, caplog, monkeypatch
):
    from api.tv.client import TvCookiesUnavailable

    monkeypatch.setattr(notifier_service, "_TV_COOKIES_WARNED_UNIVERSES", set())
    monkeypatch.setattr(notifier_service, "_TV_COOKIES_BACKOFF", {})
    calls = []

    def _raise_cookies(_universe, _limit=None):
        calls.append(_universe)
        raise TvCookiesUnavailable("TradingView cookies unavailable")

    with caplog.at_level(logging.DEBUG, logger="api.notifier.service"):
        first = tick_snapshot_detectors(
            session, now=at_et(10, 5), universe="us",
            snapshot_fn=_raise_cookies, session_open=True,
        )
        second = tick_snapshot_detectors(
            session, now=at_et(10, 6), universe="us",
            snapshot_fn=_raise_cookies, session_open=True,
        )

    for summary in (first, second):
        assert summary["skipped"] is True
        assert summary["reason"] == "tv_cookies_unavailable"
    assert calls == ["us"]  # second tick is inside the backoff window: no work
    warnings = [
        record
        for record in caplog.records
        if record.levelno >= logging.WARNING
        and "cookies unavailable" in record.getMessage()
    ]
    assert len(warnings) == 1  # one warning per failure episode, not per tick
    assert warnings[0].exc_info is None  # no operator-facing traceback
    debug_detail = [
        record
        for record in caplog.records
        if record.levelno == logging.DEBUG and "TV cookies detail" in record.getMessage()
    ]
    assert len(debug_detail) == 1
    assert debug_detail[0].exc_info is not None  # traceback kept at debug


def test_tick_snapshot_warmup_seed_then_move_and_52w_emit_once(session):
    refs = {"RELIANCE": {"high": 2500.0, "low": 2000.0, "close": 2400.0}}
    envelope = snapshot_envelope(
        [reliance_row()],
        sector_flow=[
            {
                "sector": "BANKING",
                "signed_turnover": -60 * CR,
                "turnover": 6000 * CR,
                "median_change": -0.3,
            }
        ],
    )
    store = InMemoryDetectorStateStore()

    # Tick 1: first sight seeds price-move state (no move emit); the 52W
    # detector is stateless against the EOD reference, so the touch emits.
    first = tick_snapshot_detectors(
        session, store, now=at(9, 10, 0, 0), snapshot_fn=lambda _u, _l: envelope,
        week52_refs=refs, session_open=True,
    )
    assert first["emitted"] == 1
    assert event_types(session) == ["stock_52w_high_touch"]

    # Tick 2: seeded move fires; the 52W candidate dedupes to the same row.
    second = tick_snapshot_detectors(
        session, store, now=at(9, 10, 0, 30), snapshot_fn=lambda _u, _l: envelope,
        week52_refs=refs, session_open=True,
    )
    assert second["emitted"] == 1
    assert second["duplicates"] >= 1

    # Tick 3: move is disarmed/cooldown; still exactly one row per dedupe key.
    third = tick_snapshot_detectors(
        session, store, now=at(9, 10, 1, 0), snapshot_fn=lambda _u, _l: envelope,
        week52_refs=refs, session_open=True,
    )
    assert third["emitted"] == 0
    assert sorted(event_types(session)) == [
        "price_move_spike",
        "stock_52w_high_touch",
    ]
    assert db_count(session) == 2


def test_tick_snapshot_sector_flip_sustained_through_service(session):
    store = InMemoryDetectorStateStore()
    signed_box = {"signed": -60.0}

    def fake_snapshot(_universe, _limit):
        return snapshot_envelope(
            [],
            sector_flow=[
                {
                    "sector": "BANKING",
                    "signed_turnover": signed_box["signed"] * CR,
                    "turnover": 6000 * CR,
                    "median_change": 0.3 if signed_box["signed"] > 0 else -0.3,
                }
            ],
        )

    start = at(9, 10, 15)
    for i in range(21):
        tick_snapshot_detectors(
            session, store, now=start + timedelta(seconds=30 * i),
            snapshot_fn=fake_snapshot, week52_refs={}, session_open=True,
        )
    assert event_types(session) == []

    signed_box["signed"] = 60.0
    nxt = start + timedelta(seconds=30 * 21)
    for i in range(3):
        tick_snapshot_detectors(
            session, store, now=nxt + timedelta(seconds=30 * i),
            snapshot_fn=fake_snapshot, week52_refs={}, session_open=True,
        )
    assert event_types(session) == ["sector_turn_bullish"]


def test_tick_snapshot_circuit_breaker_caps_at_60_per_minute(session):
    rows = [
        {
            "symbol": f"SYM{i:03d}",
            "sector": "MISC",
            "change": 0.0,
            "change_5m": 0.0,
            "close": 2000.0,
            "high": 2100.0,
            "low": 1900.0,
        }
        for i in range(65)
    ]
    refs = {row["symbol"]: {"high": 2000.0, "low": 1000.0} for row in rows}
    summary = tick_snapshot_detectors(
        session,
        InMemoryDetectorStateStore(),
        now=at(9, 10, 30),
        snapshot_fn=lambda _u, _l: snapshot_envelope(rows),
        week52_refs=refs,
        session_open=True,
    )
    assert summary["candidates"] == 65
    assert summary["emitted"] == 60
    assert summary["suppressed"] == 5
    assert db_count(session) == 60


def _pattern_job(db, job_id, hits, universe="nifty500"):
    job = PatternComputeJob(
        id=job_id,
        universe=universe,
        timeframe="1D",
        status="completed",
        total=100,
        done=100,
    )
    db.add(job)
    db.flush()
    for hit_fields in hits:
        db.add(PatternHit(job_id=job_id, timeframe="1D", **hit_fields))
    db.commit()
    return job


def _hit(symbol, status, **overrides):
    fields = {
        "symbol": symbol,
        "pattern_id": "double_bottom",
        "pattern_name": "Double Bottom",
        "family": "reversal",
        "direction": "bullish",
        "status": status,
        "confidence": 80.0,
        "range_pos": 90.0,
        "start_date": "2026-11-03",
        "end_date": "2026-12-09",
        "breakout_level": 2500.0,
        "volume_confirmed": False,
    }
    fields.update(overrides)
    return fields


def test_tick_pattern_detectors_seeds_then_transitions(session):
    store = InMemoryDetectorStateStore()
    infy_payload = json.dumps(
        {"trendlines": [[{"t": "2026-12-01", "price": 1000.0}, {"t": "2026-12-09", "price": 1010.0}]]}
    )
    _pattern_job(
        session,
        "job1",
        [
            _hit("RELIANCE", "confirmed"),
            _hit("INFY", "forming", breakout_level=1000.0, payload_json=infy_payload),
        ],
    )
    seeded = tick_pattern_detectors(session, store, now=at(9, 10, 15), session_open=True)
    assert seeded["emitted"] == 0  # first job only seeds the baseline
    assert db_count(session) == 0

    _pattern_job(
        session,
        "job2",
        [
            _hit("RELIANCE", "failed"),
            _hit("INFY", "confirmed", breakout_level=1000.0, payload_json=infy_payload),
        ],
    )
    # finished_at ordering: job2 was inserted second but finished_at is NULL
    # for both in fixtures, so bump it deterministically before ticking.
    session.query(PatternComputeJob).filter_by(id="job2").update(
        {PatternComputeJob.finished_at: datetime(2026, 12, 9, 10, 15)}
    )
    session.commit()

    summary = tick_pattern_detectors(
        session, store, now=at(9, 10, 30),
        last_close_by_symbol={"INFY": 1020.0},  # +2% vs trigger 1000 (read-time)
        session_open=True,
    )
    assert summary["emitted"] == 2
    rows = session.query(NotifierEvent).order_by(NotifierEvent.id).all()
    assert sorted(row.event_type for row in rows) == [
        "pattern_breakout",
        "pattern_failed",
    ]
    assert all(row.source_job_id == "job2" for row in rows)
    breakout = next(row for row in rows if row.event_type == "pattern_breakout")
    payload = json.loads(breakout.payload_json)
    assert payload["pct_to_trigger"] == pytest.approx(2.0)
    assert payload["breakout_score"] >= 50

    # Watermark: re-ticking with no new completed job emits nothing new.
    again = tick_pattern_detectors(session, store, now=at(9, 11, 0), session_open=True)
    assert again["emitted"] == 0
    assert db_count(session) == 2


# --------------------------------------------------------------------------- #
# Market-session gate for the pattern limb (no notifications while closed)
# --------------------------------------------------------------------------- #
#: Wednesday 2026-12-09 — a plain trading day, so the IST session bounds are
#: the only gate in play. Weekday fixtures stay absolute: the suite's ``at()``
#: helper is relative to "today", which drifts onto weekends.
WED_OPEN = datetime(2026, 12, 9, 10, 15, tzinfo=IST)
#: Saturday 2026-12-12 13:35 IST — the exact timestamp of the reported alert.
SAT_ALERT = datetime(2026, 12, 12, 13, 35, tzinfo=IST)
SUN_NOON = datetime(2026, 12, 13, 12, 0, tzinfo=IST)


def _seed_pattern_baseline(session, store, *, now=WED_OPEN):
    """Seed one confirmed pattern and return the store holding the baseline."""
    _pattern_job(session, "job1", [_hit("RELIANCE", "confirmed")], universe="nifty50")
    seeded = tick_pattern_detectors(session, store, now=now, session_open=True)
    assert seeded["emitted"] == 0
    # Judge expiry on the tick's logical clock: a bare get() defaults to the
    # wall clock, which passes this Dec-9-seeded state's Dec-16 expiry even
    # though tick-internal reads (now=now_ist) still see the baseline.
    assert store.get("pattern:nifty50:1D", now=now)["job_id"] == "job1"
    return store


def _seed_failed_pattern_job(session):
    _pattern_job(session, "job2", [_hit("RELIANCE", "failed")], universe="nifty50")
    session.query(PatternComputeJob).filter_by(id="job2").update(
        {PatternComputeJob.finished_at: datetime(2026, 12, 9, 10, 15)}
    )
    session.commit()


def test_tick_pattern_detectors_closed_market_emits_nothing_and_keeps_baseline(session):
    """A closed market must not produce pattern notifications.

    Incident shape (2026-12-12): a closed-market rescan became a zero-hit
    "reuse" scan job and the diff reported every confirmed pattern as
    vanished — 14 alerts per rescan on a Saturday.
    """
    store = _seed_pattern_baseline(session, InMemoryDetectorStateStore())
    _seed_failed_pattern_job(session)

    closed = tick_pattern_detectors(session, store, now=SAT_ALERT)
    assert closed["skipped"] is True and closed["reason"] == "market_closed"
    assert closed["skipped_closed"] == 1
    assert closed["emitted"] == 0
    assert db_count(session) == 0
    # No state write while closed: the baseline survives the closed window.
    assert store.get("pattern:nifty50:1D", now=SAT_ALERT)["job_id"] == "job1"

    # The diff resumes at the next open and reports the transition once.
    reopened = tick_pattern_detectors(session, store, now=WED_OPEN, session_open=True)
    assert reopened["emitted"] == 1
    assert event_types(session) == ["pattern_failed"]


def test_tick_pattern_detectors_closed_market_variants_emit_nothing(session):
    """Weekend and off-hours windows are all closed."""
    store = _seed_pattern_baseline(session, InMemoryDetectorStateStore())
    _seed_failed_pattern_job(session)

    for closed_at in (
        SAT_ALERT,                                   # Saturday midday
        SUN_NOON,                                    # Sunday midday
        datetime(2026, 12, 9, 9, 14, tzinfo=IST),    # before the open
        datetime(2026, 12, 9, 15, 31, tzinfo=IST),   # after the close
        datetime(2026, 12, 9, 16, 30, tzinfo=IST),   # post-close reconcile window
    ):
        summary = tick_pattern_detectors(session, store, now=closed_at)
        assert summary["skipped"] is True, closed_at
        assert summary["reason"] == "market_closed", closed_at
        assert summary["emitted"] == 0, closed_at
    assert db_count(session) == 0
    assert store.get("pattern:nifty50:1D", now=WED_OPEN)["job_id"] == "job1"


def test_tick_pattern_detectors_session_gate_boundaries(monkeypatch):
    """The India session bounds are inclusive: 09:15 and 15:30 IST are open."""
    monkeypatch.setattr("trading.utils.is_trading_holiday", lambda *a, **k: False)
    assert is_universe_open("nifty50", datetime(2026, 12, 9, 9, 15, tzinfo=IST)) is True
    assert is_universe_open("nifty50", datetime(2026, 12, 9, 15, 30, tzinfo=IST)) is True
    assert is_universe_open("nifty50", datetime(2026, 12, 9, 9, 14, tzinfo=IST)) is False
    assert is_universe_open("nifty50", datetime(2026, 12, 9, 15, 31, tzinfo=IST)) is False


def test_tick_pattern_detectors_real_session_gate_defers_to_open(session, monkeypatch):
    """The real gate (no injected session_open) defers a closed-window diff."""
    monkeypatch.setattr("trading.utils.is_trading_holiday", lambda *a, **k: False)
    store = _seed_pattern_baseline(session, InMemoryDetectorStateStore())
    _seed_failed_pattern_job(session)

    pre_open = tick_pattern_detectors(
        session, store, now=datetime(2026, 12, 9, 9, 14, tzinfo=IST),
    )
    assert pre_open["skipped"] is True and pre_open["reason"] == "market_closed"
    assert pre_open["emitted"] == 0 and db_count(session) == 0

    at_close = tick_pattern_detectors(
        session, store, now=datetime(2026, 12, 9, 15, 30, tzinfo=IST),
    )
    assert at_close["skipped"] is False
    assert at_close["emitted"] == 1
    assert event_types(session) == ["pattern_failed"]


def test_tick_pattern_detectors_startup_during_closed_session_stays_silent(session):
    """First evaluation after a boot during a closed session emits nothing."""
    store = InMemoryDetectorStateStore()
    _pattern_job(session, "job1", [_hit("RELIANCE", "confirmed")], universe="nifty50")

    booted = tick_pattern_detectors(session, store, now=SAT_ALERT)
    assert booted["skipped"] is True and booted["reason"] == "market_closed"
    assert booted["emitted"] == 0 and db_count(session) == 0
    # Nothing was seeded either — the baseline is built at the first open tick.
    assert store.get("pattern:nifty50:1D", now=SAT_ALERT) is None


def test_tick_pattern_detectors_skips_reused_scan_job(session):
    """A closed-market freshness reuse carries no hits of its own.

    Diffing it against the baseline reports every confirmed pattern as
    "vanished" — the false alert storm behind the reported notifications.
    """
    store = _seed_pattern_baseline(session, InMemoryDetectorStateStore())

    reuse = PatternComputeJob(
        id="reusejob",
        universe="nifty50",
        timeframe="1D",
        status="completed",
        total=100,
        done=100,
        params_json=json.dumps({"reused": True, "reused_from": "job1"}),
    )
    session.add(reuse)
    session.commit()
    session.query(PatternComputeJob).filter_by(id="reusejob").update(
        {PatternComputeJob.finished_at: datetime(2026, 12, 12, 8, 4, 26)}
    )
    session.commit()

    summary = tick_pattern_detectors(session, store, now=WED_OPEN, session_open=True)
    assert summary["skipped_reused"] == 1
    assert summary["emitted"] == 0
    assert db_count(session) == 0
    # The baseline still points at the last real scan.
    assert store.get("pattern:nifty50:1D", now=WED_OPEN)["job_id"] == "job1"


def test_pattern_job_is_reuse_ignores_legacy_int_count():
    """Legacy params stored the per-symbol reuse *count* (int) under ``reused``.

    Mirrors ``chart_patterns/jobs.py::_overlay_persisted_extras``: only a
    strict ``True`` (whole-scan short-circuit) or a ``reused_from`` source
    job counts as a reuse.
    """
    is_reuse = notifier_service._pattern_job_is_reuse
    job = lambda params: SimpleNamespace(params_json=json.dumps(params))  # noqa: E731
    assert is_reuse(job({"reused": True})) is True
    assert is_reuse(job({"reused_from": "job1"})) is True
    assert is_reuse(job({"reused": 3})) is False
    assert is_reuse(job({"reused": 0})) is False
    assert is_reuse(job({})) is False


def test_tick_eod_reconcile_after_16_once_per_day(session):
    refs = {
        "RELIANCE": {
            "high": 2500.0,
            "low": 2000.0,
            "close": 2520.0,
            "high_last_touch": at(9, 16, 30).date().isoformat(),
            "low_last_touch": "2026-12-01",
        }
    }
    store = InMemoryDetectorStateStore()
    early = tick_eod_reconcile(session, store, now=at(9, 15, 30), week52_refs=refs)
    assert early["skipped"] is True and early["reason"] == "before_eod_window"

    done = tick_eod_reconcile(session, store, now=at(9, 16, 30), week52_refs=refs)
    assert done["emitted"] == 1
    row = session.query(NotifierEvent).one()
    assert json.loads(row.payload_json)["reconciled"] is True

    again = tick_eod_reconcile(session, store, now=at(9, 17, 0), week52_refs=refs)
    assert again["skipped"] is True
    assert again["reason"] == "already_reconciled_today"
    assert db_count(session) == 1


def test_run_notifier_tick_isolates_snapshot_failure(session):
    store = InMemoryDetectorStateStore()

    def broken_snapshot(_universe, _limit):
        raise RuntimeError("tv down")

    results = run_notifier_tick(
        session,
        store,
        now=at(9, 10, 15),
        snapshot_fn=broken_snapshot,
        week52_refs={},
        session_open=True,
    )
    assert results["snapshot"]["reason"] == "snapshot_error"
    # Pattern + EOD limbs still ran (no completed jobs seeded: clean no-ops).
    assert results["patterns"]["skipped"] is False
    assert results["eod_reconcile"]["reason"] == "before_eod_window"


def _run_infy_pattern_scenario(session, rows, *, stale=False):
    """Seed a forming INFY job, tick, then a confirmed job and tick again.

    No ``last_close_by_symbol`` is injected by the caller: any breakout on the
    second tick can only come from closes derived from the snapshot rows.
    """
    store = InMemoryDetectorStateStore()
    payload = json.dumps(
        {"trendlines": [[{"t": "2026-12-01", "price": 1000.0}, {"t": "2026-12-09", "price": 1010.0}]]}
    )
    _pattern_job(
        session,
        "job1",
        [_hit("INFY", "forming", breakout_level=1000.0, payload_json=payload)],
    )
    envelope = snapshot_envelope(rows, stale=stale)

    def fake_snapshot(_universe, _limit):
        return envelope

    seeded = run_notifier_tick(
        session, store, now=at(9, 10, 15), snapshot_fn=fake_snapshot,
        week52_refs={}, session_open=True,
    )
    assert seeded["patterns"]["emitted"] == 0  # first job only seeds

    _pattern_job(
        session,
        "job2",
        [_hit("INFY", "confirmed", breakout_level=1000.0, payload_json=payload)],
    )
    session.query(PatternComputeJob).filter_by(id="job2").update(
        {PatternComputeJob.finished_at: datetime(2026, 12, 9, 10, 15)}
    )
    session.commit()
    return run_notifier_tick(
        session, store, now=at(9, 10, 30), snapshot_fn=fake_snapshot,
        week52_refs={}, session_open=True,
    )


def _infy_snapshot_row():
    # close 1020 vs trigger 1000 (first trendline price) => pct_to_trigger +2%
    return {
        "symbol": "INFY",
        "sector": "IT",
        "change": 0.0,
        "change_5m": 0.0,
        "close": 1020.0,
        "high": 1030.0,
        "low": 990.0,
    }


def test_run_notifier_tick_derives_last_close_from_snapshot_for_breakout(session):
    results = _run_infy_pattern_scenario(session, [_infy_snapshot_row()])
    assert results["patterns"]["emitted"] == 1
    assert event_types(session) == ["pattern_breakout"]
    breakout = session.query(NotifierEvent).one()
    payload = json.loads(breakout.payload_json)
    assert payload["pct_to_trigger"] == pytest.approx(2.0)
    assert payload["breakout_score"] >= 70


def test_run_notifier_tick_without_snapshot_rows_blocks_breakout(session):
    results = _run_infy_pattern_scenario(session, [])
    assert results["patterns"]["emitted"] == 0
    assert event_types(session) == []
    assert db_count(session) == 0


def test_run_notifier_tick_stale_snapshot_blocks_breakout(session):
    results = _run_infy_pattern_scenario(session, [_infy_snapshot_row()], stale=True)
    assert results["snapshot"]["reason"] == "stale_snapshot"
    assert results["patterns"]["emitted"] == 0
    assert event_types(session) == []



@pytest.fixture
def _reset_pattern_trigger_cache():
    notifier_service._PATTERN_TRIGGER_CLOSE_CACHE.clear()
    yield
    notifier_service._PATTERN_TRIGGER_CLOSE_CACHE.clear()


def _pattern_trigger_identity(**overrides):
    identity = {
        "status": "confirmed",
        "was_confirmed": True,
        "symbol": "RELIANCE",
        "timeframe": "1D",
        "pattern_id": "double_bottom",
        "pattern_name": "Double Bottom",
        "direction": "bullish",
        "breakout_level": 2500.0,
        "trigger_upper": 2500.0,
        "start_date": "2026-11-03",
        "end_date": "2026-12-09",
        "breakout_score": 80.0,
        "last_close": 2480.0,
        "trigger_emitted": False,
    }
    identity.update(overrides)
    return identity


def _seed_pattern_trigger_state(store, identity, *, ident="abc123def4567890"):
    store.put(
        "pattern:nifty500:1D",
        {"job_id": "job1", "coverage": 1.0, "identities": {ident: identity}},
    )
    return ident


def _pattern_cross_tick(session, store, close, when):
    return tick_snapshot_detectors(
        session,
        store,
        now=when,
        snapshot_fn=lambda _u, _l: snapshot_envelope([_sr_row(close)]),
        week52_refs={},
        session_open=True,
    )


def test_snapshot_pattern_trigger_cross_emits_once_and_persists_flag(
    session, _reset_pattern_trigger_cache
):
    store = InMemoryDetectorStateStore()
    ident = _seed_pattern_trigger_state(store, _pattern_trigger_identity())

    # Persisted job-time close 2480 (below 2500) -> tick close 2510 crosses.
    summary = _pattern_cross_tick(session, store, 2510.0, at(9, 10, 0))
    assert summary["pattern_trigger_candidates"] == 1
    assert summary["pattern_trigger_evaluated"] == 1
    assert summary["emitted"] == 1
    assert event_types(session) == ["pattern_breakout"]
    row = session.query(NotifierEvent).one()
    assert row.dedupe_key == f"pattern_breakout:{ident}:trigger:2500"
    assert row.source_job_id == "job1"
    payload = json.loads(row.payload_json)
    assert payload["trigger"] == "continuous_cross"
    assert payload["pct_to_trigger"] == pytest.approx(0.4)
    assert payload["breakout_score"] == pytest.approx(80.0)
    assert payload["previous_close"] == pytest.approx(2480.0)
    assert payload["close"] == pytest.approx(2510.0)
    # Flag persisted into the job state at emit time (rare whole-state put).
    persisted = store.get("pattern:nifty500:1D", now=at(9, 10, 0))["identities"][ident]
    assert persisted["trigger_emitted"] is True
    assert persisted["last_close"] == pytest.approx(2510.0)

    # Same side next tick, and even a dip-and-recross, never re-emit.
    for close, when in ((2520.0, at(9, 10, 30)), (2490.0, at(9, 11, 0)), (2515.0, at(9, 11, 30))):
        summary = _pattern_cross_tick(session, store, close, when)
        assert summary["pattern_trigger_candidates"] == 0
    assert db_count(session) == 1


def test_snapshot_pattern_trigger_seeds_silently_without_last_close(
    session, _reset_pattern_trigger_cache
):
    store = InMemoryDetectorStateStore()
    ident = _seed_pattern_trigger_state(
        store, _pattern_trigger_identity(last_close=None)
    )

    # First tick has no established prev side: silent seed (in-memory cache).
    summary = _pattern_cross_tick(session, store, 2510.0, at(9, 10, 0))
    assert summary["pattern_trigger_candidates"] == 0
    summary = _pattern_cross_tick(session, store, 2520.0, at(9, 10, 30))
    assert summary["pattern_trigger_candidates"] == 0
    # Wrong-way flip (bullish pattern falling through) does not emit...
    summary = _pattern_cross_tick(session, store, 2490.0, at(9, 11, 0))
    assert summary["pattern_trigger_candidates"] == 0
    # ...but the tracked side now lets a later up-cross fire exactly once.
    summary = _pattern_cross_tick(session, store, 2515.0, at(9, 11, 30))
    assert summary["pattern_trigger_candidates"] == 1
    assert event_types(session) == ["pattern_breakout"]
    assert store.get("pattern:nifty500:1D", now=at(9, 11, 30))["identities"][ident]["trigger_emitted"] is True


def test_snapshot_pattern_trigger_bearish_and_score_gate(
    session, _reset_pattern_trigger_cache
):
    # Bearish mirror: above the level at job time, tick closes below it.
    store = InMemoryDetectorStateStore()
    _seed_pattern_trigger_state(
        store,
        _pattern_trigger_identity(
            direction="bearish",
            pattern_id="double_top",
            pattern_name="Double Top",
            last_close=2530.0,
        ),
        ident="bear000000000001",
    )
    summary = _pattern_cross_tick(session, store, 2490.0, at(9, 10, 0))
    assert summary["pattern_trigger_candidates"] == 1
    payload = json.loads(session.query(NotifierEvent).one().payload_json)
    assert payload["direction"] == "bearish"
    # Direction-aware signed pct vs level: (2500-2490)/2500*100.
    assert payload["pct_to_trigger"] == pytest.approx(0.4)

    # Score below PATTERN_BREAKOUT_MIN_SCORE (and legacy no-score states)
    # are not monitored at all.
    session.query(NotifierEvent).delete()
    session.commit()
    notifier_service._PATTERN_TRIGGER_CLOSE_CACHE.clear()
    store = InMemoryDetectorStateStore()
    _seed_pattern_trigger_state(store, _pattern_trigger_identity(breakout_score=40.0))
    summary = _pattern_cross_tick(session, store, 2510.0, at(9, 10, 0))
    assert summary["pattern_trigger_candidates"] == 0
    assert summary["pattern_trigger_evaluated"] == 0
    assert db_count(session) == 0

    legacy = _pattern_trigger_identity()
    del legacy["breakout_score"]
    _seed_pattern_trigger_state(store, legacy)
    summary = _pattern_cross_tick(session, store, 2510.0, at(9, 10, 30))
    assert summary["pattern_trigger_candidates"] == 0
    assert db_count(session) == 0


def test_snapshot_pattern_trigger_flag_blocks_even_with_fresh_cache(
    session, _reset_pattern_trigger_cache
):
    store = InMemoryDetectorStateStore()
    ident = _seed_pattern_trigger_state(
        store, _pattern_trigger_identity(trigger_emitted=True)
    )
    summary = _pattern_cross_tick(session, store, 2510.0, at(9, 10, 0))
    assert summary["pattern_trigger_candidates"] == 0
    assert summary["pattern_trigger_evaluated"] == 0
    assert db_count(session) == 0
    assert store.get("pattern:nifty500:1D")["identities"][ident]["trigger_emitted"] is True


def test_snapshot_pattern_trigger_exact_level_touch_then_cross_emits_once(
    session, _reset_pattern_trigger_cache
):
    store = InMemoryDetectorStateStore()
    ident = _seed_pattern_trigger_state(store, _pattern_trigger_identity())

    # Job-time close 2480 (below) -> tick lands exactly on the level: no
    # emit, but the held below side must survive in the cache.
    summary = _pattern_cross_tick(session, store, 2500.0, at(9, 10, 0))
    assert summary["pattern_trigger_candidates"] == 0
    assert summary["pattern_trigger_evaluated"] == 1
    # Intermediate exact-level tick: still no emit, side still held.
    summary = _pattern_cross_tick(session, store, 2500.0, at(9, 10, 30))
    assert summary["pattern_trigger_candidates"] == 0
    assert db_count(session) == 0
    assert store.get("pattern:nifty500:1D")["identities"][ident]["trigger_emitted"] is False

    # Next tick above the level fires the continuous cross exactly once.
    summary = _pattern_cross_tick(session, store, 2510.0, at(9, 11, 0))
    assert summary["pattern_trigger_candidates"] == 1
    assert event_types(session) == ["pattern_breakout"]
    payload = json.loads(session.query(NotifierEvent).one().payload_json)
    assert payload["trigger"] == "continuous_cross"
    assert payload["previous_close"] == pytest.approx(2500.0)
    assert payload["close"] == pytest.approx(2510.0)
    assert payload["pct_to_trigger"] == pytest.approx(0.4)
    persisted = store.get("pattern:nifty500:1D", now=at(9, 11, 0))["identities"][ident]
    assert persisted["trigger_emitted"] is True
    assert persisted["last_close"] == pytest.approx(2510.0)

    summary = _pattern_cross_tick(session, store, 2520.0, at(9, 11, 30))
    assert summary["pattern_trigger_candidates"] == 0
    assert db_count(session) == 1


def test_snapshot_pattern_trigger_persisted_exact_level_seeds_without_prev_side(
    session, _reset_pattern_trigger_cache
):
    store = InMemoryDetectorStateStore()
    ident = _seed_pattern_trigger_state(
        store, _pattern_trigger_identity(last_close=2500.0)
    )

    # Persisted fallback carries no side: equal -> above seeds silently.
    summary = _pattern_cross_tick(session, store, 2510.0, at(9, 10, 0))
    assert summary["pattern_trigger_candidates"] == 0
    assert store.get("pattern:nifty500:1D")["identities"][ident]["trigger_emitted"] is False
    assert db_count(session) == 0


def test_notifier_loop_threads_snapshot_close_into_pattern_tick(monkeypatch):
    captured = {}

    class _FakeDb:
        def close(self):
            pass

    def fake_snapshot(_db):
        return {"skipped": False, "last_close_by_symbol": {"INFY": 1020.0}}

    def fake_pattern(_db, *, last_close_by_symbol=None):
        captured["last_close_by_symbol"] = last_close_by_symbol
        return {"skipped": False}

    def fake_eod(_db):
        return {"skipped": False}

    class _LoopDone(Exception):
        pass

    async def fake_sleep(_seconds):
        raise _LoopDone

    monkeypatch.setattr(notifier_service, "tick_snapshot_detectors", fake_snapshot)
    monkeypatch.setattr(notifier_service, "tick_pattern_detectors", fake_pattern)
    monkeypatch.setattr(notifier_service, "tick_eod_reconcile", fake_eod)
    monkeypatch.setattr(notifier_service, "tick_retention_prune", lambda _db: {"skipped": True})
    # Index limb: stub both the sync tick and the async provider so the loop
    # never performs a real Yahoo fetch in this test.
    monkeypatch.setattr(
        notifier_service, "tick_index_detectors", lambda *_a, **_k: {"skipped": False}
    )
    monkeypatch.setattr("api.market_ticker.get_all_tickers", AsyncMock(return_value={}))
    monkeypatch.setattr(notifier_service.asyncio, "sleep", fake_sleep)
    monkeypatch.setenv("NOTIFIER_ENABLED", "1")

    with pytest.raises(_LoopDone):
        asyncio.run(
            notifier_loop(
                session_factory=_FakeDb,
                snapshot_tick_sec=1,
                pattern_poll_sec=1,
                eod_poll_sec=1,
            )
        )
    assert captured["last_close_by_symbol"] == {"INFY": 1020.0}


def _run_loop_once_with_pattern_summary(monkeypatch, pattern_summary):
    """Run one loop iteration (raises _LoopDone at the first sleep)."""

    class _FakeDb:
        def close(self):
            pass

    class _LoopDone(Exception):
        pass

    async def fake_sleep(_seconds):
        raise _LoopDone

    monkeypatch.setattr(
        notifier_service,
        "tick_snapshot_detectors",
        lambda _db, **_k: {"skipped": False, "last_close_by_symbol": {}},
    )
    monkeypatch.setattr(
        notifier_service,
        "tick_pattern_detectors",
        lambda _db, **_k: pattern_summary,
    )
    monkeypatch.setattr(notifier_service, "tick_eod_reconcile", lambda _db: {"skipped": False})
    monkeypatch.setattr(notifier_service, "tick_retention_prune", lambda _db: {"skipped": True})
    monkeypatch.setattr(
        notifier_service, "tick_index_detectors", lambda *_a, **_k: {"skipped": False}
    )
    monkeypatch.setattr(
        notifier_service, "tick_watch_sma_detectors", lambda *_a, **_k: {"skipped": False}
    )
    monkeypatch.setattr("api.market_ticker.get_all_tickers", AsyncMock(return_value={}))
    monkeypatch.setattr(notifier_service.asyncio, "sleep", fake_sleep)
    monkeypatch.setenv("NOTIFIER_ENABLED", "1")
    monkeypatch.setenv("NOTIFIER_US_WATCH_ENABLED", "0")

    with pytest.raises(_LoopDone):
        asyncio.run(
            notifier_loop(
                session_factory=_FakeDb,
                snapshot_tick_sec=1,
                pattern_poll_sec=1,
                eod_poll_sec=1,
            )
        )


def _pattern_skip_lines(caplog):
    return [
        record.getMessage()
        for record in caplog.records
        if "notifier pattern tick skipped" in record.getMessage()
    ]


def test_notifier_loop_logs_market_closed_pattern_skip_once(monkeypatch, caplog):
    summary = {
        "skipped": True,
        "reason": "market_closed",
        "skipped_closed": 1,
        "skipped_reused": 0,
        "combos": 0,
    }
    with caplog.at_level(logging.INFO, logger="api.notifier.service"):
        _run_loop_once_with_pattern_summary(monkeypatch, summary)

    lines = _pattern_skip_lines(caplog)
    assert len(lines) == 1
    assert "reason=market_closed" in lines[0]
    assert "skipped_closed=1" in lines[0]


def test_notifier_loop_logs_skipped_reused_pattern_skip_once(monkeypatch, caplog):
    summary = {
        "skipped": False,
        "reason": None,
        "skipped_closed": 0,
        "skipped_reused": 1,
        "combos": 0,
    }
    with caplog.at_level(logging.INFO, logger="api.notifier.service"):
        _run_loop_once_with_pattern_summary(monkeypatch, summary)

    lines = _pattern_skip_lines(caplog)
    assert len(lines) == 1
    assert "reason=skipped_reused" in lines[0]
    assert "skipped_reused=1" in lines[0]


def test_notifier_loop_open_pattern_tick_logs_no_skip_line(monkeypatch, caplog):
    summary = {
        "skipped": False,
        "reason": None,
        "skipped_closed": 0,
        "skipped_reused": 0,
        "combos": 1,
    }
    with caplog.at_level(logging.INFO, logger="api.notifier.service"):
        _run_loop_once_with_pattern_summary(monkeypatch, summary)

    assert _pattern_skip_lines(caplog) == []


def test_notifier_service_logger_info_enabled_by_default(monkeypatch, caplog):
    # No caplog.at_level: the module-configured level must let INFO through,
    # or the skip line is invisible in logs/alphashri.log live even though
    # the tests above (which force INFO) pass.
    assert notifier_service.logger.getEffectiveLevel() <= logging.INFO
    assert notifier_service.logger.isEnabledFor(logging.INFO)
    summary = {
        "skipped": True,
        "reason": "market_closed",
        "skipped_closed": 1,
        "skipped_reused": 0,
        "combos": 0,
    }
    _run_loop_once_with_pattern_summary(monkeypatch, summary)

    lines = _pattern_skip_lines(caplog)
    assert len(lines) == 1
    assert "reason=market_closed" in lines[0]


# --------------------------------------------------------------------------- #
# V539 service-wiring: retention prune + post-commit Telegram fan-out
# --------------------------------------------------------------------------- #
FAKE_CHAT_REF = "per-user-chat-777"


def _seed_retention_pair(session):
    """Old (2d) + fresh (1h) events, each with a read row; returns ids."""
    user = User(email="qa@test.com", hashed_password="x")
    session.add(user)
    session.flush()
    anchor = at(9, 16, 30)
    old_at = anchor - timedelta(days=2)
    fresh_at = anchor - timedelta(hours=1)

    def _event(dedupe_key, created_at):
        event = NotifierEvent(
            event_type="price_move_spike",
            entity_kind="symbol",
            entity_id="RELIANCE",
            symbol="RELIANCE",
            severity="warning",
            title="RELIANCE moved",
            payload_json="{}",
            dedupe_key=dedupe_key,
            occurred_at=created_at,
            created_at=created_at,
        )
        session.add(event)
        session.flush()
        return event

    old = _event("old", old_at)
    fresh = _event("fresh", fresh_at)
    session.add_all(
        [
            NotifierRead(user_id=user.id, event_id=old.id, read_at=fresh_at),
            NotifierRead(user_id=user.id, event_id=fresh.id, read_at=fresh_at),
        ]
    )
    session.commit()
    return user.id, old.id, fresh.id


def test_tick_retention_prune_old_row_pruned_after_eod_hour(session):
    _user_id, _old_id, fresh_id = _seed_retention_pair(session)

    counts = tick_retention_prune(session, now=at(9, 16, 30), retention_days=1)

    assert counts["skipped"] is False
    assert counts["events_deleted"] == 1
    assert counts["reads_deleted"] == 1
    assert session.query(NotifierEvent).filter_by(dedupe_key="old").count() == 0
    assert session.query(NotifierEvent).filter_by(dedupe_key="fresh").count() == 1
    assert session.query(NotifierRead).count() == 1
    assert session.query(NotifierRead).one().event_id == fresh_id


def test_tick_retention_prune_before_eod_is_noop(session):
    _seed_retention_pair(session)

    counts = tick_retention_prune(session, now=at(9, 15, 30), retention_days=1)

    assert counts["skipped"] is True and counts["reason"] == "before_eod_window"
    assert counts["events_deleted"] == 0 and db_count(session) == 2
    assert session.query(NotifierRead).count() == 2


def test_tick_retention_prune_reads_env_days(session, monkeypatch):
    _seed_retention_pair(session)
    monkeypatch.setenv("NOTIFIER_RETENTION_DAYS", "1")

    counts = tick_retention_prune(session, now=at(9, 16, 30))

    assert counts["skipped"] is False
    assert counts["events_deleted"] == 1
    assert counts["retention_days"] == 1


def test_notifier_loop_eod_slot_calls_retention_in_own_session(monkeypatch):
    order = []
    dbs = {}
    instances = []

    class _FakeDb:
        def close(self):
            pass

    def factory():
        db = _FakeDb()
        instances.append(db)
        return db

    def fake_snapshot(_db):
        order.append("snapshot")
        dbs["snapshot"] = _db
        return {"skipped": False, "last_close_by_symbol": {}}

    def fake_pattern(_db, *, last_close_by_symbol=None):
        order.append("pattern")
        dbs["pattern"] = _db
        return {"skipped": False}

    def fake_eod(_db):
        order.append("eod")
        dbs["eod"] = _db
        return {"skipped": False}

    def fake_retention(_db):
        order.append("retention")
        dbs["retention"] = _db
        return {"skipped": False}

    class _LoopDone(Exception):
        pass

    async def fake_sleep(_seconds):
        raise _LoopDone

    monkeypatch.setattr(notifier_service, "tick_snapshot_detectors", fake_snapshot)
    monkeypatch.setattr(notifier_service, "tick_pattern_detectors", fake_pattern)
    monkeypatch.setattr(notifier_service, "tick_eod_reconcile", fake_eod)
    monkeypatch.setattr(notifier_service, "tick_retention_prune", fake_retention)
    monkeypatch.setattr(
        notifier_service, "tick_index_detectors", lambda *_a, **_k: {"skipped": False}
    )
    monkeypatch.setattr("api.market_ticker.get_all_tickers", AsyncMock(return_value={}))
    monkeypatch.setattr(notifier_service.asyncio, "sleep", fake_sleep)
    monkeypatch.setenv("NOTIFIER_ENABLED", "1")

    with pytest.raises(_LoopDone):
        asyncio.run(
            notifier_loop(
                session_factory=factory,
                snapshot_tick_sec=1,
                pattern_poll_sec=1,
                eod_poll_sec=1,
            )
        )

    assert order.index("retention") > order.index("eod")  # prune after reconcile
    assert dbs["retention"] is not dbs["eod"]  # own session via factory
    assert isinstance(dbs["retention"], _FakeDb) and isinstance(dbs["eod"], _FakeDb)
    assert dbs["retention"] in instances and dbs["eod"] in instances


def test_notifier_loop_retention_failure_isolated_and_timer_advances(monkeypatch):
    calls = {"snapshot": 0, "eod": 0, "retention": 0}
    sleeps = {"count": 0}

    class _FakeDb:
        def close(self):
            pass

    def fake_snapshot(_db):
        calls["snapshot"] += 1
        return {"skipped": False, "last_close_by_symbol": {}}

    def fake_pattern(_db, *, last_close_by_symbol=None):
        return {"skipped": False}

    def fake_eod(_db):
        calls["eod"] += 1
        return {"skipped": False}

    def fake_retention(_db):
        calls["retention"] += 1
        raise RuntimeError("prune down")

    class _LoopDone(Exception):
        pass

    async def fake_sleep(_seconds):
        sleeps["count"] += 1
        if sleeps["count"] >= 2:
            raise _LoopDone

    monkeypatch.setattr(notifier_service, "tick_snapshot_detectors", fake_snapshot)
    monkeypatch.setattr(notifier_service, "tick_pattern_detectors", fake_pattern)
    monkeypatch.setattr(notifier_service, "tick_eod_reconcile", fake_eod)
    monkeypatch.setattr(notifier_service, "tick_retention_prune", fake_retention)
    monkeypatch.setattr(
        notifier_service, "tick_index_detectors", lambda *_a, **_k: {"skipped": False}
    )
    monkeypatch.setattr("api.market_ticker.get_all_tickers", AsyncMock(return_value={}))
    monkeypatch.setattr(notifier_service.asyncio, "sleep", fake_sleep)
    monkeypatch.setenv("NOTIFIER_ENABLED", "1")

    with pytest.raises(_LoopDone):
        asyncio.run(
            notifier_loop(
                session_factory=_FakeDb,
                snapshot_tick_sec=1,
                pattern_poll_sec=1,
                eod_poll_sec=1800,
            )
        )

    # Failure neither wedged nor hot-retried; loop itself kept ticking.
    assert calls["eod"] == 1 and calls["retention"] == 1
    assert calls["snapshot"] == 2


def _seed_prefs_user(
    session,
    *,
    event_type="stock_52w_high_touch",
    telegram=True,
    chat_ref=FAKE_CHAT_REF,
    email="qa@test.com",
    with_prefs=True,
):
    user = User(email=email, hashed_password="x")
    session.add(user)
    session.flush()
    user_id = user.id
    if with_prefs:
        session.add(
            UserSavedConfig(
                user_id=user_id,
                scope="notifier.prefs",
                name="",
                version=1,
                config={
                    "types": {
                        event_type: {
                            "enabled": True,
                            "min_severity": "info",
                            "toast": False,
                            "telegram": telegram,
                        }
                    },
                    "cooldown_scale": 1.0,
                    "telegram_chat_ref": chat_ref,
                },
            )
        )
    session.commit()
    return user_id


def _fake_send_message(sent, *, fail=False):
    def fake_send_message(text, cooldown_key=None, chat_id=None):
        sent.append({"text": text, "cooldown_key": cooldown_key, "chat_id": chat_id})
        if fail:
            raise RuntimeError("boom fake transport")
        return True

    return fake_send_message


def _tick_52w(session, store, now):
    refs = {"RELIANCE": {"high": 2500.0, "low": 2000.0, "close": 2400.0}}
    envelope = snapshot_envelope([reliance_row()])
    return tick_snapshot_detectors(
        session,
        store,
        now=now,
        snapshot_fn=lambda _u, _l: envelope,
        week52_refs=refs,
        session_open=True,
    )


def test_tick_telegram_opted_in_user_sent_once_post_commit(session, monkeypatch):
    reset_rate_limiter()
    user_id = _seed_prefs_user(session)
    sent = []
    monkeypatch.setattr(tgn, "_send_message", _fake_send_message(sent))

    summary = _tick_52w(session, InMemoryDetectorStateStore(), at(9, 10, 0, 0))

    assert summary["emitted"] == 1
    assert db_count(session) == 1  # row committed in DB before dispatch
    assert len(sent) == 1
    assert sent[0]["chat_id"] == FAKE_CHAT_REF
    assert sent[0]["cooldown_key"] == f"notif:{user_id}:stock_52w_high_touch:RELIANCE"
    assert "RELIANCE" in sent[0]["text"] and "Severity: high" in sent[0]["text"]


def test_tick_no_telegram_for_non_opted_in_user(session, monkeypatch):
    reset_rate_limiter()
    _seed_prefs_user(session, telegram=False)
    sent = []
    monkeypatch.setattr(tgn, "_send_message", _fake_send_message(sent))

    summary = _tick_52w(session, InMemoryDetectorStateStore(), at(9, 10, 0, 0))

    assert summary["emitted"] == 1
    assert sent == []  # in-app delivery unaffected


def test_tick_no_telegram_without_prefs_row(session, monkeypatch):
    reset_rate_limiter()
    _seed_prefs_user(session, with_prefs=False)
    sent = []
    monkeypatch.setattr(tgn, "_send_message", _fake_send_message(sent))

    summary = _tick_52w(session, InMemoryDetectorStateStore(), at(9, 10, 0, 0))

    assert summary["emitted"] == 1
    assert sent == []


def test_tick_telegram_transport_exception_still_succeeds(session, monkeypatch):
    reset_rate_limiter()
    _seed_prefs_user(session)
    sent = []
    monkeypatch.setattr(tgn, "_send_message", _fake_send_message(sent, fail=True))

    summary = _tick_52w(session, InMemoryDetectorStateStore(), at(9, 10, 0, 0))

    assert summary["emitted"] == 1
    assert db_count(session) == 1
    assert len(sent) == 1  # attempt recorded; telegram converts to an error result


def test_tick_below_high_severity_skips_enumeration(session, monkeypatch):
    import api.notifier.router as notifier_router

    reset_rate_limiter()
    _seed_prefs_user(session, event_type="price_move_spike")
    sent = []
    monkeypatch.setattr(tgn, "_send_message", _fake_send_message(sent))
    store = InMemoryDetectorStateStore()

    first = _tick_52w(session, store, at(9, 10, 0, 0))
    assert first["emitted"] == 1
    sent.clear()

    prefs_loads = []
    real_effective_prefs = notifier_router._effective_prefs

    def counting_effective_prefs(db, user_id):
        prefs_loads.append(user_id)
        return real_effective_prefs(db, user_id)

    monkeypatch.setattr(notifier_router, "_effective_prefs", counting_effective_prefs)

    second = _tick_52w(session, store, at(9, 10, 0, 30))

    assert second["emitted"] == 1  # tick 2 emits the warning price_move_spike
    assert "price_move_spike" in event_types(session)
    assert sent == []  # nothing at warning severity clears the high floor
    assert prefs_loads == []  # severity pre-filter short-circuited enumeration


def test_tick_duplicate_dedupe_does_not_resend(session, monkeypatch):
    reset_rate_limiter()
    _seed_prefs_user(session)
    sent = []
    monkeypatch.setattr(tgn, "_send_message", _fake_send_message(sent))
    store = InMemoryDetectorStateStore()

    first = _tick_52w(session, store, at(9, 10, 0, 0))
    assert first["emitted"] == 1 and len(sent) == 1

    # Limiter reset isolates dedupe as the only explanation for no resend.
    reset_rate_limiter()
    second = _tick_52w(session, store, at(9, 10, 0, 30))

    assert second["duplicates"] >= 1  # 52W candidate deduped, never collected
    assert len(sent) == 1


def test_fanout_scoped_event_sends_only_to_owner(session, monkeypatch):
    reset_rate_limiter()
    _seed_prefs_user(session, email="a@test.com", chat_ref="chat-a-111")
    owner_id = _seed_prefs_user(session, email="b@test.com", chat_ref="chat-b-222")
    sent = []
    monkeypatch.setattr(tgn, "_send_message", _fake_send_message(sent))

    event, created = create_event(
        session,
        candidate(
            dedupe_key="scoped-owner-event",
            event_type="stock_52w_high_touch",
            severity="high",
            user_id=owner_id,
        ),
    )
    assert created is True
    session.commit()
    notifier_service._fanout_telegram_after_commit(session, [event])

    assert [call["chat_id"] for call in sent] == ["chat-b-222"]
    assert sent[0]["cooldown_key"] == f"notif:{owner_id}:stock_52w_high_touch:RELIANCE"


def test_fanout_loads_prefs_and_catalog_defaults_once_per_batch(session, monkeypatch):
    """Every event in one fan-out batch shares the prefs row and catalog defaults."""
    reset_rate_limiter()
    owner_id = _seed_prefs_user(session, email="batch@test.com", chat_ref="chat-batch-333")
    events = []
    for index in range(3):
        event, created = create_event(
            session,
            candidate(
                dedupe_key=f"batch-event-{index}",
                event_type="stock_52w_high_touch",
                severity="high",
                user_id=owner_id,
            ),
        )
        assert created is True
        events.append(event)
    session.commit()

    import api.notifier.router as notifier_router
    import api.notifier.telegram as notifier_telegram

    prefs_loads = []
    defaults_builds = []
    real_prefs_row = notifier_router._get_prefs_row
    real_defaults = notifier_router._default_prefs
    monkeypatch.setattr(
        notifier_router,
        "_get_prefs_row",
        lambda db, user_id: (prefs_loads.append(user_id), real_prefs_row(db, user_id))[1],
    )
    monkeypatch.setattr(
        notifier_router,
        "_default_prefs",
        lambda: (defaults_builds.append(1), real_defaults())[1],
    )
    monkeypatch.setattr(notifier_telegram, "fanout_telegram", lambda recipients, event: [])

    # Baseline: the per-event path repeats both loads for every event.
    for event in events:
        notifier_service._telegram_recipients(session, event)
    assert prefs_loads == [owner_id, owner_id, owner_id]
    assert len(defaults_builds) == 3

    prefs_loads.clear()
    defaults_builds.clear()
    notifier_service._fanout_telegram_after_commit(session, events)

    # Batched: one prefs-row load and one catalog build for all three events.
    assert prefs_loads == [owner_id]
    assert len(defaults_builds) == 1


# --------------------------------------------------------------------------- #
# V564 merged US-params + velocity persistence: SVC-1..5 + velocity wiring
# --------------------------------------------------------------------------- #
def test_tick_snapshot_unknown_universe_skips_without_snapshot(session):
    # SVC-1
    def exploding_snapshot(_universe, _limit=None):
        raise AssertionError("snapshot must not be called for an unknown universe")

    summary = tick_snapshot_detectors(
        session,
        InMemoryDetectorStateStore(),
        now=at(9, 10, 0),
        universe="america",
        snapshot_fn=exploding_snapshot,
        week52_refs={},
        session_open=True,
    )
    assert summary["skipped"] is True
    assert summary["reason"] == "unknown_universe"
    assert summary["emitted"] == 0
    assert db_count(session) == 0


def test_tick_snapshot_us_sector_threading(session):
    # SVC-2: ET-aware ticks thread us params (deadband_usd) into the turn detector.
    def run(signed_sequence):
        store = InMemoryDetectorStateStore()
        box = {"signed": signed_sequence[0]}

        def fake_snapshot(_universe, _limit):
            return snapshot_envelope(
                [],
                sector_flow=[
                    {
                        "sector": "Finance",
                        "signed_turnover": box["signed"],
                        "turnover": 6000 * M,
                        "median_change": 0.3 if box["signed"] > 0 else -0.3,
                    }
                ],
            )

        start = at_et(9, 30)
        now = start
        for signed in signed_sequence:
            box["signed"] = signed
            tick_snapshot_detectors(
                session, store, now=now, universe="us", snapshot_fn=fake_snapshot,
                week52_refs={}, session_open=True,
            )
            now += timedelta(seconds=30)
        return store

    run([-200 * M] * 21 + [160 * M] * 3)
    assert event_types(session) == ["sector_turn_bullish"]
    row = session.query(NotifierEvent).one()
    payload = json.loads(row.payload_json)
    assert payload["deadband_usd"] == 150_000_000
    assert "deadband_inr" not in payload
    assert payload["universe"] == "us" and payload["currency"] == "USD"

    # Control: +$80M never arms the US deadband.
    run([-200 * M] * 21 + [80 * M] * 3)
    assert db_count(session) == 1


def test_tick_snapshot_us_price_move_threading(session):
    # SVC-3: ET exemption clock through the service tick.
    store = InMemoryDetectorStateStore(
        {
            "symbol:AAPL": {
                "armed": True,
                "cooldown_until": None,
                "seen": True,
                "date": at_et(9, 45).date().isoformat(),
            }
        }
    )
    envelope = snapshot_envelope(
        [{"symbol": "AAPL", "change": 6.0, "change_5m": 0.5, "close": 300.0}]
    )

    def fake_snapshot(_universe, _limit):
        return envelope

    first = tick_snapshot_detectors(
        session, store, now=at_et(9, 45), universe="us", snapshot_fn=fake_snapshot,
        week52_refs={}, session_open=True,
    )
    assert first["emitted"] == 0
    second = tick_snapshot_detectors(
        session, store, now=at_et(10, 5), universe="us", snapshot_fn=fake_snapshot,
        week52_refs={}, session_open=True,
    )
    assert second["emitted"] == 1
    assert event_types(session) == ["price_move_spike"]
    payload = json.loads(session.query(NotifierEvent).one().payload_json)
    assert payload["universe"] == "us" and payload["trigger_kind"] == "day"


def test_tick_snapshot_us_52w_explicit_gate(session):
    # SVC-4: a touching US row must not emit 52W (explicit week52_enabled gate).
    refs = {"AAPL": {"high": 300.0, "low": 200.0, "close": 290.0}}
    envelope = snapshot_envelope(
        [{"symbol": "AAPL", "change": 0.0, "change_5m": 0.0, "close": 310.0, "high": 310.0, "low": 250.0}]
    )

    def fake_snapshot(_universe, _limit):
        return envelope

    us_summary = tick_snapshot_detectors(
        session, InMemoryDetectorStateStore(), now=at_et(10, 0), universe="us",
        snapshot_fn=fake_snapshot, week52_refs=refs, session_open=True,
    )
    assert us_summary["emitted"] == 0
    assert db_count(session) == 0

    # India control with the same refs/rows still emits (gate, not fixture, blocks US).
    tick_snapshot_detectors(
        session, InMemoryDetectorStateStore(), now=at(9, 10, 0), snapshot_fn=fake_snapshot,
        week52_refs=refs, session_open=True,
    )
    assert event_types(session) == ["stock_52w_high_touch"]


def test_tick_pattern_us_combo_explicit_gate(session):
    # SVC-5: a us pattern combo is skipped even on a confirmed->failed transition.
    store = InMemoryDetectorStateStore()
    _pattern_job(session, "usjob1", [_hit("RELIANCE", "confirmed")], universe="us")
    seeded = tick_pattern_detectors(session, store, now=at(9, 10, 15), session_open=True)
    assert seeded["emitted"] == 0 and db_count(session) == 0

    _pattern_job(session, "usjob2", [_hit("RELIANCE", "failed")], universe="us")
    session.query(PatternComputeJob).filter_by(id="usjob2").update(
        {PatternComputeJob.finished_at: datetime(2026, 12, 9, 10, 15)}
    )
    session.commit()
    summary = tick_pattern_detectors(session, store, now=at(9, 10, 30), session_open=True)
    assert summary["emitted"] == 0
    assert db_count(session) == 0


def _velocity_seed_samples():
    samples = []
    start = at(9, 9, 15)
    for i in range(60):
        samples.append(
            [
                (start + timedelta(seconds=30 * i)).isoformat(),
                (100 + i) * CR,
                (1000 + 10 * i) * CR,
            ]
        )
    return samples


def _velocity_store():
    return InMemoryDetectorStateStore(
        {"sector:BANKING": {"date": at(9, 9, 15).date().isoformat(), "samples": _velocity_seed_samples()}}
    )


def _velocity_snapshot(box):
    def fake_snapshot(_universe, _limit):
        return snapshot_envelope(
            [],
            sector_flow=[
                {
                    "sector": "BANKING",
                    "signed_turnover": box["signed"] * CR,
                    "turnover": box["turnover"] * CR,
                    "median_change": 0.5,
                }
            ],
        )

    return fake_snapshot


def test_tick_snapshot_velocity_enabled_emits_on_second_tick(session, monkeypatch):
    monkeypatch.setattr(notifier_service, "VELOCITY_ENABLED", True)
    store = _velocity_store()
    box = {"signed": 270.0, "turnover": 1800.0}
    fake_snapshot = _velocity_snapshot(box)

    first = tick_snapshot_detectors(
        session, store, now=at(9, 9, 45, 0), snapshot_fn=fake_snapshot,
        week52_refs={}, session_open=True,
    )
    assert first["emitted"] == 0
    assert event_types(session) == []
    stored = store.get("sector:BANKING", now=at(9, 9, 45, 0))
    assert stored["vel_pending"]["count"] == 1
    assert stored["vel_pending"]["dir"] == "bullish"

    box.update({"signed": 271.0, "turnover": 1810.0})
    second = tick_snapshot_detectors(
        session, store, now=at(9, 9, 45, 30), snapshot_fn=fake_snapshot,
        week52_refs={}, session_open=True,
    )
    assert second["by_type"] == {"sector_velocity_spike": 1}
    assert event_types(session) == ["sector_velocity_spike"]
    payload = json.loads(session.query(NotifierEvent).one().payload_json)
    assert payload["confirm_ticks"] == 2
    assert payload["pending_count"] == 2
    assert payload["universe"] == "india" and payload["currency"] == "INR"
    assert payload["min_delta"] == 250_000_000


def test_tick_snapshot_velocity_disabled_samples_only(session, monkeypatch):
    monkeypatch.setattr(notifier_service, "VELOCITY_ENABLED", False)
    assert notifier_service.VELOCITY_ENABLED is False
    store = _velocity_store()
    box = {"signed": 270.0, "turnover": 1800.0}
    fake_snapshot = _velocity_snapshot(box)

    tick_snapshot_detectors(
        session, store, now=at(9, 9, 45, 0), snapshot_fn=fake_snapshot,
        week52_refs={}, session_open=True,
    )
    box.update({"signed": 271.0, "turnover": 1810.0})
    summary = tick_snapshot_detectors(
        session, store, now=at(9, 9, 45, 30), snapshot_fn=fake_snapshot,
        week52_refs={}, session_open=True,
    )
    assert summary["by_type"] == {}
    assert event_types(session) == [] and db_count(session) == 0
    stored = store.get("sector:BANKING", now=at(9, 9, 45, 30))
    assert len(stored["samples"]) == 62  # turn still appends both tick samples
    assert stored.get("vel_pending") in (None, {})  # velocity detector never called


def test_tick_snapshot_velocity_failure_isolated_from_turn(session, monkeypatch):
    monkeypatch.setattr(notifier_service, "VELOCITY_ENABLED", True)

    def boom(*_args, **_kwargs):
        raise RuntimeError("velocity detector down")

    monkeypatch.setattr(notifier_service, "detect_sector_velocity_spike", boom)
    store = InMemoryDetectorStateStore()
    signed_box = {"signed": -60.0}

    def fake_snapshot(_universe, _limit):
        return snapshot_envelope(
            [],
            sector_flow=[
                {
                    "sector": "BANKING",
                    "signed_turnover": signed_box["signed"] * CR,
                    "turnover": 6000 * CR,
                    "median_change": 0.3 if signed_box["signed"] > 0 else -0.3,
                }
            ],
        )

    start = at(9, 10, 15)
    for i in range(21):
        tick_snapshot_detectors(
            session, store, now=start + timedelta(seconds=30 * i),
            snapshot_fn=fake_snapshot, week52_refs={}, session_open=True,
        )
    signed_box["signed"] = 60.0
    nxt = start + timedelta(seconds=30 * 21)
    for i in range(3):
        tick_snapshot_detectors(
            session, store, now=nxt + timedelta(seconds=30 * i),
            snapshot_fn=fake_snapshot, week52_refs={}, session_open=True,
        )
    # Velocity failure neither aborts the tick nor discards the turn candidate.
    assert event_types(session) == ["sector_turn_bullish"]
    assert store.get("sector:BANKING", now=nxt + timedelta(seconds=60))["confirmed_sign"] == 1


# --------------------------------------------------------------------------- #
# V575 volume spike (#4): S1-S5 + india-literal pin (params.key gate)
# --------------------------------------------------------------------------- #
def test_tick_snapshot_volume_spike_emits_once_after_seed(session):
    # S1: default snapshot universe (all_equity -> params.key "india").
    store = InMemoryDetectorStateStore()
    envelope = snapshot_envelope([vol_spike_row()])

    def fake_snapshot(_universe, _limit):
        return envelope

    first = tick_snapshot_detectors(
        session, store, now=at(9, 10, 0, 0), snapshot_fn=fake_snapshot,
        week52_refs={}, session_open=True,
    )
    assert first["emitted"] == 0
    assert event_types(session) == []
    seeded = store.get("symbol:RELIANCE:vol_spike", now=at(9, 10, 0, 0))
    assert seeded is not None and seeded["vol_armed"] is True

    second = tick_snapshot_detectors(
        session, store, now=at(9, 10, 0, 30), snapshot_fn=fake_snapshot,
        week52_refs={}, session_open=True,
    )
    assert second["emitted"] == 1
    assert event_types(session) == ["volume_spike_symbol"]
    row = session.query(NotifierEvent).one()
    payload = json.loads(row.payload_json)
    assert payload["relative_volume"] == pytest.approx(6.0)
    assert row.dedupe_key.startswith("vol_spike:RELIANCE:bullish:")
    assert row.severity == "info"

    third = tick_snapshot_detectors(
        session, store, now=at(9, 10, 1, 0), snapshot_fn=fake_snapshot,
        week52_refs={}, session_open=True,
    )
    assert third["emitted"] == 0
    assert db_count(session) == 1


def test_tick_snapshot_volume_spike_india_literal_universe_emits(session):
    # V563 defect pin: explicit universe="india" must run the vol limb
    # (params_for_universe("india").key == "india").
    store = InMemoryDetectorStateStore()
    envelope = snapshot_envelope([vol_spike_row()])

    def fake_snapshot(_universe, _limit):
        return envelope

    first = tick_snapshot_detectors(
        session, store, now=at(9, 10, 0, 0), universe="india",
        snapshot_fn=fake_snapshot, week52_refs={}, session_open=True,
    )
    assert first["emitted"] == 0
    assert store.get("symbol:RELIANCE:vol_spike", now=at(9, 10, 0, 0)) is not None
    second = tick_snapshot_detectors(
        session, store, now=at(9, 10, 0, 30), universe="india",
        snapshot_fn=fake_snapshot, week52_refs={}, session_open=True,
    )
    assert second["emitted"] == 1
    assert event_types(session) == ["volume_spike_symbol"]


@pytest.mark.parametrize("universe", ["us", "usa", "america"])
def test_tick_snapshot_volume_spike_us_universe_never_emits(session, universe):
    # S2: session_open=True isolates the India gate from the session gate.
    # "america" is rejected even earlier (unknown_universe skip); either way
    # the vol limb must never read/write state or emit.
    store = InMemoryDetectorStateStore()
    envelope = snapshot_envelope([vol_spike_row()])

    def fake_snapshot(_universe, _limit):
        return envelope

    for second in (0, 30):
        summary = tick_snapshot_detectors(
            session, store, now=at(9, 10, 0, second), universe=universe,
            snapshot_fn=fake_snapshot, week52_refs={}, session_open=True,
        )
        assert summary["emitted"] == 0
    assert event_types(session) == []
    assert db_count(session) == 0
    assert store.get("symbol:RELIANCE:vol_spike") is None


def test_tick_snapshot_volume_spike_missing_relvol_no_write_guard(session):
    # S3: missing relvol seeds in-detector but _near_vol_spike blocks writes.
    store = InMemoryDetectorStateStore()
    missing = reliance_row(change=2.0, change_5m=0.5, value_traded=50 * CR)
    envelope = snapshot_envelope([missing])

    def fake_snapshot(_universe, _limit):
        return envelope

    for second in (0, 30):
        summary = tick_snapshot_detectors(
            session, store, now=at(9, 10, 0, second), snapshot_fn=fake_snapshot,
            week52_refs={}, session_open=True,
        )
        assert summary["emitted"] == 0
        assert store.get("symbol:RELIANCE:vol_spike") is None

    # Below the re-arm band also never persists a seed.
    quiet_store = InMemoryDetectorStateStore()
    quiet = snapshot_envelope([vol_spike_row(relative_volume=1.0)])
    tick_snapshot_detectors(
        session, quiet_store, now=at(9, 10, 0, 0),
        snapshot_fn=lambda _u, _l: quiet, week52_refs={}, session_open=True,
    )
    assert quiet_store.get("symbol:RELIANCE:vol_spike") is None
    assert db_count(session) == 0


def test_tick_snapshot_volume_spike_stale_envelope_skips_and_writes_nothing(session):
    # S4 bonus: envelope stale gate runs before any detector limb.
    store = InMemoryDetectorStateStore()
    envelope = snapshot_envelope([vol_spike_row()], stale=True)
    summary = tick_snapshot_detectors(
        session, store, now=at(9, 10, 0, 0),
        snapshot_fn=lambda _u, _l: envelope, week52_refs={}, session_open=True,
    )
    assert summary["skipped"] is True
    assert summary["reason"] == "stale_snapshot"
    assert store.get("symbol:RELIANCE:vol_spike") is None
    assert db_count(session) == 0


def test_tick_snapshot_volume_spike_failure_isolated_from_price_move(session, monkeypatch):
    # S5: a raising vol detector is isolated; price_move still emits.
    def boom(*_args, **_kwargs):
        raise RuntimeError("vol detector down")

    monkeypatch.setattr(notifier_service, "detect_volume_spike", boom)
    store = InMemoryDetectorStateStore()
    row = reliance_row(
        relative_volume=6.0, value_traded=50 * CR,
        volume=1_000_000.0, avg_volume=150_000.0,
    )
    envelope = snapshot_envelope([row])

    def fake_snapshot(_universe, _limit):
        return envelope

    tick_snapshot_detectors(
        session, store, now=at(9, 10, 0, 0), snapshot_fn=fake_snapshot,
        week52_refs={}, session_open=True,
    )
    second = tick_snapshot_detectors(
        session, store, now=at(9, 10, 0, 30), snapshot_fn=fake_snapshot,
        week52_refs={}, session_open=True,
    )
    assert second["emitted"] == 1
    assert event_types(session) == ["price_move_spike"]
    assert db_count(session) == 1


# --------------------------------------------------------------------------- #
# #6 index move (#V584): tick, run-tick limb and loop limb
# --------------------------------------------------------------------------- #
def test_tick_index_injected_rows_emit_once_and_persist_state(session):
    store = InMemoryDetectorStateStore()
    summary = _drive_index_timeline(session, store)
    assert summary["indexes"] == 1
    assert summary["candidates"] == 1
    assert summary["emitted"] == 1
    assert summary["by_type"] == {"index_move_spike": 1}
    assert event_types(session) == ["index_move_spike"]

    row = session.query(NotifierEvent).one()
    assert row.entity_id == "NIFTY"
    assert json.loads(row.payload_json)["trigger_kind"] == "5m"
    state = store.get("index:NIFTY", now=at(9, 10, 6))
    assert state is not None and state["samples"]
    assert state["armed"] is False

    tick_index_detectors(
        session, store, now=at(9, 10, 6, 30),
        index_rows={"NIFTY": index_row(0.50)}, session_open=True,
    )
    assert db_count(session) == 1


def test_tick_index_closed_session_skips_without_touching_rows(session):
    calls = []

    def exploding_ticker_fn():
        calls.append(1)
        raise AssertionError("ticker must not be called while closed")

    store = InMemoryDetectorStateStore()
    summary = tick_index_detectors(
        session, store, now=at(9, 10, 0), session_open=False,
        index_rows={"NIFTY": index_row(0.0)}, ticker_fn=exploding_ticker_fn,
    )
    assert summary["skipped"] is True and summary["reason"] == "market_closed"
    assert calls == []
    assert db_count(session) == 0
    assert store.get("index:NIFTY") is None

    # Real India session gate (Sunday) via session_open=None.
    sunday = tick_index_detectors(
        session, store, now=datetime(2026, 12, 13, 10, 0, tzinfo=IST), ticker_fn=exploding_ticker_fn,
    )
    assert sunday["skipped"] is True and sunday["reason"] == "market_closed"
    assert calls == []


def test_tick_index_no_rows_skips_and_never_fetches(session, monkeypatch):
    provider = AsyncMock(side_effect=AssertionError("sync tick must never fetch"))
    monkeypatch.setattr("api.market_ticker.get_all_tickers", provider)
    summary = tick_index_detectors(
        session, InMemoryDetectorStateStore(), now=at(9, 10, 0),
        index_rows=None, ticker_fn=None, session_open=True,
    )
    assert summary["skipped"] is True
    assert summary["reason"] == "no_index_rows"
    assert summary["indexes"] == 0
    provider.assert_not_called()


def test_tick_index_ticker_fn_rows_and_failure(session):
    store = InMemoryDetectorStateStore()
    summary = tick_index_detectors(
        session, store, now=at(9, 10, 0), session_open=True,
        ticker_fn=lambda: {"^NSEI": index_row(0.0)},
    )
    assert summary["indexes"] == 1
    state = store.get("index:NIFTY", now=at(9, 10, 0))
    assert state is not None and len(state["samples"]) == 1

    def broken():
        raise RuntimeError("ticker down")

    failed = tick_index_detectors(
        session, InMemoryDetectorStateStore(), now=at(9, 10, 0, 30),
        session_open=True, ticker_fn=broken,
    )
    assert failed["skipped"] is True and failed["reason"] == "ticker_error"
    assert db_count(session) == 0


def test_tick_index_whitelist_ignores_non_index_rows(session):
    store = InMemoryDetectorStateStore()
    summary = tick_index_detectors(
        session, store, now=at(9, 10, 0), session_open=True,
        index_rows={
            "^NSEI": index_row(0.0),
            "GC=F": {"symbol": "GC=F", "price": 2400.0, "change_percent": 2.5},
        },
    )
    assert summary["indexes"] == 1
    assert store.get("index:GC=F") is None
    assert store.get("index:NIFTY", now=at(9, 10, 0)) is not None
    assert db_count(session) == 0

    gc_only = tick_index_detectors(
        session, InMemoryDetectorStateStore(), now=at(9, 10, 0, 30), session_open=True,
        index_rows={"GC=F": {"symbol": "GC=F", "price": 2400.0, "change_percent": 2.5}},
    )
    assert gc_only["skipped"] is True and gc_only["reason"] == "no_valid_index_rows"

    # Belt: missing price and missing identity are both dropped pre-detector.
    for bad_rows in (
        {"^NSEI": {"change_percent": 0.5}},
        [{"price": 25100.0, "change_percent": 0.9}],
    ):
        belt_store = InMemoryDetectorStateStore()
        belt = tick_index_detectors(
            session, belt_store, now=at(9, 10, 1), session_open=True, index_rows=bad_rows,
        )
        assert belt["skipped"] is True and belt["reason"] == "no_valid_index_rows"
        assert belt_store.get("index:NIFTY") is None


def test_tick_index_stale_error_row_is_noop(session):
    store = InMemoryDetectorStateStore()
    for when in (at(9, 10, 0), at(9, 10, 0, 30), at(9, 10, 1)):
        tick_index_detectors(
            session, store, now=when, session_open=True,
            index_rows={"NIFTY": index_row(0.0)},
        )
    before = len(store.get("index:NIFTY", now=at(9, 10, 1))["samples"])

    # (a) Error shape: price 0 fails the belt filter before the detector.
    errored = tick_index_detectors(
        session, store, now=at(9, 10, 1, 30), session_open=True,
        index_rows={"^NSEI": {
            "symbol": "^NSEI", "price": 0, "change_percent": 0.0,
            "error": "Could not fetch price for ^NSEI",
        }},
    )
    assert errored["emitted"] == 0
    assert len(store.get("index:NIFTY", now=at(9, 10, 1, 30))["samples"]) == before

    # (b) Stale flag passes the belt but the detector itself no-ops.
    stale = tick_index_detectors(
        session, store, now=at(9, 10, 2), session_open=True,
        index_rows={"NIFTY": index_row(0.9, stale=True)},
    )
    assert stale["indexes"] == 1 and stale["emitted"] == 0
    assert len(store.get("index:NIFTY", now=at(9, 10, 2))["samples"]) == before
    assert db_count(session) == 0


def test_tick_index_per_index_failure_isolated(session, monkeypatch):
    real_detect = notifier_service.detect_index_move

    def flaky(prev_state, row, now):
        if row.get("index") == "NIFTY":
            raise RuntimeError("index detector down")
        return real_detect(prev_state, row, now)

    monkeypatch.setattr(notifier_service, "detect_index_move", flaky)
    store = InMemoryDetectorStateStore()
    summary = tick_index_detectors(
        session, store, now=at(9, 10, 0), session_open=True,
        index_rows={
            "NIFTY": index_row(0.0),
            "BANKNIFTY": index_row(0.0, symbol="^NSEBANK"),
        },
    )
    assert summary["indexes"] == 2 and summary["emitted"] == 0
    assert store.get("index:NIFTY") is None
    bank = store.get("index:BANKNIFTY", now=at(9, 10, 0))
    assert bank is not None and len(bank["samples"]) == 1
    assert db_count(session) == 0


def test_run_notifier_tick_index_limb(session):
    empty_snapshot = lambda _u, _l: snapshot_envelope([])  # noqa: E731
    store = InMemoryDetectorStateStore()
    start = at(9, 10, 0)
    results = None
    steps = [(start + timedelta(seconds=30 * i), 0.0) for i in range(10)]
    steps += [(at(9, 10, 5), 0.10), (at(9, 10, 5, 30), 0.45), (at(9, 10, 6), 0.50)]
    for when, cp in steps:
        results = run_notifier_tick(
            session, store, now=when, snapshot_fn=empty_snapshot,
            week52_refs={}, session_open=True,
            index_rows={"NIFTY": index_row(cp)},
        )
    assert results["index"]["emitted"] == 1
    assert "snapshot" in results and "patterns" in results and "eod_reconcile" in results

    def broken():
        raise RuntimeError("ticker down")

    failed = run_notifier_tick(
        session, InMemoryDetectorStateStore(), now=at(9, 10, 6, 30),
        snapshot_fn=empty_snapshot, week52_refs={}, session_open=True,
        ticker_fn=broken,
    )
    assert failed["index"]["reason"] == "ticker_error"
    assert "snapshot" in failed and "patterns" in failed

    default = run_notifier_tick(
        session, InMemoryDetectorStateStore(), now=at(9, 10, 7),
        snapshot_fn=empty_snapshot, week52_refs={}, session_open=True,
    )
    assert default["index"]["reason"] == "no_index_rows"


def test_notifier_loop_index_fetch_failure_isolated(monkeypatch):
    captured = {}
    index_calls = []

    class _FakeDb:
        def close(self):
            pass

    def fake_snapshot(_db):
        return {"skipped": False, "last_close_by_symbol": {}}

    def fake_pattern(_db, *, last_close_by_symbol=None):
        captured["pattern"] = True
        return {"skipped": False}

    def fake_index(*_args, **_kwargs):
        index_calls.append(1)
        return {"skipped": False}

    class _LoopDone(Exception):
        pass

    async def fake_sleep(_seconds):
        raise _LoopDone

    monkeypatch.setattr(notifier_service, "tick_snapshot_detectors", fake_snapshot)
    monkeypatch.setattr(notifier_service, "tick_pattern_detectors", fake_pattern)
    monkeypatch.setattr(notifier_service, "tick_eod_reconcile", lambda _db: {"skipped": False})
    monkeypatch.setattr(notifier_service, "tick_retention_prune", lambda _db: {"skipped": True})
    monkeypatch.setattr(notifier_service, "tick_index_detectors", fake_index)
    # Pre-V550 KeyError shape: the loop must isolate it and keep ticking.
    monkeypatch.setattr(
        "api.market_ticker.get_all_tickers",
        AsyncMock(side_effect=KeyError("symbol")),
    )
    monkeypatch.setattr(notifier_service.asyncio, "sleep", fake_sleep)
    monkeypatch.setenv("NOTIFIER_ENABLED", "1")

    with pytest.raises(_LoopDone):
        asyncio.run(
            notifier_loop(
                session_factory=_FakeDb,
                snapshot_tick_sec=1,
                pattern_poll_sec=1,
                eod_poll_sec=1,
            )
        )
    assert captured.get("pattern") is True
    assert index_calls == []


def test_notifier_loop_index_limb_maps_whitelist_and_uses_own_session(monkeypatch):
    captured = {}
    instances = []

    class _FakeDb:
        def close(self):
            pass

    def factory():
        db = _FakeDb()
        instances.append(db)
        return db

    def fake_snapshot(db):
        captured["snapshot_db"] = db
        return {"skipped": False, "last_close_by_symbol": {}}

    def fake_index(db, *, index_rows=None, constituent_changes=None):
        captured["index_db"] = db
        captured["index_rows"] = index_rows
        captured["constituent_changes"] = constituent_changes
        return {"skipped": False}

    class _LoopDone(Exception):
        pass

    async def fake_sleep(_seconds):
        raise _LoopDone

    tickers = {
        "^NSEI": SimpleNamespace(
            symbol="^NSEI", price=25125.0, change_percent=0.5,
            change=125.0, prev_close=25000.0, source="yahoo",
        ),
        "^NSEBANK": {
            "symbol": "^NSEBANK", "price": 51200.0, "change_percent": 0.1,
            "change": 51.0, "prev_close": 51149.0, "source": "yahoo",
        },
        "GC=F": SimpleNamespace(
            symbol="GC=F", price=2400.0, change_percent=2.5,
            change=58.0, prev_close=2342.0, source="yahoo",
        ),
    }
    monkeypatch.setattr(notifier_service, "tick_snapshot_detectors", fake_snapshot)
    monkeypatch.setattr(notifier_service, "tick_pattern_detectors", lambda _db, **_k: {"skipped": False})
    monkeypatch.setattr(notifier_service, "tick_eod_reconcile", lambda _db: {"skipped": False})
    monkeypatch.setattr(notifier_service, "tick_retention_prune", lambda _db: {"skipped": True})
    monkeypatch.setattr(notifier_service, "tick_index_detectors", fake_index)
    monkeypatch.setattr("api.market_ticker.get_all_tickers", AsyncMock(return_value=tickers))
    monkeypatch.setattr(notifier_service.asyncio, "sleep", fake_sleep)
    monkeypatch.setenv("NOTIFIER_ENABLED", "1")

    with pytest.raises(_LoopDone):
        asyncio.run(
            notifier_loop(
                session_factory=factory,
                snapshot_tick_sec=1,
                pattern_poll_sec=1,
                eod_poll_sec=1,
            )
        )
    rows = captured["index_rows"]
    assert set(rows) == {"NIFTY", "BANKNIFTY"}
    assert rows["NIFTY"]["index"] == "NIFTY"
    assert rows["BANKNIFTY"]["index"] == "BANKNIFTY"
    assert captured["index_db"] is not captured["snapshot_db"]
    assert captured["index_db"] in instances
    assert captured["constituent_changes"] == {}


# --------------------------------------------------------------------------- #
# V594 S/R (#9/#10): S1-S10 (TEST_PLAN §C)
# --------------------------------------------------------------------------- #
def test_tick_snapshot_sr_near_only_writes_state(session):
    # S1: far ticks never touch SR state; near ticks seed, then touch emits.
    store = InMemoryDetectorStateStore()
    books = {"RELIANCE": {"levels": [SR_RES]}}
    t0 = at(9, 10, 0, 0)

    far = _sr_tick(session, store, t0, [_sr_row(110.0)], sr_books=books)
    assert far["sr_universe"] == 1
    assert far["sr_near"] == 0
    assert far["sr_candidates"] == 0
    assert store.get("symbol:RELIANCE:sr") is None

    seeded = _sr_tick(
        session, store, t0 + timedelta(seconds=30), [_sr_row(99.5)], sr_books=books
    )
    assert seeded["sr_near"] == 1
    state = store.get("symbol:RELIANCE:sr", now=t0 + timedelta(seconds=30))
    assert state is not None and state["seen"] is True
    assert event_types(session) == []

    touched = _sr_tick(
        session, store, t0 + timedelta(seconds=60), [_sr_row(100.0)], sr_books=books
    )
    assert touched["sr_candidates"] == 1
    assert touched["by_type"]["sr_level_touch"] == 1
    assert event_types(session) == ["sr_level_touch"]


def test_tick_snapshot_sr_cap_env_override_order_and_dropped_log(
    session, monkeypatch, caplog
):
    # S2: allowlist-first, then F&O value_traded desc; env cap, param wins.
    monkeypatch.setenv("NOTIFIER_SR_MAX_SYMBOLS", "2")
    monkeypatch.setenv("NOTIFIER_SR_SYMBOLS", "ZZZ")
    calls = []

    def level_fn(symbol, timeframe):
        calls.append((symbol, timeframe))
        return {"levels": []}

    rows = [
        _sr_row(500.0, symbol="ZZZ", fno=False, value_traded=999 * CR),
        _sr_row(500.0, symbol="BBB", value_traded=30 * CR),
        _sr_row(500.0, symbol="CCC", value_traded=20 * CR),
        _sr_row(500.0, symbol="AAA", value_traded=10 * CR),
    ]
    store = InMemoryDetectorStateStore()
    with caplog.at_level(logging.WARNING, logger="api.notifier.service"):
        first = _sr_tick(
            session, store, at(9, 10, 0, 0), rows, sr_level_fn=level_fn
        )
    assert {sym for sym, _tf in calls} == {"ZZZ", "BBB"}
    assert first["sr_universe"] == 2
    assert first["sr_dropped"] == 2
    assert "notifier SR universe truncated dropped=2 cap=2" in caplog.text

    second = _sr_tick(
        session, store, at(9, 10, 0, 30), rows,
        sr_level_fn=level_fn, sr_max_symbols=3,
    )
    assert {sym for sym, _tf in calls} == {"ZZZ", "BBB", "CCC"}
    assert second["sr_universe"] == 3
    assert second["sr_dropped"] == 1
    assert "notifier SR universe truncated dropped=1 cap=3" in caplog.text


def test_tick_snapshot_sr_book_loads_once_per_session(session):
    # S3: present book loads once per IST session; next-day tick reloads.
    calls = []

    def level_fn(symbol, timeframe):
        calls.append((symbol, timeframe))
        return {"levels": [SR_RES]}

    store = InMemoryDetectorStateStore()
    t0 = at(9, 10, 0, 0)
    for delta, close in ((0, 99.5), (30, 100.0), (60, 100.1)):
        _sr_tick(
            session, store, t0 + timedelta(seconds=delta), [_sr_row(close)],
            sr_level_fn=level_fn,
        )
    assert calls == [("RELIANCE", "1D")]
    assert event_types(session) == ["sr_level_touch"]

    _sr_tick(session, store, at(10, 10, 0, 0), [_sr_row(99.5)], sr_level_fn=level_fn)
    assert calls == [("RELIANCE", "1D"), ("RELIANCE", "1D")]


def test_tick_snapshot_sr_none_book_skips_and_logs_once(session, caplog):
    # S4: None book skips SR, logs once per session, retries <=1/TTL; the
    # 52W limb still emits on the same tick (failure isolation).
    calls = []

    def level_fn(symbol, timeframe):
        calls.append((symbol, timeframe))
        return None

    refs = {"RELIANCE": {"high": 100.0, "low": 90.0, "close": 95.0}}
    rows = [_sr_row(99.5, high=100.5, low=95.0)]
    store = InMemoryDetectorStateStore()
    t0 = at(9, 10, 0, 0)
    with caplog.at_level(logging.WARNING, logger="api.notifier.service"):
        first = _sr_tick(
            session, store, t0, rows, week52_refs=refs, sr_level_fn=level_fn
        )
        second = _sr_tick(
            session, store, t0 + timedelta(seconds=30), rows,
            week52_refs=refs, sr_level_fn=level_fn,
        )
    assert first["sr_missing_books"] == 1
    assert second["sr_missing_books"] == 1
    assert store.get("symbol:RELIANCE:sr") is None
    assert calls == [("RELIANCE", "1D")]
    missing_logs = [
        rec for rec in caplog.records
        if "notifier SR level book missing" in rec.getMessage()
    ]
    assert len(missing_logs) == 1
    assert event_types(session) == ["stock_52w_high_touch"]


def test_tick_snapshot_sr_us_universe_skips(session):
    # S5: params.key gate — US ticks never build the SR universe or load books.
    calls = []

    def level_fn(symbol, timeframe):
        calls.append((symbol, timeframe))
        return {"levels": [SR_RES]}

    store = InMemoryDetectorStateStore()
    summary = _sr_tick(
        session, store, at_et(9, 45), [_sr_row(99.5)],
        universe="us", sr_level_fn=level_fn,
    )
    assert calls == []
    assert summary["sr_universe"] == 0
    assert summary["sr_near"] == 0
    assert summary["sr_candidates"] == 0
    assert summary["sr_missing_books"] == 0
    assert store.get("symbol:RELIANCE:sr") is None
    assert [t for t in event_types(session) if t.startswith("sr_level_")] == []


def test_tick_snapshot_sr_single_entry_per_tick(session, monkeypatch):
    # S6: exactly one detect_sr_levels call per near symbol-tick.
    real_detect = notifier_service.detect_sr_levels
    calls = []

    def counting(*args, **kwargs):
        calls.append(args)
        return real_detect(*args, **kwargs)

    monkeypatch.setattr(notifier_service, "detect_sr_levels", counting)
    store = InMemoryDetectorStateStore()
    books = {"RELIANCE": [SR_RES]}  # bare list book shape also accepted
    t0 = at(9, 10, 0, 0)
    _sr_tick(session, store, t0, [_sr_row(99.5)], sr_books=books)
    _sr_tick(
        session, store, t0 + timedelta(seconds=30), [_sr_row(100.0)], sr_books=books
    )
    assert len(calls) == 2
    assert event_types(session) == ["sr_level_touch"]


def test_tick_snapshot_sr_week52_double_fire_accepted_r3(session):
    # S7/R3: week52-sourced SR level + 52W touch both fire; dedupe keys differ.
    refs = {"RELIANCE": {"high": 100.0, "low": 90.0, "close": 95.0}}
    books = {"RELIANCE": {"levels": [SR_RES]}}
    store = InMemoryDetectorStateStore()
    t0 = at(9, 10, 0, 0)
    for delta, close in ((0, 99.5), (30, 100.0), (60, 100.3), (90, 100.4)):
        _sr_tick(
            session, store, t0 + timedelta(seconds=delta),
            [_sr_row(close, high=100.5, low=95.0)],
            week52_refs=refs, sr_books=books,
        )
    types = event_types(session)
    assert "stock_52w_high_touch" in types
    assert "sr_level_touch" in types
    assert "sr_level_break" in types
    keys = {row.dedupe_key for row in session.query(NotifierEvent).all()}
    assert f"52w_touch:RELIANCE:high:{t0.date().isoformat()}" in keys
    assert f"sr_touch:RELIANCE:lvlR100:{t0.date().isoformat()}:1D" in keys
    assert f"sr_break:RELIANCE:lvlR100:{t0.date().isoformat()}:1D" in keys


def test_tick_snapshot_sr_same_day_dedupe_caps_refire_r4(session):
    # S8/R4: pure-layer refire after cooldown still inserts one DB row/day.
    books = {"RELIANCE": {"levels": [SR_RES]}}
    store = InMemoryDetectorStateStore()
    t0 = at(9, 10, 0, 0)

    def tick(delta, close):
        return _sr_tick(
            session, store, t0 + timedelta(seconds=delta), [_sr_row(close)],
            sr_books=books,
        )

    tick(0, 99.5)
    first = tick(30, 100.0)
    assert first["sr_candidates"] == 1
    assert event_types(session) == ["sr_level_touch"]

    tick(60, 99.0)  # full retreat re-arms, still inside cooldown
    suppressed = tick(90, 100.0)
    assert suppressed["sr_candidates"] == 0

    tick(3630, 99.0)  # retreat after cooldown expiry
    refire = tick(3660, 100.0)
    assert refire["sr_candidates"] == 1
    assert refire["candidates"] >= 1
    assert refire["duplicates"] >= 1
    assert event_types(session) == ["sr_level_touch"]
    assert db_count(session) == 1


def test_tick_snapshot_sr_strength_none_default_excluded_r1(session):
    # S9/R1: strength=None (PDH-style) is ineligible at the service layer.
    pdh = {
        "level_key": "lvlPDH", "symbol": "RELIANCE", "timeframe": "1D",
        "kind": "resistance", "source": "session", "geometry": "horizontal",
        "price": 100.0, "strength": None, "evidence": {"role": "PDH"},
    }
    store = InMemoryDetectorStateStore()
    summary = _sr_tick(
        session, store, at(9, 10, 0, 0), [_sr_row(100.0)],
        sr_books={"RELIANCE": {"levels": [pdh]}},
    )
    assert summary["sr_universe"] == 1
    assert summary["sr_near"] == 0
    assert store.get("symbol:RELIANCE:sr") is None
    assert db_count(session) == 0


def test_tick_snapshot_sr_failure_isolated_per_symbol(session, monkeypatch, caplog):
    # S10: one symbol's S/R failure never takes the tick (or the other
    # symbol's touch) down. A loader raise is swallowed inside
    # _cached_sr_levels (load-failed warning; None-book path pinned in S4),
    # so the limb failure is pinned here at the detector call itself.
    real_detect = notifier_service.detect_sr_levels

    def flaky(prev_state, row, levels, now, **kwargs):
        if str(row.get("symbol") or "").upper() == "AAA":
            raise RuntimeError("sr detector down for AAA")
        return real_detect(prev_state, row, levels, now, **kwargs)

    monkeypatch.setattr(notifier_service, "detect_sr_levels", flaky)
    levels_by_symbol = {
        "AAA": _sr_resistance_level(symbol="AAA", level_key="lvlAAA100"),
        "BBB": _sr_resistance_level(symbol="BBB", level_key="lvlBBB100"),
    }

    def level_fn(symbol, timeframe):
        return {"levels": [levels_by_symbol[symbol]]}

    store = InMemoryDetectorStateStore()
    t0 = at(9, 10, 0, 0)
    with caplog.at_level(logging.WARNING, logger="api.notifier.service"):
        _sr_tick(
            session, store, t0,
            [_sr_row(99.5, symbol="AAA"), _sr_row(99.5, symbol="BBB")],
            sr_level_fn=level_fn,
        )
        _sr_tick(
            session, store, t0 + timedelta(seconds=30),
            [_sr_row(99.5, symbol="AAA"), _sr_row(100.0, symbol="BBB")],
            sr_level_fn=level_fn,
        )
    assert "notifier S/R detector failed symbol=AAA" in caplog.text
    assert store.get("symbol:AAA:sr") is None
    assert store.get("symbol:BBB:sr", now=t0 + timedelta(seconds=30)) is not None
    assert event_types(session) == ["sr_level_touch"]


# --------------------------------------------------------------------------- #
# W4 watchlist tick limb (BACKEND §2.1-§2.6): loader, per-row clone layer,
# dedupe rewrite, breaker priority, Telegram watch branch
# --------------------------------------------------------------------------- #
@pytest.fixture(autouse=True)
def _watch_cache_isolation():
    notifier_service.bust_watch_cache()
    yield
    notifier_service.bust_watch_cache()


def _watch_user(session, email):
    user = User(email=email, hashed_password="x")
    session.add(user)
    session.commit()
    return user.id


def _seed_watch_user_prefs(session, uid, *, type_pref, chat_ref=FAKE_CHAT_REF):
    session.add(
        UserSavedConfig(
            user_id=uid,
            scope="notifier.prefs",
            name="",
            version=1,
            config={
                "types": {"price_move_spike": type_pref},
                "cooldown_scale": 1.0,
                "telegram_chat_ref": chat_ref,
            },
        )
    )
    session.commit()


def _seed_watchlist(session, uid, items):
    session.add(
        UserSavedConfig(
            user_id=uid,
            scope="notifier.watchlist",
            name="",
            version=1,
            config={"items": items},
        )
    )
    session.commit()


def _watch_alert(alert_id, kind, params, **overrides):
    alert = {
        "id": alert_id,
        "kind": kind,
        "enabled": True,
        "cooldown_sec": 60,
        "severity_floor": None,
        "telegram": False,
        "params": params,
    }
    alert.update(overrides)
    return alert


def _watch_items(item_id, symbol, alerts, market="india"):
    return [{"id": item_id, "symbol": symbol, "market": market, "alerts": alerts}]


def _watch_row(close, **overrides):
    # change fields zeroed: every global detector stays silent on this row.
    row = reliance_row(
        change=0.0, change_5m=0.0, close=close, high=close, low=close
    )
    row.update(overrides)
    return row


def _watch_tick(session, store, when, rows, **overrides):
    notifier_service.bust_watch_cache()
    kwargs = {
        "now": when,
        "snapshot_fn": lambda _u, _l: snapshot_envelope(rows),
        "week52_refs": {},
        "session_open": True,
    }
    kwargs.update(overrides)
    return tick_snapshot_detectors(session, store, **kwargs)


def _watch_events(session, uid=None):
    query = session.query(NotifierEvent).order_by(NotifierEvent.id)
    if uid is not None:
        query = query.filter(NotifierEvent.user_id == uid)
    return query.all()


def test_watch_price_cross_emits_once_with_counter_dedupe(session):
    uid = _watch_user(session, "watch-a@test.com")
    _seed_watchlist(
        session,
        uid,
        _watch_items(
            "item-1",
            "RELIANCE",
            [_watch_alert("a1", "price_above", {"threshold": 2500.0, "hysteresis_pct": 0.0})],
        ),
    )
    store = InMemoryDetectorStateStore()
    t0 = at(9, 10, 0)
    seeded = _watch_tick(session, store, t0, [_watch_row(2400.0)])
    assert seeded["watch_candidates"] == 0 and seeded["watch_emitted"] == 0
    assert _watch_events(session) == []

    crossed = _watch_tick(session, store, t0 + timedelta(seconds=30), [_watch_row(2600.0)])
    assert crossed["watch_candidates"] == 1 and crossed["watch_emitted"] == 1
    rows = _watch_events(session, uid)
    assert len(rows) == 1
    row = rows[0]
    assert row.event_type == "watch_price_cross"
    assert row.dedupe_key == f"watch:{uid}:a1:pcross:1"
    payload = json.loads(row.payload_json)
    assert payload["watch"] is True
    assert payload["watch_rule_id"] == "a1"
    assert payload["kind"] == "price_above"
    assert payload["telegram"] is False
    assert payload["severity_floor"] is None
    assert payload["threshold"] == 2500.0

    _watch_tick(session, store, t0 + timedelta(seconds=60), [_watch_row(2600.0)])
    assert len(_watch_events(session, uid)) == 1  # still above: no flip, no row


def test_watch_emit_hwm_read_once_per_evaluation(session, monkeypatch):
    """The emit-counter mirror is read once, not again after the state put."""
    uid = _watch_user(session, "watch-hwm@test.com")
    _seed_watchlist(
        session,
        uid,
        _watch_items(
            "item-hwm",
            "RELIANCE",
            [_watch_alert("a-hwm", "price_above", {"threshold": 2500.0, "hysteresis_pct": 0.0})],
        ),
    )
    store = InMemoryDetectorStateStore()
    t0 = at(9, 10, 0)
    _watch_tick(session, store, t0, [_watch_row(2400.0)])  # seed below

    hwm_reads = []
    real_emit_hwm = notifier_service._emit_hwm

    def counting_emit_hwm(store_arg, key, now):
        hwm_reads.append(key)
        return real_emit_hwm(store_arg, key, now)

    monkeypatch.setattr(notifier_service, "_emit_hwm", counting_emit_hwm)
    crossed = _watch_tick(session, store, t0 + timedelta(seconds=30), [_watch_row(2600.0)])

    assert crossed["watch_evaluated"] == 1
    assert len(_watch_events(session, uid)) == 1
    # Exactly one HWM read for the evaluation: the post-put re-read is gone
    # (it used to be two), while the mirror is still written.
    assert hwm_reads == [f"watch:{uid}:a-hwm:price_cross"]
    assert store.get(f"watch:{uid}:a-hwm:price_cross:emit_hwm", now=t0) == {"emit_count": 1}


def test_watch_price_cross_cooldown_consumes_then_recross_increments(session):
    uid = _watch_user(session, "watch-b@test.com")
    _seed_watchlist(
        session,
        uid,
        _watch_items(
            "item-1",
            "RELIANCE",
            [
                _watch_alert(
                    "a1",
                    "price_above",
                    {"threshold": 2500.0, "hysteresis_pct": 0.0},
                    cooldown_sec=120,
                )
            ],
        ),
    )
    store = InMemoryDetectorStateStore()
    t0 = at(9, 10, 0)
    _watch_tick(session, store, t0, [_watch_row(2400.0)])  # seed below
    _watch_tick(session, store, t0 + timedelta(seconds=30), [_watch_row(2600.0)])  # emit 1
    assert len(_watch_events(session, uid)) == 1
    _watch_tick(session, store, t0 + timedelta(seconds=60), [_watch_row(2400.0)])  # dip
    inside = _watch_tick(
        session, store, t0 + timedelta(seconds=90), [_watch_row(2600.0)]
    )  # re-cross inside cooldown: consumed, not deferred
    assert inside["watch_candidates"] == 0
    assert len(_watch_events(session, uid)) == 1
    state = store.get(f"watch:{uid}:a1:price_cross", now=t0 + timedelta(seconds=90))
    assert state is not None and state["side"] == "above"  # side still advanced
    _watch_tick(session, store, t0 + timedelta(seconds=120), [_watch_row(2400.0)])
    _watch_tick(session, store, t0 + timedelta(seconds=240), [_watch_row(2600.0)])
    rows = _watch_events(session, uid)
    assert [r.dedupe_key for r in rows] == [
        f"watch:{uid}:a1:pcross:1",
        f"watch:{uid}:a1:pcross:2",
    ]


def test_watch_fingerprint_edit_reseeds_no_instant_emit(session):
    uid = _watch_user(session, "watch-c@test.com")
    item = _watch_items(
        "item-1",
        "RELIANCE",
        [_watch_alert("a1", "price_above", {"threshold": 2500.0, "hysteresis_pct": 0.0})],
    )
    _seed_watchlist(session, uid, item)
    store = InMemoryDetectorStateStore()
    t0 = at(9, 10, 0)
    _watch_tick(session, store, t0, [_watch_row(2400.0)])
    _watch_tick(session, store, t0 + timedelta(seconds=30), [_watch_row(2600.0)])
    assert len(_watch_events(session, uid)) == 1
    before = store.get(f"watch:{uid}:a1:price_cross", now=t0 + timedelta(seconds=30))["watch_fingerprint"]

    item[0]["alerts"][0]["params"]["threshold"] = 2700.0
    row = (
        session.query(UserSavedConfig)
        .filter_by(user_id=uid, scope="notifier.watchlist")
        .one()
    )
    row.config = {"items": item}
    session.commit()

    edited = _watch_tick(
        session, store, t0 + timedelta(seconds=60), [_watch_row(2800.0)]
    )  # above the NEW threshold, but the edit tick only reseeds
    assert edited["watch_emitted"] == 0
    assert len(_watch_events(session, uid)) == 1
    after = store.get(f"watch:{uid}:a1:price_cross", now=t0 + timedelta(seconds=60))
    assert after["watch_fingerprint"] != before
    assert after["emit_count"] == 1  # counter preserved across the reseed

    _watch_tick(session, store, t0 + timedelta(seconds=90), [_watch_row(2600.0)])
    _watch_tick(session, store, t0 + timedelta(seconds=120), [_watch_row(2800.0)])
    rows = _watch_events(session, uid)
    assert [r.dedupe_key for r in rows] == [
        f"watch:{uid}:a1:pcross:1",
        f"watch:{uid}:a1:pcross:2",
    ]


def test_watch_pct_other_user_isolation_diff_thresholds(session):
    uid_a = _watch_user(session, "watch-pa@test.com")
    uid_b = _watch_user(session, "watch-pb@test.com")
    _seed_watchlist(
        session,
        uid_a,
        _watch_items(
            "item-a",
            "RELIANCE",
            [_watch_alert("pa", "pct_move_5m", {"threshold_pct": 2.0, "direction": "any"})],
        ),
    )
    _seed_watchlist(
        session,
        uid_b,
        _watch_items(
            "item-b",
            "RELIANCE",
            [_watch_alert("pb", "pct_move_5m", {"threshold_pct": 4.0, "direction": "any"})],
        ),
    )
    store = InMemoryDetectorStateStore()
    t0 = at(9, 10, 0)

    def pct_row(change_5m):
        return _watch_row(2500.0, change_5m=change_5m)

    _watch_tick(session, store, t0, [pct_row(1.5)])  # seeds inside A's retreat band
    second = _watch_tick(session, store, t0 + timedelta(seconds=30), [pct_row(2.5)])
    assert second["watch_emitted"] == 1  # only A crosses its 2.0 rule
    a_rows = _watch_events(session, uid_a)
    assert len(a_rows) == 1 and a_rows[0].event_type == "price_move_spike"
    bucket = int((t0 + timedelta(seconds=30)).timestamp()) // 300
    assert a_rows[0].dedupe_key == f"watch:{uid_a}:move:RELIANCE:bullish:{bucket}"
    assert json.loads(a_rows[0].payload_json)["watch_rule_id"] == "pa"
    assert _watch_events(session, uid_b) == []
    assert store.get(f"symbol:RELIANCE:watch:{uid_a}:pa", now=t0 + timedelta(seconds=30)) is not None
    assert store.get(f"symbol:RELIANCE:watch:{uid_b}:pb", now=t0 + timedelta(seconds=30)) is not None

    _watch_tick(session, store, t0 + timedelta(seconds=60), [pct_row(4.5)])
    b_rows = _watch_events(session, uid_b)
    assert len(b_rows) == 1  # B crosses its own 4.0 rule; A is in cooldown
    assert b_rows[0].dedupe_key.startswith(f"watch:{uid_b}:move:RELIANCE:bullish:")
    assert len(_watch_events(session, uid_a)) == 1


def test_watch_pct_move_1m_tick_storm_cooldown_bound_exact(session):
    uid = _watch_user(session, "watch-1m-storm@test.com")
    _seed_watchlist(
        session,
        uid,
        _watch_items(
            "item-1m",
            "RELIANCE",
            [
                _watch_alert(
                    "a1m",
                    "pct_move_1m",
                    {"threshold_pct": 0.5, "direction": "any"},
                    cooldown_sec=None,
                )
            ],
        ),
    )
    store = InMemoryDetectorStateStore()
    t0 = at(9, 10, 0)
    _watch_tick(session, store, t0, [_watch_row(2500.0, change_1m=0.4)])
    assert _watch_events(session, uid) == []
    # 10 ticks, 60s apart, alternating +/-0.8% with distinct closes.
    # Emit at +60s (cooldown until +360s), re-arm on cooldown expiry at
    # +360s, next eligible +660s is beyond the storm -> exactly 2 emits.
    for i in range(1, 11):
        move = 0.8 if i % 2 == 1 else -0.8
        _watch_tick(
            session,
            store,
            t0 + timedelta(seconds=60 * i),
            [_watch_row(2500.0 + i, change_1m=move)],
        )
    rows = _watch_events(session, uid)
    assert len(rows) == 2
    assert all(r.event_type == "price_move_spike" for r in rows)
    assert all(r.user_id == uid for r in rows)
    payloads = [json.loads(r.payload_json) for r in rows]
    assert [p["trigger_kind"] for p in payloads] == ["1m", "1m"]
    assert all(p["kind"] == "pct_move_1m" for p in payloads)
    assert len({r.dedupe_key for r in rows}) == 2


def test_watch_global_breaker_priority_watch_first(session):
    uid = _watch_user(session, "watch-d@test.com")
    _seed_watchlist(
        session,
        uid,
        _watch_items(
            "item-1",
            "RELIANCE",
            [_watch_alert("a1", "price_above", {"threshold": 2500.0, "hysteresis_pct": 0.0})],
        ),
    )
    store = InMemoryDetectorStateStore()
    t0 = at(9, 10, 0)
    _watch_tick(session, store, t0, [_watch_row(2400.0)])
    flood = [
        {
            "symbol": f"SYM{i:03d}",
            "sector": "MISC",
            "change": 0.0,
            "change_5m": 0.0,
            "close": 2000.0,
            "high": 2100.0,
            "low": 1900.0,
        }
        for i in range(65)
    ]
    refs = {r["symbol"]: {"high": 2000.0, "low": 1000.0} for r in flood}
    summary = _watch_tick(
        session,
        store,
        t0 + timedelta(seconds=30),
        [_watch_row(2600.0)] + flood,
        week52_refs=refs,
    )
    assert summary["watch_emitted"] == 1
    assert summary["watch_suppressed"] == 0
    assert summary["emitted"] == 60
    assert summary["suppressed"] == 6  # 66 candidates, shared 60/min breaker
    assert db_count(session) == 60
    assert len(_watch_events(session, uid)) == 1  # watch survived the flood
    globals_only = [e for e in _watch_events(session) if e.user_id is None]
    assert len(globals_only) == 59


def test_watch_sma_daily_cross_emits_once(session):
    uid = _watch_user(session, "watch-sma@test.com")
    _seed_watchlist(
        session,
        uid,
        _watch_items(
            "item-1",
            "RELIANCE",
            [
                _watch_alert(
                    "sma1",
                    "sma_cross",
                    {
                        "period": 20,
                        "timeframe": "1D",
                        "direction": "above",
                        "hysteresis_pct": 0.1,
                    },
                )
            ],
        ),
    )
    store = InMemoryDetectorStateStore()
    t0 = at(9, 10, 0)
    _watch_tick(
        session, store, t0, [_watch_row(2400.0, sma20=2500.0, above_sma20=False)]
    )
    crossed = _watch_tick(
        session,
        store,
        t0 + timedelta(seconds=30),
        [_watch_row(2600.0, sma20=2500.0, above_sma20=True)],
    )
    assert crossed["watch_emitted"] == 1
    rows = _watch_events(session, uid)
    assert len(rows) == 1
    assert rows[0].event_type == "watch_sma_cross"
    assert rows[0].dedupe_key == f"watch:{uid}:sma1:smacross:1"
    _watch_tick(
        session,
        store,
        t0 + timedelta(seconds=60),
        [_watch_row(2600.0, sma20=2500.0, above_sma20=True)],
    )
    assert len(_watch_events(session, uid)) == 1


def test_watch_loader_failure_skips_limb_globals_still_emit(session, caplog):
    uid = _watch_user(session, "watch-e@test.com")
    _seed_watchlist(
        session,
        uid,
        _watch_items(
            "item-1",
            "RELIANCE",
            [_watch_alert("a1", "price_above", {"threshold": 2500.0, "hysteresis_pct": 0.0})],
        ),
    )

    def broken_load(_db, _now):
        raise RuntimeError("watchlist store down")

    refs = {"RELIANCE": {"high": 2500.0, "low": 2000.0, "close": 2400.0}}
    with caplog.at_level(logging.WARNING, logger="api.notifier.service"):
        summary = _watch_tick(
            session,
            InMemoryDetectorStateStore(),
            at(9, 10, 0),
            [reliance_row()],
            week52_refs=refs,
            watch_load_fn=broken_load,
        )
    assert summary["watch_load_failed"] is True
    assert summary["watch_emitted"] == 0
    assert summary["emitted"] == 1
    assert event_types(session) == ["stock_52w_high_touch"]
    assert "watchlist load failed" in caplog.text


def test_watch_severity_floor_drops_clone_and_consumes(session):
    uid = _watch_user(session, "watch-f@test.com")
    _seed_watchlist(
        session,
        uid,
        _watch_items(
            "item-1",
            "RELIANCE",
            [
                _watch_alert(
                    "a1",
                    "price_above",
                    {"threshold": 2500.0, "hysteresis_pct": 0.0},
                    severity_floor="critical",
                )
            ],
        ),
    )
    store = InMemoryDetectorStateStore()
    t0 = at(9, 10, 0)
    _watch_tick(session, store, t0, [_watch_row(2400.0)])
    crossed = _watch_tick(session, store, t0 + timedelta(seconds=30), [_watch_row(2600.0)])
    assert crossed["watch_candidates"] == 0  # warning < critical floor
    assert _watch_events(session) == []
    state = store.get(f"watch:{uid}:a1:price_cross", now=t0 + timedelta(seconds=30))
    assert state is not None and state["side"] == "above"  # cross consumed


def test_watch_loader_drops_disabled_and_unknown_alerts(session):
    uid = _watch_user(session, "watch-g@test.com")
    _seed_watchlist(
        session,
        uid,
        _watch_items(
            "item-1",
            "RELIANCE",
            [
                _watch_alert(
                    "off",
                    "price_above",
                    {"threshold": 2500.0, "hysteresis_pct": 0.0},
                    enabled=False,
                ),
                _watch_alert("bogus", "not_a_kind", {"threshold": 1.0}),
                _watch_alert(
                    "live", "pct_move_5m", {"threshold_pct": 2.0, "direction": "any"}
                ),
            ],
        ),
    )
    summary = _watch_tick(
        session,
        InMemoryDetectorStateStore(),
        at(9, 10, 0),
        [_watch_row(2600.0, change_5m=1.5)],
    )
    assert summary["watch_evaluated"] == 1  # only the live pct alert survives
    assert _watch_events(session) == []


def test_watch_evaluated_cap_truncates_and_logs(session, caplog):
    uid_a = _watch_user(session, "watch-ha@test.com")
    uid_b = _watch_user(session, "watch-hb@test.com")
    for uid, alert_id, threshold in ((uid_a, "aa", 2500.0), (uid_b, "ab", 2700.0)):
        _seed_watchlist(
            session,
            uid,
            _watch_items(
                f"item-{alert_id}",
                "RELIANCE",
                [
                    _watch_alert(
                        alert_id,
                        "price_above",
                        {"threshold": threshold, "hysteresis_pct": 0.0},
                    )
                ],
            ),
        )
    store = InMemoryDetectorStateStore()
    t0 = at(9, 10, 0)
    _watch_tick(session, store, t0, [_watch_row(2400.0)])  # both seed
    with caplog.at_level(logging.WARNING, logger="api.notifier.service"):
        capped = _watch_tick(
            session,
            store,
            t0 + timedelta(seconds=30),
            [_watch_row(2800.0)],
            watch_max_evaluated=1,
        )
    assert capped["watch_evaluated"] == 1
    assert "watchlist evaluated cap reached" in caplog.text
    assert len(_watch_events(session, uid_a)) == 1  # deterministic first user
    assert _watch_events(session, uid_b) == []


def test_watch_telegram_opted_in_sends_despite_prefs_type_disabled(session, monkeypatch):
    reset_rate_limiter()
    uid = _watch_user(session, "watch-tg1@test.com")
    _seed_watch_user_prefs(
        session,
        uid,
        type_pref={"enabled": False, "telegram": False, "min_severity": "info"},
    )
    _seed_watchlist(
        session,
        uid,
        _watch_items(
            "item-1",
            "RELIANCE",
            [
                _watch_alert(
                    "tg1",
                    "pct_move_5m",
                    {"threshold_pct": 2.0, "direction": "any"},
                    telegram=True,
                )
            ],
        ),
    )
    sent = []
    monkeypatch.setattr(tgn, "_send_message", _fake_send_message(sent))
    store = InMemoryDetectorStateStore()
    t0 = at(9, 10, 0)
    _watch_tick(session, store, t0, [_watch_row(2500.0, change_5m=1.5)])
    summary = _watch_tick(
        session, store, t0 + timedelta(seconds=30), [_watch_row(2500.0, change_5m=4.0)]
    )  # 2x threshold -> high severity clears the kept channel floor
    assert summary["watch_emitted"] == 1
    assert len(sent) == 1
    assert sent[0]["chat_id"] == FAKE_CHAT_REF
    assert sent[0]["cooldown_key"] == f"notif:{uid}:price_move_spike:RELIANCE"


def test_watch_telegram_flag_false_sends_nothing(session, monkeypatch):
    reset_rate_limiter()
    uid = _watch_user(session, "watch-tg2@test.com")
    _seed_watch_user_prefs(
        session,
        uid,
        type_pref={"enabled": True, "telegram": True, "min_severity": "info"},
    )
    _seed_watchlist(
        session,
        uid,
        _watch_items(
            "item-1",
            "RELIANCE",
            [
                _watch_alert(
                    "tg2",
                    "pct_move_5m",
                    {"threshold_pct": 2.0, "direction": "any"},
                    telegram=False,
                )
            ],
        ),
    )
    sent = []
    monkeypatch.setattr(tgn, "_send_message", _fake_send_message(sent))
    store = InMemoryDetectorStateStore()
    t0 = at(9, 10, 0)
    _watch_tick(session, store, t0, [_watch_row(2500.0, change_5m=1.5)])
    summary = _watch_tick(
        session, store, t0 + timedelta(seconds=30), [_watch_row(2500.0, change_5m=4.0)]
    )
    assert summary["watch_emitted"] == 1  # in-app row still created
    assert len(_watch_events(session, uid)) == 1
    assert sent == []  # payload-snapshotted rule flag gates Telegram only


def test_watch_telegram_below_high_floor_sends_nothing(session, monkeypatch):
    reset_rate_limiter()
    uid = _watch_user(session, "watch-tg3@test.com")
    _seed_watch_user_prefs(
        session,
        uid,
        type_pref={"enabled": True, "telegram": True, "min_severity": "info"},
    )
    _seed_watchlist(
        session,
        uid,
        _watch_items(
            "item-1",
            "RELIANCE",
            [
                _watch_alert(
                    "tg3",
                    "pct_move_5m",
                    {"threshold_pct": 2.0, "direction": "any"},
                    telegram=True,
                )
            ],
        ),
    )
    sent = []
    monkeypatch.setattr(tgn, "_send_message", _fake_send_message(sent))
    store = InMemoryDetectorStateStore()
    t0 = at(9, 10, 0)
    _watch_tick(session, store, t0, [_watch_row(2500.0, change_5m=1.5)])
    summary = _watch_tick(
        session, store, t0 + timedelta(seconds=30), [_watch_row(2500.0, change_5m=2.5)]
    )  # warning severity: below the kept high channel floor
    assert summary["watch_emitted"] == 1
    assert sent == []


def test_watch_prod_loader_db_failure_sets_watch_load_failed(session, monkeypatch, caplog):
    # PROD path (no watch_load_fn/watch_items injection): the user_configs
    # query itself raises inside load_watch_items, whose internal catch
    # must still surface watch_load_failed=True on the tick summary.
    uid = _watch_user(session, "watch-prod-fail@test.com")
    _seed_watchlist(
        session,
        uid,
        _watch_items(
            "item-1",
            "RELIANCE",
            [_watch_alert("a1", "price_above", {"threshold": 2500.0, "hysteresis_pct": 0.0})],
        ),
    )
    orig_query = session.query

    def failing_user_configs_query(*args, **kwargs):
        if args and args[0] is UserSavedConfig:
            raise RuntimeError("user_configs store down")
        return orig_query(*args, **kwargs)

    monkeypatch.setattr(session, "query", failing_user_configs_query)
    refs = {"RELIANCE": {"high": 2500.0, "low": 2000.0, "close": 2400.0}}
    with caplog.at_level(logging.WARNING, logger="api.notifier.service"):
        summary = _watch_tick(
            session,
            InMemoryDetectorStateStore(),
            at(9, 10, 0),
            [reliance_row()],
            week52_refs=refs,
        )
    assert summary["watch_load_failed"] is True
    assert summary["watch_emitted"] == 0
    assert summary["emitted"] == 1  # globals still emit despite the loader failure
    assert event_types(session) == ["stock_52w_high_touch"]
    assert "watchlist load failed" in caplog.text


def test_watch_sim_failure_fallback_counts_only_watch_breaker_drops(session, monkeypatch):
    # Sim-failure fallback (first NotifierEvent count query raises, so the
    # pre-emit sim aborts before its dedupe-column query): watch_suppressed
    # must count only watch candidates dropped by the breaker in emit
    # order -- a2 (own duplicate) is not suppressed. Known mix at tick2:
    # recent=58 (57 fillers + a2's pre-existing row), a1+a3 emit (cap 60),
    # a2 duplicates, a4 + both globals breaker-suppressed.
    uid = _watch_user(session, "watch-sim-fail@test.com")
    _seed_watchlist(
        session,
        uid,
        _watch_items(
            "item-1",
            "RELIANCE",
            [
                _watch_alert(
                    f"a{i}",
                    "price_above",
                    {"threshold": 2500.0 + 10 * (i - 1), "hysteresis_pct": 0.0},
                )
                for i in range(1, 5)
            ],
        ),
    )
    store = InMemoryDetectorStateStore()
    t0 = at(9, 10, 0)
    _watch_tick(session, store, t0, [_watch_row(2400.0)])
    tick2 = t0 + timedelta(seconds=30)
    seeded_at = tick2 - timedelta(seconds=20)

    def _seed_event(dedupe_key, user_id=None):
        session.add(
            NotifierEvent(
                event_type="watch_price_cross",
                entity_kind="symbol",
                entity_id="RELIANCE",
                symbol="RELIANCE",
                severity="warning",
                title="seeded",
                payload_json="{}",
                dedupe_key=dedupe_key,
                user_id=user_id,
                occurred_at=seeded_at,
            )
        )

    for i in range(57):
        _seed_event(f"filler:{i}")
    _seed_event(f"watch:{uid}:a2:pcross:1", user_id=uid)
    session.commit()

    orig_query = session.query
    state = {"class_calls": 0, "column_seen": False}

    def flaky_query(*args, **kwargs):
        if args:
            first = args[0]
            if first is NotifierEvent:
                state["class_calls"] += 1
                if state["class_calls"] == 1:
                    raise RuntimeError("watch sim query down")
            elif str(first).startswith("notifier_events."):
                state["column_seen"] = True
        return orig_query(*args, **kwargs)

    monkeypatch.setattr(session, "query", flaky_query)
    flood = [
        {
            "symbol": f"SYM{i:03d}",
            "sector": "MISC",
            "change": 0.0,
            "change_5m": 0.0,
            "close": 2000.0,
            "high": 2100.0,
            "low": 1900.0,
        }
        for i in range(2)
    ]
    refs = {r["symbol"]: {"high": 2000.0, "low": 1000.0} for r in flood}
    summary = _watch_tick(
        session,
        store,
        tick2,
        [_watch_row(2600.0)] + flood,
        week52_refs=refs,
    )
    assert state["column_seen"] is False  # sim aborted -> fallback path taken
    assert summary["watch_candidates"] == 4
    assert summary["watch_emitted"] == 2  # a1, a3
    assert summary["watch_suppressed"] == 1  # a4 only; a2 is a duplicate
    assert summary["emitted"] == 2
    assert summary["duplicates"] == 1
    assert summary["suppressed"] == 3  # a4 + both globals
    assert [r.dedupe_key for r in _watch_events(session, uid)] == [
        f"watch:{uid}:a2:pcross:1",
        f"watch:{uid}:a1:pcross:1",
        f"watch:{uid}:a3:pcross:1",
    ]


def test_watch_loader_admits_usa_grouped_by_market(session):
    uid_in = _watch_user(session, "watch-us-in@test.com")
    uid_us = _watch_user(session, "watch-us-us@test.com")
    _seed_watchlist(
        session,
        uid_in,
        _watch_items(
            "item-in",
            "AAA",
            [_watch_alert("a1", "price_above", {"threshold": 100.0, "hysteresis_pct": 0.0})],
        ),
    )
    _seed_watchlist(
        session,
        uid_us,
        _watch_items(
            "item-us",
            "AAA",
            [_watch_alert("a1", "price_above", {"threshold": 100.0, "hysteresis_pct": 0.0})],
            market="usa",
        ),
    )
    notifier_service.bust_watch_cache()
    grouped = notifier_service.load_watch_items(session)
    assert set(grouped.keys()) == {("india", "AAA"), ("usa", "AAA")}
    assert [e["user_id"] for e in grouped[("india", "AAA")]] == [uid_in]
    assert grouped[("india", "AAA")][0]["market"] == "india"
    assert [e["user_id"] for e in grouped[("usa", "AAA")]] == [uid_us]
    assert grouped[("usa", "AAA")][0]["market"] == "usa"


def test_watch_loader_streams_every_row_across_read_windows(session, monkeypatch):
    # One-row windows force the loader through several bounded fetches; all
    # users must still be seen (windowing bounds memory, never truncates).
    monkeypatch.setattr(notifier_service, "_READ_WINDOW", 1)
    for idx, symbol in enumerate(("AAA", "BBB", "CCC")):
        uid = _watch_user(session, f"watch-window-{idx}@test.com")
        _seed_watchlist(
            session,
            uid,
            _watch_items(
                f"item-{idx}",
                symbol,
                [
                    _watch_alert(
                        f"a{idx}", "price_above", {"threshold": 10.0, "hysteresis_pct": 0.0}
                    )
                ],
            ),
        )
    notifier_service.bust_watch_cache()
    grouped = notifier_service.load_watch_items(session)
    assert {symbol for _market, symbol in grouped} == {"AAA", "BBB", "CCC"}


def test_watch_normalise_entry_admits_usa_alias_rejects_eu():
    alert = _watch_alert("a1", "price_above", {"threshold": 100.0, "hysteresis_pct": 0.0})
    entry = {"user_id": 7, "symbol": "AAPL", "market": "us", "alert": alert}
    normalised = notifier_service._normalise_watch_entry(entry, None)
    assert normalised is not None and normalised["market"] == "usa"
    entry_eu = {**entry, "market": "eu"}
    assert notifier_service._normalise_watch_entry(entry_eu, None) is None


def test_watch_us_tick_price_cross_seeds_then_fires(session):
    uid = _watch_user(session, "watch-us-price@test.com")
    _seed_watchlist(
        session,
        uid,
        _watch_items(
            "item-1",
            "AAPL",
            [_watch_alert("a1", "price_above", {"threshold": 200.0, "hysteresis_pct": 0.0})],
            market="usa",
        ),
    )
    store = InMemoryDetectorStateStore()
    t0 = at_et(10, 0)
    seeded = _watch_tick(
        session, store, t0, [_watch_row(190.0, symbol="AAPL")],
        universe="us", watch_only=True,
    )
    assert seeded["watch_emitted"] == 0 and _watch_events(session) == []
    crossed = _watch_tick(
        session, store, t0 + timedelta(seconds=30), [_watch_row(210.0, symbol="AAPL")],
        universe="us", watch_only=True,
    )
    assert crossed["watch_emitted"] == 1
    rows = _watch_events(session, uid)
    assert len(rows) == 1 and rows[0].event_type == "watch_price_cross"
    assert rows[0].dedupe_key == f"watch:{uid}:a1:pcross:1"
    payload = json.loads(rows[0].payload_json)
    assert payload["market"] == "usa"


def test_watch_us_tick_sma_cross_fires(session):
    uid = _watch_user(session, "watch-us-sma@test.com")
    _seed_watchlist(
        session,
        uid,
        _watch_items(
            "item-1",
            "AAPL",
            [
                _watch_alert(
                    "sma1",
                    "sma_cross",
                    {"period": 20, "timeframe": "1D", "direction": "above", "hysteresis_pct": 0.1},
                )
            ],
            market="usa",
        ),
    )
    store = InMemoryDetectorStateStore()
    t0 = at_et(10, 0)
    _watch_tick(
        session, store, t0, [_watch_row(180.0, symbol="AAPL", sma20=200.0, above_sma20=False)],
        universe="us", watch_only=True,
    )
    crossed = _watch_tick(
        session, store, t0 + timedelta(seconds=30),
        [_watch_row(210.0, symbol="AAPL", sma20=200.0, above_sma20=True)],
        universe="us", watch_only=True,
    )
    assert crossed["watch_emitted"] == 1
    rows = _watch_events(session, uid)
    assert len(rows) == 1 and rows[0].event_type == "watch_sma_cross"
    assert rows[0].dedupe_key == f"watch:{uid}:sma1:smacross:1"


def test_watch_tick_market_collision_isolation(session):
    uid_in = _watch_user(session, "watch-coll-in@test.com")
    uid_us = _watch_user(session, "watch-coll-us@test.com")
    _seed_watchlist(
        session, uid_in,
        _watch_items("item-in", "AAA", [_watch_alert("a1", "price_above", {"threshold": 100.0, "hysteresis_pct": 0.0})]),
    )
    _seed_watchlist(
        session, uid_us,
        _watch_items(
            "item-us", "AAA",
            [_watch_alert("a1", "price_above", {"threshold": 100.0, "hysteresis_pct": 0.0})],
            market="usa",
        ),
    )
    store = InMemoryDetectorStateStore()
    t_in = at(9, 10, 0)
    _watch_tick(session, store, t_in, [_watch_row(90.0, symbol="AAA")])
    _watch_tick(session, store, t_in + timedelta(seconds=30), [_watch_row(110.0, symbol="AAA")])
    assert len(_watch_events(session, uid_in)) == 1
    assert _watch_events(session, uid_us) == []
    assert store.get(f"watch:{uid_us}:a1:price_cross") is None  # india tick never seeds US rule

    t_us = at_et(10, 0)
    _watch_tick(
        session, store, t_us, [_watch_row(90.0, symbol="AAA")],
        universe="us", watch_only=True,
    )
    assert len(_watch_events(session, uid_in)) == 1  # US row did not flip india rule back
    assert store.get(f"watch:{uid_in}:a1:price_cross", now=t_in + timedelta(seconds=30))["side"] == "above"
    assert _watch_events(session, uid_us) == []
    crossed = _watch_tick(
        session, store, t_us + timedelta(seconds=30), [_watch_row(110.0, symbol="AAA")],
        universe="us", watch_only=True,
    )
    assert crossed["watch_emitted"] == 1
    assert len(_watch_events(session, uid_us)) == 1
    assert len(_watch_events(session)) == 2


def test_watch_us_tick_watch_only_suppresses_globals(session):
    uid = _watch_user(session, "watch-us-glob@test.com")
    _seed_watchlist(
        session, uid,
        _watch_items(
            "item-1", "AAPL",
            [_watch_alert("a1", "price_above", {"threshold": 200.0, "hysteresis_pct": 0.0})],
            market="usa",
        ),
    )
    seeded_global = {"armed": True, "cooldown_until": None, "seen": True, "date": at_et(10, 5).date().isoformat()}
    store = InMemoryDetectorStateStore({"symbol:AAPL": dict(seeded_global)})
    sector_flow = [
        {
            "sector": "Finance",
            "signed_turnover": 500 * M,
            "turnover": 6000 * M,
            "median_change": 0.5,
        }
    ]

    def _snap(_u, _l):
        return snapshot_envelope(_rows, sector_flow=sector_flow)

    t0 = at_et(10, 5)
    _rows = [_watch_row(190.0, symbol="AAPL", change=6.0, change_5m=0.5)]
    seeded = _watch_tick(session, store, t0, _rows, universe="us", watch_only=True, snapshot_fn=_snap)
    assert seeded["watch_emitted"] == 0 and seeded["emitted"] == 0
    _rows = [_watch_row(210.0, symbol="AAPL", change=6.0, change_5m=0.5)]
    crossed = _watch_tick(
        session, store, t0 + timedelta(seconds=30), _rows,
        universe="us", watch_only=True, snapshot_fn=_snap,
    )
    assert crossed["watch_emitted"] == 1
    assert crossed["by_type"] == {"watch_price_cross": 1}
    assert event_types(session) == ["watch_price_cross"]
    assert store.get("symbol:AAPL") == seeded_global  # global price-move state untouched
    assert store.get("sector:Finance") is None  # sector loop never ran


def test_us_watch_enabled_env_gate(monkeypatch):
    monkeypatch.delenv("NOTIFIER_US_WATCH_ENABLED", raising=False)
    assert notifier_service._us_watch_enabled() is True
    for raw in ("0", "false", "no", "off", " OFF "):
        monkeypatch.setenv("NOTIFIER_US_WATCH_ENABLED", raw)
        assert notifier_service._us_watch_enabled() is False
    for raw in ("1", "true", "anything"):
        monkeypatch.setenv("NOTIFIER_US_WATCH_ENABLED", raw)
        assert notifier_service._us_watch_enabled() is True


def test_notifier_loop_us_watch_tick_gating(monkeypatch):
    calls = []
    captured = {}

    class _FakeDb:
        def close(self):
            pass

    def fake_snapshot(_db, **kwargs):
        calls.append(dict(kwargs))
        if kwargs.get("universe") == "us":
            return {"skipped": False, "last_close_by_symbol": {"AAPL": 300.0}}
        return {"skipped": False, "last_close_by_symbol": {"INFY": 1020.0}}

    def fake_pattern(_db, *, last_close_by_symbol=None):
        captured["last_close_by_symbol"] = last_close_by_symbol
        return {"skipped": False}

    class _LoopDone(Exception):
        pass

    async def fake_sleep(_seconds):
        raise _LoopDone

    monkeypatch.setattr(notifier_service, "tick_snapshot_detectors", fake_snapshot)
    monkeypatch.setattr(notifier_service, "tick_pattern_detectors", fake_pattern)
    monkeypatch.setattr(notifier_service, "tick_eod_reconcile", lambda _db: {"skipped": False})
    monkeypatch.setattr(notifier_service, "tick_retention_prune", lambda _db: {"skipped": True})
    monkeypatch.setattr(
        notifier_service, "tick_index_detectors", lambda *_a, **_k: {"skipped": False}
    )
    monkeypatch.setattr("api.market_ticker.get_all_tickers", AsyncMock(return_value={}))
    monkeypatch.setattr(notifier_service.asyncio, "sleep", fake_sleep)
    monkeypatch.setenv("NOTIFIER_ENABLED", "1")
    monkeypatch.delenv("NOTIFIER_US_WATCH_ENABLED", raising=False)

    def _run_loop():
        with pytest.raises(_LoopDone):
            asyncio.run(
                notifier_loop(
                    session_factory=_FakeDb,
                    snapshot_tick_sec=1,
                    pattern_poll_sec=1,
                    eod_poll_sec=1,
                )
            )

    _run_loop()
    assert calls == [{}, {"universe": "us", "watch_only": True}]
    assert captured["last_close_by_symbol"] == {"INFY": 1020.0}  # US closes discarded

    calls.clear()
    monkeypatch.setenv("NOTIFIER_US_WATCH_ENABLED", "0")
    _run_loop()
    assert calls == [{}]  # env gate off: US tick skipped
# --------------------------------------------------------------------------- #
# Phase-B intraday SMA limb (V850): tick_watch_sma_detectors with a fake
# candle_fn only (never a live fetch); scenarios ported from validate.py.
# --------------------------------------------------------------------------- #
@pytest.fixture(autouse=True)
def _watch_sma_pair_cache_isolation():
    def _reset():
        notifier_service._WATCH_SMA_PAIR_CACHE.update(
            {"date": None, "pairs": {}, "missing_at": {}, "logged_missing": set()}
        )

    _reset()
    yield
    _reset()


def _sma_bars(closes, tf_min=5):
    start = at(9, 9, 15)
    return [
        {"t": (start + timedelta(minutes=tf_min * i)).isoformat(), "c": float(c)}
        for i, c in enumerate(closes)
    ]


class _FakeCandles:
    """Call-logging fake candle_fn (test-only; never the live fetcher)."""

    def __init__(self, data):
        self.data = data
        self.calls = []
        self.fail = False

    def __call__(self, symbol, tf):
        self.calls.append((symbol, tf))
        if self.fail:
            raise RuntimeError("candle fetch boom")
        return self.data.get((symbol, tf))


def _seed_intraday_sma(session, uid, *, symbol="RELIANCE", alert_id="a1", period=3,
                        timeframe="5m", severity_floor=None):
    _seed_watchlist(
        session,
        uid,
        _watch_items(
            "item-1",
            symbol,
            [
                _watch_alert(
                    alert_id,
                    "sma_cross",
                    {
                        "period": period,
                        "timeframe": timeframe,
                        "direction": "above",
                        "hysteresis_pct": 0.0,
                    },
                    cooldown_sec=900,
                    severity_floor=severity_floor,
                )
            ],
        ),
    )


def _sma_tick(session, store, when, rows, candle_fn):
    return notifier_service.tick_watch_sma_detectors(
        session, store, now=when, snapshot_rows=rows, candle_fn=candle_fn, session_open=True
    )


def _expire_sma_backoff(pair):
    missing = notifier_service._WATCH_SMA_PAIR_CACHE["missing_at"]
    if pair in missing:
        missing[pair] -= notifier_service.WATCH_SMA_SEED_RETRY_SEC + 1


def test_watch_sma_completed_seed_cross_emits_once(session):
    uid = _watch_user(session, "sma-completed-a@test.com")
    _seed_intraday_sma(session, uid)
    store = InMemoryDetectorStateStore()
    candles = _FakeCandles({("RELIANCE", "5m"): _sma_bars([10, 10, 9])})
    rows = [{"symbol": "RELIANCE", "close": 9.0}]
    s = _sma_tick(session, store, at(9, 9, 30), rows, candles)
    assert s["watch_sma_seeded"] == 1 and s["watch_sma_evaluated"] == 1 and s["emitted"] == 0
    state = store.get(f"watch-sma:{uid}:a1", now=at(9, 9, 30))
    assert state is not None and state["side"] == "below"
    s = _sma_tick(session, store, at(9, 9, 30), rows, candles)
    assert s["watch_sma_evaluated"] == 0 and s["emitted"] == 0  # same bar: no re-eval
    candles.data[("RELIANCE", "5m")] = _sma_bars([10, 10, 9, 12])
    s = _sma_tick(session, store, at(9, 9, 35), rows, candles)
    assert s["emitted"] == 1 and s["watch_sma_candidates"] == 1
    events = _watch_events(session, uid)
    assert len(events) == 1
    row = events[0]
    assert row.event_type == "watch_sma_cross"
    assert row.user_id == uid
    assert row.dedupe_key == f"watch:{uid}:a1:smacross:1"
    payload = json.loads(row.payload_json)
    assert payload["sma_source"] == "completed_candles"
    assert payload["watch"] is True
    assert payload["bar_time"] == at(9, 9, 30).isoformat()
    s = _sma_tick(session, store, at(9, 9, 35), rows, candles)
    assert s["emitted"] == 0 and len(_watch_events(session, uid)) == 1


def test_watch_sma_completed_forming_bar_never_evaluates(session):
    uid = _watch_user(session, "sma-completed-b@test.com")
    _seed_intraday_sma(session, uid)
    store = InMemoryDetectorStateStore()
    candles = _FakeCandles({("RELIANCE", "5m"): _sma_bars([10, 10, 9])})
    rows = [{"symbol": "RELIANCE", "close": 9.0}]
    _sma_tick(session, store, at(9, 9, 30), rows, candles)
    before = store.get(f"watch-sma:{uid}:a1", now=at(9, 9, 30))
    candles.data[("RELIANCE", "5m")] = _sma_bars([10, 10, 9]) + [
        {"t": at(9, 9, 30).isoformat(), "c": 999.0}
    ]
    s = _sma_tick(session, store, at(9, 9, 32), rows, candles)
    assert s["watch_sma_evaluated"] == 0 and s["emitted"] == 0
    assert store.get(f"watch-sma:{uid}:a1", now=at(9, 9, 32)) == before
    assert _watch_events(session, uid) == []


def test_watch_sma_completed_period_edit_preserves_dedupe_counter(session):
    # V763-D1 (service level): 20->21 edit reseeds silently; next cross :2.
    uid = _watch_user(session, "sma-completed-c@test.com")
    _seed_intraday_sma(session, uid, period=20)
    store = InMemoryDetectorStateStore()
    candles = _FakeCandles({("RELIANCE", "5m"): _sma_bars([100.0] * 20)})
    rows = [{"symbol": "RELIANCE", "close": 100.0}]
    s = _sma_tick(session, store, at(9, 11, 0), rows, candles)
    assert s["watch_sma_seeded"] == 1 and s["emitted"] == 0
    candles.data[("RELIANCE", "5m")] = _sma_bars([100.0] * 20 + [99.0])
    _sma_tick(session, store, at(9, 11, 5), rows, candles)
    candles.data[("RELIANCE", "5m")] = _sma_bars([100.0] * 20 + [99.0, 110.0])
    s = _sma_tick(session, store, at(9, 11, 10), rows, candles)
    assert s["emitted"] == 1
    assert _watch_events(session, uid)[-1].dedupe_key == f"watch:{uid}:a1:smacross:1"
    # Param edit in place (same alert id): period 20 -> 21.
    cfg = (
        session.query(UserSavedConfig)
        .filter(
            UserSavedConfig.user_id == uid,
            UserSavedConfig.scope == "notifier.watchlist",
        )
        .one()
    )
    cfg.config = {
        "items": _watch_items(
            "item-1",
            "RELIANCE",
            [
                _watch_alert(
                    "a1",
                    "sma_cross",
                    {
                        "period": 21,
                        "timeframe": "5m",
                        "direction": "above",
                        "hysteresis_pct": 0.0,
                    },
                    cooldown_sec=900,
                )
            ],
        )
    }
    session.commit()
    candles.data[("RELIANCE", "5m")] = _sma_bars([100.0] * 20 + [99.0, 110.0, 90.0])
    s = _sma_tick(session, store, at(9, 11, 15), rows, candles)
    state = store.get(f"watch-sma:{uid}:a1", now=at(9, 11, 15)) or {}
    assert s["emitted"] == 0 and len(_watch_events(session, uid)) == 1
    assert state["period"] == 21 and state["emit_count"] == 1 and state["side"] == "below"
    candles.data[("RELIANCE", "5m")] = _sma_bars([100.0] * 20 + [99.0, 110.0, 90.0, 120.0])
    s = _sma_tick(session, store, at(9, 11, 20), rows, candles)
    assert s["emitted"] == 1
    last = _watch_events(session, uid)[-1]
    assert last.dedupe_key == f"watch:{uid}:a1:smacross:2"
    assert json.loads(last.payload_json)["emit_count"] == 2


def test_watch_sma_insufficient_seed_backoff_no_refetch_300s(session):
    # V763-D2: <period seed caches bars but paces refetch for 300 s.
    uid = _watch_user(session, "sma-completed-d@test.com")
    _seed_intraday_sma(session, uid, period=20)
    store = InMemoryDetectorStateStore()
    pair = ("RELIANCE", "5m")
    candles = _FakeCandles({pair: _sma_bars([100.0, 100.0])})
    rows = [{"symbol": "RELIANCE", "close": 100.0}]
    s = _sma_tick(session, store, at(9, 9, 30), rows, candles)
    assert len(candles.calls) == 1 and pair in notifier_service._WATCH_SMA_PAIR_CACHE["missing_at"]
    assert s["emitted"] == 0
    s = _sma_tick(session, store, at(9, 9, 35), rows, candles)
    assert len(candles.calls) == 1 and s["watch_sma_seed_backoff"] == 1
    _expire_sma_backoff(pair)
    candles.data[pair] = _sma_bars([100.0] * 20)
    _sma_tick(session, store, at(9, 11, 0), rows, candles)
    assert len(candles.calls) == 2
    assert pair not in notifier_service._WATCH_SMA_PAIR_CACHE["missing_at"]
    assert (store.get(f"watch-sma:{uid}:a1", now=at(9, 11, 0)) or {}).get("side") == "inside"


def test_watch_sma_seed_failure_backoff_no_refetch_300s(session):
    # V763-D2: a raising candle_fn backs off; immediate retick does not refetch.
    uid = _watch_user(session, "sma-completed-e@test.com")
    _seed_intraday_sma(session, uid)
    store = InMemoryDetectorStateStore()
    candles = _FakeCandles({("RELIANCE", "5m"): _sma_bars([10, 10, 9])})
    candles.fail = True
    rows = [{"symbol": "RELIANCE", "close": 9.0}]
    s = _sma_tick(session, store, at(9, 9, 30), rows, candles)
    assert len(candles.calls) == 1 and s["watch_sma_seed_failed"] == 1 and s["emitted"] == 0
    s = _sma_tick(session, store, at(9, 9, 35), rows, candles)
    assert len(candles.calls) == 1 and s["watch_sma_seed_backoff"] == 1
    assert _watch_events(session, uid) == []


def test_watch_sma_refresh_failure_backoff_then_cross(session):
    # V763-D2 refresh path: raise backs off; after expiry the cross fires.
    uid = _watch_user(session, "sma-completed-f@test.com")
    _seed_intraday_sma(session, uid)
    store = InMemoryDetectorStateStore()
    pair = ("RELIANCE", "5m")
    candles = _FakeCandles({pair: _sma_bars([10, 10, 9])})
    rows = [{"symbol": "RELIANCE", "close": 9.0}]
    _sma_tick(session, store, at(9, 9, 30), rows, candles)
    assert len(candles.calls) == 1
    candles.fail = True
    s = _sma_tick(session, store, at(9, 9, 35), rows, candles)
    assert len(candles.calls) == 2 and s["watch_sma_refresh_failed"] == 1
    assert pair in notifier_service._WATCH_SMA_PAIR_CACHE["missing_at"]
    s = _sma_tick(session, store, at(9, 9, 40), rows, candles)
    assert len(candles.calls) == 2 and s["watch_sma_seed_backoff"] == 1
    _expire_sma_backoff(pair)
    candles.fail = False
    candles.data[pair] = _sma_bars([10, 10, 9, 12])
    s = _sma_tick(session, store, at(9, 9, 45), rows, candles)
    assert len(candles.calls) == 3 and s["emitted"] == 1
    assert pair not in notifier_service._WATCH_SMA_PAIR_CACHE["missing_at"]
    assert _watch_events(session, uid)[-1].dedupe_key == f"watch:{uid}:a1:smacross:1"


def test_watch_sma_intraday_skips_snapshot_daily_limb(session):
    # Routing split (V850): intraday sma_cross is retained by the loader but
    # never evaluated by the per-row daily limb (exactly one owner per tf).
    uid = _watch_user(session, "sma-completed-g@test.com")
    _seed_intraday_sma(session, uid, period=9)
    notifier_service.bust_watch_cache()
    grouped = notifier_service.load_watch_items(session)
    entry = grouped[("india", "RELIANCE")][0]
    assert entry["kind"] == "sma_cross" and entry["params"]["timeframe"] == "5m"
    store = InMemoryDetectorStateStore()
    t0 = at(9, 10, 0)
    _watch_tick(session, store, t0, [_watch_row(2400.0, sma20=2500.0, above_sma20=False)])
    crossed = _watch_tick(
        session, store, t0 + timedelta(seconds=30),
        [_watch_row(2600.0, sma20=2500.0, above_sma20=True)],
    )
    assert crossed["watch_candidates"] == 0 and crossed["watch_emitted"] == 0
    assert crossed["watch_evaluated"] == 0
    assert store.get(f"watch:{uid}:a1:sma_cross") is None
    assert _watch_events(session, uid) == []


def test_watch_sma_limb_ignores_1d_rules(session):
    # 1D stays owned by detect_watch_sma_daily; the completed limb load-drops it.
    uid = _watch_user(session, "sma-completed-h@test.com")
    _seed_intraday_sma(session, uid, period=20, timeframe="1D")
    store = InMemoryDetectorStateStore()
    candles = _FakeCandles({("RELIANCE", "1D"): _sma_bars([100.0] * 20)})
    rows = [{"symbol": "RELIANCE", "close": 100.0}]
    s = _sma_tick(session, store, at(9, 11, 0), rows, candles)
    assert s["rules"] == 0 and candles.calls == [] and s["emitted"] == 0


def test_run_notifier_tick_watch_sma_key_with_fake_candle_fn(session):
    # Wiring smoke: run_notifier_tick exposes watch_sma; a raising candle_fn
    # is isolated inside the limb (snapshot result still present).
    uid = _watch_user(session, "sma-completed-i@test.com")
    _seed_intraday_sma(session, uid)
    store = InMemoryDetectorStateStore()
    candles = _FakeCandles({("RELIANCE", "5m"): _sma_bars([10, 10, 9])})
    envelope = snapshot_envelope([_watch_row(9.0)])
    results = run_notifier_tick(
        session,
        store,
        now=at(9, 9, 30),
        snapshot_fn=lambda _u, _l: envelope,
        session_open=True,
        watch_snapshot_rows=[{"symbol": "RELIANCE", "close": 9.0}],
        watch_candle_fn=candles,
    )
    assert results["watch_sma"]["watch_sma_seeded"] == 1
    assert "snapshot" in results
    candles.fail = True
    results = run_notifier_tick(
        session,
        store,
        now=at(9, 9, 35),
        snapshot_fn=lambda _u, _l: envelope,
        session_open=True,
        watch_snapshot_rows=[{"symbol": "RELIANCE", "close": 9.0}],
        watch_candle_fn=candles,
    )
    assert results["watch_sma"]["skipped"] is False  # limb absorbed the failure
    assert "snapshot" in results


# --------------------------------------------------------------------------- #
# V854 index level alerts: loader + evaluation inside tick_index_detectors
# --------------------------------------------------------------------------- #
def _seed_index_alerts(session, uid, items):
    session.add(
        UserSavedConfig(
            user_id=uid,
            scope="notifier.index_alerts",
            name="",
            version=1,
            config={"items": items},
        )
    )
    session.commit()


def _index_alert(alert_id="idx-alert-1", index="NIFTY", level=25790.0, direction="any", **overrides):
    item = {
        "id": alert_id,
        "index": index,
        "level": level,
        "direction": direction,
        "enabled": True,
        "cooldown_sec": 60,
    }
    item.update(overrides)
    return item


def _nifty_row(price, cp=0.0):
    return {"symbol": "^NSEI", "price": price, "change_percent": cp, "prev_close": 25000.0}


def test_tick_index_level_cross_emits_once_for_owner_only(session):
    uid_a = _watch_user(session, "idxlevel-a@test.com")
    uid_b = _watch_user(session, "idxlevel-b@test.com")
    _seed_index_alerts(session, uid_a, [_index_alert(level=25790.0)])
    # uid_b has no rules at all.
    store = InMemoryDetectorStateStore()
    summary = tick_index_detectors(
        session, store, now=at(9, 10, 0), session_open=True,
        index_rows={"^NSEI": _nifty_row(25797.0)},
    )
    assert summary["emitted"] == 0 and db_count(session) == 0  # seeds above silently

    summary = tick_index_detectors(
        session, store, now=at(9, 10, 0, 30), session_open=True,
        index_rows={"^NSEI": _nifty_row(25785.0)},
    )
    rows = session.query(NotifierEvent).all()
    assert len(rows) == 1
    row = rows[0]
    assert row.event_type == "index_level_cross"
    assert row.user_id == uid_a
    assert row.dedupe_key == f"indexlevel:{uid_a}:idx-alert-1:1"
    payload = json.loads(row.payload_json)
    assert payload["index"] == "NIFTY"
    assert payload["level"] == 25790.0
    assert payload["direction"] == "any"
    assert payload["price"] == 25785.0
    assert payload["side"] == "below"
    assert session.query(NotifierEvent).filter(NotifierEvent.user_id == uid_b).count() == 0
    # Staying below emits nothing further.
    tick_index_detectors(
        session, store, now=at(9, 10, 1), session_open=True,
        index_rows={"^NSEI": _nifty_row(25780.0)},
    )
    assert db_count(session) == 1


def test_tick_index_level_two_alerts_same_index_independent(session):
    uid = _watch_user(session, "idxlevel-band@test.com")
    _seed_index_alerts(
        session, uid,
        [
            _index_alert(alert_id="nifty-25790", level=25790.0),
            _index_alert(alert_id="nifty-25810", level=25810.0),
        ],
    )
    store = InMemoryDetectorStateStore()
    tick_index_detectors(
        session, store, now=at(9, 10, 0), session_open=True,
        index_rows={"^NSEI": _nifty_row(25797.0)},
    )
    tick_index_detectors(
        session, store, now=at(9, 10, 0, 30), session_open=True,
        index_rows={"^NSEI": _nifty_row(25785.0)},
    )
    rows = session.query(NotifierEvent).order_by(NotifierEvent.id).all()
    assert [r.dedupe_key for r in rows] == [f"indexlevel:{uid}:nifty-25790:1"]
    # Above both levels (after the 60s cooldown): low alert's up-flip was
    # consumed on the way at 1:00? No -- tick at 1:30 is past cooldown for
    # the 0:30 emit (until 1:30 boundary uses <, so 1:30 is free).
    tick_index_detectors(
        session, store, now=at(9, 10, 1, 30), session_open=True,
        index_rows={"^NSEI": _nifty_row(25815.0)},
    )
    rows = session.query(NotifierEvent).order_by(NotifierEvent.id).all()
    assert [r.dedupe_key for r in rows] == [
        f"indexlevel:{uid}:nifty-25790:1",
        f"indexlevel:{uid}:nifty-25790:2",
        f"indexlevel:{uid}:nifty-25810:1",
    ]
    assert all(r.user_id == uid for r in rows)
    payloads = [json.loads(r.payload_json) for r in rows]
    assert [p["level"] for p in payloads] == [25790.0, 25790.0, 25810.0]
    assert [p["side"] for p in payloads] == ["below", "above", "above"]


def test_tick_index_level_loader_failure_does_not_break_index_move(session, monkeypatch):
    uid = _watch_user(session, "idxlevel-fail@test.com")
    _seed_index_alerts(session, uid, [_index_alert(level=25790.0)])

    def _boom(db, now=None):
        raise RuntimeError("index alerts load down")

    monkeypatch.setattr(notifier_service, "load_index_alerts", _boom)
    store = InMemoryDetectorStateStore()
    start = at(9, 10, 0)
    summary = None
    for i in range(10):
        summary = tick_index_detectors(
            session, store, now=start + timedelta(seconds=30 * i),
            index_rows={"NIFTY": index_row(0.0)}, session_open=True,
        )
    for when, cp in ((at(9, 10, 5), 0.10), (at(9, 10, 5, 30), 0.45), (at(9, 10, 6), 0.50)):
        summary = tick_index_detectors(
            session, store, now=when,
            index_rows={"NIFTY": index_row(cp)}, session_open=True,
        )
    assert summary["emitted"] == 1
    assert event_types(session) == ["index_move_spike"]
    assert session.query(NotifierEvent).filter(
        NotifierEvent.event_type == "index_level_cross"
    ).count() == 0


def test_snapshot_tick_summary_carries_change_5m_map(session):
    summary = _watch_tick(
        session,
        InMemoryDetectorStateStore(),
        at(9, 10, 0),
        [_watch_row(2500.0, symbol="RELIANCE", change_5m=1.25)],
    )
    assert summary["change_5m_by_symbol"] == {"RELIANCE": 1.25}


def test_tick_index_constituent_move_emits_each_crossing_symbol(session):
    notifier_service.bust_index_alert_cache()
    uid = _watch_user(session, "idxmove-a@test.com")
    _seed_index_alerts(
        session,
        uid,
        [
            {
                "id": "mv-1",
                "index": "NIFTY",
                "kind": "constituent_move",
                "direction": "any",
                "enabled": True,
                "cooldown_sec": 60,
                "threshold_pct": 0.5,
                "window_min": 5,
            }
        ],
    )
    store = InMemoryDetectorStateStore()
    summary = tick_index_detectors(
        session,
        store,
        now=at(9, 10, 0),
        session_open=True,
        index_rows={"^NSEI": _nifty_row(25797.0)},
        constituent_changes={"RELIANCE": 0.8, "TCS": -0.9, "INFY": 0.1},
    )
    assert summary["index_constituent_candidates"] == 2
    assert summary["index_constituent_evaluated"] == 3
    rows = session.query(NotifierEvent).order_by(NotifierEvent.id).all()
    assert [r.event_type for r in rows] == [
        "index_constituent_move",
        "index_constituent_move",
    ]
    bucket = int(at(9, 10, 0).timestamp()) // 300
    assert {r.dedupe_key for r in rows} == {
        f"indexconst:{uid}:mv-1:RELIANCE:{bucket}",
        f"indexconst:{uid}:mv-1:TCS:{bucket}",
    }
    payload = json.loads(rows[0].payload_json)
    assert payload["index"] == "NIFTY"
    assert payload["alert_id"] == "mv-1"
    assert payload["threshold_pct"] == 0.5
    assert payload["window_min"] == 5

    # Same 5-min bucket: the dedupe key already exists, so nothing new.
    again = tick_index_detectors(
        session,
        store,
        now=at(9, 10, 0, 30),
        session_open=True,
        index_rows={"^NSEI": _nifty_row(25797.0)},
        constituent_changes={"RELIANCE": 0.8, "TCS": -0.9},
    )
    assert again["emitted"] == 0
    assert db_count(session) == 2


def test_tick_index_constituent_move_cap_per_tick(session, monkeypatch):
    notifier_service.bust_index_alert_cache()
    uid = _watch_user(session, "idxmove-cap@test.com")
    _seed_index_alerts(
        session,
        uid,
        [
            {
                "id": "mv-cap",
                "index": "NIFTY",
                "kind": "constituent_move",
                "direction": "any",
                "enabled": True,
                "cooldown_sec": 60,
                "threshold_pct": 0.1,
                "window_min": 5,
            }
        ],
    )
    from chart_patterns.universes import get_universe

    monkeypatch.setattr(notifier_service, "CONSTITUENT_MOVE_MAX_EMITS_PER_TICK", 2)
    store = InMemoryDetectorStateStore()
    summary = tick_index_detectors(
        session,
        store,
        now=at(9, 10, 0),
        session_open=True,
        index_rows={"^NSEI": _nifty_row(25797.0)},
        constituent_changes={sym: 1.0 for sym in get_universe("nifty50")},
    )
    assert summary["index_constituent_capped"] is True
    assert summary["index_constituent_candidates"] == 2
    assert db_count(session) == 2


def test_tick_index_constituent_move_fair_budget_across_users(session, monkeypatch, caplog):
    notifier_service.bust_index_alert_cache()
    uid_a = _watch_user(session, "idxmove-fair-a@test.com")
    uid_b = _watch_user(session, "idxmove-fair-b@test.com")
    for uid, prefix in ((uid_a, "mv-a"), (uid_b, "mv-b")):
        _seed_index_alerts(
            session,
            uid,
            [
                {
                    "id": f"{prefix}-{n}",
                    "index": "NIFTY",
                    "kind": "constituent_move",
                    "direction": "any",
                    "enabled": True,
                    "cooldown_sec": 60,
                    # Distinct thresholds keep the loader's identity dedupe
                    # from collapsing the five rules into one.
                    "threshold_pct": 0.1 + n * 0.05,
                    "window_min": 5,
                }
                for n in range(5)
            ],
        )
    from chart_patterns.universes import get_universe

    # Ten alerts share ten evaluations/emits: exactly one each. The old
    # first-come loop let uid_a's first alert swallow the whole budget, so
    # uid_b's alerts were never even evaluated.
    monkeypatch.setattr(notifier_service, "CONSTITUENT_MOVE_MAX_EVALUATED_PER_TICK", 10)
    monkeypatch.setattr(notifier_service, "CONSTITUENT_MOVE_MAX_EMITS_PER_TICK", 10)
    store = InMemoryDetectorStateStore()
    with caplog.at_level(logging.WARNING, logger="api.notifier.service"):
        summary = tick_index_detectors(
            session,
            store,
            now=at(9, 10, 0),
            session_open=True,
            index_rows={"^NSEI": _nifty_row(25797.0)},
            constituent_changes={sym: 1.0 for sym in get_universe("nifty50")},
        )
    assert summary["index_constituent_evaluated"] == 10
    assert summary["index_constituent_candidates"] == 10
    assert summary["index_constituent_capped"] is True
    rows = session.query(NotifierEvent).all()
    by_user: dict[int, int] = {}
    for row in rows:
        by_user[row.user_id] = by_user.get(row.user_id, 0) + 1
    assert by_user == {uid_a: 5, uid_b: 5}
    assert "starved_alerts=10" in caplog.text
    assert f"{uid_a}:mv-a-" in caplog.text
    assert f"{uid_b}:mv-b-" in caplog.text


def test_tick_index_level_alert_unchanged_with_constituent_entries(session):
    uid = _watch_user(session, "idxlevel-unchanged@test.com")
    entries = [
        {
            "user_id": uid,
            "alert_id": "lvl-1",
            "index": "NIFTY",
            "level": 25790.0,
            "direction": "any",
            "cooldown_sec": 60,
        },
        {
            "user_id": uid,
            "alert_id": "mv-1",
            "index": "NIFTY",
            "kind": "constituent_move",
            "direction": "any",
            "threshold_pct": 0.5,
            "window_min": 5,
            "cooldown_sec": 60,
        },
    ]
    store = InMemoryDetectorStateStore()
    tick_index_detectors(
        session,
        store,
        now=at(9, 10, 0),
        session_open=True,
        index_rows={"^NSEI": _nifty_row(25797.0)},
        index_alerts=entries,
    )
    summary = tick_index_detectors(
        session,
        store,
        now=at(9, 10, 0, 30),
        session_open=True,
        index_rows={"^NSEI": _nifty_row(25785.0)},
        index_alerts=entries,
    )
    assert summary["index_level_candidates"] == 1
    assert summary["index_constituent_candidates"] == 0
    rows = session.query(NotifierEvent).all()
    assert [r.event_type for r in rows] == ["index_level_cross"]
    assert rows[0].dedupe_key == f"indexlevel:{uid}:lvl-1:1"
    payload = json.loads(rows[0].payload_json)
    assert payload["index"] == "NIFTY"
    assert payload["level"] == 25790.0
    assert payload["direction"] == "any"
    assert payload["price"] == 25785.0
    assert payload["side"] == "below"


def test_notifier_loop_us_failure_does_not_block_india_index_or_pattern(monkeypatch):
    captured = {}
    calls = []

    class _FakeDb:
        def close(self):
            pass

    def fake_snapshot(_db, **kwargs):
        calls.append(dict(kwargs))
        if kwargs.get("universe") == "us":
            raise RuntimeError("us snapshot down")
        return {"skipped": False, "last_close_by_symbol": {"INFY": 1020.0}}

    def fake_index(*_a, **_k):
        calls.append({"index_tick": True})
        return {"skipped": False}

    def fake_pattern(_db, *, last_close_by_symbol=None):
        captured["last_close_by_symbol"] = last_close_by_symbol
        return {"skipped": False}

    class _LoopDone(Exception):
        pass

    async def fake_sleep(_seconds):
        raise _LoopDone

    monkeypatch.setattr(notifier_service, "tick_snapshot_detectors", fake_snapshot)
    monkeypatch.setattr(notifier_service, "tick_pattern_detectors", fake_pattern)
    monkeypatch.setattr(notifier_service, "tick_index_detectors", fake_index)
    monkeypatch.setattr(notifier_service, "tick_eod_reconcile", lambda _db: {"skipped": False})
    monkeypatch.setattr(notifier_service, "tick_retention_prune", lambda _db: {"skipped": True})
    monkeypatch.setattr("api.market_ticker.get_all_tickers", AsyncMock(return_value={}))
    monkeypatch.setattr(notifier_service.asyncio, "sleep", fake_sleep)
    monkeypatch.setenv("NOTIFIER_ENABLED", "1")
    monkeypatch.delenv("NOTIFIER_US_WATCH_ENABLED", raising=False)

    with pytest.raises(_LoopDone):
        asyncio.run(
            notifier_loop(
                session_factory=_FakeDb,
                snapshot_tick_sec=1,
                pattern_poll_sec=1,
                eod_poll_sec=1,
            )
        )
    assert {"universe": "us", "watch_only": True} in calls
    assert {"index_tick": True} in calls  # index limb still ran same iteration
    assert captured["last_close_by_symbol"] == {"INFY": 1020.0}  # India closes only


def test_watch_evaluated_cap_follows_snapshot_row_order(session):
    uid = _watch_user(session, "watch-cap-order@test.com")
    items = [
        _watch_items(
            f"item-{sym.lower()}",
            sym,
            [_watch_alert(f"a-{sym.lower()}", "price_above", {"threshold": 2500.0, "hysteresis_pct": 0.0})],
        )[0]
        for sym in ("AAA", "BBB", "CCC")
    ]
    _seed_watchlist(session, uid, items)
    store = InMemoryDetectorStateStore()
    t0 = at(9, 10, 0)
    _watch_tick(
        session, store, t0,
        [_watch_row(2400.0, symbol=sym) for sym in ("AAA", "BBB", "CCC")],
    )
    capped = _watch_tick(
        session, store, t0 + timedelta(seconds=30),
        [_watch_row(2600.0, symbol=sym) for sym in ("CCC", "AAA", "BBB")],
        watch_max_evaluated=2,
    )
    assert capped["watch_evaluated"] == 2
    assert [e.symbol for e in _watch_events(session, uid)] == ["CCC", "AAA"]
    # BBB was seeded below but never evaluated on the capped tick.
    assert store.get(f"watch:{uid}:a-bbb:price_cross", now=t0 + timedelta(seconds=30))["side"] == "below"


def test_watch_breaker_priority_with_partial_recent_headroom(session):
    uid = _watch_user(session, "watch-partial-headroom@test.com")
    _seed_watchlist(
        session,
        uid,
        _watch_items(
            "item-1",
            "RELIANCE",
            [_watch_alert("a1", "price_above", {"threshold": 2500.0, "hysteresis_pct": 0.0})],
        ),
    )
    store = InMemoryDetectorStateStore()
    t0 = at(9, 10, 0)
    _watch_tick(session, store, t0, [_watch_row(2400.0)])
    for i in range(55):
        create_event(
            session, candidate(f"recent:{i}", occurred_at=t0 + timedelta(seconds=40))
        )
    session.commit()
    flood = [
        {
            "symbol": f"SYM{i:03d}", "sector": "MISC", "change": 0.0,
            "change_5m": 0.0, "close": 2000.0, "high": 2100.0, "low": 1900.0,
        }
        for i in range(10)
    ]
    refs = {r["symbol"]: {"high": 2000.0, "low": 1000.0} for r in flood}
    summary = _watch_tick(
        session, store, t0 + timedelta(seconds=60), [_watch_row(2600.0)] + flood,
        week52_refs=refs,
    )
    # 55 recent leave 5 slots: watch (first) plus 4 of 10 globals fit.
    assert summary["watch_emitted"] == 1
    assert summary["watch_suppressed"] == 0
    assert summary["emitted"] == 5
    assert summary["suppressed"] == 6
    assert db_count(session) == 60
    assert len(_watch_events(session, uid)) == 1


def test_tick_index_injected_loader_failure_flags_and_leaves_no_level_state(session):
    uid = _watch_user(session, "idxlevel-injected-fail@test.com")
    store = InMemoryDetectorStateStore()

    def _boom(_db, _now):
        raise RuntimeError("injected index alerts load down")

    failed = tick_index_detectors(
        session, store, now=at(9, 10, 0), session_open=True,
        index_rows={"^NSEI": _nifty_row(25785.0)}, index_alert_load_fn=_boom,
    )
    assert failed["index_level_load_failed"] is True
    assert failed["index_alert_load_failed"] is True
    assert failed["index_level_evaluated"] == 0
    assert failed["emitted"] == 0
    assert store.get(f"indexlevel:{uid}:idx-alert-1") is None

    entries = [{
        "user_id": uid, "alert_id": "idx-alert-1", "index": "NIFTY",
        "level": 25790.0, "direction": "any", "cooldown_sec": 60,
    }]
    seeded = tick_index_detectors(
        session, store, now=at(9, 10, 30), session_open=True,
        index_rows={"^NSEI": _nifty_row(25797.0)}, index_alerts=entries,
    )
    assert seeded["emitted"] == 0  # no phantom state from the failed tick
    crossed = tick_index_detectors(
        session, store, now=at(9, 11, 0), session_open=True,
        index_rows={"^NSEI": _nifty_row(25785.0)}, index_alerts=entries,
    )
    assert crossed["index_level_candidates"] == 1
    assert event_types(session) == ["index_level_cross"]
    assert _watch_events(session, uid)[0].dedupe_key == f"indexlevel:{uid}:idx-alert-1:1"


def test_snapshot_pattern_trigger_missing_and_corrupt_state_keys_are_inert(
    session, _reset_pattern_trigger_cache, caplog
):
    refs = {"RELIANCE": {"high": 2500.0, "low": 2000.0}}

    def _tick(store, when):
        return tick_snapshot_detectors(
            session, store, now=when,
            snapshot_fn=lambda _u, _l: snapshot_envelope([_sr_row(2510.0)]),
            week52_refs=refs, session_open=True,
        )

    missing = _tick(InMemoryDetectorStateStore(), at(9, 10, 0))
    assert missing["pattern_trigger_candidates"] == 0
    assert missing["pattern_trigger_evaluated"] == 0
    assert missing["emitted"] == 1  # global limb still emits
    assert event_types(session) == ["stock_52w_high_touch"]

    from db.models.notifier import NotifierDetectorState

    session.add(
        NotifierDetectorState(
            state_key="pattern:nifty500:1D", payload_json="{corrupt", expires_at=None
        )
    )
    session.commit()
    with caplog.at_level(logging.WARNING, logger="api.notifier.service"):
        corrupt = _tick(DbDetectorStateStore(session), at(9, 10, 30))
    assert corrupt["pattern_trigger_candidates"] == 0
    assert corrupt["pattern_trigger_evaluated"] == 0
    assert "payload corrupt" in caplog.text
    assert db_count(session) == 1

def test_snapshot_pattern_trigger_exact_level_touch_then_cross_emits_once(
    session, _reset_pattern_trigger_cache
):
    store = InMemoryDetectorStateStore()
    ident = _seed_pattern_trigger_state(store, _pattern_trigger_identity())

    # Job-time close 2480 (below) -> tick lands exactly on the level: no
    # emit, but the held below side must survive in the cache.
    summary = _pattern_cross_tick(session, store, 2500.0, at(9, 10, 0))
    assert summary["pattern_trigger_candidates"] == 0
    assert summary["pattern_trigger_evaluated"] == 1
    # Intermediate exact-level tick: still no emit, side still held.
    summary = _pattern_cross_tick(session, store, 2500.0, at(9, 10, 30))
    assert summary["pattern_trigger_candidates"] == 0
    assert db_count(session) == 0
    assert store.get("pattern:nifty500:1D")["identities"][ident]["trigger_emitted"] is False

    # Next tick above the level fires the continuous cross exactly once.
    summary = _pattern_cross_tick(session, store, 2510.0, at(9, 11, 0))
    assert summary["pattern_trigger_candidates"] == 1
    assert event_types(session) == ["pattern_breakout"]
    payload = json.loads(session.query(NotifierEvent).one().payload_json)
    assert payload["trigger"] == "continuous_cross"
    assert payload["previous_close"] == pytest.approx(2500.0)
    assert payload["close"] == pytest.approx(2510.0)
    assert payload["pct_to_trigger"] == pytest.approx(0.4)
    persisted = store.get("pattern:nifty500:1D", now=at(9, 11, 0))["identities"][ident]
    assert persisted["trigger_emitted"] is True
    assert persisted["last_close"] == pytest.approx(2510.0)

    summary = _pattern_cross_tick(session, store, 2520.0, at(9, 11, 30))
    assert summary["pattern_trigger_candidates"] == 0
    assert db_count(session) == 1



def test_snapshot_pattern_trigger_persisted_exact_level_seeds_without_prev_side(
    session, _reset_pattern_trigger_cache
):
    store = InMemoryDetectorStateStore()
    ident = _seed_pattern_trigger_state(
        store, _pattern_trigger_identity(last_close=2500.0)
    )

    # Persisted fallback carries no side: equal -> above seeds silently.
    summary = _pattern_cross_tick(session, store, 2510.0, at(9, 10, 0))
    assert summary["pattern_trigger_candidates"] == 0
    assert store.get("pattern:nifty500:1D")["identities"][ident]["trigger_emitted"] is False
    assert db_count(session) == 0


def test_snapshot_tick_buffers_state_puts_until_write_phase(session, monkeypatch):
    # V965: the sector-turn put (flushed pre-V965 before the velocity
    # detector ran) must stay in memory during computation; only the
    # closing replay may flush it.
    model = notifier_service.NotifierDetectorState
    seen_mid_tick = []
    real_velocity = notifier_service.detect_sector_velocity_spike

    def probing_velocity(*args, **kwargs):
        seen_mid_tick.append(
            session.query(model).filter_by(state_key="sector:BANKING").count()
        )
        return real_velocity(*args, **kwargs)

    monkeypatch.setattr(notifier_service, "detect_sector_velocity_spike", probing_velocity)
    envelope = snapshot_envelope(
        [],
        sector_flow=[
            {
                "sector": "BANKING",
                "signed_turnover": -60 * CR,
                "turnover": 6000 * CR,
                "median_change": -0.3,
            }
        ],
    )
    summary = tick_snapshot_detectors(
        session,
        store=None,  # DbDetectorStateStore path (the prod limb)
        now=at(9, 10, 0),
        snapshot_fn=lambda _u, _l: envelope,
        week52_refs={},
        session_open=True,
    )
    assert summary["skipped"] is False
    assert seen_mid_tick == [0]  # no flushed state row mid-computation
    assert session.query(model).filter_by(state_key="sector:BANKING").count() == 1
    assert DbDetectorStateStore(session).get("sector:BANKING", now=at(9, 10, 0)) is not None




# --------------------------------------------------------------------------- #
# Dedupe counters outlive detector state (audit fix): state expires at the
# next session boundary, events live for the retention window, so a counter
# reset after a weekend/holiday gap must not reuse a stored dedupe suffix.
# --------------------------------------------------------------------------- #
def test_watch_price_dedupe_counter_survives_state_expiry(session):
    uid = _watch_user(session, "watch-dedupe-expiry@test.com")
    _seed_watchlist(
        session,
        uid,
        _watch_items(
            "item-1",
            "RELIANCE",
            [_watch_alert("a1", "price_above", {"threshold": 2500.0, "hysteresis_pct": 0.0})],
        ),
    )
    store = InMemoryDetectorStateStore()
    t0 = at(9, 9, 10, 0)
    _watch_tick(session, store, t0, [_watch_row(2400.0)])
    first = _watch_tick(session, store, t0 + timedelta(seconds=30), [_watch_row(2600.0)])
    assert first["watch_emitted"] == 1
    assert [r.dedupe_key for r in _watch_events(session, uid)] == [
        f"watch:{uid}:a1:pcross:1"
    ]
    # Three IST days later the session-scoped detector state is gone but the
    # :1 event is still retained.
    later = at(12, 9, 10, 0)
    _watch_tick(session, store, later, [_watch_row(2400.0)])
    second = _watch_tick(session, store, later + timedelta(seconds=30), [_watch_row(2600.0)])
    assert second["watch_emitted"] == 1
    assert [r.dedupe_key for r in _watch_events(session, uid)] == [
        f"watch:{uid}:a1:pcross:1",
        f"watch:{uid}:a1:pcross:2",
    ]


def test_index_level_dedupe_counter_survives_state_expiry(session):
    uid = _watch_user(session, "idxlevel-dedupe-expiry@test.com")
    _seed_index_alerts(session, uid, [_index_alert(alert_id="lvl-1", level=25790.0)])
    store = InMemoryDetectorStateStore()
    t0 = at(9, 10, 0)
    tick_index_detectors(
        session, store, now=t0, session_open=True,
        index_rows={"^NSEI": _nifty_row(25797.0)},
    )
    tick_index_detectors(
        session, store, now=t0 + timedelta(seconds=30), session_open=True,
        index_rows={"^NSEI": _nifty_row(25785.0)},
    )
    assert [r.dedupe_key for r in _watch_events(session, uid)] == [
        f"indexlevel:{uid}:lvl-1:1"
    ]
    later = at(12, 10, 0)
    tick_index_detectors(
        session, store, now=later, session_open=True,
        index_rows={"^NSEI": _nifty_row(25797.0)},
    )
    tick_index_detectors(
        session, store, now=later + timedelta(seconds=30), session_open=True,
        index_rows={"^NSEI": _nifty_row(25785.0)},
    )
    assert [r.dedupe_key for r in _watch_events(session, uid)] == [
        f"indexlevel:{uid}:lvl-1:1",
        f"indexlevel:{uid}:lvl-1:2",
    ]


def test_watch_sma_dedupe_counter_survives_state_expiry(session):
    uid = _watch_user(session, "sma-dedupe-expiry@test.com")
    _seed_intraday_sma(session, uid)
    store = InMemoryDetectorStateStore()
    candles = _FakeCandles({("RELIANCE", "5m"): _sma_bars([10, 10, 9])})
    rows = [{"symbol": "RELIANCE", "close": 9.0}]
    _sma_tick(session, store, at(9, 9, 30), rows, candles)
    candles.data[("RELIANCE", "5m")] = _sma_bars([10, 10, 9, 12])
    first = _sma_tick(session, store, at(9, 9, 35), rows, candles)
    assert first["emitted"] == 1
    assert _watch_events(session, uid)[-1].dedupe_key == f"watch:{uid}:a1:smacross:1"
    # Next session: detector state expired, event still retained.
    later = at(12, 10, 0)
    candles.data[("RELIANCE", "5m")] = _sma_bars([10, 10, 9, 12, 8])
    _sma_tick(session, store, later, rows, candles)
    candles.data[("RELIANCE", "5m")] = _sma_bars([10, 10, 9, 12, 8, 13])
    second = _sma_tick(session, store, later + timedelta(minutes=5), rows, candles)
    assert second["emitted"] == 1
    assert [r.dedupe_key for r in _watch_events(session, uid)] == [
        f"watch:{uid}:a1:smacross:1",
        f"watch:{uid}:a1:smacross:2",
    ]

