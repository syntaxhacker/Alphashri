"""Bounded-growth policy for recorded market data (experiments/data)."""
import os
import time
from pathlib import Path

import pytest

from api import market_data_retention as retention
from api.orderflow import store as orderflow_store
from api.reports_api import _jsonl

pytestmark = pytest.mark.unit

#: Fixed epoch for deterministic mtime/cutoff arithmetic.
NOW = 1_800_000_000.0
DAY = 86400.0


def _recording(root: Path, rel: str, *, mtime: float, size_bytes: int = 400) -> Path:
    """Write a fake recording with a pinned size and mtime."""
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"x" * size_bytes)
    os.utime(path, (mtime, mtime))
    return path


@pytest.fixture
def data_root(monkeypatch, tmp_path):
    """Isolated recording root with the prune throttle reset."""
    monkeypatch.setattr(retention, "DATA_ROOT", tmp_path)
    monkeypatch.setattr(retention, "_last_prune_monotonic", 0.0)
    monkeypatch.setattr(retention, "PRUNE_INTERVAL_SECONDS", 0.0)
    return tmp_path


def test_age_cap_evicts_old_recordings_keeps_fresh(data_root, monkeypatch):
    monkeypatch.setattr(retention, "MAX_AGE_DAYS", 14.0)
    monkeypatch.setattr(retention, "MAX_BYTES", 0)
    old = _recording(data_root, "orderflow/2026-01-01/NIFTY-FUT.jsonl",
                     mtime=NOW - 15 * DAY)
    fresh = _recording(data_root, "orderflow/2026-01-02/NIFTY-FUT.jsonl",
                       mtime=NOW - 60)

    stats = retention.prune_recordings(now=NOW, force=True)

    assert not old.exists()
    assert fresh.exists()
    assert stats["removed_files"] == 1
    assert stats["freed_bytes"] == 400


def test_size_cap_evicts_oldest_first_and_respects_cap(data_root, monkeypatch):
    monkeypatch.setattr(retention, "MAX_AGE_DAYS", 0)
    monkeypatch.setattr(retention, "MAX_BYTES", 25_000)
    oldest = _recording(data_root, "options_tape/NIFTY/OLD.jsonl",
                        mtime=NOW - 3 * DAY, size_bytes=10_000)
    middle = _recording(data_root, "options_tape/NIFTY/MID.jsonl",
                        mtime=NOW - 2 * DAY, size_bytes=10_000)
    newest = _recording(data_root, "options_tape/NIFTY/NEW.jsonl",
                        mtime=NOW - DAY, size_bytes=10_000)

    stats = retention.prune_recordings(now=NOW, force=True)

    assert not oldest.exists()  # oldest goes first
    assert middle.exists() and newest.exists()
    assert stats["remaining_bytes"] <= 25_000
    assert stats["remaining_files"] == 2


def test_grace_window_protects_fresh_files_even_over_cap(data_root, monkeypatch):
    monkeypatch.setattr(retention, "MAX_AGE_DAYS", 1.0)
    monkeypatch.setattr(retention, "MAX_BYTES", 100)
    a = _recording(data_root, "nifty_tape/A.jsonl", mtime=NOW - 10, size_bytes=500)
    b = _recording(data_root, "nifty_tape/B.jsonl", mtime=NOW - 20, size_bytes=500)

    stats = retention.prune_recordings(now=NOW, force=True)

    assert a.exists() and b.exists()
    assert stats["removed_files"] == 0


def test_size_cap_never_evicts_newest_of_a_stream_dir(data_root, monkeypatch):
    monkeypatch.setattr(retention, "MAX_AGE_DAYS", 0)
    monkeypatch.setattr(retention, "MAX_BYTES", 5_000)
    old = _recording(data_root, "nifty_snapshots/2026-01-01.jsonl",
                     mtime=NOW - 100 * DAY, size_bytes=10_000)
    newest = _recording(data_root, "nifty_snapshots/2026-01-02.jsonl",
                        mtime=NOW - 50 * DAY, size_bytes=10_000)

    retention.prune_recordings(now=NOW, force=True)

    assert not old.exists()
    assert newest.exists()  # over the cap rather than wiping the stream


def test_keep_argument_is_protected(data_root, monkeypatch):
    monkeypatch.setattr(retention, "MAX_AGE_DAYS", 1.0)
    monkeypatch.setattr(retention, "MAX_BYTES", 0)
    kept = _recording(data_root, "options_chain10s/NIFTY/OLD.jsonl",
                      mtime=NOW - 30 * DAY)
    other = _recording(data_root, "options_chain10s/NIFTY/OLDER.jsonl",
                       mtime=NOW - 40 * DAY)

    retention.prune_recordings(keep=kept, now=NOW, force=True)

    assert kept.exists()
    assert not other.exists()


