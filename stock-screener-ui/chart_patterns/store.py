"""Persistence helpers for chart-pattern jobs + hits.

The DB row is the durable source of truth; ``jobs.py`` mirrors live state to
Redis. All helpers accept the module-level session factory so tests can point
``set_session_factory`` at an in-memory engine.
"""
from __future__ import annotations

import json
import logging
import math
from typing import Any, Iterable, Optional

from sqlalchemy import case, func, literal, or_

from trading.week52.math import rounded_gap_pct_to_52w_high

logger = logging.getLogger(__name__)

from db.database import SessionLocal

from .history import select_last_n

try:  # models are registered via db.models on normal import
    from db.models.chart_patterns import PatternComputeJob, PatternHit
except Exception:  # pragma: no cover
    PatternComputeJob = None
    PatternHit = None


_session_factory = SessionLocal

_JOB_FIELDS = (
    "universe", "timeframe", "status", "total", "done", "failed", "skipped",
    "queue_position", "data_through", "error", "requested_by", "params_json",
    "started_at", "finished_at",
)

_DATETIME_FIELDS = {"started_at", "finished_at"}


def _coerce_datetime(value):
    if value is None or not isinstance(value, str):
        return value
    try:
        from datetime import datetime

        return datetime.fromisoformat(value)
    except ValueError:
        return None


def _utc_stamp(value) -> str | None:
    """ISO string for a DB job timestamp, with an explicit UTC offset.

    ``pattern_compute_jobs.started_at/finished_at`` are naive ``Column(DateTime)``
    values written in UTC, so ``datetime.isoformat()`` emits no zone. A naive
    stamp then reaches the browser as local/IST wall time and skews age, ETA and
    the stale-scan guard by the zone offset. Stamp the offset at the boundary:
    naive values are UTC; values that already carry a zone are left untouched.
    """
    if value is None:
        return None
    from datetime import datetime

    if hasattr(value, "isoformat") and not isinstance(value, str):
        iso = value.isoformat()
        naive = getattr(value, "tzinfo", None) is None
    else:
        iso = str(value)
        try:
            naive = datetime.fromisoformat(iso).tzinfo is None
        except ValueError:
            return iso
    if naive and not iso.endswith("Z"):
        return f"{iso}+00:00"
    return iso


def _parse_params(raw) -> dict:
    if raw is None:
        return {}
    if isinstance(raw, dict):
        return dict(raw)
    if isinstance(raw, str):
        try:
            parsed = json.loads(raw)
        except (TypeError, ValueError):
            return {}
        return dict(parsed) if isinstance(parsed, dict) else {}
    return {}


def _with_params(row_dict: dict, raw) -> dict:
    for field in _DATETIME_FIELDS:
        if field in row_dict:
            row_dict[field] = _utc_stamp(row_dict[field])
    row_dict["params"] = _parse_params(raw)
    return row_dict


def _finite_or_none(value) -> float | None:
    """float(value) or None for None/NaN/Inf/garbage."""
    if value is None:
        return None
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    # Reject NaN/Inf so non-finite floats never reach the DB/JSON layer.
    if not math.isfinite(out):
        return None
    return out


def _coalesce_num(value) -> float:
    """Coerce ``value`` to float, returning 0.0 for None/NaN/Inf/garbage."""
    out = _finite_or_none(value)
    return 0.0 if out is None else out


def breakout_score(dto: dict) -> float:
    """Breakout conviction score (0–100) from stored columns only.

    ``score = round(0.45*range_pos + 0.25*confidence + 0.20*status_w
    + 0.10*direction_w, 1)`` where ``status_w`` is confirmed=100 /
    forming=60 / else=0 and ``direction_w`` is bullish=100 / neutral=50 /
    bearish=0 (anything else=0). ``range_pos``/``confidence`` coalesce to 0.
    ``to_52w_high`` is intentionally NOT an input (it is attached post-query).
    Never raises: non-dict input yields 0.0.
    """
    try:
        item = dto if isinstance(dto, dict) else {}
        status_w = {"confirmed": 100.0, "forming": 60.0}.get(str(item.get("status") or ""), 0.0)
        direction_w = {"bullish": 100.0, "neutral": 50.0, "bearish": 0.0}.get(
            str(item.get("direction") or ""), 0.0
        )
        score = (
            0.45 * _coalesce_num(item.get("range_pos"))
            + 0.25 * _coalesce_num(item.get("confidence"))
            + 0.20 * status_w
            + 0.10 * direction_w
        )
        return round(score, 1)
    except Exception:
        return 0.0


def _breakout_score_expr():
    """SQLAlchemy expression mirroring :func:`breakout_score` for ORDER BY."""
    status_w = case(
        (PatternHit.status == "confirmed", 100.0),
        (PatternHit.status == "forming", 60.0),
        else_=0.0,
    )
    direction_w = case(
        (PatternHit.direction == "bullish", 100.0),
        (PatternHit.direction == "neutral", 50.0),
        (PatternHit.direction == "bearish", 0.0),
        else_=0.0,
    )
    return (
        0.45 * func.coalesce(PatternHit.range_pos, 0.0)
        + 0.25 * func.coalesce(PatternHit.confidence, 0.0)
        + 0.20 * status_w
        + 0.10 * direction_w
    )


def set_session_factory(factory) -> None:
    global _session_factory
    _session_factory = factory


def reset_session_factory() -> None:
    global _session_factory
    _session_factory = SessionLocal


def _new_session():
    return _session_factory()



