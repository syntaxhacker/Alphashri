"""Public logo serving endpoint (no auth: <img> cannot send bearer tokens)."""

from __future__ import annotations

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

router = APIRouter(prefix="/api/logos", tags=["logos"])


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
