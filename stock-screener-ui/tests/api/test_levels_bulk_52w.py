"""``GET /api/levels/bulk/week52`` edge cases and metadata honesty.

The populated-row shape is pinned in ``tests/test_levels_api.py``. This file
covers the empty table, mixed snapshot dates, source-hash selection, row
sanitisation and the failure path.
"""

from __future__ import annotations

from datetime import datetime

import pytest
from sqlalchemy.orm import sessionmaker

from api.levels_api.router import ROUTER_PREFIX, router
from db.models.level_book import StockLevelBook
from tests.helpers.fastapi_client import client_for

pytestmark = pytest.mark.unit


@pytest.fixture
def client():
    return client_for(router)


@pytest.fixture
def session_factory(db, monkeypatch):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=db.get_bind())
    monkeypatch.setattr("db.database.SessionLocal", factory)
    return factory


def _row(symbol: str, *, as_of: str = "2026-12-04", **overrides) -> StockLevelBook:
    values = {
        "symbol": symbol,
        "timeframe": "1D",
        "as_of": as_of,
        "high_52w": 120.0,
        "low_52w": 80.0,
        "close_52w": 100.0,
        "days_ago_52w": 3,
        "source_hash": "hash-" + as_of,
        "computed_at": datetime(2026, 12, 4, 16, 0, 0),
    }
    values.update(overrides)
    return StockLevelBook(**values)


def _seed(db, *rows) -> None:
    db.add_all(rows)
    db.commit()


def test_empty_table_returns_explicit_nulls(client, session_factory):
    response = client.get(f"{ROUTER_PREFIX}/bulk/week52")

    assert response.status_code == 200
    assert response.json() == {
        "as_of": None,
        "as_of_min": None,
        "as_of_max": None,
        "as_of_mixed": False,
        "source_hash": None,
        "rows": {},
    }


def test_mixed_sessions_publish_the_oldest_as_of_and_flag_the_mix(client, db, session_factory):
    _seed(
        db,
        _row("RELIANCE", as_of="2026-12-02", source_hash="old"),
        _row("TCS", as_of="2026-12-04", source_hash="new"),
    )

    payload = client.get(f"{ROUTER_PREFIX}/bulk/week52").json()

    # Conservative global stamp: the OLDEST row session, never the newest, so
    # no row is silently attributed to a date after its own snapshot.
    assert payload["as_of"] == "2026-12-02"
    assert payload["as_of_min"] == "2026-12-02"
    assert payload["as_of_max"] == "2026-12-04"
    assert payload["as_of_mixed"] is True
    # source_hash pairs with the published as_of (the oldest cohort), not max.
    assert payload["source_hash"] == "old"
    assert set(payload["rows"]) == {"RELIANCE", "TCS"}


def test_uniform_sessions_keep_one_as_of_and_no_mixed_flag(client, db, session_factory):
    _seed(
        db,
        _row("RELIANCE", as_of="2026-12-02", source_hash="abc123"),
        _row("TCS", as_of="2026-12-02", source_hash="abc123"),
    )

    payload = client.get(f"{ROUTER_PREFIX}/bulk/week52").json()

    assert payload["as_of"] == "2026-12-02"
    assert payload["as_of_min"] == "2026-12-02"
    assert payload["as_of_max"] == "2026-12-02"
    assert payload["as_of_mixed"] is False
    assert payload["source_hash"] == "abc123"


def test_source_hash_follows_the_conservative_as_of_not_the_newest(client, db, session_factory):
    _seed(
        db,
        _row("RELIANCE", as_of="2026-12-02", source_hash=None),
        _row("TCS", as_of="2026-12-04", source_hash="new"),
    )

    payload = client.get(f"{ROUTER_PREFIX}/bulk/week52").json()

    assert payload["as_of"] == "2026-12-02"
    assert payload["as_of_mixed"] is True
    # The oldest cohort has no hash: null, not the newest row's hash.
    assert payload["source_hash"] is None


def test_intraday_rows_are_not_part_of_the_daily_snapshot(client, db, session_factory):
    _seed(
        db,
        _row("RELIANCE"),
        _row("INTRADAY", timeframe="15m"),
    )

    payload = client.get(f"{ROUTER_PREFIX}/bulk/week52").json()

    assert set(payload["rows"]) == {"RELIANCE"}


