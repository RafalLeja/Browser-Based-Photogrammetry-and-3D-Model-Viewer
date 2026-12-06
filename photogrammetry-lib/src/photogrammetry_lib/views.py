"""Which photos dense matching works on.

Patch match, COLMAP's dense step, spends its time on every pixel of every photo it is given.
Photos that repeat one another add time but no depth: frames of a video taken a moment apart see
the object from almost the same place. Of each such group only the sharpest is kept (select_views).

The photos are not cropped to the object. Cropped at full size, a plush toy's fur looks different
from every side and patch match measured 2% of the toy, against 44% at the scale a whole photo
gets; cropping and scaling together also failed (1.4%) for a reason not found, so they stay whole.
"""

import shutil
from pathlib import Path

import numpy as np
from scipy import ndimage


SAME_VIEW = 4.0  # degrees: a photo this close in direction to a sharper one adds little depth...
SAME_DISTANCE = 0.15  # ...when it was also taken from about the same distance (this share)
SHARPNESS_SIDE = 1024  # sharpness is judged at this longer side, so photos of any size compare
SOURCES = 10  # photos each photo is matched with in patch match (COLMAP's FAQ: fewer is faster)


def sharpness(path: Path) -> float:
    """Variance of the Laplacian (Pech-Pacheco et al., 2000): low for a blurred photo."""
    import pycolmap

    bitmap = pycolmap.Bitmap.read(str(path), as_rgb=False)
    scale = SHARPNESS_SIDE / max(bitmap.width, bitmap.height)
    if scale < 1:
        bitmap.rescale(round(bitmap.width * scale), round(bitmap.height * scale))
    gray = bitmap.to_array().astype(np.float32)
    return float(ndimage.laplace(gray.reshape(gray.shape[:2])).var())


def object_centre(centres: np.ndarray, directions: np.ndarray) -> np.ndarray | None:
    """The point nearest to every camera's line of sight: where photos of an object look.

    None when the lines of sight are (nearly) parallel and meet nowhere in particular.
    """
    across = np.eye(3) - directions[:, :, None] * directions[:, None, :]  # removes the part along the line
    total = across.sum(axis=0)
    if np.linalg.cond(total) > 1e6:
        return None
    return np.linalg.solve(total, (across @ centres[:, :, None]).sum(axis=0)[:, 0])


def select_views(centres: np.ndarray, directions: np.ndarray, sharpness: np.ndarray) -> np.ndarray:
    """Which photos to keep (a boolean per photo): the sharpest of those taken from about one spot.

    The spot is the direction and distance from the object's centre. Sharper photos are kept
    first, and a photo is dropped when a kept one saw the object from within SAME_VIEW degrees
    and SAME_DISTANCE of its distance. Photos of an object taken all around are all kept.
    """
    keep = np.zeros(len(centres), bool)
    centre = object_centre(centres, directions)
    if centre is None:
        keep[:] = True
        return keep
    offsets = centres - centre
    distance = np.linalg.norm(offsets, axis=1)
    towards = offsets / np.maximum(distance, 1e-12)[:, None]
    near = np.cos(np.radians(SAME_VIEW))
    for i in np.argsort(-sharpness, kind="stable"):
        kept = np.flatnonzero(keep)
        alike = (towards[kept] @ towards[i] > near) & (
            np.abs(distance[kept] - distance[i]) < SAME_DISTANCE * np.maximum(distance[kept], distance[i])
        )
        keep[i] = not alike.any()
    return keep


def choose_views(dense_dir: Path) -> list[str]:
    """The photos of COLMAP's undistorted workspace that dense matching should use."""
    import pycolmap

    reconstruction = pycolmap.Reconstruction(str(dense_dir / "sparse"))
    images = sorted(reconstruction.images.values(), key=lambda image: image.name)
    centres = np.array([image.projection_center() for image in images]).reshape(-1, 3)
    directions = np.array([image.viewing_direction() for image in images]).reshape(-1, 3)
    sharp = np.array([sharpness(dense_dir / "images" / image.name) for image in images])
    keep = select_views(centres, directions, sharp)
    return [image.name for image, kept in zip(images, keep, strict=True) if kept]


def keep_views(dense_dir: Path, names: list[str]) -> None:
    """Keeps only `names` in COLMAP's undistorted workspace: in its model and in patch match's and
    fusion's lists, where each photo is matched with its SOURCES best partners."""
    import pycolmap

    sparse_dir = dense_dir / "sparse"
    text = sparse_dir / "text"
    shutil.rmtree(text, ignore_errors=True)
    text.mkdir()
    pycolmap.Reconstruction(str(sparse_dir)).write_text(str(text))

    kept, image_lines = set(), []
    lines = [line for line in (text / "images.txt").read_text(encoding="utf-8").splitlines() if not line.startswith("#")]
    for header, observations in zip(lines[::2], lines[1::2], strict=True):
        image_id, *_, name = header.split(maxsplit=9)
        if name in names:
            kept.add(image_id)
            image_lines += [header, observations]
    point_lines = []
    for line in (text / "points3D.txt").read_text(encoding="utf-8").splitlines():
        if not line or line.startswith("#"):
            continue
        values = line.split()
        track = [pair for pair in zip(values[8::2], values[9::2], strict=True) if pair[0] in kept]
        if track:
            point_lines.append(" ".join([*values[:8], *(v for pair in track for v in pair)]))

    # Without rigs.txt and frames.txt (which list the dropped photos) the reader gives each photo
    # a frame of its own again.
    (text / "rigs.txt").unlink(missing_ok=True)
    (text / "frames.txt").unlink(missing_ok=True)
    for file, rows in (("images.txt", image_lines), ("points3D.txt", point_lines)):
        (text / file).write_text("".join(f"{row}\n" for row in rows), encoding="utf-8")
    reconstruction = pycolmap.Reconstruction(str(text))
    for file in sparse_dir.iterdir():
        if file.is_file():
            file.unlink()
    reconstruction.write(str(sparse_dir))
    shutil.rmtree(text)

    stereo = dense_dir / "stereo"
    (stereo / "patch-match.cfg").write_text("".join(f"{name}\n__auto__, {SOURCES}\n" for name in names), encoding="utf-8")
    (stereo / "fusion.cfg").write_text("".join(f"{name}\n" for name in names), encoding="utf-8")
