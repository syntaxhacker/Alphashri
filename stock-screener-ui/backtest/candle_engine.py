"""Fast array-based candle engine for backtests.

This module converts an OHLCV DataFrame into flat NumPy arrays once, so
strategies migrating to the candle engine can work bar-by-bar over arrays
instead of per-bar objects. It deliberately imports neither the legacy
simulation shim nor any external trading package: importing this module
must stay cheap and side-effect free apart from NumPy/pandas/costs.

Timestamp semantics mirror the legacy path exactly (frame normalisation in
the strategies plus ``BarDataWrangler.process``): a naive index is tagged
UTC, a tz-aware index is converted to UTC, and ``ts_ns`` is that UTC
index's nanosecond value. No other conversion is applied to ``ts_ns``;
IST fields are derived by converting the UTC index to Asia/Kolkata,
which is what ``get_ist_time(ts_ns)`` computes for trade records.

There is intentionally no trailing-stop helper here. ORB/SR exited on
close-based P&L thresholds at the bar close, while the 52W family trails
only after strategy-specific activation (e.g. a 52W-high cross) with its
own priority chain, so a shared helper would force unlike exit rules
into one shape. Strategy lanes implement trailing locally over arrays.
"""

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

from backtest.costs import calculate_trading_costs

__all__ = [
    "CandleData",
    "build_trade_record",
    "ema_array",
    "first_hit",
    "is_daily_bar_frame",
    "sma_array",
]

_IST_TZ = "Asia/Kolkata"
_IST = ZoneInfo(_IST_TZ)

# Fixed +05:30 equals Asia/Kolkata for every instant >= _IST_FIXED_MIN_NS_UTC
# (1945-10-14T17:30:00Z, zoneinfo-verified); earlier instants take the pandas
# tz_convert path below. Upper bound stops ts_ns + offset overflowing int64.
_IST_OFFSET_NS = 19_800_000_000_000
_IST_FIXED_MIN_NS_UTC = -764_145_000_000_000_000
_IST_FIXED_MAX_NS_UTC = np.iinfo(np.int64).max - _IST_OFFSET_NS


