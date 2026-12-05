from pathlib import Path

import numpy as np
import pycolmap
import pytest

from photogrammetry_lib import views


def ring(degrees: np.ndarray, radius: float = 2.0) -> tuple[np.ndarray, np.ndarray]:
    """Cameras on a circle around the origin, looking at it."""
    angles = np.radians(degrees)
    centres = np.column_stack([radius * np.cos(angles), radius * np.sin(angles), np.zeros_like(angles)])
    return centres, -centres / radius


def test_the_object_is_where_the_cameras_look() -> None:
    centres, directions = ring(np.arange(0, 360, 30))
    assert np.allclose(views.object_centre(centres + np.array([1, 2, 3]), directions), [1, 2, 3])
    parallel = np.tile([0.0, 0.0, 1.0], (5, 1))
    assert views.object_centre(np.random.default_rng(0).normal(size=(5, 3)), parallel) is None


def test_the_sharpest_of_frames_from_one_spot_is_kept() -> None:
    degrees = np.arange(0, 90, 0.7)  # a video: a frame every 0.7 degrees
    centres, directions = ring(degrees)
    sharpness = np.random.default_rng(1).uniform(1, 2, len(centres))
    sharpness[64] = 10  # the sharpest frame

    keep = views.select_views(centres, directions, sharpness)

    assert keep[64]
    assert 90 / (2 * views.SAME_VIEW) < keep.sum() < 90 / views.SAME_VIEW + 2
    kept = degrees[keep]
    for angle in kept:  # no two kept frames from one spot...
        assert np.all(np.abs(kept[kept != angle] - angle) >= views.SAME_VIEW)
    for i in np.flatnonzero(~keep):  # ...and every dropped one has a sharper twin
        assert any(abs(degrees[i] - degrees[j]) < views.SAME_VIEW and sharpness[j] > sharpness[i] for j in np.flatnonzero(keep))


def test_photos_all_around_or_from_further_away_are_all_kept() -> None:
    near, near_directions = ring(np.arange(0, 360, 15))
    far, far_directions = ring(np.arange(0, 360, 15), radius=4.0)  # the same directions, twice as far
    keep = views.select_views(np.vstack([near, far]), np.vstack([near_directions, far_directions]), np.ones(48))
    assert keep.all()


def test_the_crop_holds_the_outline_and_a_margin() -> None:
    mask = np.zeros((300, 400), bool)
    mask[100:150, 200:260] = True
    margin = round(views.MARGIN * 400)
    assert views.crop_box(mask) == (200 - margin, 100 - margin, 260 + margin, 150 + margin)
    mask[:, :5] = True  # an outline touching the edge is not cut off
    assert views.crop_box(mask)[0] == 0
    assert views.crop_box(np.zeros((30, 40), bool)) == (0, 0, 40, 30)


def two_photos_one_camera(sparse: Path) -> np.ndarray:
    """Two photos sharing a camera that both see one point; returns the point."""
    reconstruction = pycolmap.Reconstruction()
    camera = pycolmap.Camera(model="PINHOLE", width=400, height=300, params=[300, 300, 200, 150], camera_id=1)
    reconstruction.add_camera_with_trivial_rig(camera)
    point = np.array([0.1, -0.05, 2.0])
    for image_id, shift in ((1, 0.0), (2, 0.3)):
        pose = pycolmap.Rigid3d(pycolmap.Rotation3d(), np.array([shift, 0.0, 0.0]))
        pixel = camera.img_from_cam(pose * point)
        image = pycolmap.Image(name=f"p{image_id}.jpg", points2D=[pycolmap.Point2D(pixel)], camera_id=1, image_id=image_id)
        reconstruction.add_image_with_trivial_frame(image, pose)
    track = pycolmap.Track()
    track.add_element(1, 0)
    track.add_element(2, 0)
    reconstruction.add_point3D(point, track)
    sparse.mkdir(parents=True)
    reconstruction.write(str(sparse))
    return point


def test_cropping_gives_each_photo_its_own_camera_that_still_sees_the_point(tmp_path: Path) -> None:
    point = two_photos_one_camera(tmp_path / "sparse")
    before = pycolmap.Reconstruction(str(tmp_path / "sparse"))
    pixels = {image.name: image.project_point(point) for image in before.images.values()}

    views.rewrite_model(tmp_path / "sparse", {"p1.jpg": (150, 100, 350, 250), "p2.jpg": (0, 0, 400, 300)})

    after = pycolmap.Reconstruction(str(tmp_path / "sparse"))
    assert after.num_cameras() == 2  # no longer shared
    cropped = next(image for image in after.images.values() if image.name == "p1.jpg")
    assert (cropped.camera.width, cropped.camera.height) == (200, 150)
    assert np.allclose(cropped.project_point(point), pixels["p1.jpg"] - [150, 100])
    assert np.allclose(cropped.points2D[0].xy, pixels["p1.jpg"] - [150, 100])
    assert after.num_points3D() == 1
    assert sorted(p.name for p in (tmp_path / "sparse").iterdir()) == ["cameras.bin", "frames.bin", "images.bin", "points3D.bin", "rigs.bin"]


def test_a_dropped_photo_leaves_the_model_and_the_tracks(tmp_path: Path) -> None:
    two_photos_one_camera(tmp_path / "sparse")
    views.rewrite_model(tmp_path / "sparse", {"p2.jpg": (0, 0, 400, 300)})
    after = pycolmap.Reconstruction(str(tmp_path / "sparse"))
    assert [image.name for image in after.images.values()] == ["p2.jpg"]
    assert [len(p.track.elements) for p in after.points3D.values()] == [1]


def test_photos_outlines_and_settings_are_cropped_together(tmp_path: Path) -> None:
    dense = tmp_path / "dense"
    two_photos_one_camera(dense / "sparse")
    for folder in ("images", "masks", "alpha", "stereo"):
        (dense / folder).mkdir()
    mask = np.zeros((300, 400), np.uint8)
    mask[100:150, 200:260] = 255
    for name in ("p1.jpg", "p2.jpg"):
        pycolmap.Bitmap.from_array(np.full((300, 400, 3), 128, np.uint8)).write(str(dense / "images" / name))
        for folder in ("masks", "alpha"):
            pycolmap.Bitmap.from_array(mask).write(str(dense / folder / f"{name}.png"))

    share = views.crop_to_object(dense, dense / "masks", dense / "alpha", ["p1.jpg"])

    width, height = 60 + 2 * round(views.MARGIN * 400), 50 + 2 * round(views.MARGIN * 400)
    assert share == pytest.approx(width * height / (400 * 300))
    assert [p.name for p in (dense / "images").iterdir()] == ["p1.jpg"]
    for file in (dense / "images" / "p1.jpg", dense / "masks" / "p1.jpg.png", dense / "alpha" / "p1.jpg.png"):
        assert pycolmap.Bitmap.read(str(file), as_rgb=False).to_array().shape[:2] == (height, width)
    assert (dense / "stereo" / "patch-match.cfg").read_text() == f"p1.jpg\n__auto__, {views.SOURCES}\n"
    assert (dense / "stereo" / "fusion.cfg").read_text() == "p1.jpg\n"
    assert not list(dense.glob("*.cropped"))
