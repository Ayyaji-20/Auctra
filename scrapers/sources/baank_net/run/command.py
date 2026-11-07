"""One-shot BAANKNET run: preflight, crawl, and exit codes."""

from __future__ import annotations

import logging
from collections.abc import Callable
from datetime import datetime, timezone
from typing import Protocol

from config.settings import Settings
from scrapers.sources.baank_net.daemon_loop import ShutdownController
from scrapers.sources.baank_net.daemon_config import DaemonConfig
from scrapers.base.exceptions import CrawlPausedError, ScrapeError
from services.auctra_api.runtime_config import (
    HttpRuntimeConfigClient,
    RuntimeConfigClient,
    ScraperRuntimeConfig,
    log_runtime_policy,
)
from scrapers.sources.baank_net.handoff import HandoffError
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper, load_baank_net_config
from scrapers.base import exit_codes as codes
from scrapers.sources.baank_net.checkpoint_policy import (
    log_run_resume_plan,
    plan_run_resume,
)
from scrapers.sources.baank_net.daemon import build_should_continue
from scrapers.sources.baank_net.run.outcome import resolve_exit_code
from scrapers.sources.baank_net.run.policy import RunStartDecision, evaluate_run_start
from scrapers.sources.baank_net.run.preflight import PreflightError, validate_run_preflight
from services.auctra_api.errors import AuctraApiError
from utils.logger import get_logger

LOGGER_NAME = "baank_net.run"
SCRAPER_NAME = "baank_net"


class RuntimePolicyLoader(Protocol):
    def load(self) -> ScraperRuntimeConfig: ...


class HttpRuntimePolicyLoader:
    def __init__(self, settings: Settings) -> None:
        self._client = HttpRuntimeConfigClient.from_settings(
            settings,
            scraper_name=SCRAPER_NAME,
        )

    def load(self) -> ScraperRuntimeConfig:
        return self._client.fetch()


def _settings_with_resume(
    settings: Settings,
    resume_client_run_id: str | None,
) -> Settings:
    if not resume_client_run_id:
        return settings
    return settings.model_copy(
        update={"ingestion_resume_client_run_id": resume_client_run_id}
    )


def load_runtime_policy(
    settings: Settings,
    *,
    loader: RuntimePolicyLoader | None = None,
) -> ScraperRuntimeConfig:
    if settings.ingestion_sink != "http":
        raise PreflightError("Runtime policy check requires HTTP ingestion sink")
    try:
        source = loader or HttpRuntimePolicyLoader(settings)
        return source.load()
    except ValueError as exc:
        raise PreflightError(str(exc)) from exc
    except AuctraApiError as exc:
        raise PreflightError(f"Cannot fetch runtime config: {exc}") from exc


def _build_page_policy_check(
    settings: Settings,
    config_client: RuntimeConfigClient | None,
) -> Callable[[], bool] | None:
    if settings.ingestion_sink != "http":
        return None
    client = config_client or HttpRuntimeConfigClient.from_settings(
        settings,
        scraper_name=SCRAPER_NAME,
    )
    return build_should_continue(client)


def _build_should_continue(
    shutdown: ShutdownController,
    page_policy_check: Callable[[], bool] | None,
) -> Callable[[], bool]:
    """Stop at page boundaries on policy change or termination signals."""

    def should_continue() -> bool:
        if shutdown.requested:
            raise CrawlPausedError("Run interrupted by termination signal")
        if page_policy_check is not None and not page_policy_check():
            raise CrawlPausedError(
                "Scraper disabled by runtime policy after page checkpoint"
            )
        return True

    return should_continue


def _log_discovery_outcome(
    logger: logging.Logger,
    scraper: BaankNetScraper,
    auction_count: int,
) -> None:
    discovery = scraper.last_discovery
    checkpoint = scraper.last_checkpoint
    client_run_id = (
        checkpoint.client_run_id if checkpoint is not None else scraper._active_client_run_id
    )
    if discovery is None:
        logger.info(
            "Done: %d properties clientRunId=%s",
            auction_count,
            client_run_id,
        )
        return
    logger.info(
        "Done: %d auctions from %d pages discovered=%s (%s, isComplete=%s, "
        "duplicatesSkipped=%d, %.3fs) clientRunId=%s nextPage=%s",
        auction_count,
        discovery.pages_visited,
        discovery.discovered_count,
        discovery.run_state,
        discovery.is_complete,
        discovery.duplicates_skipped,
        discovery.duration_seconds,
        client_run_id,
        checkpoint.next_page if checkpoint is not None else None,
    )


