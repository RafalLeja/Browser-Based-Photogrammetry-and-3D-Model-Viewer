import re
import shutil
from collections import Counter
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse
from sqlalchemy import select, update

from app.api.deps import Curator, Db, OptionalUser, SettingsDep, client_ip
from app.api.serialize import API, object_out
from app.database.base import utcnow
from app.models import CollectionObject, Job
from app.schemas.object import OPEN_LICENSES, ObjectOut, ObjectPage, ObjectPatch, PhotoPose, TagCount, stored_record
from app.services.capture import strip_metadata
from app.services.files import is_sample, owned_folder, resolve
from app.services.photos import sniff

router = APIRouter(prefix="/objects", tags=["Objects"])

MAX_THUMBNAIL_BYTES = 3 * 1024 * 1024
WEBP = (b"RIFF", b"WEBP")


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


def matches(obj: CollectionObject, query: str) -> bool:
    # The record is searched too: staff look objects up by accession number, maker or material.
    haystack = " ".join([obj.title, obj.description, *(obj.tags or []), *(obj.record or {}).values()]).lower()
    return all(word in haystack for word in query.lower().split())


@router.get("", response_model=ObjectPage)
def list_objects(
    db: Db,
    user: OptionalUser,
    q: str = Query("", max_length=100),
    tag: str = Query("", max_length=32),
    sort: Literal["newest", "oldest", "title"] = "newest",
    status: Literal["ready", "processing", "failed", "all"] = "ready",
    page: int = Query(1, ge=1),
    page_size: int = Query(24, ge=1, le=60),
) -> ObjectPage:
    statement = select(CollectionObject)
    if user is None or status != "all":
        statement = statement.where(CollectionObject.status == ("ready" if user is None else status))
    order = {
        "newest": CollectionObject.created_at.desc(),
        "oldest": CollectionObject.created_at.asc(),
        "title": CollectionObject.title.asc(),
    }[sort]
    # shortcut: text and tag filters run in Python over the whole collection; fine for thousands of
    # objects, move to SQL full-text search when the collection outgrows that.
    objects = [
        obj
        for obj in db.scalars(statement.order_by(order, CollectionObject.id.desc()))
        if (not q or matches(obj, q)) and (not tag or tag.lower() in (obj.tags or []))
    ]
    start = (page - 1) * page_size
    return ObjectPage(
        items=[object_out(db, obj) for obj in objects[start : start + page_size]],
        total=len(objects),
        page=page,
        page_size=page_size,
    )


@router.get("/tags", response_model=list[TagCount])
def list_tags(db: Db) -> list[TagCount]:
    counts = Counter(
        tag for obj in db.scalars(select(CollectionObject).where(CollectionObject.status == "ready")) for tag in obj.tags
    )
    return [TagCount(tag=tag, count=count) for tag, count in counts.most_common()]


@router.get("/{object_id}", response_model=ObjectOut)
def get_object(object_id: int, db: Db, user: OptionalUser) -> ObjectOut:
    return object_out(db, get_visible(db, object_id, user))


@router.patch("/{object_id}", response_model=ObjectOut)
def update_object(object_id: int, body: ObjectPatch, db: Db, _: Curator) -> ObjectOut:
    obj = db.get(CollectionObject, object_id)
    if obj is None:
        raise HTTPException(status_code=404, detail="Object not found.")
    for field, value in body.model_dump(exclude_unset=True).items():
        if value is None and field in ("title", "description", "tags", "photos_public"):
            continue  # These are never empty: null means "leave as is".
        setattr(obj, field, stored_record(value) if field == "record" else value)
    obj.updated_at = utcnow()
    db.commit()
    return object_out(db, obj)


@router.delete("/{object_id}", status_code=204)
def delete_object(object_id: int, request: Request, db: Db, settings: SettingsDep, _: Curator) -> None:
    obj = db.get(CollectionObject, object_id)
    if obj is None:
        raise HTTPException(status_code=404, detail="Object not found.")
    # The jobs are deleted with the object (ON DELETE CASCADE), so their folders are collected first.
    # A running job notices that its row is gone at its next check and stops.
    folders = [settings.storage_dir / "models" / str(object_id)]
    for job in db.scalars(select(Job).where(Job.object_id == object_id)):
        folders.append(Path(job.input_path))
        if workspace := (job.options or {}).get("workspace"):
            folders.append(Path(workspace))
    db.delete(obj)
    db.commit()
    # Files go after the commit, so a failed delete never leaves an object without its files.
    for folder in folders:
        if owned_folder(settings, folder):
            shutil.rmtree(folder, ignore_errors=True)
    for image in (obj.thumbnail_path, obj.turntable_path):
        if image and not is_sample(image):
            resolve(settings, image).unlink(missing_ok=True)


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


@router.get("/{object_id}/download")
def download_model(object_id: int, request: Request, db: Db, user: OptionalUser, settings: SettingsDep) -> Response:
    """The model file as an attachment. Visitors may download only openly licensed models."""
    obj = get_visible(db, object_id, user)
    if user is None and obj.license not in OPEN_LICENSES:
        raise HTTPException(status_code=403, detail="The rights holder has not allowed downloads of this model.")
    if not obj.model_path:
        raise HTTPException(status_code=404, detail="This object has no model yet.")
    path = resolve(settings, obj.model_path)
    if not path.is_file():
        raise HTTPException(status_code=404, detail="The model file is missing.")
    slug = re.sub(r"[^a-z0-9]+", "-", obj.title.lower()).strip("-") or f"object-{obj.id}"
    return FileResponse(path, filename=f"{slug}{path.suffix}", media_type="application/octet-stream")


