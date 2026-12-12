"""Turns COLMAP's raw Poisson mesh into a model that is ready for the web.

Steps, in order:
1. turn it upright: COLMAP keeps the first photo's axes, so "up" is taken from the cameras, or
   from the floor or table the object stands on when the scan shows one (see `ground_plane`),
2. cut that floor away and stand the object on the ground at the origin (+Y up, base on y = 0,
   the glTF convention),
3. crop to the object: a vertical cylinder around the point all cameras looked at (or a given one);
   skipped when the object outlines already kept the surroundings out of the scan,
4. keep the largest connected piece (drops the floating fragments Poisson leaves around a scan),
5. scale it to true size when the real height is known (1 unit = 1 m),
6. with COLMAP's dense workspace and program: simplify by quadric edge collapse and paint a photo
   texture with COLMAP's mesh_texturer (Rafał's mesh-optimization and texturing idea);
   otherwise, or if that fails: reduce the triangle count by vertex clustering, keeping vertex colours,
7. write a GLB with the texture or vertex colours and normals, plus a manifest of its size and dimensions.

Usage: python -m photogrammetry_lib.postprocess raw.ply model.glb [--sparse DIR] [--workspace DIR] [--height-mm 245]
"""

import argparse
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
from collections.abc import Iterable
from dataclasses import dataclass, replace
from pathlib import Path

import numpy as np


DEFAULT_TARGET_TRIANGLES = 300_000
Y_UP = np.array([0.0, 1.0, 0.0])


@dataclass(frozen=True)
class Mesh:
    vertices: np.ndarray  # (N, 3) float64
    faces: np.ndarray  # (M, 3) int64
    colors: np.ndarray | None = None  # (N, 3) uint8, sRGB as photographed
    uvs: np.ndarray | None = None  # (N, 2) float, glTF texture coordinates (0, 0 = top left)


def ply_vertex_count(path: Path) -> int:
    """The vertex count from a PLY header, without reading the (often large) body."""
    with open(path, "rb") as ply:
        for line in ply:
            words = line.split()
            if words[:2] == [b"element", b"vertex"]:
                return int(words[2])
            if words[:1] == [b"end_header"]:
                break
    return 0


def poisson_depth(points: np.ndarray, *, cells_per_noise: float = 12.0, lowest: int = 5, highest: int = 11) -> int:
    """The Poisson octree depth that matches the cloud's noise, so the surface comes out smooth.

    Poisson meshing fits the surface on a grid over the cloud's bounding cube (10 % larger, as
    PoissonRecon pads it), halving the cell at each depth. Cells much finer than the scatter of the
    points around the true surface turn that scatter into lumps: depth 11 over a plush toy's room
    gave ~1 mm cells and a lumpy, cartoonish toy, where depth 9 (cells 12 times the noise) looked
    real. The noise is the median distance of points from the plane through their 16 nearest
    neighbours; cells are also kept at least twice the point spacing, and never finer than depth 11.
    """
    from scipy.spatial import cKDTree

    if len(points) < 100:
        return lowest
    rng = np.random.default_rng(0)  # the same cloud always gets the same depth
    sample = points[rng.choice(len(points), min(len(points), 20_000), replace=False)]
    distances, neighbours = cKDTree(points).query(sample, k=17)
    local = points[neighbours[:, 1:]] - points[neighbours[:, 1:]].mean(axis=1, keepdims=True)
    covariance = np.einsum("nki,nkj->nij", local, local) / 16
    noise = float(np.median(np.sqrt(np.clip(np.linalg.eigvalsh(covariance)[:, 0], 0, None))))
    cell = max(cells_per_noise * noise, 2 * float(np.median(distances[:, 1])), 1e-12)
    cube = 1.1 * float(np.ptp(points, axis=0).max())
    return int(np.clip(round(np.log2(max(cube / cell, 1.0))), lowest, highest))


def read_ply(path: Path) -> Mesh:
    from plyfile import PlyData

    ply = PlyData.read(str(path))
    vertex = ply["vertex"]
    vertices = np.column_stack([vertex["x"], vertex["y"], vertex["z"]]).astype(np.float64)
    names = set(vertex.data.dtype.names)
    colors = None
    if {"red", "green", "blue"} <= names:
        colors = np.column_stack([vertex["red"], vertex["green"], vertex["blue"]]).astype(np.uint8)
    faces = np.empty((0, 3), np.int64)
    if "face" in ply:
        face = ply["face"]
        prop = "vertex_indices" if "vertex_indices" in face.data.dtype.names else "vertex_index"
        faces = triangulate(face[prop])
    return Mesh(vertices, faces, colors)