def _log_handoff_failure(logger: logging.Logger, exc: HandoffError) -> None:
    failure = exc.failure
    logger.error(
        "Batch handoff failed: clientRunId=%s crawlRunId=%s page=%s "
        "batchId=%s sequence=%s attempts=%s/%s code=%s requestId=%s",
        failure.client_run_id,
        failure.crawl_run_id or "local",
        failure.page,
        failure.batch_id,
        failure.sequence,
        failure.attempt,
        failure.max_attempts,
        failure.error_code,
        failure.request_id or "-",
    )


def _log_interrupt(logger: logging.Logger, scraper: BaankNetScraper) -> None:
    checkpoint = scraper.last_checkpoint
    if checkpoint is None:
        logger.warning("Run interrupted")
        return
    logger.warning(
        "Run interrupted; checkpoint preserved for clientRunId=%s at nextPage=%s "
        "(lastBatchSequence=%s)",
        checkpoint.client_run_id,
        checkpoint.next_page,
        checkpoint.last_accepted_batch_sequence,
    )


def _log_skipped(logger: logging.Logger, decision: RunStartDecision) -> None:
    logger.info(
        "Run skipped (%s): %s",
        codes.DESCRIPTIONS[codes.SKIPPED],
        decision.reason or "policy",
    )


def run_to_completion(
    *,
    resume_client_run_id: str | None = None,
    settings: Settings | None = None,
    source_config: BaankNetConfig | None = None,
    daemon_config: DaemonConfig | None = None,
    now: datetime | None = None,
    config_client: RuntimeConfigClient | None = None,
    runtime_loader: RuntimePolicyLoader | None = None,
    shutdown: ShutdownController | None = None,
) -> int:
    """Execute one configured BAANKNET crawl and return a documented exit code."""
    logger = get_logger(LOGGER_NAME)
    app_settings = settings or Settings()
    config = source_config or load_baank_net_config(app_settings)
    resolved_daemon_config = daemon_config or DaemonConfig.from_settings(app_settings)
    controller = shutdown or ShutdownController()
    controller.install_handlers()

    try:
        validate_run_preflight(app_settings, config)
    except PreflightError as exc:
        logger.error("Run preflight failed: %s", exc)
        return codes.CONFIG_FAILURE

    scope_probe = BaankNetScraper(app_settings, source_config=config)
    resume_plan = plan_run_resume(
        scope_probe.checkpoint_dir,
        crawl_scope=scope_probe.crawl_scope(),
        max_age_hours=resolved_daemon_config.checkpoint_max_age_hours,
        explicit_resume_id=resume_client_run_id,
    )
    log_run_resume_plan(
        logger,
        resume_plan,
        max_age_hours=resolved_daemon_config.checkpoint_max_age_hours,
    )
    resume_id = resume_plan.client_run_id

    if app_settings.ingestion_sink == "http":
        runtime = load_runtime_policy(app_settings, loader=runtime_loader)
        decision = evaluate_run_start(
            runtime,
            now=now or datetime.now(timezone.utc),
        )
        if not decision.should_crawl:
            _log_skipped(logger, decision)
            return decision.exit_code
        log_runtime_policy(logger, runtime)

    run_settings = _settings_with_resume(app_settings, resume_id)
    scraper = BaankNetScraper(run_settings, source_config=config)
    scraper.rate_limit_should_stop = lambda: controller.requested
    page_policy = _build_page_policy_check(app_settings, config_client)
    should_continue = _build_should_continue(controller, page_policy)

    try:
        auctions = scraper.scrape(should_continue=should_continue)
    except HandoffError as exc:
        _log_handoff_failure(logger, exc)
        return codes.RUNTIME_FAILURE
    except CrawlPausedError:
        _log_interrupt(logger, scraper)
        return resolve_exit_code(scraper, interrupted=controller.requested)
    except ScrapeError:
        logger.exception("BaankNet scrape failed")
        return codes.RUNTIME_FAILURE
    except KeyboardInterrupt:
        controller.requested = True
        _log_interrupt(logger, scraper)
        return codes.INTERRUPTED

    _log_discovery_outcome(logger, scraper, len(auctions))
    exit_code = resolve_exit_code(scraper)
    discovery = scraper.last_discovery
    batch = scraper.last_batch_run
    checkpoint = scraper.last_checkpoint
    client_run_id = (
        batch.client_run_id
        if batch is not None
        else checkpoint.client_run_id if checkpoint is not None else None
    )
    logger.info(
        "Run finished exit=%d (%s); clientRunId=%s pages=%s discovered=%s "
        "submitted=%s state=%s",
        exit_code,
        codes.DESCRIPTIONS.get(exit_code, "unknown"),
        client_run_id,
        discovery.pages_visited if discovery is not None else None,
        discovery.discovered_count if discovery is not None else None,
        batch.submitted_record_count if batch is not None else None,
        discovery.run_state if discovery is not None else None,
    )
    return exit_code
