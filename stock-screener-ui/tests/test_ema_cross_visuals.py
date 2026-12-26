"""EMA Cross chart overlays must match the adapter's signal EMAs exactly.

The signal path (``backtest/adapters/ema_cross.py``) resets EMA history on every
IST date, feeds only 09:15-14:45 bars into it, and uses raw unrounded SMA-seeded
EMA values to detect crosses. ``get_visuals`` used to draw one continuous EMA
over every raw bar and round the plotted values to 2dp, so the chart could leak
warm-up across sessions, draw pre-open/post-EOD bars, or collapse a real cross
into a visual tie. These tests pin the chart lines to the exact signal arrays.
"""

import numpy as np
import pandas as pd
import pytest

from backtest.adapters.ema_cross import EmaCrossCandleAdapter
from backtest.candle_engine import CandleData
from backtest.strategies.ema_cross import EMACrossStrategy
from trading.indicators import ema as calculate_ema
from trading.indicators import ema_sma_seed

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


def _session_signal_ema(closes, index_ist: pd.DatetimeIndex, period: int):
    """Exact adapter signal EMA array: consecutive IST-date runs, eligible bars only."""
    out = [None] * len(closes)
    eligible = _eligible_mask(index_ist)
    run_start = 0
    while run_start < len(closes):
        run_end = run_start + 1
        while run_end < len(closes) and index_ist[run_end].date() == index_ist[run_start].date():
            run_end += 1
        members = [i for i in range(run_start, run_end) if eligible[i]]
        if members:
            segment = [closes[i] for i in members]
            compute = ema_sma_seed if all(v == v for v in segment) and period >= 1 else calculate_ema
            values = compute(segment, period, full=True)
            for pos, i in enumerate(members):
                out[i] = values[pos]
        run_start = run_end
    return out


