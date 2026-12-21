"""Golden regression tests for the detection hot path.

Pins the exact hit set ``(pattern_id, status, base_days, breakout_level,
confidence, start_date, end_date)`` — in engine order — for fixed synthetic
frames plus a few real cached 1D frames. Any optimisation of the detectors,
features or engine must keep these byte-identical; a mismatch here means the
"same results, less CPU" contract is broken.

Real-frame cases skip when the pattern cache is absent (CI) — the synthetic
cases always run.
"""

from __future__ import annotations

import os
import pickle

import numpy as np
import pandas as pd
import pytest

from chart_patterns.detectors.common import DETECTORS, PATTERN_CATALOG, PATTERN_MIN_BARS
from chart_patterns.engine import detect_patterns
from chart_patterns.features import normalize_ohlcv

# PR tier: these must run on develop/main PRs, not only the nightly sweep.
pytestmark = pytest.mark.unit

_INDEX = pd.date_range("2024-01-01", periods=500, freq="D", tz="UTC")
_CACHE = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "experiments",
    "data",
    "pattern_cache",
    "candles",
    "1D",
)


def frame(closes, spread: float = 0.5) -> pd.DataFrame:
    close = np.asarray(closes, dtype=float)
    n = len(close)
    return pd.DataFrame(
        {
            "open": np.concatenate([[close[0]], close[:-1]]),
            "high": close + spread,
            "low": close - spread,
            "close": close,
            "volume": np.full(n, 1000.0),
        },
        index=_INDEX[:n],
    )


def sig(hit) -> list:
    return [
        hit.pattern_id,
        hit.status,
        hit.base_days,
        hit.breakout_level,
        hit.confidence,
        hit.start_date,
        hit.end_date,
    ]


def detect(closes, spread: float = 0.5, symbol: str = "SYN") -> list:
    df = normalize_ohlcv(frame(closes, spread))
    return [sig(h) for h in detect_patterns(df, "1D", symbol)]


def _sine_base(n: int = 140, level: float = 100.0, half: float = 2.0):
    i = np.arange(n)
    return level + half * np.sin(i * 2.0 * np.pi / 20.0)




def test_golden_sine_base():
    # Refreshed after the causal detector fixes; one line per changed entry:
    # - rectangle x3: status failed -> forming (status is now causal at the
    #   pattern end, so the later cross-back is no longer visible).
    # - triple_bottom / double_bottom: dropped by the causal decision-bar gate
    #   (close at p3+2 is below base + 35% of depth; the old gate read frame end).
    # - triple_top: end is the decision bar p3+2 (02-15 -> 02-17) and status
    #   forming -> failed (no neckline break, judged at that end).
    # - bullish/bearish_engulfing: status confirmed -> forming (causal status).
    assert detect(_sine_base()) == [
        ["rectangle", "forming", None, 102.5, 85.0, "2024-01-16", "2024-05-05"],
        ["rectangle", "forming", None, 102.5, 85.0, "2024-02-25", "2024-05-05"],
        ["rectangle", "forming", None, 102.5, 85.0, "2024-04-05", "2024-05-05"],
        ["consolidation", "forming", 119, 102.5, 80.6, "2024-01-21", "2024-05-19"],
        ["triple_top", "failed", None, 97.5, 75.0, "2024-01-06", "2024-02-17"],
        ["bullish_engulfing", "forming", None, 98.5979, 47.5, "2024-05-15", "2024-05-16"],
        ["bearish_engulfing", "forming", None, 101.4021, 47.5, "2024-05-05", "2024-05-06"],
    ]


