from __future__ import annotations

import re
from pathlib import Path

_RUN_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]*\Z")
_RESERVED = re.compile(r"(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)", re.IGNORECASE)


def validate_run_id(value: object) -> str:
    if (not isinstance(value, str) or not _RUN_ID.fullmatch(value)
            or value.endswith(".") or _RESERVED.match(value)
            or value.endswith((".processed", ".cancel_req", ".complete_req"))):
        raise ValueError("clientRunId must be a safe, nonempty run identifier")
    return value


def run_artifact_path(root: Path, run_id: str, suffix: str = "") -> Path:
    validate_run_id(run_id)
    target = root / f"{run_id}{suffix}"
    if not target.resolve().is_relative_to(root.resolve()):
        raise ValueError("run artifact escapes its storage root")
    return target


def source_id(value: object) -> str | None:
    if type(value) is int:
        return str(value) if value >= 0 else None
    if isinstance(value, str) and value and value == value.strip():
        if not any(character in value for character in "/\\?#") and not any(ord(c) < 32 for c in value):
            return value
    return None
