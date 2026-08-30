from __future__ import annotations

import json
import re
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, ClassVar, Literal

from config.settings import Settings
from ingestion.v1.batching import BatchBuffer, BatchMeta, BatchRunSummary
from ingestion.v1.constants import CONTRACT_VERSION
from ingestion.v1.serializer import serialize_record
from models.auction import Address, AuctionSubmission, ImageRef, PropertySubmission
from scrapers.base.base_scraper import BaseScraper
from scrapers.base.exceptions import ScrapeError
from scrapers.crawl.checkpoint import CheckpointError, CheckpointStore, CrawlCheckpoint
from scrapers.crawl.local_checkpoint import LocalFileCheckpointStore
from scrapers.crawl.run_state import CrawlRunState
from ingestion.v1.envelope import build_complete_request
from scrapers.handoff import HandoffConfig, HandoffError, HandoffFailure, PageHandoffCoordinator
from scrapers.sinks.base import BatchSink, ServerBoundSink
from scrapers.sinks.factory import RunStartSpec, create_batch_sink
from scrapers.sinks.http_batch import HttpBatchSink
from services.auctra_api import AuctraApiError
from utils.http_client import HttpResponse
from utils.json_types import JsonValue

# BaankNet listing API (same call the website uses on /property-listing).
LISTING_PATH = "/detail/property-filter"
DETAIL_PATH = "/detail/{property_detail_id}"
OUTPUT_FILE = "baank_net_properties.json"
SOURCE_DETAIL_URL = "https://baanknet.com/property-detail/{property_detail_id}"
SOURCE_LISTING_PREFIX = "BAANKNET"

_TYPE_TOKEN_LOCALITIES = frozenset(
    {"RESIDENTIAL", "COMMERCIAL", "INDUSTRIAL", "AGRICULTURAL"}
)
_AREA_UNIT_MAP = {
    "sq feet": "SQFT",
    "square feet": "SQFT",
    "sq ft": "SQFT",
    "sqft": "SQFT",
    "sq.m": "SQM",
    "sq m": "SQM",
    "square meter": "SQM",
    "square metres": "SQM",
    "acre": "ACRE",
    "acres": "ACRE",
    "hectare": "HECTARE",
    "hectares": "HECTARE",
}
_PHOTO_FILE_ID_RE = re.compile(
    r"/Property/Images/.+/(\d+)/(\d+)\.[A-Za-z0-9]+(?:\?.*)?$",
    re.IGNORECASE,
)

RunState = Literal["complete", "limited", "failed"]


@dataclass(frozen=True)
class CrawlRunIdentity:
    """Resolved identity for a new or resumed crawl run."""

    client_run_id: str
    start_page: int
    starting_batch_sequence: int
    run_started_at: datetime


@dataclass
class BaankNetListingRef:
    """One discovered listing reference. Page position is never identity."""

    property_detail_id: str
    source_url: str
    discovered_on_page: int
    auction_id: str | None = None
    raw_source: dict[str, JsonValue] = field(default_factory=dict)


@dataclass
class DiscoveryPageResult:
    requested_page: int
    current_page: int
    total_pages: int
    total: int
    hit_count: int
    listing_refs: list[BaankNetListingRef]
    continuation_exhausted: bool


@dataclass
class DiscoveryRunResult:
    filters: dict[str, JsonValue]
    page_size: int
    page_limit: int | None
    start_page: int
    pages_visited: int
    listing_refs: list[BaankNetListingRef]
    run_state: RunState
    is_complete: bool
    stop_reason: str
    raw_properties: list[dict[str, JsonValue]] = field(default_factory=list)
    duration_seconds: float = 0.0
    error: str | None = None
    duplicates_skipped: int = 0
    visited_discovery_states: list[int] = field(default_factory=list)
    pagination_loop_detected: bool = False


