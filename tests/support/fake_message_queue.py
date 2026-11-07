from __future__ import annotations

import itertools
import threading
import time

from scrapers.workqueue.queue import QueueDepth, QueueError, RawMessage


class FakeShutdown:
    def __init__(self) -> None:
        self._event = threading.Event()
        self.sleeps: list[float] = []

    @property
    def requested(self) -> bool:
        return self._event.is_set()

    def request(self) -> None:
        self._event.set()

    def sleep(self, seconds: float) -> bool:
        self.sleeps.append(seconds)
        return self._event.wait(min(seconds, 0.05))


class FakeMessageQueue:
    """In-memory MessageQueue: each receive issues a fresh receipt handle, like SQS."""

    def __init__(self, bodies: list[str] | None = None, *, empty_receive_delay: float = 0.005) -> None:
        self._lock = threading.Lock()
        self._handles = itertools.count(1)
        self._visible: list[tuple[str, str, int]] = []
        self._ids = itertools.count(1)
        self.empty_receive_delay = empty_receive_delay
        self.deleted: list[str] = []
        self.visibility_changes: list[tuple[str, int]] = []
        self.extended: list[list[str]] = []
        self.dead_letters: list[str] = []
        self.sent: list[str] = []
        self.handle_to_id: dict[str, str] = {}
        self.receive_errors: list[Exception] = []
        self.extend_error: Exception | None = None
        self.extend_fail_handles: set[str] = set()
        self.dead_letter_error: Exception | None = None
        for body in bodies or []:
            self.add(body)

    def add(self, body: str, *, receive_count: int = 0) -> str:
        message_id = f"m{next(self._ids)}"
        with self._lock:
            self._visible.append((message_id, body, receive_count))
        return message_id

    def send_many(self, bodies: list[str]) -> None:
        self.sent.extend(bodies)

    def receive(self, *, max_messages: int, wait_seconds: int, visibility_seconds: int) -> list[RawMessage]:
        if self.receive_errors:
            raise self.receive_errors.pop(0)
        with self._lock:
            batch, self._visible = self._visible[:max_messages], self._visible[max_messages:]
        if not batch:
            time.sleep(self.empty_receive_delay)
            return []
        received = []
        for message_id, body, count in batch:
            handle = f"h{next(self._handles)}"
            self.handle_to_id[handle] = message_id
            received.append(RawMessage(message_id, handle, body, count + 1))
        return received

    def delete(self, receipt_handles: list[str]) -> None:
        self.deleted.extend(receipt_handles)

    def change_visibility(self, receipt_handle: str, seconds: int) -> None:
        self.visibility_changes.append((receipt_handle, seconds))

    def extend_visibility(self, receipt_handles: list[str], seconds: int) -> list[str]:
        if self.extend_error is not None:
            raise self.extend_error
        self.extended.append(list(receipt_handles))
        return [h for h in receipt_handles if self.handle_to_id.get(h) in self.extend_fail_handles]

    def send_dead_letter(self, body: str) -> None:
        if self.dead_letter_error is not None:
            raise self.dead_letter_error
        self.dead_letters.append(body)

    def receive_dead_letter(self, *, max_messages: int, visibility_seconds: int) -> list[RawMessage]:
        return []

    def delete_dead_letter(self, receipt_handles: list[str]) -> None:
        pass

    def depth(self) -> QueueDepth:
        with self._lock:
            return QueueDepth(visible=len(self._visible), in_flight=0)


class FailingQueueError(QueueError):
    pass
