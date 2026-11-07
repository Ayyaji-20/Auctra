"""C1 daemon: when the API says a run is due, walk every live auction and queue it.

The daemon starts or resumes the run, owns discovery and the checkpoint, and hands the run to
the C1 listener with a discovery_finished message. It never starts a second run while one is
open; the listener completes the run, which moves the API's schedule forward.
"""

from __future__ import annotations

import logging
import uuid
from collections.abc import Callable
from datetime import datetime, timedelta, timezone
from pathlib import Path

from config.settings import Settings
from ingestion.v1.envelope import build_fail_request, build_run_start_request
from scrapers.base.exceptions import ScrapeError
from scrapers.base.exit_codes import CONFIG_FAILURE, SUCCESS
from scrapers.base.schedule import run_schedule_loop
from scrapers.sinks.factory import api_client_config
from scrapers.sources.c1_bankeauction.checkpoint import (
    CLOSED,
    DISCOVERING,
    FAILED,
    HANDED_OFF,
    STARTING,
    C1Checkpoint,
    CheckpointStore,
    row_from_json,
)
from scrapers.sources.c1_bankeauction.config import C1Config, load_c1_config
from scrapers.sources.c1_bankeauction.constants import SOURCE_NAME
from scrapers.sources.c1_bankeauction.discovery import (
    Discovery,
    ListingSite,
    discovery_problems,
    is_discovery_complete,
)
from scrapers.sources.c1_bankeauction.listing import ListingFormatError, ListingRow
from scrapers.sources.c1_bankeauction.messages import (
    DiscoveryFinished,
    ListingMessage,
    encode,
)
from scrapers.workqueue.queue import MessageQueue, QueueError
from scrapers.workqueue.sqs_queue import SqsConfig, SqsQueue
from services.auctra_api import AuctraApiError, IngestionService
from services.auctra_api.runtime_config import HttpRuntimeConfigClient, ScraperRuntimeConfig
from utils.logger import get_logger
from utils.shutdown import ShutdownFlag

TERMINAL_RUN_STATUSES = frozenset({"COMPLETED", "FAILED", "CANCELLED"})
MAX_RUN_AGE = timedelta(hours=36)
MAX_FORMAT_FAILURES = 3
SEND_CHUNK = 10


