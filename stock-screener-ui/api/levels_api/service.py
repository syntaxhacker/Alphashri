"""LevelBook build + JSON projection for the additive /api/levels endpoint.

Read-only and additive by contract: this module only wraps the existing
``market_levels.build_level_book`` service. It never re-implements S/R or
trendline math, never rewrites the 52W screener columns or the original chart
S/R (``chart_patterns.levels``), and only reads the 52W columns on
``stock_level_book`` for the optional ``week52`` lane.

Candles come through ``chart_patterns.candles.fetch_for_timeframe`` so the
endpoint shares the same cache/session semantics as the chart instead of
recomputing anything.
"""

from __future__ import annotations

import json
import logging
import math
import threading
import time
from copy import deepcopy
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any, Optional

from sqlalchemy import func
from sqlalchemy.orm import defer

from chart_patterns._ist_date import ist_calendar_date
from market_levels import build_level_book
from market_levels.projection import (
    project_book,
    select_display_zones,
    serialize_level,
)

logger = logging.getLogger(__name__)

OHLC_COLUMNS = ("open", "high", "low", "close")
_INTRADAY_TIMEFRAMES = {"1m", "3m", "5m", "10m", "15m", "30m", "1h", "2h", "3h", "4h"}
PATTERN_TIMEFRAMES = ("15m", "1h", "4h", "1D", "1W", "1M")
_MAX_PATTERN_HITS = 10


def _ist_date(value: Any) -> Optional[str]:
    """Format a timestamp's IST calendar date (the URL never leaks UTC dates)."""
    return ist_calendar_date(value)


def _as_float(value: Any) -> Optional[float]:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number > 0 else None


def _as_non_negative_int(value: Any) -> Optional[int]:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    if not math.isfinite(number) or number < 0:
        return None
    return int(number)


def _as_date(value: Any) -> Optional[str]:
    if not isinstance(value, str):
        return None
    candidate = value.strip()[:10]
    try:
        datetime.strptime(candidate, "%Y-%m-%d")
    except ValueError:
        return None
    return candidate


def _last_hlc(frame: Any) -> Optional[dict[str, Any]]:
    try:
        row = frame.iloc[-1]
    except Exception:
        return None
    high = _as_float(row.get("high"))
    low = _as_float(row.get("low"))
    close = _as_float(row.get("close"))
    if high is None or low is None or close is None:
        return None
    return {"high": high, "low": low, "close": close}


class Week52ReadError(RuntimeError):
    """A 52W LevelBook read failed; callers must not treat it as 'no data'."""


def _week52_session():
    """Open the 52W read session, keeping a data-layer failure observable."""
    try:
        from db.database import SessionLocal

        return SessionLocal()
    except Exception as exc:
        logger.warning("52W LevelBook read could not open a session: %s", exc)
        raise Week52ReadError("52W LevelBook store unavailable") from exc


def _load_week52(symbol: str) -> Optional[dict[str, Any]]:
    """Read the existing 52W snapshot; no recomputation and no network.

    ``days_ago`` / ``low_days_ago`` are calendar days since that side's last
    touch (one unit end-to-end), never trading bars. ``None`` means the symbol
    has no populated 52W row; a failed read raises ``Week52ReadError``.
    """
    from db.models.level_book import StockLevelBook

    db = _week52_session()
    try:
        try:
            row = (
                db.query(StockLevelBook)
                .filter(
                    StockLevelBook.symbol == symbol.upper(),
                    StockLevelBook.timeframe == "1D",
                    StockLevelBook.high_52w.isnot(None),
                    StockLevelBook.low_52w.isnot(None),
                    StockLevelBook.close_52w.isnot(None),
                )
                .first()
            )
        except Exception as exc:
            logger.warning("52W LevelBook read failed for %s: %s", symbol, exc)
            raise Week52ReadError("52W LevelBook store unavailable") from exc
        if row is None:
            return None
        return {
            "high": row.high_52w,
            "low": row.low_52w,
            "close": row.close_52w,
            "days_ago": _as_non_negative_int(row.days_ago_52w),
            "low_days_ago": _as_non_negative_int(row.low_days_ago_52w),
            "high_touches": _as_non_negative_int(row.high_touches_52w),
            "low_touches": _as_non_negative_int(row.low_touches_52w),
            "high_last_touch": _as_date(row.high_last_touch_52w),
            "low_last_touch": _as_date(row.low_last_touch_52w),
        }
    finally:
        db.close()


