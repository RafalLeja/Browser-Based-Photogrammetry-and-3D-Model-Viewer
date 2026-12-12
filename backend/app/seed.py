"""Creates the curator account. Safe to run on every start."""

import logging

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.security import hash_password
from app.models import Password, User

logger = logging.getLogger(__name__)


def ensure_curator(db: Session, settings: Settings) -> None:
    if not settings.curator_login or not settings.curator_password:
        if db.scalar(select(User.id).limit(1)) is None:
            logger.warning("No curator account: set CURATOR_LOGIN and CURATOR_PASSWORD (see .env.example).")
        return
    user = db.scalar(select(User).where(User.login == settings.curator_login))
    if user is None:
        user = User(login=settings.curator_login, display_name="Curator", role="curator")
        db.add(user)
        db.flush()
        db.add(Password(user_id=user.id, password_hash=hash_password(settings.curator_password)))
        logger.info("Created curator account %r", settings.curator_login)
    db.commit()


def seed(db: Session, settings: Settings) -> None:
    ensure_curator(db, settings)
