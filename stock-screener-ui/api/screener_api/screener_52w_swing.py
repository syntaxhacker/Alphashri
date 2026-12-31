"""Causal 52W swing indicators, gates and evidence labels.

Pure functions over a symbol's 1D Upstox candle frame. Every feature uses only
bars <= the as-of bar; baselines for ratio/momentum features explicitly exclude
the signal bar. Canonical ``trading.indicators`` functions supply RSI, ADX, ATR
and EMA — never a re-implementation.

Thresholds come from ``trading/week52/swing_defaults.py`` (single source); the
trading liquidity floor and display trade expressions are local to this module.
"""
from __future__ import annotations

import math
from typing import Any

import numpy as np
import pandas as pd

from chart_patterns._ist_date import ist_session_dates
from trading.indicators import adx, atr, ema, rsi
from trading.week52.swing_defaults import HighSwingDefaults, LowOptionsSwingDefaults

_HIGH_DEFAULTS = HighSwingDefaults()
_LOW_DEFAULTS = LowOptionsSwingDefaults()
HIGH_DIST_HIGH_PCT_MAX = _HIGH_DEFAULTS.entry_threshold_pct
HIGH_DIST_LOW_PCT_MIN = _HIGH_DEFAULTS.dist_low_pct_min
HIGH_VOL_RATIO20_MIN = _HIGH_DEFAULTS.vol_ratio20_min
HIGH_GAP_PCT_MIN = _HIGH_DEFAULTS.overnight_gap_pct_min
LOW_DIST_LOW_PCT_MAX = _LOW_DEFAULTS.dist_to_52w_low_pct_max
LOW_RSI14_MAX = _LOW_DEFAULTS.rsi14_max
LOW_VOL_RATIO20_MIN = _LOW_DEFAULTS.vol_ratio20_min
MIN_TURNOVER20_INR = _HIGH_DEFAULTS.min_turnover20_inr
TOUCH_BAND_PCT = 0.5
HIGH_TRADE_EXPRESSION = (
    "52W HIGH — CASH LONG: long NSE_EQ cash equity on the causal 52W-high "
    "breakout/retest gate; SL 2% / TP 3% / max hold 30 daily bars."
)
LOW_TRADE_EXPRESSION = (
    "52W LOW — OPTIONS ONLY: defined-risk long ATM CE (monthly last-Thursday "
    "expiry >=7 DTE), exit <=15 trading days or 2x premium target. NEVER cash "
    "long / short stock; long PE breakdown continuation is rejected."
)

HIGH_SECTION = "52W HIGH — CASH LONG"
LOW_SECTION = "52W LOW — OPTIONS ONLY"
LOOKBACK_BARS = 252
VOL_BASELINE_BARS = 20
RSI_PERIOD = 14
ADX_PERIOD = 14
ATR_PERIOD = 14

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

HIGH_RULE = (
    "HIGH_CASH_LONG_V1: (dist_high_pct<=3 OR new_high) AND dist_low_pct>=100 "
    "AND vol_ratio20>=1.5 AND gap_pct>=0.5 AND turnover20>=10000000"
)
LOW_RULE = (
    "LOW_OPTIONS_ONLY_CE_REVERSAL_V1: dist_low_pct<=3 AND rsi14<40 AND close_up "
    "AND rsi_rising AND mom5>0 AND vol_ratio20>=0.9 AND turnover20>=10000000; "
    "long ATM CE >=7 DTE <=15d hold / 2x target; LONG_PE_CONTINUATION rejected"
)


def _series(values: list[float | None], index: pd.Index) -> pd.Series:
    return pd.Series(values, index=index, dtype="float64")


def _number(value: Any, digits: int = 4) -> float | None:
    try:
        fval = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(fval):
        return None
    return round(fval, digits)


