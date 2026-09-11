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

    def dead_letter(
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
        self.delete([item.receipt_handle])

    def pending_count(self) -> int:
        now = time.monotonic()
        return sum(1 for message in self._messages if message.visible_at <= now)

    def not_visible_count(self) -> int:
        now = time.monotonic()
        return sum(1 for message in self._messages if message.visible_at > now)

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
