"""Dense depth without CUDA, one photo at a time, on any computer.

Patch match stereo, COLMAP's dense step, needs an NVIDIA GPU. Without one, Depth Anything (see
vision.py) estimates each photo's relative depth. Fitted to the sparse points COLMAP placed in
that photo it becomes true depth, and is written as COLMAP's depth and normal maps, so COLMAP's
own stereo fusion (on the CPU) keeps only the surface that several photos agree on, as it does
after patch match. Monocular depth is smooth where stereo is noisy (plain fabric, painted walls)
but less exact on fine detail, so CUDA's patch match stays the first choice where it exists.
"""

from pathlib import Path

import numpy as np
from scipy import ndimage


MIN_POINTS = 20  # sparse points a photo needs for a trustworthy fit
EDGE = 0.04  # a pixel whose depth jumps by more than this share to a neighbour is an edge: dropped


def fit_inverse_depth(disparity: np.ndarray, inverse_depth: np.ndarray) -> tuple[float, float] | None:
    """Scale and shift with inverse_depth ~ scale * disparity + shift, ignoring outliers.

    Depth Anything's output is inverse depth up to an unknown scale and shift (Ranftl et al.'s
    affine-invariant disparity). Iteratively reweighted least squares (Huber weights) fits them
    to the sparse points. None when the points are too few or the fit makes no sense.
    """
    if len(disparity) < MIN_POINTS:
        return None
    design = np.column_stack([disparity, np.ones_like(disparity)])
    weights = np.ones_like(disparity)
    for _ in range(10):
        root = np.sqrt(weights)[:, None]
        (scale, shift), *_ = np.linalg.lstsq(design * root, inverse_depth * root[:, 0], rcond=None)
        residual = np.abs(design @ (scale, shift) - inverse_depth)
        spread = 1.4826 * np.median(residual) + 1e-12
        weights = np.minimum(1.0, 1.5 * spread / np.maximum(residual, 1e-12))
    # Bigger disparity is nearer, so the scale must be positive; inliers must also be most points.
    if scale <= 0 or np.count_nonzero(residual < 3 * spread) < 0.5 * len(disparity):
        return None
    return float(scale), float(shift)


def depth_map(disparity: np.ndarray, scale: float, shift: float, near: float, far: float) -> np.ndarray:
    """Depth from the fitted disparity; 0 (COLMAP's "unknown") outside [near, far] and at edges."""
    inverse = scale * disparity + shift
    depth = np.where(inverse > 1 / far, 1 / np.maximum(inverse, 1e-12), 0.0)
    depth[depth < near] = 0
    # Where the object meets the background, a single photo's depth blends the two ("flying pixels").
    padded = np.pad(depth, 1, mode="edge")
    jump = np.zeros_like(depth)
    for dy, dx in ((0, 1), (2, 1), (1, 0), (1, 2)):
        jump = np.maximum(jump, np.abs(padded[dy : dy + depth.shape[0], dx : dx + depth.shape[1]] - depth))
    depth[jump > EDGE * np.maximum(depth, 1e-12)] = 0
    return depth.astype(np.float32)


def normal_map(depth: np.ndarray, calibration: np.ndarray) -> np.ndarray:
    """Surface normals in the camera's frame, facing the camera, as COLMAP's normal maps hold them."""
    height, width = depth.shape
    columns, rows = np.meshgrid(np.arange(width) + 0.5, np.arange(height) + 0.5)  # pixel centres
    rays = np.linalg.solve(calibration, np.stack([columns.ravel(), rows.ravel(), np.ones(depth.size)]))
    points = (rays * depth.ravel()).T.reshape(height, width, 3)
    normals = np.cross(np.gradient(points, axis=1), np.gradient(points, axis=0))
    length = np.linalg.norm(normals, axis=2, keepdims=True)
    normals = np.divide(normals, length, out=np.zeros_like(normals), where=length > 0)
    normals[(normals * points).sum(axis=2) > 0] *= -1  # towards the camera, which looks along +z
    normals[depth == 0] = 0
    return normals.astype(np.float32)