class C1Daemon:
    def __init__(
        self,
        settings: Settings,
        config: C1Config,
        *,
        site: ListingSite,
        api: IngestionService,
        queue: MessageQueue,
        store: CheckpointStore,
        should_stop: Callable[[], bool],
        logger: logging.Logger | None = None,
        now_fn: Callable[[], datetime] = lambda: datetime.now(timezone.utc),
        max_run_age: timedelta = MAX_RUN_AGE,
    ) -> None:
        self._settings = settings
        self._config = config
        self._site = site
        self._api = api
        self._queue = queue
        self._store = store
        self._should_stop = should_stop
        self._logger = logger or get_logger(f"{SOURCE_NAME}.daemon")
        self._now = now_fn
        self._max_run_age = max_run_age

    def on_due(self, runtime: ScraperRuntimeConfig) -> bool:
        try:
            self._run_due()
        except (ScrapeError, AuctraApiError, QueueError) as exc:
            self._logger.error("C1 crawl attempt stopped; the run stays open: %s", exc)
        except Exception:
            self._logger.exception("C1 crawl attempt failed unexpectedly; the run stays open")
        return True

    def on_tick(self) -> None:
        for checkpoint in self._store.open_runs():
            if self._too_old(checkpoint):
                self._fail(checkpoint, "MAX_RUN_AGE_EXCEEDED", "run open longer than the maximum age")

    def _run_due(self) -> None:
        checkpoint = self._current_run()
        if checkpoint is not None and checkpoint.status == HANDED_OFF:
            return
        if checkpoint is None:
            checkpoint = self._new_run()
        self._crawl(checkpoint)

    def _current_run(self) -> C1Checkpoint | None:
        for checkpoint in self._store.open_runs():
            if checkpoint.status != HANDED_OFF:
                return checkpoint
            status = self._api.get_run(checkpoint.crawl_run_id or "").status
            if status not in TERMINAL_RUN_STATUSES:
                self._logger.info(
                    "C1 run %s is with the listener (status %s); waiting",
                    checkpoint.client_run_id,
                    status,
                )
                return checkpoint
            checkpoint.status = CLOSED
            self._save(checkpoint)
        return None

    def _new_run(self) -> C1Checkpoint:
        now = self._now().isoformat()
        checkpoint = C1Checkpoint(
            client_run_id=str(uuid.uuid4()),
            mode=self._settings.ingestion_run_mode,
            status=STARTING,
            started_at=now,
            updated_at=now,
        )
        self._save(checkpoint)
        return checkpoint

    def _scope(self) -> dict[str, object]:
        scope: dict[str, object] = {"source": SOURCE_NAME}
        if self._config.max_listings:
            scope["maxListings"] = self._config.max_listings
        return scope

    def _start(self, checkpoint: C1Checkpoint) -> bool:
        if checkpoint.status != STARTING and checkpoint.crawl_run_id:
            return True
        result = self._api.start_run(
            build_run_start_request(
                client_run_id=checkpoint.client_run_id,
                mode=checkpoint.mode,
                scope=self._scope(),
                started_at=checkpoint.started_at_datetime,
                scraper_version=self._settings.scraper_version,
            ),
            idempotency_key=checkpoint.client_run_id,
        )
        if not result.created:
            status = self._api.get_run(result.crawl_run_id).status
            if status in TERMINAL_RUN_STATUSES:
                self._logger.warning(
                    "C1 run %s is already %s on the API; not crawling it again",
                    checkpoint.client_run_id,
                    status,
                )
                checkpoint.status = CLOSED
                self._save(checkpoint)
                return False
        checkpoint.crawl_run_id = result.crawl_run_id
        checkpoint.status = DISCOVERING
        self._save(checkpoint)
        self._logger.info(
            "C1 run %s %s (crawlRunId=%s)",
            checkpoint.client_run_id,
            "started" if result.created else "re-attached",
            result.crawl_run_id,
        )
        return True

    def _crawl(self, checkpoint: C1Checkpoint) -> None:
        if not self._start(checkpoint):
            return
        self._send_unsent(checkpoint)

        def record(rows: list[ListingRow], state_name: str) -> None:
            if checkpoint.add_rows(rows, state_name):
                self._save(checkpoint)
                self._send_unsent(checkpoint)

        try:
            finished = Discovery(
                site=self._site,
                checkpoint=checkpoint,
                record=record,
                save=lambda: self._save(checkpoint),
                should_stop=self._should_stop,
                logger=self._logger,
                limit=self._config.max_listings,
            ).run()
        except ScrapeError as exc:
            if isinstance(exc.__cause__, ListingFormatError):
                checkpoint.format_failures += 1
                self._save(checkpoint)
                if checkpoint.format_failures >= MAX_FORMAT_FAILURES:
                    self._fail(checkpoint, "LISTING_FORMAT_CHANGED", str(exc))
                    return
            raise
        if not finished:
            self._logger.info("C1 run %s paused; progress saved", checkpoint.client_run_id)
            return
        self._hand_off(checkpoint)

    def _hand_off(self, checkpoint: C1Checkpoint) -> None:
        checkpoint.format_failures = 0
        checkpoint.discovery_complete = is_discovery_complete(checkpoint)
        problems = discovery_problems(checkpoint)
        if checkpoint.capped:
            problems.append(f"stopped at the {self._config.max_listings}-listing cap")
        self._save(checkpoint)
        self._queue.send_many(
            [
                encode(
                    DiscoveryFinished(
                        client_run_id=checkpoint.client_run_id,
                        crawl_run_id=checkpoint.crawl_run_id or "",
                        mode=checkpoint.mode,
                        discovered_count=len(checkpoint.ledger),
                        discovery_complete=checkpoint.discovery_complete,
                        live_total_at_start=checkpoint.live_total_at_start,
                        live_total_at_end=checkpoint.live_total_at_end,
                        state_total=checkpoint.state_total,
                        problems=problems,
                    )
                )
            ]
        )
        checkpoint.status = HANDED_OFF
        self._save(checkpoint)
        self._logger.info(
            "C1 run %s discovery finished: %d auctions queued, discoveryComplete=%s%s",
            checkpoint.client_run_id,
            len(checkpoint.ledger),
            checkpoint.discovery_complete,
            f" problems={problems}" if problems else "",
        )

    def _send_unsent(self, checkpoint: C1Checkpoint) -> None:
        unsent = checkpoint.unsent()
        for start in range(0, len(unsent), SEND_CHUNK):
            chunk = unsent[start : start + SEND_CHUNK]
            self._queue.send_many(
                [
                    encode(
                        ListingMessage(
                            client_run_id=checkpoint.client_run_id,
                            crawl_run_id=checkpoint.crawl_run_id or "",
                            row=row_from_json({**(entry.row or {}), "state": entry.state}),
                        )
                    )
                    for _, entry in chunk
                ]
            )
            checkpoint.mark_sent([event_no for event_no, _ in chunk])
            self._save(checkpoint)

    def _too_old(self, checkpoint: C1Checkpoint) -> bool:
        return self._now() - checkpoint.started_at_datetime > self._max_run_age

    def _fail(self, checkpoint: C1Checkpoint, code: str, message: str) -> None:
        if checkpoint.crawl_run_id:
            try:
                last = self._api.get_run(checkpoint.crawl_run_id).last_accepted_sequence
                self._api.fail_run(
                    checkpoint.crawl_run_id,
                    build_fail_request(
                        ended_at=self._now(),
                        last_attempted_sequence=last,
                        last_acknowledged_sequence=last,
                        code=code,
                        message=message,
                        retryable=True,
                    ),
                    idempotency_key=f"{checkpoint.client_run_id}:fail",
                )
            except AuctraApiError as exc:
                self._logger.error(
                    "Could not fail C1 run %s on the API; will retry: %s",
                    checkpoint.client_run_id,
                    exc,
                )
                return
        checkpoint.status = FAILED
        checkpoint.problems.append(f"{code}: {message}")
        self._save(checkpoint)
        self._logger.error("C1 run %s failed: %s %s", checkpoint.client_run_id, code, message)

    def _save(self, checkpoint: C1Checkpoint) -> None:
        checkpoint.updated_at = self._now().isoformat()
        self._store.save(checkpoint)