def write_ply(path: Path, mesh: Mesh) -> None:
    from plyfile import PlyData, PlyElement

    fields = [("x", "f4"), ("y", "f4"), ("z", "f4")]
    if mesh.colors is not None:
        fields += [("red", "u1"), ("green", "u1"), ("blue", "u1")]
    vertex = np.empty(len(mesh.vertices), dtype=fields)
    vertex["x"], vertex["y"], vertex["z"] = mesh.vertices.T
    if mesh.colors is not None:
        vertex["red"], vertex["green"], vertex["blue"] = mesh.colors.T
    face = np.empty(len(mesh.faces), dtype=[("vertex_indices", "i4", (3,))])
    face["vertex_indices"] = mesh.faces
    PlyData([PlyElement.describe(vertex, "vertex"), PlyElement.describe(face, "face")]).write(str(path))


def triangulate(polygons: Iterable[np.ndarray]) -> np.ndarray:
    """Poisson output is all triangles; a polygon with more corners is split into a fan."""
    polygons = list(polygons)
    if polygons and all(len(p) == 3 for p in polygons):
        return np.asarray(np.stack(polygons), dtype=np.int64)
    triangles = [(p[0], p[i], p[i + 1]) for p in polygons for i in range(1, len(p) - 1)]
    return np.asarray(triangles, dtype=np.int64).reshape(-1, 3)


def compact(mesh: Mesh) -> Mesh:
    """Drops vertices no face uses and renumbers the faces."""
    used, faces = np.unique(mesh.faces, return_inverse=True)
    return Mesh(
        mesh.vertices[used],
        faces.reshape(-1, 3),
        None if mesh.colors is None else mesh.colors[used],
        None if mesh.uvs is None else mesh.uvs[used],
    )


def largest_component(mesh: Mesh) -> Mesh:
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components

    if len(mesh.faces) == 0:
        return mesh
    f = mesh.faces
    rows = np.concatenate([f[:, 0], f[:, 1], f[:, 2]])
    cols = np.concatenate([f[:, 1], f[:, 2], f[:, 0]])
    n = len(mesh.vertices)
    graph = coo_matrix((np.ones(len(rows), dtype=bool), (rows, cols)), shape=(n, n))
    _, labels = connected_components(graph, directed=False)
    face_labels = labels[f[:, 0]]
    biggest = np.bincount(face_labels).argmax()
    return compact(replace(mesh, faces=f[face_labels == biggest]))


def mean_camera_up(rotations: Iterable[np.ndarray]) -> np.ndarray:
    """The world's up direction, from cameras held upright.

    Each rotation maps world to camera coordinates. COLMAP's camera +Y points down the image,
    so a camera's up direction in the world is minus the second row of its rotation.
    """
    ups = np.array([-np.asarray(r, dtype=np.float64)[1] for r in rotations])
    if len(ups) == 0:
        raise ValueError("no cameras")
    mean = ups.mean(axis=0)
    length = np.linalg.norm(mean)
    if length < 1e-6:
        raise ValueError("the cameras disagree about which way is up")
    return mean / length


@dataclass(frozen=True)
class Cameras:
    rotations: np.ndarray  # (K, 3, 3) world -> camera
    centers: np.ndarray  # (K, 3) camera positions in the world
    # COLMAP's sparse points: they show the floor even when the object's outlines kept it out of
    # the dense cloud, and so the mesh.
    points: np.ndarray | None = None
    names: tuple[str, ...] = ()  # the photos' file names, one per camera
    lenses: np.ndarray | None = None  # (K, 2): vertical field of view in degrees, width / height

    @property
    def directions(self) -> np.ndarray:
        """Viewing direction of each camera in the world (COLMAP cameras look along +Z)."""
        return self.rotations[:, 2, :]


