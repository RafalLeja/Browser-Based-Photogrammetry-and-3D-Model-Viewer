"""AI vision that runs on any computer: the object's outline, and the depth seen in one photo.

Two small, openly licensed networks run with ONNX Runtime: on the CPU everywhere, or on a GPU
where the installed ONNX Runtime offers one (CUDA, DirectML, CoreML).
- BiRefNet-lite (MIT; Zheng et al. 2024, "Bilateral Reference for High-Resolution Dichotomous
  Image Segmentation") outlines the object, like a phone's subject cut-out. The masks keep the
  floor and the room out of the dense cloud, and let Gaussian splats learn the object alone.
- Depth Anything V2 Small (Apache-2.0; Yang et al. 2024) estimates relative depth from a single
  photo. Aligned to COLMAP's sparse points it stands in for patch match stereo, which needs CUDA.

Each model is downloaded once into MODELS_DIR, pinned to a revision and checked by its SHA-256.
"""

import hashlib
import os
import tempfile
import urllib.request
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from scipy import ndimage
from scipy.special import expit


MODELS_DIR = Path(os.environ.get("VITRINE_MODELS_DIR") or Path.home() / ".bbpa3mv" / "models")
MEAN = np.array([0.485, 0.456, 0.406], np.float32)  # ImageNet, as both networks were trained
STD = np.array([0.229, 0.224, 0.225], np.float32)
# Fastest first; ONNX Runtime offers only those it was built with, and always the CPU.
PROVIDERS = ("CUDAExecutionProvider", "DmlExecutionProvider", "CoreMLExecutionProvider", "CPUExecutionProvider")
MASK_SIZE = 1024  # BiRefNet's fixed input
DEPTH_SIDE = 518  # Depth Anything's short side, a multiple of its 14-pixel patches
MIN_SUBJECT = 0.005  # a mask with less of the photo found no object: the photo stays unmasked


@dataclass(frozen=True)
class Model:
    file: str
    url: str
    sha256: str


SEGMENTER = Model(
    "birefnet-lite.onnx",
    "https://huggingface.co/onnx-community/BiRefNet_lite-ONNX/resolve/de15b22ba131738a16dff04aab8bdf8dc32e3ac1/onnx/model.onnx",
    "5600024376f572a557870a5eb0afb1e5961636bef4e1e22132025467d0f03333",
)
DEPTH = Model(
    "depth-anything-v2-small.onnx",
    "https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/4472b7362082ad9968fee890ca0f1e5aca36b93d/onnx/model.onnx",
    "afb6a5c28f3b6bf1618c6e43f02073ef9dfdc70e937502d51603e57b0a1df10c",
)


def fetch(model: Model) -> Path:
    """The model file, downloaded on first use. Raises RuntimeError when it cannot be had."""
    path = MODELS_DIR / model.file
    if path.is_file():
        return path
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    print(f"Downloading {model.file} (once) from {model.url.split('/resolve/')[0]}")
    digest = hashlib.sha256()
    with tempfile.NamedTemporaryFile(dir=MODELS_DIR, suffix=".part", delete=False) as part:
        try:
            with urllib.request.urlopen(model.url, timeout=60) as response:
                while chunk := response.read(1 << 20):
                    digest.update(chunk)
                    part.write(chunk)
        except OSError as error:
            part.close()
            Path(part.name).unlink(missing_ok=True)
            raise RuntimeError(f"could not download {model.file}: {error}") from error
    if digest.hexdigest() != model.sha256:
        Path(part.name).unlink(missing_ok=True)
        raise RuntimeError(f"the download of {model.file} is damaged (its SHA-256 does not match)")
    os.replace(part.name, path)
    return path


def session(model: Model, gpu: bool = True):  # an onnxruntime.InferenceSession
    import onnxruntime as ort  # here, so the rest of the library works without it

    available = ort.get_available_providers()
    providers = [p for p in PROVIDERS if p in available and (gpu or p == "CPUExecutionProvider")]
    options = ort.SessionOptions()
    if "DmlExecutionProvider" in providers:  # what DirectML needs, as ONNX Runtime's docs say
        options.enable_mem_pattern = False
        options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    return ort.InferenceSession(str(fetch(model)), options, providers=providers)


