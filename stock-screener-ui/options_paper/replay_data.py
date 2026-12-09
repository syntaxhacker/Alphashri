"""Chain-at-time-T providers for multi-day option replay.

Three ordered sources expose one read-only interface: DB minute snapshots,
recorded 10-second chain files and (feature-flagged) Upstox active-contract
history. No source invents a price. A quote is the latest observation at or
before the requested timestamp; a leg without a print is simply absent from
``ChainQuote.premiums``, and ``premium_series`` marks it ``priced=False`` while
carrying the last known premium.

Timestamps in the DB are **naive IST**; file rows are ISO strings of the same
wall clock. Both are normalised to IST-aware datetimes at the boundary.
"""

from __future__ import annotations

import asyncio
import json
import math
import os
import re
import threading
from bisect import bisect_left, bisect_right
from collections import OrderedDict
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from itertools import islice
from pathlib import Path
from typing import Callable, NamedTuple, Optional, Protocol, Sequence

import config

IST = config.IST

#: Network history is opt-in. Nothing below reaches Upstox unless the operator
#: sets this explicitly; local snapshots and recorded files are the default.
UPSTOX_HISTORY_FLAG = "OPTIONS_PAPER_UPSTOX_HISTORY"


def upstox_history_enabled() -> bool:
    """True only when the operator explicitly opts into Upstox history reads."""
    return os.getenv(UPSTOX_HISTORY_FLAG, "").strip().lower() in {"1", "true", "yes", "on"}


#: Hard caps. Replay is precomputed, so every read must be bounded in rows and
#: in wall-clock span; nothing here may grow with an unbounded upstream feed.
MAX_WINDOW = timedelta(days=62)
MAX_ROWS = 5000
_FILE_LOOKBACK_DAYS = 5
_SNAPSHOT_LOOKBACK = timedelta(days=5)

#: Parsed chain-file rows shared across every ``FileChainProvider`` instance,
#: keyed by (resolved path, mtime_ns, size). One replay build reads the same
#: day file many times (per-leg series + candles, per-frame spot lookups via
#: composite ``chain_at``); without this, each call re-parses the whole JSONL
#: (~0.4s per real recorded day) and that dominated ``build_replay``. The key
#: invalidates on any rewrite/append (the recorder growing today's file
#: changes size), entries are LRU-bounded, and parsed rows are treated as
#: read-only by every caller (``_read`` hands out a shallow list copy).
_FILE_ROWS_CACHE_MAX = 8
_FILE_ROWS_CACHE: "OrderedDict[tuple[str, int, int], list[dict]]" = OrderedDict()
_FILE_ROWS_CACHE_LOCK = threading.Lock()


def _clear_file_rows_cache() -> None:
    """Drop every cached parsed chain file (test isolation hook)."""
    with _FILE_ROWS_CACHE_LOCK:
        _FILE_ROWS_CACHE.clear()


# ---------------------------------------------------------------------------
# Public types
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class ChainQuote:
    """One chain observation at time ``t`` (IST-aware)."""

    t: datetime
    spot: float
    expiry: str
    ladder: tuple[float, ...]
    premiums: dict[tuple[float, str], float]
    source: str
    gaps: int


class ChainProvider(Protocol):
    def chain_at(self, underlying: str, expiry: str,
                 ts: datetime) -> Optional[ChainQuote]:
        """Latest chain at or before ``ts``, or ``None`` when unavailable."""
        ...

    def premium_series(
        self, underlying: str, expiry: str, strike: float, opt: str,
        from_ts: datetime, to_ts: datetime,
    ) -> list[tuple[datetime, float, bool]]:
        """``(t, premium, priced)`` observations; ``priced=False`` carries last."""
        ...

    def premium_candles(
        self, underlying: str, expiry: str, strike: float, opt: str,
        from_ts: datetime, to_ts: datetime, interval_min: int = 5,
    ) -> list[dict]:
        """``interval_min``-sized OHLC candles for one leg over ``[from_ts, to_ts]``.

        Default aggregates the priced series into real bars; sources that
        already expose OHLC themselves override.
        """
        return _bars_from_series(
            self.premium_series(underlying, expiry, strike, opt, from_ts, to_ts),
            interval_min,
        )


_UNDERLYING_RE = re.compile(r"^[A-Z0-9][A-Z0-9.&-]{0,29}$")


def safe_underlying(underlying: str) -> str:
    """Validate an underlying before it becomes a filesystem path component."""
    symbol = str(underlying or "").strip().upper()
    if not _UNDERLYING_RE.fullmatch(symbol) or ".." in symbol:
        raise ValueError(f"invalid underlying {underlying!r}")
    return symbol


def _ist(ts: datetime) -> datetime:
    """Attach IST to a naive timestamp; convert an aware one to IST."""
    if ts.tzinfo is None:
        return ts.replace(tzinfo=IST)
    return ts.astimezone(IST)


def _finite(value) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    return out if math.isfinite(out) else None


def _clamp_window(from_ts: datetime, to_ts: datetime) -> tuple[datetime, datetime]:
    lo, hi = _ist(from_ts), _ist(to_ts)
    return max(lo, hi - MAX_WINDOW), hi


