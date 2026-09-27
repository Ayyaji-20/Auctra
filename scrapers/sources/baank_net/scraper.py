from __future__ import annotations

import time
import uuid
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path
from typing import ClassVar
from urllib.parse import urlencode

from config.settings import Settings
from ingestion.v1.batching import BatchBuffer, BatchRunSummary
from ingestion.v1.constants import CONTRACT_VERSION
from ingestion.assets import RecordAssetUploader
from scrapers.sources.baank_net.source_snapshot import BaankNetSourceSnapshot
from ingestion.v1.inventory import (
    DiscoveryInventory,
)
from models.auction import AuctionSubmission
from scrapers.base.base_scraper import BaseScraper
from scrapers.base.exceptions import CrawlPausedError, ScrapeError
from scrapers.crawl.checkpoint import CheckpointError, CheckpointStore, CrawlCheckpoint
from scrapers.crawl.local_checkpoint import LocalFileCheckpointStore
from scrapers.crawl.run_metrics import (
    RunMetrics,
    record_queue_enqueued,
    record_source_http_retry,
)
from scrapers.crawl.run_state import CrawlRunState
from scrapers.handoff import HandoffError, HandoffFailure, PageHandoffCoordinator
from scrapers.sinks.base import BatchSink, ServerBoundSink
from scrapers.sinks.factory import RunStartSpec, create_batch_sink
from scrapers.sinks.http_batch import HttpBatchSink
from scrapers.sinks.local_json import LocalJsonBatchSink, max_accepted_batch_sequence
from scrapers.workqueue.factory import create_property_work_queue
from scrapers.workqueue.base import PropertyWorkQueue
from scrapers.workqueue.models import PropertyWorkItem
from scrapers.workqueue.stores import ProcessedMarkerStore
from scrapers.workqueue.processor import (
    PropertyWorkQueueProcessor,
    RunFailureReporter,
    assert_no_foreign_run_messages,
)
from scrapers.workqueue.shutdown import ShutdownSignal
from scrapers.workers.session import WorkerRunSession, WorkerSessionRegistry
from scrapers.sources.baank_net.config import BaankNetConfig
from scrapers.sources.baank_net.config_loader import load_baank_net_config
from scrapers.sources.baank_net.constants import (
    API_BASE_URL,
    OUTPUT_FILE,
    SOURCE_LISTING_PREFIX,
)
from scrapers.sources.baank_net.crawl_context import (
    CrawlRunContext,
    DiscoveryProgress,
    DiscoveryStop,
    elapsed_seconds,
)
from scrapers.sources.baank_net import detail_fetch
from scrapers.sources.baank_net import discovery_walk
from scrapers.sources.baank_net import discovery_persistence
from scrapers.sources.baank_net import listing_pipeline
from scrapers.sources.baank_net import request_builder
from scrapers.sources.baank_net import run_finalization
from scrapers.sources.baank_net.models import BaankNetListingRef, CrawlRunIdentity, DiscoveryPageResult, DiscoveryRunResult, RunState
from scrapers.sources.baank_net.record_mapper import (
    MappingIssue,
)
from scrapers.sources.baank_net import page_parser
from scrapers.sources.baank_net.parsing import extract_properties
from services.auctra_api import AuctraApiError
from utils.http_client import HttpError, HttpResponse
from utils.json_types import JsonValue, QueryParamValue
from utils.logger import redact_url
from utils.rate_limiter import RequestPace, TieredRateLimiter

