from __future__ import annotations

import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, ClassVar
from urllib.parse import urlencode

from config.settings import Settings
from ingestion.v1.batching import BatchBuffer, BatchMeta, BatchRunSummary
from ingestion.v1.constants import CONTRACT_VERSION
from ingestion.v1.envelope import build_run_start_request
from ingestion.v1.identity import resolve_listing_identity
from ingestion.assets import RecordAssetUploader
from scrapers.sources.baank_net.source_snapshot import (
    BaankNetSourceSnapshot,
    build_source_snapshot_bytes,
)
from ingestion.v1.inventory import (
    DiscoveryInventory,
    build_run_complete_request,
    discovery_inventory,
    may_report_run_complete,
    resolve_is_complete,
)
from ingestion.v1.serializer import serialize_record
from models.auction import AuctionSubmission
from scrapers.base.base_scraper import BaseScraper
from scrapers.base.exceptions import CrawlPausedError, ScrapeError
from scrapers.crawl.checkpoint import CheckpointError, CheckpointStore, CrawlCheckpoint
from scrapers.crawl.local_checkpoint import LocalFileCheckpointStore
from scrapers.crawl.run_metrics import (
    RunMetrics,
    record_handoff_retry,
    record_queue_enqueued,
    record_source_http_retry,
)
from scrapers.crawl.run_state import CrawlRunState
from scrapers.crawl.run_summary import CrawlRunSummary
from scrapers.handoff import HandoffConfig, HandoffError, HandoffFailure, PageHandoffCoordinator
from scrapers.sinks.base import BatchSink, ServerBoundSink
from scrapers.sinks.factory import RunStartSpec, create_batch_sink
from scrapers.sinks.http_batch import HttpBatchSink
from scrapers.sinks.local_json import LocalJsonBatchSink, max_accepted_batch_sequence
from scrapers.workqueue.factory import create_property_work_queue
from scrapers.workqueue.base import PropertyWorkQueue
from scrapers.workqueue.models import PropertyWorkItem
from scrapers.workqueue.stores import ProcessedMarkerStore
from scrapers.workqueue.processor import PropertyWorkQueueProcessor
from scrapers.workqueue.shutdown import ShutdownSignal
from scrapers.workers.session import WorkerRunSession, WorkerSessionRegistry
from scrapers.sources.baank_net.config import BaankNetConfig
from scrapers.sources.baank_net.constants import (
    API_BASE_URL,
    DETAIL_PATH,
    LISTING_PAGE_URL,
    LISTING_PATH,
    OUTPUT_FILE,
    PROPERTY_DETAIL_PATH,
    SITE_ORIGIN,
    SOURCE_DETAIL_URL,
    SOURCE_LISTING_PREFIX,
)
from scrapers.sources.baank_net.detail_enrichment import (
    detail_record,
    enrich_from_detail_api,
    enrich_from_property_detail_api,
    property_detail_record,
)
from scrapers.sources.baank_net.discovery_state import (
    build_resume_state,
    discovery_summary_payload,
    listing_refs_from_payload,
    read_discovery_payload,
    resume_payload_mismatch,
)
from scrapers.sources.baank_net.mapping import optional_id
from scrapers.sources.baank_net.run_summary import publish_run_final, publish_run_start
from scrapers.sources.baank_net.models import (
    BaankNetListingRef,
    CrawlRunIdentity,
    DiscoveryPageResult,
    DiscoveryResumeState,
    DiscoveryRunResult,
    RunState,
)
from scrapers.sources.baank_net.record_mapper import (
    MappingIssue,
    map_listing_item,
)
from scrapers.sources.baank_net.parsing import (
    extract_properties,
    require_listing_data,
    require_non_negative_int,
    require_positive_int,
    source_continuation_exhausted,
    unwrap_hits,
)
from services.auctra_api import AuctraApiError
from utils.atomic_json import atomic_write_json
from utils.http_client import HttpError, HttpResponse
from utils.json_types import JsonValue, QueryParamValue
from utils.logger import redact_url
from utils.rate_limiter import RequestPace, TieredRateLimiter


@dataclass
class DiscoveryProgress:
    """Mutable accumulator carried across listing pages of one discovery walk."""

    listing_refs: list[BaankNetListingRef] = field(default_factory=list)
    raw_properties: list[dict[str, JsonValue]] = field(default_factory=list)
    pages_visited: int = 0
    start_page: int = 1


@dataclass(frozen=True)
class DiscoveryStop:
    """Terminal verdict for a discovery walk."""

    stop_reason: str
    run_state: RunState
    is_complete: bool


@dataclass
class CrawlRunContext:
    checkpoint_store: CheckpointStore
    identity: CrawlRunIdentity
    batch_sink: BatchSink
    batch_buffer: BatchBuffer
    handoff: PageHandoffCoordinator
    observed_at: datetime
    work_queue: PropertyWorkQueue
    drain_queue: bool
    queue_processor: PropertyWorkQueueProcessor | None = None

    @property
    def client_run_id(self) -> str:
        return self.identity.client_run_id


