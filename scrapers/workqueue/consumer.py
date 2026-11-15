"""Queue consumer black box: moves messages, never decides what they mean."""

from __future__ import annotations

import json
import logging
import random
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timezone
from enum import Enum
from typing import Protocol

from scrapers.workqueue.message import DeadLetter, Done, Hold, Message, Outcome, Retry, SettleOutcome
from scrapers.workqueue.queue import MessageQueue, PersistentQueueError, QueueError, RawMessage

__all__ = [
    "ConsumerSettings",
    "Handler",
    "Shutdown",
    "StopReason",
    "run_consumer",
]

_MAX_VISIBILITY_SECONDS = 43_200 # 12 hours (AWS SQS absolute maximum visibility timeout)


class StopReason(str, Enum):
    SHUTDOWN = "shutdown" # Requested a graceful shutdown
    IDLE = "idle"  # No messages were found in the queue for too long
    OWNERSHIP_LOST = "ownership_lost" #Heartbeating failed too many times
    QUEUE_FAILED = "queue_failed" #SQS Error  


class Shutdown(Protocol):
    @property
    def requested(self) -> bool: ...

    def sleep(self, seconds: float) -> bool: ...


class Handler(Protocol):
    def handle(self, message: Message) -> Outcome: ...

    def on_idle(self) -> None: ...

    def on_stop(self, reason: StopReason) -> None: ...

    def on_lost(self, messages: list[Message]) -> None: ...


@dataclass(frozen=True)
class ConsumerSettings:
    max_messages: int = 1
    wait_time_seconds: int = 10
    visibility_timeout_seconds: int = 120
    heartbeat_interval_seconds: float = 30.0
    heartbeat_max_failures: int = 3
    receive_backoff_max_seconds: float = 60.0
    error_release_delay_seconds: int = 30
    stop_timeout_seconds: float = 60.0
    stop_when_idle_after: int | None = None
    max_receive_count: int | None = None
    concurrency: int = 1

    def __post_init__(self) -> None:
        if not 1 <= self.max_messages <= 10:
            raise ValueError("max_messages must be between 1 and 10")
        if not 0 <= self.wait_time_seconds <= 20:
            raise ValueError("wait_time_seconds must be between 0 and 20")
        if not 0 < self.visibility_timeout_seconds <= _MAX_VISIBILITY_SECONDS:
            raise ValueError("visibility_timeout_seconds must be between 1 and 43200")
        if self.heartbeat_interval_seconds <= 0 or self.heartbeat_max_failures < 1:
            raise ValueError("heartbeat interval and max failures must be positive")
        if self.heartbeat_interval_seconds * self.heartbeat_max_failures >= self.visibility_timeout_seconds:
            raise ValueError(
                "heartbeat_interval_seconds * heartbeat_max_failures must be below "
                "visibility_timeout_seconds, or messages expire before ownership loss is noticed"
            )
        if not 0 <= self.error_release_delay_seconds <= _MAX_VISIBILITY_SECONDS:
            raise ValueError("error_release_delay_seconds must be between 0 and 43200")
        if self.receive_backoff_max_seconds <= 0 or self.stop_timeout_seconds < 0:
            raise ValueError("receive backoff must be positive and stop timeout nonnegative")
        if self.stop_when_idle_after is not None and self.stop_when_idle_after < 1:
            raise ValueError("stop_when_idle_after must be at least 1")
        if self.max_receive_count is not None and self.max_receive_count < 1:
            raise ValueError("max_receive_count must be at least 1")
        if self.concurrency < 1:
            raise ValueError("concurrency must be at least 1")


