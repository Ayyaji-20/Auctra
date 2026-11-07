"""Route BaankNet's per-receipt acknowledgements to the consumer box's held messages."""

from __future__ import annotations

import threading

from scrapers.sources.baank_net.messages import (
    PropertyWorkItem,
    ReceivedWorkItem,
    parse_message_body,
)
from scrapers.sources.baank_net.work_queue.base import PropertyWorkQueue
from scrapers.workqueue.message import Done, Message, Retry


class HeldMessageQueue:
    """A PropertyWorkQueue whose delete/release settle messages the consumer is holding.

    BaankNet's handlers and leases keep calling delete/release as before; for a message
    received through run_consumer that becomes message.settle(...), so the box stays the
    only code that talks to SQS about in-flight messages. Anything else goes to `inner`.
    """

    def __init__(self, inner: PropertyWorkQueue) -> None:
        self._inner = inner
        self._lock = threading.Lock()
        self._held: dict[str, Message] = {}

    def hold(self, message: Message) -> ReceivedWorkItem:
        with self._lock:
            self._held[message.receipt_handle] = message
        return ReceivedWorkItem(
            item=_parse(message.body),
            receipt_handle=message.receipt_handle,
            receive_count=message.receive_count,
            raw_body=message.body,
        )

    def is_held(self, receipt_handle: str) -> bool:
        with self._lock:
            return receipt_handle in self._held

    def forget(self, receipt_handles: list[str]) -> None:
        with self._lock:
            for handle in receipt_handles:
                self._held.pop(handle, None)

    def _take(self, receipt_handle: str) -> Message | None:
        with self._lock:
            return self._held.pop(receipt_handle, None)

    def enqueue_many(self, items: list[PropertyWorkItem]) -> None:
        self._inner.enqueue_many(items)

    def receive(self, *, max_messages: int) -> list[ReceivedWorkItem]:
        raise RuntimeError("Messages are received by run_consumer, not by the handler")

    def delete(self, receipt_handles: list[str]) -> None:
        unheld = []
        for handle in receipt_handles:
            message = self._take(handle)
            if message is None:
                unheld.append(handle)
            else:
                message.settle(Done())
        if unheld:
            self._inner.delete(unheld)

    def release(self, receipt_handle: str, *, delay_seconds: int, pause_seconds: int = 0) -> None:
        message = self._take(receipt_handle)
        if message is None:
            self._inner.release(receipt_handle, delay_seconds=delay_seconds)
        else:
            message.settle(
                Retry(delay_seconds=max(0, int(delay_seconds)), pause_seconds=max(0, int(pause_seconds)))
            )

    def heartbeat(self, receipt_handles: list[str], *, seconds: int) -> None:
        unheld = [handle for handle in receipt_handles if not self.is_held(handle)]
        if unheld:
            self._inner.heartbeat(unheld, seconds=seconds)

    def publish_dead_letter(
        self,
        item: ReceivedWorkItem,
        *,
        reason: str,
        error_code: str,
        error_message: str,
    ) -> None:
        self._inner.publish_dead_letter(
            item, reason=reason, error_code=error_code, error_message=error_message
        )

    def receive_dead_letter(self, *, max_messages: int = 10) -> list[ReceivedWorkItem]:
        return self._inner.receive_dead_letter(max_messages=max_messages)

    def delete_dead_letter(self, receipt_handles: list[str]) -> None:
        self._inner.delete_dead_letter(receipt_handles)

    def pending_count(self) -> int:
        return self._inner.pending_count()

    def not_visible_count(self) -> int:
        return self._inner.not_visible_count()

    def depth_snapshot(self) -> tuple[int, int]:
        return self._inner.depth_snapshot()

    def peek_foreign_client_run_ids(
        self, *, active_client_run_id: str, max_messages: int = 10
    ) -> set[str]:
        return self._inner.peek_foreign_client_run_ids(
            active_client_run_id=active_client_run_id, max_messages=max_messages
        )

    def message_queue(self):
        return self._inner.message_queue()


def _parse(body: str) -> PropertyWorkItem | None:
    try:
        return parse_message_body(body)
    except ValueError:
        return None
