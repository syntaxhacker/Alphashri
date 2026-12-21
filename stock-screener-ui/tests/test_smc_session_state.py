"""Session-state regressions for SMC (adapter + legacy strategy).

Three cross-session state leaks are pinned here:

1. ``note_state``/``_note`` survived ``_exit`` (sl/tp/peak/low were cleared).
2. ``bar_number``/``last_exit_bar`` were global across IST sessions, so a
   3-bar cooldown started before the close could block the next morning.
3. The ``swing_lookback + 2`` history gate ran *before* position management,
   so a position carried overnight was not checked against its SL/TP until
   the new session had rebuilt enough history.

The candle adapter is the fully deterministic system under test; the legacy
``SMCNautilusStrategy`` state is exercised through the sim shim (installed
when ``BACKTEST_ENGINE=sim``) with ``object.__new__`` so no engine is needed.
"""

import pandas as pd
import pytest
from types import SimpleNamespace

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


# ---------------------------------------------------------------------------
# 1. note state must be cleared on exit
# ---------------------------------------------------------------------------

def test_legacy_exit_resets_note_state():
    from backtest.strategies.smc import SMCNautilusStrategy

    if SMCNautilusStrategy is None:
        pytest.skip("nautilus/sim strategy class unavailable")

    s = object.__new__(SMCNautilusStrategy)
    s.trades = []
    s._instrument_id = "TEST.SIMULATED"
    s.close_all_positions = lambda *_a, **_k: None
    s._entry_price = 100.0
    s._position_side = "LONG"
    s._current_entry_time = pd.Timestamp("2026-01-05 09:20", tz="Asia/Kolkata").to_pydatetime()
    s._position_peak = 100.0
    s._position_low = 100.0
    s._sl = 95.0
    s._tp = 110.0
    s._note = "stale note"
    s._bar_number = 5

    bar = SimpleNamespace(close=110.0)
    position = SimpleNamespace(quantity=1)
    s._exit(bar, position, "TP", pd.Timestamp("2026-01-05 09:30", tz="Asia/Kolkata").to_pydatetime())

    assert s.trades[0]["note"] == "stale note"  # record keeps the entry note
    assert s._note in (None, "")  # ... but the state is cleared afterwards


# ---------------------------------------------------------------------------
# 2b. legacy strategy resets the bar counter / last-exit bar at the boundary
# ---------------------------------------------------------------------------

def test_legacy_bar_counter_and_last_exit_bar_reset_at_ist_date_boundary():
    from backtest.strategies.smc import SMCNautilusStrategy

    if SMCNautilusStrategy is None:
        pytest.skip("nautilus/sim strategy class unavailable")

    s = object.__new__(SMCNautilusStrategy)
    s._instrument_id = "TEST.SIMULATED"
    s.cache = SimpleNamespace(positions_open=lambda instrument_id=None: [])
    s._swing_lookback = 12  # no entry can fire on one bar
    s._bar_number = 100
    s._last_exit_bar = 100
    s._current_date = pd.Timestamp("2026-01-05").date()
    s._highs = []
    s._lows = []
    s._closes = []
    s._candles = []

    ts = pd.Timestamp("2026-01-06 09:15", tz="Asia/Kolkata")
    bar = SimpleNamespace(ts_event=ts.value, open=100.0, high=101.0, low=99.0, close=100.5)
    s.on_bar(bar)

    assert s._bar_number == 0
    assert s._last_exit_bar is None
