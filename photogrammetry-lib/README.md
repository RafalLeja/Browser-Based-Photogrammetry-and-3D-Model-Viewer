# photogrammetry-lib

End-to-end photogrammetry pipeline (COLMAP feature extraction → sparse and dense reconstruction → Poisson meshing → web-ready, textured GLB), controllable step by step and resumable via a status file.

## Requirements

- **NVIDIA GPU with CUDA** for patch match: pycolmap's own CUDA (its Linux wheels) or COLMAP's CUDA program (below); the pipeline stops before patch match without either.
- **Python ≥ 3.13**.
- **COLMAP Python bindings**: `pycolmap`. Its wheels have CUDA only on Linux; elsewhere it runs on the CPU and COLMAP's program does SIFT extraction, matching and patch match (`cuda.py`).
- **COLMAP binary** (`COLMAP_BIN`, or `colmap` on the PATH), built with CUDA. GeForce GTX 10 cards need COLMAP 4.0.4. Texture mapping (`mesh_texturer`) has no Python bindings yet, so the CLI binary is used (`COLMAP_BIN`, or `colmap` on the PATH); without it the model keeps vertex colours. **Its version must match the `pycolmap` package version** — they share the database schema and dense workspace formats, and a version mismatch between the binary and the bindings can break the pipeline.

  Check with:

  ```sh
  python -c "import pycolmap; print(pycolmap.__version__)"
  colmap -h
  ```

## Installation

```sh
uv sync
```

## Usage

Run the pipeline from the CLI, pointing it at a directory of input images:

```sh
uv run python cli.py -i <image_dir> -o model.glb [--restart]
```

A `.glb` output is the web-ready model; a `.ply` output is COLMAP's raw Poisson mesh, which
`postprocess.py` turns into one:

```sh
uv run python -m photogrammetry_lib.postprocess raw.ply model.glb \
    --sparse <workspace>/sparse --workspace <workspace>/dense --height-mm 245 --json
```

Post-processing turns the mesh upright from the camera poses (or the floor it stands on), cuts
the floor away and stands it at the origin, crops it to the object around the point the cameras
looked at, drops floating fragments, scales it to true size from a known height (1 unit = 1 m),
simplifies it by quadric edge collapse and paints a photo texture with `colmap mesh_texturer`
(the atlas goes straight into the GLB, so Blender is not needed). Options: `--up X Y Z`,
`--crop X Z RADIUS`, `--no-crop`, `--keep-fragments`, `--target-triangles N` (default 300 000).
The manifest on the last line reports triangles, dimensions in millimetres and the file size.

Progress is saved to `status.json` in the output directory, so an interrupted run resumes at the last completed step. Use `--restart` to start over.