def test_only_allowlisted_roots_are_touched(data_root, monkeypatch):
    monkeypatch.setattr(retention, "MAX_AGE_DAYS", 1.0)
    monkeypatch.setattr(retention, "MAX_BYTES", 0)
    recording = _recording(data_root, "orderflow/2026-01-01/A.jsonl",
                           mtime=NOW - 100 * DAY)
    cache = _recording(data_root, "chart_cache/5m/A.pkl", mtime=NOW - 100 * DAY)
    journal = _recording(data_root, "desk_trades/journal.json", mtime=NOW - 100 * DAY)
    outside = _recording(data_root.parent / "elsewhere", "source.csv",
                         mtime=NOW - 100 * DAY)

    retention.prune_recordings(now=NOW, force=True)

    assert not recording.exists()
    assert cache.exists() and journal.exists() and outside.exists()


def test_disabled_caps_are_noop(data_root, monkeypatch):
    monkeypatch.setattr(retention, "MAX_AGE_DAYS", 0)
    monkeypatch.setattr(retention, "MAX_BYTES", 0)
    old = _recording(data_root, "orderflow/2026-01-01/A.jsonl",
                     mtime=NOW - 400 * DAY)

    stats = retention.prune_recordings(now=NOW, force=True)

    assert old.exists()
    assert stats["skipped"] == "disabled"
    assert stats["removed_files"] == 0


def test_prune_is_throttled_between_writes(data_root, monkeypatch):
    monkeypatch.setattr(retention, "MAX_AGE_DAYS", 14.0)
    monkeypatch.setattr(retention, "MAX_BYTES", 0)
    monkeypatch.setattr(retention, "PRUNE_INTERVAL_SECONDS", 300.0)
    monkeypatch.setattr(retention, "_monotonic", lambda: 1000.0)

    first = _recording(data_root, "orderflow/2026-01-01/A.jsonl",
                       mtime=NOW - 30 * DAY)
    assert retention.prune_recordings(now=NOW)["skipped"] is False
    assert not first.exists()

    second = _recording(data_root, "orderflow/2026-01-01/B.jsonl",
                        mtime=NOW - 30 * DAY)
    assert retention.prune_recordings(now=NOW)["skipped"] is True
    assert second.exists()

    assert retention.prune_recordings(now=NOW, force=True)["skipped"] is False
    assert not second.exists()


def test_missing_root_fails_soft(data_root, monkeypatch):
    monkeypatch.setattr(retention, "DATA_ROOT", data_root / "nope")
    stats = retention.prune_recordings(now=NOW, force=True)
    assert stats["removed_files"] == 0
    assert stats["remaining_files"] == 0


def test_maybe_prune_ignores_paths_outside_the_tree(data_root, monkeypatch):
    monkeypatch.setattr(retention, "MAX_AGE_DAYS", 14.0)
    monkeypatch.setattr(retention, "MAX_BYTES", 0)
    old = _recording(data_root, "orderflow/2026-01-01/A.jsonl",
                     mtime=time.time() - 30 * DAY)
    outside = data_root.parent / "outside.jsonl"
    outside.write_text("{}")

    assert retention.maybe_prune(outside) is None
    assert old.exists()  # no scan was triggered

    assert retention.maybe_prune(data_root / "orderflow/2026-01-02/B.jsonl") is not None
    assert not old.exists()


def test_stats_report_footprint_and_ages(data_root):
    _recording(data_root, "nifty_tape/OLD.jsonl", mtime=NOW - 100, size_bytes=300)
    _recording(data_root, "orderflow/NEW.jsonl", mtime=NOW - 10, size_bytes=500)

    assert retention.retention_stats(now=NOW) == {
        "files": 2,
        "bytes": 800,
        "oldest_age_seconds": 100.0,
        "newest_age_seconds": 10.0,
    }


def test_jsonl_append_line_triggers_prune(data_root, monkeypatch):
    monkeypatch.setattr(retention, "MAX_AGE_DAYS", 14.0)
    monkeypatch.setattr(retention, "MAX_BYTES", 0)
    old = _recording(data_root, "nifty_tape/OLD.jsonl",
                     mtime=time.time() - 30 * DAY)

    target = data_root / "nifty_tape" / "NEW.jsonl"
    _jsonl.append_line(target, {"row": 1})

    assert target.exists()
    assert not old.exists()  # the recorder write triggered a prune


def test_orderflow_append_events_triggers_prune(data_root, monkeypatch):
    monkeypatch.setattr(retention, "MAX_AGE_DAYS", 14.0)
    monkeypatch.setattr(retention, "MAX_BYTES", 0)
    old = _recording(data_root, "orderflow/2025-12-01/NIFTY-FUT.jsonl",
                     mtime=time.time() - 30 * DAY)

    target = data_root / "orderflow" / "2026-01-02" / "NIFTY-FUT.jsonl"
    target.parent.mkdir(parents=True)
    with target.open("a", encoding="utf-8") as handle:
        written = orderflow_store.append_events(handle, [{"type": "print"}])

    assert written == 1
    assert not old.exists()  # the recorder write triggered a prune
