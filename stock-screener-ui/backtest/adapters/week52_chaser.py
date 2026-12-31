"""Week52Chaser candle adapter (plug-and-play alternative to the legacy sim path).

Replicates, bar-for-bar over arrays, the legacy Week52 chaser behaviour that
used to live in ``backtest.strategies.week52_chaser`` /
``run_single_stock_backtest``:

- The 52W high tracker appends the current bar's high, caps its list at 252,
  then computes the max *excluding* the current bar. Over the full frame that
  is ``high.shift(1).rolling(251).max()`` at bar ``i`` (bars ``i-251..i-1``);
  verified identical to ``Week52HighTracker`` on the golden frame.
- Bars are skipped until the tracker holds ``min_periods=20`` highs.
- Cooldown is incremented *before* the entry check on bars where flat, then
  snapshotted (``bars_since_exit < cooldown_bars``).
- Entry is checked before exit on the same bar; an entry bar is immediately
  exit-checked with ``bars_in_trade`` incremented to 1 and the peak updated
  from that bar's high.
- Exit priority is the legacy if/elif chain (trailing activation mutates state
  first, then TP / TRAILING_STOP / SL / MAX_HOLDING / NEW_52W_HIGH). Fills are
  at the signal bar's close: the legacy ``_check_and_exit_if_needed`` exits at
  ``close_price`` and ``_common_exit_long`` records that price, so there is no
  intrabar SL/TP level fill (and no ``first_hit``) to replicate.
- A position still open at the last bar is dropped (legacy ``on_stop`` is a
  no-op); no end-of-data forced close.
"""

from __future__ import annotations

import logging
from datetime import datetime
from typing import Any, Dict, List, Optional

import numpy as np
import pandas as pd

from trading.week52.defaults import CHASER_ADX_MIN, CHASER_RSI_HI, CHASER_VOLUME_MULT, ChaserDefaults
from trading.week52.math import pct_from_52w_low
from trading.week52.swing_defaults import HighSwingDefaults
from trading.week52_utils import Week52HighTracker  # noqa: F401  (tracker semantics reference)
from trading.week52_utils import get_date_from_ns

from backtest.candle_engine import CandleData, build_trade_record, resolve_trade_context

# Legacy logger name, so handlers/levels for the sim path apply identically.
logger = logging.getLogger("backtest.strategies.week52_chaser")

__all__ = ["Week52ChaserCandleAdapter", "CandleData", "build_trade_record", "rolling_52w_high_array"]


def rolling_52w_high_array(highs) -> List[Optional[float]]:
    """52W high per bar matching ``Week52HighTracker(period=252, min_periods=20)``.

    Tracker state after bar ``i`` is the last 252 highs including bar ``i``;
    excluding the current bar leaves ``highs[max(0, i-251):i]`` (at most 251
    values), i.e. ``shift(1)`` then a 251-wide rolling max. Bar 0 is ``None``.
    """
    rolled = pd.Series(np.asarray(highs, dtype=float)).shift(1).rolling(window=251, min_periods=1).max()
    return [None if pd.isna(v) else float(v) for v in rolled]


def _resolve_params(params: Dict[str, Any]) -> Dict[str, Any]:
    params = params or {}
    return {
        "entry_threshold_pct": float(params.get("entry_threshold_pct", ChaserDefaults.entry_threshold_pct)),
        "stop_loss_pct": float(params.get("stop_loss_pct", ChaserDefaults.sl_pct)),
        "take_profit_pct": float(params.get("take_profit_pct", ChaserDefaults.tp_pct)),
        "enable_trailing_stop": bool(params.get("enable_trailing_stop", ChaserDefaults.enable_trailing_stop)),
        "trailing_stop_pct": float(params.get("trailing_stop_pct", ChaserDefaults.trailing_stop_pct)),
        "trailing_activation_pct": float(params.get("trailing_activation_pct", ChaserDefaults.trailing_activation_pct)),
        "max_holding_days": int(params.get("max_holding_days", ChaserDefaults.max_holding_days)),
        "cooldown_days": int(params.get("cooldown_days", ChaserDefaults.cooldown_days)),
        "trade_size": int(params.get("trade_size", 100)),
        "enable_filters": bool(params.get("enable_filters", ChaserDefaults.enable_filters)),
        # Absent flag means OFF (single source: HighSwingDefaults.enable_swing_gates).
        # One-arg params.get keeps the canonical defaults-parity guard unchanged,
        # while an explicit False still overrides a future True default.
        "enable_swing_gates": bool(
            params.get("enable_swing_gates", HighSwingDefaults.enable_swing_gates)
        ),
    }


