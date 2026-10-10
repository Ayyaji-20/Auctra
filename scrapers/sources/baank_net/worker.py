"""Long-running BaankNet SQS consumer."""

from __future__ import annotations

from config.settings import Settings
from scrapers.base.exceptions import ScrapeError
from scrapers.crawl.run_metrics import RunMetrics, record_queue_heartbeat_failure
from scrapers.base.daemon_config import DaemonConfig
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper
from scrapers.sources.baank_net.checkpoint_policy import list_awaiting_worker_checkpoints
from scrapers.sources.baank_net.run.preflight import PreflightError, validate_run_preflight
from scrapers.workers.processor import (
    dead_letter_poison_message,
    dead_letter_received_message,
)
from scrapers.workers.session import WorkerRunSession, WorkerSessionRegistry
from scrapers.workqueue.backoff import release_delay_seconds
from scrapers.workqueue.base import PropertyWorkQueue
from scrapers.workqueue.factory import create_property_work_queue
from scrapers.workqueue.heartbeat import VisibilityHeartbeat
from scrapers.workqueue.models import ReceivedWorkItem
from scrapers.workers.shutdown import ShutdownSignal
from scrapers.workers.loop import PropertyWorkerLoop
from services.auctra_api.errors import AuctraApiError, RETRYABLE_STATUS_CODES
from utils.logger import get_logger, redact_secrets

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
            settings=settings,
        )

    crawl_scope = scraper.crawl_scope()
    max_age_hours = DaemonConfig.from_settings(settings).checkpoint_max_age_hours

    def recoverable_client_run_ids():
        return [
            checkpoint.client_run_id
            for checkpoint in list_awaiting_worker_checkpoints(
                scraper.checkpoint_dir,
                crawl_scope=crawl_scope,
                max_age_hours=max_age_hours,
            )
        ]

    def on_idle() -> None:
        registry.on_idle(
            queue_pending=queue.pending_count(),
            queue_in_flight=queue.not_visible_count(),
            recoverable_client_run_ids=recoverable_client_run_ids,
        )

    def on_stop() -> None:
        registry.drain_on_shutdown(
            queue_pending=queue.pending_count(),
            queue_in_flight=queue.not_visible_count(),
        )

    def on_receipt(received_item: ReceivedWorkItem) -> None:
        heartbeat.register(received_item.receipt_handle)

    loop = PropertyWorkerLoop(
        queue=queue,
        handle_batch=handle_batch,
        shutdown=shutdown,
        logger=logger,
        max_messages=settings.sqs_max_messages_per_receive,
        idle_hook=on_idle,
        stop_hook=on_stop,
        on_receipt_hook=on_receipt,
    )
    try:
        loop.run_forever()
    finally:
        heartbeat.stop()


def _is_missing_checkpoint_error(exc: BaseException) -> bool:
    message = str(exc).lower()
    return (
        "no checkpoint" in message
        or "cannot attach worker" in message
        or "cannot resume crawl run" in message
    )


def _iter_exception_chain(exc: BaseException) -> list[BaseException]:
    chain: list[BaseException] = []
    seen: set[int] = set()
    current: BaseException | None = exc
    while current is not None and id(current) not in seen:
        chain.append(current)
        seen.add(id(current))
        current = current.__cause__ or current.__context__
    return chain


def _is_retryable_session_start_error(exc: BaseException) -> bool:
    # Typed permanent causes win over the generic sink-open message.
    if _is_missing_checkpoint_error(exc):
        return False

    for err in _iter_exception_chain(exc):
        if _is_missing_checkpoint_error(err):
            return False
        if isinstance(err, ValueError):
            return False
        if isinstance(err, AuctraApiError):
            if getattr(err, "retryable", False):
                return True
            status = getattr(err, "status_code", None)
            if status in RETRYABLE_STATUS_CODES:
                return True
            return False

    message = str(exc).lower()
    return "cannot open ingestion batch sink" in message


def _session_start_failure_reason(exc: BaseException) -> str:
    if _is_missing_checkpoint_error(exc):
        return "NO_CHECKPOINT"
    for err in _iter_exception_chain(exc):
        if _is_missing_checkpoint_error(err):
            return "NO_CHECKPOINT"
    return "SESSION_START_PERMANENT"


def _retry_session_start(
    queue: PropertyWorkQueue,
    received: ReceivedWorkItem,
    *,
    settings: Settings,
    heartbeat: VisibilityHeartbeat,
    logger,
    exc: BaseException,
) -> None:
    delay = release_delay_seconds(
        received.receive_count,
        base_seconds=settings.sqs_base_backoff_seconds,
        max_seconds=settings.sqs_max_backoff_seconds,
    )
    heartbeat.deregister(received.receipt_handle)
    client_run_id = received.item.client_run_id if received.item is not None else None
    logger.warning(
        "Retrying session start clientRunId=%s receiveCount=%s delay=%ss error=%s",
        client_run_id,
        received.receive_count,
        delay,
        redact_secrets(str(exc)),
    )
    queue.release(received.receipt_handle, delay_seconds=delay)


def _dispatch_batch(
    received: list[ReceivedWorkItem],
    *,
    queue: PropertyWorkQueue,
    registry: WorkerSessionRegistry,
    heartbeat: VisibilityHeartbeat,
    logger,
    poison_metrics: RunMetrics,
    settings: Settings,
) -> None:
    for index, item in enumerate(received):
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
            if _is_retryable_session_start_error(exc):
                _retry_session_start(
                    queue,
                    item,
                    settings=settings,
                    heartbeat=heartbeat,
                    logger=logger,
                    exc=exc,
                )
                continue
            dead_letter_received_message(
                queue,
                item,
                heartbeat=heartbeat,
                logger=logger,
                metrics=poison_metrics,
                reason=_session_start_failure_reason(exc),
                error_code="PERMANENT",
                error_message=str(exc),
            )
            continue
        
        try:
            session.process_received(item, heartbeat=heartbeat)
        except BaseException:
            for remaining in received[index + 1 :]:
                heartbeat.deregister(remaining.receipt_handle)
                queue.release(remaining.receipt_handle, delay_seconds=0)
            raise
