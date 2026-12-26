"""Direction, long-only and C04 rule regression tests for the EMA Cross adapter.

The user report is that a long-only EMA 9/21 cross takes a LONG when the EMAs
cross the opposite way. These tests pin the direction contract directly on
``run_on_candles`` with deterministic synthetic candles: LONG only on a fast-
over-slow (bullish) cross, no trades on a bearish cross when shorts are off,
SHORT only on a bearish cross when shorts are on, and an open position is
invalidated on the opposite cross bar (REVERSE_CROSS) before TP/SL/EOD when
``exit_on_reverse_cross`` is opted in.

BASE_PARAMS pins the pre-C04 entry/exit switches (gate off, reverse-cross on,
trail off) so the direction assertions stay sharp; separate tests pin each C04
default (long-only, >=1% day return gate, no reverse-cross, trailing stop).
"""

import pandas as pd
import pytest

from backtest.adapters import validate_trades
from backtest.adapters.ema_cross import EmaCrossCandleAdapter
from backtest.candle_engine import CandleData
from trading.indicators import ema_sma_seed

pytestmark = pytest.mark.unit

ADAPTER = EmaCrossCandleAdapter()
FAST = 9
SLOW = 21
BASE_PARAMS = {
    "ema_fast_period": FAST,
    "ema_slow_period": SLOW,
    "stop_loss_pct": 50.0,
    "take_profit_pct": 50.0,
    "trade_size": 10,
    "cooldown_bars": 0,
    "min_day_return_pct": 0.0,
    "exit_on_reverse_cross": True,
    "trail_arm_pct": 0.0,
}


def _flat(n=30, price=100.0):
    return [price] * n


def _ramp(start, step, n):
    return [round(start + step * i, 4) for i in range(1, n + 1)]


def _candle_data(sessions, *, pre_open=None, eod=True, start_min=9 * 60 + 15):
    """Build CandleData from ``[(date, closes), ...]`` with 5-min IST bars."""
    rows = []
    for date, closes in sessions:
        base = pd.Timestamp(date, tz="Asia/Kolkata")
        for j, price in enumerate(pre_open or []):
            rows.append((base + pd.Timedelta(minutes=9 * 60 + 5 * j), float(price)))
        for i, close in enumerate(closes):
            rows.append((base + pd.Timedelta(minutes=start_min + 5 * i), float(close)))
        if eod:
            rows.append((base + pd.Timedelta(minutes=15 * 60 + 25), float(closes[-1])))
    index = pd.DatetimeIndex([ts for ts, _ in rows]).tz_convert("UTC")
    close = [c for _, c in rows]
    frame = pd.DataFrame(
        {
            "open": close,
            "high": [c + 0.01 for c in close],
            "low": [c - 0.01 for c in close],
            "close": close,
            "volume": [1.0] * len(close),
        },
        index=index,
    )
    return CandleData.from_frame(frame)


def _crosses(closes, fast_period=FAST, slow_period=SLOW):
    """Indices of bullish/bearish crosses on eligible bars, mirroring the adapter EMA."""
    fast = ema_sma_seed(closes, fast_period, full=True)
    slow = ema_sma_seed(closes, slow_period, full=True)
    bullish, bearish = [], []
    for i in range(slow_period, len(closes)):
        prev_fast, prev_slow, cur_fast, cur_slow = fast[i - 1], slow[i - 1], fast[i], slow[i]
        if prev_fast <= prev_slow and cur_fast > cur_slow:
            bullish.append(i)
        elif prev_fast >= prev_slow and cur_fast < cur_slow:
            bearish.append(i)
    return bullish, bearish


def _run(closes, **overrides):
    params = dict(BASE_PARAMS, **overrides)
    return validate_trades(ADAPTER.run_on_candles(_candle_data([("2026-01-05", closes)]), params, "SYNTH"), context="ema_cross")


