"""Business logic for the options paper book.

The domain maths and the replay engine live in ``options_paper/``; this module
only wires them to the request's DB session and shapes the wire payloads.
"""
from __future__ import annotations

import asyncio
import copy
import json
import logging
import math
import re
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path

from sqlalchemy import case, func, or_

import config

from db.models.broker import Instrument
from db.models.option_snapshot import OptionChainSnapshot
from db.models.options_paper import OptionPaperLeg, OptionPaperPosition
from db.models.trade import Trade
from options_paper import structures
from options_paper.costs import COSTS_VERSION, option_entry_cost, option_round_trip_cost
from options_paper.multi_day_replay import (
    ReplayResult,
    _coverage,
    _entry_cost_breakdown,
    build_replay,
)
from options_paper.replay_data import (
    MAX_ROWS,
    MAX_WINDOW,
    CompositeChainProvider,
    FileChainProvider,
    SnapshotChainProvider,
    _file_sessions,
    UpstoxChainProvider,
    available_sessions,
    safe_underlying,
    upstox_fetch_candles,
    upstox_history_enabled,
    upstox_resolve_key,
)
from options_paper.spec import _pick_master_lot, get_lot, option_symbol

from .schemas import AddLegRequest, OptionPaperOrderRequest

logger = logging.getLogger("options_paper.service")

IST = config.IST
MAX_SESSIONS = 200
MAX_UNDERLYINGS = 80

# ``replay_sessions`` result cache: per-underlying entries keyed by
# ``(provider_root_fingerprint, symbol)`` (the unfiltered full list is the
# ``""`` symbol), TTL 60s each. The root fingerprint is constant in
# production (one recorded-tape tree) but differs across test fixtures that
# point the provider at a tmp root, so entries computed against one tree can
# never be served for another. The underlying data only changes when a new
# recording day lands or new snapshots are written, so serving a picker list
# up to 60s old is acceptable; in return a cache hit touches neither the DB
# nor the chain files at all. Without it every page load recomputed up to
# MAX_UNDERLYINGS underlyings × every recorded day and saturated the sync
# threadpool (>110s, starving unrelated endpoints).
#
# Stale-while-revalidate: a cold key (no entry) computes synchronously under
# the lock (single-flight — concurrent callers share one recomputation). An
# EXPIRED entry with a stale value is returned immediately while ONE daemon
# thread recomputes it in the background; concurrent callers during the
# refresh also get the stale value. A failed refresh is logged and keeps the
# stale entry — the cache is never poisoned with an exception or an
# empty-on-error result. Callers always receive a deepcopy — mutating a
# returned list/dict must never poison the cache. ``_clear_sessions_cache``
# bumps a generation counter so a background refresh started before the
# clear cannot repopulate the cache afterwards (test isolation).
# Tests can monkeypatch ``_SESSIONS_TTL_SEC`` (e.g. 0 forces a recompute on
# the next call), clear via ``_clear_sessions_cache()``, build keys via
# ``_sessions_cache_key(...)``, or join ``_SESSIONS_REFRESH_THREADS[key]``
# to await a background refresh.
_SESSIONS_TTL_SEC = 60.0
_SESSIONS_CACHE: dict[tuple[str, str], dict] = {}
_SESSIONS_REFRESHING: set[tuple[str, str]] = set()
_SESSIONS_REFRESH_THREADS: dict[tuple[str, str], threading.Thread] = {}
_SESSIONS_CACHE_LOCK = threading.Lock()
_SESSIONS_GENERATION = 0


def _clear_sessions_cache() -> None:
    """Drop every cached ``replay_sessions`` entry (test isolation hook)."""
    global _SESSIONS_GENERATION
    with _SESSIONS_CACHE_LOCK:
        _SESSIONS_CACHE.clear()
        _SESSIONS_REFRESHING.clear()
        _SESSIONS_REFRESH_THREADS.clear()
        _SESSIONS_GENERATION += 1


# Replay result cache for ``replay_for_position`` and dry-run preview pricing
# (``_replay_pricing``). A build re-materialises a whole day of snapshot rows
# and rescans the recorded chain per leg per frame (~250ms measured warm on
# position 24), and the frontend re-asks for the same position/end on every
# poll and mode switch. The key therefore fingerprints everything a build
# reads: the session bind (one entry per database, so a fresh test engine can
# never inherit another test's entry), the legs/position identity, the lot
# and the costs version — never an end bound: the stored value is the full
# build to ``_now()`` and bounded requests truncate it — plus a data fingerprint
# — per-day chain-file (mtime_ns, size) stats over the provider window
# (series window plus the providers' 5-day lookback) and one aggregate
# snapshot probe (count / max ts / summed ltp) over the same window. A leg
# edit, a status change, a recorder append or a new snapshot row changes the
# fingerprint and misses; nothing is served stale by time. When the probe
# cannot run (fake sessions in unit tests) or Upstox history is enabled
# (network prints carry no local fingerprint), the key is ``None`` and the
# caller computes exactly as before. Only successful (non-skipped) results
# are stored, so a transient provider failure is never cached. Values are
# deep-copied in and out — a caller mutating a returned payload cannot
# poison the cache. LRU-bounded; ``_clear_replay_cache`` is the test hook.
_REPLAY_CACHE_MAX = 32
_REPLAY_CACHE: "OrderedDict[tuple, object]" = OrderedDict()
_REPLAY_INFLIGHT: dict[tuple, threading.Event] = {}
_REPLAY_CACHE_LOCK = threading.Lock()
_REPLAY_CACHE_GENERATION = 0


def _clear_replay_cache() -> None:
    """Drop every cached replay/preview entry (test isolation hook)."""
    global _REPLAY_CACHE_GENERATION
    with _REPLAY_CACHE_LOCK:
        _REPLAY_CACHE.clear()
        _REPLAY_INFLIGHT.clear()
        _REPLAY_CACHE_GENERATION += 1


def _replay_cache_get(key):
    with _REPLAY_CACHE_LOCK:
        hit = _REPLAY_CACHE.get(key)
        if hit is None:
            return None
        _REPLAY_CACHE.move_to_end(key)
    return copy.deepcopy(hit)


def _replay_cache_put(key, value) -> None:
    with _REPLAY_CACHE_LOCK:
        _REPLAY_CACHE[key] = copy.deepcopy(value)
        _REPLAY_CACHE.move_to_end(key)
        while len(_REPLAY_CACHE) > _REPLAY_CACHE_MAX:
            _REPLAY_CACHE.popitem(last=False)


def _replay_cache_get_or_build(key, builder):
    """Single-flight cache read: ``builder() -> (value, cacheable)``.

    One caller per key builds; concurrent callers wait and then take the
    cached deepcopy. The leader returns its own built value (the stored
    master is a separate deepcopy); a builder exception is never cached —
    waiters re-elect a leader and surface the failure on their own call.
    """
    while True:
        hit = _replay_cache_get(key)
        if hit is not None:
            return hit
        with _REPLAY_CACHE_LOCK:
            event = _REPLAY_INFLIGHT.get(key)
            if event is None:
                event = threading.Event()
                _REPLAY_INFLIGHT[key] = event
                generation = _REPLAY_CACHE_GENERATION
                leader = True
            else:
                leader = False
        if leader:
            break
        event.wait()

    try:
        value, cacheable = builder()
    except BaseException:
        with _REPLAY_CACHE_LOCK:
            if _REPLAY_INFLIGHT.get(key) is event:
                del _REPLAY_INFLIGHT[key]
            event.set()
        raise
    with _REPLAY_CACHE_LOCK:
        if _REPLAY_INFLIGHT.get(key) is event:
            del _REPLAY_INFLIGHT[key]
        if cacheable and generation == _REPLAY_CACHE_GENERATION:
            _REPLAY_CACHE[key] = copy.deepcopy(value)
            _REPLAY_CACHE.move_to_end(key)
            while len(_REPLAY_CACHE) > _REPLAY_CACHE_MAX:
                _REPLAY_CACHE.popitem(last=False)
        event.set()
    return value


def _snapshot_probe(db, underlying, expiry, lo_wall, hi_wall):
    """``(count, max_ts, round(sum ltp, 2))`` for the window, or ``None``."""
    try:
        count, max_ts, sum_ltp = (
            db.query(
                func.count(OptionChainSnapshot.id),
                func.max(OptionChainSnapshot.ts),
                func.sum(OptionChainSnapshot.ltp),
            )
            .filter(
                OptionChainSnapshot.underlying == underlying,
                OptionChainSnapshot.expiry == expiry,
                OptionChainSnapshot.ts >= lo_wall,
                OptionChainSnapshot.ts <= hi_wall,
            )
            .one()
        )
    except Exception:
        return None
    return (
        int(count or 0),
        max_ts.isoformat() if max_ts is not None else None,
        round(float(sum_ltp or 0.0), 2),
    )


def _data_fingerprint(db, underlying, expiry, earliest, end):
    """File-stat + snapshot-probe fingerprint for a replay window, or ``None``.

    ``None`` (unprobeable) disables the result cache for the caller — the
    build then runs uncached exactly as before.
    """
    try:
        symbol = safe_underlying(underlying)
        root = getattr(FileChainProvider(), "root", None)
        if root is None:
            return None
        root = Path(root)
    except Exception:
        return None
    lo = max(_as_ist(earliest), _as_ist(end) - MAX_WINDOW) - timedelta(days=5)
    hi = _as_ist(end)
    stats: list = []
    day = lo.date()
    last_day = hi.date()
    while day <= last_day:
        candidates = [
            root / "options_chain10s" / symbol / f"{day.isoformat()}.jsonl"
        ]
        if symbol == "NIFTY":
            candidates.append(
                root / "nifty_chain10s" / f"{day.isoformat()}.jsonl"
            )
        for path in candidates:
            try:
                st = path.stat()
                stats.append((st.st_mtime_ns, st.st_size))
            except OSError:
                stats.append(None)
        day += timedelta(days=1)
    probe = _snapshot_probe(db, underlying, expiry, _wall(lo), _wall(hi))
    if probe is None:
        return None
    return (str(root), tuple(stats), probe)


def _bind_key(db):
    """The session's bind as a cache-key component (``None`` when unknown).

    Holding the bind object in the key also pins its identity: a recycled
    ``id()`` can never alias a different database's entry.
    """
    get_bind = getattr(db, "get_bind", None)
    if callable(get_bind):
        try:
            return get_bind()
        except Exception:
            return None
    return None


def _position_legs_fingerprint(position) -> tuple:
    parts = []
    for leg in position.legs or []:
        ts = _leg_entry_time(position, leg)
        parts.append((
            getattr(leg, "id", None),
            str(getattr(leg, "action", "") or ""),
            str(getattr(leg, "opt_type", "") or ""),
            float(getattr(leg, "strike", 0.0) or 0.0),
            int(getattr(leg, "lots", 0) or 0),
            int(getattr(leg, "qty", 0) or 0),
            float(getattr(leg, "entry_premium", 0.0) or 0.0),
            ts.isoformat() if ts else None,
            str(getattr(leg, "instrument_key", "") or ""),
        ))
    return tuple(parts)


def _position_replay_cache_key(db, position):
    """Cache key for one FULL position replay, or ``None`` when unsafe.

    The key deliberately carries no end bound: the stored value is the
    build to ``_now()`` and bounded requests truncate it (see
    ``_truncate_replay``), so a scrubbed endTs never misses. The data
    fingerprint window likewise ends at ``_now()``.
    """
    try:
        if upstox_history_enabled():
            return None
        legs = list(position.legs or [])
        if not legs:
            return None
        end = _now()
        entry = _as_ist(position.entry_ts) if position.entry_ts else end
        earliest = min((_leg_entry_time(position, leg) or entry) for leg in legs)
        data_fp = _data_fingerprint(
            db, position.underlying, position.expiry, earliest, end
        )
        if data_fp is None:
            return None
        return (
            _bind_key(db),
            "pos",
            position.id,
            (
                str(getattr(position, "user_id", "")),
                str(position.underlying),
                str(position.expiry),
                entry.isoformat(),
                str(getattr(position, "source", "")),
                str(getattr(position, "status", "")),
            ),
            _position_legs_fingerprint(position),
            _lot_size(db, position.underlying, position.expiry),
            COSTS_VERSION,
            data_fp,
        )
    except Exception:
        return None


