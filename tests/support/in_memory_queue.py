from __future__ import annotations

import json
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone

from scrapers.sources.baank_net.messages import (
    PropertyWorkItem,
    ReceivedWorkItem,
    original_message_payload,
)
from scrapers.workqueue.queue import QueueDepth, RawMessage
from utils.json_types import JsonObject


@dataclass
class _InMemoryMessage:
    item: PropertyWorkItem
    body: str
    receipt_handle: str
    receive_count: int = 0
    visible_at: float = field(default_factory=time.monotonic)


class InMemoryPropertyWorkQueue:

    def __init__(self) -> None:
        self._messages: list[_InMemoryMessage] = []
        self._dlq: list[JsonObject] = []

    def enqueue_many(self, items: list[PropertyWorkItem]) -> None:
        now = time.monotonic()
        for item in items:
            body = json.dumps(item.to_wire(), separators=(",", ":"))
            self._messages.append(
                _InMemoryMessage(
                    item=item,
                    body=body,
                    receipt_handle=f"mem-{uuid.uuid4()}",
                    visible_at=now,
                )
            )

    def receive(self, *, max_messages: int) -> list[ReceivedWorkItem]:
        now = time.monotonic()
        ready = [
            message
            for message in self._messages
            if message.visible_at <= now
        ][: max_messages]
        received: list[ReceivedWorkItem] = []
        for message in ready:
            message.receive_count += 1
            message.visible_at = now + 3600.0
            received.append(
                ReceivedWorkItem(
                    item=message.item,
                    receipt_handle=message.receipt_handle,
                    receive_count=message.receive_count,
                    raw_body=message.body,
                )
            )
        return received

    def delete(self, receipt_handles: list[str]) -> None:
        handles = set(receipt_handles)
        self._messages = [
            message
            for message in self._messages
            if message.receipt_handle not in handles
        ]

    def release(self, receipt_handle: str, *, delay_seconds: int, pause_seconds: int = 0) -> None:
        for message in self._messages:
            if message.receipt_handle == receipt_handle:
                message.visible_at = time.monotonic() + max(0, delay_seconds)
                return

    def heartbeat(self, receipt_handles: list[str], *, seconds: int) -> None:
        _ = seconds
        _ = receipt_handles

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
        self._dlq.append(envelope)

    def receive_dead_letter(
        self, *, max_messages: int = 10
    ) -> list[ReceivedWorkItem]:
        items: list[ReceivedWorkItem] = []
        for i, envelope in enumerate(self._dlq[:max_messages]):
            raw = json.dumps(envelope) if isinstance(envelope, dict) else str(envelope)
            items.append(
                ReceivedWorkItem(
                    receipt_handle=f"dlq-handle-{i}",
                    raw_body=raw,
                    receive_count=1,
                    item=None,
                )
            )
        return items

    def delete_dead_letter(self, receipt_handles: list[str]) -> None:
        indices = set()
        for h in receipt_handles:
            if h.startswith("dlq-handle-"):
                try:
                    indices.add(int(h.split("dlq-handle-")[1]))
                except ValueError:
                    pass
        if indices:
            self._dlq = [item for i, item in enumerate(self._dlq) if i not in indices]

    def simulate_automatic_redrive(
        self, client_run_id: str, property_detail_id: str
    ) -> None:
        """Simulate SQS moving a message directly to DLQ without application outcome."""
        self._messages = [
            m for m in self._messages
            if not (m.item.client_run_id == client_run_id and m.item.property_detail_id == property_detail_id)
        ]
        self._dlq.append({
            "clientRunId": client_run_id,
            "propertyDetailId": property_detail_id,
            "schemaVersion": 1,
            "kind": "property",
        })

    def pending_count(self) -> int:
        return self.depth_snapshot()[0]

    def not_visible_count(self) -> int:
        return self.depth_snapshot()[1]

    def depth_snapshot(self) -> tuple[int, int]:
        now = time.monotonic()
        pending = sum(1 for message in self._messages if message.visible_at <= now)
        in_flight = sum(1 for message in self._messages if message.visible_at > now)
        return pending, in_flight

    def peek_foreign_client_run_ids(
        self,
        *,
        active_client_run_id: str,
        max_messages: int = 10,
    ) -> set[str]:
        foreign: set[str] = set()
        for message in self._messages[:max_messages]:
            if message.item.client_run_id != active_client_run_id:
                foreign.add(message.item.client_run_id)
        return foreign

    @property
    def dead_letters(self) -> list[JsonObject]:
        return list(self._dlq)

    def message_queue(self) -> _InMemoryMessageQueue:
        return _InMemoryMessageQueue(self)


class _InMemoryMessageQueue:
    """MessageQueue view of InMemoryPropertyWorkQueue for run_consumer."""

    def __init__(self, owner: InMemoryPropertyWorkQueue) -> None:
        self._owner = owner

    def send_many(self, bodies: list[str]) -> None:
        from scrapers.sources.baank_net.messages import parse_message_body

        self._owner.enqueue_many([parse_message_body(body) for body in bodies])

    def receive(self, *, max_messages: int, wait_seconds: int, visibility_seconds: int) -> list[RawMessage]:
        received = self._owner.receive(max_messages=max_messages)
        if not received:
            time.sleep(0.001)
        return [
            RawMessage(
                message_id=item.receipt_handle,
                receipt_handle=item.receipt_handle,
                body=item.raw_body,
                receive_count=item.receive_count,
            )
            for item in received
        ]

    def delete(self, receipt_handles: list[str]) -> None:
        self._owner.delete(receipt_handles)

    def change_visibility(self, receipt_handle: str, seconds: int) -> None:
        self._owner.release(receipt_handle, delay_seconds=seconds)

    def extend_visibility(self, receipt_handles: list[str], seconds: int) -> list[str]:
        return []

    def send_dead_letter(self, body: str) -> None:
        self._owner._dlq.append(json.loads(body))

    def receive_dead_letter(self, *, max_messages: int, visibility_seconds: int) -> list[RawMessage]:
        return [
            RawMessage(item.receipt_handle, item.receipt_handle, item.raw_body, item.receive_count)
            for item in self._owner.receive_dead_letter(max_messages=max_messages)
        ]

    def delete_dead_letter(self, receipt_handles: list[str]) -> None:
        self._owner.delete_dead_letter(receipt_handles)

    def depth(self) -> QueueDepth:
        visible, in_flight = self._owner.depth_snapshot()
        return QueueDepth(visible=visible, in_flight=in_flight)
