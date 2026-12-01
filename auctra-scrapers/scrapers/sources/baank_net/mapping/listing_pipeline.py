from __future__ import annotations

from typing import TYPE_CHECKING

from ingestion.assets import RecordAssetUploader
from ingestion.v1.identity import resolve_listing_identity
from models.auction import AuctionSubmission
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net.auction_enrichment import (
    auction_id_for_property,
    validate_auction_identity,
)
from scrapers.sources.baank_net.run_metrics import record_asset_kind_classified
from scrapers.sources.baank_net.source_snapshot import (
    BaankNetSourceSnapshot,
    build_source_snapshot_bytes,
)
from scrapers.sources.baank_net.models import BaankNetListingRef
from scrapers.sources.baank_net.mapping.record import (
    MappingIssue,
    map_baanknet_item,
)
from utils.json_types import JsonValue

if TYPE_CHECKING:
    from scrapers.sources.baank_net.scraper import BaankNetScraper

_MAX_RETAINED_MAPPING_ERRORS = 1000


def map_one_listing(
    scraper: BaankNetScraper,
    raw_source: dict[str, JsonValue],
    property_detail_id: str,
    *,
    asset_uploader: RecordAssetUploader | None = None,
) -> AuctionSubmission | None:
    snapshot = BaankNetSourceSnapshot(
        property_detail_id=property_detail_id,
        listing=raw_source,
    )
    mapped = assemble_mapped_record(
        scraper,
        raw_source,
        property_detail_id,
        snapshot=snapshot,
    )
    if mapped is None:
        return None
    uploader = scraper._asset_uploader if asset_uploader is None else asset_uploader
    if uploader is not None:
        record_key = resolve_listing_identity(mapped).record_key
        mapped = uploader.upload_record_assets(
            mapped,
            record_key=record_key,
            snapshot_body=build_source_snapshot_bytes(snapshot),
        )
    return mapped


def parse_listing_only(
    scraper: BaankNetScraper,
    item: dict[str, JsonValue],
) -> AuctionSubmission | None:
    outcome = map_baanknet_item(
        item,
        allow_incomplete=scraper.source_config.submit_incomplete_records,
    )
    if outcome.issue is not None:
        scraper._record_mapping_error(outcome.issue)
    for warning in outcome.warnings:
        scraper.logger.warning("%s", warning)
    return outcome.auction


def assemble_mapped_record(
    scraper: BaankNetScraper,
    listing: dict[str, JsonValue],
    property_detail_id: str,
    *,
    snapshot: BaankNetSourceSnapshot | None = None,
) -> AuctionSubmission | None:
    property_detail = scraper._fetch_property_detail_record(property_detail_id)
    detail = scraper._fetch_detail_record(property_detail_id)
    auction_id = auction_id_for_property(listing, property_detail)
    auction_detail = None
    if auction_id is not None:
        auction_detail = scraper._fetch_auction_detail_record(
            auction_id, property_detail_id=property_detail_id
        )
        if auction_detail is not None:
            validate_auction_identity(
                auction_detail, auction_id=auction_id, property_detail_id=property_detail_id
            )
    if snapshot is not None:
        snapshot.auction_id = auction_id
        snapshot.auction_detail = auction_detail
        snapshot.auction_detail_state = (
            "not_requested" if auction_id is None else "unavailable" if auction_detail is None else "fetched"
        )
        snapshot.property_detail = property_detail
        snapshot.detail = detail
    outcome = map_baanknet_item(
        listing,
        detail=detail,
        property_detail=property_detail,
        auction_detail=auction_detail,
        allow_incomplete=scraper.source_config.submit_incomplete_records,
    )
    if outcome.issue is not None:
        scraper._record_mapping_error(outcome.issue)
    for warning in outcome.warnings:
        scraper.logger.warning("%s", warning)
    if outcome.asset_kind != "property":
        record_asset_kind_classified(scraper.run_metrics, outcome.asset_kind)
        scraper.logger.info(
            "Classified BaankNet property %s assetKind=%s reason=%s",
            property_detail_id,
            outcome.asset_kind,
            outcome.asset_kind_reason,
        )
    return outcome.auction


def process_one_listing_ref(
    scraper: BaankNetScraper,
    raw_source: dict[str, JsonValue],
    property_detail_id: str,
    discovered_on_page: int,
    *,
    asset_uploader: RecordAssetUploader | None = None,
    collect: bool = False,
) -> AuctionSubmission | None:
    mapped = map_one_listing(
        scraper,
        raw_source,
        property_detail_id,
        asset_uploader=asset_uploader,
    )
    if mapped is None:
        scraper.local_skip_count += 1
        return None
    if collect:
        scraper._drained_auctions.append(mapped)
    return mapped


def map_listing_refs(
    scraper: BaankNetScraper,
    listing_refs: list[BaankNetListingRef],
) -> list[AuctionSubmission]:
    auctions: list[AuctionSubmission] = []
    scraper.mapping_errors = []
    page_skips = 0
    for ref in listing_refs:
        mapped = map_one_listing(scraper, ref.raw_source, ref.property_detail_id)
        if mapped is None:
            page_skips += 1
            continue
        auctions.append(mapped)

    scraper._last_page_map_skips = page_skips
    scraper.local_skip_count += page_skips

    if listing_refs and not auctions:
        raise ScrapeError(
            "BaankNet returned properties but none had the required fields"
        )
    return auctions


def record_mapping_error(scraper: BaankNetScraper, issue: MappingIssue) -> None:
    if len(scraper.mapping_errors) < _MAX_RETAINED_MAPPING_ERRORS:
        scraper.mapping_errors.append(
            {
                "propertyDetailId": issue.property_detail_id,
                "reason": issue.reason,
                "fields": issue.fields,
            }
        )
    submitted = (
        scraper.source_config.submit_incomplete_records
        and issue.property_detail_id is not None
    )
    message = (
        "Incomplete BaankNet property %s: %s (%s); submitting for API validation"
        if submitted
        else "Skipping BaankNet property %s: %s (%s)"
    )
    scraper.logger.warning(
        message,
        issue.property_detail_id or "unknown",
        issue.reason,
        ", ".join(issue.fields),
    )
