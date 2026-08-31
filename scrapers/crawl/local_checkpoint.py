from __future__ import annotations

import json
from pathlib import Path

from scrapers.crawl.checkpoint import CheckpointError, CrawlCheckpoint
from utils.atomic_json import atomic_write_json


class LocalFileCheckpointStore:
    """Persists one checkpoint JSON file per clientRunId."""

    def __init__(self, checkpoint_dir: Path) -> None:
        self._checkpoint_dir = checkpoint_dir
        self._checkpoint_dir.mkdir(parents=True, exist_ok=True)

    @property
    def checkpoint_dir(self) -> Path:
        return self._checkpoint_dir

    def path_for(self, client_run_id: str) -> Path:
        return self._checkpoint_dir / f"{client_run_id}.json"

    def load(self, client_run_id: str) -> CrawlCheckpoint | None:
        path = self.path_for(client_run_id)
        if not path.exists():
            return None
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            raise CheckpointError(
                f"Checkpoint file {path} is not valid JSON"
            ) from exc
        if not isinstance(payload, dict):
            raise CheckpointError(f"Checkpoint file {path} must contain a JSON object")
        return CrawlCheckpoint.from_wire(payload)

    def save(self, checkpoint: CrawlCheckpoint) -> None:
        atomic_write_json(self.path_for(checkpoint.client_run_id), checkpoint.to_wire())

    def finalize(self, client_run_id: str) -> None:
        checkpoint = self.load(client_run_id)
        if checkpoint is not None:
            self.save(checkpoint.mark_completed())
