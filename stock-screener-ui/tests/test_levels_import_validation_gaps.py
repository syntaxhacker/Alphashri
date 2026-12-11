"""LevelBook import: rejection branches outside the main validation suite.

``tests/test_levels_import_validation.py`` covers session/as_of honesty and the
52W invariants. This file covers the structural faults (duplicates, symbol
mismatch, empty levels, manifest mismatches) and the dry-run no-write guard.
"""

from __future__ import annotations

import gzip
import hashlib
import json
from pathlib import Path

import pytest
from sqlalchemy.orm import sessionmaker

from scripts.import_levels_asset import (
    LevelsImportError,
    apply_levels_file,
)

pytestmark = pytest.mark.unit

AS_OF = "2026-12-07"


def _book(symbol: str = "RELIANCE", **overrides) -> dict:
    payload = {
        "schema_version": 1,
        "symbol": symbol,
        "timeframe": "1D",
        "as_of": AS_OF,
        "spot": 100.0,
        "candle_count": 60,
        "sources": ["week52"],
        "levels": [
            {
                "source": "week52",
                "geometry": "horizontal",
                "price": 120.0,
                "evidence": {"role": "52w_high"},
            }
        ],
    }
    payload.update(overrides.pop("payload", {}))
    row = {"symbol": symbol, "session": AS_OF, "as_of": AS_OF, "payload": payload}
    row.update(overrides)
    return row


def _write_asset(
    tmp_path: Path,
    rows: list[dict],
    *,
    as_of: str = AS_OF,
    symbols: int | None = None,
    sha256: str | None = None,
    raw_lines: list[str] | None = None,
) -> tuple[Path, Path]:
    payload_path = tmp_path / f"levels-{as_of}.jsonl.gz"
    with gzip.open(payload_path, "wb") as handle:
        if raw_lines is not None:
            for line in raw_lines:
                handle.write(line.encode() + b"\n")
        else:
            for row in rows:
                handle.write(json.dumps(row, separators=(",", ":")).encode() + b"\n")
    manifest = {
        "kind": "levels",
        "as_of": as_of,
        "date": as_of,
        "symbols": len(rows) if symbols is None else symbols,
        "sha256": sha256 or hashlib.sha256(payload_path.read_bytes()).hexdigest(),
        "schema_version": 1,
        "status": "complete",
    }
    manifest_path = tmp_path / f"levels-{as_of}.json"
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    return payload_path, manifest_path


@pytest.fixture
def session_factory(test_engine, monkeypatch):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_engine)
    import db.database as database

    monkeypatch.setattr(database, "SessionLocal", factory)
    return factory


@pytest.mark.parametrize(
    "rows, message",
    [
        ([], "LevelBook asset is empty"),
        ([_book(), _book()], "duplicate LevelBook for RELIANCE"),
        ([_book(payload={"symbol": "TCS"})], "payload symbol mismatch"),
        ([_book(payload={"levels": []})], "no levels"),
        ([_book(payload={"levels": None})], "no levels"),
        ([_book(payload={"sources": "week52"})], "sources is not a list"),
    ],
)
def test_structural_faults_are_rejected(tmp_path, rows, message):
    payload_path, manifest_path = _write_asset(tmp_path, rows)

    with pytest.raises(LevelsImportError, match=message):
        apply_levels_file(payload_path, manifest_path)


def test_row_without_symbol_or_payload_is_rejected(tmp_path):
    payload_path, manifest_path = _write_asset(tmp_path, [{"payload": {}}])

    with pytest.raises(LevelsImportError, match="missing symbol/payload"):
        apply_levels_file(payload_path, manifest_path)


def test_non_object_jsonl_line_is_rejected(tmp_path):
    payload_path, manifest_path = _write_asset(tmp_path, [], raw_lines=['["not an object"]'])

    with pytest.raises(LevelsImportError, match="is not an object"):
        apply_levels_file(payload_path, manifest_path)


def test_invalid_jsonl_line_is_rejected(tmp_path):
    payload_path, manifest_path = _write_asset(tmp_path, [], raw_lines=["{not json"])

    with pytest.raises(LevelsImportError, match="is not JSON"):
        apply_levels_file(payload_path, manifest_path)


def test_manifest_symbol_count_must_match_the_payload(tmp_path):
    payload_path, manifest_path = _write_asset(tmp_path, [_book()], symbols=2)

    with pytest.raises(LevelsImportError, match="Manifest symbols 2 != payload 1"):
        apply_levels_file(payload_path, manifest_path)


@pytest.mark.parametrize("symbols", [-1, "many"])
def test_manifest_symbols_must_be_a_non_negative_integer(tmp_path, symbols):
    payload_path, manifest_path = _write_asset(tmp_path, [_book()], symbols=symbols)

    with pytest.raises(LevelsImportError, match="non-negative integer"):
        apply_levels_file(payload_path, manifest_path)


def test_manifest_sha_must_be_a_full_digest(tmp_path):
    payload_path, manifest_path = _write_asset(tmp_path, [_book()], sha256="abc")

    with pytest.raises(LevelsImportError, match="64 hex characters"):
        apply_levels_file(payload_path, manifest_path)


def test_asset_date_must_be_a_real_iso_date(tmp_path):
    payload_path, manifest_path = _write_asset(tmp_path, [_book()], as_of="2026-13-40")

    with pytest.raises(LevelsImportError, match="not a YYYY-MM-DD date"):
        apply_levels_file(payload_path, manifest_path)


def test_dry_run_validates_without_writing(tmp_path, session_factory):
    from db.models.level_book import StockLevelBook

    payload_path, manifest_path = _write_asset(tmp_path, [_book()])

    result = apply_levels_file(payload_path, manifest_path, dry_run=True)

    assert result["status"] == "dry_run"
    assert result["symbols"] == 1
    session = session_factory()
    try:
        assert session.query(StockLevelBook).count() == 0
    finally:
        session.close()