def _precalc_swing_gate_arrays(lows, volumes, closes):
    """Causal prior-252 low, prior-20 volume mean and 20-bar turnover.

    Definitions match api/screener_api/screener_52w_swing.py exactly:
    - low[t-252:t-1] min (excludes signal bar)
    - volume[t] / mean(volume[t-20:t-1]) (prior-20 mean, NOT 20-bar-lagged)
    - mean(close*volume, 20 bars <= signal)
    """
    low_s = pd.Series(np.asarray(lows, dtype=float))
    vol_s = pd.Series(np.asarray(volumes, dtype=float))
    close_s = pd.Series(np.asarray(closes, dtype=float))
    return (
        low_s.shift(1).rolling(window=HighSwingDefaults.window_bars, min_periods=HighSwingDefaults.window_bars).min().to_numpy(dtype=float),
        vol_s.shift(1).rolling(window=20, min_periods=20).mean().to_numpy(dtype=float),
        (close_s * vol_s).rolling(window=20, min_periods=20).mean().to_numpy(dtype=float),
    )


def _swing_gates_pass(
    low_252_prev, vol_avg20, volume, close_price, open_price, prev_close, turnover20
) -> bool:
    """Locked Phase-1 causal gates; all inputs use bars <= signal."""
    if not (
        np.isfinite(low_252_prev) and low_252_prev > 0
        and np.isfinite(vol_avg20) and vol_avg20 > 0
        and np.isfinite(volume) and volume >= 0
        and np.isfinite(turnover20)
        and np.isfinite(prev_close) and prev_close > 0
        and np.isfinite(open_price)
    ):
        return False
    dist_low_pct = pct_from_52w_low(float(low_252_prev), close_price)
    vol_ratio20 = float(volume) / float(vol_avg20)
    # Overnight open gap (high_engine.py:_compute_indicators, run_sweep.py):
    # 100*(open[t] - close[t-1]) / close[t-1] >= 0.5%.
    overnight_gap_pct = 100.0 * (float(open_price) - float(prev_close)) / float(prev_close)
    return (
        dist_low_pct >= HighSwingDefaults.dist_low_pct_min
        and vol_ratio20 >= HighSwingDefaults.vol_ratio20_min
        and overnight_gap_pct >= HighSwingDefaults.overnight_gap_pct_min
        and float(turnover20) >= HighSwingDefaults.min_turnover20_inr
    )


def _precalc_filter_arrays(highs, lows, closes, volumes):
    """ADX/RSI/20d volume baseline (shifted), aligned positionally like on_start."""
    from trading.indicators import adx as _adx
    from trading.indicators import rsi as _rsi

    high_s = pd.Series(np.asarray(highs, dtype=float))
    low_s = pd.Series(np.asarray(lows, dtype=float))
    close_s = pd.Series(np.asarray(closes, dtype=float))
    vol_s = pd.Series(np.asarray(volumes, dtype=float))
    return (
        np.asarray(_adx(high_s, low_s, close_s), dtype=float),
        np.asarray(_rsi(close_s), dtype=float),
        vol_s.rolling(window=20).mean().shift(1).to_numpy(dtype=float),
    )