def with_photos(db: Db, object_id: int, user: OptionalUser) -> CollectionObject:
    obj = get_visible(db, object_id, user)
    if user is None and not obj.photos_public:
        raise HTTPException(status_code=403, detail="The photos of this object are shown to staff only.")
    return obj


@router.get("/{object_id}/photos", response_model=list[PhotoPose])
def list_photos(object_id: int, db: Db, user: OptionalUser) -> list[PhotoPose]:
    """Where each photo was taken, in the model's frame, so the viewer can show it in place."""
    obj = with_photos(db, object_id, user)
    poses = (obj.photos or {}).get("poses", [])
    return [PhotoPose(url=f"{API}/objects/{obj.id}/photos/{pose['name']}", **pose) for pose in poses]


@router.get("/{object_id}/photos/{name}")
def get_photo(object_id: int, name: str, request: Request, db: Db, user: OptionalUser, settings: SettingsDep) -> Response:
    """One photo, without its metadata: no GPS, and unrotated, as COLMAP saw it."""
    photos = with_photos(db, object_id, user).photos or {}
    folder = Path(photos.get("folder", ""))
    if name not in {pose["name"] for pose in photos.get("poses", [])} or not owned_folder(settings, folder):
        raise HTTPException(status_code=404, detail="No such photo.")
    path = folder / name
    if not path.is_file():
        raise HTTPException(status_code=404, detail="The photo file is missing.")
    stat = path.stat()
    headers = {"ETag": f'"{stat.st_mtime_ns:x}-{stat.st_size:x}"', "Cache-Control": "private, no-cache"}
    if request.headers.get("if-none-match") == headers["ETag"]:
        return Response(status_code=304, headers=headers)
    try:
        body = strip_metadata(path.read_bytes())
    except ValueError as error:
        raise HTTPException(status_code=404, detail="The photo cannot be read.") from error
    return Response(body, media_type="image/png" if path.suffix == ".png" else "image/jpeg", headers=headers)


@router.post("/{object_id}/visit", status_code=204)
def record_visit(object_id: int, request: Request, db: Db, user: OptionalUser) -> None:
    """Counts a visitor opening the object; the same visitor counts once per half hour, curators never."""
    obj = get_visible(db, object_id, user)
    if user is None and request.app.state.visit_limiter.allow(f"{client_ip(request)}:{obj.id}"):
        db.execute(update(CollectionObject).where(CollectionObject.id == obj.id).values(visits=CollectionObject.visits + 1))
        db.commit()


def stored_image(settings: SettingsDep, stored: str | None, what: str) -> Path:
    if not stored:
        raise HTTPException(status_code=404, detail=f"This object has no {what} yet.")
    path = resolve(settings, stored)
    if not path.is_file():
        raise HTTPException(status_code=404, detail=f"The {what} file is missing.")
    return path


async def save_image(request: Request, settings: SettingsDep, current: str | None, name: str, what: str) -> str:
    """Stores a PNG, JPEG or WebP body of at most 3 MB as thumbnails/<name>.<ext> and returns that path."""
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > MAX_THUMBNAIL_BYTES:
            raise HTTPException(status_code=413, detail=f"The {what} is larger than 3 MB.")
    extension = sniff(bytes(body[:16])) or (".webp" if body[:4] == WEBP[0] and body[8:12] == WEBP[1] else None)
    if extension is None:
        raise HTTPException(status_code=422, detail=f"The {what} must be a PNG, JPEG or WebP image.")
    relative = f"thumbnails/{name}{extension}"
    target = settings.storage_dir / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(body)
    if current and current != relative and not is_sample(current):
        resolve(settings, current).unlink(missing_ok=True)  # One in another format replaced it.
    return relative


@router.get("/{object_id}/thumbnail")
def get_thumbnail(object_id: int, request: Request, db: Db, user: OptionalUser, settings: SettingsDep) -> Response:
    obj = get_visible(db, object_id, user)
    return cached_file(request, stored_image(settings, obj.thumbnail_path, "thumbnail"))


@router.put("/{object_id}/thumbnail", response_model=ObjectOut)
async def put_thumbnail(object_id: int, request: Request, db: Db, settings: SettingsDep, _: Curator) -> ObjectOut:
    obj = db.get(CollectionObject, object_id)
    if obj is None:
        raise HTTPException(status_code=404, detail="Object not found.")
    obj.thumbnail_path = await save_image(request, settings, obj.thumbnail_path, str(object_id), "thumbnail")
    obj.updated_at = utcnow()
    db.commit()
    return object_out(db, obj)


@router.get("/{object_id}/turntable")
def get_turntable(object_id: int, request: Request, db: Db, user: OptionalUser, settings: SettingsDep) -> Response:
    """A strip of frames, side by side, that turn the model once around its up axis."""
    obj = get_visible(db, object_id, user)
    return cached_file(request, stored_image(settings, obj.turntable_path, "turntable"))


@router.put("/{object_id}/turntable", response_model=ObjectOut)
async def put_turntable(object_id: int, request: Request, db: Db, settings: SettingsDep, _: Curator) -> ObjectOut:
    obj = db.get(CollectionObject, object_id)
    if obj is None:
        raise HTTPException(status_code=404, detail="Object not found.")
    obj.turntable_path = await save_image(request, settings, obj.turntable_path, f"{object_id}-turntable", "turntable")
    obj.updated_at = utcnow()
    db.commit()
    return object_out(db, obj)
