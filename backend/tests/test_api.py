import json
import os
import subprocess
import sys
from datetime import datetime
from pathlib import Path

import backend.main as main
from backend.database import ModelDB, SessionLocal, UserDB


BACKEND_DIR = Path(__file__).resolve().parents[1]
ADA = {"name": "Ada Lovelace", "email": "ada@example.org", "password": "secret1"}


def sign_up(client) -> str:
    return client.post("/api/register", json=ADA).json().get("token", "")


def photos(*names: str) -> list:
    return [("files", (name, b"\xff\xd8 photo bytes", "image/jpeg")) for name in names]


def upload(client, token: str, files: list):
    return client.post(
        "/api/pipeline/start",
        data={"object_name": "Mug"},
        files=files,
        headers={"Authorization": f"Bearer {token}"},
    )


def events(response) -> list[dict]:
    return [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]


def test_missing_db_user_names_the_setting():
    env = {k: v for k, v in os.environ.items() if k not in ("DB_USER", "DB_PASSWORD")}
    env["PYTHONPATH"] = str(BACKEND_DIR / "src")
    # No settings anywhere: the backend/.env file is skipped as well.
    code = "import dotenv; dotenv.load_dotenv = lambda *a, **k: False; import backend.config"
    result = subprocess.run([sys.executable, "-c", code], env=env, capture_output=True, text=True)
    assert result.returncode != 0
    assert "DB_USER" in result.stderr
    assert "backend/README.md" in result.stderr


def test_model_rows_get_their_own_creation_time(client):
    before = datetime.now()
    db = SessionLocal()
    try:
        db.add(ModelDB(id="m1", title="T", file_url="/f.glb"))
        db.commit()
        row = db.get(ModelDB, "m1")
        assert row.created_at >= before
    finally:
        db.close()


def test_register_and_login_return_a_token(client):
    registered = client.post("/api/register", json=ADA)
    assert registered.status_code == 200
    assert isinstance(registered.json().get("token"), str)
    assert len(registered.json()["token"]) >= 32

    logged_in = client.post("/api/login", json={"email": ADA["email"], "password": ADA["password"]})
    assert logged_in.status_code == 200
    assert logged_in.json()["initials"] == "AL"
    assert logged_in.json().get("token") not in (None, registered.json()["token"])


def test_register_ignores_a_role_sent_by_the_client(client):
    client.post("/api/register", json={**ADA, "role": "Admin"})
    db = SessionLocal()
    try:
        assert db.query(UserDB).filter(UserDB.email == ADA["email"]).one().role == "Curator"
    finally:
        db.close()


def test_upload_needs_a_valid_session(client, fake_model):
    files = photos("a.jpg", "b.jpg", "c.jpg")
    anonymous = client.post("/api/pipeline/start", data={"object_name": "Mug"}, files=files)
    assert anonymous.status_code == 401
    assert anonymous.json()["detail"] == "Sign in to upload photos."
    assert upload(client, "nope", files).status_code == 401
    assert fake_model.seen == []


def test_upload_refuses_files_that_are_not_photos(client):
    response = upload(client, sign_up(client), photos("a.jpg", "b.jpg", "notes.txt"))
    assert response.status_code == 400
    assert "notes.txt" in response.json()["detail"]
    assert "a.jpg" not in response.json()["detail"]


def test_upload_needs_at_least_three_photos(client):
    response = upload(client, sign_up(client), photos("a.jpg", "b.png"))
    assert response.status_code == 400
    assert "at least 3" in response.json()["detail"]


def test_photos_with_the_same_name_are_all_kept(client, fake_model):
    response = upload(client, sign_up(client), photos("img.jpg", "img.jpg", "img.JPG"))
    assert response.status_code == 200
    assert len(fake_model.seen) == 3


def test_upload_streams_the_steps_and_saves_the_model(client):
    before = datetime.now()
    response = upload(client, sign_up(client), photos("a.jpg", "b.jpg", "c.jpg"))
    steps = events(response)
    assert steps[0]["step"] == "INIT"
    assert steps[-1]["step"] == "FINISHED"
    model_id = steps[-1]["modelId"]
    assert (main.MODELS_DIR / f"{model_id}.glb").read_bytes() == b"glTF"
    db = SessionLocal()
    try:
        row = db.get(ModelDB, model_id)
        assert row.title == "Mug"
        assert row.created_at >= before
    finally:
        db.close()


def test_deleting_a_model_needs_a_signed_in_curator(client):
    token = sign_up(client)
    model_id = events(upload(client, token, photos("a.jpg", "b.jpg", "c.jpg")))[-1]["modelId"]
    glb = main.MODELS_DIR / f"{model_id}.glb"
    assert client.delete(f"/api/models/{model_id}").status_code == 401
    assert glb.exists()
    signed_in = {"Authorization": f"Bearer {token}"}
    assert client.delete(f"/api/models/{model_id}", headers=signed_in).status_code == 200
    assert not glb.exists()
    assert client.get("/api/models").json() == []


def test_a_saved_model_names_its_folder_and_photos(client):
    client.post(
        "/api/pipeline/start",
        data={"object_name": "Mug", "folder_name": "mug-photos"},
        files=photos("a.jpg", "b.jpg", "c.jpg"),
        headers={"Authorization": f"Bearer {sign_up(client)}"},
    )
    model = client.get("/api/models").json()[0]
    assert (model["folderName"], model["photoCount"]) == ("mug-photos", 3)