def _preview_cache_key(
    db, specs, underlying, expiry, entry_ts, end_ts, slippage_ticks, lot_size
):
    """Cache key for one dry-run replay preview, or ``None`` when unsafe."""
    try:
        if upstox_history_enabled():
            return None
        # Full-build key (to ``_now()``): no end component, so bounded
        # previews truncate the cached build instead of missing per endTs.
        # ``end_ts`` stays a parameter only for the caller's signature.
        data_fp = _data_fingerprint(
            db, underlying, expiry, _as_ist(entry_ts), _now())
        if data_fp is None:
            return None
        specs_fp = tuple(
            (
                str(getattr(spec, "action", "") or ""),
                str(getattr(spec, "opt", "") or ""),
                str(getattr(spec, "strike", "") or ""),
                int(getattr(spec, "lots", 0) or 0),
            )
            for spec in specs
        )
        return (
            _bind_key(db),
            "preview",
            str(underlying),
            str(expiry),
            _as_ist(entry_ts).isoformat(),
            float(slippage_ticks or 0.0),
            specs_fp,
            int(lot_size or 0),
            COSTS_VERSION,
            data_fp,
        )
    except Exception:
        return None
_MAX_SNAPSHOT_ROWS = 2000
_MAX_EXPIRY_PAST = timedelta(days=365)
_MAX_EXPIRY_FUTURE = timedelta(days=365 * 3)
# A composite mark older than the providers' own 5-day lookback
# (SnapshotChainProvider._SNAPSHOT_LOOKBACK / FileChainProvider file
# lookback in replay_data) is flagged stale; a real print of any age
# still marks, only a stored-price fallback counts as "no mark".
_MARK_STALE_AFTER = timedelta(days=5)


class OrderError(ValueError):
    """A user-facing 400: the message names the offending request field."""


def _finite(value, default: float = 0.0) -> float:
    """Never let NaN/infinity from an upstream quote enter a book or a P&L."""
    try:
        out = float(value)
    except (TypeError, ValueError, OverflowError):
        return default
    return out if math.isfinite(out) else default


def _require_spot(spot, context: str) -> float:
    """A non-positive spot would silently resolve ATM to the lowest strike."""
    value = _finite(spot)
    if not value > 0:
        raise OrderError(f"spot: no usable spot for {context}")
    return value


def _require_same_session(quote, ts: datetime, field: str, context: str) -> None:
    """An entry-day chain must not be priced from a prior session's snapshot.

    The providers deliberately allow a short lookback so a mark can carry
    forward between prints. That is wrong for ATM resolution: the spot and
    ladder must come from the requested entry session, otherwise a missing
    snapshot silently turns into yesterday's strike selection.
    """
    quote_day = _as_ist(quote.t).date()
    want_day = _as_ist(ts).date()
    if quote_day != want_day:
        raise OrderError(
            f"{field}: stale prior-day chain for {context}: latest quote is "
            f"{quote_day.isoformat()}, requested session {want_day.isoformat()}"
        )


def _r2(value: float) -> float:
    out = round(_finite(value), 2)
    return 0.0 if out == 0 else out


def _as_ist(ts: datetime) -> datetime:
    if ts.tzinfo is None:
        return ts.replace(tzinfo=IST)
    return ts.astimezone(IST)


def _wall(ts: datetime) -> datetime:
    """IST wall clock without tzinfo, matching how SQLite stores snapshots."""
    return _as_ist(ts).replace(tzinfo=None)


def _now() -> datetime:
    """Single seam for 'now' in expiry, DTE and replay bounds.

    Expiry settlement must read the same clock as the marks it settles;
    keeping one indirect read lets a replay book run on a pinned session
    clock instead of nine scattered wall-clock calls that can drift apart.
    """
    return datetime.now(IST)


@dataclass
class ReplayLeg:
    """Duck-typed ``ResolvedLeg`` carrying contract identity for build_replay.

    ``entry_time`` is the per-leg fill time: build_replay activates a leg only
    once the replay clock reaches it, so staggered additions mark to market from
    their own entry instead of the position's original one.
    """

    action: str
    opt: str
    strike: float
    lots: int
    qty: int
    entry_premium: float = 0.0
    underlying: str = ""
    expiry: str = ""
    entry_time: datetime | None = None


def _leg_entry_time(position, leg) -> datetime | None:
    """Effective per-leg fill time, falling back to the position entry."""
    ts = getattr(leg, "effective_entry_ts", None)
    if ts is None:
        ts = getattr(leg, "entry_ts", None)
    if ts is None:
        ts = getattr(position, "entry_ts", None)
    return _as_ist(ts) if ts else None


def _market_open_now() -> bool:
    """Only an omitted entryTs during session may use the live chain."""
    try:
        from trading.utils import is_market_open
        return bool(is_market_open(_now()))
    except Exception:  # a holiday calendar failure must not block a replay fill
        return False


def _market_closed_live(position, now: datetime) -> bool:
    """True for a live-source booking made while the market was closed.

    An explicit future entry time is the hatch and never flags; only a
    proven-closed entry instant flags (calendar failure does not).
    """
    if str(getattr(position, "source", "") or "") != "live":
        return False
    raw_ts = getattr(position, "entry_ts", None)
    if raw_ts is None:
        return False
    entry_at = _as_ist(raw_ts)
    if entry_at > _as_ist(now):
        return False
    try:
        from trading.utils import is_market_open

        return not is_market_open(entry_at)
    except Exception:
        return False


class _BorrowedSession:
    """Read-only view of the request session for the lazy domain providers.

    ``SnapshotChainProvider`` closes the session it is given. The request owns
    this one, so closing is a no-op here.
    """

    def __init__(self, session):
        self._session = session

    def query(self, *args, **kwargs):
        return self._session.query(*args, **kwargs)

    def close(self) -> None:
        pass


def make_provider(db) -> CompositeChainProvider:
    """Snapshot → recorded files → opt-in Upstox active-contract history."""
    return CompositeChainProvider([
        SnapshotChainProvider(session_factory=lambda: _BorrowedSession(db)),
        FileChainProvider(),
        UpstoxChainProvider(
            resolve_key=upstox_resolve_key(),
            fetch_candles=upstox_fetch_candles(),
            enabled=upstox_history_enabled(),
        ),
    ])


try:  # Lane D expiry-aware resolver; fall back until it lands.
    from options_paper.spec import resolve_lot_size
except Exception:  # pragma: no cover - import guard for parallel landing
    resolve_lot_size = None  # type: ignore[assignment]


def _lot_size(db, underlying: str, expiry: str | None = None) -> int:
    """Resolve the CURRENT lot; never invent one.

    Precedence: the expiry-aware ``spec.resolve_lot_size`` when available
    and an expiry is known, then ``options_paper.spec.get_lot`` (static
    tables, then the live contract listing's default expiry, then the
    instruments master) and, only when that has no answer, this request's
    ``db`` master rows. Both master paths use ``_pick_master_lot``: the
    newest expiry encoded in ``trading_symbol`` beats the smallest
    historical lot, and ``trading_symbol`` is searched alongside ``name``
    because some NSE_FO rows have no name.
    """
    if resolve_lot_size is not None and expiry:
        try:
            return resolve_lot_size(underlying, expiry)
        except Exception:
            pass
    try:
        return get_lot(underlying)
    except KeyError:
        rows = [
            (row.lot_size, row.trading_symbol)
            for row in db.query(Instrument)
            .filter(
                Instrument.segment.like("NSE_FO%"),
                or_(
                    Instrument.trading_symbol.ilike(f"%{underlying}%"),
                    Instrument.name.ilike(f"%{underlying}%"),
                ),
            )
            .all()
        ]
        lot = _pick_master_lot(rows)
        if lot:
            return lot
    raise OrderError(
        f"underlying: no verified lot size for {underlying}; add it to options_paper.spec.STOCK_LOTS"
    )


def _leg_key(leg) -> str:
    opt = getattr(leg, "opt", None) or getattr(leg, "opt_type", "")
    return f"{float(leg.strike):g}-{str(opt).upper()}"


def _spec_identity(spec) -> tuple:
    """Canonical ``(action, opt, strike)`` key for duplicate detection.

    Numeric refs compare by value so ``82.5`` and ``82.50`` are the same leg;
    symbolic refs (ATM, ATM+2) compare by their normalised text.
    """
    ref = str(spec.strike).strip().upper().replace(" ", "")
    try:
        numeric = float(ref)
    except (TypeError, ValueError):
        numeric = None
    if numeric is not None and math.isfinite(numeric):
        return (spec.action, spec.opt, round(numeric, 6))
    return (spec.action, spec.opt, ref)


# Bounded replay requests truncate a cached FULL build (see
# ``_truncate_replay``) instead of keying on the raw requested end; the
# cache itself lives with the sessions cache at the top of this module.
def _parse_iso(value) -> datetime | None:
    if isinstance(value, datetime):
        return _as_ist(value)
    if isinstance(value, str) and value:
        try:
            return _as_ist(datetime.fromisoformat(value))
        except ValueError:
            return None
    return None


def _truncate_replay(result: ReplayResult, end: datetime,
                     *, owned: bool = False) -> ReplayResult | None:
    """A full result cut to ``end`` — or ``None`` when the cut would not
    reproduce a direct build (caller then builds with ``end``).

    Frames/legs/candles are prefixes of the full build, so truncation is
    exact whenever every leg has filled by ``end`` and a priced mark after
    a fill survives the cut (the engine's two refusal conditions). Summary
    unrealised/total and coverage are recomputed from the kept prefix.
    ``owned`` marks a caller-private copy (cache hit/leader value) that may
    be sliced in place instead of deep-copied first.
    """
    if result is None or result.skipped or not result.frames:
        return None
    end = _as_ist(end)
    fill_by_key: dict[str, datetime] = {}
    latest_fill: datetime | None = None
    for leg in result.legs or []:
        fill_at = _parse_iso(leg.get("fillTime"))
        if fill_at is None:
            return None
        fill_by_key[str(leg.get("key") or "")] = fill_at
        if latest_fill is None or fill_at > latest_fill:
            latest_fill = fill_at
    if latest_fill is not None and end < latest_fill:
        return None
    kept = 0
    priced_after_fill = False
    for frame in result.frames:
        frame_t = _parse_iso(frame.get("t"))
        if frame_t is None:
            return None
        if frame_t > end:
            break
        kept += 1
        if frame.get("priced"):
            for key, active in (frame.get("active") or {}).items():
                if active and key in fill_by_key and frame_t > fill_by_key[key]:
                    priced_after_fill = True
    if kept == 0 or not priced_after_fill:
        return None

    out = result if owned else copy.deepcopy(result)
    out.frames = out.frames[:kept]
    out.path = [
        point for point in out.path
        if (_parse_iso(point.get("t")) or end) <= end
    ]
    out.leg_candles = {
        key: [c for c in candles if (_parse_iso(c.get("t")) or end) <= end]
        for key, candles in (out.leg_candles or {}).items()
    }
    last_pnl = _finite(out.frames[-1].get("netPnl"))
    out.unrealized = _r2(last_pnl)
    out.total = out.unrealized
    effective = _parse_iso(result.effective_end)
    out.effective_end = end if (effective is None or effective > end) else effective
    frame_times = [_parse_iso(frame.get("t")) for frame in out.frames]
    gaps = [
        frame["t"] for frame in out.frames
        if not frame.get("priced") and any((frame.get("active") or {}).values())
    ]
    out.coverage = _coverage(
        frame_times, gaps,
        (result.coverage or {}).get("source") or result.source or "",
    )
    return out


