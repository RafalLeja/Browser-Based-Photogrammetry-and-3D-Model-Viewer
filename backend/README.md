# Backend

Two services live here while the team moves over:

- `app/`: the Vitrine API (collection, museum records, photo uploads, reconstruction jobs, notes,
  shared views, visitor numbers). Described below.
- `src/backend/`: the first API (models table, `/api/models`, Postgres). See the end of this file.

## Vitrine API

FastAPI service for the collection, photo uploads, reconstruction jobs, annotations and shared
views. Each object carries a museum record, a rights statement (open licences allow downloads)
and a text alternative; visits are counted for the dashboard. A background worker thread runs
reconstructions one at a time.

### Run

```bash
cp .env.example .env     # set CURATOR_PASSWORD
uv sync
uv run uvicorn app.main:app --reload --reload-dir app
```

- API: `http://127.0.0.1:8000/api/v1`, interactive docs: `http://127.0.0.1:8000/api/docs`
- Data: SQLite in `storage/vitrine.db`, files in `storage/` (both ignored by Git). Set
  `DATABASE_URL` for Postgres; the older `DB_HOST`/`DB_USER`/`DB_PASSWORD`/`DB_NAME` variables
  also work.
- On start the API creates the tables, the curator account from `.env`, and the showcase objects
  from `../samples/` when the collection is empty. `uv run python seed.py` does the same without
  starting the server.

### Pipeline modes

| `PIPELINE` | Behaviour |
|---|---|
| `auto` (default) | COLMAP wherever pycolmap loads; otherwise the demo pipeline |
| `colmap` | Always COLMAP; where pycolmap cannot load, jobs fail with a clear error |
| `demo` | Simulated stages, then the sample scan is published, flagged `is_demo` |

The real pipeline runs `photogrammetry-lib/cli.py` and `photogrammetry_lib.postprocess` as child
processes, then `viewer/scripts/optimize-glb.mjs` when Node.js and that script are there. With
`BRUSH_BIN` set and a photogrammetry-lib that has the splat stage, it then trains the photoreal
view while the model is already on view. Each extra step is skipped, with a line in the job log,
when what it needs is missing.

### Layout

```text
app/
├─ main.py            App factory, middleware (origin check, security headers), lifespan
├─ seed.py            Curator account and showcase objects
├─ core/              Settings (env), password hashing, sessions, rate limiter
├─ database/          Engine, sessions, declarative base, columns added to older databases
├─ models/            users, passwords, sessions, objects, jobs, annotations, saved_views
├─ schemas/           Request and response models; text cleaning and vector validation
├─ services/          Safe photo storage (magic bytes, zips), path resolution
├─ api/               Dependencies (current user, curator), serialisers, routes
└─ worker/            Job queue loop, demo and COLMAP pipelines, stage definitions
tests/                pytest suite (TestClient, temporary database and storage)
```

### Test

```bash
uv run pytest
```

## First API (src/backend)

Create `.env` in the backend folder with:

```
DB_USER=your_database_user
DB_PASSWORD=your_database_password
```

Then, from `backend/src`:

```bash
uv run uvicorn backend.main:app --host 0.0.0.0 --port 8000 --reload
```
