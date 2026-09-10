from __future__ import annotations

import logging
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Protocol

from config.settings import Settings
from services.auctra_api import ApiClientConfig, IngestionService
from services.auctra_api.errors import AuctraApiError
from utils.datetime_utils import require_iso_datetime_utc

DEFAULT_SCHEDULE_INTERVAL_SECONDS = 86400
ACTIVE_STATUS = "ACTIVE"


@dataclass(frozen=True)
class ScraperRuntimeConfig:
    """Runtime policy from GET /api/v1/ingestion/me (M5 daemon schedule)."""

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
        """Run when active, nextRunAt is set, and now >= nextRunAt (UTC).

        A null nextRunAt means no crawl is scheduled — do not treat it as
        "run immediately" (avoids unintended crawls after restart).
        """
        if not self.is_active:
            return False
        if self.next_run_at is None:
            return False
        return now >= self.next_run_at


class RuntimeConfigClient(Protocol):
    def fetch(self) -> ScraperRuntimeConfig: ...


def parse_next_run_at(value: Any) -> datetime | None:
    if value is None or value == "":
        return None
    return require_iso_datetime_utc(value, "nextRunAt")


def parse_permissions(value: Any) -> tuple[str, ...]:
    if not isinstance(value, list):
        return ()
    return tuple(str(item) for item in value if item is not None and str(item))


def parse_schedule_interval_seconds(value: Any) -> int:
    try:
        seconds = int(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid scheduleIntervalSeconds: {value!r}") from exc
    if seconds <= 0:
        raise ValueError("scheduleIntervalSeconds must be positive")
    return seconds


def parse_runtime_config(payload: dict[str, Any]) -> ScraperRuntimeConfig:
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


def format_runtime_policy_line(runtime: ScraperRuntimeConfig) -> str:
    """One-line human summary for operator logs."""
    next_run = (
        runtime.next_run_at.isoformat()
        if runtime.next_run_at is not None
        else "null"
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


class HttpRuntimeConfigClient:
    """Fetches scraper runtime policy from GET /api/v1/ingestion/me."""

    def __init__(self, service: IngestionService) -> None:
        self._service = service
        self._last: ScraperRuntimeConfig | None = None

    @classmethod
    def from_settings(cls, settings: Settings, *, scraper_name: str) -> HttpRuntimeConfigClient:
        base_url = settings.auctra_api_base_url
        credential = settings.get_scraper_credential(scraper_name)
        if not base_url or not credential:
            raise ValueError(
                f"HTTP runtime config requires AUCTRA_API_BASE_URL and "
                f"{scraper_name.upper()}_SCRAPER_CREDENTIAL"
            )
        config = ApiClientConfig(
            base_url=base_url,
            credential=credential,
            timeout=settings.http_timeout,
            retries=settings.http_retries,
        )
        return cls(IngestionService.from_config(config))

    @property
    def last_config(self) -> ScraperRuntimeConfig | None:
        return self._last

    def fetch(self) -> ScraperRuntimeConfig:
        try:
            payload = self._service.whoami()
        except AuctraApiError:
            if self._last is not None:
                return self._last
            raise
        if not isinstance(payload, dict):
            raise ValueError("Runtime config response must be an object")
        parsed = parse_runtime_config(payload)
        self._last = parsed
        return parsed
