"""Live (streaming) chart-pattern engine: ring store + poller + dispatch.

P1/P2 live loop for the pattern scanners:

* :class:`RingStore` keeps in-memory per-symbol OHLCV rings. Closed 1-minute
  bars are appended one at a time and aggregated into forming
  5m/15m/1h/1D bars anchored at the 09:15 IST session open. An intraday
  (5m/15m/1h) bin is *finalised* into its ring in the same append that
  delivers its expected last minute (that latency saving is the point:
  detection no longer waits for the next bin's first bar), falling back to
  the next-bin roll for judging bins that never saw that bar. The 1D bin
  finalises only at the session end (the 15:29 IST bar is the last 1m bar
  and finalises every forming bin, including the 1h stub). A next session's
  first bar only re-checks bins still forming (a completeness-bound safety
  net) - it does not rescue a missed 15:29 bar: those bins are dropped by
  design (see ``RingStore.append_1m``).
* :class:`LiveEngine` runs the detector for the timeframes a symbol's tier
  allows whenever a bar closes, skipping frames that are too short or whose
  source signature is unchanged since the last detection.
* :func:`poll_i1_once` is one poll tick against an injected
  ``fetch_i1(symbols)`` callable (the market-data layer's batched 1m live/prev
  snapshot); it bridges the snapshot into :class:`LiveEngine`.
* :func:`seed_from_fetch` warms the rings from the candle disk cache first
  and only then from the historical fetcher.

Design decisions worth knowing:

* **1h stub handling.** The historical resampler
  (``candles._resample_session_binned``) merges a final stub bin covering
  <25% of the target width (the 15:15-15:30 1h stub) into the previous 1h
  bar. The live aggregator deliberately does **not** stub-merge: the final
  15:15-15:30 1h bin is finalised as its own bar at the session end. Per the
  project decision ("resampled 1h"), live-derived TF bars are authoritative
  for the rings, and seeded frames follow the same convention.
* **1D timestamp.** Daily bars are indexed at IST midnight of the session
  date (= 18:30 UTC of the prior day), matching the official daily feed and
  ``market_data._synthesize_bar_from_tape`` so a live-derived daily bar lands
  on the exact index a seeded official bar would use. Intraday bins are
  indexed at their 09:15-anchored bin start.
* No network code lives here: every external read goes through an injected
  callable (``fetch_i1`` / ``fetch_for_timeframe_fn`` / ``detect_fn`` /
  ``signature_fn``), which keeps the module unit-testable with small
  synthetic frames.
"""

from __future__ import annotations

import dataclasses
import hashlib
import json
import logging
import math
import re
import threading
import time
from collections import deque
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Callable

import config
import numpy as np
import pandas as pd

try:  # package-relative import (chart_patterns.live)
    from .timeframes import get_timeframe
except Exception:  # pragma: no cover - direct module load fallback
    from chart_patterns.timeframes import get_timeframe  # type: ignore

logger = logging.getLogger(__name__)

__all__ = [
    "IST",
    "TIER_TIMEFRAMES",
    "SEED_BARS_BY_TF",
    "RingStore",
    "LiveEngine",
    "assign_tiers",
    "poll_i1_once",
    "seed_from_fetch",
    "seed_frame_from_cache",
    "candle_cache_paths",
    "LIVE_STATUS",
    "live_status_snapshot",
    "record_poll_stats",
    "record_seed_stats",
    "record_health",
    "grade_hit_outcome",
]

#: IST zone for session binning: the canonical ``config.IST`` (fixed
#: +05:30 offset; IST has no DST, so instants agree with the IANA zone).
IST = config.IST

#: Timeframes each tier is allowed to run live detection on.
TIER_TIMEFRAMES: dict[str, tuple[str, ...]] = {
    "T0": ("5m", "15m", "1h", "1D"),
    "T1": ("5m", "15m", "1h", "1D"),
    "T2": ("5m", "15m", "1h", "1D"),
    "T3": ("15m", "1h", "1D"),
    "T4": ("1h", "1D"),
}

#: Default per-TF fetch lookbacks for seeding. 15m/1h ask for more than the
#: 300-row ring cap because the fetcher's calendar-day lookback
#: under-delivers trading bars (weekends/holidays).
SEED_BARS_BY_TF: dict[str, int] = {"5m": 375, "15m": 360, "1h": 360, "1D": 300}
#: Seed timeframes whose last bar must belong to the current IST session
#: during market hours. Daily rings legitimately start from the last
#: completed session and evolve via live session bars.
_INTRADAY_SEED_TFS = frozenset({"5m", "15m", "1h"})

OHLCV_COLUMNS = ["open", "high", "low", "close", "volume"]

_SUPPORTED_TFS = ("1m", "5m", "15m", "1h", "1D")
#: Intraday/TF aggregation widths in minutes, anchored at 09:15 IST.
_TF_WIDTHS = {"5m": 5, "15m": 15, "1h": 60, "1D": 1440}
_TF_MINUTES = {"1m": 1, "5m": 5, "15m": 15, "1h": 60, "1D": 1440}
_AGGREGATED_TFS = ("5m", "15m", "1h", "1D")

_RING_1M_MAXLEN = 400
_RING_TF_MAXLEN = 300
_SEED_ROWS = 300

_SESSION_OPEN_MINUTES = 9 * 60 + 15  # 09:15 IST
#: The 15:29 IST 1m bar is the last bar of the session; its arrival finalises
#: every forming TF bar.
_SESSION_END_MINUTES = 15 * 60 + 29

_DEFAULT_MIN_BARS = 60

#: Max detection jobs per executor map batch in the dispatch path.
_EXECUTOR_CHUNK = 32

#: Broken detect-pool recovery. A pool that died (BrokenProcessPool, e.g.
#: workers killed under memory pressure) is disposed once and rebuilt lazily
#: on a later dispatch: exponential backoff between attempts (30s, 60s, 120s
#: ... capped) and a hard cap on consecutive failed rebuilds. After the cap
#: the engine stays on inline detection for the rest of the process; a
#: successful rebuild resets the state.
_POOL_REBUILD_BASE_DELAY = 30.0
_POOL_REBUILD_MAX_DELAY = 300.0
_POOL_REBUILD_MAX_ATTEMPTS = 3


def _norm_symbol(symbol: Any) -> str:
    if symbol is None:
        return ""
    return str(symbol).strip().upper()


def _iter_symbols(items: Any):
    """Yield normalised symbols from an iterable (or a single string)."""
    if items is None:
        return
    if isinstance(items, str):
        items = [items]
    for item in items:
        if item is None:
            continue
        sym = str(item).strip().upper()
        if sym:
            yield sym


def assign_tiers(
    custom: Any = (),
    fo: Any = (),
    priority: Any = (),
    core: Any = (),
    fallback: Any = (),
) -> dict[str, str]:
    """Assign each symbol to its highest-priority live tier.

    Disjoint by priority: ``custom`` -> T0, ``fo`` -> T1, ``priority`` -> T2,
    ``core`` -> T3, ``fallback`` -> T4. A symbol appearing in several lists
    keeps the highest-priority (earliest) tier. Symbols are upper-cased,
    de-duplicated, and empty entries are skipped.
    """
    tiers: dict[str, str] = {}
    for items, tier in (
        (custom, "T0"),
        (fo, "T1"),
        (priority, "T2"),
        (core, "T3"),
        (fallback, "T4"),
    ):
        for sym in _iter_symbols(items):
            tiers.setdefault(sym, tier)
    return tiers


def _now_ist() -> datetime:
    """Current IST wall clock. Module-level so tests can monkeypatch it."""
    return datetime.now(IST)


def _to_utc_ts(value: Any) -> pd.Timestamp:
    """Coerce ``value`` to a tz-aware UTC ``pd.Timestamp``."""
    ts = pd.Timestamp(value)
    if pd.isna(ts):
        raise ValueError(f"invalid timestamp: {value!r}")
    if ts.tzinfo is None:
        ts = ts.tz_localize("UTC")
    else:
        ts = ts.tz_convert("UTC")
    return ts


def _stamps_ns(index) -> np.ndarray:
    """Epoch-nanosecond int64 stamps for a DatetimeIndex (any resolution)."""
    return pd.DatetimeIndex(index).as_unit("ns").asi8.astype(np.int64, copy=False)


def _empty_frame() -> pd.DataFrame:
    return pd.DataFrame(
        columns=OHLCV_COLUMNS, index=pd.DatetimeIndex([], tz="UTC"), dtype=float
    )


def _bin_start(ist_ts: pd.Timestamp, tf: str) -> tuple[pd.Timestamp, date]:
    """UTC bin-start timestamp and IST session date for a bar in ``tf``.

    Intraday bins are anchored at 09:15 IST: ``bin = floor(minutes_since_9:15
    / width)``. The daily bin is the IST session date itself, indexed at IST
    midnight (18:30 UTC of the prior day) to match the official daily feed.
    """
    session = ist_ts.date()
    if tf == "1D":
        start_ist = pd.Timestamp(
            datetime(session.year, session.month, session.day, tzinfo=IST)
        )
        return start_ist.tz_convert("UTC"), session
    width = _TF_WIDTHS[tf]
    minutes = ist_ts.hour * 60 + ist_ts.minute - _SESSION_OPEN_MINUTES
    bin_idx = minutes // width
    open_ist = pd.Timestamp(
        datetime(session.year, session.month, session.day, 9, 15, tzinfo=IST)
    )
    start_ist = open_ist + pd.Timedelta(minutes=int(bin_idx * width))
    return start_ist.tz_convert("UTC"), session


def _bin_first_bar(ist_ts: pd.Timestamp, tf: str, bin_start: pd.Timestamp) -> pd.Timestamp:
    """Timestamp of the first 1m bar expected inside a forming bin.

    Intraday bins open at their 09:15-anchored bin start; the daily bin's
    first expected bar is the session-open 09:15 bar (its index stays at IST
    midnight - see :func:`_bin_start`).
    """
    if tf == "1D":
        session = ist_ts.date()
        return pd.Timestamp(
            datetime(session.year, session.month, session.day, 9, 15, tzinfo=IST)
        ).tz_convert("UTC")
    return bin_start


# --- Live status registry ---------------------------------------------------
# Process-global snapshot of the live loop's most recent poll, written by the
# wiring (``pattern_live_task``) after each cycle via :func:`record_poll_stats`
# and read by status endpoints via :func:`live_status_snapshot`. In-memory
# only: a restart starts from the defaults below.

_LIVE_STATUS_DEFAULTS: dict[str, Any] = {
    "enabled": False,
    "last_poll_at": None,
    "last_poll_duration_s": 0.0,
    "seeded_symbols": 0,
    "total_symbols": 0,
    "appended_last": 0,
    "detections_last": 0,
    "detections_per_min": 0.0,
    "gaps_total": 0,
    "stale_total": 0,
    "executor_fallback_total": 0,
    "pool_workers": 0,
    # Seed queue health: why seeding is paused/throttled (None = running) and
    # how many symbols still miss a ring. Written by record_seed_stats.
    "seed_pause_reason": None,
    "seed_queue_depth": 0,
    "seed_last_pass_at": None,
    # Watchdog health: last successful poll cycle (ISO UTC), how many stall
    # recoveries fired, and the last WS frame (ISO UTC; None until one arrives).
    "last_success_at": None,
    "stall_count": 0,
    "ws_last_tick_at": None,
    "updated_at": None,
}

#: Module-global live-loop status (see :func:`record_poll_stats`). Mutated
#: only under ``_LIVE_STATUS_LOCK`` by this module; readers should use
#: :func:`live_status_snapshot` rather than reading it unlocked.
LIVE_STATUS: dict[str, Any] = dict(_LIVE_STATUS_DEFAULTS)

