"""SR Breakout candle-engine adapter.

Faithful array translation of the legacy inner strategy in
backtest/strategies/sr_breakout.py (on_bar/_check_entry/_manage/_exit):
daily classic/fibonacci/camarilla pivots from the prior IST session's
HLC (high=max, low=min, close=last bar close of that session), visible
from the first bar of the session; long on close above R1+buffer,
short (if enabled) on close below S1-buffer; close-based SL/TP percent
manage (TP checked before SL); EOD exit at/after 15:15 IST label taking
precedence over manage; bar-count cooldown reset on session change.
Exits fill at the exit bar's close, exactly as legacy _exit.
"""

import bisect

from trading.pivot_utils import calculate_pivot_points

from backtest.candle_engine import (
    CandleData,
    build_trade_record,
    is_daily_bar_frame,
    resolve_adapter_sl_tp,
    resolve_trade_context,
)


class SrBreakoutCandleAdapter:
    """Array-engine port of the legacy SR breakout strategy (plug-and-play adapter)."""

    def run_on_candles(self, candles: CandleData, params: dict, symbol: str) -> list[dict]:
        params = resolve_trade_context(params or {}, symbol)
        pivot_type = str(params.get("pivot_type", "classic"))
        breakout_buffer_pct = float(params.get("breakout_buffer_pct", 0.1))
        sl_pct = float(params.get("stop_loss_pct", params.get("sl_pct", 0.5)))
        tp_pct = float(params.get("take_profit_pct", params.get("tp_pct", 1.5)))
        _rr_sl_tp = resolve_adapter_sl_tp(params, 0.5, 1.5)
        if _rr_sl_tp is not None:
            sl_pct, tp_pct = _rr_sl_tp
        trade_size = int(params.get("trade_size", 100))
        enable_shorts = bool(params.get("enable_shorts", False))
        cooldown_bars = int(params.get("cooldown_bars", 3))

        # Intraday-only: entries/exits sit on the 09:15-15:30 session clock.
        # A daily frame can otherwise trade when its stamp happens to fall in
        # that window, which is not an intraday backtest.
        if is_daily_bar_frame(candles):
            return []

        n = len(candles)

        # Plain-Python lists once: per-bar numpy scalar indexing dominates the
        # loop otherwise (each [i] on an ndarray allocates a numpy scalar).
        closes = candles.close.tolist()
        hours = candles.ist_hour.tolist()
        minutes = candles.ist_minute.tolist()
        ist_dates = candles.ist_date.astype(object).tolist()

        # Legacy pools prior HLC by UTC date (< IST session date), not IST groups:
        # parity by construction, though normal session frames have UTC == IST dates.
        session_hlc: dict = {}
        for d, h, l, c in zip(
            candles.index.date.tolist(),
            candles.high.tolist(),
            candles.low.tolist(),
            closes,
        ):
            prev = session_hlc.get(d)
            if prev is not None:
                ph, pl, _pc = prev
                session_hlc[d] = (h if h > ph else ph, l if l < pl else pl, c)
            else:
                session_hlc[d] = (h, l, c)
        sorted_dates = sorted(session_hlc)
        pivot_by_date: dict = {}
        for d in sorted(set(ist_dates)):
            # Last UTC session strictly before this IST date (was an O(sessions)
            # list scan per date; bisect is O(log sessions) with the same pick).
            pos = bisect.bisect_left(sorted_dates, d)
            if pos == 0:
                pivot_by_date[d] = None
            else:
                ph, pl, pc = session_hlc[sorted_dates[pos - 1]]
                pivot_by_date[d] = calculate_pivot_points(ph, pl, pc, pivot_type)

        trades: list[dict] = []
        current_date = None
        pivot_points = None
        buffer_multiplier = breakout_buffer_pct / 100
        position_side = None
        entry_price = None
        sl_price = None
        tp_price = None
        entry_time = None
        # Pivots frozen at entry: a position carried past the session boundary
        # must record its ENTRY-day levels, not the next day's.
        entry_pivot_points = None
        last_exit_bar = None
        bar_number = 0

        def _exit(exit_price: float, exit_time, reason: str):
            nonlocal position_side, entry_price, sl_price, tp_price, entry_time, entry_pivot_points, last_exit_bar
            pp_data = {}
            if entry_pivot_points:
                pp_data = {
                    "pp": round(entry_pivot_points.pp, 2),
                    "r1": round(entry_pivot_points.r1, 2),
                    "s1": round(entry_pivot_points.s1, 2),
                    "r2": round(entry_pivot_points.r2, 2),
                    "s2": round(entry_pivot_points.s2, 2),
                }
            rec = build_trade_record(
                entry_price,
                exit_price,
                entry_time,
                exit_time,
                trade_size,
                position_side or "LONG",
                reason,
                extra=pp_data,
                sl_price=sl_price,
                tp_price=tp_price,
                params=params,
            )
            # Legacy _exit stored unrounded _calc_pnl_and_costs floats; restore
            # them exactly (trading_costs itself is already 2dp from costs calc).
            qty = abs(trade_size)
            if position_side == "SHORT":
                gross_pnl = (entry_price - exit_price) * qty
                gross_pnl_pct = ((entry_price - exit_price) / entry_price) * 100 if entry_price > 0 else 0.0
            else:
                gross_pnl = (exit_price - entry_price) * qty
                gross_pnl_pct = ((exit_price - entry_price) / entry_price) * 100 if entry_price > 0 else 0.0
            net_pnl = gross_pnl - rec["trading_costs"]
            rec["entry_price"] = entry_price
            rec["exit_price"] = exit_price
            rec["gross_pnl"] = gross_pnl
            rec["gross_pnl_pct"] = gross_pnl_pct
            rec["net_pnl"] = net_pnl
            rec["net_pnl_pct"] = (net_pnl / (entry_price * qty)) * 100 if entry_price > 0 and qty != 0 else 0.0
            trades.append(rec)
            position_side = None
            entry_price = None
            sl_price = None
            tp_price = None
            entry_time = None
            entry_pivot_points = None
            last_exit_bar = bar_number

        for i in range(n):
            bar_number += 1
            date_i = ist_dates[i]
            cur_min = hours[i] * 60 + minutes[i]
            close_f = closes[i]
            # No per-bar ist_datetime: it is pure in ts_ns[i], so convert lazily
            # at entry/exit read sites only (session/timing use ist_* arrays).

            # New trading day - recalculate pivot points, reset cooldown
            if current_date != date_i:
                current_date = date_i
                pivot_points = pivot_by_date.get(date_i)
                last_exit_bar = None

            if pivot_points is None:
                continue

            # Market timing (legacy labels naive IST as UTC, then get_ist_time
            # converts to IST; CandleData ist_* fields carry the same shift)
            if cur_min < 9 * 60 + 15:
                continue

            # EOD safety exit (3:15 PM IST label) before manage/entry
            if cur_min >= 15 * 60 + 15:
                if position_side is not None:
                    _exit(close_f, candles.ist_datetime(i), "EOD")
                continue

            # Manage existing position (close-based pct; TP before SL)
            if position_side is not None:
                if position_side == "SHORT":
                    pnl_pct = ((entry_price - close_f) / entry_price) * 100
                else:
                    pnl_pct = ((close_f - entry_price) / entry_price) * 100
                if pnl_pct >= tp_pct:
                    _exit(close_f, candles.ist_datetime(i), "TP")
                elif pnl_pct <= -sl_pct:
                    _exit(close_f, candles.ist_datetime(i), "SL")
                continue

            # Check for new entry (cooldown by bar count)
            if last_exit_bar is not None and cooldown_bars > 0 and (bar_number - last_exit_bar) < cooldown_bars:
                continue

            long_trigger = pivot_points.r1 * (1 + buffer_multiplier)
            long_entry = close_f > long_trigger
            short_trigger = pivot_points.s1 * (1 - buffer_multiplier)
            short_entry = close_f < short_trigger

            if short_entry and enable_shorts:
                position_side = "SHORT"
                entry_price = close_f
                sl_price = close_f * (1 + sl_pct / 100)
                tp_price = close_f * (1 - tp_pct / 100)
                entry_time = candles.ist_datetime(i)
                entry_pivot_points = pivot_points
            elif long_entry:
                position_side = "LONG"
                entry_price = close_f
                sl_price = close_f * (1 - sl_pct / 100)
                tp_price = close_f * (1 + tp_pct / 100)
                entry_time = candles.ist_datetime(i)
                entry_pivot_points = pivot_points

        return trades
