from __future__ import annotations

from typing import Protocol

from scrapers.workqueue.models import PropertyWorkItem, ReceivedWorkItem


class PropertyWorkQueue(Protocol):
    def enqueue_many(self, items: list[PropertyWorkItem]) -> None: ...

    def receive(self, *, max_messages: int) -> list[ReceivedWorkItem]: ...

    def delete(self, receipt_handles: list[str]) -> None: ...

    def release(self, receipt_handle: str, *, delay_seconds: int) -> None: ...

    def heartbeat(self, receipt_handles: list[str], *, seconds: int) -> None: ...

    def publish_dead_letter(
        self,
        item: ReceivedWorkItem,
        *,
        reason: str,
        error_code: str,
        error_message: str,
    ) -> None: ...

    def dead_letter(
        self,
        item: ReceivedWorkItem,
        *,
        reason: str,
        error_code: str,
        error_message: str,
    ) -> None: ...

    def receive_dead_letter(
        self, *, max_messages: int = 10
    ) -> list[ReceivedWorkItem]: ...

    def delete_dead_letter(self, receipt_handles: list[str]) -> None: ...

    def pending_count(self) -> int: ...

    def not_visible_count(self) -> int: ...

    def depth_snapshot(self) -> tuple[int, int]: ...

    def peek_foreign_client_run_ids(
        self,
        *,
        active_client_run_id: str,
        max_messages: int = 10,
    ) -> set[str]: ...