def test_bullish_cross_enters_long_only():
    closes = _flat(30) + _ramp(100.0, 0.5, 30)
    bullish, bearish = _crosses(closes)
    assert bullish == [30] and bearish == []

    trades = _run(closes, enable_shorts=False)

    assert len(trades) == 1
    trade = trades[0]
    assert trade["side"] == "LONG"
    assert trade["entry_time"] == "2026-01-05T11:45"
    assert trade["entry_price"] == closes[30]
    assert trade["exit_reason"] == "EOD"
    assert trade["ema_fast"] > trade["ema_slow"]


def test_bearish_cross_long_only_produces_no_trades():
    closes = _flat(30) + _ramp(100.0, -0.5, 30)
    bullish, bearish = _crosses(closes)
    assert bullish == [] and bearish == [30]

    trades = _run(closes, enable_shorts=False)

    assert trades == []
    assert all(t["side"] == "LONG" for t in trades)


def test_bearish_cross_with_shorts_enters_short_only():
    closes = _flat(30) + _ramp(100.0, -0.5, 30)
    bullish, bearish = _crosses(closes)
    assert bullish == [] and bearish == [30]

    trades = _run(closes, enable_shorts=True)

    assert len(trades) == 1
    assert trades[0]["side"] == "SHORT"
    assert trades[0]["entry_price"] == closes[30]
    assert trades[0]["ema_fast"] < trades[0]["ema_slow"]


@pytest.mark.parametrize("enable_shorts", [False, True])
def test_flat_emas_tie_never_enters(enable_shorts):
    closes = _flat(45, 100.0)
    fast = ema_sma_seed(closes, FAST, full=True)
    slow = ema_sma_seed(closes, SLOW, full=True)
    assert fast[SLOW - 1] == slow[SLOW - 1] == 100.0
    assert _crosses(closes) == ([], [])

    assert _run(closes, enable_shorts=enable_shorts) == []


def test_rounded_equal_ema_edge_case_keeps_true_direction():
    # A 0.01 move leaves fast/slow differing by <0.005, so trade extras round
    # to the same 2dp value while the unrounded signal still knows the direction.
    up = _flat(30) + [100.01] * 12
    up_fast = ema_sma_seed(up, FAST, full=True)[30]
    up_slow = ema_sma_seed(up, SLOW, full=True)[30]
    assert up_fast > up_slow
    assert round(up_fast, 2) == round(up_slow, 2) == 100.0
    assert _crosses(up) == ([30], [])

    long_trades = _run(up, enable_shorts=False)
    assert len(long_trades) == 1
    assert long_trades[0]["side"] == "LONG"
    assert long_trades[0]["ema_fast"] == long_trades[0]["ema_slow"] == 100.0

    down = _flat(30) + [99.99] * 12
    down_fast = ema_sma_seed(down, FAST, full=True)[30]
    down_slow = ema_sma_seed(down, SLOW, full=True)[30]
    assert down_fast < down_slow
    assert round(down_fast, 2) == round(down_slow, 2) == 100.0
    assert _crosses(down) == ([], [30])

    assert _run(down, enable_shorts=False) == []
    short_trades = _run(down, enable_shorts=True)
    assert len(short_trades) == 1
    assert short_trades[0]["side"] == "SHORT"