def save_job(job: dict) -> dict:
    job_id = job.get("job_id") or job.get("id")
    if not job_id:
        raise ValueError("job dict requires 'job_id'")
    job = dict(job)
    # The API/jobs layer passes ``params`` (a dict); the column is ``params_json``.
    if "params_json" not in job and "params" in job:
        params = job.get("params")
        if params is None:
            job["params_json"] = None
        elif isinstance(params, str):
            job["params_json"] = params
        else:
            try:
                job["params_json"] = json.dumps(params)
            except (TypeError, ValueError):
                job["params_json"] = str(params)
    session = _new_session()
    try:
        row = session.query(PatternComputeJob).filter(PatternComputeJob.id == job_id).first()
        if row is None:
            row = PatternComputeJob(id=job_id)
            session.add(row)
        for field in _JOB_FIELDS:
            if field in job and job[field] is not None:
                value = _coerce_datetime(job[field]) if field in _DATETIME_FIELDS else job[field]
                setattr(row, field, value)
            elif field in ("total", "done", "failed", "skipped") and job.get(field) is None:
                setattr(row, field, 0)
        if not row.universe:
            row.universe = job.get("universe") or ""
        if not row.timeframe:
            row.timeframe = job.get("timeframe") or ""
        if not row.status:
            row.status = job.get("status") or "queued"
        session.commit()
        session.refresh(row)
        return _with_params(row.to_dict(), row.params_json)
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()


def update_job(job_id: str, **fields) -> Optional[dict]:
    session = _new_session()
    try:
        row = session.query(PatternComputeJob).filter(PatternComputeJob.id == job_id).first()
        if row is None:
            return None
        for key, value in fields.items():
            if key in _JOB_FIELDS or key in ("id",):
                if key in _DATETIME_FIELDS:
                    value = _coerce_datetime(value)
                setattr(row, key, value)
        session.commit()
        session.refresh(row)
        return _with_params(row.to_dict(), row.params_json)
    except Exception:
        session.rollback()
        return None
    finally:
        session.close()


def get_job(job_id: str) -> Optional[dict]:
    session = _new_session()
    try:
        row = session.query(PatternComputeJob).filter(PatternComputeJob.id == job_id).first()
        return _with_params(row.to_dict(), row.params_json) if row else None
    except Exception:
        return None
    finally:
        session.close()


def latest_completed_job(universe: str, timeframe: str) -> Optional[dict]:
    session = _new_session()
    try:
        row = (
            session.query(PatternComputeJob)
            .filter(
                PatternComputeJob.universe == universe,
                PatternComputeJob.timeframe == timeframe,
                PatternComputeJob.status == "completed",
            )
            .order_by(
                PatternComputeJob.finished_at.desc().nullslast(),
                PatternComputeJob.id.desc(),
            )
            .first()
        )
        return _with_params(row.to_dict(), row.params_json) if row else None
    except Exception:
        return None
    finally:
        session.close()


def latest_hits_by_symbol(
    universe: str, timeframe: str, exclude_job_id: Optional[str] = None
) -> dict[str, dict]:
    """The previous completed job's hits for a universe/timeframe, keyed by symbol.

    Returns the latest completed job (excluding ``exclude_job_id``) and keeps the
    newest hit per symbol. Each value is the hit dto with ``source_sig``
    promoted from ``payload_json`` to the top level, so
    :func:`chart_patterns.scan.run_job` can compare signatures without re-parsing
    payloads. Returns ``{}`` when there is no
    previous completed job with hits, and never raises on DB failure.

    This is the read side of the source-signature reuse contract: a symbol whose
    stored ``source_sig`` still matches its current frame is skipped at detect
    time and its stored hit is re-persisted under the new job id.
    """
    session = _new_session()
    try:
        q = (
            session.query(PatternHit)
            .join(PatternComputeJob, PatternComputeJob.id == PatternHit.job_id)
            .filter(
                PatternComputeJob.universe == universe,
                PatternComputeJob.timeframe == timeframe,
                PatternComputeJob.status == "completed",
            )
        )
        if exclude_job_id:
            q = q.filter(PatternComputeJob.id != exclude_job_id)
        q = q.order_by(
            PatternComputeJob.finished_at.desc().nullslast(),
            PatternComputeJob.id.desc(),
            PatternHit.id.desc(),
        )
        rows = q.all()
        by_symbol: dict[str, dict] = {}
        for row in rows:
            sym = row.symbol
            if sym in by_symbol:
                continue
            payload = _payload_dict(row.payload_json)
            dto = row.to_dict(payload)
            source_sig = payload.get("source_sig")
            dto["source_sig"] = str(source_sig) if source_sig else None
            by_symbol[sym] = dto
        return by_symbol
    except Exception:
        return {}
    finally:
        session.close()


def list_jobs(active_only: bool = False, limit: int = 50) -> list[dict]:
    session = _new_session()
    try:
        q = session.query(PatternComputeJob)
        if active_only:
            q = q.filter(PatternComputeJob.status.in_(("queued", "running")))
        q = q.order_by(PatternComputeJob.created_at.desc())
        return [_with_params(row.to_dict(), row.params_json) for row in q.limit(limit).all()]
    except Exception:
        return []
    finally:
        session.close()



def delete_hits_for(
    universe: str,
    timeframe: str,
    keep_job_id: Optional[str] = None,
    symbols: Optional[Iterable[str]] = None,
) -> int:
    """Remove hits from *previous* jobs for a universe/timeframe.

    A new scan supersedes the old one; without this, results would accumulate
    stale hits from earlier detector versions / prior runs and the UI would show
    duplicates. ``keep_job_id`` (the current job) is preserved.

    ``symbols`` scopes the delete to those symbols. Custom scans all share
    ``universe="custom"``, so without it a scan of one symbol set would delete
    another set's results. Returns rows deleted.
    """
    session = _new_session()
    try:
        q = session.query(PatternComputeJob.id).filter(
            PatternComputeJob.universe == universe,
            PatternComputeJob.timeframe == timeframe,
        )
        if keep_job_id:
            q = q.filter(PatternComputeJob.id != keep_job_id)
        job_ids = [row[0] for row in q]
        if not job_ids:
            return 0
        scope = [str(sym).strip().upper() for sym in (symbols or []) if str(sym).strip()]
        q = session.query(PatternHit).filter(PatternHit.job_id.in_(job_ids))
        if scope:
            q = q.filter(PatternHit.symbol.in_(scope))
        deleted = q.delete(synchronize_session=False)
        session.commit()
        return int(deleted or 0)
    except Exception:
        session.rollback()
        return 0
    finally:
        session.close()