def clip_frame_to_as_of(frame: pd.DataFrame, as_of: Any = None) -> pd.DataFrame:
    """Return only bars whose IST session date (or UTC timestamp) is <= as_of."""
    if as_of is None or frame is None or getattr(frame, "empty", True):
        return frame
    if not isinstance(frame.index, pd.DatetimeIndex):
        return frame
    text = str(as_of).strip()
    if len(text) == 10 and text[4] == "-" and text[7] == "-":
        sessions = ist_session_dates(frame.index)
        keep = [i for i, session in enumerate(sessions) if session <= text]
        return frame.iloc[: len(keep)]
    try:
        stamp = pd.Timestamp(text)
        if stamp.tzinfo is None:
            stamp = stamp.tz_localize("UTC")
        elif frame.index.tz is not None:
            stamp = stamp.tz_convert(frame.index.tz)
        elif frame.index.tz is None:
            return frame[frame.index <= stamp.tz_localize(None)]
        return frame[frame.index <= stamp]
    except Exception:
        return frame


def compute_swing_indicator_series(frame: pd.DataFrame) -> dict[str, pd.Series]:
    """Causal per-bar feature series for a 1D Upstox frame (bars <= each bar)."""
    if frame is None or getattr(frame, "empty", True):
        return {key: pd.Series(dtype="float64") for key in INDICATOR_KEYS}
    df = frame.sort_index() if isinstance(frame.index, pd.DatetimeIndex) else frame
    idx = df.index
    close = pd.to_numeric(df["close"], errors="coerce").astype("float64")
    high = pd.to_numeric(df["high"], errors="coerce").astype("float64")
    low = pd.to_numeric(df["low"], errors="coerce").astype("float64")
    open_ = (
        pd.to_numeric(df["open"], errors="coerce").astype("float64")
        if "open" in df.columns
        else pd.Series(np.nan, index=idx, dtype="float64")
    )
    volume = (
        pd.to_numeric(df["volume"], errors="coerce").astype("float64")
        if "volume" in df.columns
        else pd.Series(np.nan, index=idx, dtype="float64")
    )
    n = len(df)

    high_prior = high.shift(1).rolling(LOOKBACK_BARS, min_periods=LOOKBACK_BARS).max()
    low_prior = low.shift(1).rolling(LOOKBACK_BARS, min_periods=LOOKBACK_BARS).min()
    dist_high = (high_prior - close) / close * 100.0
    dist_low = (close - low_prior) / low_prior * 100.0
    # Causal overnight open gap (high_engine.py:376-379): open[t] vs close[t-1].
    prev_close = close.shift(1)
    gap_pct = ((open_ - prev_close) / prev_close * 100.0).where(
        prev_close > 0
    )

    touch_band = 1.0 - TOUCH_BAND_PCT / 100.0
    bars_since_touch_values: list[float] = [np.nan] * n
    last_touch = None
    high_prior_values = high_prior.to_numpy(dtype="float64")
    high_values = high.to_numpy(dtype="float64")
    for i in range(LOOKBACK_BARS, n):
        hp = high_prior_values[i]
        if math.isfinite(hp) and hp > 0 and math.isfinite(high_values[i]) and high_values[i] >= hp * touch_band:
            last_touch = i
        if last_touch is not None:
            bars_since_touch_values[i] = float(i - last_touch)

    # Prior-20 mean volume[t-20:t-1] (NOT the 20-bar-lagged volume[t-39:t-20]
    # used by high_engine.py research); matches the locked backtest adapter.
    vol_baseline = volume.shift(1).rolling(VOL_BASELINE_BARS, min_periods=VOL_BASELINE_BARS).mean()
    vol_ratio = volume / vol_baseline.where(vol_baseline > 0)
    turnover20 = (close * volume).rolling(VOL_BASELINE_BARS, min_periods=VOL_BASELINE_BARS).mean()

    rsi_vals = rsi(close.tolist(), RSI_PERIOD, full=True)
    adx_vals = adx(high.tolist(), low.tolist(), close.tolist(), ADX_PERIOD, full=True)
    atr_vals = atr(high.tolist(), low.tolist(), close.tolist(), ATR_PERIOD, full=True)
    # Canonical scalar warmups: Wilder RSI needs period+1 closes, ADX needs +2.
    rsi_series = _series(rsi_vals, idx)
    if n < RSI_PERIOD + 1:
        rsi_series.iloc[:] = np.nan
    adx_series = _series(adx_vals, idx)
    if n < ADX_PERIOD + 2:
        adx_series.iloc[:] = np.nan
    atr_series = _series(atr_vals, idx)
    atr_pct = atr_series / close * 100.0
    atr_pct = atr_pct.where(close > 0)

    def _mom(bars: int) -> pd.Series:
        base = close.shift(bars)
        return (close / base.where(base > 0) - 1.0) * 100.0

    return {
        "high_52w_prior": high_prior,
        "low_52w_prior": low_prior,
        "dist_high_pct": dist_high,
        "dist_low_pct": dist_low,
        "gap_pct": gap_pct,
        "bars_since_touch": _series(bars_since_touch_values, idx),
        "rsi14": rsi_series,
        "adx14": adx_series,
        "vol_ratio20": vol_ratio,
        "ema20": _series(ema(close.tolist(), 20, full=True), idx),
        "ema50": _series(ema(close.tolist(), 50, full=True), idx),
        "ema200": _series(ema(close.tolist(), 200, full=True), idx),
        "atr14_pct": atr_pct,
        "mom5": _mom(5),
        "mom20": _mom(20),
        "mom60": _mom(60),
        "turnover20": turnover20,
    }


