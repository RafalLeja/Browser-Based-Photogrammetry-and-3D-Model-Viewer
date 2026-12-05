from datetime import timedelta

from fastapi import APIRouter, HTTPException, Request, Response
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError

from app.api.deps import SESSION_COOKIE, Curator, Db, SettingsDep, client_ip
from app.core.security import burn_password_check, hash_password, new_token, token_hash, verify_password
from app.database.base import utcnow
from app.models import AuthSession, Password, User
from app.schemas.object import CuratorIn, LoginIn, UserOut

router = APIRouter(prefix="/auth", tags=["Auth"])


def user_out(user: User) -> UserOut:
    return UserOut(id=user.id, login=user.login, display_name=user.display_name or user.login, role=user.role)


@router.post("/login", response_model=UserOut)
def login(body: LoginIn, request: Request, response: Response, db: Db, settings: SettingsDep) -> UserOut:
    if not request.app.state.login_limiter.allow(client_ip(request)):
        raise HTTPException(status_code=429, detail="Too many login attempts. Wait a minute and try again.")

    user = db.scalar(select(User).where(User.login == body.login))
    if user is None or user.password is None:
        burn_password_check(body.password)
        raise HTTPException(status_code=401, detail="Wrong login or password.")
    if not verify_password(body.password, user.password.password_hash):
        raise HTTPException(status_code=401, detail="Wrong login or password.")

    token = new_token()
    max_age = timedelta(days=settings.session_days)
    db.execute(delete(AuthSession).where(AuthSession.expires_at < utcnow()))
    db.add(AuthSession(token_hash=token_hash(token), user_id=user.id, expires_at=utcnow() + max_age))
    db.commit()
    response.set_cookie(
        SESSION_COOKIE,
        token,
        max_age=int(max_age.total_seconds()),
        httponly=True,  # JavaScript cannot read it, so an injected script cannot steal it.
        secure=settings.cookie_secure,
        samesite="lax",  # Other sites cannot send it with their POST, PATCH or DELETE requests.
        path="/",
    )
    return user_out(user)


@router.post("/logout", status_code=204)
def logout(request: Request, response: Response, db: Db) -> None:
    if token := request.cookies.get(SESSION_COOKIE):
        db.execute(delete(AuthSession).where(AuthSession.token_hash == token_hash(token)))
        db.commit()
    response.delete_cookie(SESSION_COOKIE, path="/")


@router.get("/me", response_model=UserOut)
def me(user: Curator) -> UserOut:
    return user_out(user)


@router.get("/curators", response_model=list[UserOut])
def list_curators(_: Curator, db: Db) -> list[UserOut]:
    return [user_out(user) for user in db.scalars(select(User).order_by(User.id))]


@router.post("/curators", response_model=UserOut, status_code=201)
def add_curator(body: CuratorIn, _: Curator, db: Db) -> UserOut:
    user = User(login=body.login, display_name=body.display_name, role="curator")
    user.password = Password(password_hash=hash_password(body.password))
    db.add(user)
    try:
        db.commit()
    except IntegrityError:  # the login is unique: a check before the insert can race another request
        db.rollback()
        raise HTTPException(status_code=409, detail="That login is taken. Choose another one.") from None
    return user_out(user)
