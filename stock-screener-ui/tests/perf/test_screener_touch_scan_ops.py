"""Operation-count guard for the 52W touch-recency scan.

``_last_touch_days_ago`` runs twice per candidate symbol. It used to
boolean-index the whole frame (``df[df['high'] >= threshold]``), which copies
a frame per call just to read the last matching index label. The fast path
scans the ``high`` column positionally instead.

No wall-clock assertions: timings on a shared machine are not a gate. The
guard counts frame operations, and the parity cases pin the fast path to the
pandas-mask semantics it replaced (NaN compares False, empty means no touch,
numeric (dateless) indices stay unknowable).
"""
from __future__ import annotations

import pandas as pd
import pytest

from api.screener_api.screener_scan import _last_touch_days_ago

pytestmark = pytest.mark.unit

AS_OF = "2026-12-23"


def _frame(highs, index=None):
    if index is None:
        index = pd.date_range("2026-01-01", periods=len(highs), freq="D", tz="Asia/Kolkata")
    return pd.DataFrame({"high": highs, "low": [h - 1 for h in highs]}, index=index)


def _pandas_reference(df, threshold, as_of=AS_OF):
    """The pre-optimization mask-and-copy implementation."""
    if getattr(df.index.dtype, "kind", "") in "iuf":
        return None
    touched = df[df["high"] >= threshold]
    if touched.empty:
        return None
    from chart_patterns._ist_date import ist_date
    from trading.week52.math import calendar_days_between

    touch_date = ist_date(touched.index[-1])
    if touch_date is None:
        return None
    return calendar_days_between(touch_date.isoformat(), str(as_of)[:10])


def test_last_touch_takes_no_row_mask(monkeypatch):
    """Only the 'high' column is read; no boolean row mask / frame copy."""
    frame = _frame([100.0] * 90)
    calls = []
    real_getitem = pd.DataFrame.__getitem__

    def spy(self, key):
        if self is frame:
            calls.append(type(key).__name__)
        return real_getitem(self, key)

    monkeypatch.setattr(pd.DataFrame, "__getitem__", spy)
    _last_touch_days_ago(frame, 99.0, as_of=AS_OF)
    assert calls == ["str"]


@pytest.mark.parametrize(
    "df,threshold",
    [
        (_frame([100.0, 99.0, 101.0]), 100.0),          # last row is the touch
        (_frame([100.0, float("nan"), 100.5]), 100.0),  # NaN never matches
        (_frame([1.0, 2.0, 3.0]), 100.0),               # no touch at all
        (_frame([]), 100.0),                           # empty frame
        (_frame([5, 10, 7]), 6),                        # integer high column
        (_frame([100.0, 101.0], index=[0, 1]), 100.0),  # dateless index -> None
        (_frame([100.0, 102.0, 101.0], index=pd.date_range("2026-01-01", periods=3, freq="D")), 100.5),
    ],
)
def test_fast_scan_matches_pandas_mask(df, threshold):
    assert _last_touch_days_ago(df, threshold, as_of=AS_OF) == _pandas_reference(
        df, threshold, AS_OF
    )