def _carry_series(observations: Sequence[tuple[datetime, Optional[float]]]
                  ) -> list[tuple[datetime, float, bool]]:
    """Deduplicate by minute and carry the last real print forward.

    A missing LTP is reported as ``(t, last, False)`` — never dropped (dropping
    would silently compress the timeline) and never filled with a guessed
    value. The engine uses the flag to surface coverage gaps.
    """
    by_minute: dict[datetime, Optional[float]] = {}
    for ts, premium in observations:
        by_minute[ts.replace(second=0, microsecond=0)] = premium
    out: list[tuple[datetime, float, bool]] = []
    last = 0.0
    for ts in sorted(by_minute):
        px = _finite(by_minute[ts])
        if px is not None and px > 0:
            last = px
            out.append((ts, last, True))
        else:
            out.append((ts, last, False))
    return out


def _replayable_marks(marks: dict[datetime, bool]) -> bool:
    """True when the engine has a fill bar and a priced mark after it."""
    timestamps = sorted(marks)
    if len(timestamps) < 3:
        return False
    return bool(marks[timestamps[1]]) and any(
        marks[ts] for ts in timestamps[2:]
    )


def _quote(ts, spot, expiry, ladder, premiums, source, gaps) -> ChainQuote:
    return ChainQuote(t=_ist(ts), spot=float(spot or 0.0), expiry=str(expiry),
                      ladder=tuple(sorted(set(float(k) for k in ladder))),
                      premiums=dict(premiums), source=source, gaps=int(gaps))


# ---------------------------------------------------------------------------
# Leg candles: interval-bucketed OHLC from real prints only
# ---------------------------------------------------------------------------
_CANDLE_INTERVAL_MIN = 5


def _candle_bucket_start(ts, interval_min: int = _CANDLE_INTERVAL_MIN) -> datetime:
    """Floor an IST timestamp into its ``interval_min`` window start."""
    t = _ist(ts).replace(second=0, microsecond=0)
    return t - timedelta(minutes=t.minute % interval_min)


def _bucket_bars(bars: Sequence[tuple], interval_min: int = _CANDLE_INTERVAL_MIN) -> list[dict]:
    """Bucket real ``(t, o, h, l, c)`` bars into OHLC candles.

    Grouping is by the floored ``interval_min`` bucket start, but the emitted
    ``t`` is the first print in the bucket (the chronologically earliest bar
    fed into it), never the floored start at which no print may exist.
    ``open`` is the first bar's open of the window, ``high``/``low`` the window
    extremes and ``close`` the last bar's close; windows without a bar are
    skipped, never fabricated.
    """
    buckets: dict[datetime, dict] = {}
    for t, o, h, l, c in sorted(bars, key=lambda bar: bar[0]):
        start = _candle_bucket_start(t, interval_min)
        bucket = buckets.get(start)
        if bucket is None:
            buckets[start] = {"t": _ist(t), "o": o, "h": h, "l": l, "c": c}
            continue
        bucket["h"] = max(bucket["h"], h)
        bucket["l"] = min(bucket["l"], l)
        bucket["c"] = c
    return [buckets[start] for start in sorted(buckets)]


def _candle_from_row(row) -> Optional[tuple]:
    """Normalise one provider row into a real ``(t, o, h, l, c)`` bar.

    A bare ``(t, ltp)`` print becomes a single-print bar (open == high == low ==
    close); a row that already carries OHLC (mapping or wire-style sequence) keeps
    its wicks. Anything unusable returns ``None`` — no invented prints.
    """
    if isinstance(row, dict):
        raw_t = row.get("t")
        ts = _row_ts({"t": raw_t}) if raw_t is not None else None
        values = [_finite(row.get(k)) for k in ("o", "h", "l", "c")]
        if ts is None or any(v is None for v in values):
            return None
        o, h, l, c = (float(v) for v in values)
        if not all(v > 0 for v in (o, h, l, c)):
            return None
        return (ts, o, h, l, c)
    if isinstance(row, (list, tuple)):
        if len(row) >= 5:
            try:
                ts = _ist(datetime.fromisoformat(str(row[0])))
                o, h, l, c = (float(row[i]) for i in range(1, 5))
            except (TypeError, ValueError):
                return None
            if not all(math.isfinite(v) and v > 0 for v in (o, h, l, c)):
                return None
            return (ts, o, h, l, c)
        if len(row) == 2:
            px = _finite(row[1])
            if px is None or px <= 0:
                return None
            return (_ist(row[0]), float(px), float(px), float(px), float(px))
    return None


def _bars_from_candles(rows) -> list[tuple]:
    bars = []
    for row in rows or []:
        bar = _candle_from_row(row)
        if bar is not None:
            bars.append(bar)
    return bars


def _bars_from_series(observations: Sequence[tuple],
                     interval_min: int = _CANDLE_INTERVAL_MIN) -> list[dict]:
    """Turn a ``(t, premium, priced)`` series into bucketed real OHLC candles.

    Only ``priced`` observations with a positive finite premium become bars; an
    unpriced (gap) print never opens, inflates or closes a candle.
    """
    bars = []
    for ts, premium, priced in observations or []:
        if not priced:
            continue
        px = _finite(premium)
        if px is None or px <= 0:
            continue
        bars.append((_ist(ts), float(px), float(px), float(px), float(px)))
    return _bucket_bars(bars, interval_min)


# ---------------------------------------------------------------------------
# 1. DB snapshots
# ---------------------------------------------------------------------------
class _SnapRow(NamedTuple):
    """One snapshot row parsed while its session was still open."""

    ts: datetime
    strike: Optional[float]
    side: str
    ltp: Optional[float]
    spot: Optional[float]