def compute_swing_indicators(frame: pd.DataFrame, as_of: Any = None) -> dict[str, float | None]:
    """Latest causal indicator values; None wherever the frame lacks warmup/data."""
    clipped = clip_frame_to_as_of(frame, as_of)
    series = compute_swing_indicator_series(clipped)
    out: dict[str, float | None] = {}
    for key in INDICATOR_KEYS:
        val = series[key].iloc[-1] if not series[key].empty else None
        out[key] = _number(val, 2 if key == "turnover20" else 4)
    return out


def compute_swing_signals(frame: pd.DataFrame, as_of: Any = None) -> dict[str, bool | None]:
    """Causal confirmation booleans used by the two gates; ADX is display-only."""
    clipped = clip_frame_to_as_of(frame, as_of)
    if clipped is None or len(clipped) < 2:
        return {"new_high": None, "close_up": None, "rsi_rising": None, "adx_display_only": True}
    close = pd.to_numeric(clipped["close"], errors="coerce").astype("float64")
    series = compute_swing_indicator_series(clipped)
    prior_close_high = close.shift(1).rolling(LOOKBACK_BARS, min_periods=LOOKBACK_BARS).max()
    new_high = (
        bool(close.iloc[-1] > prior_close_high.iloc[-1])
        if pd.notna(prior_close_high.iloc[-1])
        else None
    )
    rsi_now, rsi_prev = series["rsi14"].iloc[-1], series["rsi14"].iloc[-2]
    rsi_rising = bool(rsi_now > rsi_prev) if pd.notna(rsi_now) and pd.notna(rsi_prev) else None
    return {
        "new_high": new_high,
        "close_up": bool(close.iloc[-1] > close.iloc[-2]),
        "rsi_rising": rsi_rising,
        "adx_display_only": True,
    }


def _check(indicators: dict, signals: dict, reasons: list[str], key: str,
           limit: float, *, op: str, label: str | None = None) -> bool:
    value = indicators.get(key)
    if value is None:
        reasons.append(f"indicator unavailable: {key}")
        return False
    passed = {
        ">=": value >= limit,
        "<=": value <= limit,
        ">": value > limit,
        "<": value < limit,
    }[op]
    display = label or key
    reasons.append(f"{display}={value:.4f} {op} {limit:g}" if passed
                   else f"{display}={value:.4f} fails {op} {limit:g}")
    return passed


def _gate_template(rule: str, thresholds: dict) -> dict:
    return {"passed": False, "rule": rule, "thresholds": dict(thresholds), "reasons": []}


