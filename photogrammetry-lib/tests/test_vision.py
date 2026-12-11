import hashlib
from pathlib import Path

import numpy as np
import pycolmap
import pytest

from photogrammetry_lib import vision


class FakeSegmenter:
    """Stands in for BiRefNet: sure of a centred square, of nothing, or of everything."""

    def __init__(self, found: str = "square") -> None:
        self.found = found

    def run(self, _outputs, feeds):
        assert feeds["input_image"].shape == (1, 3, vision.MASK_SIZE, vision.MASK_SIZE)
        logits = np.full((1, 1, vision.MASK_SIZE, vision.MASK_SIZE), -20.0 if self.found != "all" else 20.0, np.float32)
        if self.found == "square":
            logits[..., 256:768, 256:768] = 20.0
        return [logits]


def photos(folder: Path, count: int = 2) -> list[str]:
    folder.mkdir()
    for i in range(count):
        pycolmap.Bitmap.from_array(np.full((60, 80, 3), 90 + i, np.uint8)).write(str(folder / f"p{i}.jpg"))
    return [f"p{i}.jpg" for i in range(count)]


def read(path: Path) -> np.ndarray:
    image = pycolmap.Bitmap.read(str(path), as_rgb=False).to_array()
    return image.reshape(image.shape[:2])


def test_masks_keep_the_object_grown_a_little_and_the_alpha_soft(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(vision, "session", lambda model: FakeSegmenter())
    names = photos(tmp_path / "images")

    masked = vision.write_subject_masks(tmp_path / "images", tmp_path / "masks", tmp_path / "alpha")

    assert masked == 2
    mask, alpha = read(tmp_path / "masks" / "p0.jpg.png"), read(tmp_path / "alpha" / "p0.jpg.png")
    assert mask.shape == alpha.shape == (60, 80)
    assert mask[30, 40] == 255  # the object is kept
    assert mask[2, 2] == 0  # the corner is hidden
    assert (mask > 0).sum() > (alpha > 127).sum()  # grown, so the object's edges stay
    assert alpha[30, 40] == 255
    assert alpha[2, 2] == 0
    assert sorted(p.name for p in (tmp_path / "masks").iterdir()) == [f"{n}.png" for n in names]


def test_a_photo_where_nothing_stands_out_stays_unmasked(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(vision, "session", lambda model: FakeSegmenter("nothing"))
    photos(tmp_path / "images", 1)

    assert vision.write_subject_masks(tmp_path / "images", tmp_path / "masks", tmp_path / "alpha") == 0
    assert read(tmp_path / "masks" / "p0.jpg.png").min() == 255  # every pixel kept


def test_masks_made_before_are_not_made_again(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(vision, "session", lambda model: FakeSegmenter())
    photos(tmp_path / "images")
    vision.write_subject_masks(tmp_path / "images", tmp_path / "masks", tmp_path / "alpha")

    def no_network(model):
        raise AssertionError("a resumed run must not run the network again")

    monkeypatch.setattr(vision, "session", no_network)
    assert vision.write_subject_masks(tmp_path / "images", tmp_path / "masks", tmp_path / "alpha") == 2


def test_outlining_moves_to_the_cpu_when_the_gpu_runs_out_of_memory(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    class TooBigForTheGpu(FakeSegmenter):
        def get_providers(self) -> list[str]:
            return ["DmlExecutionProvider", "CPUExecutionProvider"]

        def run(self, _outputs, _feeds):
            raise RuntimeError("Not enough memory resources are available to complete this operation.")

    made = []

    def fake_session(model, gpu=True):
        made.append(gpu)
        return TooBigForTheGpu() if gpu else FakeSegmenter()

    monkeypatch.setattr(vision, "session", fake_session)
    photos(tmp_path / "images")

    assert vision.write_subject_masks(tmp_path / "images", tmp_path / "masks", tmp_path / "alpha") == 2
    assert made == [True, False]  # one try on the GPU, then the CPU for every photo


def test_relative_depth_comes_back_in_the_photos_proportions() -> None:
    class FakeDepth:
        """Depth 2 where the photo is, 100 on the border around it."""

        def run(self, _outputs, feeds):
            image = feeds["image"]
            assert image.shape == (1, 3, vision.DEPTH_SIZE[1], vision.DEPTH_SIZE[0])
            return [np.where(np.abs(image[:, 0]) > 0, 2.0, 100.0).astype(np.float32)]

    landscape = vision.relative_depth(FakeDepth(), np.full((1080, 1920, 3), 255, np.uint8))
    assert landscape.shape == (284, 504)  # 1920 x 1080 fitted into 504 x 378
    assert np.allclose(landscape, 0.5)  # inverse depth, and no border
    portrait = vision.relative_depth(FakeDepth(), np.full((1920, 1080, 3), 255, np.uint8))
    assert portrait.shape == (504, 284)  # turned on its side for the network, and back
    assert np.allclose(portrait, 0.5)


def test_a_model_is_downloaded_once_and_checked(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(vision, "MODELS_DIR", tmp_path / "models")
    source = tmp_path / "net.onnx"
    source.write_bytes(b"weights")
    good = vision.Model("net.onnx", source.as_uri(), hashlib.sha256(b"weights").hexdigest())

    assert vision.fetch(good).read_bytes() == b"weights"
    source.unlink()
    assert vision.fetch(good).read_bytes() == b"weights"  # from the cache: no second download

    source.write_bytes(b"weights, changed on the way")
    damaged = vision.Model("other.onnx", good.url, good.sha256)
    with pytest.raises(RuntimeError, match="SHA-256"):
        vision.fetch(damaged)
    assert list((tmp_path / "models").iterdir()) == [tmp_path / "models" / "net.onnx"]  # nothing half-written
