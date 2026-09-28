from __future__ import annotations


# This module contains functions for normalizing text values in the payloads.
def normalize_text(value: str | None) -> str:
    if value is None:
        return ""
    return " ".join(value.strip().split())
