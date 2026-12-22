"""SMC candle-engine adapter.

Array-fed state machine translation of ``SMCNautilusStrategy`` in
backtest/strategies/smc.py (on_bar/_check_entry/_manage/_exit) over
:class:`backtest.candle_engine.CandleData` arrays — no Bar/Price objects,
no sim/nautilus engine. The loop replicates the legacy ``on_bar`` order
bar-for-bar: 17:xx IST bars and 15:30+ IST bars return before the bar
counter increments or the day-scoped history lists are touched; swing
history is the current IST day's bars only; a position blocks entries and
is managed (peak/low update, then close-based SL before TP) only once
``swing_lookback + 2`` bars exist that day; entries fill at the signal
bar's close. Vectorising the swing/BOS/FVG-style checks would risk
confirmation-lag and priority-order drift, so they stay sequential.
"""

from typing import List

from backtest.candle_engine import CandleData, build_trade_record


class SmcCandleAdapter:
    """Plug-and-play SMC logic for the candle engine (see backtest.adapters)."""

    def run_on_candles(self, candles: CandleData, params: dict, symbol: str) -> list[dict]:
        params = params or {}
        risk_reward = float(params.get("risk_reward", 1.5))
        swing_lookback = int(params.get("swing_lookback", 12))
        min_rr = float(params.get("min_rr", 2.0))
        trade_size = int(params.get("trade_size", 100))
        # sl_pct/tp_pct were stored on the legacy config but never used by
        # the SMC entry/manage logic; accept and ignore them as before.

        trades: list[dict] = []
        bar_number = 0
        current_date = None
        highs: List[float] = []
        lows: List[float] = []
        closes: List[float] = []
        day_candles: List[dict] = []
        entry_price = None
        position_side = None
        current_entry_time = None
        position_peak = None
        position_low = None
        last_exit_bar = None
        sl_state = None
        tp_state = None
        note_state = ""

        def _swing():
            n = swing_lookback
            return min(lows[-n:]), max(highs[-n:])

        def _bear_bias():
            return len(closes) >= 5 and closes[-1] < closes[0]

        def _is_bull_engulf():
            if len(day_candles) < 2:
                return False
            p, c = day_candles[-2], day_candles[-1]
            return c["close"] > c["open"] and c["close"] > p["open"] and c["open"] < p["close"]

        def _is_inside():
            if len(day_candles) < 2:
                return False
            p, c = day_candles[-2], day_candles[-1]
            return c["high"] < p["high"] and c["low"] > p["low"]

        def _is_db():
            if len(lows) < 6:
                return False
            recent = lows[-6:]
            min1 = min(recent[:3])
            min2 = min(recent[3:])
            mid = max(recent[2:4])
            tol = min1 * 0.0035
            return abs(min1 - min2) <= tol and mid > min1 + tol

        def _exit(i, reason):
            nonlocal entry_price, position_side, current_entry_time
            nonlocal position_peak, position_low, last_exit_bar, sl_state, tp_state, note_state
            cur = float(candles.close[i])
            qty = trade_size
            rec = build_trade_record(
                entry_price,
                cur,
                current_entry_time,
                candles.ist_datetime(i),
                qty,
                position_side,
                reason,
                extra={
                    "peak_price": round(position_peak, 2) if position_peak else cur,
                    "low_price": round(position_low, 2) if position_low else cur,
                    "note": note_state,
                },
                sl_price=sl_state,
                tp_price=tp_state,
            )
            # Legacy SMC _exit stored raw (unrounded) price/PnL floats from
            # _calc_pnl_and_costs, unlike the shared builder. Restore those
            # exact values so candle records are identical to legacy.
            ep = float(entry_price)
            aq = abs(qty)
            if position_side == "SHORT":
                gross_pnl = (ep - cur) * aq
                gross_pnl_pct = ((ep - cur) / ep) * 100 if ep > 0 else 0.0
            else:
                gross_pnl = (cur - ep) * aq
                gross_pnl_pct = ((cur - ep) / ep) * 100 if ep > 0 else 0.0
            net_pnl = gross_pnl - rec["trading_costs"]
            rec["entry_price"] = ep
            rec["exit_price"] = cur
            rec["gross_pnl"] = gross_pnl
            rec["gross_pnl_pct"] = gross_pnl_pct
            rec["net_pnl"] = net_pnl
            rec["net_pnl_pct"] = (net_pnl / (ep * aq)) * 100 if ep > 0 and qty != 0 else 0.0
            trades.append(rec)

            position_side = None
            entry_price = None
            current_entry_time = None
            last_exit_bar = bar_number
            position_peak = None
            position_low = None
            sl_state = None
            tp_state = None
            note_state = ""

        def _enter(price, side, sl, tp, i, note):
            nonlocal entry_price, position_side, current_entry_time
            nonlocal position_peak, position_low, sl_state, tp_state, note_state
            position_side = side
            entry_price = price
            # Lazy IST conversion: only entry-firing bars pay it (pure in ts_ns[i]).
            current_entry_time = candles.ist_datetime(i)
            position_peak = price
            position_low = price
            sl_state = sl
            tp_state = tp
            note_state = note

        def _check_entry(close_f, i):
            swing_low, swing_high = _swing()
            bias_bear = _bear_bias()
            # BOS short
            if bias_bear and close_f < swing_low * 0.9995:
                sl = swing_high + 8
                tp = close_f - abs(close_f - sl) * risk_reward
                rr = abs(tp - close_f) / abs(close_f - sl) if sl != close_f else 0
                if rr >= min_rr:
                    _enter(close_f, "SHORT", sl, tp, i, f"BOS short {swing_low:.0f} RR {rr:.1f}")
                    return
            # sweep long
            if (
                len(day_candles) >= 3
                and min(c["low"] for c in day_candles[-3:]) < swing_low * 0.9985
                and closes[-1] > swing_low
                and _is_bull_engulf()
            ):
                entry = close_f
                sl = swing_low - 8
                tp = entry + abs(entry - sl) * risk_reward
                rr = abs(tp - entry) / abs(entry - sl) if sl != entry else 0
                if rr >= min_rr:
                    _enter(entry, "LONG", sl, tp, i, f"sweep long {swing_low:.0f} RR {rr:.1f}")
                    return
            if _is_db() and abs(close_f - swing_low) / close_f < 0.01:
                entry = close_f
                sl = swing_low - 8
                tp = entry + abs(entry - sl) * risk_reward
                if abs(tp - entry) / abs(entry - sl) >= min_rr:
                    _enter(entry, "LONG", sl, tp, i, f"DB long {swing_low:.0f}")
                    return
            if len(day_candles) >= 4 and min(lows[-5:]) == lows[-1] and _is_bull_engulf():
                entry = close_f
                sl = min(lows[-5:]) - 6
                tp = entry + abs(entry - sl) * 3.0
                if abs(tp - entry) / abs(entry - sl) >= 3.0:
                    _enter(entry, "LONG", sl, tp, i, f"OB long {sl + 6:.0f}")
                    return
            if _is_inside() and abs(close_f - swing_low) / swing_low < 0.015:
                entry = close_f
                sl = swing_low - 8
                tp = entry + abs(entry - sl) * 2.0
                if abs(tp - entry) / abs(entry - sl) >= min_rr:
                    _enter(entry, "LONG", sl, tp, i, f"inside long {swing_low:.0f}")
                    return
            if abs(close_f - swing_low) / close_f < 0.006:
                entry = close_f
                sl = swing_low - 8
                if 8 <= abs(entry - sl) <= 35:
                    tp = entry + abs(entry - sl) * risk_reward
                    if abs(tp - entry) / abs(entry - sl) >= min_rr:
                        _enter(entry, "LONG", sl, tp, i, f"HL long {swing_low:.0f}")
                        return

        # Plain-Python lists once: per-bar ndarray indexing allocates a numpy
        # scalar each time and is a large share of the loop on big frames.
        n_bars = len(candles)
        bar_open = candles.open.tolist()
        bar_high = candles.high.tolist()
        bar_low = candles.low.tolist()
        bar_close = candles.close.tolist()
        bar_hour = candles.ist_hour.tolist()
        bar_minute = candles.ist_minute.tolist()
        bar_date = candles.ist_date.astype(object).tolist()

        for i in range(n_bars):
            hour = bar_hour[i]
            minute = bar_minute[i]
            date = bar_date[i]
            if hour == 17:
                continue
            if hour == 15 and minute >= 30:
                if position_side is not None:
                    _exit(i, "EOD")
                continue
            bar_number += 1
            if current_date != date:
                highs.clear()
                lows.clear()
                closes.clear()
                day_candles.clear()
                current_date = date
                # Bar-based cooldown is intraday: do not let an exit near the
                # previous close block entries at the next session's open.
                bar_number = 0
                last_exit_bar = None
            close_f = bar_close[i]
            high_f = bar_high[i]
            low_f = bar_low[i]
            highs.append(high_f)
            lows.append(low_f)
            closes.append(close_f)
            day_candles.append(
                {"open": bar_open[i], "high": high_f, "low": low_f, "close": close_f}
            )
            # Manage an open position before the history gate: a position
            # carried overnight must still be checked against its SL/TP on the
            # first bars of the new session, before swing history is rebuilt.
            if position_side is not None:
                # _manage: peak/low from this bar, close-based SL before TP
                if position_peak is not None and high_f > position_peak:
                    position_peak = high_f
                if position_low is not None and low_f < position_low:
                    position_low = low_f
                if position_side == "LONG" and close_f <= sl_state:
                    _exit(i, "SL")
                elif position_side == "SHORT" and close_f >= sl_state:
                    _exit(i, "SL")
                elif position_side == "LONG" and close_f >= tp_state:
                    _exit(i, "TP")
                elif position_side == "SHORT" and close_f <= tp_state:
                    _exit(i, "TP")
                continue
            if len(closes) < swing_lookback + 2:
                continue
            if last_exit_bar is not None and (bar_number - last_exit_bar) < 3:
                continue
            _check_entry(close_f, i)

        return trades
