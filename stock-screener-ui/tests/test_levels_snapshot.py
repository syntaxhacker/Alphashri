"""Daily LevelBook snapshot import + API read path."""

from __future__ import annotations

import gzip
import hashlib
import json
from pathlib import Path

import pytest
from sqlalchemy.orm import sessionmaker

from api.levels_api.service import build_levels_payload, load_snapshot
from market_feed.snapshots import load_level_snapshot
from scripts.import_levels_asset import apply_levels_file


def _book(symbol: str) -> dict:
    return {
        "symbol": symbol,
        "as_of": "2026-12-01",
        "payload": {
            "schema_version": 1,
            "symbol": symbol,
            "timeframe": "1D",
            "as_of": "2026-12-01",
            "spot": 100.0,
            "candle_count": 60,
            "sources": ["price_action", "week52"],
            "levels": [
                {
                    "id": "lvl0000000001",
                    "level_key": "key000000001",
                    "symbol": symbol,
                    "timeframe": "1D",
                    "as_of": "2026-12-01",
                    "kind": "resistance",
                    "source": "week52",
                    "geometry": "horizontal",
                    "side": "above",
                    "strength": 0.8,
                    "touches": 2,
                    "touch": {"count": 2, "last_as_of": "2026-11-28"},
                    "price": 120.0,
                    "bottom": None,
                    "top": None,
                    "start_price": None,
                    "end_price": None,
                    "start_as_of": None,
                    "end_as_of": None,
                    "evidence": {"role": "52w_high"},
                    "detector_version": "1",
                    "schema_version": 1,
                }
            ],
        },
    }


@pytest.fixture
def session_factory(test_engine, monkeypatch):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_engine)
    import db.database as database

    monkeypatch.setattr(database, "SessionLocal", factory)
    return factory


def test_apply_levels_file_upserts_and_snapshot_reads(tmp_path: Path, session_factory):
    rows = [_book("RELIANCE"), _book("TCS")]
    payload_path = tmp_path / "levels-2026-12-01.jsonl.gz"
    with gzip.open(payload_path, "wb") as handle:
        for row in rows:
            handle.write(json.dumps(row, separators=(",", ":")).encode() + b"\n")

    manifest = {
        "kind": "levels",
        "as_of": "2026-12-01",
        "date": "2026-12-01",
        "symbols": len(rows),
        "sha256": hashlib.sha256(payload_path.read_bytes()).hexdigest(),
        "schema_version": 1,
        "status": "complete",
    }
    manifest_path = tmp_path / "levels-2026-12-01.json"
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

    result = apply_levels_file(payload_path, manifest_path)
    assert result["status"] == "applied"
    assert result["symbols"] == 2

    snapshot = load_snapshot("RELIANCE", "1D")
    assert snapshot is not None
    assert snapshot["symbol"] == "RELIANCE"
    assert snapshot["snapshot"]["source"] == "precomputed"
    assert len(snapshot["levels"]) == 1
    assert snapshot["levels"][0]["touch"]["count"] == 2
    # The gateway reads the same row; the API alias must not diverge.
    assert load_level_snapshot("RELIANCE", "1D") == snapshot
    assert load_level_snapshot("MISSING", "1D") is None

    auto = build_levels_payload("RELIANCE", source="snapshot")
    assert auto is not None and auto["snapshot"]["as_of"] == "2026-12-01"
    assert set(auto["patterns"]) == {"15m", "1h", "4h", "1D", "1W", "1M"}
    assert build_levels_payload("MISSING", source="snapshot") is None


def test_apply_levels_file_rejects_bad_hash(tmp_path: Path, session_factory):
    payload_path = tmp_path / "levels-2026-12-01.jsonl.gz"
    with gzip.open(payload_path, "wb") as handle:
        handle.write(json.dumps(_book("RELIANCE")).encode() + b"\n")
    manifest_path = tmp_path / "levels-2026-12-01.json"
    manifest_path.write_text(
        json.dumps(
            {
                "kind": "levels",
                "as_of": "2026-12-01",
                "symbols": 1,
                "sha256": "0" * 64,
                "status": "complete",
            }
        ),
        encoding="utf-8",
    )
    with pytest.raises(Exception, match="checksum"):
        apply_levels_file(payload_path, manifest_path)
