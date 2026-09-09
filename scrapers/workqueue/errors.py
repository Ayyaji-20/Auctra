from __future__ import annotations

from scrapers.base.exceptions import ScrapeError


class WorkQueueError(ScrapeError):
    """Raised when the property work queue cannot be used safely."""
