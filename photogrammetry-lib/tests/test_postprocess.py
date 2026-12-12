import json
import struct
from dataclasses import replace
from pathlib import Path

import numpy as np
import pytest

from photogrammetry_lib.postprocess import (
    Cameras,
    Mesh,
    auto_crop,
    cameras_from_sparse,
    convergence_point,
    crop_cylinder,
    decimate,
    ground_plane,
    largest_component,
    main,
    mean_camera_up,
    orient_up,
    photo_poses,
    ply_vertex_count,
    poisson_depth,
    postprocess,
    read_ply,
    rotation_between,
    scale_to_height,
    split_at_seams,
    stand_on_ground,
    vertex_normals,
    write_glb,
)


def cube(center=(0.0, 0.0, 0.0), size=1.0) -> Mesh:
    corners = np.array([[x, y, z] for x in (0, 1) for y in (0, 1) for z in (0, 1)], dtype=float)
    faces = np.array(
        [[0, 1, 3], [0, 3, 2], [4, 6, 7], [4, 7, 5], [0, 4, 5], [0, 5, 1],
         [2, 3, 7], [2, 7, 6], [0, 2, 6], [0, 6, 4], [1, 5, 7], [1, 7, 3]]
    )  # fmt: skip
    return Mesh((corners - 0.5) * size + center, faces, np.full((8, 3), 200, np.uint8))


def merge(*meshes: Mesh) -> Mesh:
    offsets = np.cumsum([0] + [len(m.vertices) for m in meshes[:-1]])
    return Mesh(
        np.vstack([m.vertices for m in meshes]),
        np.vstack([m.faces + o for m, o in zip(meshes, offsets, strict=True)]),
        np.vstack([m.colors for m in meshes]),
    )


def sphere(rings=60, segments=120) -> Mesh:
    theta = np.linspace(0, np.pi, rings)
    phi = np.linspace(0, 2 * np.pi, segments, endpoint=False)
    t, p = np.meshgrid(theta, phi, indexing="ij")
    vertices = np.column_stack([np.sin(t).ravel() * np.cos(p).ravel(), np.cos(t).ravel(), np.sin(t).ravel() * np.sin(p).ravel()])
    faces = []
    for i in range(rings - 1):
        for j in range(segments):
            a, b = i * segments + j, i * segments + (j + 1) % segments
            c, d = a + segments, b + segments
            faces += [[a, b, c], [b, d, c]]  # counter-clockwise seen from outside
    colors = np.tile([[120, 80, 40]], (len(vertices), 1)).astype(np.uint8)
    return Mesh(vertices, np.array(faces), colors)


def test_largest_component_drops_floating_fragments() -> None:
    big = cube(size=2.0)
    fragment = cube(center=(5, 5, 5), size=0.1)
    kept = largest_component(merge(big, fragment))
    assert len(kept.faces) == 12
    assert len(kept.vertices) == 8
    assert np.allclose(kept.vertices.max(axis=0), [1, 1, 1])


def test_mean_camera_up_from_upright_cameras() -> None:
    # Identity rotation: the camera looks down +Z with +Y pointing down, so world up is -Y.
    assert np.allclose(mean_camera_up([np.eye(3), np.eye(3)]), [0, -1, 0])
    # A camera rolled 90 degrees about its viewing axis still averages to a sensible up.
    rolled = np.array([[0, -1, 0], [1, 0, 0], [0, 0, 1]], dtype=float)
    up = mean_camera_up([np.eye(3), rolled])
    assert np.isclose(np.linalg.norm(up), 1)
    with pytest.raises(ValueError, match="disagree"):
        mean_camera_up([np.eye(3), np.diag([1.0, -1.0, -1.0])])


@pytest.mark.parametrize("up", [[0, -1, 0], [1, 0, 0], [0.2014, -0.6971, -0.6881], [0, 1, 0]])
def test_rotation_between_turns_up_onto_y(up) -> None:
    rotation = rotation_between(np.array(up, dtype=float), np.array([0.0, 1.0, 0.0]))
    assert np.allclose(rotation @ (np.array(up) / np.linalg.norm(up)), [0, 1, 0])
    assert np.allclose(rotation @ rotation.T, np.eye(3))  # a pure rotation
    assert np.isclose(np.linalg.det(rotation), 1)


