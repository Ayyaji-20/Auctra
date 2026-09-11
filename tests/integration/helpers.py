"""Shared helpers for opt-in integration tests."""

from __future__ import annotations

import json
import os
from pathlib import Path

from services.auctra_api import ApiClientConfig, IngestionService
from scrapers.sources.baank_net.e2e_reconcile import (
    ScraperRunTotals,
    reconcile_with_api,
    totals_from_run_summary_json,
)
from utils.json_types import JsonObject, as_json_object


def integration_env_ready(*, require_e2e: bool = False) -> bool:
    base = os.environ.get("AUCTRA_API_BASE_URL")
    credential = os.environ.get("BAANK_NET_SCRAPER_CREDENTIAL")
    if not base or not credential:
        return False
    if require_e2e and os.environ.get("BAANKNET_E2E") != "1":
        return False
    return True


def build_ingestion_service(*, retries: int = 1) -> IngestionService:
    base_url = os.environ.get("AUCTRA_API_BASE_URL", "")
    credential = os.environ.get("BAANK_NET_SCRAPER_CREDENTIAL", "")
    return IngestionService.from_config(
        ApiClientConfig(base_url=base_url, credential=credential, retries=retries)
    )


def load_run_summary_json(path: Path) -> JsonObject:
    loaded: object = json.loads(path.read_text(encoding="utf-8"))
    payload = as_json_object(loaded)
    if payload is None:
        raise ValueError(f"run summary at {path} is not a JSON object")
    return payload


def reconcile_run_summary_file(
    path: Path,
    *,
    service: IngestionService,
    crawl_run_id: str,
) -> tuple[ScraperRunTotals, object]:
    payload = load_run_summary_json(path)
    scraper_totals = totals_from_run_summary_json(payload)
    api_status = service.get_run(crawl_run_id)
    result = reconcile_with_api(scraper_totals, api_status)
    return scraper_totals, result