def cameras_from_sparse(sparse_dir: Path) -> Cameras:
    import pycolmap

    reconstruction = pycolmap.Reconstruction(str(sparse_dir))
    rotations, centers, names, lenses = [], [], [], []
    for image in reconstruction.images.values():
        pose = image.cam_from_world() if callable(image.cam_from_world) else image.cam_from_world
        rotation = np.asarray(pose.rotation.matrix())
        rotations.append(rotation)
        centers.append(-rotation.T @ np.asarray(pose.translation))
        camera = reconstruction.cameras[image.camera_id]
        names.append(image.name)
        lenses.append((np.degrees(2 * np.arctan(camera.height / (2 * camera.focal_length_y))), camera.width / camera.height))
    points = np.array([point.xyz for point in reconstruction.points3D.values()]).reshape(-1, 3)
    return Cameras(np.array(rotations), np.array(centers), points, tuple(names), np.array(lenses).reshape(-1, 2))


# COLMAP's cameras look down +Z with +Y down the photo; three.js cameras look down -Z with +Y up.
COLMAP_TO_THREE = np.diag([1.0, -1.0, -1.0])


def photo_poses(cameras: Cameras, frame: dict) -> list[dict]:
    """Where each photo was taken, in the model's frame (see the manifest's frame), for the viewer.

    `rotation` is the three.js camera's orientation, row by row: its columns are the camera's right,
    up and back directions. Lens distortion and an off-centre principal point are not corrected.
    """
    if cameras.lenses is None:
        return []
    rotation, scale, translation = np.asarray(frame["rotation"]), float(frame["scale"]), np.asarray(frame["translation"])
    poses = []
    for name, world_to_camera, center, (fov, aspect) in zip(cameras.names, cameras.rotations, cameras.centers, cameras.lenses, strict=True):
        poses.append({
            "name": name,
            "position": [round(float(v), 6) for v in scale * rotation @ center + translation],
            "rotation": [round(float(v), 6) for v in (rotation @ world_to_camera.T @ COLMAP_TO_THREE).ravel()],
            "fov": round(float(fov), 4),
            "aspect": round(float(aspect), 6),
        })
    return sorted(poses, key=lambda pose: pose["name"])


def convergence_point(centers: np.ndarray, directions: np.ndarray) -> np.ndarray:
    """The point closest to all viewing rays, in the least-squares sense: what the photographer circled."""
    eye = np.eye(3)
    a = np.zeros((3, 3))
    b = np.zeros(3)
    for center, direction in zip(centers, directions, strict=True):
        d = direction / np.linalg.norm(direction)
        projector = eye - np.outer(d, d)  # removes the part along the ray
        a += projector
        b += projector @ center
    return np.linalg.lstsq(a, b, rcond=None)[0]


def rotation_between(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """The rotation matrix that turns direction `a` onto direction `b` (Rodrigues' formula)."""
    a = np.asarray(a, dtype=np.float64) / np.linalg.norm(a)
    b = np.asarray(b, dtype=np.float64) / np.linalg.norm(b)
    v = np.cross(a, b)
    c = float(np.dot(a, b))
    if c < -1 + 1e-9:  # Opposite directions: half a turn about any axis at right angles to a.
        axis = np.cross(a, [1.0, 0.0, 0.0])
        if np.linalg.norm(axis) < 1e-6:
            axis = np.cross(a, [0.0, 0.0, 1.0])
        axis /= np.linalg.norm(axis)
        return 2 * np.outer(axis, axis) - np.eye(3)
    vx = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]])
    return np.eye(3) + vx + vx @ vx / (1 + c)


def ground_plane(vertices: np.ndarray, up: np.ndarray, *, share: float = 0.2, tolerance: float = 0.01, max_tilt: float = 35.0) -> tuple[np.ndarray, float, float] | None:
    """The floor or table the object stands on: (normal pointing up, its height along it, tolerance).

    A plane found by RANSAC that holds at least `share` of the vertices, tilts at most `max_tilt`
    degrees from `up` and has more of the rest above it than below, so a flat top of the object
    itself is not taken for the ground. None when the scan shows no such plane. Its normal is a
    better "up" than the cameras' mean: they look down at the object, which tilts their average.
    """
    rng = np.random.default_rng(0)  # the same scan always gives the same model
    points = vertices[rng.choice(len(vertices), min(len(vertices), 20_000), replace=False)]
    tol = tolerance * float(np.median(np.linalg.norm(points - np.median(points, axis=0), axis=1)))
    up = up / np.linalg.norm(up)
    best, best_count = None, 0
    for _ in range(300):
        a, b, c = points[rng.choice(len(points), 3, replace=False)]
        normal = np.cross(b - a, c - a)
        length = np.linalg.norm(normal)
        if length < 1e-12 or abs(normal @ up) < length * np.cos(np.radians(max_tilt)):
            continue  # three points in a line, or a wall
        count = np.count_nonzero(np.abs((points - a) @ normal) < tol * length)
        if count > best_count:
            best, best_count = (a, normal / length), count
    if best is None or best_count < share * len(points):
        return None
    on = points[np.abs((points - best[0]) @ best[1]) < tol]
    center = on.mean(axis=0)
    normal = np.linalg.svd(on - center)[2][-1]  # least-squares fit to the plane's points
    normal = normal if normal @ up > 0 else -normal
    height = (points - center) @ normal
    if normal @ up < np.cos(np.radians(max_tilt)) or np.count_nonzero(height > 3 * tol) <= np.count_nonzero(height < -3 * tol):
        return None
    return normal, float(center @ normal), tol


