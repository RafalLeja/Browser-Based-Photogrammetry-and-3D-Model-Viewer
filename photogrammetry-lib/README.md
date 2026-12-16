# photogrammetry-lib

End-to-end photogrammetry pipeline (COLMAP feature extraction → sparse reconstruction → model orientation alignment → dense reconstruction → Poisson meshing → textured GLB export), controllable step by step and resumable via a status file.

## Requirements

- **GPU with CUDA** and working drivers — required by pycolmap; the pipeline fails fast if none is detected.
- **Python ≥ 3.13** (required by the `bpy` Blender-as-a-module dependency).
- **COLMAP Python bindings**: `pycolmap-cuda12` (Cython fork by Kristian Hillert). Used for feature extraction, matching, reconstruction, patch-match stereo, fusion, and meshing.
- **COLMAP binary** (`colmap`) on `PATH`, built with CUDA. Texture mapping (`mesh_texturer`) and model orientation alignment (`model_orientation_aligner`) have no Python bindings yet, so the CLI binary is used. **Its version must match the `pycolmap` package version** — they share the database schema and dense workspace formats, and a version mismatch between the binary and the bindings can break the pipeline.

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
uv run python cli.py -i <image_dir> -o model.ply [--restart]
```

Progress is saved to `status.json` in the output directory, so an interrupted run resumes at the last completed step. Use `--restart` to start over.