def _shape_replay(result: ReplayResult, position_id: int | None = None) -> dict:
    """JSON payload matching ``normalizeOptionReplayResult`` in the client."""
    payload = result.as_dict()
    payload["positionId"] = position_id
    summary = dict(payload.get("summary") or {})
    summary["costs"] = summary.get("costsTotal", _r2(result.costs_total))
    summary.setdefault(
        "entryCosts", summary.get("costsTotal", _r2(result.costs_total)))
    summary.setdefault(
        "costsVersion",
        getattr(result, "costs_version", None) or COSTS_VERSION)
    payload["summary"] = summary
    # Nullable payoff bounds: ``None`` means unbounded on that side. The
    # unbounded flags are derived from the nulls unless a producer already
    # supplied them explicitly.
    payload.setdefault("maxProfit", None)
    payload.setdefault("maxLoss", None)
    if "maxProfitUnbounded" not in payload:
        payload["maxProfitUnbounded"] = payload.get("maxProfit") is None
    if "maxLossUnbounded" not in payload:
        payload["maxLossUnbounded"] = payload.get("maxLoss") is None
    payload.setdefault("frames", [])
    # Coverage truth fields are additive: fill only keys a producer did not
    # supply, never overwrite a producer's measured value (including None).
    coverage = dict(payload.get("coverage") or {})
    for key, default in (
        ("frames", 0),
        ("first", None),
        ("last", None),
        ("gaps", 0),
        ("gapList", []),
        ("expectedFrames", None),
        ("cadenceSec", None),
        ("distinctDays", 0),
        ("marketState", None),
        ("source", payload.get("source") or ""),
    ):
        coverage.setdefault(key, default)
    payload["coverage"] = coverage
    payload.setdefault("payoff", {"spots": [], "expiry": []})
    payload.setdefault("breakevens", [])
    payload.setdefault("legCandles", {})
    payload.setdefault("skipped", None)
    payload.setdefault("skippedCode", None)
    payload.setdefault("source", "")
    # Wire slimming: the engine keeps every field, but the payload drops
    # what the client normaliser ignores — the per-frame equity curve
    # (``path`` duplicates ``frames[].netPnl``), the frame-constant
    # ``netDebit`` and frame ``equity`` (== ``netPnl``), the summary's
    # duplicate coverage, ``stats``, and the top-level money duplicates
    # (canonical values stay in ``summary``). Observed-at/source frame
    # fields pass through verbatim (Lane B contract).
    payload.pop("path", None)
    payload.pop("stats", None)
    for duplicate in ("costsTotal", "realized", "unrealized", "total"):
        payload.pop(duplicate, None)
    summary.pop("coverage", None)
    for frame in payload.get("frames") or []:
        frame.pop("equity", None)
        frame.pop("netDebit", None)
    return payload


# ---------------------------------------------------------------------------
# Order validation and pricing
# ---------------------------------------------------------------------------
def parse_order(order: OptionPaperOrderRequest):
    """Validate the request; return (specs, underlying, expiry_date, expiry)."""
    try:
        underlying = safe_underlying(order.underlying)
    except ValueError:
        raise OrderError(f"underlying: invalid symbol {order.underlying!r}") from None
    expiry = str(order.expiry or "").strip()
    try:
        expiry_date = date.fromisoformat(expiry)
    except (TypeError, ValueError):
        raise OrderError(f"expiry must be YYYY-MM-DD, got {order.expiry!r}") from None
    if order.source == "live":
        today = _now().date()
        if expiry_date < today - _MAX_EXPIRY_PAST or expiry_date > today + _MAX_EXPIRY_FUTURE:
            raise OrderError(f"expiry: out of range {expiry!r}")

    if order.source == "replay" and order.entry_ts is None:
        raise OrderError("entryTs is required when source is 'replay'")

    legs = list(order.legs or [])
    if not 1 <= len(legs) <= 4:
        raise OrderError(f"legs must contain between 1 and 4 entries, got {len(legs)}")

    leg_expiries = {
        str(leg.expiry).strip()
        for leg in legs
        if leg.expiry and str(leg.expiry).strip()
    }
    if len(leg_expiries) > 1 or (leg_expiries and expiry not in leg_expiries):
        raise OrderError(
            f"expiry: all legs must share the order expiry {expiry}, got "
            f"{sorted(leg_expiries)}"
        )

    specs = []
    for leg in legs:
        raw = leg.model_dump()
        raw["opt"] = str(leg.opt).strip().upper()
        raw["action"] = str(leg.action).strip().upper()
        try:
            specs.append(structures.parse_leg_spec(raw))
        except ValueError as exc:
            raise OrderError(str(exc)) from None

    seen: set[tuple] = set()
    for spec in specs:
        identity = _spec_identity(spec)
        if identity in seen:
            raise OrderError(
                f"legs: duplicate {spec.action} {spec.opt} {spec.strike}"
            )
        seen.add(identity)
    return specs, underlying, expiry_date, expiry


def _replay_pricing(
    db, specs, underlying: str, expiry: str, entry_ts: datetime,
    slippage_ticks: float, end_ts: datetime | None = None,
):
    """Price a backdated structure from the provider at the requested time.

    ``end_ts`` bounds the replay (preview close valuation); when omitted the
    bound is ``_now()`` exactly as before, so live/position callers that pass
    nothing keep their existing behaviour.
    """
    lot_size = _lot_size(db, underlying, expiry)
    # Slippage arrives in TICKS; the engine adds points (1 tick = 0.05).
    slippage_points = max(_finite(slippage_ticks), 0.0) * 0.05
    requested_end = _as_ist(end_ts) if end_ts is not None else None
    now = _now()
    # The cache stores the FULL build (to ``now``); a bound beyond the
    # clock cannot be truncated to, so it (and any uncacheable window —
    # unprobeable fingerprint, Upstox tier) builds exactly as requested.
    cache_key = None
    if requested_end is None or requested_end <= now:
        cache_key = _preview_cache_key(
            db, specs, underlying, expiry, entry_ts, None,
            slippage_ticks, lot_size,
        )

    def _resolve_and_build(build_end):
        provider = make_provider(db)
        try:
            quote = provider.chain_at(underlying, expiry, entry_ts)
        except Exception as exc:  # provider must never turn an order into a 500
            raise OrderError(f"entryTs: chain data unavailable ({exc})") from None
        if quote is None:
            raise OrderError(
                f"entryTs: no chain snapshot for {underlying} {expiry} at "
                f"{_as_ist(entry_ts).isoformat()}"
            )
        _require_same_session(
            quote, entry_ts, "entryTs", f"{underlying} {expiry}"
        )
        spot = _require_spot(
            quote.spot,
            f"{underlying} {expiry} at {_as_ist(entry_ts).isoformat()}",
        )
        try:
            resolved = structures.resolve_legs(
                specs, spot, quote.ladder, lot_size)
        except ValueError as exc:
            raise OrderError(f"legs: {exc}") from None
        duck = [
            ReplayLeg(
                action=leg.action, opt=leg.opt, strike=leg.strike,
                lots=leg.lots, qty=leg.qty,
                underlying=underlying, expiry=expiry,
            )
            for leg in resolved
        ]
        replay = build_replay(
            legs=duck,
            entry_ts=_as_ist(entry_ts),
            end_ts=build_end,
            provider=provider,
            lot_size=lot_size,
            slippage_ticks=slippage_points,
            costs=True,
            underlying=underlying,
            expiry=expiry,
        )
        return spot, resolved, replay

    if cache_key is None:
        return _resolve_and_build(
            requested_end if requested_end is not None else now)

    def _build_full():
        spot_, resolved_, replay_ = _resolve_and_build(now)
        return (spot_, resolved_, replay_), not replay_.skipped

    spot, resolved, full = _replay_cache_get_or_build(cache_key, _build_full)
    if requested_end is None:
        return spot, resolved, full
    truncated = _truncate_replay(full, requested_end, owned=True)
    if truncated is not None:
        return spot, resolved, truncated
    # The cut cannot reproduce a direct build (before a fill / no priced
    # mark after it): build exactly to the bound from the resolved legs.
    duck_legs = [
        ReplayLeg(
            action=leg.action, opt=leg.opt, strike=leg.strike, lots=leg.lots,
            qty=leg.qty, underlying=underlying, expiry=expiry,
        )
        for leg in resolved
    ]
    replay = build_replay(
        legs=duck_legs,
        entry_ts=_as_ist(entry_ts),
        end_ts=requested_end,
        provider=make_provider(db),
        lot_size=lot_size,
        slippage_ticks=slippage_points,
        costs=True,
        underlying=underlying,
        expiry=expiry,
    )
    return spot, resolved, replay


async def _live_pricing(
    db, specs, underlying: str, expiry: str, slippage_ticks: float, legs,
):
    """Price a structure from the CURRENT live chain (no duplicated HTTP code)."""
    from api.options import _fetch_chain_rows

    chain, spot = await _fetch_chain_rows(underlying, expiry)
    chain = list(chain or [])
    spot = _require_spot(spot, f"live chain for {underlying} {expiry}")
    ladder = [row.get("strike") for row in chain if row.get("strike") is not None]
    lot_size = _lot_size(db, underlying, expiry)
    try:
        resolved = structures.resolve_legs(specs, spot, ladder, lot_size)
    except ValueError as exc:
        raise OrderError(f"legs: {exc}") from None

    by_key: dict[tuple[float, str], dict] = {}
    for row in chain:
        for opt in ("CE", "PE"):
            contract = row.get(opt.lower()) or {}
            by_key[(float(row["strike"]), opt)] = contract

    # Slippage arrives in TICKS; fills are priced in points (1 tick = 0.05).
    slip = max(_finite(slippage_ticks), 0.0) * 0.05
    filled = []
    keys = []
    for i, leg in enumerate(resolved):
        contract = by_key.get((leg.strike, leg.opt))
        ltp = _finite(((contract or {}).get("market_data") or {}).get("ltp"))
        if not ltp > 0:
            raise OrderError(
                f"legs: strike {leg.strike:g} {leg.opt} is unpriced in the live chain"
            )
        sign = structures.leg_sign(leg.action)
        fill = max(ltp + sign * slip, 0.0)
        instrument_key = str(legs[i].instrument_key or "").strip() or str(
            (contract or {}).get("instrument_key") or ""
        )
        filled.append(
            structures.ResolvedLeg(
                action=leg.action, opt=leg.opt, strike=leg.strike, lots=leg.lots,
                qty=leg.qty, entry_premium=fill,
            )
        )
        keys.append(instrument_key)
    return _finite(spot), resolved, filled, keys


def _metrics(filled):
    """Gross payoff, costs and breakevens for filled legs."""
    spots = structures.default_spot_range(filled)
    payoff = structures.payoff_curve(filled, spots) if spots else []
    if spots:
        max_profit, max_loss = structures.max_profit_loss(filled, spots[0], spots[-1])
        breakevens = structures.breakevens(filled, spots[0], spots[-1])
    else:
        max_profit = max_loss = 0.0
        breakevens = []
    costs = 0.0
    for leg in filled:
        costs += option_entry_cost(
            leg.entry_premium, leg.qty, is_short=leg.action == "SELL"
        )["costs"]
    return {
        "net_debit": structures.net_entry_cost(filled),
        "costs": costs,
        "max_profit": max_profit,
        "max_loss": max_loss,
        "breakevens": breakevens,
        "spots": spots,
        "payoff": payoff,
    }


