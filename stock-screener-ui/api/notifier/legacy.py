"""Legacy price-surge dual-write bridge (surge cutover Phase 1, shadow).

Mirrors each accepted legacy ``PriceSurgeEvent`` row into ``notifier_events``
as a ``price_surge_legacy`` event so the drawer can render it natively while
the legacy producer still runs (DESIGN §2.3). Insert-or-ignore on the unique
dedupe key makes retries harmless; the helper never raises and never alters
the legacy POST verdict.

Flag ``NOTIFIER_SURGE_DUALWRITE`` (default OFF), read per call: truthy values
are ``1/true/on/yes`` (case-insensitive, stripped) — ``0/false/no``, empty and
unset are all off, reprising the lifespan env-gate idiom
(``api_server_fastapi`` ``NOTIFIER_ENABLED``) with the default flipped off.
"""

from __future__ import annotations

import logging
import math
import os
from datetime import datetime
from typing import Any, Mapping, Optional

import config

from .service import create_event

logger = logging.getLogger(__name__)

__all__ = [
    "ENV_VAR",
    "is_enabled",
    "legacy_candidate",
    "dualwrite_legacy_surge",
]

ENV_VAR = "NOTIFIER_SURGE_DUALWRITE"
_TRUTHY = frozenset({"1", "true", "on", "yes"})

# Catalog ``price_surge_legacy`` (catalog.py): severity warning,
# thresholds {dedupe_window_sec: 300}.
SEVERITY = "warning"
_DEDUPE_WINDOW_SEC = 300

# Legacy client trigger windows (surgeNotifications.tsx thresholds).
_WINDOW_BY_SCREENER = {
    "intraday_5m": "5m move >= 3%",
    "intraday_10m": "10m move >= 3%",
    "intraday_15m": "15m move >= 3%",
}


def is_enabled() -> bool:
    """Per-call env gate; default OFF (see module docstring)."""
    return os.getenv(ENV_VAR, "").strip().lower() in _TRUTHY


def _field(row: Any, name: str) -> Any:
    """Read ``name`` from a dict-shaped or model-shaped legacy row."""
    if isinstance(row, Mapping):
        return row.get(name)
    return getattr(row, name, None)


def _finite(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _ist_dt(value: Any) -> datetime:
    """Legacy ``created_at`` as IST-aware datetime.

    Accepts a datetime or an ISO string (``PriceSurgeEvent.to_dict()`` shape).
    Aware values keep their instant and are converted to IST. Naive values
    are IST wallclock: ``created_at`` defaults to ``datetime.now(config.IST)``
    but SQLite strips tzinfo on reload, so the ORM rows the dual-write
    consumes come back naive with the IST wallclock intact — anchoring them
    to IST preserves the true instant, whereas reading them as UTC shifted
    ``occurred_at`` +5:30 (bucket +66, IST date for wallclock >= 18:30).
    Naive ISO strings take the same branch; aware ``to_dict()`` strings
    (+05:30) are unaffected.
    """
    if isinstance(value, str):
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    elif isinstance(value, datetime):
        parsed = value
    else:
        raise ValueError(f"legacy created_at is not a datetime: {type(value).__name__}")
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        parsed = parsed.replace(tzinfo=config.IST)
    return parsed.astimezone(config.IST)


def _normalise_direction(raw: Any, move_pct: Optional[float]) -> str:
    direction = str(raw or "").strip().lower()
    if direction in ("up", "bullish"):
        return "bullish"
    if direction in ("down", "bearish"):
        return "bearish"
    return "bearish" if move_pct is not None and move_pct < 0 else "bullish"


def legacy_candidate(row: Any) -> dict:
    """Build the ``service.create_event`` candidate for one legacy row.

    ``row`` may be a ``PriceSurgeEvent`` model (or any object with the same
    attributes) or a plain dict (``to_dict()`` shape included). Raises
    ``ValueError`` for rows without a symbol or a parseable ``created_at``;
    :func:`dualwrite_legacy_surge` contains that.
    """
    symbol = str(_field(row, "symbol") or "").strip().upper()
    if not symbol:
        raise ValueError("legacy surge row has no symbol")
    move_pct = _finite(_field(row, "move_pct"))
    price = _finite(_field(row, "price"))
    legacy_direction = _field(row, "direction")
    direction = _normalise_direction(legacy_direction, move_pct)
    screener_id = _field(row, "screener_id")
    screen_label = _field(row, "screen_label")
    screener_id = str(screener_id) if screener_id is not None else None
    screen_label = str(screen_label) if screen_label is not None else None
    occurred_at = _ist_dt(_field(row, "created_at"))
    bucket = int(occurred_at.timestamp()) // _DEDUPE_WINDOW_SEC
    dedupe_key = (
        f"legacy_surge:{symbol}:{direction}:"
        f"{occurred_at.date().isoformat()}:{bucket}"
    )

    title_parts = [symbol]
    if move_pct is not None:
        title_parts.append(f"{move_pct:+.1f}% surge")
    else:
        title_parts.append("surge")
    if screen_label:
        title_parts.append(f"({screen_label})")
    title = " ".join(title_parts)

    body_parts = [_WINDOW_BY_SCREENER.get(screener_id or "", "day change >= 5%")]
    if price is not None:
        body_parts.append(f"price ₹{price:,.2f}")
    if screen_label:
        body_parts.append(screen_label)
    body = f"{symbol}: " + ", ".join(body_parts)

    return {
        "event_type": "price_surge_legacy",
        "entity_kind": "symbol",
        "entity_id": symbol,
        "symbol": symbol,
        "sector": None,
        "direction": direction,
        "severity": SEVERITY,
        "title": title,
        "body": body,
        "payload": {
            "legacy_id": _field(row, "id"),
            "legacy_direction": (
                str(legacy_direction) if legacy_direction is not None else None
            ),
            "move_pct": move_pct,
            "price": price,
            "screener_id": screener_id,
            "screen_label": screen_label,
            "source": "legacy_dualwrite",
        },
        "dedupe_key": dedupe_key,
        "user_id": None,
        "source_job_id": None,
        "occurred_at": occurred_at,
    }


def dualwrite_legacy_surge(db: Any, legacy_event: Any) -> bool:
    """Best-effort twin insert; NEVER raises (logs the exception class only).

    Returns True only when a new notifier event was inserted and committed.
    A dedupe hit (the twin already exists) and a disabled flag both return
    False without touching the caller's verdict.
    """
    try:
        if not is_enabled():
            return False
        candidate = legacy_candidate(legacy_event)
        _event, created = create_event(db, candidate)
        if created:
            db.commit()
            logger.info(
                "legacy surge dual-write created dedupe_key=%s",
                candidate["dedupe_key"],
            )
        else:
            logger.info(
                "legacy surge dual-write duplicate dedupe_key=%s",
                candidate["dedupe_key"],
            )
        return bool(created)
    except Exception as exc:  # noqa: BLE001 - failure-isolated by design
        logger.warning(
            "legacy surge dual-write failed (%s)", type(exc).__name__
        )
        try:
            db.rollback()
        except Exception as rollback_exc:  # noqa: BLE001
            logger.warning(
                "legacy surge dual-write rollback failed (%s)",
                type(rollback_exc).__name__,
            )
        return False
