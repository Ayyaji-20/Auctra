from __future__ import annotations

import json
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import boto3

from config.settings import Settings
from ingestion.v1.envelope import build_run_start_request
from scrapers.base.exit_codes import CONFIG_FAILURE, RUNTIME_FAILURE, SUCCESS
from scrapers.sinks.factory import api_client_config
from scrapers.sources.bankauctions_in.checkpoint import CheckpointError, CheckpointStore, DaemonCheckpoint
from scrapers.sources.bankauctions_in.config import BankAuctionsConfig, load_bankauctions_config
from scrapers.sources.bankauctions_in.constants import SOURCE_NAME
from scrapers.sources.bankauctions_in.scraper import BankAuctionsScraper
from scrapers.workqueue.sqs_queue import SqsConfig, SqsQueue
from services.auctra_api import IngestionService
from services.auctra_api.runtime_config import HttpRuntimeConfigClient, log_runtime_policy
from utils.logger import get_logger
from utils.shutdown import ShutdownFlag

SEND_CHUNK = 10
CHECK_AGAIN_SECONDS = 300


def _queue_client(settings: Settings):
    kwargs: dict[str, str] = {"region_name": settings.aws_region}
    if settings.aws_endpoint_url:
        kwargs["endpoint_url"] = settings.aws_endpoint_url
    if settings.aws_access_key_id and settings.aws_secret_access_key:
        kwargs["aws_access_key_id"] = settings.aws_access_key_id
        kwargs["aws_secret_access_key"] = settings.aws_secret_access_key
    return boto3.client("sqs", **kwargs)


def build_queue(settings: Settings, config: BankAuctionsConfig) -> SqsQueue:
    # LocalStack and AWS both need the queue to exist before the first send.
    client = _queue_client(settings)
    for name in (config.sqs_queue_name, f"{config.sqs_queue_name}-dlq"):
        client.create_queue(QueueName=name)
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


def _listing_message(row: dict, checkpoint: DaemonCheckpoint) -> str:
    return json.dumps(
        {
            "kind": "listing",
            "listing_id": row.get("listing_id"),
            "url": row.get("url"),
            "crawl_run_id": checkpoint.crawl_run_id,
            "client_run_id": checkpoint.client_run_id,
        },
        separators=(",", ":"),
    )


def _finished_message(total: int, checkpoint: DaemonCheckpoint) -> str:
    return json.dumps(
        {
            "kind": "discovery_finished",
            "total": total,
            "crawl_run_id": checkpoint.crawl_run_id,
            "client_run_id": checkpoint.client_run_id,
        },
        separators=(",", ":"),
    )


def _open_run(api: IngestionService, checkpoint: DaemonCheckpoint, settings: Settings, logger) -> None:
    # One start call for a new crawl, before the homepage is fetched. A resume keeps the same id.
    if checkpoint.crawl_run_id:
        return
    if not checkpoint.client_run_id:
        checkpoint.client_run_id = str(uuid.uuid4())
    result = api.start_run(
        build_run_start_request(
            client_run_id=checkpoint.client_run_id,
            mode=settings.ingestion_run_mode,
            scope={"source": SOURCE_NAME},
            started_at=datetime.fromisoformat(checkpoint.started_at),
            scraper_version=settings.scraper_version,
        ),
        idempotency_key=checkpoint.client_run_id,
    )
    checkpoint.crawl_run_id = result.crawl_run_id
    logger.info("Crawl started on the backend, crawlRunId=%s", result.crawl_run_id)


def _fill(scraper: BankAuctionsScraper, checkpoint: DaemonCheckpoint, logger) -> bool:
    # One homepage call, then store every id as not sent before anything goes to the queue.
    try:
        payload = scraper.fetch_listings()
    except Exception as exc:
        logger.error("Fetching the listing page failed: %s", exc)
        return False
    listings = []
    for row in payload["data"]:
        if not isinstance(row, dict) or not row.get("url"):
            continue
        listings.append(
            {
                "listing_id": str(row.get("listing_id") or row["url"]),
                "url": row["url"],
                "sent": False,
            }
        )
    checkpoint.listings = listings
    checkpoint.updated_at = datetime.now(timezone.utc).isoformat()
    checkpoint.discovery_finished = False
    logger.info("Checkpoint has %s listings, none sent", len(listings))
    return True


def _send(queue: SqsQueue, checkpoint: DaemonCheckpoint, store: CheckpointStore, shutdown: ShutdownFlag, logger) -> None:
    # SQS accepts 10 messages at a time. Mark those 10 sent only after the batch is accepted.
    unsent = checkpoint.unsent()
    for start in range(0, len(unsent), SEND_CHUNK):
        if shutdown.requested:
            return
        chunk = unsent[start : start + SEND_CHUNK]
        queue.send_many([_listing_message(row, checkpoint) for row in chunk])
        checkpoint.mark_sent([str(row.get("listing_id")) for row in chunk])
        store.save_daemon(checkpoint)
        logger.info("Sent %s listings to the queue", start + len(chunk))


