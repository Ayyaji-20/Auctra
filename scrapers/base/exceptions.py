class ScrapeError(Exception):
    # Raised when a scrape or parse step fails.
    pass


class FetchError(ScrapeError):
    """A source request failed; status_code is the final HTTP status, or None for network errors."""

    def __init__(self, message: str, *, status_code: int | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code


class CrawlPausedError(ScrapeError):
    """Raised when a crawl stops early due to runtime policy (e.g. scraper disabled)."""


class CrawlCancelledError(ScrapeError):
    """Raised when a crawl stops early because the run has been cancelled."""

