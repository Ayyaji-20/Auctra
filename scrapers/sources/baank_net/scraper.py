from __future__ import annotations

import time
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path
from typing import ClassVar
from urllib.parse import urlencode

from config.settings import Settings
from ingestion.v1.batching import BatchBuffer, BatchRunSummary
from ingestion.assets import RecordAssetUploader
from scrapers.sources.baank_net.source_snapshot import BaankNetSourceSnapshot
from ingestion.v1.inventory import (
    DiscoveryInventory,
)
from models.auction import AuctionSubmission
from scrapers.base.base_scraper import BaseScraper
from scrapers.base.exceptions import ScrapeError
from scrapers.crawl.checkpoint import CheckpointStore, CrawlCheckpoint
from scrapers.crawl.run_metrics import (
    RunMetrics,
    record_source_http_retry,
)
from scrapers.crawl.run_state import CrawlRunState
from scrapers.handoff import HandoffError, HandoffFailure, PageHandoffCoordinator
from scrapers.sinks.base import BatchSink
from scrapers.sinks.http_batch import HttpBatchSink
from scrapers.workqueue.base import PropertyWorkQueue
from scrapers.workers.stores import ProcessedMarkerStore
from scrapers.workers.processor import (
    PropertyWorkQueueProcessor,
    RunFailureReporter,
)
from scrapers.workers.shutdown import ShutdownSignal
from scrapers.workers.session import WorkerRunSession
from scrapers.sources.baank_net.config import BaankNetConfig
from scrapers.sources.baank_net.config_loader import load_baank_net_config
from scrapers.sources.baank_net.constants import (
    API_BASE_URL,
    OUTPUT_FILE,
    SOURCE_LISTING_PREFIX,
)
from scrapers.sources.baank_net import detail_fetch
from scrapers.sources.baank_net import request_builder
from scrapers.sources.baank_net.discovery import page as page_parser
from scrapers.sources.baank_net.discovery import persistence as discovery_persistence
from scrapers.sources.baank_net.discovery import walk as discovery_walk
from scrapers.sources.baank_net.mapping import listing_pipeline
from scrapers.sources.baank_net.mapping.json_guards import extract_properties
from scrapers.sources.baank_net.mapping.record import MappingIssue
from scrapers.sources.baank_net.models import BaankNetListingRef, CrawlRunIdentity, DiscoveryPageResult, DiscoveryRunResult, RunState
from scrapers.sources.baank_net.run import finalization as run_finalization
from scrapers.sources.baank_net.run.context import CrawlRunContext, elapsed_seconds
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
        self._active_queue_processor: PropertyWorkQueueProcessor | None = None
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

    def _discovery_filters(self) -> dict[str, JsonValue]:
        return request_builder.discovery_filters(self.source_config)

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

    def _open_crawl_run_context(self, *, drain_queue: bool) -> CrawlRunContext:
        from scrapers.sources.baank_net.run import lifecycle

        return lifecycle.open_crawl_run_context(self, drain_queue=drain_queue)

    def _drain_work_queue_at_start(self, ctx: CrawlRunContext) -> None:
        from scrapers.sources.baank_net.run import lifecycle

        lifecycle.drain_work_queue_at_start(self, ctx)

    def _on_page_listings(
        self,
        ctx: CrawlRunContext,
        collected: list[AuctionSubmission],
    ) -> Callable[[list[BaankNetListingRef], int], None]:
        from scrapers.sources.baank_net.run import lifecycle

        return lifecycle.on_page_listings(self, ctx, collected)

    def _on_page_accepted(
        self,
        ctx: CrawlRunContext,
        should_continue: Callable[[], bool] | None,
        collected: list[AuctionSubmission],
    ) -> Callable[[int], None]:
        from scrapers.sources.baank_net.run import lifecycle

        return lifecycle.on_page_accepted(self, ctx, should_continue, collected)

    def _close_crawl_run(
        self,
        ctx: CrawlRunContext,
        *,
        scrape_error: ScrapeError | None,
        run_aborted: bool,
        started: float,
    ) -> None:
        from scrapers.sources.baank_net.run import lifecycle

        lifecycle.close_crawl_run(
            self,
            ctx,
            scrape_error=scrape_error,
            run_aborted=run_aborted,
            started=started,
        )

    def _settle_final_discovery(self, *, run_aborted: bool, started: float) -> None:
        from scrapers.sources.baank_net.run import lifecycle

        lifecycle.settle_final_discovery(
            self, run_aborted=run_aborted, started=started
        )

    def _finish_enumeration(self, ctx: CrawlRunContext) -> None:
        from scrapers.sources.baank_net.run import lifecycle

        lifecycle.finish_enumeration(self, ctx)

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
        from scrapers.sources.baank_net.run import lifecycle

        return lifecycle.execute_crawl(
            self,
            should_continue=should_continue,
            drain_queue=drain_queue,
        )

    def _create_checkpoint_store(self) -> CheckpointStore:
        from scrapers.sources.baank_net.run import wiring

        return wiring.create_checkpoint_store(self)

    def _processed_marker_store(self, client_run_id: str) -> ProcessedMarkerStore:
        from scrapers.sources.baank_net.run import wiring

        return wiring.processed_marker_store(self, client_run_id)

    def _load_resume_checkpoint(
        self,
        checkpoint_store: CheckpointStore,
        resume_id: str,
    ) -> CrawlCheckpoint:
        from scrapers.sources.baank_net.run import identity

        return identity.load_resume_checkpoint(self, checkpoint_store, resume_id)

    def _resume_run_identity(
        self,
        checkpoint_store: CheckpointStore,
        resume_id: str,
    ) -> CrawlRunIdentity:
        from scrapers.sources.baank_net.run import identity

        return identity.resume_run_identity(self, checkpoint_store, resume_id)

    def _new_run_identity(
        self,
        checkpoint_store: CheckpointStore,
    ) -> CrawlRunIdentity:
        from scrapers.sources.baank_net.run import identity

        return identity.new_run_identity(self, checkpoint_store)

    def _resolve_run_identity(
        self,
        checkpoint_store: CheckpointStore,
    ) -> CrawlRunIdentity:
        from scrapers.sources.baank_net.run import identity

        return identity.resolve_run_identity(self, checkpoint_store)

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
        from scrapers.sources.baank_net.run import wiring

        return wiring.create_batch_buffer(
            self,
            identity,
            batch_sink=batch_sink,
            starting_sequence=starting_sequence,
        )

    def _effective_batch_size(self, batch_sink: BatchSink) -> int:
        from scrapers.sources.baank_net.run import wiring

        return wiring.effective_batch_size(self, batch_sink)

    def _resolve_scraper_credential(self) -> str | None:
        from scrapers.sources.baank_net.run import wiring

        return wiring.resolve_scraper_credential(self)

    def _create_batch_sink(self, identity: CrawlRunIdentity) -> BatchSink:
        from scrapers.sources.baank_net.run import wiring

        return wiring.create_batch_sink(self, identity)

    def _create_property_work_queue(self) -> PropertyWorkQueue:
        from scrapers.sources.baank_net.run import wiring

        return wiring.create_property_work_queue_for(self)

    def _create_asset_uploader(
        self,
        batch_sink: BatchSink,
    ) -> RecordAssetUploader | None:
        from scrapers.sources.baank_net.run import wiring

        return wiring.create_asset_uploader(self, batch_sink)

    def _bind_server_crawl_run(
        self,
        checkpoint_store: CheckpointStore,
        batch_sink: BatchSink,
    ) -> None:
        from scrapers.sources.baank_net.run import wiring

        wiring.bind_server_crawl_run(self, checkpoint_store, batch_sink)

    def _resolve_starting_batch_sequence(
        self,
        checkpoint_store: CheckpointStore,
        batch_sink: BatchSink,
        identity: CrawlRunIdentity,
    ) -> int:
        from scrapers.sources.baank_net.run import wiring

        return wiring.resolve_starting_batch_sequence(
            self,
            checkpoint_store,
            batch_sink,
            identity,
        )

    def _durable_last_accepted_batch_sequence(
        self,
        client_run_id: str,
        *,
        batch_sink: BatchSink,
    ) -> int:
        from scrapers.sources.baank_net.run import wiring

        return wiring.durable_last_accepted_batch_sequence(
            self,
            client_run_id,
            batch_sink=batch_sink,
        )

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
        from scrapers.sources.baank_net.run import wiring

        return wiring.create_handoff_coordinator(self, metrics)

    def _attach_worker_identity(
        self,
        checkpoint_store: CheckpointStore,
        client_run_id: str,
    ) -> CrawlRunIdentity:
        from scrapers.sources.baank_net.run import identity

        return identity.attach_worker_identity(self, checkpoint_store, client_run_id)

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

    def _extract_properties(self, body: JsonValue) -> list[dict[str, JsonValue]]:
        return extract_properties(body)

    def _try_map_item(self, item: dict[str, JsonValue]) -> AuctionSubmission | None:
        """Map listing `_source` only. Production mapping uses assemble_mapped_record."""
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
