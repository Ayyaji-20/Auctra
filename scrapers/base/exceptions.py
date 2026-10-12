class ScrapeError(Exception):
    # Raised when a scrape or parse step fails.
    pass


class CrawlPausedError(ScrapeError):
    """Raised when a crawl stops early due to runtime policy (e.g. scraper disabled)."""


class CrawlCancelledError(ScrapeError):
    """Raised when a crawl stops early because the run has been cancelled."""