class SnapshotChainProvider:
    """Reads ``OptionChainSnapshot`` rows; injectable session factory.

    Rows are loaded once per (underlying, expiry, calendar day) into plain
    tuples and cached on this instance. A replay build asks for the same
    day's rows per leg (series + candles) and per frame (spot ``chain_at``);
    without the cache each ask was a fresh SQL query materialising up to
    ``MAX_ROWS`` ORM objects and rescanning them in Python. The cache is
    deliberately instance-scoped: ``make_provider`` builds a fresh provider
    per request, so the instance lifetime is the freshness boundary — a
    long-lived provider would serve the day slices it first loaded.
    """

    source = "snapshot"
    _CACHE_MAX_DAYS = 64

    def __init__(self, session_factory=None):
        self._session_factory = session_factory
        self._day_cache: "OrderedDict[tuple[str, str, date], tuple[_SnapRow, ...]]" = (
            OrderedDict()
        )
        self._day_cache_lock = threading.Lock()

    def _session(self):
        factory = self._session_factory
        if factory is None:
            from db.database import SessionLocal as factory  # lazy: no import at load
        return factory()

    def _ordered_query(self, session, underlying=None, expiry=None,
                       lo=None, hi=None):
        # Narrow in SQL *before* LIMIT: an oldest-first global cap silently
        # hides the requested window in an append-only snapshots table.
        # Python below stays the source of truth so a lightweight fake
        # session can still be injected in tests.
        model = _snapshot_model()
        query = session.query(model)
        if underlying is not None:
            query = query.filter(model.underlying == underlying)
        if expiry is not None:
            query = query.filter(model.expiry == expiry)
        if lo is not None:
            query = query.filter(model.ts >= lo)
        if hi is not None:
            query = query.filter(model.ts <= hi)
        return query.order_by(model.ts.desc())

    def _rows(self, underlying=None, expiry=None, lo=None, hi=None,
              limit=MAX_ROWS):
        session = self._session()
        try:
            query = self._ordered_query(session, underlying, expiry, lo, hi)
            if limit is not None:
                query = query.limit(limit)
            return list(query.all())
        finally:
            close = getattr(session, "close", None)
            if close:
                close()

    def _day_rows(self, underlying, expiry, day: date) -> tuple[_SnapRow, ...]:
        """All rows for one contract on one IST calendar day, ts-ascending."""
        key = (str(underlying).upper(), str(expiry), day)
        with self._day_cache_lock:
            cached = self._day_cache.get(key)
            if cached is not None:
                self._day_cache.move_to_end(key)
                return cached
        day_start = datetime(day.year, day.month, day.day, tzinfo=IST)
        session = self._session()
        parsed: list[_SnapRow] = []
        try:
            # No LIMIT here: a capped slice could keep only the evening rows
            # and then miss a morning ``chain_at`` on the same day. Range
            # assembly re-applies the original ``MAX_ROWS`` cap instead.
            # Rows are parsed before close: a closed session expires ORM
            # attributes, and plain tuples outlive it.
            query = self._ordered_query(
                session, underlying, expiry, day_start,
                day_start + timedelta(days=1) - timedelta(microseconds=1))
            for r in query.all():
                ts = _snapshot_ts(r)
                if ts.date() != day:
                    continue
                if str(getattr(r, "underlying", "")).upper() != key[0]:
                    continue
                if str(getattr(r, "expiry", "")) != key[1]:
                    continue
                parsed.append(_SnapRow(
                    ts=ts,
                    strike=_finite(getattr(r, "strike", None)),
                    side=str(getattr(r, "side", "")).upper(),
                    ltp=_finite(getattr(r, "ltp", None)),
                    spot=_finite(getattr(r, "spot", None)),
                ))
        finally:
            close = getattr(session, "close", None)
            if close:
                close()
        parsed.sort(key=lambda row: row.ts)
        result = tuple(parsed)
        with self._day_cache_lock:
            self._day_cache[key] = result
            self._day_cache.move_to_end(key)
            while len(self._day_cache) > self._CACHE_MAX_DAYS:
                self._day_cache.popitem(last=False)
        return result

    def _parsed_rows(self, underlying, expiry, lo, hi) -> tuple[_SnapRow, ...]:
        """Rows in ``[lo, hi]`` (ts-ascending), capped as ``_rows`` was.

        The original SQL returned the newest ``MAX_ROWS`` rows of the window
        (``ORDER BY ts DESC LIMIT``); keeping the newest slice here preserves
        series/candle behaviour for windows larger than the cap while the
        underlying day slices stay whole for subset queries.
        """
        lo, hi = _ist(lo), _ist(hi)
        if hi < lo:
            return ()
        out: list[_SnapRow] = []
        day = lo.date()
        while day <= hi.date():
            rows = self._day_rows(underlying, expiry, day)
            start = bisect_left(rows, lo, key=lambda r: r.ts)
            stop = bisect_right(rows, hi, key=lambda r: r.ts)
            out.extend(rows[start:stop])
            day += timedelta(days=1)
        if len(out) > MAX_ROWS:
            out = out[-MAX_ROWS:]
        return tuple(out)

    def chain_at(self, underlying: str, expiry: str,
                 ts: datetime) -> Optional[ChainQuote]:
        target = _ist(ts)
        underlying = safe_underlying(underlying)
        earliest = target - _SNAPSHOT_LOOKBACK
        # Newest row at or before ``target`` overall: walk days backwards
        # from the target day and stop at the first day with a hit, so the
        # common same-day case never touches the lookback days at all.
        rows: tuple[_SnapRow, ...] = ()
        latest: Optional[datetime] = None
        day = target.date()
        while day >= earliest.date():
            day_rows = self._day_rows(underlying, expiry, day)
            start = bisect_left(day_rows, earliest, key=lambda r: r.ts)
            stop = bisect_right(day_rows, target, key=lambda r: r.ts)
            if stop > start:
                latest = day_rows[stop - 1].ts
                first = bisect_left(day_rows, latest, key=lambda r: r.ts)
                rows = day_rows[first:stop]
                break
            day -= timedelta(days=1)
        if latest is None or not rows:
            return None
        ladder = [r.strike for r in rows if r.strike is not None]
        premiums = {}
        for r in rows:
            if r.ltp is not None and r.ltp > 0:
                premiums[(float(r.strike), r.side)] = r.ltp
        spot = next((r.spot for r in rows if r.spot), 0.0)
        gaps = sum(1 for r in rows if r.ltp is None or r.ltp <= 0)
        return _quote(latest, spot, expiry, ladder, premiums, self.source, gaps)

    def premium_series(self, underlying: str, expiry: str, strike: float,
                       opt: str, from_ts: datetime,
                       to_ts: datetime) -> list[tuple[datetime, float, bool]]:
        lo, hi = _clamp_window(from_ts, to_ts)
        underlying = safe_underlying(underlying)
        side = str(opt).upper()
        observations = []
        # Descending like the old ORDER BY ts DESC feed: ``_carry_series``
        # lets the last observation of a minute win, so order is observable
        # for duplicate-minute rows.
        for r in reversed(self._parsed_rows(underlying, expiry, lo, hi)):
            if r.strike is None or abs(r.strike - float(strike)) > 1e-6:
                continue
            if r.side != side:
                continue
            observations.append((r.ts, r.ltp))
        return _carry_series(observations)

    def premium_candles(self, underlying: str, expiry: str, strike: float,
                        opt: str, from_ts: datetime, to_ts: datetime,
                        interval_min: int = _CANDLE_INTERVAL_MIN) -> list[dict]:
        """5-minute OHLC from the snapshot prints actually stored for the leg."""
        lo, hi = _clamp_window(from_ts, to_ts)
        underlying = safe_underlying(underlying)
        side = str(opt).upper()
        bars = []
        for r in self._parsed_rows(underlying, expiry, lo, hi):
            if r.strike is None or abs(r.strike - float(strike)) > 1e-6:
                continue
            if r.side != side:
                continue
            if r.ltp is None or r.ltp <= 0:
                continue
            bars.append((r.ts, float(r.ltp), float(r.ltp),
                         float(r.ltp), float(r.ltp)))
        return _bucket_bars(bars, interval_min)


