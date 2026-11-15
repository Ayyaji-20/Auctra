from __future__ import annotations

from scrapers.sources.baank_net.run_state import CrawlRunState
from scrapers.sources.baank_net.models import (
    BaankNetListingRef,
    DiscoveryRunResult,
    RunState,
)
from utils.json_types import JsonValue


# Compiles all crawl progress metrics, filters, and stop reasons into a final DiscoveryRunResult.
def build_discovery_result(
    *,
    filters: dict[str, JsonValue],
    page_size: int,
    max_pages: int | None,
    end_page: int | None,
    default_start_page: int,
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
    discovered_count: int | None = None,
    page_hits: int = 0,
    enqueued_count: int = 0,
) -> DiscoveryRunResult:
    count = (
        discovered_count
        if discovered_count is not None
        else len(listing_refs)
    )
    return DiscoveryRunResult(
        filters=filters,
        page_size=page_size,
        max_pages=max_pages,
        end_page=end_page,
        start_page=default_start_page if start_page is None else start_page,
        pages_visited=pages_visited,
        listing_refs=listing_refs,
        run_state=run_state,
        is_complete=is_complete,
        stop_reason=stop_reason,
        discovered_count=count,
        raw_properties=raw_properties,
        duration_seconds=duration_seconds,
        error=error,
        duplicates_skipped=crawl_run.duplicates_skipped if crawl_run is not None else 0,
        visited_discovery_states=(
            crawl_run.visited_discovery_states if crawl_run is not None else []
        ),
        pagination_loop_detected=(
            crawl_run.pagination_loop_detected if crawl_run is not None else False
        ),
        page_hits=page_hits,
        enqueued_count=enqueued_count,
    )
