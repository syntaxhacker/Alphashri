"""Causal 52W swing screener engine: indicators, gates, sections and honesty.

Synthetic deterministic 1D Upstox frames pin the no-look-ahead contract, the
HIGH cash-long / LOW options-only separation, null-on-missing semantics and the
market-data honesty labels.
"""
from __future__ import annotations

from datetime import timedelta
from unittest.mock import patch

import numpy as np
import pandas as pd
import pytest

import config
from api.screener_api import screener_52w
from api.screener_api import screener_52w_swing as swing
from chart_patterns._ist_date import ist_session_date

pytestmark = pytest.mark.unit

INDICATOR_KEYS = (
    "high_52w_prior",
    "low_52w_prior",
    "dist_high_pct",
    "dist_low_pct",
    "gap_pct",
    "bars_since_touch",
    "rsi14",
    "adx14",
    "vol_ratio20",
    "ema20",
    "ema50",
    "ema200",
    "atr14_pct",
    "mom5",
    "mom20",
    "mom60",
    "turnover20",
)


def _frame(close: np.ndarray, volume: np.ndarray, high: np.ndarray | None = None,
           low: np.ndarray | None = None, open_: np.ndarray | None = None) -> pd.DataFrame:
    """IST-midnight stamped 1D bars (18:30 UTC of the previous calendar day)."""
    days = pd.bdate_range("2024-01-02", periods=len(close))
    index = pd.DatetimeIndex([pd.Timestamp(d - timedelta(days=1)) + pd.Timedelta(hours=18, minutes=30)
                              for d in days], tz="UTC")
    high = high if high is not None else close * 1.008
    low = low if low is not None else close * 0.992
    open_ = open_ if open_ is not None else close * 0.999
    return pd.DataFrame(
        {"open": open_, "high": high, "low": low, "close": close, "volume": volume},
        index=index,
    )


def _high_frame(vol_ratio: float = 2.0, dist_low_pct: float = 180.0,
                target_high_gap_pct: float = 0.2, open_gap_pct: float = 0.6,
                n: int = 320) -> pd.DataFrame:
    """Deterministic causal 52W-high cash-long setup near the prior 252d high."""
    t = np.arange(n, dtype=float)
    low_level = 100.0
    close = np.full(n, low_level)
    close[:253] = 100.0 + 6.0 * np.sin(t[:253] / 9.0) + 0.03 * t[:253]
    # Ramp into the final bar and finish within ``target_high_gap_pct`` of prior high.
    prior_high = float(np.max(close[:253] * 1.008))
    target = prior_high * (1.0 - target_high_gap_pct / 100.0)
    ramp_start = 253
    ramp = np.linspace(close[ramp_start - 1], target, n - ramp_start)
    close[ramp_start:] = ramp
    close[-1] = target
    # Anchor 252d prior low to control dist_low_pct deterministically.
    desired_low = close[-1] / (1.0 + dist_low_pct / 100.0)
    low = close * 0.992
    low[:253] = np.minimum(low[:253], desired_low)
    high = np.maximum(close * 1.004, low + 0.1)
    high[:253] = np.minimum(high[:253], prior_high)
    high[-1] = max(close[-1], prior_high * 0.999)

    open_ = close * 0.999
    # Overnight open gap on the signal bar vs the previous bar's close.
    open_[-1] = close[-2] * (1.0 + open_gap_pct / 100.0)
    base_vol = 200_000.0
    volume = np.full(n, base_vol)
    volume[-1] = base_vol * vol_ratio
    return _frame(close, volume, high=high, low=low, open_=open_)


def _low_frame(vol_ratio: float = 1.2, n: int = 320) -> pd.DataFrame:
    """Deterministic causal 52W-low reversal setup (bounce off the prior low)."""
    t = np.arange(n, dtype=float)
    close = 210.0 - 0.30 * t + 1.5 * np.sin(t / 11.0)
    # Three-bar bounce: close_up, rsi_rising, mom5 > 0, still <=3% above 252d low.
    trough = float(np.min(close[-8:-3]))
    close[-4] = trough * 1.002
    close[-3] = trough * 1.006
    close[-2] = trough * 1.010
    close[-1] = trough * 1.018
    low = close * 0.995
    high = close * 1.003
    volume = np.full(n, 180_000.0)
    volume[-1] = 180_000.0 * vol_ratio
    return _frame(close, volume, high=high, low=low)


