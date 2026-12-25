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

from contextvars import ContextVar
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import math
import numbers
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

from backtest.costs import calculate_trading_costs

__all__ = [
    "CandleData",
    "DEFAULT_CAPITAL",
    "DEFAULT_RISK_REWARD",
    "INCLUDE_TRADE_METRICS_FLAG",
    "allows_equal_sl_tp",
    "build_trade_record",
    "ema_array",
    "first_hit",
    "instrument_kind_for_symbol",
    "is_daily_bar_frame",
    "parse_risk_reward",
    "LIVE_TRADE_METRICS",
    "resolve_adapter_sl_tp",
    "resolve_sl_tp_params",
    "resolve_trade_context",
    "sma_array",
    "TRADE_METRIC_KEYS",
]

_IST_TZ = "Asia/Kolkata"
_IST = ZoneInfo(_IST_TZ)

DEFAULT_CAPITAL = 100000.0
DEFAULT_RISK_REWARD = "1:2"
DEFAULT_RISK_PER_TRADE_PCT = 1.0
# Internal flag set by the live API path: additive trade metrics must never
# appear on default adapter calls used by parity goldens.
INCLUDE_TRADE_METRICS_FLAG = "include_trade_metrics"
# Live API context carries the opt-in flag + risk/capital params through
# strategy wrappers that rebuild their own adapter param subsets.
LIVE_TRADE_METRICS: ContextVar[dict | None] = ContextVar(
    "backtest_live_trade_metrics", default=None
)
# Index spot/premium ticks at 0.05 for every underlying in
# api.options_underlying.INDEX_CONTRACT_META; used only when that registry
# cannot be imported or a non-registered index symbol is backtested.
_DEFAULT_INDEX_TICK = 0.05
_INDEX_SYMBOL_PREFIXES = (
    "NIFTY", "BANKNIFTY", "SENSEX", "FINNIFTY", "MIDCPNIFTY", "BANKEX",
)
# Additive trade-record keys forwarded by chart_data.format_trade_markers.
TRADE_METRIC_KEYS = (
    "capital", "risk_points", "reward_points", "price_points", "ticks",
    "instrument_kind", "tick_size", "risk_reward", "sl_pct", "tp_pct",
    "sl_points", "tp_points", "sl_ticks", "tp_ticks", "sizing_mode",
    "points", "lots", "lot_size", "symbol",
)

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


def _as_float(value):
    if value is None or isinstance(value, bool):
        return None
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    return out if math.isfinite(out) else None


def _round2(value):
    return round(value, 2) if value is not None else None


def parse_risk_reward(value):
    """Return the numeric reward:risk ratio from a preset, numeric ratio or custom.

    ``"1:1"`` -> 1.0, ``"1:2"`` -> 2.0, ``2.5`` / ``"2.5"`` -> 2.5.
    ``"custom"`` returns None so explicit SL/TP levels govern without derivation.
    """
    numeric = _as_float(value)
    if numeric is not None:
        if numeric <= 0:
            raise ValueError(f"risk_reward ratio must be > 0, got {numeric}")
        return numeric
    if value is None or isinstance(value, bool):
        return None
    text = str(value).strip().lower().replace(" ", "")
    if text in ("", "custom", "manual"):
        return None
    if ":" in text:
        parts = text.split(":")
        if len(parts) != 2:
            raise ValueError(f"invalid risk_reward preset {value!r}")
        risk, reward = _as_float(parts[0]), _as_float(parts[1])
        if risk is None or reward is None or risk <= 0 or reward <= 0:
            raise ValueError(f"invalid risk_reward preset {value!r}")
        return reward / risk
    raise ValueError(f"invalid risk_reward {value!r}")


def allows_equal_sl_tp(params=None) -> bool:
    """True only when ``risk_reward`` resolves to a 1:1 preset (equal SL/TP).

    Legacy and Custom params without a 1:1 ratio keep the strict ``SL < TP``
    rule so an accidentally equal explicit pair is still rejected.
    """
    if not params or params.get("risk_reward") is None:
        return False
    try:
        return parse_risk_reward(params.get("risk_reward")) == 1.0
    except ValueError:
        return False


