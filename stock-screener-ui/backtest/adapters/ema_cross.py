"""EMA Cross candle adapter.

Faithful array translation of the legacy ``on_bar`` logic that used to live in
``backtest/strategies/ema_cross.py``. Verified against that code:

* EMA is ``trading.indicators.ema`` (pandas-ta): SMA-seeded at the period-th
  close, ``alpha = 2 / (period + 1)``, None during warm-up -- NOT the
  adjust=False first-close recurrence. The legacy loop recomputed it on the
  prefix of the current session's eligible closes, which is prefix-invariant,
  so a whole-session array here is value-identical.
* Per IST-date reset: close history, previous EMAs and cooldown all reset on
  the first bar of a new IST date, before any pre-open return. A position still
  open at that point (the prior session had no EOD bar) is booked as an EOD
  exit on the first bar of the new date instead of being carried into a
  restarted EMA history.
* Eligible closes are only bars with 09:15 <= IST time < 14:45. Pre-open bars
  never enter the EMA history; bars >= 14:45 exit EOD at their close and
  never enter it either.
* No signal/manage until the eligible-close count reaches ``ema_slow_period``.
* While in a position the previous-EMA pair is NOT updated (legacy returned
  before the update), so the first flat bar after an exit crosses against the
  stale entry-bar EMAs. Preserved deliberately.
* SL/TP are close-based (legacy ``_manage`` compared close PnL%), filled at
  the signal bar's close -- not at the SL/TP level and not on wicks. Hence no
  high/low ``first_hit`` scan: it would change exits.
* An open position is invalidated on the first opposite EMA cross bar with
  ``REVERSE_CROSS``, checked before close-based TP/SL so a same-bar flip wins;
  that bar starts the cooldown.
* Cooldown compares the global bar number (every frame row, 1-based).
"""

from __future__ import annotations

from typing import Dict, List, Optional

from ..candle_engine import (
    build_trade_record,
    is_daily_bar_frame,
    resolve_adapter_sl_tp,
    resolve_trade_context,
)
from ..costs import calculate_trading_costs
from trading.indicators import ema as _ema_values
from trading.indicators import ema_sma_seed as _ema_sma_seed

_MKT_OPEN_MIN = 9 * 60 + 15
_EOD_MIN = 14 * 60 + 45


def _restore_legacy_pnl(rec: Dict, entry_price: float, exit_price: float, qty: int, side: str) -> None:
    """Restore the legacy ``_exit`` PnL arithmetic.

    The legacy EMA-cross record never used the base mixin: entry/exit prices
    and PnL fields were left unrounded (only EMA/SL/TP were rounded to 2dp,
    and costs come pre-rounded from ``calculate_trading_costs``). Recompute
    with the same expressions so candle trades are float-identical to legacy
    -- except for SHORT costs, which are now charged side-aware.
    """
    qty = abs(qty)
    if side == "SHORT":
        gross_pnl = (entry_price - exit_price) * qty
        gross_pnl_pct = ((entry_price - exit_price) / entry_price) * 100 if entry_price else 0
    else:
        gross_pnl = (exit_price - entry_price) * qty
        gross_pnl_pct = ((exit_price - entry_price) / entry_price) * 100 if entry_price else 0
    # Thread the trade side (like build_trade_record/base) so SHORT entries are
    # charged STT on the sell (entry) leg and stamp duty on the buy (exit) leg.
    costs = calculate_trading_costs(entry_price, exit_price, qty, side=side)
    net_pnl = gross_pnl - costs["total_costs"]
    net_pnl_pct = (net_pnl / (entry_price * qty)) * 100 if qty != 0 and entry_price else 0
    rec["entry_price"] = entry_price
    rec["exit_price"] = exit_price
    rec["gross_pnl"] = gross_pnl
    rec["gross_pnl_pct"] = gross_pnl_pct
    rec["trading_costs"] = costs["total_costs"]
    rec["net_pnl"] = net_pnl
    rec["net_pnl_pct"] = net_pnl_pct


