# Process one property work-queue message into batches, leases, or failures.

from __future__ import annotations

import json
from datetime import datetime
from typing import TYPE_CHECKING

from ingestion.v1.batching import BatchBuffer, BatchMeta
from ingestion.v1.identity import resolve_listing_identity
from ingestion.v1.serializer import serialize_record
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net.run_metrics import (
    record_queue_circuit_breaker_trip,
    record_queue_dead_letter,
    record_queue_duplicate_skipped,
    record_queue_mapping_breaker_trip,
    record_queue_processed,
    record_queue_transient_retry,
)
from scrapers.sources.baank_net.handoff import HandoffError, PageHandoffCoordinator
from scrapers.sinks.base import BatchSink
from scrapers.sources.baank_net.listener.failure_policy import (
    WorkFailureAction,
    classify_work_failure,
    parse_poison_body,
)
from scrapers.sources.baank_net.listener.stores import OutcomeType
from scrapers.sources.baank_net.listener.types import PendingLease, RunFailureContext
from scrapers.sources.baank_net.work_queue.backoff import release_delay_seconds
from scrapers.sources.baank_net.listener.types import ReceiptHeartbeat
from scrapers.sources.baank_net.work_queue.lease import (
    LeaseResolution,
    MessageLease,
    OwnershipUncertainError,
    ReceiptStage,
)
from scrapers.sources.baank_net.messages import PropertyWorkItem, ReceivedWorkItem
from services.auctra_api.models import BatchAcceptResult, RecordResult
from utils.json_types import JsonObject
from utils.logger import redact_secrets

if TYPE_CHECKING:
    from scrapers.sources.baank_net.listener.processor import PropertyWorkQueueProcessor


def process_one(
    processor: PropertyWorkQueueProcessor,
    received: ReceivedWorkItem,
    *,
    heartbeat: ReceiptHeartbeat,
    batch_buffer: BatchBuffer,
    batch_sink: BatchSink,
    handoff: PageHandoffCoordinator,
    observed_at: datetime,
    crawl_run_id: str | None,
    submit_incomplete_records: bool,
    page: int | None = None,
) -> None:
    check_worker_control(processor)
    if processor._shutdown.requested:
        heartbeat.deregister(received.receipt_handle)
        processor._queue.release(received.receipt_handle, delay_seconds=0)
        return
    if processor.is_run_cancelled() is True:
        processor._logger.warning(
            "Run %s is cancelled; discarding message and clearing unsubmitted buffers",
            processor._client_run_id,
        )
        batch_buffer.clear_unsubmitted()
        heartbeat.deregister(received.receipt_handle)
        processor._queue.delete([received.receipt_handle])
        if received.item and received.item.property_detail_id:
            processor._state.in_flight_ids.discard(received.item.property_detail_id)
        return
    if (
        processor._state.circuit_breaker_tripped
        or processor._state.mapping_breaker_tripped
        or processor._state.aborted_run
    ):
        heartbeat.deregister(received.receipt_handle)
        release_and_pause(processor, received.receipt_handle)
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


class InvalidAcknowledgementError(ValueError):
    """The API accepted a batch but its per-record results don't add up."""


