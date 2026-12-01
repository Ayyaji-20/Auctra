from __future__ import annotations

from scrapers.base.exceptions import ScrapeError


class WorkQueueError(ScrapeError):
    """Raised when the property work queue cannot be used safely."""

class TransientWorkQueueError(WorkQueueError):
    """Raised when an operation fails temporarily and should be retried."""

class PersistentWorkQueueError(WorkQueueError):
    """Raised when an operation fails permanently (e.g., config or permissions)."""
