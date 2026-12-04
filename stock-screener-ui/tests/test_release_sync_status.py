"""Tests for release-sync ledger parsing (missing/corrupt/latest)."""

from __future__ import annotations

import json
from pathlib import Path

from scripts import sync_refresh_assets as sync


def test_missing_ledger_returns_never(tmp_path: Path):
    path = tmp_path / "refresh_runs.json"
    status = sync.read_release_sync_status(path)
    assert status["status"] == "never"
    assert status["last_synced_at"] is None
    assert status["week52_dates"] == []
    assert status["agri_dates"] == []
    assert status["errors"] == []
    assert status["next_poll_sec"] == 900


def test_corrupt_ledger_returns_never(tmp_path: Path):
    path = tmp_path / "refresh_runs.json"
    path.write_text("{not json", encoding="utf-8")
    status = sync.read_release_sync_status(path)
    assert status["status"] == "never"
    assert status["last_synced_at"] is None


def test_latest_entry_is_used(tmp_path: Path):
    path = tmp_path / "refresh_runs.json"
    path.write_text(
        json.dumps(
            [
                {
                    "timestamp": "2026-12-01T10:00:00+05:30",
                    "status": "ok",
                    "week52_dates": ["2026-11-27"],
                    "agri_dates": ["2026-11-24"],
                    "levels": {"status": "applied", "as_of": "2026-11-30", "symbols": 2776},
                },
                {
                    "timestamp": "2026-12-02T11:00:00+05:30",
                    "status": "partial",
                    "week52_dates": ["2026-11-28"],
                    "agri_dates": [],
                    "levels_as_of": "2026-12-01",
                    "levels_symbols": 2466,
                    "agri_error": "agri exploded",
                    "errors": ["levels sync: boom"],
                },
            ]
        ),
        encoding="utf-8",
    )
    status = sync.read_release_sync_status(path)
    assert status["status"] == "partial"
    assert status["last_synced_at"] == "2026-12-02T11:00:00+05:30"
    assert status["week52_dates"] == ["2026-11-28"]
    assert status["agri_dates"] == []
    assert status["levels_as_of"] == "2026-12-01"
    assert status["levels_symbols"] == 2466
    assert status["symbols"] == 2466
    assert "agri exploded" in status["errors"]
    assert "levels sync: boom" in status["errors"]

    # aliases
    assert sync.get_release_sync_status(path)["status"] == "partial"
    assert sync.parse_release_sync_ledger(path)["status"] == "partial"