def test_causal_probe_future_corruption_has_zero_pre_cutoff_diff():
    frame = _low_frame()
    cutoff = 270
    corrupted = frame.copy()
    corrupted.iloc[cutoff:] = corrupted.iloc[cutoff:] * np.array([7.0, 7.0, 7.0, 7.0, 3.0]) + np.array([1234.0, 1234.0, 1234.0, 1234.0, 0.0])

    original_series = swing.compute_swing_indicator_series(frame)
    corrupted_series = swing.compute_swing_indicator_series(corrupted)
    pre_idx = frame.index[cutoff - 1]
    for key in INDICATOR_KEYS:
        a = original_series[key].loc[pre_idx]
        b = corrupted_series[key].loc[pre_idx]
        if pd.isna(a) and pd.isna(b):
            continue
        assert float(a) == pytest.approx(float(b), abs=0.0), key

    as_of_cutoff = ist_session_date(frame.index[cutoff - 1])
    clean_indicators = swing.compute_swing_indicators(frame, as_of=as_of_cutoff)
    clipped_corrupted = swing.compute_swing_indicators(corrupted, as_of=as_of_cutoff)
    assert clean_indicators == clipped_corrupted

    # Positive control: the corrupted bar itself must change the indicators.
    last_orig = swing.compute_swing_indicators(frame)
    last_corrupt = swing.compute_swing_indicators(corrupted)
    assert last_orig["ema20"] != last_corrupt["ema20"]


def test_high_gate_accepts_qualified_and_rejects_below_threshold_rows():
    good = swing.evaluate_high_gate(swing.compute_swing_indicators(_high_frame()),
                                    swing.compute_swing_signals(_high_frame()))
    assert good["passed"] is True
    assert good["thresholds"]["dist_low_pct_min"] == 100.0
    assert good["thresholds"]["vol_ratio20_min"] == 1.5
    assert good["thresholds"]["gap_pct_min"] == 0.5
    assert good["thresholds"]["turnover20_min_inr"] == 10_000_000

    low_vol = _high_frame(vol_ratio=0.8)
    gate_low_vol = swing.evaluate_high_gate(swing.compute_swing_indicators(low_vol),
                                            swing.compute_swing_signals(low_vol))
    assert gate_low_vol["passed"] is False
    assert any("vol_ratio20" in r for r in gate_low_vol["reasons"])

    small_gap = _high_frame(open_gap_pct=0.2)
    gate_gap = swing.evaluate_high_gate(swing.compute_swing_indicators(small_gap),
                                        swing.compute_swing_signals(small_gap))
    assert gate_gap["passed"] is False
    assert any("gap_pct" in r for r in gate_gap["reasons"])

    shallow = _high_frame(dist_low_pct=40.0)
    gate_shallow = swing.evaluate_high_gate(swing.compute_swing_indicators(shallow),
                                            swing.compute_swing_signals(shallow))
    assert gate_shallow["passed"] is False
    assert any("dist_low_pct" in r for r in gate_shallow["reasons"])


def test_high_gate_overnight_open_gap_threshold_and_missing_inputs():
    """Phase 1 gap_pct = 100*(open[t]-close[t-1])/close[t-1], gated >= +0.5%."""
    def _frame_with_open_gap(pct: float | None, *, drop_open: bool = False,
                             drop_prev_close: bool = False) -> pd.DataFrame:
        frame = _high_frame(target_high_gap_pct=0.2)
        if drop_prev_close:
            frame.iloc[-2, frame.columns.get_loc("close")] = np.nan
        frame.iloc[-1, frame.columns.get_loc("open")] = (
            np.nan if drop_open or pct is None or drop_prev_close
            else float(frame["close"].iloc[-2]) * (1.0 + pct / 100.0)
        )
        return frame

    small_gap = _frame_with_open_gap(0.2)
    small_gate = swing.evaluate_high_gate(swing.compute_swing_indicators(small_gap),
                                          swing.compute_swing_signals(small_gap))
    assert small_gate["passed"] is False
    assert any("gap_pct" in r and "0.5" in r for r in small_gate["reasons"])

    good_gap = _frame_with_open_gap(0.6)
    good_indicators = swing.compute_swing_indicators(good_gap)
    assert good_indicators["gap_pct"] == pytest.approx(0.6, abs=0.01)
    good_gate = swing.evaluate_high_gate(good_indicators,
                                         swing.compute_swing_signals(good_gap))
    assert good_gate["passed"] is True
    assert good_gate["thresholds"]["gap_pct_min"] == 0.5

    for frame in (_frame_with_open_gap(None, drop_open=True),
                  _frame_with_open_gap(None, drop_prev_close=True)):
        assert swing.compute_swing_indicators(frame)["gap_pct"] is None


