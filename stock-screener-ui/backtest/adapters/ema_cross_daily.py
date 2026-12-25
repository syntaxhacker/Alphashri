"""Daily-bar (1D) long-hold EMA 9/21 candle adapter.

Array translation of the verified long-hold causal bar-close simulation:

* Continuous SMA-seeded EMA 9/21 over daily closes (no per-session reset, no
  intraday eligibility window, one bar per day).
* Long-only entry on a bullish cross ``prev_fast <= prev_slow and fast > slow``
  with a 6-daily-bar cooldown after the previous exit.
* Close-based 3% SL / 6% TP (RR 1:2); wicks never fill.
* Causal trailing stop: peak PnL updates while in position, arms once
  ``peak >= 2.0%``, exits ``TRAIL`` if ``pnl <= peak - 1.0%``.
* Exit priority mirrors the sweep: TP, SL, MAX_HOLD, REVERSE_CROSS, TRAIL.
* ``max_hold_bars=20`` force-exits at ``entry_i + 20``; ``<= 0`` disables it.
* No EOD flatten and no intraday session-clock gates; an open position at the
  end of the frame is booked ``END_OF_DATA`` at the last bar's close.
* Costs come from ``backtest/costs.py:calculate_trading_costs`` via the shared
  trade builder (intraday STT applied conservatively as in the sweep).
"""

from __future__ import annotations

from typing import Dict, List, Optional

from ..candle_engine import (
    build_trade_record,
    resolve_adapter_sl_tp,
    resolve_trade_context,
)
from trading.indicators import ema as _ema_values
from trading.indicators import ema_sma_seed as _ema_sma_seed
from .ema_cross import _restore_legacy_pnl

ADAPTER_ID = "ema_cross_daily"
DAILY_EMA_FAST_PERIOD = 9
DAILY_EMA_SLOW_PERIOD = 21
DAILY_SL_PCT = 3.0
DAILY_TP_PCT = 6.0
DAILY_TRAIL_ARM_PCT = 2.0
DAILY_TRAIL_GIVEBACK_PCT = 1.0
DAILY_COOLDOWN_BARS = 6
DAILY_MAX_HOLD_BARS = 20
DAILY_MIN_DAY_RETURN_PCT = 0.0


def _daily_ema(closes: List[float], period: int, full: bool) -> List[Optional[float]]:
    """SMA-seeded continuous EMA, with pandas-ta fallback for NaN closes."""
    if period < 1 or not closes:
        return [None] * len(closes)
    compute = _ema_sma_seed if all(v == v for v in closes) else _ema_values
    raw = compute(closes, period, full=True)
    return [float(v) if v is not None and v == v else None for v in raw]


