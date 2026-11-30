## Create .env file in the backend folder and add the following variables:

```
DB_USER=your_database_user
DB_PASSWORD=your_database_password
```

## To run backend server go to the following path and run the command:

Browser-Based-Photogrammetry-and-3D-Model-Viewer/backend/src

uv run uvicorn backend.main:app --host 0.0.0.0 --port 8000 --reload
