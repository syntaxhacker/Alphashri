"""Public logo serving endpoint (no auth: <img> cannot send bearer tokens)."""

from __future__ import annotations

import re
from typing import Literal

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

from api.rate_limit import TokenBucketLimiter
from db.database import get_db

router = APIRouter(prefix="/api/logos", tags=["logos"])

# Public endpoint (an <img> cannot send a bearer token): bound request floods
# per client IP. Generous for a logo-heavy page, tight enough that distinct
# logoids cannot be hammered into an unbounded number of outbound fetches.
LOGO_RATE_CAPACITY = 300
LOGO_RATE_WINDOW_SEC = 60.0
logo_limiter = TokenBucketLimiter(LOGO_RATE_CAPACITY, LOGO_RATE_WINDOW_SEC)

_RATE_LIMITED = {
    "code": "rate_limited",
    "message": "Too many logo requests. Retry shortly.",
}


def _client_key(request: Request) -> str:
    client = request.client
    return client.host if client is not None and client.host else "unknown"


def _enforce_logo_rate_limit(request: Request) -> None:
    allowed, retry_after = logo_limiter.check(_client_key(request))
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail=_RATE_LIMITED,
            headers={"Retry-After": str(retry_after)},
        )

_SYMBOL_RE = re.compile(r"^[A-Za-z0-9.&\-]+$")
CacheMode = Literal["immutable", "short"]

_CACHE_CONTROL: dict[str, str] = {
    "immutable": "public, max-age=2592000, immutable",
    # A generated placeholder can become a real logo after a mapping backfill;
    # never let a browser pin it for the immutable window.
    "short": "private, max-age=60, must-revalidate",
}


def _normalize_symbol(symbol: str) -> str:
    return (symbol or "").strip().upper()


def _image_content_type(value: str | None) -> str:
    if isinstance(value, str) and value.lower().startswith("image/"):
        return value
    return "image/svg+xml"


def _is_placeholder(data: bytes, subject: str) -> bool:
    return data == placeholder_svg(subject).encode("utf-8")


def _serve(data: bytes, content_type: str | None, request: Request, *,
           cache: CacheMode = "immutable") -> Response:
    media_type = _image_content_type(content_type)
    headers = {
        "Cache-Control": _CACHE_CONTROL[cache],
        "X-Content-Type-Options": "nosniff",
    }
    etag = logo_store.etag_for(data)
    headers["ETag"] = etag
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers=headers)
    return Response(content=data, media_type=media_type, headers=headers)


@router.get("/{logoid}.svg")
def get_logo(
    logoid: str,
    request: Request,
    _rate: None = Depends(_enforce_logo_rate_limit),
    db: Session = Depends(get_db),
):
    if not is_valid_logoid(logoid):
        raise HTTPException(status_code=404, detail="logo not found")

    result = get_or_fetch_logo(logoid, db, fetcher=fetch_remote_logo)
    if not result:
        raise HTTPException(status_code=404, detail="logo not found")

    content_type, data = result
    cache: CacheMode = "short" if _is_placeholder(data, logoid) else "immutable"
    return _serve(data, content_type, request, cache=cache)


@router.get("/symbol/{symbol}.svg")
def get_symbol_logo(
    symbol: str,
    request: Request,
    _rate: None = Depends(_enforce_logo_rate_limit),
    db: Session = Depends(get_db),
):
    sym = _normalize_symbol(symbol)
    if not sym or not _SYMBOL_RE.fullmatch(sym):
        raise HTTPException(status_code=404, detail="logo not found")

    logoid = get_symbol_logoid(sym, db)

    if isinstance(logoid, str) and is_valid_logoid(logoid):
        result = get_or_fetch_logo(logoid, db, fetcher=fetch_remote_logo)
        if result:
            content_type, data = result
            cache: CacheMode = "short" if _is_placeholder(data, logoid) else "immutable"
            return _serve(data, content_type, request, cache=cache)

    # No mapping or failed fetch: cached neutral placeholder (200, not 404).
    data = placeholder_svg(sym).encode("utf-8")
    return _serve(data, "image/svg+xml", request, cache="short")