class Week52ChaserCandleAdapter:
    """Array re-implementation of the legacy 52W Chaser daily strategy."""

    def run_on_candles(self, candles, params: dict, symbol: str) -> List[Dict]:
        p = _resolve_params(params)
        if isinstance(candles, pd.DataFrame):
            candles = CandleData.from_frame(candles)
        n = len(candles)
        if n == 0:
            return []

        highs = np.asarray(candles.high, dtype=float)
        lows = np.asarray(candles.low, dtype=float)
        opens = np.asarray(candles.open, dtype=float)
        closes = np.asarray(candles.close, dtype=float)
        volumes = np.asarray(candles.volume, dtype=float)
        ts_ns = np.asarray(candles.ts_ns)

        enable_filters = p["enable_filters"]
        enable_swing_gates = p["enable_swing_gates"]
        if enable_swing_gates:
            low_252_arr, swing_vol_avg_arr, turnover20_arr = _precalc_swing_gate_arrays(
                lows, volumes, closes
            )
            # Screener's prior-252d high baseline (excludes signal bar); the legacy
            # tracker remains untouched for the ungated parity-golden path.
            prior_high_252_arr = (
                pd.Series(highs)
                .shift(1)
                .rolling(window=HighSwingDefaults.window_bars, min_periods=HighSwingDefaults.window_bars)
                .max()
                .to_numpy(dtype=float)
            )
        else:
            low_252_arr = swing_vol_avg_arr = turnover20_arr = None
            prior_high_252_arr = None
        # UTC calendar date per bar, exactly as get_date_from_ns(ts_ns[i]).date():
        # integer day arithmetic on the UTC nanoseconds (independent of the
        # index tz, which direct CandleData construction does not normalise).
        bar_dates = (ts_ns // 86_400_000_000_000).astype("datetime64[D]").astype(object)
        if enable_filters:
            adx_arr, rsi_arr, vol_avg_arr = _precalc_filter_arrays(highs, lows, closes, volumes)
            # Legacy lookup resolves a bar's UTC date to the LAST frame row with
            # that (normalized) date; precompute that mapping once.
            last_pos_by_date: Dict[Any, int] = {}
            for pos, day in enumerate(bar_dates):
                last_pos_by_date[day] = pos
        else:
            adx_arr = rsi_arr = vol_avg_arr = None
            last_pos_by_date = {}

        _veto_log_seen: set[str] = set()
        _exc_log_seen: set[type] = set()

        def _log_veto_once(key: str, msg: str, *args) -> None:
            # Rate-limit per-bar veto debug logs: emit first occurrence per reason
            # per run to avoid tight-loop spam while preserving observability.
            if key in _veto_log_seen:
                return
            _veto_log_seen.add(key)
            logger.debug(msg, *args)

        def filters_pass(i: int, bar_date) -> bool:
            try:
                if adx_arr is None:
                    _log_veto_once(
                        "indicators_not_precalculated",
                        "chaser backtest filter veto: indicators not precalculated",
                    )
                    return False
                idx = last_pos_by_date.get(bar_date)
                if idx is None:
                    _log_veto_once(
                        "no_bar",
                        "chaser backtest filter veto: no bar for %s",
                        bar_date,
                    )
                    return False
                adx_val = adx_arr[idx] if idx < len(adx_arr) else np.nan
                rsi_val = rsi_arr[idx] if idx < len(rsi_arr) else np.nan
                vol_avg_val = vol_avg_arr[idx] if idx < len(vol_avg_arr) else np.nan
                volume_val = volumes[idx] if idx < len(volumes) else np.nan
                if pd.isna(adx_val):
                    _log_veto_once(
                        "adx_nan",
                        "chaser backtest filter veto: adx NaN at %s",
                        bar_date,
                    )
                    return False
                if adx_val < CHASER_ADX_MIN:
                    return False
                if pd.isna(rsi_val):
                    _log_veto_once(
                        "rsi_nan",
                        "chaser backtest filter veto: rsi NaN at %s",
                        bar_date,
                    )
                    return False
                if rsi_val > CHASER_RSI_HI:
                    return False
                if pd.isna(vol_avg_val) or pd.isna(volume_val):
                    _log_veto_once(
                        "volume_nan",
                        "chaser backtest filter veto: volume NaN at %s",
                        bar_date,
                    )
                    return False
                # A non-positive baseline would make the ratio check below
                # vacuously true on volume-less data; the live gate vetoes it
                # (trading/week52_chaser_signals.py:_check_filters), so fail
                # closed here too.
                if vol_avg_val <= 0:
                    _log_veto_once(
                        "volume_nonpositive",
                        "chaser backtest filter veto: volume baseline %s at %s",
                        vol_avg_val,
                        bar_date,
                    )
                    return False
                if volume_val < vol_avg_val * CHASER_VOLUME_MULT:
                    return False
                return True
            except Exception as exc:
                exc_type = type(exc)
                if exc_type in _exc_log_seen:
                    return False
                _exc_log_seen.add(exc_type)
                logger.exception("chaser backtest filter veto: lookup error (fail closed)")
                return False

        high_52w_arr = rolling_52w_high_array(highs)

        trades: List[Dict] = []
        in_position = False
        entry_price: Optional[float] = None
        entry_52w_high: Optional[float] = None
        highest_since_entry: Optional[float] = None
        bars_in_trade = 0
        bars_since_exit = 0
        trailing_stop_active = False
        entry_time: Optional[datetime] = None

        for i in range(n):
            high_52w = high_52w_arr[i]
            if enable_swing_gates:
                high_52w = prior_high_252_arr[i] if np.isfinite(prior_high_252_arr[i]) else None
            tracker_len = min(i + 1, 252)
            if tracker_len < 20 or high_52w is None:
                continue

            # bar_time is pure in ts_ns[i]; build it only where it is read
            # (entry/exit) instead of on every bar.
            close_price = float(closes[i])
            high_price = float(highs[i])

            if not in_position:
                bars_since_exit += 1
            in_cooldown = bars_since_exit < p["cooldown_days"]

            # --- Entry (before exit, as in legacy on_bar) ---
            if not in_position and not in_cooldown:
                distance_to_52w_pct = ((high_52w - close_price) / close_price) * 100
                if distance_to_52w_pct <= p["entry_threshold_pct"]:
                    gates_ok = (
                        not enable_swing_gates
                        or _swing_gates_pass(
                            low_252_arr[i],
                            swing_vol_avg_arr[i],
                            volumes[i],
                            close_price,
                            opens[i],
                            closes[i - 1],
                            turnover20_arr[i],
                        )
                    )
                    if gates_ok and (not enable_filters or filters_pass(i, bar_dates[i])):
                        entry_price = close_price
                        entry_52w_high = float(high_52w)
                        highest_since_entry = close_price
                        bars_in_trade = 0
                        in_position = True
                        entry_time = get_date_from_ns(int(ts_ns[i]))
                        bars_since_exit = 0
                        trailing_stop_active = False

            # --- Exit management (same bar as entry, as in legacy) ---
            if not in_position:
                continue
            bars_in_trade += 1
            if highest_since_entry is None or high_price > highest_since_entry:
                highest_since_entry = high_price

            pnl_pct = ((close_price - entry_price) / entry_price) * 100

            if p["enable_trailing_stop"] and not trailing_stop_active:
                if close_price >= entry_52w_high:
                    trailing_stop_active = True

            exit_reason = None
            if not trailing_stop_active and pnl_pct >= p["take_profit_pct"]:
                exit_reason = "TP"
            elif p["enable_trailing_stop"] and trailing_stop_active and highest_since_entry:
                trailing_stop_price = highest_since_entry * (1 - p["trailing_stop_pct"] / 100)
                if close_price <= trailing_stop_price:
                    exit_reason = "TRAILING_STOP"
            elif not trailing_stop_active and pnl_pct <= -p["stop_loss_pct"]:
                exit_reason = "SL"
            elif bars_in_trade >= p["max_holding_days"]:
                exit_reason = "MAX_HOLDING"
            elif high_52w is not None and entry_52w_high is not None and high_52w > entry_52w_high * 1.10:
                exit_reason = "NEW_52W_HIGH"

            if exit_reason:
                rec = build_trade_record(
                    entry_price=float(entry_price),
                    exit_price=close_price,
                    entry_time=entry_time,
                    exit_time=get_date_from_ns(int(ts_ns[i])),
                    qty=p["trade_size"],
                    side="LONG",
                    exit_reason=exit_reason,
                    extra={
                        "52w_high": round(entry_52w_high, 2) if entry_52w_high is not None else None,
                        "trailing_active": bool(trailing_stop_active),
                    },
                    sl_price=None,
                    tp_price=None,
                    params=resolve_trade_context(params, symbol),
                )
                # Bar-count hold under an explicit name; hold_duration_minutes
                # is the real elapsed time the shared builder computes.
                rec["hold_bars_equivalent_minutes"] = bars_in_trade * 24 * 60
                trades.append(rec)
                entry_price = None
                entry_52w_high = None
                highest_since_entry = None
                bars_in_trade = 0
                in_position = False
                entry_time = None
                bars_since_exit = 0
                trailing_stop_active = False

        # Legacy on_stop is a no-op: a still-open position produces no trade.
        return trades