SOURCE_EXHAUSTED = DiscoveryStop("source_termination", "complete", True)
PAGE_LIMIT_REACHED = DiscoveryStop("page_limit", "limited", False)


def _index_listing_ref(ref: BaankNetListingRef) -> BaankNetListingRef:
    """Keep identity fields only; the listing body lives on the SQS message."""
    return BaankNetListingRef(
        property_detail_id=ref.property_detail_id,
        source_url=ref.source_url,
        discovered_on_page=ref.discovered_on_page,
        auction_id=ref.auction_id,
    )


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
        self.source_config = source_config or BaankNetConfig()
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
        self.last_run_summary: CrawlRunSummary | None = None
        self._run_summary_start: CrawlRunSummary | None = None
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

    # Crawl scope is owned by source_config; expose it read-only so there is
    # exactly one source of truth for every value below.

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
        return self.output_root / "discoveries" / f"{client_run_id}.json"

    def _find_legacy_discovery_file(self, client_run_id: str) -> Path | None:
        """Locate output from the layouts used before the source output root."""
        candidates = (
            Path("output/discoveries/baank_net") / f"{client_run_id}.json",
            Path(OUTPUT_FILE),
        )
        for candidate in candidates:
            payload, _ = read_discovery_payload(candidate)
            if payload is not None and payload.get("clientRunId") == client_run_id:
                return candidate
        return None

    def _configure_run_output_file(self, client_run_id: str) -> None:
        """Use one discovery file per run unless a caller explicitly supplied a path."""
        if self.output_file != OUTPUT_FILE:
            return

        run_path = self._run_discovery_path(client_run_id)
        resuming = bool(self.settings.ingestion_resume_client_run_id)
        if resuming and not run_path.is_file():
            legacy = self._find_legacy_discovery_file(client_run_id)
            if legacy is not None:
                self.output_file = str(legacy)
                return

        self.output_file = str(run_path)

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
        return {
            "User-Agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/120.0.0.0 Safari/537.36"
            ),
            "Accept": "application/json",
            "Origin": SITE_ORIGIN,
            "Referer": LISTING_PAGE_URL,
        }

    def build_payload(self, page: int | None = None) -> JsonValue:
        return {
            "search": self._launch_scope_filters(),
            "range": {},
            "sort": {"type": "mostrecent", "postedSince": ""},
            "page": self.start_page if page is None else page,
            "limit": self.page_size,
        }

    def _launch_filters_active(self) -> bool:
        return self.city_id is not None and self.bank_id is not None

    def _launch_scope_filters(self) -> dict[str, JsonValue]:
        if not self._launch_filters_active():
            filters: dict[str, JsonValue] = {}
        else:
            filters = {
                "cityId": self.city_id,
                "bankId": self.bank_id,
            }
        return filters

    def _persistent_filters(self) -> dict[str, JsonValue]:
        """City/bank filters that identify a crawl."""
        if not self._launch_filters_active():
            return {}
        filters: dict[str, JsonValue] = {
            "cityId": self.city_id,
            "bankId": self.bank_id,
        }
        if self.city_name is not None:
            filters["cityName"] = self.city_name
        if self.bank_name is not None:
            filters["bankName"] = self.bank_name
        return filters

    def _discovery_filters(self) -> dict[str, JsonValue]:
        filters = self._launch_scope_filters()
        persistent = self._persistent_filters()
        if "cityName" in persistent:
            filters["cityName"] = persistent["cityName"]
        if "bankName" in persistent:
            filters["bankName"] = persistent["bankName"]
        return filters

    def _start_discovery_progress(
        self,
        crawl_run: CrawlRunState,
        *,
        initial_page: int,
        resume_requested: bool,
    ) -> DiscoveryProgress:
        """Seed the accumulator, replaying prior output when resuming a run."""
        resume_state = (
            self._load_discovery_state_for_resume(self._active_client_run_id)
            if resume_requested and self._active_client_run_id
            else None
        )
        if resume_state is None:
            self.local_skip_count = 0
            return DiscoveryProgress(start_page=initial_page)

        crawl_run.restore_prior_progress(
            visited_discovery_states=resume_state.visited_discovery_states,
            emitted_external_ids=[
                ref.property_detail_id for ref in resume_state.listing_refs
            ],
            duplicates_skipped=resume_state.duplicates_skipped,
            pagination_loop_detected=resume_state.pagination_loop_detected,
        )
        return DiscoveryProgress(
            listing_refs=list(resume_state.listing_refs),
            raw_properties=list(resume_state.raw_properties),
            pages_visited=resume_state.pages_visited,
            start_page=resume_state.start_page,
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
        result = self._build_discovery_result(
            pages_visited=progress.pages_visited,
            listing_refs=progress.listing_refs,
            raw_properties=progress.raw_properties,
            run_state=run_state,
            is_complete=is_complete,
            stop_reason=stop_reason,
            duration_seconds=duration_seconds,
            error=error,
            crawl_run=crawl_run,
            start_page=progress.start_page,
        )
        self.last_discovery = result
        self.save_discovery_summary(result)
        return result

    def _publish_running_discovery(
        self,
        progress: DiscoveryProgress,
        crawl_run: CrawlRunState,
        *,
        duration_seconds: float,
    ) -> DiscoveryRunResult:
        return self._publish_discovery(
            progress,
            crawl_run,
            run_state="running",
            is_complete=False,
            stop_reason="in_progress",
            duration_seconds=duration_seconds,
        )

    def _fetch_discovery_page(self, page: int) -> DiscoveryPageResult:
        self.logger.info(
            "Discovering BaankNet page %s (page_size=%s, end_page=%s, max_pages=%s)",
            page,
            self.page_size,
            self.end_page,
            self.max_pages,
        )
        response = self.fetch(
            LISTING_PATH,
            method="POST",
            body=self.build_payload(page=page),
        )
        return self._parse_discovery_page(response.body, page)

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
        progress.pages_visited += 1
        admitted = self._admit_listing_refs(crawl_run, page_result.listing_refs)
        if on_page_listings is not None:
            on_page_listings(admitted, page)
            rejected = self._last_page_map_skips
        else:
            rejected = 0

        self.logger.info(
            "Page %s: hits=%d admitted=%d duplicates=%d locallyRejected=%d",
            page,
            len(page_result.listing_refs),
            len(admitted),
            len(page_result.listing_refs) - len(admitted),
            rejected,
        )
        progress.listing_refs.extend(_index_listing_ref(ref) for ref in admitted)

    def _resolve_discovery_stop(
        self,
        page_result: DiscoveryPageResult,
        *,
        page: int,
    ) -> DiscoveryStop | None:
        """Decide whether the walk ends after this page. None means continue."""
        effective_end = self.source_config.effective_end_page()
        if effective_end is not None and page >= effective_end:
            return PAGE_LIMIT_REACHED
        if page_result.continuation_exhausted:
            return SOURCE_EXHAUSTED
        return None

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
        page = first_page
        while True:
            effective_end = self.source_config.effective_end_page()
            if effective_end is not None and page > effective_end:
                return PAGE_LIMIT_REACHED
            crawl_run.begin_discovery_state(page)
            page_result = self._fetch_discovery_page(page)
            self._absorb_discovery_page(
                crawl_run,
                progress,
                page_result,
                page=page,
                on_page_listings=on_page_listings,
            )
            self._publish_running_discovery(
                progress,
                crawl_run,
                duration_seconds=_elapsed_seconds(started),
            )
            if on_page_accepted is not None:
                on_page_accepted(page)

            stop = self._resolve_discovery_stop(page_result, page=page)
            if stop is not None:
                return stop
            page = crawl_run.next_discovery_page(page)

    def _log_discovery_finished(self, result: DiscoveryRunResult) -> None:
        self.logger.info(
            "Discovery finished: state=%s pages=%s refs=%s reason=%s duration=%.3fs",
            result.run_state,
            result.pages_visited,
            len(result.listing_refs),
            result.stop_reason,
            result.duration_seconds,
        )

    def discover(
        self,
        *,
        start_page: int | None = None,
        on_page_listings: Callable[[list[BaankNetListingRef], int], None]
        | None = None,
        on_page_accepted: Callable[[int], None] | None = None,
    ) -> DiscoveryRunResult:
        """Walk listing pages one at a time and emit listing references."""
        self.crawl_run = self._begin_crawl_run()
        return self._walk_listing_discovery(
            start_page=start_page,
            on_page_listings=on_page_listings,
            on_page_accepted=on_page_accepted,
            seed_progress=self._seed_progress_from_resume(),
        )

    def _seed_progress_from_resume(self) -> DiscoveryProgress | None:
        if self.last_checkpoint is None or not self._active_client_run_id:
            return None
        resume_state = self._load_discovery_state_for_resume(self._active_client_run_id)
        if resume_state is None:
            return None
        return DiscoveryProgress(
            listing_refs=list(resume_state.listing_refs),
            raw_properties=list(resume_state.raw_properties),
            pages_visited=resume_state.pages_visited,
            start_page=resume_state.start_page,
        )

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
        crawl_run = self.crawl_run or self._begin_crawl_run()
        started = time.monotonic()
        current_page = self.start_page if start_page is None else start_page
        if seed_progress is not None:
            progress = seed_progress
            crawl_run.restore_prior_progress(
                visited_discovery_states=[],
                emitted_external_ids=[
                    ref.property_detail_id for ref in seed_progress.listing_refs
                ],
                duplicates_skipped=0,
                pagination_loop_detected=False,
            )
        else:
            progress = self._start_discovery_progress(
                crawl_run,
                initial_page=current_page,
                resume_requested=start_page is not None
                and start_page != self.start_page,
            )
        self._publish_running_discovery(progress, crawl_run, duration_seconds=0.0)

        try:
            stop = self._walk_discovery_pages(
                crawl_run,
                progress,
                first_page=current_page,
                started=started,
                on_page_listings=on_page_listings,
                on_page_accepted=on_page_accepted,
            )
            result = self._publish_discovery(
                progress,
                crawl_run,
                run_state=stop.run_state,
                is_complete=stop.is_complete,
                stop_reason=stop.stop_reason,
                duration_seconds=_elapsed_seconds(started),
            )
            self._log_discovery_finished(result)
            return result
        except CrawlPausedError:
            # A policy pause is an incomplete run, not a failure.
            self._publish_discovery(
                progress,
                crawl_run,
                run_state="limited",
                is_complete=False,
                stop_reason="paused_by_policy",
                duration_seconds=_elapsed_seconds(started),
            )
            raise
        except ScrapeError as exc:
            self._publish_discovery(
                progress,
                crawl_run,
                run_state="failed",
                is_complete=False,
                stop_reason=_stop_reason_for_error(exc),
                duration_seconds=_elapsed_seconds(started),
                error=str(exc),
            )
            raise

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
        queue_processor: PropertyWorkQueueProcessor | None = None
        if drain_queue:
            shutdown = ShutdownSignal()
            shutdown.install_handlers()
            queue_processor = PropertyWorkQueueProcessor(
                settings=self.settings,
                queue=work_queue,
                processed_store=ProcessedMarkerStore(),
                metrics=self.run_metrics,
                logger=self.logger,
                client_run_id=identity.client_run_id,
                process_listing=self._process_one_listing_ref,
                shutdown=shutdown,
            )
            queue_processor.assert_queue_available_for_run()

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
                ctx.checkpoint_store.finalize(ctx.client_run_id)
                self.last_checkpoint = None
            else:
                self._finish_enumeration(ctx)
        self._settle_final_discovery(run_aborted=run_aborted, started=started)
        publish_run_final(
            self,
            self._run_summary_start,
            logger=self.logger,
            run_metrics=self.run_metrics,
            scrape_error=scrape_error,
            run_aborted=run_aborted,
            started_monotonic=started,
        )

    def _settle_final_discovery(self, *, run_aborted: bool, started: float) -> None:
        discovery = self.last_discovery
        if discovery is None:
            return
        if run_aborted:
            discovery.run_state = "aborted"
            discovery.is_complete = False
            discovery.stop_reason = "interrupted"
        discovery.duration_seconds = _elapsed_seconds(started)
        self.save_discovery_summary(discovery)

    def _finish_enumeration(self, ctx: CrawlRunContext) -> None:
        """Mark discovery done and tell workers they may report run-complete."""
        discovery = self.last_discovery
        discovered_count = len(discovery.listing_refs) if discovery is not None else 0
        is_complete = bool(discovery is not None and discovery.is_complete)
        ctx.work_queue.enqueue_many(
            [
                PropertyWorkItem.enumeration_complete(
                    client_run_id=ctx.client_run_id,
                    discovered_count=discovered_count,
                    is_complete=is_complete,
                )
            ]
        )
        current = self.last_checkpoint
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
        """Discover listings, then drain the in-memory/test queue in this process.

        Production is two processes: daemon enqueues, worker drains
        (``python run.py scrapers``).
        """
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
        self._run_summary_start = publish_run_start(
            self,
            ctx,
            logger=self.logger,
            run_metrics=self.run_metrics,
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

    def _advance_checkpoint_after_page(
        self,
        checkpoint_store: CheckpointStore,
        *,
        client_run_id: str,
        completed_page: int,
        batch_buffer: BatchBuffer,
    ) -> None:
        current = self.last_checkpoint
        if current is None or current.client_run_id != client_run_id:
            raise ScrapeError(
                f"Missing checkpoint state while advancing crawl run {client_run_id!r}"
            )
        updated = current.after_page_accepted(
            completed_page=completed_page,
            last_accepted_batch_sequence=batch_buffer.last_sequence,
        )
        checkpoint_store.save(updated)
        self.last_checkpoint = updated
        self.logger.info(
            "Checkpoint advanced for run %s: completed page %s, next page %s, "
            "last batch sequence %s",
            client_run_id,
            completed_page,
            updated.next_page,
            updated.last_accepted_batch_sequence,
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
        return create_property_work_queue(self.settings)

    def _create_asset_uploader(
        self,
        batch_sink: BatchSink,
    ) -> RecordAssetUploader | None:
        if not isinstance(batch_sink, HttpBatchSink):
            return None
        return RecordAssetUploader(
            batch_sink.ingestion_service,
            batch_sink.crawl_run_id,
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

    def _sync_checkpoint_batch_sequence(
        self,
        checkpoint_store: CheckpointStore,
        client_run_id: str,
        batch_buffer: BatchBuffer,
    ) -> None:
        checkpoint = self.last_checkpoint
        if checkpoint is None or checkpoint.client_run_id != client_run_id:
            return

        last_sequence = batch_buffer.last_sequence
        if last_sequence <= checkpoint.last_accepted_batch_sequence:
            return

        updated = checkpoint.with_last_accepted_batch_sequence(last_sequence)
        checkpoint_store.save(updated)
        self.last_checkpoint = updated
        self.logger.info(
            "Checkpoint batch sequence updated for run %s: lastAcceptedBatchSequence=%s",
            client_run_id,
            last_sequence,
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

    def _create_handoff_coordinator(self) -> PageHandoffCoordinator:
        return PageHandoffCoordinator(
            HandoffConfig(
                max_attempts=self.settings.ingestion_handoff_max_attempts,
                base_delay_seconds=self.settings.ingestion_handoff_base_delay_seconds,
                max_delay_seconds=self.settings.ingestion_handoff_max_delay_seconds,
            ),
            logger=self.logger,
            on_retry=lambda: record_handoff_retry(self.run_metrics),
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
        processed_store = ProcessedMarkerStore()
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
        )
        handoff = WorkerSessionRegistry.build_handoff(
            self.logger,
            self.settings,
            metrics,
        )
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
        trailing = batch_buffer.flush()
        if trailing:
            for batch, meta in trailing:
                handoff.submit_batch(
                    batch_sink,
                    batch,
                    meta,
                    page=None,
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
        if checkpoint_store is not None and client_run_id is not None:
            self._sync_checkpoint_batch_sequence(
                checkpoint_store,
                client_run_id,
                batch_buffer,
            )

    def _resolve_run_outcome(
        self,
        *,
        scrape_error: ScrapeError | None,
        run_aborted: bool,
    ) -> tuple[str, str | None]:
        # A pause still gates run-complete reporting, but it is not an error.
        if isinstance(scrape_error, CrawlPausedError):
            return self._batch_run_state(), None
        if scrape_error is not None:
            return "failed", str(scrape_error)
        if run_aborted:
            return "aborted", None
        return self._batch_run_state(), None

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
        # A failed handoff or abrupt abort must not flush more work or sync checkpoints.
        if not isinstance(scrape_error, HandoffError) and not run_aborted:
            self._drain_trailing_batches(
                batch_buffer,
                batch_sink,
                handoff=handoff,
                checkpoint_store=checkpoint_store,
                client_run_id=client_run_id,
                queue_processor=queue_processor,
            )

        run_state, error = self._resolve_run_outcome(
            scrape_error=scrape_error,
            run_aborted=run_aborted,
        )
        inventory = self._discovery_inventory()
        http_sink = isinstance(batch_sink, HttpBatchSink)
        is_complete = self._resolve_queue_aware_is_complete(
            inventory,
            queue_processor=queue_processor,
            scrape_error=scrape_error,
            run_aborted=run_aborted,
        )

        self.last_batch_run = batch_buffer.run_summary(
            locally_rejected_count=self.local_skip_count,
            run_state=run_state,
            error=error,
            is_complete=is_complete,
            discovered_count=inventory.discovered_count if inventory else 0,
        )
        if may_report_run_complete(
            scrape_error=scrape_error,
            run_aborted=run_aborted,
            http_sink=http_sink,
        ):
            self._report_run_complete(batch_sink, self.last_batch_run, inventory)
        else:
            self._log_run_complete_skipped(
                client_run_id=client_run_id,
                scrape_error=scrape_error,
                run_aborted=run_aborted,
                http_sink=http_sink,
            )
        batch_sink.write_run_summary(self.last_batch_run)

    def _describe_crawl_scope(self) -> str:
        filters = self._discovery_filters()
        if not filters:
            return "unfiltered (no city/bank filters)"
        parts: list[str] = []
        for key in ("cityId", "cityName", "bankId", "bankName"):
            value = filters.get(key)
            if value is not None:
                parts.append(f"{key}={value!r}" if isinstance(value, str) else f"{key}={value}")
        return ", ".join(parts)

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
        reasons: list[str] = []
        if scrape_error is not None:
            reasons.append(f"error={type(scrape_error).__name__}")
        if run_aborted:
            reasons.append("runAborted")
        if not http_sink:
            reasons.append("localSink")
        reason_text = ", ".join(reasons) if reasons else "preconditionsNotMet"
        self.logger.info(
            "Skipping run-complete report for clientRunId=%s (%s)",
            client_run_id or "unknown",
            reason_text,
        )

    def _resolve_queue_aware_is_complete(
        self,
        inventory: DiscoveryInventory | None,
        *,
        queue_processor: PropertyWorkQueueProcessor | None,
        scrape_error: ScrapeError | None,
        run_aborted: bool,
    ) -> bool:
        base = resolve_is_complete(inventory)
        if not base:
            return False
        if scrape_error is not None or run_aborted:
            return False
        if queue_processor is None:
            return base
        state = queue_processor.state
        metrics = self.run_metrics
        if metrics.queue_dead_lettered_count > 0:
            metrics.queue_run_downgraded_complete = True
            self.logger.warning(
                "Run isComplete downgraded: queue_dead_lettered_count=%s",
                metrics.queue_dead_lettered_count,
            )
            return False
        if state.final_drain_timed_out:
            metrics.queue_run_downgraded_complete = True
            self.logger.warning("Run isComplete downgraded: final queue drain timed out")
            return False
        if (
            state.circuit_breaker_tripped
            or state.mapping_breaker_tripped
            or state.aborted_run
        ):
            metrics.queue_run_downgraded_complete = True
            return False
        return True

    def _discovery_inventory(self) -> DiscoveryInventory | None:
        discovery = self.last_discovery
        if discovery is None:
            return None
        return discovery_inventory(
            run_state=discovery.run_state,
            is_complete=discovery.is_complete,
            discovered_count=len(discovery.listing_refs),
        )

    def _report_run_complete(
        self,
        sink: HttpBatchSink,
        summary: BatchRunSummary,
        inventory: DiscoveryInventory | None,
    ) -> None:
        try:
            sink.complete_run(
                build_run_complete_request(
                    ended_at=datetime.now(timezone.utc).replace(microsecond=0),
                    summary=summary,
                    inventory=inventory,
                ),
                idempotency_key=f"{summary.client_run_id}:complete",
            )
            report_is_complete = resolve_is_complete(inventory)
            self.logger.info(
                "Run-complete request sent for clientRunId=%s (reportIsComplete=%s)",
                summary.client_run_id,
                report_is_complete,
            )
        except Exception:
            self.logger.warning(
                "Could not report crawl completion for clientRunId=%s",
                summary.client_run_id,
                exc_info=True,
            )

    def _batch_run_state(self) -> str:
        discovery = self.last_discovery
        if discovery is None:
            return "complete"
        if discovery.run_state == "failed":
            return "failed"
        if not discovery.is_complete:
            return "partial"
        return "complete"

    def crawl_scope(self) -> dict[str, JsonValue]:
        """Scope identity used to match checkpoints and batches to this config."""
        scope: dict[str, JsonValue] = {
            "pageSize": self.page_size,
            "startPage": self.start_page,
        }
        if self.max_pages is not None:
            scope["maxPages"] = self.max_pages
        if self.end_page is not None:
            scope["endPage"] = self.end_page
        scope.update(self._persistent_filters())
        return scope

    def _batch_crawl_scope(self) -> dict[str, JsonValue]:
        return self.crawl_scope()

    def _run_start_scope(self) -> dict[str, JsonValue]:
        scope: dict[str, JsonValue] = {}
        if self._launch_filters_active():
            if self.city_name is not None:
                scope["city"] = self.city_name
            if self.bank_name is not None:
                scope["bank"] = self.bank_name
        if self.max_pages is not None:
            scope["pageLimit"] = self.max_pages
        if self.end_page is not None:
            scope["endPage"] = self.end_page
        return scope

    def _emit_auctions_to_batches(
        self,
        auctions: list[AuctionSubmission],
        *,
        batch_buffer: BatchBuffer,
        batch_sink: BatchSink,
        handoff: PageHandoffCoordinator,
        observed_at: datetime,
        page: int,
    ) -> None:
        pending: list[tuple[dict[str, Any], BatchMeta]] = []
        for auction in sorted(auctions, key=lambda item: item.external_id):
            wire = serialize_record(
                auction,
                observed_at=observed_at,
                image_ids=auction.image_document_ids(),
                lenient=self.source_config.submit_incomplete_records,
            )
            pending.extend(batch_buffer.add(wire))

        if not pending:
            return

        handoff.submit_page_batches(
            batch_sink,
            pending,
            buffer=batch_buffer,
            page=page,
            crawl_run_id=self.last_crawl_run_id,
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
            duration_seconds=_elapsed_seconds(started),
            crawl_run=crawl_run,
        )
        self.last_discovery = result
        auctions = self._map_listing_refs(admitted_refs)
        if page.hit_count > 0 and not auctions:
            raise ScrapeError(
                "BaankNet returned properties but none had the required fields"
            )
        result.duration_seconds = _elapsed_seconds(started)
        self.save_discovery_summary(result)
        return auctions

    def _process_one_listing_ref(
        self,
        raw_source: dict[str, JsonValue],
        property_detail_id: str,
        discovered_on_page: int,
        *,
        asset_uploader: RecordAssetUploader | None = None,
    ) -> AuctionSubmission | None:
        mapped = self._try_map_item(raw_source)
        if mapped is None:
            self.local_skip_count += 1
            return None
        snapshot = BaankNetSourceSnapshot(
            property_detail_id=property_detail_id,
            listing=raw_source,
        )
        mapped = self._enrich_listing_record(
            mapped,
            property_detail_id,
            snapshot=snapshot,
        )
        uploader = (
            self._asset_uploader if asset_uploader is None else asset_uploader
        )
        if uploader is not None:
            record_key = resolve_listing_identity(mapped).record_key
            mapped = uploader.upload_record_assets(
                mapped,
                record_key=record_key,
                snapshot_body=build_source_snapshot_bytes(snapshot),
            )
        self._drained_auctions.append(mapped)
        return mapped

    def _map_listing_refs(
        self,
        listing_refs: list[BaankNetListingRef],
    ) -> list[AuctionSubmission]:
        auctions: list[AuctionSubmission] = []
        self.mapping_errors = []
        page_skips = 0
        for ref in listing_refs:
            mapped = self._try_map_item(ref.raw_source)
            if mapped is None:
                page_skips += 1
                continue
            snapshot = BaankNetSourceSnapshot(
                property_detail_id=ref.property_detail_id,
                listing=ref.raw_source,
            )
            mapped = self._enrich_listing_record(
                mapped,
                ref.property_detail_id,
                snapshot=snapshot,
            )
            if self._asset_uploader is not None:
                record_key = resolve_listing_identity(mapped).record_key
                mapped = self._asset_uploader.upload_record_assets(
                    mapped,
                    record_key=record_key,
                    snapshot_body=build_source_snapshot_bytes(snapshot),
                )
            auctions.append(mapped)

        self._last_page_map_skips = page_skips
        self.local_skip_count += page_skips

        if listing_refs and not auctions:
            raise ScrapeError(
                "BaankNet returned properties but none had the required fields"
            )
        return auctions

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
        run = crawl_run or self.crawl_run
        return DiscoveryRunResult(
            filters=self._discovery_filters(),
            page_size=self.page_size,
            max_pages=self.max_pages,
            end_page=self.end_page,
            start_page=self.start_page if start_page is None else start_page,
            pages_visited=pages_visited,
            listing_refs=listing_refs,
            run_state=run_state,
            is_complete=is_complete,
            stop_reason=stop_reason,
            raw_properties=raw_properties,
            duration_seconds=duration_seconds,
            error=error,
            duplicates_skipped=run.duplicates_skipped if run is not None else 0,
            visited_discovery_states=(
                run.visited_discovery_states if run is not None else []
            ),
            pagination_loop_detected=(
                run.pagination_loop_detected if run is not None else False
            ),
        )

    def _listing_refs_from_discovery_payload(
        self,
        payload: dict[str, Any],
    ) -> list[BaankNetListingRef]:
        return listing_refs_from_payload(payload)

    def _load_discovery_state_for_resume(
        self,
        client_run_id: str | None,
    ) -> DiscoveryResumeState | None:
        """Reload prior output for this run, or None when it cannot be trusted."""
        if client_run_id is None:
            return None

        path = Path(self.output_file)
        payload, read_warning = read_discovery_payload(path)
        if read_warning is not None:
            self.logger.warning("%s", read_warning)
        if payload is None:
            return None

        mismatch = resume_payload_mismatch(
            payload,
            client_run_id=client_run_id,
            current_filters=self._discovery_filters(),
        )
        if mismatch is not None:
            self.logger.warning("%s", mismatch)
            return None

        listing_refs = listing_refs_from_payload(payload)
        if not listing_refs:
            return None

        self.logger.info(
            "Resuming discovery output with %d prior listing refs from %s",
            len(listing_refs),
            path,
        )
        return build_resume_state(
            payload,
            listing_refs,
            default_start_page=self.start_page,
        )

    def save_discovery_summary(self, discovery: DiscoveryRunResult) -> str:
        path = Path(self.output_file)
        atomic_write_json(
            path,
            discovery_summary_payload(
                discovery,
                source=self.scraper_name,
                client_run_id=self._active_client_run_id,
                mapping_errors=self.mapping_errors,
            ),
        )
        self.logger.info(
            "Wrote %d listing refs to %s (runState=%s, isComplete=%s)",
            len(discovery.listing_refs),
            path,
            discovery.run_state,
            discovery.is_complete,
        )
        return str(path)

    def save_raw_json(self, properties: list[dict[str, JsonValue]]) -> str:
        refs = [
            BaankNetListingRef(
                property_detail_id=str(item.get("propertyDetailId")),
                source_url=SOURCE_DETAIL_URL.format(
                    property_detail_id=item.get("propertyDetailId")
                ),
                discovered_on_page=self.start_page,
                auction_id=optional_id(item.get("auctionId")),
                raw_source=item,
            )
            for item in properties
            if item.get("propertyDetailId") is not None
        ]
        crawl_run = self._begin_crawl_run()
        crawl_run.begin_discovery_state(self.start_page)
        admitted_refs = self._admit_listing_refs(crawl_run, refs)
        return self.save_discovery_summary(
            self._build_discovery_result(
                pages_visited=1,
                listing_refs=admitted_refs,
                raw_properties=properties,
                run_state="limited",
                is_complete=False,
                stop_reason=(
                    "page_limit"
                    if self.source_config.is_page_bounded()
                    else "manual"
                ),
                duration_seconds=0.0,
                crawl_run=crawl_run,
            )
        )

    def _parse_discovery_page(
        self,
        body: JsonValue,
        requested_page: int,
    ) -> DiscoveryPageResult:
        hits, current_page, total_pages, total = self._parse_listing_envelope(body)
        if current_page != requested_page:
            raise ScrapeError(
                "BaankNet pagination envelope mismatch: "
                f"requested page={requested_page}, response currentPage={current_page}"
            )

        listing_refs = [
            ref
            for ref in (self._listing_ref_from_hit(item, requested_page) for item in hits)
            if ref is not None
        ]
        return DiscoveryPageResult(
            requested_page=requested_page,
            current_page=current_page,
            total_pages=total_pages,
            total=total,
            hit_count=len(hits),
            listing_refs=listing_refs,
            continuation_exhausted=source_continuation_exhausted(
                current_page=current_page,
                total_pages=total_pages,
                hit_count=len(hits),
                page_size=self.page_size,
            ),
        )

    def _listing_ref_from_hit(
        self,
        item: dict[str, JsonValue],
        page: int,
    ) -> BaankNetListingRef | None:
        external_id = item.get("propertyDetailId")
        if external_id is None:
            self.logger.warning(
                "Skipping BaankNet discovery hit missing propertyDetailId"
            )
            return None
        property_detail_id = str(external_id)
        return BaankNetListingRef(
            property_detail_id=property_detail_id,
            source_url=SOURCE_DETAIL_URL.format(
                property_detail_id=property_detail_id
            ),
            discovered_on_page=page,
            auction_id=optional_id(item.get("auctionId")),
            raw_source=item,
        )

    def _parse_listing_envelope(
        self,
        body: JsonValue,
    ) -> tuple[list[dict[str, JsonValue]], int, int, int]:
        data = require_listing_data(body)
        hits_raw = data.get("data")
        if not isinstance(hits_raw, list):
            raise ScrapeError("BaankNet response did not include a property list")

        return (
            unwrap_hits(hits_raw),
            require_positive_int(data.get("currentPage"), "currentPage"),
            require_positive_int(data.get("totalPages"), "totalPages"),
            require_non_negative_int(data.get("total"), "total"),
        )

    def _extract_properties(self, body: JsonValue) -> list[dict[str, JsonValue]]:
        return extract_properties(body)

    def _try_map_item(self, item: dict[str, JsonValue]) -> AuctionSubmission | None:
        """Map listing `_source` into AuctionSubmission. Detail enrichment is separate."""
        outcome = map_listing_item(
            item,
            allow_incomplete=self.source_config.submit_incomplete_records,
        )
        if outcome.issue is not None:
            self._record_mapping_error(outcome.issue)
        for warning in outcome.warnings:
            self.logger.warning("%s", warning)
        return outcome.auction

    def _enrich_listing_record(
        self,
        auction: AuctionSubmission,
        property_detail_id: str,
        *,
        snapshot: BaankNetSourceSnapshot | None = None,
    ) -> AuctionSubmission:
        detail = self._fetch_detail_record(property_detail_id)
        if detail is not None:
            if snapshot is not None:
                snapshot.detail = detail
            auction = enrich_from_detail_api(auction, detail)
        property_detail = self._fetch_property_detail_record(property_detail_id)
        if property_detail is not None:
            if snapshot is not None:
                snapshot.property_detail = property_detail
            auction = enrich_from_property_detail_api(
                auction,
                property_detail,
                property_detail_id=property_detail_id,
            )
        return auction

    def _detail_headers(self, property_detail_id: str) -> dict[str, str]:
        return {
            "Accept": "application/json",
            "Origin": SITE_ORIGIN,
            "Referer": SOURCE_DETAIL_URL.format(
                property_detail_id=property_detail_id
            ),
        }

    def _fetch_detail_record(
        self, property_detail_id: str
    ) -> dict[str, JsonValue] | None:
        return self._fetch_json_record(
            DETAIL_PATH.format(property_detail_id=property_detail_id),
            property_detail_id=property_detail_id,
            label="detail",
            parse=detail_record,
        )

    def _fetch_property_detail_record(
        self, property_detail_id: str
    ) -> dict[str, JsonValue] | None:
        return self._fetch_json_record(
            PROPERTY_DETAIL_PATH.format(property_detail_id=property_detail_id),
            property_detail_id=property_detail_id,
            label="property detail",
            parse=property_detail_record,
        )

    def _fetch_json_record(
        self,
        path: str,
        *,
        property_detail_id: str,
        label: str,
        parse: Callable[[JsonValue], dict[str, JsonValue] | None],
    ) -> dict[str, JsonValue] | None:
        try:
            response = self.fetch(
                path,
                method="GET",
                pace="detail",
                headers=self._detail_headers(property_detail_id),
            )
        except ScrapeError as exc:
            self.logger.warning(
                "Optional BaankNet %s fetch failed for %s: %s",
                label,
                property_detail_id,
                exc,
            )
            return None

        record = parse(response.body)
        if record is None:
            self.logger.warning(
                "Optional BaankNet %s for %s missing data object",
                label,
                property_detail_id,
            )
        return record

    def _record_mapping_error(self, issue: MappingIssue) -> None:
        entry: dict[str, JsonValue] = {
            "propertyDetailId": issue.property_detail_id,
            "reason": issue.reason,
            "fields": issue.fields,
        }
        self.mapping_errors.append(entry)
        submitted = (
            self.source_config.submit_incomplete_records
            and issue.property_detail_id is not None
        )
        message = (
            "Incomplete BaankNet property %s: %s (%s); submitting for API validation"
            if submitted
            else "Skipping BaankNet property %s: %s (%s)"
        )
        self.logger.warning(
            message,
            issue.property_detail_id or "unknown",
            issue.reason,
            ", ".join(issue.fields),
        )


def _elapsed_seconds(started: float) -> float:
    return round(time.monotonic() - started, 3)


def _stop_reason_for_error(exc: ScrapeError) -> str:
    message = str(exc).lower()
    if "http request failed" in message:
        return "transport_error"
    if "pagination loop" in message:
        return "pagination_loop"
    return "source_error"
