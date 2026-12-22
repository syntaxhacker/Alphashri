"""Frozen oracle for the per-frame ``envelope_line`` memo.

Detectors ask for the same envelope many times inside one ``detect_patterns``
pass, so ``features.envelope_line`` memoizes per frame. These tests pin the
exact output on a deterministic frame, prove a memo hit equals a cleared
refit, and prove an in-place boundary edit misses instead of serving a stale
line.
"""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from chart_patterns import features as F

pytestmark = pytest.mark.unit


def frame(n: int = 80) -> pd.DataFrame:
    i = np.arange(n, dtype=float)
    close = np.round(100.0 + 5.0 * np.sin(i / 3.0) + i * 0.1, 2)
    high = np.round(close + 2.0 + (i % 3) * 0.3, 2)
    low = np.round(close - 2.0 - (i % 3) * 0.2, 2)
    open_ = np.round(close - 0.5, 2)
    idx = pd.date_range("2024-03-01", periods=n, freq="D", tz="UTC")
    return pd.DataFrame(
        {
            "open": open_,
            "high": high,
            "low": low,
            "close": close,
            "volume": np.full(n, 1000.0),
        },
        index=idx,
    )


UPPER_PIVOTS = [(5, 108.08), (20, 106.47), (40, 109.77)]
LOWER_PIVOTS = [(8, 100.69), (24, 105.35), (50, 98.51)]
WIDE_PIVOTS = [(10, 102.35), (60, 112.56)]

# Values produced once from the reference implementation and frozen here: the
# memo refactor must never change a single field.
FROZEN = [
    (
        "upper",
        UPPER_PIVOTS,
        0.75,
        {
            "slope": -0.1073333333333333,
            "intercept": 108.61666666666666,
            "x0": 5,
            "q0": 108.08,
            "x1": 20,
            "q1": 106.47,
            "viol": 0,
            "worst": 0.0,
        },
    ),
    (
        "lower",
        LOWER_PIVOTS,
        0.75,
        {
            "slope": -0.26307692307692265,
            "intercept": 111.66384615384614,
            "x0": 24,
            "q0": 105.35,
            "x1": 50,
            "q1": 98.51,
            "viol": 12,
            "worst": 7.1753846153846155,
        },
    ),
    (
        "upper",
        WIDE_PIVOTS,
        0.5,
        {
            "slope": 0.20420000000000016,
            "intercept": 100.30799999999999,
            "x0": 10,
            "q0": 102.35,
            "x1": 60,
            "q1": 112.56,
            "viol": 13,
            "worst": 4.805400000000006,
        },
    ),
]


@pytest.mark.parametrize(
    "side,pivots,tol,expected",
    FROZEN,
    ids=["upper-3-pivots", "lower-3-pivots", "upper-2-pivots"],
)
def test_envelope_line_frozen_oracle(side, pivots, tol, expected):
    df = frame()
    assert F.envelope_line(df, pivots, side, tol) == expected
    # Second call is the memo hit: same exact fields, and the caller's dict is
    # private (mutating it must not poison the memo).
    again = F.envelope_line(df, pivots, side, tol)
    assert again == expected
    again["viol"] = -1
    assert F.envelope_line(df, pivots, side, tol) == expected


def test_memo_hit_matches_a_cleared_refit():
    df = frame()
    first = F.envelope_line(df, UPPER_PIVOTS, "upper", 0.75)
    entry = F._frame_entry(df)
    assert entry is not None
    entry.envelope.clear()
    assert F.envelope_line(df, UPPER_PIVOTS, "upper", 0.75) == first


def test_in_place_boundary_edit_invalidates_the_memo():
    df = frame()
    before = F.envelope_line(df, UPPER_PIVOTS, "upper", 0.75)
    assert before is not None and before["viol"] == 0

    # Same frame object and index, edited in place: the memo key fingerprints
    # the boundary column, so this must refit instead of returning `before`.
    pos = 12
    df.iloc[pos, df.columns.get_loc("high")] = float(df["high"].iloc[pos]) + 30.0
    after = F.envelope_line(df, UPPER_PIVOTS, "upper", 0.75)

    entry = F._frame_entry(df)
    assert entry is not None
    entry.envelope.clear()
    refit = F.envelope_line(df, UPPER_PIVOTS, "upper", 0.75)
    assert after == refit
    assert after != before
    assert after is not None
    assert after["viol"] == 1
    assert after["worst"] == pytest.approx(22.091333333333353)
