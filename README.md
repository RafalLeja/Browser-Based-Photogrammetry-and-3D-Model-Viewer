# Browser-Based Photogrammetry and 3D Model Viewer

Turns photographs of a real object into a 3D model and shows it in the browser, where it can be
turned, lit, measured, cut open and marked with notes.

Project for the course Multimedia and Computer Visualization at Wrocław University of Science and
Technology, winter semester 2026/27. The documentation is
[docs/documentation.pdf](docs/documentation.pdf).

## Folders

- `viewer/` - web pages and 3D viewer (React, Three.js, WebGPU with a WebGL 2 fallback), see
  [viewer/README.md](viewer/README.md)
- `backend/` - accounts, uploads and the list of models (FastAPI, PostgreSQL), see
  [backend/README.md](backend/README.md)
- `photogrammetry-lib/` - pipeline from the photographs to one GLB file (COLMAP, Blender), see
  [photogrammetry-lib/README.md](photogrammetry-lib/README.md)
- `docs/` - project documentation and the first draft of the API
- `diagrams/` - user stories, use cases and wireframes
- `reconstruct.py`, `images/` - the first experiment with COLMAP and OpenMVS

## Running it

The pages and the viewer with two sample models need only Node.js 22.18 or newer:

```
cd viewer
npm ci
npm run dev
```

Making models from photographs also needs Linux with an NVIDIA graphics card (CUDA), Python 3.13
with uv, and the COLMAP program in the same version as the `pycolmap` package. The backend also
needs PostgreSQL. The steps are in the documentation, section "Implementation", part
"Installation, hardware and software".

## Example datasets

Some of the datasets we used for testing: <https://support.pix4d.com/hc/en-us/articles/360000235126>
