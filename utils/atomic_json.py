from __future__ import annotations

import json
import os
import time
import uuid
from pathlib import Path
from typing import Any

_REPLACE_ATTEMPTS = 8


def atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    """Write JSON atomically via a sibling .tmp file and replace.

    On Windows, replace can fail with WinError 5 if another process (worker)
    has the destination open. Retry briefly instead of crashing the crawl.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_name(f"{path.name}.{os.getpid()}.{uuid.uuid4().hex}.tmp")
    tmp_path.write_text(
        json.dumps(payload, indent=2, ensure_ascii=False, default=str),
        encoding="utf-8",
    )
    last_error: OSError | None = None
    try:
        for attempt in range(_REPLACE_ATTEMPTS):
            try:
                os.replace(tmp_path, path)
                return
            except PermissionError as exc:
                last_error = exc
                time.sleep(0.05 * (attempt + 1))
        assert last_error is not None
        raise last_error
    finally:
        tmp_path.unlink(missing_ok=True)
