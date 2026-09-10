"""Tests for the scheduled run-to-completion command."""

from __future__ import annotations

from datetime import datetime, timezone
from unittest.mock import MagicMock, patch

import pytest

from config.settings import Settings
from scrapers.base.runtime_config import ScraperRuntimeConfig
from scrapers.sources.baank_net import BaankNetConfig, exit_codes as codes
from scrapers.sources.baank_net.checkpoint_policy import RunResumePlan
from scrapers.sources.baank_net.run_command import run_to_completion
from tests.scrapers.sources.baank_net.helpers import make_settings, make_source_config


def _runtime(**kwargs) -> ScraperRuntimeConfig:
    defaults = dict(
        status="ACTIVE",
        next_run_at=None,
        schedule_interval_seconds=86400,
    )
    defaults.update(kwargs)
    return ScraperRuntimeConfig(**defaults)


class _FakeLoader:
    def __init__(self, runtime: ScraperRuntimeConfig) -> None:
        self._runtime = runtime

    def load(self) -> ScraperRuntimeConfig:
        return self._runtime


@patch("scrapers.sources.baank_net.run_command.BaankNetScraper")
def test_run_to_completion_returns_success(mock_scraper_cls):
    scraper = MagicMock()
    scraper.scrape.return_value = []
    scraper.last_discovery = None
    scraper.last_batch_run = None
    mock_scraper_cls.return_value = scraper

    exit_code = run_to_completion(
        settings=make_settings(ingestion_sink="local", ingestion_run_mode="DEVELOPMENT"),
        source_config=make_source_config(max_pages=1),
    )

    assert exit_code == codes.SUCCESS
    scraper.scrape.assert_called_once()


@patch("scrapers.sources.baank_net.run_command.BaankNetScraper")
def test_run_to_completion_skips_when_disabled(mock_scraper_cls):
    exit_code = run_to_completion(
        settings=make_settings(
            ingestion_sink="http",
            auctra_api_base_url="https://api.example.com",
            baank_net_scraper_credential="secret",
        ),
        source_config=make_source_config(),
        runtime_loader=_FakeLoader(_runtime(status="DISABLED")),
    )

    assert exit_code == codes.SKIPPED
    mock_scraper_cls.return_value.scrape.assert_not_called()


def test_run_to_completion_preflight_fails_before_scraper():
    with patch("scrapers.sources.baank_net.run_command.BaankNetScraper") as mock_scraper_cls:
        exit_code = run_to_completion(
            settings=make_settings(ingestion_run_mode="TARGETED"),
            source_config=make_source_config(max_pages=1),
        )
    assert exit_code == codes.CONFIG_FAILURE
    mock_scraper_cls.assert_not_called()


@patch(
    "scrapers.sources.baank_net.run_command.plan_run_resume",
    return_value=RunResumePlan(client_run_id="run-1", auto_resumed=True),
)
@patch("scrapers.sources.baank_net.run_command.BaankNetScraper")
def test_run_to_completion_auto_resumes_checkpoint(mock_scraper_cls, mock_plan):
    scraper = MagicMock()
    scraper.scrape.return_value = []
    scraper.last_discovery = None
    scraper.last_batch_run = None
    mock_scraper_cls.return_value = scraper

    settings = make_settings(ingestion_sink="local")
    run_to_completion(settings=settings, source_config=make_source_config())

    mock_plan.assert_called_once()
    passed_settings = mock_scraper_cls.call_args_list[-1][0][0]
    assert passed_settings.ingestion_resume_client_run_id == "run-1"


@patch("scrapers.sources.baank_net.run_command.plan_run_resume")
@patch("scrapers.sources.baank_net.run_command.BaankNetScraper")
def test_run_to_completion_prefers_explicit_resume_id(mock_scraper_cls, mock_plan):
    mock_plan.return_value = RunResumePlan(
        client_run_id="00000000-0000-4000-8000-000000000099",
        explicit_resume=True,
    )
    scraper = MagicMock()
    scraper.scrape.return_value = []
    scraper.last_discovery = None
    scraper.last_batch_run = None
    mock_scraper_cls.return_value = scraper

    explicit = "00000000-0000-4000-8000-000000000099"
    run_to_completion(
        resume_client_run_id=explicit,
        settings=make_settings(ingestion_sink="local"),
        source_config=make_source_config(),
    )

    mock_plan.assert_called_once()
    assert mock_plan.call_args.kwargs["explicit_resume_id"] == explicit


@patch("scrapers.sources.baank_net.run_command.BaankNetScraper")
def test_run_to_completion_skips_when_next_run_at_is_null(mock_scraper_cls):
    exit_code = run_to_completion(
        settings=make_settings(
            ingestion_sink="http",
            auctra_api_base_url="https://api.example.com",
            baank_net_scraper_credential="secret",
        ),
        source_config=make_source_config(),
        runtime_loader=_FakeLoader(_runtime(next_run_at=None)),
    )

    assert exit_code == codes.SKIPPED
    mock_scraper_cls.return_value.scrape.assert_not_called()


@patch("scrapers.sources.baank_net.run_command.BaankNetScraper")
def test_run_to_completion_skips_before_next_run_at(mock_scraper_cls):
    exit_code = run_to_completion(
        settings=make_settings(
            ingestion_sink="http",
            auctra_api_base_url="https://api.example.com",
            baank_net_scraper_credential="secret",
        ),
        source_config=make_source_config(),
        runtime_loader=_FakeLoader(
            _runtime(
                next_run_at=datetime(2026, 9, 5, 18, 0, tzinfo=timezone.utc),
            )
        ),
        now=datetime(2026, 9, 5, 12, 0, tzinfo=timezone.utc),
    )

    assert exit_code == codes.SKIPPED
    mock_scraper_cls.return_value.scrape.assert_not_called()