def load_week52_range(symbol: str) -> Optional[dict[str, Any]]:
    """Read the synced 52W high/low for the chart overlay.

    A tiny read of the LevelBook 52W columns; no candles and no detector run. The
    chart can draw the reference lines even while the LevelBook snapshot is
    empty.
    """
    return _load_week52(symbol)


#: Dated artifact written by ``scripts/compute_band_labels.py`` and served
#: read-only by ``GET /api/levels/week52/bands``. The file is the source of
#: truth (no DB table, no Redis key), mirroring the sync-asset fallback rule.
BAND_LABELS_ARTIFACT_PATH = (
    Path(__file__).resolve().parents[2]
    / "reports"
    / "refresh_assets"
    / "band-labels.json"
)
#: A cache session more than this many trading sessions behind the last
#: completed session makes the artifact stale (the design's cache-lag bound).
MAX_BAND_CACHE_LAG_SESSIONS = 5
BAND_LABELS_SCHEMA_VERSION = 1

_BAND_LABELS_CACHE_LOCK = threading.Lock()
_BAND_LABELS_CACHE_MISS = object()
_BAND_LABELS_CACHE: dict[str, Any] = {
    "path": None,
    "mtime_ns": None,
    "size": None,
    "payload": _BAND_LABELS_CACHE_MISS,
}


def _last_completed_session_iso() -> Optional[str]:
    try:
        from trading.calendar import last_completed_session

        return last_completed_session().isoformat()
    except Exception as exc:  # calendar failure must not 500 the endpoint
        logger.warning("band-labels staleness check unavailable: %s", exc)
        return None


def _trading_sessions_between(start_iso: Optional[str], end_iso: Optional[str]) -> Optional[int]:
    """Trading sessions in (start, end]; None when either date is unusable."""
    if not start_iso or not end_iso:
        return None
    try:
        start = date.fromisoformat(str(start_iso)[:10])
        end = date.fromisoformat(str(end_iso)[:10])
    except ValueError:
        return None
    if end <= start:
        return 0
    from trading.calendar import is_trading_day

    count = 0
    cursor = start
    # Bounded walk: anything beyond ~3 years of sessions is stale by fiat.
    for _ in range(1200):
        cursor += timedelta(days=1)
        if cursor > end:
            break
        if is_trading_day(cursor):
            count += 1
    return count


