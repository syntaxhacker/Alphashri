"""Rolling 52W band-conversion panel: hand-computed fixtures (C5/C6 anchors).

Tiny-config fixtures (prior window 2, horizon 2) make every stock-day's
outcome computable by hand; the production defaults are the frozen C5/C6
definitions (prior-252 strictly-before, >=260 prior bars, 20-session
horizon, trailing-252 outcome-complete window, n>=500/symbols>=30 gates).
The real-cache anchor test is ``slow`` (skipped when the pinned lb500 cache
is absent, as in CI) and points at the cache via ``WEEK52_BAND_CACHE_DIR``.
"""

from __future__ import annotations

import os
from datetime import date, timedelta
from pathlib import Path

import pytest

from trading.week52.bands import (
    BANDS,
    BandConfig,
    build_panel_payload,
    clean_bars,
    iter_stock_day_rows,
    screen_universe,
)

pytestmark = pytest.mark.unit

ROOT = Path(__file__).resolve().parents[1]

_TEST_CONFIG = BandConfig(
    prior_window=2,
    min_prior_bars=2,
    horizon=2,
    panel_window_sessions=3,
    min_window_sessions=1,
    min_universe_symbols=1,
    min_publish_n=1,
    min_publish_symbols=1,
    crash_short_sessions=2,
    crash_long_sessions=4,
    crash_min_n=1,
)


def _dates(count: int, start: date = date(2026, 1, 1)) -> list[str]:
    return [(start + timedelta(days=i)).isoformat() for i in range(count)]


def _flat_series(dates, close_overrides=None):
    closes = [100.0] * len(dates)
    for idx, value in (close_overrides or {}).items():
        closes[idx] = value
    return dates, [100.0] * len(dates), closes


def _anchor_universe(dates):
    """Three symbols, each with exactly one eligible stock-day (index 2).

    AAA: dist 1% (0-2 band), touches day 1, never closes through, then falls.
    BBB: dist 4% (2-5 band), no touch, no fall.
    CCC: dist 7% (5-10 band), touches on day 2, no fall.
    """
    return {
        "AAA": (
            dates,
            [100.0, 100.0, 100.0, 101.0, 100.0],
            [100.0, 100.0, 99.0, 100.0, 88.0],
        ),
        "BBB": (
            dates,
            [100.0, 100.0, 100.0, 99.0, 99.0],
            [100.0, 100.0, 96.0, 97.0, 97.0],
        ),
        "CCC": (
            dates,
            [100.0, 100.0, 100.0, 99.0, 101.0],
            [100.0, 100.0, 93.0, 92.0, 94.0],
        ),
    }


def test_stock_day_row_outcomes_are_exact():
    dates = _dates(5)
    highs = [100.0, 100.0, 100.0, 101.0, 100.0]
    closes = [100.0, 100.0, 99.0, 100.0, 88.0]
    rows = list(iter_stock_day_rows("AAA", dates, highs, closes, {}, _TEST_CONFIG))

    assert len(rows) == 1
    row = rows[0]
    assert row["date"] == dates[2]
    assert row["band_id"] == "0-2"
    assert row["dist_pct"] == pytest.approx(1.0)
    assert row["touch"] is True
    assert row["close_through"] is False
    assert row["fall10"] is True  # 88 <= 0.90 * 99
    assert row["days_to_touch"] == 1
    assert row["crash"] is False


def test_panel_matches_hand_computed_band_stats():
    dates = _dates(5)
    payload = build_panel_payload(
        _anchor_universe(dates),
        dates,
        [100.0] * 5,
        config=_TEST_CONFIG,
        generated_at="2026-01-05T18:30:00+05:30",
    )

    assert payload["available"] is True
    assert payload["asOfCache"] == dates[4]
    # Outcome-complete end is horizon (2) sessions before cache-last.
    assert payload["asOfOutcomesComplete"] == dates[2]
    assert payload["window"] == {"sessions": 3, "from": dates[0], "to": dates[2]}
    assert payload["universe"]["stockDays"] == 3
    assert [b["id"] for b in payload["bands"]] == [b[0] for b in BANDS]

    by_id = {b["id"]: b for b in payload["bands"]}
    top = by_id["0-2"]
    assert (top["published"], top["n"], top["symbols"]) == (True, 1, 1)
    assert top["touchPct"] == 100.0
    assert top["closeThroughPct"] == 0.0
    assert top["fall10Pct"] == 100.0
    assert top["medianDaysToTouch"] == 1

    mid = by_id["2-5"]
    assert mid["touchPct"] == 0.0
    assert mid["fall10Pct"] == 0.0
    assert mid["medianDaysToTouch"] is None

    wider = by_id["5-10"]
    assert wider["touchPct"] == 100.0
    assert wider["medianDaysToTouch"] == 2
    assert wider["fall10Pct"] == 0.0


def test_publish_gate_suppresses_rates_but_keeps_the_band():
    dates = _dates(5)
    config = BandConfig(**{**_TEST_CONFIG.__dict__, "min_publish_n": 2})
    payload = build_panel_payload(
        _anchor_universe(dates), dates, [100.0] * 5, config=config, generated_at="x"
    )

    assert len(payload["bands"]) == 5  # gated bands are never silently omitted
    for band in payload["bands"]:
        assert band["published"] is False
        assert band["reason"] == "insufficient_n"
        assert band["touchPct"] is None
        assert band["closeThroughPct"] is None
        assert band["fall10Pct"] is None
        assert band["medianDaysToTouch"] is None
    assert {b["id"]: b["n"] for b in payload["bands"]}["0-2"] == 1


