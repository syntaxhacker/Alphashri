"""52W Target candle-engine adapter.

Faithful array translation of the legacy Week52 target strategy that used to
live in ``backtest/strategies/week52_target.py``, over
``backtest.candle_engine.CandleData`` arrays. Entry and every exit fill at
the signal bar's close, exactly as the legacy ``on_bar`` did
(``_enter_long``/``_exit_long`` both took ``close_price``). It imports no
strategy module, so it cannot cycle with the dispatch in
``week52_target.py``; the legacy behaviour it needs is replicated locally
over arrays.

Semantics replicated exactly:

- Rolling 52W high: the tracker appends the current bar's high, caps its
  list at 252, then computes the max *excluding* the current bar. Over
  arrays that is ``max(highs[max(0, i-251):i])`` for bar ``i`` (``None`` at
  ``i == 0``; the tracker's ``min_periods=20`` never suppressed values
  because its ``elif len > 1`` branch still computed one).
- Per bar: tracker update, ``None`` 52W high skips the bar, cooldown is
  snapshotted *before* the not-in-position increment, entry is attempted
  (``close >= 52w_high * (1 - entry_threshold_pct%)``), then the exit check
  runs — including on the entry bar itself.
- Exit priority is the legacy chained if-not: TRAILING_STOP (only on bars
  closing above the entry 52W high, against the peak updated with the
  current bar's high) beats SL (close-based) beats MAX_HOLDING.
- Cooldown after an exit restarts at 1 (the target's
  ``reset_cooldown_to=1``), so with the pre-increment snapshot the first
  ``cooldown_days - 1`` bars after an exit cannot enter.
- A position still open at the end of the data is discarded, never
  force-closed (legacy ``on_stop`` was a no-op).
"""

from collections import deque
from datetime import datetime, timezone

import numpy as np
import pandas as pd

from backtest.candle_engine import build_trade_record, resolve_trade_context
from trading.week52.defaults import TargetDefaults


def _rolling_52w_highs_deque(highs):
    """Legacy monotonic-deque scan (NaN-faithful; kept as the NaN fallback).

    A NaN high is appended to the window and can become the reported window
    max, which pandas' rolling max (NaN-skipping) does not reproduce.
    """
    out = []
    window = deque()  # indices with decreasing highs; front is the max
    for i, high in enumerate(highs):
        start = i - 251
        if start < 0:
            start = 0
        while window and window[0] < start:
            window.popleft()
        out.append(float(highs[window[0]]) if window else None)
        while window and float(highs[window[-1]]) <= float(high):
            window.pop()
        window.append(i)
    return out


def _rolling_52w_highs(highs):
    """52W high per bar with tracker semantics (current bar excluded).

    Rolling max over ``highs[max(0, i-251):i]`` (251 prior bars, the tracker's
    252-entry list minus the current bar); ``None`` where that window is
    empty (bar 0). Same values as the former per-bar monotonic-deque scan,
    computed by pandas' C rolling kernel.

    ``rolling().max()`` skips NaN while the legacy deque did not, so frames
    containing NaN highs keep the exact legacy scan instead (identical for
    real candle data; only malformed frames differ).
    """
    n = len(highs)
    if n == 0:
        return []
    values = np.asarray(highs, dtype=np.float64)
    if np.isnan(values).any():
        return _rolling_52w_highs_deque(values)
    rolled = (
        pd.Series(values)
        .rolling(251, min_periods=1)
        .max()
        .shift(1)
        .to_numpy()
    )
    return [None if np.isnan(v) else float(v) for v in rolled]


def _bar_time(candles, i):
    """Legacy target bar time: ``get_date_from_ns`` (UTC), not IST.

    The old ``on_bar`` formatted trade times from
    ``datetime.fromtimestamp(ts_ns / 1e9, tz=timezone.utc)``, so candle
    trade records must use the same UTC wall-clock to stay identical.
    """
    return datetime.fromtimestamp(int(candles.ts_ns[i]) / 1_000_000_000, tz=timezone.utc)


