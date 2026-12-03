"""Public logo serving endpoint (no auth: <img> cannot send bearer tokens)."""

from __future__ import annotations

import re

import api.logo_store as logo_store
from api.logo_store import (
    LOGO_SLUG_RE,
    TRADINGVIEW_LOGO_URL,
    get_or_fetch_logo,
    is_valid_logoid,
)

# Re-exported so callers/tests can patch either namespace.
fetch_remote_logo = logo_store.fetch_remote_logo

def get_or_fetch_logo(logoid, db, **kwargs):
    return logo_store.get_or_fetch_logo(logoid, db, **kwargs)

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import Response
from sqlalchemy.orm import Session

from db.database import get_db
from db.models.stock_symbol_logo import StockSymbolLogo

router = APIRouter(prefix="/api/logos", tags=["logos"])

_SYMBOL_RE = re.compile(r"^[A-Za-z0-9.\-]+$")


def _normalize_symbol(symbol: str) -> str:
    return (symbol or "").strip().upper()


@router.get("/{logoid}.svg")
async def get_logo(logoid: str, request: Request, db: Session = Depends(get_db)):
    if not is_valid_logoid(logoid):
        raise HTTPException(status_code=404, detail="logo not found")

    result = get_or_fetch_logo(
        logoid, db, fetcher=fetch_remote_logo
    )
    if not result:
        raise HTTPException(status_code=404, detail="logo not found")

    content_type, data = result

    headers = {
        "Cache-Control": "public, max-age=2592000, immutable",
    }
    # Optional conditional request handling via ETag.
    etag = logo_store.etag_for(data)
    headers["ETag"] = etag
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers=headers)

    return Response(content=data, media_type=content_type, headers=headers)


@router.get("/symbol/{symbol}.svg")
async def get_symbol_logo(symbol: str, request: Request, db: Session = Depends(get_db)):
    sym = _normalize_symbol(symbol)
    if not sym or not _SYMBOL_RE.fullmatch(sym):
        raise HTTPException(status_code=404, detail="logo not found")

    row = db.query(StockSymbolLogo).filter(StockSymbolLogo.symbol == sym).first()
    logoid = getattr(row, "logoid", None) if row is not None else None

    if isinstance(logoid, str) and logo_store.is_valid_logoid(logoid):
        result = logo_store.get_or_fetch_logo(logoid, db, fetcher=fetch_remote_logo)
        if result:
            content_type, data = result
            headers = {"Cache-Control": "public, max-age=2592000, immutable",
                       "ETag": logo_store.etag_for(data)}
            if request.headers.get("if-none-match") == headers["ETag"]:
                return Response(status_code=304, headers=headers)
            return Response(content=data, media_type=content_type, headers=headers)

    # No mapping or failed fetch: cached neutral placeholder (200, not 404).
    data = logo_store.placeholder_svg(sym).encode("utf-8")
    headers = {"Cache-Control": "public, max-age=2592000, immutable",
               "ETag": logo_store.etag_for(data)}
    if request.headers.get("if-none-match") == headers["ETag"]:
        return Response(status_code=304, headers=headers)
    return Response(content=data, media_type="image/svg+xml", headers=headers)
