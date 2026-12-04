"""Order-flow API: recorder control and recorded-session reads.

The page is a live view *of a recording we own*. There is no broker endpoint
that serves historical footprint, so ``/session`` returns the running buffer
when the recorder is up, otherwise the newest session file on disk, and null
when neither exists.
"""

from __future__ import annotations

import logging
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field

from api.auth import get_current_user
from api.orderflow.aggregate import DEFAULT_TICK
from api.orderflow.auto_start import clear_manual_stop, mark_manual_stop
from api.orderflow.recorder import (
    UNDERLYINGS,
    RecorderUnavailable,
    get_recorder,
    list_sessions,
    load_session,
    near_month_future,
)
from api.orderflow.store import ROOT

logger = logging.getLogger("orderflow.router")

router = APIRouter(prefix="/api/orderflow", tags=["Order Flow"])


class StartRequest(BaseModel):
    underlying: str = Field(default="NIFTY", description="NIFTY, BANKNIFTY or FINNIFTY")
    feed: str = Field(default="fyers", description="Only fyers is wired for order flow")
    contract: Optional[str] = Field(
        default=None,
        description="Explicit contract (e.g. NSE:NIFTY26DECFUT); defaults to the near month",
    )


@router.get("/status", summary="Order-flow recorder status")
def orderflow_status(user=Depends(get_current_user)) -> dict[str, Any]:
    recorder = get_recorder()
    return {
        **recorder.status(),
        "sessions": list_sessions(),
        "underlyings": list(UNDERLYINGS),
        "data_root": str(ROOT),
    }


@router.post("/start", summary="Start recording a futures contract")
def orderflow_start(
    body: StartRequest,
    user=Depends(get_current_user),
) -> dict[str, Any]:
    recorder = get_recorder()
    try:
        started = recorder.start(
            underlying=(body.underlying or "NIFTY").upper(),
            feed=(body.feed or "fyers").lower(),
            contract=(body.contract or "").strip() or None,
        )
    except RecorderUnavailable as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT if exc.code == "orderflow_busy" else status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={"code": exc.code, "message": str(exc)},
        ) from exc
    except Exception as exc:  # noqa: BLE001 - broker SDK raises many shapes
        logger.exception("order flow start failed")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={"code": "orderflow_start_failed", "message": str(exc)[:300]},
        ) from exc
    # An explicit start is a user choice: clear today's manual-stop marker so
    # the background auto task may restart the recorder after a manual Stop.
    clear_manual_stop()
    return {"started": True, **started}


@router.post("/stop", summary="Stop the order-flow recorder")
def orderflow_stop(user=Depends(get_current_user)) -> dict[str, Any]:
    # Manual stop wins for the rest of today: the auto-start task will not
    # restart the recorder until the date changes (or an explicit start).
    mark_manual_stop()
    return {"stopped": True, **get_recorder().stop()}


@router.get("/session", summary="Live buffer or a recorded session")
def orderflow_session(
    date: Optional[str] = Query(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$"),
    symbol: str = Query(default="NIFTY-FUT"),
    include_series: bool = Query(default=False, description="Include per-second book snapshots"),
    minutes: int = Query(default=240, ge=5, le=600),
    user=Depends(get_current_user),
) -> dict[str, Any]:
    recorder = get_recorder()

    if date is None:
        payload = recorder.payload(include_series=include_series, max_minutes=minutes)
        if payload is not None:
            return payload
        sessions = list_sessions()
        if sessions:
            newest = sessions[0]
            payload = load_session(
                str(newest["date"]),
                str(newest["symbol"]),
                include_series=include_series,
                max_minutes=minutes,
            )
            if payload is not None:
                payload["live"] = False
                payload["reason"] = "recorder_idle_newest_session"
                return payload
        return {
            "live": False,
            "session": None,
            "symbol": symbol,
            "reason": "no_session",
            "market_open": _market_open(),
            "capabilities": {"depth_levels": 5, "prints": True, "side_inferred": True},
        }

    payload = load_session(date, symbol, include_series=include_series, max_minutes=minutes)
    if payload is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={
                "code": "orderflow_session_not_found",
                "message": f"No order-flow session for {symbol} on {date}.",
            },
        )
    payload["live"] = False
    return payload


@router.get("/contracts", summary="Near-month contract for each underlying")
def orderflow_contracts(user=Depends(get_current_user)) -> dict[str, Any]:
    out = {}
    for underlying in UNDERLYINGS:
        symbol, expiry = near_month_future(underlying)
        out[underlying] = {
            "trading_symbol": symbol,
            "broker_symbol": f"NSE:{symbol}",
            "expiry": expiry,
            "tick": DEFAULT_TICK,
        }
    return {"contracts": out}


def _market_open() -> bool:
    try:
        from trading.utils import is_market_open

        return bool(is_market_open())
    except Exception:  # noqa: BLE001
        return False
