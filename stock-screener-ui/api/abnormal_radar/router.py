"""HTTP surface for abnormal-market-event radar: ``/api/abnormal``."""

from __future__ import annotations

import logging
from typing import Optional

import requests
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel

from api.abnormal_radar.quotes import AbnormalQuoteError
from api.auth import get_current_user

from . import service

logger = logging.getLogger("abnormal_radar.router")

router = APIRouter(prefix="/api/abnormal", tags=["Abnormal Radar"])


class ErrorDetail(BaseModel):
    code: str
    message: str


class ErrorResponse(BaseModel):
    detail: ErrorDetail


_ERROR_RESPONSES = {
    503: {"model": ErrorResponse, "description": "Upstream market data unavailable."},
    500: {"model": ErrorResponse, "description": "Abnormal radar service failure."},
}


def _call(operation: str, fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except HTTPException as exc:
        if exc.status_code in (500, 503) and not isinstance(exc.detail, dict):
            code = (
                "abnormal_upstream_unavailable"
                if exc.status_code == 503
                else "abnormal_internal_error"
            )
            raise HTTPException(
                status_code=exc.status_code,
                detail={"code": code, "message": str(exc.detail)},
            ) from None
        raise
    except (AbnormalQuoteError, requests.RequestException, OSError, TimeoutError) as exc:
        logger.warning("abnormal radar %s upstream failure: %s", operation, exc)
        raise HTTPException(
            status_code=503,
            detail={
                "code": "abnormal_upstream_unavailable",
                "message": "Abnormal radar upstream market data is unavailable.",
            },
        ) from None
    except Exception:
        logger.exception("abnormal radar %s failed", operation)
        raise HTTPException(
            status_code=500,
            detail={
                "code": "abnormal_internal_error",
                "message": f"Abnormal radar {operation} failed.",
            },
        ) from None


@router.get(
    "/scan",
    summary="Scan the equity universe for abnormal market events",
    description=(
        "Run the calibrated abnormal-market-event detectors over a quote "
        "universe and return the ranked event pack with honest source and "
        "feed-delay provenance. Optional `severity` and `state` filters are "
        "delegated to the service. Upstream quote failures return 503 rather "
        "than a silent empty scan."
    ),
    responses=_ERROR_RESPONSES,
)
def abnormal_scan(
    universe: str = Query("all_equity", description="Universe key to scan."),
    severity: Optional[str] = Query(None, description="Optional severity filter."),
    state: Optional[str] = Query(None, description="Optional event state filter."),
    _user=Depends(get_current_user),
) -> dict:
    return _call(
        "scan",
        service.scan_abnormal,
        universe=universe,
        severity=severity,
        state=state,
    )


@router.get(
    "/events",
    summary="List persisted abnormal-market events",
    description=(
        "Read the stored abnormal-event feed with optional symbol, severity, "
        "limit and offset filters. Provenance fields come from the service; "
        "storage or upstream failures return 503/500 instead of an empty list."
    ),
    responses=_ERROR_RESPONSES,
)
def abnormal_events(
    symbol: Optional[str] = Query(None, description="Optional symbol filter."),
    severity: Optional[str] = Query(None, description="Optional severity filter."),
    limit: int = Query(100, ge=1, le=500, description="Maximum events to return."),
    offset: int = Query(0, ge=0, description="Number of events to skip."),
    _user=Depends(get_current_user),
) -> dict:
    sym = symbol.strip().upper() if symbol else None
    return _call(
        "events",
        service.get_events,
        symbol=sym,
        severity=severity,
        limit=limit,
        offset=offset,
    )


@router.get(
    "/playbook/{symbol}",
    summary="Build the abnormal-event playbook for one symbol",
    description=(
        "Return the corroborated abnormal-event playbook for a single symbol, "
        "including source/delay labels and caveats owned by the service. "
        "The path symbol is uppercased before lookup."
    ),
    responses=_ERROR_RESPONSES,
)
def abnormal_playbook(symbol: str, _user=Depends(get_current_user)) -> dict:
    sym = (symbol or "").strip().upper()
    if not sym:
        raise HTTPException(
            status_code=400,
            detail={"code": "invalid_symbol", "message": "symbol required"},
        )
    return _call("playbook", service.get_playbook, sym)


__all__ = ["ErrorDetail", "ErrorResponse", "router"]