def complete_batch(
    processor: PropertyWorkQueueProcessor,
    records: list[str] | list[RecordResult] | BatchAcceptResult,
) -> None:
    if isinstance(records, BatchAcceptResult):
        keys = [result.record_key for result in records.results]
        invalid = sum(result.invalid for result in records.results)
        if (len(keys) != len(set(keys)) or records.record_count != len(keys)
                or records.invalid_count != invalid or records.valid_count != len(keys) - invalid
                or records.status != "ACCEPTED"
                or any(result.status not in ("VALID", "INVALID") for result in records.results)):
            raise InvalidAcknowledgementError("Invalid batch acknowledgement results/counts")
        results_map = {res.record_key: res for res in records.results}
    elif isinstance(records, list):
        results_map = {}
        for item in records:
            if isinstance(item, RecordResult):
                results_map[item.record_key] = item
            elif isinstance(item, str):
                results_map[item] = RecordResult(record_key=item, status="VALID")
            elif isinstance(item, dict):
                results_map[str(item.get("recordKey", ""))] = RecordResult(
                    record_key=str(item.get("recordKey", "")),
                    status=str(item.get("status", "VALID")),
                    errors=list(item.get("errors", [])),
                )
    else:
        results_map = {}

    # 1. Look up pending leases without removing them.
    pending_leases_to_complete: list[tuple[str, PendingLease, OutcomeType]] = []
    for record_key, res in results_map.items():
        pending = processor._state.pending_leases.get(record_key)
        if pending is None:
            continue
        if hasattr(pending.lease, "set_stage"):
            pending.lease.set_stage(ReceiptStage.ACCEPTED_AWAITING_ACK)
        outcome: OutcomeType = "failed" if res.invalid else "accepted"
        if res.invalid:
            processor._logger.warning(
                "Record key %s (propertyDetailId=%s) rejected by sink: %s",
                record_key,
                pending.property_detail_id,
                res.errors,
            )
        pending_leases_to_complete.append((record_key, pending, outcome))

    if not pending_leases_to_complete:
        return

    # 2. Persist confirmed outcomes. If flush fails, leases remain in pending_leases.
    for _key, pending, outcome in pending_leases_to_complete:
        processor._processed_store.mark(pending.property_detail_id, outcome)

    processor._processed_store.flush()

    # Keep each lease until its receipt is resolved successfully.
    for record_key, pending, outcome in pending_leases_to_complete:
        try:
            pending.lease.resolve(LeaseResolution.COMPLETE)
        except Exception as exc:
            processor._logger.error(
                "Failed to resolve receipt %s for recordKey=%s propertyId=%s: %s; retaining for retry",
                pending.lease.receipt_handle,
                record_key,
                pending.property_detail_id,
                exc,
            )
            continue

        processor._state.pending_leases.pop(record_key, None)
        in_flight_remove(processor, pending.property_detail_id)
        record_queue_processed(processor._metrics)
        if processor._on_outcome:
            processor._on_outcome(pending.property_detail_id, outcome)