class EmaCrossDailyCandleAdapter:
    """1D long-hold EMA 9/21 adapter over CandleData arrays."""

    def run_on_candles(self, candles, params: dict, symbol: str) -> List[Dict]:
        params = resolve_trade_context(params or {}, symbol)
        ema_fast_period = int(params.get("ema_fast_period", DAILY_EMA_FAST_PERIOD))
        ema_slow_period = int(params.get("ema_slow_period", DAILY_EMA_SLOW_PERIOD))
        sl_pct = float(params.get("stop_loss_pct", DAILY_SL_PCT))
        tp_pct = float(params.get("take_profit_pct", DAILY_TP_PCT))
        _rr_sl_tp = resolve_adapter_sl_tp(params, DAILY_SL_PCT, DAILY_TP_PCT)
        if _rr_sl_tp is not None:
            sl_pct, tp_pct = _rr_sl_tp
        trade_size = int(params.get("trade_size", 100))
        cooldown_bars = int(params.get("cooldown_bars", DAILY_COOLDOWN_BARS))
        max_hold_raw = params.get("max_hold_bars", DAILY_MAX_HOLD_BARS)
        try:
            max_hold_bars = None if max_hold_raw is None else int(max_hold_raw)
        except (TypeError, ValueError):
            max_hold_bars = DAILY_MAX_HOLD_BARS
        if max_hold_bars is not None and max_hold_bars <= 0:
            max_hold_bars = None
        min_day_return_pct = float(params.get("min_day_return_pct", DAILY_MIN_DAY_RETURN_PCT))
        exit_on_reverse_cross = bool(params.get("exit_on_reverse_cross", True))
        trail_arm_pct = float(params.get("trail_arm_pct", DAILY_TRAIL_ARM_PCT))
        trail_giveback_pct = float(params.get("trail_giveback_pct", DAILY_TRAIL_GIVEBACK_PCT))

        n = len(candles)
        closes = candles.close.tolist()
        fast = _daily_ema(closes, ema_fast_period, full=True)
        slow = _daily_ema(closes, ema_slow_period, full=True)

        trades: List[Dict] = []
        prev_f: Optional[float] = None
        prev_s: Optional[float] = None
        last_exit_bar = -10**9
        entry_i: Optional[int] = None
        entry_p: Optional[float] = None
        entry_time = None
        entry_ema_fast: Optional[float] = None
        entry_ema_slow: Optional[float] = None
        sl_price: Optional[float] = None
        tp_price: Optional[float] = None
        peak_pnl = 0.0
        trail_armed = False

        def book_exit(reason: str, exit_idx: int) -> None:
            nonlocal entry_i, entry_p, entry_time, entry_ema_fast, entry_ema_slow
            nonlocal sl_price, tp_price, peak_pnl, trail_armed
            exit_price = float(closes[exit_idx])
            rec = build_trade_record(
                entry_price=entry_p,
                exit_price=exit_price,
                entry_time=entry_time,
                exit_time=candles.ist_datetime(exit_idx),
                qty=trade_size,
                side="LONG",
                exit_reason=reason,
                extra={
                    "ema_fast": round(entry_ema_fast, 2),
                    "ema_slow": round(entry_ema_slow, 2),
                },
                sl_price=sl_price,
                tp_price=tp_price,
                params=params,
            )
            _restore_legacy_pnl(rec, entry_p, exit_price, trade_size, "LONG")
            trades.append(rec)
            entry_i = entry_p = entry_time = None
            entry_ema_fast = entry_ema_slow = sl_price = tp_price = None
            peak_pnl = 0.0
            trail_armed = False

        for i in range(n):
            f, s = fast[i], slow[i]
            if entry_i is not None:
                pnl_pct = (closes[i] - entry_p) / entry_p * 100.0
                if trail_arm_pct > 0:
                    if pnl_pct > peak_pnl:
                        peak_pnl = pnl_pct
                    if peak_pnl >= trail_arm_pct:
                        trail_armed = True
                reason = None
                if pnl_pct >= tp_pct:
                    reason = "TP"
                elif pnl_pct <= -sl_pct:
                    reason = "SL"
                elif max_hold_bars is not None and (i - entry_i) >= max_hold_bars:
                    reason = "MAX_HOLD"
                elif (
                    exit_on_reverse_cross
                    and prev_f is not None
                    and prev_s is not None
                    and prev_f >= prev_s
                    and f is not None
                    and s is not None
                    and f < s
                ):
                    reason = "REVERSE_CROSS"
                elif trail_armed and trail_giveback_pct > 0 and pnl_pct <= peak_pnl - trail_giveback_pct:
                    reason = "TRAIL"
                if reason is not None:
                    book_exit(reason, i)
                    last_exit_bar = i
                prev_f, prev_s = f, s
                continue

            if f is None or s is None or prev_f is None or prev_s is None:
                prev_f, prev_s = f, s
                continue
            bullish = prev_f <= prev_s and f > s
            if not bullish or (i - last_exit_bar) < cooldown_bars:
                prev_f, prev_s = f, s
                continue
            if min_day_return_pct > 0:
                prev_close = closes[i - 1] if i > 0 else None
                day_return = ((closes[i] - prev_close) / prev_close * 100.0) if prev_close else None
                if day_return is None or day_return < min_day_return_pct:
                    prev_f, prev_s = f, s
                    continue

            entry_i = i
            entry_p = float(closes[i])
            entry_time = candles.ist_datetime(i)
            entry_ema_fast = f
            entry_ema_slow = s
            sl_price = entry_p * (1.0 - sl_pct / 100.0)
            tp_price = entry_p * (1.0 + tp_pct / 100.0)
            peak_pnl = 0.0
            trail_armed = False
            prev_f, prev_s = f, s

        if entry_i is not None:
            book_exit("END_OF_DATA", n - 1)
        return trades
