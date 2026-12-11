import numpy as np

from photogrammetry_lib.masks import moving_matches, still_camera_masks

H, W, N = 120, 160, 8


def backdrop(seed: int = 1) -> np.ndarray:
    """A detailed background: random 8 px tiles, like wood grain or a cluttered room."""
    tiles = np.random.default_rng(seed).uniform(0.2, 0.9, (H // 8, W // 8, 3))
    return np.kron(tiles, np.ones((8, 8, 1)))


def square_at(photo: np.ndarray, x: int, y: int) -> np.ndarray:
    photo = photo.copy()
    photo[y : y + 20, x : x + 20] = 0.05  # a dark object, like the frames of sunglasses
    return photo


def test_a_still_camera_gets_masks_that_cover_only_the_object() -> None:
    gains = np.linspace(0.85, 1.15, N)  # the phone re-exposes every shot
    spots = [(20 + 14 * i, 30 + 6 * (i % 3)) for i in range(N)]  # the object is moved around
    photos = np.stack([square_at(backdrop(), x, y) * g for (x, y), g in zip(spots, gains, strict=True)])

    masks = still_camera_masks(np.clip(photos, 0, 1))

    assert masks is not None and len(masks) == N
    for mask, (x, y) in zip(masks, spots, strict=True):
        assert mask[y : y + 20, x : x + 20].all()  # the whole object is kept
        assert mask.mean() < 0.2  # and the background is hidden


def test_a_moving_camera_gets_no_masks() -> None:
    # The camera walks sideways: the whole view shifts, with the object fixed in the scene.
    photos = np.stack([np.roll(square_at(backdrop(), 70, 50), 6 * i, axis=1) for i in range(N)])

    assert still_camera_masks(photos) is None


def test_a_plain_backdrop_needs_no_masks() -> None:
    plain = np.full((H, W, 3), 0.8)
    photos = np.stack([square_at(plain, 20 + 14 * i, 40) for i in range(N)])

    assert still_camera_masks(photos) is None


def test_too_few_photos_get_no_masks() -> None:
    assert still_camera_masks(np.stack([backdrop(), backdrop()])) is None


def test_matches_that_stay_put_are_dropped() -> None:
    points1 = np.array([[100.0, 100.0], [200.0, 50.0], [300.0, 300.0]])
    points2 = np.array([[100.5, 99.8], [260.0, 70.0], [300.0, 300.0]])  # only the second one moved
    matches = np.array([[0, 0], [1, 1], [2, 2]], dtype=np.uint32)

    kept = moving_matches(points1, points2, matches, min_shift=14.4)

    assert kept.tolist() == [[1, 1]]
    assert kept.flags["C_CONTIGUOUS"]  # pycolmap's write_matches needs a contiguous array