@dataclass
class CandleData:
    ts_ns: np.ndarray  # int64 UTC nanoseconds (see module docstring)
    open: np.ndarray  # float64
    high: np.ndarray
    low: np.ndarray
    close: np.ndarray
    volume: np.ndarray  # float64, zeros if column absent
    index: pd.DatetimeIndex  # tz-aware UTC, aligned
    ist_hour: np.ndarray  # int64, Asia/Kolkata hour per bar
    ist_minute: np.ndarray  # int64
    ist_date: np.ndarray  # datetime64[D], IST calendar date per bar

    def __post_init__(self) -> None:
        # Direct construction (not via from_frame) gets the same dtypes.
        self.ts_ns = np.asarray(self.ts_ns, dtype=np.int64)
        self.open = np.asarray(self.open, dtype=np.float64)
        self.high = np.asarray(self.high, dtype=np.float64)
        self.low = np.asarray(self.low, dtype=np.float64)
        self.close = np.asarray(self.close, dtype=np.float64)
        self.volume = np.asarray(self.volume, dtype=np.float64)
        self.index = pd.DatetimeIndex(self.index)
        self.ist_hour = np.asarray(self.ist_hour, dtype=np.int64)
        self.ist_minute = np.asarray(self.ist_minute, dtype=np.int64)
        self.ist_date = np.asarray(self.ist_date, dtype="datetime64[D]")

    @classmethod
    def from_frame(cls, df) -> "CandleData":
        """Build from a frame with lowercase open/high/low/close(/volume).

        Row order is preserved exactly; no sorting is applied.
        """
        idx = df.index
        if not isinstance(idx, pd.DatetimeIndex):
            idx = pd.DatetimeIndex(pd.to_datetime(idx))
        if idx.tz is None:
            idx_utc = idx.tz_localize("UTC")
        else:
            idx_utc = idx.tz_convert("UTC")
        nat_count = int(idx_utc.isna().sum())
        if nat_count:
            raise ValueError(
                f"CandleData.from_frame: index contains NaT timestamps "
                f"({nat_count} found); refusing to build candle arrays "
                f"from corrupt timestamps"
            )
        # asi8 is in the index's own unit (us/s indexes in pandas 3), so
        # normalise to ns first, matching BarDataWrangler's ts_event.
        as_unit = getattr(idx_utc, "as_unit", None)
        if as_unit is not None:
            idx_utc = as_unit("ns")

        # ts_ns is ns-normalised above; NaT already rejected, so no sentinel here.
        ts_ns = np.asarray(idx_utc.asi8, dtype=np.int64)
        if len(ts_ns) and (ts_ns.min() < _IST_FIXED_MIN_NS_UTC or ts_ns.max() > _IST_FIXED_MAX_NS_UTC):
            ist_idx = idx_utc.tz_convert(_IST_TZ)
            ist_hour = np.asarray(ist_idx.hour, dtype=np.int64)
            ist_minute = np.asarray(ist_idx.minute, dtype=np.int64)
            ist_date = np.asarray(ist_idx.date, dtype="datetime64[D]")
        else:
            ist_ns = ts_ns + _IST_OFFSET_NS
            ist_hour = ((ist_ns // 3_600_000_000_000) % 24).astype(np.int64, copy=False)
            ist_minute = ((ist_ns // 60_000_000_000) % 60).astype(np.int64, copy=False)
            ist_date = (ist_ns // 86_400_000_000_000).astype("datetime64[D]")
        if "volume" in df.columns:
            volume = df["volume"].to_numpy(dtype=np.float64)
        else:
            volume = np.zeros(len(df), dtype=np.float64)

        return cls(
            ts_ns=ts_ns,
            open=df["open"].to_numpy(dtype=np.float64),
            high=df["high"].to_numpy(dtype=np.float64),
            low=df["low"].to_numpy(dtype=np.float64),
            close=df["close"].to_numpy(dtype=np.float64),
            volume=volume,
            index=idx_utc,
            ist_hour=ist_hour,
            ist_minute=ist_minute,
            ist_date=ist_date,
        )

    def __len__(self) -> int:
        return len(self.ts_ns)

    def ist_datetime(self, i: int) -> datetime:
        """IST datetime of bar ``i`` (for trade records)."""
        # Pure datetime arithmetic instead of a per-call pd.Timestamp +
        # tz_convert (the hottest call in trade-heavy adapters): the UTC
        # instant is split exactly, converted with zoneinfo, and the
        # sub-microsecond remainder truncated like pandas' to_pydatetime.
        sec, nanos = divmod(int(self.ts_ns[i]), 1_000_000_000)
        dt = datetime.fromtimestamp(sec, tz=timezone.utc).astimezone(_IST)
        micros = nanos // 1000
        return dt + timedelta(microseconds=micros) if micros else dt

    def session_end(self, i: int) -> int:
        """First index > ``i`` with a different IST date, else ``len``."""
        if len(self) == 0 or i >= len(self) - 1:
            return len(self)
        different = self.ist_date[i + 1 :] != self.ist_date[i]
        if not different.any():
            return len(self)
        return i + 1 + int(np.argmax(different))


def is_daily_bar_frame(candles) -> bool:
    """True when the frame has at most one bar per IST session date.

    Daily (and weekly/monthly) bars carry a single bar per session; a real
    intraday frame always has several. Intraday-only strategies (ORB, SR
    breakout, EMA cross, SMC) key off the 09:15-15:30 session clock and need
    multiple bars per session, so they check this and return no trades
    explicitly instead of silently skipping every bar of a daily frame.
    """
    n = len(candles)
    if n < 2:
        return False
    return bool(np.unique(np.asarray(candles.ist_date)).size == n)


def ema_array(values, span: int) -> np.ndarray:
    """pandas ``ewm(span=span, adjust=False).mean()`` as a float64 array."""
    return pd.Series(values).ewm(span=span, adjust=False).mean().to_numpy(dtype=np.float64)


def sma_array(values, window: int) -> np.ndarray:
    """pandas ``rolling(window).mean()`` as a float64 array."""
    return pd.Series(values).rolling(window).mean().to_numpy(dtype=np.float64)


def first_hit(c, start, side, sl_price=None, tp_price=None, end=None):
    """First bar in ``[start, end)`` hitting SL or TP, vectorised.

    LONG: SL hit when ``low <= sl_price``, TP when ``high >= tp_price``.
    SHORT is mirrored (SL ``high >= sl_price``, TP ``low <= tp_price``).
    Returns ``(idx, exit_price, "SL"/"TP")`` for the first hitting bar,
    with the exit price at the SL/TP level itself; if both levels are
    hit on the same bar SL wins. No hit returns ``(None, None, None)``.
    """
    if side not in ("LONG", "SHORT"):
        raise ValueError(f"side must be 'LONG' or 'SHORT', got {side!r}")
    start_i = int(start)
    end_i = len(c) if end is None else int(end)
    highs = c.high[start_i:end_i]
    lows = c.low[start_i:end_i]

    if side == "LONG":
        sl_mask = None if sl_price is None else lows <= sl_price
        tp_mask = None if tp_price is None else highs >= tp_price
    else:
        sl_mask = None if sl_price is None else highs >= sl_price
        tp_mask = None if tp_price is None else lows <= tp_price

    sl_off = int(np.argmax(sl_mask)) if sl_mask is not None and sl_mask.any() else None
    tp_off = int(np.argmax(tp_mask)) if tp_mask is not None and tp_mask.any() else None

    if sl_off is None and tp_off is None:
        return (None, None, None)
    if tp_off is None or (sl_off is not None and sl_off <= tp_off):
        return (start_i + sl_off, sl_price, "SL")
    return (start_i + tp_off, tp_price, "TP")


def build_trade_record(entry_price, exit_price, entry_time, exit_time, qty, side, exit_reason, extra=None, sl_price=None, tp_price=None) -> dict:
    """Build a trade record field-for-field compatible with the legacy builder.

    Matches the record the old strategy-instance builder produced, including
    side-aware costs (the trade ``side`` is threaded into
    ``calculate_trading_costs`` so SHORT legs are not charged as LONG), for
    every field a free function can know. The one exception is the legacy
    builder's fallback to a strategy instance's ``_sl_price``/``_tp_price``
    attributes when neither an argument nor ``extra`` supplies them; without
    ``self`` there is nothing to fall back to, so callers pass ``sl_price`` /
    ``tp_price`` explicitly (or via ``extra``), which are honoured here.
    """
    if side == "SHORT":
        gross_pnl = (entry_price - exit_price) * abs(qty)
        gross_pnl_pct = ((entry_price - exit_price) / entry_price) * 100 if entry_price > 0 else 0.0
    else:
        gross_pnl = (exit_price - entry_price) * abs(qty)
        gross_pnl_pct = ((exit_price - entry_price) / entry_price) * 100 if entry_price > 0 else 0.0

    # Thread the trade side so SHORT entries are charged STT on the sell
    # (entry) leg and stamp duty on the buy (exit) leg.
    costs = calculate_trading_costs(entry_price, exit_price, abs(qty), side=side)

    net_pnl = gross_pnl - costs["total_costs"]
    net_pnl_pct = (net_pnl / (entry_price * abs(qty))) * 100 if entry_price > 0 and qty != 0 else 0.0

    hold = int((exit_time - entry_time).total_seconds() / 60) if entry_time and exit_time else 0

    extra = dict(extra) if extra else {}
    if sl_price is None:
        sl_price = extra.get("sl_price")
    if tp_price is None:
        tp_price = extra.get("tp_price")

    rec = {
        "entry_price": round(entry_price, 2) if isinstance(entry_price, (int, float)) else entry_price,
        "exit_price": round(exit_price, 2) if isinstance(exit_price, (int, float)) else exit_price,
        "entry_time": entry_time.strftime("%Y-%m-%dT%H:%M") if entry_time else None,
        "exit_time": exit_time.strftime("%Y-%m-%dT%H:%M") if exit_time else None,
        "quantity": abs(qty),
        "gross_pnl": round(gross_pnl, 2),
        "gross_pnl_pct": round(gross_pnl_pct, 2),
        "trading_costs": round(costs["total_costs"], 2),
        "net_pnl": round(net_pnl, 2),
        "net_pnl_pct": round(net_pnl_pct, 2),
        "exit_reason": exit_reason,
        "hold_duration_minutes": hold,
        "date": entry_time.strftime("%Y-%m-%d") if entry_time else None,
        "side": side,
        "sl_price": round(sl_price, 2) if isinstance(sl_price, (int, float)) else sl_price,
        "tp_price": round(tp_price, 2) if isinstance(tp_price, (int, float)) else tp_price,
    }
    if extra:
        rec.update({k: v for k, v in extra.items() if k not in ("sl_price", "tp_price")})
    return rec
