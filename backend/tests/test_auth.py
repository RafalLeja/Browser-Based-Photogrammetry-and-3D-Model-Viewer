from dataclasses import replace

from fastapi.testclient import TestClient

from app.main import create_app
from tests.conftest import CURATOR


def test_login_sets_an_httponly_cookie_and_me_returns_the_curator(client: TestClient) -> None:
    response = client.post("/api/v1/auth/login", json=CURATOR)
    assert response.status_code == 200
    assert response.json()["role"] == "curator"
    cookie = response.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=lax" in cookie
    assert client.get("/api/v1/auth/me").json()["login"] == CURATOR["login"]


def test_wrong_password_and_unknown_login_get_the_same_answer(client: TestClient) -> None:
    wrong = client.post("/api/v1/auth/login", json={**CURATOR, "password": "nope"})
    unknown = client.post("/api/v1/auth/login", json={"login": "ghost", "password": "nope"})
    assert wrong.status_code == unknown.status_code == 401
    assert wrong.json() == unknown.json()


def test_logout_ends_the_session(curator: TestClient) -> None:
    assert curator.post("/api/v1/auth/logout").status_code == 204
    assert curator.get("/api/v1/auth/me").status_code == 401


def test_a_stolen_cookie_value_is_useless_after_logout(curator: TestClient) -> None:
    token = curator.cookies.get("vitrine_session")
    curator.post("/api/v1/auth/logout")
    curator.cookies.set("vitrine_session", token)
    assert curator.get("/api/v1/auth/me").status_code == 401


def test_login_is_rate_limited(settings) -> None:  # noqa: ANN001
    with TestClient(create_app(replace(settings, login_attempts_per_minute=3))) as client:
        codes = [client.post("/api/v1/auth/login", json={"login": "x", "password": "y"}).status_code for _ in range(4)]
    assert codes == [401, 401, 401, 429]


def test_writes_need_a_login(client: TestClient) -> None:
    assert client.patch("/api/v1/objects/1", json={"title": "x"}).status_code == 401
    assert client.post("/api/v1/uploads", data={"title": "x"}).status_code in (401, 422)
    assert client.get("/api/v1/jobs").status_code == 401


def test_rate_limiter_forgets_visitors_whose_hits_expired() -> None:
    import time

    from app.core.security import RateLimiter

    limiter = RateLimiter(limit=5, window_seconds=0.05)
    assert limiter.allow("1.2.3.4") and limiter.allow("5.6.7.8")
    time.sleep(0.1)
    assert limiter.allow("9.9.9.9")
    assert set(limiter._hits) == {"9.9.9.9"}  # The two expired visitors no longer take memory.


COLLEAGUE = {"login": "hanna", "display_name": "Hanna Nowak", "password": "a long enough secret"}


def test_a_curator_adds_a_colleague_who_can_then_sign_in(curator: TestClient) -> None:
    response = curator.post("/api/v1/auth/curators", json=COLLEAGUE)
    assert response.status_code == 201, response.text
    assert response.json()["display_name"] == "Hanna Nowak"
    assert [u["login"] for u in curator.get("/api/v1/auth/curators").json()] == ["curator", "hanna"]

    curator.post("/api/v1/auth/logout")
    signed_in = curator.post("/api/v1/auth/login", json={"login": "hanna", "password": COLLEAGUE["password"]})
    assert signed_in.status_code == 200 and signed_in.json()["role"] == "curator"


def test_only_curators_add_curators_and_logins_stay_unique(client: TestClient) -> None:
    assert client.post("/api/v1/auth/curators", json=COLLEAGUE).status_code == 401
    assert client.get("/api/v1/auth/curators").status_code == 401
    client.post("/api/v1/auth/login", json=CURATOR)
    assert client.post("/api/v1/auth/curators", json={**COLLEAGUE, "login": "curator"}).status_code == 409
    assert client.post("/api/v1/auth/curators", json={**COLLEAGUE, "password": "short"}).status_code == 422