def _add_hit_rows(session, job_id: str, hits: Iterable[dict]) -> int:
    """Add ``PatternHit`` rows for ``hits`` to an open session (no commit).

    Shared by :func:`save_hits` (single symbol) and :func:`save_hits_batch`
    (many symbols in one transaction). Row construction is identical to the
    legacy per-symbol path so stored columns are unchanged.
    """
    saved = 0
    for hit in hits:
        payload = {
            "trendlines": hit.get("trendlines") or [],
            "notes": hit.get("notes") or "",
            "pivots": hit.get("pivots") or [],
            "source_sig": hit.get("source_sig") or "",
        }
        row = PatternHit(
            job_id=job_id,
            symbol=(hit.get("symbol") or "").upper(),
            name=hit.get("name"),
            timeframe=str(hit.get("timeframe") or ""),
            pattern_id=hit.get("pattern_id") or "",
            pattern_name=hit.get("pattern_name") or "",
            family=hit.get("family") or "",
            direction=hit.get("direction") or "",
            status=hit.get("status") or "",
            quality=hit.get("quality"),
            confidence=_num(hit.get("confidence")),
            start_date=_str(hit.get("start_date")),
            end_date=_str(hit.get("end_date")),
            start_price=_num(hit.get("start_price")),
            end_price=_num(hit.get("end_price")),
            breakout_level=_num(hit.get("breakout_level")),
            target=_num(hit.get("target")),
            stop=_num(hit.get("stop")),
            rr=_num(hit.get("rr")),
            bars_ago=_int(hit.get("bars_ago")),
            volume_confirmed=bool(hit.get("volume_confirmed")),
            base_days=_int(hit.get("base_days")),
            range_pct=_num(hit.get("range_pct")),
            range_pos=_num(hit.get("range_pos")),
            payload_json=json.dumps(payload),
        )
        session.add(row)
        saved += 1
    return saved


def save_hits(job_id: str, hits: Iterable[dict]) -> int:
    """Persist detected hits (already enriched with symbol/name/timeframe).

    Single-symbol convenience wrapper around :func:`_add_hit_rows` that owns
    its own session and commit. Kept for direct callers and tests.
    """
    session = _new_session()
    try:
        saved = _add_hit_rows(session, job_id, hits)
        session.commit()
        return saved
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()


def save_hits_batch(entries: list[tuple[str, list[dict]]]) -> int:
    """Persist hits for several jobs in a single session/transaction.

    ``entries`` is a list of ``(job_id, hits)`` pairs. All rows are inserted
    and committed in one transaction, so a batch of symbols costs one session
    and one commit instead of one per symbol. Returns the total rows saved.
    """
    session = _new_session()
    saved = 0
    try:
        for job_id, hits in entries:
            saved += _add_hit_rows(session, job_id, hits)
        session.commit()
        return saved
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()


