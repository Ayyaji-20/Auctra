from __future__ import annotations

from pathlib import PurePosixPath
from urllib.parse import urlparse

DOCUMENT_MIME_BY_SUFFIX = {
    ".pdf": "application/pdf",
}

PHOTO_MIME_BY_SUFFIX = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
}

DEFAULT_DOCUMENT_MIME = "application/pdf"
DEFAULT_PHOTO_MIME = "image/jpeg"
SOURCE_SNAPSHOT_MIME = "application/json"


def filename_from_url(url: str, *, fallback: str) -> str:
    path = urlparse(url).path
    name = PurePosixPath(path).name
    return name if name else fallback


def infer_document_mime(filename: str) -> str:
    suffix = PurePosixPath(filename).suffix.lower()
    return DOCUMENT_MIME_BY_SUFFIX.get(suffix, DEFAULT_DOCUMENT_MIME)


def infer_photo_mime(filename: str) -> str:
    suffix = PurePosixPath(filename).suffix.lower()
    return PHOTO_MIME_BY_SUFFIX.get(suffix, DEFAULT_PHOTO_MIME)
