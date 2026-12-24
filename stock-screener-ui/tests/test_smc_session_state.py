"""Session-state regressions for SMC (candle adapter).

Two cross-session state leaks are pinned here:

1. ``bar_number``/``last_exit_bar`` were global across IST sessions, so a
   3-bar cooldown started before the close could block the next morning.
2. The ``swing_lookback + 2`` history gate ran *before* position management,
   so a position carried overnight was not checked against its SL/TP until
   the new session had rebuilt enough history.

The candle adapter is the fully deterministic system under test.
"""

import pandas as pd
import pytest

from backtest.adapters.smc import SmcCandleAdapter
from backtest.candle_engine import CandleData

pytestmark = pytest.mark.unit

COLUMNS = ["open", "high", "low", "close", "volume"]


def _candles(days):
    """Build CandleData from ``[(ist_date, [(o, h, l, c), ...]), ...]``.

    Each day starts at 09:15 IST with 1-minute bars; volume is a strictly
    increasing ladder so identical OHLC rows never collapse when deduped.
    """
    frames = []
    n = 0
    for day, rows in days:
        index = pd.date_range(f"{day} 09:15", periods=len(rows), freq="1min", tz="Asia/Kolkata")
        frame_rows = []
        for (o, h, l, c) in rows:
            n += 1
            frame_rows.append((o, h, l, c, 1000 + n))
        frames.append(pd.DataFrame(frame_rows, columns=COLUMNS, index=index))
    return CandleData.from_frame(pd.concat(frames))


# ---------------------------------------------------------------------------
# 3. carried overnight position must be managed before the history gate
# ---------------------------------------------------------------------------

def test_carried_position_is_managed_before_history_gate():
    # Day 1: six flat bars, then an inside-bar long @100 (SL 91.5, TP 117).
    # Day 1 ends with no 15:30 bar, so the position is carried overnight.
    # Day 2's first bar closes below SL. The session only has one bar, so the
    # old code (gate before management) never checks the position at all.
    day1 = [(100.0, 100.5, 99.5, 100.0)] * 6 + [
        (100.0, 101.0, 99.0, 100.5),
        (100.0, 100.8, 99.2, 100.0),
    ]
    day2 = [(90.0, 91.0, 89.0, 90.0)]
    candles = _candles([("2026-01-05", day1), ("2026-01-06", day2)])

    trades = SmcCandleAdapter().run_on_candles(
        candles, {"swing_lookback": 3, "min_rr": 1.5, "risk_reward": 2.0, "trade_size": 1}, "SYNTH"
    )

    assert len(trades) == 1, trades
    assert trades[0]["exit_reason"] == "SL"
    assert trades[0]["entry_time"].startswith("2026-01-05")
    assert trades[0]["exit_time"].startswith("2026-01-06")


# ---------------------------------------------------------------------------
# 2. bar-based cooldown must not cross the IST date boundary
# ---------------------------------------------------------------------------

def test_adapter_cooldown_resets_at_ist_date_boundary():
    # swing_lookback=0 (gate = 2 bars) is the only lookback where a cross-day
    # cooldown is observable: history must be rebuilt before an entry check,
    # so with lookback >= 1 the first eligible bar is already past 3 bars.
    # Day 1 exits an inside-bar long on bar 3 (last_exit_bar=3).
    # Day 2 repeats the same inside-bar signal on its 2nd bar (global bar 5):
    # 5 - 3 = 2 < 3, so a global cooldown blocks it; a per-session one does not.
    day1 = [
        (100.0, 110.0, 90.0, 100.0),
        (95.0, 100.0, 90.2, 90.5),   # inside long @90.5 (SL 82, TP 107.5)
        (85.0, 88.0, 79.0, 80.0),    # SL exit
    ]
    day2 = [
        (100.0, 110.0, 80.0, 100.0),
        (95.0, 100.0, 80.2, 80.5),   # same signal, blocked by stale cooldown
        (85.0, 88.0, 69.0, 70.0),    # SL exit for the day-2 trade
    ]
    candles = _candles([("2026-01-05", day1), ("2026-01-06", day2)])

    trades = SmcCandleAdapter().run_on_candles(
        candles, {"swing_lookback": 0, "min_rr": 1.5, "risk_reward": 2.0, "trade_size": 1}, "SYNTH"
    )

    assert len(trades) == 2, trades
    assert trades[1]["entry_time"].startswith("2026-01-06")
    assert trades[1]["exit_reason"] == "SL"
