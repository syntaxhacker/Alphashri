"""52W screener candidate shaping and the cold-start skeleton.

The HTTP screener path and bucket re-splitting are covered in
``tests/api/test_screeners.py`` / ``test_screener_approach.py``. This file pins
the candidate drop rules and the skeleton's "do not invent live data" contract.
"""

from __future__ import annotations

from unittest.mock import patch

import pytest

from api.screener_api import screener_52w

pytestmark = pytest.mark.unit

TOUCH = 1.0
MAX_GAP = 5.0


def _candidates(ranges: dict, *, max_gap: float = MAX_GAP, **kwargs) -> list[dict]:
    return screener_52w._build_52w_candidates(
        ranges, TOUCH, max_gap, "52w_high", api=None, **kwargs
    )


def _symbols(rows: list[dict]) -> list[str]:
    return [row["symbol"] for row in rows]


def test_non_positive_high_or_close_is_dropped():
    rows = _candidates(
        {
            "ZERO_HIGH": {"high": 0.0, "low": 1.0, "close": 10.0},
            "ZERO_CLOSE": {"high": 100.0, "low": 1.0, "close": 0.0},
            "OK": {"high": 100.0, "low": 50.0, "close": 95.0},
        }
    )
    assert _symbols(rows) == ["OK"]


def test_high_price_symbol_is_included():
    # The close >= 7000 cap is removed: high-priced names (e.g. BOSCHLTD)
    # are legitimate 52W candidates and must no longer be dropped.
    from trading.week52.config import PRICE_CAP

    rows = _candidates(
        {
            "HUGE": {"high": PRICE_CAP, "low": 100.0, "close": PRICE_CAP},
            "OK": {"high": 100.0, "low": 50.0, "close": 95.0},
        }
    )
    assert _symbols(rows) == ["HUGE", "OK"]


def test_stale_high_is_dropped_not_emitted_as_a_negative_gap():
    rows = _candidates(
        {
            # Price is 10% above the stored high: stale range, impossible gap.
            "STALE": {"high": 100.0, "low": 50.0, "close": 110.0},
            "OK": {"high": 100.0, "low": 50.0, "close": 95.0},
        }
    )
    assert _symbols(rows) == ["OK"]


def test_max_gap_filters_untouched_rows_only():
    ranges = {
        "FAR": {"high": 100.0, "low": 50.0, "close": 80.0},   # gap 20%
        "NEAR": {"high": 100.0, "low": 50.0, "close": 97.0},  # gap 3%
        "TOUCHED": {"high": 100.0, "low": 50.0, "close": 99.5},  # gap 0.5%
    }

    rows = _candidates(ranges, max_gap=MAX_GAP)

    assert _symbols(rows) == ["NEAR", "TOUCHED"]
    touched = next(row for row in rows if row["symbol"] == "TOUCHED")
    assert touched["touched_52w"] is True
    assert touched["to_52w_high"] < TOUCH


def test_days_ago_comes_only_from_the_stored_range():
    rows = _candidates(
        {
            "STORED": {"high": 100.0, "low": 50.0, "close": 95.0, "days_ago": 4},
            "BAD": {"high": 100.0, "low": 50.0, "close": 95.0, "days_ago": "soon"},
            "NONE": {"high": 100.0, "low": 50.0, "close": 95.0},
        }
    )
    by_symbol = {row["symbol"]: row for row in rows}
    assert by_symbol["STORED"]["days_ago"] == 4
    assert by_symbol["BAD"]["days_ago"] is None
    assert by_symbol["NONE"]["days_ago"] is None


def test_price_as_of_is_reported_only_when_known():
    rows = _candidates(
        {
            "KNOWN": {"high": 100.0, "low": 50.0, "close": 95.0},
            "UNKNOWN": {"high": 100.0, "low": 50.0, "close": 95.5},
        },
        price_as_of={"KNOWN": "2026-12-04T16:00:00"},
    )
    by_symbol = {row["symbol"]: row for row in rows}
    assert by_symbol["KNOWN"]["price_as_of"] == "2026-12-04T16:00:00"
    assert "price_as_of" not in by_symbol["UNKNOWN"]
    # A stored close is never labelled a live tick.
    assert by_symbol["KNOWN"]["ltp_fresh"] is False


def test_skeleton_nulls_live_metrics_and_keeps_the_range():
    ranges = {"AAA": {"high": 120.0, "low": 80.0, "close": 100.0, "days_ago": 5}}
    with patch.object(screener_52w, "load_all_52w_ranges", return_value=ranges), \
         patch.object(screener_52w, "_load_range_price_as_of", return_value={}), \
         patch.object(screener_52w, "_enrich_with_touch_history"):
        data = screener_52w.build_52w_skeleton_data(
            profile_filters={"max_52w_gap": 20, "min_volume_m": 1, "min_turnover_cr": 1}
        )

    assert data is not None
    row = (data["approaching"] + data["touched"])[0]
    for key in ("volume_m", "turnover_cr", "rsi", "adx", "day_change"):
        assert row[key] is None
    assert row["low_52w"] == 80.0
    assert row["high_52w"] == 120.0
    assert data["warning"] == screener_52w.SKELETON_WARNING
    assert set(data["pending_filters"]) == {"min_volume_m", "min_turnover_cr"}


def test_skeleton_without_a_snapshot_is_none_not_an_empty_screener():
    with patch.object(screener_52w, "load_all_52w_ranges", return_value={}):
        assert screener_52w.build_52w_skeleton_data() is None


def test_pending_filters_are_empty_when_the_volume_gates_are_off():
    assert screener_52w._pending_skeleton_filters(
        {"min_volume_m": 0, "min_turnover_cr": 0}
    ) == []
