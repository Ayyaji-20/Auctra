"""Tests for run preflight validation."""

from __future__ import annotations

import pytest

from config.settings import Settings
from scrapers.sources.baank_net.config import BaankNetConfig
from scrapers.sources.baank_net.run_preflight import PreflightError, validate_run_preflight


def test_preflight_allows_local_sink_without_api_credentials():
    validate_run_preflight(
        Settings(ingestion_sink="local", _env_file=None),
        BaankNetConfig(max_pages=None),
    )


def test_preflight_requires_api_url_for_http_sink():
    with pytest.raises(PreflightError, match="AUCTRA_API_BASE_URL"):
        validate_run_preflight(
            Settings(ingestion_sink="http", _env_file=None),
            BaankNetConfig(max_pages=None),
        )


def test_preflight_requires_credential_for_http_sink():
    with pytest.raises(PreflightError, match="BAANK_NET_SCRAPER_CREDENTIAL"):
        validate_run_preflight(
            Settings(
                ingestion_sink="http",
                auctra_api_base_url="https://api.example.com",
                _env_file=None,
            ),
            BaankNetConfig(max_pages=None),
        )


def test_preflight_rejects_targeted_run_with_page_cap():
    with pytest.raises(PreflightError, match="TARGETED"):
        validate_run_preflight(
            Settings(ingestion_run_mode="TARGETED", _env_file=None),
            BaankNetConfig(max_pages=1),
        )


def test_preflight_allows_development_run_with_page_cap():
    validate_run_preflight(
        Settings(ingestion_run_mode="DEVELOPMENT", _env_file=None),
        BaankNetConfig(max_pages=1),
    )