def test_golden_base_then_breakout():
    i = np.arange(120)
    closes = np.concatenate([100.0 + 5.0 * np.sin(i * 2.0 * np.pi / 24.0), [108.0]])
    # Refreshed after the causal detector fixes; one line per changed entry:
    # - rectangle x3 / consolidation: status confirmed -> forming (causal status).
    # - triple_top: new distinct hit (per-candidate window anchoring; different
    #   id and span, so the dedupe identity keeps it).
    # - v_top: status failed -> confirmed and confidence 61.6 -> 58.1 (pivot
    #   window anchoring changed touches; status judged at its own end).
    # - v_bottom: ordering moved above v_top (confidence 60.4 > 58.1).
    # - bullish/bearish_engulfing: status confirmed/failed -> forming.
    assert detect(closes) == [
        ["rectangle", "forming", None, 105.5, 85.0, "2024-01-19", "2024-04-12"],
        ["rectangle", "forming", None, 105.5, 85.0, "2024-02-12", "2024-04-12"],
        ["rectangle", "forming", None, 105.5, 85.0, "2024-03-19", "2024-04-12"],
        ["consolidation", "forming", 118, 105.5, 75.4, "2024-01-02", "2024-04-29"],
        ["triple_bottom", "confirmed", None, 105.5, 75.0, "2024-01-19", "2024-04-30"],
        ["triple_top", "failed", None, 94.5, 75.0, "2024-01-07", "2024-02-26"],
        ["double_bottom", "confirmed", None, 105.5, 65.0, "2024-01-19", "2024-04-30"],
        ["v_bottom", "confirmed", None, 100.0, 60.4, "2024-04-12", "2024-04-30"],
        ["v_top", "confirmed", None, 100.0, 58.1, "2024-03-31", "2024-04-19"],
        ["bullish_engulfing", "forming", None, 95.6704, 47.5, "2024-04-24", "2024-04-25"],
        ["bearish_engulfing", "forming", None, 104.3296, 47.5, "2024-04-12", "2024-04-13"],
    ]


def test_golden_base_then_breakdown():
    i = np.arange(120)
    closes = np.concatenate(
        [100.0 + 5.0 * np.sin(i * 2.0 * np.pi / 24.0), [100.0, 96.0, 92.0, 90.0, 88.0, 91.0]]
    )
    # Refreshed after the causal detector fixes; one line per changed entry:
    # - consolidation: status failed -> forming (causal status).
    # - rectangle: breakout 94.5 -> 105.5 (the box upper edge; the old value was
    #   the lower edge) and status confirmed -> forming.
    # - v_top: confidence 61.6 -> 58.1 (pivot window anchoring changed touches).
    # - v_bottom: status failed -> confirmed, confidence 60.4 -> 56.9.
    # - bullish/bearish_engulfing: status confirmed -> forming (causal status).
    assert detect(closes) == [
        ["consolidation", "forming", 115, 105.5, 75.4, "2024-01-07", "2024-05-01"],
        ["triple_top", "confirmed", None, 94.5, 75.0, "2024-01-07", "2024-05-02"],
        ["one_two_three_reversal", "confirmed", None, 94.5, 73.7, "2024-01-07", "2024-05-02"],
        ["rectangle", "forming", None, 105.5, 73.6, "2024-03-19", "2024-04-12"],
        # New after the harmonic window-search fix: a completed ABCD is still
        # examined once D is confirmed (it used to vanish with the provisional
        # pivot shifting the window).
        ["abcd", "confirmed", None, 87.5, 70.4, "2024-04-12", "2024-05-04"],
        ["v_top", "confirmed", None, 100.0, 58.1, "2024-03-31", "2024-04-19"],
        ["v_bottom", "confirmed", None, 100.0, 56.9, "2024-03-19", "2024-04-07"],
        ["island_reversal", "confirmed", None, 90.5, 52.8, "2024-05-03", "2024-05-05"],
        ["breakaway_gap", "confirmed", None, 92.5, 51.0, "2024-04-22", "2024-05-04"],
        ["exhaustion_gap", "confirmed", None, 88.5, 49.2, "2024-04-04", "2024-05-05"],
        ["bullish_engulfing", "forming", None, 91.5, 47.5, "2024-05-04", "2024-05-05"],
        ["bearish_engulfing", "forming", None, 95.5, 47.5, "2024-04-30", "2024-05-01"],
    ]


def test_golden_trend_and_flat_have_no_consolidation():
    assert detect(np.linspace(100, 220, 260)) == [
        ["cup_handle", "confirmed", None, 212.6236, 65.0, "2024-04-30", "2024-09-16"]
    ]
    assert detect(np.full(160, 100.0)) == []


def test_golden_short_frame_is_empty():
    assert detect(np.linspace(100, 105, 15)) == []