def orient_up(mesh: Mesh, up: np.ndarray) -> Mesh:
    return replace(mesh, vertices=mesh.vertices @ rotation_between(up, Y_UP).T)


def ground_offset(mesh: Mesh) -> np.ndarray:
    low, high = mesh.vertices.min(axis=0), mesh.vertices.max(axis=0)
    return np.array([(low[0] + high[0]) / 2, low[1], (low[2] + high[2]) / 2])


def stand_on_ground(mesh: Mesh) -> Mesh:
    """Centres the model over the origin with its lowest point on y = 0."""
    return replace(mesh, vertices=mesh.vertices - ground_offset(mesh))


def crop_cylinder(mesh: Mesh, x: float, z: float, radius: float) -> Mesh:
    """Keeps the faces whose corners all lie within `radius` of the vertical axis through (x, z)."""
    inside = (mesh.vertices[:, 0] - x) ** 2 + (mesh.vertices[:, 2] - z) ** 2 <= radius**2
    keep = inside[mesh.faces].all(axis=1)
    return compact(replace(mesh, faces=mesh.faces[keep]))


def auto_crop(cameras: Cameras, up: np.ndarray, offset: np.ndarray, share: float = 0.5) -> tuple[float, float, float]:
    """A crop cylinder around the point the cameras converge on, in the upright, grounded frame.

    The radius is `share` of the median horizontal camera distance: photographers stand back
    about twice the object's size, so this keeps the object and drops most of the surroundings.
    """
    rotation = rotation_between(up, Y_UP)
    target = rotation @ convergence_point(cameras.centers, cameras.directions) - offset
    centers = cameras.centers @ rotation.T - offset
    horizontal = np.hypot(centers[:, 0] - target[0], centers[:, 2] - target[2])
    return float(target[0]), float(target[2]), float(np.median(horizontal) * share)


def scale_to_height(mesh: Mesh, height_mm: float) -> tuple[Mesh, float]:
    extent = np.ptp(mesh.vertices[:, 1])
    if extent <= 0:
        raise ValueError("the model has no height to scale")
    factor = (height_mm / 1000) / extent
    return replace(mesh, vertices=mesh.vertices * factor), factor


def _cluster(mesh: Mesh, cell: float) -> Mesh:
    low = mesh.vertices.min(axis=0)
    keys = np.floor((mesh.vertices - low) / cell).astype(np.int64)
    dims = keys.max(axis=0) + 1
    if float(dims[0]) * float(dims[1]) * float(dims[2]) < 2**62:
        ids = (keys[:, 0] * dims[1] + keys[:, 1]) * dims[2] + keys[:, 2]
        _, inverse = np.unique(ids, return_inverse=True)
    else:
        _, inverse = np.unique(keys, axis=0, return_inverse=True)
    inverse = inverse.ravel()
    clusters = inverse.max() + 1

    counts = np.bincount(inverse, minlength=clusters).astype(np.float64)
    vertices = np.column_stack(
        [np.bincount(inverse, weights=mesh.vertices[:, k], minlength=clusters) / counts for k in range(3)]
    )
    colors = None
    if mesh.colors is not None:
        colors = np.column_stack(
            [np.bincount(inverse, weights=mesh.colors[:, k], minlength=clusters) / counts for k in range(3)]
        )
        colors = np.clip(np.rint(colors), 0, 255).astype(np.uint8)

    faces = inverse[mesh.faces]
    keep = (faces[:, 0] != faces[:, 1]) & (faces[:, 1] != faces[:, 2]) & (faces[:, 0] != faces[:, 2])
    faces = faces[keep]
    # The same triangle can appear twice after merging; keep one, with its original winding.
    _, first = np.unique(np.sort(faces, axis=1), axis=0, return_index=True)
    faces = faces[np.sort(first)]
    return compact(Mesh(vertices, faces, colors))


