# Property work-queue processor orchestration facade.

from __future__ import annotations

import logging
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime
from hashlib import sha256
from pathlib import Path
from uuid import uuid4

from config.settings import Settings
from ingestion.v1.batching import BatchBuffer, BatchMeta
from models.auction import AuctionSubmission
from scrapers.base.exceptions import ScrapeError
from scrapers.crawl.checkpoint import CheckpointStore
from scrapers.crawl.run_metrics import RunMetrics, record_queue_dead_letter
from scrapers.handoff import PageHandoffCoordinator
from scrapers.sinks.base import BatchSink
from scrapers.workers import drain as drain_mod, message_handler as handler_mod
from scrapers.workers.failure_policy import parse_poison_body
from scrapers.workers.shutdown import ShutdownSignal
from scrapers.workers.stores import RunOutcomeStore
from scrapers.workers.types import PendingLease, RunFailureContext, RunFailureReporter
from scrapers.workqueue.base import PropertyWorkQueue
from scrapers.workqueue.heartbeat import VisibilityHeartbeat, WorkerControl
from scrapers.workqueue.lease import (
    LeaseResolution,
    MessageLease,
    ReceiptOwnershipTracker,
    ReceiptStage,
)
from scrapers.workqueue.models import ReceivedWorkItem
from services.auctra_api.models import BatchAcceptResult, RecordResult
from utils.atomic_json import atomic_write_json
from utils.json_types import JsonObject
from utils.logger import redact_secrets


def assert_no_foreign_run_messages(
    queue: PropertyWorkQueue,
    client_run_id: str,
) -> None:
    foreign = queue.peek_foreign_client_run_ids(
        active_client_run_id=client_run_id,
    )
    if foreign:
        sample = ", ".join(sorted(foreign)[:3])
        raise ScrapeError(
            f"Cannot start crawl run {client_run_id!r}: "
            f"SQS queue contains messages from other run(s): {sample}"
        )


@dataclass
class WorkQueueDrainState:
    consecutive_transient_failures: int = 0
    consecutive_mapping_failures: int = 0
    circuit_breaker_tripped: bool = False
    mapping_breaker_tripped: bool = False
    aborted_run: bool = False
    final_drain_timed_out: bool = False
    pending_leases: dict[str, PendingLease] = field(default_factory=dict)
    in_flight_ids: set[str] = field(default_factory=set)


