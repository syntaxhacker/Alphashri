import logging
import math
from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel

import config
from api.auth import get_current_user
from api.notifier.legacy import dualwrite_legacy_surge
from db.database import SessionLocal
from db.models import User
from db.models.price_surge import PriceSurgeEvent
from trading.utils import is_market_open

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/notifications", tags=["Notifications"])


class RecordSurgeRequest(BaseModel):
    # symbol/move_pct/price accept looser types and are validated by hand in
    # the handler: FastAPI would otherwise answer malformed values with
    # pydantic's 422, but the surge contract pins a 400 for them.
    symbol: str | None = None
    move_pct: float | str | None = None
    direction: str
    price: float | str | None = None
    screener_id: str
    screen_label: str


def _finite_number(value) -> float | None:
    """float(value) when it is a finite number (or numeric string), else None."""
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


# Both handlers are sync `def` on purpose: FastAPI runs them on the anyio worker
# pool, so the SQLite write/read never blocks the event loop, and the DB work
# does not compete with the default executor that the TV scans saturate.
@router.post("/surge")
def record_surge(body: RecordSurgeRequest, _user: User = Depends(get_current_user)):
    # Validation and the session gate run before the DB try block so their
    # 400s are not swallowed by the "log and return a fixed error" handler.
    symbol = body.symbol.strip().upper() if isinstance(body.symbol, str) else ""
    if not symbol:
        raise HTTPException(status_code=400, detail="symbol required")
    move_pct = _finite_number(body.move_pct)
    if move_pct is None:
        raise HTTPException(status_code=400, detail="move_pct must be a finite number")
    price = None
    if body.price is not None:
        price = _finite_number(body.price)
        if price is None:
            raise HTTPException(status_code=400, detail="price must be a finite number")
    if not is_market_open():
        raise HTTPException(status_code=400, detail="market closed")

    db = SessionLocal()
    try:
        # Dedupe is DB-backed: PriceSurgeEvent.created_at is indexed and the
        # feed already filters on it, so the 5-minute window needs no
        # in-memory state (which a restart or second worker would lose).
        cutoff = datetime.now(config.IST) - timedelta(minutes=5)
        existing = (
            db.query(PriceSurgeEvent)
            .filter(
                PriceSurgeEvent.symbol == symbol,
                PriceSurgeEvent.direction == body.direction,
                PriceSurgeEvent.created_at >= cutoff,
            )
            .first()
        )
        if existing is not None:
            # Shadow dual-write attempt on the duplicate branch too: a row
            # accepted before the flag flipped on gets its twin here. The
            # helper never raises; this guard keeps the verdict untouched
            # regardless.
            try:
                dualwrite_legacy_surge(db, existing)
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    "legacy surge dual-write failed (%s)", type(exc).__name__
                )
            return {
                "status": "ok",
                "id": getattr(existing, "id", None),
                "accepted": False,
                "duplicate": True,
            }
        event = PriceSurgeEvent(
            symbol=symbol,
            move_pct=move_pct,
            direction=body.direction,
            price=price,
            screener_id=body.screener_id,
            screen_label=body.screen_label,
        )
        db.add(event)
        db.commit()
        # Shadow dual-write after the legacy commit, failure-isolated: it
        # must never change the accepted verdict returned below.
        try:
            dualwrite_legacy_surge(db, event)
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "legacy surge dual-write failed (%s)", type(exc).__name__
            )
        return {"status": "ok", "id": event.id, "accepted": True, "duplicate": False}
    except Exception:
        db.rollback()
        # Client gets a fixed string; the traceback stays in the server log.
        logger.exception("Failed to record price surge for %s", body.symbol)
        raise HTTPException(
            status_code=500, detail="Could not record surge event"
        )
    finally:
        db.close()


@router.get("/surge")
def get_surges(
    limit: int = Query(10, ge=1, le=100),
    offset: int = Query(0, ge=0),
    _user: User = Depends(get_current_user),
):
    db = SessionLocal()
    try:
        # `total` is the all-time row count (used to page the history panel).
        # The bell must not announce it: surge rows accumulate for ever, so it
        # grows into the thousands and stops being a meaningful "new alerts"
        # signal. `today_count` is the bounded, session-relevant number.
        total = db.query(PriceSurgeEvent).count()
        today_start = datetime.now(config.IST).replace(hour=0, minute=0, second=0, microsecond=0)
        today_count = db.query(PriceSurgeEvent).filter(
            PriceSurgeEvent.created_at >= today_start
        ).count()
        events = (
            db.query(PriceSurgeEvent)
            .order_by(PriceSurgeEvent.created_at.desc())
            .offset(offset)
            .limit(limit)
            .all()
        )
        return {
            "total": total,
            "today_count": today_count,
            "offset": offset,
            "limit": limit,
            "events": [e.to_dict() for e in events],
        }
    finally:
        db.close()
