"""ORB candle-engine adapter.

Faithful array translation of the legacy ``on_bar`` /
``_check_entry`` / ``_manage`` / ``_exit`` logic that used to live in
``backtest/strategies/orb.py`` over :class:`backtest.candle_engine.CandleData`
arrays. Fills are at the signal bar's close for entries and for SL/TP/EOD
exits alike (the legacy ``_exit`` always used ``float(bar.close)``), exactly
as the old engine did.

The optional ``days`` window only gates entries: the full frame is always
simulated (opening ranges and position state keep their normal warm-up), and
only an entry whose bar falls in the inclusive ``[today - days, today]`` IST
window is taken. ``days=None`` trades the whole frame (walk-forward supplies
its own sliced frames).
"""

from datetime import datetime, timedelta

from trading.orb_utils import calculate_or_levels as utils_calculate_or_levels

from backtest.candle_engine import (
    build_trade_record,
    is_daily_bar_frame,
    resolve_adapter_sl_tp,
    resolve_trade_context,
)


def _normalise_days(value):
    if value is None or value == "":
        return None
    try:
        days = int(value)
    except (TypeError, ValueError):
        raise ValueError(f"days must be a positive integer, got {value!r}") from None
    if days < 1:
        raise ValueError(f"days must be >= 1, got {days}")
    return days


def _now_ist_date():
    try:
        import config

        return datetime.now(config.IST).date()
    except Exception:  # pragma: no cover - config is present in app and tests
        from zoneinfo import ZoneInfo

        return datetime.now(ZoneInfo("Asia/Kolkata")).date()


def orb_entry_window(days, first_session, last_session, today=None):
    """Inclusive ``[start, end]`` IST entry window, or ``None`` for no limit.

    Normally ``[today - days, today]``. A frame whose last session is before
    the window start (a replay of historical data) is evaluated over its own
    trailing ``days`` instead, so an old frame still tests the requested span
    rather than silently trading nothing. Shared by the candle adapter and the
    chart payload so both agree.
    """
    days = _normalise_days(days)
    if days is None:
        return None
    end_today = today or _now_ist_date()
    start = end_today - timedelta(days=days)
    end = min(end_today, last_session)
    if end < start:
        end = last_session
        start = end - timedelta(days=days)
    return start, end


