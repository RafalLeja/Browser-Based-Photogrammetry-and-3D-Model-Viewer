# Architecture

Vitrine has three parts that ship together: a **web app** with an embedded **viewer** library,
an **API** with a background **worker**, and the **photogrammetry pipeline**.

```mermaid
flowchart TB
  subgraph Client["Browser"]
    pages["React pages<br/>(viewer/src/pages)"]
    stage["ModelStage component"]
    viewer["Viewer library<br/>createViewer() → Viewer"]
    splat["SplatStage component<br/>(Spark, loaded on demand)"]
    pages --> stage --> viewer
    pages --> splat
  end
  subgraph Server["API process (FastAPI)"]
    routes["Routes /api/v1/*"]
    worker["Worker thread<br/>(one job at a time)"]
    routes -- "notify()" --> worker
  end
  db[("Database<br/>SQLite or Postgres")]
  storage[("Storage dir<br/>uploads/ models/ thumbnails/")]
  samples[("samples/<br/>showcase files")]
  cli["photogrammetry-lib/cli.py<br/>(child process, pycolmap: CUDA or CPU)"]
  post["photogrammetry_lib.postprocess<br/>(child process)"]
  opt["viewer/scripts/optimize-glb.mjs<br/>(Node, meshopt)"]
  splats["photogrammetry_lib.splats<br/>(child process: Brush, splat-transform)"]

  pages -- "fetch /api/v1 (cookie)" --> routes
  viewer -- "GET model file" --> routes
  splat -- "GET splats (SPZ)" --> routes
  routes --> db
  routes --> storage
  routes --> samples
  worker --> db
  worker --> cli --> storage
  worker --> post --> storage
  worker --> opt --> storage
  worker --> splats --> storage
```

## Request and job flow

```mermaid
sequenceDiagram
  actor Curator
  participant App as Web app
  participant API
  participant W as Worker
  participant P as Pipeline
  Curator->>App: Drop photos, enter title and height
  App->>App: Check types, sizes, count (lib/photos.ts)
  App->>API: POST /uploads (multipart, progress via XHR)
  API->>API: Sniff magic bytes, unpack zips safely, enforce limits
  API-->>App: 201 {object: processing, job: queued}
  API->>W: notify()
  W->>W: Claim job (UPDATE … WHERE status = 'queued')
  W->>P: cli.py --input photos --output raw.ply
  P-->>W: "[in_progress] step n/12: …" lines → stage + progress
  W->>P: postprocess raw.ply model.glb --sparse … --height-mm …
  P-->>W: manifest JSON (triangles, size, dimensions)
  W->>W: optimize-glb (meshopt), publish object
  W->>P: splats dense/ manifest.json splats.spz (optional)
  P-->>W: {splats, file_size}: publish the photoreal view
  loop every 1.5 s while active
    App->>API: GET /jobs/{id}
  end
  Curator->>App: Open model
  App->>API: GET /objects/{id}, /annotations
  App->>API: GET /objects/{id}/model (ETag, 304 when unchanged)
```

`photogrammetry_lib.cuda` decides where depth comes from: pycolmap's own CUDA (Linux wheels), or
else the `colmap` program of COLMAP's CUDA release (`COLMAP_BIN`), which then runs the GPU steps.
Without either, `photogrammetry_lib.depth` takes the place of patch match: Depth Anything 3
estimates relative depth in each undistorted photo, a robust fit to the sparse points seen in
that photo turns it into metric depth, and the maps are written in COLMAP's own format, so the
same stereo fusion and Poisson meshing follow. Only where pycolmap cannot load at all does the
worker run `run_demo` instead of `run_colmap`: the same stages with short pauses, then the sample
scan is published with `is_demo = true`, which the UI labels everywhere.

