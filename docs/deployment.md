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

## Reconstruction on a GPU

The default API image is CPU-only, so `PIPELINE=auto` falls back to the demo pipeline.
To reconstruct real photos:

1. Base the API image on an NVIDIA CUDA runtime image and install a CUDA build of pycolmap.
2. Run the container with GPU access (`docker run --gpus all …`, or `deploy.resources.reservations.devices` in Compose) and the NVIDIA Container Toolkit on the host.
3. Install Node.js in the image (or a sidecar) so the worker can run `viewer/scripts/optimize-glb.mjs`; without it, models are published uncompressed and the job log says so.
4. Set `PIPELINE=colmap`, so a missing GPU fails jobs loudly instead of falling back.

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

Dense matching is capped at 1200 px per photo to keep GPU memory use low; on a GTX 1050 Ti (4 GB)
it takes about 10 seconds per photo with COLMAP 4.0.4. Feature extraction and matching run on the
CPU here, which is the slow part (about 2 minutes for 20 photos).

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
- Deleting an object removes its photos, model, cover and COLMAP workspace. A successful run
  deletes its COLMAP workspace (`~/.bbpa3mv/storage/<hash>`, often several GB); a failed run
  keeps it, so Retry resumes where it stopped.