def on_cpu(net) -> bool:  # net: an InferenceSession
    return net.get_providers()[0] == "CPUExecutionProvider"


def read_rgb(path: Path) -> np.ndarray:
    import pycolmap

    bitmap = pycolmap.Bitmap.read(str(path), as_rgb=True)
    if bitmap is None:
        raise ValueError(f"cannot read {path.name}")
    return bitmap.to_array()[..., :3]


def network_input(rgb: np.ndarray, width: int, height: int) -> np.ndarray:
    """The photo resized and normalised as the networks expect: (1, 3, height, width) float32."""
    import pycolmap

    bitmap = pycolmap.Bitmap.from_array(np.ascontiguousarray(rgb))
    bitmap.rescale(width, height)
    pixels = bitmap.to_array()[..., :3].astype(np.float32) / 255
    return ((pixels - MEAN) / STD).transpose(2, 0, 1)[None]


def resize(image: np.ndarray, height: int, width: int) -> np.ndarray:
    return ndimage.zoom(image, (height / image.shape[0], width / image.shape[1]), order=1)


def subject_mask(net, rgb: np.ndarray) -> np.ndarray:  # net: an InferenceSession
    """How sure (0..1) the network is that each pixel shows the object, at the photo's size."""
    logits = net.run(None, {"input_image": network_input(rgb, MASK_SIZE, MASK_SIZE)})[0][0, 0]
    return np.clip(resize(expit(logits), *rgb.shape[:2]), 0, 1)


def relative_depth(net, rgb: np.ndarray) -> np.ndarray:  # net: an InferenceSession
    """Relative inverse depth (bigger is nearer, in no particular unit) at a short side of 518."""
    height, width = rgb.shape[:2]
    scale = DEPTH_SIDE / min(height, width)
    size = [max(14, round(side * scale / 14) * 14) for side in (height, width)]
    out = net.run(None, {"pixel_values": network_input(rgb, size[1], size[0])})[0][0]
    # Back to the photo's own proportions, so its camera scales the same way on both axes.
    return resize(out, round(height * scale), round(width * scale))


def write_subject_masks(image_dir: Path, mask_dir: Path, alpha_dir: Path, names: list[str] | None = None) -> int:
    """Outlines the object in each photo. Returns how many photos were masked.

    Writes COLMAP masks to mask_dir ("<photo>.png", black = ignore; grown a little, so the object's
    edges stay) and the soft outline as 8-bit alpha to alpha_dir. Photos done before are skipped,
    so a resumed run continues where it stopped.
    """
    import pycolmap

    mask_dir.mkdir(parents=True, exist_ok=True)
    alpha_dir.mkdir(parents=True, exist_ok=True)
    net = None
    masked = 0
    for name in names or sorted(p.name for p in image_dir.iterdir() if p.is_file()):
        if (mask_dir / f"{name}.png").is_file() and (alpha_dir / f"{name}.png").is_file():
            masked += 1
            continue
        rgb = read_rgb(image_dir / name)
        net = net or session(SEGMENTER)
        try:
            probability = subject_mask(net, rgb)
        except Exception as error:
            # BiRefNet needs more memory than a 4 GB GPU has (a GTX 1050 Ti through DirectML).
            if on_cpu(net):
                raise
            print(f"The GPU could not outline the object, so the CPU does ({str(error).strip()[-80:]}).")
            net = session(SEGMENTER, gpu=False)
            probability = subject_mask(net, rgb)
        inside = probability > 0.5
        if inside.mean() < MIN_SUBJECT:
            probability, inside = np.ones_like(probability), np.ones_like(inside)
        else:
            masked += 1
            inside = ndimage.binary_dilation(inside, iterations=max(1, round(0.005 * rgb.shape[1])))
        alpha = np.rint(probability * 255).astype(np.uint8)
        pycolmap.Bitmap.from_array(np.ascontiguousarray(alpha)).write(str(alpha_dir / f"{name}.png"))
        pycolmap.Bitmap.from_array(inside.astype(np.uint8) * 255).write(str(mask_dir / f"{name}.png"))
    return masked
