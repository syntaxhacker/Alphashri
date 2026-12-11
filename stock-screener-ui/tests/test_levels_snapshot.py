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

pytestmark = pytest.mark.unit


def _book(symbol: str) -> dict:
    return {
        "symbol": symbol,
        "session": "2026-12-01",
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


def _write_asset(
    tmp_path: Path,
    rows: list[dict],
    *,
    status: str = "complete",
    symbols: int | None = None,
) -> tuple[Path, Path, str]:
    payload_path = tmp_path / "levels-2026-12-01.jsonl.gz"
    with gzip.open(payload_path, "wb") as handle:
        for row in rows:
            handle.write(json.dumps(row, separators=(",", ":")).encode() + b"\n")
    source_hash = hashlib.sha256(payload_path.read_bytes()).hexdigest()
    manifest = {
        "kind": "levels",
        "as_of": "2026-12-01",
        "date": "2026-12-01",
        "symbols": len(rows) if symbols is None else symbols,
        "sha256": source_hash,
        "schema_version": 1,
        "status": status,
    }
    manifest_path = tmp_path / "levels-2026-12-01.json"
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    return payload_path, manifest_path, source_hash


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
    # Precomputed books predate display_zones; the service derives it from
    # the stored levels. The sole level here is horizontal, and
    # display_zones only rectifies zone geometry, so it stays empty.
    assert auto["display_zones"] == []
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


def test_complete_snapshot_prunes_dropped_symbols(tmp_path: Path, session_factory):
    from db.models.level_book import StockLevelBook

    payload_path, manifest_path, _ = _write_asset(
        tmp_path, [_book("RELIANCE"), _book("TCS")]
    )
    first = apply_levels_file(payload_path, manifest_path)
    assert first["applied"] == 2
    assert first["pruned"] == 0

    payload_path, manifest_path, source_hash = _write_asset(
        tmp_path, [_book("RELIANCE")]
    )
    second = apply_levels_file(payload_path, manifest_path)
    assert second["symbols"] == 1
    assert second["pruned"] == 1

    session = session_factory()
    try:
        rows = session.query(StockLevelBook).all()
        assert [row.symbol for row in rows] == ["RELIANCE"]
        assert rows[0].source_hash == source_hash
    finally:
        session.close()
    assert load_snapshot("TCS", "1D") is None


@pytest.mark.parametrize("status", ["partial", "smoke"])
def test_incomplete_manifest_does_not_prune(
    tmp_path: Path, session_factory, status: str
):
    from db.models.level_book import StockLevelBook

    payload_path, manifest_path, _ = _write_asset(
        tmp_path, [_book("RELIANCE"), _book("TCS")]
    )
    apply_levels_file(payload_path, manifest_path)

    payload_path, manifest_path, _ = _write_asset(
        tmp_path, [_book("RELIANCE")], status=status
    )
    result = apply_levels_file(payload_path, manifest_path)
    assert result["pruned"] == 0

    session = session_factory()
    try:
        assert session.query(StockLevelBook).count() == 2
        assert (
            session.query(StockLevelBook).filter_by(symbol="TCS").one_or_none()
            is not None
        )
    finally:
        session.close()


def _week52_book(symbol: str) -> dict:
    book = _book(symbol)
    payload = book["payload"]
    payload["spot"] = 101.5
    high = payload["levels"][0]
    high["price"] = 120.0
    high["evidence"] = {
        "role": "52w_high",
        "bars_since_touch": 3,
        "touch_count": 4,
        "last_touch_as_of": "2026-11-28T00:00:00Z",
    }
    low = dict(high)
    low["id"] = "lvl0000000002"
    low["level_key"] = "key000000002"
    low["kind"] = "support"
    low["side"] = "below"
    low["price"] = 78.5
    low["touches"] = 2
    low["evidence"] = {
        "role": "52w_low",
        "bars_since_touch": 12,
        "last_touch_as_of": "2026-11-15",
    }
    payload["levels"] = [high, low]
    return book


def _week52_book_high_only(symbol: str) -> dict:
    book = _week52_book(symbol)
    book["payload"]["levels"] = book["payload"]["levels"][:1]
    return book


def _book_without_week52(symbol: str) -> dict:
    book = _book(symbol)
    book["payload"].pop("spot", None)
    book["payload"]["sources"] = ["price_action"]
    level = book["payload"]["levels"][0]
    level["source"] = "price_action"
    level["evidence"] = {"role": "swing_high"}
    return book


def test_apply_levels_file_populates_52w_fields(tmp_path: Path, session_factory):
    from db.models.level_book import StockLevelBook

    payload_path, manifest_path, _ = _write_asset(tmp_path, [_week52_book("RELIANCE")])
    result = apply_levels_file(payload_path, manifest_path)
    assert result["applied"] == 1

    session = session_factory()
    try:
        row = session.query(StockLevelBook).filter_by(symbol="RELIANCE").one()
        assert row.high_52w == pytest.approx(120.0)
        assert row.low_52w == pytest.approx(78.5)
        assert row.close_52w == pytest.approx(101.5)
        assert row.days_ago_52w == 3
        assert row.low_days_ago_52w == 16  # 15 Nov → 1 Dec calendar days
        assert row.high_touches_52w == 4
        assert row.low_touches_52w == 2
        assert row.high_last_touch_52w == "2026-11-28"
        assert row.low_last_touch_52w == "2026-11-15"
    finally:
        session.close()


def test_apply_levels_file_missing_low_evidence_leaves_low_fields_none(
    tmp_path: Path, session_factory
):
    from db.models.level_book import StockLevelBook

    payload_path, manifest_path, _ = _write_asset(
        tmp_path, [_week52_book_high_only("RELIANCE")]
    )
    result = apply_levels_file(payload_path, manifest_path)
    assert result["applied"] == 1

    session = session_factory()
    try:
        row = session.query(StockLevelBook).filter_by(symbol="RELIANCE").one()
        assert row.high_52w == pytest.approx(120.0)
        assert row.days_ago_52w == 3
        assert row.high_touches_52w == 4
        assert row.high_last_touch_52w == "2026-11-28"
        assert row.low_52w is None
        assert row.low_days_ago_52w is None
        assert row.low_touches_52w is None
        assert row.low_last_touch_52w is None
    finally:
        session.close()


def test_apply_levels_file_without_52w_leaves_fields_none(
    tmp_path: Path, session_factory
):
    from db.models.level_book import StockLevelBook

    payload_path, manifest_path, _ = _write_asset(
        tmp_path, [_book_without_week52("TCS")]
    )
    result = apply_levels_file(payload_path, manifest_path)
    assert result["applied"] == 1

    session = session_factory()
    try:
        row = session.query(StockLevelBook).filter_by(symbol="TCS").one()
        assert row.high_52w is None
        assert row.low_52w is None
        assert row.close_52w is None
        assert row.days_ago_52w is None
    finally:
        session.close()

