"""DB-10: the instrument seed reloads atomically and refuses empty input."""

from __future__ import annotations

import json

import pytest
import sqlalchemy as sa
from sqlalchemy.orm import sessionmaker

from db.models import Instrument
from scripts import seed_instruments

pytestmark = pytest.mark.unit


def _instrument(key: str) -> dict:
    return {
        "instrument_key": key,
        "trading_symbol": key,
        "exchange": "NSE",
        "segment": "NSE_EQ",
    }


@pytest.fixture
def env(tmp_path, monkeypatch):
    engine = sa.create_engine(f"sqlite:///{tmp_path / 'instruments.db'}")
    Instrument.__table__.create(engine)
    factory = sessionmaker(bind=engine)
    monkeypatch.setattr(seed_instruments, "engine", engine)
    monkeypatch.setattr(seed_instruments, "SessionLocal", factory)
    yield engine, factory, tmp_path, monkeypatch
    engine.dispose()


def _write_source(tmp_path, rows) -> "Path":
    path = tmp_path / "instruments.json"
    path.write_text(json.dumps(rows))
    return path


def _keys(factory) -> set[str]:
    db = factory()
    try:
        return {key for (key,) in db.query(Instrument.instrument_key).all()}
    finally:
        db.close()


def test_reload_replaces_existing_rows(env):
    _engine, factory, tmp_path, monkeypatch = env
    db = factory()
    try:
        db.add(Instrument(**_instrument("OLD")))
        db.commit()
    finally:
        db.close()
    monkeypatch.setattr(
        seed_instruments, "INSTRUMENT_FILES",
        [_write_source(tmp_path, [_instrument("NEW1"), _instrument("NEW2")])],
    )

    assert seed_instruments.seed() == 0
    assert _keys(factory) == {"NEW1", "NEW2"}


def test_empty_source_leaves_table_untouched(env):
    _engine, factory, tmp_path, monkeypatch = env
    db = factory()
    try:
        db.add(Instrument(**_instrument("KEEP")))
        db.commit()
    finally:
        db.close()
    monkeypatch.setattr(
        seed_instruments, "INSTRUMENT_FILES", [_write_source(tmp_path, [])]
    )

    assert seed_instruments.seed() == 1
    assert _keys(factory) == {"KEEP"}


def test_missing_file_leaves_table_untouched(env):
    _engine, factory, tmp_path, monkeypatch = env
    db = factory()
    try:
        db.add(Instrument(**_instrument("KEEP")))
        db.commit()
    finally:
        db.close()
    monkeypatch.setattr(
        seed_instruments, "INSTRUMENT_FILES", [tmp_path / "nope.json"]
    )

    assert seed_instruments.seed() == 1
    assert _keys(factory) == {"KEEP"}


def test_failure_midway_rolls_back_the_reload(env):
    _engine, factory, tmp_path, monkeypatch = env
    db = factory()
    try:
        db.add(Instrument(**_instrument("OLD")))
        db.commit()
    finally:
        db.close()
    # Duplicate primary key: the second batch fails after the delete and the
    # first insert already ran, so only the transaction can undo it.
    monkeypatch.setattr(seed_instruments, "BATCH_SIZE", 1)
    monkeypatch.setattr(
        seed_instruments, "INSTRUMENT_FILES",
        [_write_source(tmp_path, [_instrument("DUP"), _instrument("DUP")])],
    )

    with pytest.raises(sa.exc.IntegrityError):
        seed_instruments.seed()

    assert _keys(factory) == {"OLD"}