def _snapshot_model():
    from db.models.option_snapshot import OptionChainSnapshot
    return OptionChainSnapshot


def _snapshot_ts(row) -> datetime:
    return _ist(row.ts)


# ---------------------------------------------------------------------------
# 2. Recorded 10-second chain files
# ---------------------------------------------------------------------------
class FileChainProvider:
    """Read-only reader for recorded 10-second chain files.

    Two layouts exist: ``options_chain10s/{SYM}/{date}.jsonl`` for every
    underlying and the flat ``nifty_chain10s/{date}.jsonl`` written by the
    NIFTY recorder. The per-symbol file wins when both are present.
    """

    source = "file"
    CE_LTP, PE_LTP = 1, 4

    def __init__(self, root=None):
        self.root = Path(root) if root is not None else (
            Path(config.BASE_DIR) / "experiments" / "data")

    def _paths(self, underlying: str, day: date) -> list[Path]:
        symbol = safe_underlying(underlying)
        paths = [
            self.root / "options_chain10s" / symbol
            / f"{day.isoformat()}.jsonl"
        ]
        if symbol == "NIFTY":
            paths.append(
                self.root / "nifty_chain10s" / f"{day.isoformat()}.jsonl"
            )
        for path in paths:
            if not path.resolve().is_relative_to(self.root.resolve()):
                raise ValueError(f"invalid underlying {underlying!r}")
        return paths

    def _path(self, underlying: str, day: date) -> Path:
        return self._paths(underlying, day)[0]

    def _read(self, underlying: str, day: date) -> list[dict]:
        path = next(
            (p for p in self._paths(underlying, day) if p.is_file()), None
        )
        if path is None:
            return []
        try:
            stat = path.stat()
        except OSError:
            return []
        key = (str(path.resolve()), stat.st_mtime_ns, stat.st_size)
        with _FILE_ROWS_CACHE_LOCK:
            cached = _FILE_ROWS_CACHE.get(key)
            if cached is not None:
                _FILE_ROWS_CACHE.move_to_end(key)
                return list(cached)
        rows = self._parse_rows(path)
        with _FILE_ROWS_CACHE_LOCK:
            _FILE_ROWS_CACHE[key] = rows
            _FILE_ROWS_CACHE.move_to_end(key)
            while len(_FILE_ROWS_CACHE) > _FILE_ROWS_CACHE_MAX:
                _FILE_ROWS_CACHE.popitem(last=False)
        return list(rows)

    def _parse_rows(self, path: Path) -> list[dict]:
        out = []
        with path.open("r", encoding="utf-8") as fh:
            for line in islice(fh, MAX_ROWS):
                line = line.strip()
                if not line:
                    continue
                try:
                    row = json.loads(line)
                except (ValueError, TypeError):
                    continue
                ts = _row_ts(row)
                if ts is not None:
                    out.append({"t": ts, "spot": _finite(row.get("spot")),
                                "expiry": str(row.get("expiry") or ""),
                                "rows": row.get("rows") or []})
        return out

    def _frame_priced(self, row: dict) -> bool:
        for entry in row["rows"]:
            if not isinstance(entry, (list, tuple)):
                continue
            for idx in (self.CE_LTP, self.PE_LTP):
                px = _finite(entry[idx]) if len(entry) > idx else None
                if px is not None and px > 0:
                    return True
        return False

    def session_summary(
        self, underlying: str, day: date
    ) -> tuple[int, bool, dict[str, list[datetime]], set[str]]:
        """All per-session picker stats from a single ``_read`` of the file.

        Returns ``(frames, replayable, usable_by_expiry, expiries)`` — the
        exact outputs of ``session_stats``, ``session_usable_by_expiry`` and
        ``session_expiries`` combined. ``replay_sessions`` needs all four per
        (underlying, day); reading the day's whole chain JSONL three times
        (once per legacy method) made that endpoint take >110s on the real
        tape. ``frames`` is distinct timestamps pooled across expiries,
        ``replayable`` needs a signal bar, the next bar as fill and a priced
        mark after it (two timestamps are never enough), ``usable_by_expiry``
        holds sorted priced timestamps per expiry (a timestamp counts only
        when that expiry's frame carries a priced CE/PE leg), and
        ``expiries`` is every non-empty expiry recorded that day, priced or
        not — nothing inferred from today's chain.
        """
        by_ts: dict[datetime, bool] = {}
        by_expiry: dict[str, set[datetime]] = {}
        expiries: set[str] = set()
        for row in self._read(underlying, day):
            priced = self._frame_priced(row)
            by_ts[row["t"]] = by_ts.get(row["t"], False) or priced
            if priced:
                by_expiry.setdefault(row["expiry"], set()).add(row["t"])
            if row["expiry"]:
                expiries.add(row["expiry"])
        usable = {
            expiry: sorted(stamps) for expiry, stamps in by_expiry.items()
        }
        return len(by_ts), _replayable_marks(by_ts), usable, expiries

    def session_stats(self, underlying: str, day: date) -> tuple[int, bool]:
        """Distinct frame count and whether the engine can replay the session.

        The engine needs a signal bar, the next bar as the fill and a priced
        mark after that fill; two timestamps are never enough.
        """
        frames, replayable, _usable, _expiries = self.session_summary(
            underlying, day)
        return frames, replayable

    def session_usable_by_expiry(
        self, underlying: str, day: date
    ) -> dict[str, list[datetime]]:
        """Sorted priced timestamps per expiry in ``day``'s recorded file.

        A timestamp counts for an expiry only when that expiry's frame at the
        timestamp carries at least one priced (CE or PE, any strike) leg.
        """
        _frames, _replayable, usable, _expiries = self.session_summary(
            underlying, day)
        return usable

    def session_expiries(self, underlying: str, day: date) -> set[str]:
        """Contract expiries actually recorded in ``day``'s file rows.

        The recorded rows carry the expiry, so a file-only session can expose
        it instead of an empty string; nothing is inferred from today's chain.
        """
        _frames, _replayable, _usable, expiries = self.session_summary(
            underlying, day)
        return expiries

    def _recent_rows(self, underlying: str, target: datetime) -> list[dict]:
        day = _ist(target).date()
        for back in range(_FILE_LOOKBACK_DAYS):
            rows = self._read(underlying, day - timedelta(days=back))
            if rows:
                return rows
        return []

    def chain_at(self, underlying: str, expiry: str,
                 ts: datetime) -> Optional[ChainQuote]:
        target = _ist(ts)
        underlying = safe_underlying(underlying)
        rows = [r for r in self._recent_rows(underlying, target)
                if r["t"] <= target and r["expiry"] == str(expiry)]
        if not rows:
            return None
        row = max(rows, key=lambda r: r["t"])
        ladder, premiums, gaps = [], {}, 0
        for entry in row["rows"]:
            if not isinstance(entry, (list, tuple)) or len(entry) < 5:
                continue
            strike = _finite(entry[0])
            if strike is None:
                continue
            ladder.append(strike)
            for opt, idx in (("CE", self.CE_LTP), ("PE", self.PE_LTP)):
                px = _finite(entry[idx]) if len(entry) > idx else None
                if px is not None and px > 0:
                    premiums[(strike, opt)] = px
                else:
                    gaps += 1
        return _quote(row["t"], row["spot"] or 0.0, expiry, ladder,
                      premiums, self.source, gaps)

    def premium_series(self, underlying: str, expiry: str, strike: float,
                       opt: str, from_ts: datetime,
                       to_ts: datetime) -> list[tuple[datetime, float, bool]]:
        lo, hi = _clamp_window(from_ts, to_ts)
        underlying = safe_underlying(underlying)
        idx = {"CE": self.CE_LTP, "PE": self.PE_LTP}.get(str(opt).upper())
        if idx is None:
            return []
        observations = []
        day = _ist(lo).date()
        last_day = _ist(hi).date()
        count = 0
        while day <= last_day and count < _FILE_LOOKBACK_DAYS + MAX_WINDOW.days:
            for row in self._read(underlying, day):
                if not (lo <= row["t"] <= hi) or row["expiry"] != str(expiry):
                    continue
                px = None
                for entry in row["rows"]:
                    if (isinstance(entry, (list, tuple)) and len(entry) > idx
                            and _finite(entry[0]) is not None
                            and abs(float(entry[0]) - float(strike)) < 1e-6):
                        px = _finite(entry[idx])
                        break
                observations.append((row["t"], px))
            day += timedelta(days=1)
            count += 1
        return _carry_series(observations)

    def premium_candles(self, underlying: str, expiry: str, strike: float,
                        opt: str, from_ts: datetime, to_ts: datetime,
                        interval_min: int = _CANDLE_INTERVAL_MIN) -> list[dict]:
        """5-minute OHLC from the recorded prints actually present in the tape.

        Only real prints open/inflate/close a bucket; an unpriced frame never
        becomes a synthetic bar, so gaps stay gaps.
        """
        lo, hi = _clamp_window(from_ts, to_ts)
        underlying = safe_underlying(underlying)
        idx = {"CE": self.CE_LTP, "PE": self.PE_LTP}.get(str(opt).upper())
        if idx is None:
            return []
        bars = []
        day = _ist(lo).date()
        last_day = _ist(hi).date()
        count = 0
        while day <= last_day and count < _FILE_LOOKBACK_DAYS + MAX_WINDOW.days:
            for row in self._read(underlying, day):
                if not (lo <= row["t"] <= hi) or row["expiry"] != str(expiry):
                    continue
                px = None
                for entry in row["rows"]:
                    if (isinstance(entry, (list, tuple)) and len(entry) > idx
                            and _finite(entry[0]) is not None
                            and abs(float(entry[0]) - float(strike)) < 1e-6):
                        px = _finite(entry[idx])
                        break
                if px is None or px <= 0:
                    continue
                bars.append((_ist(row["t"]), float(px), float(px), float(px), float(px)))
            day += timedelta(days=1)
            count += 1
        return _bucket_bars(bars, interval_min)