class EmaCrossCandleAdapter:
    """Array-candle equivalent of the legacy EMA-cross strategy."""

    def run_on_candles(self, candles, params: dict, symbol: str) -> List[Dict]:
        params = resolve_trade_context(params or {}, symbol)
        ema_fast_period = int(params.get("ema_fast_period", 9))
        ema_slow_period = int(params.get("ema_slow_period", 21))
        sl_pct = float(params.get("stop_loss_pct", 0.5))
        tp_pct = float(params.get("take_profit_pct", 1.5))
        _rr_sl_tp = resolve_adapter_sl_tp(params, 0.5, 1.5)
        if _rr_sl_tp is not None:
            sl_pct, tp_pct = _rr_sl_tp
        trade_size = int(params.get("trade_size", 100))
        enable_shorts = bool(params.get("enable_shorts", False))
        cooldown_bars = int(params.get("cooldown_bars", 3))

        # Intraday-only: EMA history resets per session and only 09:15-14:45
        # bars are eligible, so one bar per session can never warm up.
        if is_daily_bar_frame(candles):
            return []

        n = len(candles)
        closes = candles.close.tolist()
        ist_dates = candles.ist_date.astype(object).tolist()
        minutes = (candles.ist_hour * 60 + candles.ist_minute).tolist()

        # Whole-session EMA arrays over eligible closes only, grouped by
        # consecutive IST-date runs (legacy resets history on every run change).
        ema_fast_by_idx: List[Optional[float]] = [None] * n
        ema_slow_by_idx: List[Optional[float]] = [None] * n
        eligible_pos: List[int] = [-1] * n
        run_start = 0
        while run_start < n:
            run_end = run_start + 1
            while run_end < n and ist_dates[run_end] == ist_dates[run_start]:
                run_end += 1
            members = [
                i for i in range(run_start, run_end)
                if _MKT_OPEN_MIN <= minutes[i] < _EOD_MIN
            ]
            if members:
                seg_closes = [closes[i] for i in members]
                if (
                    ema_fast_period >= 1
                    and ema_slow_period >= 1
                    and all(v == v for v in seg_closes)  # no NaN -> shared SMA-seeded EMA
                ):
                    fast_list = _ema_sma_seed(seg_closes, ema_fast_period, full=True)
                    slow_list = _ema_sma_seed(seg_closes, ema_slow_period, full=True)
                else:
                    # NaN closes or a non-positive period: pandas-ta keeps its
                    # own seeding/validation quirks, so fall back to it.
                    fast_list = _ema_values(seg_closes, ema_fast_period, full=True)
                    slow_list = _ema_values(seg_closes, ema_slow_period, full=True)
                for pos, idx in enumerate(members):
                    eligible_pos[idx] = pos
                    ema_fast_by_idx[idx] = fast_list[pos]
                    ema_slow_by_idx[idx] = slow_list[pos]
            run_start = run_end

        trades: List[Dict] = []
        current_date = None
        prev_ema_fast: Optional[float] = None
        prev_ema_slow: Optional[float] = None
        last_exit_bar: Optional[int] = None

        position_side: Optional[str] = None
        entry_price: Optional[float] = None
        entry_time = None
        entry_ema_fast: Optional[float] = None
        entry_ema_slow: Optional[float] = None
        sl_price: Optional[float] = None
        tp_price: Optional[float] = None

        def book_exit(reason: str, exit_idx: int) -> None:
            nonlocal position_side, entry_price, entry_time
            nonlocal entry_ema_fast, entry_ema_slow, sl_price, tp_price
            exit_price = float(closes[exit_idx])
            rec = build_trade_record(
                entry_price=entry_price,
                exit_price=exit_price,
                entry_time=entry_time,
                exit_time=candles.ist_datetime(exit_idx),
                qty=trade_size,
                side=position_side,
                exit_reason=reason,
                extra={
                    "ema_fast": round(entry_ema_fast, 2),
                    "ema_slow": round(entry_ema_slow, 2),
                },
                sl_price=sl_price,
                tp_price=tp_price,
                params=params,
            )
            _restore_legacy_pnl(rec, entry_price, exit_price, trade_size, position_side)
            trades.append(rec)
            position_side = None
            entry_price = None
            entry_time = None
            entry_ema_fast = None
            entry_ema_slow = None
            sl_price = None
            tp_price = None

        for i in range(n):
            bar_number = i + 1
            if ist_dates[i] != current_date:
                if position_side is not None:
                    # A session without an EOD bar used to carry the position
                    # into the next day, whose EMA history restarts. Close it on
                    # the first bar of the new date, then force flat.
                    book_exit("EOD", i)
                current_date = ist_dates[i]
                last_exit_bar = None
                prev_ema_fast = None
                prev_ema_slow = None

            cur_min = minutes[i]
            if cur_min < _MKT_OPEN_MIN:
                continue
            if cur_min >= _EOD_MIN:
                if position_side is not None:
                    book_exit("EOD", i)
                    last_exit_bar = bar_number
                continue

            pos = eligible_pos[i]
            if pos < 0 or (pos + 1) < ema_slow_period:
                continue

            # Scalar legacy fallback: insufficient-history EMA returned the
            # last close (only reachable when fast_period > slow_period).
            ema_fast = ema_fast_by_idx[i]
            if ema_fast is None:
                ema_fast = closes[i]
            ema_slow = ema_slow_by_idx[i]
            if ema_slow is None:
                ema_slow = closes[i]

            if position_side is not None:
                # Opposite cross invalidates the trade immediately and takes
                # priority over TP/SL on the same bar; cooldown starts here.
                opposite_cross = (
                    prev_ema_fast is not None
                    and prev_ema_slow is not None
                    and (
                        (position_side == "LONG" and prev_ema_fast >= prev_ema_slow and ema_fast < ema_slow)
                        or (position_side == "SHORT" and prev_ema_fast <= prev_ema_slow and ema_fast > ema_slow)
                    )
                )
                if opposite_cross:
                    book_exit("REVERSE_CROSS", i)
                    last_exit_bar = bar_number
                else:
                    cur_price = closes[i]
                    if position_side == "SHORT":
                        pnl_pct = ((entry_price - cur_price) / entry_price) * 100
                    else:
                        pnl_pct = ((cur_price - entry_price) / entry_price) * 100
                    if pnl_pct >= tp_pct:
                        book_exit("TP", i)
                        last_exit_bar = bar_number
                    elif pnl_pct <= -sl_pct:
                        book_exit("SL", i)
                        last_exit_bar = bar_number
                continue

            if prev_ema_fast is not None and prev_ema_slow is not None:
                bullish_cross = prev_ema_fast <= prev_ema_slow and ema_fast > ema_slow
                bearish_cross = prev_ema_fast >= prev_ema_slow and ema_fast < ema_slow
                side = None
                if bullish_cross:
                    side = "LONG"
                elif bearish_cross and enable_shorts:
                    side = "SHORT"
                if side is not None and not (
                    last_exit_bar is not None
                    and cooldown_bars > 0
                    and (bar_number - last_exit_bar) < cooldown_bars
                ):
                    entry_price = closes[i]
                    position_side = side
                    entry_time = candles.ist_datetime(i)
                    entry_ema_fast = ema_fast
                    entry_ema_slow = ema_slow
                    if side == "SHORT":
                        sl_price = entry_price * (1 + sl_pct / 100)
                        tp_price = entry_price * (1 - tp_pct / 100)
                    else:
                        sl_price = entry_price * (1 - sl_pct / 100)
                        tp_price = entry_price * (1 + tp_pct / 100)

            prev_ema_fast = ema_fast
            prev_ema_slow = ema_slow

        return trades