def test_long_only_repeated_alternating_crosses_across_sessions():
    up = _flat(30) + _ramp(100.0, 0.5, 20)
    down = _flat(30) + _ramp(100.0, -0.5, 20)
    assert _crosses(up) == ([30], [])
    assert _crosses(down) == ([], [30])
    sessions = [
        ("2026-01-05", up),
        ("2026-01-06", down),
        ("2026-01-07", up),
        ("2026-01-08", down),
    ]
    candles = _candle_data(sessions, pre_open=[150.0, 20.0, 150.0], eod=True)
    params = dict(BASE_PARAMS, enable_shorts=False, cooldown_bars=3)

    long_only = validate_trades(ADAPTER.run_on_candles(candles, params, "SYNTH"), context="ema_cross")

    assert [(t["date"], t["side"], t["exit_reason"]) for t in long_only] == [
        ("2026-01-05", "LONG", "EOD"),
        ("2026-01-07", "LONG", "EOD"),
    ]
    assert all(t["ema_fast"] > t["ema_slow"] for t in long_only)

    both_sides = validate_trades(
        ADAPTER.run_on_candles(candles, dict(params, enable_shorts=True), "SYNTH"),
        context="ema_cross",
    )
    assert [(t["date"], t["side"]) for t in both_sides] == [
        ("2026-01-05", "LONG"),
        ("2026-01-06", "SHORT"),
        ("2026-01-07", "LONG"),
        ("2026-01-08", "SHORT"),
    ]
    assert all(
        (t["ema_fast"] > t["ema_slow"]) if t["side"] == "LONG" else (t["ema_fast"] < t["ema_slow"])
        for t in both_sides
    )


def test_canonical_sl_tp_exit_keeps_long_direction():
    # Canonical keys are resolved by the wrapper; direct adapter callers use them too.
    closes = _flat(30) + _ramp(100.0, 0.5, 30)
    trades = _run(
        closes,
        enable_shorts=False,
        stop_loss_pct=0.5,
        take_profit_pct=1.5,
        cooldown_bars=3,
    )

    assert len(trades) == 1
    assert trades[0]["side"] == "LONG"
    assert trades[0]["exit_reason"] == "TP"
    target = trades[0]["entry_price"] * 1.015
    assert target <= trades[0]["exit_price"] < target + 0.5


def _ist_time(bar_idx):
    minutes = 9 * 60 + 15 + 5 * bar_idx
    return f"2026-01-05T{minutes // 60:02d}:{minutes % 60:02d}"


def test_long_opposite_bearish_cross_exits_immediately_with_reverse_cross():
    closes = _flat(30) + _ramp(100.0, 0.5, 14) + _ramp(107.0, -0.5, 22)
    bullish, bearish = _crosses(closes)
    assert bullish == [30] and bearish == [53]

    trades = _run(closes, enable_shorts=False)

    assert len(trades) == 1
    trade = trades[0]
    assert trade["side"] == "LONG"
    assert trade["entry_time"] == _ist_time(bullish[0])
    assert trade["exit_reason"] == "REVERSE_CROSS"
    assert trade["exit_time"] == _ist_time(bearish[0])
    assert trade["exit_price"] == closes[bearish[0]]
    assert trade["hold_duration_minutes"] == 5 * (bearish[0] - bullish[0])


def test_short_opposite_bullish_cross_exits_immediately_with_reverse_cross():
    closes = _flat(30) + _ramp(100.0, -0.5, 14) + _ramp(93.0, 0.5, 22)
    bullish, bearish = _crosses(closes)
    assert bullish == [53] and bearish == [30]

    # Default cooldown blocks an opposite re-entry on the bar after the flip.
    trades = _run(closes, enable_shorts=True, cooldown_bars=3)

    assert len(trades) == 1
    trade = trades[0]
    assert trade["side"] == "SHORT"
    assert trade["entry_time"] == _ist_time(bearish[0])
    assert trade["exit_reason"] == "REVERSE_CROSS"
    assert trade["exit_time"] == _ist_time(bullish[0])
    assert trade["exit_price"] == closes[bullish[0]]
    assert trade["hold_duration_minutes"] == 5 * (bullish[0] - bearish[0])