def test_orient_and_stand_on_ground() -> None:
    tall = Mesh(np.array([[0, 0, 0], [0, -2, 0], [1, 0, 0]], dtype=float), np.array([[0, 1, 2]]))
    upright = stand_on_ground(orient_up(tall, np.array([0.0, -1.0, 0.0])))
    assert np.isclose(upright.vertices[:, 1].min(), 0)
    assert np.isclose(np.ptp(upright.vertices[:, 1]), 2)
    low, high = upright.vertices.min(axis=0), upright.vertices.max(axis=0)
    assert np.isclose(low[0] + high[0], 0) and np.isclose(low[2] + high[2], 0)


def test_scale_to_height_gives_true_millimetres() -> None:
    scaled, factor = scale_to_height(cube(size=4.0), 250)
    assert np.isclose(np.ptp(scaled.vertices[:, 1]), 0.25)
    assert np.isclose(factor, 0.0625)


def test_decimate_meets_the_target_without_broken_faces() -> None:
    mesh = sphere()
    reduced = decimate(mesh, 2000)
    assert 500 < len(reduced.faces) <= 2000
    f = reduced.faces
    assert np.all((f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 0] != f[:, 2]))
    assert f.max() < len(reduced.vertices)
    assert np.all(reduced.colors == [120, 80, 40])  # averaging equal colours keeps them
    assert decimate(mesh, 10**9) is mesh


def test_vertex_normals_point_outwards_on_a_sphere() -> None:
    mesh = sphere(20, 40)
    normals = vertex_normals(mesh)
    outward = np.einsum("ij,ij->i", normals, mesh.vertices)
    assert np.mean(outward > 0.9) > 0.95


def read_glb(path: Path) -> tuple[dict, bytes]:
    data = path.read_bytes()
    magic, version, length = struct.unpack_from("<4sII", data)
    assert (magic, version, length) == (b"glTF", 2, len(data))
    json_length, kind = struct.unpack_from("<I4s", data, 12)
    assert kind == b"JSON"
    gltf = json.loads(data[20 : 20 + json_length])
    bin_length, kind = struct.unpack_from("<I4s", data, 20 + json_length)
    assert kind == b"BIN\x00"
    return gltf, data[28 + json_length : 28 + json_length + bin_length]


def test_write_glb_produces_a_valid_binary_gltf(tmp_path: Path) -> None:
    mesh = cube()
    path = tmp_path / "cube.glb"
    size = write_glb(path, mesh)
    assert size == path.stat().st_size
    gltf, blob = read_glb(path)
    primitive = gltf["meshes"][0]["primitives"][0]
    assert set(primitive["attributes"]) == {"POSITION", "NORMAL", "COLOR_0"}
    position = gltf["accessors"][primitive["attributes"]["POSITION"]]
    assert position["count"] == 8 and position["min"] == [-0.5] * 3 and position["max"] == [0.5] * 3
    assert gltf["accessors"][primitive["indices"]]["count"] == 36
    assert all(view["byteOffset"] % 4 == 0 for view in gltf["bufferViews"])
    assert len(blob) == gltf["buffers"][0]["byteLength"]


def test_read_ply_reads_colours_and_faces(tmp_path: Path) -> None:
    path = tmp_path / "quad.ply"
    path.write_text(
        "ply\nformat ascii 1.0\nelement vertex 4\nproperty float x\nproperty float y\nproperty float z\n"
        "property uchar red\nproperty uchar green\nproperty uchar blue\nelement face 1\n"
        "property list uchar int vertex_indices\nend_header\n"
        "0 0 0 255 0 0\n1 0 0 0 255 0\n1 1 0 0 0 255\n0 1 0 9 9 9\n4 0 1 2 3\n"
    )
    mesh = read_ply(path)
    assert mesh.faces.tolist() == [[0, 1, 2], [0, 2, 3]]  # the quad becomes two triangles
    assert mesh.colors[0].tolist() == [255, 0, 0]


def test_postprocess_end_to_end_reports_true_dimensions(tmp_path: Path) -> None:
    scan = merge(sphere(), cube(center=(9, 9, 9), size=0.2))
    manifest = postprocess(scan, tmp_path / "model.glb", up=np.array([0.0, -1.0, 0.0]), height_mm=300, target_triangles=4000)
    assert manifest["triangles_removed_by_crop_and_cleanup"] == 12
    assert manifest["triangles"] <= 4000
    assert manifest["true_scale"] is True
    assert manifest["dimensions_mm"][1] == pytest.approx(300, rel=0.02)
    gltf, _ = read_glb(tmp_path / "model.glb")
    position = gltf["accessors"][gltf["meshes"][0]["primitives"][0]["attributes"]["POSITION"]]
    assert position["min"][1] == pytest.approx(0, abs=1e-6)  # standing on the ground


