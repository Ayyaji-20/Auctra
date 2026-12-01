# Crawl open/close/execute orchestration for BaankNetScraper.

from __future__ import annotations

import time
from collections.abc import Callable
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
from typing import TYPE_CHECKING

from models.auction import AuctionSubmission
from scrapers.base.exceptions import CrawlCancelledError, CrawlPausedError, ScrapeError
from scrapers.sources.baank_net.checkpoint import CheckpointError
from scrapers.sources.baank_net.run_metrics import record_queue_enqueued
from scrapers.sources.baank_net.handoff import HandoffError
from scrapers.sinks.http_batch import HttpBatchSink
from scrapers.sources.baank_net.constants import SOURCE_LISTING_PREFIX
from scrapers.sources.baank_net.models import BaankNetListingRef
from scrapers.sources.baank_net.run.context import CrawlRunContext, elapsed_seconds
from scrapers.sources.baank_net.listener.processor import (
    PropertyWorkQueueProcessor,
    assert_queue_empty_for_new_run,
)
from utils.shutdown import ShutdownFlag
from scrapers.sources.baank_net.messages import PropertyWorkItem

if TYPE_CHECKING:
    from scrapers.sources.baank_net.scraper import BaankNetScraper


def open_crawl_run_context(
    scraper: BaankNetScraper,
    *,
    drain_queue: bool,
    collect: bool = True,
) -> CrawlRunContext:
    checkpoint_store = scraper._create_checkpoint_store()
    identity = scraper._resolve_run_identity(checkpoint_store)
    checkpoint_dir = getattr(checkpoint_store, "checkpoint_dir", None) or scraper.checkpoint_dir
    recovery_key = sha256(identity.client_run_id.encode("utf-8")).hexdigest()
    recovery_dir = Path(checkpoint_dir) / "worker-recovery" / recovery_key
    # The daemon only enqueues, so the listener's in-flight hand-off journal isn't its business;
    # a one-shot run submits its own batches and must not continue over its own leftovers.
    blocking = [
        path for path in recovery_dir.glob("*.json")
        if drain_queue or not path.name.startswith("batch-")
    ]
    if blocking:
        raise ScrapeError(
            f"Run {identity.client_run_id} requires reconciliation from {recovery_dir}: "
            f"checkpointctl --source baanknet reconcile --run-id {identity.client_run_id}"
        )
    batch_sink = scraper._create_batch_sink(identity)
    scraper.logger.info(
        "Ingestion sink: %s",
        "http" if isinstance(batch_sink, HttpBatchSink) else "local-json",
    )
    scraper._bind_server_crawl_run(checkpoint_store, batch_sink)
    scraper._asset_uploader = scraper._create_asset_uploader(batch_sink)

    work_queue = scraper._create_property_work_queue()
    if not scraper.settings.ingestion_resume_client_run_id:
        assert_queue_empty_for_new_run(work_queue, identity.client_run_id)
    scraper._active_queue_processor = None
    if drain_queue:
        shutdown = ShutdownFlag()
        shutdown.install()
        scraper._active_queue_processor = PropertyWorkQueueProcessor(
            settings=scraper.settings,
            queue=work_queue,
            processed_store=scraper._processed_marker_store(identity.client_run_id),
            metrics=scraper.run_metrics,
            logger=scraper.logger,
            client_run_id=identity.client_run_id,
            process_listing=lambda raw, pid, page: scraper._process_one_listing_ref(
                raw,
                pid,
                page,
                collect=collect,
            ),
            shutdown=shutdown,
            checkpoint_store=checkpoint_store,
            on_run_failure=scraper._build_run_failure_reporter(
                batch_sink,
                client_run_id=identity.client_run_id,
            ),
            on_dead_lettered=lambda: scraper._record_checkpoint_dead_letter(
                checkpoint_store,
                identity.client_run_id,
            ),
        )

    return CrawlRunContext(
        checkpoint_store=checkpoint_store,
        identity=identity,
        batch_sink=batch_sink,
        batch_buffer=scraper._create_batch_buffer(
            identity,
            batch_sink=batch_sink,
            starting_sequence=scraper._resolve_starting_batch_sequence(
                checkpoint_store,
                batch_sink,
                identity,
            ),
        ),
        handoff=scraper._create_handoff_coordinator(),
        observed_at=datetime.now(timezone.utc),
        work_queue=work_queue,
        drain_queue=drain_queue,
    )