def _candle_dict(frame: pd.DataFrame):
    return {
        "index": [ts.isoformat() for ts in frame.index],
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

    assert fast == _session_signal_ema(closes, index_ist, PARAMS["ema_fast_period"])
    assert slow == _session_signal_ema(closes, index_ist, PARAMS["ema_slow_period"])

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

    assert visuals["ema_series"][0]["data"] == _session_signal_ema(
        closes, index_ist, PARAMS["ema_fast_period"]
    )


def test_chart_ema_understands_offset_aware_index():
    frame = _multi_day_frame()
    index_ist = frame.index.tz_convert("Asia/Kolkata")
    closes = frame["close"].tolist()
    candles = _candle_dict(frame)
    candles["index"] = [ts.isoformat() for ts in index_ist]

    visuals = EMACrossStrategy().get_visuals([], dict(PARAMS), candles)

    assert visuals["ema_series"][1]["data"] == _session_signal_ema(
        closes, index_ist, PARAMS["ema_slow_period"]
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

    assert visuals["ema_series"][0]["data"] == _session_signal_ema(
        closes, index_ist, PARAMS["ema_fast_period"]
    )


def _cross_frame():
    """Two sessions with wild pre-open/EOD bars, a bullish cross then a bearish cross."""
    up = [100.0] * 30 + [round(100.0 + 0.5 * i, 4) for i in range(1, 21)]
    down = [100.0] * 30 + [round(100.0 - 0.5 * i, 4) for i in range(1, 21)]
    rows = []
    for day, closes in (("2026-01-05", up), ("2026-01-06", down)):
        base = pd.Timestamp(day, tz="Asia/Kolkata")
        for j, price in enumerate((150.0, 20.0, 150.0)):
            rows.append((base + pd.Timedelta(minutes=9 * 60 + 5 * j), price))
        for i, close in enumerate(closes):
            rows.append((base + pd.Timedelta(minutes=9 * 60 + 15 + 5 * i), close))
        # C04 EOD exit is at 15:25; bars 14:45..15:20 are outside EMA eligibility.
        rows.append((base + pd.Timedelta(minutes=15 * 60 + 25), closes[-1]))
    index_ist = pd.DatetimeIndex([ts for ts, _ in rows])
    closes = [c for _, c in rows]
    frame = pd.DataFrame(
        {
            "open": closes,
            "high": [c + 0.01 for c in closes],
            "low": [c - 0.01 for c in closes],
            "close": closes,
            "volume": [1.0] * len(closes),
        },
        index=index_ist.tz_convert("UTC"),
    )
    return frame, index_ist, closes


def test_visual_emas_match_adapter_signal_emas_on_cross_frame():
    frame, index_ist, closes = _cross_frame()
    fast_period, slow_period = PARAMS["ema_fast_period"], PARAMS["ema_slow_period"]
    adapter_params = {
        "ema_fast_period": fast_period,
        "ema_slow_period": slow_period,
        "stop_loss_pct": 50.0,
        "take_profit_pct": 50.0,
        "trade_size": 10,
        "enable_shorts": True,
        "cooldown_bars": 0,
        "min_day_return_pct": 0.0,
        "trail_arm_pct": 0.0,
    }
    trades = EmaCrossCandleAdapter().run_on_candles(
        CandleData.from_frame(frame), adapter_params, "SYNTH"
    )
    assert [(t["date"], t["side"]) for t in trades] == [
        ("2026-01-05", "LONG"),
        ("2026-01-06", "SHORT"),
    ]

    signal_fast = _session_signal_ema(closes, index_ist, fast_period)
    signal_slow = _session_signal_ema(closes, index_ist, slow_period)
    entry_idx = {ts.strftime("%Y-%m-%dT%H:%M"): i for i, ts in enumerate(index_ist)}
    for trade in trades:
        i = entry_idx[trade["entry_time"]]
        prev_fast, prev_slow = signal_fast[i - 1], signal_slow[i - 1]
        cur_fast, cur_slow = signal_fast[i], signal_slow[i]
        assert prev_fast is not None and prev_slow is not None
        assert cur_fast is not None and cur_slow is not None
        if trade["side"] == "LONG":
            assert prev_fast <= prev_slow and cur_fast > cur_slow
        else:
            assert prev_fast >= prev_slow and cur_fast < cur_slow

    visuals = EMACrossStrategy().get_visuals(trades, dict(PARAMS), _candle_dict(frame))
    assert [s["label"] for s in visuals["ema_series"]] == ["EMA 9", "EMA 21"]
    assert [s["color"] for s in visuals["ema_series"]] == ["#10ac84", "#ee5253"]
    assert visuals["ema_series"][0]["data"] == signal_fast
    assert visuals["ema_series"][1]["data"] == signal_slow
    for trade in trades:
        i = entry_idx[trade["entry_time"]]
        assert visuals["ema_series"][0]["data"][i] == signal_fast[i]
        assert visuals["ema_series"][1]["data"][i] == signal_slow[i]


def test_visual_emas_do_not_round_away_near_tie_signal_cross():
    closes = [100.0] * 30 + [100.01] * 12 + [100.01]
    stamps = [
        pd.Timestamp("2026-01-05 09:15", tz="Asia/Kolkata") + pd.Timedelta(minutes=5 * i)
        for i in range(len(closes) - 1)
    ]
    # C04 EOD exit is at 15:25; this bar is outside EMA eligibility.
    stamps.append(pd.Timestamp("2026-01-05 15:25", tz="Asia/Kolkata"))
    index_ist = pd.DatetimeIndex(stamps)
    frame = pd.DataFrame(
        {
            "open": closes,
            "high": [c + 0.01 for c in closes],
            "low": [c - 0.01 for c in closes],
            "close": closes,
            "volume": [1.0] * len(closes),
        },
        index=index_ist.tz_convert("UTC"),
    )
    params = {
        "ema_fast_period": PARAMS["ema_fast_period"],
        "ema_slow_period": PARAMS["ema_slow_period"],
        "stop_loss_pct": 50.0,
        "take_profit_pct": 50.0,
        "trade_size": 10,
        "enable_shorts": False,
        "cooldown_bars": 0,
        "min_day_return_pct": 0.0,
        "trail_arm_pct": 0.0,
    }
    trades = EmaCrossCandleAdapter().run_on_candles(
        CandleData.from_frame(frame), params, "SYNTH"
    )
    assert len(trades) == 1 and trades[0]["side"] == "LONG"
    assert trades[0]["ema_fast"] == trades[0]["ema_slow"] == 100.0

    signal_fast = _session_signal_ema(closes, index_ist, params["ema_fast_period"])
    signal_slow = _session_signal_ema(closes, index_ist, params["ema_slow_period"])
    visuals = EMACrossStrategy().get_visuals(trades, dict(PARAMS), _candle_dict(frame))
    drawn_fast = visuals["ema_series"][0]["data"]
    drawn_slow = visuals["ema_series"][1]["data"]

    assert drawn_fast == signal_fast and drawn_slow == signal_slow
    assert drawn_fast[29] <= drawn_slow[29]
    assert drawn_fast[30] > drawn_slow[30]