def test_cli_prints_the_manifest_as_json(tmp_path: Path, capsys) -> None:
    path = tmp_path / "tri.ply"
    path.write_text(
        "ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\n"
        "element face 1\nproperty list uchar int vertex_indices\nend_header\n0 0 0\n1 0 0\n0 1 0\n3 0 1 2\n"
    )
    main([str(path), str(tmp_path / "tri.glb"), "--up", "0", "1", "0", "--json"])
    manifest = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert manifest["triangles"] == 1 and manifest["dimensions_mm"] is None


def test_convergence_point_finds_what_the_cameras_circled() -> None:
    target = np.array([1.0, 2.0, 3.0])
    angles = np.linspace(0, 2 * np.pi, 12, endpoint=False)
    centers = target + np.column_stack([5 * np.cos(angles), np.full(12, 1.5), 5 * np.sin(angles)])
    directions = target - centers
    assert np.allclose(convergence_point(centers, directions), target, atol=1e-9)


def test_crop_cylinder_keeps_only_the_object() -> None:
    scene = merge(cube(size=1.0), cube(center=(6, 0, 0), size=1.0))
    kept = crop_cylinder(scene, 0.0, 0.0, 1.0)
    assert len(kept.faces) == 12
    assert kept.vertices[:, 0].max() <= 0.5


def test_auto_crop_centres_on_the_cameras_target() -> None:
    angles = np.linspace(0, 2 * np.pi, 16, endpoint=False)
    centers = np.column_stack([4 * np.cos(angles), np.full(16, 1.0), 4 * np.sin(angles)])
    rotations = []
    for center in centers:
        forward = -center / np.linalg.norm(center)  # looking at the origin
        down = np.array([0.0, -1.0, 0.0])
        right = np.cross(down, forward)
        right /= np.linalg.norm(right)
        down = np.cross(forward, right)
        rotations.append(np.vstack([right, down, forward]))  # rows: camera x, y, z in the world
    cameras = Cameras(np.array(rotations), centers)
    assert np.allclose(mean_camera_up(cameras.rotations), [0, 1, 0], atol=1e-6)
    x, z, radius = auto_crop(cameras, np.array([0.0, 1.0, 0.0]), np.zeros(3))
    assert abs(x) < 1e-6 and abs(z) < 1e-6
    assert radius == pytest.approx(2.0)


def floor(size=8.0, cells=60, y=0.0) -> Mesh:
    """A flat grid of `cells` x `cells` squares at height `y`."""
    ticks = np.linspace(-size / 2, size / 2, cells + 1)
    x, z = np.meshgrid(ticks, ticks, indexing="ij")
    vertices = np.column_stack([x.ravel(), np.full(x.size, y), z.ravel()])
    i, j = np.meshgrid(np.arange(cells), np.arange(cells), indexing="ij")
    a = (i * (cells + 1) + j).ravel()
    faces = np.vstack([np.column_stack([a, a + 1, a + cells + 1]), np.column_stack([a + 1, a + cells + 2, a + cells + 1])])
    return Mesh(vertices, faces, np.full((len(vertices), 3), 90, np.uint8))


def orbit(up_error_deg: float) -> Cameras:
    """16 cameras circling the origin from above, rolled so their mean up is off by `up_error_deg`."""
    tilt = rotation_between(np.array([0.0, 1.0, 0.0]), [np.sin(np.radians(up_error_deg)), np.cos(np.radians(up_error_deg)), 0.0])
    angles = np.linspace(0, 2 * np.pi, 16, endpoint=False)
    centers = np.column_stack([4 * np.cos(angles), np.full(16, 3.0), 4 * np.sin(angles)])
    rotations = []
    for center in centers:
        forward = -center / np.linalg.norm(center)
        right = np.cross(tilt @ [0.0, -1.0, 0.0], forward)
        right /= np.linalg.norm(right)
        rotations.append(np.vstack([right, np.cross(forward, right), forward]))
    return Cameras(np.array(rotations), centers)


