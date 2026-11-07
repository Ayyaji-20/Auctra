# Queue drain loops for PropertyWorkQueueProcessor.

from __future__ import annotations

import time
from datetime import datetime
from typing import TYPE_CHECKING

from ingestion.v1.batching import BatchBuffer
from scrapers.sources.baank_net.handoff import HandoffError, PageHandoffCoordinator
from scrapers.sinks.base import BatchSink
from scrapers.sources.baank_net.listener import message_handler
from scrapers.sources.baank_net.work_queue.heartbeat import VisibilityHeartbeat
from scrapers.sources.baank_net.messages import ReceivedWorkItem

if TYPE_CHECKING:
    from scrapers.sources.baank_net.listener.processor import PropertyWorkQueueProcessor


def drain_until_idle(
    processor: PropertyWorkQueueProcessor,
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
        processor._queue,
        interval_seconds=processor._settings.sqs_heartbeat_interval_seconds,
        visibility_seconds=processor._settings.sqs_visibility_timeout_seconds,
        on_sustained_failure=processor._worker_control.signal_ownership_uncertain,
    )
    handoff.before_attempt = processor._check_worker_control
    heartbeat.start()
    try:
        empty_streak = 0
        while empty_streak < processor._settings.sqs_empty_receive_streak:
            processor.ownership_tracker.forget_resolved()
            processor._check_worker_control()
            if processor._shutdown.requested:
                break
            if (
                processor._state.circuit_breaker_tripped
                or processor._state.mapping_breaker_tripped
            ):
                break
            received = processor._queue.receive(
                max_messages=1,
            )
            for item in received:
                processor.ownership_tracker.register(item.receipt_handle)
            processor._check_worker_control()
            if not received:
                empty_streak += 1
                message_handler.flush_due_batches(
                    processor,
                    batch_buffer=batch_buffer,
                    batch_sink=batch_sink,
                    handoff=handoff,
                    page=page,
                    crawl_run_id=crawl_run_id,
                )
                continue
            empty_streak = 0
            for item in received:
                heartbeat.register(item.receipt_handle)
            for index, item in enumerate(received):
                processor._check_worker_control()
                if processor._shutdown.requested:
                    release_remaining_in_receive_batch(
                        processor,
                        received,
                        start_index=index - 1,
                        heartbeat=heartbeat,
                    )
                    break
                try:
                    message_handler.handle_message(
                        processor,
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
                    processor.preserve_uncertain_submission(batch_buffer, crawl_run_id)
                    release_remaining_in_receive_batch(
                        processor,
                        received,
                        start_index=index,
                        heartbeat=heartbeat,
                    )
                    raise
        if not processor._shutdown.requested and not (
            processor._state.circuit_breaker_tripped or processor._state.mapping_breaker_tripped
        ):
            message_handler.submit_pending(
                processor, batch_buffer.flush(), batch_buffer=batch_buffer,
                batch_sink=batch_sink, handoff=handoff, page=page, crawl_run_id=crawl_run_id)
    finally:
        heartbeat.stop()
        if processor._worker_control.ownership_uncertain:
            processor.preserve_uncertain_submission(batch_buffer, crawl_run_id)


def drain_final(
    processor: PropertyWorkQueueProcessor,
    *,
    timeout_seconds: int,
) -> bool:
    deadline = time.monotonic() + timeout_seconds
    zero_streak = 0
    while time.monotonic() < deadline:
        if (
            processor._queue.pending_count() == 0
            and processor._queue.not_visible_count() == 0
        ):
            zero_streak += 1
            if zero_streak >= processor._settings.sqs_empty_receive_streak:
                return True
        else:
            zero_streak = 0
        time.sleep(min(processor._settings.sqs_wait_time_seconds, 5))
    processor._state.final_drain_timed_out = True
    processor._metrics.queue_final_drain_timed_out = True
    return False


def release_remaining_in_receive_batch(
    processor: PropertyWorkQueueProcessor,
    received: list[ReceivedWorkItem],
    *,
    start_index: int,
    heartbeat: VisibilityHeartbeat | None = None,
) -> None:
    for message in received[start_index + 1 :]:
        if heartbeat:
            heartbeat.deregister(message.receipt_handle)
        processor._queue.release(message.receipt_handle, delay_seconds=0)