def decimate(mesh: Mesh, target_triangles: int) -> Mesh:
    """Vertex clustering: vertices in the same grid cell merge into their average.

    The cell size is found by bisection so the result has at most `target_triangles` faces.
    shortcut: clustering is cruder than quadric edge collapse; the viewer's meshopt step
    (viewer/scripts/optimize-glb.mjs) simplifies further with error control when it runs.
    """
    if len(mesh.faces) <= target_triangles:
        return mesh
    diagonal = float(np.linalg.norm(np.ptp(mesh.vertices, axis=0)))
    low, high = diagonal * 1e-6, diagonal / 8
    best = _cluster(mesh, high)
    for _ in range(14):
        cell = (low * high) ** 0.5
        candidate = _cluster(mesh, cell)
        if len(candidate.faces) > target_triangles:
            low = cell
        else:
            high, best = cell, candidate
    return best


def simplify(mesh: Mesh, target_triangles: int) -> Mesh:
    """Quadric edge collapse with pycolmap, as on Rafał's mesh-optimization branch.

    It keeps the shape better than clustering, but puts few vertices on flat parts and pycolmap
    drops the vertex colours, so it is only for meshes that get a texture.
    """
    mesh = replace(mesh, colors=None)
    if len(mesh.faces) <= target_triangles:
        return mesh
    import pycolmap

    options = pycolmap.MeshSimplificationOptions()
    options.target_face_ratio = target_triangles / len(mesh.faces)
    with tempfile.TemporaryDirectory() as folder:
        source, result = Path(folder) / "in.ply", Path(folder) / "out.ply"
        write_ply(source, mesh)
        pycolmap.simplify_mesh(source, result, options)
        return compact(read_ply(result))


def split_at_seams(mesh: Mesh, texcoords: np.ndarray) -> tuple[Mesh, np.ndarray]:
    """glTF has one UV per vertex, a textured PLY one per face corner: a vertex whose corners sit in
    different atlas patches becomes one vertex per patch. Returns the mesh with UVs, and for each new
    vertex the index of the vertex it came from."""
    corners = mesh.faces.ravel()
    rows = np.column_stack([corners, texcoords.astype(np.float64)])
    _, first, inverse = np.unique(rows, axis=0, return_index=True, return_inverse=True)
    parent = corners[first]
    return Mesh(mesh.vertices[parent], inverse.reshape(-1, 3), None, texcoords[first]), parent


def colmap_texture(mesh: Mesh, workspace: Path, program: str | None) -> tuple[Mesh, np.ndarray, bytes]:
    """Paints `mesh` (in COLMAP's frame) from the undistorted photos in the dense `workspace` with
    COLMAP's mesh_texturer, which has no pycolmap binding. Returns the mesh split at the atlas seams,
    its smooth normals and the atlas image."""
    from plyfile import PlyData

    if not program:
        raise RuntimeError("COLMAP's program was not found (set COLMAP_BIN or put colmap on the PATH)")
    with tempfile.TemporaryDirectory() as folder:
        source, out = Path(folder) / "mesh.ply", Path(folder) / "textured"
        write_ply(source, replace(mesh, colors=None))
        command = [program, "mesh_texturer", "--workspace_path", str(workspace), "--input_path", str(source), "--output_path", str(out)]
        subprocess.run(command, check=True)  # its log goes to the job log; the manifest JSON comes after
        ply = PlyData.read(str(out / "mesh.ply"), mmap=False)  # a mapped file cannot be deleted on Windows
        name = next((c.split(None, 1)[1] for c in ply.comments if c.startswith("TextureFile")), "texture.png")
        image = (out / name).read_bytes()
    welded = read_ply_geometry(ply)
    texcoords = np.stack(ply["face"]["texcoord"]).astype(np.float64).reshape(-1, 2)
    texcoords[:, 1] = 1 - texcoords[:, 1]  # COLMAP counts v from the image's bottom, glTF from its top
    textured, parent = split_at_seams(welded, texcoords)
    return textured, vertex_normals(welded)[parent], image


