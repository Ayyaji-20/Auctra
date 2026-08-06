from abc import ABC, abstractmethod
from typing import Any, ClassVar
from urllib.parse import urlencode

from config.settings import Settings
from models.auction import AuctionSubmission
from utils.http_client import HttpClient, HttpError, HttpResponse
from utils.logger import get_logger
from utils.rate_limiter import RateLimiter

from scrapers.base.exceptions import ScrapeError

# Base class that provides common functionality for all scrapers.
class BaseScraper(ABC):
    
    scraper_name: ClassVar[str]
    endpoint: ClassVar[str]

    def __init__(self, settings: Settings):
        # Initialize shared scraper components.
        self.settings = settings

        if not hasattr(self, "scraper_name") or not self.scraper_name:
            raise NotImplementedError(
                f"Subclass {self.__class__.__name__} must define class attribute 'scraper_name'"
            )

        if not hasattr(self, "endpoint") or not self.endpoint:
            raise NotImplementedError(
                f"Subclass {self.__class__.__name__} must define class attribute 'endpoint'"
            )

        self.logger = get_logger(self.scraper_name)

        self.api_key = settings.get_api_key(
            self.scraper_name
        )

        self.rate_limiter = RateLimiter(
            settings.scraper_requests_per_second
        )

        self.http = HttpClient(
            base_url=self.endpoint,
            timeout=settings.http_timeout,
            retries=settings.http_retries,
        )

    # Build authentication headers.
    def build_headers(self) -> dict[str, str]:
        if self.api_key:
            return {"Authorization": f"Bearer {self.api_key}"}
        return {}

    # Build default request parameters/payload.
    def build_payload(self) -> dict[str, Any] | None:
        return None

    # Perform an HTTP request helper with rate-limiting and error checking.
    def fetch(
        self,
        path: str = "",
        *,
        method: str = "GET",
        headers: dict[str, str] | None = None,
        params: dict[str, Any] | None = None,
        body: Any = None,
    ) -> HttpResponse:
        # Pacing politeness delay
        self.rate_limiter.wait()

        # Build request headers
        req_headers = self.build_headers()
        if headers:
            req_headers.update(headers)

        # Build query parameters & URL path
        actual_params = params if params is not None else self.build_payload()
        if actual_params:
            query_string = urlencode(actual_params)
            separator = "&" if "?" in path else "?"
            path = f"{path}{separator}{query_string}"

        self.logger.info("Fetching: %s %s/%s", method, self.endpoint, path)

        try:
            if method.upper() == "GET":
                return self.http.get(path, headers=req_headers)
            elif method.upper() == "POST":
                return self.http.post(path, body=body, headers=req_headers)
            else:
                raise ValueError(f"Unsupported HTTP method: {method}")
        except HttpError as exc:
            self.logger.error("HTTP fetch failed: %s", exc)
            raise ScrapeError(f"HTTP request failed: {exc}") from exc

    @abstractmethod
    def parse_response(
        self,
        response: HttpResponse,
    ) -> list[AuctionSubmission]:
        # Child scrapers implement source parsing.
        raise NotImplementedError

    def scrape(self) -> list[AuctionSubmission]:
        # Run the default scrape workflow: fetch and parse.
        response = self.fetch()
        return self.parse_response(response)

    def run(self) -> list[AuctionSubmission]:
        # Run the common scraping, validation, and payload-building flow.
        self.logger.info("Starting scraper: %s", self.scraper_name)

        try:
            auctions = self.scrape()
            self.logger.info("Scraped %d auctions", len(auctions))

            # Validate the data returned by the child scraper.
            self._validate(auctions)

            self.logger.info(
                "Successfully processed %d auctions",
                len(auctions),
            )
            return auctions

        except ScrapeError:
            self.logger.exception("Scraping failed for %s", self.scraper_name)
            raise
        except Exception as exc:
            self.logger.exception("Unexpected error in %s", self.scraper_name)
            raise ScrapeError(f"Scraper failed: {self.scraper_name}") from exc

    def _validate(
        self,
        auctions: list[AuctionSubmission],
    ) -> None:
        # Ensure the scraper returns the expected auction objects.
        if not isinstance(auctions, list):
            raise ScrapeError("scrape() must return a list of AuctionSubmission objects")
        for auction in auctions:
            if not isinstance(auction, AuctionSubmission):
                raise ScrapeError("All scrape() results must be AuctionSubmission objects")