def _row_ts(row: dict) -> Optional[datetime]:
    raw = row.get("t")
    if raw is None:
        return None
    try:
        return _ist(datetime.fromisoformat(str(raw)))
    except (TypeError, ValueError):
        return None


def _file_sessions(root: Path, underlying: str) -> list[str]:
    if root is None:
        root = Path(config.BASE_DIR) / "experiments" / "data"
    symbol = safe_underlying(underlying)
    folders = [Path(root) / "options_chain10s" / symbol]
    if symbol == "NIFTY":
        folders.append(Path(root) / "nifty_chain10s")
    out = set()
    for folder in folders:
        if not folder.is_dir():
            continue
        for path in folder.glob("*.jsonl"):
            try:
                out.add(date.fromisoformat(path.stem).isoformat())
            except ValueError:
                continue
    return sorted(out)


def available_sessions(underlying: str, root=None,
                       session_factory=None) -> list[str]:
    """Union of DB snapshot dates and recorded file dates; never network."""
    underlying = safe_underlying(underlying)
    out = set(_file_sessions(
        Path(root) if root is not None else Path(config.BASE_DIR) / "experiments" / "data",
        underlying))
    session = (session_factory() if session_factory is not None
               else SnapshotChainProvider()._session())
    try:
        model = _snapshot_model()
        rows = list(session.query(model)
                    .filter(model.underlying == underlying)
                    .order_by(model.ts.desc())
                    .limit(MAX_ROWS).all())
    finally:
        close = getattr(session, "close", None)
        if close:
            close()
    for r in rows:
        if str(getattr(r, "underlying", "")).upper() != str(underlying).upper():
            continue
        day = getattr(r, "session_date", None)
        if not day:
            try:
                day = _snapshot_ts(r).date().isoformat()
            except (AttributeError, TypeError, ValueError):
                continue
        out.add(str(day))
    return sorted(out)