def evaluate_high_gate(indicators: dict, signals: dict) -> dict:
    thresholds = {
        "dist_high_pct_max": HIGH_DIST_HIGH_PCT_MAX,
        "dist_low_pct_min": HIGH_DIST_LOW_PCT_MIN,
        "vol_ratio20_min": HIGH_VOL_RATIO20_MIN,
        "gap_pct_min": HIGH_GAP_PCT_MIN,
        "turnover20_min_inr": MIN_TURNOVER20_INR,
    }
    gate = _gate_template(HIGH_RULE, thresholds)
    reasons = gate["reasons"]
    dist_high = indicators.get("dist_high_pct")
    base_near = dist_high is not None and dist_high <= thresholds["dist_high_pct_max"]
    base_new_high = signals.get("new_high") is True
    if base_near or base_new_high:
        parts = []
        if base_near:
            parts.append(f"dist_high_pct={dist_high:.4f} <= {thresholds['dist_high_pct_max']:g}")
        if base_new_high:
            parts.append("new_high=True")
        reasons.append("base_event: " + " | ".join(parts))
    else:
        if dist_high is None:
            reasons.append("indicator unavailable: dist_high_pct")
        reasons.append(f"base_event failed: dist_high_pct>{thresholds['dist_high_pct_max']:g} and new_high=False")

    checks = [
        _check(indicators, signals, reasons, "dist_low_pct", thresholds["dist_low_pct_min"], op=">="),
        _check(indicators, signals, reasons, "vol_ratio20", thresholds["vol_ratio20_min"], op=">="),
        _check(indicators, signals, reasons, "gap_pct", thresholds["gap_pct_min"], op=">="),
        _check(indicators, signals, reasons, "turnover20", thresholds["turnover20_min_inr"], op=">=",
               label="turnover20_inr"),
    ]
    gate["passed"] = (base_near or base_new_high) and all(checks)
    gate["signals"] = dict(signals)
    return gate


def evaluate_low_gate(indicators: dict, signals: dict) -> dict:
    thresholds = {
        "dist_low_pct_max": LOW_DIST_LOW_PCT_MAX,
        "rsi14_max": LOW_RSI14_MAX,
        "vol_ratio20_min": LOW_VOL_RATIO20_MIN,
        "mom5_min": 0.0,
        "turnover20_min_inr": MIN_TURNOVER20_INR,
    }
    gate = _gate_template(LOW_RULE, thresholds)
    reasons = gate["reasons"]
    checks = [
        _check(indicators, signals, reasons, "dist_low_pct", thresholds["dist_low_pct_max"], op="<="),
        _check(indicators, signals, reasons, "rsi14", thresholds["rsi14_max"], op="<"),
        _check(indicators, signals, reasons, "vol_ratio20", thresholds["vol_ratio20_min"], op=">="),
        _check(indicators, signals, reasons, "mom5", thresholds["mom5_min"], op=">"),
        _check(indicators, signals, reasons, "turnover20", thresholds["turnover20_min_inr"], op=">=",
               label="turnover20_inr"),
    ]
    for key in ("close_up", "rsi_rising"):
        value = signals.get(key)
        if value is None:
            reasons.append(f"confirmation unavailable: {key}")
            checks.append(False)
        else:
            reasons.append(f"{key}={value}" if value else f"{key} failed")
            checks.append(bool(value))
    gate["passed"] = all(checks)
    gate["signals"] = dict(signals)
    gate["rejected_alternative"] = "LONG_PE_BREAKDOWN_CONTINUATION"
    gate["instrument"] = "OPTIONS_ONLY_LONG_ATM_CE"
    return gate


