from __future__ import annotations

from enum import Enum
from typing import Callable

from scrapers.workqueue.errors import WorkQueueError


class LeaseResolution(str, Enum):
    COMPLETE = "complete"
    RETRY = "retry"
    DEAD_LETTER = "dead_letter"
    ABANDON = "abandon"


class MessageLease:
    def __init__(
        self,
        receipt_handle: str,
        *,
        on_resolve: Callable[[str, LeaseResolution], None],
    ) -> None:
        self.receipt_handle = receipt_handle
        self._on_resolve = on_resolve
        self._resolution: LeaseResolution | None = None

    @property
    def is_resolved(self) -> bool:
        return self._resolution is not None

    def resolve(self, resolution: LeaseResolution) -> None:
        if self._resolution is not None:
            if self._resolution != resolution:
                raise WorkQueueError(
                    f"lease for {self.receipt_handle!r} already resolved as {self._resolution}"
                )
            return
        self._resolution = resolution
        self._on_resolve(self.receipt_handle, resolution)