def main() -> int:
    logger = get_logger(f"{SOURCE_NAME}.daemon")
    settings = Settings()
    config = load_bankauctions_config(settings)
    shutdown = ShutdownFlag().install()
    try:
        queue = build_queue(settings, config)
    except Exception as exc:
        logger.error("Queue setup failed: %s", exc)
        return CONFIG_FAILURE
    credential = settings.get_scraper_credential(SOURCE_NAME)
    if settings.ingestion_sink != "http" or not settings.auctra_api_base_url or not credential:
        logger.error("AUCTRA_API_BASE_URL and BANKAUCTIONS_IN_SCRAPER_CREDENTIAL are required")
        return CONFIG_FAILURE
    api = IngestionService.from_config(
        api_client_config(settings, scraper_name=SOURCE_NAME, scraper_credential=credential)
    )
    runtime_client = HttpRuntimeConfigClient(api)
    store = CheckpointStore(Path(config.output_dir) / "checkpoints")
    scraper = BankAuctionsScraper(settings)
    max_age = timedelta(hours=settings.daemon_checkpoint_max_age_hours)
    logger.info("Daemon started (queue=%s)", config.sqs_queue_name)

    while not shutdown.requested:
        try:
            runtime = runtime_client.fetch()
        except Exception as exc:
            logger.error("Could not read scraper status: %s", exc)
            if shutdown.sleep(CHECK_AGAIN_SECONDS):
                break
            continue
        log_runtime_policy(logger, runtime)
        # GET /me: start only when the scraper is active and nextRunAt has been reached.
        if not runtime.is_run_time(datetime.now(timezone.utc)):
            logger.info("Scraper is not due, checking again in 5 minutes")
            if shutdown.sleep(CHECK_AGAIN_SECONDS):
                break
            continue
        try:
            checkpoint = store.load_daemon()
        except CheckpointError as exc:
            logger.error("Checkpoint could not be read, starting from the start: %s", exc)
            checkpoint = None
        if checkpoint is None or checkpoint.is_expired():
            if checkpoint is not None and checkpoint.is_expired():
                logger.info("Checkpoint is older than 24 hours, starting from the start")
            checkpoint = DaemonCheckpoint()
            checkpoint.client_run_id = str(uuid.uuid4())
            try:
                _open_run(api, checkpoint, settings, logger)
            except Exception as exc:
                logger.error("Starting the crawl on the backend failed: %s", exc)
                return RUNTIME_FAILURE
            store.save_daemon(checkpoint)
            if not _fill(scraper, checkpoint, logger):
                return RUNTIME_FAILURE
            store.save_daemon(checkpoint)
        elif not checkpoint.discovery_finished and not checkpoint.listings:
            logger.info("Homepage was not stored, fetching it again")
            try:
                _open_run(api, checkpoint, settings, logger)
            except Exception as exc:
                logger.error("Starting the crawl on the backend failed: %s", exc)
                return RUNTIME_FAILURE
            store.save_daemon(checkpoint)
            if not _fill(scraper, checkpoint, logger):
                return RUNTIME_FAILURE
            store.save_daemon(checkpoint)
        elif not checkpoint.discovery_finished and checkpoint.listings:
            logger.info("Checkpoint is less than 24 hours old, resuming")
            if not checkpoint.crawl_run_id:
                try:
                    _open_run(api, checkpoint, settings, logger)
                except Exception as exc:
                    logger.error("Starting the crawl on the backend failed: %s", exc)
                    return RUNTIME_FAILURE
                store.save_daemon(checkpoint)

        if checkpoint.discovery_finished:
            started = datetime.fromisoformat(checkpoint.started_at)
            remaining = (started + max_age - datetime.now(timezone.utc)).total_seconds()
            logger.info("Discovery is done, sleeping until the next run")
            if shutdown.sleep(min(max(remaining, 0), 60)):
                break
            continue

        try:
            _send(queue, checkpoint, store, shutdown, logger)
            if not shutdown.requested and not checkpoint.unsent():
                queue.send_many([_finished_message(len(checkpoint.listings), checkpoint)])
        except Exception as exc:
            logger.error("Sending listings to the queue failed: %s", exc)
            return RUNTIME_FAILURE
        if shutdown.requested or checkpoint.unsent():
            break
        checkpoint.discovery_finished = True
        checkpoint.updated_at = datetime.now(timezone.utc).isoformat()
        store.save_daemon(checkpoint)
        logger.info("Discovery is done, total count is %s", len(checkpoint.listings))

    logger.info("Daemon stopped")
    return SUCCESS
