## Create .env file in the backend folder and add the following variables:

```
DB_USER=your_database_user
DB_PASSWORD=your_database_password
```

`DB_PASSWORD` may be empty when Postgres takes the password from `pgpass.conf` instead. Without
these settings the server stops at start-up and names the missing setting.

## To run backend server go to the following path and run the command:

Browser-Based-Photogrammetry-and-3D-Model-Viewer/backend/src

uv run uvicorn backend.main:app --host 0.0.0.0 --port 8000 --reload --reload-exclude "exported_models/" --reload-exclude "thumbnails/"

## Signing in and uploading

`POST /api/register` and `POST /api/login` answer with `name`, `role`, `initials` and a `token`.
New accounts are always curators. `POST /api/pipeline/start` needs the header
`Authorization: Bearer <token>`; without a valid token it answers 401. Sessions are kept in
memory, so restarting the server signs everyone out.

An upload needs at least 3 photos, and only `.jpg`, `.jpeg`, `.png`, `.tif` and `.tiff` files are
accepted. Anything else is refused with a 400 that names the files.

## Tests

From the `backend` folder:

```
uv run pytest
```

The tests use their own database, `photogrammetry_test`, which they create and empty
themselves, and replace the photogrammetry pipeline with a fake so they run in seconds. They
need the same `DB_USER` and `DB_PASSWORD` settings as the server.