class _Consumer:
    def __init__(
        self,
        queue: MessageQueue,
        handler: Handler,
        settings: ConsumerSettings,
        shutdown: Shutdown,
        logger: logging.Logger,
    ) -> None:
        self._queue = queue
        self._handler = handler
        self._settings = settings
        self._shutdown = shutdown
        self._logger = logger
        self._lock = threading.Lock()
        self._unsettled: dict[str, Message] = {}
        self._stop = threading.Event()
        self._stop_reason: StopReason | None = None
        self._paused_until = 0.0

    def run(self) -> StopReason:
        heartbeat = threading.Thread(target=self._heartbeat_loop, name="queue-heartbeat", daemon=True)
        heartbeat.start()
        pool = ThreadPoolExecutor(self._settings.concurrency) if self._settings.concurrency > 1 else None
        try:
            reason = self._receive_loop(pool)
        finally:
            if pool is not None:
                pool.shutdown(wait=True)
        self._finish(reason)
        self._stop.set()
        heartbeat.join()
        return reason

    def _receive_loop(self, pool: ThreadPoolExecutor | None) -> StopReason:
        empty_streak = 0
        failures = 0
        while True:
            if self._stop_reason is not None:
                return self._stop_reason
            if self._shutdown.requested:
                return StopReason.SHUTDOWN
            pause = self._paused_until - time.monotonic()
            if pause > 0:
                self._shutdown.sleep(pause)
                continue
            try:
                raw = self._queue.receive(
                    max_messages=self._settings.max_messages,
                    wait_seconds=self._settings.wait_time_seconds,
                    visibility_seconds=self._settings.visibility_timeout_seconds,
                )
            except PersistentQueueError:
                self._logger.exception("Queue receive failed permanently")
                return StopReason.QUEUE_FAILED
            except QueueError as exc:
                failures += 1
                delay = min(self._settings.receive_backoff_max_seconds, 2.0 ** (failures - 1))
                delay += random.uniform(0, delay / 4)
                self._logger.warning("Queue receive failed (%s); retrying in %.1fs", exc, delay)
                self._shutdown.sleep(delay)
                continue
            failures = 0
            if not raw:
                empty_streak += 1
                self._call("on_idle", self._handler.on_idle)
                limit = self._settings.stop_when_idle_after
                if limit is not None and empty_streak >= limit:
                    return StopReason.IDLE
                continue
            empty_streak = 0
            messages = [self._track(item) for item in raw]
            if pool is None:
                for message in messages:
                    self._dispatch(message)
            else:
                for future in [pool.submit(self._dispatch, message) for message in messages]:
                    future.result()

    def _track(self, raw: RawMessage) -> Message:
        limit = self._settings.max_receive_count
        message = Message(
            message_id=raw.message_id,
            body=raw.body,
            receive_count=raw.receive_count,
            sent_at=raw.sent_at,
            is_last_attempt=limit is not None and raw.receive_count >= limit,
            receipt_handle=raw.receipt_handle,
            _settle=self._settle_held,
        )
        with self._lock:
            self._unsettled[raw.receipt_handle] = message
        return message

    def _dispatch(self, message: Message) -> None:
        try:
            outcome = self._handler.handle(message)
        except Exception:
            self._logger.exception("Handler failed for message %s; releasing", message.message_id)
            outcome = Retry(delay_seconds=self._settings.error_release_delay_seconds)
        if isinstance(outcome, Hold):
            return
        self._apply(message, outcome)

    def _settle_held(self, message: Message, outcome: SettleOutcome) -> None:
        self._apply(message, outcome)

    def _apply(self, message: Message, outcome: SettleOutcome) -> None:
        with self._lock:
            if self._unsettled.pop(message.receipt_handle, None) is None:
                self._logger.warning("Message %s already settled; ignoring %s", message.message_id, outcome)
                return
        if isinstance(outcome, Done):
            self._quietly("delete", lambda: self._queue.delete([message.receipt_handle]))
        elif isinstance(outcome, Retry):
            self._quietly(
                "release",
                lambda: self._queue.change_visibility(message.receipt_handle, max(0, outcome.delay_seconds)),
            )
            if outcome.pause_seconds > 0:
                with self._lock:
                    self._paused_until = max(self._paused_until, time.monotonic() + outcome.pause_seconds)
        elif isinstance(outcome, DeadLetter):
            try:
                self._queue.send_dead_letter(_dead_letter_envelope(message, outcome))
            except Exception:
                self._logger.exception("Dead-letter send failed for %s; releasing instead", message.message_id)
                self._quietly(
                    "release",
                    lambda: self._queue.change_visibility(
                        message.receipt_handle, self._settings.error_release_delay_seconds
                    ),
                )
                return
            self._quietly("delete", lambda: self._queue.delete([message.receipt_handle]))
        else:
            raise TypeError(f"Unknown outcome: {outcome!r}")

    def _heartbeat_loop(self) -> None:
        failures = 0
        while not self._stop.wait(self._settings.heartbeat_interval_seconds):
            with self._lock:
                tracked = dict(self._unsettled)
            if not tracked:
                failures = 0
                continue
            try:
                failed = self._queue.extend_visibility(
                    list(tracked), self._settings.visibility_timeout_seconds
                )
            except Exception as exc:
                failures += 1
                self._logger.warning(
                    "Heartbeat failed (%d/%d): %s", failures, self._settings.heartbeat_max_failures, exc
                )
                if failures >= self._settings.heartbeat_max_failures:
                    with self._lock:
                        lost = list(self._unsettled.values())
                        self._unsettled.clear()
                    self._call("on_lost", lambda: self._handler.on_lost(lost))
                    self._stop_reason = StopReason.OWNERSHIP_LOST
                    return
                continue
            failures = 0
            lost = []
            with self._lock:
                for handle in failed:
                    message = self._unsettled.pop(handle, None)
                    if message is not None:
                        lost.append(message)
            if lost:
                self._call("on_lost", lambda: self._handler.on_lost(lost))

    def _finish(self, reason: StopReason) -> None:
        stopper = threading.Thread(target=lambda: self._call("on_stop", lambda: self._handler.on_stop(reason)))
        stopper.start()
        stopper.join(self._settings.stop_timeout_seconds)
        if stopper.is_alive():
            self._logger.warning("on_stop did not finish within %ss", self._settings.stop_timeout_seconds)
        with self._lock:
            remaining = list(self._unsettled.values())
            self._unsettled.clear()
        for message in remaining:
            self._quietly("release", lambda m=message: self._queue.change_visibility(m.receipt_handle, 0))

    def _call(self, name: str, fn) -> None:
        try:
            fn()
        except Exception:
            self._logger.exception("Handler %s failed", name)

    def _quietly(self, action: str, fn) -> None:
        try:
            fn()
        except Exception:
            self._logger.exception("Queue %s failed", action)


def _dead_letter_envelope(message: Message, outcome: DeadLetter) -> str:
    try:
        original: object = json.loads(message.body)
    except ValueError:
        original = message.body
    return json.dumps(
        {
            "schemaVersion": 1,
            "failedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat(),
            "reason": outcome.reason,
            "errorCode": outcome.error_code,
            "errorMessage": outcome.detail,
            "receiveCount": message.receive_count,
            "messageId": message.message_id,
            "originalMessage": original,
        },
        separators=(",", ":"),
    )


def run_consumer(
    queue: MessageQueue,
    handler: Handler,
    *,
    settings: ConsumerSettings,
    shutdown: Shutdown,
    logger: logging.Logger,
) -> StopReason:
    #Receive and hand messages to `handler` until shutdown, idle limit or a fatal queue error.
    return _Consumer(queue, handler, settings, shutdown, logger).run()