class PropertyWorkQueueProcessor:
    def __init__(
        self,
        *,
        settings: Settings,
        queue: PropertyWorkQueue,
        processed_store: RunOutcomeStore,
        metrics: RunMetrics,
        logger: logging.Logger,
        client_run_id: str,
        process_listing: Callable[
            [JsonObject, str, int],
            AuctionSubmission | None,
        ],
        shutdown: ShutdownSignal | None = None,
        on_run_failure: RunFailureReporter | None = None,
        on_batch_committed: Callable[[BatchMeta], None] | None = None,
        on_dead_lettered: Callable[[], None] | None = None,
        on_outcome: Callable[[str, str], None] | None = None,
        expected_enqueued_ids: Callable[[], set[str] | None] | set[str] | None = None,
        checkpoint_store: CheckpointStore | None = None,
        ownership_tracker: ReceiptOwnershipTracker | None = None,
    ) -> None:
        self._settings = settings
        self._queue = queue
        self._processed_store = processed_store
        self._metrics = metrics
        self._logger = logger
        self._client_run_id = client_run_id
        self._process_listing = process_listing
        self._shutdown = shutdown or ShutdownSignal()
        self._on_run_failure = on_run_failure
        self._on_batch_committed = on_batch_committed
        self._on_dead_lettered = on_dead_lettered
        self._on_outcome = on_outcome
        self._expected_enqueued_ids = expected_enqueued_ids
        self._checkpoint_store = checkpoint_store
        self._worker_control = WorkerControl()
        self._recovery_instance_id = uuid4().hex
        self._ownership_tracker = ownership_tracker or ReceiptOwnershipTracker(
            uncertainty_requested=lambda: self._worker_control.ownership_uncertain
        )
        self._state = WorkQueueDrainState()

    def _check_worker_control(self) -> None:
        if self._worker_control.ownership_uncertain:
            self._ownership_tracker.mark_all_uncertain()
            self._shutdown.request()
            self._worker_control.check()

    def preserve_uncertain_submission(self, buffer: BatchBuffer, crawl_run_id: str | None) -> None:
        checkpoint_dir = getattr(self._checkpoint_store, "checkpoint_dir", None)
        root = checkpoint_dir or Path(self._settings.ingestion_checkpoint_dir)
        key = sha256(self._client_run_id.encode("utf-8")).hexdigest()
        path = root / "worker-recovery" / key / f"{self._recovery_instance_id}.json"
        self._ownership_tracker.mark_all_uncertain()
        self._shutdown.request()
        atomic_write_json(path, {
            "recovery_format_version": 1,
            "client_run_id": self._client_run_id,
            "crawl_run_id": crawl_run_id,
            "recovery_problem": "Heartbeat failure: receipt ownership is uncertain",
            "buffer": buffer.recovery_evidence(),
            "pending_outcomes": self._processed_store.pending_outcomes,
            "pending_leases": {
                key: {"property_detail_id": pending.property_detail_id,
                      "receipt_handle": pending.lease.receipt_handle,
                      "stage": pending.lease.stage.value}
                for key, pending in self._state.pending_leases.items()
            },
        })
        self._logger.error("Paused inline run %s; recovery evidence=%s", self._client_run_id, path)

    @property
    def ownership_tracker(self) -> ReceiptOwnershipTracker:
        return self._ownership_tracker

    def is_run_cancelled(self, client_run_id: str | None = None) -> bool:
        target_id = client_run_id or self._client_run_id
        if self._checkpoint_store is None or not target_id:
            return False
        checkpoint = self._checkpoint_store.load(target_id)
        return checkpoint is not None and checkpoint.status in ("cancelling", "cancelled")

    def get_expected_ids(self) -> set[str] | None:
        if callable(self._expected_enqueued_ids):
            return self._expected_enqueued_ids()
        return self._expected_enqueued_ids

    @property
    def state(self) -> WorkQueueDrainState:
        return self._state

    def assert_queue_available_for_run(self) -> None:
        assert_no_foreign_run_messages(self._queue, self._client_run_id)

    def drain_until_idle(
        self,
        *,
        batch_buffer: BatchBuffer,
        batch_sink: BatchSink,
        handoff: PageHandoffCoordinator,
        observed_at: datetime,
        page: int | None,
        crawl_run_id: str | None,
        submit_incomplete_records: bool,
    ) -> None:
        drain_mod.drain_until_idle(
            self,
            batch_buffer=batch_buffer,
            batch_sink=batch_sink,
            handoff=handoff,
            observed_at=observed_at,
            page=page,
            crawl_run_id=crawl_run_id,
            submit_incomplete_records=submit_incomplete_records,
        )

    def process_one(
        self,
        received: ReceivedWorkItem,
        *,
        heartbeat: VisibilityHeartbeat,
        batch_buffer: BatchBuffer,
        batch_sink: BatchSink,
        handoff: PageHandoffCoordinator,
        observed_at: datetime,
        crawl_run_id: str | None,
        submit_incomplete_records: bool,
        page: int | None = None,
    ) -> None:
        handler_mod.process_one(
            self,
            received,
            heartbeat=heartbeat,
            batch_buffer=batch_buffer,
            batch_sink=batch_sink,
            handoff=handoff,
            observed_at=observed_at,
            crawl_run_id=crawl_run_id,
            submit_incomplete_records=submit_incomplete_records,
            page=page,
        )

    def drain_final(self, *, timeout_seconds: int) -> bool:
        return drain_mod.drain_final(self, timeout_seconds=timeout_seconds)

    def complete_batch(
        self,
        record_keys: list[str] | list[RecordResult] | BatchAcceptResult,
    ) -> None:
        handler_mod.complete_batch(self, record_keys)

    def abandon_pending_leases(self) -> None:
        handler_mod.abandon_pending_leases(self)

    def _handle_message(
        self,
        received: ReceivedWorkItem,
        *,
        heartbeat: VisibilityHeartbeat,
        batch_buffer: BatchBuffer,
        batch_sink: BatchSink,
        handoff: PageHandoffCoordinator,
        observed_at: datetime,
        page: int | None,
        crawl_run_id: str | None,
        submit_incomplete_records: bool,
    ) -> None:
        handler_mod.handle_message(
            self,
            received,
            heartbeat=heartbeat,
            batch_buffer=batch_buffer,
            batch_sink=batch_sink,
            handoff=handoff,
            observed_at=observed_at,
            page=page,
            crawl_run_id=crawl_run_id,
            submit_incomplete_records=submit_incomplete_records,
        )

    def _flush_due_batches(
        self,
        *,
        batch_buffer: BatchBuffer,
        batch_sink: BatchSink,
        handoff: PageHandoffCoordinator,
        page: int | None,
        crawl_run_id: str | None,
    ) -> None:
        handler_mod.flush_due_batches(
            self,
            batch_buffer=batch_buffer,
            batch_sink=batch_sink,
            handoff=handoff,
            page=page,
            crawl_run_id=crawl_run_id,
        )

    def _release_remaining_in_receive_batch(
        self,
        received: list[ReceivedWorkItem],
        *,
        start_index: int,
    ) -> None:
        drain_mod.release_remaining_in_receive_batch(
            self,
            received,
            start_index=start_index,
        )


def dead_letter_received_message(
    queue: PropertyWorkQueue,
    received: ReceivedWorkItem,
    *,
    heartbeat: VisibilityHeartbeat,
    logger: logging.Logger,
    metrics: RunMetrics,
    reason: str,
    error_code: str,
    error_message: str,
    poison: bool = False,
    processed_store: RunOutcomeStore | None = None,
) -> None:
    prop_id = received.item.property_detail_id if received.item is not None else None
    if prop_id and processed_store and processed_store.get_outcome(prop_id) == "failed":
        queue.delete([received.receipt_handle])
        heartbeat.deregister(received.receipt_handle)
        return

    # 1. Confirm DLQ publication
    queue.publish_dead_letter(
        received,
        reason=reason,
        error_code=error_code,
        error_message=error_message,
    )

    # 2. Persist failed outcome
    if prop_id and processed_store:
        processed_store.write_outcome(prop_id, "failed")

    # 3. Delete original SQS message
    queue.delete([received.receipt_handle])

    # 4. Remove heartbeat and record metrics
    heartbeat.deregister(received.receipt_handle)
    logger.error(
        "Dead-letter SQS message receiveCount=%s reason=%s error=%s",
        received.receive_count,
        reason,
        redact_secrets(error_message),
    )
    record_queue_dead_letter(metrics, poison=poison)


def dead_letter_poison_message(
    queue: PropertyWorkQueue,
    received: ReceivedWorkItem,
    *,
    heartbeat: VisibilityHeartbeat,
    logger: logging.Logger,
    metrics: RunMetrics,
) -> None:
    _, error = parse_poison_body(received.raw_body)
    dead_letter_received_message(
        queue,
        received,
        heartbeat=heartbeat,
        logger=logger,
        metrics=metrics,
        reason="POISON_MESSAGE",
        error_code="POISON",
        error_message=error or "invalid message body",
        poison=True,
    )
