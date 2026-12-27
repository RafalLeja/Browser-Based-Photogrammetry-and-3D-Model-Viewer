import os


# Before any backend import: the tests create and empty their own database, never the real one.
os.environ["DB_NAME"] = "photogrammetry_test"

from pathlib import Path
from typing import ClassVar

import backend.main as main
import pytest
from backend.database import ModelDB, SessionLocal, UserDB
from fastapi.testclient import TestClient

from photogrammetry_lib.photogrammetry import PhotogrammetryStep


class FakeModel:
    """Stands in for the photogrammetry pipeline, which needs COLMAP and minutes per run."""

    seen: ClassVar[list[str]] = []

    def __init__(self, image_path: Path, output_file: Path):
        FakeModel.seen = sorted(p.name for p in Path(image_path).iterdir())
        self.output_file = Path(output_file)
        self.step = PhotogrammetryStep.INIT
        self.steps = {PhotogrammetryStep.LOADING: lambda: None}

    def save_status(self) -> None:
        pass

    def export_model(self) -> None:
        self.output_file.write_bytes(b"glTF")


def empty_tables() -> None:
    db = SessionLocal()
    try:
        db.query(ModelDB).delete()
        db.query(UserDB).delete()
        db.commit()
    finally:
        db.close()


@pytest.fixture
def fake_model():
    FakeModel.seen = []
    return FakeModel


@pytest.fixture
def client(tmp_path, monkeypatch, fake_model):
    models_dir = tmp_path / "models"
    thumbnails_dir = tmp_path / "thumbnails"
    models_dir.mkdir()
    thumbnails_dir.mkdir()
    monkeypatch.setattr(main, "MODELS_DIR", models_dir)
    monkeypatch.setattr(main, "THUMBNAILS_DIR", thumbnails_dir)
    monkeypatch.setattr(main, "PhotogrammetryModel", fake_model)
    main.SESSIONS.clear()
    empty_tables()
    yield TestClient(main.app)
    empty_tables()