def test_ground_plane_is_found_under_the_object_and_nowhere_else() -> None:
    object_on_floor = merge(floor(), Mesh(sphere().vertices + np.array([0, 1, 0]), sphere().faces, sphere().colors))
    normal, height, _ = ground_plane(object_on_floor.vertices, np.array([0.2, 1.0, 0.0]))
    assert np.allclose(normal, [0, 1, 0], atol=1e-6)
    assert height == pytest.approx(0, abs=1e-3)

    up = np.array([0.0, 1.0, 0.0])
    assert ground_plane(sphere().vertices, up) is None  # no plane at all
    wall = Mesh(floor().vertices[:, [1, 0, 2]], floor().faces, floor().colors)  # the plane x = 0: no floor
    assert ground_plane(merge(wall, sphere()).vertices, up) is None
    # The flat top of an object on its own: nearly everything else is below it.
    assert ground_plane(merge(floor(size=2, y=1), Mesh(sphere().vertices * [1, 3, 1], sphere().faces, sphere().colors)).vertices, up) is None


def test_postprocess_cuts_the_floor_away_and_stands_the_object_on_it(tmp_path: Path) -> None:
    ball = Mesh(sphere().vertices * 0.5 + [0, 0.5, 0], sphere().faces, sphere().colors)  # 1 wide, on the floor
    scan = merge(floor(cells=100), ball)  # more triangles than the ball: without the cut, the floor wins
    cameras = orbit(up_error_deg=12)
    camera_up = mean_camera_up(cameras.rotations)
    assert np.degrees(np.arccos(camera_up @ [0, 1, 0])) > 8  # the cameras alone get "up" wrong

    manifest = postprocess(scan, tmp_path / "model.glb", up=camera_up, cameras=cameras, target_triangles=10**6)
    assert manifest["ground_removed"] is True
    assert np.allclose(manifest["up"], [0, 1, 0], atol=1e-6)  # the floor's normal won
    gltf, _ = read_glb(tmp_path / "model.glb")
    position = gltf["accessors"][gltf["meshes"][0]["primitives"][0]["attributes"]["POSITION"]]
    width = np.subtract(position["max"], position["min"])
    assert width[[0, 2]] == pytest.approx([1, 1], abs=0.02)  # the ball, not the 8-wide floor
    assert 0.9 < width[1] < 1  # only the sliver that touched the floor is gone

    kept = postprocess(scan, tmp_path / "all.glb", up=np.array([0.0, 1.0, 0.0]))  # without cameras: as before
    assert kept["ground_removed"] is False
    assert kept["triangles"] == len(scan.faces) - len(ball.faces)


def test_the_sparse_points_give_up_when_the_outlines_kept_the_floor_out(tmp_path: Path) -> None:
    ball = Mesh(sphere().vertices * 0.5 + [0, 0.5, 0], sphere().faces, sphere().colors)  # no floor in it
    seen = merge(floor(cells=40), ball).vertices  # COLMAP's sparse points still show the floor
    cameras = replace(orbit(up_error_deg=12), points=seen)

    manifest = postprocess(ball, tmp_path / "model.glb", up=mean_camera_up(cameras.rotations), cameras=cameras, target_triangles=10**6)

    assert np.allclose(manifest["up"], [0, 1, 0], atol=1e-6)  # the floor's normal, not the cameras' 12° off
    assert manifest["ground_removed"] is True


def test_ply_vertex_count_reads_only_the_header(tmp_path: Path) -> None:
    header = "ply\nformat binary_little_endian 1.0\nelement vertex {}\nproperty float x\nend_header\n"
    empty = tmp_path / "empty.ply"
    empty.write_bytes(header.format(0).encode())
    points = tmp_path / "points.ply"
    points.write_bytes(header.format(3).encode() + bytes(12))

    assert ply_vertex_count(empty) == 0
    assert ply_vertex_count(points) == 3


def test_split_at_seams_gives_one_vertex_per_atlas_patch() -> None:
    quad = Mesh(np.array([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], dtype=float), np.array([[0, 1, 2], [0, 2, 3]]))
    same = np.array([[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]], dtype=float)
    split, parent = split_at_seams(quad, same)
    assert len(split.vertices) == 4  # shared corners with the same UV stay shared

    seam = same.copy()
    seam[3:5] += 2  # the second triangle lies in another patch of the atlas
    split, parent = split_at_seams(quad, seam)
    assert len(split.vertices) == 6
    assert np.allclose(split.vertices, quad.vertices[parent])
    assert np.allclose(split.uvs[split.faces.ravel()], seam)  # every corner keeps its own UV


PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