def drain_work_queue_at_start(
    scraper: BaankNetScraper,
    ctx: CrawlRunContext,
) -> None:
    queue_processor = scraper._active_queue_processor
    if queue_processor is None:
        return
    if (
        ctx.work_queue.pending_count() == 0
        and ctx.work_queue.not_visible_count() == 0
    ):
        return
    scraper.logger.info("Draining queued properties before page enumeration")
    queue_processor.drain_until_idle(
        batch_buffer=ctx.batch_buffer,
        batch_sink=ctx.batch_sink,
        handoff=ctx.handoff,
        observed_at=ctx.observed_at,
        page=None,
        crawl_run_id=scraper.last_crawl_run_id,
        submit_incomplete_records=scraper.source_config.submit_incomplete_records,
    )
    scraper._submit_pending_batches(
        ctx.batch_buffer,
        ctx.batch_sink,
        handoff=ctx.handoff,
        page=None,
        queue_processor=queue_processor,
    )
    scraper._sync_checkpoint_batch_sequence(
        ctx.checkpoint_store,
        ctx.client_run_id,
        ctx.batch_buffer,
    )


def on_page_listings(
    scraper: BaankNetScraper,
    ctx: CrawlRunContext,
    collected: list[AuctionSubmission],
) -> Callable[[list[BaankNetListingRef], int], int]:
    # Enqueue property IDs; listing payload travels with the SQS message.

    def handler(refs: list[BaankNetListingRef], page: int) -> int:
        scraper._last_page_map_skips = 0
        _resolve_pending_enqueues(ctx)
        current = ctx.checkpoint_store.load(ctx.client_run_id)
        if current is None:
            raise CheckpointError("Cannot enqueue properties without a checkpoint")
        enqueued_ids = set(current.enqueued_ids)

        work_items: list[PropertyWorkItem] = []
        for ref in refs:
            if ref.raw_source is None:
                continue
            if ref.property_detail_id in enqueued_ids:
                continue
            enqueued_ids.add(ref.property_detail_id)
            work_items.append(
                PropertyWorkItem(
                    client_run_id=ctx.client_run_id,
                    property_detail_id=ref.property_detail_id,
                    discovered_on_page=page,
                    listing=dict(ref.raw_source),
                )
            )
        if not work_items:
            return 0

        saved = ctx.checkpoint_store.update(
            ctx.client_run_id,
            lambda checkpoint: checkpoint.with_pending_enqueues(
                {item.property_detail_id: item.to_wire() for item in work_items}
            ),
        )
        if saved is None:
            raise CheckpointError("Checkpoint disappeared before enqueue")
        _resolve_pending_enqueues(ctx)
        scraper.last_checkpoint = ctx.checkpoint_store.load(ctx.client_run_id)

        record_queue_enqueued(scraper.run_metrics, len(work_items))
        scraper.logger.info(
            "Enqueued %s properties to SQS clientRunId=%s page=%s",
            len(work_items),
            ctx.client_run_id,
            page,
        )
        return len(work_items)

    return handler


def on_page_accepted(
    scraper: BaankNetScraper,
    ctx: CrawlRunContext,
    should_continue: Callable[[], bool] | None,
    collected: list[AuctionSubmission],
    *,
    collect: bool = True,
    max_collected: int | None = None,
) -> Callable[[int], None]:
    # Checkpoint enumeration, drain SQS, and flush accepted batches.

    def handler(page: int) -> None:
        current = ctx.checkpoint_store.load(ctx.client_run_id)
        if current is not None and current.status in ("cancelling", "cancelled"):
            raise CrawlCancelledError(
                f"Crawl run {ctx.client_run_id!r} has been cancelled (status={current.status!r})"
            )
        discovered_count = (
            scraper.last_discovery.discovered_count
            if scraper.last_discovery is not None
            else None
        )
        scraper._advance_checkpoint_after_enumeration(
            ctx.checkpoint_store,
            client_run_id=ctx.client_run_id,
            completed_page=page,
            discovered_count=discovered_count,
        )
        if scraper._active_queue_processor is not None:
            scraper._active_queue_processor.drain_until_idle(
                batch_buffer=ctx.batch_buffer,
                batch_sink=ctx.batch_sink,
                handoff=ctx.handoff,
                observed_at=ctx.observed_at,
                page=page,
                crawl_run_id=scraper.last_crawl_run_id,
                submit_incomplete_records=scraper.source_config.submit_incomplete_records,
            )
            if collect:
                if max_collected is None:
                    collected.extend(scraper._drained_auctions)
                elif len(collected) < max_collected:
                    remaining = max_collected - len(collected)
                    collected.extend(scraper._drained_auctions[:remaining])
            scraper._drained_auctions.clear()
            scraper._submit_pending_batches(
                ctx.batch_buffer,
                ctx.batch_sink,
                handoff=ctx.handoff,
                page=page,
                queue_processor=scraper._active_queue_processor,
            )
            scraper._sync_checkpoint_batch_sequence(
                ctx.checkpoint_store,
                ctx.client_run_id,
                ctx.batch_buffer,
            )
        if should_continue is not None and not should_continue():
            raise CrawlPausedError(
                "Scraper disabled by runtime policy after page checkpoint"
            )

    return handler


