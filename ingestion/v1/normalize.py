from __future__ import annotations


# Normalizes the string
def normalize_text(value: str | None) -> str:
    if value is None:
        return ""
    return " ".join(value.strip().split())