def _live_preview_legs(filled) -> list[dict]:
    """Leg dicts for a live dry-run preview, shaped like engine replay legs.

    Carries the same ``key``/``entryCosts``/``entryCostBreakdown``/
    ``costsVersion`` fields the replay engine emits, so a consumer can treat
    preview and replay legs uniformly. Keys are derived from the raw strikes
    (mirroring ``_frame_keys`` uniquification) before rounding for the wire.
    """
    legs = []
    for leg in filled:
        cost = option_entry_cost(
            leg.entry_premium, leg.qty, is_short=(leg.action == "SELL"))
        breakdown = cost.get("breakdown") or {}
        legs.append({
            "action": leg.action, "opt": leg.opt, "strike": leg.strike,
            "lots": leg.lots, "qty": leg.qty,
            "entryPremium": _r2(leg.entry_premium),
            "entryCosts": _r2(cost["costs"]),
            "entryCostBreakdown": {
                field: _r2(breakdown.get(field, 0.0) or 0.0)
                for field in ("brokerage", "txn", "sebi", "ipft", "gst",
                              "stamp", "stt", "total")
            },
            "costsVersion": str(cost.get("costs_version") or COSTS_VERSION),
        })
    keyed = [{"key": key, **leg}
             for leg, key in zip(legs, _replay_leg_keys(legs, {}))]
    for leg in keyed:
        leg["strike"] = _r2(leg["strike"])
    return keyed


def _place_order_persist(
    db,
    *,
    user_id: int,
    order: OptionPaperOrderRequest,
    underlying: str,
    expiry: str,
    entry_ts: datetime,
    entry_spot: float,
    specs,
    filled,
    instrument_keys,
    metrics: dict,
    market_closed_live: bool,
    slippage: float,
) -> dict:
    position = OptionPaperPosition(
        user_id=user_id,
        source=order.source,
        status="open",
        underlying=underlying,
        expiry=expiry,
        name=str(order.name or "")[:120],
        entry_ts=entry_ts,
        entry_spot=float(entry_spot or 0.0),
        lots=max(spec.lots for spec in specs),
        net_debit=metrics["net_debit"],
        costs_est=metrics["costs"],
        max_profit=metrics["max_profit"],
        max_loss=metrics["max_loss"],
        breakevens=json.dumps(metrics["breakevens"]),
        realized_pnl=0.0,
        close_reason="",
        notes=str(order.notes or "")[:500],
        comment=str(order.comment or "")[:1000],
    )
    db.add(position)
    db.flush()
    for leg, instrument_key in zip(filled, instrument_keys):
        db.add(
            OptionPaperLeg(
                position_id=position.id,
                action=leg.action,
                opt_type=leg.opt,
                strike=leg.strike,
                lots=leg.lots,
                qty=leg.qty,
                instrument_key=instrument_key or None,
                entry_premium=leg.entry_premium,
                mark_premium=leg.entry_premium,
                mark_ts=entry_ts,
                exit_premium=None,
            )
        )
    db.commit()
    db.refresh(position)
    position_payload = serialize_position(db, position)
    # No slippage column exists; the placement response carries the wire
    # fields (later reads cannot recover them — see R8 report).
    position_payload["slippageTicks"] = slippage
    position_payload["slippagePoints"] = slippage * 0.05
    if market_closed_live:
        position_payload["marketClosed"] = True
    return {
        "dryRun": False,
        "position": position_payload,
        "replay": None,
    }


async def place_order(db, user_id: int, order: OptionPaperOrderRequest) -> dict:
    """Place (or preview) a live or backdated multi-leg paper order."""
    specs, underlying, _expiry_date, expiry = parse_order(order)
    # Minute resolution keeps two identical dry runs byte-for-byte equal.
    entry_ts = _as_ist(order.entry_ts) if order.entry_ts else _now().replace(
        second=0, microsecond=0
    )
    slippage = _finite(order.slippage_ticks)
    requested_end = (
        _as_ist(order.end_ts) if getattr(order, "end_ts", None) else None
    )
    market_closed_live = False

    if order.source == "replay":
        # Replay pricing is a provider scan — always off the event-loop
        # thread (the Upstox seams need it for asyncio.run, and flag-off
        # previews blocked the loop for the whole build). The providers'
        # shared caches are lock-guarded and each call builds its own
        # provider instance, so the worker thread is safe here.
        entry_spot, resolved, replay = await asyncio.to_thread(
            _replay_pricing, db, specs, underlying, expiry, entry_ts,
            slippage, requested_end,
        )
        if replay.skipped:
            payload = _shape_replay(replay)
            if order.dry_run:
                if requested_end is not None:
                    payload["endTs"] = requested_end.isoformat()
                return {"dryRun": True, "position": None, "replay": payload}
            raise OrderError(f"entryTs: replay could not be built ({replay.skipped})")

        # Contract identity needs all three parts: BUY CE and BUY PE at the
        # same strike are different fills and used to share one premium.
        fill_by_key: dict[tuple[str, str, float], float] = {}
        for leg in replay.legs:
            fill_by_key[(
                str(leg.get("action", "")).upper(),
                str(leg.get("opt", "")).upper(),
                round(float(leg.get("strike", 0)), 2),
            )] = float(leg.get("entryPremium") or 0.0)
        filled = []
        for leg in resolved:
            fill = fill_by_key.get((leg.action, leg.opt, round(leg.strike, 2)))
            if fill is None:
                raise OrderError(
                    f"legs: no replay fill for strike {leg.strike:g} {leg.opt}"
                )
            filled.append(
                structures.ResolvedLeg(
                    action=leg.action, opt=leg.opt, strike=leg.strike, lots=leg.lots,
                    qty=leg.qty, entry_premium=fill,
                )
            )
        instrument_keys = [str(leg.instrument_key or "") for leg in order.legs]
    else:
        # R6 decision (evidence: a hard gate broke 5 api pins incl. 3
        # validation messages it pre-empted): flag after-hours live
        # bookings instead of refusing them. An explicit future entry
        # time is the exception hatch and is never flagged.
        _future_entry = (
            _as_ist(order.entry_ts) if order.entry_ts else None)
        market_closed_live = not _market_open_now() and not (
            _future_entry is not None and _future_entry > _now())
        entry_spot, resolved, filled, instrument_keys = await _live_pricing(
            db, specs, underlying, expiry, slippage, list(order.legs or [])
        )
        replay = None

    # A replay preview renders the engine result itself; computing payoff
    # metrics from the fills just to discard them was pure waste.
    metrics = None if (order.dry_run and replay is not None) else _metrics(filled)
    if order.dry_run:
        preview = replay if replay is not None else ReplayResult(
            underlying=underlying,
            expiry=expiry,
            entry_time=entry_ts,
            legs=_live_preview_legs(filled),
            frames=[],
            path=[],
            net_debit=metrics["net_debit"],
            max_profit=metrics["max_profit"],
            max_loss=metrics["max_loss"],
            breakevens=metrics["breakevens"],
            costs_total=metrics["costs"],
            coverage={
                "frames": 0, "first": None, "last": None, "gaps": 0,
                "gapList": [], "expectedFrames": None, "cadenceSec": None,
                "distinctDays": 0, "marketState": None, "source": "live",
            },
            payoff={"spots": metrics["spots"], "expiry": metrics["payoff"]},
            source="live",
        )
        payload = _shape_replay(preview)
        if replay is not None:
            # A replay preview carries the same close-bound view as
            # ``replay_for_position``: exit costs booked at the requested
            # bound (``endTs``), or at the last frame when none was supplied
            # (deterministic, minute-granular — no wall-clock leak). A
            # requested bound past the last recorded frame carries the
            # engine's clamped end instead (see ``build_replay``).
            view_end = requested_end
            if view_end is not None:
                clamped = getattr(preview, "effective_end", None)
                if clamped is not None:
                    clamped = _as_ist(clamped)
                    if clamped < view_end:
                        view_end = clamped
            if view_end is None and preview.frames:
                try:
                    view_end = _as_ist(
                        datetime.fromisoformat(preview.frames[-1]["t"])
                    )
                except (TypeError, ValueError, KeyError):
                    view_end = None
            if view_end is not None:
                payload["summary"].update(_closed_at_view(preview, view_end))
            if requested_end is not None:
                payload["endTs"] = (
                    view_end.isoformat() if view_end is not None
                    else requested_end.isoformat()
                )
        return {
            "dryRun": True,
            "position": None,
            "replay": payload,
        }

    return await asyncio.to_thread(
        _place_order_persist,
        db,
        user_id=user_id,
        order=order,
        underlying=underlying,
        expiry=expiry,
        entry_ts=entry_ts,
        entry_spot=float(entry_spot or 0.0),
        specs=specs,
        filled=filled,
        instrument_keys=instrument_keys,
        metrics=metrics,
        market_closed_live=market_closed_live,
        slippage=slippage,
    )


# ---------------------------------------------------------------------------
# Staggered leg additions
# ---------------------------------------------------------------------------
def _add_leg_precheck(db, position, payload: AddLegRequest) -> dict:
    if position.status != "open":
        raise OrderError(f"status: position is already {position.status}")
    if len(position.legs) >= 4:
        raise OrderError(
            f"legs: a position holds at most 4 legs, got {len(position.legs) + 1}"
        )
    if payload.expiry and str(payload.expiry).strip() != str(position.expiry).strip():
        raise OrderError(f"expiry: leg must match position expiry {position.expiry}")
    if payload.underlying:
        try:
            requested_underlying = safe_underlying(payload.underlying)
        except ValueError:
            raise OrderError(f"underlying: invalid symbol {payload.underlying!r}") from None
        if requested_underlying != str(position.underlying).upper():
            raise OrderError(
                f"underlying: leg must match position underlying {position.underlying}"
            )

    raw = payload.model_dump()
    raw["opt"] = str(payload.opt).strip().upper()
    raw["action"] = str(payload.action).strip().upper()
    try:
        spec = structures.parse_leg_spec(raw)
    except ValueError as exc:
        raise OrderError(str(exc)) from None

    def _duplicate(action: str, opt: str, strike: float) -> bool:
        identity = (action, opt, round(float(strike), 2))
        return any(
            (str(item.action).upper(), str(item.opt_type).upper(),
             round(float(item.strike), 2)) == identity
            for item in position.legs
        )

    # A numeric strike is its own identity; symbolic refs need a ladder first.
    try:
        numeric_strike = float(spec.strike)
    except (TypeError, ValueError):
        numeric_strike = None
    if numeric_strike is not None and _duplicate(spec.action, spec.opt, numeric_strike):
        raise OrderError(
            f"legs: duplicate {spec.action} {spec.opt} {float(numeric_strike):g}"
        )

    entry_ts = (
        _as_ist(payload.entry_ts) if payload.entry_ts
        else _now().replace(second=0, microsecond=0)
    )
    position_entry = _as_ist(position.entry_ts) if position.entry_ts else None
    if position_entry is not None and entry_ts < position_entry:
        raise OrderError(
            f"entryTs: a staggered leg cannot be entered before the position "
            f"entry {position_entry.isoformat()}"
        )
    return {
        "spec": spec,
        "entry_ts": entry_ts,
        "underlying": str(position.underlying),
        "expiry": str(position.expiry),
        "use_live": payload.entry_ts is None and _market_open_now(),
    }