def test_reverse_cross_exit_honors_cooldown():
    closes = _flat(30) + _ramp(100.0, 0.5, 14) + _ramp(107.0, -0.5, 22)
    bullish, bearish = _crosses(closes)
    assert bullish == [30] and bearish == [53]

    immediate = _run(closes, enable_shorts=True, cooldown_bars=0)
    assert immediate[0]["exit_reason"] == "REVERSE_CROSS"
    assert immediate[1]["entry_time"] == _ist_time(bearish[0] + 1)

    cooled = _run(closes, enable_shorts=True, cooldown_bars=3)
    assert [(t["side"], t["entry_time"], t["exit_reason"], t["exit_time"]) for t in cooled] == [
        ("LONG", _ist_time(bullish[0]), "REVERSE_CROSS", _ist_time(bearish[0]))
    ]
    assert cooled[1:] == []


def _c04_params(**overrides):
    """Adapter params with only C04 defaults left active (no opt-in switches)."""
    return {
        "ema_fast_period": FAST,
        "ema_slow_period": SLOW,
        "stop_loss_pct": 1.0,
        "take_profit_pct": 2.0,
        "trade_size": 10,
        "cooldown_bars": 3,
        **overrides,
    }


def test_c04_day_return_gate_uses_causal_session_first_close():
    weak = _flat(30) + _ramp(100.0, 0.05, 30)
    strong = _flat(30) + _ramp(100.0, 1.2, 30)
    assert _crosses(weak) == ([30], []) and _crosses(strong) == ([30], [])
    assert (weak[30] - weak[0]) / weak[0] * 100 < 1.0
    assert (strong[30] - strong[0]) / strong[0] * 100 >= 1.0

    weak_trades = validate_trades(
        ADAPTER.run_on_candles(_candle_data([("2026-01-05", weak)]), _c04_params(), "SYNTH"),
        context="ema_cross",
    )
    assert weak_trades == []

    strong_trades = validate_trades(
        ADAPTER.run_on_candles(_candle_data([("2026-01-05", strong)]), _c04_params(), "SYNTH"),
        context="ema_cross",
    )
    assert len(strong_trades) == 1
    assert strong_trades[0]["side"] == "LONG"
    assert strong_trades[0]["entry_price"] == strong[30]

    # Day 2's first close is 200.0: +0.25% at the cross fails the 1% gate even
    # though it is +100% above day 1's first close (proves session reset).
    day2_weak = _flat(30, 200.0) + _ramp(200.0, 0.5, 30)
    assert _crosses(day2_weak) == ([30], [])
    two_days = validate_trades(
        ADAPTER.run_on_candles(
            _candle_data([("2026-01-05", strong), ("2026-01-06", day2_weak)]),
            _c04_params(),
            "SYNTH",
        ),
        context="ema_cross",
    )
    assert [(t["date"], t["side"]) for t in two_days] == [("2026-01-05", "LONG")]


def test_c04_defaults_have_no_reverse_cross_exit_and_arm_trailing_stop():
    closes = _flat(30) + _ramp(100.0, 0.5, 14) + _ramp(107.0, -0.5, 22)
    assert _crosses(closes) == ([30], [53])

    c04 = validate_trades(
        ADAPTER.run_on_candles(
            _candle_data([("2026-01-05", closes)]),
            _c04_params(min_day_return_pct=0.0),
            "SYNTH",
        ),
        context="ema_cross",
    )
    assert [(t["side"], t["exit_reason"], t["exit_time"], t["exit_price"]) for t in c04] == [
        ("LONG", "TP", "2026-01-05T12:10", 103.0),
    ]
    assert all(t["exit_reason"] != "REVERSE_CROSS" for t in c04)

    # Wide SL/TP isolates the causal trailing stop: arm at +0.2% peak, exit
    # at close after a 0.1% giveback, before the bearish cross at bar 53.
    trailed = validate_trades(
        ADAPTER.run_on_candles(
            _candle_data([("2026-01-05", closes)]),
            _c04_params(min_day_return_pct=0.0, stop_loss_pct=50.0, take_profit_pct=50.0),
            "SYNTH",
        ),
        context="ema_cross",
    )
    assert [(t["side"], t["exit_reason"], t["exit_time"], t["exit_price"]) for t in trailed] == [
        ("LONG", "TRAIL", "2026-01-05T12:55", 106.5),
    ]

    opted_in = validate_trades(
        ADAPTER.run_on_candles(
            _candle_data([("2026-01-05", closes)]),
            _c04_params(
                min_day_return_pct=0.0,
                exit_on_reverse_cross=True,
                trail_arm_pct=0.0,
                stop_loss_pct=50.0,
                take_profit_pct=50.0,
            ),
            "SYNTH",
        ),
        context="ema_cross",
    )
    assert opted_in[0]["exit_reason"] == "REVERSE_CROSS"
    assert opted_in[0]["exit_time"] == _ist_time(53)


