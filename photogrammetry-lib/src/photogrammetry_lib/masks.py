"""Masks for photos taken from one spot while the object was turned.

COLMAP works out where each photo was taken from what it sees. When the camera stays put and the
object is turned between shots (by hand or on a turntable), the room behind it is identical in
every photo, so COLMAP matches the room, places every photo at the same spot, and the object
cannot be built. Hiding everything that never changes leaves only the object, which then looks as
if the camera had walked around it: the standard turntable technique.

The masks follow COLMAP's convention: one PNG per photo, named "<photo name>.png", where black
pixels are ignored. The detection works on small, blurred copies of the photos, so it is fast
and does not mind noise or a slightly shaky hand.
"""

from pathlib import Path

import numpy as np
from scipy import ndimage

WORK_WIDTH = 480  # photos are compared at this width
BLUR = 1.5  # pixels at the working size; absorbs noise and a few pixels of camera shake
DIFF = 0.08  # a pixel belongs to the object when it differs from the background by more (0..1)
STILL_SHARE = 0.6  # share of the background's detailed pixels that must stay put in a typical photo
DILATE = 0.02  # masks grow by this share of the photo's width, to keep the object's edges


def still_camera_masks(photos: np.ndarray) -> list[np.ndarray] | None:
    """Masks (True = object) for photos from a camera that did not move, or None if it moved.

    photos: (n, h, w, 3) float array in 0..1, all the same size, at the working size.
    """
    if len(photos) < 3:
        return None
    photos = ndimage.gaussian_filter(photos.astype(np.float32), sigma=(0, BLUR, BLUR, 0))
    # Phones set the exposure for every shot, and a dark object filling more of the frame makes
    # the whole photo brighter; scale each photo to the common background first.
    background = np.median(photos, axis=0)
    lit = background > 0.05
    for photo in photos:
        photo *= np.median(background[lit] / np.maximum(photo[lit], 1e-3))
    background = np.median(photos, axis=0)
    diff = np.abs(photos - background).max(axis=3)

    # Plain areas (a white wall) look the same even when the camera moves, so the decision only
    # counts the background's detailed pixels: edges and texture move as soon as the camera does.
    grey = background.mean(axis=2)
    detail = np.hypot(ndimage.sobel(grey, 0), ndimage.sobel(grey, 1))
    detailed = detail > max(np.percentile(detail, 70), 0.05)
    if detailed.sum() < 50:
        return None  # nothing to judge by: a plain backdrop needs no masks anyway
    still = (diff[:, detailed] < DIFF).mean(axis=1)
    if np.median(still) < STILL_SHARE:
        return None

    grow = max(1, round(DILATE * photos.shape[2]))
    masks = []
    for changed in diff > DIFF:
        changed = ndimage.binary_opening(changed, iterations=1)
        changed = ndimage.binary_dilation(changed, iterations=grow)
        masks.append(ndimage.binary_fill_holes(changed))
    return masks


def moving_matches(points1: np.ndarray, points2: np.ndarray, matches: np.ndarray, min_shift: float) -> np.ndarray:
    """The matches whose point moved by more than min_shift pixels between the two photos.

    With a camera that stood still, a match that stays put is the background (a mask edge, a
    shadow, a lamp switched on between shots), and it would pin both photos to the same place.
    """
    shift = np.linalg.norm(points1[matches[:, 0]] - points2[matches[:, 1]], axis=1)
    return np.ascontiguousarray(matches[shift > min_shift])


def drop_still_matches(database_path: Path, pairs_path: Path) -> tuple[int, int]:
    """Removes the matches that stay put from COLMAP's database, before geometric verification.

    Writes the pairs that keep enough matches to pairs_path. Returns (removed, total).
    """
    import pycolmap

    removed = total = 0
    pairs = []
    db = pycolmap.Database.open(str(database_path))
    try:
        images = {image.image_id: image for image in db.read_all_images()}
        cameras = {image.camera_id: db.read_camera(image.camera_id) for image in images.values()}
        points = {i: db.read_keypoints(i)[:, :2] for i in images}
        for pair_id, matches in zip(*db.read_all_matches(), strict=True):
            if len(matches) == 0:
                continue
            i1, i2 = pycolmap.pair_id_to_image_pair(pair_id)
            camera = cameras[images[i1].camera_id]
            kept = moving_matches(points[i1], points[i2], matches, 0.005 * max(camera.width, camera.height))
            total += len(matches)
            removed += len(matches) - len(kept)
            db.delete_matches(i1, i2)
            db.write_matches(i1, i2, kept)
            if len(kept) >= 15:  # COLMAP's own minimum for a pair
                pairs.append(f"{images[i1].name} {images[i2].name}\n")
        # verify_matches skips pairs that already have a two-view geometry, even an empty one.
        db.clear_two_view_geometries()
    finally:
        db.close()  # commits: verify_matches reads the database through its own connection
    pairs_path.write_text("".join(pairs))
    return removed, total


def write_still_camera_masks(image_dir: Path, mask_dir: Path) -> int:
    """Writes masks for the photos in image_dir when the camera stood still. Returns how many."""
    import pycolmap

    paths = sorted(p for p in image_dir.iterdir() if p.is_file())
    sizes, small = set(), []
    for path in paths:
        bitmap = pycolmap.Bitmap.read(str(path), as_rgb=True)
        if bitmap is None or bitmap.is_empty:
            return 0  # an unreadable photo: let COLMAP report it
        sizes.add((bitmap.width, bitmap.height))
        bitmap.rescale(WORK_WIDTH, max(1, round(bitmap.height * WORK_WIDTH / bitmap.width)))
        small.append(bitmap.to_array()[..., :3] / 255.0)
    if len(sizes) != 1:
        return 0  # photos of different sizes cannot come from one camera that stood still
    masks = still_camera_masks(np.stack(small))
    if masks is None:
        return 0

    (width, height), = sizes
    mask_dir.mkdir(parents=True, exist_ok=True)
    for path, mask in zip(paths, masks, strict=True):
        full = np.ascontiguousarray(
            ndimage.zoom(mask.astype(np.uint8) * 255, (height / mask.shape[0], width / mask.shape[1]), order=0)
        )
        pycolmap.Bitmap.from_array(full).write(str(mask_dir / f"{path.name}.png"))
    return len(masks)
