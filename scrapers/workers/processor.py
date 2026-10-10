#Property work-queue processor orchestration facade.

from __future__ import annotations

import logging
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime
from typing import Protocol

from config.settings import Settings
from ingestion.v1.batching import BatchBuffer, BatchMeta
from models.auction import AuctionSubmission
from scrapers.base.exceptions import ScrapeError
from scrapers.crawl.run_metrics import RunMetrics, record_queue_dead_letter
from scrapers.handoff import PageHandoffCoordinator
from scrapers.sinks.base import BatchSink
from scrapers.workqueue.base import PropertyWorkQueue
from scrapers.workqueue.heartbeat import VisibilityHeartbeat
from scrapers.workqueue.lease import LeaseResolution, MessageLease
from scrapers.workqueue.models import ReceivedWorkItem
from scrapers.workers import drain as drain_mod
from scrapers.workers import message_handler as handler_mod
from scrapers.workers.failure_policy import parse_poison_body
from scrapers.workers.shutdown import ShutdownSignal
from scrapers.workers.stores import RunOutcomeStore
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


@dataclass(frozen=True)
class RunFailureContext:
    error_code: str
    message: str
    last_attempted_sequence: int = 0


class RunFailureReporter(Protocol):
    def __call__(self, context: RunFailureContext) -> None: ...


@dataclass
class PendingLease:
    lease: MessageLease
    property_detail_id: str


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
        self._state = WorkQueueDrainState()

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

    def complete_batch(self, record_keys: list[str]) -> None:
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
) -> None:
    def on_resolve(handle: str, resolution: LeaseResolution) -> None:
        heartbeat.deregister(handle)
        if resolution is LeaseResolution.COMPLETE:
            queue.delete([handle])

    lease = MessageLease(received.receipt_handle, on_resolve=on_resolve)
    heartbeat.register(received.receipt_handle)
    logger.error(
        "Dead-letter SQS message receiveCount=%s reason=%s error=%s",
        received.receive_count,
        reason,
        redact_secrets(error_message),
    )
    record_queue_dead_letter(metrics, poison=poison)
    lease.resolve(LeaseResolution.DEAD_LETTER)
    queue.dead_letter(
        received,
        reason=reason,
        error_code=error_code,
        error_message=error_message,
    )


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
