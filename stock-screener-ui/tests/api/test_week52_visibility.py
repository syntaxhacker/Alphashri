"""52W visibility fixes: price cap, ETFs, touched-by-recency, defaults, 52W low.

Pins the agreed contract for the visibility lane (``_build_52w_candidates``
inclusion rules, touched-by-recency, profile-filter defaults and the
``fetch_52w_low_data`` buckets). The ACE sync quarantine tests live with the
sync fixtures in ``tests/test_sync_refresh_assets.py``
(``TestWeek52Quarantine``) so no in-memory DB setup is duplicated here.
"""

from __future__ import annotations

from unittest.mock import patch

import pytest

from api.screener_api import screener_52w
from api.screener_api.screener_models import PROFILE_META

pytestmark = pytest.mark.unit

TOUCH = 1.0
MAX_GAP = 10.0


def _candidates(ranges: dict, *, screener: str = "52w_high", max_gap: float = MAX_GAP, **kwargs) -> list[dict]:
    return screener_52w._build_52w_candidates(
        ranges, TOUCH, max_gap, screener, api=None, **kwargs
    )


def _symbols(rows: list[dict]) -> list[str]:
    return [row["symbol"] for row in rows]


def _default(profile: str, key: str):
    for entry in PROFILE_META[profile]["filters"]:
        if entry["key"] == key:
            return entry["default"]
    raise AssertionError(f"{profile} has no filter {key!r}")


def test_close_at_or_above_7000_is_included():
    # BOSCHLTD-like: the old close >= 7000 skip hid legitimate 52W-high names.
    rows = _candidates(
        {
            "BOSCHLTD": {"high": 57630.0, "low": 40000.0, "close": 56820.0, "days_ago": 0},
        }
    )
    assert _symbols(rows) == ["BOSCHLTD"]


def test_etf_is_included_for_52w_high(monkeypatch):
    # HEALTHIETF-like: ETF exclusion must not hide the 52w_high bucket.
    monkeypatch.delenv("SCREENER_EXCLUDE_ETFS", raising=False)
    rows = _candidates(
        {
            "HEALTHIETF": {"high": 42.0, "low": 30.0, "close": 41.0},
            "OK": {"high": 100.0, "low": 50.0, "close": 95.0},
        }
    )
    assert "HEALTHIETF" in _symbols(rows)
    assert "OK" in _symbols(rows)


def test_days_ago_zero_is_touched_even_beyond_touch_gap():
    rows = _candidates(
        {
            # gap 8% >> 1% touch band, but touched today (days_ago == 0).
            "RECENT": {"high": 1000.0, "low": 500.0, "close": 920.0, "days_ago": 0},
            "STALE": {"high": 1000.0, "low": 500.0, "close": 920.0, "days_ago": 30},
        }
    )
    by_symbol = {row["symbol"]: row for row in rows}
    assert by_symbol["RECENT"]["touched_52w"] is True
    assert by_symbol["STALE"]["touched_52w"] is False


def test_profile_filter_defaults_are_widened():
    assert _default("52w_high", "max_52w_gap") == 10
    assert _default("52w_high", "min_turnover_cr") == 0
    assert _default("touched_52w_high", "min_turnover_cr") == 0


def test_fetch_52w_low_data_buckets_by_recency_and_distance():
    ranges = {
        # NILASPACES-like: 13.36% above the low, but the low was touched today.
        "NILASPACES": {"high": 20.0, "low": 7.26, "close": 8.23, "low_days_ago": 0},
        # Near the low, but not touched recently.
        "NEARLOW": {"high": 150.0, "low": 100.0, "close": 103.0, "low_days_ago": 30},
    }
    with patch.object(
        screener_52w, "load_all_52w_ranges", return_value=ranges
    ), patch.object(screener_52w, "_load_low_days_ago", return_value={}):
        data = screener_52w.fetch_52w_low_data(provider="other")

    assert _symbols(data["touched"]) == ["NILASPACES"]
    assert _symbols(data["approaching"]) == ["NEARLOW"]
    touched = data["touched"][0]
    assert touched["touched_52w"] is True
    assert touched["from_52w_low_pct"] == pytest.approx(13.36, abs=0.01)
    assert touched["days_ago"] == 0