def resolve_sl_tp_params(params=None) -> dict:
    """Resolve canonical SL/TP percentages and the reward:risk ratio from params.

    Explicit ``take_profit_pct``/``tp_pct`` always wins. When ``risk_reward``
    is set and no explicit TP exists, ``tp_pct = sl_pct * ratio``. Aliases
    ``stop_loss_pct``/``stop_loss`` and ``tp_pct``/``take_profit_pct`` are
    preserved in the returned copy without mutating the caller's dict.
    """
    resolved = dict(params) if params else {}
    sl = next(
        (_as_float(resolved[k]) for k in ("sl_pct", "stop_loss_pct", "stop_loss")
         if _as_float(resolved.get(k)) is not None),
        None,
    )
    tp = next(
        (_as_float(resolved[k]) for k in ("take_profit_pct", "tp_pct")
         if _as_float(resolved.get(k)) is not None),
        None,
    )
    if sl is not None:
        resolved["sl_pct"] = sl
    if tp is not None:
        resolved["tp_pct"] = tp
        resolved["take_profit_pct"] = tp

    ratio = parse_risk_reward(resolved.get("risk_reward"))
    if sl is not None and tp is None and ratio is not None:
        derived_tp = sl * ratio
        resolved["tp_pct"] = derived_tp
        resolved["take_profit_pct"] = derived_tp
    if sl is not None and sl > 0 and tp is not None:
        ratio = abs(tp) / abs(sl)
    if ratio is not None:
        resolved["risk_reward_ratio"] = ratio
    return resolved


def resolve_trade_context(params, symbol=None) -> dict:
    """Merge live-API metrics context into adapter params (copy, never mutates).

    Direct adapter calls (parity goldens) have no context and get ``params``
    unchanged. For a preset/numeric ``risk_reward`` we drop the wrapper's
    default TP so ``resolve_sl_tp_params`` derives TP = SL × ratio.
    """
    ctx = LIVE_TRADE_METRICS.get()
    if not ctx:
        return params
    out = dict(params or {})
    for key, value in ctx.items():
        if value is not None:
            out.setdefault(key, value)
    if symbol is not None and "symbol" not in out:
        out["symbol"] = symbol
    try:
        ratio = parse_risk_reward(ctx.get("risk_reward"))
    except ValueError:
        ratio = None
    if ratio is not None:
        out.pop("take_profit_pct", None)
        out.pop("tp_pct", None)
    return out


def resolve_adapter_sl_tp(params, default_sl_pct, default_tp_pct):
    """Resolve adapter SL/TP percent when ``risk_reward`` is present, else None.

    Returning None for legacy param dicts keeps each adapter's exact alias
    precedence (and therefore parity goldens) untouched; when ``risk_reward``
    is set, presets/numeric ratios derive TP from SL unless TP is explicit.
    """
    if not params or params.get("risk_reward") is None:
        return None
    base = dict(params)
    sl = next(
        (_as_float(base[k]) for k in ("sl_pct", "stop_loss_pct", "stop_loss")
         if _as_float(base.get(k)) is not None),
        None,
    )
    if sl is None:
        sl = float(default_sl_pct)
    base["sl_pct"] = sl
    resolved = resolve_sl_tp_params(base)
    tp = _as_float(resolved.get("tp_pct"))
    if tp is None:
        tp = float(default_tp_pct)
    return float(sl), float(tp)


def _index_contract_meta() -> dict:
    try:
        from api.options_underlying import INDEX_CONTRACT_META

        return INDEX_CONTRACT_META
    except Exception:
        return {}


def _normalize_symbol(symbol) -> str:
    return str(symbol or "").strip().upper().replace(" ", "").replace("-", "").replace("_", "")


def instrument_kind_for_symbol(symbol) -> str:
    """``"index"`` for NIFTY/BANKNIFTY/SENSEX/FINNIFTY/MIDCPNIFTY etc., else ``"equity"``."""
    text = str(symbol or "").strip().upper()
    if text.startswith(("NSE_INDEX|", "BSE_INDEX|")):
        return "index"
    normalized = _normalize_symbol(text)
    if normalized in _index_contract_meta() or normalized.startswith(_INDEX_SYMBOL_PREFIXES):
        return "index"
    return "equity"


