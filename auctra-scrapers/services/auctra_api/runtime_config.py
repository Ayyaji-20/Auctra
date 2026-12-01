from __future__ import annotations

import logging
import math
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime
from typing import Protocol

from config.settings import Settings
from services.auctra_api import ApiClientConfig, IngestionService
from services.auctra_api.errors import AuctraApiError
from utils.datetime_utils import require_iso_to_utc_datetime
from utils.json_types import JsonObject

DEFAULT_SCHEDULE_INTERVAL_SECONDS = 86400
ACTIVE_STATUS = "ACTIVE"


# Runtime policy from GET /api/v1/ingestion/me
@dataclass(frozen=True)
class ScraperRuntimeConfig:

    status: str
    next_run_at: datetime | None
    schedule_interval_seconds: int
    scraper_id: str | None = None
    source_id: str | None = None
    permissions: tuple[str, ...] = field(default_factory=tuple)

    @property
    def is_active(self) -> bool:
        return self.status == ACTIVE_STATUS

    def is_run_time(self, now: datetime) -> bool:
        # A null nextRunAt means no crawl is scheduled
        if not self.is_active:
            return False
        if self.next_run_at is None:
            return False
        return now >= self.next_run_at


class RuntimeConfigClient(Protocol):
    def fetch(self) -> ScraperRuntimeConfig: ...


def parse_next_run_at(value: object) -> datetime | None:
    if value is None or value == "":
        return None
    return require_iso_to_utc_datetime(value, "nextRunAt")


def parse_permissions(value: object) -> tuple[str, ...]:
    if not isinstance(value, list):
        return ()
    return tuple(str(item) for item in value if item is not None and str(item))


def parse_schedule_interval_seconds(value: object) -> int:
    try:
        seconds = int(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid scheduleIntervalSeconds: {value!r}") from exc
    if seconds <= 0:
        raise ValueError("scheduleIntervalSeconds must be positive")
    return seconds

#Takes the raw dictionary returned by the GET /api/v1/ingestion/me API and transforms it into ScraperRuntimeConfig dataclass.
def parse_runtime_config(payload: JsonObject) -> ScraperRuntimeConfig:
    scraper_id = payload.get("scraperId")
    source_id = payload.get("sourceId")
    return ScraperRuntimeConfig(
        status=str(payload.get("status") or ""),
        next_run_at=parse_next_run_at(payload.get("nextRunAt")),
        schedule_interval_seconds=parse_schedule_interval_seconds(
            payload.get(
                "scheduleIntervalSeconds",
                DEFAULT_SCHEDULE_INTERVAL_SECONDS,
            )
        ),
        scraper_id=str(scraper_id) if scraper_id else None,
        source_id=str(source_id) if source_id else None,
        permissions=parse_permissions(payload.get("permissions")),
    )


# One-line human summary for logs.
def format_runtime_policy_line(runtime: ScraperRuntimeConfig) -> str:
    next_run = (
        runtime.next_run_at.isoformat() if runtime.next_run_at is not None else "null"
    )
    parts = [
        f"status={runtime.status}",
        f"nextRunAt={next_run}",
        f"scheduleIntervalSeconds={runtime.schedule_interval_seconds}",
    ]
    if runtime.scraper_id:
        parts.append(f"scraperId={runtime.scraper_id}")
    if runtime.source_id:
        parts.append(f"sourceId={runtime.source_id}")
    return "Runtime policy: " + " ".join(parts)


def log_runtime_policy(
    logger: logging.Logger,
    runtime: ScraperRuntimeConfig,
) -> None:
    logger.info("%s", format_runtime_policy_line(runtime))


# Fetches scraper runtime policy from GET /api/v1/ingestion/me.
class HttpRuntimeConfigClient:

    def __init__(self, service: IngestionService, *, stale_ttl_seconds: float = 60.0,
                 monotonic: Callable[[], float] = time.monotonic) -> None:
        if not math.isfinite(stale_ttl_seconds) or stale_ttl_seconds < 0:
            raise ValueError("stale_ttl_seconds must be finite and nonnegative")
        self._stale_ttl_seconds = stale_ttl_seconds
        self._monotonic = monotonic
        self._fetched_at: float | None = None
        self._service = service
        self._last: ScraperRuntimeConfig | None = None

    @classmethod
    def from_settings(
        cls, settings: Settings, *, scraper_name: str
    ) -> HttpRuntimeConfigClient:
        base_url = settings.auctra_api_base_url
        credential = settings.get_scraper_credential(scraper_name)
        if not base_url or not credential:
            raise ValueError(
                f"HTTP runtime config requires AUCTRA_API_BASE_URL and "
                f"{scraper_name.upper()}_SCRAPER_CREDENTIAL"
            )
        return cls.for_credential(settings, credential)

    @classmethod
    def for_credential(cls, settings: Settings, credential: str) -> HttpRuntimeConfigClient:
        base_url = settings.auctra_api_base_url
        if not base_url or not credential:
            raise ValueError("HTTP runtime config requires AUCTRA_API_BASE_URL and a scraper credential")
        config = ApiClientConfig(
            base_url=base_url,
            credential=credential,
            timeout=settings.http_timeout,
            retries=settings.http_retries,
            validator=settings.contract_validator(),
            max_response_bytes=settings.auctra_api_max_response_bytes,
            diagnostic_max_bytes=settings.http_diagnostic_max_bytes,
        )
        return cls(IngestionService.from_config(config))

    @property
    def last_config(self) -> ScraperRuntimeConfig | None:
        return self._last

    def fetch(self) -> ScraperRuntimeConfig:
        try:
            payload = self._service.whoami()
        except AuctraApiError as exc:
            if not exc.retryable or getattr(exc, "status_code", None) in (401, 403):
                self._last = None
                self._fetched_at = None
                raise
            age = self._monotonic() - self._fetched_at if self._fetched_at is not None else None
            if self._last is not None and age is not None and age < self._stale_ttl_seconds:
                logging.getLogger(__name__).warning("Using cached runtime policy age=%.1fs", age)
                return self._last
            raise
        if not isinstance(payload, dict):
            raise ValueError("Runtime config response must be an object")
        parsed = parse_runtime_config(payload)
        self._last = parsed
        self._fetched_at = self._monotonic()
        return parsed
