# Persists one checkpoint JSON file per clientRunId.

from __future__ import annotations

import json
from collections.abc import Callable
from datetime import datetime, timedelta, timezone
from pathlib import Path

from scrapers.sources.baank_net.checkpoint import (
    CheckpointError,
    CrawlCheckpoint,
    checkpoint_last_progress_at,
    reconcile_checkpoint_transition,
)
from utils.atomic_json import atomic_write_json
from utils.file_lock import InterProcessFileLock
from utils.identifiers import run_artifact_path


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
        return run_artifact_path(self._checkpoint_dir, client_run_id, ".json")

    def lock_path_for(self, client_run_id: str) -> Path:
        # Lock file stays separate from the checkpoint JSON path.
        return run_artifact_path(self._checkpoint_dir, client_run_id, ".json.lock")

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
        checkpoint = CrawlCheckpoint.from_wire(payload)
        if checkpoint.client_run_id != client_run_id:
            raise CheckpointError("Checkpoint identity differs from its filename")
        return checkpoint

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

    def request_cancellation_if_expired(
        self,
        client_run_id: str,
        *,
        max_idle_hours: int,
        now: datetime | None = None,
        reason: str = "CHECKPOINT_EXPIRED",
    ) -> tuple[CrawlCheckpoint | None, bool]:
        """Atomically check expiration and transition to cancelling under the file lock."""
        with InterProcessFileLock(self.lock_path_for(client_run_id)):
            current = self.load(client_run_id)
            if current is None:
                return None, False
            if current.status != "active":
                return current, False
            if self._after_locked_read is not None:
                self._after_locked_read(current)

            ref_now = now or datetime.now(timezone.utc)
            last_progress = checkpoint_last_progress_at(current)
            if ref_now - last_progress >= timedelta(hours=max_idle_hours):
                cancelling = current.request_cancellation(
                    reason=reason,
                    requested_at=ref_now.replace(microsecond=0).isoformat(),
                )
                saved = reconcile_checkpoint_transition(current, cancelling)
                if saved != current:
                    self._replace(saved)
                return saved, True
            return current, False

    def mark_cancelled(
        self,
        client_run_id: str,
        *,
        reason: str | None = None,
        backend_confirmed: bool = False,
        ended_at: str | None = None,
    ) -> CrawlCheckpoint | None:
        def mutate(current: CrawlCheckpoint) -> CrawlCheckpoint:
            return current.mark_cancelled(
                reason=reason,
                backend_confirmed=backend_confirmed,
                ended_at=ended_at,
            )

        return self.update(client_run_id, mutate)

    def _replace(self, checkpoint: CrawlCheckpoint) -> None:
        atomic_write_json(self.path_for(checkpoint.client_run_id), checkpoint.to_wire())

