"""Chart-pattern reference-image API.

Router prefix ``/api/chart-patterns`` (shared with ``api.chart_patterns``).

Read endpoints (``GET /images``, ``GET /image/{pattern_id}``) are public, like
the other read-only chart-pattern endpoints. Mutations are admin-only.

Storage: ``experiments/data/pattern_images/<pattern_id>.<ext>`` — the file is
always named from the *validated* pattern id and a whitelisted extension, never
from the client-supplied filename.
"""
from __future__ import annotations

from __future__ import annotations

import asyncio
from pathlib import Path

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import FileResponse

_PATTERN_CATALOG = None


def _pattern_catalog():
    global _PATTERN_CATALOG
    if _PATTERN_CATALOG is None:
        from chart_patterns.detectors.common import PATTERN_CATALOG as _pc

        _PATTERN_CATALOG = _pc
    return _PATTERN_CATALOG


def __getattr__(name: str):
    if name == "PATTERN_CATALOG":
        value = _pattern_catalog()
        globals()[name] = value
        return value
    if name == "MAX_LISTED_IMAGES":
        value = len(_pattern_catalog()) + 64
        globals()[name] = value
        return value
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


router = APIRouter(prefix="/api/chart-patterns", tags=["chart-patterns"])


# Public serve URL for a pattern image (mirrors PatternImage.to_dict()).
IMAGE_URL = "/api/chart-patterns/image/{pattern_id}"

STORAGE_DIR = Path(__file__).resolve().parent.parent / "experiments" / "data" / "pattern_images"

# Accepted upload content-types -> canonical file extension. The extension is
# derived from the declared content-type, not the client filename.
# NOTE: SVG is deliberately excluded — reference images are raster-only, and
# serving user-supplied SVG inline would allow stored script execution (XSS).
CONTENT_TYPE_EXT = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/webp": "webp",
}

MAX_IMAGE_BYTES = 2 * 1024 * 1024


from api.auth import get_current_user


def _require_admin(user = Depends(get_current_user)):
    """Allow only admin users through; 403 for everyone else."""
    if not getattr(user, "is_admin", False):
        raise HTTPException(status_code=403, detail="Admin access required")
    return user


def _storage_path(filename: str) -> Path:
    return STORAGE_DIR / filename


from db.database import get_db


def _get_row(db, pattern_id: str):
    from db.models.chart_patterns import PatternImage

    return db.query(PatternImage).filter(PatternImage.pattern_id == pattern_id).first()


#: One row per catalog pattern is the API-enforced maximum (uploads validate the
#: id); the slack keeps rows written outside the API visible. This is a hard
#: safety bound so a corrupted/legacy table can never serialize unbounded.
# MAX_LISTED_IMAGES is resolved lazily via module ``__getattr__``.


def _list_images_sync(db) -> dict:
    from db.models.chart_patterns import PatternImage

    rows = (
        db.query(PatternImage.pattern_id)
        .order_by(PatternImage.pattern_id)
        .limit(len(_pattern_catalog()) + 64)
        .all()
    )
    return {"images": {row.pattern_id: IMAGE_URL.format(pattern_id=row.pattern_id) for row in rows}}


@router.get("/images")
async def list_images(db: Session = Depends(get_db)):
    """Map of pattern_id -> public image URL for every uploaded image."""
    return await asyncio.to_thread(_list_images_sync, db)


@router.get("/image/{pattern_id}")
async def get_image(pattern_id: str, db: Session = Depends(get_db)):
    """Serve the stored image bytes, or 404 when none is uploaded."""
    row = _get_row(db, pattern_id)
    if row is None:
        raise HTTPException(status_code=404, detail="image not found")
    path = _storage_path(row.filename)
    if not path.exists():
        raise HTTPException(status_code=404, detail="image file missing")
    safe_name = str(row.filename).replace('"', "_").replace("\n", "_")
    return FileResponse(
        str(path),
        media_type=row.content_type,
        headers={
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": f'inline; filename="{safe_name}"',
        },
    )


def _upload_image_sync(
    *,
    db: Session,
    user: User,
    pattern_id: str,
    filename: str,
    content_type: str,
    content: bytes,
) -> dict:
    try:
        STORAGE_DIR.mkdir(parents=True, exist_ok=True)
    except OSError as exc:  # pragma: no cover - disk failure
        raise HTTPException(status_code=500, detail=f"could not create storage dir: {exc}")

    row = _get_row(db, pattern_id)
    if row is not None and row.filename != filename:
        # Replacing with a different extension: drop the stale file.
        try:
            _storage_path(row.filename).unlink()
        except FileNotFoundError:
            pass

    _storage_path(filename).write_bytes(content)

    if row is None:
        from db.models.chart_patterns import PatternImage

        row = PatternImage(pattern_id=pattern_id)
        db.add(row)
    row.filename = filename
    row.content_type = content_type
    row.size = len(content)
    row.updated_by = getattr(user, "id", None)
    db.commit()
    db.refresh(row)
    return row.to_dict()


@router.put("/image/{pattern_id}")
async def upload_image(
    pattern_id: str,
    file: UploadFile = File(...),
    user: User = Depends(_require_admin),
    db: Session = Depends(get_db),
):
    """Create or replace the reference image for a known chart pattern."""
    if pattern_id not in _pattern_catalog():
        raise HTTPException(status_code=404, detail="unknown chart pattern")

    content_type = (file.content_type or "").lower()
    if content_type not in CONTENT_TYPE_EXT:
        raise HTTPException(status_code=415, detail="unsupported image type")

    content = await file.read()
    if len(content) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="image exceeds 2 MB limit")

    ext = CONTENT_TYPE_EXT[content_type]
    filename = f"{pattern_id}.{ext}"
    return await asyncio.to_thread(
        _upload_image_sync,
        db=db,
        user=user,
        pattern_id=pattern_id,
        filename=filename,
        content_type=content_type,
        content=content,
    )


def _delete_image_sync(db: Session, pattern_id: str) -> dict:
    row = _get_row(db, pattern_id)
    if row is None:
        raise HTTPException(status_code=404, detail="image not found")

    try:
        _storage_path(row.filename).unlink()
    except FileNotFoundError:
        pass

    db.delete(row)
    db.commit()
    return {"status": "ok", "pattern_id": pattern_id}


@router.delete("/image/{pattern_id}")
async def delete_image(
    pattern_id: str,
    user: User = Depends(_require_admin),
    db: Session = Depends(get_db),
):
    """Delete the stored image + row; 404 when nothing is stored."""
    return await asyncio.to_thread(_delete_image_sync, db, pattern_id)
