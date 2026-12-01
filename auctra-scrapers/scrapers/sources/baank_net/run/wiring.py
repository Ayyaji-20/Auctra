# Dependency construction for BaankNet crawl runs (sinks, queues, checkpoints).

from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING

from ingestion.assets import RecordAssetUploader
from ingestion.v1.batching import BatchBuffer
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net.checkpoint import CheckpointStore
from scrapers.sources.baank_net.checkpoint_store import LocalFileCheckpointStore
from scrapers.sources.baank_net.run_metrics import RunMetrics
from scrapers.sources.baank_net.handoff import PageHandoffCoordinator
from scrapers.sources.baank_net.handoff.journal import SubmissionJournal
from scrapers.sinks.base import BatchSink, ServerBoundSink
from scrapers.sinks.factory import RunStartSpec, create_batch_sink as open_batch_sink
from scrapers.sinks.http_batch import HttpBatchSink
from scrapers.sinks.local_json import LocalJsonBatchSink, max_accepted_batch_sequence
from scrapers.sources.baank_net import request_builder
from scrapers.sources.baank_net.constants import SOURCE_LISTING_PREFIX
from scrapers.sources.baank_net.models import CrawlRunIdentity
from scrapers.sources.baank_net.listener.session import WorkerSessionRegistry
from scrapers.sources.baank_net.listener.stores import RunOutcomeStore
from scrapers.sources.baank_net.work_queue.base import PropertyWorkQueue
from scrapers.sources.baank_net.work_queue.factory import create_property_work_queue
from services.auctra_api import AuctraApiError
from utils.identifiers import run_artifact_path

if TYPE_CHECKING:
    from scrapers.sources.baank_net.scraper import BaankNetScraper


TERMINAL_RUN_STATUSES = frozenset({"COMPLETED", "FAILED"})


def create_checkpoint_store(scraper: BaankNetScraper) -> CheckpointStore:
    if scraper._checkpoint_store_factory is not None:
        return scraper._checkpoint_store_factory()
    resume_id = scraper.settings.ingestion_resume_client_run_id
    if resume_id:
        new_path = run_artifact_path(scraper.checkpoint_dir, resume_id, ".json")
        legacy_path = (
            run_artifact_path(Path(scraper.settings.ingestion_checkpoint_dir), resume_id, ".json")
        )
        if not new_path.is_file() and legacy_path.is_file():
            scraper.batch_output_dir = Path(
                scraper.settings.ingestion_batch_output_dir
            )
            return LocalFileCheckpointStore(legacy_path.parent)
    return LocalFileCheckpointStore(scraper.checkpoint_dir)

# Creates the ledger file (<run_id>.processed.json) that tracks which property IDs have already been completely processed.
def processed_marker_store(
    scraper: BaankNetScraper,
    client_run_id: str,
) -> RunOutcomeStore:
    return RunOutcomeStore(
        run_artifact_path(scraper.checkpoint_dir, client_run_id, ".processed.json")
    )


def create_batch_buffer(
    scraper: BaankNetScraper,
    identity: CrawlRunIdentity,
    *,
    batch_sink: BatchSink,
    starting_sequence: int | None = None,
) -> BatchBuffer:
    return BatchBuffer(
        effective_batch_size(scraper, batch_sink),
        client_run_id=identity.client_run_id,
        source_name=SOURCE_LISTING_PREFIX,
        scope=scraper._batch_crawl_scope(),
        starting_sequence=(
            identity.starting_batch_sequence
            if starting_sequence is None
            else starting_sequence
        ),
        max_body_bytes=getattr(batch_sink, "max_body_bytes", None),
    )


def effective_batch_size(scraper: BaankNetScraper, batch_sink: BatchSink) -> int:
    configured = scraper.settings.resolve_batch_size(scraper.source_config.batch_size)
    max_records = getattr(batch_sink, "max_batch_records", None)
    if not isinstance(max_records, int):
        return configured
    negotiated = min(configured, max_records)
    if negotiated != configured:
        scraper.logger.info(
            "Batch size reduced from %d to %d by server limits",
            configured,
            negotiated,
        )
    return negotiated


def resolve_scraper_credential(scraper: BaankNetScraper) -> str | None:
    return scraper.settings.get_scraper_credential(scraper.scraper_name)


def create_batch_sink(
    scraper: BaankNetScraper,
    identity: CrawlRunIdentity,
) -> BatchSink:
    if scraper._batch_sink_factory is not None:
        return scraper._batch_sink_factory(identity.client_run_id)
    try:
        return open_batch_sink(
            scraper.settings,
            client_run_id=identity.client_run_id,
            scraper_name=scraper.scraper_name,
            scraper_credential=resolve_scraper_credential(scraper),
            batch_output_dir=scraper.batch_output_dir,
            run_start=RunStartSpec(
                mode=scraper.settings.ingestion_run_mode,
                scope=scraper._run_start_scope(),
                started_at=identity.run_started_at,
                scraper_version=scraper.settings.scraper_version,
            ),
        )
    except (AuctraApiError, ValueError) as exc:
        raise ScrapeError(f"Cannot open ingestion batch sink: {exc}") from exc