def _payload_dict(raw) -> dict:
    """Parse a hit's ``payload_json`` once; accept an already-parsed dict too.

    The read paths parse each row once and hand the dict to ``to_dict`` and the
    field helpers, replacing repeated ``json.loads`` calls per row.
    """
    if isinstance(raw, dict):
        return raw
    if not raw:
        return {}
    try:
        parsed = json.loads(raw) if isinstance(raw, str) else {}
    except (TypeError, ValueError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _payload_source_sig(raw) -> Optional[str]:
    """``source_sig`` carried in a hit's ``payload_json``.

    Accepts the once-parsed payload dict. Missing or malformed values yield
    ``None`` (legacy rows never had a source signature).
    """
    sig = _payload_dict(raw).get("source_sig")
    return str(sig) if sig else None


def _normalize_date_bound(value, *, upper: bool) -> Optional[str]:
    """Normalize a user date/time bound for lexicographic ``end_date`` compare.

    Stored ``end_date`` is ``"YYYY-MM-DD"`` for daily hits and
    ``"YYYY-MM-DD HH:MM"`` for intraday hits. User bounds may use ``T`` or a
    space and may be date-only or midnight:

    * date-only (or ``00:00[:00]``) lower → the bare day, so a daily row on
      that day is still ``>=`` the bound;
    * date-only (or ``00:00[:00]``) upper → ``"<day> 23:59:59"``, so every hit
      formed on that day is included;
    * a real time keeps its precision: an upper without seconds is padded to
      ``:00`` (whole minute inclusive), while a lower without seconds stays at
      minute precision (a hit stored at that exact minute is included).
    """
    text = str(value).strip() if value is not None else ""
    if not text:
        return None
    text = text.replace("T", " ", 1)
    date_part, _, time_part = text.partition(" ")
    date_part = date_part[:10].strip()
    if not date_part:
        return None
    time_part = time_part.strip()
    if "." in time_part:
        time_part = time_part.split(".", 1)[0].rstrip()
    for marker in ("Z", "+"):
        if marker in time_part:
            time_part = time_part.split(marker, 1)[0].rstrip()
    pieces = [piece for piece in time_part.split(":") if piece]
    if pieces and all(piece.isdigit() for piece in pieces):
        pieces = pieces[:3]
        hh = pieces[0].zfill(2)
        mm = pieces[1].zfill(2) if len(pieces) > 1 else "00"
        ss = pieces[2].zfill(2) if len(pieces) > 2 else None
        if hh == "00" and mm == "00" and (ss is None or ss == "00"):
            return f"{date_part} 23:59:59" if upper else date_part
        if ss is None or (not upper and ss == "00"):
            # Upper without seconds: include the whole minute. Lower without
            # seconds: keep minute precision so the stored minute is inclusive.
            return (
                f"{date_part} {hh}:{mm}:00"
                if upper
                else f"{date_part} {hh}:{mm}"
            )
        return f"{date_part} {hh}:{mm}:{ss}"
    return f"{date_part} 23:59:59" if upper else date_part


def _apply_filters(query, filters: dict, session=None):
    join_job = bool(filters.get("universe")) 
    if join_job:
        query = query.join(PatternComputeJob, PatternComputeJob.id == PatternHit.job_id)

    if filters.get("job_id"):
        query = query.filter(PatternHit.job_id == filters["job_id"])
    if filters.get("universe"):
        query = query.filter(PatternComputeJob.universe == filters["universe"])
    if filters.get("timeframe"):
        query = query.filter(PatternHit.timeframe == filters["timeframe"])
    if filters.get("from_date"):
        from_bound = _normalize_date_bound(filters["from_date"], upper=False)
        if from_bound:
            query = query.filter(PatternHit.end_date >= from_bound)
    if filters.get("to_date"):
        to_bound = _normalize_date_bound(filters["to_date"], upper=True)
        if to_bound:
            query = query.filter(PatternHit.end_date <= to_bound)
    symbols = filters.get("symbol")
    if symbols:
        if isinstance(symbols, str):
            symbols = [symbols]
        query = query.filter(PatternHit.symbol.in_([str(s).upper() for s in symbols]))
    if filters.get("q"):
        escaped = (
            str(filters["q"]).replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        )
        like = f"%{escaped}%"
        query = query.filter(
            PatternHit.symbol.ilike(like, escape="\\")
            | PatternHit.name.ilike(like, escape="\\")
        )
    pattern_ids = filters.get("pattern_id")
    if pattern_ids:
        if isinstance(pattern_ids, str):
            query = query.filter(PatternHit.pattern_id == pattern_ids)
        else:
            query = query.filter(PatternHit.pattern_id.in_(list(pattern_ids)))

    for key, column in (
        ("family", PatternHit.family),
        ("direction", PatternHit.direction),
        ("status", PatternHit.status),
        ("quality", PatternHit.quality),
    ):
        values = filters.get(key)
        if values:
            if isinstance(values, str):
                values = [values]
            query = query.filter(column.in_(list(values)))

    if filters.get("formed_within_bars") is not None:
        query = query.filter(PatternHit.bars_ago <= int(filters["formed_within_bars"]))
    if filters.get("min_rr") is not None:
        query = query.filter(PatternHit.rr >= float(filters["min_rr"]))
    if filters.get("min_base_days") is not None:
        query = query.filter(PatternHit.base_days >= int(filters["min_base_days"]))
    if filters.get("max_range_pct") is not None:
        query = query.filter(PatternHit.range_pct <= float(filters["max_range_pct"]))
    if filters.get("min_breakout_score") is not None:
        # Mirrors the displayed/ordered breakout score; range_pos/confidence
        # NULLs coalesce to 0, so sparse rows are still scored (not dropped).
        # The displayed score is rounded to 1dp, so the filter wraps the
        # same round() — a raw 49.98 displays as 50.0 and must pass a
        # min_breakout_score=50 filter.
        query = query.filter(
            func.round(_breakout_score_expr(), 1) >= float(filters["min_breakout_score"])
        )
    if filters.get("min_range_pos") is not None:
        # NULL range_pos rows compare NULL (not TRUE) and are excluded.
        query = query.filter(PatternHit.range_pos >= float(filters["min_range_pos"]))
    if filters.get("volume_confirmed") is not None:
        query = query.filter(PatternHit.volume_confirmed.is_(bool(filters["volume_confirmed"])))
    if filters.get("max_52w_gap") is not None:
        from db.models.level_book import StockLevelBook

        sess = session if session is not None else query.session
        gap = (
            (StockLevelBook.high_52w - StockLevelBook.close_52w)
            / StockLevelBook.high_52w
            * 100
        )
        near = sess.query(StockLevelBook.symbol).filter(
            StockLevelBook.timeframe == "1D",
            StockLevelBook.high_52w.isnot(None),
            StockLevelBook.close_52w.isnot(None),
            gap <= float(filters["max_52w_gap"]),
        )
        query = query.filter(PatternHit.symbol.in_(near))
    return query


def _needs_dedupe(filters: dict) -> bool:
    """True when hits may repeat across jobs (no explicit job scope).

    A symbol can belong to several scanned universes, so the same detection is
    stored once per job. A universe scope does not prevent repeats either:
    several jobs for the same universe store the same pattern identity, so
    universe-scoped reads dedupe too. Only an explicit ``job_id`` is already
    scoped to a single job's rows and keeps its exact behaviour.
    """
    return not filters.get("job_id")


def _attach_52w_gaps(session, items: list) -> None:
    """Attach ``to_52w_high`` (percent gap to the 52W high) to each item, in place.

    A single LevelBook 52W query covers the whole page; symbols with no
    row get ``None``.
    """
    if not items:
        return
    try:
        from db.models.level_book import StockLevelBook
    except Exception:
        for item in items:
            if isinstance(item, dict):
                item["to_52w_high"] = None
        return
    symbols = [str(item.get("symbol") or "").upper() for item in items if isinstance(item, dict)]
    symbols = [s for s in symbols if s]
    if not symbols:
        for item in items:
            if isinstance(item, dict):
                item["to_52w_high"] = None
        return
    try:
        rows = (
            session.query(
                StockLevelBook.symbol,
                StockLevelBook.high_52w,
                StockLevelBook.close_52w,
            )
            .filter(
                StockLevelBook.symbol.in_(symbols),
                StockLevelBook.timeframe == "1D",
                StockLevelBook.high_52w.isnot(None),
                StockLevelBook.close_52w.isnot(None),
            )
            .all()
        )
    except Exception:
        rows = []
    gaps: dict[str, float] = {}
    for symbol, high, close in rows:
        try:
            if high:
                gaps[str(symbol).upper()] = rounded_gap_pct_to_52w_high(high, close)
        except (TypeError, ZeroDivisionError, ArithmeticError):
            continue
    for item in items:
        if isinstance(item, dict):
            item["to_52w_high"] = gaps.get(str(item.get("symbol") or "").upper())


def _price_number(value) -> Optional[float]:
    """Finite numeric price, or ``None`` — mirrors the frontend ``typeof number``."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    return number if math.isfinite(number) else None


def _trigger_levels(dto: dict) -> tuple[Optional[float], Optional[float]]:
    """Box top/bottom exactly as ``triggerDistance.triggerLevels`` derives them.

    First point of each non-empty trendline is an edge; the upper is the highest
    of those (or the highest pivot high). The lower is the lowest level below
    the upper (or the lowest pivot low). Never raises.
    """
    prices: list[float] = []
    for line in dto.get("trendlines") or []:
        if not isinstance(line, (list, tuple)) or not line:
            continue
        first = line[0]
        price = first.get("price") if isinstance(first, dict) else None
        number = _price_number(price)
        if number is not None:
            prices.append(number)

    pivots = [p for p in (dto.get("pivots") or []) if isinstance(p, dict)]
    pivot_highs = [
        number for pivot in pivots
        if pivot.get("kind") != "low"
        for number in (_price_number(pivot.get("price")),)
        if number is not None
    ]
    upper = max(prices) if prices else (max(pivot_highs) if pivot_highs else None)

    below = [price for price in prices if upper is None or price < upper]
    pivot_lows = [
        number for pivot in pivots
        if pivot.get("kind") != "high"
        for number in (_price_number(pivot.get("price")),)
        if number is not None and (upper is None or number < upper)
    ]
    lower = min(below) if below else (min(pivot_lows) if pivot_lows else None)
    return upper, lower


def display_status_for_hit(dto: dict, last_close) -> str:
    """Lower-case display label for one hit, mirroring ``patternDisplayStatus``.

    Missing/non-positive close or trigger → raw status passthrough. Non-base
    patterns (not ``consolidation`` and no ``base_days``) also keep the raw
    status. A base is EXTENDED >5% above the trigger, BREAKOUT from the trigger
    to +5%, ARMED inside the box (or with no lower edge), INVALID below it.
    """
    raw = str(dto.get("status") or "").strip().lower() or "unknown"
    close = _price_number(last_close)
    if close is None or close <= 0:
        return raw

    base_days = _int(dto.get("base_days")) or 0
    if dto.get("pattern_id") != "consolidation" and base_days <= 0:
        return raw

    upper, lower = _trigger_levels(dto)
    if upper is None or upper <= 0:
        return raw

    dist = ((close - upper) / upper) * 100
    if dist > 5:
        return "extended"
    if dist >= 0:
        return "breakout"
    if lower is None or close >= lower:
        return "armed"
    return "invalid"


def _attach_display_closes(session, items: list) -> None:
    """Attach the LevelBook daily close to each item, in place.

    One ``stock_level_book`` query covers every symbol on the page. Closes
    are recorded only for ``timeframe == "1D"`` items (a code-level contract,
    not a data accident): a 1D close must never price a 5m hit, and a 5m
    LevelBook row must never price one either. Symbols without a row (or
    without a stored ``spot``) get ``None`` so the label falls back to the
    raw status rather than guessing from ``end_price``.
    """
    if not items:
        return
    try:
        from db.models.level_book import StockLevelBook
    except Exception:
        for item in items:
            if isinstance(item, dict):
                item["_display_close"] = None
        return
    symbols = sorted({
        str(item.get("symbol") or "").upper()
        for item in items
        if isinstance(item, dict) and item.get("symbol")
    })
    closes: dict[str, float] = {}
    if symbols:
        try:
            rows = (
                session.query(
                    StockLevelBook.symbol,
                    StockLevelBook.timeframe,
                    StockLevelBook.spot,
                )
                .filter(
                    StockLevelBook.symbol.in_(symbols),
                    StockLevelBook.timeframe == "1D",
                    StockLevelBook.spot.isnot(None),
                )
                .all()
            )
        except Exception:
            rows = []
        for symbol, timeframe, spot in rows:
            if str(timeframe) != "1D":
                continue
            number = _price_number(spot)
            if number is not None:
                closes[str(symbol).upper()] = number
    for item in items:
        if isinstance(item, dict):
            if str(item.get("timeframe") or "") == "1D":
                item["_display_close"] = closes.get(
                    str(item.get("symbol") or "").upper()
                )
            else:
                item["_display_close"] = None


def _order_by(filters: dict):
    if filters.get("sort") == "newest":
        return (
            PatternHit.bars_ago.asc(),
            PatternHit.confidence.desc().nullslast(),
            PatternHit.id.desc(),
        )
    if filters.get("sort") == "range_pos":
        return (
            PatternHit.range_pos.desc().nullslast(),
            PatternHit.confidence.desc().nullslast(),
            PatternHit.id.desc(),
        )
    if filters.get("sort") == "breakout":
        return (
            _breakout_score_expr().desc(),
            PatternHit.confidence.desc().nullslast(),
            PatternHit.id.desc(),
        )
    return (PatternHit.confidence.desc().nullslast(), PatternHit.id.desc())


def _ordered_dtos(session, base, order_by) -> list[dict]:
    items = []
    for row in base.order_by(*order_by).all():
        payload = _payload_dict(row.payload_json)
        dto = row.to_dict(payload)
        dto["breakout_score"] = breakout_score(dto)
        dto["source_sig"] = _payload_source_sig(payload)
        items.append(dto)
    _attach_52w_gaps(session, items)
    return items


def _filter_display_statuses(items: list, statuses) -> list[dict]:
    wanted = {
        str(value or "").strip().lower()
        for value in (statuses or [])
        if str(value or "").strip()
    }
    out = []
    for item in items:
        close = item.pop("_display_close", None)
        if not wanted or display_status_for_hit(item, close) in wanted:
            out.append(item)
    return out


def _summary_for_display(session, filters: dict, base, items: list[dict]) -> dict:
    """Summary counters computed from the display-filtered hit list."""
    confirmed = forming = bullish = bearish = 0
    data_through = None
    pattern_counts: dict[str, int] = {}
    family_counts: dict[str, int] = {}
    for item in items:
        status = item.get("status")
        direction = item.get("direction")
        if status == "confirmed":
            confirmed += 1
        elif status == "forming":
            forming += 1
        if direction == "bullish":
            bullish += 1
        elif direction == "bearish":
            bearish += 1
        end_date = item.get("end_date")
        if end_date is not None and (data_through is None or end_date > data_through):
            data_through = end_date
        pattern_id = item.get("pattern_id")
        if pattern_id:
            pattern_counts[str(pattern_id)] = pattern_counts.get(str(pattern_id), 0) + 1
        family = item.get("family")
        if family:
            family_counts[str(family)] = family_counts.get(str(family), 0) + 1
    total = len(items)
    return {
        "scanned": _scanned_count(session, filters, base),
        "patterns": total,
        "in_view": total,
        "confirmed": confirmed,
        "forming": forming,
        "bullish": bullish,
        "bearish": bearish,
        "data_through": data_through,
        "last_scan_at": _last_scan_at(session, filters),
        "pattern_counts": pattern_counts,
        "family_counts": family_counts,
    }


def _deduped_base(session, base):
    """Restrict ``base`` to the newest row per pattern identity.

    Identity is ``(symbol, timeframe, pattern_id, start_date)`` and newest is the
    largest autoincrement ``id`` (later jobs insert later rows). ``end_date`` is
    excluded so a pattern re-detected a bar later in another job collapses to its
    newest instance instead of listing twice.

    Rows with a NULL/empty ``start_date`` have no identity to collapse on:
    every such row passes through untouched (SQL's GROUP BY would otherwise
    lump all NULLs into one group and silently drop distinct hits).
    """
    ids_subq = (
        base.with_entities(func.max(PatternHit.id))
        .filter(
            PatternHit.start_date.isnot(None),
            PatternHit.start_date != "",
        )
        .group_by(
            PatternHit.symbol,
            PatternHit.timeframe,
            PatternHit.pattern_id,
            PatternHit.start_date,
        )
        .subquery()
    )
    undated_ids_subq = (
        base.with_entities(PatternHit.id)
        .filter(
            or_(
                PatternHit.start_date.is_(None),
                PatternHit.start_date == "",
            )
        )
        .subquery()
    )
    return session.query(PatternHit).filter(
        or_(PatternHit.id.in_(ids_subq), PatternHit.id.in_(undated_ids_subq))
    )


def query_results(filters: dict, limit: Optional[int] = 100, offset: int = 0):
    """Return ``(items, total, summary)`` for the given filters.

    ``limit=None`` fetches every matching row (no ``LIMIT`` clause) — used by
    the batch lookup, which caps each symbol *after* grouping so a single
    high-volume symbol cannot starve the others out of the result set.

    Ordering is confidence-first by default. ``filters["sort"] == "newest"``
    instead surfaces the freshest formations first (``bars_ago`` ascending),
    breaking ties by confidence then insertion order.
    ``filters["sort"] == "range_pos"`` orders by consolidation ``range_pos``
    descending (NULLs last), breaking ties by confidence then insertion order.
    ``filters["sort"] == "breakout"`` orders by the breakout-conviction
    expression ``0.45*range_pos + 0.25*confidence + 0.20*status_w +
    0.10*direction_w`` descending (see :func:`breakout_score`), breaking
    ties by confidence then insertion order. Every returned hit carries
    ``breakout_score`` (rounded to 1dp).
    """
    session = _new_session()
    try:
        base = _apply_filters(session.query(PatternHit), filters, session)
        if _needs_dedupe(filters):
            base = _deduped_base(session, base)
        order_by = _order_by(filters)
        if filters.get("display_statuses"):
            # Display labels depend on the LevelBook close, so this filter runs
            # in Python over every SQL-filtered row and paging happens after it.
            items = _ordered_dtos(session, base, order_by)
            _attach_display_closes(session, items)
            items = _filter_display_statuses(items, filters["display_statuses"])
            total = len(items)
            start = max(0, int(offset))
            page = items[start:] if limit is None else items[start:start + max(0, int(limit))]
            return page, total, _summary_for_display(session, filters, base, items)
        total = base.count()
        query = base.order_by(*order_by).offset(max(0, int(offset)))
        if limit is not None:
            query = query.limit(max(0, int(limit)))
        rows = query.all()
        items = []
        for row in rows:
            payload = _payload_dict(row.payload_json)
            dto = row.to_dict(payload)
            dto["breakout_score"] = breakout_score(dto)
            dto["source_sig"] = _payload_source_sig(payload)
            items.append(dto)
        _attach_52w_gaps(session, items)

        summary = _summary_for(session, filters, base, total)
        return items, total, summary
    except Exception as exc:
        # Fail-soft keeps the page rendering, but "0 patterns found" from a
        # broken DB is indistinguishable from a real empty result without a
        # log line. Keep the shape, make the failure observable.
        logger.warning("pattern results query failed filters=%s error=%s", filters, exc)
        return [], 0, _empty_summary()
    finally:
        session.close()


def _status_direction_summary(base) -> tuple[int, int, int, int, Optional[str]]:
    """One GROUP BY (status, direction) for the four counters + data-through.

    Replaces four ``count()`` calls plus one ``max(end_date)``. ``MAX(end_date)``
    per group combined with a Python max equals the global ``max`` (SQL ``MAX``
    ignores NULLs), and only the exact ``confirmed``/``forming``/
    ``bullish``/``bearish`` values contribute, matching the old filters.
    """
    rows = (
        base.with_entities(
            PatternHit.status,
            PatternHit.direction,
            func.count(PatternHit.id),
            func.max(PatternHit.end_date),
        )
        .group_by(PatternHit.status, PatternHit.direction)
        .all()
    )
    confirmed = forming = bullish = bearish = 0
    data_through = None
    for status, direction, count, max_end in rows:
        n = int(count)
        if status == "confirmed":
            confirmed += n
        elif status == "forming":
            forming += n
        if direction == "bullish":
            bullish += n
        elif direction == "bearish":
            bearish += n
        if max_end is not None and (data_through is None or max_end > data_through):
            data_through = max_end
    return confirmed, forming, bullish, bearish, data_through


def _pattern_family_counts(base) -> tuple[dict[str, int], dict[str, int]]:
    """One UNION ALL for the pattern/family filter-rail chips.

    Both GROUP BY branches run over the whole filtered result set, not the
    capped page. Falsy keys (``None``/``""``) are excluded, matching the old
    ``_counts_by``. The discriminator distinguishes the two branches and
    ``literal``/``func.count`` keep the statement portable across SQLite and
    PostgreSQL.
    """
    try:
        pattern_q = (
            base.with_entities(
                literal("pattern"),
                PatternHit.pattern_id,
                func.count(PatternHit.id),
            )
            .group_by(PatternHit.pattern_id)
        )
        family_q = (
            base.with_entities(
                literal("family"),
                PatternHit.family,
                func.count(PatternHit.id),
            )
            .group_by(PatternHit.family)
        )
        rows = pattern_q.union_all(family_q).all()
    except Exception:
        return {}, {}
    pattern_counts: dict[str, int] = {}
    family_counts: dict[str, int] = {}
    for kind, key, count in rows:
        if not key:
            continue
        target = pattern_counts if kind == "pattern" else family_counts
        target[str(key)] = int(count)
    return pattern_counts, family_counts


def _summary_for(session, filters: dict, base, total: int) -> dict:
    confirmed, forming, bullish, bearish, data_through = _status_direction_summary(base)
    scanned = _scanned_count(session, filters, base)
    pattern_counts, family_counts = _pattern_family_counts(base)
    return {
        "scanned": scanned,
        "patterns": total,
        "in_view": total,
        "confirmed": confirmed,
        "forming": forming,
        "bullish": bullish,
        "bearish": bearish,
        "data_through": data_through,
        "last_scan_at": _last_scan_at(session, filters),
        "pattern_counts": pattern_counts,
        "family_counts": family_counts,
    }


def _last_scan_at(session, filters: dict) -> Optional[str]:
    """ISO timestamp of the latest *completed* job for the combo, else ``None``.

    The Patterns UI uses this to decide whether the currently displayed (but
    possibly stale) hits need a background refresh. Only completed jobs count:
    queued/running jobs have no meaningful ``finished_at`` yet, and failed jobs
    produced no usable hit set.
    """
    if not filters.get("universe") and not filters.get("timeframe"):
        return None
    try:
        q = session.query(func.max(PatternComputeJob.finished_at)).filter(
            PatternComputeJob.status == "completed"
        )
        if filters.get("universe"):
            q = q.filter(PatternComputeJob.universe == filters["universe"])
        if filters.get("timeframe"):
            q = q.filter(PatternComputeJob.timeframe == filters["timeframe"])
        return _utc_stamp(q.scalar())
    except Exception:
        return None


def _last_scan_at_many(session, universe, tf_ids) -> dict:
    """Latest completed ``finished_at`` per timeframe in ONE query.

    The read-cache keys for /matrix (and the single-tf /summary and /lookup)
    need the scan stamp for each requested timeframe. Asking ``_last_scan_at``
    once per timeframe cost one DB round-trip each; one GROUP BY over the same
    rows is equivalent and keeps the cache key exact.
    """
    result: dict = {}
    if not tf_ids:
        return result
    try:
        q = session.query(
            PatternComputeJob.timeframe,
            func.max(PatternComputeJob.finished_at),
        ).filter(
            PatternComputeJob.status == "completed",
            PatternComputeJob.timeframe.in_(list(tf_ids)),
        )
        if universe:
            q = q.filter(PatternComputeJob.universe == universe)
        for tf, value in q.group_by(PatternComputeJob.timeframe).all():
            result[tf] = _utc_stamp(value)
        return result
    except Exception:
        return {}


def _scanned_count(session, filters: dict, base) -> int:
    try:
        if filters.get("job_id"):
            row = (
                session.query(PatternComputeJob)
                .filter(PatternComputeJob.id == filters["job_id"])
                .first()
            )
            if row:
                return int(row.total or row.done or 0)
        if filters.get("universe") or filters.get("timeframe"):
            # Report the symbol count of the latest completed scan for the combo,
            # not the sum across every historical job (which grows unbounded).
            q = session.query(PatternComputeJob.total).filter(
                PatternComputeJob.status == "completed",
                PatternComputeJob.total.isnot(None),
            )
            if filters.get("universe"):
                q = q.filter(PatternComputeJob.universe == filters["universe"])
            if filters.get("timeframe"):
                q = q.filter(PatternComputeJob.timeframe == filters["timeframe"])
            row = q.order_by(
                PatternComputeJob.finished_at.desc().nullslast(),
                PatternComputeJob.id.desc(),
            ).first()
            if row and row[0]:
                return int(row[0])
            # No completed job matches: fall back to the latest job's total
            # regardless of status (queued/running/failed/cancelled), else 0.
            # The distinct-hits count would under-report (hits may be empty or
            # filtered); the job row is the source of truth for scan size.
            q_latest = session.query(PatternComputeJob.total)
            if filters.get("universe"):
                q_latest = q_latest.filter(
                    PatternComputeJob.universe == filters["universe"]
                )
            if filters.get("timeframe"):
                q_latest = q_latest.filter(
                    PatternComputeJob.timeframe == filters["timeframe"]
                )
            latest = q_latest.order_by(
                PatternComputeJob.finished_at.desc().nullslast(),
                PatternComputeJob.created_at.desc(),
                PatternComputeJob.id.desc(),
            ).first()
            if latest and latest[0]:
                return int(latest[0])
            return 0
        return int(base.with_entities(func.count(func.distinct(PatternHit.symbol))).scalar() or 0)
    except Exception:
        return 0


def _empty_summary() -> dict:
    return {
        "scanned": 0,
        "patterns": 0,
        "in_view": 0,
        "confirmed": 0,
        "forming": 0,
        "bullish": 0,
        "bearish": 0,
        "data_through": None,
        "last_scan_at": None,
        "pattern_counts": {},
        "family_counts": {},
    }


def compute_summary(filters: dict) -> dict:
    session = _new_session()
    try:
        base = _apply_filters(session.query(PatternHit), filters, session)
        if _needs_dedupe(filters):
            base = _deduped_base(session, base)
        if filters.get("display_statuses"):
            items = _ordered_dtos(session, base, _order_by(filters))
            _attach_display_closes(session, items)
            items = _filter_display_statuses(items, filters["display_statuses"])
            return _summary_for_display(session, filters, base, items)
        total = base.count()
        return _summary_for(session, filters, base, total)
    except Exception as exc:
        logger.warning("pattern summary query failed filters=%s error=%s", filters, exc)
        return _empty_summary()
    finally:
        session.close()


def get_symbol_detail(
    symbol: str,
    timeframe: Optional[str] = None,
    limit: Optional[int] = None,
    non_overlapping: bool = False,
) -> dict:
    session = _new_session()
    symbol_u = str(symbol).upper()
    try:
        q = session.query(PatternHit).filter(PatternHit.symbol == symbol_u)
        if timeframe:
            q = q.filter(PatternHit.timeframe == timeframe)
        # A symbol can belong to several scanned universes (e.g. nifty50 and
        # nifty500), so the same detection is stored once per job. Keep only the
        # newest row per pattern identity (start_date, not end_date — a pattern
        # re-detected a bar later is the same instance), then sort by confidence.
        rows = q.order_by(PatternHit.id.desc()).all()
        best: dict[tuple, PatternHit] = {}
        for row in rows:
            # NULL/empty start_date rows carry no identity: key them by row
            # id so distinct hits are never collapsed into one.
            if row.start_date:
                key = (row.pattern_id, row.start_date)
            else:
                key = (row.pattern_id, None, row.id)
            if key not in best:
                best[key] = row
        patterns = []
        for row in best.values():
            payload = _payload_dict(row.payload_json)
            dto = row.to_dict(payload)
            dto["breakout_score"] = breakout_score(dto)
            patterns.append(dto)
        patterns.sort(
            key=lambda p: (
                p.get("confidence") is None,
                -(p.get("confidence") or 0.0),
            )
        )
        total_patterns = len(patterns)
        # Counts describe the symbol's full pattern set, not the trimmed
        # page: compute them before the limit slice is applied.
        counts = {
            "confirmed": sum(1 for p in patterns if p.get("status") == "confirmed"),
            "forming": sum(1 for p in patterns if p.get("status") == "forming"),
        }
        if limit:
            patterns = select_last_n(patterns, limit, non_overlapping)
        all_tf_rows = (
            session.query(func.distinct(PatternHit.timeframe))
            .filter(PatternHit.symbol == symbol_u)
            .all()
        )
        timeframes = sorted({r[0] for r in all_tf_rows if r[0]})
        name = next((p.get("name") for p in patterns if p.get("name")), None)
        return {
            "symbol": symbol_u,
            "name": name,
            "timeframe": timeframe,
            "counts": counts,
            "timeframes": timeframes,
            "patterns_total": total_patterns,
            "patterns": patterns,
        }
    except Exception as exc:
        logger.warning("symbol detail query failed symbol=%s error=%s", symbol_u, exc)
        return {
            "symbol": symbol_u,
            "name": None,
            "timeframe": timeframe,
            "counts": {"confirmed": 0, "forming": 0},
            "timeframes": [],
            "patterns_total": 0,
            "patterns": [],
        }
    finally:
        session.close()


def _num(value: Any) -> Optional[float]:
    return _finite_or_none(value)


def _int(value: Any) -> Optional[int]:
    if value is None:
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _str(value: Any) -> Optional[str]:
    if value is None:
        return None
    return str(value)
