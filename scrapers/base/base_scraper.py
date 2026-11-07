from __future__ import annotations

from collections.abc import Callable
from typing import ClassVar
from urllib.parse import urlencode

from config.settings import Settings
from scrapers.base.exceptions import FetchError, ScrapeError
from utils.http_client import HttpClient, HttpError, HttpResponse
from utils.json_types import JsonValue, QueryParamValue
from utils.logger import get_logger, redact_url
from utils.rate_limiter import RequestPace, TieredRateLimiter


class BaseScraper:
    # Shared scraper pipeline and HTTP behavior.

    scraper_name: ClassVar[str]
    endpoint: ClassVar[str]
    requires_api_key: ClassVar[bool] = False  # set True if this source needs a key

    def __init__(self, settings: Settings):
        self.settings = settings

        if not getattr(self, "scraper_name", None):
            raise NotImplementedError(
                f"Subclass {self.__class__.__name__} must define class attribute 'scraper_name'"
            )

        if not getattr(self, "endpoint", None):
            raise NotImplementedError(
                f"Subclass {self.__class__.__name__} must define class attribute 'endpoint'"
            )

        self.logger = get_logger(self.scraper_name)

        self.api_key = settings.get_source_api_key(self.scraper_name)
        if self.requires_api_key and not self.api_key:
            raise ScrapeError(
                f"API key required for scraper '{self.scraper_name}'. "
                f"Set {self.scraper_name.upper()}_API_KEY in the environment or .env."
            )

        jitter_min, jitter_max = self.resolve_request_jitter(settings)
        self.rate_limiter = TieredRateLimiter(
            listing_delay_seconds=self.resolve_request_delay_seconds(settings),
            detail_delay_seconds=self.resolve_detail_delay_seconds(settings),
            jitter_min_seconds=jitter_min,
            jitter_max_seconds=jitter_max,
        )

        self.http = HttpClient(
            base_url=self.endpoint,
            timeout=settings.http_timeout,
            retries=settings.http_retries,
            max_response_bytes=settings.http_max_response_bytes,
            diagnostic_max_bytes=settings.http_diagnostic_max_bytes,
            logger=self.logger,
        )
        self.rate_limit_should_stop: Callable[[], bool] | None = None

    def resolve_request_delay_seconds(self, settings: Settings) -> float:
        # Sources may override the app-level delay.
        return settings.get_request_delay_seconds(self.scraper_name)

    def resolve_detail_delay_seconds(self, settings: Settings) -> float:
        return self.resolve_request_delay_seconds(settings)

    def resolve_request_jitter(self, settings: Settings) -> tuple[float, float]:
        return 0.0, 0.0

    def build_headers(self) -> dict[str, str]:
        # Default: Bearer token. Override for other auth styles.
        if self.api_key:
            return {"Authorization": f"Bearer {self.api_key}"}
        return {}

    def build_params(self) -> dict[str, QueryParamValue] | None:
        # Default query-string params. Override in children if needed.
        return None

    def build_payload(self) -> JsonValue | None:
        # Default POST JSON body. Override in children if needed.
        return None

    def fetch(
        self,
        path: str = "",
        *,
        method: str = "GET",
        pace: RequestPace = "listing",
        headers: dict[str, str] | None = None,
        params: dict[str, QueryParamValue] | None = None,
        body: JsonValue = None,
        form_data: dict[str, str] | None = None,
    ) -> HttpResponse:
        self.rate_limiter.wait(pace=pace, should_stop=self.rate_limit_should_stop)

        req_headers = self.build_headers()
        if headers:
            req_headers.update(headers)

        actual_params = self.build_params() if params is None else params
        if actual_params:
            query_string = urlencode(
                {key: str(value) for key, value in actual_params.items()}
            )
            separator = "&" if "?" in path else "?"
            path = f"{path}{separator}{query_string}"

        logged_url = redact_url(
            f"{self.endpoint.rstrip('/')}/{path.lstrip('/')}" if path else self.endpoint
        )
        self.logger.info("Fetching: %s %s", method, logged_url)

        try:
            method_upper = method.upper()
            if method_upper == "GET":
                return self.http.get(path, headers=req_headers)
            if method_upper == "POST":
                if form_data is not None:
                    return self.http.post(path, form_data=form_data, headers=req_headers)
                actual_body = self.build_payload() if body is None else body
                return self.http.post(path, body=actual_body, headers=req_headers)
            raise ValueError(f"Unsupported HTTP method: {method}")
        except HttpError as exc:
            self.logger.error("HTTP fetch failed: %s", exc)
            raise FetchError(
                f"HTTP request failed: {exc}", status_code=exc.status_code
            ) from exc