def _add_leg_price_from_chain(db, position, payload: AddLegRequest, plan: dict) -> dict:
    spec = plan["spec"]
    entry_ts = plan["entry_ts"]
    underlying = plan["underlying"]
    expiry = plan["expiry"]
    provider = make_provider(db)
    try:
        quote = provider.chain_at(underlying, expiry, entry_ts)
    except Exception as exc:
        raise OrderError(f"entryTs: chain data unavailable ({exc})") from None
    if quote is None:
        raise OrderError(
            f"entryTs: no chain snapshot for {underlying} {expiry} at "
            f"{entry_ts.isoformat()}"
        )
    _require_same_session(
        quote, entry_ts, "entryTs", f"{underlying} {expiry}"
    )
    spot = _require_spot(
        quote.spot, f"{underlying} {expiry} at {entry_ts.isoformat()}"
    )
    try:
        resolved = structures.resolve_legs(
            [spec], spot, quote.ladder, _lot_size(db, underlying, expiry)
        )
    except ValueError as exc:
        raise OrderError(f"strike: {exc}") from None
    new_leg = resolved[0]
    strike, qty = float(new_leg.strike), int(new_leg.qty)
    try:
        premium = float(quote.premiums.get((new_leg.strike, new_leg.opt)))
    except (TypeError, ValueError):
        premium = 0.0
    if not premium > 0:
        raise OrderError(
            f"strike: {strike:g} {new_leg.opt} is unpriced at {entry_ts.isoformat()}"
        )
    return {
        "strike": strike,
        "premium": premium,
        "qty": qty,
        "instrument_key": str(payload.instrument_key or "").strip() or None,
    }


def _add_leg_persist(db, position, plan: dict, pricing: dict) -> dict:
    spec = plan["spec"]
    entry_ts = plan["entry_ts"]
    strike = float(pricing["strike"])
    premium = float(pricing["premium"])
    qty = int(pricing["qty"])
    instrument_key = pricing.get("instrument_key")

    identity = (spec.action, spec.opt, round(float(strike), 2))
    for item in position.legs:
        if (
            str(item.action).upper(),
            str(item.opt_type).upper(),
            round(float(item.strike), 2),
        ) == identity:
            raise OrderError(
                f"legs: duplicate {spec.action} {spec.opt} {float(strike):g}"
            )

    leg = OptionPaperLeg(
        position=position,
        action=spec.action,
        opt_type=spec.opt,
        strike=strike,
        lots=spec.lots,
        qty=qty,
        instrument_key=instrument_key,
        entry_premium=premium,
        mark_premium=premium,
        mark_ts=entry_ts,
        exit_premium=None,
    )
    if leg not in position.legs:
        position.legs.append(leg)
    leg.entry_ts = entry_ts
    db.add(leg)

    filled = [
        structures.ResolvedLeg(
            action=str(item.action).upper(), opt=str(item.opt_type).upper(),
            strike=float(item.strike), lots=int(item.lots), qty=int(item.qty),
            entry_premium=float(item.entry_premium),
        )
        for item in position.legs
    ]
    metrics = _metrics(filled)
    position.net_debit = metrics["net_debit"]
    position.costs_est = metrics["costs"]
    position.max_profit = metrics["max_profit"]
    position.max_loss = metrics["max_loss"]
    position.breakevens = json.dumps(metrics["breakevens"])
    db.commit()
    db.refresh(position)
    return serialize_position(db, position)


async def add_leg(db, position, payload: AddLegRequest) -> dict:
    """Append one leg at its own entry time and reprice the whole structure."""
    plan = await asyncio.to_thread(_add_leg_precheck, db, position, payload)
    if plan["use_live"]:
        _spot, resolved, filled, keys = await _live_pricing(
            db, [plan["spec"]], plan["underlying"], plan["expiry"], 0.0, [payload]
        )
        pricing = {
            "strike": float(resolved[0].strike),
            "premium": float(filled[0].entry_premium),
            "qty": int(filled[0].qty),
            "instrument_key": str(keys[0] or "").strip() or None,
        }
    else:
        pricing = await asyncio.to_thread(
            _add_leg_price_from_chain, db, position, payload, plan
        )
    return await asyncio.to_thread(_add_leg_persist, db, position, plan, pricing)


# ---------------------------------------------------------------------------
# Marks, P&L and projection
# ---------------------------------------------------------------------------
def _latest_snapshot(db, position, leg, as_of: datetime | None = None):
    query = db.query(OptionChainSnapshot).filter(
        OptionChainSnapshot.underlying == position.underlying,
        OptionChainSnapshot.expiry == position.expiry,
        OptionChainSnapshot.strike == leg.strike,
        OptionChainSnapshot.side == leg.opt_type,
        OptionChainSnapshot.ltp.isnot(None),
        OptionChainSnapshot.ltp > 0,
    )
    if as_of is not None:
        query = query.filter(OptionChainSnapshot.ts <= _wall(as_of))
    return query.order_by(OptionChainSnapshot.ts.desc()).first()


def _file_latest_mark(position, leg, as_of: datetime, days: int):
    """Latest priced recorded-file print for the held contract, or ``None``."""
    try:
        series = FileChainProvider().premium_series(
            position.underlying, position.expiry, float(leg.strike),
            str(leg.opt_type).upper(), as_of - timedelta(days=days), as_of,
        ) or []
    except Exception:
        return None
    best = None
    for ts, premium, priced in series:
        px = _finite(premium)
        if priced and px > 0:
            when = _as_ist(ts)
            if when <= as_of:
                best = (px, when)
    return best


def _mark_detail(
    db, position, leg, as_of: datetime | None = None
) -> dict:
    """Composite mark for the held contract: snapshot first, file fills.

    Candidates are the latest DB snapshot print (any age, as before) and
    the latest priced recorded-file print; the newest observation wins,
    ties go to the snapshot (replay composite precedence). The file is
    searched over the providers' 5-day lookback, extended to
    ``MAX_WINDOW`` when that finds nothing and the snapshot is missing
    or older than the lookback. With no candidate the stored
    mark/entry price is returned flagged ``stored`` — callers must not
    silently book that as a market exit.
    """
    as_of = _as_ist(as_of or _now())
    candidates = []  # (ts, priority, premium, source); lower priority wins ties
    row = _latest_snapshot(db, position, leg, as_of=as_of)
    snap_ts = None
    if row is not None and row.ts is not None and _finite(row.ltp) > 0:
        snap_ts = _as_ist(row.ts)
        candidates.append((snap_ts, 0, _finite(row.ltp), "snapshot"))
    file_hit = _file_latest_mark(position, leg, as_of, days=5)
    if file_hit is not None:
        candidates.append((file_hit[1], 1, file_hit[0], "file"))
    elif snap_ts is None or snap_ts < as_of - _MARK_STALE_AFTER:
        file_hit = _file_latest_mark(position, leg, as_of, days=MAX_WINDOW.days)
        if file_hit is not None:
            candidates.append((file_hit[1], 1, file_hit[0], "file"))
    if candidates:
        when, _prio, premium, source = max(
            candidates, key=lambda c: (c[0], -c[1]))
        age = max(0, int((as_of - when).total_seconds()))
        return {
            "premium": _finite(premium), "ts": when, "source": source,
            "stale": age > _MARK_STALE_AFTER.total_seconds(), "ageSec": age,
        }
    stored = leg.mark_premium
    return {
        "premium": (_finite(stored) if stored is not None
                    else _finite(leg.entry_premium)),
        "ts": None, "source": "stored", "stale": True, "ageSec": None,
    }


def _mark_for(
    db, position, leg, as_of: datetime | None = None
) -> tuple[float, str | None]:
    """Mark the held contract from the chain — never the drifting ATM.

    ``as_of`` stops a backdated position from being marked with a print that
    did not exist yet. A replay read or close passes its own bound.
    """
    detail = _mark_detail(db, position, leg, as_of=as_of)
    when = detail["ts"]
    return detail["premium"], when.isoformat() if when else None


def _dte(position) -> int:
    try:
        return max(0, (date.fromisoformat(position.expiry) - _now().date()).days)
    except (TypeError, ValueError):
        return 0


def serialize_position(db, position) -> dict:
    """Model ``to_dict()`` plus legs, live marks, P&L and DTE."""
    now = _now()
    base = position.to_dict()
    legs = []
    for leg in position.legs:
        row = leg.to_dict()
        if not row.get("entryTs"):
            ts = _leg_entry_time(position, leg)
            row["entryTs"] = ts.isoformat() if ts else None
        if position.status == "open":
            detail = _mark_detail(db, position, leg, as_of=now)
            premium = detail["premium"]
            mark_ts = detail["ts"].isoformat() if detail["ts"] else None
            row["markSource"] = detail["source"]
            row["markStale"] = detail["stale"]
            row["markAgeSec"] = detail["ageSec"]
        else:
            premium = float(
                leg.exit_premium if leg.exit_premium is not None
                else (leg.mark_premium if leg.mark_premium is not None else leg.entry_premium)
            )
            mark_ts = row.get("markTs")
            row["markSource"] = "stored"
            row["markStale"] = False
            row["markAgeSec"] = None
        row["markPremium"] = _r2(premium)
        if mark_ts:
            row["markTs"] = mark_ts
        # R8/R12 wire: entry-cost shape from the STORED entry premium
        # (same fields replay legs carry); fillTime falls back to the
        # leg's effective entry time — no fill-time column exists.
        _cost = option_entry_cost(
            _finite(leg.entry_premium), int(leg.qty or 0),
            is_short=str(leg.action).upper() == "SELL")
        row["entryCosts"] = _r2(_cost["costs"])
        row["costsVersion"] = str(_cost.get("costs_version") or COSTS_VERSION)
        row["entryCostBreakdown"] = _entry_cost_breakdown(
            _cost.get("breakdown"))
        _fill_ts = _leg_entry_time(position, leg)
        row["fillTime"] = _fill_ts.isoformat() if _fill_ts else row.get("entryTs")
        legs.append(row)

    gross = sum(
        structures.leg_sign(leg["action"])
        * (float(leg["markPremium"]) - float(leg["entryPremium"] or 0.0))
        * int(leg["qty"] or 0)
        for leg in legs
    )
    costs = 0.0
    for item in legs:
        qty = int(item["qty"] or 0)
        if qty > 0:
            costs += option_entry_cost(
                float(item["entryPremium"] or 0.0), qty,
                is_short=str(item["action"]).upper() == "SELL",
            )["costs"]
    unrealized = _r2(gross - costs) if position.status == "open" else 0.0
    realized = float(position.realized_pnl or 0.0)

    spot_row = (
        db.query(OptionChainSnapshot)
        .filter(
            OptionChainSnapshot.underlying == position.underlying,
            OptionChainSnapshot.expiry == position.expiry,
            OptionChainSnapshot.spot.isnot(None),
            OptionChainSnapshot.ts <= _wall(now),
        )
        .order_by(OptionChainSnapshot.ts.desc())
        .first()
    )
    mark_spot = (_finite(spot_row.spot) if spot_row and spot_row.spot
                 else _finite(position.entry_spot))
    spot_observed_at = (
        _as_ist(spot_row.ts)
        if spot_row is not None and spot_row.spot and spot_row.ts else None)
    # R11: composite spot (snapshot -> file) competes by observation time.
    try:
        got = make_provider(db).spot_at(
            str(position.underlying), str(position.expiry), now)
    except Exception:
        got = None
    if got is not None and got[0] and _finite(got[0]) > 0:
        composite_at = _as_ist(got[1])
        if spot_observed_at is None or composite_at > spot_observed_at:
            mark_spot = _finite(got[0])
            spot_observed_at = composite_at
    # Stored costs_est surfaces when present; computed only for legacy
    # rows missing it. Unrealized keeps the computed basis as before.
    stored_costs = _finite(position.costs_est) if position.costs_est else 0.0
    base.update({
        "legs": legs,
        "costsEst": _r2(stored_costs if stored_costs > 0 else costs),
        "unrealizedPnl": unrealized,
        "totalPnl": _r2(realized + unrealized),
        "markSpot": mark_spot,
        "spotObservedAt": (
            spot_observed_at.isoformat() if spot_observed_at else None),
        "markTs": max((leg["markTs"] for leg in legs if leg.get("markTs")), default=None),
        "dte": _dte(position),
    })
    if _market_closed_live(position, now):
        base["marketClosed"] = True
    return base


