#Process one property work-queue message into batches, leases, or failures.

from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING

from ingestion.v1.batching import BatchBuffer, BatchMeta
from ingestion.v1.identity import resolve_listing_identity
from ingestion.v1.serializer import serialize_record
from scrapers.base.exceptions import ScrapeError
from scrapers.crawl.run_metrics import (
    record_queue_circuit_breaker_trip,
    record_queue_dead_letter,
    record_queue_duplicate_skipped,
    record_queue_mapping_breaker_trip,
    record_queue_processed,
    record_queue_transient_retry,
)
from scrapers.handoff import HandoffError, PageHandoffCoordinator
from scrapers.sinks.base import BatchSink
from scrapers.workqueue.backoff import release_delay_seconds
from scrapers.workqueue.heartbeat import VisibilityHeartbeat
from scrapers.workqueue.lease import LeaseResolution, MessageLease
from scrapers.workqueue.models import PropertyWorkItem, ReceivedWorkItem
from scrapers.workers.failure_policy import (
    WorkFailureAction,
    classify_work_failure,
    parse_poison_body,
)
from utils.json_types import JsonObject
from utils.logger import redact_secrets

if TYPE_CHECKING:
    from scrapers.workers.processor import PendingLease, PropertyWorkQueueProcessor


def process_one(
    processor: PropertyWorkQueueProcessor,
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
    if processor._shutdown.requested:
        heartbeat.deregister(received.receipt_handle)
        processor._queue.release(received.receipt_handle, delay_seconds=0)
        return
    if (
        processor._state.circuit_breaker_tripped
        or processor._state.mapping_breaker_tripped
    ):
        heartbeat.deregister(received.receipt_handle)
        processor._queue.release(received.receipt_handle, delay_seconds=0)
        return
    handle_message(
        processor,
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


def complete_batch(
    processor: PropertyWorkQueueProcessor,
    record_keys: list[str],
) -> None:
    #Persist markers first, then delete SQS messages.
    pending_complete: list[PendingLease] = []
    for record_key in record_keys:
        pending = processor._state.pending_leases.pop(record_key, None)
        if pending is None:
            continue
        processor._processed_store.mark(pending.property_detail_id, "accepted")
        pending_complete.append(pending)
    if not pending_complete:
        return
    processor._processed_store.flush()
    for pending in pending_complete:
        pending.lease.resolve(LeaseResolution.COMPLETE)
        in_flight_remove(processor, pending.property_detail_id)
        record_queue_processed(processor._metrics)
        if processor._on_outcome:
            processor._on_outcome(pending.property_detail_id, "accepted")


def handle_message(
    processor: PropertyWorkQueueProcessor,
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
    #Flush aged partial batches before starting more detail work.
    flush_due_batches(
        processor,
        batch_buffer=batch_buffer,
        batch_sink=batch_sink,
        handoff=handoff,
        page=page,
        crawl_run_id=crawl_run_id,
    )

    def on_resolve(handle: str, resolution: LeaseResolution) -> None:
        heartbeat.deregister(handle)
        apply_resolution(processor, received, resolution)

    lease = MessageLease(received.receipt_handle, on_resolve=on_resolve)
    heartbeat.register(received.receipt_handle)

    if received.item is None:
        _, error = parse_poison_body(received.raw_body)
        processor._logger.error(
            "Poison SQS message receiveCount=%s error=%s",
            received.receive_count,
            error,
        )
        if processor._on_dead_lettered is not None:
            processor._on_dead_lettered()
        record_queue_dead_letter(processor._metrics, poison=True)
        lease.resolve(LeaseResolution.DEAD_LETTER)
        processor._queue.dead_letter(
            received,
            reason="POISON_MESSAGE",
            error_code="POISON",
            error_message=error or "invalid message body",
        )
        return

    item = received.item
    if item.is_enumeration_complete():
        processor._logger.info(
            "Received enumeration_complete clientRunId=%s discovered=%s isComplete=%s",
            item.client_run_id,
            item.discovered_count,
            item.enumeration_is_complete,
        )
        lease.resolve(LeaseResolution.COMPLETE)
        return

    property_id = item.property_detail_id
    if item.client_run_id != processor._client_run_id:
        processor._logger.warning(
            "Releasing SQS message for other run propertyDetailId=%s clientRunId=%s",
            property_id,
            item.client_run_id,
        )
        lease.resolve(LeaseResolution.ABANDON)
        return

    if processor._processed_store.is_processed(property_id):
        processor._logger.info(
            "Skipping already accepted propertyDetailId=%s clientRunId=%s",
            property_id,
            processor._client_run_id,
        )
        lease.resolve(LeaseResolution.COMPLETE)
        return

    if property_id in processor._state.in_flight_ids:
        record_queue_duplicate_skipped(processor._metrics)
        processor._logger.info(
            "Skipping in-flight duplicate propertyDetailId=%s clientRunId=%s",
            property_id,
            processor._client_run_id,
        )
        lease.resolve(LeaseResolution.COMPLETE)
        return

    raw_source = listing_from_message(item)
    if raw_source is None:
        resolve_permanent(
            processor,
            received,
            lease,
            reason="LISTING_PAYLOAD_MISSING",
            error_code="PERMANENT",
            message=f"no listing payload for propertyDetailId={property_id}",
            mapping_failure=False,
        )
        return

    processor._logger.info(
        "Processing propertyDetailId=%s clientRunId=%s page=%s receiveCount=%s",
        property_id,
        item.client_run_id,
        item.discovered_on_page,
        received.receive_count,
    )
    processor._state.in_flight_ids.add(property_id)
    ownership_transferred = False

    try:
        auction = processor._process_listing(
            raw_source,
            property_id,
            item.discovered_on_page,
        )
        if auction is None:
            ownership_transferred = True
            resolve_permanent(
                processor,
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
            record_queue_duplicate_skipped(processor._metrics)
            processor._logger.info(
                "Skipping duplicate recordKey=%s propertyDetailId=%s clientRunId=%s",
                record_key,
                property_id,
                processor._client_run_id,
            )
            ownership_transferred = True
            lease.resolve(LeaseResolution.COMPLETE)
            in_flight_remove(processor, property_id)
            return

        wire = serialize_record(
            auction,
            observed_at=observed_at,
            image_ids=auction.image_document_ids(),
            lenient=submit_incomplete_records,
        )
        pending_batches = batch_buffer.add(wire)

        from scrapers.workers.processor import PendingLease

        processor._state.pending_leases[record_key] = PendingLease(
            lease=lease,
            property_detail_id=property_id,
        )
        ownership_transferred = True

    except Exception as exc:
        if not ownership_transferred:
            resolve_failure(processor, received, lease, exc)
            return
        raise
    processor._state.consecutive_transient_failures = 0
    processor._state.consecutive_mapping_failures = 0

    if pending_batches:
        submit_pending(
            processor,
            pending_batches,
            batch_buffer=batch_buffer,
            batch_sink=batch_sink,
            handoff=handoff,
            page=page,
            crawl_run_id=crawl_run_id,
        )

def flush_due_batches(
    processor: PropertyWorkQueueProcessor,
    *,
    batch_buffer: BatchBuffer,
    batch_sink: BatchSink,
    handoff: PageHandoffCoordinator,
    page: int | None,
    crawl_run_id: str | None,
) -> None:
    age = batch_buffer.pending_age_seconds()
    pending_batches = batch_buffer.flush_due(
        processor._settings.ingestion_batch_max_wait_seconds,
    )
    if not pending_batches:
        return
    processor._logger.info(
        "Time-based batch flush records=%s ageSeconds=%.1f maxWaitSeconds=%s",
        pending_batches[0][1].record_count,
        age if age is not None else 0.0,
        processor._settings.ingestion_batch_max_wait_seconds,
    )
    submit_pending(
        processor,
        pending_batches,
        batch_buffer=batch_buffer,
        batch_sink=batch_sink,
        handoff=handoff,
        page=page,
        crawl_run_id=crawl_run_id,
    )


def submit_pending(
    processor: PropertyWorkQueueProcessor,
    pending_batches: list[tuple[JsonObject, BatchMeta]],
    *,
    batch_buffer: BatchBuffer,
    batch_sink: BatchSink,
    handoff: PageHandoffCoordinator,
    page: int | None,
    crawl_run_id: str | None,
) -> None:
    for batch, meta in pending_batches:
        try:
            handoff.submit_batch(
                batch_sink,
                batch,
                meta,
                page=page,
                crawl_run_id=crawl_run_id,
            )
        except HandoffError:
            batch_buffer.park_unconfirmed(meta, batch)
            raise
        if processor._on_batch_committed is not None:
            processor._on_batch_committed(meta)
        batch_buffer.commit_accepted(meta)
        record_keys = [
            record["recordKey"]
            for record in batch.get("records", [])
            if isinstance(record.get("recordKey"), str)
        ]
        complete_batch(processor, record_keys)


def resolve_failure(
    processor: PropertyWorkQueueProcessor,
    received: ReceivedWorkItem,
    lease: MessageLease,
    exc: Exception,
) -> None:
    decision = classify_work_failure(exc)
    property_id = received.item.property_detail_id
    in_flight_remove(processor, property_id)
    if decision.action is WorkFailureAction.ABORT_RUN:
        processor._state.aborted_run = True
        notify_run_failure(
            processor,
            error_code=decision.error_code,
            message=decision.message,
        )
        lease.resolve(LeaseResolution.ABANDON)
        raise ScrapeError(decision.message) from exc
    if decision.action is WorkFailureAction.DEAD_LETTER:
        resolve_permanent(
            processor,
            received,
            lease,
            reason=decision.error_code,
            error_code=decision.error_code,
            message=decision.message,
            mapping_failure=decision.is_mapping_failure,
        )
        return

    record_queue_transient_retry(processor._metrics)
    processor._state.consecutive_transient_failures += 1
    if (
        processor._state.consecutive_transient_failures
        >= processor._settings.sqs_circuit_breaker_threshold
    ):
        record_queue_circuit_breaker_trip(processor._metrics)
        processor._state.circuit_breaker_tripped = True
        notify_run_failure(
            processor,
            error_code="TRANSIENT_CIRCUIT_BREAKER",
            message=(
                f"Transient failures exceeded threshold after "
                f"{processor._state.consecutive_transient_failures} consecutive errors"
            ),
        )
        lease.resolve(LeaseResolution.ABANDON)
        processor._logger.warning(
            "Transient circuit breaker tripped after %s consecutive failures "
            "propertyDetailId=%s clientRunId=%s",
            processor._state.consecutive_transient_failures,
            property_id,
            processor._client_run_id,
        )
        return

    delay = release_delay_seconds(
        received.receive_count,
        base_seconds=processor._settings.sqs_base_backoff_seconds,
        max_seconds=processor._settings.sqs_max_backoff_seconds,
    )
    processor._logger.warning(
        "Retrying propertyDetailId=%s clientRunId=%s receiveCount=%s "
        "delay=%.1fs error=%s",
        property_id,
        processor._client_run_id,
        received.receive_count,
        delay,
        redact_secrets(decision.message),
    )
    lease.resolve(LeaseResolution.RETRY)
    processor._queue.release(received.receipt_handle, delay_seconds=delay)


def resolve_permanent(
    processor: PropertyWorkQueueProcessor,
    received: ReceivedWorkItem,
    lease: MessageLease,
    *,
    reason: str,
    error_code: str,
    message: str,
    mapping_failure: bool,
) -> None:
    in_flight_remove(processor, received.item.property_detail_id)
    trip_mapping_breaker = False
    if mapping_failure:
        processor._state.consecutive_mapping_failures += 1
        trip_mapping_breaker = (
            processor._state.consecutive_mapping_failures
            >= processor._settings.sqs_mapping_failure_threshold
        )
        if trip_mapping_breaker:
            record_queue_mapping_breaker_trip(processor._metrics)
            processor._state.mapping_breaker_tripped = True
    else:
        processor._state.consecutive_mapping_failures = 0

    property_id = (
        received.item.property_detail_id if received.item is not None else "?"
    )
    processor._logger.error(
        "Dead-letter propertyDetailId=%s clientRunId=%s reason=%s error=%s",
        property_id,
        processor._client_run_id,
        reason,
        redact_secrets(message),
    )
    if processor._on_outcome and property_id != "?":
        processor._on_outcome(property_id, "failed")
    if processor._on_dead_lettered is not None:
        processor._on_dead_lettered()
    record_queue_dead_letter(processor._metrics)
    lease.resolve(LeaseResolution.DEAD_LETTER)
    processor._queue.dead_letter(
        received,
        reason=reason,
        error_code=error_code,
        error_message=message,
    )
    if trip_mapping_breaker:
        notify_run_failure(
            processor,
            error_code="MAPPING_CIRCUIT_BREAKER",
            message="Source mapping failed repeatedly; source contract may have changed",
        )
        raise ScrapeError(
            "Source mapping failed repeatedly; source contract may have changed"
        )


def notify_run_failure(
    processor: PropertyWorkQueueProcessor,
    *,
    error_code: str,
    message: str,
    last_attempted_sequence: int = 0,
) -> None:
    if processor._on_run_failure is None:
        return
    from scrapers.workers.processor import RunFailureContext

    processor._on_run_failure(
        RunFailureContext(
            error_code=error_code,
            message=message,
            last_attempted_sequence=last_attempted_sequence,
        )
    )


def apply_resolution(
    processor: PropertyWorkQueueProcessor,
    received: ReceivedWorkItem,
    resolution: LeaseResolution,
) -> None:
    handle = received.receipt_handle
    if resolution is LeaseResolution.COMPLETE:
        processor._queue.delete([handle])
    elif resolution is LeaseResolution.RETRY:
        return
    elif resolution is LeaseResolution.DEAD_LETTER:
        return
    elif resolution is LeaseResolution.ABANDON:
        processor._queue.release(handle, delay_seconds=0)


def abandon_pending_leases(processor: PropertyWorkQueueProcessor) -> None:
    resolve_unresolved_leases(processor, LeaseResolution.ABANDON)


def resolve_unresolved_leases(
    processor: PropertyWorkQueueProcessor,
    resolution: LeaseResolution,
) -> None:
    for pending in list(processor._state.pending_leases.values()):
        pending.lease.resolve(resolution)
        in_flight_remove(processor, pending.property_detail_id)
    processor._state.pending_leases.clear()


def in_flight_remove(
    processor: PropertyWorkQueueProcessor,
    property_detail_id: str,
) -> None:
    processor._state.in_flight_ids.discard(property_detail_id)


def listing_from_message(item: PropertyWorkItem) -> JsonObject | None:
    listing = item.listing
    if isinstance(listing, dict) and listing:
        return listing
    return None
