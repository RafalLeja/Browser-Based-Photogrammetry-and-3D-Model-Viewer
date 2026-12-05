# Deployment

## Docker Compose (demo or small installation)

```bash
CURATOR_PASSWORD='choose-a-strong-one' docker compose up --build
```

| Service | Image | Purpose |
|---|---|---|
| `db` | `postgres:17-alpine` | Database, volume `db-data` |
| `api` | `backend/Dockerfile` | FastAPI and the reconstruction worker, storage volume `storage` |
| `web` | `viewer/Dockerfile` | nginx: the built web app, `/api` proxy, gzip, CSP; port 8080 |

Environment variables are listed in [`backend/.env.example`](../backend/.env.example).

## Reconstruction

The pipeline runs on any computer. Only the dense step, which measures depth in every photo,
depends on the machine:

| Machine | Depth from |
|---|---|
| Any computer, no NVIDIA GPU (the default API image, a laptop, a Mac) | Depth Anything 3 estimates depth in each photo (on any DirectX 12 GPU on Windows, else on the CPU); a robust fit to COLMAP's sparse points makes it metric, and COLMAP fuses it. Slower, and surfaces come out a little softer than measured stereo |
| Linux with an NVIDIA GPU | COLMAP's patch match stereo, through pycolmap's CUDA build (`pycolmap-cuda12`), with small gaps filled by Depth Anything 3 |
| Windows with an NVIDIA GPU | COLMAP's patch match stereo, through COLMAP's own CUDA program (`COLMAP_BIN`, below), with small gaps filled by Depth Anything 3 |

The API log names the choice on start, for example `Reconstruction pipeline: colmap (pycolmap on
the CPU, with depth from Depth Anything (no CUDA build of COLMAP was found))`. The demo pipeline
runs only where pycolmap cannot load at all, or with `PIPELINE=demo`.

The first reconstruction downloads two ONNX models into `~/.bbpa3mv/models` (set
`VITRINE_MODELS_DIR` to move them; the API image keeps them in its storage volume), each pinned to
a revision and checked by SHA-256: BiRefNet lite (MIT, 224 MB), which outlines the object in every
photo so that the floor and the room stay out of the model, and Depth Anything 3 Mono Large with
int8 weights (Apache-2.0, 431 MB). ONNX Runtime runs them on the CPU, and on Windows its DirectML
build runs them on any DirectX 12 GPU. On a 4-core laptop CPU (an i5-8300H) outlining takes about
10 seconds per photo and depth about 4 seconds per photo (about 1 second on a GTX 1050 Ti through
DirectML), and fusing the depth maps about a minute. BiRefNet needs more than the 1050 Ti's 4 GB,
so there the outlines fall back to the CPU, before patch match.

### In Docker with an NVIDIA GPU

1. Base the API image on an NVIDIA CUDA runtime image and install a CUDA build of pycolmap.
2. Run the container with GPU access (`docker run --gpus all …`, or `deploy.resources.reservations.devices` in Compose) and the NVIDIA Container Toolkit on the host.
3. Install Node.js in the image (or a sidecar) so the worker can run `viewer/scripts/optimize-glb.mjs`; without it, models are published uncompressed and the job log says so.
4. Set `PIPELINE=colmap`, so a broken install fails jobs loudly instead of falling back to the demo.

On a workstation without containers, the simplest path is to run the API directly
(`uv run uvicorn app.main:app`) on the machine with the GPU.

### Windows workstation

pycolmap's Windows wheel has no CUDA, so the dense step (patch match stereo) runs through COLMAP's
own program instead; every other step stays in pycolmap on the CPU.