# ---------------------------------------------------------------------------
# Close / trade projection
# ---------------------------------------------------------------------------
def _override_premium(leg, premiums: dict[str, float], index: int = 0) -> float | None:
    base = _leg_key(leg)
    action = str(getattr(leg, "action", "")).upper()
    keys = (
        str(leg.id),
        # Collision-safe replay keys (strike-opt-ACTION-index) come first so a
        # same-strike buy/sell pair can be exited at different premiums.
        f"{base}-{action}-{index}",
        f"{base}-{action}",
        base,
        f"{leg.opt_type.upper()}-{float(leg.strike):g}",
        f"{float(leg.strike):g}",
    )
    for key in keys:
        if key in premiums:
            raw = _finite(premiums[key], default=float("nan"))
            if not math.isfinite(raw):
                raise OrderError(f"premiums: invalid premium for leg {key}")
            return raw
    return None


def _book_trade(db, position, leg, entry_px, exit_px, cost, now, reason, notes,
                entry_time=None) -> None:
    """Project one leg exit into the canonical trades table."""
    source = "options_paper_replay" if position.source == "replay" else "options_paper_ui"
    db.add(
        Trade(
            user_id=position.user_id,
            bot_id=None,
            strategy_id=None,
            strategy_name="options_paper_ui",
            symbol=option_symbol(position.underlying, position.expiry, leg.strike, leg.opt_type),
            side=str(leg.action).upper(),
            quantity=int(leg.qty),
            entry_price=entry_px,
            entry_time=entry_time or position.entry_ts,
            exit_price=exit_px,
            exit_time=now,
            pnl=float(cost["gross_pnl"]),
            pnl_pct=round(float(cost["net_pnl"]) / max(entry_px * int(leg.qty), 1.0) * 100.0, 4),
            costs=float(cost["costs"]),
            net_pnl=float(cost["net_pnl"]),
            exit_reason=reason,
            source=source,
            reason=f"{reason} | {position.name or position.underlying}".strip()[:500],
            notes=f"costs_version={cost.get('costs_version') or COSTS_VERSION}; {notes}"[:500],
            is_test=False,
            stop_loss=0.0,
            take_profit=0.0,
            peak_price=0.0,
            low_price=0.0,
        )
    )


def _expiry_spot(db, position, as_of: datetime | None = None) -> float | None:
    """Latest usable spot print for the contract at/before ``as_of``."""
    query = db.query(OptionChainSnapshot).filter(
        OptionChainSnapshot.underlying == position.underlying,
        OptionChainSnapshot.expiry == position.expiry,
        OptionChainSnapshot.spot.isnot(None),
        OptionChainSnapshot.spot > 0,
    )
    if as_of is not None:
        query = query.filter(OptionChainSnapshot.ts <= _wall(as_of))
    spot_row = query.order_by(OptionChainSnapshot.ts.desc()).first()
    if spot_row is None or not spot_row.spot or spot_row.spot <= 0:
        return None
    return _finite(spot_row.spot)


def _expiry_intrinsic(
    db, position, leg, as_of: datetime | None = None
) -> tuple[float, bool]:
    """Settlement value is intrinsic at expiry, not the last traded premium."""
    spot = _expiry_spot(db, position, as_of)
    if spot is None:
        return 0.0, False
    value = structures.intrinsic(str(leg.opt_type).upper(), float(leg.strike),
                                 spot)
    return float(value), True


def _settlement_summary(db, position, as_of: datetime) -> tuple[float, float | None]:
    """Expiry settlement net for a position, computed read-only.

    Shares ``settle_expired``'s exact math (``_expiry_intrinsic`` per leg
    plus ``option_round_trip_cost`` at the booked entry premium) without
    claiming the row or booking trades, so replay shaping can reconcile
    an expired-but-open position to the number settlement will book.
    """
    spot = _expiry_spot(db, position, as_of)
    realized = 0.0
    for leg in position.legs or []:
        exit_px, _has_spot = _expiry_intrinsic(db, position, leg, as_of=as_of)
        realized += float(option_round_trip_cost(
            _finite(leg.entry_premium), exit_px, int(leg.qty),
            is_short=(str(leg.action).upper() == "SELL"),
        )["net_pnl"])
    return _r2(realized), spot


def _settlement_applies(position, now: datetime) -> bool:
    """Settled, or open past expiry (settlement pending on next read)."""
    status = str(getattr(position, "status", "") or "")
    if status == "expired":
        return True
    if status != "open":
        return False
    try:
        expiry_date = date.fromisoformat(str(position.expiry)[:10])
    except (TypeError, ValueError):
        return False
    return expiry_date < _as_ist(now).date()


def settle_expired(db, user_id: int | None = None) -> int:
    """Settle positions whose expiry has passed (lazy, concurrency-safe).

    The UI polls positions, so settlement runs on read. A conditional UPDATE
    claims each row before any trade is booked, so two concurrent polls cannot
    insert the same trade twice. OTM legs settle intrinsic (zero), never at a
    stale traded premium.
    """
    now = _now()
    today = now.date()
    query = db.query(OptionPaperPosition).filter(OptionPaperPosition.status == "open")
    if user_id is not None:
        query = query.filter(OptionPaperPosition.user_id == user_id)
    settled = 0
    for position in query.all():
        try:
            expiry_date = date.fromisoformat(str(position.expiry)[:10])
        except (TypeError, ValueError):
            continue
        if expiry_date >= today:
            continue
        claimed = (
            db.query(OptionPaperPosition)
            .filter(OptionPaperPosition.id == position.id,
                    OptionPaperPosition.status == "open")
            .update({"status": "settling"}, synchronize_session=False)
        )
        if not claimed:
            continue
        realized = 0.0
        for leg in position.legs:
            exit_px, has_spot = _expiry_intrinsic(db, position, leg, as_of=now)
            entry_px = _finite(leg.entry_premium)
            cost = option_round_trip_cost(
                entry_px, exit_px, int(leg.qty),
                is_short=(str(leg.action).upper() == "SELL"),
            )
            leg.exit_premium = exit_px
            leg.mark_premium = exit_px
            leg.mark_ts = now
            realized += float(cost["net_pnl"])
            note = (
                f"expiry settlement: {leg.action} {leg.qty} {leg.opt_type} "
                f"{float(leg.strike):g} {entry_px:.2f}->{exit_px:.2f}"
                + ("" if has_spot else " (no final spot; intrinsic=0)")
            )
            _book_trade(
                db, position, leg, entry_px, exit_px, cost, now, "EXPIRED",
                note, entry_time=_leg_entry_time(position, leg),
            )
        position.realized_pnl = _r2(realized)
        position.status = "expired"
        position.close_reason = "EXPIRED"
        position.closed_at = now
        settled += 1
    if settled:
        db.commit()
    return settled


def close_position(db, position, premiums: dict[str, float] | None) -> dict:
    """Exit at supplied/current marks, book costs and project into ``trades``.

    The row is claimed by a conditional UPDATE before any Trade is inserted.
    Two readers holding a stale 'open' object cannot both book the same exit;
    the loser sees zero claimed rows and gets a 400 instead of a duplicate.
    """
    if position.status != "open":
        raise OrderError(f"status: position is already {position.status}")
    claimed = (
        db.query(OptionPaperPosition)
        .filter(OptionPaperPosition.id == position.id,
                OptionPaperPosition.status == "open")
        .update({"status": "closing"}, synchronize_session=False)
    )
    if not claimed:
        fresh = db.query(OptionPaperPosition.status).filter(
            OptionPaperPosition.id == position.id).scalar()
        raise OrderError(f"status: position is already {fresh or 'closed'}")

    premium_map = dict(premiums or {})
    try:
        now = _now()
        realized = 0.0
        for index, leg in enumerate(position.legs):
            override = _override_premium(leg, premium_map, index)
            if override is not None and (not math.isfinite(override) or override < 0):
                raise OrderError("premiums: an exit premium cannot be negative or non-finite")
            if override is not None:
                exit_px = override
            else:
                detail = _mark_detail(db, position, leg, as_of=now)
                if detail["source"] == "stored":
                    raise OrderError(
                        f"premiums: no market mark available for "
                        f"{float(leg.strike):g} {leg.opt_type} "
                        f"{position.underlying} at or before "
                        f"{now.isoformat()}; refusing to book an exit at "
                        f"the entry price"
                    )
                exit_px = detail["premium"]
            exit_px = _finite(exit_px)
            entry_px = _finite(leg.entry_premium)
            is_short = str(leg.action).upper() == "SELL"
            cost = option_round_trip_cost(entry_px, exit_px, int(leg.qty), is_short=is_short)
            leg.exit_premium = exit_px
            leg.mark_premium = exit_px
            leg.mark_ts = now
            realized += _finite(cost["net_pnl"])
            note = (
                f"manual exit: {leg.action} {leg.qty} {leg.opt_type} "
                f"{float(leg.strike):g} {entry_px:.2f}->{exit_px:.2f}"
            )
            _book_trade(
                db, position, leg, entry_px, exit_px, cost, now, "MANUAL",
                note, entry_time=_leg_entry_time(position, leg),
            )

        position.realized_pnl = _r2(realized)
        position.status = "closed"
        position.close_reason = "MANUAL"
        position.closed_at = now
        # A caller may hold a detached/stale object; persist the final state
        # through an explicit UPDATE, not ORM dirty tracking on that object.
        db.query(OptionPaperPosition).filter(
            OptionPaperPosition.id == position.id
        ).update({
            "realized_pnl": position.realized_pnl,
            "status": "closed",
            "close_reason": "MANUAL",
            "closed_at": now,
        }, synchronize_session=False)
        db.commit()
    except Exception:
        db.rollback()
        raise
    return serialize_position(db, position)


# ---------------------------------------------------------------------------
# Replay readers and sessions
# ---------------------------------------------------------------------------
def _replay_leg_keys(legs, marks: dict) -> list[str]:
    """Uniquified frame key per replay leg dict, in leg order.

    Engine legs carry ``key`` (uniquified by ``_frame_keys``); those win when
    they match a frame mark. Hand-built legs without one fall back to the
    same base-plus-suffix scheme so a colliding same-contract pair resolves
    to the suffixed mark key instead of sharing the base key.
    """
    bases = []
    for leg in legs:
        try:
            strike = float(leg.get("strike", 0.0) or 0.0)
        except (TypeError, ValueError):
            strike = 0.0
        bases.append(f"{strike:g}-{str(leg.get('opt') or '').upper()}")
    counts: dict[str, int] = {}
    for base in bases:
        counts[base] = counts.get(base, 0) + 1
    keys: list[str] = []
    for index, (leg, base) in enumerate(zip(legs, bases)):
        key = str(leg.get("key") or "")
        if key and key in marks and key not in keys:
            keys.append(key)
        elif counts[base] == 1:
            keys.append(base)
        else:
            action = str(leg.get("action") or "LEG").upper()
            keys.append(f"{base}-{action}-{index}")
    return keys


def _closed_at_view(result: ReplayResult, end: datetime) -> dict:
    """Summary for "close at the replay end" — additive to the open mark.

    ``summary.total`` stays the open-position mark-to-market (entry costs
    only). This view books the exit side too, using the same
    ``option_round_trip_cost`` a real close uses, so a caller reading
    "closed at 15:00" sees the charges it would actually pay. Exit costs are
    summary-bound only — never per-frame. Per-leg exit figures are keyed by
    the leg's frame key (looked up in ``marks`` by key, never zipped by
    position, which mispriced legs whenever dict order differed).
    """
    frames = result.frames or []
    if not frames:
        return {}
    last = frames[-1]
    marks = last.get("marks") or {}
    legs = result.legs or []
    exit_costs = 0.0
    net_if_closed = 0.0
    exit_costs_by_leg: dict[str, float] = {}
    net_if_closed_by_leg: dict[str, float] = {}
    for leg, key in zip(legs, _replay_leg_keys(legs, marks)):
        qty = int(leg.get("qty") or 0)
        if qty <= 0 or key not in marks:
            continue
        entry_px = _finite(leg.get("entryPremium"))
        exit_px = _finite(marks[key])
        is_short = str(leg.get("action") or "").upper() == "SELL"
        round_trip = option_round_trip_cost(
            entry_px, exit_px, qty, is_short=is_short
        )
        entry_cost = option_entry_cost(entry_px, qty, is_short=is_short)
        leg_exit_costs = (
            _finite(round_trip["costs"]) - _finite(entry_cost["costs"]))
        leg_net = _finite(round_trip["net_pnl"])
        exit_costs += leg_exit_costs
        net_if_closed += leg_net
        exit_costs_by_leg[key] = _r2(leg_exit_costs)
        net_if_closed_by_leg[key] = _r2(leg_net)
    return {
        "exitCosts": _r2(exit_costs),
        "netIfClosed": _r2(net_if_closed),
        "exitCostsByLeg": exit_costs_by_leg,
        "netIfClosedByLeg": net_if_closed_by_leg,
        "closedAt": end.isoformat(),
        "markAt": last.get("t"),
        "markPriced": bool(last.get("priced")),
    }


