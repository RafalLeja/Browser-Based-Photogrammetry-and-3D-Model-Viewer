import json
from pathlib import Path

import pycolmap
import pytest

from photogrammetry_lib import photogrammetry, storage


def test_a_run_stopped_right_after_placing_the_cameras_resumes(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # The cameras were saved but the run stopped before the next step: a retry must pick them up,
    # not fail with "No sparse reconstruction available" on every attempt.
    monkeypatch.setattr(storage, "STORAGE_DIR", tmp_path / "workspaces")
    monkeypatch.setattr(photogrammetry, "dense_backend", lambda: "pycolmap")
    photos = tmp_path / "photos"
    photos.mkdir()
    (photos / "a.jpg").write_bytes(b"photo")
    workspace = storage.get_output_directory(photos)
    (workspace / "sparse").mkdir()
    pycolmap.Reconstruction().write(str(workspace / "sparse"))
    status = {"step": "SPARSE_RECONSTRUCTION", "times": {}, "version": photogrammetry.PIPELINE_VERSION}
    (workspace / "status.json").write_text(json.dumps(status))

    model = photogrammetry.PhotogrammetryModel(photos, tmp_path / "raw.ply")
    model.export_sparse_model()  # the step that comes next
    assert (tmp_path / "raw.ply").is_file()
