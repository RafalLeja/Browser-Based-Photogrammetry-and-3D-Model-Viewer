"""Gaussian splats: the photoreal view of a scan, trained with Brush on any GPU.

A textured mesh shows the shape well but flattens what the camera saw: fuzz, sheen, soft edges.
3D Gaussian splatting (Kerbl et al., SIGGRAPH 2023) keeps them, which is what makes a plush toy
look real, as in the 3D scan apps of current phones. Brush (Apache-2.0, by Arthur Brussee)
trains splats from COLMAP's cameras on any GPU through WebGPU (Vulkan, Metal, DirectX 12):
NVIDIA, AMD, Intel and Apple alike, no CUDA needed. The photos carry the object's outline as
transparency (vision.py), so Brush learns the object alone, not the room around it.

PlayCanvas' splat-transform (MIT, run with Node) then moves the splats into the model's frame
(upright, on the ground, true size: the `frame` in postprocess's manifest), drops the ones
outside the model or almost transparent, and compresses them to SPZ, a tenth of the PLY's size.

Usage: python -m photogrammetry_lib.splats <dense workspace> <manifest.json> <out.spz>
           --splat-transform <cli.mjs> [--steps 5000] [--resolution 1280]
"""

import argparse
import gzip
import json
import os
import shutil
import struct
import subprocess
import sys
import zlib
from pathlib import Path

import numpy as np


# splat-transform reads a PLY turned half a turn about z, and its actions work in that frame.
PLY_FLIP = np.diag([-1.0, -1.0, 1.0])
MIN_OPACITY = 0.05  # nearly transparent splats add size, not looks
MARGIN = 0.05  # splats may stand this share of the model's size outside its box (fuzz, hair)


def brush_program() -> str | None:
    """Brush's program: BRUSH_BIN, or brush_app / brush on the PATH."""
    return os.environ.get("BRUSH_BIN") or shutil.which("brush_app") or shutil.which("brush")


def write_png(path: Path, pixels: np.ndarray) -> None:
    """An 8-bit RGB or RGBA PNG (stdlib only: pycolmap writes no alpha)."""
    height, width, channels = pixels.shape
    rows = np.insert(np.ascontiguousarray(pixels, np.uint8).reshape(height, width * channels), 0, 0, axis=1)

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    header = struct.pack(">IIBBBBB", width, height, 8, {3: 2, 4: 6}[channels], 0, 0, 0)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(rows.tobytes(), 1)) + chunk(b"IEND", b""))


def cut_out(dense_dir: Path, alpha_dir: Path, out_dir: Path) -> Path:
    """A copy of the workspace whose photos carry the object's outline as transparency.

    Brush learns transparency from transparent photos, so the splats keep to the object. Photos
    without an outline keep their background. Returns the folder Brush should train on.
    """
    import pycolmap

    from .vision import read_rgb, resize

    reconstruction = pycolmap.Reconstruction(str(dense_dir / "sparse"))
    (out_dir / "images").mkdir(parents=True, exist_ok=True)
    for image in reconstruction.images.values():
        rgb = read_rgb(dense_dir / "images" / image.name)
        alpha = np.full(rgb.shape[:2], 255, np.uint8)
        if (alpha_dir / f"{image.name}.png").is_file():
            outline = pycolmap.Bitmap.read(str(alpha_dir / f"{image.name}.png"), as_rgb=False).to_array()
            outline = outline.reshape(outline.shape[:2])
            if outline.shape != alpha.shape:
                outline = np.clip(resize(outline.astype(np.float32), *alpha.shape), 0, 255)
            alpha = outline.astype(np.uint8)
        image.name = f"{Path(image.name).stem}.png"
        write_png(out_dir / "images" / image.name, np.dstack([rgb, alpha]))
    (out_dir / "sparse").mkdir(exist_ok=True)
    reconstruction.write(str(out_dir / "sparse"))
    return out_dir