_LIVE_STATUS_LOCK = threading.Lock()

#: Rolling ``(monotonic_ts, detections)`` events for ``detections_per_min``.
_DETECTION_EVENTS: deque[tuple[float, int]] = deque()
_LIVE_STATUS_WINDOW_S = 300.0


def _monotonic() -> float:
    """``time.monotonic()`` behind a seam so tests can pin the clock."""
    return time.monotonic()


def _now_utc_iso() -> str:
    """Current instant as an ISO-8601 UTC string (via the ``_now_ist`` seam)."""
    try:
        now = _now_ist()
        now_ts = pd.Timestamp(now)
        if now_ts.tzinfo is None:
            now_ts = now_ts.tz_localize(IST)
        return now_ts.tz_convert("UTC").to_pydatetime().isoformat()
    except Exception:  # pragma: no cover - seam failure falls back to real clock
        return datetime.now(timezone.utc).isoformat()


def _status_int(value: Any) -> int:
    """Non-negative int coercion for status counters; garbage -> 0."""
    try:
        return max(0, int(value))
    except (TypeError, ValueError):
        try:
            return max(0, int(float(value)))  # type: ignore[arg-type]
        except (TypeError, ValueError):
            return 0


def _prune_detection_events_locked(now_mono: float) -> float:
    """Prune events older than the 300s window; return detections/minute.

    The rate is the summed detections inside the window divided by the
    window length in minutes (300s -> 5), i.e. the average rate over the
    full trailing window. Caller must hold ``_LIVE_STATUS_LOCK``.
    """
    cutoff = now_mono - _LIVE_STATUS_WINDOW_S
    while _DETECTION_EVENTS and _DETECTION_EVENTS[0][0] < cutoff:
        _DETECTION_EVENTS.popleft()
    total = sum(count for _ts, count in _DETECTION_EVENTS)
    return total / (_LIVE_STATUS_WINDOW_S / 60.0)


def live_status_snapshot() -> dict:
    """Copy of the current :data:`LIVE_STATUS` (detections rate re-pruned).

    Pruning/recomputing ``detections_per_min`` on read means a status
    endpoint stays honest between polls: once the last detection ages out
    of the 300s window the reported rate decays to 0 without a new poll.
    """
    with _LIVE_STATUS_LOCK:
        for key, value in _LIVE_STATUS_DEFAULTS.items():
            LIVE_STATUS.setdefault(key, value)
        LIVE_STATUS["detections_per_min"] = _prune_detection_events_locked(
            _monotonic()
        )
        return dict(LIVE_STATUS)


def record_poll_stats(
    stats: Any,
    seeded_done_count: Any,
    total_symbols: Any,
    pool_workers: Any,
    enabled: Any = True,
) -> dict:
    """Record one finished poll cycle into :data:`LIVE_STATUS`; return a copy.

    ``stats`` is a :func:`poll_i1_once` stats dict (``appended`` /
    ``detections`` / ``gaps`` / ``stale`` / ``executor_fallback_batches``;
    the ``detected`` alias for detections and a ``duration_s`` /
    ``poll_duration_s`` / ``last_poll_duration_s`` cycle duration are also
    accepted - absent duration records ``0.0``). ``appended_last`` /
    ``detections_last`` are per-poll values, while ``gaps_total`` /
    ``stale_total`` / ``executor_fallback_total`` accumulate across calls.
    ``detections_per_min`` is the trailing-300s detections summed over the
    5-minute window (see :func:`live_status_snapshot`). ``last_poll_at`` /
    ``updated_at`` are ISO-8601 UTC stamps of this recording.
    """
    poll = stats if isinstance(stats, dict) else {}
    appended = _status_int(poll.get("appended", 0))
    detections = _status_int(poll.get("detections", poll.get("detected", 0)))
    gaps = _status_int(poll.get("gaps", 0))
    stale = _status_int(poll.get("stale", 0))
    fallback = _status_int(
        poll.get(
            "executor_fallback_batches",
            poll.get(
                "executor_fallback_total", poll.get("fallback_batches", 0)
            ),
        )
    )
    duration = 0.0
    for key in ("duration_s", "poll_duration_s", "last_poll_duration_s", "duration"):
        if key in poll:
            try:
                candidate = float(poll[key])
            except (TypeError, ValueError):
                candidate = 0.0
            duration = candidate if math.isfinite(candidate) and candidate > 0 else 0.0
            break

    with _LIVE_STATUS_LOCK:
        for key, value in _LIVE_STATUS_DEFAULTS.items():
            LIVE_STATUS.setdefault(key, value)
        now_mono = _monotonic()
        _DETECTION_EVENTS.append((now_mono, detections))
        rate = _prune_detection_events_locked(now_mono)
        now_iso = _now_utc_iso()
        LIVE_STATUS.update(
            {
                "enabled": True if enabled is None else bool(enabled),
                "last_poll_at": now_iso,
                "last_poll_duration_s": float(duration),
                "seeded_symbols": _status_int(seeded_done_count),
                "total_symbols": _status_int(total_symbols),
                "appended_last": appended,
                "detections_last": detections,
                "detections_per_min": rate,
                "gaps_total": _status_int(LIVE_STATUS.get("gaps_total", 0)) + gaps,
                "stale_total": _status_int(LIVE_STATUS.get("stale_total", 0)) + stale,
                "executor_fallback_total": _status_int(
                    LIVE_STATUS.get("executor_fallback_total", 0)
                )
                + fallback,
                "pool_workers": _status_int(pool_workers),
                "updated_at": now_iso,
            }
        )
        return dict(LIVE_STATUS)


def record_seed_stats(
    seeded_done_count: Any,
    total_symbols: Any,
    *,
    pause_reason: Any = None,
    queue_depth: Any = 0,
) -> dict:
    """Record the seed queue's progress into :data:`LIVE_STATUS`; return a copy.

    Called by the seed task after every pass: while seeding is budget-limited
    the poll loop may never run, so this is what keeps ``seeded_symbols`` /
    ``total_symbols`` honest instead of the registry staying at 0/0.
    ``seed_pause_reason`` is None when the pass had budget for the whole
    queue, else the limiting reason (``live_seed_reserve`` /
    ``api_budget_reserve`` / ``api_budget_exhausted`` / ``seed_failed``);
    ``seed_queue_depth`` counts symbols still missing a ring;
    ``seed_last_pass_at`` stamps the recording. Poll counters are untouched.
    """
    with _LIVE_STATUS_LOCK:
        for key, value in _LIVE_STATUS_DEFAULTS.items():
            LIVE_STATUS.setdefault(key, value)
        now_iso = _now_utc_iso()
        LIVE_STATUS.update(
            {
                "seeded_symbols": _status_int(seeded_done_count),
                "total_symbols": _status_int(total_symbols),
                "seed_pause_reason": str(pause_reason) if pause_reason else None,
                "seed_queue_depth": _status_int(queue_depth),
                "seed_last_pass_at": now_iso,
                "updated_at": now_iso,
            }
        )
        return dict(LIVE_STATUS)


def record_health(
    *, success: bool = False, stall_count: Any = None, ws_last_tick_at: Any = None
) -> dict:
    """Record live-loop watchdog health into :data:`LIVE_STATUS`; return a copy.

    ``success=True`` stamps ``last_success_at`` (ISO-8601 UTC) for the last
    poll cycle that completed cleanly. ``stall_count`` is the wiring's
    watchdog counter (recovery attempts). ``ws_last_tick_at`` is the ISO stamp
    of the last WS frame when the WS heartbeat is available.
    Poll/seed counters are untouched -- the writers stay disjoint, and
    ``updated_at`` is left to the poll/seed recorders so a health-only write
    never makes a stale poll look fresh.
    """
    with _LIVE_STATUS_LOCK:
        for key, value in _LIVE_STATUS_DEFAULTS.items():
            LIVE_STATUS.setdefault(key, value)
        if success:
            LIVE_STATUS["last_success_at"] = _now_utc_iso()
        if stall_count is not None:
            LIVE_STATUS["stall_count"] = _status_int(stall_count)
        if ws_last_tick_at is not None:
            LIVE_STATUS["ws_last_tick_at"] = str(ws_last_tick_at)
        return dict(LIVE_STATUS)


#: Columnar ring row: epoch-ns ts + OHLCV float64 = 48 bytes/bar (vs ~575B
#: RSS for a 6-key dict), the difference between ~2.8GB and ~170MB at full
#: 3,637-symbol coverage.
_RING_DTYPE = np.dtype(
    [
        ("ts", "i8"),
        ("open", "f8"),
        ("high", "f8"),
        ("low", "f8"),
        ("close", "f8"),
        ("volume", "f8"),
    ]
)


class _ColumnRing:
    """Fixed-capacity circular buffer of ``_RING_DTYPE`` rows, ts-ascending.

    Logical order is always ascending ts (seeds are sorted; live appends are
    strictly increasing via the 1m dedupe; finalize overwrite keeps ts), so
    reads are a contiguous logical slice and overwrite-at-ts is a short
    linear scan (<=400 rows). Rows are ``(ts_ns, open, high, low, close,
    volume)`` tuples.
    """

    __slots__ = ("buf", "n", "head")

    def __init__(self, capacity: int) -> None:
        self.buf = np.empty(int(capacity), dtype=_RING_DTYPE)
        self.n = 0
        self.head = 0

    def __len__(self) -> int:
        return self.n

    def last_ts_ns(self) -> int | None:
        if self.n == 0:
            return None
        cap = len(self.buf)
        return int(self.buf[(self.head + self.n - 1) % cap]["ts"])

    def append(self, row) -> None:
        cap = len(self.buf)
        if self.n < cap:
            self.buf[(self.head + self.n) % cap] = row
            self.n += 1
        else:
            self.buf[self.head] = row
            self.head = (self.head + 1) % cap

    def replace_or_append(self, row) -> None:
        """Overwrite the row at ``row[0]`` (ts_ns) if present, else append."""
        cap = len(self.buf)
        ts_ns = int(row[0])
        for i in range(self.n):
            phys = (self.head + i) % cap
            if int(self.buf[phys]["ts"]) == ts_ns:
                self.buf[phys] = row
                return
        self.append(row)

    def to_arrays(self) -> tuple[np.ndarray, np.ndarray]:
        """``(values (n,5) float64 copy, stamps_ns int64 copy)``, logical order."""
        cap = len(self.buf)
        idx = (self.head + np.arange(self.n)) % cap
        sub = self.buf[idx]
        values = np.empty((self.n, 5), dtype=np.float64)
        for j, col in enumerate(OHLCV_COLUMNS):
            values[:, j] = sub[col]
        return values, sub["ts"].astype(np.int64, copy=True)

    @classmethod
    def from_structured(cls, capacity: int, structured: np.ndarray) -> "_ColumnRing":
        ring = cls(capacity)
        k = min(len(structured), int(capacity))
        if k:
            ring.buf[:k] = structured[-k:]
            ring.n = k
        return ring