def replay_for_position(
    db, position, end_ts: datetime | None = None
) -> dict:
    """Recompute frames from the stored legs.

    Without ``end_ts`` missing history is reported via ``skipped`` (the
    existing open-position behaviour). When supplied the grid and every mark
    are clamped to ``t <= end_ts`` and the summary gains ``exitCosts`` /
    ``netIfClosed`` / ``closedAt``; no mark at or before the bound is a 400,
    never a future mark. An ``end_ts`` past the last recorded frame is
    clamped to that frame by the engine, and ``closedAt``/``endTs`` here
    carry the clamped bound, never the future request.

    Default (no ``end_ts``) reconciliation: a closed position's replay
    ends at ``closed_at`` with ``summary.realized``/``total`` set to the
    net-if-closed figure at that frame; an expired position (settled, or
    still open past expiry) reports the intrinsic settlement net as
    realized/total with additive ``settled``/``settlementSpot`` fields.
    Open unexpired positions keep the open-MTM shape exactly, and an
    explicit ``end_ts`` always wins over both reconciliations.
    """
    explicit_end = end_ts is not None
    end = _as_ist(end_ts) if explicit_end else _now()
    legs = [
        ReplayLeg(
            action=leg.action, opt=leg.opt_type, strike=float(leg.strike),
            lots=int(leg.lots), qty=int(leg.qty), entry_premium=float(leg.entry_premium or 0.0),
            underlying=position.underlying, expiry=position.expiry,
            entry_time=_leg_entry_time(position, leg),
        )
        for leg in position.legs
    ]
    empty = ReplayResult(
        underlying=position.underlying, expiry=position.expiry,
        entry_time=_as_ist(position.entry_ts) if position.entry_ts else None,
        source=position.source,
    )
    if not legs:
        empty.skipped = "no legs"
        empty.skipped_code = "no_legs"
        return _shape_replay(empty, position.id)
    closed_at = (
        _as_ist(position.closed_at)
        if getattr(position, "closed_at", None) is not None else None)
    closed_default_end = (
        closed_at if (not explicit_end and closed_at is not None
                      and str(position.status) == "closed") else None)
    build_now = _now()
    cache_key = None
    if not explicit_end or end <= build_now:
        cache_key = _position_replay_cache_key(db, position)

    def _direct(bound):
        # Saved position: the stored legs carry their booked entry premiums
        # (evening/live fills) — replay must price from those, not reprice
        # to the tape's fill-bar mark. Preview pricing stays flag-off.
        return build_replay(
            legs=legs,
            entry_ts=_as_ist(position.entry_ts),
            end_ts=bound,
            provider=make_provider(db),
            lot_size=_lot_size(db, position.underlying, position.expiry),
            slippage_ticks=0.0,
            costs=True,
            underlying=position.underlying,
            expiry=position.expiry,
            use_booked_entry_premiums=True,
        )

    try:
        if cache_key is None:
            result = _direct(
                closed_default_end if closed_default_end is not None else end)
        else:
            def _build_full():
                built = _direct(build_now)
                return built, not built.skipped

            full = _replay_cache_get_or_build(cache_key, _build_full)
            if explicit_end:
                result = _truncate_replay(full, end, owned=True) or _direct(end)
            elif closed_default_end is not None:
                result = (
                    _truncate_replay(full, closed_default_end, owned=True)
                    or _direct(closed_default_end))
            else:
                result = full
    except Exception as exc:
        if explicit_end:
            raise OrderError(
                f"endTs: replay unavailable at or before {end.isoformat()} ({exc})"
            ) from None
        logger.warning("replay %s unavailable: %s", position.id, exc)
        result = ReplayResult(
            underlying=position.underlying, expiry=position.expiry,
            entry_time=_as_ist(position.entry_ts), source=position.source,
            skipped=f"replay unavailable: {exc}",
            skipped_code="provider_unavailable",
        )
    if explicit_end:
        if result.skipped or not result.frames:
            reason = result.skipped or "no frames"
            raise OrderError(
                f"endTs: no replay mark at or before {end.isoformat()} ({reason})"
            )
        payload = _shape_replay(result, position.id)
        effective_end = end
        clamped = getattr(result, "effective_end", None)
        if clamped is not None:
            clamped = _as_ist(clamped)
            if clamped < effective_end:
                effective_end = clamped
        payload["endTs"] = effective_end.isoformat()
        payload["summary"].update(_closed_at_view(result, effective_end))
    else:
        payload = _shape_replay(result, position.id)
        if closed_default_end is not None and not result.skipped \
                and result.frames:
            view = _closed_at_view(result, closed_default_end)
            if "netIfClosed" in view:
                payload["summary"].update(view)
                payload["summary"]["realized"] = view["netIfClosed"]
                payload["summary"]["unrealized"] = 0.0
                payload["summary"]["total"] = view["netIfClosed"]
                payload["endTs"] = closed_default_end.isoformat()
        elif not result.skipped and result.frames and (
                _settlement_applies(position, build_now)):
            if str(position.status) == "expired":
                realized = _r2(float(
                    getattr(position, "realized_pnl", 0.0) or 0.0))
                spot = _expiry_spot(db, position, build_now)
            else:
                realized, spot = _settlement_summary(
                    db, position, build_now)
            payload["summary"]["realized"] = realized
            payload["summary"]["unrealized"] = 0.0
            payload["summary"]["total"] = realized
            payload["settled"] = True
            payload["settlementSpot"] = spot
    return payload


def _session_replayable(marks: dict[str, bool]) -> bool:
    """The engine needs a fill bar plus a priced mark after that fill."""
    timestamps = sorted(marks)
    if len(timestamps) < 3:
        return False
    return bool(marks[timestamps[1]]) and any(
        marks[ts] for ts in timestamps[2:]
    )


def _sessions_key(underlying: str | None) -> str:
    """Symbol part of a sessions cache key: ``""`` = full list, else symbol."""
    if underlying is None or not str(underlying).strip():
        return ""
    try:
        return safe_underlying(underlying)
    except ValueError:
        raise OrderError(f"underlying: invalid symbol {underlying!r}") from None


def _provider_root_fingerprint() -> str:
    """String form of the chain-file provider root (cache-key component).

    Constant for the production tree; tmp-rooted test fixtures get their own
    fingerprint so their entries stay isolated from each other and from the
    real tree. Falls back to ``""`` if a provider cannot be built/read.
    """
    try:
        return str(getattr(FileChainProvider(), "root", "") or "")
    except Exception:
        return ""


def _sessions_cache_key(
    underlying: str | None = None,
) -> tuple[str, str]:
    """Full cache key ``(root_fingerprint, symbol)`` for a sessions request."""
    return (_provider_root_fingerprint(), _sessions_key(underlying))


def _store_sessions_entry(
    key: tuple[str, str], sessions: list[dict]
) -> None:
    """Store a fresh entry (caller holds ``_SESSIONS_CACHE_LOCK``)."""
    _SESSIONS_CACHE[key] = {
        "sessions": copy.deepcopy(sessions),
        "expires_at": time.monotonic() + _SESSIONS_TTL_SEC,
    }


def _sessions_refresh_session(db):
    """A session the background refresher may own and close.

    Derived from the request session's bind so tests (in-memory engine) and
    production (``SessionLocal`` engine) each refresh against the database
    the caller actually read. Falls back to the borrowed request session
    when no bind can be derived.
    """
    get_bind = getattr(db, "get_bind", None)
    bind = None
    if callable(get_bind):
        try:
            bind = get_bind()
        except Exception:
            bind = None
    if bind is None:
        return db, False
    try:
        from sqlalchemy.orm import Session as _Session

        return _Session(bind=bind), True
    except Exception:
        return db, False


def _refresh_sessions_entry(
    key: tuple[str, str], db, generation: int
) -> None:
    """Background recomputation for one key; failures keep the stale entry.

    The result is stored only if ``generation`` is still current — a
    ``_clear_sessions_cache`` that landed mid-refresh (test teardown) drops
    the store instead of repopulating a just-cleared cache.
    """
    sessions: list[dict] | None = None
    ok = False
    try:
        session, owned = _sessions_refresh_session(db)
        try:
            sessions = _compute_replay_sessions(session, key[1] or None)
            ok = True
        finally:
            if owned:
                try:
                    session.close()
                except Exception:
                    pass
    except Exception:
        logger.exception(
            "replay sessions background refresh failed for %r; keeping stale entry",
            key[1] or "all",
        )
    with _SESSIONS_CACHE_LOCK:
        if ok and generation == _SESSIONS_GENERATION:
            _store_sessions_entry(key, sessions or [])
        _SESSIONS_REFRESHING.discard(key)
        # The finished thread stays registered (one per key) so callers and
        # tests can join it; the next refresh for the key replaces it.


def _start_sessions_refresh(key: tuple[str, str], db) -> None:
    """Spawn the single background recomputation for ``key`` (lock held)."""
    if key in _SESSIONS_REFRESHING:
        return
    _SESSIONS_REFRESHING.add(key)
    thread = threading.Thread(
        target=_refresh_sessions_entry,
        args=(key, db, _SESSIONS_GENERATION),
        daemon=True,
        name=f"replay-sessions-refresh-{key[1] or 'all'}",
    )
    _SESSIONS_REFRESH_THREADS[key] = thread
    thread.start()


def replay_sessions(db, underlying: str | None = None) -> list[dict]:
    """Underlying/date/expiry pickers, served from the 60s cache when fresh.

    ``underlying`` restricts the compute (and the cache entry) to one symbol;
    omitted/blank keeps the full-list behaviour the picker page relies on.
    An expired entry is served stale immediately while one background thread
    refreshes it (see the cache comment at the top of this module); a cold
    key computes synchronously under the lock. Every return is a deepcopy so
    callers cannot mutate the cached list. Note a cached value may be the
    ``MAX_SESSIONS``-truncated partial list — identical to what an uncached
    early return produced.
    """
    key = _sessions_cache_key(underlying)
    with _SESSIONS_CACHE_LOCK:
        entry = _SESSIONS_CACHE.get(key)
        if entry is not None:
            if time.monotonic() < entry["expires_at"]:
                return copy.deepcopy(entry["sessions"])
            _start_sessions_refresh(key, db)
            return copy.deepcopy(entry["sessions"])
        sessions = _compute_replay_sessions(db, key[1] or None)
        _store_sessions_entry(key, sessions)
        return copy.deepcopy(sessions)


