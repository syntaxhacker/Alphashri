"""Write-boundary validation branches not exercised by the main 52W suite.

``tests/test_52w_persist_changes.py`` covers the price invariants and stale
payload guard. These are the remaining reject branches of
``trading.week52.upsert.upsert_52w_ranges``.
"""

from __future__ import annotations

from unittest.mock import MagicMock

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from db.models.level_book import StockLevelBook
from trading.week52.upsert import upsert_52w_ranges

pytestmark = pytest.mark.unit


@pytest.fixture
def factory(tmp_path):
    engine = create_engine(
        f"sqlite:///{tmp_path / 'upsert.db'}",
        connect_args={"check_same_thread": False},
    )
    StockLevelBook.__table__.create(bind=engine)
    Session = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    session = Session()
    try:
        session.add(
            StockLevelBook(
                symbol="AAA", timeframe="1D", as_of="2026-12-04",
                high_52w=100.0, low_52w=50.0, close_52w=75.0,
            )
        )
        session.commit()
    finally:
        session.close()
    yield Session
    engine.dispose()


def _row(Session) -> StockLevelBook:
    session = Session()
    try:
        return session.get(StockLevelBook, ("AAA", "1D"))
    finally:
        session.close()


def test_empty_symbols_short_circuit_before_validating_chunk_size():
    assert upsert_52w_ranges(MagicMock(), {}, chunk_size=0) == (0, 0)


def test_non_positive_chunk_size_is_rejected(factory):
    with pytest.raises(ValueError, match="chunk_size must be positive"):
        upsert_52w_ranges(
            factory,
            {"AAA": {"high": 100.0, "low": 50.0, "close": 75.0}},
            chunk_size=0,
        )


def test_non_object_entry_is_rejected(factory):
    with pytest.raises(ValueError, match="not an object"):
        upsert_52w_ranges(factory, {"AAA": [100.0, 50.0, 75.0]})


def test_session_without_as_of_is_rejected(factory):
    with pytest.raises(ValueError, match="given without as_of"):
        upsert_52w_ranges(
            factory,
            {"AAA": {"high": 100.0, "low": 50.0, "close": 75.0, "session": "2026-12-04"}},
        )


def test_unparseable_as_of_is_rejected(factory):
    with pytest.raises(ValueError, match="invalid payload as_of"):
        upsert_52w_ranges(
            factory,
            {"AAA": {"high": 100.0, "low": 50.0, "close": 75.0}},
            as_of="not-a-date",
        )


def test_boolean_days_ago_is_rejected(factory):
    with pytest.raises(ValueError, match="days_ago"):
        upsert_52w_ranges(
            factory,
            {"AAA": {"high": 100.0, "low": 50.0, "close": 75.0, "days_ago": True}},
            as_of="2026-12-04",
        )


def test_rejected_payload_leaves_the_row_untouched(factory):
    with pytest.raises(ValueError):
        upsert_52w_ranges(
            factory,
            {"AAA": {"high": 90.0, "low": 50.0, "close": 100.0}},
            as_of="2026-12-04",
        )

    row = _row(factory)
    assert (row.high_52w, row.low_52w, row.close_52w) == (100.0, 50.0, 75.0)
