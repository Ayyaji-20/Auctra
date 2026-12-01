from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Protocol

__all__ = [
    "MessageQueue",
    "PersistentQueueError",
    "QueueDepth",
    "QueueError",
    "RawMessage",
    "TransientQueueError",
]


class QueueError(Exception):
    """A queue operation failed."""


class TransientQueueError(QueueError):
    """Temporary failure; the call may succeed if retried."""


class PersistentQueueError(QueueError):
    """Configuration or permission failure; retrying won't help."""


@dataclass(frozen=True)
class RawMessage:
    message_id: str
    receipt_handle: str
    body: str
    receive_count: int
    sent_at: datetime | None = None


@dataclass(frozen=True)
class QueueDepth:
    visible: int  # Messages waiting in the queue to be picked up
    in_flight: int #  Messages currently being processed by workers


class MessageQueue(Protocol):
    def send_many(self, bodies: list[str]) -> None: ...

    def receive(
        self, *, max_messages: int, wait_seconds: int, visibility_seconds: int
    ) -> list[RawMessage]: ...

    def delete(self, receipt_handles: list[str]) -> None:
        """Stale handles are ignored."""

    def change_visibility(self, receipt_handle: str, seconds: int) -> None:
        """Stale handles are ignored."""

    def extend_visibility(self, receipt_handles: list[str], seconds: int) -> list[str]:
        """Return the handles that could not be extended."""

    def send_dead_letter(self, body: str) -> None: ...

    def receive_dead_letter(
        self, *, max_messages: int, visibility_seconds: int
    ) -> list[RawMessage]: ...

    def delete_dead_letter(self, receipt_handles: list[str]) -> None: ...

    def depth(self) -> QueueDepth: ...