class Week52TargetCandleAdapter:
    """Plug-and-play 52W Target logic for the candle engine."""

    def run_on_candles(self, candles, params: dict, symbol: str) -> list[dict]:
        entry_threshold_pct = float(params.get("entry_threshold_pct", TargetDefaults.entry_threshold_pct))
        stop_loss_pct = float(params.get("stop_loss_pct", TargetDefaults.sl_pct))
        trailing_stop_pct = float(params.get("trailing_stop_pct", TargetDefaults.trailing_stop_pct))
        max_holding_bars = int(params.get("max_holding_days", TargetDefaults.max_holding_days))
        cooldown_bars = int(params.get("cooldown_days", TargetDefaults.cooldown_days))
        trade_size = int(params.get("trade_size", 100))

        closes = candles.close
        highs = candles.high
        high_52w = _rolling_52w_highs(highs)

        trades: list[dict] = []
        in_position = False
        entry_price = None
        entry_52w_high = None
        entry_time = None
        bars_in_trade = 0
        bars_since_exit = cooldown_bars  # starts out of cooldown, as legacy
        highest_since_entry = None

        for i in range(len(candles)):
            close_price = float(closes[i])
            high_price = float(highs[i])
            current_52w_high = high_52w[i]

            if current_52w_high is None:
                continue

            # Cooldown snapshot taken before the increment (legacy order).
            in_cooldown = bars_since_exit < cooldown_bars
            if not in_position:
                bars_since_exit += 1

            # Entry (skipped by the legacy skeleton when in position / cooling).
            if not in_position and not in_cooldown:
                entry_threshold = current_52w_high * (1 - entry_threshold_pct / 100)
                if close_price >= entry_threshold:
                    entry_price = close_price
                    entry_52w_high = float(current_52w_high)
                    highest_since_entry = close_price
                    bars_in_trade = 0
                    in_position = True
                    # Lazy: bar_time is pure in ts_ns[i] and only read on
                    # entry/exit, so most bars no longer build a datetime.
                    entry_time = _bar_time(candles, i)
                    bars_since_exit = 0

            # Exit management — also runs on the entry bar, as legacy did.
            if not in_position:
                continue
            bars_in_trade += 1
            if highest_since_entry is None or high_price > highest_since_entry:
                highest_since_entry = high_price

            exit_reason = None
            # 1. Trailing stop, only once price closes above the entry 52W high.
            if entry_52w_high and close_price > entry_52w_high:
                if highest_since_entry:
                    trailing_stop_price = highest_since_entry * (1 - trailing_stop_pct / 100)
                    if close_price <= trailing_stop_price:
                        exit_reason = "TRAILING_STOP"
            # 2. Stop loss (close-based).
            if not exit_reason and entry_price:
                sl_price = entry_price * (1 - stop_loss_pct / 100)
                if close_price <= sl_price:
                    exit_reason = "SL"
            # 3. Max holding.
            if not exit_reason and bars_in_trade >= max_holding_bars:
                exit_reason = "MAX_HOLDING"

            if not exit_reason:
                continue

            rec = build_trade_record(
                entry_price=float(entry_price),
                exit_price=close_price,
                entry_time=entry_time,
                exit_time=_bar_time(candles, i),
                qty=trade_size,
                side="LONG",
                exit_reason=exit_reason,
                extra={
                    "52w_high": round(entry_52w_high, 2) if entry_52w_high is not None else None,
                },
                sl_price=None,
                tp_price=None,
                params=resolve_trade_context(params, symbol),
            )
            # Bar-count hold under an explicit name; hold_duration_minutes is
            # the real elapsed time the shared builder computes.
            rec["hold_bars_equivalent_minutes"] = bars_in_trade * 24 * 60
            trades.append(rec)

            entry_price = None
            entry_52w_high = None
            highest_since_entry = None
            bars_in_trade = 0
            in_position = False
            entry_time = None
            bars_since_exit = 1  # target's reset_cooldown_to=1

        return trades