class RingStore:
    """In-memory per-symbol OHLCV rings with live 1m -> TF aggregation.

    The 1m ring holds at most 400 bars and each TF ring at most 300, in
    columnar :class:`_ColumnRing` storage (48 bytes/bar).

    ``log_dir`` (optional): when given, every accepted closed 1m bar is also
    appended as a JSON line to ``{log_dir}/bars-YYYYMMDD.jsonl`` (IST date of
    the bar). IO failures are logged and swallowed - the append log must
    never break the live loop.
    """

    def __init__(self, log_dir: Any = None) -> None:
        self.log_dir: Path | None = Path(log_dir) if log_dir is not None else None
        self._rings: dict[str, dict[str, _ColumnRing]] = {}
        # symbol -> tf -> forming bar dict (or None when no bin is open)
        self._forming: dict[str, dict[str, dict | None]] = {}
        # Per-TF count of forming bars dropped at finalize for incompleteness.
        self.incomplete_dropped: dict[str, int] = {tf: 0 for tf in _AGGREGATED_TFS}
        self._lock = threading.RLock()

    # -- internal helpers -------------------------------------------------

    def _ring(
        self, symbol: str, tf: str, create: bool = False
    ) -> _ColumnRing | None:
        per_symbol = self._rings.get(symbol)
        if per_symbol is None:
            if not create:
                return None
            per_symbol = self._rings[symbol] = {}
        ring = per_symbol.get(tf)
        if ring is None and create:
            capacity = _RING_1M_MAXLEN if tf == "1m" else _RING_TF_MAXLEN
            ring = per_symbol[tf] = _ColumnRing(capacity)
        return ring

    def _forming_for(self, symbol: str) -> dict[str, dict | None]:
        return self._forming.setdefault(
            symbol, {tf: None for tf in _AGGREGATED_TFS}
        )

    def _finalize(
        self, symbol: str, tf: str, expected_last_ts: pd.Timestamp | None = None
    ) -> bool:
        """Move a complete forming bar into its ring; drop an incomplete one.

        Complete means: first appended bar is the bin's expected first bar,
        no internal gap, and (when ``expected_last_ts`` is given at a bin
        roll / session change) the last appended bar is the bin's expected
        last bar. Incomplete bars are dropped - counted in
        ``incomplete_dropped[tf]`` and logged - never stored or reported
        closed, so a sparse aggregate can never reach detection.
        """
        forming = self._forming_for(symbol).get(tf)
        if forming is None:
            return False
        complete = (
            not forming.get("gaps", False)
            and forming.get("first_ts") == forming.get("bin_start_bar")
            and (
                expected_last_ts is None
                or forming.get("last_ts") == expected_last_ts
            )
        )
        self._forming_for(symbol)[tf] = None
        if not complete:
            self.incomplete_dropped[tf] = self.incomplete_dropped.get(tf, 0) + 1
            logger.warning(
                "live dropped incomplete forming bar symbol=%s timeframe=%s "
                "bin=%s first=%s last=%s gaps=%s expected_last=%s",
                symbol,
                tf,
                forming.get("ts"),
                forming.get("first_ts"),
                forming.get("last_ts"),
                forming.get("gaps", False),
                expected_last_ts,
            )
            return False
        ring = self._ring(symbol, tf, create=True)
        assert ring is not None
        # A seeded official bar for the same bin must not survive alongside
        # the live-derived one: the live bar is authoritative, so replace it.
        ring.replace_or_append(
            (
                int(forming["ts"].value),
                float(forming["open"]),
                float(forming["high"]),
                float(forming["low"]),
                float(forming["close"]),
                float(forming["volume"]),
            )
        )
        return True

    def _log_bar(
        self,
        symbol: str,
        ts: pd.Timestamp,
        open_: float,
        high: float,
        low: float,
        close: float,
        volume: float,
    ) -> None:
        if self.log_dir is None:
            return
        try:
            ist_date = ts.tz_convert(IST).strftime("%Y%m%d")
            self.log_dir.mkdir(parents=True, exist_ok=True)
            payload = {
                "symbol": symbol,
                "ts": ts.isoformat(),
                "open": float(open_),
                "high": float(high),
                "low": float(low),
                "close": float(close),
                "volume": float(volume),
            }
            path = self.log_dir / f"bars-{ist_date}.jsonl"
            with open(path, "a", encoding="utf-8") as fh:
                fh.write(json.dumps(payload) + "\n")
        except Exception:
            logger.warning(
                "live bar append-log failed symbol=%s", symbol, exc_info=True
            )

    # -- seeding / reads ----------------------------------------------------

    def seed(self, symbol: str, tf: str, df: pd.DataFrame | None) -> None:
        """Replace the ``(symbol, tf)`` ring with the last 300 rows of ``df``.

        ``df`` carries ``open/high/low/close/volume`` columns and a tz-aware
        ``DatetimeIndex`` (naive indexes are read as UTC). Supported TFs are
        ``1m``, ``5m``, ``15m``, ``1h`` and ``1D``. Seeding ``1m`` does not
        synthesise forming higher-TF bars: aggregation starts from the next
        appended live bar.

        For intraday TFs a still-forming last bar (today's IST session and
        ``last_ts + width > now``) is discarded rather than stored as closed:
        the historical fetcher splices today's forming bin into intraday
        frames even with ``include_partial_today=False``. Splitting it into
        the forming aggregation is deliberately not done in v1 - the
        concurrent poll loop would double-count its 1m inputs. ``1D`` is
        untouched (the fetcher's partial-today handling covers it).
        """
        sym = _norm_symbol(symbol)
        if not sym:
            return
        if tf not in _SUPPORTED_TFS:
            raise ValueError(
                f"unsupported timeframe {tf!r} for seeding; "
                f"known: {list(_SUPPORTED_TFS)}"
            )
        if df is None or (isinstance(df, pd.DataFrame) and df.empty):
            return
        if not isinstance(df, pd.DataFrame):
            raise TypeError(f"seed frame for {sym}/{tf} is not a DataFrame")
        work = df.copy()
        work.columns = [str(c).strip().lower() for c in work.columns]
        for col in ("open", "high", "low", "close"):
            if col not in work.columns:
                raise ValueError(f"seed frame for {sym}/{tf} missing column {col!r}")
        if "volume" not in work.columns:
            work["volume"] = 0.0
        work = work[OHLCV_COLUMNS].apply(pd.to_numeric, errors="coerce")
        index = pd.DatetimeIndex(work.index)
        if index.tz is None:
            index = index.tz_localize("UTC")
        else:
            index = index.tz_convert("UTC")
        work.index = index
        work = work[~work.index.duplicated(keep="last")].sort_index()
        work = work.dropna(subset=["close"])
        # Discard a still-forming intraday tail bar (see docstring).
        if tf != "1D" and not work.empty:
            last_ts = work.index[-1]
            now_ts = pd.Timestamp(_now_ist())
            if now_ts.tzinfo is None:
                now_ts = now_ts.tz_localize(IST)
            if (
                last_ts.tz_convert(IST).date() == now_ts.tz_convert(IST).date()
                and last_ts + pd.Timedelta(minutes=_TF_MINUTES[tf])
                > now_ts.tz_convert("UTC")
            ):
                work = work.iloc[:-1]
        work = work.tail(_SEED_ROWS)
        if work.empty:
            return
        capacity = _RING_1M_MAXLEN if tf == "1m" else _RING_TF_MAXLEN
        structured = np.empty(len(work), dtype=_RING_DTYPE)
        structured["ts"] = _stamps_ns(work.index)
        for col in OHLCV_COLUMNS:
            values = work[col].to_numpy(dtype=np.float64)
            if col == "volume":
                values = np.where(np.isnan(values), 0.0, values)
            structured[col] = values
        with self._lock:
            ring = _ColumnRing.from_structured(capacity, structured)
            self._rings.setdefault(sym, {})[tf] = ring

    def frame(self, symbol: str, tf: str) -> pd.DataFrame:
        """Ring contents as a sorted tz-aware UTC OHLCV frame.

        Returns an empty frame with the OHLCV columns when nothing is stored.
        Duplicate timestamps (e.g. a seeded bar replaced by a live bar) keep
        the most recently stored row.
        """
        arrays = self.frame_arrays(symbol, tf)
        if arrays is None:
            return _empty_frame()
        values, stamps_ns = arrays
        return _frame_from_arrays(values, stamps_ns)

    def frame_arrays(
        self, symbol: str, tf: str
    ) -> tuple[np.ndarray, np.ndarray] | None:
        """Lock-consistent ``(values, stamps_ns)`` snapshot of a ring.

        ``values`` is a float64 ndarray of shape ``(n, 5)`` with columns
        ``[open, high, low, close, volume]``; ``stamps_ns`` is an int64
        ndarray of UTC epoch-nanosecond timestamps, row-aligned with
        ``values``. Same dedupe/sort semantics as :meth:`frame`. Returns
        ``None`` when the ring holds no bars (callers treat it as "no frame
        to detect", mirroring the empty-frame skip in the inline path).
        Designed for pickling jobs to a process pool without a DataFrame.
        """
        sym = _norm_symbol(symbol)
        with self._lock:
            ring = self._ring(sym, tf)
            if ring is None or len(ring) == 0:
                return None
            return ring.to_arrays()

    def has(self, symbol: str, tf: str | None = None) -> bool:
        """True when a ring holds bars (any TF when ``tf`` is None)."""
        sym = _norm_symbol(symbol)
        with self._lock:
            per_symbol = self._rings.get(sym) or {}
            if tf is None:
                return any(per_symbol.values()) and any(
                    len(r) > 0 for r in per_symbol.values()
                )
            ring = per_symbol.get(tf)
            return ring is not None and len(ring) > 0

    def symbols(self, tf: str | None = None) -> list[str]:
        """Sorted symbols with stored bars (restricted to ``tf`` if given)."""
        with self._lock:
            out = []
            for sym, per_symbol in self._rings.items():
                if tf is None:
                    if any(len(r) > 0 for r in per_symbol.values()):
                        out.append(sym)
                else:
                    ring = per_symbol.get(tf)
                    if ring is not None and len(ring) > 0:
                        out.append(sym)
            return sorted(out)

    # -- live append ---------------------------------------------------------

    def append_1m(self, symbol: str, bar: dict) -> list[str]:
        """Append a closed 1m bar and aggregate it into the forming TF bars.

        ``bar`` is ``{"open", "high", "low", "close", "volume", "ts"}`` with
        ``ts`` a tz-aware UTC ``pd.Timestamp``. Returns the TF ids closed by
        this bar (in 5m/15m/1h/1D order), including bars finalised at the
        session end; a following session's first bar re-checks any bins
        still forming (safety net only, completeness-bound - see below).

        Boundary finalize: when this bar's ts is the expected last minute
        of its intraday bin (``bin_start + width - 1min``) the bin is judged
        in this same append - a complete bin (first bar at the bin start,
        no gaps) closes immediately without needing the next bin's first
        bar, and an incomplete one is dropped + counted once here. ``1D``
        is exempt and finalises only at the session end. Finalizing clears
        the forming bar, so no bin can be finalized (or dropped) twice.

        Bars at or before the last stored 1m timestamp are ignored (``[]``).
        The 1h bar covering 15:15-15:30 is finalised as its own bar at the
        session end - no stub-merge into the previous 1h bar (see the module
        docstring); live-derived TF bars are authoritative.

        Completeness: a forming bin is only finalised when every expected
        1m bar from its bin start was appended contiguously. A bin whose
        first bar lands after the bin start, or with a gap inside it, is
        dropped at finalize (counted in ``incomplete_dropped``, not reported
        closed) - including the ``1D`` bar for a day with any missing minute
        (a missing day in the sequence beats a fabricated sparse aggregate;
        detectors are bar-sequence based). Bars present are still kept in
        the 1m ring either way.

        Session-end timing: the session-end finalize fires when the >=15:29
        bar appends, so by the next session's first bar the forming bins are
        normally already cleared. The pre-loop on session change is only a
        safety net for bins still forming (e.g. a process pause before 15:29
        with no session-end trigger) and is bound by the same completeness
        rule - the bin's last bar must be the previous session's 15:29 bar.
        A missed 15:29 bar therefore loses that session's final bins by
        design; the stored-scan path covers that data separately.
        """
        sym = _norm_symbol(symbol)
        if not sym or bar is None:
            return []
        ts = _to_utc_ts(bar["ts"])
        row = {
            "ts": ts,
            "open": float(bar["open"]),
            "high": float(bar["high"]),
            "low": float(bar["low"]),
            "close": float(bar["close"]),
            "volume": float(bar.get("volume", 0.0) or 0.0),
        }
        with self._lock:
            ring1 = self._ring(sym, "1m", create=True)
            assert ring1 is not None
            last_ns = ring1.last_ts_ns()
            if last_ns is not None and int(ts.value) <= last_ns:
                return []

            ist_ts = ts.tz_convert(IST)
            session = ist_ts.date()
            closed: list[str] = []

            # Next session: safety-net re-check of bins still forming from
            # the previous session (normally already finalised by the 15:29
            # session-end trigger; completeness-bound below - a missed 15:29
            # bar drops them by design) before this bar opens new bins.
            forming_map = self._forming_for(sym)
            for tf in _AGGREGATED_TFS:
                forming = forming_map.get(tf)
                if forming is not None and forming["session"] != session:
                    fsession = forming["session"]
                    expected_last = pd.Timestamp(
                        datetime(
                            fsession.year, fsession.month, fsession.day, 15, 29,
                            tzinfo=IST,
                        )
                    ).tz_convert("UTC")
                    if self._finalize(sym, tf, expected_last):
                        closed.append(tf)

            ring1.append(
                (
                    int(ts.value),
                    row["open"],
                    row["high"],
                    row["low"],
                    row["close"],
                    row["volume"],
                )
            )
            self._log_bar(
                sym, ts, row["open"], row["high"], row["low"], row["close"], row["volume"]
            )

            for tf in _AGGREGATED_TFS:
                bin_start, bin_session = _bin_start(ist_ts, tf)
                forming = forming_map.get(tf)
                if forming is None:
                    forming_map[tf] = {
                        "ts": bin_start,
                        "session": bin_session,
                        "bin_start_bar": _bin_first_bar(ist_ts, tf, bin_start),
                        "first_ts": ts,
                        "last_ts": ts,
                        "gaps": False,
                        "open": row["open"],
                        "high": row["high"],
                        "low": row["low"],
                        "close": row["close"],
                        "volume": row["volume"],
                    }
                elif forming["ts"] != bin_start or forming["session"] != bin_session:
                    expected_last = forming["bin_start_bar"] + pd.Timedelta(
                        minutes=_TF_MINUTES[tf] - 1
                    )
                    if self._finalize(sym, tf, expected_last):
                        closed.append(tf)
                    forming_map[tf] = {
                        "ts": bin_start,
                        "session": bin_session,
                        "bin_start_bar": _bin_first_bar(ist_ts, tf, bin_start),
                        "first_ts": ts,
                        "last_ts": ts,
                        "gaps": False,
                        "open": row["open"],
                        "high": row["high"],
                        "low": row["low"],
                        "close": row["close"],
                        "volume": row["volume"],
                    }
                else:
                    if ts != forming["last_ts"] + pd.Timedelta(minutes=1):
                        forming["gaps"] = True
                    forming["last_ts"] = ts
                    forming["high"] = max(float(forming["high"]), row["high"])
                    forming["low"] = min(float(forming["low"]), row["low"])
                    forming["close"] = row["close"]
                    forming["volume"] = float(forming["volume"]) + row["volume"]

                # Boundary finalize (intraday TFs only): this very bar is the
                # expected last minute of its bin, so judge the bin NOW
                # instead of waiting for a next-bin bar to roll it. Complete
                # (first bar at the bin start, no gaps, last bar here) stores
                # the bar and reports the TF closed in this same append;
                # incomplete drops + counts once via _finalize (which clears
                # forming, so the later roll/session-end cannot recount or
                # double-finalize). 1D is exempt: its bin opens at IST
                # midnight, so the width arithmetic is meaningless - 1D keeps
                # the 15:29 session-end rule below.
                if tf != "1D":
                    cur = forming_map.get(tf)
                    if cur is not None:
                        expected_last = cur["bin_start_bar"] + pd.Timedelta(
                            minutes=_TF_MINUTES[tf] - 1
                        )
                        if ts == expected_last and self._finalize(
                            sym, tf, expected_last
                        ) and tf not in closed:
                            closed.append(tf)

            # Session end (the 15:29 bar onwards): finalise every forming bar.
            # No expected-last bound here - the triggering bar is in the bin,
            # so completeness is first-bar + no-gaps (a truncated mid-session
            # bin was already judged at its roll above).
            if ist_ts.hour * 60 + ist_ts.minute >= _SESSION_END_MINUTES:
                for tf in _AGGREGATED_TFS:
                    if self._finalize(sym, tf) and tf not in closed:
                        closed.append(tf)

            return closed


