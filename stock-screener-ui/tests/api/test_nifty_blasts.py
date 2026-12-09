"""Fast-move blast feed: full-day lookback + bounded response."""

from __future__ import annotations

import json
import time
from datetime import datetime

import pytest

from api.reports_api import chain10s, ticks

pytestmark = pytest.mark.unit


DATE = "2026-10-26"


@pytest.fixture()
def tmp_dirs(tmp_path, monkeypatch):
    saved_tail = dict(ticks._TAIL)
    saved_last = dict(chain10s.LAST)
    saved_full = dict(chain10s.LAST_FULL)
    saved_recent = list(chain10s.RECENT)
    monkeypatch.setattr(ticks, "_dir", lambda: tmp_path)
    monkeypatch.setattr(chain10s, "_dir", lambda: tmp_path)
    ticks._TAIL.clear()
    chain10s._GAP_SEEN.clear()
    chain10s._last_ok_ts = None
    yield tmp_path
    ticks._TAIL.clear()
    ticks._TAIL.update(saved_tail)
    chain10s.LAST.clear()
    chain10s.LAST.update(saved_last)
    chain10s.LAST_FULL.clear()
    chain10s.LAST_FULL.update(saved_full)
    chain10s.RECENT.clear()
    chain10s.RECENT.extend(saved_recent)
    chain10s._last_ok_ts = None
    chain10s._GAP_SEEN.clear()


def _write_ticks(tmp_path, rows):
    path = tmp_path / f"{DATE}.jsonl"
    path.write_text("\n".join(json.dumps(r) for r in rows) + "\n")
    return path


def test_full_day_lookback_returns_old_blast(tmp_dirs):
    rows = [
        # Old blast cluster at 09:30 (>=15 pts in 10 s).
        {"t": f"{DATE}T09:30:00+05:30", "spot": 22500.0},
        {"t": f"{DATE}T09:30:03+05:30", "spot": 22505.0},
        {"t": f"{DATE}T09:30:06+05:30", "spot": 22520.0},
        # End marker ~5 hours later.
        {"t": f"{DATE}T14:00:00+05:30", "spot": 22520.0},
    ]
    _write_ticks(tmp_dirs, rows)

    out = ticks.get_nifty_blasts(date=DATE, lookback_min=1440, limit=200)
    assert out["date"] == DATE
    assert out["count"] >= 1
    assert any("09:30" in str(b.get("t")) for b in out["blasts"])


def test_short_lookback_excludes_old_blast(tmp_dirs):
    rows = [
        {"t": f"{DATE}T09:30:00+05:30", "spot": 22500.0},
        {"t": f"{DATE}T09:30:03+05:30", "spot": 22505.0},
        {"t": f"{DATE}T09:30:06+05:30", "spot": 22520.0},
        {"t": f"{DATE}T14:00:00+05:30", "spot": 22520.0},
    ]
    _write_ticks(tmp_dirs, rows)

    out = ticks.get_nifty_blasts(date=DATE, lookback_min=30, limit=200)
    assert not any("09:30" in str(b.get("t")) for b in out["blasts"])


def test_default_lookback_stays_five_minutes(tmp_dirs):
    rows = [
        {"t": f"{DATE}T09:30:00+05:30", "spot": 22500.0},
        {"t": f"{DATE}T09:30:03+05:30", "spot": 22505.0},
        {"t": f"{DATE}T09:30:06+05:30", "spot": 22520.0},
        {"t": f"{DATE}T14:00:00+05:30", "spot": 22520.0},
    ]
    _write_ticks(tmp_dirs, rows)

    out = ticks.get_nifty_blasts(date=DATE, limit=200)
    assert not any("09:30" in str(b.get("t")) for b in out["blasts"])


def test_limit_and_dedupe(tmp_dirs):
    rows = [
        {"t": f"{DATE}T12:00:00+05:30", "spot": 22500.0},
        {"t": f"{DATE}T12:00:03+05:30", "spot": 22505.0},
        {"t": f"{DATE}T12:00:06+05:30", "spot": 22520.0},
        # second blast in a later 30 s bucket
        {"t": f"{DATE}T12:05:00+05:30", "spot": 22600.0},
        {"t": f"{DATE}T12:05:03+05:30", "spot": 22605.0},
        {"t": f"{DATE}T12:05:06+05:30", "spot": 22620.0},
        {"t": f"{DATE}T12:10:00+05:30", "spot": 22620.0},
    ]
    _write_ticks(tmp_dirs, rows)

    out = ticks.get_nifty_blasts(date=DATE, lookback_min=1440, limit=1)
    assert out["count"] == 1
    # newest bucket wins under limit
    assert "12:05" in str(out["blasts"][0].get("t"))


def test_empty_date_returns_empty_shape(tmp_dirs):
    out = ticks.get_nifty_blasts(date="2026-01-01", lookback_min=1440, limit=200)
    assert out["date"] == "2026-01-01"
    assert out["count"] == 0
    assert out["blasts"] == []
    assert set(out["thresholds"]) == {"oi_m", "oi_mult", "vol_m", "vol_mult"}


@pytest.mark.parametrize(
    "delta,expected",
    [
        (20.0, "warning"),   # 20 / 15-pt 10s gate = 1.33
        (21.0, "alert"),     # 21 / 15 = exactly 1.4
        (25.0, "alert"),     # 25 / 15 = 1.67
        (30.0, "critical"),  # 30 / 15 = exactly 2
        (40.0, "critical"),  # 40 / 15 = 2.67
    ],
)
def test_spot_blasts_grade_severity_by_ratio(tmp_dirs, delta, expected):
    rows = [
        {"t": f"{DATE}T12:00:00+05:30", "spot": 22500.0},
        {"t": f"{DATE}T12:00:10+05:30", "spot": 22500.0 + delta},
    ]
    _write_ticks(tmp_dirs, rows)

    out = ticks.get_nifty_blasts(date=DATE, lookback_min=30, limit=200)
    spot = [b for b in out["blasts"] if b["kind"] == "spot"]
    assert len(spot) == 1
    assert spot[0]["delta"] == delta
    assert spot[0]["severity"] == expected


def test_full_day_row_count_and_latency(tmp_dirs, capsys):
    rows = [
        {"t": f"{DATE}T09:30:00+05:30", "spot": 22500.0},
        {"t": f"{DATE}T09:30:03+05:30", "spot": 22505.0},
        {"t": f"{DATE}T09:30:06+05:30", "spot": 22520.0},
        {"t": f"{DATE}T14:00:00+05:30", "spot": 22520.0},
    ]
    _write_ticks(tmp_dirs, rows)
    t0 = time.perf_counter()
    out = ticks.get_nifty_blasts(date=DATE, lookback_min=1440, limit=200)
    dt = (time.perf_counter() - t0) * 1000.0
    print(f"\nFULL_DAY blasts={out['count']} rows={len(rows)} latency_ms={dt:.2f}")
    assert out["count"] >= 1
