from __future__ import annotations

import time
from collections.abc import Callable
from typing import TYPE_CHECKING

from models.auction import AuctionSubmission
from scrapers.base.exceptions import CrawlPausedError, ScrapeError
from scrapers.crawl.run_state import CrawlRunState
from scrapers.sources.baank_net.constants import LISTING_PATH
from scrapers.sources.baank_net.discovery.progress import (
    DiscoveryProgress,
    DiscoveryStop,
    PAGE_LIMIT_REACHED,
    SOURCE_EXHAUSTED,
)
from scrapers.sources.baank_net.run.context import (
    elapsed_seconds,
    index_listing_ref,
)
from scrapers.sources.baank_net.models import (
    BaankNetListingRef,
    DiscoveryPageResult,
    DiscoveryRunResult,
    RunState,
)

if TYPE_CHECKING:
    from scrapers.sources.baank_net.scraper import BaankNetScraper


def start_discovery_progress(
    scraper: BaankNetScraper,
    crawl_run: CrawlRunState,
    *,
    initial_page: int,
    resume_requested: bool,
) -> DiscoveryProgress:
    resume_state = (
        scraper._load_discovery_state_for_resume(scraper._active_client_run_id)
        if resume_requested and scraper._active_client_run_id
        else None
    )
    if resume_state is None:
        scraper.local_skip_count = 0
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


