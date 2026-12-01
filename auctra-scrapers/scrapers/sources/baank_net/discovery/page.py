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
    is_page_anomalous,
)
from utils.json_types import JsonValue


# Parses a discovery response from the BAANKNET listing endpoint and extracts property cards, currentPage, totalPages and total  .
def parse_listing_envelope(
    body: JsonValue,
) -> tuple[list[JsonValue], int, int, int]:
    data = require_listing_data(body)
    return (
        extract_properties(body),
        require_positive_int(data.get("currentPage"), "currentPage"),
        require_non_negative_int(data.get("totalPages"), "totalPages"),
        require_non_negative_int(data.get("total"), "total"),
    )

# Extracting One Property Card from Listing API
def listing_ref_from_hit(
    item: JsonValue,
    page: int,
    *,
    logger: logging.Logger,
) -> BaankNetListingRef | None:
    if not isinstance(item, dict):
        logger.warning("Skipping BaankNet discovery hit that is not a dictionary")
        return None
    property_detail_id = optional_id(item.get("propertyDetailId"))
    if property_detail_id is None:
        logger.warning("Skipping BaankNet discovery hit missing propertyDetailId")
        return None
    return BaankNetListingRef(
        property_detail_id=property_detail_id,
        source_url=source_detail_url(property_detail_id),
        discovered_on_page=page,
        auction_id=optional_id(item.get("auctionId")),
        raw_source=item,
    )

# Parsing the Complete Page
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

    listing_refs: list[BaankNetListingRef] = []
    malformed_count = 0
    valid_id_count = 0
    id_fingerprint_set = set()

    for item in hits:
        ref = listing_ref_from_hit(item, requested_page, logger=logger)
        if ref is None:
            malformed_count += 1
        else:
            valid_id_count += 1
            listing_refs.append(ref)
            id_fingerprint_set.add(ref.property_detail_id)

    id_fingerprint = frozenset(id_fingerprint_set)
    hit_count = len(hits)
    
    anomalous = is_page_anomalous(
        current_page=current_page,
        total_pages=total_pages,
        total=total,
        hit_count=hit_count,
        page_size=page_size,
        malformed_count=malformed_count,
    )
    exhausted = source_continuation_exhausted(
        current_page=current_page,
        total_pages=total_pages,
        total=total,
        hit_count=hit_count,
    )

    return DiscoveryPageResult(
        requested_page=requested_page,
        current_page=current_page,
        total_pages=total_pages,
        total=total,
        hit_count=hit_count,
        malformed_count=malformed_count,
        valid_id_count=valid_id_count,
        listing_refs=listing_refs,
        continuation_exhausted=exhausted,
        is_anomalous=anomalous,
        id_fingerprint=id_fingerprint,
    )
