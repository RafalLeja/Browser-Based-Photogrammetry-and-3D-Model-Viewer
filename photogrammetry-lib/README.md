# photogrammetry-lib

Turns a folder of photos into a web-ready 3D model.

1. **Reconstruction** (`photogrammetry.py`, `cli.py`): COLMAP through pycolmap: feature
   extraction (at up to 2400 px), exhaustive matching, incremental mapping, undistortion,
   PatchMatch stereo, stereo fusion and Poisson meshing. Before PatchMatch, `views.py` keeps the
   sharpest of the photos taken from about the same spot, and `vision.py` outlines the object
   in them (BiRefNet), so fusion leaves out the floor and the room. PatchMatch needs CUDA
   (pycolmap's own, or COLMAP's program, see `cuda.py`) and runs lighter than COLMAP's defaults
   (window step 2, 10 samples, at 1200 px). `depth.py` then fills the small gaps it leaves
   beside measured depth with Depth Anything 3, fitted to the measured depth around them, and
   logs how much of the object was measured and how much estimated. Without CUDA, `depth.py` estimates all the depth with Depth Anything 3 and fits
   it to the sparse points, and fusion and meshing follow as usual. The Poisson depth follows the noise of the fused points
   (`postprocess.poisson_depth`). Progress and stage times are saved in `status.json`, so an
   interrupted run resumes.
2. **Post-processing** (`postprocess.py`): turns the raw Poisson mesh upright using the camera
   poses, stands it on the ground, crops it to the object around the point the cameras looked
   at (skipped when the outlines in the dense folder already masked the room: a crop of half
   the cameras' distance cut off a plush toy's outstretched paws), drops floating fragments, scales it to true size from a known height, reduces it to a
   triangle budget and writes a GLB with normals, plus a JSON manifest. With `--workspace`
   (COLMAP's dense folder) and COLMAP's program (`COLMAP_BIN` or `colmap` on the PATH), it
   simplifies by quadric edge collapse and paints a photo texture with `colmap mesh_texturer`;
   otherwise, or if that fails, it keeps vertex colours. The manifest's `frame` maps COLMAP's
   coordinates to the model's.
3. **Photoreal view** (`splats.py`, optional): Gaussian splats trained by Brush (`BRUSH_BIN`) on
   any GPU from the outlined photos, starting from the fused cloud (5000 steps), moved into the model's frame, cropped and compressed to SPZ
   by splat-transform (from `viewer/node_modules`).

The models (BiRefNet lite, MIT; Depth Anything 3 Mono Large with int8 weights, Apache-2.0;
ONNX, 655 MB together) download on first use to `~/.bbpa3mv/models` (`VITRINE_MODELS_DIR`) and
are checked by SHA-256. They run with ONNX Runtime: on Windows its DirectML build uses any
DirectX 12 GPU, and an outline that does not fit in the GPU's memory falls back to the CPU.

## Requirements

- **Python ≥ 3.13**.
- **pycolmap** (installed by `uv sync`) for every COLMAP step. Its wheels have CUDA only on Linux.
- **COLMAP's program** (`COLMAP_BIN`, or `colmap` on the PATH), built with CUDA, for patch match
  where pycolmap has no CUDA, and for `mesh_texturer`, which has no Python binding. **Its version
  must match pycolmap's**: they share the database and dense workspace formats. GeForce GTX 10
  cards need COLMAP 4.0.4; 4.1 and newer need an RTX 20 series or newer.
- Without CUDA at all the pipeline still runs: Depth Anything 3 replaces patch match.
- **Node.js** and `npm ci` in `viewer/`, only for meshopt compression (`viewer/scripts/optimize-glb.mjs`)
  and for packing splats with splat-transform.

  Check with:

  ```sh
  python -c "import pycolmap; print(pycolmap.__version__, pycolmap.has_cuda)"
  colmap help
  ```

## Use

```bash
uv sync
uv run python cli.py --input photos/ --output raw.ply            # reconstruction (GPU or CPU)
uv run python cli.py --input photos/ --output model.glb          # or straight to the web model
uv run python -m photogrammetry_lib.postprocess raw.ply model.glb \
    --sparse ~/.bbpa3mv/storage/<hash>/sparse --height-mm 245 --json | tail -n 1 > manifest.json
uv run python -m photogrammetry_lib.splats ~/.bbpa3mv/storage/<hash>/dense manifest.json \
    splats.spz --splat-transform ../viewer/node_modules/@playcanvas/splat-transform/bin/cli.mjs
```

Post-processing options: `--up X Y Z` (instead of `--sparse`), `--crop X Z RADIUS` (manual crop
in the upright frame), `--no-crop`, `--keep-fragments`, `--target-triangles N` (default 300 000).
The manifest reports triangles, vertices, dimensions in millimetres (when the height was given),
the crop used, the up vector and the file size.

The showcase eagle in `samples/models/eagle-web.glb` was made with:

```bash
uv run python -m photogrammetry_lib.postprocess ../samples/models/eagle-dense.ply eagle-crop.glb \
    --up 0.2014 -0.6971 -0.6881 --crop -1.7 0.67 2.3
node ../viewer/scripts/optimize-glb.mjs eagle-crop.glb ../samples/models/eagle-web.glb
```

`import photogrammetry_lib` does not load pycolmap; only the reconstruction step does, so the
post-processing and storage helpers also load where pycolmap cannot.

## Test

```bash
uv run pytest
```
