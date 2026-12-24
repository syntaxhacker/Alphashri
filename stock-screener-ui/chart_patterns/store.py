"""Persistence helpers for chart-pattern jobs + hits.

The DB row is the durable source of truth; ``jobs.py`` mirrors live state to
Redis. All helpers accept the module-level session factory so tests can point
``set_session_factory`` at an in-memory engine.
"""
from __future__ import annotations

import json
import logging
import math
import os
import shutil
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Iterable, Optional

from sqlalchemy import case, exists, func, literal, or_, text

from trading.week52.math import rounded_gap_pct_to_52w_high

logger = logging.getLogger(__name__)

from db.database import SessionLocal

from . import config as _pattern_config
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


# --- Read-time derived geometry (key points / trigger / setup state) -------
# Ports of the former browser derivations (patternKeyPoints.ts,
# triggerDistance.ts, patternDisplayStatus.ts) so every consumer renders the
# same values from one server computation. Like ``breakout_score`` these are
# derived on read from the stored hit dict (pivots/trendlines already promoted
# by ``to_dict``); nothing new is persisted. ``pct_to_trigger`` and
# ``display_status`` use only the enrichment ``last_close`` — never the stored
# ``end_price``, which is a different bar's price and would read as current.
# ``display_status`` is additionally suppressed (None) for raw ``failed``
# hits so a dead setup never presents as armed/breakout/extended/invalid.


def _pivot_time(value) -> float:
    """Epoch seconds for a pivot ``t`` (JS ``Date.parse`` port); 0 if unparseable."""
    if not isinstance(value, str) or not value.strip():
        return 0.0
    text = value.strip()
    if text.endswith(("Z", "z")):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return 0.0
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.timestamp()


def _clean_pivots(raw) -> list[dict]:
    """Finite, positive pivots carrying a parsed sort time (FE filter port)."""
    out: list[dict] = []
    if not isinstance(raw, list):
        return out
    for pivot in raw:
        if not isinstance(pivot, dict):
            continue
        price = _finite_or_none(pivot.get("price"))
        if not pivot.get("t") or price is None or price <= 0:
            continue
        out.append(
            {
                "t": pivot["t"],
                "price": price,
                "kind": pivot.get("kind"),
                "_time": _pivot_time(pivot.get("t")),
            }
        )
    out.sort(key=lambda p: p["_time"])
    return out


def _kp_highs(points: list[dict]) -> list[dict]:
    return [p for p in points if p.get("kind") != "low"]


def _kp_lows(points: list[dict]) -> list[dict]:
    return [p for p in points if p.get("kind") == "low"]


def _kp_extreme(points: list[dict], high: bool):
    """First max (``high``) or first min, exactly like the FE ``reduce``."""
    best = None
    for pivot in points:
        if best is None or (
            pivot["price"] > best["price"] if high else pivot["price"] < best["price"]
        ):
            best = pivot
    return best


def _kp_between(points: list[dict], start: dict, end: dict) -> list[dict]:
    return [p for p in points if start["_time"] < p["_time"] < end["_time"]]


def _kp_point(pivot: dict, label: str, tone: str) -> dict:
    return {
        "t": pivot["t"],
        "price": pivot["price"],
        "label": label,
        "tone": tone,
        "kind": "low" if pivot.get("kind") == "low" else "high",
    }


def _kp_pick_extremes(points: list[dict], count: int, high: bool) -> list[dict]:
    ordered = sorted(points, key=lambda p: p["price"], reverse=high)
    out: list[dict] = []
    seen_times: list = []
    for pivot in ordered:
        if len(out) >= count:
            break
        if pivot["t"] in seen_times:
            continue
        seen_times.append(pivot["t"])
        out.append(pivot)
    return sorted(out, key=lambda p: p["_time"])


def _kp_sorted(points: list[dict]) -> list[dict]:
    return sorted(points, key=lambda p: _pivot_time(p["t"]))


def _kp_head_shoulders(points: list[dict], inverse: bool) -> list[dict]:
    primary = _kp_lows(points) if inverse else _kp_highs(points)
    secondary = _kp_highs(points) if inverse else _kp_lows(points)
    head = _kp_extreme(primary, not inverse)
    if head is None:
        return []
    left = _kp_extreme(
        [p for p in primary if p["_time"] < head["_time"]], not inverse
    )
    right = _kp_extreme(
        [p for p in primary if p["_time"] > head["_time"]], not inverse
    )
    if left is None or right is None:
        return []
    tone = "bull" if inverse else "bear"
    out = [
        _kp_point(left, "LS", tone),
        _kp_point(head, "H", tone),
        _kp_point(right, "RS", tone),
    ]
    n1 = _kp_extreme(_kp_between(secondary, left, head), inverse)
    n2 = _kp_extreme(_kp_between(secondary, head, right), inverse)
    if n1 is not None:
        out.append(_kp_point(n1, "N1", "neutral"))
    if n2 is not None:
        out.append(_kp_point(n2, "N2", "neutral"))
    return _kp_sorted(out)


def _kp_tops_bottoms(points: list[dict], count: int, top: bool) -> list[dict]:
    primary = _kp_highs(points) if top else _kp_lows(points)
    secondary = _kp_lows(points) if top else _kp_highs(points)
    picked = _kp_pick_extremes(primary, count, top)
    if len(picked) < 2:
        return []
    tone = "bear" if top else "bull"
    prefix = "T" if top else "B"
    out = [
        _kp_point(pivot, f"{prefix}{index + 1}", tone)
        for index, pivot in enumerate(picked)
    ]
    for index, pivot in enumerate(picked[:-1]):
        neck = _kp_extreme(_kp_between(secondary, pivot, picked[index + 1]), not top)
        if neck is not None:
            out.append(_kp_point(neck, f"N{index + 1}", "neutral"))
    return _kp_sorted(out)


def _kp_cup_handle(points: list[dict]) -> list[dict]:
    highs, lows = _kp_highs(points), _kp_lows(points)
    cup = _kp_extreme(lows, False)
    if cup is None:
        return []
    rim1 = _kp_extreme([p for p in highs if p["_time"] < cup["_time"]], True)
    rim2 = _kp_extreme([p for p in highs if p["_time"] > cup["_time"]], True)
    after = (rim2 or cup)["_time"]
    handle = _kp_extreme([p for p in lows if p["_time"] > after], False)
    out = [_kp_point(cup, "C", "bull")]
    if rim1 is not None:
        out.append(_kp_point(rim1, "R1", "neutral"))
    if rim2 is not None:
        out.append(_kp_point(rim2, "R2", "neutral"))
    if handle is not None:
        out.append(_kp_point(handle, "H", "bull"))
    return _kp_sorted(out)


def _kp_generic(points: list[dict], per_side: int) -> list[dict]:
    out = [
        _kp_point(pivot, f"H{index + 1}", "bear")
        for index, pivot in enumerate(_kp_highs(points)[-per_side:])
    ]
    out += [
        _kp_point(pivot, f"L{index + 1}", "bull")
        for index, pivot in enumerate(_kp_lows(points)[-per_side:])
    ]
    return _kp_sorted(out)


def build_key_points(dto) -> list[dict]:
    """``key_points`` for a hit: ``[{t, price, label, tone, kind}]``.

    Exact port of FE ``buildPatternKeyPoints`` (labels/tone/kind as emitted
    there; label *meanings* stay a frontend concern — KeyPointLegend).
    Returns ``[]`` without usable pivots. Never raises for dict-like input.
    """
    if not isinstance(dto, dict):
        return []
    points = _clean_pivots(dto.get("pivots"))
    if not points:
        return []
    pattern_id = dto.get("pattern_id")
    if pattern_id == "head_shoulders":
        return _kp_head_shoulders(points, False)
    if pattern_id == "inverse_head_shoulders":
        return _kp_head_shoulders(points, True)
    if pattern_id == "double_bottom":
        return _kp_tops_bottoms(points, 2, False)
    if pattern_id == "w_pattern":
        return _kp_tops_bottoms(points, 2, False)
    if pattern_id == "inverse_w":
        return _kp_tops_bottoms(points, 2, True)
    if pattern_id == "double_top":
        return _kp_tops_bottoms(points, 2, True)
    if pattern_id == "triple_bottom":
        return _kp_tops_bottoms(points, 3, False)
    if pattern_id == "triple_top":
        return _kp_tops_bottoms(points, 3, True)
    if pattern_id == "cup_handle":
        return _kp_cup_handle(points)
    if pattern_id in ("bull_flag", "bear_flag", "pennant", "consolidation", "rectangle"):
        return _kp_generic(points, 2)
    return _kp_generic(points, 3)