def test_golden_seeded_random_walk():
    rng = np.random.default_rng(42)
    closes = 100 + np.cumsum(rng.normal(0, 1.2, 300))
    # No consolidation: this walk drifts down (first-half mean ~98 → ~89), so its
    # "box" only tests the high early and the low late — a trend, not a range.
    # The stricter both-halves oscillation check (see ``_range_bound_swings``)
    # now rejects it.
    # W/IW span floor 6→4 (two 2-bar inner legs): the span-4 Inverse W now fires.
    # Refreshed after the causal detector fixes; one line per changed entry:
    # - one_two_three_reversal x2: end moved to the decision bar (10-23 -> 10-25,
    #   10-21 -> 10-23); the pattern itself is unchanged.
    # - w_pattern: status failed -> forming (causal status).
    # - triple_top: different valid occurrence (per-candidate anchoring re-ranks;
    #   87.29 @ 07-12..08-26 -> 100.56 @ 01-31..03-25).
    # - falling_wedge: new hit (wedge pivots now bounded to the candidate window).
    # - head_shoulders: different valid occurrence (84.00 @ 07-12..08-15 ->
    #   102.36 @ 02-11..03-02, status confirmed).
    # - inverse_head_shoulders: end 09-20 -> 09-09, level 86.14 -> 94.42.
    # - v_bottom: status failed -> confirmed, confidence 58.2 -> 55.6.
    # - v_top: different valid occurrence (91.30 @ 08-02..08-19 -> 87.56 @ 09-20..10-20).
    # - island_reversal: status failed -> confirmed.
    # - engulfing / star / harami: statuses -> forming (causal status; harami
    #   bodies are unchanged and only the verdict moved).
    assert detect(closes) == [
        ["inverse_w", "confirmed", None, 85.4687, 74.9, "2024-09-09", "2024-09-16"],
        ["one_two_three_reversal", "failed", None, 80.6204, 74.8, "2024-08-15", "2024-10-25"],
        ["one_two_three_reversal", "failed", None, 91.4521, 74.3, "2024-09-03", "2024-10-23"],
        ["triple_top", "confirmed", None, 100.556, 74.2, "2024-01-31", "2024-03-25"],
        # New after the harmonic window-search fix (completed patterns are no
        # longer skipped once D is confirmed).
        ["abcd", "confirmed", None, 87.7207, 73.2, "2024-10-07", "2024-10-17"],
        ["w_pattern", "forming", None, 105.2006, 72.8, "2024-02-26", "2024-03-06"],
        ["falling_wedge", "confirmed", None, 86.7691, 69.2, "2024-07-01", "2024-09-13"],
        ["head_shoulders", "confirmed", None, 102.3557, 55.8, "2024-02-11", "2024-03-02"],
        ["inverse_head_shoulders", "failed", None, 94.42, 55.8, "2024-06-23", "2024-09-09"],
        ["v_bottom", "confirmed", None, 91.7284, 55.6, "2024-07-22", "2024-08-14"],
        ["v_top", "confirmed", None, 87.5601, 55.4, "2024-09-20", "2024-10-20"],
        ["island_reversal", "confirmed", None, 86.3108, 52.8, "2024-08-29", "2024-09-05"],
        ["breakaway_gap", "confirmed", None, 87.5896, 51.0, "2024-10-10", "2024-10-22"],
        ["exhaustion_gap", "confirmed", None, 81.6204, 49.2, "2024-08-04", "2024-09-04"],
        ["bullish_engulfing", "forming", None, 90.5606, 47.5, "2024-10-04", "2024-10-05"],
        ["bearish_engulfing", "forming", None, 86.4261, 47.5, "2024-10-23", "2024-10-24"],
        ["morning_star", "forming", None, 87.4015, 47.5, "2024-09-10", "2024-09-12"],
        ["evening_star", "forming", None, 89.7228, 47.5, "2024-08-05", "2024-08-07"],
        ["bullish_harami", "forming", None, 85.7116, 47.5, "2024-10-25", "2024-10-26"],
        ["bearish_harami", "forming", None, 85.5189, 47.5, "2024-09-28", "2024-09-29"],
    ]




def _real(symbol: str):
    path = os.path.join(_CACHE, f"{symbol}.v2.pkl")
    if not os.path.exists(path):
        pytest.skip(f"no cached frame for {symbol}")
    with open(path, "rb") as fh:
        obj = pickle.load(fh)
    df = obj if isinstance(obj, pd.DataFrame) else obj.get("df")
    return [sig(h) for h in detect_patterns(normalize_ohlcv(df), "1D", symbol)]


