from __future__ import annotations

from datetime import datetime, timezone
from typing import TYPE_CHECKING

from ingestion.v1.batching import BatchBuffer, BatchRunSummary
from ingestion.v1.inventory import (
    DiscoveryInventory,
    build_run_complete_request,
    discovery_inventory,
    may_report_run_complete,
    resolve_is_complete,
)
from scrapers.base.exceptions import CrawlPausedError, ScrapeError
from scrapers.sources.baank_net.checkpoint import CheckpointStore
from scrapers.sources.baank_net.handoff import HandoffError, PageHandoffCoordinator
from scrapers.sources.baank_net.handoff.run_lifecycle import (
    apply_accepted_complete_request,
    report_run_complete_with_retry,
    report_run_failure,
)
from scrapers.sinks.base import BatchSink
from scrapers.sinks.http_batch import HttpBatchSink
from utils.identifiers import run_artifact_path
from scrapers.sources.baank_net.listener.processor import PropertyWorkQueueProcessor
from scrapers.sources.baank_net.listener.types import RunFailureContext, RunFailureReporter

if TYPE_CHECKING:
    from scrapers.sources.baank_net.scraper import BaankNetScraper


def drain_trailing_batches(
    scraper: BaankNetScraper,
    batch_buffer: BatchBuffer,
    batch_sink: BatchSink,
    *,
    handoff: PageHandoffCoordinator,
    checkpoint_store: CheckpointStore | None,
    client_run_id: str | None,
    queue_processor: PropertyWorkQueueProcessor | None = None,
) -> None:
    trailing = batch_buffer.flush()
    if trailing:
        for batch, meta in trailing:
            accept_result = handoff.submit_batch(
                batch_sink,
                batch,
                meta,
                page=None,
                crawl_run_id=scraper.last_crawl_run_id,
            )
            batch_buffer.commit_accepted(meta)
            if queue_processor is not None:
                queue_processor.complete_batch(accept_result)
            handoff.confirm_local_commit(meta)
    if checkpoint_store is not None and client_run_id is not None:
        scraper._sync_checkpoint_batch_sequence(
            checkpoint_store,
            client_run_id,
            batch_buffer,
        )


def resolve_run_outcome(
    scraper: BaankNetScraper,
    *,
    scrape_error: ScrapeError | None,
    run_aborted: bool,
) -> tuple[str, str | None]:
    if isinstance(scrape_error, CrawlPausedError):
        return scraper._batch_run_state(), None
    if scrape_error is not None:
        return "failed", str(scrape_error)
    if run_aborted:
        return "aborted", None
    return scraper._batch_run_state(), None


def finalize_batch_handoff(
    scraper: BaankNetScraper,
    batch_buffer: BatchBuffer,
    batch_sink: BatchSink,
    *,
    handoff: PageHandoffCoordinator,
    scrape_error: ScrapeError | None,
    run_aborted: bool = False,
    checkpoint_store: CheckpointStore | None = None,
    client_run_id: str | None = None,
    queue_processor: PropertyWorkQueueProcessor | None = None,
) -> bool:
    if not isinstance(scrape_error, HandoffError) and not run_aborted:
        scraper._drain_trailing_batches(
            batch_buffer,
            batch_sink,
            handoff=handoff,
            checkpoint_store=checkpoint_store,
            client_run_id=client_run_id,
            queue_processor=queue_processor,
        )

    run_state, error = scraper._resolve_run_outcome(
        scrape_error=scrape_error,
        run_aborted=run_aborted,
    )
    inventory = scraper._discovery_inventory()
    http_sink = isinstance(batch_sink, HttpBatchSink)
    is_complete = scraper._resolve_queue_aware_is_complete(
        inventory,
        queue_processor=queue_processor,
        scrape_error=scrape_error,
        run_aborted=run_aborted,
    )

    scraper.last_batch_run = batch_buffer.run_summary(
        locally_rejected_count=scraper.local_skip_count,
        run_state=run_state,
        error=error,
        is_complete=is_complete,
        discovered_count=inventory.discovered_count if inventory else 0,
    )
    completion_confirmed = not http_sink
    if may_report_run_complete(
        scrape_error=scrape_error,
        run_aborted=run_aborted,
        http_sink=http_sink,
    ):
        completion_confirmed = scraper._report_run_complete(batch_sink, scraper.last_batch_run, inventory)
        if not completion_confirmed:
            scraper.last_batch_run.run_state = "partial"
            scraper.last_batch_run.is_complete = False
            scraper.last_batch_run.error = "Run completion is unconfirmed; retry from checkpoint"
    else:
        scraper._log_run_complete_skipped(
            client_run_id=client_run_id,
            scrape_error=scrape_error,
            run_aborted=run_aborted,
            http_sink=http_sink,
        )
    batch_sink.write_run_summary(scraper.last_batch_run)
    return completion_confirmed


