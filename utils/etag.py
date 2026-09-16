"""Normalize CDN ETag values for compare-and-store."""

from __future__ import annotations


def normalize_etag(value: str | None) -> str | None:
    if value is None:
        return None

    normalized = value.strip()
    if normalized.upper().startswith("W/"):
        normalized = normalized[2:].strip()
    if len(normalized) >= 2 and normalized.startswith('"') and normalized.endswith('"'):
        normalized = normalized[1:-1]
    return normalized or None