1. Download `colmap-x64-windows-cuda.zip` from [COLMAP's releases](https://github.com/colmap/colmap/releases).
   Pick the version by GPU: COLMAP 4.1 and newer are built with CUDA 13 and contain GPU code only for
   compute capability 7.5 and up (GeForce RTX 20 series and newer). For older cards, such as the
   GTX 10 series (Pascal, 6.1), use **4.0.4**, the newest build that still includes them; it reads the
   workspaces pycolmap 4.2 writes. `nvidia-smi --query-gpu=name,compute_cap --format=csv` shows yours.
2. Unzip it outside the repository, for example to `%USERPROFILE%\.bbpa3mv\tools\colmap-4.0.4-cuda`.
3. Check it: `bin\colmap.exe help` must print `with CUDA` on its first line.
4. Add `COLMAP_BIN=<that folder>/bin/colmap.exe` to `backend/.env` and restart the API. Its log then
   says `Reconstruction pipeline: colmap (COLMAP with CUDA (…))`.

Dense matching runs on whole photos scaled to 1200 px, with a window step of 2 and 10 samples
instead of COLMAP's 1 and 15: on 25 photos of a plush toy it measured as much of the toy (44
against 43%) in 37% of the time. On Jake (144 photos, 105 kept by view selection) dense
matching took 49 minutes against 80 before: patch match measured 34% of the toy, Depth
Anything filled 57% more in small gaps beside it, and fusion kept 304 000 points (331 000
before). From the cloud's noise Poisson picks depth 7 against 8: a smoother mesh with half the
triangles.
Feature extraction runs on the CPU, because
the affine-covariant SIFT that places photos taken far apart has no GPU version (about 30 seconds
for 20 photos); matching runs on the GPU.

### The photoreal view (Gaussian splats)

After the model is published, the worker can train Gaussian splats of the scan: thousands of small,
soft, coloured blobs that keep what a mesh flattens, such as fuzz, sheen and soft edges, much like
the 3D captures of current phone apps. [Brush](https://github.com/ArthurBrussee/brush) (Apache-2.0)
trains them on any GPU through WebGPU (Vulkan, Metal or DirectX 12: NVIDIA, AMD, Intel or Apple),
from the photos cut out by the outlines, so the splats keep to the object. splat-transform then
moves them into the model's frame and compresses them to SPZ, and the web app shows a
**Photoreal** button on the object page. It is optional: without Brush, Node.js or the viewer's
`node_modules`, the job log says so and the model is published as before.

1. Download Brush's release for your system from [its releases](https://github.com/ArthurBrussee/brush/releases)
   and unzip it outside the repository, for example to `%USERPROFILE%\.bbpa3mv\tools\brush-0.3.0`.
2. Run `npm ci` in `viewer/`: it brings splat-transform, which the worker runs with Node.js.
3. Add `BRUSH_BIN=<that folder>/brush_app.exe` to `backend/.env` and restart the API.

`SPLAT_STEPS` (default 5000 from the fused cloud, 15 000 when there is none) and `SPLAT_RESOLUTION`
(the longest photo side used, default 1280 px) trade time for detail. On a GTX 1050 Ti, for 41
photos of a gnarled tree trunk, 5000 steps from the fused cloud took 19 minutes and were sharper on
held-out photos than 15 000 steps from the sparse points, which took 35. The model can be viewed while the splats train;
the next job waits for them, since the worker runs one job at a time.

## HTTPS and production settings

- Put the stack behind TLS (a reverse proxy such as Caddy or Traefik, or nginx with certificates)
  and set `COOKIE_SECURE=true`.
- Set `CORS_ORIGINS` to the public origin.
- Rate limits count requests per visitor address. nginx passes the address on in
  `X-Forwarded-For` (replacing any value the client sent) and the API trusts it, because only
  nginx can reach the API container. If another proxy terminates TLS in front of nginx, enable
  nginx's `real_ip` module for that proxy, or every visitor shares one limit.
- Choose a strong `CURATOR_PASSWORD` and `DB_PASSWORD`; never commit them.
- New columns are added to an existing database on start (`app/database/migrate.py`). Renames,
  type changes and removals need real migrations: add Alembic before making one of those.

## Backups

- Database: `docker compose exec db pg_dump -U vitrine vitrine > vitrine.sql`.
- Files: back up the `storage` volume (uploads, models, thumbnails). Uploaded photos can be
  deleted after a successful reconstruction if storage is tight; the models are what visitors see.
- Deleting an object removes its photos, model, cover, turntable and COLMAP workspace. A successful run
  deletes its COLMAP workspace (`~/.bbpa3mv/storage/<hash>`, often several GB); a failed run
  keeps it, so Retry resumes where it stopped.
