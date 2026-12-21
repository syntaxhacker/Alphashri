"""EMA Cross chart overlays must mirror the session-reset signal path.

The signal path (legacy ``on_bar`` and the candle adapter) resets EMA history on
every IST date and only feeds 09:15-14:45 bars into it. ``get_visuals`` used to
draw one continuous EMA over every raw bar, so the chart carried warm-up values
across sessions and included pre-open / post-EOD prices the strategy never saw.
"""

import numpy as np
import pandas as pd
import pytest

from backtest.strategies.ema_cross import EMACrossStrategy
from trading.indicators import ema as calculate_ema

pytestmark = pytest.mark.unit

PARAMS = {"ema_fast_period": 9, "ema_slow_period": 21}
MKT_OPEN_MIN = 9 * 60 + 15
EOD_MIN = 14 * 60 + 45


def _multi_day_frame(periods: int = 66) -> pd.DataFrame:
    """Three 5-minute sessions with wild pre-open/EOD bars around eligible ones.

    66 bars from 09:15 at 5-minute steps end at 14:40, so no row overlaps the
    14:45-15:00 EOD block.
    """
    rng = np.random.default_rng(11)
    rows = []
    for day, start in (("2026-02-02", 100.0), ("2026-02-03", 104.0), ("2026-02-04", 97.0)):
        pre_idx = pd.date_range(f"{day} 09:00", periods=3, freq="5min", tz="Asia/Kolkata")
        eligible_idx = pd.date_range(f"{day} 09:15", periods=periods, freq="5min", tz="Asia/Kolkata")
        eod_idx = pd.date_range(f"{day} 14:45", periods=4, freq="5min", tz="Asia/Kolkata")
        walk = start + np.cumsum(rng.normal(0.0, 0.35, size=periods))
        eligible = np.round(walk, 2)
        # Deliberately far from the session's range: including them is visible.
        pre = [start + 40.0, start - 40.0, start + 35.0]
        eod = [start + 30.0, start + 31.0, start + 32.0, start + 33.0]
        for ts, close in zip(pre_idx, pre):
            rows.append((ts, float(close)))
        for ts, close in zip(eligible_idx, eligible):
            rows.append((ts, float(close)))
        for ts, close in zip(eod_idx, eod):
            rows.append((ts, float(close)))
    index_ist = pd.DatetimeIndex([r[0] for r in rows])
    closes = np.array([r[1] for r in rows], dtype=float)
    return pd.DataFrame(
        {
            "open": closes,
            "high": closes + 0.1,
            "low": closes - 0.1,
            "close": closes,
            "volume": np.full(len(closes), 1000.0),
        },
        index=index_ist.tz_convert("UTC"),
    )


def _eligible_mask(index_ist: pd.DatetimeIndex) -> np.ndarray:
    minutes = index_ist.hour * 60 + index_ist.minute
    return (minutes >= MKT_OPEN_MIN) & (minutes < EOD_MIN)


def _session_reference_ema(closes, index_ist: pd.DatetimeIndex, period: int):
    """Independent per-IST-date-run EMA over eligible closes only."""
    out = [None] * len(closes)
    eligible = _eligible_mask(index_ist)
    run_start = 0
    while run_start < len(closes):
        run_end = run_start + 1
        while run_end < len(closes) and index_ist[run_end].date() == index_ist[run_start].date():
            run_end += 1
        members = [i for i in range(run_start, run_end) if eligible[i]]
        if members:
            values = calculate_ema([closes[i] for i in members], period, full=True)
            for pos, i in enumerate(members):
                out[i] = values[pos]
        run_start = run_end
    return out


def _rounded(values):
    return [None if v is None else round(v, 2) for v in values]


def _candle_dict(frame: pd.DataFrame):
    return {
        "index": [ts.strftime("%Y-%m-%dT%H:%M:%S") for ts in frame.index],
        "open": frame["open"].tolist(),
        "high": frame["high"].tolist(),
        "low": frame["low"].tolist(),
        "close": frame["close"].tolist(),
        "volume": frame["volume"].tolist(),
    }


def test_chart_ema_is_session_reset_and_eligible_only():
    frame = _multi_day_frame()
    closes = frame["close"].tolist()
    index_ist = frame.index.tz_convert("Asia/Kolkata")

    visuals = EMACrossStrategy().get_visuals([], dict(PARAMS), _candle_dict(frame))
    fast = visuals["ema_series"][0]["data"]
    slow = visuals["ema_series"][1]["data"]

    assert fast == _rounded(_session_reference_ema(closes, index_ist, PARAMS["ema_fast_period"]))
    assert slow == _rounded(_session_reference_ema(closes, index_ist, PARAMS["ema_slow_period"]))

    eligible = _eligible_mask(index_ist)
    for i in range(len(closes)):
        if not eligible[i]:
            assert fast[i] is None and slow[i] is None, f"bar {i} outside 09:15-14:45 is drawn"

    # Each session owns a fresh warm-up: no EMA leaks in from the prior date.
    dates = index_ist.date
    for day in pd.unique(dates):
        session = [i for i in range(len(closes)) if eligible[i] and dates[i] == day]
        assert len(session) >= PARAMS["ema_slow_period"] + 1
        assert all(fast[i] is None for i in session[: PARAMS["ema_fast_period"] - 1])
        assert fast[session[PARAMS["ema_fast_period"] - 1]] is not None
        assert all(slow[i] is None for i in session[: PARAMS["ema_slow_period"] - 1])
        assert slow[session[PARAMS["ema_slow_period"] - 1]] is not None


def test_chart_ema_accepts_dataframe_like_the_parity_fixture():
    frame = _multi_day_frame()
    index_ist = frame.index.tz_convert("Asia/Kolkata")
    closes = frame["close"].tolist()

    visuals = EMACrossStrategy().get_visuals([], dict(PARAMS), frame)

    assert visuals["ema_series"][0]["data"] == _rounded(
        _session_reference_ema(closes, index_ist, PARAMS["ema_fast_period"])
    )


def test_chart_ema_understands_offset_aware_index():
    frame = _multi_day_frame()
    index_ist = frame.index.tz_convert("Asia/Kolkata")
    closes = frame["close"].tolist()
    candles = _candle_dict(frame)
    candles["index"] = [ts.isoformat() for ts in index_ist]

    visuals = EMACrossStrategy().get_visuals([], dict(PARAMS), candles)

    assert visuals["ema_series"][1]["data"] == _rounded(
        _session_reference_ema(closes, index_ist, PARAMS["ema_slow_period"])
    )


def test_chart_ema_accepts_ist_list_payload():
    frame = _multi_day_frame()
    index_ist = frame.index.tz_convert("Asia/Kolkata")
    closes = frame["close"].tolist()
    rows = [
        {
            "time": ts.strftime("%Y-%m-%dT%H:%M:%S"),
            "date": ts.strftime("%Y-%m-%d"),
            "time_str": ts.strftime("%H:%M"),
            "close": close,
        }
        for ts, close in zip(index_ist, closes)
    ]

    visuals = EMACrossStrategy().get_visuals([], dict(PARAMS), rows)

    assert visuals["ema_series"][0]["data"] == _rounded(
        _session_reference_ema(closes, index_ist, PARAMS["ema_fast_period"])
    )