def read_ply_geometry(ply) -> Mesh:  # noqa: ANN001 - a plyfile.PlyData
    vertex = ply["vertex"]
    vertices = np.column_stack([vertex["x"], vertex["y"], vertex["z"]]).astype(np.float64)
    return Mesh(vertices, triangulate(ply["face"]["vertex_indices"]))


def vertex_normals(mesh: Mesh) -> np.ndarray:
    v, f = mesh.vertices, mesh.faces
    face_normals = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])  # length = 2 x area
    n = len(v)
    normals = np.zeros((n, 3))
    for corner in range(3):
        for axis in range(3):
            normals[:, axis] += np.bincount(f[:, corner], weights=face_normals[:, axis], minlength=n)
    length = np.linalg.norm(normals, axis=1, keepdims=True)
    normals = np.divide(normals, length, out=np.tile(Y_UP, (n, 1)), where=length > 0)
    return normals


def srgb_to_linear(colors: np.ndarray) -> np.ndarray:
    c = colors / 255.0
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def image_type(image: bytes) -> str:
    if image.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if image.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    raise ValueError("the texture must be a PNG or JPEG image")


def write_glb(path: Path, mesh: Mesh, name: str = "scan", texture: bytes | None = None, normals: np.ndarray | None = None) -> int:
    """Writes one triangle mesh as binary glTF 2.0 and returns the file size in bytes.

    With `texture` (PNG or JPEG bytes) and `mesh.uvs`, the image is embedded as the base colour.
    """
    positions = mesh.vertices.astype(np.float32)
    attributes: list[tuple[str, np.ndarray, int, str, bool]] = [
        ("POSITION", positions, 5126, "VEC3", False),
        ("NORMAL", (vertex_normals(mesh) if normals is None else normals).astype(np.float32), 5126, "VEC3", False),
    ]
    if texture is not None and mesh.uvs is not None:
        attributes.append(("TEXCOORD_0", mesh.uvs.astype(np.float32), 5126, "VEC2", False))
    if mesh.colors is not None:
        # glTF vertex colours are linear. 16-bit keeps dark tones free of banding; RGBA keeps
        # each vertex 4-byte aligned as the spec requires.
        linear = srgb_to_linear(mesh.colors)
        rgba = np.column_stack([linear, np.ones(len(linear))])
        attributes.append(("COLOR_0", np.rint(rgba * 65535).astype(np.uint16), 5123, "VEC4", True))
    indices = mesh.faces.astype(np.uint32).ravel()

    blob = bytearray()
    views: list[dict] = []
    accessors: list[dict] = []

    def add(data: np.ndarray, component: int, kind: str, target: int, normalized: bool = False) -> int:
        while len(blob) % 4:
            blob.append(0)
        raw = np.ascontiguousarray(data).tobytes()
        views.append({"buffer": 0, "byteOffset": len(blob), "byteLength": len(raw), "target": target})
        blob.extend(raw)
        accessor = {"bufferView": len(views) - 1, "componentType": component, "count": len(data), "type": kind}
        if normalized:
            accessor["normalized"] = True
        accessors.append(accessor)
        return len(accessors) - 1

    primitive_attributes = {}
    for semantic, data, component, kind, normalized in attributes:
        primitive_attributes[semantic] = add(data, component, kind, 34962, normalized)
    accessors[primitive_attributes["POSITION"]]["min"] = positions.min(axis=0).tolist()
    accessors[primitive_attributes["POSITION"]]["max"] = positions.max(axis=0).tolist()
    index_accessor = add(indices, 5125, "SCALAR", 34963)
    material = {
        "name": "scan",
        # The colours are the photographed surface, so the material adds no shine.
        "pbrMetallicRoughness": {"baseColorFactor": [1, 1, 1, 1], "metallicFactor": 0, "roughnessFactor": 1},
        "doubleSided": True,
    }
    images = {}
    if texture is not None and mesh.uvs is not None:
        while len(blob) % 4:
            blob.append(0)
        views.append({"buffer": 0, "byteOffset": len(blob), "byteLength": len(texture)})  # no target: an image
        blob.extend(texture)
        images = {
            "images": [{"bufferView": len(views) - 1, "mimeType": image_type(texture)}],
            # Linear filtering with mipmaps; clamped, because atlas patches end at their borders.
            "samplers": [{"magFilter": 9729, "minFilter": 9987, "wrapS": 33071, "wrapT": 33071}],
            "textures": [{"source": 0, "sampler": 0}],
        }
        material["pbrMetallicRoughness"]["baseColorTexture"] = {"index": 0}
    while len(blob) % 4:
        blob.append(0)

    gltf = {
        "asset": {"version": "2.0", "generator": "photogrammetry-lib postprocess"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0, "name": name}],
        "meshes": [
            {"name": name, "primitives": [{"attributes": primitive_attributes, "indices": index_accessor, "material": 0}]}
        ],
        "materials": [material],
        **images,
        "buffers": [{"byteLength": len(blob)}],
        "bufferViews": views,
        "accessors": accessors,
    }
    json_chunk = json.dumps(gltf, separators=(",", ":")).encode()
    json_chunk += b" " * (-len(json_chunk) % 4)
    total = 12 + 8 + len(json_chunk) + 8 + len(blob)
    with open(path, "wb") as out:
        out.write(struct.pack("<4sII", b"glTF", 2, total))
        out.write(struct.pack("<I4s", len(json_chunk), b"JSON"))
        out.write(json_chunk)
        out.write(struct.pack("<I4s", len(blob), b"BIN\x00"))
        out.write(blob)
    return total