def _unavailable_bands_payload(
    reason: str,
    artifact: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    artifact = artifact or {}
    return {
        "schemaVersion": BAND_LABELS_SCHEMA_VERSION,
        "available": False,
        "reason": reason,
        "basis": artifact.get("basis"),
        "generatedAt": artifact.get("generatedAt"),
        "asOfCache": artifact.get("asOfCache"),
        "asOfOutcomesComplete": artifact.get("asOfOutcomesComplete"),
        "window": artifact.get("window") or {"sessions": 0, "from": None, "to": None},
        "universe": artifact.get("universe") or {"source": "lb500-cache"},
        "bands": (artifact.get("bands") or []) if reason != "stale_cache" else [],
        "crashTier": artifact.get("crashTier") or {"available": False, "bands": {}, "near5": None},
        "regime": artifact.get("regime") or {"available": False},
    }


def _clear_band_labels_cache() -> None:
    _BAND_LABELS_CACHE.update(
        {
            "path": None,
            "mtime_ns": None,
            "size": None,
            "payload": _BAND_LABELS_CACHE_MISS,
        }
    )


def _load_band_labels_artifact(path: Path) -> tuple[Optional[dict[str, Any]], Optional[str]]:
    """Return (parsed_artifact, unavailable_reason) using an mtime/size cache.

    The parsed JSON is cached by (path, mtime_ns, size) so repeated requests do
    not re-read/re-parse the artifact; validation and staleness checks still run
    on every call. Cache state is cleared on missing/unreadable/corrupt input so
    a repaired artifact is picked up immediately.
    """
    try:
        stat = path.stat()
    except FileNotFoundError:
        with _BAND_LABELS_CACHE_LOCK:
            _clear_band_labels_cache()
        return None, "artifact_missing"
    except OSError as exc:
        logger.warning("band-labels artifact unreadable: %s", exc)
        with _BAND_LABELS_CACHE_LOCK:
            _clear_band_labels_cache()
        return None, "artifact_unreadable"

    key = (str(path), stat.st_mtime_ns, stat.st_size)
    with _BAND_LABELS_CACHE_LOCK:
        if (
            _BAND_LABELS_CACHE["path"] == key[0]
            and _BAND_LABELS_CACHE["mtime_ns"] == key[1]
            and _BAND_LABELS_CACHE["size"] == key[2]
            and _BAND_LABELS_CACHE["payload"] is not _BAND_LABELS_CACHE_MISS
        ):
            return _BAND_LABELS_CACHE["payload"], None

    try:
        raw = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        with _BAND_LABELS_CACHE_LOCK:
            _clear_band_labels_cache()
        return None, "artifact_missing"
    except OSError as exc:
        logger.warning("band-labels artifact unreadable: %s", exc)
        with _BAND_LABELS_CACHE_LOCK:
            _clear_band_labels_cache()
        return None, "artifact_unreadable"
    try:
        artifact = json.loads(raw)
    except ValueError as exc:
        logger.warning("band-labels artifact corrupt: %s", exc)
        with _BAND_LABELS_CACHE_LOCK:
            _clear_band_labels_cache()
        return None, "artifact_unreadable"

    with _BAND_LABELS_CACHE_LOCK:
        _BAND_LABELS_CACHE.update(
            {"path": key[0], "mtime_ns": key[1], "size": key[2], "payload": artifact}
        )
    return artifact, None


def load_week52_bands(
    artifact_path: Optional[Path] = None,
) -> dict[str, Any]:
    """Serve the latest band-labels artifact; never raises on artifact problems.

    Missing, unreadable, or stale-beyond-threshold artifacts return a 200
    ``available: False`` payload with a ``reason`` -- labels simply do not
    render. A stale artifact (cache session > 5 trading sessions behind the
    last completed session) drops its bands rather than presenting old rates
    as current. The outcome-complete date is always ~20 sessions behind the
    cache date by construction; both ship in the payload.
    """
    path = Path(artifact_path) if artifact_path is not None else BAND_LABELS_ARTIFACT_PATH
    artifact, unavailable_reason = _load_band_labels_artifact(path)
    if unavailable_reason is not None:
        return _unavailable_bands_payload(unavailable_reason)
    if (
        not isinstance(artifact, dict)
        or artifact.get("schemaVersion") != BAND_LABELS_SCHEMA_VERSION
    ):
        return _unavailable_bands_payload("artifact_invalid")
    if artifact.get("available") is not True:
        reason = str(artifact.get("reason") or "artifact_unavailable")
        return _unavailable_bands_payload(reason, artifact)
    lag = _trading_sessions_between(
        artifact.get("asOfCache"), _last_completed_session_iso()
    )
    if lag is not None and lag > MAX_BAND_CACHE_LAG_SESSIONS:
        return _unavailable_bands_payload("stale_cache", artifact)
    if lag is None and not artifact.get("asOfCache"):
        return _unavailable_bands_payload("artifact_invalid", artifact)
    return artifact


def _pct(value: float) -> float:
    rounded = round(value, 4)
    return 0.0 if rounded == 0 else rounded


def _week52_derived(high: Any, low: Any, close: Any) -> tuple[Any, Any, Any]:
    """Canonical 52W percentages from one row's high/low/close.

    ``distance_to_high_pct`` divides by the high (the ``gap_pct_to_52w_high``
    contract), ``distance_from_low_pct`` by the low and ``pos_pct`` places the
    close inside the range. A degenerate or non-positive range yields ``None``
    for all three instead of a division by a meaningless denominator.
    """
    try:
        high_f, low_f, close_f = float(high), float(low), float(close)
    except (TypeError, ValueError):
        return None, None, None
    if (
        not all(math.isfinite(value) for value in (high_f, low_f, close_f))
        or high_f <= low_f
        or low_f <= 0
        or close_f <= 0
    ):
        return None, None, None
    return (
        _pct((high_f - close_f) / high_f * 100.0),
        _pct((close_f - low_f) / low_f * 100.0),
        _pct((close_f - low_f) / (high_f - low_f) * 100.0),
    )


def _week52_bulk_from_rows(rows: Any) -> dict[str, Any]:
    """Project populated LevelBook rows into the bulk response shape.

    The Redis bulk key keeps only the range values, while ``as_of`` and
    ``source_hash`` live on the LevelBook rows, so the metadata is read from
    the same rows as the ranges instead of a cache shortcut.

    Rows from different syncs can carry different sessions. ``as_of`` is
    therefore the OLDEST row session (the conservative freshness claim, equal
    to ``as_of_min``), ``as_of_max`` names the newest session, and
    ``as_of_mixed`` flags any disagreement — publishing ``max`` as the one
    global stamp would silently attribute the oldest rows to the newest date.
    ``source_hash`` pairs with the published ``as_of`` (oldest cohort).
    """
    from trading.week52.ranges import sanitize_entry

    entries: dict[str, dict[str, Any]] = {}
    earliest_as_of: Optional[str] = None
    latest_as_of: Optional[str] = None
    for row in rows:
        entry = sanitize_entry(
            {
                "high": row.high_52w,
                "low": row.low_52w,
                "close": row.close_52w,
                "days_ago": _as_non_negative_int(row.days_ago_52w),
                "updated_at": row.computed_at or row.updated_at,
            }
        )
        if entry is None:
            continue
        distance_to_high_pct, distance_from_low_pct, pos_pct = _week52_derived(
            entry["high"], entry["low"], entry["close"]
        )
        entry = {
            "high": entry["high"],
            "low": entry["low"],
            "close": entry["close"],
            # Per-row session + derived distances: rows synced on different
            # sessions keep their own stamp instead of the global oldest one.
            "as_of": _as_date(str(row.as_of or "")[:10]),
            "distance_to_high_pct": distance_to_high_pct,
            "distance_from_low_pct": distance_from_low_pct,
            "pos_pct": pos_pct,
            # The documented bulk row always carries these keys, even when the
            # stored row has no touch history or timestamp yet.
            "days_ago": entry.get("days_ago"),
            "low_days_ago": _as_non_negative_int(row.low_days_ago_52w),
            "high_touches": _as_non_negative_int(row.high_touches_52w),
            "low_touches": _as_non_negative_int(row.low_touches_52w),
            "high_last_touch": _as_date(row.high_last_touch_52w),
            "low_last_touch": _as_date(row.low_last_touch_52w),
            "updated_at": entry.get("updated_at"),
        }
        symbol = str(row.symbol or "").strip().upper()
        if not symbol:
            continue
        entries[symbol] = entry
        row_as_of = str(row.as_of or "")[:10]
        if row_as_of:
            if earliest_as_of is None or row_as_of < earliest_as_of:
                earliest_as_of = row_as_of
            if latest_as_of is None or row_as_of > latest_as_of:
                latest_as_of = row_as_of

    source_hash: Optional[str] = None
    for row in rows:
        if not row.source_hash:
            continue
        if earliest_as_of is None or str(row.as_of or "")[:10] == earliest_as_of:
            source_hash = row.source_hash
            break

    return {
        "as_of": earliest_as_of,
        "as_of_min": earliest_as_of,
        "as_of_max": latest_as_of,
        "as_of_mixed": earliest_as_of is not None and earliest_as_of != latest_as_of,
        "source_hash": source_hash,
        "rows": entries,
    }


#: Upper bound on how long a cached bulk payload is reused even when its cheap
#: version aggregate still matches. The 52W columns change only on the daily
#: sync, so this bounds staleness for writes that bypass ``updated_at``; the
#: version check is the primary invalidation signal.
_WEEK52_BULK_CACHE_MAX_AGE_SECONDS = 300.0

_WEEK52_BULK_CACHE_LOCK = threading.Lock()
_WEEK52_BULK_CACHE: dict[str, Any] = {
    "bind": None,
    "version": None,
    "stored_at": 0.0,
    "payload": None,
}


def _week52_bulk_version(db: Any) -> tuple[Any, ...]:
    """Cheap content version of the populated 52W rows.

    ``count`` catches inserts/deletes, ``updated_at`` advances on every row
    write (the sync sets it explicitly) and ``computed_at`` catches rewrites
    that keep both. A failed read raises ``Week52ReadError``: a cache probe
    must never be mistaken for an empty table.
    """
    from db.models.level_book import StockLevelBook

    try:
        count, max_computed, max_updated = (
            db.query(
                func.count(StockLevelBook.symbol),
                func.max(StockLevelBook.computed_at),
                func.max(StockLevelBook.updated_at),
            )
            .filter(
                StockLevelBook.timeframe == "1D",
                StockLevelBook.high_52w.isnot(None),
                StockLevelBook.low_52w.isnot(None),
                StockLevelBook.close_52w.isnot(None),
            )
            .one()
        )
    except Exception as exc:
        logger.warning("52W LevelBook bulk version read failed: %s", exc)
        raise Week52ReadError("52W LevelBook store unavailable") from exc
    return (count, max_computed, max_updated)


def _cached_week52_bulk(bind: Any, version: tuple[Any, ...]) -> Optional[dict[str, Any]]:
    """Return the cached payload for this store/version, if still fresh.

    The cache is scoped to the session's bind so a different database (tests,
    a second store) can never be served another store's rows.
    """
    with _WEEK52_BULK_CACHE_LOCK:
        if (
            _WEEK52_BULK_CACHE["bind"] is bind
            and _WEEK52_BULK_CACHE["version"] == version
            and _WEEK52_BULK_CACHE["payload"] is not None
            and time.monotonic() - _WEEK52_BULK_CACHE["stored_at"]
            < _WEEK52_BULK_CACHE_MAX_AGE_SECONDS
        ):
            return _WEEK52_BULK_CACHE["payload"]
    return None


def _store_week52_bulk(
    bind: Any, version: tuple[Any, ...], payload: dict[str, Any]
) -> None:
    with _WEEK52_BULK_CACHE_LOCK:
        _WEEK52_BULK_CACHE.update(
            {
                "bind": bind,
                "version": version,
                "stored_at": time.monotonic(),
                "payload": payload,
            }
        )


def load_week52_bulk() -> dict[str, Any]:
    """Read every populated 52W LevelBook 1D row plus its snapshot metadata.

    The projected payload is cached in-process and reused while a cheap
    aggregate (row count + newest ``computed_at``/``updated_at``) is unchanged,
    so repeated requests no longer reload and re-project every row; the daily
    sync is the only writer. Callers receive a deep copy, so they cannot
    mutate the cached payload.

    An empty table is the documented empty payload, never an error; a failed
    read raises ``Week52ReadError`` instead of pretending there are no rows.
    """
    from db.models.level_book import StockLevelBook

    db = _week52_session()
    try:
        bind = db.get_bind()
        version = _week52_bulk_version(db)
        cached = _cached_week52_bulk(bind, version)
        if cached is not None:
            return deepcopy(cached)
        try:
            # Deliberately unbounded: (symbol, timeframe) is the primary key,
            # so this is at most one 1D row per symbol -- a finite reference
            # snapshot, not history -- and the bulk endpoint's contract is
            # every populated row; a limit would silently drop symbols.
            rows = (
                db.query(StockLevelBook)
                .filter(
                    StockLevelBook.timeframe == "1D",
                    StockLevelBook.high_52w.isnot(None),
                    StockLevelBook.low_52w.isnot(None),
                    StockLevelBook.close_52w.isnot(None),
                )
                .all()
            )
        except Exception as exc:
            logger.warning("52W LevelBook bulk read failed: %s", exc)
            raise Week52ReadError("52W LevelBook store unavailable") from exc
        payload = _week52_bulk_from_rows(rows)
        _store_week52_bulk(bind, version, payload)
        return deepcopy(payload)
    finally:
        db.close()


def _vwap_config(timeframe: str) -> Optional[dict[str, Any]]:
    if timeframe in _INTRADAY_TIMEFRAMES:
        return {"basis": "session"}
    if timeframe == "1D":
        return {"basis": "daily", "window": 20}
    return None


def _serialize_pattern_hit(hit: Any) -> dict[str, Any]:
    """Compact summary for the matrix; full geometry stays in the pattern API.

    ``PatternHit.to_dict`` parses payload_json and ships pivots/trendline
    points — ~19KB per hit, which is the wrong shape for a six-timeframe
    matrix. The matrix only needs the trade/read fields; the existing
    chart-patterns detail endpoint remains the source for drawing geometry.
    """
    return {
        "id": hit.id,
        "uuid": hit.uuid,
        "pattern_id": hit.pattern_id,
        "pattern_name": hit.pattern_name,
        "family": hit.family,
        "direction": hit.direction,
        "status": hit.status,
        "quality": hit.quality,
        "confidence": hit.confidence,
        "start_date": hit.start_date,
        "end_date": hit.end_date,
        "start_price": hit.start_price,
        "end_price": hit.end_price,
        "breakout_level": hit.breakout_level,
        "target": hit.target,
        "stop": hit.stop,
        "rr": hit.rr,
        "bars_ago": hit.bars_ago,
        "volume_confirmed": bool(hit.volume_confirmed),
        "base_days": hit.base_days,
        "range_pct": hit.range_pct,
        "range_pos": hit.range_pos,
        "created_at": hit.created_at.isoformat() if hit.created_at else None,
    }


def _canonical_pattern_jobs(session: Any, symbol: str) -> list[Any]:
    """One canonical job row per (timeframe, universe) for ``symbol``.

    Job history is unbounded (``PatternComputeJob`` rows are never pruned), so
    the ranking runs in SQL: ``row_number`` keeps the best job per partition
    and this read returns at most one row per (timeframe, universe) instead of
    every completed job that ever produced a hit for the symbol. The order is
    the old Python tuple rank -- ``(finished_at or datetime.min, max_hit_id,
    job_id)`` descending -- so the selected job is unchanged.
    """
    from db.models.chart_patterns import PatternComputeJob, PatternHit

    max_hit_id = func.max(PatternHit.id)
    ranked = (
        session.query(
            PatternHit.timeframe.label("hit_timeframe"),
            PatternComputeJob.id.label("job_id"),
            PatternComputeJob.universe.label("universe"),
            PatternComputeJob.finished_at.label("finished_at"),
            max_hit_id.label("max_hit_id"),
            func.row_number()
            .over(
                partition_by=(PatternHit.timeframe, PatternComputeJob.universe),
                order_by=(
                    func.coalesce(PatternComputeJob.finished_at, datetime.min).desc(),
                    max_hit_id.desc(),
                    PatternComputeJob.id.desc(),
                ),
            )
            .label("rank"),
        )
        .join(PatternComputeJob, PatternHit.job_id == PatternComputeJob.id)
        .filter(
            PatternHit.symbol == symbol.upper(),
            PatternHit.timeframe.in_(PATTERN_TIMEFRAMES),
            PatternComputeJob.status == "completed",
        )
        .group_by(
            PatternHit.timeframe,
            PatternComputeJob.id,
            PatternComputeJob.universe,
            PatternComputeJob.finished_at,
        )
        .subquery()
    )
    return (
        session.query(
            ranked.c.hit_timeframe,
            ranked.c.job_id,
            ranked.c.universe,
            ranked.c.finished_at,
            ranked.c.max_hit_id,
        )
        .filter(ranked.c.rank == 1)
        .all()
    )


def load_pattern_matrix(symbol: str) -> dict[str, dict[str, Any]]:
    """Latest stored pattern hits per timeframe, keyed by the six matrix TFs.

    Pattern compute stays in the existing chart-patterns scan; the LevelBook
    only reads its results. A timeframe with no stored hit is still returned
    with an empty ``hits`` list so the matrix has a stable shape.

    Job selection is universe-aware, mirroring ``chart_patterns.store``:
    per timeframe and universe the canonical job is the latest completed
    job that produced a hit for this symbol (a no-hit scan never erases the
    last known pattern), then the per-universe hits merge by pattern
    identity keeping the store's ``MAX(id)`` copy. This endpoint has no
    universe parameter, so it must not let one universe's latest
    ``finished_at`` win the whole timeframe (F4). When the retained hits
    span jobs/universes the bucket claims no single provenance
    (``job_id``/``universe`` null, ``scanned_at`` the newest contributor).
    """
    empty = {
        timeframe: {
            "job_id": None,
            "universe": None,
            "scanned_at": None,
            "hits": [],
        }
        for timeframe in PATTERN_TIMEFRAMES
    }
    try:
        from db.database import SessionLocal
        from db.models.chart_patterns import PatternHit

        session = SessionLocal()
        try:
            # Canonical job per (timeframe, universe): latest completed job
            # **that produced a hit for this symbol** (a no-hit scan must not
            # erase the last known pattern), tie-broken by the newest hit id
            # in the job so an exact finished_at tie picks exactly one job.
            # The ranking is bounded in SQL by _canonical_pattern_jobs.
            candidates = _canonical_pattern_jobs(session, symbol)
            if not candidates:
                return empty
            canonical: dict[tuple[str, Any], Any] = {}
            jobs_by_id: dict[str, tuple[Any, Any]] = {}
            for hit_tf, job_id, universe, finished_at, _max_hit_id in candidates:
                canonical[(hit_tf, universe)] = job_id
                jobs_by_id[job_id] = (universe, finished_at)
            job_ids = set(canonical.values())

            # Bounded by the canonical jobs above (at most one per timeframe
            # and universe) and one symbol, so this read does not grow with
            # job history.
            rows = (
                session.query(PatternHit)
                # The matrix never reads payload_json (the ~19KB geometry
                # blob); loading only the summary columns keeps the query and
                # response small without changing any matrix field.
                .options(defer(PatternHit.payload_json))
                .filter(
                    PatternHit.symbol == symbol.upper(),
                    PatternHit.timeframe.in_(PATTERN_TIMEFRAMES),
                    PatternHit.job_id.in_(job_ids),
                )
                .order_by(PatternHit.confidence.desc(), PatternHit.id.desc())
                .all()
            )
            # Merge the per-universe hits with the store's dedupe rule: one
            # MAX(id) copy per dated identity; undated rows pass through.
            winner_id: dict[tuple[str, str, str], Any] = {}
            for hit in rows:
                if hit.start_date:
                    key = (hit.timeframe, hit.pattern_id, hit.start_date)
                    if key not in winner_id or hit.id > winner_id[key]:
                        winner_id[key] = hit.id
            displayed_jobs: dict[str, list[str]] = {
                timeframe: [] for timeframe in PATTERN_TIMEFRAMES
            }
            for hit in rows:
                if hit.start_date:
                    key = (hit.timeframe, hit.pattern_id, hit.start_date)
                    if hit.id != winner_id[key]:
                        continue
                bucket = empty.get(hit.timeframe)
                if bucket is not None and len(bucket["hits"]) < _MAX_PATTERN_HITS:
                    bucket["hits"].append(_serialize_pattern_hit(hit))
                    displayed_jobs[hit.timeframe].append(hit.job_id)
            for timeframe, job_ids_shown in displayed_jobs.items():
                distinct = list(dict.fromkeys(job_ids_shown))
                if not distinct:
                    continue
                bucket = empty[timeframe]
                if len(distinct) == 1:
                    universe, finished_at = jobs_by_id[distinct[0]]
                    bucket["job_id"] = distinct[0]
                    bucket["universe"] = universe
                    bucket["scanned_at"] = (
                        finished_at.isoformat() if finished_at else None
                    )
                else:
                    finished_values = [
                        jobs_by_id[job_id][1]
                        for job_id in distinct
                        if jobs_by_id[job_id][1] is not None
                    ]
                    bucket["job_id"] = None
                    bucket["universe"] = None
                    bucket["scanned_at"] = (
                        max(finished_values).isoformat() if finished_values else None
                    )
            return empty
        finally:
            session.close()
    except Exception:
        return empty


def load_snapshot(symbol: str, timeframe: str) -> Optional[dict[str, Any]]:
    """Read the precomputed daily book through the market-data gateway.

    Kept as a thin alias so existing API tests/imports stay stable; the
    implementation (and the DB model dependency) lives in
    :mod:`market_feed.snapshots`.
    """
    from market_feed import load_level_snapshot

    return load_level_snapshot(symbol, timeframe)


def build_levels_payload(
    symbol: str,
    timeframe: str = "1D",
    *,
    lookback_bars: Optional[int] = None,
    api_client=None,
    source: str = "auto",
    include_patterns: bool = True,
) -> Optional[dict[str, Any]]:
    """Build and project a LevelBook for ``symbol``, or ``None`` on no data.

    ``lookback_bars`` limits the candle window passed to the detectors (the
    S/R and trendline lanes default to their own 400-bar lookback when unset).
    Returns a JSON-safe dict; ``None`` means candles could not be fetched or
    the frame lacked OHLC columns.
    """
    if source != "live":
        snapshot = load_snapshot(symbol, timeframe)
        if snapshot is not None:
            # Stored books predate display selection; derive it from the
            # book's own levels so the payload shape never depends on age.
            snapshot.setdefault(
                "display_zones",
                select_display_zones(snapshot.get("levels") or []),
            )
            snapshot["patterns"] = (
                load_pattern_matrix(symbol) if include_patterns else {}
            )
            return snapshot
        if source == "snapshot":
            return None

    patterns = load_pattern_matrix(symbol) if include_patterns else {}

    from chart_patterns.candles import fetch_for_timeframe

    fetch_kwargs = {
        "lookback_bars": lookback_bars,
        "api_client": api_client,
        "include_partial_today": False,
    }
    if timeframe == "1D":
        # as_of/spot and every level are published as the current book; a
        # one-session-lagged cache would label Friday's book as Monday's.
        fetch_kwargs["max_lag_sessions"] = 0
    df = fetch_for_timeframe(symbol=symbol, tf_id=timeframe, **fetch_kwargs)
    if df is None or df.empty:
        return None
    frame = df.tail(lookback_bars) if lookback_bars else df
    if not set(OHLC_COLUMNS).issubset(set(frame.columns)):
        return None

    spot = float(frame["close"].iloc[-1])
    as_of = _ist_date(frame.index[-1]) or str(frame.index[-1])[:10]

    ctx: dict[str, Any] = {}
    pivot_hlc = None
    if timeframe == "1D":
        hlc = _last_hlc(frame)
        if hlc is not None:
            pivot_hlc = hlc
            ctx["session_hlc"] = {**hlc, "as_of": as_of}
    vwap_config = _vwap_config(timeframe)
    if vwap_config is not None:
        ctx["vwap_config"] = vwap_config
    week52 = _load_week52(symbol)
    if week52 is not None:
        ctx["week52"] = week52

    book = build_level_book(
        symbol=symbol,
        timeframe=timeframe,
        as_of=as_of,
        candles=frame,
        pivot_hlc=pivot_hlc,
        spot=spot,
        ctx=ctx or None,
    )
    payload = project_book(book, candle_count=len(frame))
    payload.setdefault(
        "display_zones", select_display_zones(payload.get("levels") or [])
    )
    payload["patterns"] = patterns
    return payload