def test_low_gate_requires_reversal_confirmations_and_options_only():
    frame = _low_frame()
    indicators = swing.compute_swing_indicators(frame)
    signals = swing.compute_swing_signals(frame)
    gate = swing.evaluate_low_gate(indicators, signals)
    assert gate["passed"] is True
    assert gate["rejected_alternative"] == "LONG_PE_BREAKDOWN_CONTINUATION"
    assert "NEVER cash long" in swing.LOW_TRADE_EXPRESSION
    assert "short stock" in swing.LOW_TRADE_EXPRESSION.lower()

    weak = _low_frame(vol_ratio=0.4)
    weak_gate = swing.evaluate_low_gate(swing.compute_swing_indicators(weak),
                                        swing.compute_swing_signals(weak))
    assert weak_gate["passed"] is False
    assert any("vol_ratio20" in r for r in weak_gate["reasons"])


def test_missing_indicators_are_null_never_zero():
    short = _frame(np.linspace(100.0, 110.0, 12), np.full(12, 100_000.0))
    indicators = swing.compute_swing_indicators(short)
    assert set(INDICATOR_KEYS).issubset(indicators)
    for key in ("high_52w_prior", "low_52w_prior", "dist_high_pct", "dist_low_pct",
                "bars_since_touch", "rsi14", "adx14", "ema50", "ema200",
                "vol_ratio20", "turnover20"):
        assert indicators[key] is None, key
    high_gate = swing.evaluate_high_gate(indicators, swing.compute_swing_signals(short))
    assert high_gate["passed"] is False
    assert any("unavailable" in r for r in high_gate["reasons"])


def test_high_section_honesty_and_gated_qualified_rows():
    ranges = {
        "QUALIFIED": {"high": 230.0, "low": 90.0, "close": 229.0,
                      "updated_at": "2026-12-24T18:30:00+05:30"},
        "WEAK": {"high": 230.0, "low": 90.0, "close": 225.0,
                 "updated_at": "2026-12-24T18:30:00+05:30"},
    }
    frames = {"QUALIFIED": _high_frame(), "WEAK": _high_frame(vol_ratio=0.8)}
    with patch.object(screener_52w, "load_all_52w_ranges", return_value=ranges), \
         patch.object(screener_52w, "_load_nse_eq_universe", return_value=set(frames)), \
         patch.object(screener_52w, "_create_upstox_api", return_value=(None, False)), \
         patch.object(screener_52w, "_enrich_with_tv_scanner_data"), \
         patch.object(screener_52w, "_enrich_with_touch_history"), \
         patch.object(screener_52w, "_fill_days_ago_from_upstox"), \
         patch.object(screener_52w, "_swing_1d_frame", side_effect=lambda sym, api=None: frames.get(sym)):
        data = screener_52w.fetch_52w_high_data(provider="other")

    assert data["section"] == "52W HIGH — CASH LONG"
    assert "cash long" in data["trade_expression"].lower()
    assert data["expectancy_evidence"]["proxy"] is False
    assert data["expectancy_evidence"]["deployable"] is False
    assert "RESEARCH-ONLY" in data["expectancy_evidence"]["label"]
    assert "NOT DEPLOYABLE" in data["expectancy_evidence"]["label"]
    assert "0.20pp" in data["expectancy_evidence"]["note"]
    assert "+2.484%" in data["expectancy_evidence"]["note"]
    assert data["expectancy_evidence"]["full"]["expectancy_pct"] == pytest.approx(-0.145404, abs=0.0001)
    assert data["expectancy_evidence"]["full"]["trades"] == 8234
    assert data["expectancy_evidence"]["full"]["tp_first_optimistic_pct"] == pytest.approx(0.790083, abs=0.0001)
    assert data["expectancy_evidence"]["train"] is None
    assert data["expectancy_evidence"]["heldout"] is None
    assert data["source"] == "upstox"
    assert data["as_of"] == ist_session_date(frames["QUALIFIED"].index[-1])
    assert data["delay_label"]
    assert isinstance(data["stale"], bool)
    assert data["range_updated_at"] == "2026-12-24T18:30:00+05:30"
    assert data["liquidity_excluded_count"] == 0

    rows = {r["symbol"]: r for r in data["approaching"] + data["touched"]}
    assert rows["QUALIFIED"]["swing_gate"]["passed"] is True
    assert rows["WEAK"]["swing_gate"]["passed"] is False
    assert set(INDICATOR_KEYS).issubset(rows["QUALIFIED"]["indicators"])
    assert [r["symbol"] for r in data["qualified"]] == ["QUALIFIED"]