class BaankNetScraper(BaseScraper):
    scraper_name: ClassVar[str] = "baank_net"
    endpoint: ClassVar[str] = API_BASE_URL
    requires_api_key: ClassVar[bool] = False

    def __init__(
        self,
        settings: Settings,
        *,
        source_config: BaankNetConfig | None = None,
        batch_sink_factory: Callable[[str], BatchSink] | None = None,
        checkpoint_store_factory: Callable[[], CheckpointStore] | None = None,
        property_work_queue_factory: Callable[[], PropertyWorkQueue] | None = None,
    ):
        self.source_config = source_config or load_baank_net_config(settings)
        super().__init__(settings)
        self.output_file = OUTPUT_FILE
        self.output_root = Path(self.source_config.output_dir)
        self.checkpoint_dir = self.output_root / "checkpoints"
        self.batch_output_dir = self.output_root / "batches"
        self.last_discovery: DiscoveryRunResult | None = None
        self.last_batch_run: BatchRunSummary | None = None
        self.last_checkpoint: CrawlCheckpoint | None = None
        self.last_crawl_run_id: str | None = None
        self.last_handoff_failure: HandoffFailure | None = None
        self.mapping_errors: list[dict[str, JsonValue]] = []
        self.local_skip_count = 0
        self.run_metrics = RunMetrics()
        self.http.on_retry = lambda: record_source_http_retry(self.run_metrics)
        self._last_page_map_skips = 0
        self.crawl_run: CrawlRunState | None = None
        self._batch_sink_factory = batch_sink_factory
        self._checkpoint_store_factory = checkpoint_store_factory
        self._property_work_queue_factory = property_work_queue_factory
        self._active_client_run_id: str | None = None
        self._active_checkpoint_store: CheckpointStore | None = None
        self._drained_auctions: list[AuctionSubmission] = []
        self._asset_uploader: RecordAssetUploader | None = None
        self._request_pacing = TieredRateLimiter(
            listing_delay_seconds=self.source_config.listing_request_delay_seconds,
            detail_delay_seconds=self.source_config.detail_request_delay_seconds,
            jitter_min_seconds=self.source_config.jitter_min_seconds,
            jitter_max_seconds=self.source_config.jitter_max_seconds,
        )

    # Crawl filters come from source_config only.

    @property
    def city_id(self) -> int | None:
        return self.source_config.city_id

    @property
    def city_name(self) -> str | None:
        return self.source_config.city_name

    @property
    def bank_id(self) -> int | None:
        return self.source_config.bank_id

    @property
    def bank_name(self) -> str | None:
        return self.source_config.bank_name

    @property
    def start_page(self) -> int:
        return self.source_config.start_page

    @property
    def page_size(self) -> int:
        return self.source_config.page_size

    @property
    def end_page(self) -> int | None:
        return self.source_config.end_page

    @property
    def max_pages(self) -> int | None:
        return self.source_config.max_pages

    def resolve_request_delay_seconds(self, settings: Settings) -> float:
        return self.source_config.listing_request_delay_seconds

    def resolve_request_jitter(self, settings: Settings) -> tuple[float, float]:
        return (
            self.source_config.jitter_min_seconds,
            self.source_config.jitter_max_seconds,
        )

    def fetch(
        self,
        path: str = "",
        *,
        method: str = "GET",
        pace: RequestPace = "listing",
        headers: dict[str, str] | None = None,
        params: dict[str, QueryParamValue] | None = None,
        body: JsonValue = None,
    ) -> HttpResponse:
        self._request_pacing.wait(
            pace=pace,
            should_stop=self.rate_limit_should_stop,
        )

        req_headers = self.build_headers()
        if headers:
            req_headers.update(headers)

        actual_params = self.build_params() if params is None else params
        if actual_params:
            query_string = urlencode(
                {key: str(value) for key, value in actual_params.items()}
            )
            separator = "&" if "?" in path else "?"
            path = f"{path}{separator}{query_string}"

        logged_url = redact_url(
            f"{self.endpoint.rstrip('/')}/{path.lstrip('/')}" if path else self.endpoint
        )
        self.logger.info("Fetching: %s %s", method, logged_url)

        try:
            method_upper = method.upper()
            if method_upper == "GET":
                return self.http.get(path, headers=req_headers)
            if method_upper == "POST":
                actual_body = self.build_payload() if body is None else body
                return self.http.post(path, body=actual_body, headers=req_headers)
            raise ValueError(f"Unsupported HTTP method: {method}")
        except HttpError as exc:
            self.logger.error("HTTP fetch failed: %s", exc)
            raise ScrapeError(f"HTTP request failed: {exc}") from exc

    def _run_discovery_path(self, client_run_id: str) -> Path:
        return discovery_persistence.run_discovery_path(
            self.output_root,
            client_run_id,
        )

    def _find_legacy_discovery_file(self, client_run_id: str) -> Path | None:
        """Locate output from the layouts used before the source output root."""
        return discovery_persistence.find_legacy_discovery_file(client_run_id)

    def _configure_run_output_file(self, client_run_id: str) -> None:
        """Use one discovery file per run unless a caller explicitly supplied a path."""
        discovery_persistence.configure_run_output_file(self, client_run_id)

    def _begin_crawl_run(self) -> CrawlRunState:
        self.crawl_run = CrawlRunState(source_name=SOURCE_LISTING_PREFIX)
        return self.crawl_run

    def _admit_listing_refs(
        self,
        crawl_run: CrawlRunState,
        listing_refs: list[BaankNetListingRef],
    ) -> list[BaankNetListingRef]:
        admitted: list[BaankNetListingRef] = []
        for ref in listing_refs:
            if crawl_run.try_admit_listing(ref.property_detail_id):
                admitted.append(ref)
                continue
            self.logger.warning(
                "Skipping duplicate BaankNet property %s from page %s",
                ref.property_detail_id,
                ref.discovered_on_page,
            )
        return admitted

    def build_headers(self) -> dict[str, str]:
        return request_builder.listing_headers()

    def build_payload(self, page: int | None = None) -> JsonValue:
        return request_builder.listing_payload(self.source_config, page)

    def _launch_filters_active(self) -> bool:
        return request_builder.launch_filters_active(self.source_config)

    def _launch_scope_filters(self) -> dict[str, JsonValue]:
        return request_builder.launch_scope_filters(self.source_config)

    def _persistent_filters(self) -> dict[str, JsonValue]:
        return request_builder.persistent_filters(self.source_config)

    def _discovery_filters(self) -> dict[str, JsonValue]:
        return request_builder.discovery_filters(self.source_config)

    def _start_discovery_progress(
        self,
        crawl_run: CrawlRunState,
        *,
        initial_page: int,
        resume_requested: bool,
    ) -> DiscoveryProgress:
        """Seed the accumulator, replaying prior output when resuming a run."""
        return discovery_walk.start_discovery_progress(
            self,
            crawl_run,
            initial_page=initial_page,
            resume_requested=resume_requested,
        )

    def _publish_discovery(
        self,
        progress: DiscoveryProgress,
        crawl_run: CrawlRunState,
        *,
        run_state: RunState,
        is_complete: bool,
        stop_reason: str,
        duration_seconds: float,
        error: str | None = None,
    ) -> DiscoveryRunResult:
        """Record current progress as `last_discovery` and flush it to disk."""
        return discovery_walk.publish_discovery(
            self,
            progress,
            crawl_run,
            run_state=run_state,
            is_complete=is_complete,
            stop_reason=stop_reason,
            duration_seconds=duration_seconds,
            error=error,
        )

    def _publish_running_discovery(
        self,
        progress: DiscoveryProgress,
        crawl_run: CrawlRunState,
        *,
        duration_seconds: float,
    ) -> DiscoveryRunResult:
        return discovery_walk.publish_running_discovery(
            self,
            progress,
            crawl_run,
            duration_seconds=duration_seconds,
        )

    def _fetch_discovery_page(self, page: int) -> DiscoveryPageResult:
        return discovery_walk.fetch_discovery_page(self, page)

    def _absorb_discovery_page(
        self,
        crawl_run: CrawlRunState,
        progress: DiscoveryProgress,
        page_result: DiscoveryPageResult,
        *,
        page: int,
        on_page_listings: Callable[[list[BaankNetListingRef], int], None] | None,
    ) -> None:
        """Admit one page's refs, hand them to the consumer, and fold them in."""
        discovery_walk.absorb_discovery_page(
            self,
            crawl_run,
            progress,
            page_result,
            page=page,
            on_page_listings=on_page_listings,
        )

    def _resolve_discovery_stop(
        self,
        page_result: DiscoveryPageResult,
        *,
        page: int,
    ) -> DiscoveryStop | None:
        """Decide whether the walk ends after this page. None means continue."""
        return discovery_walk.resolve_discovery_stop(self, page_result, page=page)

    def _walk_discovery_pages(
        self,
        crawl_run: CrawlRunState,
        progress: DiscoveryProgress,
        *,
        first_page: int,
        started: float,
        on_page_listings: Callable[[list[BaankNetListingRef], int], None] | None,
        on_page_accepted: Callable[[int], None] | None,
    ) -> DiscoveryStop:
        """Fetch, absorb, and checkpoint pages until a stop condition is met."""
        return discovery_walk.walk_discovery_pages(
            self,
            crawl_run,
            progress,
            first_page=first_page,
            started=started,
            on_page_listings=on_page_listings,
            on_page_accepted=on_page_accepted,
        )

    def _log_discovery_finished(self, result: DiscoveryRunResult) -> None:
        discovery_walk.log_discovery_finished(self, result)

    def discover(
        self,
        *,
        start_page: int | None = None,
        on_page_listings: Callable[[list[BaankNetListingRef], int], None]
        | None = None,
        on_page_accepted: Callable[[int], None] | None = None,
    ) -> DiscoveryRunResult:
        """Walk listing pages one at a time and emit listing references."""
        return discovery_walk.discover(
            self,
            start_page=start_page,
            on_page_listings=on_page_listings,
            on_page_accepted=on_page_accepted,
        )

    def _seed_progress_from_resume(self) -> DiscoveryProgress | None:
        return discovery_walk.seed_progress_from_resume(self)

    def _walk_listing_discovery(
        self,
        *,
        start_page: int | None = None,
        on_page_listings: Callable[[list[BaankNetListingRef], int], None]
        | None = None,
        on_page_accepted: Callable[[int], None] | None = None,
        seed_progress: DiscoveryProgress | None = None,
    ) -> DiscoveryRunResult:
        """Walk BaankNet listing pages for the current crawl."""
        return discovery_walk.walk_listing_discovery(
            self,
            start_page=start_page,
            on_page_listings=on_page_listings,
            on_page_accepted=on_page_accepted,
            seed_progress=seed_progress,
        )

    def _open_crawl_run_context(self, *, drain_queue: bool) -> CrawlRunContext:
        checkpoint_store = self._create_checkpoint_store()
        identity = self._resolve_run_identity(checkpoint_store)
        self._configure_run_output_file(identity.client_run_id)

        batch_sink = self._create_batch_sink(identity)
        self.logger.info(
            "Ingestion sink: %s",
            "http" if isinstance(batch_sink, HttpBatchSink) else "local-json",
        )
        self._bind_server_crawl_run(checkpoint_store, batch_sink)
        self._asset_uploader = self._create_asset_uploader(batch_sink)

        work_queue = self._create_property_work_queue()
        assert_no_foreign_run_messages(work_queue, identity.client_run_id)
        queue_processor: PropertyWorkQueueProcessor | None = None
        if drain_queue:
            shutdown = ShutdownSignal()
            shutdown.install_handlers()
            queue_processor = PropertyWorkQueueProcessor(
                settings=self.settings,
                queue=work_queue,
                processed_store=self._processed_marker_store(identity.client_run_id),
                metrics=self.run_metrics,
                logger=self.logger,
                client_run_id=identity.client_run_id,
                process_listing=lambda raw, pid, page: self._process_one_listing_ref(
                    raw,
                    pid,
                    page,
                    collect=True,
                ),
                shutdown=shutdown,
                on_run_failure=self._build_run_failure_reporter(
                    batch_sink,
                    client_run_id=identity.client_run_id,
                ),
            )

        return CrawlRunContext(
            checkpoint_store=checkpoint_store,
            identity=identity,
            batch_sink=batch_sink,
            batch_buffer=self._create_batch_buffer(
                identity,
                batch_sink=batch_sink,
                starting_sequence=self._resolve_starting_batch_sequence(
                    checkpoint_store,
                    batch_sink,
                    identity,
                ),
            ),
            handoff=self._create_handoff_coordinator(),
            observed_at=datetime.now(timezone.utc),
            work_queue=work_queue,
            drain_queue=drain_queue,
            queue_processor=queue_processor,
        )

    def _drain_work_queue_at_start(self, ctx: CrawlRunContext) -> None:
        if ctx.queue_processor is None:
            return
        if (
            ctx.work_queue.pending_count() == 0
            and ctx.work_queue.not_visible_count() == 0
        ):
            return
        self.logger.info("Draining queued properties before page enumeration")
        ctx.queue_processor.drain_until_idle(
            batch_buffer=ctx.batch_buffer,
            batch_sink=ctx.batch_sink,
            handoff=ctx.handoff,
            observed_at=ctx.observed_at,
            page=None,
            crawl_run_id=self.last_crawl_run_id,
            submit_incomplete_records=self.source_config.submit_incomplete_records,
        )
        self._submit_pending_batches(
            ctx.batch_buffer,
            ctx.batch_sink,
            handoff=ctx.handoff,
            page=None,
            queue_processor=ctx.queue_processor,
        )
        self._sync_checkpoint_batch_sequence(
            ctx.checkpoint_store,
            ctx.client_run_id,
            ctx.batch_buffer,
        )

    def _on_page_listings(
        self,
        ctx: CrawlRunContext,
        collected: list[AuctionSubmission],
    ) -> Callable[[list[BaankNetListingRef], int], None]:
        """Enqueue property IDs; listing payload travels with the SQS message."""

        def handler(refs: list[BaankNetListingRef], page: int) -> None:
            self._last_page_map_skips = 0
            if not refs:
                return
            work_items: list[PropertyWorkItem] = []
            for ref in refs:
                if ref.raw_source is None:
                    continue
                work_items.append(
                    PropertyWorkItem(
                        client_run_id=ctx.client_run_id,
                        property_detail_id=ref.property_detail_id,
                        discovered_on_page=page,
                        listing=dict(ref.raw_source),
                    )
                )
            if not work_items:
                return
            ctx.work_queue.enqueue_many(work_items)
            record_queue_enqueued(self.run_metrics, len(work_items))
            self.logger.info(
                "Enqueued %s properties to SQS clientRunId=%s page=%s",
                len(work_items),
                ctx.client_run_id,
                page,
            )

        return handler

    def _on_page_accepted(
        self,
        ctx: CrawlRunContext,
        should_continue: Callable[[], bool] | None,
        collected: list[AuctionSubmission],
    ) -> Callable[[int], None]:
        """Checkpoint enumeration, drain SQS, and flush accepted batches."""

        def handler(page: int) -> None:
            self._advance_checkpoint_after_enumeration(
                ctx.checkpoint_store,
                client_run_id=ctx.client_run_id,
                completed_page=page,
            )
            if ctx.queue_processor is not None:
                ctx.queue_processor.drain_until_idle(
                    batch_buffer=ctx.batch_buffer,
                    batch_sink=ctx.batch_sink,
                    handoff=ctx.handoff,
                    observed_at=ctx.observed_at,
                    page=page,
                    crawl_run_id=self.last_crawl_run_id,
                    submit_incomplete_records=self.source_config.submit_incomplete_records,
                )
                collected.extend(self._drained_auctions)
                self._drained_auctions.clear()
                self._submit_pending_batches(
                    ctx.batch_buffer,
                    ctx.batch_sink,
                    handoff=ctx.handoff,
                    page=page,
                    queue_processor=ctx.queue_processor,
                )
                self._sync_checkpoint_batch_sequence(
                    ctx.checkpoint_store,
                    ctx.client_run_id,
                    ctx.batch_buffer,
                )
            if should_continue is not None and not should_continue():
                raise CrawlPausedError(
                    "Scraper disabled by runtime policy after page checkpoint"
                )

        return handler

    def _close_crawl_run(
        self,
        ctx: CrawlRunContext,
        *,
        scrape_error: ScrapeError | None,
        run_aborted: bool,
        started: float,
    ) -> None:
        """Always-run teardown: drain batches, report, and settle checkpoints."""
        if run_aborted or isinstance(scrape_error, HandoffError):
            if ctx.queue_processor is not None:
                ctx.queue_processor.abandon_pending_leases()
        if (
            scrape_error is None
            and not run_aborted
            and ctx.queue_processor is not None
        ):
            ctx.queue_processor.drain_until_idle(
                batch_buffer=ctx.batch_buffer,
                batch_sink=ctx.batch_sink,
                handoff=ctx.handoff,
                observed_at=ctx.observed_at,
                page=None,
                crawl_run_id=self.last_crawl_run_id,
                submit_incomplete_records=self.source_config.submit_incomplete_records,
            )
            ctx.queue_processor.drain_final(
                timeout_seconds=self.settings.sqs_final_drain_timeout_seconds,
            )
        if ctx.drain_queue:
            self._finalize_batch_handoff(
                ctx.batch_buffer,
                ctx.batch_sink,
                handoff=ctx.handoff,
                scrape_error=scrape_error,
                run_aborted=run_aborted,
                checkpoint_store=ctx.checkpoint_store,
                client_run_id=ctx.client_run_id,
                queue_processor=ctx.queue_processor,
            )
        if scrape_error is None and not run_aborted:
            if ctx.drain_queue:
                batch = self.last_batch_run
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
                self.last_checkpoint = completed
            else:
                self._finish_enumeration(ctx)
        self._settle_final_discovery(run_aborted=run_aborted, started=started)

    def _settle_final_discovery(self, *, run_aborted: bool, started: float) -> None:
        discovery = self.last_discovery
        if discovery is None:
            return
        if run_aborted:
            discovery.run_state = "aborted"
            discovery.is_complete = False
            discovery.stop_reason = "interrupted"
        discovery.duration_seconds = elapsed_seconds(started)
        self.save_discovery_summary(discovery)

    def _finish_enumeration(self, ctx: CrawlRunContext) -> None:
        """Mark discovery done and tell workers they may report run-complete."""
        discovery = self.last_discovery
        discovered_count = len(discovery.listing_refs) if discovery is not None else 0
        is_complete = bool(discovery is not None and discovery.is_complete)
        current = self.last_checkpoint
        if current is not None and current.enumeration_complete:
            self.logger.info(
                "Enumeration already complete for clientRunId=%s; "
                "not enqueueing another marker",
                ctx.client_run_id,
            )
            return
        ctx.work_queue.enqueue_many(
            [
                PropertyWorkItem.enumeration_complete(
                    client_run_id=ctx.client_run_id,
                    discovered_count=discovered_count,
                    is_complete=is_complete,
                )
            ]
        )
        if current is None:
            return
        updated = current.mark_enumeration_complete()
        ctx.checkpoint_store.save(updated)
        self.last_checkpoint = updated
        self.logger.info(
            "Enumeration finished for clientRunId=%s discovered=%s isComplete=%s "
            "(enumeration_complete marker enqueued)",
            ctx.client_run_id,
            discovered_count,
            is_complete,
        )

    def enumerate_inventory(
        self,
        *,
        should_continue: Callable[[], bool] | None = None,
    ) -> list[AuctionSubmission]:
        """Discover listings and enqueue property IDs; workers process the queue."""
        return self._execute_crawl(
            should_continue=should_continue,
            drain_queue=False,
        )

    def scrape(
        self,
        *,
        should_continue: Callable[[], bool] | None = None,
    ) -> list[AuctionSubmission]:
        """Discover listings and drain the queue in this process (local/tests)."""
        return self._execute_crawl(
            should_continue=should_continue,
            drain_queue=True,
        )

    def _execute_crawl(
        self,
        *,
        should_continue: Callable[[], bool] | None = None,
        drain_queue: bool,
    ) -> list[AuctionSubmission]:
        started = time.monotonic()
        auctions: list[AuctionSubmission] = []
        ctx = self._open_crawl_run_context(drain_queue=drain_queue)
        self._active_client_run_id = ctx.client_run_id
        self._active_checkpoint_store = ctx.checkpoint_store
        scrape_error: ScrapeError | None = None
        run_aborted = False

        self._begin_crawl_run()
        self.logger.info(
            "Run started: clientRunId=%s source=%s resumed=%s",
            ctx.client_run_id,
            SOURCE_LISTING_PREFIX,
            ctx.identity.starting_batch_sequence > 1,
        )
        try:
            try:
                self._drain_work_queue_at_start(ctx)
                self.discover(
                    start_page=ctx.identity.start_page,
                    on_page_listings=self._on_page_listings(ctx, auctions),
                    on_page_accepted=self._on_page_accepted(ctx, should_continue, auctions),
                )
            except ScrapeError as exc:
                scrape_error = exc
                if isinstance(exc, HandoffError):
                    self.last_handoff_failure = exc.failure
                raise
            return auctions
        except (KeyboardInterrupt, SystemExit):
            run_aborted = True
            raise
        finally:
            self._close_crawl_run(
                ctx,
                scrape_error=scrape_error,
                run_aborted=run_aborted,
                started=started,
            )

    def _create_checkpoint_store(self) -> CheckpointStore:
        if self._checkpoint_store_factory is not None:
            return self._checkpoint_store_factory()
        resume_id = self.settings.ingestion_resume_client_run_id
        if resume_id:
            new_path = self.checkpoint_dir / f"{resume_id}.json"
            legacy_path = (
                Path(self.settings.ingestion_checkpoint_dir) / f"{resume_id}.json"
            )
            if not new_path.is_file() and legacy_path.is_file():
                self.batch_output_dir = Path(
                    self.settings.ingestion_batch_output_dir
                )
                return LocalFileCheckpointStore(legacy_path.parent)
        return LocalFileCheckpointStore(
            self.checkpoint_dir,
        )

    def _processed_marker_store(self, client_run_id: str) -> ProcessedMarkerStore:
        return ProcessedMarkerStore(
            self.checkpoint_dir / f"{client_run_id}.processed.json"
        )

    def _load_resume_checkpoint(
        self,
        checkpoint_store: CheckpointStore,
        resume_id: str,
    ) -> CrawlCheckpoint:
        """Load and validate a checkpoint, translating every failure to ScrapeError."""
        try:
            checkpoint = checkpoint_store.load(resume_id)
        except CheckpointError as exc:
            raise ScrapeError(f"Cannot resume crawl run: {exc}") from exc
        if checkpoint is None:
            raise ScrapeError(
                f"Cannot resume crawl run: no checkpoint for clientRunId={resume_id!r}"
            )
        try:
            checkpoint.validate_for_resume(
                expected_source_name=SOURCE_LISTING_PREFIX,
                expected_scope=self._batch_crawl_scope(),
                expected_contract_version=CONTRACT_VERSION,
            )
        except CheckpointError as exc:
            raise ScrapeError(f"Cannot resume crawl run: {exc}") from exc
        return checkpoint

    def _resume_run_identity(
        self,
        checkpoint_store: CheckpointStore,
        resume_id: str,
    ) -> CrawlRunIdentity:
        checkpoint = self._load_resume_checkpoint(checkpoint_store, resume_id)
        self.last_checkpoint = checkpoint
        self.last_crawl_run_id = checkpoint.crawl_run_id
        self.logger.info(
            "Resuming BaankNet crawl run %s from page %s (last batch sequence %s)",
            checkpoint.client_run_id,
            checkpoint.next_page,
            checkpoint.last_accepted_batch_sequence,
        )
        self._log_crawl_scope()
        return CrawlRunIdentity(
            client_run_id=checkpoint.client_run_id,
            start_page=checkpoint.next_page,
            starting_batch_sequence=checkpoint.last_accepted_batch_sequence + 1,
            run_started_at=checkpoint.run_started_at_datetime(),
        )

    def _new_run_identity(
        self,
        checkpoint_store: CheckpointStore,
    ) -> CrawlRunIdentity:
        client_run_id = str(uuid.uuid4())
        initial = CrawlCheckpoint.new_run(
            client_run_id=client_run_id,
            source_name=SOURCE_LISTING_PREFIX,
            crawl_scope=self._batch_crawl_scope(),
            start_page=self.start_page,
            contract_version=CONTRACT_VERSION,
        )
        checkpoint_store.save(initial)
        self.last_checkpoint = initial
        self.last_crawl_run_id = None
        self.logger.info(
            "Started BaankNet crawl run %s at page %s",
            client_run_id,
            self.start_page,
        )
        self._log_crawl_scope()
        return CrawlRunIdentity(
            client_run_id=client_run_id,
            start_page=self.start_page,
            starting_batch_sequence=1,
            run_started_at=initial.run_started_at_datetime(),
        )

    def _resolve_run_identity(
        self,
        checkpoint_store: CheckpointStore,
    ) -> CrawlRunIdentity:
        resume_id = self.settings.ingestion_resume_client_run_id
        if resume_id:
            return self._resume_run_identity(checkpoint_store, resume_id)
        return self._new_run_identity(checkpoint_store)

    def _advance_checkpoint_after_enumeration(
        self,
        checkpoint_store: CheckpointStore,
        *,
        client_run_id: str,
        completed_page: int,
    ) -> None:
        current = self.last_checkpoint
        if current is None or current.client_run_id != client_run_id:
            raise ScrapeError(
                f"Missing checkpoint state while advancing crawl run {client_run_id!r}"
            )
        updated = current.after_page_enumerated(
            completed_page=completed_page,
        )
        checkpoint_store.save(updated)
        self.last_checkpoint = updated
        self.logger.info(
            "Checkpoint advanced after enumeration for run %s: completed page %s, "
            "next page %s",
            client_run_id,
            completed_page,
            updated.next_page,
        )

    def _create_batch_buffer(
        self,
        identity: CrawlRunIdentity,
        *,
        batch_sink: BatchSink,
        starting_sequence: int | None = None,
    ) -> BatchBuffer:
        return BatchBuffer(
            self._effective_batch_size(batch_sink),
            client_run_id=identity.client_run_id,
            source_name=SOURCE_LISTING_PREFIX,
            scope=self._batch_crawl_scope(),
            starting_sequence=(
                identity.starting_batch_sequence
                if starting_sequence is None
                else starting_sequence
            ),
        )

    def _effective_batch_size(self, batch_sink: BatchSink) -> int:
        configured = self.settings.resolve_batch_size(self.source_config.batch_size)
        if not isinstance(batch_sink, ServerBoundSink):
            return configured
        negotiated = min(configured, batch_sink.max_batch_records)
        if negotiated != configured:
            self.logger.info(
                "Batch size reduced from %d to %d by server limits",
                configured,
                negotiated,
            )
        return negotiated

    def _resolve_scraper_credential(self) -> str | None:
        return self.settings.get_scraper_credential(self.scraper_name)

    def _create_batch_sink(self, identity: CrawlRunIdentity) -> BatchSink:
        if self._batch_sink_factory is not None:
            return self._batch_sink_factory(identity.client_run_id)
        try:
            return create_batch_sink(
                self.settings,
                client_run_id=identity.client_run_id,
                scraper_name=self.scraper_name,
                scraper_credential=self._resolve_scraper_credential(),
                batch_output_dir=self.batch_output_dir,
                run_start=RunStartSpec(
                    mode=self.settings.ingestion_run_mode,
                    scope=self._run_start_scope(),
                    started_at=identity.run_started_at,
                    scraper_version=self.settings.scraper_version,
                ),
            )
        except (AuctraApiError, ValueError) as exc:
            raise ScrapeError(f"Cannot open ingestion batch sink: {exc}") from exc

    def _create_property_work_queue(self) -> PropertyWorkQueue:
        if self._property_work_queue_factory is not None:
            return self._property_work_queue_factory()
        return create_property_work_queue(
            self.settings,
            queue_name=self.source_config.sqs_queue_name,
        )

    def _create_asset_uploader(
        self,
        batch_sink: BatchSink,
    ) -> RecordAssetUploader | None:
        if not isinstance(batch_sink, HttpBatchSink):
            return None
        return RecordAssetUploader(
            batch_sink.ingestion_service,
            batch_sink.crawl_run_id,
            source_headers=request_builder.cdn_binary_headers(),
            logger=self.logger,
        )

    def _bind_server_crawl_run(
        self,
        checkpoint_store: CheckpointStore,
        batch_sink: BatchSink,
    ) -> None:
        if not isinstance(batch_sink, ServerBoundSink):
            return

        crawl_run_id = batch_sink.crawl_run_id
        self.last_crawl_run_id = crawl_run_id
        checkpoint = self.last_checkpoint
        if checkpoint is None:
            return

        server_sequence = batch_sink.server_last_accepted_sequence
        if server_sequence != checkpoint.last_accepted_batch_sequence:
            self.logger.warning(
                "Server last accepted sequence %d differs from checkpoint %d for run %s",
                server_sequence,
                checkpoint.last_accepted_batch_sequence,
                checkpoint.client_run_id,
            )

        if checkpoint.crawl_run_id == crawl_run_id:
            return

        updated = checkpoint.with_crawl_run_id(crawl_run_id)
        checkpoint_store.save(updated)
        self.last_checkpoint = updated

    def _resolve_starting_batch_sequence(
        self,
        checkpoint_store: CheckpointStore,
        batch_sink: BatchSink,
        identity: CrawlRunIdentity,
    ) -> int:
        checkpoint = self.last_checkpoint
        if checkpoint is None:
            return identity.starting_batch_sequence

        last_accepted = checkpoint.last_accepted_batch_sequence
        last_accepted = max(
            last_accepted,
            self._durable_last_accepted_batch_sequence(
                identity.client_run_id,
                batch_sink=batch_sink,
            ),
        )

        if isinstance(batch_sink, ServerBoundSink):
            server_last = batch_sink.server_last_accepted_sequence
            if server_last > last_accepted:
                self.logger.info(
                    "Aligning checkpoint batch sequence from %d to server value %d "
                    "for run %s",
                    last_accepted,
                    server_last,
                    checkpoint.client_run_id,
                )
                updated = checkpoint.with_last_accepted_batch_sequence(server_last)
                checkpoint_store.save(updated)
                self.last_checkpoint = updated
                last_accepted = server_last

        return last_accepted + 1

    def _durable_last_accepted_batch_sequence(
        self,
        client_run_id: str,
        *,
        batch_sink: BatchSink,
    ) -> int:
        if isinstance(batch_sink, LocalJsonBatchSink):
            return max_accepted_batch_sequence(batch_sink.run_dir)
        return max_accepted_batch_sequence(self.batch_output_dir / client_run_id)

    def _record_checkpoint_accepted_sequence(
        self,
        checkpoint_store: CheckpointStore,
        client_run_id: str,
        sequence: int,
    ) -> None:
        checkpoint = self.last_checkpoint
        if checkpoint is None or checkpoint.client_run_id != client_run_id:
            checkpoint = checkpoint_store.load(client_run_id)
            if checkpoint is None:
                return
        if sequence <= checkpoint.last_accepted_batch_sequence:
            return
        updated = checkpoint.with_last_accepted_batch_sequence(sequence)
        checkpoint_store.save(updated)
        self.last_checkpoint = updated
        self.logger.info(
            "Checkpoint batch sequence updated for run %s: lastAcceptedBatchSequence=%s",
            client_run_id,
            sequence,
        )

    def _sync_checkpoint_batch_sequence(
        self,
        checkpoint_store: CheckpointStore,
        client_run_id: str,
        batch_buffer: BatchBuffer,
    ) -> None:
        checkpoint = self.last_checkpoint
        if checkpoint is None or checkpoint.client_run_id != client_run_id:
            return

        self._record_checkpoint_accepted_sequence(
            checkpoint_store,
            client_run_id,
            batch_buffer.last_sequence,
        )

    def _submit_pending_batches(
        self,
        batch_buffer: BatchBuffer,
        batch_sink: BatchSink,
        *,
        handoff: PageHandoffCoordinator,
        page: int | None,
        queue_processor: PropertyWorkQueueProcessor | None = None,
    ) -> None:
        trailing = batch_buffer.flush()
        if not trailing:
            return

        for batch, meta in trailing:
            handoff.submit_batch(
                batch_sink,
                batch,
                meta,
                page=page,
                crawl_run_id=self.last_crawl_run_id,
            )
            batch_buffer.commit_accepted(meta)
            if queue_processor is not None:
                record_keys = [
                    record["recordKey"]
                    for record in batch.get("records", [])
                    if isinstance(record.get("recordKey"), str)
                ]
                queue_processor.complete_batch(record_keys)

    def _create_handoff_coordinator(
        self,
        metrics: RunMetrics | None = None,
    ) -> PageHandoffCoordinator:
        return WorkerSessionRegistry.build_handoff(
            self.logger,
            self.settings,
            metrics if metrics is not None else self.run_metrics,
        )

    def _attach_worker_identity(
        self,
        checkpoint_store: CheckpointStore,
        client_run_id: str,
    ) -> CrawlRunIdentity:
        checkpoint = checkpoint_store.load(client_run_id)
        if checkpoint is None:
            raise ScrapeError(
                f"Cannot attach worker: no checkpoint for clientRunId={client_run_id!r}"
            )
        self.last_checkpoint = checkpoint
        self.last_crawl_run_id = checkpoint.crawl_run_id
        return CrawlRunIdentity(
            client_run_id=checkpoint.client_run_id,
            start_page=checkpoint.next_page,
            starting_batch_sequence=checkpoint.last_accepted_batch_sequence + 1,
            run_started_at=checkpoint.run_started_at_datetime(),
        )

    def open_worker_session(
        self,
        client_run_id: str,
        *,
        queue: PropertyWorkQueue,
        shutdown: ShutdownSignal,
    ) -> WorkerRunSession:
        """Attach to an in-flight crawl run and process its queued properties."""
        checkpoint_store = self._create_checkpoint_store()
        identity = self._attach_worker_identity(checkpoint_store, client_run_id)

        self._configure_run_output_file(client_run_id)
        batch_sink = self._create_batch_sink(identity)
        self._bind_server_crawl_run(checkpoint_store, batch_sink)
        asset_uploader = self._create_asset_uploader(batch_sink)
        skip_baseline = self.local_skip_count
        processed_store = self._processed_marker_store(client_run_id)
        metrics = RunMetrics()
        processor = PropertyWorkQueueProcessor(
            settings=self.settings,
            queue=queue,
            processed_store=processed_store,
            metrics=metrics,
            logger=self.logger,
            client_run_id=client_run_id,
            process_listing=lambda raw, pid, page: self._process_one_listing_ref(
                raw,
                pid,
                page,
                asset_uploader=asset_uploader,
            ),
            shutdown=shutdown,
            on_run_failure=self._build_run_failure_reporter(
                batch_sink,
                client_run_id=client_run_id,
            ),
            on_batch_committed=lambda meta: self._record_checkpoint_accepted_sequence(
                checkpoint_store,
                client_run_id,
                meta.sequence,
            ),
        )
        handoff = self._create_handoff_coordinator(metrics)
        batch_buffer = self._create_batch_buffer(
            identity,
            batch_sink=batch_sink,
            starting_sequence=self._resolve_starting_batch_sequence(
                checkpoint_store,
                batch_sink,
                identity,
            ),
        )
        return WorkerRunSession(
            client_run_id=client_run_id,
            batch_sink=batch_sink,
            batch_buffer=batch_buffer,
            handoff=handoff,
            processor=processor,
            observed_at=datetime.now(timezone.utc),
            crawl_run_id=self.last_crawl_run_id,
            submit_incomplete_records=self.source_config.submit_incomplete_records,
            discovery_path=self._run_discovery_path(client_run_id),
            skip_count=lambda: max(0, self.local_skip_count - skip_baseline),
            checkpoint_store=checkpoint_store,
            metrics=metrics,
            run_complete_max_attempts=self.settings.ingestion_run_complete_max_attempts,
        )

    def _drain_trailing_batches(
        self,
        batch_buffer: BatchBuffer,
        batch_sink: BatchSink,
        *,
        handoff: PageHandoffCoordinator,
        checkpoint_store: CheckpointStore | None,
        client_run_id: str | None,
        queue_processor: PropertyWorkQueueProcessor | None = None,
    ) -> None:
        """Submit whatever is still buffered once the page loop has ended."""
        run_finalization.drain_trailing_batches(
            self,
            batch_buffer,
            batch_sink,
            handoff=handoff,
            checkpoint_store=checkpoint_store,
            client_run_id=client_run_id,
            queue_processor=queue_processor,
        )

    def _resolve_run_outcome(
        self,
        *,
        scrape_error: ScrapeError | None,
        run_aborted: bool,
    ) -> tuple[str, str | None]:
        return run_finalization.resolve_run_outcome(
            self,
            scrape_error=scrape_error,
            run_aborted=run_aborted,
        )

    def _finalize_batch_handoff(
        self,
        batch_buffer: BatchBuffer,
        batch_sink: BatchSink,
        *,
        handoff: PageHandoffCoordinator,
        scrape_error: ScrapeError | None,
        run_aborted: bool = False,
        checkpoint_store: CheckpointStore | None = None,
        client_run_id: str | None = None,
        queue_processor: PropertyWorkQueueProcessor | None = None,
    ) -> None:
        run_finalization.finalize_batch_handoff(
            self,
            batch_buffer,
            batch_sink,
            handoff=handoff,
            scrape_error=scrape_error,
            run_aborted=run_aborted,
            checkpoint_store=checkpoint_store,
            client_run_id=client_run_id,
            queue_processor=queue_processor,
        )

    def _describe_crawl_scope(self) -> str:
        return request_builder.describe_crawl_scope(self.source_config)

    def _log_crawl_scope(self) -> None:
        self.logger.info(
            "Crawl scope: %s (pageSize=%s, endPage=%s, maxPages=%s, "
            "listingDelay=%ss, detailDelay=%ss, submitIncomplete=%s)",
            self._describe_crawl_scope(),
            self.page_size,
            self.end_page,
            self.max_pages,
            self.source_config.listing_request_delay_seconds,
            self.source_config.detail_request_delay_seconds,
            self.source_config.submit_incomplete_records,
        )

    def _log_run_complete_skipped(
        self,
        *,
        client_run_id: str | None,
        scrape_error: ScrapeError | None,
        run_aborted: bool,
        http_sink: bool,
    ) -> None:
        run_finalization.log_run_complete_skipped(
            self,
            client_run_id=client_run_id,
            scrape_error=scrape_error,
            run_aborted=run_aborted,
            http_sink=http_sink,
        )

    def _resolve_queue_aware_is_complete(
        self,
        inventory: DiscoveryInventory | None,
        *,
        queue_processor: PropertyWorkQueueProcessor | None,
        scrape_error: ScrapeError | None,
        run_aborted: bool,
    ) -> bool:
        return run_finalization.resolve_queue_aware_is_complete(
            self,
            inventory,
            queue_processor=queue_processor,
            scrape_error=scrape_error,
            run_aborted=run_aborted,
        )

    def _discovery_inventory(self) -> DiscoveryInventory | None:
        return run_finalization.discovery_inventory_for(self)

    def _build_run_failure_reporter(
        self,
        sink: BatchSink,
        *,
        client_run_id: str,
    ) -> RunFailureReporter | None:
        return run_finalization.build_run_failure_reporter(
            self,
            sink,
            client_run_id=client_run_id,
        )

    def _report_run_complete(
        self,
        sink: HttpBatchSink,
        summary: BatchRunSummary,
        inventory: DiscoveryInventory | None,
    ) -> None:
        run_finalization.report_run_complete(self, sink, summary, inventory)

    def _batch_run_state(self) -> str:
        return run_finalization.batch_run_state(self)

    def crawl_scope(self) -> dict[str, JsonValue]:
        """Scope identity used to match checkpoints and batches to this config."""
        return request_builder.crawl_scope(self.source_config)

    def _batch_crawl_scope(self) -> dict[str, JsonValue]:
        return self.crawl_scope()

    def _run_start_scope(self) -> dict[str, JsonValue]:
        return request_builder.run_start_scope(self.source_config)

    def _map_one_listing(
        self,
        raw_source: dict[str, JsonValue],
        property_detail_id: str,
        *,
        asset_uploader: RecordAssetUploader | None = None,
    ) -> AuctionSubmission | None:
        return listing_pipeline.map_one_listing(
            self,
            raw_source,
            property_detail_id,
            asset_uploader=asset_uploader,
        )

    def parse_response(self, response: HttpResponse) -> list[AuctionSubmission]:
        crawl_run = self._begin_crawl_run()
        started = time.monotonic()
        crawl_run.begin_discovery_state(self.start_page)
        page = self._parse_discovery_page(response.body, self.start_page)
        admitted_refs = self._admit_listing_refs(crawl_run, page.listing_refs)
        result = self._build_discovery_result(
            pages_visited=1,
            listing_refs=admitted_refs,
            raw_properties=[],
            run_state="limited" if self.source_config.is_page_bounded() else "complete",
            is_complete=not self.source_config.is_page_bounded()
            and page.continuation_exhausted,
            stop_reason=(
                "page_limit"
                if self.source_config.is_page_bounded()
                else "source_termination"
            ),
            duration_seconds=elapsed_seconds(started),
            crawl_run=crawl_run,
        )
        self.last_discovery = result
        auctions = self._map_listing_refs(admitted_refs)
        if page.hit_count > 0 and not auctions:
            raise ScrapeError(
                "BaankNet returned properties but none had the required fields"
            )
        result.duration_seconds = elapsed_seconds(started)
        self.save_discovery_summary(result)
        return auctions

    def _process_one_listing_ref(
        self,
        raw_source: dict[str, JsonValue],
        property_detail_id: str,
        discovered_on_page: int,
        *,
        asset_uploader: RecordAssetUploader | None = None,
        collect: bool = False,
    ) -> AuctionSubmission | None:
        return listing_pipeline.process_one_listing_ref(
            self,
            raw_source,
            property_detail_id,
            discovered_on_page,
            asset_uploader=asset_uploader,
            collect=collect,
        )

    def _map_listing_refs(
        self,
        listing_refs: list[BaankNetListingRef],
    ) -> list[AuctionSubmission]:
        return listing_pipeline.map_listing_refs(self, listing_refs)

    def _build_discovery_result(
        self,
        *,
        pages_visited: int,
        listing_refs: list[BaankNetListingRef],
        raw_properties: list[dict[str, JsonValue]],
        run_state: RunState,
        is_complete: bool,
        stop_reason: str,
        duration_seconds: float,
        error: str | None = None,
        crawl_run: CrawlRunState | None = None,
        start_page: int | None = None,
    ) -> DiscoveryRunResult:
        return discovery_persistence.build_discovery_result(
            filters=self._discovery_filters(),
            page_size=self.page_size,
            max_pages=self.max_pages,
            end_page=self.end_page,
            default_start_page=self.start_page,
            pages_visited=pages_visited,
            listing_refs=listing_refs,
            raw_properties=raw_properties,
            run_state=run_state,
            is_complete=is_complete,
            stop_reason=stop_reason,
            duration_seconds=duration_seconds,
            error=error,
            crawl_run=crawl_run or self.crawl_run,
            start_page=start_page,
        )

    def _load_discovery_state_for_resume(
        self,
        client_run_id: str | None,
    ) -> DiscoveryResumeState | None:
        """Reload prior output for this run, or None when it cannot be trusted."""
        return discovery_persistence.load_discovery_state_for_resume(
            output_file=self.output_file,
            client_run_id=client_run_id,
            current_filters=self._discovery_filters(),
            default_start_page=self.start_page,
            logger=self.logger,
        )

    def save_discovery_summary(self, discovery: DiscoveryRunResult) -> str:
        return discovery_persistence.save_discovery_summary(
            output_file=self.output_file,
            discovery=discovery,
            source=self.scraper_name,
            client_run_id=self._active_client_run_id,
            mapping_errors=self.mapping_errors,
            logger=self.logger,
        )

    def save_raw_json(self, properties: list[dict[str, JsonValue]]) -> str:
        return discovery_persistence.save_raw_json(self, properties)

    def _parse_discovery_page(
        self,
        body: JsonValue,
        requested_page: int,
    ) -> DiscoveryPageResult:
        return page_parser.parse_discovery_page(
            body,
            requested_page,
            page_size=self.page_size,
            logger=self.logger,
        )

    def _listing_ref_from_hit(
        self,
        item: dict[str, JsonValue],
        page: int,
    ) -> BaankNetListingRef | None:
        return page_parser.listing_ref_from_hit(item, page, logger=self.logger)

    def _parse_listing_envelope(
        self,
        body: JsonValue,
    ) -> tuple[list[dict[str, JsonValue]], int, int, int]:
        return page_parser.parse_listing_envelope(body)

    def _extract_properties(self, body: JsonValue) -> list[dict[str, JsonValue]]:
        return extract_properties(body)

    def _try_map_item(self, item: dict[str, JsonValue]) -> AuctionSubmission | None:
        """Map listing `_source` only. Production mapping uses `_assemble_mapped_record`."""
        return listing_pipeline.parse_listing_only(self, item)

    def _assemble_mapped_record(
        self,
        listing: dict[str, JsonValue],
        property_detail_id: str,
        *,
        snapshot: BaankNetSourceSnapshot | None = None,
    ) -> AuctionSubmission | None:
        """Fetch property-detail then detail, then map with listing as fallback."""
        return listing_pipeline.assemble_mapped_record(
            self,
            listing,
            property_detail_id,
            snapshot=snapshot,
        )

    def _fetch_detail_record(
        self, property_detail_id: str
    ) -> dict[str, JsonValue] | None:
        return detail_fetch.fetch_detail_record(
            self.fetch, property_detail_id, logger=self.logger
        )

    def _fetch_property_detail_record(
        self, property_detail_id: str
    ) -> dict[str, JsonValue] | None:
        return detail_fetch.fetch_property_detail_record(
            self.fetch, property_detail_id, logger=self.logger
        )

    def _record_mapping_error(self, issue: MappingIssue) -> None:
        listing_pipeline.record_mapping_error(self, issue)
