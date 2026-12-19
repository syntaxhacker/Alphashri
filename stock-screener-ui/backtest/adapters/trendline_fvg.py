"""Trendline + FVG break candle-engine adapter.

Bridges the pure-frame detector in ``backtest.trendline_fvg`` to the candle
adapter registry. The detector is imported lazily inside ``run_on_candles``
so this module (and its registration) imports even while the core file is
in flight or absent; tests can stub ``detect_signals`` on the module
attribute (or inject a module through ``sys.modules``).

Execution is honest about information order: a signal is emitted on a bar
close, so the trade fills at the NEXT bar's open and is managed from that
entry bar onward. One position at a time -- a signal that fires while a
position is open is dropped, never deferred. Stops and targets fill at
their exact levels, the stop wins when both touch on one bar, and time
exits (``MAX_HOLDING``/``EOD``) fill at the bar's close.
"""

from __future__ import annotations

import math
from datetime import date, datetime

import numpy as np
import pandas as pd

from backtest.adapters import register_adapter
from backtest.candle_engine import CandleData, build_trade_record

DEFAULT_PARAMS = {
    "left": 2,
    "right": 2,
    "min_touches": 2,
    "fvg_lookback": 3,
    "sl_buffer_pct": 0.05,
    "max_hold_bars": 60,
    "side": "both",
    "break_tol_atr": 0.05,
    "max_trendline_age": 180,
    "trade_size": 1,
    "entry_mode": "next_open",
}

_VALID_SIDES = ("both", "long", "short")
_IST_TZ = "Asia/Kolkata"


def _resolve_params(params: dict) -> dict:
    """Typed params with defaults; raises ValueError on unsupported values."""
    raw = params or {}

    entry_mode = str(raw.get("entry_mode", DEFAULT_PARAMS["entry_mode"]))
    if entry_mode != "next_open":
        raise ValueError(
            f"entry_mode must be 'next_open' (only supported mode), got {entry_mode!r}"
        )

    side = str(raw.get("side", DEFAULT_PARAMS["side"])).lower()
    if side not in _VALID_SIDES:
        raise ValueError(f"side must be one of {_VALID_SIDES}, got {side!r}")

    max_hold_bars = int(raw.get("max_hold_bars", DEFAULT_PARAMS["max_hold_bars"]))
    if max_hold_bars < 1:
        raise ValueError(f"max_hold_bars must be >= 1, got {max_hold_bars}")

    trade_size = float(raw.get("trade_size", DEFAULT_PARAMS["trade_size"]))
    if not math.isfinite(trade_size) or trade_size <= 0:
        raise ValueError(f"trade_size must be a positive number, got {trade_size!r}")

    return {
        "left": int(raw.get("left", DEFAULT_PARAMS["left"])),
        "right": int(raw.get("right", DEFAULT_PARAMS["right"])),
        "min_touches": int(raw.get("min_touches", DEFAULT_PARAMS["min_touches"])),
        "fvg_lookback": int(raw.get("fvg_lookback", DEFAULT_PARAMS["fvg_lookback"])),
        "sl_buffer_pct": float(raw.get("sl_buffer_pct", DEFAULT_PARAMS["sl_buffer_pct"])),
        "max_hold_bars": max_hold_bars,
        "side": side,
        "break_tol_atr": float(raw.get("break_tol_atr", DEFAULT_PARAMS["break_tol_atr"])),
        "max_trendline_age": int(
            raw.get("max_trendline_age", DEFAULT_PARAMS["max_trendline_age"])
        ),
        "trade_size": trade_size,
        "entry_mode": entry_mode,
    }


def _finite(value):
    """``float(value)`` when finite, else None (JSON-safe extras)."""
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _first_finite(*values):
    for value in values:
        number = _finite(value)
        if number is not None:
            return number
    return None


def _norm_time(value):
    """Datetime-like extras to ISO strings; everything else passes through."""
    if value is None:
        return None
    if isinstance(value, np.datetime64):
        return pd.Timestamp(value).isoformat()
    if isinstance(value, (pd.Timestamp, datetime, date)):
        return value.isoformat()
    return value


def _to_frame(candles):
    if isinstance(candles, CandleData):
        # Reuse the one CandleData -> OHLCV frame reconstruction in the tree.
        from backtest.adapters.pattern_trade import candles_to_frame

        return candles_to_frame(candles)
    return candles


def _bar_time(candles, df, i: int) -> datetime:
    if isinstance(candles, CandleData):
        return candles.ist_datetime(i)
    if not isinstance(df.index, pd.DatetimeIndex):
        raise ValueError(
            "TrendlineFvgCandleAdapter needs a DataFrame with a DatetimeIndex "
            f"(got {type(df.index).__name__})"
        )
    ts = df.index[i]
    if ts.tzinfo is not None:
        ts = ts.tz_convert(_IST_TZ)
    return ts.to_pydatetime()


def _exit_for_bar(
    *,
    side: str,
    stop: float,
    target: float,
    high: float,
    low: float,
    close: float,
    bars_held: int,
    max_hold_bars: int,
    is_last_bar: bool,
):
    """``(reason, exit_price)`` for this bar, or ``(None, None)`` to hold.

    Intrabar levels are checked first with the stop winning when both are
    touched on the same bar; time exits fill at the close.
    """
    if side == "LONG":
        if low <= stop:
            return "SL", stop
        if high >= target:
            return "TP", target
    else:
        if high >= stop:
            return "SL", stop
        if low <= target:
            return "TP", target
    if bars_held >= max_hold_bars:
        return "MAX_HOLDING", close
    if is_last_bar:
        return "EOD", close
    return None, None


