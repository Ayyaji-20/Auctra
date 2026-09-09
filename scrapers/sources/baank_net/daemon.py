"""BaankNet wiring for the shared daemon loop. Source-specific glue only."""

from __future__ import annotations

from datetime import datetime
from typing import Callable

from config.settings import Settings
from scrapers.base.daemon import (
    DaemonState,
    ShutdownController,
    poll_runtime_config,
    resolve_daemon_state,
    run_daemon_loop,
    utc_now,
)
from scrapers.base.daemon_config import DaemonConfig
from scrapers.base.exceptions import CrawlPausedError
from scrapers.base.runtime_config import (
    HttpRuntimeConfigClient,
    RuntimeConfigClient,
    ScraperRuntimeConfig,
)
from scrapers.crawl.run_summary import format_run_summary_line
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper
from scrapers.sources.baank_net.checkpoint_policy import (
    log_run_resume_plan,
    plan_run_resume,
)
from utils.logger import get_logger

LOGGER_NAME = "baank_net.daemon"
SCRAPER_NAME = "baank_net"


def resolve_wait_state(
    runtime: ScraperRuntimeConfig | None,
    *,
    now: datetime,
) -> DaemonState | None:
    """Return a wait state, or None when the daemon may start or resume a crawl."""
    state = resolve_daemon_state(runtime, now=now, shutdown=ShutdownController())
    return None if state is DaemonState.RUN_CRAWL else state


def build_should_continue(
    config_client: RuntimeConfigClient,
    *,
    shutdown: ShutdownController | None = None,
) -> Callable[[], bool]:
    """Per-page policy check handed to the scraper so it can pause mid-crawl.

    An unreachable or unparseable control plane must not kill an in-flight
    crawl: the checkpoint is already durable, so we keep going and re-check
    on the next page.
    """
    logger = get_logger(LOGGER_NAME)

    def should_continue() -> bool:
        if shutdown is not None and shutdown.requested:
            raise CrawlPausedError("Crawl interrupted by shutdown signal")
        runtime = poll_runtime_config(config_client, logger=logger)
        if runtime is None:
            logger.warning(
                "Runtime config unavailable mid-crawl; continuing to next page"
            )
            return True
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
    shutdown: ShutdownController | None = None,
) -> None:
    """Execute exactly one crawl, fresh or resumed, and log its outcome."""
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
    if scraper.last_run_summary is not None:
        logger.info(
            "Crawl finished: %s",
            format_run_summary_line(scraper.last_run_summary),
        )
    elif discovery is not None:
        logger.info(
            "Crawl finished: %d auctions, pages=%d state=%s complete=%s",
            len(auctions),
            discovery.pages_visited,
            discovery.run_state,
            discovery.is_complete,
        )


def build_run_crawl(
    settings: Settings,
    source_config: BaankNetConfig,
    *,
    config_client: RuntimeConfigClient,
    daemon_config: DaemonConfig,
    shutdown: ShutdownController,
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
        run_one_crawl(
            settings,
            source_config,
            config_client=config_client,
            resume_client_run_id=plan.client_run_id,
            shutdown=shutdown,
        )

    return run_crawl


def run_daemon(
    settings: Settings,
    source_config: BaankNetConfig,
    *,
    daemon_config: DaemonConfig | None = None,
    config_client: RuntimeConfigClient | None = None,
    shutdown: ShutdownController | None = None,
    now_fn: Callable[[], datetime] | None = None,
    sleep_fn: Callable[[float], None] | None = None,
) -> None:
    resolved_config = daemon_config or DaemonConfig.from_settings(settings)
    client = config_client or HttpRuntimeConfigClient.from_settings(
        settings,
        scraper_name=SCRAPER_NAME,
    )
    resolved_shutdown = shutdown or ShutdownController()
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
    )
