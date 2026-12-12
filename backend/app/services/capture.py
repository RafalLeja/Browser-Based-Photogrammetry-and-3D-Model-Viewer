"""What the photos say about their capture: the cameras used and when, from their EXIF headers.

Only the camera make and model and the time taken are read. GPS positions are deliberately
left alone: where an object was photographed is shown only when a curator types it in.
"""

import struct
from collections import Counter
from pathlib import Path


# Enough for the EXIF block, which sits at the start of a JPEG (APP1, at most 64 KiB).
HEAD_BYTES = 128 * 1024
TAG_MAKE, TAG_MODEL, TAG_DATETIME, TAG_EXIF_IFD, TAG_TAKEN = 0x010F, 0x0110, 0x0132, 0x8769, 0x9003


def read_exif(data: bytes) -> dict[int, str | int]:
    """The few tags used here, from the start of a JPEG file; an empty dict when it has no EXIF."""
    if not data.startswith(b"\xff\xd8"):
        return {}
    at = 2
    while at + 4 <= len(data) and data[at] == 0xFF:
        marker, length = data[at + 1], struct.unpack(">H", data[at + 2 : at + 4])[0]
        if marker == 0xE1 and data[at + 4 : at + 10] == b"Exif\0\0":
            return _tiff_tags(data[at + 10 : at + 2 + length])
        if marker == 0xDA:  # image data starts: no EXIF before it
            return {}
        at += 2 + length
    return {}


def _tiff_tags(tiff: bytes) -> dict[int, str | int]:
    try:
        order = {b"II": "<", b"MM": ">"}[tiff[:2]]
    except KeyError:
        return {}
    tags: dict[int, str | int] = {}

    def ifd(offset: int) -> None:
        if offset + 2 > len(tiff):
            return
        (count,) = struct.unpack(order + "H", tiff[offset : offset + 2])
        for i in range(count):
            entry = tiff[offset + 2 + 12 * i : offset + 14 + 12 * i]
            if len(entry) < 12:
                return
            tag, kind, n = struct.unpack(order + "HHI", entry[:8])
            if kind == 2:  # ASCII: in place when it fits in 4 bytes, else at an offset
                raw = entry[8 : 8 + n] if n <= 4 else tiff[struct.unpack(order + "I", entry[8:])[0] :][:n]
                tags[tag] = raw.split(b"\0")[0].decode("ascii", "replace").strip()
            elif kind == 4 and n == 1:  # LONG
                tags[tag] = struct.unpack(order + "I", entry[8:])[0]

    ifd(struct.unpack(order + "I", tiff[4:8])[0])
    exif_ifd = tags.get(TAG_EXIF_IFD)
    if isinstance(exif_ifd, int):
        ifd(exif_ifd)
    return tags


def _device(tags: dict[int, str | int]) -> str | None:
    make, model = str(tags.get(TAG_MAKE, "")), str(tags.get(TAG_MODEL, ""))
    if model.lower().startswith(make.lower()):  # "Canon" + "Canon EOS 80D"
        make = ""
    return " ".join(part for part in (make, model) if part) or None


def _taken(tags: dict[int, str | int]) -> str | None:
    """EXIF "2026:11:20 10:31:02" as ISO "2026-11-20T10:31:02" (no time zone: EXIF has none)."""
    value = str(tags.get(TAG_TAKEN) or tags.get(TAG_DATETIME) or "")
    if len(value) < 19 or value.startswith("0000"):
        return None
    return value[:10].replace(":", "-") + "T" + value[11:19]


def capture_summary(photos: list[Path]) -> dict | None:
    """The cameras (with their photo counts) and the first and last time taken; None without EXIF."""
    devices: Counter[str] = Counter()
    times: list[str] = []
    for path in photos:
        with path.open("rb") as file:
            tags = read_exif(file.read(HEAD_BYTES))
        if device := _device(tags):
            devices[device] += 1
        if taken := _taken(tags):
            times.append(taken)
    if not devices and not times:
        return None
    return {
        "photos": len(photos),
        "devices": [{"name": name, "photos": count} for name, count in devices.most_common()],
        "first": min(times, default=None),
        "last": max(times, default=None),
    }


# Kept: JFIF (APP0), the colour profile (APP2) and Adobe's colour transform (APP14). Everything else
# before the image data goes: EXIF with GPS and orientation (APP1), XMP, IPTC (APP13), comments.
KEPT_JPEG_SEGMENTS = {0xE0, 0xE2, 0xEE}
DROPPED_PNG_CHUNKS = {b"eXIf", b"tEXt", b"iTXt", b"zTXt", b"tIME"}


def strip_metadata(data: bytes) -> bytes:
    """A JPEG or PNG without its metadata. Without the EXIF orientation a browser shows the pixels as
    stored, which is how COLMAP read them. Raises ValueError on a file it cannot walk through."""
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        out, at = bytearray(data[:8]), 8
        while at + 12 <= len(data):
            length = struct.unpack(">I", data[at : at + 4])[0]
            end = at + 12 + length
            if end > len(data):
                break
            if data[at + 4 : at + 8] not in DROPPED_PNG_CHUNKS:
                out += data[at:end]
            at = end
        if not out.endswith(b"IEND\xaeB`\x82"):
            raise ValueError("a broken PNG")
        return bytes(out)
    if not data.startswith(b"\xff\xd8"):
        raise ValueError("not a JPEG or PNG")
    out, at = bytearray(data[:2]), 2
    while at + 4 <= len(data) and data[at] == 0xFF:
        marker = data[at + 1]
        if marker == 0xFF:  # fill byte
            at += 1
            continue
        if marker == 0xDA:  # the image data starts: the rest is kept as it is
            return bytes(out + data[at:])
        end = at + 2 + struct.unpack(">H", data[at + 2 : at + 4])[0]
        metadata = 0xE0 <= marker <= 0xEF or marker == 0xFE
        if not metadata or marker in KEPT_JPEG_SEGMENTS:
            out += data[at:end]
        at = end
    raise ValueError("a broken JPEG")
