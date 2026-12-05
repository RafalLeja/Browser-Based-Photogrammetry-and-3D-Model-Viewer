"""Which photos share one camera.

COLMAP gives every photo its own camera. A photo without a focal length in its EXIF data (a frame
taken from a video, or a photo sent through WhatsApp, which strips EXIF) then starts from a guessed
focal length that bundle adjustment tunes separately for each photo. Frames of one video drifted
from 0.79 to 0.96 of the image width that way, so the depth maps of neighbouring views disagreed
and dense matching kept 1 % of them: the mesh came out empty. Photos of one size and one EXIF
focal length come from one camera and lens, so each such group gets a single shared camera.
"""

from collections import defaultdict
from pathlib import Path


# Width, height and EXIF focal length in pixels (None without EXIF).
CameraKey = tuple[int, int, int | None]


def camera_groups(photos: dict[str, CameraKey]) -> tuple[list[list[str]], list[str]]:
    """Groups of two or more photos that share a camera, and the photos unlike any other.

    shortcut: photos without EXIF from two lenses of one phone at the same size share a camera;
    split such groups by a focal estimate from matching if mixed-lens sets turn up.
    """
    groups: dict[CameraKey, list[str]] = defaultdict(list)
    for name, key in sorted(photos.items()):
        groups[key].append(name)
    shared = [names for names in groups.values() if len(names) > 1]
    alone = [names[0] for names in groups.values() if len(names) == 1]
    return shared, alone


def read_cameras(image_dir: Path) -> dict[str, CameraKey]:
    """Size and EXIF focal length of every photo in ``image_dir``, as COLMAP reads them."""
    import pycolmap  # here, so the grouping above is testable without the C++ library

    photos: dict[str, CameraKey] = {}
    for path in sorted(image_dir.iterdir()):
        bitmap = pycolmap.Bitmap.read(str(path), False) if path.is_file() else None
        if bitmap is None:
            continue  # COLMAP skips what it cannot read as well
        focal = bitmap.exif_focal_length()
        photos[path.name] = (bitmap.width, bitmap.height, None if focal is None else round(focal))
    return photos