class TrendlineFvgCandleAdapter:
    """StrategyPort adapter for the Trendline + FVG break strategy."""

    def run_on_candles(self, candles, params: dict, symbol: str) -> list[dict]:
        if candles is None or len(candles) == 0:
            return []
        cfg = _resolve_params(params)
        df = _to_frame(candles)
        n = len(df)
        if n == 0:
            return []

        from backtest.trendline_fvg import detect_signals

        signals = (
            detect_signals(
                df,
                left=cfg["left"],
                right=cfg["right"],
                min_touches=cfg["min_touches"],
                fvg_lookback=cfg["fvg_lookback"],
                sl_buffer_pct=cfg["sl_buffer_pct"],
                max_hold_bars=cfg["max_hold_bars"],
                side=cfg["side"],
                break_tol_atr=cfg["break_tol_atr"],
                max_trendline_age=cfg["max_trendline_age"],
            )
            or []
        )

        opens = np.asarray(df["open"], dtype=np.float64)
        highs = np.asarray(df["high"], dtype=np.float64)
        lows = np.asarray(df["low"], dtype=np.float64)
        closes = np.asarray(df["close"], dtype=np.float64)

        # One signal per break bar; the first is authoritative.
        signal_by_idx: dict[int, dict] = {}
        for sig in signals:
            if not isinstance(sig, dict):
                continue
            try:
                idx = int(sig.get("entry_idx"))
            except (TypeError, ValueError):
                continue
            if 0 <= idx < n:
                signal_by_idx.setdefault(idx, sig)

        trades: list[dict] = []
        max_hold_bars = cfg["max_hold_bars"]
        trade_size = cfg["trade_size"]
        position = None

        def _close(exit_idx: int, exit_price: float, reason: str) -> None:
            nonlocal position
            pos = position
            sig = pos["signal"]
            line = sig.get("trendline") if isinstance(sig.get("trendline"), dict) else {}
            zone = sig.get("fvg") if isinstance(sig.get("fvg"), dict) else {}

            def _time_field(flat_key: str, idx_key: str):
                value = sig.get(flat_key)
                if value is not None:
                    return _norm_time(value)
                try:
                    idx = int(line.get(idx_key))
                except (TypeError, ValueError):
                    return None
                if 0 <= idx < n:
                    return _bar_time(candles, df, idx).isoformat()
                return None

            # Pure 3-candle gap: bottom/top are the only FVG inputs the
            # adapter needs. Size is plain arithmetic, never a filter.
            fvg_bottom = _first_finite(sig.get("fvg_bottom"), zone.get("bottom"))
            fvg_top = _first_finite(sig.get("fvg_top"), zone.get("top"))
            fvg_size = _first_finite(sig.get("fvg_size"), zone.get("size"))
            if fvg_size is None and fvg_bottom is not None and fvg_top is not None:
                fvg_size = fvg_top - fvg_bottom

            extra = {
                "trendline_kind": sig.get("trendline_kind") or line.get("kind"),
                "trendline_p1_time": _time_field("trendline_p1_time", "p1_idx"),
                "trendline_p1_price": _first_finite(
                    sig.get("trendline_p1_price"), line.get("p1_price")
                ),
                "trendline_p2_time": _time_field("trendline_p2_time", "p2_idx"),
                "trendline_p2_price": _first_finite(
                    sig.get("trendline_p2_price"), line.get("p2_price")
                ),
                "fvg_bottom": fvg_bottom,
                "fvg_top": fvg_top,
                "fvg_size": fvg_size,
                "signal_rr": _finite(sig.get("rr")),
                "signal_idx": pos["signal_idx"],
                "entry_mode": "next_open",
            }
            trades.append(
                build_trade_record(
                    entry_price=pos["entry_price"],
                    exit_price=float(exit_price),
                    entry_time=_bar_time(candles, df, pos["entry_idx"]),
                    exit_time=_bar_time(candles, df, exit_idx),
                    qty=trade_size,
                    side=pos["side"],
                    exit_reason=reason,
                    extra=extra,
                    sl_price=pos["stop"],
                    tp_price=pos["target"],
                )
            )
            position = None

        for i in range(n):
            # Fill a pending next-open signal only when flat at this bar's
            # open; a signal that fired while a position was open is dropped.
            if position is None:
                sig = signal_by_idx.get(i - 1)
                if sig is not None:
                    try:
                        direction = int(sig.get("direction"))
                    except (TypeError, ValueError):
                        direction = 0
                    entry_price = float(opens[i])
                    stop = _finite(sig.get("stop"))
                    target = _finite(sig.get("target"))
                    valid = (
                        direction in (1, -1)
                        and math.isfinite(entry_price)
                        and entry_price > 0
                        and stop is not None
                        and target is not None
                        and stop > 0
                        and target > 0
                    )
                    if valid:
                        if direction > 0:
                            side = "LONG"
                            valid = stop < entry_price < target
                        else:
                            side = "SHORT"
                            valid = target < entry_price < stop
                    if valid:
                        position = {
                            "entry_idx": i,
                            "side": side,
                            "entry_price": entry_price,
                            "stop": stop,
                            "target": target,
                            "signal_idx": int(sig["entry_idx"]),
                            "signal": sig,
                        }

            # Manage an open position on this bar, including the entry bar.
            if position is not None:
                pos = position
                bars_held = i - pos["entry_idx"] + 1
                reason, exit_price = _exit_for_bar(
                    side=pos["side"],
                    stop=pos["stop"],
                    target=pos["target"],
                    high=float(highs[i]),
                    low=float(lows[i]),
                    close=float(closes[i]),
                    bars_held=bars_held,
                    max_hold_bars=max_hold_bars,
                    is_last_bar=i == n - 1,
                )
                if reason is not None:
                    _close(i, exit_price, reason)

        return trades


register_adapter("trendline_fvg", TrendlineFvgCandleAdapter())
