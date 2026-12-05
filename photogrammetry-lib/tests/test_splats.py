import gzip
import json
import struct
from pathlib import Path

import numpy as np
import pycolmap
import pytest

from photogrammetry_lib import splats
from photogrammetry_lib.splats import PLY_FLIP, eulers, spz_count, transform_actions, write_png


def rotation_from(ex: float, ey: float, ez: float) -> np.ndarray:
    """splat-transform's --rotate: Rz @ Ry @ Rx, in degrees."""
    x, y, z = np.radians([ex, ey, ez])
    rx = np.array([[1, 0, 0], [0, np.cos(x), -np.sin(x)], [0, np.sin(x), np.cos(x)]])
    ry = np.array([[np.cos(y), 0, np.sin(y)], [0, 1, 0], [-np.sin(y), 0, np.cos(y)]])
    rz = np.array([[np.cos(z), -np.sin(z), 0], [np.sin(z), np.cos(z), 0], [0, 0, 1]])
    return rz @ ry @ rx


def test_euler_angles_rebuild_the_rotation() -> None:
    q, _ = np.linalg.qr(np.random.default_rng(3).normal(size=(3, 3)))
    rotation = q * np.sign(np.linalg.det(q))
    np.testing.assert_allclose(rotation_from(*eulers(rotation)), rotation, atol=1e-9)


def test_the_actions_move_and_crop_in_splat_transforms_frame() -> None:
    frame = {"rotation": np.eye(3).tolist(), "scale": 2.0, "translation": [1.0, 2.0, 3.0]}
    actions = transform_actions(frame, [[-1.0, 0.0, -1.0], [1.0, 2.0, 1.0]])
    values = dict(zip(actions[1::2], actions[2::2], strict=False))
    assert values["-s"] == "2"
    assert values["-t"] == "-1,-2,3"  # x and y turned half a turn, as splat-transform reads a PLY
    assert values["-B"] == "-1.1,-2.1,-1.1,1.1,0.1,1.1"  # the box with a 5 % margin, also turned
    assert values["-V"] == "opacity,gt,0.05"
    np.testing.assert_allclose(PLY_FLIP @ PLY_FLIP, np.eye(3))


def test_png_with_transparency_is_readable(tmp_path: Path) -> None:
    pixels = np.zeros((4, 6, 4), np.uint8)
    pixels[..., 0], pixels[..., 3] = 200, 128
    write_png(tmp_path / "a.png", pixels)
    rgb = pycolmap.Bitmap.read(str(tmp_path / "a.png"), as_rgb=True).to_array()
    assert rgb.shape[:2] == (4, 6)
    assert rgb[0, 0, 0] == 200


def test_the_splat_count_comes_from_the_spz_header(tmp_path: Path) -> None:
    with gzip.open(tmp_path / "v3.spz", "wb") as spz:  # up to version 3 the whole file is gzipped
        spz.write(struct.pack("<IIIBBBB", 0x5053474E, 3, 1234, 3, 12, 0, 0) + bytes(100))
    (tmp_path / "v4.spz").write_bytes(struct.pack("<IIIBBBB", 0x5053474E, 4, 5678, 3, 12, 0, 6) + bytes(100))
    assert spz_count(tmp_path / "v3.spz") == 1234
    assert spz_count(tmp_path / "v4.spz") == 5678


@pytest.mark.parametrize(("dense", "steps"), [(True, 5_000), (False, 15_000)])
def test_brush_starts_from_the_dense_cloud_when_there_is_one(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, dense: bool, steps: int) -> None:
    workspace = tmp_path / "dense"
    workspace.mkdir()
    if dense:
        (workspace / "fused.ply").write_bytes(b"ply")
    (tmp_path / "manifest.json").write_text(json.dumps({"frame": {}, "bounds": []}))
    trained = {}

    def fake_train(_program, dataset: Path, _out, total: int, _resolution) -> Path:
        trained.update(init=(dataset / "init.ply").is_file(), steps=total)
        return tmp_path / "splats.ply"

    monkeypatch.delenv("SPLAT_STEPS", raising=False)
    monkeypatch.setattr(splats, "brush_program", lambda: "brush")
    monkeypatch.setattr(splats, "train", fake_train)
    monkeypatch.setattr(splats, "transform_actions", lambda frame, bounds: [])
    monkeypatch.setattr(splats.subprocess, "run", lambda command, check: Path(command[-1]).write_bytes(b""))
    monkeypatch.setattr(splats, "spz_count", lambda path: 0)

    splats.main([str(workspace), str(tmp_path / "manifest.json"), str(tmp_path / "out.spz"), "--splat-transform", "cli.mjs"])

    assert trained == {"init": dense, "steps": steps}
