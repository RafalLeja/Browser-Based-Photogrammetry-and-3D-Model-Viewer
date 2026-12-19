import os
from dotenv import load_dotenv

load_dotenv()

DB_USER = os.getenv("DB_USER")
DB_PASSWORD = os.getenv("DB_PASSWORD")
DB_HOST = os.getenv("DB_HOST", "localhost")
DB_PORT = os.getenv("DB_PORT", "5432")
DB_NAME = os.getenv("DB_NAME", "photogrammetry_db")

# An empty password is allowed: local Postgres may take it from pgpass or trust instead.
if not DB_USER or DB_PASSWORD is None:
    raise RuntimeError("Set DB_USER and DB_PASSWORD in backend/.env (see backend/README.md).")
