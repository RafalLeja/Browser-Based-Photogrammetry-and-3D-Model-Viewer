import struct
import subprocess
import sys
from pathlib import Path

import bpy


def read_ply(path: Path):
    with open(path, "rb") as f:
        header = []
        while True:
            line = f.readline()
            if not line:
                raise ValueError("Unexpected EOF in PLY header")

            line = line.decode("ascii").strip()
            header.append(line)

            if line == "end_header":
                break

        header_text = "\n".join(header)

        if "format binary_little_endian 1.0" not in header_text:
            raise ValueError("Expected binary little-endian PLY")

        vertex_count = None
        face_count = None

        for line in header:
            parts = line.split()
            if len(parts) == 3 and parts[0] == "element":
                if parts[1] == "vertex":
                    vertex_count = int(parts[2])
                elif parts[1] == "face":
                    face_count = int(parts[2])

        if vertex_count is None or face_count is None:
            raise ValueError("Missing vertex or face elements")

        # Read all vertices in one bulk read
        vertex_data = f.read(vertex_count * 12)
        if len(vertex_data) != vertex_count * 12:
            raise ValueError("Unexpected EOF in vertex data")

        vertices = list(struct.iter_unpack("<fff", vertex_data))

        # Read the remaining binary data in one go and parse faces from it.
        # Face layout:
        #   uchar vertex_count
        #   int32 vertex_indices[vertex_count]
        #   uchar texcoord_count
        #   float texcoords[texcoord_count]
        buf = f.read()
        offset = 0
        faces = []
        face_uvs = []

        for face_idx in range(face_count):
            if offset + 1 > len(buf):
                raise ValueError("Unexpected EOF in face data")

            n = buf[offset]
            offset += 1

            if offset + n * 4 > len(buf):
                raise ValueError("Unexpected EOF in face indices")

            indices = struct.unpack_from("<" + "i" * n, buf, offset)
            offset += n * 4

            if offset + 1 > len(buf):
                raise ValueError("Missing face UV count")

            uv_count = buf[offset]
            offset += 1

            if uv_count != n * 2:
                raise ValueError(f"Face {face_idx}: expected {n * 2} UV values, got {uv_count}")

            if offset + uv_count * 4 > len(buf):
                raise ValueError("Unexpected EOF in face UVs")

            uv_values = struct.unpack_from("<" + "f" * uv_count, buf, offset)
            offset += uv_count * 4

            uvs = [(uv_values[i], uv_values[i + 1]) for i in range(0, uv_count, 2)]

            faces.append(indices)
            face_uvs.append(uvs)

    return vertices, faces, face_uvs


def create_mesh(vertices, faces, face_uvs):
    mesh = bpy.data.meshes.new("COLMAP_Mesh")
    mesh.from_pydata(vertices, [], faces)
    mesh.update()

    # Create UV layer
    uv_layer = mesh.uv_layers.new(name="UVMap")

    # Assign per-face UV coordinates to per-loop UV coordinates
    for polygon, uvs in zip(mesh.polygons, face_uvs, strict=False):
        if len(polygon.loop_indices) != len(uvs):
            raise RuntimeError("Face loop / UV count mismatch")

        for loop_index, uv in zip(polygon.loop_indices, uvs, strict=False):
            uv_layer.data[loop_index].uv = uv

    obj = bpy.data.objects.new("COLMAP_Mesh", mesh)
    bpy.context.collection.objects.link(obj)

    return obj


def assign_texture(obj, texture_path: Path):
    material = bpy.data.materials.new("COLMAP_Material")

    nodes = material.node_tree.nodes
    links = material.node_tree.links

    bsdf = nodes.get("Principled BSDF")

    tex = nodes.new("ShaderNodeTexImage")
    tex.image = bpy.data.images.load(str(texture_path), check_existing=True)
    tex.image.pack()

    links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])

    obj.data.materials.append(material)


def _clear_scene():
    """Remove any leftover default-scene and previously imported objects."""
    for obj in list(bpy.data.objects):
        if obj.name == "COLMAP_Mesh" or obj.name == "Cube":
            bpy.data.objects.remove(obj)

    for mesh in list(bpy.data.meshes):
        if mesh.users == 0:
            bpy.data.meshes.remove(mesh)

    for material in list(bpy.data.materials):
        if material.users == 0:
            bpy.data.materials.remove(material)

    for image in list(bpy.data.images):
        if image.users == 0:
            bpy.data.images.remove(image)


def export_glb(texture_dir_path: Path) -> None:
    mesh_path = texture_dir_path / "mesh.ply"
    texture_path = texture_dir_path / "texture.png"
    output_path = texture_dir_path / "mesh.glb"

    _clear_scene()

    vertices, faces, face_uvs = read_ply(mesh_path)

    # COLMAP keeps models in its camera frame (+Y down, +Z forward), while
    # Blender is Z-up and the glTF exporter is Y-up. Rotate -90 degrees about X
    # so the model's up axis (-Y) maps to +Z and the exported model stands
    # upright in Y-up viewers.
    vertices = [(x, z, -y) for x, y, z in vertices]

    obj = create_mesh(vertices, faces, face_uvs)
    assign_texture(obj, texture_path)

    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)

    bpy.ops.export_scene.gltf(
        filepath=str(output_path),
        export_format="GLB",
        use_selection=True,
        export_image_format="AUTO",
    )


def bake_texture(texture_dir_path: Path) -> None:
    """Export the GLB in a separate process.

    ``bpy.context`` is only fully populated on the thread that imported bpy. The pipeline runs
    its steps in worker threads, where the glTF exporter fails because the context has no
    window or active object, so the export gets its own process and main thread.
    """
    subprocess.run(
        [sys.executable, str(Path(__file__).resolve()), str(texture_dir_path)],
        check=True,
    )


if __name__ == "__main__":
    export_glb(Path(sys.argv[1]))