# ---------------------------------------------------------------------------
# 3. Upstox active-contract adapter (feature-flagged OFF by default)
# ---------------------------------------------------------------------------
def _call_async(factory: Callable[[], object]):
    """Run an async helper factory from a synchronous provider method.

    Replay pricing runs in a worker thread (see ``service.place_order``) and
    FastAPI's replay routes are sync, so no loop is active here and
    ``asyncio.run`` is safe. A loop-active caller fails loudly instead of
    blocking the loop or returning an empty series that would read as "no
    trades": neither is an honest answer.
    """
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(factory())  # type: ignore[arg-type]
    raise RuntimeError(
        "Upstox history bridge called from a running event loop; use the "
        "service-level async path (place_order runs replay in a worker thread)"
    )


def _order_error(message: str) -> Exception:
    """The service's user-facing 400, imported lazily to avoid a cycle."""
    from api.options_paper.service import OrderError
    return OrderError(message)


def _upstream_order_error(underlying: str, exc: Exception) -> Exception:
    """Map an auth/rate-limit/upstream failure to a 400 naming the cause."""
    from api.options_paper.service import OrderError
    if isinstance(exc, OrderError):
        return exc
    status = getattr(exc, "status_code", None)
    if status == 401:
        cause = "Upstox token missing or expired (reconnect in Settings)"
    elif status == 429:
        cause = "Upstox rate limit reached (429)"
    elif isinstance(status, int) and status >= 500:
        cause = f"Upstox upstream error {status}"
    else:
        cause = f"{type(exc).__name__}: {exc}"[:200].replace("\n", " ")
    return OrderError(f"entryTs: Upstox history for {underlying}: {cause}")