def _hit_to_dict(hit: Any) -> dict:
    """Serialise one detector hit (local equivalent of ``scan._hit_to_dict``).

    Implemented here instead of importing ``scan`` to avoid cycles/heavy
    dependencies in the live loop.
    """
    if isinstance(hit, dict):
        return dict(hit)
    if dataclasses.is_dataclass(hit) and not isinstance(hit, type):
        return dataclasses.asdict(hit)
    to_dict = getattr(hit, "to_dict", None)
    if callable(to_dict):
        return dict(to_dict())
    if hasattr(hit, "__dict__"):
        return {k: v for k, v in vars(hit).items() if not k.startswith("_")}
    raise TypeError(f"cannot serialize pattern hit: {type(hit)!r}")


def _grade_field(obj: Any, *names: str) -> Any:
    """First non-None ``obj[name]`` / ``obj.name`` among ``names`` (or None)."""
    if obj is None:
        return None
    if isinstance(obj, dict):
        for name in names:
            value = obj.get(name)
            if value is not None:
                return value
        return None
    for name in names:
        value = getattr(obj, name, None)
        if value is not None:
            return value
    return None


def _grade_float(value: Any) -> float | None:
    """Finite float for ``value``, or None for None/garbage/NaN/inf."""
    if value is None or isinstance(value, bool):
        return None
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    return out if math.isfinite(out) else None


def grade_hit_outcome(hit: Any, bars_after: Any) -> dict:
    """Grade a hit against the bars that followed it (pure, no IO).

    ``hit`` is a hit dict (or dataclass/object with the same fields):
    ``direction``, ``target``, ``stop`` and ``end_price``. Entry is
    ``end_price``, falling back to ``entry_price`` then ``close``.
    ``bars_after`` is a chronological list of ``{ts, open, high, low,
    close, volume}`` dicts.

    Race, per bar in order: a bullish hit wins when ``high >= target``
    before ``low <= stop``; a bearish hit mirrors (``low <= target``
    before ``high >= stop``). When one bar spans both levels the outcome
    is ``stop_hit`` (conservative: intrabar order is unknowable). No hit
    in the supplied bars is ``neither`` (including zero bars).

    Level defects are classified BEFORE any bar is graded (on the real
    live-hit population these are common - wrong-side stops in ~7% of
    bullish and ~12% of bearish confirmed hits - and must never be
    counted as a mechanical ``stop_hit``): a neutral/unrecognised
    direction is ``unknown``; with a directional hit, a missing or
    non-positive entry/target/stop is ``missing_levels``; levels on the
    wrong side of entry (bullish ``stop >= entry`` or ``target <= entry``;
    bearish ``stop <= entry`` or ``target >= entry``) are
    ``invalid_levels``.

    ``mfe_pct`` / ``mae_pct`` are direction-adjusted excursion returns
    from entry over ALL supplied bars (not truncated at the outcome):
    bullish ``mfe = (max_high-entry)/entry*100`` and
    ``mae = (min_low-entry)/entry*100``; bearish mirrors the entry
    subtraction. So ``mae_pct`` is the signed (typically negative) return
    at the adverse extreme, and ``mfe_pct`` can be negative when price
    never traded favourably past entry. They are computed whenever entry
    is valid and usable highs/lows exist - including for
    ``invalid_levels`` / ``missing_levels`` (entry present) and
    ``unknown`` hits - and are ``None`` when entry or usable highs/lows
    are unavailable, never a fabricated 0.0. ``outcome_at`` is the
    winning bar's ``ts`` exactly as supplied, else ``None``.
    """
    bars = list(bars_after) if bars_after is not None else []

    raw_direction = _grade_field(hit, "direction", "side")
    direction = str(raw_direction).strip().lower() if raw_direction is not None else ""
    if direction in ("long", "buy"):
        direction = "bullish"
    elif direction in ("short", "sell"):
        direction = "bearish"

    entry = None
    for name in ("end_price", "entry_price", "close"):
        candidate = _grade_float(_grade_field(hit, name))
        if candidate is not None and candidate > 0:
            entry = candidate
            break

    def _level(*names: str) -> float | None:
        for name in names:
            candidate = _grade_float(_grade_field(hit, name))
            if candidate is not None and candidate > 0:
                return candidate
        return None

    target = _level("target", "target_price", "take_profit")
    stop = _level("stop", "stop_price", "stop_loss")

    highs: list[float] = []
    lows: list[float] = []
    for bar in bars:
        high = _grade_float(_grade_field(bar, "high"))
        low = _grade_float(_grade_field(bar, "low"))
        if high is not None:
            highs.append(high)
        if low is not None:
            lows.append(low)

    mfe_pct: float | None = None
    mae_pct: float | None = None
    if entry is not None and highs and lows:
        if direction == "bearish":
            mfe_pct = round((entry - min(lows)) / entry * 100.0, 4)
            mae_pct = round((entry - max(highs)) / entry * 100.0, 4)
        else:
            mfe_pct = round((max(highs) - entry) / entry * 100.0, 4)
            mae_pct = round((min(lows) - entry) / entry * 100.0, 4)

    outcome = "neither"
    outcome_at: Any = None
    if direction not in ("bullish", "bearish"):
        outcome = "unknown"
    elif entry is None or target is None or stop is None:
        outcome = "missing_levels"
    elif (
        (direction == "bullish" and (stop >= entry or target <= entry))
        or (direction == "bearish" and (stop <= entry or target >= entry))
    ):
        outcome = "invalid_levels"
    else:
        for bar in bars:
            high = _grade_float(_grade_field(bar, "high"))
            low = _grade_float(_grade_field(bar, "low"))
            if high is None or low is None:
                continue
            if direction == "bullish":
                hit_target = high >= target
                hit_stop = low <= stop
            else:
                hit_target = low <= target
                hit_stop = high >= stop
            # Both levels in one bar: conservative stop wins, whatever the
            # (unknowable) intrabar path was.
            if hit_stop:
                outcome = "stop_hit"
                outcome_at = _grade_field(bar, "ts", "timestamp", "datetime")
                break
            if hit_target:
                outcome = "target_hit"
                outcome_at = _grade_field(bar, "ts", "timestamp", "datetime")
                break

    return {
        "outcome": outcome,
        "outcome_at": outcome_at,
        "mfe_pct": mfe_pct,
        "mae_pct": mae_pct,
        "bars_after_count": len(bars),
    }


def _frame_signature(frame: pd.DataFrame) -> tuple | None:
    """Fallback tail fingerprint: ``(len, last ts, last close)``.

    Used only when ``scan._source_sig`` cannot be resolved or raises; the
    scan signature (tail + interior digest) is strictly stronger.
    """
    if frame is None or getattr(frame, "empty", True):
        return None
    try:
        return (
            len(frame),
            pd.Timestamp(frame.index[-1]).isoformat(),
            float(frame.iloc[-1]["close"]),
        )
    except Exception:
        return None


def _min_bars(tf: str) -> int:
    try:
        spec = get_timeframe(tf)
    except Exception:
        return _DEFAULT_MIN_BARS
    if isinstance(spec, dict):
        return int(spec.get("min_bars") or _DEFAULT_MIN_BARS)
    return int(getattr(spec, "min_bars", _DEFAULT_MIN_BARS) or _DEFAULT_MIN_BARS)