Before patch match, `photogrammetry_lib.views` keeps only the sharpest of the photos taken from
about the same spot (within 4° and 15 % of the distance to the object, whose centre is where the
cameras' axes meet), and `photogrammetry_lib.vision` outlines the object in those with BiRefNet.
The photos stay whole, at 1200 px: cropped to the object at full size, a plush toy's fur looked
different from every side and patch match measured 2 % of the toy, against 44 % at the whole
photo's scale. Patch match runs lighter than COLMAP's defaults (window step 2, 10 samples), which
measured as much in 37 % of the time, and keeps its geometric consistency pass. Small gaps it leaves beside measured depth (within 2 % of the photo's size),
`photogrammetry_lib.depth` fills from Depth Anything 3: a robust fit to the measured depth over the
whole photo, then a smooth correction of the ratio between the two, solved on a coarse grid, so the
filled depth meets the measured depth at the gap's edge. Larger holes stay for Poisson to close:
filled from a single photo's estimate, they made a smooth guess of a plush toy's shape and lost
its face. The job log says how much of the object was measured and how much estimated. Fusion skips the masked pixels, so the floor and the room
stay out of the cloud; post-processing then finds the floor in COLMAP's sparse points instead,
to stand the model upright. Poisson meshing then picks its octree depth from the cloud's noise: cells
about twelve times the scatter of the points around their local plane. Finer cells turn that
scatter into lumps; coarser ones lose detail.

After the mesh is published, `photogrammetry_lib.splats` trains Gaussian splats with Brush on the
same cameras, from the photos cut out by the outlines (transparency teaches the splats where the
object ends), starting from the fused cloud rather than the sparse points. splat-transform moves them into the model's frame, using the `frame` that
`postprocess` writes to the manifest (`model = scale · R · colmap + translation`), crops them to
the model's box and compresses them to SPZ. The web app shows a **Photoreal** button when an object
has them; Spark draws them in a second canvas over the mesh viewer, starting from its camera.

Photos taken from one spot while the object is turned (by hand or on a turntable) show the same
background every time, which would pin every camera to the same place. Before feature extraction,
`photogrammetry_lib.masks` compares small, blurred copies of the photos; when the background's
detailed pixels stay put, it writes a mask per photo that hides everything unchanged, and COLMAP
matches only the object, as if the camera had walked around it.

## Data model

```mermaid
erDiagram
  users ||--|| passwords : has
  users ||--o{ sessions : "logs in"
  users ||--o{ objects : creates
  objects ||--o{ jobs : "reconstructed by"
  objects ||--o{ annotations : has
  objects ||--o{ saved_views : "shared as"
  users ||--o{ annotations : writes

  objects {
    int id PK
    string title
    text description
    json tags
    string status "processing | ready | failed"
    string model_path "storage-relative or samples:"
    string model_format "gltf | ply"
    string splat_path "Gaussian splats (SPZ), optional"
    json up "only for raw COLMAP output"
    json dimensions_mm
    int triangles
    bool is_demo
    json record "accession number, maker, date, place, material, credit line, provenance"
    string license "cc0 | cc-by | ... | all-rights-reserved"
    text alt_text "for screen readers"
    int visits
  }
  jobs {
    int id PK
    string status "queued | running | done | failed | cancelled"
    string current_stage
    int progress
    string pipeline "colmap | demo"
    json stage_times
    text log
    int attempts
    bool cancel_requested
  }
  annotations {
    int id PK
    json position "model space, metres"
    json normal
    string title
    text text
    string category "note | detail | inscription | damage | repair"
    string severity "damage only: negligible ... extreme"
  }
  saved_views {
    string id PK "8 random url-safe chars"
    json state "camera + lighting"
  }
  sessions {
    string token_hash PK "SHA-256 of the cookie"
    datetime expires_at
  }
```

## Viewer internals

- `viewer.ts` owns the renderer, camera, controls, lights, environment and the loaded model.
  It renders **only when something changed** (camera moved, damping, a flight, a tool update).
- `overlay.ts` draws pins, ruler lines and labels as HTML/SVG over the canvas, so they stay crisp
  and pins are real, focusable buttons.
- Raycasts use a bounding-volume tree (`three-mesh-bvh`), built once per model when a tool is
  first used, so clicks and pin occlusion checks stay fast on million-triangle scans.
- Pins and measurements are stored in **model space**; the viewer converts to world space for
  display, so turning a raw scan upright never moves a note off its spot.
- The section plane uses three's `ClippingGroup`, which works on both WebGPU and WebGL 2.
- `environments.ts` generates the studio and outdoor lighting from tiny scenes baked with PMREM,
  so they need no download.
- Render modes swap each mesh's material for a shared clay or normal material, and keep the
  model's own materials to put back; wireframe adds helper meshes that share the geometry and are
  skipped by picking, statistics and export.
- `camera-move` fires on every frame the camera moves; the compare page mirrors it into the other
  viewer with `mirrorView`, which keeps the angle and the zoom relative to each model's size.
- `screenshot({ fit: 'subject' })` crops to the model's projected bounding box, for covers and
  report images. `turntable()` circles the camera around the up axis in one task and renders only
  the crop that holds the model in every frame, at the frame's size, so the screen never shows the
  turn and a computer without a graphics card is not held up for long; `exportModel()` writes STL or OBJ from a shallow clone turned to Z up.

## Schema upgrades

`create_all` makes missing tables; `app/database/migrate.py` then adds columns that newer models
have and an older database lacks (nullable, or with a server default). Anything beyond additive
changes needs Alembic.

## Decisions

| Decision | Why | Revisit when |
|---|---|---|
| One FastAPI service with an in-process worker thread | One process to run and test; the worker still runs COLMAP in a child process, so a native crash cannot kill the API | Several GPUs or API replicas: move the queue to Redis/RQ (`EMBEDDED_WORKER=false` already disables the thread) |
| Session cookie instead of JWT | Revocable on logout, HttpOnly so scripts cannot read it, no token storage in the browser | A public API for third parties |
| `create_all` instead of migrations | The schema is still changing weekly | Before the first production deployment with real data: add Alembic |
| Photo texture from `colmap mesh_texturer`, vertex colours as fallback | Sharper surfaces at the same triangle count; no Blender (`bpy`), so any Python from 3.13 works. The texture is painted after the crop, in COLMAP's frame, so the atlas holds only the object | Seams or unseen faces (they get the atlas corner's colour) look wrong: try OpenMVS's TextureMesh |
| Same-origin `/api` (Vite proxy, nginx) | Cookies work without cross-site settings; no CORS in production | Never, for the web app |