def test_low_section_never_emits_cash_long_signal_and_marks_proxy():
    ranges = {
        "REVERSAL": {"high": 210.0, "low": 100.0, "close": 101.0,
                     "updated_at": "2026-12-24T18:30:00+05:30"},
    }
    frames = {"REVERSAL": _low_frame()}
    with patch.object(screener_52w, "load_all_52w_ranges", return_value=ranges), \
         patch.object(screener_52w, "_load_nse_eq_universe", return_value=set(frames)), \
         patch.object(screener_52w, "_swing_1d_frame", side_effect=lambda sym, api=None: frames.get(sym)):
        data = screener_52w.fetch_52w_low_data(provider="other")

    assert data["section"] == "52W LOW — OPTIONS ONLY"
    assert data["instrument"] == "OPTIONS_ONLY"
    assert "NEVER cash long" in data["trade_expression"]
    assert "short stock" in data["trade_expression"].lower()
    assert data["cash_long_signal"] is False
    assert data["expectancy_evidence"]["proxy"] is True
    assert "0 expired" in data["expectancy_evidence"]["data_gap"]
    assert data["source"] == "upstox"
    assert data["as_of"] == ist_session_date(frames["REVERSAL"].index[-1])
    assert data["delay_label"]
    assert isinstance(data["stale"], bool)
    assert data["range_updated_at"] == "2026-12-24T18:30:00+05:30"

    rows = data["approaching"] + data["touched"]
    assert rows
    for row in rows:
        assert row["section"] == "52W LOW — OPTIONS ONLY"
        assert row["swing_gate"]["passed"] is True
        assert row["trade_expression"] == data["trade_expression"]
        assert "cash" not in str(row.get("signal_side", "")).lower()
    assert [r["symbol"] for r in data["qualified"]] == ["REVERSAL"]


def test_liquidity_filter_reports_excluded_count():
    ranges = {"ILLIQUID": {"high": 230.0, "low": 90.0, "close": 229.0}}
    thin = _high_frame()
    thin["volume"] = 50.0
    with patch.object(screener_52w, "load_all_52w_ranges", return_value=ranges), \
         patch.object(screener_52w, "_load_nse_eq_universe", return_value=set(ranges)), \
         patch.object(screener_52w, "_create_upstox_api", return_value=(None, False)), \
         patch.object(screener_52w, "_enrich_with_tv_scanner_data"), \
         patch.object(screener_52w, "_enrich_with_touch_history"), \
         patch.object(screener_52w, "_fill_days_ago_from_upstox"), \
         patch.object(screener_52w, "_swing_1d_frame", return_value=thin):
        data = screener_52w.fetch_52w_high_data(provider="other")

    assert data["liquidity_excluded_count"] == 1
    assert data["qualified"] == []
    row = (data["approaching"] + data["touched"])[0]
    assert row["indicators"]["turnover20"] is not None
    assert row["indicators"]["turnover20"] < 10_000_000
    assert row["swing_gate"]["passed"] is False


def test_full_nse_eq_universe_filter_excludes_non_eq_and_keeps_high_prices():
    ranges = {
        "HIGHPRICE": {"high": 58000.0, "low": 20000.0, "close": 57000.0},
        "NON_EQ": {"high": 230.0, "low": 90.0, "close": 229.0},
    }
    calls = []
    with patch.object(screener_52w, "load_all_52w_ranges", return_value=ranges), \
         patch.object(screener_52w, "_load_nse_eq_universe", return_value={"HIGHPRICE"}), \
         patch.object(screener_52w, "_create_upstox_api", return_value=(None, False)), \
         patch.object(screener_52w, "_enrich_with_tv_scanner_data"), \
         patch.object(screener_52w, "_enrich_with_touch_history"), \
         patch.object(screener_52w, "_fill_days_ago_from_upstox"), \
         patch.object(screener_52w, "_swing_1d_frame",
                      side_effect=lambda sym, api=None: (calls.append(sym), _high_frame())[1]):
        data = screener_52w.fetch_52w_high_data(provider="other", profile_filters={"max_52w_gap": 20})

    assert calls == ["HIGHPRICE"]
    assert data["universe"]["price_cap"] is None
    assert data["universe"]["universe_excluded_count"] == 1
    assert "NON_EQ" in data["universe"]["universe_excluded_symbols"]
    rows = {r["symbol"]: r for r in data["approaching"] + data["touched"]}
    assert rows["NON_EQ"]["indicators"]["rsi14"] is None
    assert rows["HIGHPRICE"]["indicators"]["rsi14"] is not None
