import os
from pathlib import Path

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.models import Job
from tests.conftest import JPEG, PNG, photos, upload, zip_bytes


def test_upload_needs_a_curator(client: TestClient) -> None:
    response = client.post("/api/v1/uploads", data={"title": "Vase"}, files=photos(5))
    assert response.status_code == 401


def test_upload_queues_a_job_and_a_processing_object(curator: TestClient) -> None:
    body = upload(curator, real_height_mm="245", tags="Ceramic, vase,ceramic")
    assert body["job"]["status"] == "queued"
    assert body["job"]["photo_count"] == 5
    assert body["object"]["status"] == "processing"
    assert body["object"]["tags"] == ["ceramic", "vase"]
    with curator.app.state.sessionmaker() as db:
        job = db.get(Job, body["job"]["id"])
        assert job.options == {"real_height_mm": 245.0}
        assert len(list(Path(job.input_path).iterdir())) == 5


def test_too_few_photos_are_refused(curator: TestClient) -> None:
    response = curator.post("/api/v1/uploads", data={"title": "Vase"}, files=photos(2))
    assert response.status_code == 422
    assert "At least 3 photos" in response.json()["detail"]


def test_a_file_that_only_pretends_to_be_a_photo_is_refused(curator: TestClient) -> None:
    files = photos(3) + [("files", ("evil.jpg", b"<script>alert(1)</script>", "image/jpeg"))]
    response = curator.post("/api/v1/uploads", data={"title": "Vase"}, files=files)
    assert response.status_code == 422
    assert "evil.jpg" in response.json()["detail"]


def test_png_photos_are_accepted(curator: TestClient) -> None:
    response = curator.post("/api/v1/uploads", data={"title": "Vase"}, files=photos(3, PNG))
    assert response.status_code == 201


def test_oversized_photo_is_refused_and_nothing_is_kept(curator: TestClient, settings) -> None:  # noqa: ANN001
    big = JPEG + b"\x00" * settings.max_photo_bytes
    response = curator.post("/api/v1/uploads", data={"title": "Vase"}, files=photos(3) + photos(1, big))
    assert response.status_code == 413
    assert not any((settings.storage_dir / "uploads").iterdir())


def test_zip_entries_cannot_escape_the_upload_folder(curator: TestClient, settings, tmp_path) -> None:  # noqa: ANN001
    archive = zip_bytes(
        {
            "../../../escape.jpg": JPEG,
            "/abs/escape2.jpg": JPEG,
            "photos/a.jpg": JPEG,
            "__MACOSX/._a.jpg": b"junk",
            "README.txt": b"not a photo",
        }
    )
    response = curator.post(
        "/api/v1/uploads", data={"title": "Vase"}, files=[("files", ("set.zip", archive, "application/zip"))]
    )
    assert response.status_code == 201, response.text
    assert response.json()["job"]["photo_count"] == 3
    assert response.json()["skipped_files"] == 1
    assert not (tmp_path / "escape.jpg").exists()
    stored = [p for p in (settings.storage_dir / "uploads").rglob("*") if p.is_file()]
    assert sorted(p.name for p in stored) == ["0001.jpg", "0002.jpg", "0003.jpg"]


def test_a_damaged_zip_is_refused_and_nothing_is_kept(curator: TestClient, settings: Settings) -> None:
    archive = bytearray(zip_bytes({f"p{i}.jpg": JPEG + os.urandom(4096) for i in range(3)}))
    archive[400:440] = b"\xff" * 40  # a broken download: the first photo's bytes no longer match its checksum
    files = [("files", ("set.zip", bytes(archive), "application/zip"))]
    response = curator.post("/api/v1/uploads", data={"title": "Vase"}, files=files)
    assert response.status_code == 422
    assert "set.zip" in response.json()["detail"]
    assert not any((settings.storage_dir / "uploads").iterdir())
