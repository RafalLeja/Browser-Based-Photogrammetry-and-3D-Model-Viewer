"""Vision models that run on any computer: the object's outline, and the depth seen in one photo.

Two small, openly licensed networks run with ONNX Runtime: on the CPU everywhere, or on a GPU
where the installed ONNX Runtime offers one (CUDA, DirectML, CoreML).
- BiRefNet-lite (MIT; Zheng et al. 2024, "Bilateral Reference for High-Resolution Dichotomous
  Image Segmentation") outlines the object, like a phone's subject cut-out. The masks keep the
  floor and the room out of the dense cloud, and let Gaussian splats learn the object alone.
- Depth Anything 3 Mono Large (Apache-2.0; Lin et al. 2025, "Depth Anything 3: Recovering the
  Visual Space from Any Views") estimates relative depth from a single photo. Fitted to patch
  match's depth it fills the holes patch match leaves (depth.py); fitted to COLMAP's sparse points
  it stands in for patch match, which needs CUDA. Of the depth models tried on a statue's photos,
  it came closest to patch match's own depth.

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
DEPTH_SIZE = (504, 378)  # width and height that the depth model's export takes: landscape only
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
# ohaiibuzzle's ONNX export with int8 weights (431 MB): as close to patch match as the full 1.3 GB
# model, and four times faster on a 4 GB GPU, where the full one does not fit.
DEPTH = Model(
    "da3mono-large-int8.onnx",
    "https://huggingface.co/ohaiibuzzle/DA3-ONNX/resolve/9a652222e52fb5fff14cffe1347271a766dee88f/da3mono_l_504x378_int8.onnx",
    "416ba24136fb69e2a11298fdae1ecab78e1468bd3982386551027d4048c5d2b9",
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
    """Relative inverse depth (bigger is nearer, in no particular unit), in the photo's proportions.

    The network takes one landscape size, so a portrait photo is turned on its side, and the photo
    is fitted inside it with a border, keeping its proportions.
    """
    portrait = rgb.shape[0] > rgb.shape[1]
    if portrait:
        rgb = np.ascontiguousarray(np.rot90(rgb))
    width, height = DEPTH_SIZE
    scale = min(width / rgb.shape[1], height / rgb.shape[0])
    inner_width, inner_height = max(1, round(rgb.shape[1] * scale)), max(1, round(rgb.shape[0] * scale))
    left, top = (width - inner_width) // 2, (height - inner_height) // 2
    feed = np.zeros((1, 3, height, width), np.float32)  # the border: the mean colour, once normalised
    feed[..., top : top + inner_height, left : left + inner_width] = network_input(rgb, inner_width, inner_height)
    depth = net.run(["depth"], {"image": feed})[0].reshape(height, width)  # farther is bigger
    disparity = 1 / np.maximum(depth[top : top + inner_height, left : left + inner_width], 1e-6)
    return np.ascontiguousarray(np.rot90(disparity, -1)) if portrait else disparity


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
