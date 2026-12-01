"""Byte-counted reads. No decompression is performed by these urllib callers."""

from __future__ import annotations

from http.client import HTTPException
from typing import Protocol

DEFAULT_RESPONSE_MAX_BYTES = 8 * 1024 * 1024
DEFAULT_ASSET_MAX_BYTES = 25 * 1024 * 1024
DEFAULT_DIAGNOSTIC_MAX_BYTES = 16 * 1024
CHUNK_BYTES = 64 * 1024


class Readable(Protocol):
    """A urllib response or HTTPError: both can be read and closed."""

    def read(self, size: int = -1, /) -> bytes: ...

    def close(self) -> None: ...


class ResponseTooLargeError(ValueError):
    """Actual response bytes exceeded the caller's limit."""

    def __init__(self, limit: int) -> None:
        self.limit = limit
        super().__init__(f"Downloaded bytes exceeded limit {limit}")


def validate_byte_limit(limit: int) -> None:
    if isinstance(limit, bool) or not isinstance(limit, int) or limit <= 0:
        raise ValueError("response byte limit must be a positive integer")


def _read_limited(response: Readable, limit: int, *, truncate: bool) -> tuple[bytes, bool]:
    validate_byte_limit(limit)
    chunks = []
    size = 0
    while True:
        chunk = response.read(min(CHUNK_BYTES, limit + 1 - size))
        if not chunk:
            return b"".join(chunks), False
        size += len(chunk)
        if size > limit:
            if not truncate:
                raise ResponseTooLargeError(limit)
            chunks.append(chunk[:len(chunk) - (size - limit)])
            return b"".join(chunks), True
        chunks.append(chunk)


def read_bounded(response: Readable, limit: int) -> bytes:
    return _read_limited(response, limit, truncate=False)[0]


def read_error_diagnostic(response: Readable, limit: int) -> str:
    """Always close errors, even if reading diagnostics fails; preserve their status."""
    try:
        raw, truncated = _read_limited(response, limit, truncate=True)
        return raw.decode("utf-8", errors="replace") + ("\n[truncated]" if truncated else "")
    except (OSError, HTTPException, ValueError) as exc:
        return f"[diagnostic unavailable: {type(exc).__name__}]"
    finally:
        try:
            response.close()
        except (OSError, HTTPException, ValueError):
            # Closing diagnostics must not replace the original HTTP status.
            pass
