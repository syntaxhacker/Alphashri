"""Continuation hits are as-of-scan annotations, not frozen historical decisions.

The structure scanners in ``chart_patterns/detectors/continuation.py`` fit
their envelopes over the **trailing** windows anchored at the frame's last bar
(``common.scan_windows`` -> ``window_bounds``: ``start = n - lookback``). A hit
whose ``end_date`` is older than the last bar is therefore reported as *seen
from the latest scan*, and re-running the detector on ``data[:end_idx + 1]``
is not required to reproduce the same span: the window shifts and the pivot
fit changes.

Anchoring every candidate window at its own end instead was measured and
rejected:

* exhaustive per-end scanning costs 2-4 s per detector on a 2000-bar frame
  (the whole continuation suite is a few ms per detector at that size), far
  above the ~50 ms budget;
* re-anchoring the reported span and keeping only what reproduces at its own
  end drops 9 of 11 real cached hits and the only hit of several positive
  fixtures - the pattern would stop firing on its own geometry.

This is not lookahead at decision time: no detector reads a bar after
``n - 1``. UI implication: an overlay is a snapshot as of the scan that
produced it and may be redrawn by a later scan; it must not be presented as an
immutable historical decision point.

Separately, the latest-close guards (opposite-boundary break, rectangle and
symmetric/broadening resolution) *are* anchored at the hit's own end bar, so a
later bar cannot rewrite an already-decided hit's direction or breakout level
(see the guard regressions below).

If the detectors are ever re-anchored per end, this test fails on purpose -
update the contract in ``continuation.py`` and this file together.
"""

from __future__ import annotations

import pickle
from pathlib import Path

import pytest

from chart_patterns import features as F
from chart_patterns.detectors import continuation as C
from chart_patterns.detectors.common import fmt_date

pytestmark = pytest.mark.unit

_CANDLE_DIR = Path(__file__).resolve().parents[1] / "experiments/data/pattern_cache/candles"


def _real_frame(timeframe: str, symbol: str):
    files = sorted((_CANDLE_DIR / timeframe).glob(f"{symbol}.lb*.v3.pkl"))
    if not files:
        pytest.skip(f"{symbol}/{timeframe} candle cache not available")
    with open(files[-1], "rb") as f:
        return F.normalize_ohlcv(pickle.load(f))


def test_historical_hit_is_as_of_scan():
    """A historical hit is anchored to the scan, not to its own end bar.

    Pins the documented trailing-window contract on a real frame: the ABB/1h
    ascending channel ends before the last bar and does not reappear as the
    same ``(start, end)`` span when the detector is re-run at that end.
    """
    df = _real_frame("1h", "ABB")
    hits = C.detect_ascending_channel(df, {})
    historical = [h for h in hits if h.bars_ago > 0]
    assert historical, "expected a historical ascending channel on ABB/1h"
    hit = historical[0]
    end_idx = len(df) - 1 - hit.bars_ago
    prefix_hits = C.detect_ascending_channel(df.iloc[: end_idx + 1], {})
    same = [
        h
        for h in prefix_hits
        if (h.start_date, h.end_date) == (hit.start_date, hit.end_date)
    ]
    assert same == [], (
        "the historical span now reproduces at its own end; the trailing-window "
        "contract changed - update continuation.py's docstring and this test"
    )


def test_bars_ago_uses_the_full_frame_end():
    """``bars_ago`` is measured from the scan's last bar (the annotation model)."""
    df = _real_frame("1h", "ABB")
    pos = {fmt_date(df.index[i]): i for i in range(len(df))}
    for hit in C.detect_ascending_channel(df, {}):
        assert hit.bars_ago == len(df) - 1 - pos[hit.end_date]


# --- latest-close guards are anchored at the hit's own end ------------------
#
# The direction/opposite-break guards used to read ``close[-1]``, so one
# appended bar could rewrite an already-decided hit (direction, breakout level
# and target). They now read the close at the hit's end. These pin the two
# AXISBANK/15m flips from the look-ahead sweep.


def test_rectangle_direction_not_flipped_by_appended_bar():
    """AXISBANK/15m k=203: neutral -> bearish used to flip on the next bar.

    The same span was rewritten (breakout 1457.2 -> 1422.383, target
    1492.0 -> 1387.6) purely because the guard read the appended close. The
    span ends 22 bars before k, so the full frame no longer covers it under the
    trailing-window contract; the adjacent-prefix comparison is the leak itself.
    """
    df = _real_frame("15m", "AXISBANK")
    k = 203
    before = {
        (h.start_date, h.end_date): h for h in C.detect_rectangle(df.iloc[: k + 1], {})
    }
    after = {
        (h.start_date, h.end_date): h for h in C.detect_rectangle(df.iloc[: k + 2], {})
    }
    shared = before.keys() & after.keys()
    assert shared, "the rectangle span must persist across the appended bar"
    for span in shared:
        assert after[span].direction == before[span].direction, span
        assert after[span].breakout_level == before[span].breakout_level, span


def test_rectangle_direction_identical_in_full_frame():
    """AXISBANK/15m k=371: the same span flips neutral -> bearish in the full frame.

    Unlike the k=203 case this span is still inside the full frame's trailing
    window, so the hit decided at k must be identical there too.
    """
    df = _real_frame("15m", "AXISBANK")
    k = 371
    span = ("2026-12-15 15:15", "2026-12-17 09:15")
    prefix = {
        (h.start_date, h.end_date): h for h in C.detect_rectangle(df.iloc[: k + 1], {})
    }
    full = {(h.start_date, h.end_date): h for h in C.detect_rectangle(df, {})}
    assert span in prefix, "prefix hit missing - cached frame changed?"
    assert span in full
    for field in ("direction", "breakout_level", "target"):
        assert getattr(full[span], field) == getattr(prefix[span], field), field