def test_c04_strategy_params_and_validation():
    from backtest.strategies.ema_cross import EMACrossStrategy

    defaults = {p.key: p.default for p in EMACrossStrategy().get_params()}
    assert defaults["enable_shorts"] is False
    assert defaults["exit_on_reverse_cross"] is False
    assert defaults["min_day_return_pct"] == 1.0
    assert defaults["trail_arm_pct"] == 0.2
    assert defaults["trail_giveback_pct"] == 0.1
    assert defaults["stop_loss_pct"] == 1.0 and defaults["take_profit_pct"] == 2.0
    assert EMACrossStrategy().validate_params(defaults) == []
    assert EMACrossStrategy().validate_params(dict(defaults, min_day_return_pct=-0.1)) == [
        "Min Day Return % must be between 0.0 and 10.0"
    ]
    assert EMACrossStrategy().validate_params(dict(defaults, trail_arm_pct=11.0)) == [
        "Trailing Arm % must be between 0.0 and 10.0"
    ]
    assert EMACrossStrategy().validate_params(dict(defaults, trail_giveback_pct=-1.0)) == [
        "Trailing Giveback % must be between 0.0 and 10.0"
    ]
    assert defaults["no_entry_after_min"] == 925
    assert EMACrossStrategy().validate_params(dict(defaults, no_entry_after_min=840)) == []
    assert EMACrossStrategy().validate_params(dict(defaults, no_entry_after_min=None)) == []
    for bad in (554, 926, True, float("nan"), float("inf"), "bad"):
        assert EMACrossStrategy().validate_params(dict(defaults, no_entry_after_min=bad)) == [
            "No Entry After (IST min) must be between 555 and 925"
        ]


def test_no_entry_after_min_blocks_entries_at_and_after_1400():
    closes = _flat(30) + _ramp(100.0, 0.5, 10)
    assert _crosses(closes) == ([30], [])

    # 11:45 IST (bar 30 of a 09:15 session) is before 14:00 -> entry allowed.
    before = validate_trades(ADAPTER.run_on_candles(
        _candle_data([("2026-01-05", closes)]),
        dict(BASE_PARAMS, no_entry_after_min=840), "SYNTH"), context="ema_cross")
    assert [(t["entry_time"], t["exit_reason"]) for t in before] == [
        ("2026-01-05T11:45", "EOD")
    ]

    # Exact cutoff boundary 14:00 (bar 30 of an 11:30 session) and 14:05:
    # both are blocked, while the same candles enter without the cutoff.
    for start_min, expected_time in (
        (11 * 60 + 30, "2026-01-05T14:00"),
        (11 * 60 + 35, "2026-01-05T14:05"),
    ):
        candles = _candle_data([("2026-01-05", closes)], start_min=start_min)
        assert validate_trades(ADAPTER.run_on_candles(
            candles, dict(BASE_PARAMS, no_entry_after_min=840), "SYNTH"),
            context="ema_cross") == []
        uncapped = validate_trades(ADAPTER.run_on_candles(
            candles, dict(BASE_PARAMS), "SYNTH"), context="ema_cross")
        assert [(t["entry_time"], t["exit_reason"]) for t in uncapped] == [
            (expected_time, "EOD")
        ]

    # Booleans / non-finite / non-numeric values are ignored safely (no cutoff).
    for ignored in (True, False, float("nan"), float("inf"), "bad"):
        safe = validate_trades(ADAPTER.run_on_candles(
            _candle_data([("2026-01-05", closes)], start_min=11 * 60 + 30),
            dict(BASE_PARAMS, no_entry_after_min=ignored), "SYNTH"),
            context="ema_cross")
        assert len(safe) == 1


