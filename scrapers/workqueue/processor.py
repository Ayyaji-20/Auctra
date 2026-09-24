from __future__ import annotations

import logging
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime
from typing import Protocol

from config.settings import Settings
from ingestion.v1.batching import BatchBuffer, BatchMeta
from ingestion.v1.identity import resolve_listing_identity
from ingestion.v1.serializer import serialize_record
from models.auction import AuctionSubmission
from scrapers.base.exceptions import ScrapeError
from scrapers.crawl.run_metrics import (
    RunMetrics,
    record_queue_dead_letter,
    record_queue_duplicate_skipped,
    record_queue_processed,
    record_queue_transient_retry,
    record_queue_circuit_breaker_trip,
    record_queue_mapping_breaker_trip,
)
from scrapers.handoff import HandoffError, PageHandoffCoordinator
from scrapers.sinks.base import BatchSink
from scrapers.workqueue.backoff import release_delay_seconds
from scrapers.workqueue.base import PropertyWorkQueue
from scrapers.workqueue.heartbeat import VisibilityHeartbeat
from scrapers.workqueue.lease import LeaseResolution, MessageLease
from scrapers.workqueue.models import PropertyWorkItem, ReceivedWorkItem
from scrapers.workqueue.policy import (
    WorkFailureAction,
    classify_work_failure,
    parse_poison_body,
)
from scrapers.workqueue.shutdown import ShutdownSignal
from scrapers.workqueue.stores import ProcessedMarkerStore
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
        processed_store: ProcessedMarkerStore,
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
        heartbeat = VisibilityHeartbeat(
            self._queue,
            interval_seconds=self._settings.sqs_heartbeat_interval_seconds,
            visibility_seconds=self._settings.sqs_visibility_timeout_seconds,
        )
        heartbeat.start()
        try:
            empty_streak = 0
            while empty_streak < self._settings.sqs_empty_receive_streak:
                if self._shutdown.requested:
                    break
                if self._state.circuit_breaker_tripped or self._state.mapping_breaker_tripped:
                    break
                received = self._queue.receive(
                    max_messages=self._settings.sqs_max_messages_per_receive,
                )
                if not received:
                    empty_streak += 1
                    self._flush_due_batches(
                        batch_buffer=batch_buffer,
                        batch_sink=batch_sink,
                        handoff=handoff,
                        page=page,
                        crawl_run_id=crawl_run_id,
                    )
                    continue
                empty_streak = 0
                for index, item in enumerate(received):
                    if self._shutdown.requested:
                        self._release_remaining_in_receive_batch(
                            received,
                            start_index=index - 1,
                        )
                        break
                    try:
                        self._handle_message(
                            item,
                            heartbeat=heartbeat,
                            batch_buffer=batch_buffer,
                            batch_sink=batch_sink,
                            handoff=handoff,
                            observed_at=observed_at,
                            page=page,
                            crawl_run_id=crawl_run_id,
                            submit_incomplete_records=submit_incomplete_records,
                        )
                    except HandoffError:
                        self.abandon_pending_leases()
                        self._release_remaining_in_receive_batch(received, start_index=index)
                        raise
        finally:
            heartbeat.stop()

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
        if self._shutdown.requested:
            self._queue.release(received.receipt_handle, delay_seconds=0)
            return
        if self._state.circuit_breaker_tripped or self._state.mapping_breaker_tripped:
            self._queue.release(received.receipt_handle, delay_seconds=0)
            return
        self._handle_message(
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

    def drain_final(self, *, timeout_seconds: int) -> bool:
        deadline = time.monotonic() + timeout_seconds
        zero_streak = 0
        while time.monotonic() < deadline:
            if (
                self._queue.pending_count() == 0
                and self._queue.not_visible_count() == 0
            ):
                zero_streak += 1
                if zero_streak >= self._settings.sqs_empty_receive_streak:
                    return True
            else:
                zero_streak = 0
            time.sleep(min(self._settings.sqs_wait_time_seconds, 5))
        self._state.final_drain_timed_out = True
        self._metrics.queue_final_drain_timed_out = True
        return False

    def complete_batch(self, record_keys: list[str]) -> None:
        # Persist markers first, then delete SQS messages.
        pending_complete: list[PendingLease] = []
        for record_key in record_keys:
            pending = self._state.pending_leases.pop(record_key, None)
            if pending is None:
                continue
            self._processed_store.mark(pending.property_detail_id)
            pending_complete.append(pending)
        if not pending_complete:
            return
        self._processed_store.flush()
        for pending in pending_complete:
            pending.lease.resolve(LeaseResolution.COMPLETE)
            self._in_flight_remove(pending.property_detail_id)
            record_queue_processed(self._metrics)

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
        # Flush aged partial batches before starting more detail work.
        self._flush_due_batches(
            batch_buffer=batch_buffer,
            batch_sink=batch_sink,
            handoff=handoff,
            page=page,
            crawl_run_id=crawl_run_id,
        )

        def on_resolve(handle: str, resolution: LeaseResolution) -> None:
            heartbeat.deregister(handle)
            self._apply_resolution(received, resolution)

        lease = MessageLease(received.receipt_handle, on_resolve=on_resolve)
        heartbeat.register(received.receipt_handle)

        if received.item is None:
            _, error = parse_poison_body(received.raw_body)
            self._logger.error(
                "Poison SQS message receiveCount=%s error=%s",
                received.receive_count,
                error,
            )
            record_queue_dead_letter(self._metrics, poison=True)
            lease.resolve(LeaseResolution.DEAD_LETTER)
            self._queue.dead_letter(
                received,
                reason="POISON_MESSAGE",
                error_code="POISON",
                error_message=error or "invalid message body",
            )
            return

        item = received.item
        if item.is_enumeration_complete():
            self._logger.info(
                "Received enumeration_complete clientRunId=%s discovered=%s isComplete=%s",
                item.client_run_id,
                item.discovered_count,
                item.enumeration_is_complete,
            )
            lease.resolve(LeaseResolution.COMPLETE)
            return

        property_id = item.property_detail_id
        if item.client_run_id != self._client_run_id:
            self._logger.warning(
                "Releasing SQS message for other run propertyDetailId=%s clientRunId=%s",
                property_id,
                item.client_run_id,
            )
            lease.resolve(LeaseResolution.ABANDON)
            return

        if self._processed_store.is_processed(property_id):
            self._logger.info(
                "Skipping already accepted propertyDetailId=%s clientRunId=%s",
                property_id,
                self._client_run_id,
            )
            lease.resolve(LeaseResolution.COMPLETE)
            return

        if property_id in self._state.in_flight_ids:
            record_queue_duplicate_skipped(self._metrics)
            self._logger.info(
                "Skipping in-flight duplicate propertyDetailId=%s clientRunId=%s",
                property_id,
                self._client_run_id,
            )
            lease.resolve(LeaseResolution.COMPLETE)
            return

        raw_source = _listing_from_message(item)
        if raw_source is None:
            self._resolve_permanent(
                received,
                lease,
                reason="LISTING_PAYLOAD_MISSING",
                error_code="PERMANENT",
                message=f"no listing payload for propertyDetailId={property_id}",
                mapping_failure=False,
            )
            return

        self._logger.info(
            "Processing propertyDetailId=%s clientRunId=%s page=%s receiveCount=%s",
            property_id,
            item.client_run_id,
            item.discovered_on_page,
            received.receive_count,
        )
        self._state.in_flight_ids.add(property_id)
        try:
            auction = self._process_listing(
                raw_source,
                property_id,
                item.discovered_on_page,
            )
        except Exception as exc:
            self._resolve_failure(received, lease, exc)
            return

        if auction is None:
            self._resolve_permanent(
                received,
                lease,
                reason="UNMAPPABLE_RECORD",
                error_code="PERMANENT",
                message=f"propertyDetailId={property_id} could not be mapped",
                mapping_failure=True,
            )
            return

        record_key = resolve_listing_identity(auction).record_key
        pending_keys = batch_buffer.pending_record_keys()
        if record_key in pending_keys:
            record_queue_duplicate_skipped(self._metrics)
            self._logger.info(
                "Skipping duplicate recordKey=%s propertyDetailId=%s clientRunId=%s",
                record_key,
                property_id,
                self._client_run_id,
            )
            lease.resolve(LeaseResolution.COMPLETE)
            self._in_flight_remove(property_id)
            return

        wire = serialize_record(
            auction,
            observed_at=observed_at,
            image_ids=auction.image_document_ids(),
            lenient=submit_incomplete_records,
        )
        try:
            pending_batches = batch_buffer.add(wire)
        except ValueError as exc:
            self._resolve_failure(received, lease, exc)
            return

        self._state.pending_leases[record_key] = PendingLease(
            lease=lease,
            property_detail_id=property_id,
        )
        self._state.consecutive_transient_failures = 0
        self._state.consecutive_mapping_failures = 0

        if pending_batches:
            try:
                self._submit_pending(
                    pending_batches,
                    batch_buffer=batch_buffer,
                    batch_sink=batch_sink,
                    handoff=handoff,
                    page=page,
                    crawl_run_id=crawl_run_id,
                )
            except HandoffError:
                self.abandon_pending_leases()
                raise

    def _flush_due_batches(
        self,
        *,
        batch_buffer: BatchBuffer,
        batch_sink: BatchSink,
        handoff: PageHandoffCoordinator,
        page: int | None,
        crawl_run_id: str | None,
    ) -> None:
        age = batch_buffer.pending_age_seconds()
        pending_batches = batch_buffer.flush_due(
            self._settings.ingestion_batch_max_wait_seconds,
        )
        if not pending_batches:
            return
        self._logger.info(
            "Time-based batch flush records=%s ageSeconds=%.1f maxWaitSeconds=%s",
            pending_batches[0][1].record_count,
            age if age is not None else 0.0,
            self._settings.ingestion_batch_max_wait_seconds,
        )
        self._submit_pending(
            pending_batches,
            batch_buffer=batch_buffer,
            batch_sink=batch_sink,
            handoff=handoff,
            page=page,
            crawl_run_id=crawl_run_id,
        )

    def _submit_pending(
        self,
        pending_batches: list[tuple[JsonObject, BatchMeta]],
        *,
        batch_buffer: BatchBuffer,
        batch_sink: BatchSink,
        handoff: PageHandoffCoordinator,
        page: int | None,
        crawl_run_id: str | None,
    ) -> None:
        for batch, meta in pending_batches:
            handoff.submit_batch(
                batch_sink,
                batch,
                meta,
                page=page,
                crawl_run_id=crawl_run_id,
            )
            if self._on_batch_committed is not None:
                self._on_batch_committed(meta)
            batch_buffer.commit_accepted(meta)
            record_keys = [
                record["recordKey"]
                for record in batch.get("records", [])
                if isinstance(record.get("recordKey"), str)
            ]
            self.complete_batch(record_keys)

    def _resolve_failure(self, received: ReceivedWorkItem, lease: MessageLease, exc: Exception) -> None:
        decision = classify_work_failure(exc)
        property_id = received.item.property_detail_id
        self._in_flight_remove(property_id)
        if decision.action is WorkFailureAction.ABORT_RUN:
            self._state.aborted_run = True
            self._notify_run_failure(
                error_code=decision.error_code,
                message=decision.message,
            )
            lease.resolve(LeaseResolution.ABANDON)
            raise ScrapeError(decision.message) from exc
        if decision.action is WorkFailureAction.DEAD_LETTER:
            self._resolve_permanent(
                received,
                lease,
                reason=decision.error_code,
                error_code=decision.error_code,
                message=decision.message,
                mapping_failure=decision.is_mapping_failure,
            )
            return

        record_queue_transient_retry(self._metrics)
        self._state.consecutive_transient_failures += 1
        if (
            self._state.consecutive_transient_failures
            >= self._settings.sqs_circuit_breaker_threshold
        ):
            record_queue_circuit_breaker_trip(self._metrics)
            self._state.circuit_breaker_tripped = True
            self._notify_run_failure(
                error_code="TRANSIENT_CIRCUIT_BREAKER",
                message=(
                    f"Transient failures exceeded threshold after "
                    f"{self._state.consecutive_transient_failures} consecutive errors"
                ),
            )
            lease.resolve(LeaseResolution.ABANDON)
            self._logger.warning(
                "Transient circuit breaker tripped after %s consecutive failures "
                "propertyDetailId=%s clientRunId=%s",
                self._state.consecutive_transient_failures,
                property_id,
                self._client_run_id,
            )
            return

        delay = release_delay_seconds(
            received.receive_count,
            base_seconds=self._settings.sqs_base_backoff_seconds,
            max_seconds=self._settings.sqs_max_backoff_seconds,
        )
        self._logger.warning(
            "Retrying propertyDetailId=%s clientRunId=%s receiveCount=%s "
            "delay=%.1fs error=%s",
            property_id,
            self._client_run_id,
            received.receive_count,
            delay,
            redact_secrets(decision.message),
        )
        lease.resolve(LeaseResolution.RETRY)
        self._queue.release(received.receipt_handle, delay_seconds=delay)

    def _resolve_permanent(
        self,
        received: ReceivedWorkItem,
        lease: MessageLease,
        *,
        reason: str,
        error_code: str,
        message: str,
        mapping_failure: bool,
    ) -> None:
        self._in_flight_remove(received.item.property_detail_id)
        trip_mapping_breaker = False
        if mapping_failure:
            self._state.consecutive_mapping_failures += 1
            trip_mapping_breaker = (
                self._state.consecutive_mapping_failures
                >= self._settings.sqs_mapping_failure_threshold
            )
            if trip_mapping_breaker:
                record_queue_mapping_breaker_trip(self._metrics)
                self._state.mapping_breaker_tripped = True
        else:
            self._state.consecutive_mapping_failures = 0

        property_id = received.item.property_detail_id if received.item is not None else "?"
        self._logger.error(
            "Dead-letter propertyDetailId=%s clientRunId=%s reason=%s error=%s",
            property_id,
            self._client_run_id,
            reason,
            redact_secrets(message),
        )
        record_queue_dead_letter(self._metrics)
        lease.resolve(LeaseResolution.DEAD_LETTER)
        self._queue.dead_letter(
            received,
            reason=reason,
            error_code=error_code,
            error_message=message,
        )
        if trip_mapping_breaker:
            self._notify_run_failure(
                error_code="MAPPING_CIRCUIT_BREAKER",
                message="Source mapping failed repeatedly; source contract may have changed",
            )
            raise ScrapeError(
                "Source mapping failed repeatedly; source contract may have changed"
            )

    def _notify_run_failure(
        self,
        *,
        error_code: str,
        message: str,
        last_attempted_sequence: int = 0,
    ) -> None:
        if self._on_run_failure is None:
            return
        self._on_run_failure(
            RunFailureContext(
                error_code=error_code,
                message=message,
                last_attempted_sequence=last_attempted_sequence,
            )
        )

    def _apply_resolution(
        self,
        received: ReceivedWorkItem,
        resolution: LeaseResolution,
    ) -> None:
        handle = received.receipt_handle
        if resolution is LeaseResolution.COMPLETE:
            self._queue.delete([handle])
        elif resolution is LeaseResolution.RETRY:
            return
        elif resolution is LeaseResolution.DEAD_LETTER:
            return
        elif resolution is LeaseResolution.ABANDON:
            self._queue.release(handle, delay_seconds=0)

    def abandon_pending_leases(self) -> None:
        self._resolve_unresolved_leases(LeaseResolution.ABANDON)

    def _release_remaining_in_receive_batch(
        self,
        received: list[ReceivedWorkItem],
        *,
        start_index: int,
    ) -> None:
        for message in received[start_index + 1 :]:
            self._queue.release(message.receipt_handle, delay_seconds=0)

    def _resolve_unresolved_leases(self, resolution: LeaseResolution) -> None:
        for pending in list(self._state.pending_leases.values()):
            pending.lease.resolve(resolution)
            self._in_flight_remove(pending.property_detail_id)
        self._state.pending_leases.clear()

    def _in_flight_remove(self, property_detail_id: str) -> None:
        self._state.in_flight_ids.discard(property_detail_id)


def _listing_from_message(item: PropertyWorkItem) -> JsonObject | None:
    listing = item.listing
    if isinstance(listing, dict) and listing:
        return listing
    return None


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