def trigger_levels(dto) -> tuple[Optional[float], Optional[float]]:
    """``(trigger_upper, trigger_lower)`` — FE ``triggerLevels`` port.

    First point of each non-empty trendline is an edge level (upper = highest,
    lower = lowest below the upper); with no trendline prices, fall back to
    pivot extremes (non-low kinds above, non-high kinds below — the FE
    asymmetry is intentional). ``(None, None)`` when neither exists.
    """
    if not isinstance(dto, dict):
        return None, None
    prices: list[float] = []
    trendlines = dto.get("trendlines")
    if isinstance(trendlines, list):
        for line in trendlines:
            if not isinstance(line, list) or not line or not isinstance(line[0], dict):
                continue
            price = _finite_or_none(line[0].get("price"))
            if price is not None:
                prices.append(price)
    pivots = dto.get("pivots") if isinstance(dto.get("pivots"), list) else []
    pivot_highs: list[float] = []
    pivot_lows: list[float] = []
    for pivot in pivots:
        if not isinstance(pivot, dict):
            continue
        price = _finite_or_none(pivot.get("price"))
        if price is None:
            continue
        if pivot.get("kind") != "low":
            pivot_highs.append(price)
        if pivot.get("kind") != "high":
            pivot_lows.append(price)
    upper = max(prices) if prices else (max(pivot_highs) if pivot_highs else None)
    below = prices if upper is None else [p for p in prices if p < upper]
    if upper is not None:
        pivot_lows = [p for p in pivot_lows if p < upper]
    lower = min(below) if below else (min(pivot_lows) if pivot_lows else None)
    return upper, lower


def _pct_to_trigger_with(last_close, upper) -> Optional[float]:
    if last_close is None or upper is None or upper == 0:
        return None
    return ((last_close - upper) / upper) * 100.0


def pct_to_trigger(dto) -> Optional[float]:
    """Signed % from the enrichment ``last_close`` to ``trigger_upper``.

    ``None`` when there is no server ``last_close`` (no ``end_price``
    fallback) or no usable trigger. Positive = above the trigger.
    """
    if not isinstance(dto, dict):
        return None
    last_close = _finite_or_none(dto.get("last_close"))
    if last_close is None:
        return None
    upper, _lower = trigger_levels(dto)
    return _pct_to_trigger_with(last_close, upper)


def is_base_hit(dto) -> bool:
    """FE ``isBaseHit`` port: consolidation, or a hit carrying ``base_days``."""
    if not isinstance(dto, dict):
        return False
    if dto.get("pattern_id") == "consolidation":
        return True
    days = _finite_or_none(dto.get("base_days"))
    return days is not None and days > 0


def _display_status_with(dto, upper, lower) -> Optional[str]:
    if not is_base_hit(dto):
        return None
    last_close = _finite_or_none(dto.get("last_close"))
    if last_close is None or last_close <= 0 or upper is None or upper <= 0:
        return None
    low = _finite_or_none(lower)
    # A raw-failed pattern never reads as a live setup (armed/breakout/…):
    # suppressing to None lets consumers fall back to the raw FAILED status.
    # An intact in-box base is the exception: its status can be stale or
    # proximity-derived while price still sits inside the box (SENSEX 1D sat
    # at 84.7% of its box and was labelled failed at 2% under the top), so
    # geometry wins and suppression only applies once the box is lost.
    if str(dto.get("status") or "").strip().lower() == "failed":
        if low is None or last_close < low:
            return None
    dist = ((last_close - upper) / upper) * 100.0
    if dist > 5:
        return "extended"
    if dist >= 0:
        return "breakout"
    if low is None or last_close >= low:
        return "armed"
    return "invalid"


def display_status_for_hit(dto) -> Optional[str]:
    """Setup state for non-failed base hits; ``None`` otherwise / no live close."""
    if not isinstance(dto, dict):
        return None
    upper, lower = trigger_levels(dto)
    return _display_status_with(dto, upper, lower)


def attach_derived_fields(dto) -> dict:
    """Attach the four read-time derived fields to a hit dict, in place.

    Re-running after ``last_close`` enrichment refreshes ``pct_to_trigger`` /
    ``display_status`` (the store call has no close yet, so both start as
    ``None``). Never raises.
    """
    if not isinstance(dto, dict):
        return dto
    try:
        dto["key_points"] = build_key_points(dto)
        upper, lower = trigger_levels(dto)
        dto["trigger_upper"] = upper
        dto["trigger_lower"] = lower
        dto["pct_to_trigger"] = _pct_to_trigger_with(
            _finite_or_none(dto.get("last_close")), upper
        )
        dto["display_status"] = _display_status_with(dto, upper, lower)
    except Exception:
        dto["key_points"] = []
        dto["trigger_upper"] = None
        dto["trigger_lower"] = None
        dto["pct_to_trigger"] = None
        dto["display_status"] = None
    return dto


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
    another set's results. Returns rows deleted. Raises on DB failure (after
    rollback + error log) so callers can surface it instead of silently
    leaving a partial supersede behind.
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
        logger.error(
            "delete_hits_for failed universe=%s timeframe=%s keep_job_id=%s",
            universe, timeframe, keep_job_id, exc_info=True,
        )
        raise
    finally:
        session.close()


def delete_hits_for_job(job_id: str) -> int:
    """Delete only the hits flushed for ``job_id``. Returns rows deleted.

    Cancel cleanup: a cancelled job's partial hits must not compete with the
    previous completed job's rows. Raises on DB failure (after rollback +
    error log); the caller logs/surfaces it in job provenance.
    """
    session = _new_session()
    try:
        deleted = (
            session.query(PatternHit)
            .filter(PatternHit.job_id == job_id)
            .delete(synchronize_session=False)
        )
        session.commit()
        return int(deleted or 0)
    except Exception:
        session.rollback()
        logger.error("delete_hits_for_job failed job_id=%s", job_id, exc_info=True)
        raise
    finally:
        session.close()


