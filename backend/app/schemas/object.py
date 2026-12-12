"""Request and response bodies. Text from users is cleaned here, at the trust boundary."""

import re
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
