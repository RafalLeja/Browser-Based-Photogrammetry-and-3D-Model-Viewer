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


@pytest.mark.parametrize("backend", ["colmap.exe", None])
def test_features_are_found_and_matched_for_wide_angles(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, backend: str | None
) -> None:
    # 19 photos of a speaker taken 20-40 degrees apart: plain SIFT placed 13 of them, while
    # affine-covariant SIFT with domain size pooling plus guided matching placed all 19.
    monkeypatch.setattr(storage, "STORAGE_DIR", tmp_path / "workspaces")
    monkeypatch.setattr(photogrammetry, "dense_backend", lambda: backend)
    monkeypatch.setattr(photogrammetry, "write_still_camera_masks", lambda *_: 0)
    monkeypatch.setattr(photogrammetry, "read_cameras", lambda _: {"a.jpg": (8, 8, None), "b.jpg": (8, 8, None)})
    calls: list[tuple] = []
    monkeypatch.setattr(photogrammetry.PhotogrammetryModel, "run_program", lambda _, *args: calls.append(args))
    monkeypatch.setattr(pycolmap, "extract_features", lambda **kwargs: calls.append(("extract", kwargs)))
    monkeypatch.setattr(pycolmap, "match_exhaustive", lambda **kwargs: calls.append(("match", kwargs)))
    photos = tmp_path / "photos"
    photos.mkdir()
    (photos / "a.jpg").write_bytes(b"photo")

    model = photogrammetry.PhotogrammetryModel(photos, tmp_path / "raw.ply")
    model.extract_features()
    model.feature_matching()

    extract, match = calls
    if backend:  # COLMAP's own program: its GPU SIFT has neither option, so the CPU extracts
        for flag, value in (
            ("--SiftExtraction.estimate_affine_shape", "1"),
            ("--SiftExtraction.domain_size_pooling", "1"),
            ("--FeatureExtraction.use_gpu", "0"),
        ):
            assert extract[extract.index(flag) + 1] == value
        assert match[match.index("--FeatureMatching.guided_matching") + 1] == "1"
    else:
        sift = extract[1]["extraction_options"].sift
        assert sift.estimate_affine_shape
        assert sift.domain_size_pooling
        assert match[1]["matching_options"].guided_matching