def test_golden_real_20microns():
    assert _real("20MICRONS") == [
        ["ascending_channel", "failed", None, 207.95, 72.9, "2026-04-19 18:30", "2026-07-20 18:30"],
        ["consolidation", "failed", 45, 233.53, 68.8, "2026-08-20 18:30", "2026-10-04 18:30"],
        ["descending_channel", "failed", None, 186.7407, 67.7, "2026-07-07 18:30", "2026-08-10 18:30"],
    ]


def test_golden_real_21stcenmgm():
    assert _real("21STCENMGM") == [
        ["consolidation", "confirmed", 55, 35.5, 71.9, "2026-05-26 18:30", "2026-07-20 18:30"],
        ["ascending_channel", "failed", None, 46.49, 67.4, "2026-07-08 18:30", "2026-08-18 18:30"],
        ["bear_flag", "forming", None, 37.24, 62.5, "2026-08-24 18:30", "2026-10-04 18:30"],
    ]


def test_golden_real_360one():
    assert _real("360ONE") == [
        ["ascending_channel", "failed", None, 1196.8523, 80.8, "2026-04-20 18:30", "2026-08-19 18:30"],
        ["rising_wedge", "failed", None, 1045.2905, 65.8, "2026-04-06 18:30", "2026-09-27 18:30"],
    ]


def test_golden_daily_bar_dates_use_ist_session():
    """18:30Z daily bars belong to the next IST session; hit dates must shift.

    The geometry is identical to ``_sine_base`` (same positions), only the bar
    stamps move to IST midnight, so every emitted date must be one day later
    than the 00:00Z golden with no time-of-day suffix leaking through.
    """
    closes = _sine_base()
    df = frame(closes)
    df.index = pd.date_range("2024-01-01 18:30", periods=len(df), freq="D", tz="UTC")
    hits = detect_patterns(normalize_ohlcv(df), "1D", "SYN")
    sigs = [sig(h) for h in hits]
    # Mirrors the refreshed 00:00Z sine_base golden, every date +1 day; per changed
    # entry: rectangle x3 status failed -> forming, triple_bottom/double_bottom
    # dropped by the causal decision-bar gate, triple_top end 02-16 -> 02-18 and
    # status forming -> failed, engulfing x2 status confirmed -> forming.
    assert sigs == [
        ["rectangle", "forming", None, 102.5, 85.0, "2024-01-17", "2024-05-06"],
        ["rectangle", "forming", None, 102.5, 85.0, "2024-02-26", "2024-05-06"],
        ["rectangle", "forming", None, 102.5, 85.0, "2024-04-06", "2024-05-06"],
        ["consolidation", "forming", 119, 102.5, 80.6, "2024-01-22", "2024-05-20"],
        ["triple_top", "failed", None, 97.5, 75.0, "2024-01-07", "2024-02-18"],
        ["bullish_engulfing", "forming", None, 98.5979, 47.5, "2024-05-16", "2024-05-17"],
        ["bearish_engulfing", "forming", None, 101.4021, 47.5, "2024-05-06", "2024-05-07"],
    ]


# ---------------------------------------------------------------------------
# Pre-gate contract: every registered detector must have a threshold, and the
# gate must be a no-op for frames at/above it (covered by the goldens above).
# ---------------------------------------------------------------------------


def test_pregate_covers_every_detector():
    registered = sorted(pid for pid, _ in DETECTORS)
    assert sorted(PATTERN_MIN_BARS) == registered
    assert set(PATTERN_MIN_BARS) <= set(PATTERN_CATALOG)
    assert all(isinstance(v, int) and v >= 0 for v in PATTERN_MIN_BARS.values())


@pytest.mark.parametrize("n", [24, 30, 40, 59, 60, 120])
def test_pregate_short_frames_match_ungated(n: int, monkeypatch):
    """Engine pre-gate is a no-op: gate-on == gate-off on short 1M frames.

    ``1M`` has ``min_bars=24``, so frames with ``24 <= n < 60`` reach the
    detectors while gates (up to 60) actually skip some of them.
    """
    import chart_patterns.engine as E

    rng = np.random.default_rng(7)
    closes = 50 + np.cumsum(rng.normal(0, 0.8, n))
    df = frame(closes)
    gated = [sig(h) for h in detect_patterns(normalize_ohlcv(df), "1M", "S")]
    monkeypatch.setattr(E, "PATTERN_MIN_BARS", {})
    ungated = [sig(h) for h in detect_patterns(normalize_ohlcv(df), "1M", "S")]
    assert gated == ungated
