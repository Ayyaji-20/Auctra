"""Shared helpers for opt-in integration tests."""

from __future__ import annotations

import os

from services.auctra_api import ApiClientConfig, IngestionService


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
