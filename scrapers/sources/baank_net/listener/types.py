from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol

from scrapers.sources.baank_net.work_queue.lease import MessageLease


@dataclass(frozen=True)
class RunFailureContext:
    error_code: str
    message: str
    last_attempted_sequence: int = 0


class RunFailureReporter(Protocol):
    def __call__(self, context: RunFailureContext) -> None: ...


@dataclass
class PendingLease:
    lease: MessageLease
    property_detail_id: str


class ReceiptHeartbeat(Protocol):
    def register(self, receipt_handle: str) -> None: ...

    def deregister(self, receipt_handle: str) -> None: ...


class NoHeartbeat:
    """run_consumer keeps every unsettled message visible; nothing to do per receipt."""

    def register(self, receipt_handle: str) -> None:
        return None

    def deregister(self, receipt_handle: str) -> None:
        return None


NO_HEARTBEAT = NoHeartbeat()
