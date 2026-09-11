from __future__ import annotations

import json
from pathlib import Path

from utils.atomic_json import atomic_write_json


class ProcessedMarkerStore:
    """Accepted property IDs for a worker session (file-backed or in-memory)."""

    def __init__(self, path: Path | None = None) -> None:
        self._path = path
        self._seen: set[str] = set()
        self._dirty = False
        if path is not None:
            self._load()

    def mark(self, property_detail_id: str) -> None:
        """Remember the id in memory."""
        if property_detail_id not in self._seen:
            self._seen.add(property_detail_id)
            self._dirty = True

    def flush(self) -> None:
        """Write dirty markers to disk once."""
        if self._path is None or not self._dirty:
            return
        self._persist()
        self._dirty = False

    def write_marker(self, property_detail_id: str) -> None:
        """Record and persist one accepted property immediately."""
        self.mark(property_detail_id)
        self.flush()

    def is_processed(self, property_detail_id: str) -> bool:
        return property_detail_id in self._seen

    def _load(self) -> None:
        assert self._path is not None
        if not self._path.is_file():
            return
        try:
            payload = json.loads(self._path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return
        ids = payload.get("propertyDetailIds") if isinstance(payload, dict) else None
        if not isinstance(ids, list):
            return
        self._seen = {item for item in ids if isinstance(item, str) and item}

    def _persist(self) -> None:
        if self._path is None:
            return
        atomic_write_json(
            self._path,
            {"propertyDetailIds": sorted(self._seen)},
        )