def log_run_complete_skipped(
    scraper: BaankNetScraper,
    *,
    client_run_id: str | None,
    scrape_error: ScrapeError | None,
    run_aborted: bool,
    http_sink: bool,
) -> None:
    reasons: list[str] = []
    if scrape_error is not None:
        reasons.append(f"error={type(scrape_error).__name__}")
    if run_aborted:
        reasons.append("runAborted")
    if not http_sink:
        reasons.append("localSink")
    reason_text = ", ".join(reasons) if reasons else "preconditionsNotMet"
    scraper.logger.info(
        "Skipping run-complete report for clientRunId=%s (%s)",
        client_run_id or "unknown",
        reason_text,
    )


def resolve_queue_aware_is_complete(
    scraper: BaankNetScraper,
    inventory: DiscoveryInventory | None,
    *,
    queue_processor: PropertyWorkQueueProcessor | None,
    scrape_error: ScrapeError | None,
    run_aborted: bool,
) -> bool:
    """Combine discovery completeness with queue-processing success for run-complete."""
    discovery_complete = resolve_is_complete(inventory)
    if not discovery_complete:
        return False
    if scrape_error is not None or run_aborted:
        return False
    if queue_processor is None:
        # No worker drain in this mode — discovery completeness alone applies.
        return discovery_complete
    state = queue_processor.state
    metrics = scraper.run_metrics
    if metrics.queue_dead_lettered_count > 0:
        metrics.queue_run_downgraded_complete = True
        scraper.logger.warning(
            "Run isComplete downgraded: queue_dead_lettered_count=%s",
            metrics.queue_dead_lettered_count,
        )
        return False
    if state.final_drain_timed_out:
        metrics.queue_run_downgraded_complete = True
        scraper.logger.warning("Run isComplete downgraded: final queue drain timed out")
        return False
    if (
        state.circuit_breaker_tripped
        or state.mapping_breaker_tripped
        or state.aborted_run
    ):
        metrics.queue_run_downgraded_complete = True
        return False
    return True


def discovery_inventory_for(
    scraper: BaankNetScraper,
) -> DiscoveryInventory | None:
    discovery = scraper.last_discovery
    if discovery is None:
        return None
    return discovery_inventory(
        run_state=discovery.run_state,
        is_complete=discovery.is_complete,
        discovered_count=discovery.discovered_count,
    )


def build_run_failure_reporter(
    scraper: BaankNetScraper,
    sink: BatchSink,
    *,
    client_run_id: str,
) -> RunFailureReporter | None:
    if not isinstance(sink, HttpBatchSink):
        return None

    def report(context: RunFailureContext) -> None:
        report_run_failure(
            sink,
            client_run_id=client_run_id,
            error_code=context.error_code,
            message=context.message,
            last_attempted_sequence=context.last_attempted_sequence,
            logger=scraper.logger,
        )

    return report


def report_run_complete(
    scraper: BaankNetScraper,
    sink: HttpBatchSink,
    summary: BatchRunSummary,
    inventory: DiscoveryInventory | None,
) -> bool:
    request = build_run_complete_request(
        ended_at=datetime.now(timezone.utc).replace(microsecond=0),
        summary=summary,
        inventory=inventory,
    )
    accepted_request = report_run_complete_with_retry(
        sink,
        request,
        idempotency_key=f"{summary.client_run_id}:complete",
        client_run_id=summary.client_run_id,
        logger=scraper.logger,
        max_attempts=scraper.settings.ingestion_run_complete_max_attempts,
        request_path=run_artifact_path(scraper.checkpoint_dir, summary.client_run_id, ".complete_req.json"),
    )
    if accepted_request is not None:
        apply_accepted_complete_request(summary, accepted_request)
        scraper.logger.info(
            "Run-complete request sent for clientRunId=%s (reportIsComplete=%s)",
            summary.client_run_id,
            accepted_request.get("isComplete", summary.is_complete),
        )

    return accepted_request is not None


def batch_run_state(scraper: BaankNetScraper) -> str:
    discovery = scraper.last_discovery
    if discovery is None:
        return "complete"
    if discovery.run_state == "failed":
        return "failed"
    if not discovery.is_complete:
        return "partial"
    return "complete"