def upstox_resolve_key() -> Callable:
    """Build the sync ``resolve_key`` seam over the repo's Upstox client.

    Reuses ``api.options.fetch_upstox`` (the single HTTP client, DB-first
    token) and ``api.options_underlying._resolve_instrument``; no second HTTP
    stack and no secret handling here. ``None`` means the contract genuinely
    is not listed, never "no data" to be filled with a guess.
    """
    def resolve(underlying: str, expiry: str, strike: float, opt: str):
        async def _resolve():
            from fastapi import HTTPException
            from api.options import fetch_upstox
            from api.options_underlying import _resolve_instrument

            try:
                broker_key, _exchange = _resolve_instrument(underlying)
            except HTTPException as exc:
                if getattr(exc, "status_code", None) == 404:
                    return None
                raise
            payload = await fetch_upstox(
                "/option/contract",
                {"instrument_key": broker_key, "expiry_date": str(expiry)},
            )
            rows = payload.get("data") if isinstance(payload, dict) else None
            for row in rows or []:
                if not isinstance(row, dict):
                    continue
                if str(row.get("expiry") or "") != str(expiry):
                    continue
                if str(row.get("instrument_type") or "").upper() != str(opt).upper():
                    continue
                row_strike = _finite(row.get("strike_price", row.get("strike")))
                if row_strike is None or abs(row_strike - float(strike)) > 1e-6:
                    continue
                key = str(row.get("instrument_key") or "")
                if key.startswith("NSE_FO|"):
                    return key
            return None

        return _call_async(_resolve)

    return resolve


def upstox_fetch_candles() -> Callable:
    """Build the sync ``fetch_candles`` seam over the V3 historical helper.

    ``api.options_contract_chart`` already owns the V3 URL shape, the DB-first
    token, the 401/429/5xx mapping and the newest-first wire parsing, so this
    only supplies the bounded window and lifts each traded close as the LTP.
    """
    def fetch(key: str, from_ts: datetime, to_ts: datetime):
        async def _fetch():
            from api import options_contract_chart as occ

            url = occ._historical_url(
                key, "1", _ist(to_ts).date().isoformat(),
                _ist(from_ts).date().isoformat(),
            )
            rows = await occ._fetch_candles(url)
            by_ts: dict[datetime, float] = {}
            for row in rows or []:
                parsed = occ._parse_candle(row)
                if parsed is None:
                    continue
                ts, _session, wire = parsed
                px = _finite(wire.get("c"))
                if px is None or px <= 0:
                    continue
                by_ts[ts] = px  # upstream is newest-first; keep its last print
            return sorted(by_ts.items())

        return _call_async(_fetch)

    return fetch


class UpstoxChainProvider:
    """Per-leg history from Upstox **active** contracts only.

    Third in the composite: local snapshots and recorded files always win, and
    this provider stays inert unless ``OPTIONS_PAPER_UPSTOX_HISTORY`` is set.
    ``chain_at`` is intentionally unimplemented — Upstox has no historical
    chain endpoint, and a ladder cannot be derived from leg candles without
    inventing strikes.

    The two seams are synchronous so the sync replay engine can call them::

        resolve_key(underlying, expiry, strike, opt) -> "NSE_FO|<token>" | None
        fetch_candles(key, from_ts, to_ts) -> [(datetime, ltp), ...]

    ``make_provider`` wires them to the repo's async Upstox helpers; tests
    inject fakes. Expired instruments need Upstox Plus and are not used.
    """

    MAX_WINDOW = timedelta(days=31)
    source = "upstox"

    def __init__(self, resolve_key: Optional[Callable] = None,
                 fetch_candles: Optional[Callable] = None,
                 enabled: bool = False):
        self.resolve_key = resolve_key
        self.fetch_candles = fetch_candles
        self.enabled = bool(enabled)

    def chain_at(self, underlying: str, expiry: str,
                 ts: datetime) -> Optional[ChainQuote]:
        raise NotImplementedError(
            "UpstoxChainProvider.chain_at: Upstox has no historical chain "
            "endpoint; use SnapshotChainProvider/FileChainProvider for the "
            "ladder and this provider only for premium_series"
        )

    def premium_series(self, underlying: str, expiry: str, strike: float,
                       opt: str, from_ts: datetime,
                       to_ts: datetime) -> list[tuple[datetime, float, bool]]:
        if not self.enabled or not self.resolve_key or not self.fetch_candles:
            raise NotImplementedError(
                "UpstoxChainProvider is feature-flagged off: pass "
                "resolve_key/fetch_candles and enabled=True to wire the "
                "active-contract candle seam; expired instruments need "
                "Upstox Plus and are not used"
            )
        underlying = safe_underlying(underlying)
        lo, hi = _ist(from_ts), _ist(to_ts)
        lo = max(lo, hi - self.MAX_WINDOW)
        try:
            key = self.resolve_key(underlying, expiry, float(strike), str(opt).upper())
        except Exception as exc:
            raise _upstream_order_error(underlying, exc) from None
        if not key:
            raise _order_error(
                f"entryTs: no active Upstox contract for {underlying} {expiry} "
                f"{float(strike):g} {str(opt).upper()}"
            )
        try:
            rows = self.fetch_candles(key, lo, hi) or []
        except Exception as exc:
            raise _upstream_order_error(underlying, exc) from None
        observations = []
        for ts, ltp in rows:
            px = _finite(ltp)
            if px is None or px <= 0:
                continue
            t = _ist(ts)
            if lo <= t <= hi:
                observations.append((t, px))
        return _carry_series(observations)

    def premium_candles(self, underlying: str, expiry: str, strike: float,
                        opt: str, from_ts: datetime, to_ts: datetime,
                        interval_min: int = _CANDLE_INTERVAL_MIN) -> list[dict]:
        """5-minute OHLC: real upstream candles when the seam carries them,
        otherwise the same real-print aggregation the priced series uses."""
        if not self.enabled or not self.resolve_key or not self.fetch_candles:
            raise NotImplementedError(
                "UpstoxChainProvider is feature-flagged off: pass "
                "resolve_key/fetch_candles and enabled=True to wire the "
                "active-contract candle seam; expired instruments need "
                "Upstox Plus and are not used"
            )
        underlying = safe_underlying(underlying)
        lo, hi = _ist(from_ts), _ist(to_ts)
        lo = max(lo, hi - self.MAX_WINDOW)
        try:
            key = self.resolve_key(underlying, expiry, float(strike), str(opt).upper())
        except Exception as exc:
            raise _upstream_order_error(underlying, exc) from None
        if not key:
            raise _order_error(
                f"entryTs: no active Upstox contract for {underlying} {expiry} "
                f"{float(strike):g} {str(opt).upper()}"
            )
        try:
            rows = self.fetch_candles(key, lo, hi) or []
        except Exception as exc:
            raise _upstream_order_error(underlying, exc) from None
        return _bucket_bars(_bars_from_candles(rows), interval_min)


