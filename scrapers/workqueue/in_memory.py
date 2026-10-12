from __future__ import annotations

import json
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone

from scrapers.workqueue.models import (
    PropertyWorkItem,
    ReceivedWorkItem,
    original_message_payload,
)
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

    def release(self, receipt_handle: str, *, delay_seconds: int) -> None:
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

    def dead_letter(
        self,
        item: ReceivedWorkItem,
        *,
        reason: str,
        error_code: str,
        error_message: str,
    ) -> None:
        self.publish_dead_letter(
            item,
            reason=reason,
            error_code=error_code,
            error_message=error_message,
        )
        self.delete([item.receipt_handle])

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
