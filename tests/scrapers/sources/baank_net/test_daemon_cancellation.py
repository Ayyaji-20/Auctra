from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import MagicMock

import pytest

from config.settings import Settings
from ingestion.v1.constants import CONTRACT_VERSION
from scrapers.sources.baank_net.daemon_loop import (
    DaemonContext,
    DaemonState,
    ShutdownController,
    dispatch_daemon_state,
    run_daemon_loop,
)
from scrapers.sources.baank_net.daemon_config import DaemonConfig
from scrapers.base.exceptions import CrawlCancelledError
from services.auctra_api.runtime_config import ScraperRuntimeConfig
from scrapers.sources.baank_net.checkpoint import CrawlCheckpoint
from scrapers.sources.baank_net.checkpoint_store import LocalFileCheckpointStore
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper
from scrapers.sources.baank_net.checkpoint_policy import plan_run_resume
from scrapers.sources.baank_net.daemon import build_cancellation_coordinator

NOW = datetime(2026, 10, 12, 12, 0, 0, tzinfo=timezone.utc)
SCOPE = {"cityId": 3974, "bankId": 11}


def test_daemon_loop_executes_maintenance_callback_before_polling():
    call_order: list[str] = []

    def mock_maintenance():
        call_order.append("maintenance")

    mock_client = MagicMock()

    def mock_fetch():
        call_order.append("fetch")
        return ScraperRuntimeConfig(status="DISABLED")

    mock_client.fetch.side_effect = mock_fetch

    shutdown = ShutdownController()
    # Request shutdown after first maintenance
    def stop_sleep(_seconds):
        shutdown.requested = True

    run_daemon_loop(
        daemon_config=DaemonConfig(polling_interval_seconds=1),
        config_client=mock_client,
        run_crawl=MagicMock(),
        logger_name="test.daemon",
        shutdown=shutdown,
        sleep_fn=stop_sleep,
        maintenance_callback=mock_maintenance,
    )

    assert call_order == ["maintenance", "fetch"]


def test_daemon_loop_survives_maintenance_callback_error():
    call_order: list[str] = []

    def failing_maintenance():
        call_order.append("maintenance_failed")
        raise RuntimeError("Disk error during maintenance")

    mock_client = MagicMock()

    def mock_fetch():
        call_order.append("fetch")
        return ScraperRuntimeConfig(status="DISABLED")

    mock_client.fetch.side_effect = mock_fetch

    shutdown = ShutdownController()
    def stop_sleep(_seconds):
        shutdown.requested = True

    run_daemon_loop(
        daemon_config=DaemonConfig(polling_interval_seconds=1),
        config_client=mock_client,
        run_crawl=MagicMock(),
        logger_name="test.daemon",
        shutdown=shutdown,
        sleep_fn=stop_sleep,
        maintenance_callback=failing_maintenance,
    )

    # Loop continues despite maintenance error
    assert call_order == ["maintenance_failed", "fetch"]


def test_dispatch_daemon_state_handles_crawl_cancelled_error():
    shutdown = ShutdownController()
    ctx = DaemonContext(
        config=DaemonConfig(polling_interval_seconds=1),
        run_crawl=MagicMock(side_effect=CrawlCancelledError("Run expired and cancelled")),
        shutdown=shutdown,
        logger=logging.getLogger("test.daemon"),
        sleep_fn=lambda _s: None,
    )
    runtime = ScraperRuntimeConfig(
        status="ACTIVE",
        next_run_at=NOW,
        schedule_interval_seconds=300,
    )

    # CrawlCancelledError should be caught cleanly and return True (keep daemon loop alive)
    should_continue = dispatch_daemon_state(DaemonState.RUN_CRAWL, ctx, runtime=runtime)
    assert should_continue is True
    assert shutdown.requested is False


def test_plan_run_resume_discards_cancelled_and_cancelling_runs(tmp_path: Path):
    store = LocalFileCheckpointStore(tmp_path)

    # Checkpoint 1: Cancelled
    cancelled_cp = CrawlCheckpoint.new_run(
        client_run_id="run-cancelled",
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
        run_started_at=(NOW - timedelta(hours=30)).isoformat(),
    ).request_cancellation().confirm_backend_cancellation().mark_cancelled()
    store.create(cancelled_cp)

    # Checkpoint 2: Cancelling
    cancelling_cp = CrawlCheckpoint.new_run(
        client_run_id="run-cancelling",
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
        run_started_at=(NOW - timedelta(hours=28)).isoformat(),
    ).request_cancellation()
    store.create(cancelling_cp)

    # Plan run resume should NOT auto-resume cancelled or cancelling runs
    plan = plan_run_resume(
        tmp_path,
        crawl_scope=SCOPE,
        max_age_hours=24,
        now=NOW,
    )

    assert plan.client_run_id is None
    assert plan.auto_resumed is False
    assert plan.awaits_worker is False


def test_build_cancellation_coordinator_wires_checkpoint_store(tmp_path: Path):
    settings = Settings(
        _env_file=None,
        ingestion_checkpoint_dir=str(tmp_path),
        daemon_checkpoint_max_age_hours=24,
    )
    source_config = BaankNetConfig()

    coordinator = build_cancellation_coordinator(
        settings,
        source_config,
        now_fn=lambda: NOW,
    )

    expected_dir = BaankNetScraper(settings, source_config=source_config).checkpoint_dir
    assert coordinator.store.checkpoint_dir == expected_dir
    assert coordinator._max_idle_hours == 24
