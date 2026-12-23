"""Opt-in WebSocket provisional chart-pattern engine (default OFF).

Upstox allows 2 MarketDataStreamerV3 connections per user, so this engine is
a process-wide singleton: :func:`live_ws_factory` creates at most one engine
(and one ``ltpc`` streamer) per process and returns that same engine on every
later enabled call. It is never constructed per viewer/request. Wiring (the
API lifespan) calls the factory once with
``chart_patterns.config.pattern_live_ws_provisional_enabled()``; disabled
(or any SDK/import/auth failure) yields ``None`` and never raises.

Data flow (mirrors ``api/paper/live_stream.py``):

* ``MarketDataStreamerV3`` runs in a daemon thread; its ``message`` callback
  normalises ``feeds -> ltpc`` payloads onto a bounded ``queue`` (full queue:
  tick dropped, never blocks the socket thread).
* A daemon consumer thread drains the queue into
  :meth:`ProvisionalEngine.on_tick` (single-threaded ingestion).
* :class:`ProvisionalAggregator` folds ticks into a forming IST 1m bar per
  symbol (open = first tick of the minute, high/low = extremes, close = last
  ``ltp``, volume = sum of ``ltq``) and derives today's 5m bars from the
  closed 1m bars + the forming 1m bar.
* :meth:`ProvisionalEngine.maybe_provisional` (at most once per IST minute
  per symbol) appends the forming 5m bar to the store's closed 5m frame,
  runs detection, flags hits ``provisional=True`` and emits them via ``sink``.

Tick shapes accepted by :func:`normalize_tick` / :func:`normalize_ticks`:

* normalised: ``{"symbol", "ltp", "ltt" (epoch s/ms/us or ISO), "ltq"?,
  "volume"?}`` (``ts``/``timestamp`` accepted in place of ``ltt``);
* the ``api/paper/live_stream.py`` price event: ``{"type": "price",
  "symbol", "ltp", "ltq", "ts"}``;
* a raw Upstox feed: ``{"instrument_key", "ltpc": {"ltp", "ltq", "ltt"}}``;
* a whole streamer message: ``{"feeds": {instrument_key: {"ltpc": {...}}},
  "currentTs": ...}`` (symbol derived from the instrument key / the
  ``instrument_to_symbol`` map).

Limitations:

* Volume is approximate only. LTPC ``ltq`` is the quantity of the last
  trade/update, not a delta stream: summing it over received ticks can
  double-count repeated updates and miss fills between ticks. Provisional
  bars must not be trusted for volume-confirmation logic the way closed
  official bars are.
* Ticks are assumed non-decreasing per symbol (streamer order); a tick in an
  earlier minute than the forming bar is ignored.
* Aggregator state is in-memory and today-only: a restart loses the forming
  bars, and yesterday's closed 1m bars are pruned on the first tick of a new
  IST date (closed bars are still offered to ``on_closed_1m`` first).
* Retraction covers only the currently forming 5m bar: a provisional hit
  that vanishes while its bin is still open is retracted, but once the bin
  rolls over the identity simply ages out (the closed-bar engine supersedes
  provisional state from that point).
* The SDK is imported in exactly one place, :func:`_start_streamer`, so
  importing this module (and every unit test) never touches ``upstox_client``.
"""

from __future__ import annotations

import dataclasses
import logging
import queue as thr_queue
import random
import threading
import time
from collections import OrderedDict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Mapping

import config
import pandas as pd

try:  # package-relative import (chart_patterns.live_ws)
    from .live import TIER_TIMEFRAMES  # type: ignore
except Exception:  # pragma: no cover - standalone load fallback
    try:
        from chart_patterns.live import TIER_TIMEFRAMES  # type: ignore
    except Exception:
        TIER_TIMEFRAMES = {  # mirror of chart_patterns.live.TIER_TIMEFRAMES
            "T0": ("5m", "15m", "1h", "1D"),
            "T1": ("5m", "15m", "1h", "1D"),
            "T2": ("5m", "15m", "1h", "1D"),
            "T3": ("15m", "1h", "1D"),
            "T4": ("1h", "1D"),
        }

logger = logging.getLogger(__name__)

__all__ = [
    "IST",
    "PROVISIONAL_TIMEFRAME",
    "OHLCV_COLUMNS",
    "ProvisionalAggregator",
    "ProvisionalEngine",
    "live_ws_factory",
    "create_live_ws_engine",
    "get_live_ws_engine",
    "reset_live_ws_factory_singleton",
    "normalize_tick",
    "normalize_ticks",
]

#: Canonical IST zone (``config.IST``; fixed +05:30, no DST in IST).
IST = config.IST
PROVISIONAL_TIMEFRAME = "5m"
OHLCV_COLUMNS = ["open", "high", "low", "close", "volume"]

_MAX_CLOSED_1M_PER_SYMBOL = 1000
_MAX_INSTRUMENT_KEYS = 5000  # ltpc cap per connection (live_stream precedent)

# Owned WS reconnect loop: the SDK's fixed 1s x retry_count retries are
# replaced by exponential backoff with jitter, hard-capped so a dead socket
# never spins or hammers Upstox.
_RECONNECT_BASE_SEC = 1.0
_RECONNECT_MAX_SEC = 30.0
_RECONNECT_JITTER = 0.25
# Replayed ticks after a reconnect are identical frames; remember the most
# recent identities (bounded, oldest evicted) so a replay never double-counts.
_DEDUPE_MAX = 4096


def _reconnect_delay(attempt: int) -> float:
    """Bounded exponential backoff with jitter for reconnect ``attempt``.

    ``attempt`` is 1-based; the exponential term doubles from
    :data:`_RECONNECT_BASE_SEC` and saturates at :data:`_RECONNECT_MAX_SEC`.
    Jitter is +/-:data:`_RECONNECT_JITTER` and the result is clamped to the
    cap, so ``0 <= delay <= _RECONNECT_MAX_SEC`` always holds.
    """
    exponential = min(
        _RECONNECT_MAX_SEC, _RECONNECT_BASE_SEC * (2 ** max(0, int(attempt) - 1))
    )
    jittered = exponential * (1.0 + random.uniform(-_RECONNECT_JITTER, _RECONNECT_JITTER))
    return max(0.0, min(_RECONNECT_MAX_SEC, jittered))


def _now_ist() -> datetime:
    """Current IST wall clock. Module-level so tests can monkeypatch it."""
    return datetime.now(IST)


def _norm_symbol(symbol: Any) -> str:
    if symbol is None:
        return ""
    return str(symbol).strip().upper()


