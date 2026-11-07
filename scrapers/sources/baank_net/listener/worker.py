"""Long-running BaankNet SQS consumer."""

from __future__ import annotations

import logging

from config.settings import Settings
from scrapers.sources.baank_net.daemon_config import DaemonConfig
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net.checkpoint_store import LocalFileCheckpointStore
from scrapers.sources.baank_net.run_metrics import RunMetrics, record_queue_heartbeat_failure
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper
from scrapers.sources.baank_net.checkpoint_policy import list_awaiting_worker_checkpoints
from scrapers.sources.baank_net.run.preflight import PreflightError, validate_run_preflight
from scrapers.sources.baank_net.listener.loop import PropertyWorkerLoop
from scrapers.sources.baank_net.listener.processor import dead_letter_poison_message, dead_letter_received_message
from scrapers.sources.baank_net.listener.session import WorkerRunSession, WorkerSessionRegistry
from scrapers.sources.baank_net.listener.shutdown import ShutdownSignal
from scrapers.sources.baank_net.listener.stores import OutcomeStoreError
from scrapers.sources.baank_net.work_queue.backoff import release_delay_seconds
from scrapers.sources.baank_net.work_queue.base import PropertyWorkQueue
from scrapers.sources.baank_net.work_queue.factory import create_property_work_queue
from scrapers.sources.baank_net.work_queue.heartbeat import VisibilityHeartbeat, WorkerControl
from scrapers.sources.baank_net.work_queue.lease import ReceiptOwnershipTracker, ReceiptStage
from scrapers.sources.baank_net.messages import ReceivedWorkItem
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

    control = WorkerControl()
    registry = WorkerSessionRegistry(
        open_session=open_session,
        control=control,
        recovery_dir=scraper.checkpoint_dir / "worker-recovery",
        logger=logger,
        shutdown=shutdown,
    )
    worker_metrics = RunMetrics()
    heartbeat = VisibilityHeartbeat(
        queue,
        interval_seconds=settings.sqs_heartbeat_interval_seconds,
        visibility_seconds=settings.sqs_visibility_timeout_seconds,
        on_failure=lambda: record_queue_heartbeat_failure(worker_metrics),
        on_sustained_failure=control.signal_ownership_uncertain,
    )
    heartbeat.start()

    checkpoint_store = LocalFileCheckpointStore(scraper.checkpoint_dir)
    worker_tracker = ReceiptOwnershipTracker(
        uncertainty_requested=lambda: control.ownership_uncertain,
    )

    def handle_batch(received: list[ReceivedWorkItem]) -> None:
        _dispatch_batch(
            received,
            queue=queue,
            registry=registry,
            heartbeat=heartbeat,
            logger=logger,
            poison_metrics=poison_metrics,
            settings=settings,
            checkpoint_store=checkpoint_store,
            tracker=worker_tracker,
            control=control,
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
        try:
            if not control.ownership_uncertain:
                registry.drain_on_shutdown(
                    queue_pending=queue.pending_count(),
                    queue_in_flight=queue.not_visible_count(),
                )
        finally:
            # Also catches escalation during queue-depth reads or lease draining.
            if control.ownership_uncertain:
                registry.preserve_uncertain_sessions()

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
        ownership_tracker=worker_tracker,
        control=control,
        max_backoff_seconds=settings.sqs_poll_max_backoff_seconds,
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


def _cleanup_receipt_on_failure(
    item: ReceivedWorkItem,
    *,
    tracker: ReceiptOwnershipTracker,
    heartbeat: VisibilityHeartbeat,
    queue: PropertyWorkQueue,
    settings: Settings,
    logger: logging.Logger,
    backoff_delay: float | None = None,
) -> None:
    handle = item.receipt_handle
    stage = tracker.get_stage(handle)

    if stage == ReceiptStage.RESOLVED or tracker.is_released(handle):
        # Resolved receipt: do nothing
        return

    if tracker.is_pending_or_uncertain(handle):
        # Receipt owned by a pending or uncertain batch: preserve ownership and heartbeat
        logger.info(
            "Preserving ownership and heartbeat for receipt %s in stage %s",
            handle,
            stage,
        )
        return

    # Unadmitted or early processing failure before batch ownership:
    delay = (
        backoff_delay
        if backoff_delay is not None
        else release_delay_seconds(
            item.receive_count,
            base_seconds=settings.sqs_base_backoff_seconds,
            max_seconds=settings.sqs_max_backoff_seconds,
        )
    )
    logger.warning(
        "Releasing unadmitted receipt %s with backoff %.1fs",
        handle,
        delay,
    )
    heartbeat.deregister(handle)
    try:
        queue.release(handle, delay_seconds=int(delay))
    except Exception as exc:
        logger.error("Failed to release receipt %s: %s", handle, exc)
    tracker.mark_released(handle)


def _dispatch_batch(
    received: list[ReceivedWorkItem],
    *,
    queue: PropertyWorkQueue,
    registry: WorkerSessionRegistry,
    heartbeat: VisibilityHeartbeat,
    logger,
    poison_metrics: RunMetrics,
    settings: Settings,
    checkpoint_store: LocalFileCheckpointStore | None = None,
    tracker: ReceiptOwnershipTracker | None = None,
    control: WorkerControl | None = None,
) -> None:
    if tracker is None:
        tracker = ReceiptOwnershipTracker()

    for r in received:
        tracker.register(r.receipt_handle)

    for index, item in enumerate(received):
        if control is not None:
            if control.ownership_uncertain:
                tracker.mark_all_uncertain()
            control.check()
        handle = item.receipt_handle
        if item.item is None:
            dead_letter_poison_message(
                queue,
                item,
                heartbeat=heartbeat,
                logger=logger,
                metrics=poison_metrics,
            )
            tracker.set_stage(handle, ReceiptStage.RESOLVED)
            continue
        if checkpoint_store is not None:
            chk = checkpoint_store.load(item.item.client_run_id)
            if control is not None:
                control.check()
            if chk is not None and chk.status in ("cancelling", "cancelled"):
                logger.warning(
                    "Deleting SQS message for cancelled run clientRunId=%s propertyDetailId=%s",
                    item.item.client_run_id,
                    item.item.property_detail_id,
                )
                heartbeat.deregister(handle)
                queue.delete([handle])
                tracker.set_stage(handle, ReceiptStage.RESOLVED)
                continue

        try:
            try:
                session = registry.session_for(item.item.client_run_id)
            except OutcomeStoreError as exc:
                if control is not None:
                    control.check()
                logger.error(
                    "Run %s outcome store error (%s); releasing message with backoff",
                    item.item.client_run_id,
                    exc,
                )
                heartbeat.deregister(handle)
                queue.release(handle, delay_seconds=settings.sqs_visibility_timeout_seconds)
                tracker.mark_released(handle)
                continue
            except ScrapeError as exc:
                if control is not None:
                    control.check()
                if _is_retryable_session_start_error(exc):
                    _retry_session_start(
                        queue,
                        item,
                        settings=settings,
                        heartbeat=heartbeat,
                        logger=logger,
                        exc=exc,
                    )
                    tracker.mark_released(handle)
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
                tracker.set_stage(handle, ReceiptStage.RESOLVED)
                continue

            if control is not None:
                control.check()
            if hasattr(session, "processor") and hasattr(session.processor, "_ownership_tracker"):
                session.processor._ownership_tracker = tracker

            if tracker.get_stage(handle) not in (
                ReceiptStage.PENDING_BATCH,
                ReceiptStage.ACCEPTED_AWAITING_ACK,
            ):
                tracker.set_stage(handle, ReceiptStage.PROCESSING)

            try:
                session.process_received(item, heartbeat=heartbeat)
            except OutcomeStoreError as exc:
                if control is not None:
                    control.check()
                logger.error(
                    "Run %s outcome store error during processing (%s); releasing message with backoff",
                    item.item.client_run_id,
                    exc,
                )
                heartbeat.deregister(handle)
                queue.release(handle, delay_seconds=settings.sqs_visibility_timeout_seconds)
                tracker.mark_released(handle)
                continue

        except BaseException as exc:
            if control is not None and control.ownership_uncertain:
                tracker.mark_all_uncertain()
                raise
            _cleanup_receipt_on_failure(
                item,
                tracker=tracker,
                heartbeat=heartbeat,
                queue=queue,
                settings=settings,
                logger=logger,
            )
            for remaining in received[index + 1 :]:
                _cleanup_receipt_on_failure(
                    remaining,
                    tracker=tracker,
                    heartbeat=heartbeat,
                    queue=queue,
                    settings=settings,
                    logger=logger,
                )
            raise
