from pathlib import Path

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import FileResponse

from app.api.deps import Db, OptionalUser, SettingsDep
from app.api.serialize import object_out
from app.models import CollectionObject
from app.schemas.object import ObjectOut
from app.services.files import resolve

router = APIRouter(prefix="/objects", tags=["Objects"])


def get_visible(db: Db, object_id: int, user: OptionalUser) -> CollectionObject:
    obj = db.get(CollectionObject, object_id)
    # Visitors only see published objects; a draft is reported as missing, not as forbidden.
    if obj is None or (user is None and obj.status != "ready"):
        raise HTTPException(status_code=404, detail="Object not found.")
    return obj


def cached_file(request: Request, path: Path, media_type: str | None = None) -> Response:
    """Serves a file with an ETag; a browser that already has this version gets 304 and no body.

    "no-cache" means "check first", so a replaced model or cover is never shown stale.
    """
    stat = path.stat()
    etag = f'"{stat.st_mtime_ns:x}-{stat.st_size:x}"'
    headers = {"ETag": etag, "Cache-Control": "public, no-cache"}
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers=headers)
    return FileResponse(path, media_type=media_type, headers=headers)


@router.get("/{object_id}", response_model=ObjectOut)
def get_object(object_id: int, db: Db, user: OptionalUser) -> ObjectOut:
    return object_out(db, get_visible(db, object_id, user))


@router.get("/{object_id}/model")
def get_model(object_id: int, request: Request, db: Db, user: OptionalUser, settings: SettingsDep) -> Response:
    obj = get_visible(db, object_id, user)
    if not obj.model_path:
        raise HTTPException(status_code=404, detail="This object has no model yet.")
    path = resolve(settings, obj.model_path)
    if not path.is_file():
        raise HTTPException(status_code=404, detail="The model file is missing.")
    media = "model/gltf-binary" if path.suffix == ".glb" else "application/octet-stream"
    return cached_file(request, path, media)


@router.get("/{object_id}/splats")
def get_splats(object_id: int, request: Request, db: Db, user: OptionalUser, settings: SettingsDep) -> Response:
    """The photoreal view's Gaussian splats (SPZ), when the scan has them."""
    obj = get_visible(db, object_id, user)
    path = resolve(settings, obj.splat_path) if obj.splat_path else None
    if path is None or not path.is_file():
        raise HTTPException(status_code=404, detail="This object has no photoreal view.")
    return cached_file(request, path, "application/octet-stream")
