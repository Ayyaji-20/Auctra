"""BaankNet wiring for the shared daemon loop. Source-specific glue only."""

from __future__ import annotations

from datetime import datetime
from typing import Callable

from config.settings import Settings
from scrapers.sources.baank_net.daemon_loop import (
    poll_runtime_config,
    run_daemon_loop,
    utc_now,
)
from scrapers.sources.baank_net.daemon_config import DaemonConfig
from scrapers.base.exceptions import CrawlPausedError, ScrapeError
from services.auctra_api.runtime_config import HttpRuntimeConfigClient, RuntimeConfigClient
from scrapers.sources.baank_net.cancellation import RunCancellationCoordinator
from scrapers.sources.baank_net.checkpoint_store import LocalFileCheckpointStore
from scrapers.sinks.factory import api_client_config
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper
from scrapers.sources.baank_net.checkpoint_policy import log_run_resume_plan, plan_run_resume
from scrapers.sources.baank_net.run.preflight import PreflightError, validate_run_preflight
from services.auctra_api import IngestionService
from utils.logger import get_logger
from utils.shutdown import ShutdownFlag

LOGGER_NAME = "baank_net.daemon"
SCRAPER_NAME = "baank_net"


def build_should_continue(
    config_client: RuntimeConfigClient,
    *,
    shutdown: ShutdownFlag | None = None,
) -> Callable[[], bool]:
    # Pause at page boundaries when runtime permission is unavailable.
    logger = get_logger(LOGGER_NAME)

    def should_continue() -> bool:
        if shutdown is not None and shutdown.requested:
            raise CrawlPausedError("Crawl interrupted by shutdown signal")
        runtime = poll_runtime_config(config_client, logger=logger)
        if runtime is None:
            logger.warning(
                "Runtime config unavailable mid-crawl; pausing before next page"
            )
            return False
        return runtime.is_active

    return should_continue


def _run_settings(settings: Settings, resume_client_run_id: str | None) -> Settings:
    if not resume_client_run_id:
        return settings
    return settings.model_copy(
        update={"ingestion_resume_client_run_id": resume_client_run_id}
    )


def run_one_crawl(
    settings: Settings,
    source_config: BaankNetConfig,
    *,
    config_client: RuntimeConfigClient,
    resume_client_run_id: str | None,
    shutdown: ShutdownFlag | None = None,
) -> None:
    # Execute exactly one crawl, fresh or resumed, and log its outcome.
    scraper = BaankNetScraper(
        _run_settings(settings, resume_client_run_id),
        source_config=source_config,
    )
    if shutdown is not None:
        scraper.rate_limit_should_stop = lambda: shutdown.requested
    auctions = scraper.enumerate_inventory(
        should_continue=build_should_continue(
            config_client,
            shutdown=shutdown,
        )
    )

    discovery = scraper.last_discovery
    logger = get_logger(LOGGER_NAME)
    if discovery is not None:
        logger.info(
            "Crawl finished: %d auctions, pages=%d state=%s complete=%s",
            len(auctions),
            discovery.pages_visited,
            discovery.run_state,
            discovery.is_complete,
        )
    else:
        logger.info("Crawl finished: %d auctions", len(auctions))


def build_run_crawl(
    settings: Settings,
    source_config: BaankNetConfig,
    *,
    config_client: RuntimeConfigClient,
    daemon_config: DaemonConfig,
    shutdown: ShutdownFlag,
) -> Callable[[], None]:
    """Adapt one BaankNet crawl into the callback the shared loop expects."""
    scope_probe = BaankNetScraper(settings, source_config=source_config)
    checkpoint_dir = scope_probe.checkpoint_dir
    crawl_scope = scope_probe.crawl_scope()
    logger = get_logger(LOGGER_NAME)

    def run_crawl() -> None:
        plan = plan_run_resume(
            checkpoint_dir,
            crawl_scope=crawl_scope,
            max_age_hours=daemon_config.checkpoint_max_age_hours,
        )
        log_run_resume_plan(
            logger,
            plan,
            max_age_hours=daemon_config.checkpoint_max_age_hours,
        )
        if plan.awaits_worker:
            return
        run_one_crawl(
            settings,
            source_config,
            config_client=config_client,
            resume_client_run_id=plan.client_run_id,
            shutdown=shutdown,
        )

    return run_crawl


def build_cancellation_coordinator(
    settings: Settings,
    source_config: BaankNetConfig,
    *,
    daemon_config: DaemonConfig | None = None,
    now_fn: Callable[[], datetime] | None = None,
) -> RunCancellationCoordinator:
    """Instantiate a cancellation coordinator bound to the scraper's checkpoint store."""
    scope_probe = BaankNetScraper(settings, source_config=source_config)
    checkpoint_dir = scope_probe.checkpoint_dir
    max_idle_hours = (
        daemon_config.checkpoint_max_age_hours
        if daemon_config is not None
        else settings.daemon_checkpoint_max_age_hours
    )
    ingestion_client: IngestionService | None = None
    if settings.ingestion_sink == "http" and settings.auctra_api_base_url:
        cred = getattr(settings, f"{SCRAPER_NAME}_scraper_credential", None)
        if cred:
            try:
                cfg = api_client_config(
                    settings,
                    scraper_name=SCRAPER_NAME,
                    scraper_credential=cred,
                )
                ingestion_client = IngestionService.from_config(cfg)
            except Exception as exc:
                get_logger(LOGGER_NAME).warning(
                    "Could not configure IngestionService for cancellation coordinator: %s",
                    exc,
                )
    return RunCancellationCoordinator(
        LocalFileCheckpointStore(checkpoint_dir),
        ingestion_client=ingestion_client,
        max_idle_hours=max_idle_hours,
        logger=get_logger(f"{LOGGER_NAME}.cancellation"),
        now_fn=now_fn,
    )

# This is the master entry point called when you run python run.py baanknet daemon
def run_daemon(
    settings: Settings,
    source_config: BaankNetConfig,
    *,
    daemon_config: DaemonConfig | None = None,
    config_client: RuntimeConfigClient | None = None,
    shutdown: ShutdownFlag | None = None,
    now_fn: Callable[[], datetime] | None = None,
    sleep_fn: Callable[[float], None] | None = None,
    maintenance_callback: Callable[[], None] | None = None,
    cancellation_coordinator: RunCancellationCoordinator | None = None,
) -> None:
    try:
        # Ensures AWS credentials, SQS queues, and API URLs are valid before starting.
        validate_run_preflight(settings, source_config)
    except PreflightError as exc:
        raise ScrapeError(str(exc)) from exc
    resolved_config = daemon_config or DaemonConfig.from_settings(settings)
    client = config_client or HttpRuntimeConfigClient.from_settings(
        settings,
        scraper_name=SCRAPER_NAME,
    )
    resolved_shutdown = shutdown or ShutdownFlag().install()
    if maintenance_callback is None:
        coordinator = cancellation_coordinator or build_cancellation_coordinator(
            settings,
            source_config,
            daemon_config=resolved_config,
            now_fn=now_fn or utc_now,
        )
        maintenance_callback = coordinator.run_maintenance
    run_daemon_loop(
        daemon_config=resolved_config,
        config_client=client,
        run_crawl=build_run_crawl(
            settings,
            source_config,
            config_client=client,
            daemon_config=resolved_config,
            shutdown=resolved_shutdown,
        ),
        logger_name=LOGGER_NAME,
        shutdown=resolved_shutdown,
        now_fn=now_fn or utc_now,
        sleep_fn=sleep_fn,
        maintenance_callback=maintenance_callback,
    )
