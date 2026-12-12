from datetime import datetime

from sqlalchemy import JSON, Boolean, Float, ForeignKey, Integer, String, Text, text
from sqlalchemy.orm import Mapped, mapped_column

from app.database.base import Base, utcnow


class CollectionObject(Base):
    """One item of the collection and its published 3D model."""

    __tablename__ = "objects"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    title: Mapped[str] = mapped_column(String(120))
    description: Mapped[str] = mapped_column(Text, default="")
    tags: Mapped[list[str]] = mapped_column(JSON, default=list)
    # processing -> ready | failed
    status: Mapped[str] = mapped_column(String(20), default="processing", index=True)
    # Relative to the storage dir, or "samples:<path>" for a bundled showcase file.
    model_path: Mapped[str | None] = mapped_column(String(500), nullable=True)
    model_format: Mapped[str] = mapped_column(String(10), default="gltf")
    # The photoreal view: Gaussian splats (SPZ) in the model's frame, relative to the storage dir.
    splat_path: Mapped[str | None] = mapped_column(String(500), nullable=True)
    # The model's own up direction when it is not +Y up (raw COLMAP output).
    up: Mapped[list[float] | None] = mapped_column(JSON, nullable=True)
    dimensions_mm: Mapped[list[float] | None] = mapped_column(JSON, nullable=True)
    # Metres per model unit, so the ruler reads real lengths: 1 when the pipeline scaled the model to a
    # known height, or set by a curator from a known length on it. None: the real size is not known.
    unit_scale: Mapped[float | None] = mapped_column(Float, nullable=True)
    # The cameras and dates read from the photos' EXIF: {"photos", "devices": [{"name", "photos"}], "first", "last"}.
    capture: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # Where each photo was taken, in the model's frame (the pipeline's manifest): {"folder": the upload,
    # "poses": [{"name", "position", "rotation", "fov", "aspect"}]}. None without COLMAP's cameras.
    photos: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # The photos may show people or rooms: visitors see them only when a curator allows it.
    photos_public: Mapped[bool] = mapped_column(Boolean, default=False, server_default=text("false"))
    triangles: Mapped[int | None] = mapped_column(Integer, nullable=True)
    file_size: Mapped[int | None] = mapped_column(Integer, nullable=True)
    thumbnail_path: Mapped[str | None] = mapped_column(String(500), nullable=True)
    # A strip of frames that turn the model once; the collection plays it on the object's card.
    turntable_path: Mapped[str | None] = mapped_column(String(500), nullable=True)
    # True when the model is the sample scan published by the demo pipeline, not the uploaded photos.
    is_demo: Mapped[bool] = mapped_column(Boolean, default=False)
    # The museum record: accession number, maker, date, place, material, credit line, provenance.
    record: Mapped[dict[str, str] | None] = mapped_column(JSON, nullable=True)
    # A key of LICENSES in app.schemas.object; None means the rights are not stated yet.
    license: Mapped[str | None] = mapped_column(String(24), nullable=True)
    # Text alternative for screen readers (WCAG 1.1.1): what the model shows, in a sentence or two.
    alt_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    visits: Mapped[int] = mapped_column(Integer, default=0, server_default=text("0"))
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(default=utcnow, index=True)
    updated_at: Mapped[datetime] = mapped_column(default=utcnow, onupdate=utcnow)