def _compute_replay_sessions(db, underlying: str | None = None) -> list[dict]:
    """Underlying/date/expiry pickers from DB snapshots and recorded chains.

    ``frames`` is the number of distinct timestamps in the session, not the
    number of snapshot rows: one timestamp carries a full ladder, so row
    counts overstate a session by an order of magnitude. Only sessions the
    replay engine can actually fill and mark are advertised.
    ``usableFrames``/``firstTs``/``lastTs`` are per-expiry: distinct priced
    timestamps for that expiry that day (and their bounds), where ``frames``
    stays pooled across expiries for compatibility.

    With ``underlying`` given, only that symbol is computed: the
    distinct-underlyings union scan is skipped, but the loop below is the
    SAME code the full list runs per symbol — the full list is its
    concatenation (sorted symbols) truncated to ``MAX_SESSIONS`` at
    underlying boundaries. A filtered result therefore equals the full
    list filtered to that symbol by construction, except sessions the
    full list's global ``MAX_SESSIONS``/``MAX_UNDERLYINGS`` caps truncated
    away, which a filtered request can still surface.
    """
    provider = FileChainProvider()
    # One grouped snapshot scan replaces the per-underlying newest-5000 ORM
    # materialisations (up to 80 x 5000 full entities plus a Python row loop).
    # The window subquery keeps exactly the rows the old per-underlying
    # ORDER BY ts DESC LIMIT MAX_ROWS returned — id DESC is the tiebreak
    # SQLite's reverse (underlying, ts) index scan applied — and the outer
    # GROUP BY collapses each (underlying, session_date, ts, expiry) ladder
    # to its priced flag (finite ltp > 0, the old _finite check in SQL).
    # The rollup below is the old row loop over those groups, so by_date /
    # marks / usable derive identically; day still falls back to the IST
    # wall date of ts when session_date is empty.
    snap_inner = db.query(
        OptionChainSnapshot.underlying.label("underlying"),
        OptionChainSnapshot.session_date.label("session_date"),
        OptionChainSnapshot.ts.label("ts"),
        OptionChainSnapshot.expiry.label("expiry"),
        OptionChainSnapshot.ltp.label("ltp"),
        func.row_number().over(
            partition_by=OptionChainSnapshot.underlying,
            order_by=(
                OptionChainSnapshot.ts.desc(),
                OptionChainSnapshot.id.desc(),
            ),
        ).label("rn"),
    )
    if underlying:
        snap_inner = snap_inner.filter(
            OptionChainSnapshot.underlying == underlying
        )
    snap_subq = snap_inner.subquery()
    grouped = (
        db.query(
            snap_subq.c.underlying,
            snap_subq.c.session_date,
            snap_subq.c.ts,
            snap_subq.c.expiry,
            func.max(
                case(
                    (
                        (snap_subq.c.ltp > 0) & (snap_subq.c.ltp < float("inf")),
                        1,
                    ),
                    else_=0,
                )
            ).label("priced"),
        )
        .filter(snap_subq.c.rn <= MAX_ROWS)
        .group_by(
            snap_subq.c.underlying,
            snap_subq.c.session_date,
            snap_subq.c.ts,
            snap_subq.c.expiry,
        )
        .all()
    )
    raw_underlyings: set[str] = set()
    snap_by_date: dict[str, dict[str, set[str]]] = {}
    snap_marks: dict[str, dict[str, dict[str, bool]]] = {}
    snap_usable: dict[str, dict[str, dict[str, set[datetime]]]] = {}
    for raw_underlying, session_date, ts, expiry, priced_any in grouped:
        if raw_underlying:
            raw_underlyings.add(raw_underlying)
        day = session_date or (_wall(ts).date().isoformat() if ts else "")
        if not day:
            continue
        expiry_key = str(expiry or "")
        snap_by_date.setdefault(raw_underlying, {}).setdefault(day, set()).add(
            expiry_key
        )
        if ts is None:
            continue
        priced = bool(priced_any)
        day_marks = snap_marks.setdefault(raw_underlying, {}).setdefault(day, {})
        ts_key = ts.isoformat()
        day_marks[ts_key] = day_marks.get(ts_key, False) or priced
        if priced:
            snap_usable.setdefault(raw_underlying, {}).setdefault(day, {}).setdefault(
                expiry_key, set()
            ).add(_as_ist(ts))

    if underlying:
        underlyings = {underlying}
    else:
        underlyings = set()
        for name in raw_underlyings:
            try:
                underlyings.add(safe_underlying(name))
            except ValueError:
                continue
        file_root = provider.root / "options_chain10s"
        if file_root.is_dir():
            for child in file_root.iterdir():
                if child.is_dir():
                    try:
                        underlyings.add(safe_underlying(child.name))
                    except ValueError:
                        continue
        if (provider.root / "nifty_chain10s").is_dir():
            underlyings.add("NIFTY")

    sessions: list[dict] = []
    for underlying in sorted(underlyings)[:MAX_UNDERLYINGS]:
        by_date = snap_by_date.get(underlying, {})
        marks = snap_marks.get(underlying, {})
        usable_by_day_expiry = snap_usable.get(underlying, {})

        # Dates from the grouped snapshot scan above — the same
        # newest-5000-per-underlying slice — unioned with the
        # recorded-file days.
        dates = sorted(
            set(by_date) | set(_file_sessions(provider.root, underlying))
        )
        for day in dates:
            usable_by_expiry: dict[str, list[str]] = {}
            # ``None`` = file not read for this day yet (DB-marks branch);
            # the file branch fills it from the same single read that
            # produced frames/usable, so expiries cost no extra parse.
            file_expiries: set[str] | None = None
            if day in marks:
                frames = len(marks[day])
                replayable = _session_replayable(marks[day])
                usable_by_expiry = {
                    exp: [_as_ist(ts).isoformat() for ts in sorted(stamps)]
                    for exp, stamps in usable_by_day_expiry.get(day, {}).items()
                }
            else:
                try:
                    frames, replayable, file_usable, file_expiries = (
                        provider.session_summary(
                            underlying, date.fromisoformat(day)
                        )
                    )
                except (TypeError, ValueError):
                    frames, replayable = 0, False
                    file_usable = {}
                    file_expiries = set()
                usable_by_expiry = {
                    exp: [_as_ist(ts).isoformat() for ts in stamps]
                    for exp, stamps in file_usable.items()
                }
            if not replayable:
                continue
            expiries = {e for e in by_date.get(day, set()) if e}
            if not expiries:
                if file_expiries is not None:
                    expiries = file_expiries
                else:
                    # DB marks present but no expiry on any DB row: the
                    # recorded file rows may still carry one (pre-existing
                    # fallback — only this branch pays a file read).
                    try:
                        expiries = provider.session_expiries(
                            underlying, date.fromisoformat(day)
                        )
                    except (TypeError, ValueError):
                        expiries = set()
            for expiry in sorted(expiries or {""}):
                stamps = usable_by_expiry.get(expiry, [])
                sessions.append({
                    "underlying": underlying,
                    "expiry": expiry,
                    "date": day,
                    "source": "snapshot" if by_date.get(day) else "chain10s",
                    "frames": frames,
                    "usableFrames": len(stamps),
                    "firstTs": stamps[0] if stamps else None,
                    "lastTs": stamps[-1] if stamps else None,
                    "replayable": True,
                })
        # Cap at underlying boundaries (not mid-underlying): the full list
        # is the concatenation of per-underlying results truncated to
        # ``MAX_SESSIONS``, and a filtered request runs this same loop for
        # one symbol — so filtered == full-list-filtered by construction,
        # except that the full list's global cap can truncate entries a
        # filtered request still surfaces.
        if len(sessions) >= MAX_SESSIONS:
            return sessions[:MAX_SESSIONS]
    return sessions[:MAX_SESSIONS]


def resolve_expiry(db, underlying: str, day: str) -> str:
    """Pick the contract expiry recorded for ``underlying`` on ``day``.

    The chain-at client sends only (underlying, date, time); the expiry comes
    from the recorded session rather than being guessed.
    """
    try:
        underlying = safe_underlying(underlying)
    except ValueError:
        raise OrderError(f"underlying: invalid symbol {underlying!r}") from None
    query = (
        db.query(OptionChainSnapshot.session_date, OptionChainSnapshot.ts, OptionChainSnapshot.expiry)
        .filter(OptionChainSnapshot.underlying == underlying)
    )
    try:
        day_date = date.fromisoformat(str(day)[:10])
    except (TypeError, ValueError):
        day_date = None
    if day_date is not None:
        start = datetime.combine(day_date, datetime.min.time(), tzinfo=IST)
        query = query.filter(
            (OptionChainSnapshot.session_date == str(day).strip())
            | ((OptionChainSnapshot.ts >= start)
               & (OptionChainSnapshot.ts < start + timedelta(days=1)))
        )
    rows = query.order_by(OptionChainSnapshot.ts.desc()).limit(MAX_ROWS).all()
    expiries = {
        str(expiry)
        for session, ts, expiry in rows
        if expiry and (
            str(session) == str(day)
            or (_wall(ts).date().isoformat() if ts else "") == str(day)
        )
    }
    if not expiries and day_date is not None:
        # A recorded file session has no DB rows; its rows carry the expiry.
        try:
            expiries = FileChainProvider().session_expiries(
                underlying, day_date
            )
        except (TypeError, ValueError):
            expiries = set()
    return sorted(expiries)[0] if expiries else ""


def chain_at(db, underlying: str, expiry: str, day: str, time: str) -> dict:
    """Historical chain quote for strike selection in replay mode."""
    try:
        underlying = safe_underlying(underlying)
    except ValueError:
        raise OrderError(f"underlying: invalid symbol {underlying!r}") from None
    expiry = str(expiry or "").strip()
    time = str(time or "").strip()
    if not re.fullmatch(r"\d{2}:\d{2}", time):
        raise OrderError(f"time: expected HH:MM, got {time!r}")
    try:
        raw = f"{str(day).strip()}T{time}"
        ts = _as_ist(datetime.fromisoformat(raw))
    except (AttributeError, TypeError, ValueError):
        raise OrderError(f"date/time: expected YYYY-MM-DD and HH:MM, got {day!r} {time!r}") from None

    try:
        provider = make_provider(db)
        quote = provider.chain_at(underlying, expiry, ts)
    except ValueError as exc:
        raise OrderError(f"underlying: {exc}") from None
    if quote is None:
        raise OrderError(
            f"chain-at: no chain data for {underlying} {expiry} at {ts.isoformat()}"
        )
    _require_same_session(
        quote, ts, "date/time", f"{underlying} {expiry}"
    )
    spot = _require_spot(quote.spot, f"{underlying} {expiry} at {ts.isoformat()}")
    oi_by_leg: dict[tuple[float, str], tuple[float, float]] = {}
    if quote is not None:
        at = _wall(quote.t)
        rows = (
            db.query(OptionChainSnapshot)
            .filter(
                OptionChainSnapshot.underlying == underlying,
                OptionChainSnapshot.expiry == expiry,
                OptionChainSnapshot.ts <= at,
            )
            .order_by(OptionChainSnapshot.ts.desc())
            .limit(_MAX_SNAPSHOT_ROWS)
            .all()
        )
        for row in rows:
            key = (float(row.strike), str(row.side).upper())
            if key not in oi_by_leg:
                oi_by_leg[key] = (_finite(row.oi), _finite(row.volume))

    legs = []
    if quote is not None:
        for strike in sorted(quote.ladder):
            ce = float(quote.premiums.get((strike, "CE"), 0.0))
            pe = float(quote.premiums.get((strike, "PE"), 0.0))
            ce_oi, ce_vol = oi_by_leg.get((strike, "CE"), (0.0, 0.0))
            pe_oi, pe_vol = oi_by_leg.get((strike, "PE"), (0.0, 0.0))
            legs.append([
                _r2(strike), _r2(ce), _r2(ce_oi), _r2(ce_vol),
                _r2(pe), _r2(pe_oi), _r2(pe_vol),
            ])

    return {
        "t": quote.t.isoformat() if quote is not None else ts.isoformat(),
        "spot": _r2(spot),
        "expiry": expiry,
        "source": quote.source if quote is not None else "",
        "gaps": int(quote.gaps) if quote is not None else 0,
        "legs": legs,
    }