def publish_discovery(
    scraper: BaankNetScraper,
    progress: DiscoveryProgress,
    crawl_run: CrawlRunState,
    *,
    run_state: RunState,
    is_complete: bool,
    stop_reason: str,
    duration_seconds: float,
    error: str | None = None,
) -> DiscoveryRunResult:
    result = scraper._build_discovery_result(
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
    scraper.last_discovery = result
    scraper.save_discovery_summary(result)
    return result


def publish_running_discovery(
    scraper: BaankNetScraper,
    progress: DiscoveryProgress,
    crawl_run: CrawlRunState,
    *,
    duration_seconds: float,
) -> DiscoveryRunResult:
    return publish_discovery(
        scraper,
        progress,
        crawl_run,
        run_state="running",
        is_complete=False,
        stop_reason="in_progress",
        duration_seconds=duration_seconds,
    )


def fetch_discovery_page(
    scraper: BaankNetScraper,
    page: int,
) -> DiscoveryPageResult:
    scraper.logger.info(
        "Discovering BaankNet page %s (page_size=%s, end_page=%s, max_pages=%s)",
        page,
        scraper.page_size,
        scraper.end_page,
        scraper.max_pages,
    )
    response = scraper.fetch(
        LISTING_PATH,
        method="POST",
        body=scraper.build_payload(page=page),
    )
    return scraper._parse_discovery_page(response.body, page)


def absorb_discovery_page(
    scraper: BaankNetScraper,
    crawl_run: CrawlRunState,
    progress: DiscoveryProgress,
    page_result: DiscoveryPageResult,
    *,
    page: int,
    on_page_listings: Callable[[list[BaankNetListingRef], int], None] | None,
) -> None:
    progress.pages_visited += 1
    admitted = scraper._admit_listing_refs(crawl_run, page_result.listing_refs)
    if on_page_listings is not None:
        on_page_listings(admitted, page)
        rejected = scraper._last_page_map_skips
    else:
        rejected = 0

    scraper.logger.info(
        "Page %s: hits=%d admitted=%d duplicates=%d locallyRejected=%d",
        page,
        len(page_result.listing_refs),
        len(admitted),
        len(page_result.listing_refs) - len(admitted),
        rejected,
    )
    progress.listing_refs.extend(index_listing_ref(ref) for ref in admitted)


def resolve_discovery_stop(
    scraper: BaankNetScraper,
    page_result: DiscoveryPageResult,
    *,
    page: int,
) -> DiscoveryStop | None:
    effective_end = scraper.source_config.effective_end_page()
    if effective_end is not None and page >= effective_end:
        return PAGE_LIMIT_REACHED
    if page_result.continuation_exhausted:
        return SOURCE_EXHAUSTED
    return None


def walk_discovery_pages(
    scraper: BaankNetScraper,
    crawl_run: CrawlRunState,
    progress: DiscoveryProgress,
    *,
    first_page: int,
    started: float,
    on_page_listings: Callable[[list[BaankNetListingRef], int], None] | None,
    on_page_accepted: Callable[[int], None] | None,
) -> DiscoveryStop:
    page = first_page
    while True:
        effective_end = scraper.source_config.effective_end_page()
        if effective_end is not None and page > effective_end:
            return PAGE_LIMIT_REACHED
        crawl_run.begin_discovery_state(page)
        page_result = fetch_discovery_page(scraper, page)
        absorb_discovery_page(
            scraper,
            crawl_run,
            progress,
            page_result,
            page=page,
            on_page_listings=on_page_listings,
        )
        publish_running_discovery(
            scraper,
            progress,
            crawl_run,
            duration_seconds=elapsed_seconds(started),
        )
        if on_page_accepted is not None:
            on_page_accepted(page)

        stop = resolve_discovery_stop(scraper, page_result, page=page)
        if stop is not None:
            return stop
        page = crawl_run.next_discovery_page(page)


def log_discovery_finished(
    scraper: BaankNetScraper,
    result: DiscoveryRunResult,
) -> None:
    scraper.logger.info(
        "Discovery finished: state=%s pages=%s refs=%s reason=%s duration=%.3fs",
        result.run_state,
        result.pages_visited,
        len(result.listing_refs),
        result.stop_reason,
        result.duration_seconds,
    )


def discover(
    scraper: BaankNetScraper,
    *,
    start_page: int | None = None,
    on_page_listings: Callable[[list[BaankNetListingRef], int], None] | None = None,
    on_page_accepted: Callable[[int], None] | None = None,
) -> DiscoveryRunResult:
    scraper.crawl_run = scraper._begin_crawl_run()
    return walk_listing_discovery(
        scraper,
        start_page=start_page,
        on_page_listings=on_page_listings,
        on_page_accepted=on_page_accepted,
        seed_progress=seed_progress_from_resume(scraper),
    )


def seed_progress_from_resume(scraper: BaankNetScraper) -> DiscoveryProgress | None:
    if scraper.last_checkpoint is None or not scraper._active_client_run_id:
        return None
    resume_state = scraper._load_discovery_state_for_resume(scraper._active_client_run_id)
    if resume_state is None:
        return None
    return DiscoveryProgress(
        listing_refs=list(resume_state.listing_refs),
        raw_properties=list(resume_state.raw_properties),
        pages_visited=resume_state.pages_visited,
        start_page=resume_state.start_page,
    )


def walk_listing_discovery(
    scraper: BaankNetScraper,
    *,
    start_page: int | None = None,
    on_page_listings: Callable[[list[BaankNetListingRef], int], None] | None = None,
    on_page_accepted: Callable[[int], None] | None = None,
    seed_progress: DiscoveryProgress | None = None,
) -> DiscoveryRunResult:
    crawl_run = scraper.crawl_run or scraper._begin_crawl_run()
    started = time.monotonic()
    current_page = scraper.start_page if start_page is None else start_page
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
        progress = start_discovery_progress(
            scraper,
            crawl_run,
            initial_page=current_page,
            resume_requested=start_page is not None and start_page != scraper.start_page,
        )
    publish_running_discovery(scraper, progress, crawl_run, duration_seconds=0.0)

    try:
        stop = walk_discovery_pages(
            scraper,
            crawl_run,
            progress,
            first_page=current_page,
            started=started,
            on_page_listings=on_page_listings,
            on_page_accepted=on_page_accepted,
        )
        result = publish_discovery(
            scraper,
            progress,
            crawl_run,
            run_state=stop.run_state,
            is_complete=stop.is_complete,
            stop_reason=stop.stop_reason,
            duration_seconds=elapsed_seconds(started),
        )
        log_discovery_finished(scraper, result)
        return result
    except CrawlPausedError:
        publish_discovery(
            scraper,
            progress,
            crawl_run,
            run_state="limited",
            is_complete=False,
            stop_reason="paused_by_policy",
            duration_seconds=elapsed_seconds(started),
        )
        raise
    except ScrapeError as exc:
        publish_discovery(
            scraper,
            progress,
            crawl_run,
            run_state="failed",
            is_complete=False,
            stop_reason=stop_reason_for_error(exc),
            duration_seconds=elapsed_seconds(started),
            error=str(exc),
        )
        raise


def stop_reason_for_error(exc: ScrapeError) -> str:
    message = str(exc).lower()
    if "http request failed" in message:
        return "transport_error"
    if "pagination loop" in message:
        return "pagination_loop"
    return "source_error"
