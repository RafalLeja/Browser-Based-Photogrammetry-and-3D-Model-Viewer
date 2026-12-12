"""Request and response bodies. Text from users is cleaned here, at the trust boundary."""

import re
from datetime import UTC, datetime
from typing import Annotated

from pydantic import AfterValidator, BaseModel, Field

_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


def clean_text(value: str) -> str:
    """Drops control characters and outer whitespace.

    The frontend renders every user string as text, never as HTML, so markup stays inert;
    this keeps stored values printable and free of terminal escape codes.
    """
    return _CONTROL.sub("", value).strip()


def _not_blank(value: str) -> str:
    if not value:
        raise ValueError("must not be empty")
    return value


# Field(min_length) runs before cleaning, so emptiness is checked again after it.
RequiredStr = Annotated[str, AfterValidator(clean_text), AfterValidator(_not_blank)]


def iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    if value.tzinfo is None:  # SQLite returns naive datetimes; they were stored as UTC.
        value = value.replace(tzinfo=UTC)
    return value.astimezone(UTC).isoformat().replace("+00:00", "Z")


class UserOut(BaseModel):
    id: int
    login: str
    display_name: str
    role: str


class LoginIn(BaseModel):
    login: RequiredStr = Field(min_length=1, max_length=50)
    password: str = Field(min_length=1, max_length=200)


class CuratorIn(BaseModel):
    """A colleague's account, created by a signed-in curator: there is no public sign-up."""

    login: RequiredStr = Field(min_length=1, max_length=50)
    display_name: RequiredStr = Field(min_length=1, max_length=80)
    password: str = Field(min_length=8, max_length=200)


class ObjectOut(BaseModel):
    id: int
    title: str
    description: str
    tags: list[str]
    status: str
    model_url: str | None
    model_format: str
    splat_url: str | None
    up: list[float] | None
    dimensions_mm: list[float] | None
    triangles: int | None
    file_size: int | None
    thumbnail_url: str | None
    turntable_url: str | None
    is_demo: bool
    job_id: int | None
    created_at: str
    updated_at: str


class JobOut(BaseModel):
    id: int
    object_id: int
    object_title: str
    status: str
    stage: str | None
    progress: int
    pipeline: str | None
    photo_count: int
    stage_times: dict[str, float]
    error: str | None
    attempts: int
    created_at: str
    started_at: str | None
    finished_at: str | None
    log: str | None = None


class StageOut(BaseModel):
    key: str
    label: str
    description: str


class PipelineInfo(BaseModel):
    mode: str
    reason: str
    stages: list[StageOut]
    limits: dict[str, int]
