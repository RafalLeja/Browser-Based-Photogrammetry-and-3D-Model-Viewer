"""Which photos dense matching works on, and which part of each.

Patch match, COLMAP's dense step, spends its time on every pixel of every photo it is given.
Two kinds of pixels add time but no depth:
- Photos that repeat one another. Frames of a video taken a moment apart see the object from
  almost the same place; of each such group only the sharpest is kept (select_views).
- The background. The object's outline (vision.py) shows where it stands, and fusion drops the
  rest anyway. Each photo is cropped to its object (crop_to_object), so the pixels patch match
  can afford go to the object: more detail in less time.
"""

import shutil
from pathlib import Path

import numpy as np
from scipy import ndimage


SAME_VIEW = 4.0  # degrees: a photo this close in direction to a sharper one adds little depth...
SAME_DISTANCE = 0.15  # ...when it was also taken from about the same distance (this share)
SHARPNESS_SIDE = 1024  # sharpness is judged at this longer side, so photos of any size compare
MARGIN = 0.03  # the crop keeps this share of the photo's longer side around the outline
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


def crop_box(mask: np.ndarray) -> tuple[int, int, int, int]:
    """The outline's bounding box and a margin, (x0, y0, x1, y1) with x1 and y1 excluded.

    The whole photo when the mask keeps every pixel (no object was found in it).
    """
    height, width = mask.shape
    rows, columns = np.flatnonzero(mask.any(axis=1)), np.flatnonzero(mask.any(axis=0))
    if rows.size == 0:
        return 0, 0, width, height
    margin = round(MARGIN * max(width, height))
    return (
        max(0, int(columns[0]) - margin),
        max(0, int(rows[0]) - margin),
        min(width, int(columns[-1]) + 1 + margin),
        min(height, int(rows[-1]) + 1 + margin),
    )


def rewrite_model(sparse_dir: Path, boxes: dict[str, tuple[int, int, int, int]]) -> None:
    """Keeps only the photos in boxes, each cropped to its box, with a camera of its own.

    The model is edited in COLMAP's text format and read back: without rigs.txt and frames.txt
    the reader gives each camera and photo a rig and frame of their own, as cropping needs (two
    photos that shared a camera no longer do). Undistorted cameras are pinhole cameras, whose
    principal point is their last two parameters: cropping only moves it.
    """
    import pycolmap

    text = sparse_dir / "text"
    shutil.rmtree(text, ignore_errors=True)
    text.mkdir()
    pycolmap.Reconstruction(str(sparse_dir)).write_text(str(text))

    cameras = {}
    for line in (text / "cameras.txt").read_text(encoding="utf-8").splitlines():
        if line and not line.startswith("#"):
            camera_id, model, _width, _height, *params = line.split()
            if model not in ("PINHOLE", "SIMPLE_PINHOLE"):
                raise ValueError(f"camera {camera_id} is {model}, not an undistorted pinhole camera")
            cameras[camera_id] = (model, [float(p) for p in params])

    camera_lines, image_lines, kept = [], [], set()
    lines = [line for line in (text / "images.txt").read_text(encoding="utf-8").splitlines() if not line.startswith("#")]
    for header, observations in zip(lines[::2], lines[1::2], strict=True):
        image_id, *pose, camera_id, name = header.split(maxsplit=9)
        if name not in boxes:
            continue
        x0, y0, x1, y1 = boxes[name]
        model, params = cameras[camera_id]
        params = [*params[:-2], params[-2] - x0, params[-1] - y0]
        camera_lines.append(f"{image_id} {model} {x1 - x0} {y1 - y0} " + " ".join(f"{p:.17g}" for p in params))
        values = observations.split()
        for i in range(0, len(values), 3):  # X Y POINT3D_ID
            values[i] = f"{float(values[i]) - x0:.17g}"
            values[i + 1] = f"{float(values[i + 1]) - y0:.17g}"
        image_lines += [" ".join([image_id, *pose, image_id, name]), " ".join(values)]
        kept.add(image_id)

    point_lines = []
    for line in (text / "points3D.txt").read_text(encoding="utf-8").splitlines():
        if not line or line.startswith("#"):
            continue
        values = line.split()
        track = [pair for pair in zip(values[8::2], values[9::2], strict=True) if pair[0] in kept]
        if track:
            point_lines.append(" ".join([*values[:8], *(v for pair in track for v in pair)]))

    for file in text.iterdir():
        file.unlink()
    for file, rows in (("cameras.txt", camera_lines), ("images.txt", image_lines), ("points3D.txt", point_lines)):
        (text / file).write_text("".join(f"{row}\n" for row in rows), encoding="utf-8")
    reconstruction = pycolmap.Reconstruction(str(text))
    for file in sparse_dir.iterdir():
        if file.is_file():
            file.unlink()
    reconstruction.write(str(sparse_dir))
    shutil.rmtree(text)


def crop_to_object(dense_dir: Path, outline_dir: Path | None, alpha_dir: Path | None, names: list[str]) -> float:
    """Keeps only `names` in COLMAP's undistorted workspace, each cropped to its object's outline.

    The photos, outlines and model change together: the cropped files are written beside the
    old ones and swapped in at the end, so a run stopped halfway leaves the workspace as it was.
    Patch match and fusion get the kept photos, each matched with its SOURCES best partners.
    Returns the share of the kept photos' pixels that remain.
    """
    import pycolmap

    folders = [dense_dir / "images", *(f for f in (outline_dir, alpha_dir) if f is not None and f.is_dir())]
    boxes, before, after = {}, 0, 0
    for folder in folders:
        shutil.rmtree(folder.with_name(folder.name + ".cropped"), ignore_errors=True)
        folder.with_name(folder.name + ".cropped").mkdir()
    for name in names:
        outline = outline_dir / f"{name}.png" if outline_dir is not None else None
        if outline is not None and outline.is_file():
            mask = pycolmap.Bitmap.read(str(outline), as_rgb=False).to_array()
            box = crop_box(mask.reshape(mask.shape[:2]) > 0)
        else:
            bitmap = pycolmap.Bitmap.read(str(dense_dir / "images" / name), as_rgb=True)
            box = (0, 0, bitmap.width, bitmap.height)
        x0, y0, x1, y1 = boxes[name] = box
        for folder in folders:
            file = folder / (name if folder.name == "images" else f"{name}.png")
            if not file.is_file():
                continue
            pixels = pycolmap.Bitmap.read(str(file), as_rgb=folder.name == "images").to_array()
            if folder.name == "images":
                before += pixels.shape[0] * pixels.shape[1]
                after += (x1 - x0) * (y1 - y0)
            cropped = np.ascontiguousarray(pixels[y0:y1, x0:x1])
            pycolmap.Bitmap.from_array(cropped).write(str(folder.with_name(folder.name + ".cropped") / file.name))
    rewrite_model(dense_dir / "sparse", boxes)
    for folder in folders:
        shutil.rmtree(folder)
        folder.with_name(folder.name + ".cropped").rename(folder)

    stereo = dense_dir / "stereo"
    (stereo / "patch-match.cfg").write_text("".join(f"{name}\n__auto__, {SOURCES}\n" for name in names), encoding="utf-8")
    (stereo / "fusion.cfg").write_text("".join(f"{name}\n" for name in names), encoding="utf-8")
    return after / before if before else 1.0
