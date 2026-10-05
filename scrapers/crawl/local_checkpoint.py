from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path

from scrapers.crawl.checkpoint import (
    CheckpointError,
    CrawlCheckpoint,
    reconcile_checkpoint_transition,
)
from utils.atomic_json import atomic_write_json
from utils.file_lock import InterProcessFileLock


#Persists one checkpoint JSON file per clientRunId.
class LocalFileCheckpointStore:

    def __init__(
        self,
        checkpoint_dir: Path,
        *,
        after_locked_read: Callable[[CrawlCheckpoint], None] | None = None,
    ) -> None:
        self._checkpoint_dir = checkpoint_dir
        self._checkpoint_dir.mkdir(parents=True, exist_ok=True)
        # Optional test hook after locked read.
        self._after_locked_read = after_locked_read

    @property
    def checkpoint_dir(self) -> Path:
        return self._checkpoint_dir

    def path_for(self, client_run_id: str) -> Path:
        return self._checkpoint_dir / f"{client_run_id}.json"

    def lock_path_for(self, client_run_id: str) -> Path:
        # Lock file stays separate from the checkpoint JSON path.
        return self._checkpoint_dir / f"{client_run_id}.json.lock"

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

    def create(self, checkpoint: CrawlCheckpoint) -> CrawlCheckpoint:
        # Create-only; refuse if the run file already exists.
        with InterProcessFileLock(self.lock_path_for(checkpoint.client_run_id)):
            existing = self.load(checkpoint.client_run_id)
            if existing is not None:
                raise CheckpointError(
                    f"Checkpoint for run {checkpoint.client_run_id!r} already exists"
                )
            self._replace(checkpoint)
            return checkpoint

    def update(
        self,
        client_run_id: str,
        mutation: Callable[[CrawlCheckpoint], CrawlCheckpoint],
    ) -> CrawlCheckpoint | None:
        # Locked read/modify/write for one clientRunId.
        with InterProcessFileLock(self.lock_path_for(client_run_id)):
            current = self.load(client_run_id)
            if current is None:
                return None
            if self._after_locked_read is not None:
                self._after_locked_read(current)
            proposed = mutation(current)
            saved = reconcile_checkpoint_transition(current, proposed)
            if saved == current:
                return current
            self._replace(saved)
            return saved

    def save(self, checkpoint: CrawlCheckpoint) -> None:
        # Prefer create()/update(); save merges when the file already exists.
        with InterProcessFileLock(self.lock_path_for(checkpoint.client_run_id)):
            current = self.load(checkpoint.client_run_id)
            if current is None:
                self._replace(checkpoint)
                return
            saved = reconcile_checkpoint_transition(current, checkpoint)
            self._replace(saved)

    def finalize(
        self,
        client_run_id: str,
        *,
        ended_at: str | None = None,
        discovered_count: int | None = None,
        submitted_record_count: int | None = None,
        locally_rejected_count: int | None = None,
        is_complete: bool | None = None,
        last_accepted_batch_sequence: int | None = None,
    ) -> CrawlCheckpoint | None:
        def mutate(current: CrawlCheckpoint) -> CrawlCheckpoint:
            return current.mark_completed(
                ended_at=ended_at,
                discovered_count=discovered_count,
                submitted_record_count=submitted_record_count,
                locally_rejected_count=locally_rejected_count,
                is_complete=is_complete,
                last_accepted_batch_sequence=last_accepted_batch_sequence,
            )

        return self.update(client_run_id, mutate)

    def _replace(self, checkpoint: CrawlCheckpoint) -> None:
        atomic_write_json(self.path_for(checkpoint.client_run_id), checkpoint.to_wire())
