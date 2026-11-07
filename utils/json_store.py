from __future__ import annotations

import json
import re
from collections.abc import Callable
from pathlib import Path

from utils.atomic_json import atomic_write_json, durable_unlink
from utils.file_lock import InterProcessFileLock
from utils.json_types import JsonObject

__all__ = ["JsonFileStore", "JsonStoreError"]

_KEY = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$")


class JsonStoreError(ValueError):
    pass


class JsonFileStore:
    """One JSON object per key in a directory: atomic writes, locked read-modify-write."""

    def __init__(self, directory: Path, *, lock_timeout_seconds: float = 60.0) -> None:
        self._dir = Path(directory)
        self._lock_timeout = lock_timeout_seconds

    @property
    def directory(self) -> Path:
        return self._dir

    def read(self, key: str) -> JsonObject | None:
        path = self._path(key)
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return None
        if not isinstance(payload, dict):
            raise JsonStoreError(f"{path} does not contain a JSON object")
        return payload

    def create(self, key: str, data: JsonObject) -> None:
        with self._lock(key):
            if self._path(key).exists():
                raise FileExistsError(f"{self._path(key)} already exists")
            atomic_write_json(self._path(key), data)

    def write(self, key: str, data: JsonObject) -> None:
        with self._lock(key):
            atomic_write_json(self._path(key), data)

    def update(self, key: str, change: Callable[[JsonObject], JsonObject]) -> JsonObject | None:
        """Apply `change` under the key's lock; None (and no write) when the key doesn't exist."""
        with self._lock(key):
            current = self.read(key)
            if current is None:
                return None
            updated = change(current)
            atomic_write_json(self._path(key), updated)
            return updated

    def delete(self, key: str) -> None:
        with self._lock(key):
            durable_unlink(self._path(key))

    def keys(self) -> list[str]:
        if not self._dir.is_dir():
            return []
        return sorted(path.stem for path in self._dir.glob("*.json") if _KEY.match(path.stem))

    def _path(self, key: str) -> Path:
        if not _KEY.match(key):
            raise JsonStoreError(f"Invalid store key: {key!r}")
        return self._dir / f"{key}.json"

    def _lock(self, key: str) -> InterProcessFileLock:
        self._path(key)
        return InterProcessFileLock(
            self._dir / f".{key}.lock",
            timeout_seconds=self._lock_timeout,
        )
