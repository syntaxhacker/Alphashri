"""Skeleton/full parity when the Redis bulk snapshot lags the LevelBook DB.

Regression for the 2026-12-11 live miss: the first-paint 52W-high skeleton
was built from a bulk snapshot that predated a LevelBook import, so symbols
present (and fresh) in the DB were absent from the skeleton. The bulk key is
a cache and the DB is the source of truth — ``load_all_52w_ranges`` must
overlay DB rows (newer-stamped values and DB-only symbols) on the bulk
instead of returning the bulk wholesale. No network/Redis: ``cache_get`` and
the ranges ``SessionLocal`` are monkeypatched with fakes.
"""

from __future__ import annotations

from datetime import datetime
from unittest.mock import patch

import pytest

from api.screener_api import screener_52w
from trading.week52 import ranges as ranges_mod

pytestmark = pytest.mark.unit

OLD_STAMP = datetime(2026, 12, 9, 18, 0, 0)
NEW_STAMP = datetime(2026, 12, 11, 1, 24, 1)


class _Row:
    def __init__(self, symbol, high, low, close, days_ago, stamp):
        self.symbol = symbol
        self.high_52w = high
        self.low_52w = low
        self.close_52w = close
        self.days_ago_52w = days_ago
        self.computed_at = stamp
        self.updated_at = stamp


class _Query:
    def __init__(self, rows):
        self._rows = rows

    def filter(self, *args, **kwargs):
        return self

    def all(self):
        return self._rows


class _DB:
    def __init__(self, rows):
        self._rows = rows

    def query(self, *args, **kwargs):
        return _Query(self._rows)

    def close(self):
        pass


# Stale bulk as of before the LevelBook import: AAA with pre-import values,
# a bulk-only symbol, and NO row for the DB-only NEWONE.
STALE_BULK = {
    "AAA": {"high": 100.0, "low": 50.0, "close": 80.0, "days_ago": 30,
            "updated_at": OLD_STAMP.isoformat()},
    "OLDONLY": {"high": 10.0, "low": 5.0, "close": 9.0,
                "updated_at": OLD_STAMP.isoformat()},
}

DB_ROWS = [
    # Same symbol, refreshed by the import: new stamp, new high, touched today.
    _Row("AAA", 120.0, 50.0, 118.0, 0, NEW_STAMP),
    # DB-only symbol (inserted by the import after the bulk snapshot).
    _Row("NEWONE", 200.0, 100.0, 199.0, 0, NEW_STAMP),
]


def _patched_loaders():
    return (
        patch("cache.redis_client.cache_get", return_value=STALE_BULK),
        patch.object(ranges_mod, "SessionLocal", return_value=_DB(DB_ROWS)),
    )


def test_load_all_overlays_db_rows_on_stale_bulk():
    cache_patch, db_patch = _patched_loaders()
    with cache_patch, db_patch:
        out = ranges_mod.load_all_52w_ranges()

    # DB-only symbol survives (this is what the skeleton was missing).
    assert out["NEWONE"] == {
        "high": 200.0, "low": 100.0, "close": 199.0, "days_ago": 0,
        "updated_at": NEW_STAMP.isoformat(),
    }
    # Newer DB row wins over the stale bulk entry for the same symbol.
    assert out["AAA"]["high"] == 120.0
    assert out["AAA"]["days_ago"] == 0
    # Bulk-only symbols are retained.
    assert out["OLDONLY"]["high"] == 10.0


def test_skeleton_includes_db_only_touched_symbol():
    cache_patch, db_patch = _patched_loaders()
    with cache_patch, db_patch, patch.object(
        screener_52w, "_load_range_price_as_of", return_value={}
    ), patch.object(screener_52w, "_enrich_with_touch_history", lambda data, screener: None):
        data = screener_52w.build_52w_skeleton_data(profile_filters={"max_52w_gap": 10})

    assert data is not None
    touched = {row["symbol"] for row in data["touched"]}
    assert "NEWONE" in touched
    assert "AAA" in touched