def test_write_glb_embeds_the_texture(tmp_path: Path) -> None:
    mesh = Mesh(cube().vertices, cube().faces, None, np.zeros((8, 2)))
    write_glb(tmp_path / "t.glb", mesh, texture=PNG_BYTES)
    gltf, blob = read_glb(tmp_path / "t.glb")
    assert "TEXCOORD_0" in gltf["meshes"][0]["primitives"][0]["attributes"]
    assert gltf["materials"][0]["pbrMetallicRoughness"]["baseColorTexture"] == {"index": 0}
    view = gltf["bufferViews"][gltf["images"][0]["bufferView"]]
    assert gltf["images"][0]["mimeType"] == "image/png" and "target" not in view
    assert blob[view["byteOffset"] : view["byteOffset"] + view["byteLength"]] == PNG_BYTES


def fake_texturer(received: list):  # noqa: ANN201
    """Stands in for `colmap mesh_texturer`: one atlas patch per face, UV = the corner's x and z."""
    from plyfile import PlyData, PlyElement

    def run(command, check):  # noqa: ANN001, ANN202
        args = dict(zip(command[2::2], command[3::2], strict=True))
        ply = PlyData.read(args["--input_path"])
        vertices = np.column_stack([ply["vertex"][k] for k in "xyz"])
        received.append(vertices)
        faces = np.stack(ply["face"]["vertex_indices"])
        face = np.empty(len(faces), dtype=[("vertex_indices", "i4", (3,)), ("texcoord", "f4", (6,))])
        face["vertex_indices"] = faces
        face["texcoord"] = vertices[faces][:, :, [0, 2]].reshape(-1, 6)
        out = Path(args["--output_path"])
        out.mkdir()
        PlyData([PlyElement.describe(ply["vertex"].data, "vertex"), PlyElement.describe(face, "face")], comments=["TextureFile atlas.png"]).write(str(out / "mesh.ply"))
        (out / "atlas.png").write_bytes(PNG_BYTES)

    return run


def test_postprocess_textures_in_colmaps_frame_and_falls_back_without_colmap(tmp_path: Path, monkeypatch) -> None:
    import subprocess

    scan = Mesh(sphere(20, 40).vertices * 3 + [1, 2, 3], sphere(20, 40).faces, sphere(20, 40).colors)
    options = dict(up=np.array([0.0, 0.0, 1.0]), height_mm=120, target_triangles=10**6)
    plain = postprocess(scan, tmp_path / "plain.glb", **options)

    received: list = []
    monkeypatch.setenv("COLMAP_BIN", "colmap")
    monkeypatch.setattr(subprocess, "run", fake_texturer(received))
    textured = postprocess(scan, tmp_path / "textured.glb", workspace=tmp_path, **options)

    assert textured["textured"] is True and plain["textured"] is False
    assert np.allclose(received[0], scan.vertices, atol=1e-5)  # the texturer saw COLMAP's frame
    assert textured["dimensions_mm"] == plain["dimensions_mm"]  # and the result was turned back
    gltf, _ = read_glb(tmp_path / "textured.glb")
    assert "TEXCOORD_0" in gltf["meshes"][0]["primitives"][0]["attributes"]

    monkeypatch.delenv("COLMAP_BIN")
    monkeypatch.setenv("PATH", "")
    assert postprocess(scan, tmp_path / "none.glb", workspace=tmp_path, **options)["textured"] is False


def test_a_crop_that_misses_the_object_is_skipped(tmp_path: Path) -> None:
    # Photos all taken from one side (a relief on a wall) give a target off the object; the crop
    # around it held nothing, and the job failed with a numpy error after a long reconstruction.
    ball = Mesh(sphere().vertices + np.array([20.0, 0, 0]), sphere().faces, sphere().colors)
    cameras = orbit(up_error_deg=0)
    manifest = postprocess(ball, tmp_path / "model.glb", up=mean_camera_up(cameras.rotations), cameras=cameras)
    assert manifest["crop"] is None
    assert manifest["triangles"] == len(ball.faces)


def test_after_the_outlines_the_crop_cuts_nothing(tmp_path: Path) -> None:
    # Jake's paws lie flat on the floor and reached past the crop (half the cameras' distance), which
    # cut all four off. The outlines already kept the room out, so nothing needs cropping.
    long_object = Mesh(sphere().vertices * [3, 0.5, 0.5] + [0, 0.5, 0], sphere().faces, sphere().colors)  # 6 long
    cameras = orbit(up_error_deg=0)  # 4 away: the crop's radius is 2
    options = {"up": mean_camera_up(cameras.rotations), "cameras": cameras, "target_triangles": 10**6}

    cropped = postprocess(long_object, tmp_path / "cropped.glb", **options)
    whole = postprocess(long_object, tmp_path / "whole.glb", outlined=True, **options)

    assert np.ptp(np.array(cropped["bounds"])[:, 0]) < 4.1  # without outlines, as before
    assert np.ptp(np.array(whole["bounds"])[:, 0]) == pytest.approx(6, abs=0.01)
    assert whole["crop"] is None