def test_already_tipped_stock_day_is_excluded():
    dates = _dates(5)
    # Close above the prior high on the only eligible day: already tipped.
    closes = [100.0, 100.0, 101.0, 100.0, 100.0]
    rows = list(
        iter_stock_day_rows("EEE", dates, [100.0] * 5, closes, {}, _TEST_CONFIG)
    )
    assert rows == []


def test_corporate_action_break_drops_whole_symbol():
    dates = _dates(5)
    universe = _anchor_universe(dates)
    universe["DDD"] = (
        dates,
        [100.0] * 5,
        [100.0, 100.0, 150.0, 150.0, 150.0],  # |log(1.5)| > 0.40
    )
    kept, counts = screen_universe(universe, dates, _TEST_CONFIG)

    assert "DDD" not in kept
    assert counts["excluded_ca"] == 1
    assert set(kept) == {"AAA", "BBB", "CCC"}


def test_stale_symbol_is_excluded_against_modal_last_session():
    dates = _dates(16)
    universe = {
        symbol: _flat_series(dates[:11]) for symbol in ("AAA", "BBB", "CCC")
    }
    universe["STALE"] = _flat_series(dates[:3])
    kept, counts = screen_universe(universe, dates, _TEST_CONFIG)

    assert "STALE" not in kept
    assert counts["excluded_stale"] == 1
    assert set(kept) == {"AAA", "BBB", "CCC"}


def test_clean_bars_drops_invalid_rows_and_sorts():
    dates, highs, closes, dropped = clean_bars(
        ["2026-01-02", "2026-01-01", "2026-01-03"],
        [10.0, 10.0, float("nan")],
        [10.0, 10.0, 10.0],
    )
    assert dates == ["2026-01-01", "2026-01-02"]
    assert dropped == 1


def test_crash_tier_fall10_split_uses_design_flag():
    dates = _dates(10)
    config = BandConfig(
        **{**_TEST_CONFIG.__dict__, "panel_window_sessions": 4}
    )
    # Index drops 10% at d6 and stays there: ret2(d6)=ret2(d7)=-10 (both
    # measured off the pre-drop closes), ret4(d6..d9)=-10. Trailing-window
    # (d4..d7) ret2 values are [0, 0, -10, -10], so the Q1 cut is -10.0 and
    # d6/d7 are crash-flagged.
    index_closes = [100.0] * 6 + [90.0] * 4
    # Both symbols sit exactly at their prior high (0-2 band) every day, then
    # close 20% lower on d8/d9: fall10 fires for T=d6 and T=d7 only.
    closes = [100.0] * 8 + [80.0, 80.0]
    universe = {
        symbol: (dates, [100.0] * 10, closes) for symbol in ("S1", "S2")
    }
    payload = build_panel_payload(
        universe, dates, index_closes, config=config, generated_at="x"
    )

    assert payload["available"] is True
    assert payload["crashTier"]["q1CutoffPct"] == -10.0
    crash_band = payload["crashTier"]["bands"]["0-2"]
    assert crash_band == {"fall10Pct": 100.0, "n": 4, "published": True}
    assert payload["crashTier"]["near5"]["fall10Pct"] == 100.0
    assert payload["crashTier"]["near5"]["n"] == 4
    # Trailing window rows d4..d7: fall10 only for d6/d7 -> 4 of 8.
    top = {b["id"]: b for b in payload["bands"]}["0-2"]
    assert top["n"] == 8
    assert top["fall10Pct"] == 50.0
    assert top["crashFall10Pct"] == 100.0
    # At d9 ret2=0 but ret4 is still -10% (100 -> 90), so the current flag is on.
    assert payload["regime"]["crashNow"] is True
    assert payload["regime"]["ret60Pct"] == -10.0


def test_no_cache_and_short_history_are_honest_unavailable():
    empty = build_panel_payload({}, [], [], generated_at="x")
    assert empty["available"] is False
    assert empty["reason"] == "no_cache"
    assert len(empty["bands"]) == 5
    assert all(b["published"] is False for b in empty["bands"])

    dates = _dates(5)
    short = build_panel_payload(
        _anchor_universe(dates), dates, [100.0] * 5, generated_at="x"
    )
    assert short["available"] is False
    assert short["reason"] == "insufficient_history"


@pytest.mark.slow
def test_real_cache_panel_reproduces_validation_anchors():
    """Integration anchor: trailing-252 touch rates within 2pp of the
    DESIGN-validation values (89.6 / 71.1 / 44.9) on the pinned lb500 cache.
    Skipped when the cache is absent (CI) -- point WEEK52_BAND_CACHE_DIR at
    ``experiments/data/pattern_cache/candles/1D`` to run it locally."""
    cache_dir = Path(
        os.environ.get(
            "WEEK52_BAND_CACHE_DIR",
            str(ROOT / "experiments" / "data" / "pattern_cache" / "candles" / "1D"),
        )
    )
    if not cache_dir.is_dir() or len(list(cache_dir.glob("*.lb500.v3.pkl"))) < 100:
        pytest.skip("pinned lb500 cache absent")

    from scripts.compute_band_labels import load_cache

    series, index_dates, index_closes = load_cache(cache_dir)
    payload = build_panel_payload(
        series, index_dates, index_closes, generated_at="2026-12-14T00:00:00+05:30"
    )

    assert payload["available"] is True
    assert payload["asOfOutcomesComplete"] < payload["asOfCache"]
    by_id = {b["id"]: b for b in payload["bands"]}
    for band_id in ("0-2", "2-5", "5-10", "10-20", "20-35"):
        assert by_id[band_id]["published"] is True, band_id
    assert by_id["0-2"]["touchPct"] == pytest.approx(89.6, abs=2.0)
    assert by_id["2-5"]["touchPct"] == pytest.approx(71.1, abs=2.0)
    assert by_id["5-10"]["touchPct"] == pytest.approx(44.9, abs=2.0)