def _finite_float(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    if out != out or out in (float("inf"), float("-inf")):
        return None
    return out


def _parse_ts(value: Any) -> datetime | None:
    """Coerce epoch s/ms/us, ISO strings or datetimes to aware UTC.

    Naive ISO/datetimes are read as UTC (the convention used across the
    repo's frames). Returns ``None`` for anything unparseable.
    """
    if value is None:
        return None
    if isinstance(value, datetime):
        dt = value
    elif isinstance(value, pd.Timestamp):
        dt = value.to_pydatetime()
    elif isinstance(value, (int, float)) and not isinstance(value, bool):
        num = _finite_float(value)
        if num is None:
            return None
        return _epoch_to_dt(num)
    elif isinstance(value, str):
        text = value.strip()
        if not text:
            return None
        num = _finite_float(text)
        if num is not None and _looks_like_epoch(text):
            return _epoch_to_dt(num)
        dt = _parse_iso(text)
        if dt is None:
            return None
    else:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _looks_like_epoch(text: str) -> bool:
    return text.replace(".", "", 1).replace("-", "", 1).replace("+", "", 1).isdigit()


def _epoch_to_dt(num: float) -> datetime | None:
    try:
        if abs(num) >= 1e14:  # microseconds
            seconds = num / 1e6
        elif abs(num) >= 1e11:  # milliseconds (epoch s is ~1.7e9 today)
            seconds = num / 1e3
        else:
            seconds = num
        return datetime.fromtimestamp(seconds, tz=timezone.utc)
    except (OverflowError, OSError, ValueError):
        return None


def _parse_iso(text: str) -> datetime | None:
    candidate = text[:-1] + "+00:00" if text.endswith(("Z", "z")) else text
    try:
        return datetime.fromisoformat(candidate)
    except ValueError:
        pass
    try:
        parsed = pd.to_datetime(text, utc=True)
    except Exception:
        return None
    if parsed is None or pd.isna(parsed):
        return None
    return parsed.to_pydatetime()


def _to_utc_ts(value: Any) -> pd.Timestamp:
    ts = pd.Timestamp(value)
    if ts.tzinfo is None:
        ts = ts.tz_localize("UTC")
    else:
        ts = ts.tz_convert("UTC")
    return ts


def _minute_start(value: Any) -> pd.Timestamp:
    """IST minute-bucket start (UTC timestamp) containing ``value``."""
    dt = _parse_ts(value)
    if dt is None:
        # pd.Timestamp fallback for already-compatible values.
        ts = _to_utc_ts(value).tz_convert(IST)
    else:
        ts = pd.Timestamp(dt).tz_convert(IST)
    return ts.replace(second=0, microsecond=0, nanosecond=0).tz_convert("UTC")


def _five_min_bin_start(minute_ts: Any) -> pd.Timestamp:
    """09:15-anchored 5m bin start (== clock 5m floor: 09:15 % 5 == 0)."""
    ist = _to_utc_ts(minute_ts).tz_convert(IST)
    floored = (ist.hour * 60 + ist.minute) // 5 * 5
    start = ist.normalize().replace(hour=0, minute=0, second=0, microsecond=0)
    start = start + pd.Timedelta(minutes=int(floored))
    return start.tz_convert("UTC")


def _symbol_from_instrument_key(instrument_key: Any, mapping: Mapping | None) -> str:
    if instrument_key in (mapping or {}):
        return _norm_symbol(mapping[instrument_key])  # type: ignore[index]
    if instrument_key:
        text = str(instrument_key)
        # live_stream fallback: "NSE_EQ|INE...|RELIANCE" -> "RELIANCE".
        return _norm_symbol(text.split("|")[-1] if "|" in text else text)
    return ""


def _first_present(raw: Mapping, keys) -> Any:
    for key in keys:
        if key in raw and raw[key] is not None:
            return raw[key]
    return None


def _build_normalized(symbol, ltp_raw, ltq_raw, volume_raw, ts_candidates) -> dict | None:
    sym = _norm_symbol(symbol)
    ltp = _finite_float(ltp_raw)
    if not sym or ltp is None or ltp <= 0:
        return None
    ltq = _finite_float(ltq_raw)
    volume = _finite_float(volume_raw)
    if not isinstance(ts_candidates, (list, tuple)):
        ts_candidates = [ts_candidates]
    # A present-but-unparseable timestamp rejects the tick; a missing one
    # leaves dt=None and the aggregator clock stamps arrival instead.
    present = [c for c in ts_candidates if c is not None]
    dt = None
    for candidate in present:
        dt = _parse_ts(candidate)
        if dt is not None:
            break
    if present and dt is None:
        return None
    return {
        "symbol": sym,
        "ltp": float(ltp),
        "ltt": dt.timestamp() if dt is not None else None,
        "dt": dt,
        "ltq": float(ltq) if ltq is not None and ltq >= 0 else None,
        "volume": float(volume) if volume is not None and volume >= 0 else None,
    }


def _tick_from_ltpc(instrument_key, ltpc, symbol_hint, ts_fallback, mapping) -> dict | None:
    if not isinstance(ltpc, Mapping):
        return None
    symbol = symbol_hint or _symbol_from_instrument_key(instrument_key, mapping)
    ts_candidates = [
        ltpc.get("ltt"),
        ltpc.get("ts"),
        ltpc.get("timestamp"),
        ts_fallback,
    ]
    return _build_normalized(
        symbol,
        ltpc.get("ltp"),
        _first_present(ltpc, ("ltq", "last_traded_quantity")),
        _first_present(ltpc, ("volume", "vol")),
        ts_candidates,
    )


def _tick_from_flat(raw: Mapping, mapping) -> dict | None:
    symbol = _first_present(raw, ("symbol", "trading_symbol"))
    if not symbol:
        symbol = _symbol_from_instrument_key(raw.get("instrument_key"), mapping)
    ts_candidates = [
        raw.get(key)
        for key in ("ltt", "ts", "timestamp", "time", "currentTs", "current_ts", "dt")
    ]
    return _build_normalized(
        symbol,
        _first_present(raw, ("ltp", "last_price", "price")),
        _first_present(raw, ("ltq", "last_traded_quantity")),
        _first_present(raw, ("volume", "vol")),
        ts_candidates,
    )


def normalize_tick(
    tick: Any, instrument_to_symbol: Mapping | None = None
) -> dict | None:
    """Normalise one tick dict; ``None`` when symbol/ltp are unusable.

    Accepts the shapes documented in the module docstring. A whole
    ``feeds`` streamer message is *not* a single tick (use
    :func:`normalize_ticks`); everything else yields at most one tick.
    The result is ``{"symbol", "ltp", "ltt" (epoch s|None), "dt"
    (aware UTC datetime|None), "ltq", "volume"}``.
    """
    if not isinstance(tick, Mapping):
        return None
    if isinstance(tick.get("feeds"), Mapping):
        return None
    ltpc = tick.get("ltpc")
    if isinstance(ltpc, Mapping):
        return _tick_from_ltpc(
            tick.get("instrument_key"),
            ltpc,
            tick.get("symbol"),
            _first_present(tick, ("ltt", "ts", "currentTs", "timestamp")),
            instrument_to_symbol,
        )
    return _tick_from_flat(tick, instrument_to_symbol)


def normalize_ticks(
    raw: Any, instrument_to_symbol: Mapping | None = None
) -> list[dict]:
    """Normalise a single tick or a whole ``feeds`` streamer message."""
    if not isinstance(raw, Mapping):
        return []
    feeds = raw.get("feeds")
    if isinstance(feeds, Mapping):
        fallback = _first_present(raw, ("currentTs", "current_ts", "ts"))
        out = []
        for instrument_key, feed in feeds.items():
            if not isinstance(feed, Mapping):
                continue
            ltpc = feed.get("ltpc")
            if not isinstance(ltpc, Mapping) and _finite_float(feed.get("ltp")) is not None:
                ltpc = feed  # flat feed carrying ltp directly
            tick = _tick_from_ltpc(
                instrument_key, ltpc, feed.get("symbol"), fallback, instrument_to_symbol
            )
            if tick is not None:
                out.append(tick)
        return out
    tick = normalize_tick(raw, instrument_to_symbol)
    return [tick] if tick is not None else []


def _is_recognized_feed(data: Any) -> bool:
    """True for a real streamer envelope even when it carries no usable tick.

    A ``feeds`` frame is the documented Upstox feed envelope (market info,
    empty feeds and similar still prove the socket is delivering), as is a
    flat event with a known ``type``. Anything else that yields no tick --
    unparseable payloads, junk dicts -- is NOT liveness: a socket spraying
    them must look silent to the tick heartbeat.
    """
    if not isinstance(data, Mapping):
        return False
    if isinstance(data.get("feeds"), Mapping):
        return True
    return str(data.get("type") or "").strip().lower() in (
        "price",
        "heartbeat",
        "market_info",
    )


# ---------------------------------------------------------------------------
# Aggregator
# ---------------------------------------------------------------------------


def _empty_bar(symbol: str, ts: pd.Timestamp, ltp: float, qty: float, dt) -> dict:
    return {
        "symbol": symbol,
        "ts": ts,
        "open": float(ltp),
        "high": float(ltp),
        "low": float(ltp),
        "close": float(ltp),
        "volume": float(qty),
        "ticks": 1,
        "first_ts": dt,
        "last_ts": dt,
    }


class ProvisionalAggregator:
    """Per-symbol forming 1m bars from ticks, with today's 5m derivation.

    ``update(tick)`` folds one tick (any shape :func:`normalize_ticks`
    accepts) into the forming bar; on an IST minute rollover the finished
    1m bar is returned and, when ``on_closed_1m`` was supplied, offered to
    it as ``on_closed_1m(bar_dict)`` (callback exceptions are swallowed).
    Volume sums ``ltq`` per tick (``volume`` only when ``ltq`` is absent) —
    see the module docstring for why that is only an approximation.
    """

    def __init__(
        self,
        on_closed_1m: Callable | None = None,
        *,
        clock: Callable | None = None,
        max_closed_1m_per_symbol: int = _MAX_CLOSED_1M_PER_SYMBOL,
        instrument_to_symbol: Mapping | None = None,
    ) -> None:
        self.on_closed_1m = on_closed_1m
        self._clock = clock
        self._max_closed = max(1, int(max_closed_1m_per_symbol))
        self.instrument_to_symbol = dict(instrument_to_symbol or {})
        self._lock = threading.RLock()
        # symbol -> {"forming": bar|None, "closed": OrderedDict[ts, bar]}
        self._state: dict[str, dict[str, Any]] = {}

    # -- ingestion ---------------------------------------------------------

    def _now(self) -> datetime:
        if self._clock is not None:
            dt = _parse_ts(self._clock())
        else:
            dt = None
        if dt is None:
            dt = _parse_ts(_now_ist())
        return dt if dt is not None else datetime.now(timezone.utc)

    def update(self, tick: Any, *, instrument_to_symbol: Mapping | None = None) -> dict | None:
        """Fold a tick; returns the bar closed by a minute rollover, if any."""
        mapping = instrument_to_symbol or self.instrument_to_symbol or None
        closed: dict | None = None
        for norm in normalize_ticks(tick, mapping):
            result = self._update_one(norm)
            if result is not None:
                closed = result
        return closed

    def on_tick(self, tick: Any) -> dict | None:
        return self.update(tick)

    def add_tick(self, tick: Any) -> dict | None:
        return self.update(tick)

    def _update_one(self, norm: dict) -> dict | None:
        dt = norm.get("dt") or self._now()
        minute = _minute_start(dt)
        qty_raw = norm.get("ltq")
        if qty_raw is None:
            qty_raw = norm.get("volume")
        qty = float(qty_raw) if qty_raw is not None else 0.0
        ltp = float(norm["ltp"])
        sym = norm["symbol"]
        closed_to_emit: dict | None = None
        with self._lock:
            state = self._state.setdefault(sym, {"forming": None, "closed": OrderedDict()})
            forming = state["forming"]
            if forming is None:
                self._prune_to_date(state, minute)
                state["forming"] = _empty_bar(sym, minute, ltp, qty, dt)
                return None
            if minute == forming["ts"]:
                forming["high"] = max(forming["high"], ltp)
                forming["low"] = min(forming["low"], ltp)
                forming["close"] = ltp
                forming["volume"] = float(forming["volume"]) + qty
                forming["ticks"] = int(forming["ticks"]) + 1
                forming["last_ts"] = dt
                return None
            if minute < forming["ts"]:
                return None  # stale/out-of-order tick; streamer order assumed
            # Minute rollover: close the forming bar, open the new one.
            closed_to_emit = dict(forming)
            new_date = _to_utc_ts(minute).tz_convert(IST).date()
            old_date = _to_utc_ts(forming["ts"]).tz_convert(IST).date()
            if new_date != old_date:
                state["closed"].clear()  # retained bars are today-only
            else:
                state["closed"][forming["ts"]] = dict(forming)
                while len(state["closed"]) > self._max_closed:
                    state["closed"].popitem(last=False)
            state["forming"] = _empty_bar(sym, minute, ltp, qty, dt)
        if closed_to_emit is not None and self.on_closed_1m is not None:
            try:
                self.on_closed_1m(dict(closed_to_emit))
            except Exception:
                logger.exception(
                    "provisional aggregator on_closed_1m failed symbol=%s", sym
                )
        return closed_to_emit

    def _prune_to_date(self, state: dict, minute: pd.Timestamp) -> None:
        if not state["closed"]:
            return
        day = _to_utc_ts(minute).tz_convert(IST).date()
        for ts in list(state["closed"].keys()):
            if _to_utc_ts(ts).tz_convert(IST).date() != day:
                del state["closed"][ts]

    # -- reads -------------------------------------------------------------

    def _state_for(self, symbol: Any) -> dict | None:
        return self._state.get(_norm_symbol(symbol))

    def forming_1m(self, symbol: Any) -> dict | None:
        with self._lock:
            state = self._state_for(symbol)
            if state is None or state["forming"] is None:
                return None
            return dict(state["forming"])

    def closed_1m_bars(self, symbol: Any) -> list[dict]:
        with self._lock:
            state = self._state_for(symbol)
            if state is None:
                return []
            return [dict(bar) for bar in state["closed"].values()]

    def five_minute_bars(self, symbol: Any) -> list[dict]:
        """Today's 5m bars aggregated from closed 1m bars + the forming 1m.

        The last entry is the forming 5m bar whenever a 1m bar is forming;
        earlier entries are complete 5m bins built from today's closed 1m
        bars (a bin with any 1m bars present is included, complete or not —
        provisional output chapter and verse is "best tick-derived view").
        """
        with self._lock:
            state = self._state_for(symbol)
            if state is None:
                return []
            bars = [dict(b) for b in state["closed"].values()]
            if state["forming"] is not None:
                bars.append(dict(state["forming"]))
            if not bars:
                return []
            target_date = _to_utc_ts(bars[-1]["ts"]).tz_convert(IST).date()
            bars = [
                b for b in bars if _to_utc_ts(b["ts"]).tz_convert(IST).date() == target_date
            ]
            grouped: dict[pd.Timestamp, dict] = {}
            for bar in bars:
                bin_start = _five_min_bin_start(bar["ts"])
                current = grouped.get(bin_start)
                if current is None:
                    grouped[bin_start] = {
                        "symbol": bar["symbol"],
                        "ts": bin_start,
                        "open": float(bar["open"]),
                        "high": float(bar["high"]),
                        "low": float(bar["low"]),
                        "close": float(bar["close"]),
                        "volume": float(bar["volume"]),
                        "ticks": int(bar["ticks"]),
                        "first_ts": bar.get("first_ts"),
                        "last_ts": bar.get("last_ts"),
                    }
                else:
                    current["high"] = max(current["high"], float(bar["high"]))
                    current["low"] = min(current["low"], float(bar["low"]))
                    current["close"] = float(bar["close"])
                    current["volume"] = float(current["volume"]) + float(bar["volume"])
                    current["ticks"] = int(current["ticks"]) + int(bar["ticks"])
                    current["last_ts"] = bar.get("last_ts", current.get("last_ts"))
            return [grouped[ts] for ts in sorted(grouped)]

    def snapshot_5m_bars(self, symbol: Any) -> list[dict]:
        return self.five_minute_bars(symbol)

    def forming_5m(self, symbol: Any) -> dict | None:
        """The forming 5m bar, or ``None`` when no 1m bar is forming."""
        with self._lock:
            forming = self.forming_1m(symbol)
            if forming is None:
                return None
            bars = self.five_minute_bars(symbol)
            if not bars:
                return None
            expected = _five_min_bin_start(forming["ts"])
            return bars[-1] if bars[-1]["ts"] == expected else None

    def forming_5m_bar(self, symbol: Any) -> dict | None:
        return self.forming_5m(symbol)

    def forming_5m_frame(self, symbol: Any) -> pd.DataFrame:
        bars = self.five_minute_bars(symbol)
        return _frame_from_bars(bars)

    def last_ts(self, symbol: Any) -> datetime | None:
        forming = self.forming_1m(symbol)
        if forming is None:
            return None
        return forming.get("last_ts")

    def symbols(self) -> list[str]:
        with self._lock:
            return sorted(
                sym
                for sym, state in self._state.items()
                if state["forming"] is not None or state["closed"]
            )

    def reset(self, symbol: Any = None) -> None:
        with self._lock:
            if symbol is None:
                self._state.clear()
            else:
                self._state.pop(_norm_symbol(symbol), None)


def _frame_from_bars(bars: list[dict]) -> pd.DataFrame:
    if not bars:
        return pd.DataFrame(
            columns=OHLCV_COLUMNS, index=pd.DatetimeIndex([], tz="UTC"), dtype=float
        )
    index = pd.DatetimeIndex([_to_utc_ts(b["ts"]) for b in bars])
    data = {
        col: [float(b[col]) for b in bars] for col in OHLCV_COLUMNS
    }
    return pd.DataFrame(data, index=index)[OHLCV_COLUMNS]


# ---------------------------------------------------------------------------
# Engine
# ---------------------------------------------------------------------------


def _hit_to_dict(hit: Any) -> dict:
    """Serialise one detector hit (local equivalent of ``live._hit_to_dict``)."""
    if isinstance(hit, Mapping):
        return dict(hit)
    if dataclasses.is_dataclass(hit) and not isinstance(hit, type):
        return dataclasses.asdict(hit)
    to_dict = getattr(hit, "to_dict", None)
    if callable(to_dict):
        return dict(to_dict())
    if hasattr(hit, "__dict__"):
        return {k: v for k, v in vars(hit).items() if not k.startswith("_")}
    raise TypeError(f"cannot serialize pattern hit: {type(hit)!r}")


def _hit_identity(record: Mapping) -> tuple[str, str, str]:
    return (
        _norm_symbol(record.get("symbol")),
        str(record.get("pattern_id") or ""),
        str(record.get("start_date") or ""),
    )


def _normalize_tiers(tiers: Any) -> dict[str, str]:
    out: dict[str, str] = {}
    if isinstance(tiers, Mapping):
        for key, value in tiers.items():
            sym = _norm_symbol(key)
            if sym and value is not None and str(value).strip():
                out[sym] = str(value).strip().upper()
    return out


def _resolve_default_detect_fn():
    try:
        from .engine import detect_patterns  # type: ignore

        return detect_patterns
    except Exception:  # pragma: no cover - package-relative fallback
        try:
            from chart_patterns.engine import detect_patterns  # type: ignore

            return detect_patterns
        except Exception:
            logger.warning(
                "live_ws: default detect_patterns unavailable; "
                "provisional detection disabled until a detect_fn is injected",
                exc_info=True,
            )
            return None


class ProvisionalEngine:
    """Tick-driven provisional 5m detection over a closed-bar store.

    Canonical construction (mirrors ``chart_patterns.live.LiveEngine``)::

        ProvisionalEngine(store, tiers, detect_fn=None, sink=None,
                          sink_retract=None)

    ``store`` is any object with ``frame(symbol, "5m")`` returning the
    closed-bar OHLCV frame (a :class:`chart_patterns.live.RingStore` in
    production, a fake in tests). ``tiers`` maps symbol -> tier; only tiers
    whose :data:`TIER_TIMEFRAMES` include ``"5m"`` (T0/T1/T2) detect, and an
    empty ``tiers`` dict means unconstrained. ``detect_fn(frame, tf,
    symbol)`` defaults to ``chart_patterns.engine.detect_patterns`` (the
    engine itself applies no ``min_bars`` gate — the real detector returns
    ``[]`` below its threshold, and injected fakes stay in charge).

    ``sink(hits, symbol, "5m")`` is called once per provisional pass that
    actually ran detection (even with zero hits); ``sink_retract(hits,
    symbol, "5m")`` is called with the list of provisional hits that
    vanished while their 5m bin was still forming. Both are exception-
    swallowed. ``hit_sink``/``retract_sink`` keyword aliases are accepted.

    ``on_tick(tick)`` never raises and returns the enriched hits of any
    provisional pass it triggered (``[]`` when throttled/gated/invalid).
    """

    def __init__(
        self,
        store: Any = None,
        tiers: Any = None,
        detect_fn: Callable | None = None,
        sink: Callable | None = None,
        sink_retract: Callable | None = None,
        *,
        store_tiers: Any = None,
        aggregator: ProvisionalAggregator | None = None,
        hit_sink: Callable | None = None,
        retract_sink: Callable | None = None,
        clock: Callable | None = None,
        on_closed_1m: Callable | None = None,
        instrument_to_symbol: Mapping | None = None,
    ) -> None:
        # Flexible positional parsing: the brief names this mapping
        # "store_tiers", and both (store, tiers) and (tiers, store) orders
        # appear in surrounding code. Accept every sane spelling.
        if store_tiers is not None:
            if isinstance(store_tiers, Mapping):
                if tiers is None:
                    tiers = store_tiers
            elif isinstance(store_tiers, (tuple, list)) and len(store_tiers) == 2:
                first, second = store_tiers
                if hasattr(first, "frame") and isinstance(second, Mapping):
                    store, tiers = first, second
                elif isinstance(first, Mapping) and hasattr(second, "frame"):
                    tiers, store = first, second
        if isinstance(store, Mapping) and hasattr(tiers, "frame"):
            store, tiers = tiers, store
        elif isinstance(store, Mapping) and tiers is None:
            tiers, store = store, None
        if sink is None and hit_sink is not None:
            sink = hit_sink
        if sink_retract is None and retract_sink is not None:
            sink_retract = retract_sink

        self.store = store
        self.tiers = _normalize_tiers(tiers)
        self.store_tiers = self.tiers
        self.detect_fn = detect_fn if detect_fn is not None else _resolve_default_detect_fn()
        self.sink = sink
        self.hit_sink = sink
        self.sink_retract = sink_retract
        self.retract_sink = sink_retract
        self._clock = clock
        self._instrument_to_symbol = dict(instrument_to_symbol or {})
        self.aggregator = aggregator or ProvisionalAggregator(
            on_closed_1m=on_closed_1m, clock=clock
        )
        self._lock = threading.RLock()
        self._last_detect_minute: dict[str, pd.Timestamp] = {}
        # identity -> last emitted enriched hit; identity -> forming bin ts
        self._emitted: dict[tuple[str, str, str], dict] = {}
        self._emitted_bin: dict[tuple[str, str, str], pd.Timestamp] = {}
        self._streamer_handle: Any = None

    # -- ingestion ---------------------------------------------------------

    def on_tick(self, tick: Any) -> list[dict]:
        """Fold one tick (or a ``feeds`` message) and maybe run detection."""
        try:
            norms = normalize_ticks(tick, self._instrument_to_symbol or None)
        except Exception:
            logger.exception("live_ws: tick normalisation failed")
            return []
        hits: list[dict] = []
        touched: list[str] = []
        for norm in norms:
            try:
                self.aggregator.update(norm)
            except Exception:
                logger.exception(
                    "live_ws: aggregator update failed symbol=%s", norm.get("symbol")
                )
                continue
            if norm["symbol"] not in touched:
                touched.append(norm["symbol"])
        for sym in touched:
            hits.extend(self.maybe_provisional(sym))
        return hits

    def handle_tick(self, tick: Any) -> list[dict]:
        return self.on_tick(tick)

    # -- provisional detection ----------------------------------------------

    def _tier_allows_5m(self, sym: str) -> bool:
        if not self.tiers:
            return True  # unconstrained mapping: detect for every symbol
        tier = self.tiers.get(sym)
        if tier is None:
            return False
        return "5m" in TIER_TIMEFRAMES.get(tier, ())

    def _reference_dt(self, sym: str, now: Any) -> datetime:
        if now is not None:
            parsed = _parse_ts(now)
            if parsed is not None:
                return parsed
        last = self.aggregator.last_ts(sym)
        if last is not None:
            parsed = _parse_ts(last)
            if parsed is not None:
                return parsed
        if self._clock is not None:
            parsed = _parse_ts(self._clock())
            if parsed is not None:
                return parsed
        parsed = _parse_ts(_now_ist())
        return parsed if parsed is not None else datetime.now(timezone.utc)

    def maybe_provisional(self, symbol: Any, *, now: Any = None) -> list[dict]:
        """Run one throttled provisional pass for ``symbol`` when due.

        Returns enriched hit dicts (``provisional=True``) from a pass that
        ran detection, else ``[]`` (throttled to an earlier pass this IST
        minute, tier-gated, no forming bar, or a swallowed failure).
        """
        sym = _norm_symbol(symbol)
        if not sym or self.detect_fn is None:
            return []
        if not self._tier_allows_5m(sym):
            return []
        forming5 = self.aggregator.forming_5m(sym)
        if forming5 is None:
            return []
        bucket = _minute_start(self._reference_dt(sym, now))
        with self._lock:
            if self._last_detect_minute.get(sym) == bucket:
                return []
            self._last_detect_minute[sym] = bucket

        try:
            frame = self._build_provisional_frame(sym, forming5)
        except Exception:
            logger.exception(
                "live_ws: provisional frame build failed symbol=%s", sym
            )
            return []
        if frame is None or len(frame) == 0:
            return []
        try:
            raw_hits = self.detect_fn(frame, PROVISIONAL_TIMEFRAME, sym) or []
        except Exception:
            logger.exception(
                "live_ws: provisional detection failed symbol=%s", sym
            )
            return []

        enriched: list[dict] = []
        for hit in raw_hits:
            if hit is None:
                continue
            try:
                record = _hit_to_dict(hit)
            except Exception:
                logger.warning(
                    "live_ws: dropped unserializable provisional hit symbol=%s",
                    sym,
                    exc_info=True,
                )
                continue
            record["symbol"] = sym
            record["timeframe"] = PROVISIONAL_TIMEFRAME
            record["provisional"] = True
            enriched.append(record)

        forming_bin = _to_utc_ts(forming5["ts"])
        retracts: list[dict] = []
        with self._lock:
            current_ids = {_hit_identity(r) for r in enriched}
            for identity in [i for i in self._emitted if i[0] == sym]:
                previous = self._emitted.pop(identity)
                previous_bin = self._emitted_bin.pop(identity, None)
                # Only a hit that vanished *inside its own still-forming bin*
                # is retracted; an identity from a bin that has since closed
                # ages out silently (closed-bar detection supersedes it).
                if identity not in current_ids and previous_bin == forming_bin:
                    retracts.append(dict(previous))
            current_by_id: dict[tuple[str, str, str], dict] = {}
            for record in enriched:
                current_by_id[_hit_identity(record)] = dict(record)
            self._emitted.update(current_by_id)
            for identity in current_by_id:
                self._emitted_bin[identity] = forming_bin

        if retracts and self.sink_retract is not None:
            try:
                self.sink_retract(list(retracts), sym, PROVISIONAL_TIMEFRAME)
            except Exception:
                logger.exception(
                    "live_ws: sink_retract failed symbol=%s", sym
                )
        if self.sink is not None:
            try:
                self.sink(list(enriched), sym, PROVISIONAL_TIMEFRAME)
            except Exception:
                logger.exception("live_ws: sink failed symbol=%s", sym)
        return enriched

    def run_provisional(self, symbol: Any, *, now: Any = None) -> list[dict]:
        return self.maybe_provisional(symbol, now=now)

    def provisional_identities(self, symbol: Any = None) -> list[tuple[str, str, str]]:
        wanted = _norm_symbol(symbol) if symbol else None
        with self._lock:
            return [
                identity
                for identity in self._emitted
                if wanted is None or identity[0] == wanted
            ]

    def _build_provisional_frame(self, sym: str, forming5: dict) -> pd.DataFrame:
        """Store closed 5m bars + tick-derived bars the store cannot have yet.

        Store rows at/after the forming bin are superseded by the forming
        bar; aggregator-derived bars (a just-closed bin the poller has not
        finalised yet, plus the forming bar) are appended when their bin is
        newer than the store tail. Steady state is exactly "closed bars +
        forming bar appended".
        """
        forming_ts = _to_utc_ts(forming5["ts"])
        rows: dict[pd.Timestamp, dict[str, float]] = {}
        if self.store is not None:
            frame_fn = getattr(self.store, "frame", None)
            if callable(frame_fn):
                rows = self._store_rows(frame_fn(sym, PROVISIONAL_TIMEFRAME))
                rows = {ts: row for ts, row in rows.items() if ts < forming_ts}
        effective_last = max(rows) if rows else None
        for bar in self.aggregator.five_minute_bars(sym):
            bar_ts = _to_utc_ts(bar["ts"])
            if bar_ts == forming_ts or effective_last is None or bar_ts > effective_last:
                rows[bar_ts] = {
                    col: float(bar[col]) for col in OHLCV_COLUMNS
                }
        if forming_ts not in rows:
            rows[forming_ts] = {col: float(forming5[col]) for col in OHLCV_COLUMNS}
        ordered = [rows[ts] for ts in sorted(rows)]
        index = pd.DatetimeIndex(sorted(rows))
        return pd.DataFrame(ordered, columns=OHLCV_COLUMNS, index=index)

    @staticmethod
    def _store_rows(frame: Any) -> dict[pd.Timestamp, dict[str, float]]:
        if frame is None or not isinstance(frame, pd.DataFrame) or len(frame) == 0:
            return {}
        work = frame.copy()
        work.columns = [str(c).strip().lower() for c in work.columns]
        for col in ("open", "high", "low", "close"):
            if col not in work.columns:
                return {}
        if "volume" not in work.columns:
            work["volume"] = 0.0
        index = pd.DatetimeIndex(work.index)
        if index.tz is None:
            index = index.tz_localize("UTC")
        else:
            index = index.tz_convert("UTC")
        work.index = index
        work = work[OHLCV_COLUMNS].apply(pd.to_numeric, errors="coerce")
        work = work[~work.index.duplicated(keep="last")].sort_index()
        work = work.dropna(subset=["close"])
        work["volume"] = work["volume"].fillna(0.0)
        out: dict[pd.Timestamp, dict[str, float]] = {}
        for ts, row in work.iterrows():
            out[_to_utc_ts(ts)] = {col: float(row[col]) for col in OHLCV_COLUMNS}
        return out

    # -- streamer lifecycle --------------------------------------------------

    def attach_streamer(self, handle: Any) -> None:
        self._streamer_handle = handle

    def start(self) -> bool:
        """Start the attached streamer (no-op in manual tick mode). Returns
        True when a streamer is running (or none is attached)."""
        handle = self._streamer_handle
        if handle is None:
            return True
        try:
            handle.start()
        except Exception:
            logger.exception("live_ws: streamer start failed")
            return False
        return True

    def stop(self) -> None:
        """Stop the attached streamer and drop the factory singleton."""
        handle = self._streamer_handle
        self._streamer_handle = None
        if handle is not None:
            try:
                handle.stop()
            except Exception:
                logger.exception("live_ws: streamer stop failed")
        _clear_singleton_if(self)

    def is_running(self) -> bool:
        handle = self._streamer_handle
        if handle is None:
            return False
        is_running = getattr(handle, "is_running", None)
        try:
            return bool(is_running()) if callable(is_running) else True
        except Exception:
            return False

    def last_tick_monotonic(self) -> float | None:
        """Monotonic time of the last streamed frame (``None`` if unknown)."""
        fn = getattr(self._streamer_handle, "last_tick_monotonic", None)
        try:
            return fn() if callable(fn) else None
        except Exception:
            return None

    def last_tick_at(self) -> str | None:
        """ISO-8601 UTC time of the last streamed frame (``None`` if unknown)."""
        fn = getattr(self._streamer_handle, "last_tick_at", None)
        try:
            return fn() if callable(fn) else None
        except Exception:
            return None

    def seconds_since_last_tick(self, now: float | None = None) -> float | None:
        """Seconds since the last frame (see ``_StreamerHandle``); never raises."""
        fn = getattr(self._streamer_handle, "seconds_since_last_tick", None)
        try:
            return fn(now) if callable(fn) else None
        except Exception:
            return None


# ---------------------------------------------------------------------------
# Streamer thread bridge (the only SDK-touching code lives in _start_streamer)
# ---------------------------------------------------------------------------


class _StreamerHandle:
    """Daemon streamer thread + queue consumer feeding ``engine.on_tick``."""

    def __init__(self, engine, streamer, instrument_keys, key_to_sym, queue_maxsize):
        self._engine = engine
        self._streamer = streamer
        self._instrument_keys = list(instrument_keys)
        self._key_to_sym = dict(key_to_sym or {})
        # Bounded by construction: Queue(maxsize=0) is unbounded, so a
        # misconfigured 0/negative still yields a real cap.
        self._queue: thr_queue.Queue = thr_queue.Queue(maxsize=max(1, int(queue_maxsize)))
        self._closed = threading.Event()
        self._closed.set()  # not started yet
        self._streamer_thread: threading.Thread | None = None
        self._consumer_thread: threading.Thread | None = None
        # Reconnect supervision: the close/autoReconnectStopped callback sets
        # _disconnected; the streamer thread owns backoff + reconnect.
        self._disconnected = threading.Event()
        self._state_lock = threading.Lock()
        self._seen_ticks: OrderedDict = OrderedDict()
        self._stats = {
            "queued": 0,
            "dropped_full": 0,
            "dropped_duplicate": 0,
            "reconnect_attempts": 0,
        }
        # Tick heartbeat: the socket thread can be alive while the connection
        # is stalled, so liveness is judged by the last frame received.
        self._started_mono: float | None = None
        self._last_message_mono: float | None = None
        self._last_message_at: str | None = None

    def start(self) -> bool:
        if self._consumer_thread is not None and self._consumer_thread.is_alive():
            return True
        self._closed.clear()
        self._mark_connection_start()
        self._consumer_thread = threading.Thread(
            target=self._consume_loop, daemon=True, name="live-ws-consumer"
        )
        self._consumer_thread.start()
        self._streamer_thread = threading.Thread(
            target=self._run_streamer, daemon=True, name="live-ws-streamer"
        )
        self._streamer_thread.start()
        return True

    def _mark_connection_start(self, now: float | None = None) -> None:
        """Reset the liveness window for a new connection attempt.

        A previous connection's frames do not prove this one is alive, so
        both the heartbeat and its start reference move to the new attempt.
        """
        self._started_mono = time.monotonic() if now is None else float(now)
        self._last_message_mono = None
        self._last_message_at = None

    def _note_message(self, now: float | None = None) -> None:
        """Stamp the tick heartbeat for a frame that carried real data."""
        self._last_message_mono = time.monotonic() if now is None else float(now)
        self._last_message_at = datetime.now(timezone.utc).isoformat()

    def _on_message(self, data: Any, now: float | None = None) -> None:
        """Normalize one WS frame; stamp liveness only for real data.

        A frame counts when it yields at least one tick or is a recognized
        feed envelope (:func:`_is_recognized_feed`). Junk frames leave the
        heartbeat untouched, so a socket spraying them looks silent to the
        watchdog. ``now`` is a monotonic clock override for tests.
        """
        if self._closed.is_set():
            return
        try:
            ticks = normalize_ticks(data, self._key_to_sym or None)
        except Exception:
            logger.exception("live_ws: tick normalisation failed")
            ticks = []
        if ticks or _is_recognized_feed(data):
            self._note_message(now)
        for tick in ticks:
            if self._is_replayed(tick):
                continue
            try:
                self._queue.put_nowait(tick)
            except thr_queue.Full:
                with self._state_lock:
                    self._stats["dropped_full"] += 1
                # drop like live_stream; never block the socket
            else:
                with self._state_lock:
                    self._stats["queued"] += 1

    def _is_replayed(self, tick: Mapping) -> bool:
        """True when ``tick`` repeats one already accepted (bounded memory).

        Only timestamped ticks are deduped: without an exchange timestamp a
        repeated ``(symbol, ltp, ltq)`` is indistinguishable from a genuine
        repeat trade, so it is never dropped.
        """
        dt = tick.get("dt")
        if dt is None:
            return False
        identity = (
            tick.get("symbol"),
            dt,
            tick.get("ltp"),
            tick.get("ltq"),
            tick.get("volume"),
        )
        with self._state_lock:
            seen = self._seen_ticks
            if identity in seen:
                seen.move_to_end(identity)
                self._stats["dropped_duplicate"] += 1
                return True
            seen[identity] = True
            while len(seen) > _DEDUPE_MAX:
                seen.popitem(last=False)
        return False

    def stats(self) -> dict:
        """Bounded-buffer/backpressure counters plus the current queue depth."""
        with self._state_lock:
            out = dict(self._stats)
        out["queue_size"] = self._queue.qsize()
        out["queue_maxsize"] = self._queue.maxsize
        return out

    def last_tick_monotonic(self) -> float | None:
        """Monotonic time of the last WS frame, or ``None`` before the first."""
        return self._last_message_mono

    def last_tick_at(self) -> str | None:
        """ISO-8601 UTC time of the last WS frame, or ``None`` before the first."""
        return self._last_message_at

    def seconds_since_last_tick(self, now: float | None = None) -> float | None:
        """Seconds since the last frame (since start when none arrived yet).

        ``None`` only before the handle ever started. ``now`` is a monotonic
        clock override for tests.
        """
        ref = self._last_message_mono
        if ref is None:
            ref = self._started_mono
        if ref is None:
            return None
        now_mono = time.monotonic() if now is None else float(now)
        return max(0.0, now_mono - ref)

    def _run_streamer(self) -> None:
        streamer = self._streamer
        attempt = 0
        try:
            def on_message(data):
                self._on_message(data)

            def on_error(err):
                if not self._closed.is_set():
                    logger.warning("live_ws: streamer error: %s", err)

            def on_open(*_args, **_kwargs):
                nonlocal attempt
                attempt = 0
                self._mark_connection_start()
                try:
                    streamer.subscribe(self._instrument_keys, "ltpc")
                except Exception:
                    logger.exception("live_ws: streamer subscribe failed")

            def on_disconnect(*_args, **_kwargs):
                self._disconnected.set()

            # This handle owns reconnection: disable the SDK's fixed-interval
            # retries so exactly one supervisor dials, then treat the SDK's
            # close/exhausted events as the reconnect trigger.
            try:
                streamer.auto_reconnect(False)
            except Exception:
                pass
            streamer.on("message", on_message)
            streamer.on("error", on_error)
            streamer.on("open", on_open)
            for event in ("close", "autoReconnectStopped"):
                try:
                    streamer.on(event, on_disconnect)
                except Exception:
                    pass
            while not self._closed.is_set():
                self._disconnected.clear()
                try:
                    streamer.connect()
                except Exception:
                    logger.exception("live_ws: streamer connect failed")
                    self._disconnected.set()
                while not self._closed.is_set() and not self._disconnected.wait(
                    timeout=0.5
                ):
                    pass
                if self._closed.is_set():
                    break
                attempt += 1
                delay = _reconnect_delay(attempt)
                with self._state_lock:
                    self._stats["reconnect_attempts"] += 1
                logger.warning(
                    "live_ws: streamer disconnected; reconnecting in %.1fs "
                    "(attempt %d)",
                    delay,
                    attempt,
                )
                if self._closed.wait(timeout=delay):
                    break
        except Exception:
            logger.exception("live_ws: streamer thread died")
        finally:
            try:
                streamer.disconnect()
            except Exception:
                pass

    def _consume_loop(self) -> None:
        while not self._closed.is_set() or not self._queue.empty():
            try:
                tick = self._queue.get(timeout=0.5)
            except thr_queue.Empty:
                continue
            try:
                self._engine.on_tick(tick)
            except Exception:  # on_tick is fail-soft; belt and braces
                logger.exception("live_ws: consumer on_tick failed")

    def stop(self) -> None:
        self._closed.set()
        try:
            self._streamer.disconnect()
        except Exception:
            pass
        for thread in (self._consumer_thread, self._streamer_thread):
            if thread is not None and thread is not threading.current_thread():
                thread.join(timeout=2)

    def is_running(self) -> bool:
        return bool(
            not self._closed.is_set()
            and self._streamer_thread is not None
            and self._streamer_thread.is_alive()
        )


def _default_token() -> str:
    """Single credential resolver (``api.upstox_token.get_upstox_token``)."""
    from api.upstox_token import get_upstox_token

    return get_upstox_token()


def _resolve_instrument_keys(symbols: list[str]) -> tuple[list[str], dict[str, str]]:
    """Symbol -> instrument_key via the instruments table, JSON fallback.

    Mirrors ``api/paper/live_stream.py``; best-effort (``([], {})`` on any
    failure) because the caller treats "no keys" as a soft ``None``.
    """
    wanted = [s for s in (_norm_symbol(s) for s in symbols) if s]
    sym_to_key: dict[str, str] = {}
    try:
        from db.database import SessionLocal
        from sqlalchemy import text as sa_text

        db = SessionLocal()
        try:
            placeholders = ",".join(f":sym_{i}" for i in range(len(wanted)))
            params = {f"sym_{i}": s for i, s in enumerate(wanted)}
            rows = db.execute(
                sa_text(
                    "SELECT trading_symbol, instrument_key FROM instruments "
                    f"WHERE trading_symbol IN ({placeholders})"
                ),
                params,
            ).fetchall()
            for sym, key in rows:
                if sym and key:
                    sym_to_key[_norm_symbol(sym)] = str(key)
        finally:
            db.close()
    except Exception:
        logger.debug("live_ws: instruments DB lookup unavailable", exc_info=True)
    unresolved = [s for s in wanted if s not in sym_to_key]
    if unresolved:
        try:
            from utils import instrument_master

            roots = [
                Path(__file__).resolve().parent.parent.parent,
                Path(__file__).resolve().parent.parent,
            ]
            inst_file = next(
                (
                    root / "upstox_trader" / "config_and_utils" / "nse_instruments.json"
                    for root in roots
                    if (root / "upstox_trader" / "config_and_utils" / "nse_instruments.json").exists()
                ),
                None,
            )
            if inst_file is not None:
                for item in instrument_master.load_instruments(inst_file):
                    trading = _norm_symbol(item.get("trading_symbol"))
                    if trading in unresolved and item.get("instrument_key"):
                        sym_to_key[trading] = str(item["instrument_key"])
        except Exception:
            logger.debug("live_ws: instruments JSON lookup unavailable", exc_info=True)
    keys = [sym_to_key[s] for s in wanted if s in sym_to_key]
    key_to_sym = {key: sym for sym, key in sym_to_key.items()}
    return keys, key_to_sym


def _start_streamer(
    engine: ProvisionalEngine,
    *,
    tiers: Mapping | None = None,
    symbols: Any = None,
    instrument_keys: Any = None,
    instrument_to_symbol: Mapping | None = None,
    symbol_to_key: Mapping | None = None,
    instrument_resolver: Callable | None = None,
    token_provider: Callable | None = None,
    queue_maxsize: int = 10000,
):
    """Construct the SDK streamer synchronously; start its threads.

    This is the *only* function that imports ``upstox_client`` (guarded
    inside the function, so tests never import the SDK). Returns a
    ``_StreamerHandle`` or ``None`` on any import/auth/key/construction
    failure — never raises.
    """
    try:
        import upstox_client
        from upstox_client import MarketDataStreamerV3
    except Exception as exc:
        logger.warning("live_ws: upstox_client unavailable, streamer disabled: %s", exc)
        return None

    try:
        token = token_provider() if token_provider is not None else _default_token()
    except Exception as exc:
        logger.warning("live_ws: Upstox token unavailable, streamer disabled: %s", exc)
        return None
    if not token or not str(token).strip():
        logger.warning("live_ws: empty Upstox token, streamer disabled")
        return None

    wanted = list(symbols) if symbols is not None else list((tiers or {}).keys())
    try:
        if instrument_keys is not None:
            keys = [str(k) for k in instrument_keys if k]
            key_to_sym: dict[str, str] = {}
            if instrument_to_symbol:
                key_to_sym = {str(k): _norm_symbol(v) for k, v in instrument_to_symbol.items()}
            elif symbol_to_key:
                key_to_sym = {str(v): _norm_symbol(k) for k, v in symbol_to_key.items()}
            else:
                key_to_sym = {
                    k: _symbol_from_instrument_key(k, None) for k in keys
                }
        elif symbol_to_key:
            key_to_sym = {str(v): _norm_symbol(k) for k, v in symbol_to_key.items() if v}
            keys = list(key_to_sym)
        elif instrument_to_symbol:
            key_to_sym = {str(k): _norm_symbol(v) for k, v in instrument_to_symbol.items()}
            keys = list(key_to_sym)
        elif instrument_resolver is not None:
            resolved = instrument_resolver(wanted)
            if isinstance(resolved, Mapping):
                key_to_sym = {str(v): _norm_symbol(k) for k, v in resolved.items() if v}
                keys = list(key_to_sym)
            else:
                keys, key_to_sym = resolved  # (keys, key_to_sym) pair
                keys = [str(k) for k in keys if k]
        else:
            keys, key_to_sym = _resolve_instrument_keys(wanted)
    except Exception:
        logger.exception("live_ws: instrument key resolution failed, streamer disabled")
        return None
    if not keys:
        logger.warning(
            "live_ws: no instrument keys resolved for %d symbols, streamer disabled",
            len(wanted),
        )
        return None
    keys = keys[:_MAX_INSTRUMENT_KEYS]

    try:
        configuration = upstox_client.Configuration()
        configuration.access_token = str(token)
        client = upstox_client.ApiClient(configuration)
        # Empty subscription here; subscribed on "open" (live_stream pattern).
        streamer = MarketDataStreamerV3(client, [], mode="ltpc")
    except Exception:
        logger.exception("live_ws: MarketDataStreamerV3 construction failed")
        return None

    if hasattr(engine, "_instrument_to_symbol"):
        engine._instrument_to_symbol = dict(key_to_sym)
    handle = _StreamerHandle(engine, streamer, keys, key_to_sym, queue_maxsize)
    try:
        handle.start()
    except Exception:
        logger.exception("live_ws: streamer thread start failed")
        try:
            handle.stop()
        except Exception:
            pass
        return None
    return handle


# ---------------------------------------------------------------------------
# Factory (process-wide singleton)
# ---------------------------------------------------------------------------

_singleton_lock = threading.Lock()
_singleton_engine: ProvisionalEngine | None = None


def _clear_singleton_if(engine: Any) -> None:
    global _singleton_engine
    with _singleton_lock:
        if _singleton_engine is engine:
            _singleton_engine = None


def get_live_ws_engine() -> ProvisionalEngine | None:
    """The live factory singleton, or ``None`` when not running."""
    with _singleton_lock:
        return _singleton_engine


def reset_live_ws_factory_singleton() -> None:
    """Stop and forget the factory singleton (shutdown/tests)."""
    with _singleton_lock:
        engine = _singleton_engine
    if engine is not None:
        try:
            engine.stop()
        except Exception:
            logger.exception("live_ws: singleton stop failed")


def _resolve_enabled(enabled: Any) -> bool:
    if enabled is None:
        # C lane config accessor, read lazily so this module also loads
        # before that accessor lands; env fallback, default OFF.
        try:
            try:
                from .config import pattern_live_ws_provisional_enabled  # type: ignore
            except Exception:
                from chart_patterns.config import (  # type: ignore
                    pattern_live_ws_provisional_enabled,
                )

            return bool(pattern_live_ws_provisional_enabled())
        except Exception:
            import os

            raw = os.environ.get("PATTERN_LIVE_WS_PROVISIONAL", "")
            return raw.strip().lower() not in ("", "0", "false", "no", "off")
    if isinstance(enabled, str):
        return enabled.strip().lower() not in ("", "0", "false", "no", "off")
    return bool(enabled)


def live_ws_factory(
    tiers: Any = None,
    store: Any = None,
    sink: Callable | None = None,
    enabled: Any = None,
    *,
    sink_retract: Callable | None = None,
    detect_fn: Callable | None = None,
    token_provider: Callable | None = None,
    instrument_keys: Any = None,
    instrument_to_symbol: Mapping | None = None,
    symbol_to_key: Mapping | None = None,
    instrument_resolver: Callable | None = None,
    queue_maxsize: int = 10000,
    aggregator: ProvisionalAggregator | None = None,
    on_closed_1m: Callable | None = None,
) -> ProvisionalEngine | None:
    """Process-wide singleton factory; ``None`` when disabled or unavailable.

    ``enabled=None`` resolves ``pattern_live_ws_provisional_enabled()``
    (default OFF). When enabled, the first call builds the engine and starts
    the singleton ``ltpc`` streamer; later calls return the same engine and
    never open a second connection. Any SDK/import/auth/key failure logs and
    returns ``None`` (uncached, so a later call may retry).
    """
    global _singleton_engine
    if hasattr(tiers, "frame") and isinstance(store, Mapping):
        tiers, store = store, tiers  # tolerate (store, tiers) ordering
    if not _resolve_enabled(enabled):
        logger.info("live_ws: provisional engine disabled")
        return None
    with _singleton_lock:
        if _singleton_engine is not None:
            logger.info("live_ws: returning existing singleton engine")
            return _singleton_engine
    engine = ProvisionalEngine(
        store,
        tiers,
        detect_fn=detect_fn,
        sink=sink,
        sink_retract=sink_retract,
        aggregator=aggregator
        or ProvisionalAggregator(on_closed_1m=on_closed_1m, instrument_to_symbol=instrument_to_symbol),
        instrument_to_symbol=instrument_to_symbol,
    )
    try:
        handle = _start_streamer(
            engine,
            tiers=engine.tiers,
            instrument_keys=instrument_keys,
            instrument_to_symbol=instrument_to_symbol,
            symbol_to_key=symbol_to_key,
            instrument_resolver=instrument_resolver,
            token_provider=token_provider,
            queue_maxsize=queue_maxsize,
        )
    except Exception:
        logger.exception("live_ws: streamer start failed unexpectedly")
        return None
    if handle is None:
        return None
    engine.attach_streamer(handle)
    with _singleton_lock:
        if _singleton_engine is not None:
            existing = _singleton_engine
            try:
                handle.stop()
            except Exception:
                pass
            return existing
        _singleton_engine = engine
    return engine


create_live_ws_engine = live_ws_factory
