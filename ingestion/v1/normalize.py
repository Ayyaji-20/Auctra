from __future__ import annotations


def normalize_text(value: str | None) -> str:
    """Collapse whitespace so formatting-only differences hash identically."""
    if value is None:
        return ""
    return " ".join(value.strip().split())
