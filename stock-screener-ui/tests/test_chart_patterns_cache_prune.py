"""Bounded-growth policy for the chart-patterns candle disk cache."""
import json
import os

import pandas as pd
import pytest

from chart_patterns import candles as candles_mod

pytestmark = pytest.mark.unit

#: Fixed epoch for deterministic mtime/cutoff arithmetic.
NOW = 1_800_000_000.0
DAY = 86400.0


def _make_df(n: int = 10) -> pd.DataFrame:
    idx = pd.date_range("2026-09-01", periods=n, freq="5min", tz="UTC")
    base = [100.0 + i for i in range(n)]
    return pd.DataFrame(
        {
            "open": base,
            "high": [b + 1.0 for b in base],
            "low": [b - 1.0 for b in base],
            "close": base,
            "volume": [1000.0] * n,
        },
        index=idx,
    )


def _entry(root, name: str, *, mtime: float, size_bytes: int = 400) -> "os.PathLike":
    """Write a fake cache entry (pkl + meta) with a pinned size and mtime."""
    path = root / "5m" / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"x" * size_bytes)
    meta = path.with_suffix(".meta")
    meta.write_text(json.dumps({"ts": 0, "session": "2026-12-15"}))
    os.utime(path, (mtime, mtime))
    os.utime(meta, (mtime, mtime))
    return path


@pytest.fixture
def cache_dir(monkeypatch, tmp_path):
    """Isolated cache root with the prune throttle reset."""
    monkeypatch.setattr(candles_mod, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(candles_mod, "_last_prune_monotonic", 0.0)
    monkeypatch.setattr(candles_mod, "CACHE_PRUNE_INTERVAL_SECONDS", 0.0)
    return tmp_path


def test_prune_age_cap_evicts_old_entries_keeps_fresh(cache_dir, monkeypatch):
    monkeypatch.setattr(candles_mod, "CACHE_MAX_AGE_DAYS", 14.0)
    monkeypatch.setattr(candles_mod, "CACHE_MAX_BYTES", 0)
    old = _entry(cache_dir, "OLD.v3.pkl", mtime=NOW - 15 * DAY)
    fresh = _entry(cache_dir, "NEW.v3.pkl", mtime=NOW - 3600)

    stats = candles_mod.prune_cache(now=NOW, force=True)

    assert not old.exists()
    assert not old.with_suffix(".meta").exists()
    assert fresh.exists()
    assert fresh.with_suffix(".meta").exists()
    assert stats["removed_files"] == 2
    assert stats["freed_bytes"] > 0


def test_prune_size_cap_evicts_oldest_first(cache_dir, monkeypatch):
    monkeypatch.setattr(candles_mod, "CACHE_MAX_AGE_DAYS", 0)
    monkeypatch.setattr(candles_mod, "CACHE_MAX_BYTES", 25_000)
    oldest = _entry(cache_dir, "OLDEST.v3.pkl", mtime=NOW - 3 * DAY, size_bytes=10_000)
    middle = _entry(cache_dir, "MIDDLE.v3.pkl", mtime=NOW - 2 * DAY, size_bytes=10_000)
    newest = _entry(cache_dir, "NEWEST.v3.pkl", mtime=NOW - DAY, size_bytes=10_000)

    stats = candles_mod.prune_cache(now=NOW, force=True)

    assert not oldest.exists()  # oldest goes first
    assert middle.exists() and newest.exists()
    assert stats["remaining_bytes"] <= 25_000


def test_prune_never_removes_keep_or_recent(cache_dir, monkeypatch):
    monkeypatch.setattr(candles_mod, "CACHE_MAX_AGE_DAYS", 14.0)
    monkeypatch.setattr(candles_mod, "CACHE_MAX_BYTES", 0)
    kept = _entry(cache_dir, "KEEP.v3.pkl", mtime=NOW - 30 * DAY)
    recent = _entry(cache_dir, "RECENT.v3.pkl", mtime=NOW - 10)

    candles_mod.prune_cache(keep=kept, now=NOW, force=True)

    assert kept.exists() and kept.with_suffix(".meta").exists()
    assert recent.exists()  # inside the grace window: possibly in active use


def test_prune_disabled_caps_are_noop(cache_dir, monkeypatch):
    monkeypatch.setattr(candles_mod, "CACHE_MAX_AGE_DAYS", 0)
    monkeypatch.setattr(candles_mod, "CACHE_MAX_BYTES", 0)
    old = _entry(cache_dir, "OLD.v3.pkl", mtime=NOW - 100 * DAY)

    stats = candles_mod.prune_cache(now=NOW, force=True)

    assert old.exists()
    assert stats["skipped"] == "disabled"
    assert stats["removed_files"] == 0


def test_prune_is_throttled_between_writes(cache_dir, monkeypatch):
    monkeypatch.setattr(candles_mod, "CACHE_MAX_AGE_DAYS", 14.0)
    monkeypatch.setattr(candles_mod, "CACHE_MAX_BYTES", 0)
    monkeypatch.setattr(candles_mod, "CACHE_PRUNE_INTERVAL_SECONDS", 300.0)
    monkeypatch.setattr(candles_mod, "_monotonic", lambda: 1000.0)

    first = _entry(cache_dir, "FIRST.v3.pkl", mtime=NOW - 30 * DAY)
    assert candles_mod.prune_cache(now=NOW)["skipped"] is False
    assert not first.exists()

    second = _entry(cache_dir, "SECOND.v3.pkl", mtime=NOW - 30 * DAY)
    throttled = candles_mod.prune_cache(now=NOW)
    assert throttled["skipped"] is True
    assert second.exists()

    forced = candles_mod.prune_cache(now=NOW, force=True)
    assert forced["skipped"] is False
    assert not second.exists()


def test_write_cached_prunes_after_write(cache_dir, monkeypatch):
    monkeypatch.setattr(candles_mod, "CACHE_MAX_AGE_DAYS", 14.0)
    monkeypatch.setattr(candles_mod, "CACHE_MAX_BYTES", 0)
    now = candles_mod.time.time()
    old = _entry(cache_dir, "OLD.v3.pkl", mtime=now - 30 * DAY)

    path = candles_mod._cache_path("5m", "NEW")
    candles_mod._write_cached(path, _make_df(), is_today=False)

    assert path.exists()
    assert not old.exists()  # the write triggered a prune


def test_cache_stats_reports_footprint_and_ages(cache_dir):
    old = _entry(cache_dir, "OLD.v3.pkl", mtime=NOW - 100, size_bytes=300)
    new = _entry(cache_dir, "NEW.v3.pkl", mtime=NOW - 10, size_bytes=500)
    expected_bytes = sum(
        p.stat().st_size
        for p in (old, old.with_suffix(".meta"), new, new.with_suffix(".meta"))
    )

    assert candles_mod.cache_stats(now=NOW) == {
        "files": 4,
        "bytes": expected_bytes,
        "oldest_age_seconds": 100,
        "newest_age_seconds": 10,
    }


def test_cache_stats_empty_cache(cache_dir):
    assert candles_mod.cache_stats() == {
        "files": 0,
        "bytes": 0,
        "oldest_age_seconds": None,
        "newest_age_seconds": None,
    }