def handle_message(
    processor: PropertyWorkQueueProcessor,
    received: ReceivedWorkItem,
    *,
    heartbeat: ReceiptHeartbeat,
    batch_buffer: BatchBuffer,
    batch_sink: BatchSink,
    handoff: PageHandoffCoordinator,
    observed_at: datetime,
    page: int | None,
    crawl_run_id: str | None,
    submit_incomplete_records: bool,
) -> None:
    # Flush aged partial batches before starting more detail work.
    flush_due_batches(
        processor,
        batch_buffer=batch_buffer,
        batch_sink=batch_sink,
        handoff=handoff,
        page=page,
        crawl_run_id=crawl_run_id,
    )

    def on_resolve(handle: str, resolution: LeaseResolution) -> None:
        check_worker_control(processor)
        heartbeat.deregister(handle)
        apply_resolution(processor, received, resolution)

    lease = MessageLease(
        received.receipt_handle,
        on_resolve=on_resolve,
        tracker=getattr(processor, "ownership_tracker", None),
    )
    heartbeat.register(received.receipt_handle)

    if received.item is None:
        _, error = parse_poison_body(received.raw_body)
        processor._logger.error(
            "Poison SQS message receiveCount=%s error=%s",
            received.receive_count,
            error,
        )
        dispose_terminal_failure(
            processor,
            received,
            lease,
            reason="POISON_MESSAGE",
            error_code="POISON",
            message=error or "invalid message body",
            property_detail_id=None,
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
        if processor.is_run_cancelled(item.client_run_id) is True:
            processor._logger.warning(
                "Deleting SQS message for cancelled other run propertyDetailId=%s clientRunId=%s",
                property_id,
                item.client_run_id,
            )
            lease.resolve(LeaseResolution.COMPLETE)
            in_flight_remove(processor, property_id)
            return
        processor._logger.warning(
            "Releasing SQS message for other run propertyDetailId=%s clientRunId=%s",
            property_id,
            item.client_run_id,
        )
        lease.resolve(LeaseResolution.ABANDON)
        return

    if processor.is_run_cancelled() is True:
        processor._logger.warning(
            "Deleting SQS message for cancelled active run propertyDetailId=%s clientRunId=%s",
            property_id,
            processor._client_run_id,
        )
        batch_buffer.clear_unsubmitted()
        in_flight_remove(processor, property_id)
        lease.resolve(LeaseResolution.COMPLETE)
        return

    if processor._processed_store.is_processed(property_id):
        outcome = processor._processed_store.get_outcome(property_id) or "processed"
        processor._logger.info(
            "Skipping already recorded (%s) propertyDetailId=%s clientRunId=%s",
            outcome,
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
        check_worker_control(processor)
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


        processor._state.pending_leases[record_key] = PendingLease(
            lease=lease,
            property_detail_id=property_id,
        )
        if hasattr(lease, "set_stage"):
            lease.set_stage(ReceiptStage.PENDING_BATCH)
        ownership_transferred = True

    except OwnershipUncertainError:
        raise
    except Exception as exc:
        check_worker_control(processor)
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


def check_worker_control(processor: PropertyWorkQueueProcessor) -> None:
    check = getattr(processor, "_check_worker_control", None)
    if check is not None:
        check()


def flush_due_batches(
    processor: PropertyWorkQueueProcessor,
    *,
    batch_buffer: BatchBuffer,
    batch_sink: BatchSink,
    handoff: PageHandoffCoordinator,
    page: int | None,
    crawl_run_id: str | None,
) -> None:
    check_worker_control(processor)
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
            check_worker_control(processor)
            accept_result = handoff.submit_batch(
                batch_sink,
                batch,
                meta,
                page=page,
                crawl_run_id=crawl_run_id,
            )
        except (HandoffError, OwnershipUncertainError):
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
        try:
            complete_batch(processor, accept_result if accept_result is not None else record_keys)
        except InvalidAcknowledgementError as exc:
            processor._logger.error(
                "Batch sequence=%s was accepted but its acknowledgement is inconsistent (%s); "
                "settling its records as failed so the run can finish",
                meta.sequence,
                exc,
            )
            complete_batch(processor, [
                RecordResult(record_key=key, status="INVALID", errors=[{"code": "INCONSISTENT_ACKNOWLEDGEMENT"}])
                for key in record_keys
            ])
        handoff.confirm_local_commit(meta)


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
        first_abort = not processor._state.aborted_run
        processor._state.aborted_run = True
        if first_abort:
            notify_run_failure(
                processor,
                error_code=decision.error_code,
                message=decision.message,
            )
        lease.resolve(LeaseResolution.RETRY)
        release_and_pause(processor, received.receipt_handle)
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
        lease.resolve(LeaseResolution.RETRY)
        release_and_pause(processor, received.receipt_handle)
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


def validate_identity(
    processor: PropertyWorkQueueProcessor,
    received: ReceivedWorkItem,
    property_detail_id: str | None = None,
) -> str | None:
    """Validate clientRunId and propertyDetailId against processor and ledger."""
    if received.item is None:
        return None
    item = received.item
    if not item.client_run_id or item.client_run_id != processor._client_run_id:
        return None
    prop_id = property_detail_id or item.property_detail_id
    if not prop_id or prop_id == "?":
        return None
    expected_ids = processor.get_expected_ids()
    if expected_ids is not None and prop_id not in expected_ids:
        return None
    return prop_id


def extract_dlq_identity(raw_body: str) -> tuple[str | None, str | None]:
    """Extract (client_run_id, property_detail_id) from DLQ body if valid."""
    try:
        data = json.loads(raw_body)
    except Exception:
        return None, None
    if not isinstance(data, dict):
        return None, None
    # 1. Could be our DLQ envelope:
    if "originalMessage" in data:
        orig = data["originalMessage"]
        if isinstance(orig, dict):
            client_run_id = orig.get("clientRunId") or data.get("clientRunId")
            prop_id = orig.get("propertyDetailId")
            if isinstance(client_run_id, str) and isinstance(prop_id, str) and client_run_id and prop_id:
                return client_run_id, prop_id
    # 2. Or an automatic SQS redrive of the original wire message:
    client_run_id = data.get("clientRunId")
    prop_id = data.get("propertyDetailId")
    if isinstance(client_run_id, str) and isinstance(prop_id, str) and client_run_id and prop_id:
        return client_run_id, prop_id
    return None, None


def handle_disposition_failure(
    processor: PropertyWorkQueueProcessor,
    received: ReceivedWorkItem,
    lease: MessageLease,
    *,
    property_detail_id: str | None,
    error: BaseException,
    backoff_seconds: int = 15,
) -> None:
    processor._logger.error(
        "Disposition failed for receipt=%s propertyId=%s: %s; releasing with backoff",
        received.receipt_handle,
        property_detail_id,
        error,
        exc_info=True,
    )
    if property_detail_id:
        in_flight_remove(processor, property_detail_id)

    lease.resolve(LeaseResolution.RETRY)

    try:
        processor._queue.release(received.receipt_handle, delay_seconds=backoff_seconds)
    except Exception as rel_err:
        processor._logger.error(
            "Failed to release receipt=%s after disposition failure: %s",
            received.receipt_handle,
            rel_err,
            exc_info=True,
        )
        raise


def dispose_terminal_failure(
    processor: PropertyWorkQueueProcessor,
    received: ReceivedWorkItem,
    lease: MessageLease,
    *,
    reason: str,
    error_code: str,
    message: str,
    property_detail_id: str | None = None,
) -> None:
    prop_id = validate_identity(processor, received, property_detail_id)

    # Idempotent resolution: if already recorded as failed in durable store,
    if prop_id and processor._processed_store.get_outcome(prop_id) == "failed":
        processor._logger.info(
            "Idempotent resolution for already-failed propertyDetailId=%s",
            prop_id,
        )
        try:
            processor._queue.delete([received.receipt_handle])
            lease.resolve(LeaseResolution.DEAD_LETTER)
            in_flight_remove(processor, prop_id)
            return
        except Exception as exc:
            handle_disposition_failure(
                processor,
                received,
                lease,
                property_detail_id=prop_id,
                error=exc,
            )
            raise

    try:
        # 1. Confirm DLQ publication (if this fails, receipt remains protected in SQS)
        processor._queue.publish_dead_letter(
            received,
            reason=reason,
            error_code=error_code,
            error_message=message,
        )

        # 2. Persist failed outcome (if this fails, receipt remains protected in SQS)
        if prop_id:
            processor._processed_store.write_outcome(prop_id, "failed")
            if processor._on_outcome:
                processor._on_outcome(prop_id, "failed")

        # 3. Delete original SQS message (only after durable outcome persistence)
        processor._queue.delete([received.receipt_handle])

        # 4. Remove heartbeat and in-flight ownership
        lease.resolve(LeaseResolution.DEAD_LETTER)
        if prop_id:
            in_flight_remove(processor, prop_id)
        if processor._on_dead_lettered is not None:
            processor._on_dead_lettered()
        record_queue_dead_letter(processor._metrics, poison=(received.item is None))

    except Exception as exc:
        handle_disposition_failure(
            processor,
            received,
            lease,
            property_detail_id=prop_id,
            error=exc,
        )
        raise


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
    property_id = (
        received.item.property_detail_id if received.item is not None else "?"
    )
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

    processor._logger.error(
        "Dead-letter propertyDetailId=%s clientRunId=%s reason=%s error=%s",
        property_id,
        processor._client_run_id,
        reason,
        redact_secrets(message),
    )

    dispose_terminal_failure(
        processor,
        received,
        lease,
        reason=reason,
        error_code=error_code,
        message=message,
        property_detail_id=property_id if property_id != "?" else None,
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


def release_and_pause(processor: PropertyWorkQueueProcessor, receipt_handle: str) -> None:
    """Hold the rest of the run back instead of cycling it into the DLQ."""
    pause = processor._settings.sqs_max_backoff_seconds
    processor._queue.release(receipt_handle, delay_seconds=pause, pause_seconds=pause)


def notify_run_failure(
    processor: PropertyWorkQueueProcessor,
    *,
    error_code: str,
    message: str,
    last_attempted_sequence: int = 0,
) -> None:
    if processor._on_run_failure is None:
        return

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
