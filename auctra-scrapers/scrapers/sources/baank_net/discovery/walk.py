from __future__ import annotations

import time
from collections.abc import Callable
from typing import TYPE_CHECKING

from scrapers.base.exceptions import CrawlCancelledError, CrawlPausedError, ScrapeError
from scrapers.sources.baank_net.run_state import CrawlRunState
from scrapers.sources.baank_net.constants import LISTING_PATH
from scrapers.sources.baank_net.discovery.progress import (
    DiscoveryProgress,
    DiscoveryStop,
    NOTHING_DISCOVERED,
    PAGE_LIMIT_REACHED,
    REPETITION_LIMIT_REACHED,
    SHORT_OF_SOURCE_TOTAL,
    SOURCE_EXHAUSTED,
)
from scrapers.sources.baank_net.models import (
    BaankNetListingRef,
    DiscoveryPageResult,
    DiscoveryRunResult,
    RunState,
)
from scrapers.sources.baank_net.run.context import elapsed_seconds

if TYPE_CHECKING:
    from scrapers.sources.baank_net.scraper import BaankNetScraper


# Initializes or restores live discovery progress counters from a prior checkpoint.
def start_discovery_progress(
    scraper: BaankNetScraper,
    *,
    initial_page: int,
) -> DiscoveryProgress:
    scraper.local_skip_count = 0
    checkpoint = scraper.last_checkpoint
    if checkpoint is not None and checkpoint.discovered_count is not None:
        unique_ids = set(checkpoint.enqueued_ids) if checkpoint.enqueued_ids else set()
        enqueued_count = len(checkpoint.enqueued_ids) if checkpoint.enqueued_ids else 0
        return DiscoveryProgress(
            discovered_count=checkpoint.discovered_count,
            pages_visited=checkpoint.last_completed_page or 0,
            start_page=checkpoint.next_page,
            unique_ids=unique_ids,
            enqueued_count=enqueued_count,
        )
    return DiscoveryProgress(start_page=initial_page)


# Compiles current progress into a DiscoveryRunResult and publishes it to the scraper instance.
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
        listing_refs=[],
        raw_properties=[],
        discovered_count=progress.discovered_count,
        run_state=run_state,
        is_complete=is_complete,
        stop_reason=stop_reason,
        duration_seconds=duration_seconds,
        error=error,
        crawl_run=crawl_run,
        start_page=progress.start_page,
        page_hits=progress.page_hits,
        enqueued_count=progress.enqueued_count,
    )
    scraper.last_discovery = result
    return result


# Updates the scraper's in-progress discovery state after each page is processed.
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


# Sends the POST search request for a specific page and parses its response envelope.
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


# Deduplicates page listings, enqueues work items to SQS, and increments discovery metrics.
def absorb_discovery_page(
    scraper: BaankNetScraper,
    crawl_run: CrawlRunState,
    progress: DiscoveryProgress,
    page_result: DiscoveryPageResult,
    *,
    page: int,
    on_page_listings: Callable[[list[BaankNetListingRef], int], None] | None,
) -> None:
    admitted = scraper._admit_listing_refs(crawl_run, page_result.listing_refs)
    if on_page_listings is not None:
        enqueued = on_page_listings(admitted, page)
        rejected = scraper._last_page_map_skips
        if isinstance(enqueued, int):
            progress.enqueued_count += enqueued
    else:
        rejected = 0

    progress.pages_visited += 1
    progress.page_hits += page_result.hit_count
    progress.source_total = page_result.total

    # Track newly discovered unique IDs separately from page hits and enqueued count
    newly_discovered = [
        ref for ref in admitted if ref.property_detail_id not in progress.unique_ids
    ]
    for ref in newly_discovered:
        progress.unique_ids.add(ref.property_detail_id)
    progress.discovered_count += len(newly_discovered)

    current_chk = getattr(scraper, "last_checkpoint", None)
    if current_chk is not None and current_chk.enqueued_ids:
        progress.enqueued_count = len(current_chk.enqueued_ids)

    scraper.logger.info(
        "Page %s: hits=%d totalPageHits=%d validIds=%d admitted=%d newlyDiscovered=%d duplicates=%d locallyRejected=%d enqueued=%d",
        page,
        page_result.hit_count,
        progress.page_hits,
        page_result.valid_id_count,
        len(admitted),
        len(newly_discovered),
        page_result.valid_id_count - len(admitted),
        rejected,
        progress.enqueued_count,
    )


# Checks if the walk has reached configured page limits or exhausted available pages.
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
        if scraper.source_config.start_page > 1:
            return PAGE_LIMIT_REACHED
        return SOURCE_EXHAUSTED
    return None


