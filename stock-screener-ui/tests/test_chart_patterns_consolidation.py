"""Consolidation detector + store/API filter tests.

Synthetic OHLCV plus real 1D frames from the tracked Upstox CSVs (no mocks or
network). Covers:

* a tight long base is detected as ``consolidation`` with ``base_days >= 90``,
  a small ``range_pct`` and flat box lines that bound every candle;
* strong / moderate monotonic trends are rejected;
* long geometry (neutral): target above, stop below ``breakout_level``;
* the 3 new fields round-trip through the store and ``min_base_days`` /
  ``max_range_pct`` filters narrow results.
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd
import pytest
from sqlalchemy.orm import sessionmaker

from chart_patterns import features as F
from chart_patterns import store
from chart_patterns.detectors.common import make_hit
from chart_patterns.detectors.consolidation import detect_consolidation
from tests.helpers.chart_frames import INDEX as _INDEX, frame

pytestmark = pytest.mark.unit

_FIXTURES = Path(__file__).resolve().parent / "fixtures"
_REPORTS = Path(__file__).resolve().parents[1] / "reports"


def base_frame(n: int = 140, level: float = 100.0, half: float = 2.0) -> pd.DataFrame:
    """A long tight base: ``n`` bars oscillating in a ``2*half`` box at ``level``."""
    i = np.arange(n)
    close = level + half * np.sin(i * 2.0 * np.pi / 20.0)
    return frame(close)


def _detect(df, ctx=None):
    return detect_consolidation(F.normalize_ohlcv(df), ctx or {})


def _load_candles(name: str) -> pd.DataFrame:
    """Candle payload (``{"candles": [{t,o,h,l,c,v}]}``) as an OHLCV frame."""
    payload = json.loads((_FIXTURES / name).read_text())
    rows = payload["candles"]
    df = pd.DataFrame(
        {
            "open": [r["o"] for r in rows],
            "high": [r["h"] for r in rows],
            "low": [r["l"] for r in rows],
            "close": [r["c"] for r in rows],
            "volume": [r.get("v", 0.0) for r in rows],
        },
        index=pd.to_datetime([r["t"] for r in rows], utc=True),
    )
    return df[~df.index.duplicated(keep="last")].sort_index()




def test_tight_long_base_is_detected():
    hits = _detect(base_frame())
    assert hits, "a tight 120+ bar base must be detected"
    hit = hits[0]
    assert hit.pattern_id == "consolidation"
    assert hit.family == "continuation"
    assert hit.direction == "neutral"
    assert hit.base_days >= 90, f"expected a long base, got {hit.base_days}"
    assert 0 < hit.range_pct <= 20.0
    assert 15.0 <= hit.range_pos <= 85.0
    assert hit.notes.startswith("consolidation ")


def test_box_lines_bound_price_and_match_levels():
    df = F.normalize_ohlcv(base_frame())
    hit = _detect(df)[0]
    upper, lower = hit.trendlines[0], hit.trendlines[1]
    hi = float(df["high"].max())
    lo = float(df["low"].min())
    assert upper[0]["price"] == pytest.approx(hi, abs=1e-3)
    assert upper[1]["price"] == pytest.approx(hi, abs=1e-3)
    assert lower[0]["price"] == pytest.approx(lo, abs=1e-3)
    assert hit.breakout_level == pytest.approx(hi, abs=1e-3)
    # box lines are flat and bound every candle over the base
    assert len(hit.trendlines) == 2
    for _, row in df.iterrows():
        assert row["high"] <= upper[0]["price"] + 1e-6
        assert row["low"] >= lower[0]["price"] - 1e-6


def test_neutral_long_geometry_sides():
    hit = _detect(base_frame())[0]
    assert hit.direction == "neutral"
    assert hit.target > hit.breakout_level, "measured-move target must be above the box"
    assert hit.stop < hit.breakout_level, "stop must sit below the breakout"
    assert (hit.breakout_level - hit.stop) > 0
    assert hit.rr > 0


def test_emits_at_most_one_hit_per_symbol():
    hits = _detect(base_frame())
    assert len(hits) == 1




def base_then_breakdown_frame() -> pd.DataFrame:
    """A long base (95..105) followed by a 6-bar breakdown to ~88."""
    i = np.arange(120)
    base = 100.0 + 5.0 * np.sin(i * 2.0 * np.pi / 24.0)
    drop = np.array([100.0, 96.0, 92.0, 90.0, 88.0, 91.0])
    return frame(np.concatenate([base, drop]))


def test_breakdown_leg_does_not_drag_the_box_low():
    df = F.normalize_ohlcv(base_then_breakdown_frame())
    hits = _detect(df)
    assert hits, "the base before the breakdown must still be detected"
    hit = hits[0]
    lower = hit.trendlines[1][0]["price"]
    upper = hit.trendlines[0][0]["price"]
    # Box edges sit on the base (95..105), not on the breakdown low (~87.5).
    assert lower == pytest.approx(94.5, abs=1e-3)
    assert upper == pytest.approx(105.5, abs=1e-3)
    assert lower > float(df["low"].min()), "box low must exclude the breakdown leg"
    assert hit.breakout_level == pytest.approx(upper, abs=1e-3)
    # The box ends at the break, not at the last (post-breakdown) bar.
    assert hit.bars_ago > 0
    assert hit.end_date != df.index[-1].strftime("%Y-%m-%d")


def base_then_breakout_frame() -> pd.DataFrame:
    """A long oscillating base (95..105) followed by a single breakout bar to 108."""
    i = np.arange(120)
    base = 100.0 + 5.0 * np.sin(i * 2.0 * np.pi / 24.0)
    return frame(np.concatenate([base, [108.0]]))


def test_breakout_of_a_long_base_is_detected():
    """A fresh breakout must not hide the base it broke out of.

    Regression: validating the raw window (which includes the breakout bar)
    rejected every same-day breakout because the last close sits at the top of
    the range (``range_pos`` > 85) and the breakout bar inflates the range.
    """
    df = F.normalize_ohlcv(base_then_breakout_frame())
    hits = _detect(df)
    assert hits, "a long base followed by a breakout must still be detected"
    hit = hits[0]
    assert hit.base_days >= 90, f"expected a long base, got {hit.base_days}"
    # Status is the causal verdict at the base end: the breakout bar is after
    # it, so the base reads as armed/forming, not yet confirmed.
    assert hit.status == "forming"
    assert hit.bars_ago >= 1, "the breakout bar is excluded from the base"
    # ``range_pos`` describes the *base* (mid-box), not the breakout close.
    assert 15.0 <= hit.range_pos <= 85.0
    # Box edges still sit on the base, not on the breakout bar.
    assert hit.trendlines[0][0]["price"] == pytest.approx(105.5, abs=1e-3)
    assert hit.trendlines[1][0]["price"] == pytest.approx(94.5, abs=1e-3)


def test_monotonic_trend_with_single_breakout_bar_is_still_rejected():
    """A steady uptrend must not be relabelled a base just because its last bar
    is beyond the prior range — it has no two-sided oscillation."""
    closes = np.concatenate([np.linspace(100, 112, 160), [113.0]])
    assert _detect(frame(closes)) == []


def test_long_base_with_close_near_top_is_detected():
    """A long base whose close sits near the top (pos > 85, no breakout yet)
    is still a base — the breakout candidates.

    Regression: the old ``POS_MIN..POS_MAX`` no-breakout guard hid these
    (e.g. a 128d base reported as a 42d one). Both branches now use the
    oscillation discriminator (``_is_range_bound``) instead.
    """
    df = base_frame(140)
    hi = float(df["high"].max())
    df.iloc[-1, df.columns.get_loc("close")] = hi - 0.05
    hits = _detect(df)
    assert hits, "a long base with its close near the top must be detected"
    assert hits[0].range_pos > 85.0




@pytest.mark.parametrize(
    "closes",
    [
        np.linspace(100, 220, 260),  # strong uptrend
        np.linspace(220, 100, 260),  # strong downtrend
        np.linspace(100, 118, 180),  # moderate uptrend (~16% drift)
        np.full(160, 100.0),         # dead-flat line (not a genuine base)
    ],
)
def test_trends_and_flat_lines_are_rejected(closes):
    assert _detect(frame(closes)) == []


def test_gradual_uptrend_with_stale_low_is_rejected():
    """A slow drift under the near-flat threshold whose low is only at the
    start is a trend, not a base: the oscillation check must require the box
    edges to be retested in the second half (regression: KOTAKBANK 1D,
    Apr-Oct 2026 — ~+9% drift with a low last touched months before the end)."""
    i = np.arange(200)
    closes = 100.0 + 0.6 * np.sin(i * 2.0 * np.pi / 20.0) + np.linspace(0.0, 8.0, len(i))
    assert _detect(frame(closes)) == []


def test_v_shape_decline_then_rally_is_rejected():
    """A decline to a low then a rally to the box top (a reversal) is not a
    base: one half never touches the opposite edge (regression: DRREDDY 1D,
    Aug-Oct 2026 — low sat at the midpoint, both edges "touched" once)."""
    closes = np.concatenate([np.linspace(100.0, 88.0, 32), np.linspace(88.0, 108.0, 32)])
    assert _detect(frame(closes)) == []


def test_sensex_1d_swing_fixture_is_rejected():
    """The 367-calendar-day / 250-bar SENSEX 1D window is an 18.6% V-swing.

    It passed the old OLS-only flatness gate (the down and up legs cancel),
    one touch per edge per half, and the 20% range cap. It must not be a
    consolidation: the path constraint, the alternation check (its edge
    sequence alternates only twice) and the 1D index range cap each reject it.
    """
    df = _load_candles("sensex_1d_candles.json")
    assert len(df) == 495
    assert _detect(df) == []
    assert _detect(df, {"symbol": "SENSEX", "timeframe": "1D"}) == []


def _load_upstox_daily(relpath: str, end: int) -> pd.DataFrame:
    """A real 1D frame from the tracked Upstox daily CSV, truncated at ``end``."""
    path = _REPORTS / relpath
    if not path.exists():  # the CSVs are tracked, but never hard-fail on data
        pytest.skip(f"missing real 1D data: {path}")
    df = pd.read_csv(path, parse_dates=["datetime"]).set_index("datetime")
    return F.normalize_ohlcv(df[["open", "high", "low", "close", "volume"]]).iloc[: end + 1]


@pytest.mark.parametrize(
    "symbol,relpath,end,expected_start,min_base_days",
    [
        # Multi-week sideways ranges on real 1D history. The old per-edge-per-
        # half gate (2 touches per edge per half) rejected all three; the
        # alternation rule recovers them at 8.0%, 7.5% and 3.1% box ranges.
        (
            "POWERGRID",
            "position_probability/POWERGRID/POWERGRID_daily_upstox.csv",
            1291,
            "2025-05-15",
            80,
        ),
        (
            "IRFC",
            "position_probability/IRFC/IRFC_daily_upstox.csv",
            605,
            "2023-05-30",
            40,
        ),
        (
            "NIFTY",
            "position_probability/POWERGRID/NIFTY_daily_upstox.csv",
            669,
            "2022-12-22",
            30,
        ),
    ],
)
def test_real_1d_base_is_detected(
    symbol, relpath, end, expected_start, min_base_days
):
    """Real 1D bases must be detected, not just synthetic sine waves.

    Recall before/after (path-passing boxes that cleared the touch gate, every
    3rd bar of history): POWERGRID 4/818 -> 61/818, IRFC 33/599 -> 70/599,
    NIFTY 2/2216 -> 86/2216. The SENSEX fixture and the V-shape stay at zero.
    """
    df = _load_upstox_daily(relpath, end)
    hits = _detect(df, {"symbol": symbol, "timeframe": "1D"})
    assert hits, f"expected a base on {symbol} at bar {end}"
    hit = hits[0]
    assert hit.pattern_id == "consolidation"
    assert hit.start_date == expected_start
    assert hit.base_days >= min_base_days
    assert 0 < hit.range_pct <= 20.0
    assert 0.0 <= hit.range_pos <= 100.0


def test_v_swing_path_is_not_a_base():
    """A single deep drawdown held across the window is a round trip, not a base."""
    from chart_patterns.detectors.consolidation import _path_is_base

    v = np.concatenate([np.linspace(110.0, 90.0, 120), np.linspace(90.0, 108.0, 110)])
    assert not _path_is_base(v, 110.0, 90.0)
    i = np.arange(250)
    oscillating = 100.0 + 4.0 * np.sin(i * 2.0 * np.pi / 20.0)
    assert _path_is_base(oscillating, 104.0, 96.0)


def test_touches_require_both_edges_in_both_halves_and_alternation():
    """Edge touches in both halves are required; the V ordering is not a range."""
    from chart_patterns.detectors.consolidation import _range_bound_swings

    two_each = (
        [(5, 105.0), (25, 105.0), (55, 105.0), (75, 105.0)],
        [(10, 95.0), (30, 95.0), (60, 95.0), (80, 95.0)],
    )
    assert _range_bound_swings(*two_each, 0, 100, 105.0, 95.0, 1.0)
    # One retest per edge per half is enough when it oscillates: a real base
    # rarely gives two per edge per half (the old gate rejected nearly all).
    one_each = (
        [(5, 105.0), (55, 105.0)],
        [(30, 95.0), (80, 95.0)],
    )
    assert _range_bound_swings(*one_each, 0, 100, 105.0, 95.0, 1.0)
    # A V (high, low at the midpoint, high) touches both edges in both halves
    # but only alternates twice: decline then rally, not a range.
    v_shape = (
        [(5, 105.0), (80, 105.0)],
        [(50, 95.0)],
    )
    assert not _range_bound_swings(*v_shape, 0, 100, 105.0, 95.0, 1.0)
    # One edge only in the first half is a trend, not a base.
    trend = (
        [(5, 105.0), (55, 105.0), (75, 105.0)],
        [(80, 95.0)],
    )
    assert not _range_bound_swings(*trend, 0, 100, 105.0, 95.0, 1.0)


@pytest.mark.parametrize(
    "symbol,detected",
    [
        ("RELIANCE", True),  # stock: the wider RANGE_MAX applies
        ("SENSEX", False),   # 1D index: capped at INDEX_RANGE_MAX
        (None, True),        # no symbol context keeps the stock default
    ],
)
def test_index_range_cap_is_symbol_aware(symbol, detected):
    """A ~14% box is a stock base but a year-long trend on a 1D index."""
    ctx = {} if symbol is None else {"symbol": symbol, "timeframe": "1D"}
    assert bool(_detect(base_frame(half=6.5), ctx)) is detected


def _base_hit(closes, end_pos: int):
    df = F.normalize_ohlcv(frame(closes))
    return make_hit(
        "consolidation",
        df,
        start_pos=0,
        end_pos=end_pos,
        breakout_level=105.0,
        opposite_extreme=95.0,
        pattern_height=10.0,
        touches=4,
        r2=0.8,
        base_days=100,
    )


@pytest.mark.parametrize(
    "closes,end_pos,expected",
    [
        ([100, 102, 101, 103, 100, 102], 5, "forming"),          # inside the box
        ([100, 102, 101, 103, 100, 106], 5, "confirmed"),        # above the upper edge
        ([100, 102, 101, 103, 100, 94], 5, "failed"),            # below the lower edge
        # Broke out and returned: bars after the base end are not visible to
        # the causal verdict, so at end_pos it is still inside the box.
        ([100, 102, 101, 103, 100, 102, 106, 101], 5, "forming"),
    ],
)
def test_base_hit_status_comes_from_box_position(closes, end_pos, expected):
    """Base hits use the box edges, not PROXIMITY_PCT to the breakout level.

    A close 2% under the box top is *inside* the box (forming), not failed.
    """
    assert _base_hit(closes, end_pos).status == expected




def _hit(symbol: str, base_days: int, range_pct: float, range_pos: float) -> dict:
    return {
        "symbol": symbol,
        "name": symbol,
        "timeframe": "1D",
        "pattern_id": "consolidation",
        "pattern_name": "Consolidation",
        "family": "continuation",
        "direction": "neutral",
        "status": "forming",
        "quality": "fair",
        "confidence": 60.0,
        "start_date": "2026-01-01",
        "end_date": "2026-06-01",
        "start_price": 100.0,
        "end_price": 102.0,
        "breakout_level": 105.0,
        "target": 110.0,
        "stop": 98.0,
        "rr": 2.0,
        "bars_ago": 0,
        "volume_confirmed": False,
        "base_days": base_days,
        "range_pct": range_pct,
        "range_pos": range_pos,
        "trendlines": [[{"t": "2026-01-01", "price": 105.0}, {"t": "2026-06-01", "price": 105.0}]],
        "notes": "synthetic",
    }


@pytest.fixture
def cp_store(test_db_engine):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    store.set_session_factory(factory)
    try:
        yield factory
    finally:
        store.reset_session_factory()


def test_store_round_trips_consolidation_fields(cp_store):
    store.save_job({"job_id": "cpj_cons", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_cons", [_hit("LONG", 180, 12.5, 42.0)])

    items, total, _ = store.query_results({"job_id": "cpj_cons"})
    assert total == 1
    item = items[0]
    assert item["base_days"] == 180
    assert item["range_pct"] == pytest.approx(12.5)
    assert item["range_pos"] == pytest.approx(42.0)


def test_store_min_base_days_filter(cp_store):
    store.save_job({"job_id": "cpj_cons2", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits(
        "cpj_cons2",
        [_hit("SHORTY", 30, 5.0, 50.0), _hit("LONGY", 150, 5.0, 50.0)],
    )

    items, total, _ = store.query_results({"job_id": "cpj_cons2", "min_base_days": 90})
    assert total == 1
    assert items[0]["symbol"] == "LONGY"


def test_store_max_range_pct_filter(cp_store):
    store.save_job({"job_id": "cpj_cons3", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits(
        "cpj_cons3",
        [_hit("TIGHT", 120, 6.0, 50.0), _hit("WIDE", 120, 18.0, 50.0)],
    )

    items, total, summary = store.query_results({"job_id": "cpj_cons3", "max_range_pct": 10.0})
    assert total == 1
    assert items[0]["symbol"] == "TIGHT"
    assert summary["patterns"] == 1


def test_missing_consolidation_metrics_persist_as_null(cp_store):
    store.save_job({"job_id": "cpj_cons4", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    bare = _hit("PLAIN", 0, 0.0, 0.0)
    bare["base_days"] = None
    bare["range_pct"] = None
    bare["range_pos"] = None
    store.save_hits("cpj_cons4", [bare])

    items, _total, _ = store.query_results({"job_id": "cpj_cons4"})
    assert items[0]["base_days"] is None


def test_api_build_filters_includes_consolidation_params():
    from api.chart_patterns import _build_filters

    filters = _build_filters(
        symbol="JSWSTEEL",
        pattern_id="consolidation",
        min_base_days=90,
        max_range_pct=10.0,
    )
    assert filters["symbol"] == "JSWSTEEL"
    assert filters["pattern_id"] == "consolidation"
    assert filters["min_base_days"] == 90
    assert filters["max_range_pct"] == 10.0