@pytest.mark.parametrize("tail,sl_pct,tp_pct,expected_exit", [
    ([110.0] * 15, 50.0, 1.0, ("2026-01-05T14:00", "TP")),
    ([90.0] * 15, 1.0, 50.0, ("2026-01-05T14:00", "SL")),
    ([102.7] * 15, 50.0, 50.0, ("2026-01-05T15:25", "EOD")),
])
def test_no_entry_after_min_still_manages_existing_position(tail, sl_pct, tp_pct, expected_exit):
    closes = _flat(30) + [100.5] * 27 + tail
    bullish, _ = _crosses(closes)
    assert bullish == [30]
    params = dict(
        BASE_PARAMS,
        exit_on_reverse_cross=False,
        no_entry_after_min=840,
        stop_loss_pct=sl_pct,
        take_profit_pct=tp_pct,
    )
    trades = validate_trades(ADAPTER.run_on_candles(
        _candle_data([("2026-01-05", closes)]), params, "SYNTH"), context="ema_cross")
    assert [(t["entry_time"], t["exit_time"], t["exit_reason"]) for t in trades] == [
        ("2026-01-05T11:45", expected_exit[0], expected_exit[1])
    ]


def test_trail_arm_pct_zero_disables_trailing():
    closes = _flat(30) + _ramp(100.0, 0.5, 14) + _ramp(107.0, -0.5, 22)
    assert _crosses(closes) == ([30], [53])
    candles = _candle_data([("2026-01-05", closes)])

    armed = validate_trades(ADAPTER.run_on_candles(
        candles,
        _c04_params(min_day_return_pct=0.0, stop_loss_pct=50.0, take_profit_pct=50.0),
        "SYNTH"), context="ema_cross")
    assert [(t["exit_reason"], t["exit_time"]) for t in armed] == [
        ("TRAIL", "2026-01-05T12:55")
    ]

    # arm <= 0 disables trailing entirely: TP/SL/EOD govern.
    no_trail = validate_trades(ADAPTER.run_on_candles(
        candles,
        _c04_params(min_day_return_pct=0.0, stop_loss_pct=50.0, take_profit_pct=50.0,
                    trail_arm_pct=0.0),
        "SYNTH"), context="ema_cross")
    assert [(t["exit_reason"], t["exit_time"]) for t in no_trail] == [
        ("EOD", "2026-01-05T15:25")
    ]

    tp_only = validate_trades(ADAPTER.run_on_candles(
        candles,
        _c04_params(min_day_return_pct=0.0, stop_loss_pct=50.0, take_profit_pct=2.0,
                    trail_arm_pct=0.0),
        "SYNTH"), context="ema_cross")
    assert [(t["exit_reason"], t["exit_time"]) for t in tp_only] == [
        ("TP", "2026-01-05T12:10")
    ]

    drop = _flat(30) + _ramp(100.0, 0.5, 10) + [80.0] * 15
    sl_only = validate_trades(ADAPTER.run_on_candles(
        _candle_data([("2026-01-05", drop)]),
        _c04_params(min_day_return_pct=0.0, stop_loss_pct=1.0, take_profit_pct=50.0,
                    trail_arm_pct=0.0),
        "SYNTH"), context="ema_cross")
    assert [(t["exit_reason"], t["exit_time"]) for t in sl_only] == [
        ("SL", "2026-01-05T12:35")
    ]