def _index_tick_size(symbol) -> float:
    meta = _index_contract_meta()
    text = str(symbol or "").strip().upper()
    if "|" in text:
        display = _normalize_symbol(text.split("|", 1)[1])
        for key, entry in meta.items():
            if display == key or display == _normalize_symbol(entry.get("name", "")):
                return _as_float(entry.get("tick_size")) or _DEFAULT_INDEX_TICK
        if display.startswith("NIFTY50"):
            return _as_float(meta.get("NIFTY", {}).get("tick_size")) or _DEFAULT_INDEX_TICK
        if display.startswith("NIFTYBANK"):
            return _as_float(meta.get("BANKNIFTY", {}).get("tick_size")) or _DEFAULT_INDEX_TICK
    key = _normalize_symbol(text)
    if key in meta:
        return _as_float(meta[key].get("tick_size")) or _DEFAULT_INDEX_TICK
    return _DEFAULT_INDEX_TICK


def _index_lot_size(symbol) -> float:
    meta = _index_contract_meta()
    key = _normalize_symbol(symbol)
    if key in meta:
        return _as_float(meta[key].get("lot_size")) or 0.0
    return 0.0


def _enrich_trade_record(rec, *, entry_price, exit_price, qty, side,
                         sl_price, tp_price, params, extra):
    """Merge opt-in capital/quantity/points/ticks metrics into a trade record."""
    resolved = resolve_sl_tp_params(params)
    capital = _as_float(resolved.get("capital"))
    if capital is None or capital <= 0:
        capital = DEFAULT_CAPITAL

    symbol = resolved.get("symbol") or (extra or {}).get("symbol")
    kind = resolved.get("instrument_kind") or instrument_kind_for_symbol(symbol)
    if kind not in ("index", "equity"):
        kind = "equity"
    tick_size = _as_float(resolved.get("tick_size"))
    if kind == "index" and (tick_size is None or tick_size <= 0):
        tick_size = _index_tick_size(symbol)
    elif tick_size is not None and tick_size <= 0:
        tick_size = None

    entry = _as_float(entry_price)
    exit_ = _as_float(exit_price)
    sl_px = _as_float(sl_price)
    tp_px = _as_float(tp_price)
    sl_pct = _as_float(resolved.get("sl_pct"))
    tp_pct = _as_float(resolved.get("tp_pct"))

    recorded_risk_points = _as_float(rec.get("risk_points"))
    risk_points = (
        recorded_risk_points if recorded_risk_points is not None
        else abs(entry - sl_px) if entry is not None and sl_px is not None
        else (abs(entry) * abs(sl_pct) / 100 if entry is not None and sl_pct is not None else None)
    )
    reward_points = (
        abs(tp_px - entry) if entry is not None and tp_px is not None
        else (abs(entry) * abs(tp_pct) / 100 if entry is not None and tp_pct is not None else None)
    )
    price_points = (
        (entry - exit_) if side == "SHORT" else (exit_ - entry)
    ) if entry is not None and exit_ is not None else None

    sizing_mode = "risk" if (
        bool(resolved.get("risk_based_sizing"))
        or str(resolved.get("sizing_mode", "")).strip().lower() == "risk"
    ) else "fixed"
    if sizing_mode == "risk":
        risk_pct = _as_float(resolved.get("risk_per_trade_pct"))
        if risk_pct is None or risk_pct < 0:
            risk_pct = DEFAULT_RISK_PER_TRADE_PCT
        risk_budget = capital * abs(risk_pct) / 100.0
        sized_qty = max(1, int(risk_budget // risk_points)) if risk_points and risk_points > 0 else abs(qty)
    else:
        trade_size = _as_float(resolved.get("trade_size"))
        sized_qty = int(trade_size) if trade_size is not None and trade_size > 0 else abs(qty)

    if sized_qty != abs(qty) and entry is not None and exit_ is not None and entry > 0:
        gross_pnl = (entry - exit_) * sized_qty if side == "SHORT" else (exit_ - entry) * sized_qty
        costs = calculate_trading_costs(entry, exit_, sized_qty, side=side)
        net_pnl = gross_pnl - costs["total_costs"]
        rec.update({
            "quantity": sized_qty,
            "gross_pnl": round(gross_pnl, 2),
            "gross_pnl_pct": round(_gross_pnl_pct(entry, exit_, sized_qty, side), 2),
            "trading_costs": round(costs["total_costs"], 2),
            "net_pnl": round(net_pnl, 2),
            "net_pnl_pct": round((net_pnl / (entry * sized_qty)) * 100, 2),
        })
    elif sized_qty != abs(qty):
        rec["quantity"] = sized_qty

    ratio = _as_float(resolved.get("risk_reward_ratio"))
    if ratio is None and risk_points and risk_points > 0 and reward_points is not None:
        ratio = reward_points / risk_points

    def _in_ticks(points):
        return _round2(points / tick_size) if kind == "index" and points is not None and tick_size else None

    lot_size = _as_float(resolved.get("lot_size"))
    if kind == "index" and (lot_size is None or lot_size <= 0):
        lot_size = _index_lot_size(symbol) or None
    lots = _round2(sized_qty / lot_size) if kind == "index" and lot_size and lot_size > 0 else None

    rec.update({
        "capital": capital,
        "risk_points": _round2(risk_points),
        "reward_points": _round2(reward_points),
        "price_points": _round2(price_points),
        "points": _round2(price_points),
        "ticks": _in_ticks(price_points),
        "instrument_kind": kind,
        "tick_size": tick_size if kind == "index" else None,
        "risk_reward": _round2(ratio),
        "sl_pct": _round2(sl_pct),
        "tp_pct": _round2(tp_pct),
        "sl_points": _round2(risk_points),
        "tp_points": _round2(reward_points),
        "sl_ticks": _in_ticks(risk_points),
        "tp_ticks": _in_ticks(reward_points),
        "sizing_mode": sizing_mode,
        "lot_size": lot_size if kind == "index" else None,
        "lots": lots,
    })
    if symbol is not None:
        rec["symbol"] = symbol
    return rec


def _gross_pnl_pct(entry, exit_, qty, side) -> float:
    if entry <= 0 or qty == 0:
        return 0.0
    return ((entry - exit_) if side == "SHORT" else (exit_ - entry)) / entry * 100


def _require_finite_real(value, label: str) -> float:
    if isinstance(value, bool) or not isinstance(value, numbers.Real):
        raise TypeError(
            f"build_trade_record: {label} must be a real number, "
            f"got {type(value).__name__} {value!r}"
        )
    number = float(value)
    if not math.isfinite(number):
        raise ValueError(
            f"build_trade_record: {label} must be finite, got {value!r}"
        )
    return number


def build_trade_record(entry_price, exit_price, entry_time, exit_time, qty, side, exit_reason, extra=None, sl_price=None, tp_price=None, *, params=None) -> dict:
    """Build a trade record field-for-field compatible with the legacy builder.

    Matches the record the old strategy-instance builder produced, including
    side-aware costs (the trade ``side`` is threaded into
    ``calculate_trading_costs`` so SHORT legs are not charged as LONG), for
    every field a free function can know. The one exception is the legacy
    builder's fallback to a strategy instance's ``_sl_price``/``_tp_price``
    attributes when neither an argument nor ``extra`` supplies them; without
    ``self`` there is nothing to fall back to, so callers pass ``sl_price`` /
    ``tp_price`` explicitly (or via ``extra``), which are honoured here.

    Passing ``params`` with ``include_trade_metrics=True`` opts into additive
    capital/risk-reward/points/ticks fields (see ``_enrich_trade_record``)
    without changing the default output shape any parity golden depends on.
    """
    entry_px = _require_finite_real(entry_price, "entry_price")
    exit_px = _require_finite_real(exit_price, "exit_price")
    qty_abs = abs(_require_finite_real(qty, "qty"))
    if entry_px <= 0:
        raise ValueError(
            f"build_trade_record: entry_price must be positive, got {entry_price!r}"
        )
    if exit_px <= 0:
        raise ValueError(
            f"build_trade_record: exit_price must be positive, got {exit_price!r}"
        )
    if qty_abs <= 0:
        raise ValueError(
            f"build_trade_record: qty must be non-zero, got {qty!r}"
        )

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
    if params is not None and params.get(INCLUDE_TRADE_METRICS_FLAG):
        _enrich_trade_record(
            rec, entry_price=entry_price, exit_price=exit_price, qty=qty,
            side=side, sl_price=sl_price, tp_price=tp_price,
            params=params, extra=extra,
        )
    return rec