def postprocess(
    mesh: Mesh,
    output: Path,
    *,
    up: np.ndarray | None = None,
    cameras: Cameras | None = None,
    crop: tuple[float, float, float] | None = None,
    height_mm: float | None = None,
    target_triangles: int = DEFAULT_TARGET_TRIANGLES,
    keep_fragments: bool = False,
    workspace: Path | None = None,
    outlined: bool = False,
) -> dict:
    """`crop` is (x, z, radius) in the upright, grounded frame; without it, `cameras` suggest one,
    unless the mesh was `outlined`: built from photos whose background the outlines masked.

    With `workspace` (COLMAP's dense folder) and COLMAP's program, the model gets a photo texture.
    """
    source_triangles = len(mesh.faces)
    # Only with cameras, like the crop: without them nothing says which side of a plane is up.
    ground = ground_plane(mesh.vertices, up) if cameras is not None and up is not None else None
    if ground is None and up is not None and cameras is not None and cameras.points is not None and len(cameras.points) >= 100:
        ground = ground_plane(cameras.points, up)  # the outlines left the floor out of the mesh
    if ground is not None:
        up = ground[0]
    rotation = np.eye(3) if up is None else rotation_between(up, Y_UP)
    mesh = replace(mesh, vertices=mesh.vertices @ rotation.T)
    if ground is not None:
        # Upright, the floor lies at y = its height. Otherwise it stays joined to the object and,
        # being bigger, is what the largest piece keeps.
        _, height, tol = ground
        above = mesh.vertices[:, 1] > height + 2 * tol
        mesh = compact(replace(mesh, faces=mesh.faces[above[mesh.faces].all(axis=1)]))
    offset = ground_offset(mesh)
    mesh = replace(mesh, vertices=mesh.vertices - offset)
    # The outlines already kept the room out: a crop could only cut the object (Jake's paws, lying
    # flat, reached past half the cameras' distance).
    if crop is None and cameras is not None and up is not None and not outlined:
        crop = auto_crop(cameras, up, offset)
    if crop is not None:
        cropped = crop_cylinder(mesh, *crop)
        if len(cropped.faces):
            mesh = cropped
        else:  # photos all taken from one side put the cameras' target off the object
            print("The crop held none of the surface, so the model is kept uncropped.", file=sys.stderr)
            crop = None
    if not keep_fragments:
        mesh = largest_component(mesh)
    kept_triangles = len(mesh.faces)
    scale = None
    if height_mm:
        mesh, scale = scale_to_height(mesh, height_mm)
    factor = scale or 1.0
    texture = normals = None
    if workspace is not None:
        try:
            slim = simplify(mesh, target_triangles)
            # The texturer projects the photos, so it works where their cameras are: COLMAP's frame.
            back = replace(slim, vertices=(slim.vertices / factor + offset) @ rotation)
            textured, normals, texture = colmap_texture(back, workspace, os.environ.get("COLMAP_BIN") or shutil.which("colmap"))
            normals = normals @ rotation.T
            mesh = replace(textured, vertices=(textured.vertices @ rotation.T - offset) * factor)
        except Exception as error:  # noqa: BLE001 - vertex colours still give a usable model
            print(f"No photo texture ({error}); the model keeps its vertex colours.", file=sys.stderr)
            texture = normals = None
    if texture is None:
        mesh = decimate(mesh, target_triangles)
    # Last, because simplifying moves vertices and could lift the base off the ground.
    grounded = ground_offset(mesh)  # for the frame in the manifest
    mesh = stand_on_ground(mesh)
    output.parent.mkdir(parents=True, exist_ok=True)
    size = write_glb(output, mesh, name=output.stem, texture=texture, normals=normals)
    extent = np.ptp(mesh.vertices, axis=0)
    return {
        "triangles": int(len(mesh.faces)),
        "vertices": int(len(mesh.vertices)),
        "textured": texture is not None,
        "source_triangles": int(source_triangles),
        "triangles_removed_by_crop_and_cleanup": int(source_triangles - kept_triangles),
        "crop": None if crop is None else [round(v, 4) for v in crop],
        "ground_removed": ground is not None,
        # True millimetres only when the height was given; otherwise COLMAP's arbitrary units x 1000.
        "dimensions_mm": [round(float(v) * 1000, 1) for v in extent] if scale else None,
        "true_scale": scale is not None,
        "scale": scale,
        "up": None if up is None else [float(v) for v in up],
        "file_size": size,
        # model = scale * rotation @ colmap + translation: puts anything from COLMAP's frame (the
        # Gaussian splats, see splats.py) where the model is.
        "frame": {
            "rotation": rotation.tolist(),
            "scale": factor,
            "translation": (-(factor * offset + grounded)).tolist(),
        },
        "bounds": [mesh.vertices.min(axis=0).tolist(), mesh.vertices.max(axis=0).tolist()],
    }


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Clean, orient, scale and slim a raw COLMAP mesh into a GLB.")
    parser.add_argument("input", type=Path, help="raw mesh (.ply)")
    parser.add_argument("output", type=Path, help="output model (.glb)")
    parser.add_argument("--sparse", type=Path, help="COLMAP sparse model folder; its cameras give the up direction")
    parser.add_argument("--up", type=float, nargs=3, metavar=("X", "Y", "Z"), help="up direction, instead of --sparse")
    parser.add_argument("--workspace", type=Path, help="COLMAP dense folder (undistorted photos); with COLMAP's program, paints a photo texture")
    parser.add_argument(
        "--crop",
        type=float,
        nargs=3,
        metavar=("X", "Z", "RADIUS"),
        help="keep a vertical cylinder in the upright, grounded frame (with --sparse: around the cameras' target)",
    )
    parser.add_argument("--no-crop", action="store_true", help="keep the surroundings")
    parser.add_argument("--height-mm", type=float, help="real height of the object, for true scale")
    parser.add_argument("--target-triangles", type=int, default=DEFAULT_TARGET_TRIANGLES)
    parser.add_argument("--keep-fragments", action="store_true", help="do not drop disconnected pieces")
    parser.add_argument("--json", action="store_true", help="print the manifest as JSON on the last line")
    args = parser.parse_args(argv)

    up = np.array(args.up) if args.up else None
    cameras = None
    if args.sparse:
        try:
            cameras = cameras_from_sparse(args.sparse)
            if up is None:
                up = mean_camera_up(cameras.rotations)
        except Exception as error:  # noqa: BLE001 - orientation is a nicety; a missing one must not fail the job
            print(f"Could not read the cameras: {error}", file=sys.stderr)

    print(f"Reading {args.input}")
    mesh = read_ply(args.input)
    print(f"Read {len(mesh.vertices):,} vertices and {len(mesh.faces):,} triangles")
    manifest = postprocess(
        mesh,
        args.output,
        up=up,
        cameras=None if args.no_crop else cameras,
        crop=None if args.no_crop or not args.crop else tuple(args.crop),
        height_mm=args.height_mm,
        target_triangles=args.target_triangles,
        keep_fragments=args.keep_fragments,
        workspace=args.workspace,
        # The outlines' fusion masks (photogrammetry.py's outline_dir), kept only when outlining worked.
        outlined=args.workspace is not None and (args.workspace / "masks").is_dir(),
    )
    if cameras is not None:
        manifest["photos"] = photo_poses(cameras, manifest["frame"])  # the viewer shows each photo in place
    kind = "a photo texture" if manifest["textured"] else "vertex colours"
    print(f"Wrote {args.output}: {manifest['triangles']:,} triangles with {kind}, {manifest['file_size'] / 1e6:.1f} MB")
    if args.json:
        print(json.dumps(manifest))


if __name__ == "__main__":
    main()