def _stop_is_set(event: Any) -> bool:
    """True when a duck-typed stop event (``.is_set()``) is set; fail-open."""
    if event is None:
        return False
    try:
        return bool(event.is_set())
    except Exception:
        return False


def _is_broken_pool_error(exc: BaseException) -> bool:
    """True for ``concurrent.futures.process.BrokenProcessPool`` (dead workers).

    Imported lazily to keep this module's import cheap; the class-name check
    covers a hypothetical stdlib import failure.
    """
    try:
        from concurrent.futures.process import BrokenProcessPool
    except Exception:  # pragma: no cover - stdlib always importable
        return type(exc).__name__ == "BrokenProcessPool"
    return isinstance(exc, BrokenProcessPool)


def _sig_from_arrays(values: Any, stamps_ns: Any, tf: str = "") -> tuple | None:
    """Self-consistent arrays signature for the executor dispatch path.

    Mirrors ``scan._frame_interior_digest`` semantics without building a
    DataFrame: SHA1 over the float64 bytes of the close/high/low/volume
    columns (scan's ``_FRAME_INTERIOR_COLS`` order; ``open`` excluded -
    accepted, same tradeoff as the lazy scan sig), plus ``(len, last stamp,
    last close)`` tail components. Live sigs are in-memory only, so this
    need not equal scan's persisted hex sig - it must only be stable within
    the arrays path. Returns ``None`` when un-fingerprintable (caller then
    never skips detection).
    """
    try:
        arr = np.asarray(values, dtype=np.float64)
        stamps = np.asarray(stamps_ns)
        if arr.ndim != 2 or arr.shape[1] < 5 or arr.shape[0] == 0:
            return None
        if stamps.shape[0] == 0:
            return None
        h = hashlib.sha1()
        for col_idx in (3, 1, 2, 4):  # close, high, low, volume (scan order)
            h.update(np.ascontiguousarray(arr[:, col_idx]).tobytes())
        return (
            "arr",
            int(arr.shape[0]),
            int(stamps[-1]),
            float(arr[-1, 3]),
            h.hexdigest()[:16],
        )
    except Exception:
        return None


def _frame_from_arrays(values: Any, stamps_ns: Any) -> pd.DataFrame:
    """Rebuild the UTC OHLCV DataFrame for a ``frame_arrays`` snapshot."""
    arr = np.asarray(values, dtype=np.float64)
    index = pd.to_datetime(np.asarray(stamps_ns, dtype=np.int64), utc=True)
    return pd.DataFrame(arr, columns=OHLCV_COLUMNS, index=index)


def _enrich_hit_dicts(hits: list, symbol: str, tf: str) -> list[dict]:
    """Convert raw hits to dicts, filling symbol/timeframe when missing.

    Unserializable hits are logged and dropped (never raises).
    """
    out: list[dict] = []
    for hit in hits or []:
        if hit is None:
            continue
        try:
            record = _hit_to_dict(hit)
        except Exception as exc:
            logger.warning(
                "live engine dropped unserializable hit symbol=%s "
                "timeframe=%s type=%s error=%s",
                symbol,
                tf,
                type(hit).__name__,
                exc,
            )
            continue
        if not record.get("symbol"):
            record["symbol"] = symbol
        if not record.get("timeframe"):
            record["timeframe"] = tf
        out.append(record)
    return out


def _detect_jobs_batch(jobs: list) -> list[tuple[str, str, list[dict]]]:
    """Worker entry point: detect one picklable batch of jobs off-process.

    ``jobs`` is a list of ``(symbol, tf, values, stamps_ns)`` (see
    :meth:`RingStore.frame_arrays`). Rebuilds each frame, runs the real
    ``chart_patterns.engine.detect_patterns`` (imported lazily here so
    workers never depend on this module's import-time state), converts hits
    via :func:`_hit_to_dict`, and returns ``[(symbol, tf, [hitdicts])]``.
    Touches no store, lock, or engine instance. Exceptions propagate so the
    parent can fall back to inline detection for the failed batch.

    Note: the pool path ALWAYS uses the real ``detect_patterns`` - an
    injected ``LiveEngine.detect_fn`` cannot reach workers and is honored
    only on the inline/fallback paths. Custom ``detect_fn`` + executor is
    therefore mixed-semantics by design (production passes ``detect_fn=None``).
    """
    try:
        from .engine import detect_patterns  # type: ignore
    except Exception:  # pragma: no cover - package-relative fallback
        from chart_patterns.engine import detect_patterns  # type: ignore
    results: list[tuple[str, str, list[dict]]] = []
    for symbol, tf, values, stamps_ns in jobs:
        frame = _frame_from_arrays(values, stamps_ns)
        raw_hits = detect_patterns(frame, tf, symbol) or []
        results.append((symbol, tf, _enrich_hit_dicts(list(raw_hits), symbol, tf)))
    return results


def _worker_init_pdeathsig() -> None:
    """ProcessPoolExecutor initializer: worker dies with its parent (Linux).

    Sets ``PR_SET_PDEATHSIG=SIGTERM`` via ``prctl(2)``; if the parent has
    already died (``getppid() == 1``) exits immediately, closing the fork
    race between worker start and the signal being armed. Every failure is
    swallowed - non-Linux or restricted environments simply run without the
    guard. Wiring passes this as ``ProcessPoolExecutor(initializer=...)``
    so a dead main process never leaves orphaned detection workers behind.
    """
    try:
        import ctypes
        import os
        import signal

        libc = ctypes.CDLL("libc.so.6", use_errno=True)
        PR_SET_PDEATHSIG = 1
        libc.prctl(PR_SET_PDEATHSIG, int(signal.SIGTERM), 0, 0, 0)
        if os.getppid() == 1:
            os._exit(1)
    except Exception:
        pass


