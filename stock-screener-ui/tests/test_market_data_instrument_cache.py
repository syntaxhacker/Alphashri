"""Instrument-key lookup cache + indexable SQL predicate tests."""

from __future__ import annotations

import importlib

import pytest
from sqlalchemy import event
from sqlalchemy.orm import sessionmaker

import market_data.market_data as md

pytestmark = pytest.mark.unit


@pytest.fixture
def instrument_db(test_db_engine, monkeypatch):
    db_pkg = importlib.import_module("db.database")
    models = importlib.import_module("db.models")
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    session = factory()
    try:
        session.add_all(
            [
                models.Instrument(
                    instrument_key="NSE_EQ|1",
                    trading_symbol="RELIANCE",
                    exchange="NSE",
                    segment="NSE_EQ",
                ),
                models.Instrument(
                    instrument_key="NSE_EQ|2",
                    trading_symbol="TCS",
                    exchange="NSE",
                    segment="NSE_EQ",
                ),
                models.Instrument(
                    instrument_key="NSE_EQ|3",
                    trading_symbol=" infy ",
                    exchange="NSE",
                    segment="NSE_EQ",
                ),
                models.Instrument(
                    instrument_key="NSE_FO|4",
                    trading_symbol="RELIANCE",
                    exchange="NSE",
                    segment="NSE_FO",
                ),
            ]
        )
        session.commit()
    finally:
        session.close()
    stmts: list[str] = []

    def _capture(conn, cursor, statement, parameters, context, executemany):
        stmts.append(statement)

    event.listen(test_db_engine, "before_cursor_execute", _capture)
    monkeypatch.setattr(db_pkg, "SessionLocal", factory)
    md._reset_ohlc_instrument_key_cache()
    try:
        yield factory, stmts, db_pkg, test_db_engine
    finally:
        event.remove(test_db_engine, "before_cursor_execute", _capture)
        md._reset_ohlc_instrument_key_cache()


def test_keys_cached_and_query_uses_plain_indexable_in(instrument_db):
    _factory, stmts, _db_pkg, _engine = instrument_db

    out = md._ohlc_instrument_keys(
        ["RELIANCE", " tcs ", "infy", "MISSING"]
    )

    assert out == {
        "RELIANCE": "NSE_EQ|1",
        "TCS": "NSE_EQ|2",
        "INFY": "NSE_EQ|3",
    }
    assert stmts, "expected DB lookups on cache fill"
    joined = "\n".join(stmts)
    assert "UPPER(" not in joined.upper()
    assert "TRIM(" not in joined.upper()
    assert any(
        "instruments.trading_symbol IN" in stmt
        and "instruments.segment =" in stmt
        for stmt in stmts
    )

    stmts.clear()
    # Fully cached now (including one legacy whitespace row fallback): no query
    # even for a new unknown symbol.
    assert md._ohlc_instrument_keys(["TCS", "MISSING2"]) == {
        "TCS": "NSE_EQ|2"
    }
    assert stmts == []


def test_cache_resets_when_db_session_factory_changes(instrument_db, monkeypatch):
    _factory, _stmts, db_pkg, engine = instrument_db

    assert md._ohlc_instrument_keys(["TCS"]) == {"TCS": "NSE_EQ|2"}

    new_factory = sessionmaker(
        autocommit=False, autoflush=False, bind=engine
    )
    new_session = new_factory()
    try:
        new_session.query(
            importlib.import_module("db.models").Instrument
        ).filter_by(instrument_key="NSE_EQ|2").update(
            {"instrument_key": "NSE_EQ|22"}
        )
        new_session.commit()
    finally:
        new_session.close()
    monkeypatch.setattr(db_pkg, "SessionLocal", new_factory)

    assert md._ohlc_instrument_keys(["TCS"]) == {"TCS": "NSE_EQ|22"}
