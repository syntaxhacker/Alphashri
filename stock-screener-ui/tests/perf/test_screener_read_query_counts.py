"""Query-count guards for the screener read services.

Profiled on a seeded scratch DB (2200 LevelBook symbols, 17.6k touch rows):
each service below issues exactly one statement per call, so these guards
fail if a future change reintroduces a per-symbol query (N+1) in the hot
read paths.

No wall-clock assertions: timings on a shared machine are not a gate.
"""
from __future__ import annotations

from datetime import datetime, timedelta

import pytest
from sqlalchemy import event
from sqlalchemy.orm import sessionmaker

from db.models import Stock52WeekTouch
from db.models.level_book import StockLevelBook

pytestmark = pytest.mark.unit


@pytest.fixture
def seeded(db):
    now = datetime.now().replace(hour=15, minute=30, second=0, microsecond=0)
    for i, symbol in enumerate(("AAA", "BBB", "CCC")):
        db.add(StockLevelBook(
            symbol=symbol,
            timeframe="1D",
            as_of=now.date().isoformat(),
            schema_version=1,
            sources_json="[]",
            levels_json="[]",
            high_52w=100.0 + i,
            low_52w=80.0 + i,
            close_52w=90.0 + i,
            days_ago_52w=i,
            low_days_ago_52w=i + 1,
            low_last_touch_52w=(now - timedelta(days=i + 2)).date().isoformat(),
            computed_at=now,
        ))
        db.add(Stock52WeekTouch(
            symbol=symbol,
            touched_date=now - timedelta(days=i + 1),
            touched_price=100.0 + i,
            is_high=True,
        ))
    # Incomplete 1D row and a non-1D row must never surface in the bulk read.
    db.add(StockLevelBook(
        symbol="INCOMPLETE",
        timeframe="1D",
        as_of=now.date().isoformat(),
        schema_version=1,
        sources_json="[]",
        levels_json="[]",
        high_52w=50.0,
        computed_at=now,
    ))
    db.add(StockLevelBook(
        symbol="AAA",
        timeframe="1W",
        as_of=now.date().isoformat(),
        schema_version=1,
        sources_json="[]",
        levels_json="[]",
        computed_at=now,
    ))
    db.commit()

    test_session = sessionmaker(autocommit=False, autoflush=False, bind=db.get_bind())
    monkeypatch = pytest.MonkeyPatch()
    from api.screener_api import screener_52w, screener_scan
    from trading.week52 import ranges

    for module in (ranges, screener_52w, screener_scan):
        monkeypatch.setattr(module, "SessionLocal", test_session)

    counter = {"n": 0}

    def _count(conn, cursor, statement, parameters, context, executemany):
        counter["n"] += 1

    engine = db.get_bind()
    event.listen(engine, "before_cursor_execute", _count)
    try:
        yield counter
    finally:
        event.remove(engine, "before_cursor_execute", _count)
        monkeypatch.undo()


def test_load_db_ranges_single_statement(seeded):
    from trading.week52 import ranges

    seeded["n"] = 0
    loaded = ranges._load_db_ranges()
    assert seeded["n"] == 1
    assert set(loaded) == {"AAA", "BBB", "CCC"}


def test_load_low_days_ago_single_statement(seeded):
    from api.screener_api import screener_52w

    seeded["n"] = 0
    days = screener_52w._load_low_days_ago(["AAA", "BBB", "CCC"])
    assert seeded["n"] == 1
    assert days == {"AAA": 1, "BBB": 2, "CCC": 3}


def test_touch_history_enrichment_single_statement(seeded):
    from api.screener_api import screener_scan

    data = {
        "approaching": [
            {"symbol": "AAA", "touched_52w": False, "days_ago": None},
            {"symbol": "BBB", "touched_52w": False, "days_ago": None},
        ],
        "touched": [],
    }
    seeded["n"] = 0
    screener_scan._enrich_with_touch_history(data, "trending")
    assert seeded["n"] == 1
    # Both symbols have a recent high touch, so both move to touched with a
    # DB-derived recency instead of staying in approaching with no days.
    assert [row["symbol"] for row in data["touched"]] == ["AAA", "BBB"]
    assert [row["days_ago"] for row in data["touched"]] == [1, 2]
