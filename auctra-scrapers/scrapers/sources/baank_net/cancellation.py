from __future__ import annotations

import json
import logging
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path
from typing import Protocol

from ingestion.v1.envelope import build_fail_request
from scrapers.sources.baank_net.artifacts import checkpoint_paths
from scrapers.sources.baank_net.checkpoint import CrawlCheckpoint
from scrapers.sources.baank_net.checkpoint_store import LocalFileCheckpointStore
from services.auctra_api.models import CrawlRunStatus
from utils.atomic_json import atomic_write_json
from utils.identifiers import run_artifact_path
from utils.json_types import JsonObject
from utils.logger import get_logger

TERMINAL_SERVER_STATUSES = frozenset({"FAILED", "CANCELLED", "COMPLETED"})

# Interface used to communicate with the Auctra API.
class IngestionRunClient(Protocol):
    def fail_run(
        self,
        crawl_run_id: str,
        request: JsonObject,
        *,
        idempotency_key: str,
    ) -> CrawlRunStatus: ...

    def get_run(self, crawl_run_id: str) -> CrawlRunStatus: ...


class RunCancellationCoordinator:
    # Coordinates expiration evaluation, persistent fail request generation.

    def __init__(
        self,
        checkpoint_store: LocalFileCheckpointStore,
        *,
        ingestion_client: IngestionRunClient | None = None,
        max_idle_hours: int = 24,
        logger: logging.Logger | None = None,
        now_fn: Callable[[], datetime] | None = None,
    ) -> None:
        self._store = checkpoint_store
        self._ingestion_client = ingestion_client
        self._max_idle_hours = max_idle_hours
        self._logger = logger or get_logger("cancellation_coordinator")
        self._now_fn = now_fn or (lambda: datetime.now(timezone.utc))

    @property
    def store(self) -> LocalFileCheckpointStore:
        return self._store

    def sidecar_request_path(self, client_run_id: str) -> Path:
        return run_artifact_path(self._store.checkpoint_dir, client_run_id, ".cancel_req.json")

    def process_run(
        self,
        client_run_id: str,
        *,
        now: datetime | None = None,
    ) -> CrawlCheckpoint | None:
        # Inspect and advance one run through expiration and cancellation closure.
        ref_now = now or self._now_fn()

        # Step 1: Locked expiration check
        checkpoint, transitioned = self._store.request_cancellation_if_expired(
            client_run_id,
            max_idle_hours=self._max_idle_hours,
            now=ref_now,
            reason="CHECKPOINT_EXPIRED",
        )
        if checkpoint is None:
            return None

        if transitioned:
            self._logger.warning(
                "Run %s exceeded %dh inactivity; transitioned to cancelling",
                client_run_id,
                self._max_idle_hours,
            )

        if checkpoint.status != "cancelling":
            return checkpoint

        # Step 2: Authoritative closure with backend
        return self._coordinate_backend_closure(checkpoint, now=ref_now)

    def _coordinate_backend_closure(
        self,
        checkpoint: CrawlCheckpoint,
        *,
        now: datetime,
    ) -> CrawlCheckpoint:
        client_run_id = checkpoint.client_run_id

        # If already confirmed, advance to terminal cancelled
        if checkpoint.backend_cancellation_confirmed:
            return (
                self._store.mark_cancelled(
                    client_run_id,
                    reason=checkpoint.cancellation_reason or "CHECKPOINT_EXPIRED",
                    backend_confirmed=True,
                )
                or checkpoint
            )

        # If the run never registered on the server, backend closure is trivially confirmed
        if not checkpoint.crawl_run_id:
            self._logger.info(
                "Run %s has no server crawlRunId; marking cancelled directly",
                client_run_id,
            )
            return (
                self._store.mark_cancelled(
                    client_run_id,
                    reason=checkpoint.cancellation_reason or "CHECKPOINT_EXPIRED",
                    backend_confirmed=True,
                )
                or checkpoint
            )

        if self._ingestion_client is None:
            self._logger.warning(
                "Run %s requires a backend client to confirm cancellation", client_run_id
            )
            return checkpoint

        crawl_run_id = checkpoint.crawl_run_id
        reason_code = checkpoint.cancellation_reason or "CHECKPOINT_EXPIRED"

        # Build or load persisted request and idempotency key
        sidecar_path = self.sidecar_request_path(client_run_id)
        persisted_entry = self._load_sidecar_request(sidecar_path)

        if persisted_entry is not None:
            fail_request = persisted_entry["request"]
            idempotency_key = persisted_entry["idempotencyKey"]
        else:
            fail_request = build_fail_request(
                ended_at=now.replace(microsecond=0),
                last_attempted_sequence=checkpoint.last_accepted_batch_sequence,
                last_acknowledged_sequence=checkpoint.last_accepted_batch_sequence,
                code=reason_code,
                message="Run cancelled after 24 hours without meaningful progress.",
                retryable=False,
            )
            idempotency_key = f"{client_run_id}:cancel:{reason_code}"
            # Persist request and key before sending
            self._persist_sidecar_request(
                sidecar_path,
                request=fail_request,
                idempotency_key=idempotency_key,
            )

        confirmed = False
        try:
            status_result = self._ingestion_client.fail_run(
                crawl_run_id,
                fail_request,
                idempotency_key=idempotency_key,
            )
            if (
                isinstance(status_result, CrawlRunStatus)
                and status_result.status.upper() in TERMINAL_SERVER_STATUSES
            ):
                confirmed = True
        except Exception as exc:
            self._logger.warning(
                "fail_run uncertain or rejected for crawlRunId=%s: %s; performing status lookup",
                crawl_run_id,
                exc,
            )
            try:
                lookup = self._ingestion_client.get_run(crawl_run_id)
                if (
                    isinstance(lookup, CrawlRunStatus)
                    and lookup.status.upper() in TERMINAL_SERVER_STATUSES
                ):
                    confirmed = True
            except Exception:
                self._logger.exception(
                    "Could not confirm authoritative terminal status for crawlRunId=%s",
                    crawl_run_id,
                )

        if confirmed:
            self._logger.info(
                "Backend cancellation confirmed for clientRunId=%s crawlRunId=%s",
                client_run_id,
                crawl_run_id,
            )
            cancelled = self._store.mark_cancelled(
                client_run_id,
                reason=reason_code,
                backend_confirmed=True,
            )
            # Remove temporary sidecar file after confirmed closure
            try:
                if sidecar_path.exists():
                    sidecar_path.unlink()
            except OSError:
                pass
            return cancelled or checkpoint

        self._logger.warning(
            "Run %s backend cancellation pending confirmation; remaining in cancelling status",
            client_run_id,
        )
        return checkpoint

    def _load_sidecar_request(self, path: Path) -> JsonObject | None:
        if not path.exists():
            return None
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict) and "request" in data and "idempotencyKey" in data:
                return data
        except Exception:
            self._logger.warning("Corrupt sidecar request file %s; will recreate", path)
        return None

    def _persist_sidecar_request(
        self,
        path: Path,
        *,
        request: JsonObject,
        idempotency_key: str,
    ) -> None:
        atomic_write_json(
            path,
            {
                "request": request,
                "idempotencyKey": idempotency_key,
            },
        )

    def run_maintenance(
        self,
        *,
        now: datetime | None = None,
    ) -> list[str]:
        """Scan all checkpoint files in store directory, expiring and cancelling inactive runs."""
        ref_now = now or self._now_fn()
        cancelled_ids: list[str] = []

        if not self._store.checkpoint_dir.is_dir():
            return cancelled_ids

        for json_file in checkpoint_paths(self._store.checkpoint_dir):
            client_run_id = json_file.stem
            try:
                ckpt = self.process_run(client_run_id, now=ref_now)
                if ckpt is not None and ckpt.status == "cancelled":
                    cancelled_ids.append(client_run_id)
            except Exception:
                self._logger.exception(
                    "Error processing cancellation maintenance for %s", client_run_id
                )

        return cancelled_ids
