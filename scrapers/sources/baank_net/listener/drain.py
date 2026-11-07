# Queue drain loops for PropertyWorkQueueProcessor.

from __future__ import annotations

import time
from datetime import datetime
from typing import TYPE_CHECKING

from ingestion.v1.batching import BatchBuffer
from scrapers.sources.baank_net.handoff import HandoffError, PageHandoffCoordinator
from scrapers.sinks.base import BatchSink
from scrapers.sources.baank_net.listener import message_handler
from scrapers.sources.baank_net.listener.held import HeldMessageQueue
from scrapers.sources.baank_net.listener.types import NO_HEARTBEAT
from scrapers.workqueue.consumer import ConsumerSettings, StopReason, run_consumer
from scrapers.workqueue.message import Hold, Message

if TYPE_CHECKING:
    from scrapers.sources.baank_net.listener.processor import PropertyWorkQueueProcessor


class _DrainStop:
    """Stop the one-shot drain on shutdown, a tripped breaker or a fatal handler error."""

    def __init__(self, processor: PropertyWorkQueueProcessor) -> None:
        self._processor = processor
        self.fatal: BaseException | None = None

    @property
    def requested(self) -> bool:
        state = self._processor._state
        return (
            self.fatal is not None
            or self._processor._shutdown.requested
            or state.circuit_breaker_tripped
            or state.mapping_breaker_tripped
        )

    def sleep(self, seconds: float) -> bool:
        self._processor._shutdown.sleep(min(seconds, 0.5))
        return self.requested


class _DrainHandler:
    def __init__(
        self,
        processor: PropertyWorkQueueProcessor,
        held: HeldMessageQueue,
        stop: _DrainStop,
        *,
        batch_buffer: BatchBuffer,
        batch_sink: BatchSink,
        handoff: PageHandoffCoordinator,
        observed_at: datetime,
        page: int | None,
        crawl_run_id: str | None,
        submit_incomplete_records: bool,
    ) -> None:
        self._processor = processor
        self._held = held
        self._stop = stop
        self._batch_buffer = batch_buffer
        self._batch_sink = batch_sink
        self._handoff = handoff
        self._observed_at = observed_at
        self._page = page
        self._crawl_run_id = crawl_run_id
        self._submit_incomplete_records = submit_incomplete_records

    def handle(self, message: Message) -> Hold:
        received = self._held.hold(message)
        processor = self._processor
        processor.ownership_tracker.forget_resolved()
        processor.ownership_tracker.register(received.receipt_handle)
        if self._stop.requested:
            self._held.release(received.receipt_handle, delay_seconds=0)
            return Hold()
        try:
            processor._check_worker_control()
            message_handler.handle_message(
                processor,
                received,
                heartbeat=NO_HEARTBEAT,
                batch_buffer=self._batch_buffer,
                batch_sink=self._batch_sink,
                handoff=self._handoff,
                observed_at=self._observed_at,
                page=self._page,
                crawl_run_id=self._crawl_run_id,
                submit_incomplete_records=self._submit_incomplete_records,
            )
        except HandoffError as exc:
            processor.preserve_uncertain_submission(self._batch_buffer, self._crawl_run_id)
            self._stop.fatal = exc
        except Exception as exc:
            self._stop.fatal = exc
        return Hold()

    def on_idle(self) -> None:
        try:
            message_handler.flush_due_batches(
                self._processor,
                batch_buffer=self._batch_buffer,
                batch_sink=self._batch_sink,
                handoff=self._handoff,
                page=self._page,
                crawl_run_id=self._crawl_run_id,
            )
        except Exception as exc:
            self._stop.fatal = exc

    def on_stop(self, reason: StopReason) -> None:
        processor = self._processor
        if reason is StopReason.OWNERSHIP_LOST:
            processor._worker_control.signal_ownership_uncertain()
        if self._stop.requested or processor._worker_control.ownership_uncertain:
            return
        try:
            message_handler.submit_pending(
                processor, self._batch_buffer.flush(), batch_buffer=self._batch_buffer,
                batch_sink=self._batch_sink, handoff=self._handoff, page=self._page,
                crawl_run_id=self._crawl_run_id)
        except Exception as exc:
            self._stop.fatal = exc

    def on_lost(self, messages: list[Message]) -> None:
        self._held.forget([message.receipt_handle for message in messages])
        self._processor._worker_control.signal_ownership_uncertain()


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
    inner = processor._queue
    held = inner if isinstance(inner, HeldMessageQueue) else HeldMessageQueue(inner)
    processor._queue = held
    handoff.before_attempt = processor._check_worker_control
    stop = _DrainStop(processor)
    try:
        run_consumer(
            held.message_queue(),
            _DrainHandler(
                processor,
                held,
                stop,
                batch_buffer=batch_buffer,
                batch_sink=batch_sink,
                handoff=handoff,
                observed_at=observed_at,
                page=page,
                crawl_run_id=crawl_run_id,
                submit_incomplete_records=submit_incomplete_records,
            ),
            settings=_drain_settings(processor),
            shutdown=stop,
            logger=processor._logger,
        )
    finally:
        processor._queue = inner
        if processor._worker_control.ownership_uncertain:
            processor.preserve_uncertain_submission(batch_buffer, crawl_run_id)
    if stop.fatal is not None:
        raise stop.fatal
    processor._check_worker_control()


def _drain_settings(processor: PropertyWorkQueueProcessor) -> ConsumerSettings:
    settings = processor._settings
    return ConsumerSettings(
        max_messages=settings.sqs_max_messages_per_receive,
        wait_time_seconds=settings.sqs_wait_time_seconds,
        visibility_timeout_seconds=settings.sqs_visibility_timeout_seconds,
        heartbeat_interval_seconds=settings.sqs_heartbeat_interval_seconds,
        receive_backoff_max_seconds=settings.sqs_poll_max_backoff_seconds,
        stop_when_idle_after=settings.sqs_empty_receive_streak,
    )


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