class OrbCandleAdapter:
    """Plug-and-play ORB logic for the candle engine (see backtest.adapters.StrategyPort)."""

    def run_on_candles(
        self, candles, params: dict, symbol: str, days=None, today=None
    ) -> list[dict]:
        params = resolve_trade_context(params, symbol)
        # ``days`` may come as a kwarg (the strategy passes it) or inside the
        # params dict (trendline_fvg-style callers); an explicit kwarg wins.
        days = _normalise_days(days if days is not None else params.get("days"))
        window = None
        if days is not None and len(candles):
            first_session = candles.ist_date.min().astype("datetime64[D]").astype(object)
            last_session = candles.ist_date.max().astype("datetime64[D]").astype(object)
            window = orb_entry_window(
                days, first_session, last_session, today=today
            )

        or_minutes = int(params.get("or_minutes", 45))
        sl_pct = float(params.get("sl_pct", 1.0))
        # Canonical take_profit_pct wins over legacy tp_pct, mirroring
        # resolve_take_profit_pct in strategies/orb.py so direct port
        # callers passing both keys get the wrapper's winner.
        _take_profit_pct = params.get("take_profit_pct")
        tp_pct = float(
            _take_profit_pct
            if _take_profit_pct is not None
            else (params.get("tp_pct") if params.get("tp_pct") is not None else 1.2)
        )
        _rr_sl_tp = resolve_adapter_sl_tp(params, 1.0, 1.2)
        if _rr_sl_tp is not None:
            sl_pct, tp_pct = _rr_sl_tp
        trade_size = int(params.get("trade_size", 100))
        enable_shorts = bool(params.get("enable_shorts", False))
        cooldown_bars = int(params.get("cooldown_bars", 3))
        breakout_buffer_pct = float(params.get("breakout_buffer_pct", 0.3))

        # Intraday-only: a daily bar never fills an opening range, so return
        # the empty result explicitly rather than skipping every bar silently.
        if is_daily_bar_frame(candles):
            return []

        mkt_open = 9 * 60 + 15
        or_end = mkt_open + or_minutes

        trades: list[dict] = []

        # Plain-Python lists once: per-bar ndarray indexing allocates a numpy
        # scalar each time and dominates the loop on large frames.
        n = len(candles)
        opens = candles.open.tolist()
        highs = candles.high.tolist()
        lows = candles.low.tolist()
        closes = candles.close.tolist()
        hours = candles.ist_hour.tolist()
        minutes = candles.ist_minute.tolist()
        dates = candles.ist_date.astype(object).tolist()

        current_date = None
        or_levels = None
        or_candles: list[dict] = []
        or_defined = False
        entry_price = None
        position_side = None
        # Opening range frozen at entry, so an exit after the next session's
        # OR recalculation still reports the entry session's levels.
        entry_or_high = None
        entry_or_low = None
        sl_price = None
        tp_price = None
        current_entry_time = None
        position_peak = None
        position_low = None
        last_exit_bar = None
        bar_number = 0

        def _exit(i, reason):
            nonlocal entry_price, position_side, sl_price, tp_price
            nonlocal current_entry_time, position_peak, position_low, last_exit_bar
            nonlocal entry_or_high, entry_or_low
            cur_price = float(candles.close[i])
            qty = abs(trade_size)
            # Legacy _exit computed sl/tp fallbacks if unset; entries always set
            # them, so this only mirrors the old record construction.
            _sl = sl_price
            _tp = tp_price
            if (_sl is None or _tp is None) and entry_price:
                ep = float(entry_price)
                if position_side == "SHORT":
                    _sl = ep * (1 + sl_pct / 100) if _sl is None else _sl
                    _tp = ep * (1 - tp_pct / 100) if _tp is None else _tp
                else:
                    _sl = ep * (1 - sl_pct / 100) if _sl is None else _sl
                    _tp = ep * (1 + tp_pct / 100) if _tp is None else _tp
            side = position_side or "LONG"
            rec = build_trade_record(
                entry_price=float(entry_price),
                exit_price=cur_price,
                entry_time=current_entry_time,
                exit_time=candles.ist_datetime(i),
                qty=qty,
                side=side,
                exit_reason=reason,
                extra={
                    "or_high": entry_or_high,
                    "or_low": entry_or_low,
                    "peak_price": round(position_peak, 2) if position_peak else cur_price,
                    "low_price": round(position_low, 2) if position_low else cur_price,
                },
                sl_price=_sl,
                tp_price=_tp,
                params=params,
            )
            # Legacy ORB _exit stored raw (unrounded) price/PnL floats from
            # _calc_pnl_and_costs, unlike the shared mixin builder. Restore
            # those exact values so candle records are byte-identical.
            ep = float(entry_price)
            if side == "SHORT":
                gross_pnl = (ep - cur_price) * qty
                gross_pnl_pct = ((ep - cur_price) / ep) * 100 if ep > 0 else 0.0
            else:
                gross_pnl = (cur_price - ep) * qty
                gross_pnl_pct = ((cur_price - ep) / ep) * 100 if ep > 0 else 0.0
            net_pnl = gross_pnl - rec["trading_costs"]
            rec["entry_price"] = ep
            rec["exit_price"] = cur_price
            rec["gross_pnl"] = gross_pnl
            rec["gross_pnl_pct"] = gross_pnl_pct
            rec["net_pnl"] = net_pnl
            rec["net_pnl_pct"] = (net_pnl / (ep * qty)) * 100 if ep > 0 and qty != 0 else 0.0
            trades.append(rec)

            position_side = None
            entry_price = None
            entry_or_high = None
            entry_or_low = None
            sl_price = None
            tp_price = None
            current_entry_time = None
            position_peak = None
            position_low = None
            last_exit_bar = bar_number

        for i in range(n):
            bar_number += 1
            date = dates[i]
            cur_min = hours[i] * 60 + minutes[i]
            close_f = closes[i]

            if current_date != date:
                current_date = date
                or_levels = None
                or_candles = []
                or_defined = False
                last_exit_bar = None

            if cur_min < or_end:
                # Naive IST wall time: exactly what calculate_or_levels derives
                # from the old tz-aware isoformat string (pre-open bars are
                # appended as before and filtered out inside it), without
                # building a pandas Timestamp per opening-range bar.
                or_candles.append(
                    {
                        "time": datetime(date.year, date.month, date.day, hours[i], minutes[i]),
                        "open": opens[i],
                        "high": highs[i],
                        "low": lows[i],
                        "close": close_f,
                    }
                )
                continue

            if not or_defined and len(or_candles) > 0:
                or_levels = utils_calculate_or_levels(
                    candles=or_candles,
                    or_minutes=or_minutes,
                )
                or_defined = True

            if not or_defined or or_levels is None:
                continue

            if cur_min >= 14 * 60 + 45:
                if position_side is not None:
                    _exit(i, "EOD")
                continue

            if position_side is not None:
                high_f = highs[i]
                low_f = lows[i]
                if position_peak is not None and high_f > position_peak:
                    position_peak = high_f
                if position_low is not None and low_f < position_low:
                    position_low = low_f

                if position_side == "SHORT":
                    pnl_pct = ((entry_price - close_f) / entry_price) * 100
                else:
                    pnl_pct = ((close_f - entry_price) / entry_price) * 100

                if pnl_pct >= tp_pct:
                    _exit(i, "TP")
                elif pnl_pct <= -sl_pct:
                    _exit(i, "SL")
                continue

            # _check_entry
            if window is not None:
                session = dates[i]
                if not (window[0] <= session <= window[1]):
                    continue
            if (
                last_exit_bar is None
                or cooldown_bars <= 0
                or (bar_number - last_exit_bar) >= cooldown_bars
            ):
                buffer = breakout_buffer_pct / 100
                or_high = or_levels["or_high"]
                or_low = or_levels["or_low"]
                long_entry = close_f > or_high * (1 + buffer)
                short_entry = close_f < or_low * (1 - buffer)

                if short_entry and enable_shorts:
                    position_side = "SHORT"
                    entry_price = close_f
                    entry_or_high = or_high
                    entry_or_low = or_low
                    sl_price = close_f * (1 + sl_pct / 100)
                    tp_price = close_f * (1 - tp_pct / 100)
                    current_entry_time = candles.ist_datetime(i)
                    position_peak = close_f
                    position_low = close_f
                elif long_entry:
                    position_side = "LONG"
                    entry_price = close_f
                    entry_or_high = or_high
                    entry_or_low = or_low
                    sl_price = close_f * (1 - sl_pct / 100)
                    tp_price = close_f * (1 + tp_pct / 100)
                    current_entry_time = candles.ist_datetime(i)
                    position_peak = close_f
                    position_low = close_f

        return trades
