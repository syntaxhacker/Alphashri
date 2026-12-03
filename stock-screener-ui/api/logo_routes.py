"""Public logo serving endpoint (no auth: <img> cannot send bearer tokens)."""

from __future__ import annotations

import re

import api.logo_store as logo_store
from api.logo_store import (
    LOGO_SLUG_RE,
    get_or_fetch_logo,
    is_valid_logoid,
    placeholder_svg,
)

# Re-exported so callers/tests can patch either namespace.
fetch_remote_logo = logo_store.fetch_remote_logo

def get_or_fetch_logo(logoid, db, **kwargs):
    return logo_store.get_or_fetch_logo(logoid, db, **kwargs)

def get_symbol_logoid(symbol, db, **kwargs):
    return logo_store.get_symbol_logoid(db, symbol, **kwargs)

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import Response
from sqlalchemy.orm import Session

from db.database import get_db

router = APIRouter(prefix="/api/logos", tags=["logos"])

_SYMBOL_RE = re.compile(r"^[A-Za-z0-9.\-]+$")


def _normalize_symbol(symbol: str) -> str:
    return (symbol or "").strip().upper()


def _image_content_type(value: str | None) -> str:
    if isinstance(value, str) and value.lower().startswith("image/"):
        return value
    return "image/svg+xml"


def _serve(data: bytes, content_type: str | None, request: Request) -> Response:
    media_type = _image_content_type(content_type)
    headers = {
        "Cache-Control": "public, max-age=2592000, immutable",
        "X-Content-Type-Options": "nosniff",
    }
    etag = logo_store.etag_for(data)
    headers["ETag"] = etag
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers=headers)
    return Response(content=data, media_type=media_type, headers=headers)


@router.get("/{logoid}.svg")
def get_logo(logoid: str, request: Request, db: Session = Depends(get_db)):
    if not is_valid_logoid(logoid):
        raise HTTPException(status_code=404, detail="logo not found")

    result = get_or_fetch_logo(logoid, db, fetcher=fetch_remote_logo)
    if not result:
        raise HTTPException(status_code=404, detail="logo not found")

    content_type, data = result
    return _serve(data, content_type, request)


@router.get("/symbol/{symbol}.svg")
def get_symbol_logo(symbol: str, request: Request, db: Session = Depends(get_db)):
    sym = _normalize_symbol(symbol)
    if not sym or not _SYMBOL_RE.fullmatch(sym):
        raise HTTPException(status_code=404, detail="logo not found")

    logoid = get_symbol_logoid(sym, db)

    if isinstance(logoid, str) and is_valid_logoid(logoid):
        result = get_or_fetch_logo(logoid, db, fetcher=fetch_remote_logo)
        if result:
            content_type, data = result
            return _serve(data, content_type, request)

    # No mapping or failed fetch: cached neutral placeholder (200, not 404).
    data = placeholder_svg(sym).encode("utf-8")
    return _serve(data, "image/svg+xml", request)