# Iterates sequentially through search pages with anomaly retries and repetition safeguards.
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
    consecutive_repeated_pages = 0
    repetition_threshold = getattr(scraper.source_config, "repetition_threshold", 2)
    retry_delay = getattr(scraper.source_config, "anomaly_retry_delay_seconds", 2.0)

    while True:
        if (
            getattr(scraper, "_active_checkpoint_store", None) is not None
            and getattr(scraper, "_active_client_run_id", None) is not None
        ):
            current_chk = scraper._active_checkpoint_store.load(
                scraper._active_client_run_id
            )
            if current_chk is not None and current_chk.status in ("cancelling", "cancelled"):
                raise CrawlCancelledError(
                    f"Crawl run {scraper._active_client_run_id!r} cancelled (status={current_chk.status!r})"
                )
        effective_end = scraper.source_config.effective_end_page()
        if effective_end is not None and page > effective_end:
            return PAGE_LIMIT_REACHED
        crawl_run.begin_discovery_state(page)

        attempts = 0
        max_attempts = 3
        while True:
            attempts += 1
            page_result = fetch_discovery_page(scraper, page)
            is_suspicious_repeat = bool(
                page_result.id_fingerprint
                and page_result.id_fingerprint in crawl_run.seen_fingerprints
            )
            needs_retry = (page_result.is_anomalous or is_suspicious_repeat) and attempts < max_attempts
            if not needs_retry:
                break
            reason = "Anomalous page" if page_result.is_anomalous else "Suspicious repeated content"
            scraper.logger.warning(
                "%s on page %s (malformed=%d, hits=%d, total=%d, totalPages=%d). Retrying (%d/%d)...",
                reason, page, page_result.malformed_count, page_result.hit_count, page_result.total, page_result.total_pages, attempts, max_attempts
            )
            if retry_delay > 0:
                time.sleep(retry_delay)

        if page_result.is_anomalous:
            raise ScrapeError(f"Persistent anomaly on page {page} after {attempts} attempts")

        if page_result.id_fingerprint and page_result.id_fingerprint in crawl_run.seen_fingerprints:
            consecutive_repeated_pages += 1
            scraper.logger.warning(
                "Repeated whole-page content on page %s (consecutive=%d/%d)",
                page, consecutive_repeated_pages, repetition_threshold
            )
            if consecutive_repeated_pages >= repetition_threshold:
                scraper.logger.error(
                    "Repetition threshold (%d) reached on page %s. Stopping discovery incomplete.",
                    repetition_threshold, page
                )
                return REPETITION_LIMIT_REACHED
        else:
            consecutive_repeated_pages = 0
            if page_result.id_fingerprint:
                crawl_run.seen_fingerprints.add(page_result.id_fingerprint)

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


# Logs the final summary metrics when a discovery run finishes.
def log_discovery_finished(
    scraper: BaankNetScraper,
    result: DiscoveryRunResult,
) -> None:
    scraper.logger.info(
        "Discovery finished: state=%s pages=%s hits=%s discovered=%s enqueued=%s reason=%s duration=%.3fs",
        result.run_state,
        result.pages_visited,
        result.page_hits,
        result.discovered_count,
        result.enqueued_count,
        result.stop_reason,
        result.duration_seconds,
    )


# Public entry point that initializes run state and executes a full discovery crawl.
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


# Restores completed pages and enqueued IDs from an existing active checkpoint.
def seed_progress_from_resume(scraper: BaankNetScraper) -> DiscoveryProgress | None:
    checkpoint = scraper.last_checkpoint
    if checkpoint is None or not scraper._active_client_run_id:
        return None
    unique_ids = set(checkpoint.enqueued_ids) if checkpoint.enqueued_ids else set()
    enqueued_count = len(checkpoint.enqueued_ids) if checkpoint.enqueued_ids else 0
    return DiscoveryProgress(
        discovered_count=checkpoint.discovered_count or len(unique_ids),
        pages_visited=checkpoint.last_completed_page or 0,
        start_page=checkpoint.next_page,
        unique_ids=unique_ids,
        enqueued_count=enqueued_count,
    )


# Wraps the page walk with timers, anomaly bounds checks, and exception handlers.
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
        if scraper.last_checkpoint is not None:
            crawl_run.restore_prior_progress(
                visited_discovery_states=list(
                    range(1, (scraper.last_checkpoint.last_completed_page or 0) + 1)
                ),
                duplicates_skipped=0,
                pagination_loop_detected=False,
            )
    else:
        progress = start_discovery_progress(scraper, initial_page=current_page)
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
        if stop.is_complete and progress.discovered_count == 0:
            scraper.logger.warning(
                "Source returned no listings; reporting the run as incomplete so nothing is marked stale"
            )
            stop = NOTHING_DISCOVERED
        elif (
            stop.is_complete
            and progress.source_total is not None
            and progress.discovered_count < progress.source_total
        ):
            scraper.logger.warning(
                "Discovered %d of %d listings reported by the source (gap=%d); "
                "reporting the run as incomplete",
                progress.discovered_count,
                progress.source_total,
                progress.source_total - progress.discovered_count,
            )
            stop = SHORT_OF_SOURCE_TOTAL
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


# Maps an uncaught ScrapeError into a standardized machine-readable stop reason code.
def stop_reason_for_error(exc: ScrapeError) -> str:
    message = str(exc).lower()
    if "http request failed" in message:
        return "transport_error"
    if "pagination loop" in message:
        return "pagination_loop"
    return "source_error"