class LiveEngine:
    """Dispatch live detection when TF bars close in a :class:`RingStore`.

    ``tiers`` maps symbol -> tier (see :func:`assign_tiers`); only the TFs in
    ``TIER_TIMEFRAMES[tier]`` are detected live. ``detect_fn(frame, tf,
    symbol)`` defaults to ``chart_patterns.engine.detect_patterns`` (resolved
    lazily so importing this module stays cheap and cycle-free). ``hit_sink``
    is called as ``hit_sink(list_of_dicts, symbol, tf)`` for every TF that
    was detected (even with zero hits) when provided; sink exceptions are
    logged and swallowed.

    ``signature_fn(frame, tf)`` decides whether a frame changed since the
    last detection. It defaults to ``scan._source_sig`` resolved lazily on
    first use (tail + interior digest, so backfilled corrections and
    high/low/volume-only revisions re-detect), falling back to the local
    tail tuple when ``scan`` cannot be imported or the callable raises. A
    ``None`` signature never skips detection.

    ``executor`` (optional) offloads detection to a process pool:
    ``dispatch_jobs`` snapshots ``frame_arrays`` in the parent, applies the
    signature skip there (:func:`_sig_from_arrays`), submits ALL chunked
    (32-job) batches via ``executor.submit(_detect_jobs_batch, batch)``
    futures first (so every pool worker stays busy), then consumes results
    in job order - so the executor needs ``submit`` returning a future with
    ``result()`` (a ``concurrent.futures.Executor``, e.g.
    ``ProcessPoolExecutor``; wiring also passes
    :func:`_worker_init_pdeathsig` as its initializer). A failed batch
    falls back to inline detection for that batch only. With
    ``executor=None`` (default) every path is the original sequential
    inline detection.

    ``executor_factory`` (optional ``() -> executor``) makes a broken pool
    recoverable: when a batch raises
    ``concurrent.futures.process.BrokenProcessPool`` the dead pool is
    disposed, one clear warning is logged, and a later dispatch tries to
    build a fresh pool - exponential backoff and a bounded attempt count
    (see ``_maybe_rebuild_pool``). The failed chunk still falls back to
    inline detection, and while no fresh pool is available every chunk
    stays inline. Without a factory a broken pool is disposed and detection
    stays inline for the rest of the process.

    Caveat: pool workers always run the real
    ``chart_patterns.engine.detect_patterns`` (see :func:`_detect_jobs_batch`);
    an injected ``detect_fn`` is honored only on inline/fallback paths.
    Dispatch semantics match inline exactly only when ``detect_fn`` is the
    default (``None``) - production wiring passes ``None``, so there is no
    production divergence.
    """

    def __init__(
        self,
        store: RingStore,
        tiers: dict[str, str],
        detect_fn: Callable | None = None,
        hit_sink: Callable | None = None,
        signature_fn: Callable | None = None,
        executor: Any = None,
        stop_event: Any = None,
        executor_factory: Callable | None = None,
    ) -> None:
        self.store = store
        self.tiers = {
            _norm_symbol(k): str(v).strip().upper()
            for k, v in (tiers or {}).items()
            if _norm_symbol(k) and v is not None and str(v).strip()
        }
        if detect_fn is None:
            try:
                from .engine import detect_patterns as detect_fn  # type: ignore
            except Exception:  # pragma: no cover - package-relative fallback
                from chart_patterns.engine import detect_patterns as detect_fn  # type: ignore
        self.detect_fn = detect_fn
        self.hit_sink = hit_sink
        self.signature_fn = signature_fn
        self.executor = executor
        # Broken-pool recovery state (see _note_broken_pool/_maybe_rebuild_pool):
        # a dead pool is disposed once, warned about once, then rebuilt lazily
        # with exponential backoff and a bounded attempt count.
        self.executor_factory = executor_factory
        self._pool_broken = False
        self._pool_rebuild_attempts = 0
        self._pool_rebuild_at = 0.0
        self._pool_warned = False
        # Cooperative shutdown (duck-typed threading.Event-like .is_set()).
        self.stop_event = stop_event
        self._resolved_signature_fn: Callable | None = None
        self._signature_resolved = signature_fn is not None
        self._sigs: dict[tuple[str, str], Any] = {}
        self._lock = threading.RLock()

    def _lazy_scan_signature_fn(self) -> Callable | None:
        """Resolve ``scan._source_sig`` once, on first use; ``None`` if unavailable.

        Deferred (unlike the eager ``detect_fn`` lookup) so importing this
        module never pulls in ``scan`` - the standalone-load design.
        """
        if self._signature_resolved:
            return self._resolved_signature_fn
        scan_sig = None
        try:
            from .scan import _source_sig as scan_sig  # type: ignore
        except Exception:
            try:
                from chart_patterns.scan import _source_sig as scan_sig  # type: ignore
            except Exception:
                scan_sig = None
        resolved = None
        if scan_sig is not None:
            # scan digest excludes `open` (close/high/low/volume only) - accepted.
            def _scan_sig(frame, tf, _fn=scan_sig):
                return _fn(frame, tf)

            resolved = _scan_sig
        with self._lock:
            if not self._signature_resolved:
                self._resolved_signature_fn = resolved
                self._signature_resolved = True
        return resolved

    def _signature_for(self, frame: pd.DataFrame, tf: str) -> Any:
        """Frame signature via the injected/lazily resolved fn, fail-open.

        Any failure degrades to the local tail tuple; a ``None`` result means
        "cannot prove unchanged" and the caller must never skip detection.
        """
        fn = (
            self.signature_fn
            if self.signature_fn is not None
            else self._lazy_scan_signature_fn()
        )
        if fn is None:
            return _frame_signature(frame)
        try:
            return fn(frame, tf)
        except Exception:
            logger.warning(
                "live signature_fn failed timeframe=%s; "
                "falling back to tail signature",
                tf,
                exc_info=True,
            )
            return _frame_signature(frame)

    def collect_closed(self, symbol: str, ts: Any, ohlc: dict) -> list[str]:
        """Append one closed 1m bar; return tier-allowed TFs it closed.

        Append half of the append/detect split: no detection runs here, so
        :func:`poll_i1_once` can append every symbol first and dispatch all
        collected jobs afterwards. Unknown symbols still update the store's
        1m ring and return ``[]``.
        """
        sym = _norm_symbol(symbol) or str(symbol)
        ohlc = ohlc or {}
        bar_ts = _to_utc_ts(ts) if ts is not None else _to_utc_ts(ohlc.get("ts"))
        bar = {
            "open": float(ohlc["open"]),
            "high": float(ohlc["high"]),
            "low": float(ohlc["low"]),
            "close": float(ohlc["close"]),
            "volume": float(ohlc.get("volume", 0.0) or 0.0),
            "ts": bar_ts,
        }
        closed = self.store.append_1m(sym, bar) or []
        tier = self.tiers.get(sym)
        if tier is None or not closed:
            return []
        allowed = TIER_TIMEFRAMES.get(tier, ())
        closed_set = set(closed)
        return [tf for tf in allowed if tf in closed_set]

    def _emit_sink(self, hits: list[dict], sym: str, tf: str) -> None:
        if self.hit_sink is None:
            return
        try:
            self.hit_sink(hits, sym, tf)
        except Exception:
            logger.exception(
                "live hit_sink failed symbol=%s timeframe=%s", sym, tf
            )

    def _run_detect_inline(
        self, sym: str, tf: str, frame: pd.DataFrame, sig: Any
    ) -> tuple[str, list[dict] | None]:
        """Signature check + inline detect for one job.

        Returns ``("skip", None)`` (unchanged signature), ``("failed", [])``
        (detector raised; signature NOT stored, matching prior semantics),
        or ``("ok", hits)`` (signature stored before conversion). The sink
        is the caller's job, invoked only on ``"ok"``.
        """
        with self._lock:
            prev_sig = self._sigs.get((sym, tf))
        if sig is not None and prev_sig == sig:
            return "skip", None
        try:
            raw_hits = self.detect_fn(frame, tf, sym) or []
        except Exception:
            logger.exception(
                "live detection failed symbol=%s timeframe=%s", sym, tf
            )
            return "failed", []
        with self._lock:
            if sig is not None:
                self._sigs[(sym, tf)] = sig
        return "ok", _enrich_hit_dicts(list(raw_hits), sym, tf)

    def _job_arrays(self, sym: str, tf: str) -> tuple[np.ndarray, np.ndarray] | None:
        """``frame_arrays`` snapshot, derived from ``frame()`` for stub stores."""
        frame_arrays = getattr(self.store, "frame_arrays", None)
        if callable(frame_arrays):
            return frame_arrays(sym, tf)
        frame = self.store.frame(sym, tf)
        if frame is None or len(frame) == 0:
            return None
        values = frame[OHLCV_COLUMNS].to_numpy(dtype=np.float64)
        stamps_ns = _stamps_ns(frame.index)
        return values, stamps_ns

    # --- broken detect-pool recovery -----------------------------------

    def _resolve_executor(self, executor: Any) -> Any:
        """Executor for this dispatch; rebuilds a broken pool when due.

        While the pool is broken a caller-supplied executor is ignored (it
        may be the dead pool re-passed) and only a freshly rebuilt pool is
        trusted. A healthy engine honors an explicit override, else its own.
        """
        if self._pool_broken:
            return self._maybe_rebuild_pool()
        return executor if executor is not None else self.executor

    def _note_broken_pool(self, exc: BaseException, broken: Any = None) -> None:
        """Dispose a pool that died and arm a bounded, backed-off rebuild.

        Called from ``dispatch_jobs`` when ``submit``/``result`` raises
        ``BrokenProcessPool`` for ``broken`` (defaults to the engine's own
        pool). The warning is logged once per episode; the failed chunk still
        falls back to inline detection in the caller. Only the engine-owned
        pool arms a rebuild - a caller-supplied override is just disposed.
        """
        if broken is None:
            broken = self.executor
        owns_broken = broken is self.executor
        if owns_broken:
            self.executor = None
            self._pool_broken = True
        if not self._pool_warned:
            logger.warning(
                "live detect process pool broke (%s); disposing it and "
                "falling back to inline detection until it is rebuilt",
                exc,
            )
            self._pool_warned = True
        if broken is not None:
            try:
                broken.shutdown(wait=False, cancel_futures=True)
            except Exception:
                logger.debug(
                    "live detect pool shutdown after breakage failed",
                    exc_info=True,
                )
        if owns_broken:
            self._arm_pool_rebuild()

    def _arm_pool_rebuild(self) -> None:
        delay = min(
            _POOL_REBUILD_BASE_DELAY * (2 ** self._pool_rebuild_attempts),
            _POOL_REBUILD_MAX_DELAY,
        )
        self._pool_rebuild_at = _monotonic() + delay

    def _maybe_rebuild_pool(self) -> Any:
        """Return a freshly built executor when due, else ``None`` (inline).

        Bounded: at most ``_POOL_REBUILD_MAX_ATTEMPTS`` consecutive failed
        rebuilds, each retried after exponential backoff. A successful
        rebuild resets the state so a later breakage warns/rebuilds again.
        """
        if self.executor_factory is None:
            return None
        if self._pool_rebuild_attempts >= _POOL_REBUILD_MAX_ATTEMPTS:
            return None
        if _monotonic() < self._pool_rebuild_at:
            return None
        attempt = self._pool_rebuild_attempts + 1
        fresh = None
        try:
            fresh = self.executor_factory()
        except Exception:
            logger.exception(
                "live detect pool rebuild failed (attempt %d/%d)",
                attempt,
                _POOL_REBUILD_MAX_ATTEMPTS,
            )
        if fresh is None:
            self._pool_rebuild_attempts = attempt
            self._arm_pool_rebuild()
            if attempt >= _POOL_REBUILD_MAX_ATTEMPTS:
                logger.warning(
                    "live detect pool rebuild failed %d times; staying on "
                    "inline detection for the rest of the process",
                    attempt,
                )
            return None
        self.executor = fresh
        self._pool_broken = False
        self._pool_rebuild_attempts = 0
        self._pool_rebuild_at = 0.0
        self._pool_warned = False
        logger.warning("live detect process pool rebuilt; parallel detection resumed")
        return fresh

    def dispatch_jobs(
        self, job_keys: Any, executor: Any = None, stop_event: Any = None
    ) -> tuple[dict[tuple[str, str], list[dict]], dict[str, int]]:
        """Detect collected ``(symbol, tf)`` jobs; returns ``(results, stats)``.

        ``results`` maps ``(symbol, tf)`` -> hit dicts for jobs actually
        detected (tier-allowed/min_bars/signature gates applied as in the
        inline path; skipped jobs are omitted, detector-failed inline jobs
        map to ``[]``). ``stats`` carries ``batches``/``fallback_batches``
        executor counters (both 0 inline). With no executor this is exactly
        the sequential inline loop. With an executor, jobs are snapshotted
        via ``frame_arrays`` and signature-checked in the parent; every
        32-job chunk is submitted in collection order first
        (``executor.submit(_detect_jobs_batch, batch)`` futures, all in
        flight across workers), then consumed in job order; a failed chunk
        logs and retries inline with ``detect_fn`` without losing the
        others. A ``BrokenProcessPool`` additionally disposes the dead pool
        and arms a bounded, backed-off rebuild for a later dispatch (see
        ``executor_factory``). Signatures are stored only after a successful
        detect, and ``hit_sink`` fires per detected job in job order. Gating/signature/
        sink/stop semantics match the inline path; the detector itself does
        so only for the default ``detect_fn`` - pool chunks always run the
        real ``engine.detect_patterns`` while inline fallback retries use
        the injected ``detect_fn`` (see :func:`_detect_jobs_batch`).

        Cooperative stop: ``stop_event`` (or the engine's) is checked before
        submitting each chunk, before consuming each chunk result, and
        before any inline fallback. When set, dispatch stops and returns
        the partial results collected so far - remaining chunks are never
        submitted and never inline-fallbacked (that fallback loop is what
        would otherwise extend a shutting-down process by a full cycle).
        """
        eff_stop = stop_event if stop_event is not None else self.stop_event
        eff_executor = (
            None if _stop_is_set(eff_stop) else self._resolve_executor(executor)
        )
        results: dict[tuple[str, str], list[dict]] = {}
        stats = {"batches": 0, "fallback_batches": 0}
        jobs = [(str(s), str(t)) for s, t in (job_keys or [])]
        if eff_executor is None:
            for sym, tf in jobs:
                if _stop_is_set(eff_stop):
                    break
                frame = self.store.frame(sym, tf)
                if frame is None or len(frame) < _min_bars(tf):
                    continue
                sig = self._signature_for(frame, tf)
                status, hits = self._run_detect_inline(sym, tf, frame, sig)
                if status == "skip":
                    continue
                results[(sym, tf)] = hits or []
                if status == "ok":
                    self._emit_sink(hits or [], sym, tf)
            return results, stats

        prepared: list[tuple[str, str, np.ndarray, np.ndarray, Any]] = []
        for sym, tf in jobs:
            arrays = self._job_arrays(sym, tf)
            if arrays is None:
                continue
            values, stamps_ns = arrays
            if len(values) < _min_bars(tf):
                continue
            if self.signature_fn is not None:
                sig = self._signature_for(_frame_from_arrays(values, stamps_ns), tf)
            else:
                sig = _sig_from_arrays(values, stamps_ns, tf)
            with self._lock:
                prev_sig = self._sigs.get((sym, tf))
            if sig is not None and prev_sig == sig:
                continue
            prepared.append((sym, tf, values, stamps_ns, sig))

        # Submit every chunk first so all pool workers stay busy (submitting
        # and blocking per chunk would serialize the pool to one worker),
        # then consume futures in job order. A failed chunk falls back
        # inline without losing the others.
        pending: list[tuple[list, Any]] = []
        for start in range(0, len(prepared), _EXECUTOR_CHUNK):
            if _stop_is_set(eff_stop):
                break
            chunk = prepared[start : start + _EXECUTOR_CHUNK]
            stats["batches"] += 1
            batch = [(s, t, v, st) for (s, t, v, st, _sg) in chunk]
            try:
                future = eff_executor.submit(_detect_jobs_batch, batch)
            except Exception as exc:
                if _is_broken_pool_error(exc):
                    self._note_broken_pool(exc, eff_executor)
                logger.exception(
                    "live executor submit failed (%d jobs); "
                    "chunk will fall back to inline detection",
                    len(chunk),
                )
                future = None
            pending.append((chunk, future))

        for chunk_idx, (chunk, future) in enumerate(pending):
            # Stop takes effect between chunks: an already-submitted chunk
            # that completes is still processed/sinked, later chunks are not
            # consumed (and never inline-fallbacked) once stopping.
            if chunk_idx > 0 and _stop_is_set(eff_stop):
                break
            batch_out = None
            if future is not None:
                try:
                    batch_out = future.result()
                except Exception as exc:
                    if _is_broken_pool_error(exc):
                        self._note_broken_pool(exc, eff_executor)
                    logger.exception(
                        "live executor batch failed (%d jobs); "
                        "falling back to inline detection for this batch",
                        len(chunk),
                    )
            if batch_out is None:
                # Never inline-fallback while stopping: that loop is what
                # would keep a shutting-down process busy for a full cycle.
                if _stop_is_set(eff_stop):
                    break
                stats["fallback_batches"] += 1
                for s, t, v, st, sg in chunk:
                    status, hits = self._run_detect_inline(
                        s, t, _frame_from_arrays(v, st), sg
                    )
                    if status == "skip":
                        continue
                    results[(s, t)] = hits or []
                    if status == "ok":
                        self._emit_sink(hits or [], s, t)
                continue
            sig_by_key = {(s, t): sg for (s, t, _v, _st, sg) in chunk}
            for s, t, hits in batch_out:
                sg = sig_by_key.get((s, t))
                with self._lock:
                    if sg is not None:
                        self._sigs[(s, t)] = sg
                enriched = _enrich_hit_dicts(list(hits or []), s, t)
                results[(s, t)] = enriched
                self._emit_sink(enriched, s, t)
        return results, stats

    def on_closed_1m(
        self, symbol: str, ts: Any, ohlc: dict
    ) -> dict[str, list[dict]]:
        """Append one closed 1m bar and detect on every TF it closes.

        Returns ``{tf: [hit dicts]}`` for the TFs that were actually detected
        (tier-allowed, at/above ``min_bars``, signature changed). TFs skipped
        for any of those reasons are omitted. Unknown symbols (not in
        ``tiers``) still update the store's 1m ring but run no detection.
        Behaviour is unchanged when no executor is configured; with one, the
        closed TFs dispatch through :meth:`dispatch_jobs` instead.
        """
        sym = _norm_symbol(symbol) or str(symbol)
        closed_tfs = self.collect_closed(symbol, ts, ohlc)
        if not closed_tfs:
            return {}
        results, _stats = self.dispatch_jobs(
            [(sym, tf) for tf in closed_tfs], self.executor
        )
        return {tf: hits for (_s, tf), hits in results.items()}