def close_crawl_run(
    scraper: BaankNetScraper,
    ctx: CrawlRunContext,
    *,
    scrape_error: ScrapeError | None,
    run_aborted: bool,
    started: float,
) -> None:
    # Always-run teardown: drain batches, report, and settle checkpoints.
    queue_processor = scraper._active_queue_processor
    if queue_processor is not None and queue_processor._worker_control.ownership_uncertain is True:
        queue_processor.preserve_uncertain_submission(ctx.batch_buffer, scraper.last_crawl_run_id)
        return
    if scrape_error is None and not run_aborted:
        finish_enumeration(scraper, ctx)
    if run_aborted or isinstance(scrape_error, HandoffError):
        if queue_processor is not None:
            queue_processor.abandon_pending_leases()
    if (
        scrape_error is None
        and not run_aborted
        and queue_processor is not None
    ):
        queue_processor.drain_until_idle(
            batch_buffer=ctx.batch_buffer,
            batch_sink=ctx.batch_sink,
            handoff=ctx.handoff,
            observed_at=ctx.observed_at,
            page=None,
            crawl_run_id=scraper.last_crawl_run_id,
            submit_incomplete_records=scraper.source_config.submit_incomplete_records,
        )
        queue_processor.drain_final(
            timeout_seconds=scraper.settings.sqs_final_drain_timeout_seconds,
        )
    if ctx.drain_queue and scrape_error is None and not run_aborted:
        scraper._submit_pending_batches(
            ctx.batch_buffer,
            ctx.batch_sink,
            handoff=ctx.handoff,
            page=None,
            queue_processor=queue_processor,
        )
        checkpoint = ctx.checkpoint_store.load(ctx.client_run_id)
        if queue_processor is not None:
            queue_processor._processed_store.flush()
        if (
            checkpoint is None
            or queue_processor is None
            or not checkpoint.accounts_for(queue_processor._processed_store.outcomes)
        ):
            scrape_error = ScrapeError(
                "Expected property identities lack durable terminal accounting"
            )
            scraper.logger.error("%s clientRunId=%s", scrape_error, ctx.client_run_id)
    completion_confirmed = False
    if ctx.drain_queue:
        completion_confirmed = scraper._finalize_batch_handoff(
            ctx.batch_buffer,
            ctx.batch_sink,
            handoff=ctx.handoff,
            scrape_error=scrape_error,
            run_aborted=run_aborted,
            checkpoint_store=ctx.checkpoint_store,
            client_run_id=ctx.client_run_id,
            queue_processor=queue_processor,
        )
    if scrape_error is None and not run_aborted:
        if ctx.drain_queue and completion_confirmed:
            batch = scraper.last_batch_run
            completed = ctx.checkpoint_store.finalize(
                ctx.client_run_id,
                ended_at=datetime.now(timezone.utc)
                .replace(microsecond=0)
                .isoformat(),
                discovered_count=(
                    batch.discovered_count if batch is not None else None
                ),
                submitted_record_count=(
                    batch.submitted_record_count if batch is not None else None
                ),
                locally_rejected_count=(
                    batch.locally_rejected_count if batch is not None else None
                ),
                is_complete=batch.is_complete if batch is not None else None,
                last_accepted_batch_sequence=(
                    batch.last_sequence if batch is not None else None
                ),
            )
            scraper.last_checkpoint = completed
    settle_final_discovery(scraper, run_aborted=run_aborted, started=started)


def settle_final_discovery(
    scraper: BaankNetScraper,
    *,
    run_aborted: bool,
    started: float,
) -> None:
    discovery = scraper.last_discovery
    if discovery is None:
        return
    if run_aborted:
        discovery.run_state = "aborted"
        discovery.is_complete = False
        discovery.stop_reason = "interrupted"
    discovery.duration_seconds = elapsed_seconds(started)


def _resolve_pending_enqueues(ctx: CrawlRunContext) -> None:
    checkpoint = ctx.checkpoint_store.load(ctx.client_run_id)
    if checkpoint is None:
        raise CheckpointError("Cannot resolve enqueue attempts without a checkpoint")
    if checkpoint.status in ("cancelling", "cancelled"):
        raise CrawlCancelledError(f"Crawl run {ctx.client_run_id!r} is cancelled")
    if not checkpoint.pending_enqueues:
        return
    items = [PropertyWorkItem.from_wire(wire) for wire in checkpoint.pending_enqueues.values()]
    # Replay pending sends; workers deduplicate ambiguous enqueue attempts.
    ctx.work_queue.enqueue_many(items)
    saved = ctx.checkpoint_store.update(
        ctx.client_run_id,
        lambda current: current.with_enqueued_ids([item.property_detail_id for item in items]),
    )
    if saved is None:
        raise CheckpointError("Checkpoint disappeared after enqueue")


