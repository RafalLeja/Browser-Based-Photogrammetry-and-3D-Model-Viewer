from pathlib import Path

import numpy as np
import pycolmap
import pytest

from photogrammetry_lib.depth import (
    complete_depth_maps,
    depth_map,
    fit_inverse_depth,
    follow,
    normal_map,
    read_map,
    write_map,
)


def test_the_fit_finds_scale_and_shift_despite_outliers() -> None:
    rng = np.random.default_rng(0)
    disparity = rng.uniform(1, 5, 200)
    inverse_depth = 0.3 * disparity + 0.1 + rng.normal(0, 0.002, 200)
    inverse_depth[:30] = rng.uniform(0, 3, 30)  # points on things that moved, or bad matches

    scale, shift = fit_inverse_depth(disparity, inverse_depth)

    assert scale == pytest.approx(0.3, abs=0.01)
    assert shift == pytest.approx(0.1, abs=0.02)


def test_no_fit_from_too_few_points_or_an_upside_down_one() -> None:
    assert fit_inverse_depth(np.ones(5), np.ones(5)) is None
    disparity = np.linspace(1, 5, 100)
    assert fit_inverse_depth(disparity, 2 - 0.3 * disparity) is None  # nearer would mean farther


def test_depth_is_unknown_at_edges_and_outside_the_range() -> None:
    disparity = np.full((20, 20), 2.0)
    disparity[:, 10:] = 1.0  # the object's edge: half the inverse depth, twice as far
    depth = depth_map(disparity, 1.0, 0.0, near=0.1, far=10)
    assert depth[5, 2] == pytest.approx(0.5)
    assert depth[5, 17] == pytest.approx(1.0)
    assert (depth[:, 9:11] == 0).all()  # the jump between them is dropped, not smeared
    assert (depth_map(disparity, 1.0, 0.0, near=0.1, far=0.8)[:, 12:] == 0).all()  # beyond far


def test_maps_are_written_as_colmap_reads_them(tmp_path: Path) -> None:
    normals = np.zeros((4, 6, 3), np.float32)
    normals[..., 2] = -1  # every pixel faces the camera
    write_map(tmp_path / "n.bin", normals)
    read = pycolmap.NormalMap()
    read.read(tmp_path / "n.bin")
    # COLMAP colours a normal (0, 0, -1) as (127, 127, 255) at every pixel; scrambled planes do not.
    colours = read.to_bitmap().to_array().reshape(4, 6, -1)[..., :3]
    assert (colours == colours[0, 0]).all()
    assert colours[0, 0, 2] == 255

    depth = np.arange(24, dtype=np.float32).reshape(4, 6) + 1
    write_map(tmp_path / "d.bin", depth)
    read = pycolmap.DepthMap()
    read.read(tmp_path / "d.bin")
    assert (read.width, read.height) == (6, 4)
    np.testing.assert_array_equal(read.to_array(), depth)


def test_maps_read_back_as_written(tmp_path: Path) -> None:
    depth = np.random.default_rng(0).uniform(1, 2, (4, 6)).astype(np.float32)
    normals = np.random.default_rng(1).normal(size=(4, 6, 3)).astype(np.float32)
    write_map(tmp_path / "d.bin", depth)
    write_map(tmp_path / "n.bin", normals)
    np.testing.assert_array_equal(read_map(tmp_path / "d.bin"), depth)
    np.testing.assert_array_equal(read_map(tmp_path / "n.bin"), normals)


def test_the_fill_follows_the_measured_depth_where_the_estimate_drifts() -> None:
    truth = np.tile(np.linspace(0.4, 0.6, 100, dtype=np.float32), (50, 1))  # inverse depth
    drifting = truth * np.linspace(0.9, 1.1, 100, dtype=np.float32)  # the estimate's slow drift
    known = np.ones(truth.shape, bool)
    known[:, 40:60] = False  # the hole patch match left

    followed = follow(drifting, truth, known)

    hole = ~known
    assert np.abs(followed - truth)[hole].max() < 0.05 * np.abs(drifting - truth)[hole].max()


def test_small_holes_on_the_object_are_filled_with_fitted_depth(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from photogrammetry_lib import vision

    dense = tmp_path / "dense"
    reconstruction = pycolmap.Reconstruction()
    camera = pycolmap.Camera(model="PINHOLE", width=80, height=60, params=[80, 80, 40, 30], camera_id=1)
    reconstruction.add_camera_with_trivial_rig(camera)
    image = pycolmap.Image(name="p.jpg", points2D=[], camera_id=1, image_id=1)
    reconstruction.add_image_with_trivial_frame(image, pycolmap.Rigid3d())
    (dense / "sparse").mkdir(parents=True)
    reconstruction.write(str(dense / "sparse"))
    (dense / "images").mkdir()
    pycolmap.Bitmap.from_array(np.full((60, 80, 3), 100, np.uint8)).write(str(dense / "images" / "p.jpg"))
    truth = np.tile(np.linspace(2.0, 2.5, 80, dtype=np.float32), (60, 1))  # a wall turned a little
    measured = truth.copy()
    measured[10:50, 20:22] = 0  # a crack in the measured depth
    measured[20:44, 44:68] = 0  # a wide plain patch: too far from measured depth to fill
    for folder in ("depth_maps", "normal_maps"):
        (dense / "stereo" / folder).mkdir(parents=True)
    write_map(dense / "stereo" / "depth_maps" / "p.jpg.geometric.bin", measured)
    write_map(dense / "stereo" / "normal_maps" / "p.jpg.geometric.bin", normal_map(measured, camera.calibration_matrix()))
    monkeypatch.setattr(vision, "session", lambda model: object())
    monkeypatch.setattr(vision, "relative_depth", lambda net, rgb: 3 / truth + 1)  # right up to scale and shift

    assert 0.1 < complete_depth_maps(dense) < 0.5

    depth = read_map(dense / "stereo" / "depth_maps" / "p.jpg.geometric.bin")
    np.testing.assert_allclose(depth[10:50, 20:22], truth[10:50, 20:22], rtol=1e-3)
    assert (depth[24:40, 48:64] == 0).all()  # the middle of the patch stays unmeasured
    normals = read_map(dense / "stereo" / "normal_maps" / "p.jpg.geometric.bin")
    assert (normals[10:50, 20:22, 2] < -0.9).all()  # facing the camera


def test_normals_of_a_wall_facing_the_camera_point_back_at_it() -> None:
    calibration = np.array([[100.0, 0, 50], [0, 100.0, 40], [0, 0, 1]])
    normals = normal_map(np.full((80, 100), 3.0, np.float32), calibration)
    np.testing.assert_allclose(normals[40, 50], [0, 0, -1], atol=1e-6)
    assert normals.shape == (80, 100, 3)
