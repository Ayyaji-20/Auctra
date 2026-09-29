"""Parse BaankNet listing responses into discovery page results."""

from __future__ import annotations

import logging

from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net.urls import source_detail_url
from scrapers.sources.baank_net.mapping import optional_id
from scrapers.sources.baank_net.models import BaankNetListingRef, DiscoveryPageResult
from scrapers.sources.baank_net.mapping.json_guards import (
    extract_properties,
    require_listing_data,
    require_non_negative_int,
    require_positive_int,
    source_continuation_exhausted,
)
from utils.json_types import JsonValue


# Parses a discovery response from the BAANKNET listing endpoint.
def parse_listing_envelope(
    body: JsonValue,
) -> tuple[list[dict[str, JsonValue]], int, int, int]:
    data = require_listing_data(body)
    return (
        extract_properties(body),
        require_positive_int(data.get("currentPage"), "currentPage"),
        require_positive_int(data.get("totalPages"), "totalPages"),
        require_non_negative_int(data.get("total"), "total"),
    )


def listing_ref_from_hit(
    item: dict[str, JsonValue],
    page: int,
    *,
    logger: logging.Logger,
) -> BaankNetListingRef | None:
    external_id = item.get("propertyDetailId")
    if external_id is None:
        logger.warning("Skipping BaankNet discovery hit missing propertyDetailId")
        return None
    property_detail_id = str(external_id)
    return BaankNetListingRef(
        property_detail_id=property_detail_id,
        source_url=source_detail_url(property_detail_id),
        discovered_on_page=page,
        auction_id=optional_id(item.get("auctionId")),
        raw_source=item,
    )


def parse_discovery_page(
    body: JsonValue,
    requested_page: int,
    *,
    page_size: int,
    logger: logging.Logger,
) -> DiscoveryPageResult:
    hits, current_page, total_pages, total = parse_listing_envelope(body)
    if current_page != requested_page:
        raise ScrapeError(
            "BaankNet pagination envelope mismatch: "
            f"requested page={requested_page}, response currentPage={current_page}"
        )

    listing_refs = [
        ref
        for ref in (
            listing_ref_from_hit(item, requested_page, logger=logger) for item in hits
        )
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
            page_size=page_size,
        ),
    )