def finish_enumeration(
    scraper: BaankNetScraper,
    ctx: CrawlRunContext,
) -> None:
    # Mark discovery done and tell workers they may report run-complete.
    discovery = scraper.last_discovery
    is_complete = bool(discovery is not None and discovery.is_complete)
    _resolve_pending_enqueues(ctx)
    current = ctx.checkpoint_store.load(ctx.client_run_id)
    if current is None:
        raise CheckpointError("Cannot seal identities without a checkpoint")
    if current.recovery_problem is not None:
        raise CheckpointError(current.recovery_problem)
    discovered_count = (
        discovery.discovered_count if discovery is not None else current.discovered_count
    )
    if current.enumeration_complete:
        scraper.logger.info(
            "Enumeration already complete for clientRunId=%s; "
            "not enqueueing another marker",
            ctx.client_run_id,
        )
        scraper.last_checkpoint = current
        return

    def mutate(checkpoint):
        return checkpoint.mark_enumeration_complete(
            discovered_count=discovered_count,
            is_complete=is_complete,
        )

    updated = ctx.checkpoint_store.update(ctx.client_run_id, mutate)
    if updated is None:
        raise CheckpointError("Checkpoint disappeared before sealing identities")
    if updated.status in ("cancelling", "cancelled"):
        raise CrawlCancelledError(f"Crawl run {ctx.client_run_id!r} is cancelled")
    scraper.last_checkpoint = updated
    # Persist the seal and enumeration state together before publishing a marker.
    ctx.work_queue.enqueue_many(
        [PropertyWorkItem.enumeration_complete(
            client_run_id=ctx.client_run_id,
            discovered_count=discovered_count if discovered_count is not None else 0,
            is_complete=is_complete,
        )]
    )
    scraper.logger.info(
        "Enumeration finished for clientRunId=%s discovered=%s isComplete=%s "
        "(enumeration_complete marker enqueued)",
        ctx.client_run_id,
        discovered_count,
        is_complete,
    )


def execute_crawl(
    scraper: BaankNetScraper,
    *,
    should_continue: Callable[[], bool] | None = None,
    drain_queue: bool,
    collect: bool = True,
    max_collected: int | None = None,
) -> list[AuctionSubmission]:
    source_cfg = getattr(scraper, "source_config", None)
    should_collect = (
        collect
        and (getattr(source_cfg, "retain_inline_submissions", True) if source_cfg is not None else True)
    )
    effective_max = (
        max_collected
        if max_collected is not None
        else (getattr(source_cfg, "max_inline_submissions", None) if source_cfg is not None else None)
    )
    started = time.monotonic()
    auctions: list[AuctionSubmission] = []
    ctx = open_crawl_run_context(
        scraper,
        drain_queue=drain_queue,
        collect=should_collect,
    )
    scraper._active_client_run_id = ctx.client_run_id
    scraper._active_checkpoint_store = ctx.checkpoint_store
    scrape_error: ScrapeError | None = None
    run_aborted = False

    scraper._begin_crawl_run()
    scraper.logger.info(
        "Run started: clientRunId=%s source=%s resumed=%s collect=%s maxCollected=%s",
        ctx.client_run_id,
        SOURCE_LISTING_PREFIX,
        ctx.identity.starting_batch_sequence > 1,
        should_collect,
        effective_max,
    )
    try:
        try:
            drain_work_queue_at_start(scraper, ctx)
            scraper.discover(
                start_page=ctx.identity.start_page,
                on_page_listings=on_page_listings(scraper, ctx, auctions),
                on_page_accepted=on_page_accepted(
                    scraper,
                    ctx,
                    should_continue,
                    auctions,
                    collect=should_collect,
                    max_collected=effective_max,
                ),
            )
        except ScrapeError as exc:
            scrape_error = exc
            if isinstance(exc, HandoffError):
                scraper.last_handoff_failure = exc.failure
            raise
        except Exception as exc:
            # A failed enqueue or checkpoint write must not finalize discovery
            scrape_error = ScrapeError(str(exc))
            raise
        return auctions
    except (KeyboardInterrupt, SystemExit):
        run_aborted = True
        raise
    finally:
        close_crawl_run(
            scraper,
            ctx,
            scrape_error=scrape_error,
            run_aborted=run_aborted,
            started=started,
        )