class BaankNetScraper(BaseScraper):
    # Child scraper for baanknet.com — page-based discovery for launch scope.

    scraper_name: ClassVar[str] = "baank_net"
    endpoint: ClassVar[str] = "https://baanknet.com/api/v1/property"
    requires_api_key: ClassVar[bool] = False

    def __init__(
        self,
        settings: Settings,
        *,
        batch_sink_factory: Callable[[str], BatchSink] | None = None,
        checkpoint_store_factory: Callable[[], CheckpointStore] | None = None,
    ):
        super().__init__(settings)
        self.output_file = OUTPUT_FILE
        self.city_id = settings.baank_net_city_id
        self.city_name = settings.baank_net_city_name
        self.bank_id = settings.baank_net_bank_id
        self.bank_name = settings.baank_net_bank_name
        self.page = settings.baank_net_page
        self.limit = settings.baank_net_limit
        self.page_limit = settings.baank_net_page_limit
        self.detail_enrichment_enabled = settings.baank_net_fetch_detail
        self.last_discovery: DiscoveryRunResult | None = None
        self.last_batch_run: BatchRunSummary | None = None
        self.last_checkpoint: CrawlCheckpoint | None = None
        self.last_crawl_run_id: str | None = None
        self.last_handoff_failure: HandoffFailure | None = None
        self.mapping_errors: list[dict[str, JsonValue]] = []
        self.crawl_run: CrawlRunState | None = None
        self._batch_sink_factory = batch_sink_factory
        self._checkpoint_store_factory = checkpoint_store_factory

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
            "Origin": "https://baanknet.com",
            "Referer": "https://baanknet.com/property-listing",
        }

    def build_payload(self, page: int | None = None) -> JsonValue:
        # POST body for the configured launch scope and page size.
        return {
            "search": self._launch_scope_filters(),
            "range": {},
            "sort": {"type": "mostrecent", "postedSince": ""},
            "page": self.page if page is None else page,
            "limit": self.limit,
        }

    def _launch_scope_filters(self) -> dict[str, JsonValue]:
        return {
            "cityId": self.city_id,
            "bankId": self.bank_id,
        }

    def discover(
        self,
        *,
        start_page: int | None = None,
        on_page_listings: Callable[[list[BaankNetListingRef], int], None]
        | None = None,
    ) -> DiscoveryRunResult:
        """Walk listing pages one at a time and emit listing references."""
        crawl_run = self.crawl_run or self._begin_crawl_run()
        started = time.monotonic()
        initial_page = self.page if start_page is None else start_page
        current_page = initial_page
        pages_visited = 0
        all_refs: list[BaankNetListingRef] = []
        raw_properties: list[dict[str, JsonValue]] = []
        stop_reason = "source_termination"
        run_state: RunState = "complete"
        is_complete = True

        try:
            while True:
                crawl_run.begin_discovery_state(current_page)

                self.logger.info(
                    "Discovering BaankNet page %s (page_size=%s, page_limit=%s)",
                    current_page,
                    self.limit,
                    self.page_limit,
                )
                response = self.fetch(
                    LISTING_PATH,
                    method="POST",
                    body=self.build_payload(page=current_page),
                )
                page_result = self._parse_discovery_page(response.body, current_page)
                pages_visited += 1
                admitted = self._admit_listing_refs(crawl_run, page_result.listing_refs)
                all_refs.extend(admitted)
                raw_properties.extend(
                    ref.raw_source for ref in admitted if ref.raw_source
                )
                if on_page_listings is not None:
                    on_page_listings(admitted, current_page)

                if page_result.continuation_exhausted:
                    stop_reason = "source_termination"
                    run_state = "complete"
                    is_complete = True
                    break

                if self.page_limit is not None and pages_visited >= self.page_limit:
                    stop_reason = "page_limit"
                    run_state = "limited"
                    is_complete = False
                    break

                current_page = crawl_run.next_discovery_page(current_page)

            result = self._build_discovery_result(
                pages_visited=pages_visited,
                listing_refs=all_refs,
                raw_properties=raw_properties,
                run_state=run_state,
                is_complete=is_complete,
                stop_reason=stop_reason,
                duration_seconds=_elapsed_seconds(started),
                crawl_run=crawl_run,
                start_page=initial_page,
            )
            self.last_discovery = result
            self.logger.info(
                "Discovery finished: state=%s pages=%s refs=%s reason=%s duration=%.3fs",
                result.run_state,
                result.pages_visited,
                len(result.listing_refs),
                result.stop_reason,
                result.duration_seconds,
            )
            return result
        except ScrapeError as exc:
            failed = self._build_discovery_result(
                pages_visited=pages_visited,
                listing_refs=all_refs,
                raw_properties=raw_properties,
                run_state="failed",
                is_complete=False,
                stop_reason=_stop_reason_for_error(exc),
                duration_seconds=_elapsed_seconds(started),
                error=str(exc),
                crawl_run=crawl_run,
                start_page=initial_page,
            )
            self.last_discovery = failed
            self.save_discovery_summary(failed)
            raise

    def scrape(self) -> list[AuctionSubmission]:
        started = time.monotonic()
        auctions: list[AuctionSubmission] = []
        checkpoint_store = self._create_checkpoint_store()
        identity = self._resolve_run_identity(checkpoint_store)
        observed_at = datetime.now(timezone.utc)
        batch_sink = self._create_batch_sink(identity)
        self._bind_server_crawl_run(checkpoint_store, batch_sink)
        batch_buffer = self._create_batch_buffer(identity, batch_sink=batch_sink)
        handoff = self._create_handoff_coordinator()
        client_run_id = identity.client_run_id
        scrape_error: ScrapeError | None = None
        run_aborted = False

        def on_page_listings(refs: list[BaankNetListingRef], page: int) -> None:
            page_auctions = self._map_listing_refs(refs)
            auctions.extend(page_auctions)
            self._emit_auctions_to_batches(
                page_auctions,
                batch_buffer=batch_buffer,
                batch_sink=batch_sink,
                handoff=handoff,
                observed_at=observed_at,
                page=page,
            )
            self._advance_checkpoint_after_page(
                checkpoint_store,
                client_run_id=client_run_id,
                completed_page=page,
                batch_buffer=batch_buffer,
            )

        self._begin_crawl_run()
        try:
            try:
                self.discover(
                    start_page=identity.start_page,
                    on_page_listings=on_page_listings,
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
            self._finalize_batch_handoff(
                batch_buffer,
                batch_sink,
                handoff=handoff,
                scrape_error=scrape_error,
                run_aborted=run_aborted,
            )
            if scrape_error is None and not run_aborted:
                checkpoint_store.finalize(client_run_id)
                self.last_checkpoint = None
            if self.last_discovery is not None:
                self.last_discovery.duration_seconds = _elapsed_seconds(started)
                self.save_discovery_summary(self.last_discovery)

    def _create_checkpoint_store(self) -> CheckpointStore:
        if self._checkpoint_store_factory is not None:
            return self._checkpoint_store_factory()
        return LocalFileCheckpointStore(
            Path(self.settings.ingestion_checkpoint_dir),
        )

    def _resolve_run_identity(
        self,
        checkpoint_store: CheckpointStore,
    ) -> CrawlRunIdentity:
        scope = self._batch_crawl_scope()
        resume_id = self.settings.ingestion_resume_client_run_id
        if resume_id:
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
                    expected_scope=scope,
                    expected_contract_version=CONTRACT_VERSION,
                )
            except CheckpointError as exc:
                raise ScrapeError(f"Cannot resume crawl run: {exc}") from exc
            self.last_checkpoint = checkpoint
            self.last_crawl_run_id = checkpoint.crawl_run_id
            self.logger.info(
                "Resuming BaankNet crawl run %s from page %s (last batch sequence %s)",
                checkpoint.client_run_id,
                checkpoint.next_page,
                checkpoint.last_accepted_batch_sequence,
            )
            return CrawlRunIdentity(
                client_run_id=checkpoint.client_run_id,
                start_page=checkpoint.next_page,
                starting_batch_sequence=checkpoint.last_accepted_batch_sequence + 1,
                run_started_at=checkpoint.run_started_at_datetime(),
            )

        client_run_id = str(uuid.uuid4())
        initial = CrawlCheckpoint.new_run(
            client_run_id=client_run_id,
            source_name=SOURCE_LISTING_PREFIX,
            crawl_scope=scope,
            start_page=self.page,
            contract_version=CONTRACT_VERSION,
        )
        checkpoint_store.save(initial)
        self.last_checkpoint = initial
        self.last_crawl_run_id = None
        self.logger.info(
            "Started BaankNet crawl run %s at page %s",
            client_run_id,
            self.page,
        )
        return CrawlRunIdentity(
            client_run_id=client_run_id,
            start_page=self.page,
            starting_batch_sequence=1,
            run_started_at=initial.run_started_at_datetime(),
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
    ) -> BatchBuffer:
        return BatchBuffer(
            self._effective_batch_size(batch_sink),
            client_run_id=identity.client_run_id,
            source_name=SOURCE_LISTING_PREFIX,
            scope=self._batch_crawl_scope(),
            starting_sequence=identity.starting_batch_sequence,
        )

    def _effective_batch_size(self, batch_sink: BatchSink) -> int:
        configured = self.settings.get_batch_size(self.scraper_name)
        if not isinstance(batch_sink, ServerBoundSink):
            return configured
        # Server-advertised limits win when they are stricter than local config.
        negotiated = min(configured, batch_sink.max_batch_records)
        if negotiated != configured:
            self.logger.info(
                "Batch size reduced from %d to %d by server limits",
                configured,
                negotiated,
            )
        return negotiated

    def _create_batch_sink(self, identity: CrawlRunIdentity) -> BatchSink:
        if self._batch_sink_factory is not None:
            return self._batch_sink_factory(identity.client_run_id)
        try:
            return create_batch_sink(
                self.settings,
                client_run_id=identity.client_run_id,
                scraper_name=self.scraper_name,
                run_start=RunStartSpec(
                    mode=self.settings.ingestion_run_mode,
                    scope=self._run_start_scope(),
                    started_at=identity.run_started_at,
                    scraper_version=self.settings.scraper_version,
                ),
            )
        except (AuctraApiError, ValueError) as exc:
            # Checkpoint is already durable, so the run stays resumable.
            raise ScrapeError(f"Cannot open ingestion batch sink: {exc}") from exc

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
            # Already-accepted batches replay idempotently, so this is informational.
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

    def _create_handoff_coordinator(self) -> PageHandoffCoordinator:
        return PageHandoffCoordinator(
            HandoffConfig(
                max_attempts=self.settings.ingestion_handoff_max_attempts,
                base_delay_seconds=self.settings.ingestion_handoff_base_delay_seconds,
                max_delay_seconds=self.settings.ingestion_handoff_max_delay_seconds,
            ),
            logger=self.logger,
        )

    def _finalize_batch_handoff(
        self,
        batch_buffer: BatchBuffer,
        batch_sink: BatchSink,
        *,
        handoff: PageHandoffCoordinator,
        scrape_error: ScrapeError | None,
        run_aborted: bool = False,
    ) -> None:
        # After a mid-page handoff failure, a partial tail may remain in the buffer.
        # Do not flush/submit it here — that would skip the failed sequence and
        # create a gap on the server (e.g. seq 1 accepted, seq 2 failed, seq 3 sent).
        if not isinstance(scrape_error, HandoffError):
            trailing = batch_buffer.flush()
            if trailing:
                handoff.submit_page_batches(
                    batch_sink,
                    trailing,
                    buffer=batch_buffer,
                    page=None,
                    crawl_run_id=self.last_crawl_run_id,
                )

        if scrape_error is not None:
            run_state = "failed"
            error = str(scrape_error)
        elif run_aborted:
            run_state = "aborted"
            error = None
        else:
            run_state = self._batch_run_state()
            error = None

        self.last_batch_run = batch_buffer.run_summary(
            locally_rejected_count=len(self.mapping_errors),
            run_state=run_state,
            error=error,
        )
        if (
            scrape_error is None
            and not run_aborted
            and isinstance(batch_sink, HttpBatchSink)
        ):
            self._report_run_complete(batch_sink, self.last_batch_run)
        batch_sink.write_run_summary(self.last_batch_run)

    def _report_run_complete(
        self,
        sink: HttpBatchSink,
        summary: BatchRunSummary,
    ) -> None:
        discovery = self.last_discovery
        try:
            sink.complete_run(
                build_complete_request(
                    ended_at=datetime.now(timezone.utc).replace(microsecond=0),
                    last_sequence=summary.last_sequence,
                    discovered_count=len(discovery.listing_refs) if discovery else 0,
                    submitted_record_count=summary.submitted_record_count,
                    locally_rejected_count=summary.locally_rejected_count,
                    is_complete=discovery.is_complete if discovery else True,
                ),
                idempotency_key=f"{summary.client_run_id}:complete",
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

    def _batch_crawl_scope(self) -> dict[str, JsonValue]:
        # Local scope: source-specific ids, used for checkpoint resume compatibility.
        return {
            "cityId": self.city_id,
            "cityName": self.city_name,
            "bankId": self.bank_id,
            "bankName": self.bank_name,
            "pageSize": self.limit,
            "pageLimit": self.page_limit,
            "startPage": self.page,
        }

    def _run_start_scope(self) -> dict[str, JsonValue]:
        # Wire scope: human labels the API compares across resumes of the same run.
        scope: dict[str, JsonValue] = {
            "city": self.city_name,
            "bank": self.bank_name,
        }
        if self.page_limit is not None:
            scope["pageLimit"] = self.page_limit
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
        # Single-page path used by fixture/parser tests.
        crawl_run = self._begin_crawl_run()
        started = time.monotonic()
        crawl_run.begin_discovery_state(self.page)
        page = self._parse_discovery_page(response.body, self.page)
        admitted_refs = self._admit_listing_refs(crawl_run, page.listing_refs)
        result = self._build_discovery_result(
            pages_visited=1,
            listing_refs=admitted_refs,
            raw_properties=[
                ref.raw_source for ref in admitted_refs if ref.raw_source
            ],
            run_state="limited" if self.page_limit is not None else "complete",
            is_complete=self.page_limit is None and page.continuation_exhausted,
            stop_reason=(
                "page_limit" if self.page_limit is not None else "source_termination"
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

    def _map_listing_refs(
        self,
        listing_refs: list[BaankNetListingRef],
    ) -> list[AuctionSubmission]:
        auctions: list[AuctionSubmission] = []
        self.mapping_errors = []
        for ref in listing_refs:
            mapped = self._try_map_item(ref.raw_source)
            if mapped is None:
                continue
            if self.detail_enrichment_enabled:
                mapped = self._enrich_from_detail(mapped, ref.property_detail_id)
            auctions.append(mapped)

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
            filters={
                "cityId": self.city_id,
                "cityName": self.city_name,
                "bankId": self.bank_id,
                "bankName": self.bank_name,
            },
            page_size=self.limit,
            page_limit=self.page_limit,
            start_page=self.page if start_page is None else start_page,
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

    def save_discovery_summary(self, discovery: DiscoveryRunResult) -> str:
        path = Path(self.output_file)
        if discovery.run_state == "failed":
            run_mode = "FAILED"
        elif discovery.is_complete:
            run_mode = "COMPLETE"
        else:
            run_mode = "LIMITED"
        payload = {
            "source": self.scraper_name,
            "runMode": run_mode,
            "runState": discovery.run_state,
            "isComplete": discovery.is_complete,
            "stopReason": discovery.stop_reason,
            "durationSeconds": discovery.duration_seconds,
            "startPage": discovery.start_page,
            "pageSize": discovery.page_size,
            "pageLimit": discovery.page_limit,
            "pagesVisited": discovery.pages_visited,
            "filters": discovery.filters,
            "count": len(discovery.listing_refs),
            "error": discovery.error,
            "duplicatesSkipped": discovery.duplicates_skipped,
            "visitedDiscoveryStates": discovery.visited_discovery_states,
            "paginationLoopDetected": discovery.pagination_loop_detected,
            "mappingErrors": self.mapping_errors,
            "listingRefs": [
                {
                    "propertyDetailId": ref.property_detail_id,
                    "sourceUrl": ref.source_url,
                    "discoveredOnPage": ref.discovered_on_page,
                    "auctionId": ref.auction_id,
                }
                for ref in discovery.listing_refs
            ],
            "properties": discovery.raw_properties,
        }
        path.write_text(
            json.dumps(payload, indent=2, ensure_ascii=False, default=str),
            encoding="utf-8",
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
        # Backward-compatible helper for older tests; prefer save_discovery_summary.
        refs = [
            BaankNetListingRef(
                property_detail_id=str(item.get("propertyDetailId")),
                source_url=SOURCE_DETAIL_URL.format(
                    property_detail_id=item.get("propertyDetailId")
                ),
                discovered_on_page=self.page,
                auction_id=_optional_id(item.get("auctionId")),
                raw_source=item,
            )
            for item in properties
            if item.get("propertyDetailId") is not None
        ]
        crawl_run = self._begin_crawl_run()
        crawl_run.begin_discovery_state(self.page)
        admitted_refs = self._admit_listing_refs(crawl_run, refs)
        return self.save_discovery_summary(
            self._build_discovery_result(
                pages_visited=1,
                listing_refs=admitted_refs,
                raw_properties=properties,
                run_state="limited",
                is_complete=False,
                stop_reason="page_limit" if self.page_limit is not None else "manual",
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

        listing_refs: list[BaankNetListingRef] = []
        for item in hits:
            external_id = item.get("propertyDetailId")
            if external_id is None:
                self.logger.warning(
                    "Skipping BaankNet discovery hit missing propertyDetailId"
                )
                continue
            property_detail_id = str(external_id)
            listing_refs.append(
                BaankNetListingRef(
                    property_detail_id=property_detail_id,
                    source_url=SOURCE_DETAIL_URL.format(
                        property_detail_id=property_detail_id
                    ),
                    discovered_on_page=requested_page,
                    auction_id=_optional_id(item.get("auctionId")),
                    raw_source=item,
                )
            )

        continuation_exhausted = _source_continuation_exhausted(
            current_page=current_page,
            total_pages=total_pages,
            hit_count=len(hits),
            page_size=self.limit,
        )
        return DiscoveryPageResult(
            requested_page=requested_page,
            current_page=current_page,
            total_pages=total_pages,
            total=total,
            hit_count=len(hits),
            listing_refs=listing_refs,
            continuation_exhausted=continuation_exhausted,
        )

    def _parse_listing_envelope(
        self,
        body: JsonValue,
    ) -> tuple[list[dict[str, JsonValue]], int, int, int]:
        if not isinstance(body, dict):
            raise ScrapeError("BaankNet response must be a JSON object")

        data = body.get("data")
        if not isinstance(data, dict):
            raise ScrapeError("BaankNet response missing data object")

        hits_raw = data.get("data")
        if not isinstance(hits_raw, list):
            raise ScrapeError("BaankNet response did not include a property list")

        current_page = _require_positive_int(data.get("currentPage"), "currentPage")
        total_pages = _require_positive_int(data.get("totalPages"), "totalPages")
        total = _require_non_negative_int(data.get("total"), "total")

        properties: list[dict[str, JsonValue]] = []
        for hit in hits_raw:
            if not isinstance(hit, dict):
                continue
            source = hit.get("_source")
            properties.append(source if isinstance(source, dict) else hit)
        return properties, current_page, total_pages, total

    def _extract_properties(self, body: JsonValue) -> list[dict[str, JsonValue]]:
        # Kept for existing unit tests; discovery uses _parse_listing_envelope.
        if not isinstance(body, dict):
            raise ScrapeError("BaankNet response must be a JSON object")

        data = body.get("data")
        hits = data.get("data") if isinstance(data, dict) else data
        if not isinstance(hits, list):
            raise ScrapeError("BaankNet response did not include a property list")

        properties: list[dict[str, JsonValue]] = []
        for hit in hits:
            if not isinstance(hit, dict):
                continue
            source = hit.get("_source")
            properties.append(source if isinstance(source, dict) else hit)
        return properties

    def _try_map_item(self, item: dict[str, JsonValue]) -> AuctionSubmission | None:
        """Map listing `_source` into AuctionSubmission. Detail enrichment is separate."""
        external_id = item.get("propertyDetailId")
        if external_id is None:
            self._record_mapping_error(
                property_detail_id=None,
                reason="missing propertyDetailId",
                fields=["propertyDetailId"],
            )
            return None

        property_detail_id = str(external_id)
        bank_name = _normalize_name(_non_empty_str(item.get("bankName")))
        city = _normalize_name(_non_empty_str(item.get("cityName")))
        state = _normalize_name(_non_empty_str(item.get("stateName")))
        line1 = _normalize_name(_address_line1(item))

        missing = [
            name
            for name, value in (
                ("bankName", bank_name),
                ("cityName", city),
                ("stateName", state),
                ("address line1", line1),
            )
            if value is None
        ]
        if missing:
            self._record_mapping_error(
                property_detail_id=property_detail_id,
                reason="missing required fields",
                fields=missing,
            )
            return None

        # Listing / property attributes (identity + static property evidence).
        area_value, area_unit = _map_area(item)
        possession = _normalize_name(_non_empty_str(item.get("propertyPossessionType")))
        images = _map_images(item, property_detail_id)

        # Auction-event attributes (may be absent when no auction is scheduled).
        reserve_price = _reserve_price(item)
        auction_start = _parse_datetime(item.get("auctionStartTime"))
        auction_end = _parse_datetime(item.get("auctionEndTime"))
        emd_deadline = _parse_datetime(item.get("emdEndTime"))
        inspection_at = _parse_datetime(item.get("inspectionStart"))

        if item.get("isAuctionAvailable") is True and item.get("auctionId") is None:
            self.logger.warning(
                "BaankNet property %s has isAuctionAvailable=true but no auctionId",
                property_detail_id,
            )
        if item.get("auctionId") is not None and item.get("isAuctionAvailable") is False:
            self.logger.warning(
                "BaankNet property %s has auctionId while isAuctionAvailable=false",
                property_detail_id,
            )

        return AuctionSubmission(
            source_name="BAANKNET",
            external_id=property_detail_id,
            external_property_id=_non_empty_str(item.get("propertyUniqueId")),
            bank_name=bank_name,
            bank_branch=_normalize_name(_non_empty_str(item.get("departmentName"))),
            property=PropertySubmission(
                property_type=_map_property_type(item),
                address=Address(
                    line1=line1,
                    city=city,
                    state=state,
                    postal_code=(
                        str(item["pincode"]) if item.get("pincode") is not None else None
                    ),
                ),
                title=_non_empty_str(item.get("propertyHeading")),
                description=_non_empty_str(item.get("propertyTitle")),
                occupancy_status=possession,
                area_value=area_value,
                area_unit=area_unit,
                images=images,
            ),
            # Money is INR numeric amounts; model currency documents the unit.
            reserve_price=reserve_price,
            emd_amount=None,  # not present on listing `_source`
            currency="INR",
            source_url=SOURCE_DETAIL_URL.format(property_detail_id=property_detail_id),
            auction_start_at=auction_start,
            auction_end_at=auction_end,
            emd_deadline_at=emd_deadline,
            inspection_at=inspection_at,
            possession_status=possession,
            contact_name=_normalize_name(_non_empty_str(item.get("inspectionName"))),
            contact_phone=_non_empty_str(item.get("inspectionMobileNo")),
        )

    def _enrich_from_detail(
        self,
        auction: AuctionSubmission,
        property_detail_id: str,
    ) -> AuctionSubmission:
        """Fill empty optionals from detail API when listing evidence is incomplete."""
        if not _detail_enrichment_needed(auction):
            return auction

        self.logger.info(
            "BaankNet listing %s missing optional fields; fetching detail",
            property_detail_id,
        )
        detail = self._fetch_detail(property_detail_id)
        if detail is None:
            return auction

        if auction.bank_branch is None:
            auction.bank_branch = _normalize_name(_non_empty_str(detail.get("branch")))

        if auction.external_property_id is None:
            auction.external_property_id = _non_empty_str(detail.get("bankPropertyId"))

        # Do not invent required address fields from detail; listing already validated.
        if auction.property.description is None:
            auction.property.description = _non_empty_str(detail.get("propertyAddress"))

        return auction

    def _fetch_detail(self, property_detail_id: str) -> dict[str, JsonValue] | None:
        path = DETAIL_PATH.format(property_detail_id=property_detail_id)
        referer = SOURCE_DETAIL_URL.format(property_detail_id=property_detail_id)
        try:
            response = self.fetch(
                path,
                method="GET",
                headers={
                    "Accept": "application/json",
                    "Origin": "https://baanknet.com",
                    "Referer": referer,
                },
            )
        except ScrapeError as exc:
            self.logger.warning(
                "Optional BaankNet detail fetch failed for %s: %s",
                property_detail_id,
                exc,
            )
            return None

        body = response.body
        if not isinstance(body, dict):
            self.logger.warning(
                "Optional BaankNet detail for %s returned non-object body",
                property_detail_id,
            )
            return None
        data = body.get("data")
        if not isinstance(data, dict):
            self.logger.warning(
                "Optional BaankNet detail for %s missing data object",
                property_detail_id,
            )
            return None
        return data

    def _record_mapping_error(
        self,
        *,
        property_detail_id: str | None,
        reason: str,
        fields: list[str],
    ) -> None:
        entry: dict[str, JsonValue] = {
            "propertyDetailId": property_detail_id,
            "reason": reason,
            "fields": fields,
        }
        self.mapping_errors.append(entry)
        self.logger.warning(
            "Skipping BaankNet property %s: %s (%s)",
            property_detail_id or "unknown",
            reason,
            ", ".join(fields),
        )


def _detail_enrichment_needed(auction: AuctionSubmission) -> bool:
    return (
        auction.bank_branch is None
        or auction.external_property_id is None
        or auction.property.description is None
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


def _source_continuation_exhausted(
    *,
    current_page: int,
    total_pages: int,
    hit_count: int,
    page_size: int,
) -> bool:
    if current_page >= total_pages:
        return True
    if hit_count == 0:
        return True
    if hit_count < page_size:
        return True
    return False


def _require_positive_int(value: JsonValue, field_name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise ScrapeError(
            f"BaankNet response has invalid or missing {field_name}: {value!r}"
        )
    return value


def _require_non_negative_int(value: JsonValue, field_name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ScrapeError(
            f"BaankNet response has invalid or missing {field_name}: {value!r}"
        )
    return value


def _optional_id(value: JsonValue) -> str | None:
    if value is None or value == "":
        return None
    return str(value)


def _non_empty_str(value: JsonValue) -> str | None:
    if value is None or value == "":
        return None
    return str(value)


def _normalize_name(value: str | None) -> str | None:
    """Light normalization only; do not fabricate missing values."""
    if value is None:
        return None
    # Preserve evidence content; just trim and normalize whitespace.
    return " ".join(value.strip().split())


def _map_property_type(item: dict[str, JsonValue]) -> str:
    """
    Derive a PropertyType enum from available evidence.
    If we cannot map confidently, return OTHER.
    """
    raw_type = str(item.get("propertyType") or "")
    raw_subtype = str(item.get("propertySubType") or "")
    raw = f"{raw_type} {raw_subtype}".strip().lower()

    def has(keyword: str) -> bool:
        return keyword.lower() in raw

    # Apartment/flat/considered similar residential multi-unit evidence.
    if has("apartment") or has("flat"):
        return "RESIDENTIAL_APARTMENT"
    # Standalone residential units.
    if has("house") or has("villa") or has("bungalow"):
        return "RESIDENTIAL_HOUSE"
    # Land/plots.
    if has("plot") or has("land"):
        return "LAND_PLOT"
    # Commercial.
    if has("commercial"):
        return "COMMERCIAL"
    # Industrial.
    if has("industrial"):
        return "INDUSTRIAL"
    # Agricultural.
    if has("agricultural") or has("farm"):
        return "AGRICULTURAL"

    return "OTHER"


def _address_line1(item: dict[str, JsonValue]) -> str | None:
    locality = _non_empty_str(item.get("locality"))
    if locality is not None and locality.strip().upper() not in _TYPE_TOKEN_LOCALITIES:
        return locality
    return _non_empty_str(item.get("propertyTitle"))


def _map_area(item: dict[str, JsonValue]) -> tuple[float | None, str | None]:
    # Prefer carpet/plot `area` when > 0; else built-up when > 0 (Q4 still open).
    raw_area = item.get("area")
    if isinstance(raw_area, (int, float)) and not isinstance(raw_area, bool) and raw_area > 0:
        value = float(raw_area)
    else:
        raw_built = item.get("builtUpArea")
        if (
            isinstance(raw_built, (int, float))
            and not isinstance(raw_built, bool)
            and raw_built > 0
        ):
            value = float(raw_built)
        else:
            return None, None

    unit_key = str(item.get("measurementAbb") or item.get("measurementName") or "")
    unit = _AREA_UNIT_MAP.get(unit_key.strip().lower())
    if unit is None:
        return None, None
    return value, unit


def _reserve_price(item: dict[str, JsonValue]) -> float | None:
    primary = _as_float(item.get("propertyPrice"))
    corroborating = _as_float(item.get("auctionPrice"))
    if primary is not None:
        if corroborating is not None and abs(primary - corroborating) > 0.01:
            # Keep propertyPrice; log inconsistency for diagnostics.
            return primary
        return primary
    return corroborating


def _map_images(
    item: dict[str, JsonValue],
    property_detail_id: str,
) -> list[ImageRef]:
    photos = item.get("photos")
    if not isinstance(photos, list):
        return []

    images: list[ImageRef] = []
    seen_ids: set[str] = set()
    for photo in photos:
        url: str | None = None
        if isinstance(photo, str):
            url = photo
        elif isinstance(photo, dict):
            for key in ("url", "imageUrl", "fileUrl", "path"):
                candidate = photo.get(key)
                if isinstance(candidate, str) and candidate:
                    url = candidate
                    break
        if not url:
            continue
        doc_id = _image_document_id(url, property_detail_id)
        if doc_id is not None and doc_id in seen_ids:
            continue
        if doc_id is not None:
            seen_ids.add(doc_id)
        images.append(ImageRef(url=url, source_document_id=doc_id))

    images.sort(key=lambda image: image.source_document_id or image.url)
    return images


def _image_document_id(url: str, property_detail_id: str) -> str | None:
    match = _PHOTO_FILE_ID_RE.search(url.replace("\\", "/"))
    if match is None:
        return None
    listed_id, file_id = match.group(1), match.group(2)
    if listed_id != property_detail_id:
        return f"{property_detail_id}:{file_id}"
    return f"{listed_id}:{file_id}"


def _parse_datetime(value: JsonValue) -> datetime | date | None:
    if value is None or value == "":
        return None
    text = str(value).strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        return datetime.fromisoformat(text)
    except ValueError:
        return None


def _as_float(value: JsonValue) -> float | None:
    if value is None or value == "":
        return None
    try:
        return float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