def checkpoint_dir(config: C1Config) -> Path:
    return Path(config.output_dir) / "checkpoints"


def preflight(settings: Settings) -> str:
    """Return the C1 credential, or raise ValueError when the service can't run."""
    if settings.ingestion_sink != "http":
        raise ValueError("the C1 daemon and listener need INGESTION_SINK=http")
    credential = settings.get_scraper_credential(SOURCE_NAME)
    if not settings.auctra_api_base_url or not credential:
        raise ValueError("AUCTRA_API_BASE_URL and C1_BANKEAUCTION_SCRAPER_CREDENTIAL are required")
    return credential


def build_service(settings: Settings, credential: str) -> IngestionService:
    return IngestionService.from_config(
        api_client_config(settings, scraper_name=SOURCE_NAME, scraper_credential=credential)
    )


def build_queue(settings: Settings, config: C1Config) -> MessageQueue:
    return SqsQueue.from_config(
        SqsConfig(
            queue_name=config.sqs_queue_name,
            region=settings.aws_region,
            endpoint_url=settings.aws_endpoint_url,
            access_key_id=settings.aws_access_key_id,
            secret_access_key=settings.aws_secret_access_key,
            dead_letter_queue_name=f"{config.sqs_queue_name}-dlq",
        )
    )


def main() -> int:
    from scrapers.sources.c1_bankeauction.scraper import C1Scraper

    logger = get_logger(f"{SOURCE_NAME}.daemon")
    settings = Settings()
    config = load_c1_config(settings)
    try:
        credential = preflight(settings)
        api = build_service(settings, credential)
        runtime = HttpRuntimeConfigClient.for_credential(settings, credential)
        queue = build_queue(settings, config)
    except (ValueError, QueueError) as exc:
        logger.error("C1 daemon preflight failed: %s", exc)
        return CONFIG_FAILURE

    shutdown = ShutdownFlag().install()
    scraper = C1Scraper(settings, source_config=config)
    scraper.rate_limit_should_stop = lambda: shutdown.requested
    daemon = C1Daemon(
        settings,
        config,
        site=scraper,
        api=api,
        queue=queue,
        store=CheckpointStore(checkpoint_dir(config)),
        should_stop=lambda: shutdown.requested,
        logger=logger,
    )

    def poll() -> ScraperRuntimeConfig | None:
        try:
            return runtime.fetch()
        except Exception as exc:
            logger.warning("C1 runtime config unavailable: %s", exc)
            return None

    logger.info("C1 daemon started (queue=%s)", config.sqs_queue_name)
    run_schedule_loop(
        poll=poll,
        on_due=daemon.on_due,
        on_tick=daemon.on_tick,
        interval_seconds=settings.daemon_polling_interval_seconds,
        shutdown=shutdown,
        logger=logger,
    )
    logger.info("C1 daemon stopped")
    return SUCCESS
