"""Tests for the BAANKNET daemon wiring."""

from __future__ import annotations

from datetime import datetime, timezone
from unittest.mock import MagicMock, patch

import pytest

from scrapers.base.daemon import ShutdownController, sleep_polling_interval
from scrapers.base.daemon_config import DaemonConfig
from scrapers.base.exceptions import CrawlPausedError
from scrapers.base.runtime_config import ScraperRuntimeConfig
from scrapers.sources.baank_net.config import BaankNetConfig
from scrapers.sources.baank_net.checkpoint_policy import RunResumePlan
from scrapers.sources.baank_net.daemon import (
    build_should_continue,
    resolve_wait_state,
    run_daemon,
    run_one_crawl,
)
from tests.scrapers.sources.baank_net.helpers import make_settings


def _runtime(
    *,
    status: str = "ACTIVE",
    next_run_at: datetime | None = None,
) -> ScraperRuntimeConfig:
    return ScraperRuntimeConfig(
        status=status,
        next_run_at=next_run_at,
        schedule_interval_seconds=86400,
    )


def test_resolve_wait_state_inactive():
    now = datetime(2026, 9, 3, 18, 0, tzinfo=timezone.utc)
    assert resolve_wait_state(_runtime(status="DISABLED"), now=now) is not None


def test_resolve_wait_state_before_schedule():
    now = datetime(2026, 9, 3, 18, 15, tzinfo=timezone.utc)
    next_run = datetime(2026, 9, 3, 19, 0, tzinfo=timezone.utc)
    assert resolve_wait_state(_runtime(next_run_at=next_run), now=now) is not None


def test_resolve_wait_state_ready():
    now = datetime(2026, 9, 3, 19, 1, tzinfo=timezone.utc)
    next_run = datetime(2026, 9, 3, 19, 0, tzinfo=timezone.utc)
    assert resolve_wait_state(_runtime(next_run_at=next_run), now=now) is None


def test_resolve_wait_state_waits_when_next_run_at_is_null():
    now = datetime(2026, 9, 3, 19, 1, tzinfo=timezone.utc)
    assert resolve_wait_state(_runtime(next_run_at=None), now=now) is not None


def test_resolve_wait_state_waits_when_config_unavailable():
    now = datetime(2026, 9, 3, 19, 1, tzinfo=timezone.utc)
    assert resolve_wait_state(None, now=now) is not None


def test_sleep_polling_interval_honors_shutdown():
    shutdown = ShutdownController()
    shutdown.requested = True
    sleep_fn = MagicMock()
    sleep_polling_interval(300, shutdown, sleep_fn=sleep_fn)
    sleep_fn.assert_not_called()


@patch("scrapers.sources.baank_net.daemon.run_one_crawl")
@patch(
    "scrapers.sources.baank_net.daemon.plan_run_resume",
    return_value=RunResumePlan(client_run_id=None),
)
def test_run_daemon_starts_crawl_when_ready(mock_plan, mock_run):
    client = MagicMock()
    due_at = datetime(2026, 9, 3, 19, 0, tzinfo=timezone.utc)
    client.fetch.return_value = _runtime(next_run_at=due_at)
    shutdown = ShutdownController()
    mock_run.side_effect = lambda *_a, **_kw: setattr(shutdown, "requested", True)

    run_daemon(
        make_settings(ingestion_sink="http"),
        BaankNetConfig(),
        daemon_config=DaemonConfig(polling_interval_seconds=1),
        config_client=client,
        shutdown=shutdown,
        now_fn=lambda: due_at,
        sleep_fn=lambda _s: None,
    )

    mock_run.assert_called_once()


@patch("scrapers.sources.baank_net.daemon.run_one_crawl")
@patch("scrapers.sources.baank_net.daemon.build_run_crawl")
def test_run_daemon_waits_when_inactive(mock_build, mock_run):
    client = MagicMock()
    client.fetch.return_value = _runtime(status="DISABLED")
    shutdown = ShutdownController()
    mock_build.return_value = MagicMock()

    def stop_after_sleep(*_args, **_kwargs):
        shutdown.requested = True

    run_daemon(
        make_settings(ingestion_sink="http"),
        BaankNetConfig(),
        daemon_config=DaemonConfig(polling_interval_seconds=1),
        config_client=client,
        shutdown=shutdown,
        now_fn=lambda: datetime(2026, 9, 3, 18, 0, tzinfo=timezone.utc),
        sleep_fn=stop_after_sleep,
    )

    mock_run.assert_not_called()


@patch("scrapers.sources.baank_net.daemon.run_one_crawl")
@patch("scrapers.sources.baank_net.daemon.build_run_crawl")
def test_run_daemon_waits_when_config_fetch_fails(mock_build, mock_run):
    client = MagicMock()
    client.fetch.side_effect = RuntimeError("control plane down")
    shutdown = ShutdownController()
    mock_build.return_value = MagicMock()

    def stop_after_sleep(*_args, **_kwargs):
        shutdown.requested = True

    run_daemon(
        make_settings(ingestion_sink="http"),
        BaankNetConfig(),
        daemon_config=DaemonConfig(polling_interval_seconds=1),
        config_client=client,
        shutdown=shutdown,
        now_fn=lambda: datetime(2026, 9, 3, 19, 0, tzinfo=timezone.utc),
        sleep_fn=stop_after_sleep,
    )

    mock_run.assert_not_called()


def test_should_continue_follows_active_status():
    client = MagicMock()
    client.fetch.return_value = _runtime()
    assert build_should_continue(client)() is True

    client.fetch.return_value = _runtime(status="DISABLED")
    assert build_should_continue(client)() is False


def test_should_continue_keeps_crawling_when_config_unavailable():
    client = MagicMock()
    client.fetch.side_effect = ValueError("unparseable /me payload")
    assert build_should_continue(client)() is True


@patch("scrapers.sources.baank_net.daemon.BaankNetScraper")
def test_run_one_crawl_raises_pause_from_scraper(mock_scraper_cls):
    scraper = MagicMock()
    scraper.enumerate_inventory.side_effect = CrawlPausedError("paused")
    mock_scraper_cls.return_value = scraper
    client = MagicMock()
    client.fetch.return_value = _runtime()

    with pytest.raises(CrawlPausedError):
        run_one_crawl(
            make_settings(),
            BaankNetConfig(),
            config_client=client,
            resume_client_run_id=None,
        )

    scraper.enumerate_inventory.assert_called_once()