def poll_i1_once(
    engine: LiveEngine,
    symbols: Any,
    fetch_i1: Callable,
    seen_prev_ts: dict,
    now_fn: Callable | None = None,
    executor: Any = None,
    stop_event: Any = None,
) -> dict[str, Any]:
    """Run one 1m poll tick: fetch live/prev bars and feed new prev bars down.

    ``fetch_i1(symbols)`` returns ``{sym: {"live": Bar|None, "prev": Bar|None}}``
    (any callable with that shape works; ``market_data.fetch_ohlc_batch_i1``
    is the production one). ``seen_prev_ts`` is the caller's watermark dict
    (symbol -> last ``prev`` ts appended), updated in place. ``now_fn()``
    (default :func:`_now_ist`) supplies the IST clock for the stale guard.
    ``executor`` (optional, overrides ``engine.executor``) enables the
    two-phase append/detect split: phase 1 appends every symbol's prev bar
    and advances watermarks, collecting closed-TF jobs in tier order;
    phase 2 dispatches them (inline when no executor, else chunked through
    ``executor.submit(_detect_jobs_batch, batch)`` futures with inline
    fallback per failed batch, counted in ``executor_fallback_batches``).
    Engines
    without the split API fall back to the legacy per-symbol inline loop.

    ``stop_event`` (optional, overrides ``engine.stop_event``; duck-typed
    ``.is_set()``) cooperatively stops the tick for pool shutdown: checked
    between symbols in phase 1 (unappended symbols' watermarks stay
    untouched; already-appended ones keep their advanced watermark - a
    partial cycle) and handed to phase-2 dispatch, which then submits
    nothing further and never inline-fallbacks. ``stats["stopped"]``
    reports whether a stop was observed this tick.

    Per symbol: a ``None`` prev bar or a ts at/before the watermark is
    skipped; a ts more than 1 minute past the watermark counts one gap (the
    bar is still appended). A stale prev bar - not in today's IST session,
    before today's 09:15 IST open, more than 2 minutes in the future, or
    more than 10 minutes old - is skipped without advancing the watermark
    and counted under ``stale`` (after a restart the watermark is empty and
    the feed returns yesterday's last prev as-is; appending it would let the
    session-end finalizer overwrite seeded official bars with a 1-minute
    aggregate). The 10-minute age window is generous vs the 60s poll
    cadence (a fresh prev is ~1-2 minutes old; even a long detection cycle
    between polls stays far inside it), so only genuinely stale bars trip it.
    This poll-level guard suffices because poll ingestion is the only live
    feed into the store (seeding goes through ``RingStore.seed``).

    A ``fetch_i1`` exception yields ``errors == 1`` and an otherwise zeroed
    stats dict - this function never raises for fetch failures. Per-symbol
    engine failures count as errors and leave the watermark untouched so the
    bar is retried next tick.
    """
    stats = {
        "polled": 0,
        "appended": 0,
        "gaps": 0,
        "detections": 0,
        "errors": 0,
        "stale": 0,
        "executor_fallback_batches": 0,
        "stopped": False,
    }
    eff_stop = stop_event if stop_event is not None else getattr(engine, "stop_event", None)
    requested = list(symbols) if symbols is not None else []
    stats["polled"] = len(requested)
    if seen_prev_ts is None:
        seen_prev_ts = {}
    try:
        data = fetch_i1(requested)
    except Exception:
        logger.exception("poll_i1_once: fetch_i1 failed")
        stats["errors"] = 1
        stats["stopped"] = _stop_is_set(eff_stop)
        return stats
    if not isinstance(data, dict):
        data = {}

    # Resolve "now" once per tick for the stale-prev guard. Any failure
    # disables the guard (fail-open) rather than breaking the poll loop.
    now_ts: pd.Timestamp | None = None
    today_open_ts: pd.Timestamp | None = None
    today_ist_date = None
    try:
        now_converted = pd.Timestamp((now_fn or _now_ist)())
        if now_converted.tzinfo is None:
            now_converted = now_converted.tz_localize(IST)
        now_ist = now_converted.tz_convert(IST)
        now_ts = now_converted.tz_convert("UTC")
        today_ist_date = now_ist.date()
        today_open_ts = pd.Timestamp(
            datetime(
                today_ist_date.year, today_ist_date.month, today_ist_date.day,
                9, 15, tzinfo=IST,
            )
        ).tz_convert("UTC")
    except Exception:
        logger.warning(
            "poll_i1_once: now_fn failed; stale-prev guard disabled",
            exc_info=True,
        )
        now_ts = None

    # Append/detect split capability (real LiveEngine has it; duck-typed
    # engines without it keep the legacy per-symbol inline path below).
    collect_fn = getattr(engine, "collect_closed", None)
    dispatch_fn = getattr(engine, "dispatch_jobs", None)
    split_ok = callable(collect_fn) and callable(dispatch_fn)
    collected_jobs: list[tuple[str, str]] = []

    for raw_symbol in requested:
        if _stop_is_set(eff_stop):
            stats["stopped"] = True
            break
        sym = _norm_symbol(raw_symbol)
        if not sym:
            continue
        entry = data.get(raw_symbol)
        if entry is None:
            entry = data.get(sym)
        if not isinstance(entry, dict):
            continue
        prev = entry.get("prev")
        if prev is None:
            continue
        try:
            ts = _to_utc_ts(prev["ts"])
        except Exception:
            logger.warning(
                "poll_i1_once: unreadable prev ts symbol=%s", sym, exc_info=True
            )
            stats["errors"] += 1
            continue

        if now_ts is not None and today_open_ts is not None:
            if (
                ts.tz_convert(IST).date() != today_ist_date
                or ts < today_open_ts
                or ts > now_ts + pd.Timedelta(minutes=2)
                or ts < now_ts - pd.Timedelta(minutes=10)
            ):
                stats["stale"] += 1
                continue

        seen_raw = seen_prev_ts.get(sym)
        if seen_raw is None and raw_symbol in seen_prev_ts:
            seen_raw = seen_prev_ts.get(raw_symbol)
        if seen_raw is not None:
            try:
                seen_ts = _to_utc_ts(seen_raw)
            except Exception:
                seen_ts = None
            if seen_ts is not None:
                if ts <= seen_ts:
                    continue
                if ts - seen_ts > pd.Timedelta(minutes=1):
                    stats["gaps"] += 1

        ohlc = {
            "open": prev["open"],
            "high": prev["high"],
            "low": prev["low"],
            "close": prev["close"],
            "volume": prev.get("volume", 0.0),
        }
        if split_ok:
            try:
                closed_tfs = collect_fn(sym, ts, ohlc)
            except Exception:
                logger.exception(
                    "poll_i1_once: collect_closed failed symbol=%s", sym
                )
                stats["errors"] += 1
                continue
            stats["appended"] += 1
            seen_prev_ts[sym] = ts
            for tf in closed_tfs or []:
                collected_jobs.append((sym, tf))
            continue
        try:
            result = engine.on_closed_1m(sym, ts, ohlc)
        except Exception:
            logger.exception(
                "poll_i1_once: on_closed_1m failed symbol=%s", sym
            )
            stats["errors"] += 1
            continue
        stats["appended"] += 1
        if isinstance(result, dict):
            stats["detections"] += sum(
                len(v) for v in result.values() if v is not None
            )
        seen_prev_ts[sym] = ts

    if split_ok and collected_jobs:
        eff_executor = (
            executor if executor is not None else getattr(engine, "executor", None)
        )
        try:
            results, dispatch_stats = dispatch_fn(
                collected_jobs, eff_executor, stop_event=eff_stop
            )
        except Exception:
            logger.exception(
                "poll_i1_once: dispatch_jobs failed; "
                "detections dropped for this tick"
            )
            stats["errors"] += 1
            stats["stopped"] = _stop_is_set(eff_stop)
            return stats
        stats["stopped"] = _stop_is_set(eff_stop)
        if isinstance(dispatch_stats, dict):
            stats["executor_fallback_batches"] += int(
                dispatch_stats.get("fallback_batches") or 0
            )
        if isinstance(results, dict):
            stats["detections"] += sum(
                len(v) for v in results.values() if v is not None
            )
    return stats


# --- Seed cache probe -------------------------------------------------------
# Candle caches on disk a seed can reuse before spending an Upstox call:
#
# * ``chart_patterns.candles`` - the persistent per (symbol, timeframe) pickle
#   cache under ``experiments/data/pattern_cache/candles/{tf}/``
#   (``{SYMBOL}[.{variant}].v{CACHE_VERSION}.pkl`` + ``.meta``). The live-edge
#   (no as-of date) entries are exactly the ones ``fetch_for_timeframe``
#   itself serves.
# * trading/replay caches (``trading/replay/datasources.py`` daily/1m memos,
#   the options-paper replay cache) - process-local only; nothing persists
#   across a restart for the seeder to read.
# * the live JSONL bar log (``bars-YYYYMMDD.jsonl``) - 1m bars of this or the
#   previous run only, not per-TF history, and rarely >= min_bars.
#
# So the candle disk cache is the one source this probe reads.

_SEED_CACHE_LB_RE = re.compile(r"^lb(\d+)(?:\.|$)")


def _candle_cache_module():
    """Import the candle-cache module lazily (None when unavailable)."""
    try:  # package-relative import (chart_patterns.live)
        from . import candles as _candles  # type: ignore
    except Exception:  # pragma: no cover - direct module load fallback
        try:
            from chart_patterns import candles as _candles  # type: ignore
        except Exception:
            return None
    return _candles


def _cache_variant_rank(variant: str) -> tuple:
    """Sort key for a cache variant: default first, then widest ``lbN``."""
    if not variant:
        return (0, 0)
    match = _SEED_CACHE_LB_RE.match(variant)
    if match:
        return (1, -int(match.group(1)))
    return (2, 0)


def _is_dated_cache_variant(variant: str) -> bool:
    """True when a variant segment is an as-of date (historical namespace)."""
    return any(
        len(part) == 10
        and part[4] == "-"
        and part[7] == "-"
        and part[:4].isdigit()
        and part[5:7].isdigit()
        and part[8:].isdigit()
        for part in variant.split(".")
    )


