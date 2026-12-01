"""NIT (sale notice) zips: safe extraction of the PDFs inside.

The site serves a NIT zip only when the request carries the auction's detail page as
Referer. Downloading lives in C1Scraper.fetch_notice;
this module only turns zip bytes into checked PDF files, so it can be tested offline.
"""

from __future__ import annotations

import io
import zipfile
from dataclasses import dataclass, field
from pathlib import PurePosixPath

from scrapers.base.exceptions import ScrapeError

MEBIBYTE = 1024 * 1024
# Largest zip we download. Seen so far: 3–4 MB.
MAX_ZIP_BYTES = 50 * MEBIBYTE
# Auctra's limit for one document.
MAX_PDF_BYTES = 25 * MEBIBYTE
# Guards against zip bombs (tiny zips that expand to huge files).
MAX_FILES = 50
MAX_TOTAL_UNCOMPRESSED = 200 * MEBIBYTE


class NoticeError(ValueError):
    """The download is not a usable NIT zip."""


class NoticeUnavailable(ScrapeError):
    """A NIT zip couldn't be used. transient: worth retrying later (5xx, 429, network)."""

    def __init__(self, message: str, *, transient: bool) -> None:
        super().__init__(message)
        self.transient = transient


@dataclass(frozen=True)
class NoticeFile:
    filename: str
    member: str
    data: bytes


@dataclass
class NoticeBundle:
    files: list[NoticeFile] = field(default_factory=list)
    skipped: list[str] = field(default_factory=list)


def _read_capped(archive: zipfile.ZipFile, info: zipfile.ZipInfo, limit: int) -> bytes | None:
    """Read one member, stopping once it exceeds the limit (headers can lie about size)."""
    chunks: list[bytes] = []
    total = 0
    with archive.open(info) as handle:
        while chunk := handle.read(64 * 1024):
            total += len(chunk)
            if total > limit:
                return None
            chunks.append(chunk)
    return b"".join(chunks)


def extract_notice_pdfs(zip_bytes: bytes) -> NoticeBundle:
    if not zip_bytes.startswith(b"PK"):
        preview = zip_bytes[:80].decode("utf-8", errors="replace").strip()
        raise NoticeError(f"not a zip file; the site returned: {preview!r}")
    if len(zip_bytes) > MAX_ZIP_BYTES:
        raise NoticeError(f"zip is {len(zip_bytes)} bytes, over the {MAX_ZIP_BYTES} limit")

    try:
        archive = zipfile.ZipFile(io.BytesIO(zip_bytes))
    except zipfile.BadZipFile as exc:
        raise NoticeError(f"broken zip file: {exc}") from exc

    bundle = NoticeBundle()
    with archive:
        members = [info for info in archive.infolist() if not info.is_dir()]
        if len(members) > MAX_FILES:
            raise NoticeError(f"zip has {len(members)} files, over the {MAX_FILES} limit")
        if sum(info.file_size for info in members) > MAX_TOTAL_UNCOMPRESSED:
            raise NoticeError("zip expands beyond the size limit")

        budget = MAX_TOTAL_UNCOMPRESSED
        seen_names: set[str] = set()
        for info in members:
            name = PurePosixPath(info.filename).name  # never trust folder paths in a zip
            if not name.lower().endswith(".pdf"):
                bundle.skipped.append(f"{name}: not a PDF")
                continue
            if name in seen_names:
                bundle.skipped.append(f"{name}: duplicate file name")
                continue
            data = _read_capped(archive, info, min(MAX_PDF_BYTES, budget))
            if data is None:
                if budget < MAX_PDF_BYTES:
                    raise NoticeError("zip expands beyond the size limit")
                bundle.skipped.append(f"{name}: larger than {MAX_PDF_BYTES} bytes")
                continue
            budget -= len(data)
            if not data.startswith(b"%PDF"):
                bundle.skipped.append(f"{name}: not a real PDF")
                continue
            seen_names.add(name)
            bundle.files.append(NoticeFile(filename=name, member=info.filename, data=data))
    return bundle
