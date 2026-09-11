from __future__ import annotations

import logging
from pathlib import Path
from typing import TYPE_CHECKING

from scrapers.crawl.run_state import CrawlRunState
from scrapers.sources.baank_net.constants import OUTPUT_FILE, SOURCE_DETAIL_URL
from scrapers.sources.baank_net.discovery_state import (
    build_resume_state,
    discovery_summary_payload,
    listing_refs_from_payload,
    read_discovery_payload,
    resume_payload_mismatch,
)
from scrapers.sources.baank_net.mapping import optional_id
from scrapers.sources.baank_net.models import (
    BaankNetListingRef,
    DiscoveryResumeState,
    DiscoveryRunResult,
    RunState,
)
from utils.atomic_json import atomic_write_json
from utils.json_types import JsonValue

if TYPE_CHECKING:
    from scrapers.sources.baank_net.scraper import BaankNetScraper


def run_discovery_path(output_root: Path, client_run_id: str) -> Path:
    return output_root / "discoveries" / f"{client_run_id}.json"


def find_legacy_discovery_file(client_run_id: str) -> Path | None:
    candidates = (
        Path("output/discoveries/baank_net") / f"{client_run_id}.json",
        Path(OUTPUT_FILE),
    )
    for candidate in candidates:
        payload, _ = read_discovery_payload(candidate)
        if payload is not None and payload.get("clientRunId") == client_run_id:
            return candidate
    return None


def configure_run_output_file(scraper: BaankNetScraper, client_run_id: str) -> None:
    if scraper.output_file != OUTPUT_FILE:
        return

    run_path = run_discovery_path(scraper.output_root, client_run_id)
    resuming = bool(scraper.settings.ingestion_resume_client_run_id)
    if resuming and not run_path.is_file():
        legacy = find_legacy_discovery_file(client_run_id)
        if legacy is not None:
            scraper.output_file = str(legacy)
            return

    scraper.output_file = str(run_path)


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
) -> DiscoveryRunResult:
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
    )


def load_discovery_state_for_resume(
    *,
    output_file: str,
    client_run_id: str | None,
    current_filters: dict[str, JsonValue],
    default_start_page: int,
    logger: logging.Logger,
) -> DiscoveryResumeState | None:
    if client_run_id is None:
        return None

    path = Path(output_file)
    payload, read_warning = read_discovery_payload(path)
    if read_warning is not None:
        logger.warning("%s", read_warning)
    if payload is None:
        return None

    mismatch = resume_payload_mismatch(
        payload,
        client_run_id=client_run_id,
        current_filters=current_filters,
    )
    if mismatch is not None:
        logger.warning("%s", mismatch)
        return None

    listing_refs = listing_refs_from_payload(payload)
    if not listing_refs:
        return None

    logger.info(
        "Resuming discovery output with %d prior listing refs from %s",
        len(listing_refs),
        path,
    )
    return build_resume_state(
        payload,
        listing_refs,
        default_start_page=default_start_page,
    )


def save_discovery_summary(
    *,
    output_file: str,
    discovery: DiscoveryRunResult,
    source: str,
    client_run_id: str | None,
    mapping_errors: list[dict[str, JsonValue]],
    logger: logging.Logger,
) -> str:
    path = Path(output_file)
    atomic_write_json(
        path,
        discovery_summary_payload(
            discovery,
            source=source,
            client_run_id=client_run_id,
            mapping_errors=mapping_errors,
        ),
    )
    logger.info(
        "Wrote %d listing refs to %s (runState=%s, isComplete=%s)",
        len(discovery.listing_refs),
        path,
        discovery.run_state,
        discovery.is_complete,
    )
    return str(path)


def save_raw_json(scraper: BaankNetScraper, properties: list[dict[str, JsonValue]]) -> str:
    refs = [
        BaankNetListingRef(
            property_detail_id=str(item.get("propertyDetailId")),
            source_url=SOURCE_DETAIL_URL.format(
                property_detail_id=item.get("propertyDetailId")
            ),
            discovered_on_page=scraper.start_page,
            auction_id=optional_id(item.get("auctionId")),
            raw_source=item,
        )
        for item in properties
        if item.get("propertyDetailId") is not None
    ]
    crawl_run = scraper._begin_crawl_run()
    crawl_run.begin_discovery_state(scraper.start_page)
    admitted_refs = scraper._admit_listing_refs(crawl_run, refs)
    return scraper.save_discovery_summary(
        scraper._build_discovery_result(
            pages_visited=1,
            listing_refs=admitted_refs,
            raw_properties=properties,
            run_state="limited",
            is_complete=False,
            stop_reason=(
                "page_limit" if scraper.source_config.is_page_bounded() else "manual"
            ),
            duration_seconds=0.0,
            crawl_run=crawl_run,
        )
    )