# ---------------------------------------------------------------------------
# Ordered composite
# ---------------------------------------------------------------------------
class CompositeChainProvider:
    """Try sources in order; expose which one served the last call."""

    def __init__(self, providers: Sequence[ChainProvider]):
        self.providers = list(providers or [])
        self.last_sources: dict[str, str] = {}

    def chain_at(self, underlying: str, expiry: str,
                 ts: datetime) -> Optional[ChainQuote]:
        for p in self.providers:
            try:
                quote = p.chain_at(underlying, expiry, ts)
            except NotImplementedError:
                continue
            if quote is not None:
                self.last_sources["chain_at"] = quote.source
                return quote
        self.last_sources["chain_at"] = ""
        return None

    def premium_series(self, underlying: str, expiry: str, strike: float,
                       opt: str, from_ts: datetime,
                       to_ts: datetime) -> list[tuple[datetime, float, bool]]:
        """Merge every provider's marks for the window, priority-first.

        A single newer snapshot mark must not hide a full recorded tape (nor
        the reverse): the first provider with data used to win outright, so a
        lone out-of-session snapshot starved the entry bar and the engine
        reported "no fill bar". Providers are still ordered by priority, but
        each contributes only the timestamps it actually observed: duplicate
        timestamps keep the earlier provider's value, and the merged series is
        sorted ascending. No price is invented and no timestamp is duplicated.
        """
        merged: dict[datetime, tuple[float, bool]] = {}
        contributed: list[str] = []
        for p in self.providers:
            # Upstox history is an opt-in network fallback behind the feature
            # flag; once any earlier provider produced marks, local data wins
            # outright and the Upstox seam is never touched.
            if merged and isinstance(p, UpstoxChainProvider):
                continue
            try:
                series = p.premium_series(underlying, expiry, strike, opt,
                                          from_ts, to_ts)
            except NotImplementedError:
                continue
            if not series:
                continue
            source = getattr(p, "source", "") or type(p).__name__
            if source not in contributed:
                contributed.append(source)
            for t, premium, priced in series:
                # Earlier provider wins a duplicate; later ones add new marks.
                merged.setdefault(_ist(t), (float(premium), bool(priced)))
        self.last_sources["premium_series"] = "+".join(contributed)
        return [(t, merged[t][0], merged[t][1]) for t in sorted(merged)]

    def premium_candles(self, underlying: str, expiry: str, strike: float, opt: str,
                        from_ts: datetime, to_ts: datetime,
                        interval_min: int = _CANDLE_INTERVAL_MIN) -> list[dict]:
        """Merge every provider's candles for the window, priority-first.

        Same precedence contract as :meth:`premium_series`: the earlier provider
        wins a duplicate bucket, later ones only add buckets nobody else saw.
        Buckets are keyed by their floored start (a candle's ``t`` is its first
        print, so providers serving one bucket rarely share a label); the
        winning candle keeps its own ``t``. No price is invented and no bucket
        is fabricated.
        """
        merged: dict[datetime, dict] = {}
        contributed: list[str] = []
        for p in self.providers:
            if merged and isinstance(p, UpstoxChainProvider):
                continue
            candles_for = getattr(p, "premium_candles", None)
            if candles_for is None:
                continue
            try:
                candles = candles_for(
                    underlying, expiry, strike, opt, from_ts, to_ts, interval_min)
            except NotImplementedError:
                continue
            if not candles:
                continue
            source = getattr(p, "source", "") or type(p).__name__
            if source not in contributed:
                contributed.append(source)
            for candle in candles:
                raw_t = candle["t"]
                start = (_candle_bucket_start(raw_t, interval_min)
                         if isinstance(raw_t, datetime) else raw_t)
                if start in merged:
                    continue
                merged[start] = candle
        self.last_sources["premium_candles"] = "+".join(contributed)
        return [merged[start] for start in sorted(merged)]


__all__ = [
    "ChainQuote", "ChainProvider", "SnapshotChainProvider", "FileChainProvider",
    "UpstoxChainProvider", "upstox_resolve_key", "upstox_fetch_candles",
    "upstox_history_enabled", "UPSTOX_HISTORY_FLAG",
    "CompositeChainProvider", "available_sessions",
]
