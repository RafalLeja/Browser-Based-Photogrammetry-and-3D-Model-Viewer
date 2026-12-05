from pathlib import Path

import numpy as np
import pycolmap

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


def test_kept_views_stay_in_the_model_and_the_lists(tmp_path: Path) -> None:
    dense = tmp_path / "dense"
    point = two_photos_one_camera(dense / "sparse")
    (dense / "stereo").mkdir()

    views.keep_views(dense, ["p2.jpg"])

    after = pycolmap.Reconstruction(str(dense / "sparse"))
    assert [image.name for image in after.images.values()] == ["p2.jpg"]
    assert [len(p.track.elements) for p in after.points3D.values()] == [1]
    kept = next(iter(after.images.values()))
    assert np.allclose(kept.project_point(point), kept.points2D[0].xy)  # pose and camera unchanged
    assert (dense / "stereo" / "patch-match.cfg").read_text() == f"p2.jpg\n__auto__, {views.SOURCES}\n"
    assert (dense / "stereo" / "fusion.cfg").read_text() == "p2.jpg\n"


def test_photos_sharing_a_camera_can_all_be_kept(tmp_path: Path) -> None:
    dense = tmp_path / "dense"
    two_photos_one_camera(dense / "sparse")
    (dense / "stereo").mkdir()

    views.keep_views(dense, ["p1.jpg", "p2.jpg"])

    after = pycolmap.Reconstruction(str(dense / "sparse"))
    assert sorted(image.name for image in after.images.values()) == ["p1.jpg", "p2.jpg"]
    assert after.num_cameras() == 1