def train(program: str, dataset: Path, out_dir: Path, steps: int, resolution: int) -> Path:
    """Trains splats with Brush and returns the PLY it exported."""
    out_dir.mkdir(parents=True, exist_ok=True)
    command = [
        program, str(dataset),
        "--total-steps", str(steps),
        # Growing stops halfway, so the second half refines the splats that are there.
        "--growth-stop-iter", str(steps // 2),
        "--max-resolution", str(resolution),
        "--max-splats", "1000000",
        "--export-every", str(steps),
        "--export-path", str(out_dir),
        "--export-name", "splats.ply",
    ]  # fmt: skip
    # Brush tunes its GPU kernels on first use and keeps the results in its working folder.
    cache = Path.home() / ".bbpa3mv" / "brush-cache"
    cache.mkdir(parents=True, exist_ok=True)
    subprocess.run(command, cwd=cache, check=True)
    return out_dir / "splats.ply"


def eulers(rotation: np.ndarray) -> np.ndarray:
    """Euler angles in degrees for splat-transform's --rotate, which builds Rz @ Ry @ Rx."""
    return np.degrees([
        np.arctan2(rotation[2, 1], rotation[2, 2]),
        np.arcsin(np.clip(-rotation[2, 0], -1, 1)),
        np.arctan2(rotation[1, 0], rotation[0, 0]),
    ])


def transform_actions(frame: dict, bounds: list[list[float]]) -> list[str]:
    """splat-transform's actions that move COLMAP's splats into the model's frame and crop them."""
    rotation = PLY_FLIP @ np.asarray(frame["rotation"]) @ PLY_FLIP
    translation = PLY_FLIP @ np.asarray(frame["translation"])
    low, high = np.asarray(bounds[0]), np.asarray(bounds[1])
    margin = MARGIN * float(np.ptp([low, high], axis=0).max())
    corners = PLY_FLIP @ np.array([low - margin, high + margin]).T
    box = [*corners.min(axis=1), *corners.max(axis=1)]

    def numbers(values) -> str:
        return ",".join(f"{float(v):.9g}" for v in values)

    return [
        "-N",  # unrenderable splats (NaN, zero rotation)
        "-r", numbers(eulers(rotation)),
        "-s", f"{float(frame['scale']):.9g}",
        "-t", numbers(translation),
        "-B", numbers(box),
        "-V", f"opacity,gt,{MIN_OPACITY}",
    ]  # fmt: skip


def spz_count(path: Path) -> int:
    """The number of splats, from an SPZ file's header (magic, version, count).

    SPZ up to version 3 is gzipped as a whole; version 4, which splat-transform writes, is not.
    """
    with path.open("rb") as raw:
        gzipped = raw.read(2) == b"\x1f\x8b"
    with (gzip.open if gzipped else open)(path, "rb") as spz:
        _, _, count = struct.unpack("<III", spz.read(12))
    return count


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Train Gaussian splats with Brush and compress them to SPZ.")
    parser.add_argument("workspace", type=Path, help="COLMAP's undistorted (dense) workspace")
    parser.add_argument("manifest", type=Path, help="postprocess's manifest, with the model's frame")
    parser.add_argument("output", type=Path, help="the splats (.spz)")
    parser.add_argument("--splat-transform", required=True, help="splat-transform's cli.mjs")
    parser.add_argument("--node", default="node")
    parser.add_argument("--steps", type=int, default=int(os.environ.get("SPLAT_STEPS", 0)) or None,
                        help="training steps (default 5000 from the dense cloud, 15000 from the sparse points)")
    parser.add_argument("--resolution", type=int, default=int(os.environ.get("SPLAT_RESOLUTION", 1280)))
    args = parser.parse_args(argv)
    sys.stdout.reconfigure(line_buffering=True)

    program = brush_program()
    if program is None:
        raise SystemExit("Brush was not found (set BRUSH_BIN or put brush_app on the PATH)")
    manifest = json.loads(args.manifest.read_text())
    work = args.workspace / "splats"
    dataset = args.workspace
    if (args.workspace / "alpha").is_dir():
        dataset = cut_out(args.workspace, args.workspace / "alpha", work / "dataset")
    dense = (args.workspace / "fused.ply").is_file()
    if dense:
        # Brush starts from init.ply when the dataset has one: the dense cloud, not COLMAP's sparse
        # points, so the splats begin on the surface. On monstree 5000 steps from it beat 15 000 from
        # the sparse points (13.9 against 12.6 dB on held-out photos) in half the time; 10 000 gained nothing.
        shutil.copyfile(args.workspace / "fused.ply", dataset / "init.ply")
    steps = args.steps or (5_000 if dense else 15_000)
    print(f"Training Gaussian splats with Brush from the {'dense' if dense else 'sparse'} points: {steps} steps at up to {args.resolution} px.")
    ply = train(program, dataset, work / "trained", steps, args.resolution)
    command = [args.node, args.splat_transform, "--no-tty", "-w", str(ply), *transform_actions(manifest["frame"], manifest["bounds"]), str(args.output)]
    subprocess.run(command, check=True)
    shutil.rmtree(work, ignore_errors=True)
    print(json.dumps({"splats": spz_count(args.output), "file_size": args.output.stat().st_size}))


if __name__ == "__main__":
    main()
