# Pure listing-to-submission mapping. No HTTP, no logging, no scraper state.

from __future__ import annotations

from dataclasses import dataclass, field

from models.auction import Address, AuctionSubmission, PropertySubmission
from scrapers.sources.baank_net.constants import SOURCE_DETAIL_URL, SOURCE_LISTING_PREFIX
from scrapers.sources.baank_net.mapping import (
    address_line1,
    map_area,
    map_images,
    map_property_type,
    non_empty_str,
    normalize_name,
    optional_id,
    parse_datetime,
    reserve_price,
)
from utils.json_types import JsonValue

REQUIRED_FIELD_LABELS: tuple[tuple[str, str], ...] = (
    ("bank_name", "bankName"),
    ("city", "cityName"),
    ("state", "stateName"),
    ("line1", "address line1"),
)


@dataclass(frozen=True)
class MappingIssue:
    """Why a listing was rejected or flagged, in wire-report shape."""

    property_detail_id: str | None
    reason: str
    fields: list[str]


@dataclass
class MappingOutcome:
    """Result of mapping one listing hit: the record plus anything to report."""

    auction: AuctionSubmission | None = None
    issue: MappingIssue | None = None
    warnings: list[str] = field(default_factory=list)


@dataclass(frozen=True)
class RequiredListingFields:
    bank_name: str | None
    city: str | None
    state: str | None
    line1: str | None

    def missing(self) -> list[str]:
        return [
            label
            for attribute, label in REQUIRED_FIELD_LABELS
            if getattr(self, attribute) is None
        ]


def resolve_required_fields(item: dict[str, JsonValue]) -> RequiredListingFields:
    return RequiredListingFields(
        bank_name=normalize_name(non_empty_str(item.get("bankName"))),
        city=normalize_name(non_empty_str(item.get("cityName"))),
        state=normalize_name(non_empty_str(item.get("stateName"))),
        line1=normalize_name(address_line1(item)),
    )


def auction_availability_warnings(
    item: dict[str, JsonValue],
    property_detail_id: str,
) -> list[str]:
    """Source inconsistencies worth logging but never worth rejecting a record."""
    available = item.get("isAuctionAvailable")
    auction_id = item.get("auctionId")
    warnings: list[str] = []
    if available is True and auction_id is None:
        warnings.append(
            f"BaankNet property {property_detail_id} has isAuctionAvailable=true "
            "but no auctionId"
        )
    if auction_id is not None and available is False:
        warnings.append(
            f"BaankNet property {property_detail_id} has auctionId while "
            "isAuctionAvailable=false"
        )
    return warnings


def build_property_submission(
    item: dict[str, JsonValue],
    *,
    property_detail_id: str,
    required: RequiredListingFields,
) -> PropertySubmission:
    area_value, area_unit = map_area(item)
    pincode = item.get("pincode")
    return PropertySubmission(
        property_type=map_property_type(item),
        address=Address(
            line1=required.line1,
            city=required.city,
            state=required.state,
            postal_code=str(pincode) if pincode is not None else None,
        ),
        title=non_empty_str(item.get("propertyHeading")),
        description=non_empty_str(item.get("propertyTitle")),
        occupancy_status=normalize_name(
            non_empty_str(item.get("propertyPossessionType"))
        ),
        area_value=area_value,
        area_unit=area_unit,
        images=map_images(item, property_detail_id),
    )


def build_auction_submission(
    item: dict[str, JsonValue],
    *,
    property_detail_id: str,
    required: RequiredListingFields,
) -> AuctionSubmission:
    possession = normalize_name(non_empty_str(item.get("propertyPossessionType")))
    auction_status = item.get("auctionStatus")
    is_available = item.get("isAuctionAvailable")
    return AuctionSubmission(
        source_name=SOURCE_LISTING_PREFIX,
        external_id=property_detail_id,
        external_property_id=non_empty_str(item.get("propertyUniqueId")),
        bank_name=required.bank_name,
        bank_branch=normalize_name(non_empty_str(item.get("departmentName"))),
        property=build_property_submission(
            item,
            property_detail_id=property_detail_id,
            required=required,
        ),
        reserve_price=reserve_price(item),
        emd_amount=None,  # not present on listing `_source`
        source_auction_id=optional_id(item.get("auctionId")),
        source_auction_status=(
            str(auction_status) if auction_status is not None else None
        ),
        is_auction_available=(
            bool(is_available) if is_available is not None else None
        ),
        currency="INR",
        source_url=SOURCE_DETAIL_URL.format(property_detail_id=property_detail_id),
        auction_start_at=parse_datetime(item.get("auctionStartTime")),
        auction_end_at=parse_datetime(item.get("auctionEndTime")),
        emd_deadline_at=parse_datetime(item.get("emdEndTime")),
        inspection_at=parse_datetime(item.get("inspectionStart")),
        possession_status=possession,
        contact_name=normalize_name(non_empty_str(item.get("inspectionName"))),
        contact_phone=non_empty_str(item.get("inspectionMobileNo")),
    )


def map_listing_item(
    item: dict[str, JsonValue],
    *,
    allow_incomplete: bool,
) -> MappingOutcome:
    """Map one listing `_source` hit. Detail enrichment is applied separately."""
    external_id = item.get("propertyDetailId")
    if external_id is None:
        return MappingOutcome(
            issue=MappingIssue(
                property_detail_id=None,
                reason="missing propertyDetailId",
                fields=["propertyDetailId"],
            )
        )

    property_detail_id = str(external_id)
    required = resolve_required_fields(item)
    missing = required.missing()

    issue: MappingIssue | None = None
    if missing:
        issue = MappingIssue(
            property_detail_id=property_detail_id,
            reason="missing required fields",
            fields=missing,
        )
        if not allow_incomplete:
            return MappingOutcome(issue=issue)

    return MappingOutcome(
        auction=build_auction_submission(
            item,
            property_detail_id=property_detail_id,
            required=required,
        ),
        issue=issue,
        warnings=auction_availability_warnings(item, property_detail_id),
    )