def write_map(path: Path, array: np.ndarray) -> None:
    """A depth (H, W) or normal (H, W, 3) map in COLMAP's format: "width&height&channels&", then
    the channels one after another, each row by row, as little-endian float32.

    Written here because pycolmap's NormalMap.from_array (4.2) keeps x, y and z together per pixel,
    which COLMAP then reads as whole planes: fusion saw scrambled normals and kept almost nothing.
    """
    planes = array.reshape(*array.shape[:2], -1).transpose(2, 0, 1)
    header = f"{array.shape[1]}&{array.shape[0]}&{planes.shape[0]}&".encode()
    path.write_bytes(header + np.ascontiguousarray(planes, "<f4").tobytes())


def sample(image: np.ndarray, x: np.ndarray, y: np.ndarray) -> np.ndarray:
    """Bilinear samples at image coordinates (COLMAP's: the top-left pixel's centre is 0.5, 0.5)."""
    return ndimage.map_coordinates(image, [y - 0.5, x - 0.5], order=1, mode="nearest")


def write_depth_maps(dense_dir: Path, alpha_dir: Path | None = None) -> int:
    """Writes a geometric depth and normal map for every photo of COLMAP's undistorted workspace.

    alpha_dir holds the object's outlines (vision.write_subject_masks): depth is kept on the
    object only. Lists the photos that got maps in stereo/fusion.cfg, for the fusion that comes
    next. Maps written before are kept, so a resumed run continues. Returns how many photos have maps.
    """
    import pycolmap

    from .vision import DEPTH, read_rgb, relative_depth, resize, session

    reconstruction = pycolmap.Reconstruction(str(dense_dir / "sparse"))
    stereo = dense_dir / "stereo"
    (stereo / "depth_maps").mkdir(parents=True, exist_ok=True)
    (stereo / "normal_maps").mkdir(parents=True, exist_ok=True)
    net = None
    made = []
    for image in sorted(reconstruction.images.values(), key=lambda i: i.name):
        depth_path = stereo / "depth_maps" / f"{image.name}.geometric.bin"
        normal_path = stereo / "normal_maps" / f"{image.name}.geometric.bin"
        if depth_path.is_file() and normal_path.is_file():
            made.append(image.name)
            continue
        net = net or session(DEPTH)
        rgb = read_rgb(dense_dir / "images" / image.name)
        disparity = relative_depth(net, rgb)
        camera = reconstruction.cameras[image.camera_id]
        to_map = np.diag([disparity.shape[1] / camera.width, disparity.shape[0] / camera.height, 1.0])
        calibration = to_map @ camera.calibration_matrix()

        pose = image.cam_from_world()
        ids = [p.point3D_id for p in image.points2D if p.has_point3D()]
        world = np.array([reconstruction.points3D[i].xyz for i in ids]).reshape(-1, 3)
        local = world @ np.asarray(pose.rotation.matrix()).T + np.asarray(pose.translation)
        local = local[local[:, 2] > 0]
        pixels = local @ calibration.T
        x, y = pixels[:, 0] / pixels[:, 2], pixels[:, 1] / pixels[:, 2]
        inside = (x >= 0) & (x < disparity.shape[1]) & (y >= 0) & (y < disparity.shape[0])
        fit = fit_inverse_depth(sample(disparity, x[inside], y[inside]), 1 / local[inside, 2])
        if fit is None:
            print(f"{image.name}: too few points to fit its depth; it is left out.")
            continue
        near, far = 0.5 * local[:, 2].min(), 2 * local[:, 2].max()
        depth = depth_map(disparity, *fit, near, far)
        if alpha_dir is not None and (alpha_dir / f"{image.name}.png").is_file():
            alpha = pycolmap.Bitmap.read(str(alpha_dir / f"{image.name}.png"), as_rgb=False).to_array()
            depth[resize(alpha.reshape(alpha.shape[:2]).astype(np.float32), *depth.shape) < 128] = 0
        if not depth.any():
            continue
        write_map(depth_path, depth)
        write_map(normal_path, normal_map(depth, calibration))
        made.append(image.name)
    (stereo / "fusion.cfg").write_text("".join(f"{name}\n" for name in made), encoding="utf-8")
    return len(made)
