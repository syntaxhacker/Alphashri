"""Deterministic tests for the pure Trendline + FVG signal core.

Every fixture is a hand-built OHLCV frame with a fixed close path, so the
expected swings, zones and signal levels are exact and reproducible.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from chart_patterns.features import atr as atr_series
from backtest.trendline_fvg import (
    Trendline,
    _DedupeIndex,
    _dedupe_trendlines,
    _htf_trend_by_bar,
    _infer_htf_rule,
    build_trendlines,
    detect_fvg,
    detect_signals,
)

pytestmark = pytest.mark.unit

WIDTH = 0.5
SL_BUFFER_PCT = 0.05
BREAK_IDX = 17

# Peaks at 3/8/13 descend 110 -> 105 -> 100 (highs 110.5 -> 105.5 -> 100.5):
# one clean resistance line with three collinear touches.  The jump on bar 17
# both breaks the line and prints a bullish FVG against bar 15's high.
LONG_CLOSES = [
    100, 102, 105, 110, 107, 103, 104, 103, 105, 102, 100, 98, 97, 100, 98, 97, 96, 99,
]
MIRROR_CLOSES = [200 - close for close in LONG_CLOSES]

# Two distinct resistance lines (3->13 and 8->13) break on bar 17 together:
# the close is 2.5 away from the first line but only 1.3 from the second.
DISTINCT_CLOSES = [
    100, 102, 105, 110, 107, 103, 102.5, 103, 103.5, 102, 100, 98, 99.5, 100, 98, 97, 96, 99,
]
# Same shape with a lower bar 16 so the shorter line also crosses on bar 17.
CAP_CLOSES = DISTINCT_CLOSES[:16] + [92, 99]

# A rally far above the resistance origin puts the long target behind entry.
LONG_BEHIND_TARGET_CLOSES = LONG_CLOSES[:-1] + [115]
MIRROR_BEHIND_TARGET_CLOSES = [200 - close for close in LONG_BEHIND_TARGET_CLOSES]

# Support rises 90 -> 110 (slope 2).  The latest bearish FVG tops out below the
# breakout close, so the short stop would land below entry.
SHORT_STOP_BELOW_CLOSES = [
    100, 98, 94, 90.5, 96, 100, 104, 107, 100.5, 111, 112, 111, 111.5, 110.5, 117.8, 116, 116.5, 117.5,
]


def _frame(closes: list[float]) -> pd.DataFrame:
    return pd.DataFrame(
        {
            "open": closes,
            "high": [close + WIDTH for close in closes],
            "low": [close - WIDTH for close in closes],
            "close": closes,
            "volume": [1000.0] * len(closes),
        }
    )


def _dt_frame(closes: list[float], freq: str = "5min") -> pd.DataFrame:
    frame = _frame(closes)
    frame.index = pd.date_range("2026-01-01", periods=len(closes), freq=freq)
    return frame


def _patch_htf_trend(monkeypatch, trend: str) -> None:
    monkeypatch.setattr(
        "backtest.trendline_fvg._htf_trend_by_bar",
        lambda frame, *args, **kwargs: [trend] * len(frame),
    )


def _expected_long() -> dict:
    entry = float(LONG_CLOSES[BREAK_IDX])
    bottom = LONG_CLOSES[BREAK_IDX - 2] + WIDTH  # high[15]
    stop = bottom
    target = LONG_CLOSES[3] + WIDTH  # p1 high
    return {
        "entry": entry,
        "stop": stop,
        "target": target,
        "risk": entry - stop,
        "reward": target - entry,
        "rr": (target - entry) / (entry - stop),
    }


def _expected_short() -> dict:
    entry = float(MIRROR_CLOSES[BREAK_IDX])
    top = MIRROR_CLOSES[BREAK_IDX - 2] - WIDTH  # low[15]
    stop = top
    target = MIRROR_CLOSES[3] - WIDTH  # p1 low
    return {
        "entry": entry,
        "stop": stop,
        "target": target,
        "risk": stop - entry,
        "reward": entry - target,
        "rr": (entry - target) / (stop - entry),
    }


# --------------------------------------------------------------------------
# Trendlines
# --------------------------------------------------------------------------


def test_build_trendlines_resistance_geometry():
    lines = build_trendlines(_frame(LONG_CLOSES), min_touches=3)

    assert len(lines) == 1
    line = lines[0]
    assert isinstance(line, Trendline)
    assert line.kind == "resistance"
    assert (line.p1_idx, line.p2_idx) == (3, 13)
    assert line.p1_price == pytest.approx(110.5)
    assert line.p2_price == pytest.approx(100.5)
    assert line.slope == pytest.approx(-1.0)
    assert line.touches == [3, 8, 13]
    assert line.price_at(8) == pytest.approx(105.5)
    assert line.price_at(BREAK_IDX) == pytest.approx(96.5)


def test_build_trendlines_support_geometry():
    lines = build_trendlines(_frame(MIRROR_CLOSES), min_touches=3)

    assert len(lines) == 1
    line = lines[0]
    assert line.kind == "support"
    assert (line.p1_idx, line.p2_idx) == (3, 13)
    assert line.p1_price == pytest.approx(89.5)
    assert line.p2_price == pytest.approx(99.5)
    assert line.slope == pytest.approx(1.0)
    assert line.touches == [3, 8, 13]
    assert line.price_at(8) == pytest.approx(94.5)


def test_build_trendlines_respects_min_touches():
    frame = _frame(LONG_CLOSES)

    assert build_trendlines(frame, min_touches=3) != []
    assert build_trendlines(frame, min_touches=4) == []


def test_two_touch_line_rejected():
    lines = build_trendlines(_frame(LONG_CLOSES), min_touches=2)

    assert not any((line.p1_idx, line.p2_idx) == (3, 8) for line in lines)
    assert not any((line.p1_idx, line.p2_idx) == (8, 13) for line in lines)


def test_three_touch_line_with_intermediate_pivot_accepted():
    lines = build_trendlines(_frame(LONG_CLOSES), min_touches=3)

    assert len(lines) == 1
    assert lines[0].touches == [3, 8, 13]
    assert any(lines[0].p1_idx < idx < lines[0].p2_idx for idx in lines[0].touches)


def test_min_touches_two_cannot_bypass_intermediate_touch():
    two_anchor_frame = _frame(LONG_CLOSES[:12])  # only two swing highs exist
    assert build_trendlines(two_anchor_frame, min_touches=2) == []


def test_build_trendlines_tolerance_controls_touch():
    closes = list(LONG_CLOSES)
    closes[8] = 105.2  # 0.2 above the p1-p2 line, inside 0.35 * ATR
    frame = _frame(closes)

    loose = build_trendlines(frame, min_touches=3, tol_atr=0.35)
    assert len(loose) == 1
    assert loose[0].touches == [3, 8, 13]

    tight = build_trendlines(frame, min_touches=3, tol_atr=0.0)
    assert tight == []


def test_resistance_envelope_rejects_intermediate_high():
    closes = list(LONG_CLOSES)
    closes[5] = 109.0  # high 109.5 cuts the 3->13 line (108.5); 8 still touches
    assert build_trendlines(_frame(closes), min_touches=3) == []


def test_support_envelope_rejects_intermediate_low():
    closes = [200 - close for close in LONG_CLOSES]
    closes[5] = 200 - 109.0  # low 90.5 cuts the 3->13 support line (91.5)
    assert build_trendlines(_frame(closes), min_touches=3) == []


def test_envelope_true_line_is_kept():
    frame = _frame(LONG_CLOSES)
    lines = build_trendlines(frame, min_touches=2)
    line = next(line for line in lines if (line.p1_idx, line.p2_idx) == (3, 13))
    atr = atr_series(frame, 14)

    assert line.kind == "resistance"
    assert all(
        frame["high"].iloc[i] <= line.price_at(i) + 0.35 * atr.iloc[i]
        for i in range(line.p2_idx + 1)
    )


def test_post_p2_wick_above_line_rejects_signal():
    closes = list(LONG_CLOSES)
    closes[15] = 98.0
    closes[BREAK_IDX] = 102.0
    frame = _frame(closes)
    frame.loc[15, "high"] = 100.0  # wick pierces the line, close stays below it

    line = build_trendlines(frame, min_touches=3)[0]
    atr15 = atr_series(frame, 14).iloc[15]
    assert frame["high"].iloc[15] > line.price_at(15) + 0.35 * atr15
    assert frame["close"].iloc[15] <= line.price_at(15)
    assert detect_fvg(frame, BREAK_IDX, 1) is not None
    assert detect_signals(frame, min_touches=3, side="long") == []


# --------------------------------------------------------------------------
# FVG
# --------------------------------------------------------------------------


def test_detect_fvg_bullish_exact_zone():
    frame = _frame(LONG_CLOSES)
    fvg = detect_fvg(frame, BREAK_IDX, 1)

    assert fvg is not None
    assert set(fvg) == {"index", "direction", "bottom", "top", "size"}
    assert fvg["index"] == BREAK_IDX
    assert fvg["direction"] == 1
    assert fvg["bottom"] == pytest.approx(97.5)
    assert fvg["top"] == pytest.approx(98.5)
    assert fvg["size"] == pytest.approx(1.0)


def test_detect_fvg_bearish_exact_zone():
    frame = _frame(MIRROR_CLOSES)
    fvg = detect_fvg(frame, BREAK_IDX, -1)

    assert fvg is not None
    assert set(fvg) == {"index", "direction", "bottom", "top", "size"}
    assert fvg["index"] == BREAK_IDX
    assert fvg["direction"] == -1
    assert fvg["bottom"] == pytest.approx(101.5)
    assert fvg["top"] == pytest.approx(102.5)
    assert fvg["size"] == pytest.approx(1.0)


def test_detect_fvg_accepts_tiny_positive_gap():
    closes = list(LONG_CLOSES)
    closes[BREAK_IDX] = 98.25  # low[17] - high[15] = 0.25
    fvg = detect_fvg(_frame(closes), BREAK_IDX, 1)

    assert fvg is not None
    assert fvg["size"] == pytest.approx(0.25)


def test_detect_fvg_rejects_touching_wicks():
    closes = list(LONG_CLOSES)
    closes[BREAK_IDX] = 98.0  # low[17] == high[15]
    assert detect_fvg(_frame(closes), BREAK_IDX, 1) is None

    mirror = [200 - close for close in closes]
    assert detect_fvg(_frame(mirror), BREAK_IDX, -1) is None


def test_detect_fvg_none_when_no_gap():
    frame = _frame(LONG_CLOSES)

    assert detect_fvg(frame, 16, 1) is None
    assert detect_fvg(frame, BREAK_IDX, -1) is None


# --------------------------------------------------------------------------
# Signals
# --------------------------------------------------------------------------


def test_long_signal_exact_fields():
    signals = detect_signals(
        _frame(LONG_CLOSES), min_touches=3, side="long"
    )

    assert len(signals) == 1
    signal = signals[0]
    expected = _expected_long()
    assert signal["direction"] == 1
    assert signal["entry_idx"] == BREAK_IDX
    assert signal["entry_price"] == pytest.approx(expected["entry"])
    assert signal["stop"] == pytest.approx(expected["stop"])
    assert signal["target"] == pytest.approx(expected["target"])
    assert signal["risk"] == pytest.approx(expected["risk"])
    assert signal["reward"] == pytest.approx(expected["reward"])
    assert signal["rr"] == pytest.approx(expected["rr"])
    assert signal["rr"] is not None
    assert signal["trendline"]["kind"] == "resistance"
    assert signal["trendline"]["p1_idx"] == 3
    assert signal["trendline"]["p2_idx"] == 13
    assert signal["fvg"]["index"] == BREAK_IDX
    assert signal["fvg"]["bottom"] == pytest.approx(97.5)


def test_short_signal_exact_fields():
    signals = detect_signals(
        _frame(MIRROR_CLOSES), min_touches=3, side="short"
    )

    assert len(signals) == 1
    signal = signals[0]
    expected = _expected_short()
    assert signal["direction"] == -1
    assert signal["entry_idx"] == BREAK_IDX
    assert signal["entry_price"] == pytest.approx(expected["entry"])
    assert signal["stop"] == pytest.approx(expected["stop"])
    assert signal["target"] == pytest.approx(expected["target"])
    assert signal["risk"] == pytest.approx(expected["risk"])
    assert signal["reward"] == pytest.approx(expected["reward"])
    assert signal["rr"] == pytest.approx(expected["rr"])
    assert signal["rr"] is not None
    assert signal["trendline"]["kind"] == "support"
    assert signal["trendline"]["p1_idx"] == 3
    assert signal["fvg"]["top"] == pytest.approx(102.5)


def test_default_stop_sits_on_fvg_edge():
    long_signal = detect_signals(_frame(LONG_CLOSES), min_touches=3, side="long")[0]
    assert long_signal["stop"] == pytest.approx(long_signal["fvg"]["bottom"])

    short_signal = detect_signals(_frame(MIRROR_CLOSES), min_touches=3, side="short")[0]
    assert short_signal["stop"] == pytest.approx(short_signal["fvg"]["top"])


def test_sl_buffer_widens_stop():
    base_long = detect_signals(_frame(LONG_CLOSES), min_touches=3, side="long")[0]
    buffered_long = detect_signals(
        _frame(LONG_CLOSES),
        min_touches=3,
        side="long",
        sl_buffer_pct=SL_BUFFER_PCT,
    )[0]
    assert buffered_long["stop"] == pytest.approx(
        base_long["fvg"]["bottom"] * (1 - SL_BUFFER_PCT / 100)
    )
    assert buffered_long["stop"] < base_long["stop"]

    base_short = detect_signals(_frame(MIRROR_CLOSES), min_touches=3, side="short")[0]
    buffered_short = detect_signals(
        _frame(MIRROR_CLOSES),
        min_touches=3,
        side="short",
        sl_buffer_pct=SL_BUFFER_PCT,
    )[0]
    assert buffered_short["stop"] == pytest.approx(
        base_short["fvg"]["top"] * (1 + SL_BUFFER_PCT / 100)
    )
    assert buffered_short["stop"] > base_short["stop"]


def test_no_fvg_no_signal():
    closes = list(LONG_CLOSES)
    closes[BREAK_IDX] = 97.6  # still breaks the line, but low[17] <= high[15]
    assert detect_fvg(_frame(closes), BREAK_IDX, 1) is None

    assert detect_signals(_frame(closes), min_touches=3, side="long") == []


def test_no_break_no_signal():
    closes = list(LONG_CLOSES)
    closes[BREAK_IDX] = 95.0  # below the line at bar 17
    assert detect_signals(_frame(closes), min_touches=3, side="long") == []


def test_break_without_crossing_no_signal():
    closes = list(LONG_CLOSES)
    closes[16] = 98.0  # already above the line before the FVG bar
    assert detect_signals(_frame(closes), min_touches=3, side="long") == []


def test_pivot_confirmation_delay():
    closes = list(LONG_CLOSES)
    closes[14] = 99.8  # break + FVG on bar 14, before p2=13 is confirmed
    closes[BREAK_IDX] = 96.5
    frame = _frame(closes)

    # right=2 confirms p2 at bar 15, so the bar-14 break is invisible.
    assert detect_signals(frame, right=2, min_touches=3, side="long") == []

    # right=1 confirms p2 at bar 14, proving the setup itself is valid.
    early = detect_signals(frame, right=1, min_touches=3, side="long")
    assert any(signal["entry_idx"] == 14 for signal in early)


def test_side_filter():
    long_frame = _frame(LONG_CLOSES)
    short_frame = _frame(MIRROR_CLOSES)

    long_only = detect_signals(long_frame, min_touches=3, side="long")
    assert long_only and all(signal["direction"] == 1 for signal in long_only)
    assert detect_signals(long_frame, min_touches=3, side="short") == []

    short_only = detect_signals(short_frame, min_touches=3, side="short")
    assert short_only and all(signal["direction"] == -1 for signal in short_only)
    assert detect_signals(short_frame, min_touches=3, side="long") == []


# --------------------------------------------------------------------------
# Over-triggering regressions
# --------------------------------------------------------------------------


def test_dedupe_collapses_near_identical_lines():
    near = [
        Trendline("resistance", 3, 110.5, 13, 100.5, -1.0, [3, 8, 13]),
        Trendline("resistance", 3, 110.5, 8, 105.5, -1.0, [3, 5, 8]),
    ]
    kept = _dedupe_trendlines(near, np.full(20, 1.0), tol_atr=0.35)

    assert len(kept) == 1
    assert kept[0].touches == [3, 8, 13]


def test_dedupe_index_never_suppresses_an_already_kept_line():
    atr = np.full(40, 1.0)
    index = _DedupeIndex(atr, tol_atr=0.35)
    early = Trendline("resistance", 2, 110.0, 10, 102.0, -1.0, [2, 6, 10])
    assert index.add(early)

    # Near-identical at the overlap midpoint and stronger on every priority
    # key (more touches, longer span, later p2).  The batch dedupe would pick
    # it and drop ``early``; the causal index must not let a line that is not
    # yet confirmed rewrite an already-active one.
    later = Trendline("resistance", 2, 110.0, 20, 92.0, -1.0, [2, 6, 10, 14, 20])
    assert not index.add(later)
    assert index.kept == [early]


# Synthetic paths that used to disagree between the full run and a prefix run:
# the global dedupe let a line whose p2 lies after the cut suppress an active
# one (seed 20: full run invents a bar-121 signal; seed 37: prefix run keeps a
# bar-110 signal the full run drops).  Values are rounded to 4 dp and fixed.
SEED_20_CLOSES = [
    109.8831, 109.7017, 108.3378, 106.3999, 104.0037, 101.1577, 99.0036,
    95.8617, 93.6194, 91.5994, 90.3772, 89.9174, 90.1499, 91.1412,
    91.4708, 91.8479, 92.4347, 92.3992, 93.9207, 93.5405, 94.9079,
    96.9618, 96.6690, 98.9994, 101.2724, 103.5084, 104.3267, 105.8965,
    106.2313, 105.7886, 103.5376, 102.9958, 101.3463, 98.8640, 96.6594,
    95.4408, 93.9483, 95.0997, 95.8997, 96.2764, 95.6939, 97.5793,
    98.4745, 98.9726, 100.1734, 99.7143, 100.9668, 102.6317, 104.2721,
    105.7254, 108.0258, 109.7092, 110.6731, 112.6602, 112.2432, 111.2532,
    110.7145, 109.2058, 106.3381, 103.6408, 100.7018, 97.3570, 96.8206,
    95.3580, 93.4799, 93.8916, 93.6349, 94.3161, 93.8153, 93.7009,
    93.4855, 92.7685, 92.6740, 94.0240, 94.8878, 96.4627, 98.2238,
    100.0819, 102.4144, 103.8336, 104.4934, 104.2357, 103.4347, 102.6657,
    101.4271, 99.8248, 97.2652, 95.9279, 94.7779, 94.4423, 93.2894,
    93.8677, 93.7239, 93.6057, 93.6554, 95.0822, 95.6799, 96.7302,
    96.0885, 97.5042, 98.6572, 99.6232, 102.9907, 105.2198, 107.3420,
    110.7507, 111.5057, 112.8680, 112.6491, 111.7050, 110.4511, 108.8703,
    106.0844, 103.5408, 103.0064, 100.9243, 99.2320, 98.7954, 97.6538,
    97.7922, 97.6734, 95.9772, 96.4418, 95.7783, 94.8681, 94.8666,
    95.0093, 95.8254, 96.6460, 99.8346, 100.8992, 103.1332, 104.5485,
    105.7940, 106.0702, 104.8851, 104.1847, 102.1519, 99.8432, 98.6288,
]
SEED_37_CLOSES = [
    91.9359, 91.9526, 91.7313, 90.4267, 90.7429, 91.5640, 92.0621,
    91.3440, 93.2604, 94.7596, 96.2323, 97.9423, 100.5956, 102.9348,
    105.1685, 106.4276, 106.0797, 106.0531, 105.0119, 103.3975, 102.0531,
    99.8058, 98.3870, 96.7351, 96.7689, 96.1451, 97.4001, 96.9967,
    97.3270, 97.5388, 97.1836, 97.5931, 98.0095, 98.7625, 99.2955,
    99.9554, 102.1461, 104.2987, 105.9861, 109.1087, 111.0780, 111.6813,
    113.4097, 112.2985, 110.7577, 109.9442, 106.6856, 104.5850, 101.5025,
    99.7777, 99.2941, 96.9634, 96.1147, 95.6275, 94.7427, 93.8756,
    93.2016, 92.7527, 92.7302, 91.9939, 92.5773, 91.8625, 93.4227,
    95.1536, 97.3528, 99.7029, 100.8713, 103.9098, 104.4553, 104.6587,
    104.5985, 103.2455, 101.4965, 100.1510, 97.8522, 96.7371, 96.3942,
    95.6019, 94.5949, 94.0238, 94.9460, 94.9503, 94.6189, 94.0153,
    94.2415, 94.0562, 94.6177, 95.6224, 96.8235, 98.7884, 101.5852,
    104.2314, 106.5095, 109.2368, 111.3834, 112.4274, 112.3212, 111.8490,
    110.3183, 109.2335, 107.7993, 105.8020, 103.9150, 103.0794, 101.8015,
    101.1882, 99.6057, 99.0290, 98.4478, 97.3909, 95.3919, 94.3629,
    94.4603, 93.5072, 93.5590, 94.7402, 95.8531, 97.3728, 100.2030,
    102.1058, 103.6749, 104.9974, 104.9963, 104.7762, 103.2264, 103.0088,
    101.4492, 98.7830, 97.1469, 96.7695, 96.0505, 94.8945, 94.0832,
    94.6996, 93.0278, 92.6630, 91.7820, 91.0185, 90.8943, 90.8968,
]


def _first_prefix_mismatch(closes):
    frame = _frame(closes)
    full = detect_signals(frame)
    for cut in range(20, len(frame)):
        expected = [signal for signal in full if signal["entry_idx"] <= cut]
        actual = detect_signals(frame.iloc[: cut + 1])
        if actual != expected:
            return cut
    return None


@pytest.mark.parametrize(
    "closes", [SEED_20_CLOSES, SEED_37_CLOSES], ids=["full-extra", "prefix-extra"]
)
def test_signals_are_prefix_causal(closes):
    mismatch = _first_prefix_mismatch(closes)
    assert mismatch is None, f"full run and prefix disagree at cut={mismatch}"


def test_one_signal_per_bar_direction_keeps_best_line(monkeypatch):
    lines = [
        Trendline("resistance", 3, 110.5, 13, 100.5, -1.0, [3, 8, 13]),
        Trendline("resistance", 3, 110.5, 8, 104.0, -1.3, [3, 5, 8]),
    ]
    monkeypatch.setattr(
        "backtest.trendline_fvg._build_trendlines",
        lambda *args, **kwargs: list(lines),
    )
    monkeypatch.setattr(
        "backtest.trendline_fvg._bar_breaks_envelope",
        lambda *args, **kwargs: False,
    )

    signals = detect_signals(_frame(CAP_CLOSES), min_touches=2, side="long")

    assert len(signals) == 1
    signal = signals[0]
    assert signal["entry_idx"] == BREAK_IDX
    assert (signal["trendline"]["p1_idx"], signal["trendline"]["p2_idx"]) == (3, 13)


# --------------------------------------------------------------------------
# Bracket validity
# --------------------------------------------------------------------------


def test_long_target_behind_entry_no_signal():
    frame = _frame(LONG_BEHIND_TARGET_CLOSES)
    line = build_trendlines(frame, min_touches=3)[0]
    assert line.kind == "resistance"
    assert line.p1_price < frame["close"].iloc[BREAK_IDX]
    assert detect_fvg(frame, BREAK_IDX, 1) is not None

    assert detect_signals(frame, min_touches=3, side="long") == []


def test_short_target_behind_entry_no_signal():
    frame = _frame(MIRROR_BEHIND_TARGET_CLOSES)
    line = build_trendlines(frame, min_touches=3)[0]
    assert line.kind == "support"
    assert line.p1_price > frame["close"].iloc[BREAK_IDX]
    assert detect_fvg(frame, BREAK_IDX, -1) is not None

    assert detect_signals(frame, min_touches=3, side="short") == []


def test_short_stop_below_entry_no_signal():
    frame = _frame(SHORT_STOP_BELOW_CLOSES)
    lines = build_trendlines(frame, min_touches=2)
    assert len(lines) == 1
    line = lines[0]
    entry = float(frame["close"].iloc[BREAK_IDX])
    assert entry < line.price_at(BREAK_IDX)
    assert frame["close"].iloc[BREAK_IDX - 1] >= line.price_at(BREAK_IDX - 1)

    fvg = detect_fvg(frame, BREAK_IDX - 1, -1)
    assert fvg is not None
    stop = fvg["top"]
    assert stop < entry

    assert detect_signals(frame, min_touches=2, side="short") == []


# --------------------------------------------------------------------------
# Higher-timeframe trend filter
# --------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("freq", "rule"),
    [
        ("5min", "60min"),
        ("15min", "60min"),
        ("30min", "60min"),
        ("60min", "1D"),
        ("4h", "1D"),
        ("1D", "1W"),
    ],
)
def test_infer_htf_rule_map(freq, rule):
    index = pd.date_range("2026-01-01", periods=10, freq=freq)
    assert _infer_htf_rule(index) == rule


def test_infer_htf_rule_unsupported():
    assert _infer_htf_rule(pd.date_range("2026-01-01", periods=10, freq="2min")) is None
    assert _infer_htf_rule(pd.RangeIndex(10)) is None


def test_htf_trend_reads_last_completed_bar():
    closes = [100 + 0.2 * i for i in range(48)] + [
        109.6 - 0.3 * (i - 47) for i in range(48, 120)
    ]
    frame = _dt_frame(closes, "5min")
    trends = _htf_trend_by_bar(frame, "60min", 20, 50)

    htf = (
        frame.resample("60min")
        .agg({"open": "first", "high": "max", "low": "min", "close": "last"})
        .dropna(subset=["close"])
    )
    fast = htf["close"].ewm(span=20, adjust=False).mean()
    slow = htf["close"].ewm(span=50, adjust=False).mean()
    labels = []
    for c, f, s in zip(htf["close"], fast, slow):
        if c > f > s:
            labels.append("up")
        elif c < f < s:
            labels.append("down")
        else:
            labels.append("range")

    period = htf.index.searchsorted(frame.index, side="right") - 1
    assert trends == [labels[p - 1] if p >= 1 else None for p in period]

    # Rewriting a bar inside a period never changes that period's own read.
    cut = int(np.flatnonzero(period == 4)[-1])
    changed = frame.copy()
    changed.iloc[cut, changed.columns.get_loc("close")] = 999.0
    changed.iloc[cut, changed.columns.get_loc("high")] = 999.5
    assert _htf_trend_by_bar(changed, "60min", 20, 50)[: cut + 1] == trends[: cut + 1]


@pytest.mark.parametrize(
    ("trend", "side", "closes", "expected"),
    [
        ("up", "long", LONG_CLOSES, 0),
        ("up", "short", MIRROR_CLOSES, 1),
        ("down", "short", MIRROR_CLOSES, 0),
        ("down", "long", LONG_CLOSES, 1),
        ("range", "long", LONG_CLOSES, 1),
        ("range", "short", MIRROR_CLOSES, 1),
    ],
)
def test_htf_trend_restricts_line_kind(monkeypatch, trend, side, closes, expected):
    _patch_htf_trend(monkeypatch, trend)
    signals = detect_signals(
        _dt_frame(closes), min_touches=3, side=side, htf_tf="60min"
    )

    assert len(signals) == expected
    if signals:
        assert signals[0]["htf_tf"] == "60min"
        assert signals[0]["htf_trend"] == trend
        assert signals[0]["htf_ema_fast"] == 20
        assert signals[0]["htf_ema_slow"] == 50


@pytest.mark.parametrize(
    ("trend", "side", "closes"),
    [("up", "long", LONG_CLOSES), ("down", "short", MIRROR_CLOSES)],
)
def test_htf_filter_false_restores_both(monkeypatch, trend, side, closes):
    _patch_htf_trend(monkeypatch, trend)
    signals = detect_signals(
        _dt_frame(closes),
        min_touches=3,
        side=side,
        htf_tf="60min",
        htf_filter=False,
    )

    assert len(signals) == 1
    assert signals[0]["htf_trend"] == trend


def test_unsupported_cadence_disables_htf_filter():
    signals = detect_signals(_dt_frame(LONG_CLOSES, "2min"), min_touches=3, side="long")

    assert len(signals) == 1
    assert signals[0]["htf_tf"] is None
    assert signals[0]["htf_trend"] is None


# --------------------------------------------------------------------------
# Sanity run on committed MNQ 5m data
# --------------------------------------------------------------------------

MNQ_CSV = (
    Path(__file__).resolve().parents[1]
    / "reports"
    / "MNQ_W_PATTERN"
    / "data"
    / "MNQ_5m_UTC.csv"
)


@pytest.mark.skipif(not MNQ_CSV.exists(), reason="MNQ 5m data not committed")
def test_mnq_5m_sanity(capsys):
    raw = pd.read_csv(MNQ_CSV)
    raw["datetime"] = pd.to_datetime(raw["datetime"], utc=True)
    raw = raw.set_index("datetime")
    frame = raw.rename(columns=str.lower)
    assert not frame.empty

    signals = detect_signals(frame)
    counts = {1: 0, -1: 0}
    for signal in signals:
        counts[signal["direction"]] += 1
        assert signal["entry_idx"] >= signal["trendline"]["p2_idx"] + 2
        assert signal["fvg"]["index"] <= signal["entry_idx"]
        assert signal["fvg"]["index"] >= signal["entry_idx"] - 2
        assert signal["rr"] is not None and signal["rr"] > 0
        assert signal["htf_tf"] == "60min"
        assert signal["htf_trend"] in {"up", "down", "range"}
    assert [signal["entry_idx"] for signal in signals] == sorted(
        signal["entry_idx"] for signal in signals
    )
    bar_direction = [(signal["entry_idx"], signal["direction"]) for signal in signals]
    assert len(bar_direction) == len(set(bar_direction))

    def _fingerprint(items):
        return [
            (
                item["entry_idx"],
                item["direction"],
                item["entry_price"],
                item["stop"],
                item["target"],
                item["rr"],
            )
            for item in items
        ]

    assert _fingerprint(detect_signals(frame.iloc[:800])) == _fingerprint(
        detect_signals(frame.iloc[:800])
    )

    with capsys.disabled():
        print(
            "\nMNQ 5m trendline+FVG sanity: "
            f"long={counts[1]} short={counts[-1]} total={len(signals)}"
        )
