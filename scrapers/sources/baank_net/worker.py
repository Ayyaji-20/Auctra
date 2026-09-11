"""Long-running BaankNet SQS consumer."""

from __future__ import annotations

from config.settings import Settings
from scrapers.base.exceptions import ScrapeError
from scrapers.crawl.run_metrics import RunMetrics, record_queue_heartbeat_failure
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper
from scrapers.sources.baank_net.run_preflight import PreflightError, validate_run_preflight
from scrapers.workqueue.processor import (
    dead_letter_poison_message,
    dead_letter_received_message,
)
from scrapers.workers.session import WorkerRunSession, WorkerSessionRegistry
from scrapers.workqueue.base import PropertyWorkQueue
from scrapers.workqueue.factory import create_property_work_queue
from scrapers.workqueue.heartbeat import VisibilityHeartbeat
from scrapers.workqueue.models import ReceivedWorkItem
from scrapers.workqueue.shutdown import ShutdownSignal
from scrapers.workers.loop import PropertyWorkerLoop
from utils.logger import get_logger

LOGGER_NAME = "baank_net.worker"


def run_worker(
    settings: Settings,
    source_config: BaankNetConfig,
) -> None:
    """Poll SQS continuously and process BaankNet property work items."""
    logger = get_logger(LOGGER_NAME)
    try:
        validate_run_preflight(settings, source_config)
    except PreflightError as exc:
        raise ScrapeError(str(exc)) from exc

    logger.info(
        "Worker SQS config queue=%s visibility=%ss heartbeat=%ss wait=%ss maxMessages=%s",
        source_config.sqs_queue_name,
        settings.sqs_visibility_timeout_seconds,
        settings.sqs_heartbeat_interval_seconds,
        settings.sqs_wait_time_seconds,
        settings.sqs_max_messages_per_receive,
    )
    _run_worker_loop(settings, source_config, logger)


def _run_worker_loop(
    settings: Settings,
    source_config: BaankNetConfig,
    logger,
) -> None:
    queue = create_property_work_queue(settings, queue_name=source_config.sqs_queue_name)
    shutdown = ShutdownSignal()
    shutdown.install_handlers()
    scraper = BaankNetScraper(settings, source_config=source_config)
    poison_metrics = RunMetrics()

    def open_session(client_run_id: str) -> WorkerRunSession:
        return scraper.open_worker_session(
            client_run_id,
            queue=queue,
            shutdown=shutdown,
        )

    registry = WorkerSessionRegistry(
        open_session=open_session,
        logger=logger,
        shutdown=shutdown,
    )
    worker_metrics = RunMetrics()
    heartbeat = VisibilityHeartbeat(
        queue,
        interval_seconds=settings.sqs_heartbeat_interval_seconds,
        visibility_seconds=settings.sqs_visibility_timeout_seconds,
        on_failure=lambda: record_queue_heartbeat_failure(worker_metrics),
        on_sustained_failure=shutdown.request,
    )
    heartbeat.start()

    def handle_batch(received: list[ReceivedWorkItem]) -> None:
        _dispatch_batch(
            received,
            queue=queue,
            registry=registry,
            heartbeat=heartbeat,
            logger=logger,
            poison_metrics=poison_metrics,
        )

    def on_idle() -> None:
        registry.on_idle(
            queue_pending=queue.pending_count(),
            queue_in_flight=queue.not_visible_count(),
        )

    loop = PropertyWorkerLoop(
        queue=queue,
        handle_batch=handle_batch,
        shutdown=shutdown,
        logger=logger,
        max_messages=settings.sqs_max_messages_per_receive,
        idle_hook=on_idle,
    )
    try:
        loop.run_forever()
    finally:
        heartbeat.stop()
        _drain_sessions_on_shutdown(registry, queue, logger)


def _drain_sessions_on_shutdown(
    registry: WorkerSessionRegistry,
    queue: PropertyWorkQueue,
    logger,
) -> None:
    """Flush leftover batches on exit, then always release leases."""
    for session in registry.all_sessions():
        try:
            session.flush_pending_batches()
            session.try_report_run_complete(
                queue_pending=queue.pending_count(),
                queue_in_flight=queue.not_visible_count(),
            )
        except Exception:
            logger.exception(
                "Shutdown flush/run-complete failed clientRunId=%s",
                session.client_run_id,
            )
        finally:
            session.processor.abandon_pending_leases()


def _dispatch_batch(
    received: list[ReceivedWorkItem],
    *,
    queue: PropertyWorkQueue,
    registry: WorkerSessionRegistry,
    heartbeat: VisibilityHeartbeat,
    logger,
    poison_metrics: RunMetrics,
) -> None:
    for item in received:
        if item.item is None:
            dead_letter_poison_message(
                queue,
                item,
                heartbeat=heartbeat,
                logger=logger,
                metrics=poison_metrics,
            )
            continue
        try:
            session = registry.session_for(item.item.client_run_id)
        except ScrapeError as exc:
            dead_letter_received_message(
                queue,
                item,
                heartbeat=heartbeat,
                logger=logger,
                metrics=poison_metrics,
                reason="NO_CHECKPOINT",
                error_code="PERMANENT",
                error_message=str(exc),
            )
            continue
        session.process_received(item, heartbeat=heartbeat)