def test_row_values_are_sanitised_to_the_documented_types(client, db, session_factory):
    _seed(
        db,
        _row(
            "FULL",
            days_ago_52w=3,
            low_days_ago_52w=9,
            high_touches_52w=4,
            low_touches_52w=2,
            high_last_touch_52w="2026-11-28",
            low_last_touch_52w="2026-11-15",
        ),
        _row(
            "DIRTY",
            days_ago_52w=-3,
            low_days_ago_52w=3.9,
            high_touches_52w=None,
            low_touches_52w="abc",
            high_last_touch_52w="not-a-date",
            low_last_touch_52w="2026-11-15T00:00:00Z",
        ),
    )

    rows = client.get(f"{ROUTER_PREFIX}/bulk/week52").json()["rows"]

    full = rows["FULL"]
    assert (full["high"], full["low"], full["close"]) == (120.0, 80.0, 100.0)
    assert full["updated_at"] == "2026-12-04T16:00:00"

    dirty = rows["DIRTY"]
    # Negative/invalid ages and non-numeric counts are dropped, not echoed.
    assert dirty["days_ago"] is None
    assert dirty["low_days_ago"] == 3
    assert dirty["high_touches"] is None
    assert dirty["low_touches"] is None
    assert dirty["high_last_touch"] is None
    assert dirty["low_last_touch"] == "2026-11-15"

    for row in rows.values():
        assert set(row) == {
            "high", "low", "close", "as_of", "distance_to_high_pct",
            "distance_from_low_pct", "pos_pct", "days_ago", "low_days_ago",
            "high_touches", "low_touches", "high_last_touch", "low_last_touch",
            "updated_at",
        }
        assert isinstance(row["high"], float)
        assert isinstance(row["low"], float)
        assert isinstance(row["close"], float)
        assert row["days_ago"] is None or isinstance(row["days_ago"], int)
        assert row["high_last_touch"] is None or isinstance(row["high_last_touch"], str)
        assert row["updated_at"] is None or isinstance(row["updated_at"], str)


def test_updated_at_falls_back_to_the_row_timestamp(client, db, session_factory):
    _seed(
        db,
        _row(
            "NOCOMPUTE",
            computed_at=None,
            updated_at=datetime(2026, 12, 4, 15, 30, 0),
        )
    )

    row = client.get(f"{ROUTER_PREFIX}/bulk/week52").json()["rows"]["NOCOMPUTE"]

    assert row["updated_at"] == "2026-12-04T15:30:00"


def test_rows_written_through_the_write_boundary_keep_the_range_invariant(
    test_engine, monkeypatch, client
):
    from trading.week52.upsert import upsert_52w_ranges

    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_engine)
    monkeypatch.setattr("db.database.SessionLocal", factory)

    session = factory()
    try:
        session.add(
            StockLevelBook(
                symbol="AAA", timeframe="1D", as_of="2026-12-04",
                high_52w=1.0, low_52w=1.0, close_52w=1.0,
            )
        )
        session.commit()
    finally:
        session.close()

    assert upsert_52w_ranges(
        factory,
        {"AAA": {"high": 120.0, "low": 80.0, "close": 100.0, "days_ago": 3}},
        as_of="2026-12-04",
    ) == (1, 0)

    payload = client.get(f"{ROUTER_PREFIX}/bulk/week52").json()

    assert payload["as_of"] == "2026-12-04"
    row = payload["rows"]["AAA"]
    assert row["high"] >= row["close"] >= row["low"]
    assert row["high"] > row["low"]


def test_rows_carry_their_own_as_of_and_derived_percentages(client, db, session_factory):
    _seed(
        db,
        _row("RELIANCE", as_of="2026-12-02"),
        _row("TCS", as_of="2026-12-04", high_52w=200.0, low_52w=50.0, close_52w=50.0),
    )

    rows = client.get(f"{ROUTER_PREFIX}/bulk/week52").json()["rows"]

    # Each row keeps its own session date, not the global oldest stamp.
    assert rows["RELIANCE"]["as_of"] == "2026-12-02"
    assert rows["TCS"]["as_of"] == "2026-12-04"
    reliance = rows["RELIANCE"]
    # Percentages are rounded to 4dp in the payload.
    assert reliance["distance_to_high_pct"] == round(
        (120.0 - 100.0) / 120.0 * 100, 4
    )
    assert reliance["distance_from_low_pct"] == pytest.approx(
        (100.0 - 80.0) / 80.0 * 100
    )
    assert reliance["pos_pct"] == pytest.approx(50.0)
    # Close on the low: 0% from low, 0 in-range, full distance to high.
    assert rows["TCS"]["distance_from_low_pct"] == 0.0
    assert rows["TCS"]["pos_pct"] == 0.0
    assert rows["TCS"]["distance_to_high_pct"] == pytest.approx(75.0)


def test_week52_derived_guards_degenerate_ranges():
    from api.levels_api.service import _week52_derived

    assert _week52_derived(100.0, 100.0, 100.0) == (None, None, None)
    assert _week52_derived(80.0, 120.0, 100.0) == (None, None, None)
    assert _week52_derived(120.0, 80.0, 0.0) == (None, None, None)
    assert _week52_derived(120.0, 0.0, 100.0) == (None, None, None)
    assert _week52_derived("bad", 80.0, 100.0) == (None, None, None)
    assert _week52_derived(120.0, 80.0, 100.0) == (
        round(20.0 / 120.0 * 100, 4), 25.0, 50.0,
    )


def test_db_failure_is_not_reported_as_an_empty_200(client, monkeypatch):
    def broken_session():
        raise RuntimeError("database is down")

    monkeypatch.setattr("db.database.SessionLocal", broken_session)

    response = client.get(f"{ROUTER_PREFIX}/bulk/week52")

    assert response.status_code == 503
    assert response.json()["detail"] == "52W range store unavailable"


def test_overlay_db_failure_is_not_a_404(client, monkeypatch):
    def broken_session():
        raise RuntimeError("database is down")

    monkeypatch.setattr("db.database.SessionLocal", broken_session)

    response = client.get(f"{ROUTER_PREFIX}/RELIANCE/week52")

    assert response.status_code == 503
    assert response.json()["detail"] == "52W range store unavailable"