def test_poisson_depth_follows_the_noise_of_the_cloud() -> None:
    # A 1 x 1 sheet sampled every 2 mm: the noisier its points, the coarser the grid that fits it.
    u, v = np.meshgrid(np.linspace(0, 1, 500), np.linspace(0, 1, 500))
    sheet = np.column_stack([u.ravel(), v.ravel(), np.zeros(u.size)])
    rng = np.random.default_rng(0)
    depths = [poisson_depth(sheet + [0, 0, 1] * rng.normal(0, noise, (len(sheet), 1))) for noise in (0.0, 0.001, 0.004)]
    assert depths[0] == 8  # clean: cells of twice the 2 mm spacing, 1.1 / 0.004 = 2 ** 8.1
    assert depths[0] > depths[1] > depths[2]
    assert poisson_depth(np.zeros((10, 3))) == 5  # too few points to judge: the coarsest
    assert poisson_depth(sheet * 1000) <= 11  # never finer than depth 11, however dense


def test_the_manifest_frame_puts_colmaps_points_where_the_model_is(tmp_path: Path) -> None:
    scan = sphere()
    manifest = postprocess(scan, tmp_path / "model.glb", up=np.array([0.3, -1.0, 0.2]), height_mm=300, target_triangles=10**6)
    frame = manifest["frame"]
    moved = frame["scale"] * scan.vertices @ np.asarray(frame["rotation"]).T + frame["translation"]
    np.testing.assert_allclose(moved.min(axis=0), manifest["bounds"][0], atol=1e-9)
    np.testing.assert_allclose(moved.max(axis=0), manifest["bounds"][1], atol=1e-9)
    assert manifest["bounds"][0][1] == pytest.approx(0, abs=1e-9)  # on the ground


def test_photo_poses_place_each_camera_in_the_models_frame_as_a_threejs_camera() -> None:
    turn = rotation_between(np.array([0.0, 0.0, 1.0]), np.array([1.0, 0.0, 0.0]))  # COLMAP +Z -> model +X
    world_to_camera = rotation_between(np.array([0.0, 0.0, 1.0]), np.array([0.0, 0.6, 0.8])).T  # looks along (0, .6, .8)
    cameras = Cameras(
        np.array([world_to_camera]), np.array([[1.0, 2.0, 3.0]]), names=("0001.jpg",), lenses=np.array([[50.0, 1.5]])
    )
    frame = {"rotation": turn.tolist(), "scale": 2.0, "translation": [0.0, 1.0, 0.0]}
    (pose,) = photo_poses(cameras, frame)
    np.testing.assert_allclose(pose["position"], 2 * turn @ [1.0, 2.0, 3.0] + [0, 1, 0], atol=1e-6)
    basis = np.reshape(pose["rotation"], (3, 3))
    np.testing.assert_allclose(-basis[:, 2], turn @ [0.0, 0.6, 0.8], atol=1e-6)  # three.js looks down -Z
    np.testing.assert_allclose(basis[:, 1], turn @ -world_to_camera[1], atol=1e-6)  # COLMAP's +Y is down
    assert np.linalg.det(basis) == pytest.approx(1)
    assert (pose["name"], pose["fov"], pose["aspect"]) == ("0001.jpg", 50.0, 1.5)
    assert photo_poses(Cameras(np.zeros((0, 3, 3)), np.zeros((0, 3))), frame) == []


def test_the_sparse_model_gives_each_photo_its_name_and_field_of_view(tmp_path: Path) -> None:
    pycolmap = pytest.importorskip("pycolmap")
    reconstruction = pycolmap.Reconstruction()
    reconstruction.add_camera_with_trivial_rig(pycolmap.Camera(model="PINHOLE", width=400, height=300, params=[320, 300, 200, 150], camera_id=1))
    reconstruction.add_image_with_trivial_frame(pycolmap.Image(name="0007.jpg", points2D=[], camera_id=1, image_id=1), pycolmap.Rigid3d())
    reconstruction.write(str(tmp_path))
    cameras = cameras_from_sparse(tmp_path)
    assert cameras.names == ("0007.jpg",)
    np.testing.assert_allclose(cameras.lenses, [[np.degrees(2 * np.arctan(150 / 300)), 4 / 3]])
