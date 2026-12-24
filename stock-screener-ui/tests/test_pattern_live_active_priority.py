"""Active-pattern priority for the live seed queue and poll order.

Symbols with a recent actionable (forming/confirmed) pattern should be seeded
and polled ahead of arbitrary tier/name order when the API budget cannot cover
the universe. Hits older than 24 hours do not participate.
"""
from __future__ import annotations

import asyncio
from datetime import datetime
from types import SimpleNamespace

import pytest
from sqlalchemy.orm import sessionmaker

import api_server_fastapi as srv
from chart_patterns import store
from db.models.chart_patterns import PatternHit

pytestmark = pytest.mark.unit


@pytest.fixture
def priority_store(test_db_engine):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    store.set_session_factory(factory)
    try:
        yield factory
    finally:
        store.reset_session_factory()


def _job(job_id: str) -> None:
    store.save_job(
        {
            "job_id": job_id,
            "universe": "nifty500",
            "timeframe": "1D",
            "status": "completed",
        }
    )


def _hit(symbol: str, status: str, pattern_id: str = "bull_flag") -> dict:
    return {
        "symbol": symbol,
        "timeframe": "1D",
        "pattern_id": pattern_id,
        "pattern_name": "Bull Flag",
        "family": "continuation",
        "direction": "bullish",
        "status": status,
        "start_date": "2026-12-01",
        "end_date": "2026-12-20",
        "confidence": 80.0,
    }


def _set_created(factory, symbol: str, when: datetime) -> None:
    session = factory()
    try:
        rows = session.query(PatternHit).filter(PatternHit.symbol == symbol).all()
        for row in rows:
            row.created_at = when
        session.commit()
    finally:
        session.close()


def test_active_pattern_symbols_orders_by_latest_active_hit(
    priority_store, monkeypatch
):
    monkeypatch.setattr(
        store, "_utc_naive", lambda: datetime(2026, 12, 24, 12, 0)
    )
    _job("cpj_priority_store")
    store.save_hits(
        "cpj_priority_store",
        [
            _hit("AAA", "confirmed", "wedge"),
            _hit("BBB", "forming", "flag"),
            _hit("CCC", "failed", "channel"),
            _hit("AAA", "forming", "triangle"),
            _hit("DDD", "confirmed", "cup"),
        ],
    )
    _set_created(priority_store, "DDD", datetime(2026, 12, 24, 6, 0))
    _set_created(priority_store, "AAA", datetime(2026, 12, 24, 7, 0))
    _set_created(priority_store, "BBB", datetime(2026, 12, 24, 8, 0))
    _set_created(priority_store, "CCC", datetime(2026, 12, 24, 9, 0))

    # Failed rows are inactive; duplicate active rows collapse to one symbol;
    # newest active hit wins.
    assert store.active_pattern_symbols() == ["BBB", "AAA", "DDD"]
    assert store.active_pattern_symbols(limit=2) == ["BBB", "AAA"]


def test_active_pattern_symbols_is_fail_soft(monkeypatch):
    def boom():
        raise RuntimeError("db down")

    monkeypatch.setattr(store, "_new_session", boom)
    assert store.active_pattern_symbols() == []


def test_pattern_live_active_symbols_wrapper(monkeypatch):
    monkeypatch.setattr(
        store, "active_pattern_symbols", lambda: ["BBB", "AAA"]
    )
    assert srv._pattern_live_active_symbols() == ("BBB", "AAA")

    def boom():
        raise RuntimeError("db down")

    monkeypatch.setattr(store, "active_pattern_symbols", boom)
    assert srv._pattern_live_active_symbols() == ()


def test_seed_queue_promotes_active_patterns_after_watchlist():
    tiers = {
        "ZZZ": "T2",
        "BBB": "T4",
        "AAA": "T0",
        "CCC": "T1",
        "DDD": "T3",
        "EEE": "T0",
    }
    # Baseline order unchanged when no priority is supplied.
    assert [s for s, _ in srv._pattern_live_seed_queue(tiers)] == [
        "AAA", "EEE", "CCC", "ZZZ", "DDD", "BBB",
    ]
    # Watchlist T0 stays first; active patterns jump ahead of non-active
    # symbols even from lower tiers, ordered by recency rank.
    assert [s for s, _ in srv._pattern_live_seed_queue(
        tiers, priority=("DDD", "ZZZ")
    )] == ["AAA", "EEE", "DDD", "ZZZ", "CCC", "BBB"]
    # A failing seed still rotates behind every other symbol.
    assert [s for s, _ in srv._pattern_live_seed_queue(
        tiers, deprioritize={"DDD"}, priority=("DDD", "ZZZ")
    )] == ["AAA", "EEE", "ZZZ", "CCC", "BBB", "DDD"]


def test_poll_symbols_prioritise_watchlist_then_active_patterns():
    tiers = {"AAA": "T0", "BBB": "T1", "CCC": "T2", "DDD": "T3"}
    seeded = {"AAA", "BBB", "CCC", "DDD"}
    assert srv._pattern_live_poll_symbols(tiers, seeded) == [
        "AAA", "BBB", "CCC", "DDD",
    ]
    assert srv._pattern_live_poll_symbols(
        tiers, seeded, ("DDD", "CCC")
    ) == ["AAA", "DDD", "CCC", "BBB"]
    assert srv._pattern_live_poll_symbols(tiers, {"CCC", "DDD"}, ["DDD", "CCC"]) == [
        "DDD", "CCC",
    ]


def test_seed_and_poll_use_the_same_ordering_source():
    # Deliberately not in tier/name order: neither consumer may rely on dict
    # insertion order or implement a different watchlist/active ordering.
    tiers = {
        "ZZZ": "T2",
        "BBB": "T4",
        "EEE": "T0",
        "CCC": "T1",
        "DDD": "T3",
        "AAA": "T0",
    }
    active = ("DDD", "ZZZ", "AAA")  # active T0 must not jump the watchlist
    expected = ["AAA", "EEE", "DDD", "ZZZ", "CCC", "BBB"]

    assert [
        s for s, _ in srv._pattern_live_seed_queue(tiers, priority=active)
    ] == expected
    assert srv._pattern_live_poll_symbols(tiers, set(tiers), active) == expected
    assert srv._pattern_live_poll_symbols(tiers, {"CCC", "DDD", "AAA"}, active) == [
        "AAA", "DDD", "CCC",
    ]
    # Original rank-map callers remain compatible with the shared helper.
    ranks = {"DDD": 0, "ZZZ": 1, "AAA": 2}
    assert [
        s for s, _ in srv._pattern_live_seed_queue(tiers, priority=ranks)
    ] == expected


def test_seed_task_resolves_immutable_priority_snapshot(monkeypatch):
    captured = {}

    async def fake_pass(
        live_mod, store_, fetch_fn, tier_tfs, tiers, *, seeded_done, status,
        retry=None, priority=None,
    ):
        captured["priority"] = priority
        captured["tiers"] = dict(tiers)
        return 0, 0

    monkeypatch.setattr(srv, "_pattern_live_seed_pass", fake_pass)
    monkeypatch.setattr(
        "chart_patterns.candles.fetch_for_timeframe", lambda *a, **k: None
    )
    priority = ("DDD", "CCC")
    asyncio.run(
        srv._pattern_live_seed_task(
            SimpleNamespace(),
            object(),
            {"AAA": "T0"},
            seeded_done=set(),
            priority=lambda: priority,
        )
    )
    assert captured["priority"] is priority
    assert captured["tiers"] == {"AAA": "T0"}