def candle_cache_paths(symbol: str, tf: str, candles_mod=None) -> list[Path]:
    """Today-path candle cache pickles for ``(symbol, tf)``, widest first.

    Only the live-edge namespace is listed: entries namespaced by an as-of
    date are historical windows and never stand in for today's frame. The
    default entry (the timeframe's full window) comes first, then lookback
    variants by descending ``lbN``, then window/time variants. A missing or
    unreadable cache directory is just an empty list - never raises.
    """
    mod = candles_mod if candles_mod is not None else _candle_cache_module()
    if mod is None:
        return []
    try:
        tf_id = mod._canonical_timeframe(tf)
        tf_dir = Path(mod.CACHE_DIR) / str(tf_id)
        stem = mod._cache_symbol_stem(symbol)
        suffix = f".v{int(mod.CACHE_VERSION)}.pkl"
    except Exception:
        return []
    ranked: list[tuple[tuple, Path]] = []
    try:
        default_path = mod._cache_path(tf_id, symbol)
        if default_path.exists():
            ranked.append(((0, 0), default_path))
        children = list(tf_dir.glob(f"{stem}*.{suffix.lstrip('.')}"))
    except OSError:
        children = []
    except Exception:
        return [path for _rank, path in ranked]
    for path in children:
        name = path.name
        if not name.endswith(suffix):
            continue
        head = name[: -len(suffix)]
        if head == stem:
            variant = ""
        elif head.startswith(stem + "."):
            variant = head[len(stem) + 1 :]
        else:
            continue
        if _is_dated_cache_variant(variant):
            continue
        rank = _cache_variant_rank(variant)
        if rank == (0, 0):
            continue  # default_path already ranked first
        ranked.append((rank, path))
    ranked.sort(key=lambda item: item[0])
    return [path for _rank, path in ranked]


def _read_cache_frame(path: Path, tf: str, candles_mod, *, fresh: bool):
    """One cache read through the candles module's own reader; None on error."""
    try:
        return candles_mod._read_cached(path, bool(fresh), is_daily=(tf == "1D"))
    except Exception:
        return None


def _seed_session_guard() -> tuple[bool, date | None]:
    """Return ``(market_open, current IST day)`` for intraday seed validation.

    A clock failure disables the guard to preserve the legacy seed path. A
    market-calendar failure fails closed (guard enabled), matching the candle
    cache reader: uncertain market status must not reintroduce stale live rings.
    """
    try:
        now = pd.Timestamp(_now_ist())
        if now.tzinfo is None:
            now = now.tz_localize(IST)
        else:
            now = now.tz_convert(IST)
    except Exception:
        logger.warning("seed session guard: clock unavailable; guard disabled")
        return False, None
    try:
        from trading import utils as trading_utils

        market_open = bool(trading_utils.is_market_open(now.to_pydatetime()))
    except Exception:
        market_open = True
    return market_open, now.date()


def _seed_frame_has_current_tail(
    df: Any, tf: str, guard: tuple[bool, date | None]
) -> bool:
    """Whether ``df`` is eligible as a live seed under ``guard``.

    Outside market hours historical frames keep the legacy fallback behavior.
    During market hours an intraday (5m/15m/1h) last bar must belong to the
    current IST session day; naive bar indexes follow :meth:`RingStore.seed`
    and are read as UTC. Daily seeds are exempt: their last completed-session
    bar is expected during market hours before live session bars evolve them.
    Empty frames are left to the caller's existing empty-frame handling.
    """
    if tf not in _INTRADAY_SEED_TFS:
        return True
    market_open, session_day = guard
    if not market_open or session_day is None:
        return True
    try:
        index = pd.DatetimeIndex(df.index)
        if not len(index):
            return True
        last = index[-1]
        if pd.isna(last):
            return False
        if last.tzinfo is None:
            last = last.tz_localize("UTC")
        return last.tz_convert(IST).date() == session_day
    except Exception:
        return False


def seed_frame_from_cache(
    symbol: str,
    tf: str,
    *,
    candles_mod=None,
    min_bars: int = 0,
    _session_guard: tuple[bool, date | None] | None = None,
) -> pd.DataFrame | None:
    """Longest candle frame already on disk for ``(symbol, tf)``, or None.

    Reads the live-edge cache entries from :func:`candle_cache_paths` through
    the candles module's reader, so the normal freshness contract applies
    first (meta session pin / intraday TTL). During market hours every
    intraday (5m/15m/1h) candidate must also end on the current IST session
    day; older frames are rejected even when their metadata/TTL still looks
    fresh. Daily candidates may end on the last completed session. Outside
    market hours a stale-but-readable entry remains a last resort, with a
    warning. Returns None when the cache has nothing usable; callers then fall
    back to a single upstream fetch (or defer in cache-only mode). Never raises.
    """
    mod = candles_mod if candles_mod is not None else _candle_cache_module()
    if mod is None:
        return None
    try:
        paths = candle_cache_paths(symbol, tf, mod)
    except Exception:
        return None
    guard = _session_guard or _seed_session_guard()
    threshold = max(1, int(min_bars or 0))
    best_fresh = None
    rejected_stale = False
    for path in paths:
        df = _read_cache_frame(path, tf, mod, fresh=True)
        if df is None or getattr(df, "empty", True):
            continue
        if not _seed_frame_has_current_tail(df, tf, guard):
            rejected_stale = True
            continue
        if best_fresh is None or len(df) > len(best_fresh):
            best_fresh = df
        if len(best_fresh) >= _SEED_ROWS:
            return best_fresh
    if best_fresh is not None and len(best_fresh) >= threshold:
        return best_fresh
    best_stale = None
    for path in paths:
        df = _read_cache_frame(path, tf, mod, fresh=False)
        if df is None or getattr(df, "empty", True):
            continue
        if not _seed_frame_has_current_tail(df, tf, guard):
            rejected_stale = True
            continue
        if best_stale is None or len(df) > len(best_stale):
            best_stale = df
    if best_stale is not None and len(best_stale) >= threshold:
        logger.warning(
            "seed_from_cache using stale candle cache symbol=%s timeframe=%s "
            "bars=%d",
            symbol,
            tf,
            len(best_stale),
        )
        return best_stale
    if rejected_stale and best_fresh is None and best_stale is None:
        logger.warning(
            "seed_from_cache rejected non-current intraday candle cache "
            "symbol=%s timeframe=%s",
            symbol,
            tf,
        )
    return best_fresh if best_fresh is not None else best_stale


def _bump_seed_stat(stats: dict | None, key: str) -> None:
    """Increment ``stats[key]`` when a stats out-param was passed (never raises)."""
    if stats is None:
        return
    try:
        stats[key] = int(stats.get(key, 0) or 0) + 1
    except Exception:
        pass


def seed_from_fetch(
    store: RingStore,
    symbol: str,
    tfs: Any,
    fetch_for_timeframe_fn: Callable,
    bars: int | None = None,
    cache_fn: Callable | None = None,
    stats: dict | None = None,
    cache_only: bool = False,
) -> bool:
    """Warm ``store`` for ``symbol`` from cache first, then a historical fetch.

    Per TF, the already-cached frame is used when the candle disk cache holds
    one that meets the TF's ``min_bars`` (:func:`seed_frame_from_cache`) -
    zero upstream calls. Only a cache miss calls
    ``fetch_for_timeframe_fn(symbol, tf, lookback_bars=...)`` exactly once
    (matching the ``candles.fetch_for_timeframe`` signature); the fetched
    frame is then seeded into the ring store (and, for the real fetcher,
    written back to the disk cache by that fetch). ``bars=None`` (default;
    the wiring passes ``bars=None``) uses the per-TF
    :data:`SEED_BARS_BY_TF` lookbacks, which are authoritative; an explicit
    ``int`` overrides every TF uniformly. ``cache_fn(symbol, tf)`` overrides
    the cache probe (tests inject a fake or a ``None``-returning one).

    ``stats`` (optional mutable dict) is filled with per-TF ``cached`` and
    ``fetched`` counts: ``cached`` when the frame came from the cache probe
    (no upstream call), ``fetched`` when the upstream fetcher was called -
    including when it raised or returned nothing, so callers can charge a
    budget for every attempt. The seed pass charges only ``fetched`` to the
    api slice, which lets a warm restart rebuild rings from the persisted
    candle cache without consuming the fetch budget.

    ``cache_only`` (default False) never calls the upstream fetcher: a TF
    whose frame is not in the candle cache is counted as ``deferred`` in
    ``stats`` and left for a later call. The seed pass uses it once the api
    slice is exhausted, so cache-only recovery still walks the queue while
    upstream-needed symbols wait for budget. During market hours an intraday
    (5m/15m/1h) cache or fetched frame whose last bar is outside the current
    IST session day is rejected before ``store.seed``: stale cache entries are
    cache misses (fetched, or ``deferred`` in cache-only mode), and stale fetch
    results are skipped. Same-session intraday cache frames still recover
    without upstream. Daily seeds are exempt and may use the last completed
    session's bars during market hours before live session bars evolve them.

    Frames below the TF's ``min_bars`` are NOT seeded (a today-only fallback
    frame would poison the store and wedge the caller's retry-skip);
    60..299-bar frames seed with a warning. A failure (exception,
    ``None``/empty frame, seed error) for one TF is logged and never aborts
    the others. Returns ``True`` when at least one TF was seeded.
    """
    seeded_any = False
    session_guard = _seed_session_guard()
    for tf in list(tfs or []):
        use_bars = bars if bars is not None else SEED_BARS_BY_TF.get(tf, _SEED_ROWS)
        min_bars = _min_bars(tf)
        df = None
        if cache_fn is not None:
            try:
                df = cache_fn(symbol, tf)
            except Exception:
                df = None
        else:
            df = seed_frame_from_cache(
                symbol, tf, min_bars=min_bars, _session_guard=session_guard
            )
        from_cache = (
            isinstance(df, pd.DataFrame) and not df.empty and len(df) >= min_bars
        )
        if from_cache and not _seed_frame_has_current_tail(
            df, tf, session_guard
        ):
            # Injected cache probes bypass seed_frame_from_cache's candidate
            # filtering. Treat their stale intraday frames as misses too.
            logger.warning(
                "seed_from_fetch rejected non-current intraday cache frame "
                "symbol=%s timeframe=%s",
                symbol,
                tf,
            )
            df = None
            from_cache = False
        if not from_cache:
            if cache_only:
                # No upstream call allowed: leave the TF for a pass with budget.
                _bump_seed_stat(stats, "deferred")
                continue
            try:
                df = fetch_for_timeframe_fn(symbol, tf, lookback_bars=use_bars)
            except Exception:
                logger.warning(
                    "seed_from_fetch failed symbol=%s timeframe=%s",
                    symbol,
                    tf,
                    exc_info=True,
                )
                _bump_seed_stat(stats, "fetched")
                continue
            _bump_seed_stat(stats, "fetched")
        else:
            _bump_seed_stat(stats, "cached")
        if df is None or (isinstance(df, pd.DataFrame) and df.empty):
            continue
        if not _seed_frame_has_current_tail(df, tf, session_guard):
            logger.warning(
                "seed_from_fetch skipped non-current intraday seed frame "
                "symbol=%s timeframe=%s",
                symbol,
                tf,
            )
            continue
        n_bars = len(df)
        if n_bars < min_bars:
            logger.error(
                "seed_from_fetch skipped symbol=%s timeframe=%s: "
                "%d bars below min_bars=%d (not seeded)",
                symbol,
                tf,
                n_bars,
                min_bars,
            )
            continue
        if n_bars < _SEED_ROWS:
            logger.warning(
                "seed_from_fetch seeded short frame symbol=%s timeframe=%s: "
                "%d bars (< %d)",
                symbol,
                tf,
                n_bars,
                _SEED_ROWS,
            )
        try:
            store.seed(symbol, tf, df)
            seeded_any = True
        except Exception:
            logger.warning(
                "seed_from_fetch seed failed symbol=%s timeframe=%s",
                symbol,
                tf,
                exc_info=True,
            )
            continue
    return seeded_any