def create_property_work_queue_for(
    scraper: BaankNetScraper,
) -> PropertyWorkQueue:
    if scraper._property_work_queue_factory is not None:
        return scraper._property_work_queue_factory()
    return create_property_work_queue(
        scraper.settings,
        queue_name=scraper.source_config.sqs_queue_name,
    )


def create_asset_uploader(
    scraper: BaankNetScraper,
    batch_sink: BatchSink,
) -> RecordAssetUploader | None:
    if not isinstance(batch_sink, HttpBatchSink):
        return None
    return RecordAssetUploader(
        batch_sink.ingestion_service,
        batch_sink.crawl_run_id,
        source_headers=request_builder.cdn_binary_headers(),
        download_max_bytes=scraper.settings.asset_download_max_bytes,
        diagnostic_max_bytes=scraper.settings.http_diagnostic_max_bytes,
        logger=scraper.logger,
    )


def create_handoff_coordinator(
    scraper: BaankNetScraper,
    metrics: RunMetrics | None = None,
) -> PageHandoffCoordinator:
    handoff = WorkerSessionRegistry.build_handoff(
        scraper.logger,
        scraper.settings,
        metrics if metrics is not None else scraper.run_metrics,
    )
    if scraper.settings.ingestion_sink == "http":
        handoff.submission_journal = SubmissionJournal(scraper.checkpoint_dir / "worker-recovery")
    return handoff


def durable_last_accepted_batch_sequence(
    scraper: BaankNetScraper,
    client_run_id: str,
    *,
    batch_sink: BatchSink,
) -> int:
    if isinstance(batch_sink, LocalJsonBatchSink):
        return max_accepted_batch_sequence(batch_sink.run_dir)
    return max_accepted_batch_sequence(run_artifact_path(scraper.batch_output_dir, client_run_id))


def resolve_starting_batch_sequence(
    scraper: BaankNetScraper,
    checkpoint_store: CheckpointStore,
    batch_sink: BatchSink,
    identity: CrawlRunIdentity,
) -> int:
    checkpoint = scraper.last_checkpoint
    if checkpoint is None:
        return identity.starting_batch_sequence

    last_accepted = checkpoint.last_accepted_batch_sequence
    last_accepted = max(
        last_accepted,
        durable_last_accepted_batch_sequence(
            scraper,
            identity.client_run_id,
            batch_sink=batch_sink,
        ),
    )

    if isinstance(batch_sink, ServerBoundSink):
        server_last = batch_sink.server_last_accepted_sequence
        if server_last > last_accepted:
            scraper.logger.info(
                "Aligning checkpoint batch sequence from %d to server value %d "
                "for run %s",
                last_accepted,
                server_last,
                checkpoint.client_run_id,
            )

            def mutate(current):
                return current.with_last_accepted_batch_sequence(server_last)

            updated = checkpoint_store.update(checkpoint.client_run_id, mutate)
            if updated is not None:
                scraper.last_checkpoint = updated
                last_accepted = updated.last_accepted_batch_sequence

    return last_accepted + 1


def bind_server_crawl_run(
    scraper: BaankNetScraper,
    checkpoint_store: CheckpointStore,
    batch_sink: BatchSink,
) -> None:
    if not isinstance(batch_sink, ServerBoundSink):
        return

    crawl_run_id = batch_sink.crawl_run_id
    if isinstance(batch_sink, HttpBatchSink) and batch_sink.server_run_status in TERMINAL_RUN_STATUSES:
        checkpoint = scraper.last_checkpoint
        if checkpoint is not None and checkpoint.status in ("active", "cancelling"):
            checkpoint_store.update(
                checkpoint.client_run_id,
                lambda current: current.mark_cancelled(
                    reason="SERVER_RUN_FINISHED", backend_confirmed=True
                ),
            )
        raise ScrapeError(
            f"Crawl run {crawl_run_id} is already {batch_sink.server_run_status} on the server; "
            "its checkpoint is closed so the next run starts fresh"
        )
    scraper.last_crawl_run_id = crawl_run_id
    checkpoint = scraper.last_checkpoint
    if checkpoint is None:
        return

    latest = checkpoint_store.load(checkpoint.client_run_id) or checkpoint
    server_sequence = batch_sink.server_last_accepted_sequence
    if server_sequence != latest.last_accepted_batch_sequence:
        scraper.logger.warning(
            "Server last accepted sequence %d differs from checkpoint %d for run %s",
            server_sequence,
            latest.last_accepted_batch_sequence,
            latest.client_run_id,
        )

    if latest.crawl_run_id == crawl_run_id:
        scraper.last_checkpoint = latest
        return

    def mutate(current):
        return current.with_crawl_run_id(crawl_run_id)

    updated = checkpoint_store.update(checkpoint.client_run_id, mutate)
    if updated is not None:
        scraper.last_checkpoint = updated