def _build_hit_row(job_id: str, hit: dict):
    """``PatternHit`` for one hit dict; columns unchanged from the legacy path."""
    payload = {
        "trendlines": hit.get("trendlines") or [],
        "notes": hit.get("notes") or "",
        "pivots": hit.get("pivots") or [],
        "source_sig": hit.get("source_sig") or "",
        "provisional": bool(hit.get("provisional")),
    }
    snapshot = hit.get("live_candles")
    if isinstance(snapshot, list) and snapshot:
        # Live results cannot re-fetch a whole universe within their deadline.
        # payload_json carries the bounded detection window without a migration
        # or any change to legacy rows (which simply have no snapshot).
        limit = int(_pattern_config.CARD_MAX_BARS)
        payload["live_candles"] = snapshot[-limit:] if limit > 0 else snapshot
    return PatternHit(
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


def _add_hit_rows(session, job_id: str, hits: Iterable[dict]) -> int:
    """Add ``PatternHit`` rows for ``hits`` to an open session (no commit).

    Shared by :func:`save_hits` (single symbol) and :func:`save_hits_batch`
    (many symbols in one transaction). Row construction is identical to the
    legacy per-symbol path so stored columns are unchanged.
    """
    saved = 0
    for hit in hits:
        session.add(_build_hit_row(job_id, hit))
        saved += 1
    return saved


# --- Bounded live-hit storage ----------------------------------------------
# The live loop flushes every poll under one daily job per timeframe
# (``cpj_live_<YYYYMMDD>_<tf>``, universe ``"live"``). An 8-hour session
# re-detects the same setup on every poll, so without bounds the table grows
# with polls, not with distinct setups. Two bounds apply to live rows only
# (every other universe keeps its exact write path):
#
# * short-window dedupe -- an identical
#   ``(symbol, timeframe, pattern_id, direction)`` seen again within
#   ``LIVE_HIT_DEDUPE_WINDOW_SEC`` returns the existing row id instead of
#   inserting a duplicate; the existing row is kept as-is;
# * per-IST-day cap -- at most ``LIVE_HIT_DAILY_CAP`` live rows per day.
#   Pruning protects rows the EOD outcomes pass has not graded yet: graded
#   rows are pruned first (oldest-first), and ungraded rows are only pruned
#   when the cap cannot be met otherwise -- then oldest-first too, so the
#   newest ungraded detections survive.
#
# Both limits are read per call from the environment so an operator can tune
# them without a restart; a value <= 0 disables that bound. The dedupe only
# looks at rows stored by earlier flushes: inside one flush the live caller's
# upsert-by-identity already governs, and two different instances of a pattern
# in the same batch must both be kept.

LIVE_HIT_DEDUPE_WINDOW_SEC = 300
LIVE_HIT_DAILY_CAP = 2000
LIVE_HIT_DEDUPE_ENV = "PATTERN_LIVE_HIT_DEDUPE_SEC"
LIVE_HIT_DAILY_CAP_ENV = "PATTERN_LIVE_HIT_DAILY_CAP"

#: IST is a fixed +05:30 offset (no DST) -- same arithmetic as config.IST.
_IST_OFFSET = timedelta(hours=5, minutes=30)


def _env_int(name: str, default: int) -> int:
    raw = os.environ.get(name)
    if raw is None or not str(raw).strip():
        return default
    try:
        return int(str(raw).strip())
    except (TypeError, ValueError):
        return default


def live_hit_limits() -> tuple[int, int]:
    """``(dedupe_window_sec, daily_cap)``; a value <= 0 disables that bound."""
    return (
        _env_int(LIVE_HIT_DEDUPE_ENV, LIVE_HIT_DEDUPE_WINDOW_SEC),
        _env_int(LIVE_HIT_DAILY_CAP_ENV, LIVE_HIT_DAILY_CAP),
    )


def _utc_naive(moment: Optional[datetime] = None) -> datetime:
    """Naive UTC (``pattern_hits.created_at`` is a naive-UTC DateTime)."""
    moment = moment or datetime.now(timezone.utc)
    if moment.tzinfo is not None:
        moment = moment.astimezone(timezone.utc).replace(tzinfo=None)
    return moment


def _ist_day_key(moment: datetime) -> str:
    return (_utc_naive(moment) + _IST_OFFSET).strftime("%Y%m%d")


def _ist_day_window_utc(day: str) -> tuple[datetime, datetime]:
    """``[start, end)`` in naive UTC for an IST calendar day (``YYYYMMDD``)."""
    start = datetime.strptime(day, "%Y%m%d") - _IST_OFFSET
    return start, start + timedelta(days=1)


def _live_job_day(job_id: str, now_utc: datetime) -> str:
    """IST day of a live job: the ``cpj_live_<YYYYMMDD>_<tf>`` id, else today."""
    prefix = "cpj_live_"
    if job_id.startswith(prefix):
        part = job_id[len(prefix):].split("_", 1)[0]
        if len(part) == 8 and part.isdigit():
            return part
    return _ist_day_key(now_utc)


def _live_hit_key(hit: dict) -> tuple[str, str, str, str]:
    return (
        str(hit.get("symbol") or "").strip().upper(),
        str(hit.get("timeframe") or ""),
        str(hit.get("pattern_id") or ""),
        str(hit.get("direction") or ""),
    )


def _live_job_ids(session, job_ids: Iterable[str]) -> set[str]:
    """The subset of ``job_ids`` whose job row is ``universe="live"``."""
    ids = [str(j) for j in job_ids if j]
    if not ids or PatternComputeJob is None:
        return set()
    rows = (
        session.query(PatternComputeJob.id)
        .filter(
            PatternComputeJob.id.in_(ids),
            PatternComputeJob.universe == "live",
        )
        .all()
    )
    return {row[0] for row in rows}


def _live_job_symbol_count(session, job_id: str) -> int:
    return int(
        session.query(func.count(func.distinct(PatternHit.symbol)))
        .filter(PatternHit.job_id == job_id)
        .scalar()
        or 0
    )


def _refresh_live_job_totals(session, job_ids: Iterable[str]) -> None:
    """Re-sync ``total``/``done`` after pruning: distinct symbols still stored.

    The live job counters mean "distinct symbols with hits flushed today",
    so rows removed by the cap must stop being counted (and symbols whose
    other rows remain keep counting once).
    """
    for job_id in sorted({str(j) for j in job_ids if j}):
        row = session.query(PatternComputeJob).filter(PatternComputeJob.id == job_id).first()
        if row is None:
            continue
        count = _live_job_symbol_count(session, job_id)
        row.total = count
        row.done = count


def _chunks(values: list, size: int = 500):
    for start in range(0, len(values), size):
        yield values[start:start + size]


def _recent_live_row_ids(session, hits: list[dict], cutoff: datetime) -> dict[tuple, int]:
    """Newest live row id per identity seen at/after ``cutoff``.

    Symbols are looked up in chunks so a large flush never exceeds SQLite's
    bound-parameter limit; rows are newest-first per chunk.
    """
    keys = {_live_hit_key(hit) for hit in hits}
    symbols = sorted({key[0] for key in keys if key[0]})
    if not symbols:
        return {}
    found: dict[tuple, int] = {}
    for chunk in _chunks(symbols):
        rows = (
            session.query(
                PatternHit.id,
                PatternHit.symbol,
                PatternHit.timeframe,
                PatternHit.pattern_id,
                PatternHit.direction,
            )
            .join(PatternComputeJob, PatternComputeJob.id == PatternHit.job_id)
            .filter(
                PatternComputeJob.universe == "live",
                PatternHit.created_at >= cutoff,
                PatternHit.symbol.in_(chunk),
            )
            .order_by(PatternHit.id.desc())
            .all()
        )
        for row_id, symbol, timeframe, pattern_id, direction in rows:
            key = (symbol, timeframe, pattern_id, direction or "")
            found.setdefault(key, row_id)
    return found


#: ``payload_json`` key markers written by the EOD outcome merge
#: (``update_hit_payloads``). ``json.dumps`` may put a space after the colon,
#: so match the quoted key only. Used as a cheap SQL prefilter; every
#: candidate is then confirmed by parsing the payload.
_GRADED_MARKERS = ('"outcome"', '"outcome_at"', '"invalid_levels"', '"missing_levels"')


def _is_graded_payload(raw) -> bool:
    """True when a hit payload already carries an EOD outcome."""
    payload = _payload_dict(raw)
    return payload.get("graded") is True or any(
        key in payload
        for key in ("outcome", "outcome_at", "invalid_levels", "missing_levels")
    )


def _day_live_rows(session, day_start: datetime, day_end: datetime, *, last_id: int = 0,
                   limit: Optional[int] = None, graded_only: bool = False):
    """``(id, job_id, payload_json)`` for the day's live rows, oldest first."""
    query = (
        session.query(PatternHit.id, PatternHit.job_id, PatternHit.payload_json)
        .join(PatternComputeJob, PatternComputeJob.id == PatternHit.job_id)
        .filter(
            PatternComputeJob.universe == "live",
            PatternHit.created_at >= day_start,
            PatternHit.created_at < day_end,
            PatternHit.id > last_id,
        )
    )
    if graded_only:
        query = query.filter(
            or_(*[PatternHit.payload_json.like(f"%{m}%") for m in _GRADED_MARKERS])
        )
    query = query.order_by(PatternHit.id.asc())
    if limit is not None:
        query = query.limit(limit)
    return query.all()


def _cap_prune_rows(session, day_start: datetime, day_end: datetime, excess: int):
    """Up to ``excess`` rows to prune: graded first, then oldest ungraded.

    Returns ``(rows, remaining)`` where ``rows`` are ``(id, job_id)`` pairs in
    prune order and ``remaining`` is the excess still unaccounted for (left
    for the incoming hits). Never selects the newest ungraded rows while older
    ungraded ones exist.
    """
    graded = [
        (row_id, job_id)
        for row_id, job_id, raw in _day_live_rows(
            session, day_start, day_end, graded_only=True
        )
        if _is_graded_payload(raw)
    ]
    picked = graded[:excess]
    remaining = excess - len(picked)
    seen = {row_id for row_id, _job in picked}
    last_id = 0
    while remaining > 0:
        rows = _day_live_rows(
            session, day_start, day_end, last_id=last_id,
            limit=max(remaining * 2, 100),
        )
        if not rows:
            break
        for row_id, job_id, raw in rows:
            last_id = row_id
            if row_id in seen or _is_graded_payload(raw):
                continue
            seen.add(row_id)
            picked.append((row_id, job_id))
            remaining -= 1
            if remaining == 0:
                break
    return picked, remaining


def _save_live_hits_in_session(
    session, job_id: str, hits: Iterable[dict], *, now: Optional[datetime] = None
) -> dict:
    """Apply the live bounds to one job's hits in an open session (no commit).

    Returns ``{stored, deduped, pruned, ids, job_total}``: ``stored`` rows were
    inserted and kept, ``deduped`` hits collapsed onto an existing row,
    ``pruned`` rows were removed (existing) or dropped (incoming) by the daily
    cap, ``ids`` holds one row id per input hit in input order (the existing
    id when deduped, ``None`` when dropped by the cap), and ``job_total`` is
    the job's distinct-symbol count after the prune.
    """
    hits = [hit for hit in hits if isinstance(hit, dict)]
    stats = {"stored": 0, "deduped": 0, "pruned": 0, "ids": [], "job_total": 0}
    if not hits:
        return stats
    window_sec, daily_cap = live_hit_limits()
    now_utc = _utc_naive(now)
    day = _live_job_day(job_id, now_utc)
    day_start, day_end = _ist_day_window_utc(day)

    ids: list[Optional[int]] = [None] * len(hits)
    pending: list[tuple[int, dict]] = []
    if window_sec > 0:
        cutoff = max(now_utc - timedelta(seconds=window_sec), day_start)
        existing = _recent_live_row_ids(session, hits, cutoff)
        for index, hit in enumerate(hits):
            row_id = existing.get(_live_hit_key(hit))
            if row_id is None:
                pending.append((index, hit))
            else:
                ids[index] = row_id
                stats["deduped"] += 1
    else:
        pending = list(enumerate(hits))

    affected_jobs: set[str] = set()
    if daily_cap > 0:
        existing_count = int(
            session.query(func.count(PatternHit.id))
            .join(PatternComputeJob, PatternComputeJob.id == PatternHit.job_id)
            .filter(
                PatternComputeJob.universe == "live",
                PatternHit.created_at >= day_start,
                PatternHit.created_at < day_end,
            )
            .scalar()
            or 0
        )
        excess = existing_count + len(pending) - daily_cap
        if excess > 0:
            # Graded rows first (oldest-first); ungraded only as the fallback,
            # also oldest-first so the newest ungraded detections survive.
            pruned, _remaining = _cap_prune_rows(
                session, day_start, day_end, min(excess, existing_count)
            )
            excess -= len(pruned)
            if pruned:
                old_ids = [row[0] for row in pruned]
                for chunk in _chunks(old_ids):
                    session.query(PatternHit).filter(PatternHit.id.in_(chunk)).delete(
                        synchronize_session=False
                    )
                affected_jobs.update(str(row[1]) for row in pruned)
                stats["pruned"] += len(old_ids)
            if excess > 0:
                # Oldest incoming hits go first; the newest detections survive.
                drop = min(excess, len(pending))
                pending = pending[drop:]
                stats["pruned"] += drop

    inserted: list[tuple[int, Any]] = []
    for index, hit in pending:
        row = _build_hit_row(job_id, hit)
        session.add(row)
        inserted.append((index, row))
    if inserted:
        session.flush()
    for index, row in inserted:
        ids[index] = row.id
    stats["stored"] = len(inserted)
    stats["ids"] = ids
    if stats["stored"]:
        affected_jobs.add(job_id)
    if affected_jobs:
        _refresh_live_job_totals(session, affected_jobs)
    stats["job_total"] = _live_job_symbol_count(session, job_id)
    return stats


def save_live_hits(
    job_id: str, hits: Iterable[dict], *, now: Optional[datetime] = None
) -> dict:
    """Persist one live-loop job's hits under the bounded live policy.

    Owns its session/commit. See :func:`_save_live_hits_in_session` for the
    returned stats; a repeat of the same ``(symbol, timeframe, pattern_id,
    direction)`` inside the dedupe window returns the existing row id.
    """
    session = _new_session()
    try:
        stats = _save_live_hits_in_session(session, job_id, hits, now=now)
        session.commit()
        return stats
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()


# --- Results retention ------------------------------------------------------
# ``pattern_hits`` and ``pattern_compute_jobs`` only grow: the live loop
# appends up to its daily cap every day, and every completed scan leaves its
# job row behind forever. Nothing evicts by age. This policy mirrors the
# candle-cache / live-storage bounds: env knobs read per call, age caps first,
# a hard row cap, fail-soft and throttled so the write path pays for it at most
# once per interval.
#
# Prune order protects rows that still have value. The EOD grader only reads
# the current IST day, so an ungraded row past the age cap can never be graded
# and goes first. Graded rows carry outcome data and survive until the longer
# graded cap. The last day is never touched by the age passes, and the row cap
# keeps the same order (old ungraded, old graded, then the newest rows) so a
# wipe of today's not-yet-graded detections is the last resort, not the first.
# A value <= 0 disables that individual bound.

RETENTION_DAYS_ENV = "PATTERN_RESULTS_RETENTION_DAYS"
GRADED_RETENTION_DAYS_ENV = "PATTERN_RESULTS_GRADED_RETENTION_DAYS"
MAX_ROWS_ENV = "PATTERN_RESULTS_MAX_ROWS"
JOB_RETENTION_DAYS_ENV = "PATTERN_RESULTS_JOB_RETENTION_DAYS"
PRUNE_INTERVAL_ENV = "PATTERN_RESULTS_PRUNE_INTERVAL_SEC"

DEFAULT_RETENTION_DAYS = 30
DEFAULT_GRADED_RETENTION_DAYS = 180
DEFAULT_MAX_ROWS = 200_000
DEFAULT_JOB_RETENTION_DAYS = 90
DEFAULT_PRUNE_INTERVAL_SECONDS = 3600

#: Rows younger than this are still gradeable: the EOD pass runs after the
#: session, so the cap protects one full day before touching them.
_RETENTION_PROTECT_SECONDS = 86400
_RETENTION_CHUNK = 500
_RETENTION_LOCK = threading.Lock()
_last_retention_monotonic = 0.0


def _monotonic() -> float:
    """``time.monotonic`` behind a seam so tests can pin the clock."""
    return time.monotonic()


def retention_limits() -> dict:
    """Effective retention policy; a value <= 0 disables that bound."""
    return {
        "ungraded_days": _env_int(RETENTION_DAYS_ENV, DEFAULT_RETENTION_DAYS),
        "graded_days": _env_int(GRADED_RETENTION_DAYS_ENV, DEFAULT_GRADED_RETENTION_DAYS),
        "max_rows": _env_int(MAX_ROWS_ENV, DEFAULT_MAX_ROWS),
        "job_days": _env_int(JOB_RETENTION_DAYS_ENV, DEFAULT_JOB_RETENTION_DAYS),
        "interval_sec": _env_int(PRUNE_INTERVAL_ENV, DEFAULT_PRUNE_INTERVAL_SECONDS),
    }


# Free pages are reused by the next inserts, so they are only worth a rebuild
# once the freelist is big: a full VACUUM rewrites the whole file (needs about
# the file size again in free space) and holds the single writer slot.
RECLAIM_MIN_BYTES_ENV = "PATTERN_RESULTS_RECLAIM_MIN_BYTES"
DEFAULT_RECLAIM_MIN_BYTES = 8 * 1024 * 1024
#: Extra free space a full VACUUM needs beyond the current file size.
_RECLAIM_HEADROOM = 0.10


def reclaim_limits() -> dict:
    """Effective reclaim policy for the retention CLI."""
    return {"min_bytes": _env_int(RECLAIM_MIN_BYTES_ENV, DEFAULT_RECLAIM_MIN_BYTES)}


def _space_stats(session) -> dict:
    """SQLite page accounting for the session's DB (all ``None`` off SQLite)."""
    empty = {
        "auto_vacuum": None,
        "page_size": None,
        "page_count": None,
        "freelist_count": None,
        "reclaimable_bytes": None,
    }
    bind = session.get_bind()
    if bind is None or bind.dialect.name != "sqlite":
        return empty
    try:
        auto_vacuum = int(session.execute(text("PRAGMA auto_vacuum")).scalar() or 0)
        page_size = int(session.execute(text("PRAGMA page_size")).scalar() or 0)
        page_count = int(session.execute(text("PRAGMA page_count")).scalar() or 0)
        freelist = int(session.execute(text("PRAGMA freelist_count")).scalar() or 0)
    except Exception:
        return empty
    return {
        "auto_vacuum": auto_vacuum,
        "page_size": page_size,
        "page_count": page_count,
        "freelist_count": freelist,
        "reclaimable_bytes": freelist * page_size,
    }


def _db_file_size(engine) -> Optional[int]:
    path = getattr(engine.url, "database", None)
    if engine.dialect.name != "sqlite" or not path or path == ":memory:":
        return None
    try:
        return os.path.getsize(path)
    except OSError:
        return None


def _incremental_vacuum(conn) -> None:
    """Reclaim every free page (``auto_vacuum=INCREMENTAL`` DBs only).

    The pragma yields one row per reclaimed page and only does that much work
    per stepped row - fetching just the first row reclaims one page. pysqlite
    also reports no cursor description up front, so SQLAlchemy treats it as a
    no-row statement; run it on the raw cursor and drain every row.
    """
    cursor = conn.connection.driver_connection.cursor()
    try:
        cursor.execute("PRAGMA incremental_vacuum")
        cursor.fetchall()
    finally:
        cursor.close()


def reclaim_space(*, min_bytes: Optional[int] = None) -> dict:
    """Truncate free pages out of the SQLite file; CLI/offline maintenance only.

    NEVER call this from the request path: a full VACUUM rewrites the whole
    file and holds the single writer slot for its duration. The retention CLI
    calls it only on ``--vacuum`` and only when the freelist is at least
    ``min_bytes`` (``PATTERN_RESULTS_RECLAIM_MIN_BYTES``, default 8 MiB).

    The mode follows the DB: ``auto_vacuum=INCREMENTAL`` runs
    ``PRAGMA incremental_vacuum`` (cheap, bounded page moves, no extra space);
    otherwise a full ``VACUUM`` runs and refuses when free disk space is below
    the current file size. Returns before/after page accounting; raises on DB
    errors (maintenance should fail loudly, unlike the retention prune).
    """
    limits = reclaim_limits()
    threshold = limits["min_bytes"] if min_bytes is None else max(0, int(min_bytes))
    stats = {
        "vacuumed": False,
        "mode": None,
        "reason": None,
        "freelist_before": None,
        "freelist_after": None,
        "reclaimable_bytes_before": None,
        "reclaimable_bytes_after": None,
        "page_count_before": None,
        "page_count_after": None,
        "bytes_before": None,
        "bytes_after": None,
    }
    session = _new_session()
    try:
        before = _space_stats(session)
        engine = session.get_bind()
    finally:
        session.close()
    stats["freelist_before"] = before["freelist_count"]
    stats["reclaimable_bytes_before"] = before["reclaimable_bytes"]
    stats["page_count_before"] = before["page_count"]
    if before["reclaimable_bytes"] is None:
        stats["reason"] = "not-sqlite"
        return stats
    stats["bytes_before"] = _db_file_size(engine)
    if before["reclaimable_bytes"] <= 0:
        stats["reason"] = "nothing-to-reclaim"
        return stats
    if before["reclaimable_bytes"] < threshold:
        stats["reason"] = "below-threshold"
        return stats
    if before["auto_vacuum"] != 2 and stats["bytes_before"] is not None:
        path = engine.url.database
        free = shutil.disk_usage(os.path.dirname(os.path.abspath(path))).free
        if free < int(stats["bytes_before"] * (1 + _RECLAIM_HEADROOM)):
            stats["reason"] = "insufficient-space"
            return stats
    with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
        if before["auto_vacuum"] == 2:
            # Incremental mode: bounded page moves, no extra disk space.
            _incremental_vacuum(conn)
            stats["mode"] = "incremental"
        else:
            conn.exec_driver_sql("VACUUM")
            stats["mode"] = "full"
        if conn.exec_driver_sql("PRAGMA journal_mode").scalar() == "wal":
            conn.exec_driver_sql("PRAGMA wal_checkpoint(PASSIVE)").fetchone()
        stats["vacuumed"] = True
    session = _new_session()
    try:
        after = _space_stats(session)
    finally:
        session.close()
    stats["freelist_after"] = after["freelist_count"]
    stats["reclaimable_bytes_after"] = after["reclaimable_bytes"]
    stats["page_count_after"] = after["page_count"]
    stats["bytes_after"] = _db_file_size(engine)
    return stats


def _delete_hit_rows(session, rows) -> tuple[int, set[str]]:
    """Delete ``(id, job_id, payload)`` rows; returns ``(deleted, job_ids)``."""
    ids = [row[0] for row in rows]
    job_ids = {str(row[1]) for row in rows}
    deleted = 0
    for chunk in _chunks(ids):
        deleted += int(
            session.query(PatternHit)
            .filter(PatternHit.id.in_(chunk))
            .delete(synchronize_session=False)
            or 0
        )
    return deleted, job_ids


def _prune_age(session, cutoff: datetime, *, graded: bool) -> tuple[int, set[str]]:
    """Delete rows older than ``cutoff`` whose graded flag is ``graded``.

    Oldest-first by id; every candidate is classified from its payload, the
    SQL side is unfiltered so a graded row can never be mistaken for ungraded
    by a LIKE prefilter.
    """
    deleted, job_ids, last_id = 0, set(), 0
    while True:
        rows = (
            session.query(PatternHit.id, PatternHit.job_id, PatternHit.payload_json)
            .filter(PatternHit.created_at < cutoff, PatternHit.id > last_id)
            .order_by(PatternHit.id.asc())
            .limit(_RETENTION_CHUNK)
            .all()
        )
        if not rows:
            break
        last_id = rows[-1][0]
        picked = [row for row in rows if _is_graded_payload(row[2]) is graded]
        if picked:
            count, jobs = _delete_hit_rows(session, picked)
            deleted += count
            job_ids |= jobs
    return deleted, job_ids


def _delete_for_cap(session, cutoff, graded, need: int) -> tuple[int, set[str]]:
    """Delete at most ``need`` rows for one cap phase, oldest-first."""
    deleted, job_ids, last_id = 0, set(), 0
    while deleted < need:
        query = session.query(
            PatternHit.id, PatternHit.job_id, PatternHit.payload_json
        )
        if cutoff is not None:
            query = query.filter(
                PatternHit.created_at < cutoff, PatternHit.id > last_id
            )
        rows = (
            query.order_by(PatternHit.id.asc())
            .limit(max(need - deleted, _RETENTION_CHUNK))
            .all()
        )
        if not rows:
            break
        if cutoff is None:
            picked = rows[: need - deleted]
        else:
            last_id = rows[-1][0]
            picked = [
                row for row in rows if _is_graded_payload(row[2]) is graded
            ][: need - deleted]
            if not picked:
                continue
        count, jobs = _delete_hit_rows(session, picked)
        deleted += count
        job_ids |= jobs
    return deleted, job_ids


def _prune_cap(session, protect_cutoff: datetime, excess: int) -> tuple[int, set[str]]:
    """Enforce the hard row cap in protected order; returns deleted + jobs."""
    deleted, job_ids = 0, set()
    for cutoff, graded in (
        (protect_cutoff, False),  # old ungraded
        (protect_cutoff, True),   # old graded
        (None, None),            # anything, oldest first
    ):
        if deleted >= excess:
            break
        count, jobs = _delete_for_cap(session, cutoff, graded, excess - deleted)
        deleted += count
        job_ids |= jobs
    return deleted, job_ids


def _prune_jobs(session, cutoff: datetime) -> int:
    """Delete finished jobs older than ``cutoff`` that have no hits left."""
    has_hits = exists().where(PatternHit.job_id == PatternComputeJob.id)
    deleted, last_id = 0, ""
    while True:
        rows = (
            session.query(PatternComputeJob.id)
            .filter(
                PatternComputeJob.created_at < cutoff,
                PatternComputeJob.status.notin_(("queued", "running")),
                ~has_hits,
                PatternComputeJob.id > last_id,
            )
            .order_by(PatternComputeJob.id.asc())
            .limit(_RETENTION_CHUNK)
            .all()
        )
        if not rows:
            break
        last_id = rows[-1][0]
        ids = [row[0] for row in rows]
        for chunk in _chunks(ids):
            deleted += int(
                session.query(PatternComputeJob)
                .filter(PatternComputeJob.id.in_(chunk))
                .delete(synchronize_session=False)
                or 0
            )
    return deleted


def prune_results(*, force: bool = False, now: Optional[datetime] = None) -> dict:
    """Apply the results retention policy; returns prune stats.

    Throttled by ``PATTERN_RESULTS_PRUNE_INTERVAL_SEC`` (``force``/``now`` are
    the deterministic test seams), so the write path can call it after every
    batch. Best effort: a DB failure is logged and reported as zero counts,
    never raised. Hits are removed before jobs, live job totals are re-synced
    from the rows that remain, and a job row is only deleted once it has no
    hits, so ``pattern_hits.job_id`` never dangles.

    Returns ``{"deleted_hits", "deleted_jobs", "skipped", "remaining_hits",
    "remaining_jobs", "freelist_before", "freelist_after",
    "reclaimable_bytes"}`` (``skipped`` is True when throttled). The freelist
    fields make the space the prune freed visible; reclaiming it is a separate
    offline step (:func:`reclaim_space` via ``python -m chart_patterns.retention
    --vacuum``), never done here on the write path.
    """
    global _last_retention_monotonic
    stats = {
        "deleted_hits": 0,
        "deleted_jobs": 0,
        "skipped": False,
        "remaining_hits": None,
        "remaining_jobs": None,
        "freelist_before": None,
        "freelist_after": None,
        "reclaimable_bytes": None,
    }
    try:
        limits = retention_limits()
        with _RETENTION_LOCK:
            mono = _monotonic()
            interval = max(0, int(limits["interval_sec"]))
            if not force and mono - _last_retention_monotonic < interval:
                stats["skipped"] = True
                return stats
            _last_retention_monotonic = mono
            session = _new_session()
            try:
                space_before = _space_stats(session)
                now_utc = _utc_naive(now)
                job_ids: set[str] = set()
                if limits["ungraded_days"] > 0:
                    count, jobs = _prune_age(
                        session,
                        now_utc - timedelta(days=limits["ungraded_days"]),
                        graded=False,
                    )
                    stats["deleted_hits"] += count
                    job_ids |= jobs
                if limits["graded_days"] > 0:
                    count, jobs = _prune_age(
                        session,
                        now_utc - timedelta(days=limits["graded_days"]),
                        graded=True,
                    )
                    stats["deleted_hits"] += count
                    job_ids |= jobs
                if limits["max_rows"] > 0:
                    total = int(session.query(func.count(PatternHit.id)).scalar() or 0)
                    if total > limits["max_rows"]:
                        count, jobs = _prune_cap(
                            session,
                            now_utc - timedelta(seconds=_RETENTION_PROTECT_SECONDS),
                            total - limits["max_rows"],
                        )
                        stats["deleted_hits"] += count
                        job_ids |= jobs
                if limits["job_days"] > 0:
                    stats["deleted_jobs"] = _prune_jobs(
                        session, now_utc - timedelta(days=limits["job_days"])
                    )
                live_ids = _live_job_ids(session, job_ids)
                if live_ids:
                    _refresh_live_job_totals(session, live_ids)
                session.commit()
                space_after = _space_stats(session)
                stats["freelist_before"] = space_before["freelist_count"]
                stats["freelist_after"] = space_after["freelist_count"]
                stats["reclaimable_bytes"] = space_after["reclaimable_bytes"]
                stats["remaining_hits"] = int(
                    session.query(func.count(PatternHit.id)).scalar() or 0
                )
                stats["remaining_jobs"] = int(
                    session.query(func.count(PatternComputeJob.id)).scalar() or 0
                )
            except Exception:
                session.rollback()
                raise
            finally:
                session.close()
    except Exception:
        logger.warning("pattern results retention failed", exc_info=True)
    return stats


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

    Entries under a ``universe="live"`` job go through the bounded live
    policy (:func:`_save_live_hits_in_session`): short-window dedupe and the
    per-day cap apply there, while every other universe keeps the plain
    insert path. The live caller needs no change -- this is the same function
    it already flushes through.
    """
    session = _new_session()
    saved = 0
    try:
        entries = list(entries)
        # Live job ids are always ``cpj_live_*``; the prefix check keeps the
        # extra universe lookup off every regular scan batch.
        candidates = [jid for jid, _hits in entries if str(jid).startswith("cpj_live_")]
        live_ids = _live_job_ids(session, candidates) if candidates else set()
        for job_id, hits in entries:
            if job_id in live_ids:
                saved += _save_live_hits_in_session(session, job_id, hits)["stored"]
            else:
                saved += _add_hit_rows(session, job_id, hits)
        session.commit()
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()
    # Retention rides the one write path for scans + live hits (throttled and
    # fail-soft: prune_results never raises and usually returns immediately).
    prune_results()
    return saved


def delete_hits_by_identity(job_id: str, identities) -> int:
    """Delete rows under ``job_id`` matching hit identities (upsert-by-identity).

    ``identities`` is an iterable of ``(symbol, timeframe, pattern_id,
    start_date)`` tuples. Identities missing a symbol or start_date never
    dedupe and are skipped. Parameterized SQLAlchemy queries only; one
    transaction. Returns rows deleted.
    """
    clean: list[tuple[str, str, str, str]] = []
    seen: set[tuple[str, str, str, str]] = set()
    for ident in identities or []:
        try:
            sym, tf, pattern_id, start_date = ident
        except (TypeError, ValueError):
            continue
        key = (
            str(sym or "").upper(),
            str(tf or ""),
            str(pattern_id or ""),
            str(start_date or ""),
        )
        if not key[0] or not key[3] or key in seen:
            continue
        seen.add(key)
        clean.append(key)
    if not clean:
        return 0
    session = _new_session()
    try:
        deleted = 0
        for sym, tf, pattern_id, start_date in clean:
            deleted += (
                session.query(PatternHit)
                .filter(
                    PatternHit.job_id == job_id,
                    PatternHit.symbol == sym,
                    PatternHit.timeframe == tf,
                    PatternHit.pattern_id == pattern_id,
                    PatternHit.start_date == start_date,
                )
                .delete(synchronize_session=False)
                or 0
            )
        session.commit()
        return int(deleted)
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()


def delete_stale_live_hits(job_id: str, day: str) -> int:
    """Drop live-job rows whose ``end_date`` is not on ``day`` (YYYY-MM-DD).

    Live results are current-session only; rows persisted from an earlier
    session's ring backfill are removed so the job's pages and totals cannot
    surface old completed patterns as today's live hits.
    """
    if PatternHit is None or not job_id or not day:
        return 0
    session = _new_session()
    try:
        query = session.query(PatternHit).filter(
            PatternHit.job_id == str(job_id),
            PatternHit.end_date.isnot(None),
            PatternHit.end_date != "",
            ~PatternHit.end_date.like(f"{day}%"),
        )
        deleted = int(query.delete(synchronize_session=False) or 0)
        if deleted:
            _refresh_live_job_totals(session, [str(job_id)])
        session.commit()
        return deleted
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()


def query_live_hit_rows() -> list[dict]:
    """All hits under ``universe="live"`` jobs, oldest first (id ascending).

    Raw rows (no identity dedupe) for the EOD outcomes pass, which groups
    by identity itself: levels come from the latest row per identity while
    the detection anchor is the first-seen ``created_at``. Each dict is the
    ``PatternHit.to_dict`` shape (incl. ``id``, ``created_at``, levels).
    Provisional rows (forming-bar/WS detections, payload ``provisional``
    true) are excluded: they are not settled detections to grade.
    """
    session = _new_session()
    try:
        rows = (
            session.query(PatternHit)
            .join(PatternComputeJob, PatternComputeJob.id == PatternHit.job_id)
            .filter(PatternComputeJob.universe == "live")
            .order_by(PatternHit.id.asc())
            .all()
        )
        out = []
        for row in rows:
            payload = _payload_dict(row.payload_json)
            if payload.get("provisional") is True:
                continue  # forming-bar detection: excluded from grading
            dto = row.to_dict(payload)
            dto["source_sig"] = _payload_source_sig(payload)
            out.append(dto)
        return out
    finally:
        session.close()


def active_pattern_symbols(limit: int = 600) -> list[str]:
    """Distinct symbols with active (forming/confirmed) hits, newest first.

    Used as a priority hint by the live loop: when the API budget cannot seed
    or poll the whole universe, symbols that already carry an actionable
    pattern should lead the queue ahead of arbitrary tier order. Failed rows
    are inactive and excluded. Read-only and fail-soft (``[]`` on DB errors)
    because this is only an ordering hint.
    """
    if PatternHit is None:
        return []
    session = None
    try:
        session = _new_session()
        latest = func.max(PatternHit.created_at).label("latest_at")
        query = (
            session.query(PatternHit.symbol)
            .filter(PatternHit.status.in_(("forming", "confirmed")))
            .group_by(PatternHit.symbol)
            .order_by(latest.desc(), PatternHit.symbol.asc())
        )
        if limit is not None and int(limit) > 0:
            query = query.limit(int(limit))
        return [
            str(row[0]).strip().upper()
            for row in query.all()
            if row[0] is not None and str(row[0]).strip()
        ]
    except Exception:
        logger.warning("active pattern symbol query failed", exc_info=True)
        return []
    finally:
        if session is not None:
            session.close()


def update_hit_payloads(updates: dict) -> int:
    """Merge outcome fields into ``payload_json`` for ``{hit_id: outcome}``.

    Existing payload keys are preserved; outcome keys are merged over them.
    Missing ids are skipped. Returns rows updated.
    """
    if not updates:
        return 0
    session = _new_session()
    try:
        updated = 0
        for hit_id, outcome in updates.items():
            row = (
                session.query(PatternHit)
                .filter(PatternHit.id == hit_id)
                .first()
            )
            if row is None:
                continue
            payload = _payload_dict(row.payload_json)
            if isinstance(outcome, dict):
                payload.update(outcome)
            elif outcome is not None:
                payload["outcome"] = outcome
            row.payload_json = json.dumps(payload, default=str)
            updated += 1
        session.commit()
        return updated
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


def _resolve_reused_alias(session, query, job_id) -> str:
    """Follow ``reused_from`` params links to the job that owns the hits.

    A whole-scan short-circuit job completes with ``reused=True`` and writes
    no hit rows of its own; its hits live under ``reused_from``. Aliasing
    here makes ``?job_id=<reused>`` return those hits instead of zero. The
    chain is followed (a reused job can itself point at an earlier reused
    job) with a seen-set guard. Any lookup failure keeps the requested id.
    """
    current = str(job_id)
    seen = {current}
    sess = session
    if sess is None:
        try:
            sess = query.session
        except Exception:
            sess = None
    if sess is None:
        return current
    for _ in range(16):
        try:
            row = (
                sess.query(PatternComputeJob.params_json)
                .filter(PatternComputeJob.id == current)
                .first()
            )
        except Exception:
            return current
        if row is None:
            return current
        nxt = _parse_params(row[0]).get("reused_from")
        if not nxt or str(nxt) == current or str(nxt) in seen:
            return current
        seen.add(str(nxt))
        current = str(nxt)
    return current


def _apply_filters(query, filters: dict, session=None, *, for_dedupe=False):
    requested_job_id = filters.get("job_id")
    # Unscoped reads (no explicit job) must never surface hits from
    # queued/running/failed/cancelled jobs: a cancelled job's flushed rows
    # would otherwise shadow the previous completed scan in dedupe. An
    # explicit job_id is an exact scope and keeps its rows regardless.
    # for_dedupe skips the jobs JOIN: _deduped_base applies the same job
    # predicates as an EXISTS so the hits scan can walk the dedupe covering
    # index in GROUP BY order instead of temp-sorting per deduped read.
    join_job = (
        bool(filters.get("universe")) or not requested_job_id
    ) and not for_dedupe
    if join_job:
        query = query.join(PatternComputeJob, PatternComputeJob.id == PatternHit.job_id)

    if requested_job_id and not for_dedupe:
        effective_job_id = _resolve_reused_alias(session, query, requested_job_id)
        query = query.filter(PatternHit.job_id == effective_job_id)
    elif join_job:
        query = query.filter(PatternComputeJob.status == "completed")
    if filters.get("universe") and not for_dedupe:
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


def attach_52w_gaps(items: list) -> list:
    """Attach ``to_52w_high`` to every item in one LevelBook query.

    Public wrapper around :func:`_attach_52w_gaps` for bulk readers that
    fetched rows per timeframe (e.g. ``/matrix`` across 11 TFs): the gap is
    keyed by symbol only, so one attach over the union replaces one identical
    LevelBook query per timeframe. Never raises.
    """
    if not items:
        return items
    session = _new_session()
    try:
        _attach_52w_gaps(session, items)
    except Exception:
        pass
    finally:
        session.close()
    return items


def _order_by(filters: dict):
    if filters.get("sort") == "newest":
        return (
            PatternHit.bars_ago.asc().nullslast(),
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


def candidate_job_ids(universe: Optional[str] = None, session=None) -> list:
    """Completed job ids for ``universe`` (every universe when omitted).

    One bounded read shared by all deduped statements of a request: callers
    pass the result as ``query_results(job_ids=...)`` so the per-row
    correlated job EXISTS becomes a plain IN list. Opens and closes its own
    session unless one is supplied.
    """
    owns_session = session is None
    session = session or _new_session()
    try:
        query = session.query(PatternComputeJob.id).filter(
            PatternComputeJob.status == "completed"
        )
        if universe:
            query = query.filter(PatternComputeJob.universe == universe)
        return [row[0] for row in query.all()]
    finally:
        if owns_session:
            session.close()


def _deduped_base(session, filters, job_ids=None):
    """Restrict hits to the newest row per pattern identity.

    Identity is ``(symbol, timeframe, pattern_id, start_date)`` and newest is the
    largest autoincrement ``id`` (later jobs insert later rows). ``end_date`` is
    excluded so a pattern re-detected a bar later in another job collapses to its
    newest instance instead of listing twice.

    Rows with a NULL/empty ``start_date`` have no identity to collapse on:
    every such row passes through untouched (SQL's GROUP BY would otherwise
    lump all NULLs into one group and silently drop distinct hits).

    The completed/universe job predicates (applied before grouping, exactly
    as the joined base did) ride in an EXISTS on the jobs PK: a plain JOIN
    lets SQLite drive from the jobs table and temp-sort the GROUP BY on
    every deduped read, while the EXISTS form walks
    ``ix_ph_dedupe_identity`` in identity order. An explicit ``job_id``
    never dedupes (see :func:`_needs_dedupe`); that legacy joined grouping
    is kept only so a direct caller still gets the historical shape.
    """
    if filters.get("job_id"):
        base = _apply_filters(session.query(PatternHit), filters, session)
        job_predicates = ()
    else:
        base = _apply_filters(
            session.query(PatternHit), filters, session, for_dedupe=True
        )
        if job_ids is not None:
            # Resolved once per request by the caller (candidate_job_ids): a
            # plain IN list replaces the EXISTS evaluated per candidate row.
            job_predicates = (PatternHit.job_id.in_(list(job_ids)),)
        else:
            job_conditions = [
                PatternComputeJob.id == PatternHit.job_id,
                PatternComputeJob.status == "completed",
            ]
            if filters.get("universe"):
                job_conditions.append(
                    PatternComputeJob.universe == filters["universe"]
                )
            job_predicates = (exists().where(*job_conditions),)
    ids_subq = (
        base.with_entities(func.max(PatternHit.id))
        .filter(
            PatternHit.start_date.isnot(None),
            PatternHit.start_date != "",
            *job_predicates,
        )
        .group_by(
            PatternHit.symbol,
            PatternHit.timeframe,
            PatternHit.pattern_id,
            PatternHit.start_date,
        )
        .scalar_subquery()
    )
    undated_ids_subq = (
        base.with_entities(PatternHit.id)
        .filter(
            or_(
                PatternHit.start_date.is_(None),
                PatternHit.start_date == "",
            ),
            *job_predicates,
        )
        .scalar_subquery()
    )
    return session.query(PatternHit).filter(
        or_(PatternHit.id.in_(ids_subq), PatternHit.id.in_(undated_ids_subq))
    )


def query_results(filters: dict, limit: Optional[int] = 100, offset: int = 0,
                  include_summary: bool = True, include_52w: bool = True,
                  job_ids: Optional[list] = None,
                  include_candle_snapshots: bool = False):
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
    ``breakout_score`` (rounded to 1dp) plus the read-time derived fields
    ``key_points``/``trigger_upper``/``trigger_lower``/``pct_to_trigger``/
    ``display_status`` (the last two stay ``None`` here — no ``last_close``
    enrichment has run yet; the API refreshes them once it attaches).

    ``include_summary=False`` skips the status/direction, scanned-count and
    pattern/family aggregate queries (each re-running the deduped base) and
    returns only ``{"data_through", "patterns"}`` in the summary slot — for
    bulk readers like ``/matrix`` that discard the aggregates. Likewise
    ``include_52w=False`` skips the per-call LevelBook attach so a multi-
    timeframe reader can attach 52W gaps once via :func:`attach_52w_gaps`.
    Defaults preserve the historical full shape for every existing caller.

    ``job_ids`` pre-resolves the completed-job scope once per request (see
    :func:`candidate_job_ids`) so every statement reuses the id list instead
    of re-running the correlated job EXISTS per candidate row. With ``limit``
    set, offset 0 and both lite flags off, count/page/data-through collapse
    into a single statement (window aggregates over the deduped base).
    ``include_candle_snapshots`` opts the two results-card reads into the
    private live-detection window; every other store reader keeps the legacy
    DTO shape without exposing candle payloads.
    """
    session = _new_session()
    try:
        base = _apply_filters(session.query(PatternHit), filters, session)
        if _needs_dedupe(filters):
            base = _deduped_base(session, filters, job_ids=job_ids)
        order_by = _order_by(filters)
        # Lite read: one statement returns the capped page plus COUNT/MAX over
        # the full filtered set as window aggregates, instead of re-running the
        # deduped base once for count, once for the page and once for
        # data_through. /matrix calls this per timeframe, so 3x becomes 1x.
        lite = (
            include_summary is False
            and include_52w is False
            and (offset or 0) == 0
            and limit is not None
        )
        if lite:
            probe = (
                base.with_entities(
                    PatternHit,
                    func.count().over().label("total"),
                    func.max(PatternHit.end_date).over().label("data_through"),
                )
                .order_by(*order_by)
                .limit(int(limit) + 1)
            )
            probe_rows = probe.all()
            total = int(probe_rows[0][1]) if probe_rows else 0
            data_through = probe_rows[0][2] if probe_rows else None
            rows = [row[0] for row in probe_rows[: int(limit)]]
        else:
            total = base.count()
            query = base.order_by(*order_by).offset(max(0, int(offset)))
            if limit is not None:
                query = query.limit(max(0, int(limit)))
            rows = query.all()
        items = []
        for row in rows:
            payload = _payload_dict(row.payload_json)
            dto = row.to_dict(payload)
            if include_candle_snapshots:
                snapshot = payload.get("live_candles")
                if isinstance(snapshot, list) and snapshot:
                    dto["_live_candle_snapshot"] = snapshot
            dto["breakout_score"] = breakout_score(dto)
            attach_derived_fields(dto)
            dto["source_sig"] = _payload_source_sig(payload)
            items.append(dto)
        if include_52w:
            _attach_52w_gaps(session, items)

        if include_summary:
            summary = _summary_for(session, filters, base, total)
        elif lite:
            summary = {"data_through": data_through, "patterns": total}
        else:
            try:
                data_through = base.with_entities(func.max(PatternHit.end_date)).scalar()
            except Exception:
                data_through = None
            summary = {"data_through": data_through, "patterns": total}
        return items, total, summary
    except Exception as exc:
        # A broken DB must not masquerade as "0 patterns found": propagate so
        # the API layer can answer 503 instead of an honest-looking empty 200.
        # Bulk callers that degrade per-section (matrix) or per-consumer
        # (watch.arm) catch this themselves.
        logger.warning("pattern results query failed filters=%s error=%s", filters, exc)
        raise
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


def _lookup_activity_stamp(session, universe, timeframe, symbols) -> tuple:
    """Monotonic activity stamp for the ``/patterns/lookup`` cache key.

    Returns ``(max_hit_id, latest_job_activity)`` scoped to the requested
    universe/timeframe (and symbols for the hit id). Unlike the completed-scan
    stamp, this moves on *any* activity: a running scan inserting hits bumps
    ``max_hit_id`` (autoincrement only grows), and any-status job rows move
    the coalesced ``finished/started/created`` stamp. A stamp failure yields
    ``(None, None)`` — the caller keeps its TTL backstop, never a wrong hit.
    """
    try:
        hit_q = session.query(func.max(PatternHit.id)).filter(
            PatternHit.timeframe == timeframe
        )
        syms = [str(s).upper() for s in (symbols or []) if s]
        if syms:
            hit_q = hit_q.filter(PatternHit.symbol.in_(syms))
        if universe:
            hit_q = hit_q.join(
                PatternComputeJob, PatternComputeJob.id == PatternHit.job_id
            ).filter(PatternComputeJob.universe == universe)
        max_hit_id = hit_q.scalar()

        job_q = session.query(
            func.max(
                func.coalesce(
                    PatternComputeJob.finished_at,
                    PatternComputeJob.started_at,
                    PatternComputeJob.created_at,
                )
            )
        ).filter(PatternComputeJob.timeframe == timeframe)
        if universe:
            job_q = job_q.filter(PatternComputeJob.universe == universe)
        job_stamp = _utc_stamp(job_q.scalar())
        return (max_hit_id, job_stamp)
    except Exception:
        return (None, None)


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
            base = _deduped_base(session, filters)
        total = base.count()
        return _summary_for(session, filters, base, total)
    except Exception as exc:
        logger.warning("pattern summary query failed filters=%s error=%s", filters, exc)
        raise
    finally:
        session.close()


def get_symbol_detail(
    symbol: str,
    timeframe: Optional[str] = None,
    limit: Optional[int] = None,
    non_overlapping: bool = False,
    universe: Optional[str] = None,
) -> dict:
    session = _new_session()
    symbol_u = str(symbol).upper()
    try:
        # Symbol detail is an unscoped read: only completed jobs' hits count,
        # so a cancelled/running job's flushed rows cannot shadow the last
        # completed scan for this symbol.
        q = (
            session.query(PatternHit)
            .join(PatternComputeJob, PatternComputeJob.id == PatternHit.job_id)
            .filter(
                PatternHit.symbol == symbol_u,
                PatternComputeJob.status == "completed",
            )
        )
        if timeframe:
            q = q.filter(PatternHit.timeframe == timeframe)
        if universe:
            # Universe lives on the job, not the hit. Scoping here makes the
            # chart path dedupe within the caller's universe — the same row
            # /results shows — instead of the newest row across universes.
            # The job join above already covers this filter (completed-only).
            q = q.filter(PatternComputeJob.universe == universe)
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
            attach_derived_fields(dto)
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
        tf_q = (
            session.query(func.distinct(PatternHit.timeframe))
            .join(PatternComputeJob, PatternComputeJob.id == PatternHit.job_id)
            .filter(
                PatternHit.symbol == symbol_u,
                PatternComputeJob.status == "completed",
            )
        )
        if universe:
            # Same universe scope as the patterns query above, so the
            # timeframe list cannot advertise timeframes from other universes.
            tf_q = tf_q.filter(PatternComputeJob.universe == universe)
        all_tf_rows = tf_q.all()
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
        raise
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
