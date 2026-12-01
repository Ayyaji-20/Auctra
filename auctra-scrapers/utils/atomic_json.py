from __future__ import annotations

import json
import os
import time
import uuid
from pathlib import Path
from typing import Any

from utils.json_types import JsonObject

_REPLACE_ATTEMPTS = 8


class UnconfirmedWriteError(OSError):
    """Raised when atomic replacement succeeds but directory synchronization fails."""


def _sync_directory(directory: Path) -> None:
    """Synchronize the containing directory on platforms where supported."""
    if os.name == "nt":
        return
    flags = os.O_RDONLY
    if hasattr(os, "O_DIRECTORY"):
        flags |= os.O_DIRECTORY
    dir_fd = os.open(directory, flags)
    try:
        os.fsync(dir_fd)
    finally:
        os.close(dir_fd)


def durable_unlink(path: Path) -> None:
    path.unlink(missing_ok=True)
    _sync_directory(path.parent)


def atomic_write_json(path: Path, payload: JsonObject | Any) -> None:
    """Write JSON via a temp file, synchronize, then atomically replace."""
    content = json.dumps(payload, indent=2, ensure_ascii=False, default=str)

    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_name(f".{uuid.uuid4().hex[:8]}.tmp")

    try:
        with open(tmp_path, "w", encoding="utf-8") as f:
            f.write(content)
            f.flush()
            os.fsync(f.fileno())

        last_error: OSError | None = None
        for attempt in range(_REPLACE_ATTEMPTS):
            try:
                os.replace(tmp_path, path)
                break
            except PermissionError as exc:
                last_error = exc
                time.sleep(0.05 * (attempt + 1))
        else:
            assert last_error is not None
            raise last_error

        try:
            _sync_directory(path.parent)
        except OSError as exc:
            raise UnconfirmedWriteError(
                f"Atomic replacement of {path} succeeded, but directory synchronization failed: {exc}. "
                "The destination may contain new data but persistence is unconfirmed."
            ) from exc
    finally:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
