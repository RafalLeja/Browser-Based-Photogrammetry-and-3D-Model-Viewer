"""The cameras and dates read from the photos' EXIF, and the photos shown in place."""

import struct
import zlib
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.models import Job
from app.services.capture import capture_summary, read_exif, strip_metadata
from app.worker.runner import JobContext, Worker
from tests.conftest import photos


def exif_jpeg(make: str, model: str, taken: str, order: str = "<") -> bytes:
    """A JPEG start with an EXIF block: IFD0 (make, model, pointer to the EXIF IFD) and the EXIF IFD (time taken)."""
    strings = [s.encode() + b"\0" for s in (make, model, taken)]
    ifd0_at, exif_at = 8, 8 + 2 + 3 * 12 + 4
    data_at = exif_at + 2 + 12 + 4
    offsets = [data_at, data_at + len(strings[0]), data_at + len(strings[0]) + len(strings[1])]

    def entry(tag: int, kind: int, n: int, value: int) -> bytes:
        return struct.pack(order + "HHII", tag, kind, n, value)

    tiff = (b"II*\0" if order == "<" else b"MM\0*") + struct.pack(order + "I", ifd0_at)
    tiff += struct.pack(order + "H", 3) + entry(0x010F, 2, len(strings[0]), offsets[0]) + entry(0x0110, 2, len(strings[1]), offsets[1])
    tiff += entry(0x8769, 4, 1, exif_at) + b"\0" * 4
    tiff += struct.pack(order + "H", 1) + entry(0x9003, 2, len(strings[2]), offsets[2]) + b"\0" * 4
    tiff += b"".join(strings)
    app1 = b"Exif\0\0" + tiff
    return b"\xff\xd8\xff\xe1" + struct.pack(">H", len(app1) + 2) + app1 + b"\xff\xda" + b"\0" * 64


def test_make_model_and_time_are_read_in_either_byte_order() -> None:
    for order in "<>":
        tags = read_exif(exif_jpeg("Canon", "Canon EOS 80D", "2026:11:20 10:31:02", order))
        assert tags[0x0110] == "Canon EOS 80D"
        assert tags[0x9003] == "2026:11:20 10:31:02"
    assert read_exif(b"\xff\xd8\xff\xe0" + b"\0" * 64) == {}
    assert read_exif(b"\x89PNG\r\n\x1a\n") == {}


def test_the_summary_counts_cameras_and_spans_the_dates(tmp_path: Path) -> None:
    files = [
        exif_jpeg("Canon", "Canon EOS 80D", "2026:11:20 10:31:02"),
        exif_jpeg("Canon", "Canon EOS 80D", "2026:11:20 09:02:44"),
        exif_jpeg("Apple", "iPhone 15", "2026:11:21 14:00:00"),
        b"\xff\xd8\xff\xe0" + b"\0" * 64,  # a frame from a video: no EXIF
    ]
    paths = []
    for i, data in enumerate(files):
        (path := tmp_path / f"{i:04d}.jpg").write_bytes(data)
        paths.append(path)
    assert capture_summary(paths) == {
        "photos": 4,
        "devices": [{"name": "Canon EOS 80D", "photos": 2}, {"name": "Apple iPhone 15", "photos": 1}],
        "first": "2026-11-20T09:02:44",
        "last": "2026-11-21T14:00:00",
    }
    assert capture_summary(paths[3:]) is None


def test_a_published_object_shows_how_it_was_captured(curator: TestClient, worker: Worker) -> None:
    files = photos(5, exif_jpeg("Nikon", "Z 6II", "2026:12:01 08:00:00"))  # strings over 4 bytes: the helper stores all at offsets
    body = curator.post("/api/v1/uploads", files=files, data={"title": "Captured"}).json()
    worker.run_once()
    capture = curator.get(f"/api/v1/objects/{body['object']['id']}").json()["capture"]
    assert capture["devices"] == [{"name": "Nikon Z 6II", "photos": 5}]
    assert capture["first"] == capture["last"] == "2026-12-01T08:00:00"


def png_chunk(kind: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def test_metadata_is_stripped_and_the_picture_kept() -> None:
    jfif = b"\xff\xe0\x00\x10JFIF\0" + b"\0" * 9
    jpeg = exif_jpeg("Apple", "iPhone 15", "2026:11:21 14:00:00")
    jpeg = jpeg[:2] + jfif + jpeg[2:].replace(b"\xff\xda", b"\xff\xfe\x00\x06note\xff\xda")  # and a comment
    clean = strip_metadata(jpeg)
    assert clean == b"\xff\xd8" + jfif + b"\xff\xda" + b"\0" * 64
    png = b"\x89PNG\r\n\x1a\n" + png_chunk(b"IHDR", b"\0" * 13) + png_chunk(b"eXIf", b"MM\0*") + png_chunk(b"IEND", b"")
    assert strip_metadata(png) == b"\x89PNG\r\n\x1a\n" + png_chunk(b"IHDR", b"\0" * 13) + png_chunk(b"IEND", b"")
    with pytest.raises(ValueError, match="broken JPEG"):
        strip_metadata(b"\xff\xd8\xff\xe1\x00\x10")  # cut off before the picture


def test_photos_are_shown_in_place_to_staff_and_to_visitors_only_when_allowed(curator: TestClient, settings: Settings) -> None:
    body = curator.post("/api/v1/uploads", files=photos(5, exif_jpeg("Nikon", "Z 6II", "2026:12:01 08:00:00")), data={"title": "Posed"}).json()
    object_id = body["object"]["id"]
    pose = {"name": "0002.jpg", "position": [0.0, 1.0, 2.0], "rotation": [1, 0, 0, 0, 1, 0, 0, 0, 1], "fov": 50.0, "aspect": 1.5}
    with curator.app.state.sessionmaker() as db:
        ctx = JobContext(curator.app.state.sessionmaker, settings, db.get(Job, body["job"]["id"]))
    ctx.publish(f"samples:{settings.demo_model}", is_demo=False, manifest={"photos": [pose]})
    obj = curator.get(f"/api/v1/objects/{object_id}").json()
    assert (obj["photo_count"], obj["photos_public"]) == (1, False)

    (listed,) = curator.get(f"/api/v1/objects/{object_id}/photos").json()
    assert listed == {**pose, "url": f"/api/v1/objects/{object_id}/photos/0002.jpg"}
    photo = curator.get(listed["url"])
    assert photo.headers["content-type"] == "image/jpeg"
    assert photo.content.startswith(b"\xff\xd8")
    assert b"Exif" not in photo.content
    assert b"Nikon" not in photo.content
    for other in ("0001.jpg", "..%2F..%2Fvitrine.db"):  # a photo without a pose, or outside the upload
        assert curator.get(f"/api/v1/objects/{object_id}/photos/{other}").status_code == 404

    visitor = TestClient(curator.app)
    assert visitor.get(f"/api/v1/objects/{object_id}/photos").status_code == 403
    assert visitor.get(listed["url"]).status_code == 403
    assert curator.patch(f"/api/v1/objects/{object_id}", json={"photos_public": True}).json()["photos_public"] is True
    assert visitor.get(listed["url"]).status_code == 200
    assert curator.patch(f"/api/v1/objects/{object_id}", json={"photos_public": None}).json()["photos_public"] is True
