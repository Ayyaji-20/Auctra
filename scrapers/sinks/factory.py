# Everything the API needs to start a crawl run.

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from config.settings import Settings
from ingestion.v1.envelope import build_run_start_request
from scrapers.sinks.base import BatchSink
from scrapers.sinks.http_batch import HttpBatchSink
from scrapers.sinks.local_json import LocalJsonBatchSink
from services.auctra_api import ApiClientConfig
from utils.json_types import JsonObject


@dataclass(frozen=True)
class RunStartSpec:
    mode: str
    scope: JsonObject
    started_at: datetime
    scraper_version: str

# Build API client config.
def api_client_config(
    settings: Settings,
    *,
    scraper_name: str,
    scraper_credential: str | None,
) -> ApiClientConfig:
    base_url = settings.auctra_api_base_url
    if not base_url:
        raise ValueError("AUCTRA_API_BASE_URL is required for the http ingestion sink")

    if not scraper_credential:
        env_key = f"{scraper_name.upper()}_SCRAPER_CREDENTIAL"
        raise ValueError(f"{env_key} is required in .env when using the http ingestion sink")

    return ApiClientConfig(
        base_url=base_url,
        credential=scraper_credential,
        timeout=settings.http_timeout,
        retries=settings.http_retries,
        validator=settings.contract_validator(),
        max_response_bytes=settings.auctra_api_max_response_bytes,
        diagnostic_max_bytes=settings.http_diagnostic_max_bytes,
    )

# Build the sink selected by INGESTION_SINK (local JSON files or the API).
def create_batch_sink(
    settings: Settings,
    *,
    client_run_id: str,
    scraper_name: str,
    run_start: RunStartSpec,
    scraper_credential: str | None,
    batch_output_dir: Path | None = None,
) -> BatchSink:

    if settings.ingestion_sink == "http":
        return HttpBatchSink.start_run(
            api_client_config(
                settings,
                scraper_name=scraper_name,
                scraper_credential=scraper_credential,
            ),
            build_run_start_request(
                client_run_id=client_run_id,
                mode=run_start.mode,
                scope=run_start.scope,
                started_at=run_start.started_at,
                scraper_version=run_start.scraper_version,
            ),
            idempotency_key=client_run_id,
        )

    return LocalJsonBatchSink(
        batch_output_dir or Path(settings.ingestion_batch_output_dir),
        client_run_id=client_run_id,
        validator=settings.contract_validator(),
    )
