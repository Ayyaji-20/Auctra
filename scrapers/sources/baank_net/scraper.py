from __future__ import annotations

import json
import time
import uuid
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, ClassVar

from config.settings import Settings
from ingestion.v1.batching import BatchBuffer, BatchMeta, BatchRunSummary
from ingestion.v1.constants import CONTRACT_VERSION
from ingestion.v1.envelope import build_run_start_request
from ingestion.v1.inventory import (
    DiscoveryInventory,
    build_run_complete_request,
    discovery_inventory,
    may_report_run_complete,
    resolve_is_complete,
)
from ingestion.v1.identity import namespaced_source_id
from ingestion.v1.serializer import serialize_record
from models.auction import Address, AuctionSubmission, PropertySubmission
from scrapers.base.base_scraper import BaseScraper
from scrapers.base.exceptions import ScrapeError
from scrapers.crawl.checkpoint import CheckpointError, CheckpointStore, CrawlCheckpoint
from scrapers.crawl.local_checkpoint import LocalFileCheckpointStore
from scrapers.crawl.run_state import CrawlRunState
from scrapers.handoff import HandoffConfig, HandoffError, HandoffFailure, PageHandoffCoordinator
from scrapers.sinks.base import BatchSink, ServerBoundSink
from scrapers.sinks.factory import RunStartSpec, create_batch_sink
from scrapers.sinks.http_batch import HttpBatchSink
from scrapers.sources.baank_net.config import BaankNetConfig
from scrapers.sources.baank_net.constants import (
    API_BASE_URL,
    DETAIL_PATH,
    LISTING_PAGE_URL,
    LISTING_PATH,
    OUTPUT_FILE,
    SITE_ORIGIN,
    SOURCE_DETAIL_URL,
    SOURCE_LISTING_PREFIX,
)
from scrapers.sources.baank_net.mapping import (
    address_line1,
    detail_enrichment_needed,
    map_area,
    map_images,
    map_property_type,
    non_empty_str,
    normalize_name,
    optional_id,
    parse_datetime,
    reserve_price,
)
from scrapers.sources.baank_net.models import (
    BaankNetListingRef,
    CrawlRunIdentity,
    DiscoveryPageResult,
    DiscoveryResumeState,
    DiscoveryRunResult,
    RunState,
)
from scrapers.sources.baank_net.parsing import (
    require_non_negative_int,
    require_positive_int,
    source_continuation_exhausted,
)
from services.auctra_api import AuctraApiError
from utils.atomic_json import atomic_write_json
from utils.http_client import HttpResponse
from utils.json_types import JsonValue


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
    ):
        self.source_config = source_config or BaankNetConfig()
        super().__init__(settings)
        self.output_file = OUTPUT_FILE
        self.output_root = Path(self.source_config.output_dir)
        self.checkpoint_dir = self.output_root / "checkpoints"
        self.batch_output_dir = self.output_root / "batches"
        self.city_id = self.source_config.city_id
        self.city_name = self.source_config.city_name
        self.bank_id = self.source_config.bank_id
        self.bank_name = self.source_config.bank_name
        self.start_page = self.source_config.start_page
        self.page_size = self.source_config.page_size
        self.end_page = self.source_config.end_page
        self.max_pages = self.source_config.max_pages
        self.detail_enrichment_enabled = self.source_config.fetch_detail
        self.last_discovery: DiscoveryRunResult | None = None
        self.last_batch_run: BatchRunSummary | None = None
        self.last_checkpoint: CrawlCheckpoint | None = None
        self.last_crawl_run_id: str | None = None
        self.last_handoff_failure: HandoffFailure | None = None
        self.mapping_errors: list[dict[str, JsonValue]] = []
        self.local_skip_count = 0
        self._last_page_map_skips = 0
        self.crawl_run: CrawlRunState | None = None
        self._batch_sink_factory = batch_sink_factory
        self._checkpoint_store_factory = checkpoint_store_factory
        self._active_client_run_id: str | None = None

    def _configure_run_output_file(self, client_run_id: str) -> None:
        """Use one discovery file per run unless a caller explicitly supplied a path."""
        if self.output_file != OUTPUT_FILE:
            return

        run_path = self.output_root / "discoveries" / f"{client_run_id}.json"
        resume_id = self.settings.ingestion_resume_client_run_id
        legacy_path = Path(OUTPUT_FILE)
        legacy_run_path = Path("output/discoveries/baank_net") / f"{client_run_id}.json"

        if resume_id and not run_path.is_file():
            # Keep compatibility with both layouts used before the source
            # output root was introduced. Future runs never overwrite them.
            for candidate in (legacy_run_path, legacy_path):
                if not candidate.is_file():
                    continue
                try:
                    legacy_payload = json.loads(
                        candidate.read_text(encoding="utf-8")
                    )
                except (OSError, json.JSONDecodeError):
                    continue
                if (
                    isinstance(legacy_payload, dict)
                    and legacy_payload.get("clientRunId") == client_run_id
                ):
                    self.output_file = str(candidate)
                    return

        self.output_file = str(run_path)

    def resolve_request_delay_seconds(self, settings: Settings) -> float:
        return self.source_config.request_delay_seconds

    def resolve_request_jitter(self, settings: Settings) -> tuple[float, float]:
        return (
            self.source_config.jitter_min_seconds,
            self.source_config.jitter_max_seconds,
        )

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
            return {}
        return {
            "cityId": self.city_id,
            "bankId": self.bank_id,
        }

    def _discovery_filters(self) -> dict[str, JsonValue]:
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

    def discover(
        self,
        *,
        start_page: int | None = None,
        on_page_listings: Callable[[list[BaankNetListingRef], int], None]
        | None = None,
        on_page_accepted: Callable[[int], None] | None = None,
    ) -> DiscoveryRunResult:
        """Walk listing pages one at a time and emit listing references."""
        crawl_run = self.crawl_run or self._begin_crawl_run()
        started = time.monotonic()
        initial_page = self.start_page if start_page is None else start_page
        current_page = initial_page
        is_resume = start_page is not None and start_page != self.start_page
        resume_state = (
            self._load_discovery_state_for_resume(self._active_client_run_id)
            if is_resume and self._active_client_run_id
            else None
        )
        if resume_state is not None:
            all_refs = list(resume_state.listing_refs)
            raw_properties = list(resume_state.raw_properties)
            pages_visited = resume_state.pages_visited
            metadata_start_page = resume_state.start_page
            crawl_run.restore_prior_progress(
                visited_discovery_states=resume_state.visited_discovery_states,
                emitted_external_ids=[
                    ref.property_detail_id for ref in resume_state.listing_refs
                ],
                duplicates_skipped=resume_state.duplicates_skipped,
                pagination_loop_detected=resume_state.pagination_loop_detected,
            )
        else:
            all_refs = []
            raw_properties = []
            pages_visited = 0
            metadata_start_page = initial_page
            self.local_skip_count = 0
        stop_reason = "source_termination"
        run_state: RunState = "complete"
        is_complete = True
        self.last_discovery = self._build_discovery_result(
            pages_visited=pages_visited,
            listing_refs=all_refs,
            raw_properties=raw_properties,
            run_state="running",
            is_complete=False,
            stop_reason="in_progress",
            duration_seconds=0.0,
            crawl_run=crawl_run,
            start_page=metadata_start_page,
        )
        self.save_discovery_summary(self.last_discovery)

        try:
            while True:
                crawl_run.begin_discovery_state(current_page)

                self.logger.info(
                    "Discovering BaankNet page %s (page_size=%s, end_page=%s, max_pages=%s)",
                    current_page,
                    self.page_size,
                    self.end_page,
                    self.max_pages,
                )
                response = self.fetch(
                    LISTING_PATH,
                    method="POST",
                    body=self.build_payload(page=current_page),
                )
                page_result = self._parse_discovery_page(response.body, current_page)
                pages_visited += 1
                admitted = self._admit_listing_refs(crawl_run, page_result.listing_refs)
                if on_page_listings is not None:
                    on_page_listings(admitted, current_page)
                page_duplicates = len(page_result.listing_refs) - len(admitted)
                page_rejected = self._last_page_map_skips if on_page_listings is not None else 0
                self.logger.info(
                    "Page %s: hits=%d admitted=%d duplicates=%d locallyRejected=%d",
                    current_page,
                    len(page_result.listing_refs),
                    len(admitted),
                    page_duplicates,
                    page_rejected,
                )
                all_refs.extend(admitted)
                raw_properties.extend(
                    ref.raw_source for ref in admitted if ref.raw_source
                )

                self.last_discovery = self._build_discovery_result(
                    pages_visited=pages_visited,
                    listing_refs=all_refs,
                    raw_properties=raw_properties,
                    run_state="running",
                    is_complete=False,
                    stop_reason="in_progress",
                    duration_seconds=_elapsed_seconds(started),
                    crawl_run=crawl_run,
                    start_page=metadata_start_page,
                )
                self.save_discovery_summary(self.last_discovery)
                if on_page_accepted is not None:
                    on_page_accepted(current_page)

                effective_end = self.source_config.effective_end_page()
                if effective_end is not None and current_page >= effective_end:
                    stop_reason = "page_limit"
                    run_state = "limited"
                    is_complete = False
                    break

                if page_result.continuation_exhausted:
                    stop_reason = "source_termination"
                    run_state = "complete"
                    is_complete = True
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
                start_page=metadata_start_page,
            )
            self.last_discovery = result
            self.save_discovery_summary(result)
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
                start_page=metadata_start_page,
            )
            self.last_discovery = failed
            self.save_discovery_summary(failed)
            raise

    def scrape(self) -> list[AuctionSubmission]:
        started = time.monotonic()
        auctions: list[AuctionSubmission] = []
        checkpoint_store = self._create_checkpoint_store()
        identity = self._resolve_run_identity(checkpoint_store)
        self._configure_run_output_file(identity.client_run_id)
        observed_at = datetime.now(timezone.utc)
        batch_sink = self._create_batch_sink(identity)
        sink_kind = "http" if isinstance(batch_sink, HttpBatchSink) else "local-json"
        self.logger.info("Ingestion sink: %s", sink_kind)
        self._bind_server_crawl_run(checkpoint_store, batch_sink)
        starting_batch_sequence = self._resolve_starting_batch_sequence(
            checkpoint_store,
            batch_sink,
            identity,
        )
        batch_buffer = self._create_batch_buffer(
            identity,
            batch_sink=batch_sink,
            starting_sequence=starting_batch_sequence,
        )
        handoff = self._create_handoff_coordinator()
        client_run_id = identity.client_run_id
        self._active_client_run_id = client_run_id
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

        def on_page_accepted(page: int) -> None:
            self._submit_pending_batches(
                batch_buffer,
                batch_sink,
                handoff=handoff,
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
                    on_page_accepted=on_page_accepted,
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
                checkpoint_store=checkpoint_store,
                client_run_id=client_run_id,
            )
            if scrape_error is None and not run_aborted:
                checkpoint_store.finalize(client_run_id)
                self.last_checkpoint = None
            if self.last_discovery is not None:
                if run_aborted:
                    self.last_discovery.run_state = "aborted"
                    self.last_discovery.is_complete = False
                    self.last_discovery.stop_reason = "interrupted"
                self.last_discovery.duration_seconds = _elapsed_seconds(started)
                self.save_discovery_summary(self.last_discovery)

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
            self._log_crawl_scope()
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
    ) -> None:
        trailing = batch_buffer.flush()
        if not trailing:
            return

        handoff.submit_page_batches(
            batch_sink,
            trailing,
            buffer=batch_buffer,
            page=page,
            crawl_run_id=self.last_crawl_run_id,
        )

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
        checkpoint_store: CheckpointStore | None = None,
        client_run_id: str | None = None,
    ) -> None:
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
            if checkpoint_store is not None and client_run_id is not None:
                self._sync_checkpoint_batch_sequence(
                    checkpoint_store,
                    client_run_id,
                    batch_buffer,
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

        inventory = self._discovery_inventory()

        self.last_batch_run = batch_buffer.run_summary(
            locally_rejected_count=self.local_skip_count,
            run_state=run_state,
            error=error,
            is_complete=resolve_is_complete(inventory),
            discovered_count=inventory.discovered_count if inventory else 0,
        )
        if may_report_run_complete(
            scrape_error=scrape_error,
            run_aborted=run_aborted,
            http_sink=isinstance(batch_sink, HttpBatchSink),
        ):
            self._report_run_complete(batch_sink, self.last_batch_run, inventory)
        else:
            self._log_run_complete_skipped(
                client_run_id=client_run_id,
                scrape_error=scrape_error,
                run_aborted=run_aborted,
                http_sink=isinstance(batch_sink, HttpBatchSink),
            )
        batch_sink.write_run_summary(self.last_batch_run)
        self._log_run_outcome_summary(self.last_batch_run, inventory)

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
            "Crawl scope: %s (pageSize=%s, endPage=%s, maxPages=%s, fetchDetail=%s, "
            "submitIncomplete=%s)",
            self._describe_crawl_scope(),
            self.page_size,
            self.end_page,
            self.max_pages,
            self.detail_enrichment_enabled,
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

    def _log_run_outcome_summary(
        self,
        summary: BatchRunSummary,
        inventory: DiscoveryInventory | None,
    ) -> None:
        discovery = self.last_discovery
        duplicates_skipped = discovery.duplicates_skipped if discovery else 0
        pages_visited = discovery.pages_visited if discovery else 0
        discovery_complete = discovery.is_complete if discovery else False
        report_is_complete = resolve_is_complete(inventory)
        self.logger.info(
            "Run outcome clientRunId=%s: pages=%d discovered=%d submitted=%d "
            "locallyRejected=%d duplicatesSkipped=%d discoveryComplete=%s "
            "reportIsComplete=%s runState=%s",
            summary.client_run_id,
            pages_visited,
            summary.discovered_count,
            summary.submitted_record_count,
            summary.locally_rejected_count,
            duplicates_skipped,
            discovery_complete,
            report_is_complete,
            summary.run_state,
        )
        if report_is_complete:
            self.logger.info(
                "Run reported isComplete=true; stale-listing review applies only after "
                "API run status is COMPLETED"
            )
        elif discovery is not None and not discovery_complete:
            self.logger.info(
                "Run is not a complete inventory scope (discovery isComplete=false); "
                "stale-listing review must not use this run"
            )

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

    def _batch_crawl_scope(self) -> dict[str, JsonValue]:
        scope: dict[str, JsonValue] = {
            "pageSize": self.page_size,
            "startPage": self.start_page,
        }
        if self.max_pages is not None:
            scope["maxPages"] = self.max_pages
        if self.end_page is not None:
            scope["endPage"] = self.end_page
        scope.update(self._discovery_filters())
        return scope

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
            raw_properties=[
                ref.raw_source for ref in admitted_refs if ref.raw_source
            ],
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
            if self.detail_enrichment_enabled:
                mapped = self._enrich_from_detail(mapped, ref.property_detail_id)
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
        refs_payload = payload.get("listingRefs")
        if not isinstance(refs_payload, list):
            return []

        props_by_id: dict[str, dict[str, JsonValue]] = {}
        properties = payload.get("properties")
        if isinstance(properties, list):
            for item in properties:
                if isinstance(item, dict) and item.get("propertyDetailId") is not None:
                    props_by_id[str(item["propertyDetailId"])] = item

        refs: list[BaankNetListingRef] = []
        for item in refs_payload:
            if not isinstance(item, dict):
                continue
            property_detail_id = item.get("propertyDetailId")
            discovered_on_page = item.get("discoveredOnPage")
            if property_detail_id is None or discovered_on_page is None:
                continue
            detail_id = str(property_detail_id)
            refs.append(
                BaankNetListingRef(
                    property_detail_id=detail_id,
                    source_url=str(
                        item.get("sourceUrl")
                        or SOURCE_DETAIL_URL.format(property_detail_id=property_detail_id)
                    ),
                    discovered_on_page=int(discovered_on_page),
                    auction_id=optional_id(item.get("auctionId")),
                    raw_source=dict(props_by_id.get(detail_id, {})),
                )
            )
        return refs

    def _load_discovery_state_for_resume(
        self,
        client_run_id: str | None,
    ) -> DiscoveryResumeState | None:
        if client_run_id is None:
            return None

        path = Path(self.output_file)
        if not path.exists():
            return None

        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            self.logger.warning(
                "Could not read prior discovery output at %s: %s",
                path,
                exc,
            )
            return None

        if not isinstance(payload, dict):
            return None

        saved_run_id = payload.get("clientRunId")
        if saved_run_id is not None and saved_run_id != client_run_id:
            self.logger.warning(
                "Skipping discovery merge: saved clientRunId %r != resume run %r",
                saved_run_id,
                client_run_id,
            )
            return None

        saved_filters = payload.get("filters")
        if isinstance(saved_filters, dict) and saved_filters != self._discovery_filters():
            self.logger.warning(
                "Skipping discovery merge: saved crawl filters differ from current scope"
            )
            return None

        listing_refs = self._listing_refs_from_discovery_payload(payload)
        if not listing_refs:
            return None

        raw_properties = payload.get("properties")
        if not isinstance(raw_properties, list):
            raw_properties = [
                ref.raw_source for ref in listing_refs if ref.raw_source
            ]

        pages_visited = payload.get("pagesVisited")
        if not isinstance(pages_visited, int) or pages_visited < 0:
            pages_visited = len({ref.discovered_on_page for ref in listing_refs})

        start_page = payload.get("startPage")
        if not isinstance(start_page, int) or start_page <= 0:
            start_page = self.start_page

        visited_discovery_states = payload.get("visitedDiscoveryStates")
        if not isinstance(visited_discovery_states, list):
            visited_discovery_states = sorted(
                {ref.discovered_on_page for ref in listing_refs}
            )

        duplicates_skipped = payload.get("duplicatesSkipped")
        if not isinstance(duplicates_skipped, int):
            duplicates_skipped = 0

        pagination_loop_detected = payload.get("paginationLoopDetected")
        if not isinstance(pagination_loop_detected, bool):
            pagination_loop_detected = False

        self.logger.info(
            "Resuming discovery output with %d prior listing refs from %s",
            len(listing_refs),
            path,
        )
        return DiscoveryResumeState(
            listing_refs=listing_refs,
            raw_properties=[item for item in raw_properties if isinstance(item, dict)],
            pages_visited=pages_visited,
            start_page=start_page,
            visited_discovery_states=[
                int(value)
                for value in visited_discovery_states
                if isinstance(value, int)
            ],
            duplicates_skipped=duplicates_skipped,
            pagination_loop_detected=pagination_loop_detected,
        )

    def save_discovery_summary(self, discovery: DiscoveryRunResult) -> str:
        path = Path(self.output_file)
        if discovery.run_state == "failed":
            run_mode = "FAILED"
        elif discovery.is_complete:
            run_mode = "COMPLETE"
        elif discovery.run_state == "aborted":
            run_mode = "ABORTED"
        elif discovery.run_state == "running":
            run_mode = "RUNNING"
        else:
            run_mode = "LIMITED"
        payload = {
            "source": self.scraper_name,
            "clientRunId": self._active_client_run_id,
            "runMode": run_mode,
            "runState": discovery.run_state,
            "isComplete": discovery.is_complete,
            "stopReason": discovery.stop_reason,
            "durationSeconds": discovery.duration_seconds,
            "startPage": discovery.start_page,
            "pageSize": discovery.page_size,
            "maxPages": discovery.max_pages,
            "endPage": discovery.end_page,
            "pagesVisited": discovery.pages_visited,
            "filters": discovery.filters,
            "count": len(discovery.listing_refs),
            "uniqueDiscoveredCount": len(discovery.listing_refs),
            "error": discovery.error,
            "duplicatesSkipped": discovery.duplicates_skipped,
            "visitedDiscoveryStates": discovery.visited_discovery_states,
            "paginationLoopDetected": discovery.pagination_loop_detected,
            "mappingErrors": self.mapping_errors,
            "listingRefs": [
                {
                    "propertyDetailId": ref.property_detail_id,
                    "recordKey": namespaced_source_id(
                        SOURCE_LISTING_PREFIX,
                        ref.property_detail_id,
                    ),
                    "sourceUrl": ref.source_url,
                    "discoveredOnPage": ref.discovered_on_page,
                    "auctionId": ref.auction_id,
                }
                for ref in discovery.listing_refs
            ],
            "properties": discovery.raw_properties,
        }
        atomic_write_json(path, payload)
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
                    auction_id=optional_id(item.get("auctionId")),
                    raw_source=item,
                )
            )

        continuation_exhausted = source_continuation_exhausted(
            current_page=current_page,
            total_pages=total_pages,
            hit_count=len(hits),
            page_size=self.page_size,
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

        current_page = require_positive_int(data.get("currentPage"), "currentPage")
        total_pages = require_positive_int(data.get("totalPages"), "totalPages")
        total = require_non_negative_int(data.get("total"), "total")

        properties: list[dict[str, JsonValue]] = []
        for hit in hits_raw:
            if not isinstance(hit, dict):
                continue
            source = hit.get("_source")
            properties.append(source if isinstance(source, dict) else hit)
        return properties, current_page, total_pages, total

    def _extract_properties(self, body: JsonValue) -> list[dict[str, JsonValue]]:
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
        bank_name = normalize_name(non_empty_str(item.get("bankName")))
        city = normalize_name(non_empty_str(item.get("cityName")))
        state = normalize_name(non_empty_str(item.get("stateName")))
        line1 = normalize_name(address_line1(item))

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
            if not self.source_config.submit_incomplete_records:
                return None

        area_value, area_unit = map_area(item)
        possession = normalize_name(non_empty_str(item.get("propertyPossessionType")))
        images = map_images(item, property_detail_id)

        listing_reserve_price = reserve_price(item)
        auction_start = parse_datetime(item.get("auctionStartTime"))
        auction_end = parse_datetime(item.get("auctionEndTime"))
        emd_deadline = parse_datetime(item.get("emdEndTime"))
        inspection_at = parse_datetime(item.get("inspectionStart"))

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
            external_property_id=non_empty_str(item.get("propertyUniqueId")),
            bank_name=bank_name,
            bank_branch=normalize_name(non_empty_str(item.get("departmentName"))),
            property=PropertySubmission(
                property_type=map_property_type(item),
                address=Address(
                    line1=line1,
                    city=city,
                    state=state,
                    postal_code=(
                        str(item["pincode"]) if item.get("pincode") is not None else None
                    ),
                ),
                title=non_empty_str(item.get("propertyHeading")),
                description=non_empty_str(item.get("propertyTitle")),
                occupancy_status=possession,
                area_value=area_value,
                area_unit=area_unit,
                images=images,
            ),
            reserve_price=listing_reserve_price,
            emd_amount=None,  # not present on listing `_source`
            source_auction_id=optional_id(item.get("auctionId")),
            source_auction_status=(
                str(item["auctionStatus"])
                if item.get("auctionStatus") is not None
                else None
            ),
            is_auction_available=(
                bool(item["isAuctionAvailable"])
                if item.get("isAuctionAvailable") is not None
                else None
            ),
            currency="INR",
            source_url=SOURCE_DETAIL_URL.format(property_detail_id=property_detail_id),
            auction_start_at=auction_start,
            auction_end_at=auction_end,
            emd_deadline_at=emd_deadline,
            inspection_at=inspection_at,
            possession_status=possession,
            contact_name=normalize_name(non_empty_str(item.get("inspectionName"))),
            contact_phone=non_empty_str(item.get("inspectionMobileNo")),
        )

    def _enrich_from_detail(
        self,
        auction: AuctionSubmission,
        property_detail_id: str,
    ) -> AuctionSubmission:
        """Fill empty optionals from detail API when listing evidence is incomplete."""
        if not detail_enrichment_needed(auction):
            return auction

        self.logger.info(
            "BaankNet listing %s missing optional fields; fetching detail",
            property_detail_id,
        )
        detail = self._fetch_detail(property_detail_id)
        if detail is None:
            return auction

        if auction.bank_branch is None:
            auction.bank_branch = normalize_name(non_empty_str(detail.get("branch")))

        if auction.external_property_id is None:
            auction.external_property_id = non_empty_str(detail.get("bankPropertyId"))

        if auction.property.description is None:
            auction.property.description = non_empty_str(detail.get("propertyAddress"))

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
                    "Origin": SITE_ORIGIN,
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
        detail_id = property_detail_id or "unknown"
        if self.source_config.submit_incomplete_records and property_detail_id is not None:
            message = "Incomplete BaankNet property %s: %s (%s); submitting for API validation"
        else:
            message = "Skipping BaankNet property %s: %s (%s)"
        self.logger.warning(message, detail_id, reason, ", ".join(fields))


def _elapsed_seconds(started: float) -> float:
    return round(time.monotonic() - started, 3)


def _stop_reason_for_error(exc: ScrapeError) -> str:
    message = str(exc).lower()
    if "http request failed" in message:
        return "transport_error"
    if "pagination loop" in message:
        return "pagination_loop"
    return "source_error"
