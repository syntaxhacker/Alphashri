"""Focused tests for the harmonic family (ABCD, Gartley, Bat, Butterfly, Crab).

Synthetic frames are zigzags through exact Fibonacci-ratio pivots, so the
detectors' ratio bands are exercised at their centers (and, for the
rejection cases, clearly outside them).
"""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from chart_patterns import features as F
from chart_patterns.detectors import harmonics
from chart_patterns.detectors.common import DETECTORS

pytestmark = pytest.mark.unit

_INDEX = pd.date_range("2024-01-01", periods=500, freq="D", tz="UTC")


def zigzag_frame(points, bars_per_leg=18):
    """Interpolated OHLCV through (index, price) pivot anchors."""
    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    n = xs[-1] + 1
    closes = np.interp(np.arange(n), xs, ys)
    opens = np.concatenate([[closes[0]], closes[:-1]])
    highs = np.maximum(opens, closes) * 1.004
    lows = np.minimum(opens, closes) * 0.996
    df = pd.DataFrame(
        {
            "open": opens,
            "high": highs,
            "low": lows,
            "close": closes,
            "volume": np.full(n, 1000.0),
        },
        index=_INDEX[:n],
    )
    return F.normalize_ohlcv(df)


def anchors(prices, bars_per_leg=18):
    return [(i * bars_per_leg, p) for i, p in enumerate(prices)]


def _hits(fn, prices):
    df = zigzag_frame(anchors(prices))
    return fn(df, {}) or []


# Bullish XABCD anchors (X low -> A high -> B low -> C high -> D low).
GARTLEY_UP = [100.0, 200.0, 138.2, 169.1, 121.4]   # B/XA .618, C/AB .5, D/XA .786
BAT_UP = [100.0, 200.0, 156.0, 178.0, 111.4]       # B/XA .44, C/AB .5, D/XA .886
BUTTERFLY_UP = [100.0, 200.0, 121.4, 160.7, 73.0]  # B/XA .786, C/AB .5, D/XA 1.27
CRAB_UP = [100.0, 200.0, 150.0, 175.0, 38.2]       # B/XA .5, C/AB .5, D/XA 1.618
ABCD_UP = [200.0, 140.0, 176.0, 116.0]             # BC/AB .6, CD/AB 1.0


def _mirror(prices, base=200.0):
    return [2 * base - p for p in prices] if False else [300.0 - p for p in prices]


@pytest.mark.parametrize(
    "fn,prices",
    [
        (harmonics.detect_gartley, GARTLEY_UP),
        (harmonics.detect_bat, BAT_UP),
        (harmonics.detect_butterfly, BUTTERFLY_UP),
        (harmonics.detect_crab, CRAB_UP),
    ],
)
def test_xabcd_bullish_complete(fn, prices):
    hits = _hits(fn, prices)
    assert len(hits) == 1
    hit = hits[0]
    assert hit.direction == "bullish"
    assert hit.status == "confirmed"
    assert len(hit.pivots) == 5
    # Pivots are X,A,B,C,D in order with alternating kinds.
    assert [p["kind"] for p in hit.pivots] == ["low", "high", "low", "high", "low"]
    assert hit.pivots[0]["price"] == pytest.approx(prices[0], rel=0.02)
    assert hit.pivots[-1]["price"] == pytest.approx(prices[-1], rel=0.02)
    # Target is B; stop sits beyond D on the protective side.
    assert hit.target == pytest.approx(hit.pivots[2]["price"], rel=0.01)
    assert hit.stop < hit.pivots[-1]["price"]


@pytest.mark.parametrize(
    "fn,prices",
    [
        (harmonics.detect_gartley, _mirror(GARTLEY_UP)),
        (harmonics.detect_butterfly, _mirror(BUTTERFLY_UP)),
    ],
)
def test_xabcd_bearish_complete(fn, prices):
    hits = _hits(fn, prices)
    assert len(hits) == 1
    hit = hits[0]
    assert hit.direction == "bearish"
    assert hit.status == "confirmed"
    assert [p["kind"] for p in hit.pivots] == ["high", "low", "high", "low", "high"]
    assert hit.stop > hit.pivots[-1]["price"]


def test_abcd_bullish_complete():
    hits = _hits(harmonics.detect_abcd, ABCD_UP)
    assert len(hits) == 1
    hit = hits[0]
    assert hit.direction == "bullish"
    assert hit.status == "confirmed"
    assert len(hit.pivots) == 4
    assert hit.target == pytest.approx(hit.pivots[1]["price"], rel=0.01)


def test_abcd_bearish_complete():
    hits = _hits(harmonics.detect_abcd, _mirror(ABCD_UP))
    assert len(hits) == 1
    assert hits[0].direction == "bearish"


@pytest.mark.parametrize(
    "fn,prices",
    [
        (harmonics.detect_gartley, GARTLEY_UP),
        (harmonics.detect_abcd, ABCD_UP),
    ],
)
def test_completed_harmonic_survives_reversal_leg_after_d(fn, prices):
    """A confirmed D must stay visible once the reversal leg appends a pivot.

    ``_zigzag`` appends the running extreme as a provisional pivot after every
    confirmed one, so a detector that only inspects the last window shifts past
    the real pattern as soon as the leg off D starts.
    """
    base = fn(zigzag_frame(anchors(prices)), {}) or []
    assert len(base) == 1
    for extension in ([prices[-1] + 28.6], [prices[-1] + 28.6, 110.0]):
        hits = fn(zigzag_frame(anchors(prices + extension)), {}) or []
        assert len(hits) == 1, f"pattern lost after extension {extension}"
        hit = hits[0]
        assert hit.pattern_id == base[0].pattern_id
        assert hit.end_date == base[0].end_date
        assert hit.pivots == base[0].pivots


@pytest.mark.parametrize(
    "fn,prices",
    [
        (harmonics.detect_gartley, GARTLEY_UP),
        (harmonics.detect_abcd, ABCD_UP),
    ],
)
def test_harmonic_levels_are_causal_at_pattern_end(fn, prices):
    """Stop/status/target must not depend on bars after the D pivot."""
    base = fn(zigzag_frame(anchors(prices)), {}) or []
    assert len(base) == 1
    # Rally past D, then fall back below it: the frame-end close is now on the
    # wrong side of D and the frame-end ATR differs from the ATR at D.
    extended = fn(zigzag_frame(anchors(prices + [prices[-1] + 28.6, 110.0])), {})
    assert len(extended) == 1
    a, b = base[0], extended[0]
    assert (a.target, a.stop, a.rr, a.status) == (
        b.target,
        b.stop,
        b.rr,
        b.status,
    )


def test_gartley_rejects_wrong_b_ratio():
    # B/XA = (200-170)/100 = 0.30, outside the Gartley 0.618 ± 0.05 band.
    prices = [100.0, 200.0, 170.0, 185.0, 121.4]
    assert _hits(harmonics.detect_gartley, prices) == []


def test_abcd_rejects_wrong_cd_length():
    # CD = 176-80 = 96 vs AB = 60 -> CD/AB = 1.6, outside ±20%.
    prices = [200.0, 140.0, 176.0, 80.0]
    assert _hits(harmonics.detect_abcd, prices) == []


def test_all_harmonics_registered():
    registered = dict(DETECTORS)
    for pid in ("abcd", "gartley", "bat", "butterfly", "crab"):
        assert pid in registered
