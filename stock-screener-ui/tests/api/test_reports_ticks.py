"""1-second tick tape: blast timestamps are stamped in IST, never the host zone.

The desk clock is IST. ``/nifty/spot-blasts`` used to convert the stored epoch
with ``datetime.fromtimestamp(...).astimezone()`` (the runner's local zone), so
on a UTC host every clock shifted by 5h30m. These tests pin the host to UTC and
assert the IST stamp anyway.
"""

from __future__ import annotations

import json
import os
import time

import pytest

from api.reports_api import ticks

pytestmark = pytest.mark.unit

DATE = "2026-10-26"
ROWS = [
    {"t": f"{DATE}T12:28:00+05:30", "spot": 22590.0},
    {"t": f"{DATE}T12:28:05+05:30", "spot": 22595.0},
    {"t": f"{DATE}T12:28:10+05:30", "spot": 22605.0},
    # Same run, 5 s later — collapses into the same 30 s bucket.
    {"t": f"{DATE}T12:28:15+05:30", "spot": 22607.0},
]


@pytest.fixture()
def tick_dir(tmp_path, monkeypatch):
    saved_tail = dict(ticks._TAIL)
    monkeypatch.setattr(ticks, "_dir", lambda: tmp_path)
    ticks._TAIL.clear()
    yield tmp_path
    ticks._TAIL.clear()
    ticks._TAIL.update(saved_tail)


@pytest.fixture()
def utc_host():
    """Force the process's local zone to UTC (CI's zone) for one test."""
    previous = os.environ.get("TZ")
    os.environ["TZ"] = "UTC"
    time.tzset()
    try:
        yield
    finally:
        if previous is None:
            os.environ.pop("TZ", None)
        else:
            os.environ["TZ"] = previous
        time.tzset()


def _write_ticks(tmp_path, rows):
    path = tmp_path / f"{DATE}.jsonl"
    path.write_text("\n".join(json.dumps(row) for row in rows) + "\n")
    return path


def test_spot_blast_stamps_are_ist_even_on_a_utc_host(tick_dir, utc_host):
    _write_ticks(tick_dir, ROWS)

    out = ticks.get_spot_blasts(date=DATE, window=10, min_pts=8, lookback_min=5)

    assert out["count"] == 1
    # The largest displacement in the 30 s bucket is the 12:28:10 blast; its
    # stamp must render as IST (+05:30), not as the UTC host's 06:58:10.
    assert out["blasts"][0]["t"] == f"{DATE}T12:28:10+05:30"


def test_nifty_blasts_spot_rows_are_ist_on_a_utc_host(tick_dir, utc_host):
    _write_ticks(tick_dir, ROWS)

    out = ticks.get_nifty_blasts(date=DATE, lookback_min=30, limit=200)

    spot = [b for b in out["blasts"] if b["kind"] == "spot"]
    assert spot
    assert all(str(b["t"]).endswith("+05:30") for b in spot)


def test_spot_blasts_empty_day_keeps_the_response_shape(tick_dir):
    out = ticks.get_spot_blasts(date="2026-01-01", window=10, min_pts=8, lookback_min=5)

    assert out == {
        "date": "2026-01-01",
        "window_sec": 10,
        "min_pts": 8.0,
        "count": 0,
        "blasts": [],
    }
