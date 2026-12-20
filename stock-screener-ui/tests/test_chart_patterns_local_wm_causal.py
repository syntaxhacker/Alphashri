"""Causal-contract tests for the shared local W / Inverse-W scanner.

The enriched record is emitted at the confirmation close, so every field must
be decidable from bars <= conf. These tests craft a compact W (and its
Inverse-W mirror) and check that the record is identical when the bar after
confirmation is sabotaged or removed entirely.

Regression: the post-confirmation hold used to read ``c[conf + 1]`` and was
required by ``chart_gate_pass``, so the decision at the confirmation close used
future information.
"""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from chart_patterns import features as F
from chart_patterns.local_wm import scan_local_wm

pytestmark = pytest.mark.unit

N = 60
CONF = 40
# B1=10, P=18, B2=25, breakout close at CONF=40 (paired span 15, conf delay 15).
ANCHORS = [
    (0, 110), (5, 120), (10, 100), (18, 115), (25, 100),
    (32, 108), (38, 114), (42, 118), (50, 119), (N - 1, 119.5),
]


def _interp(anchors) -> np.ndarray:
    anchors = sorted(anchors)
    return np.interp(
        np.arange(N), [a[0] for a in anchors], [a[1] for a in anchors]
    )


def _frame(closes) -> pd.DataFrame:
    close = np.asarray(closes, dtype=float)
    n = len(close)
    index = pd.date_range("2026-01-05 09:15", periods=n, freq="5min", tz="Asia/Kolkata")
    return pd.DataFrame(
        {
            "open": np.concatenate([[close[0]], close[:-1]]),
            "high": close + 0.5,
            "low": close - 0.5,
            "close": close,
            "volume": np.full(n, 1000.0),
        },
        index=index,
    )


def _w_frame() -> pd.DataFrame:
    return _frame(_interp(ANCHORS))


def _inverse_w_frame() -> pd.DataFrame:
    """Exact M mirror of the W frame (prices reflected around 110)."""
    return _frame(220.0 - _interp(ANCHORS))


def _record(df: pd.DataFrame, variant: str) -> dict:
    hits = [
        r
        for r in scan_local_wm(df, "5m", min_span=4)
        if r["variant"] == variant and r["conf"] == CONF
    ]
    assert len(hits) == 1, hits
    return hits[0]


# variant, frame builder, close at CONF+1 that crosses back over the neckline.
CASES = [
    pytest.param("W", _w_frame, 114.0, id="w"),
    pytest.param("Inverse W", _inverse_w_frame, 106.0, id="inverse-w"),
]


@pytest.mark.parametrize("variant,frame_fn,sabotaged_close", CASES)
def test_crafted_breakout_is_chartable_at_confirmation(variant, frame_fn, sabotaged_close):
    df = frame_fn()
    rec = _record(df, variant)
    assert rec["chart_gate_pass"] is True
    assert rec["compact_gate_pass"] and rec["envelope_pass"]
    # Every reported close is known at the confirmation bar.
    assert rec["post_confirm_close"] == rec["conf_close"]
    conf = rec["conf"]
    tol = max(0.0005 * rec["neck"], 0.1 * F.atr_value(df.iloc[: conf + 1]))
    expected_hold = (
        rec["conf_close"] - rec["neck"] >= tol
        if rec["direction"] == 1
        else rec["neck"] - rec["conf_close"] >= tol
    )
    assert rec["post_hold_pass"] == bool(expected_hold)


@pytest.mark.parametrize("variant,frame_fn,sabotaged_close", CASES)
def test_bar_after_confirmation_cannot_change_the_record(
    variant, frame_fn, sabotaged_close
):
    base = frame_fn()
    rec = _record(base, variant)
    sabotaged = base.copy()
    sabotaged.iloc[CONF + 1, sabotaged.columns.get_loc("close")] = sabotaged_close
    # This is exactly the bar the old hold read; it closes back through the
    # neckline and used to flip chart_gate_pass to False.
    if rec["direction"] == 1:
        assert sabotaged.iloc[CONF + 1]["close"] < rec["neck"]
    else:
        assert sabotaged.iloc[CONF + 1]["close"] > rec["neck"]
    assert _record(sabotaged, variant) == rec


@pytest.mark.parametrize("variant,frame_fn,sabotaged_close", CASES)
def test_record_is_identical_without_future_bars(variant, frame_fn, sabotaged_close):
    base = frame_fn()
    assert _record(base.iloc[: CONF + 1], variant) == _record(base, variant)
