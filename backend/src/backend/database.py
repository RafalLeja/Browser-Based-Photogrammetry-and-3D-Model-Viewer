from datetime import datetime
from urllib.parse import quote_plus

import psycopg
from psycopg import sql
from sqlalchemy import (
    JSON,
    Column,
    DateTime,
    ForeignKey,
    Integer,
    String,
    create_engine,
    text,
)
from sqlalchemy.orm import declarative_base, sessionmaker
from .config import DB_HOST, DB_NAME, DB_PASSWORD, DB_PORT, DB_USER


def ensure_database_exists() -> None:
    with psycopg.connect(
        dbname="postgres",
        user=DB_USER,
        password=DB_PASSWORD,
        host=DB_HOST,
        port=DB_PORT,
        autocommit=True,
    ) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT 1 FROM pg_database WHERE datname = %s", (DB_NAME,))
            if not cur.fetchone():
                cur.execute(
                    sql.SQL("CREATE DATABASE {}").format(sql.Identifier(DB_NAME))
                )


ensure_database_exists()


def get_db_uri() -> str:
    encoded_user = quote_plus(DB_USER)
    encoded_password = quote_plus(DB_PASSWORD)
    return f"postgresql+psycopg://{encoded_user}:{encoded_password}@{DB_HOST}:{DB_PORT}/{DB_NAME}"


engine = create_engine(get_db_uri())
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()


class UserDB(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True)
    email = Column(String, unique=True, index=True, nullable=False)
    password_hash = Column(String, nullable=False)
    name = Column(String, nullable=False)
    role = Column(String, default="Curator")
    initials = Column(String, nullable=False)


class SessionDB(Base):
    __tablename__ = "sessions"

    token = Column(String, primary_key=True, index=True)
    user_id = Column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    created_at = Column(DateTime, default=datetime.now)


class ModelDB(Base):
    __tablename__ = "models"

    id = Column(String, primary_key=True, index=True)
    title = Column(String, nullable=False)
    file_url = Column(String, nullable=False)
    thumbnail_url = Column(String, nullable=True)
    photo_count = Column(Integer, default=0)
    folder_name = Column(String, nullable=True)
    tags = Column(JSON, default=list)
    created_at = Column(DateTime, default=datetime.now)


Base.metadata.create_all(bind=engine)


def ensure_schema_updates() -> None:
    with engine.begin() as conn:
        conn.execute(
            text(
                "ALTER TABLE models ADD COLUMN IF NOT EXISTS photo_count INTEGER DEFAULT 0"
            )
        )
        conn.execute(
            text("ALTER TABLE models ADD COLUMN IF NOT EXISTS folder_name VARCHAR")
        )


ensure_schema_updates()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
