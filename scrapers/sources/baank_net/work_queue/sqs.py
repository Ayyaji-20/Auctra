"""BaankNet's work queue on top of the shared SqsQueue black box."""

from __future__ import annotations

import json
from collections.abc import Callable
from datetime import datetime, timezone
from typing import TypeVar

import boto3

from config.settings import Settings
from scrapers.sources.baank_net.messages import (
    PropertyWorkItem,
    ReceivedWorkItem,
    original_message_payload,
    parse_message_body,
)
from scrapers.sources.baank_net.work_queue.errors import (
    PersistentWorkQueueError,
    TransientWorkQueueError,
    WorkQueueError,
)
from scrapers.workqueue.queue import PersistentQueueError, QueueError, RawMessage
from scrapers.workqueue.sqs_queue import SqsQueue

_DEAD_LETTER_VISIBILITY_SECONDS = 30
T = TypeVar("T")


def create_sqs_client(settings: Settings):
    return boto3.client("sqs", **settings.aws_sqs_client_kwargs())


def _call(fn: Callable[[], T]) -> T:
    try:
        return fn()
    except PersistentQueueError as exc:
        raise PersistentWorkQueueError(str(exc)) from exc
    except QueueError as exc:
        raise TransientWorkQueueError(str(exc)) from exc


def _to_received(message: RawMessage) -> ReceivedWorkItem:
    try:
        item = parse_message_body(message.body)
    except ValueError:
        item = None
    return ReceivedWorkItem(
        item=item,
        receipt_handle=message.receipt_handle,
        receive_count=message.receive_count,
        raw_body=message.body,
    )


class SqsPropertyWorkQueue:
    """Property work items as JSON messages on the source's SQS queue and its `-dlq`."""

    def __init__(
        self,
        client,
        *,
        queue_name: str,
        visibility_timeout_seconds: int,
        wait_time_seconds: int,
        enqueue_max_attempts: int = 5,
    ) -> None:
        self._queue = SqsQueue(
            client,
            queue_name=queue_name,
            send_max_attempts=enqueue_max_attempts,
        )
        self._visibility_timeout_seconds = visibility_timeout_seconds
        self._wait_time_seconds = wait_time_seconds

    def message_queue(self) -> SqsQueue:
        return self._queue

    def enqueue_many(self, items: list[PropertyWorkItem]) -> None:
        bodies = [json.dumps(item.to_wire(), separators=(",", ":")) for item in items]
        _call(lambda: self._queue.send_many(bodies))

    def receive(self, *, max_messages: int) -> list[ReceivedWorkItem]:
        messages = _call(
            lambda: self._queue.receive(
                max_messages=max_messages,
                wait_seconds=self._wait_time_seconds,
                visibility_seconds=self._visibility_timeout_seconds,
            )
        )
        return [_to_received(message) for message in messages]

    def delete(self, receipt_handles: list[str]) -> None:
        _call(lambda: self._queue.delete(receipt_handles))

    def release(self, receipt_handle: str, *, delay_seconds: int, pause_seconds: int = 0) -> None:
        _call(lambda: self._queue.change_visibility(receipt_handle, delay_seconds))

    def heartbeat(self, receipt_handles: list[str], *, seconds: int) -> None:
        if not receipt_handles:
            return
        failed = _call(lambda: self._queue.extend_visibility(receipt_handles, seconds))
        if failed:
            raise WorkQueueError(
                f"change_message_visibility_batch failed for {len(failed)} receipt(s)"
            )

    def publish_dead_letter(
        self,
        item: ReceivedWorkItem,
        *,
        reason: str,
        error_code: str,
        error_message: str,
    ) -> None:
        envelope = {
            "schemaVersion": 1,
            "failedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat(),
            "reason": reason,
            "errorCode": error_code,
            "errorMessage": error_message,
            "receiveCount": item.receive_count,
            "clientRunId": item.item.client_run_id if item.item is not None else None,
            "originalMessage": original_message_payload(item.raw_body),
        }
        body = json.dumps(envelope, separators=(",", ":"))
        _call(lambda: self._queue.send_dead_letter(body))

    def receive_dead_letter(self, *, max_messages: int = 10) -> list[ReceivedWorkItem]:
        messages = _call(
            lambda: self._queue.receive_dead_letter(
                max_messages=max_messages,
                visibility_seconds=_DEAD_LETTER_VISIBILITY_SECONDS,
            )
        )
        return [_to_received(message) for message in messages]

    def delete_dead_letter(self, receipt_handles: list[str]) -> None:
        _call(lambda: self._queue.delete_dead_letter(receipt_handles))

    def depth_snapshot(self) -> tuple[int, int]:
        depth = _call(self._queue.depth)
        return depth.visible, depth.in_flight

    def pending_count(self) -> int:
        return self.depth_snapshot()[0]

    def not_visible_count(self) -> int:
        return self.depth_snapshot()[1]

    def peek_foreign_client_run_ids(
        self,
        *,
        active_client_run_id: str,
        max_messages: int = 10,
    ) -> set[str]:
        """Sample queued messages and return clientRunIds that are not the active run."""
        messages = _call(
            lambda: self._queue.receive(
                max_messages=max_messages, wait_seconds=0, visibility_seconds=0
            )
        )
        foreign: set[str] = set()
        for message in messages:
            item = _to_received(message).item
            if item is not None and item.client_run_id != active_client_run_id:
                foreign.add(item.client_run_id)
            try:
                self._queue.change_visibility(message.receipt_handle, 0)
            except QueueError:
                pass
        return foreign