def high_expectancy_evidence() -> dict:
    """Research-only SL-first cash-long evidence; NOT deployable, no proven live edge."""
    return {
        "label": (
            "RESEARCH-ONLY SIMULATION — NOT DEPLOYABLE "
            "(SL-first conservative; full NSE_EQ 6Y 1D, causal)"
        ),
        "proxy": False,
        "deployable": False,
        "research_only": True,
        "universe": (
            "NSE_EQ EQ (full, liquidity >= INR 10,000,000 20d turnover; "
            "Dec-2026 static master excludes delisted names — survivorship bias)"
        ),
        "window": "2021-01-01..2026-12-24 (6Y daily Upstox 1D)",
        "rule": (
            "prior-252d-high base dist_high_pct<=3 AND dist_low_pct>=100 "
            "(prior-252d low) AND vol_ratio20>=1.5 "
            "(volume[t] / mean(volume[t-20:t-1])) AND gap_pct>=0.5 "
            "(overnight open gap) AND turnover20>=10000000"
        ),
        "trade": (
            "cash long, SL 2% / TP 3% / max 30 bars, close_t entry, SL-first "
            "same-bar tie-break, backtest/costs.py intraday STT 0.025% sell-only / stamp 0.003%"
        ),
        "train": None,
        "heldout": None,
        "full": {
            "expectancy_pct": -0.145404,
            "trades": 8234,
            "basis": "SL-first conservative (same-bar SL+TP ties resolved as SL)",
            "tp_first_optimistic_pct": 0.790083,
        },
        "causality_probe": "PASS (bar-level only; not independent of config selection)",
        "optimistic_reference": {
            "lagged_vol_trades": 9729,
            "lagged_vol_sl_first_pct": -0.11225,
            "lagged_vol_tp_first_pct": 0.801,
            "same_bar_ties": 1731,
            "same_bar_tie_rate_pct": 17.79,
        },
        "note": (
            "RESEARCH-ONLY, NOT DEPLOYABLE; no proven live edge. Conservative "
            "SL-first tie-break is -0.145%/trade (8,234 trades, prior-20 volume "
            "baseline volume[t-20:t-1]); the +0.790% TP-first figure is an "
            "optimistic research-only tie-break artifact. The lagged-vol "
            "reproduction (9,729 trades, volume[t-39:t-20]) was -0.112% "
            "SL-first vs +0.801% TP-first with 1,731/9,729 (17.8%) same-bar "
            "SL+TP ties. Cost caveat: backtest/costs.py prices intraday STT "
            "0.025% sell-only + stamp 0.003%, while actual delivery swing trades "
            "pay STT 0.1% buy+sell and higher stamp (~0.20pp drag/trade, not "
            "modelled). The +2.484% trailing claim is NOT implemented by PR #877 "
            "and is ~97% an exact-limit-stop artifact (0 trailing exits, "
            "632/717 intrabar SL, 85/717 gap-open; bar low averages 1.72% below "
            "stop); with the correct prior-20 volume baseline 649 trades +2.1196% "
            "falls to +0.6298% moderate / -0.6668% conservative haircuts. "
            "Thresholds were fitted on the same 2021-26 sample; not walk-forward "
            "validated on a survivorship-free universe."
        ),
    }


def low_expectancy_evidence() -> dict:
    """Phase 1 Lane B proxy evidence — explicitly NOT filled option history."""
    return {
        "label": "PROXY, NOT FILLED OPTION BACKTEST",
        "proxy": True,
        "data_gap": _LOW_DEFAULTS.data_gap_caveat + (
            " Only one day of local DB chain snapshots exists; no fabricated historical "
            "option P&L is shown."
        ),
        "universe": "50 NIFTY50 equities + NIFTY index, 2021-01-01..2026-12-24",
        "signal": (
            "prior bar close <=3% above 252d low, RSI14<40; confirmation close_up, "
            "rsi_rising, mom5>0, vol_ratio20>=0.9"
        ),
        "trade": "long ATM CE >=7 DTE, <=15 trading-day hold or 2x premium target",
        "train": {"expectancy_inr_per_lot": 6174.04, "trades": 17, "pf": 2.83, "win_rate_pct": 64.71},
        "heldout": {"expectancy_inr_per_lot": 7063.05, "trades": 63, "pf": 2.397, "win_rate_pct": 52.38},
        "full": {"expectancy_inr_per_lot": 6874.13, "trades": 80, "pf": 2.463, "win_rate_pct": 55.0},
        "rejected_alternative": "LONG_PE_BREAKDOWN_CONTINUATION (held-out -577.96 INR/lot, PF 0.752)",
        "causality_probe": "PASS",
        "note": (
            "PROXY only: IV=1.0x trailing realized vol (real 52W-low IV is richer), 17 train "
            "trades, 23/80 entries have synthetic premium <INR 10 with wide real bid-ask."
        ),
    }
