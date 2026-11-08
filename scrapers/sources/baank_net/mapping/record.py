# Map BaankNet listing + detail + property-detail into AuctionSubmission.

from __future__ import annotations

from dataclasses import dataclass, field

from models.auction import (
    Address,
    AreaMeasure,
    AreaUnit,
    AuctionSubmission,
    PropertySubmission,
)
from scrapers.sources.baank_net.asset_kind import (
    AssetKind,
    get_asset_kind_classifier,
    wire_asset_class,
)
from scrapers.sources.baank_net.auction_enrichment import (
    auction_id_for_property,
    enrich_auction,
    validate_auction_identity,
)
from scrapers.sources.baank_net.constants import SOURCE_LISTING_PREFIX
from scrapers.sources.baank_net.detail_enrichment import (
    documents_from_auction_detail,
    documents_from_property_detail,
)
from scrapers.sources.baank_net.mapping.fields import (
    SourceMaps,
    label_from_value,
    map_images,
    map_ownership_type,
    map_possession_status,
    map_property_facing,
    map_property_type_from_sources,
    non_empty_str,
    normalize_name,
    optional_id,
    pick_area_unit,
    pick_bool,
    pick_coord,
    pick_date,
    pick_datetime,
    pick_id,
    pick_int,
    pick_positive_float,
    pick_raw,
    pick_str,
    pick_string_list,
    usable_locality,
)
from scrapers.sources.baank_net.urls import source_detail_url
from utils.indian_states import map_indian_state
from utils.json_types import JsonValue

REQUIRED_FIELD_LABELS: tuple[tuple[str, str], ...] = (
    ("bank_name", "bankName"),
    ("city", "cityName"),
    ("state", "stateName"),
    ("line1", "address line1"),
)


# Why a listing was rejected or flagged, in wire-report shape
@dataclass(frozen=True)
class MappingIssue:
    property_detail_id: str | None
    reason: str
    fields: list[str]


@dataclass
class MappingOutcome:
    """Result of mapping one listing hit: the record plus anything to report."""

    auction: AuctionSubmission | None = None
    issue: MappingIssue | None = None
    warnings: list[str] = field(default_factory=list)
    asset_kind: AssetKind = "property"
    asset_kind_reason: str | None = None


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


def _sources(
    listing: dict[str, JsonValue],
    detail: dict[str, JsonValue] | None,
    property_detail: dict[str, JsonValue] | None,
) -> SourceMaps:
    property_type_details = (
        property_detail.get("propertyTypeDetails") if property_detail else None
    )
    if not isinstance(property_type_details, dict):
        property_type_details = None
    auction_details = (
        property_detail.get("auction") if property_detail else None
    )
    if not isinstance(auction_details, dict):
        auction_details = None
    return (property_type_details, auction_details, property_detail, detail, listing)


def resolve_required_fields(item: dict[str, JsonValue]) -> RequiredListingFields:
    sources = _sources(item, None, None)
    return _required_from_sources(sources)


def _required_from_sources(sources: SourceMaps) -> RequiredListingFields:
    return RequiredListingFields(
        bank_name=pick_str(sources, "bankName"),
        city=pick_str(sources, "cityName", "city"),
        state=map_indian_state(pick_str(sources, "stateName", "state")),
        line1=_address_line1(sources),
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


def _address_locality(sources: SourceMaps) -> str | None:
    return usable_locality(pick_str(sources, "locality"))


def _address_line1(sources: SourceMaps) -> str | None:
    line1 = pick_str(sources, "propertyAddress", "addressLine1", "address")
    if line1 is not None:
        return line1
    title = pick_str(sources, "propertyTitle")
    if title is not None:
        return title
    return _address_locality(sources)


def _postal_code(sources: SourceMaps) -> str | None:
    raw = pick_raw(sources, "pincode", "postalCode", "pinCode")
    if raw is None:
        return None
    return str(raw)


def _area_measure(
    value: float | None,
    unit: AreaUnit | None,
) -> AreaMeasure | None:
    if value is None or unit is None:
        return None
    return AreaMeasure(value=value, unit=unit)


def _property_from_sources(
    sources: SourceMaps,
    *,
    property_detail_id: str,
    listing: dict[str, JsonValue],
    required: RequiredListingFields,
) -> PropertySubmission:
    unit = pick_area_unit(sources)
    plot = pick_positive_float(sources, "area")
    built = pick_positive_float(sources, "builtUpArea")
    carpet = pick_positive_float(sources, "carpetArea")
    possession = map_possession_status(
        pick_str(sources, "propertyPossessionType", "possessionStatus")
    )
    return PropertySubmission(
        property_type=map_property_type_from_sources(sources),
        sub_type=pick_str(sources, "propertySubType"),
        address=Address(
            line1=required.line1,
            locality=_address_locality(sources),
            district=pick_str(sources, "districtName", "district"),
            city=required.city,
            state=required.state,
            postal_code=_postal_code(sources),
        ),
        title=pick_str(sources, "propertyHeading", "propertyTitle"),
        description=_description(sources, line1=required.line1),
        occupancy_status=possession,
        ownership_type=map_ownership_type(
            pick_str(sources, "ownershipType", "propertyOwnershipType")
        ),
        ownership_of_property=pick_str(sources, "ownerRelationship"),
        title_deed_type=pick_str(sources, "titleDeedType", "propertyTitleDeedType"),
        owner_name=pick_str(sources, "ownerName"),
        borrower_name=pick_str(sources, "borrowerName"),
        borrower_address=pick_str(sources, "borrowerAddress"),
        guarantor_name=pick_str(sources, "guarantorName"),
        guarantor_address=pick_str(sources, "guarantorAddress"),
        area_value=plot,
        area_unit=unit,
        built_up_area=_area_measure(built, unit),
        carpet_area=_area_measure(carpet, unit),
        price_per_sq_feet=pick_positive_float(sources, "pricePerSqFeet", "pricePerSqft"),
        latitude=pick_coord(sources, "latitude", "lat"),
        longitude=pick_coord(sources, "longitude", "lng", "long"),
        nearest_landmark=pick_str(sources, "nearestLandmark", "landmark"),
        is_loan_available=pick_bool(sources, "isLoanAvailable"),
        is_corner=pick_bool(sources, "isCorner"),
        facing=map_property_facing(pick_str(sources, "facing")),
        furnishing=pick_str(sources, "furnishing"),
        floor=pick_str(sources, "floor"),
        total_floors=pick_str(sources, "totalFloors"),
        units_on_floor=pick_int(sources, "unitsOnFloor"),
        rooms=pick_int(sources, "rooms"),
        bathrooms=pick_int(sources, "bathrooms"),
        car_parking=pick_int(sources, "carParking"),
        amenities=pick_string_list(sources, "amenities"),
        project_name=pick_str(sources, "projectName"),
        developer_name=pick_str(sources, "developerName"),
        age_of_construction=_age_of_construction(sources),
        water_availability=pick_str(sources, "waterAvailability"),
        electricity_status=pick_str(sources, "electricityStatus", "statusOfElectricity"),
        highlights=pick_str(sources, "highlights", "otherDetail"),
        symbolic_possession_on=pick_date(sources, "symbolicPossessionOn"),
        physical_possession_on=pick_date(sources, "physicalPossessionOn"),
        images=map_images(listing, property_detail_id),
    )


_DESCRIPTION_KEYS = ("propertyTitle", "propertyAddress")


def _description(sources: SourceMaps, *, line1: str | None) -> str | None:
    """Longest legal text across every source."""
    texts: list[str] = []
    for source in sources:
        if not source:
            continue
        for key in _DESCRIPTION_KEYS:
            text = normalize_name(
                label_from_value(source.get(key), preferred_keys=(key,))
            )
            if text:
                texts.append(text)
    if not texts:
        return None
    distinct = [text for text in texts if text != line1]
    pool = distinct or texts
    return max(pool, key=len)


def _age_of_construction(sources: SourceMaps) -> str | int | None:
    raw = pick_raw(sources, "ageOfConstruction")
    as_whole = pick_int(sources, "ageOfConstruction")
    if as_whole is not None:
        return as_whole
    return normalize_name(non_empty_str(raw))


def _is_auction_available(
    property_detail: dict[str, JsonValue] | None,
    listing: dict[str, JsonValue],
) -> bool:
    if property_detail is not None:
        if property_detail.get("isAuctionAvailable") is False:
            return False
        if "auction" in property_detail and property_detail.get("auction") is None:
            return False
        if property_detail.get("isAuctionAvailable") is True or isinstance(
            property_detail.get("auction"), dict
        ):
            return True
    if listing.get("isAuctionAvailable") is False:
        return False
    return True


def _auction_from_sources(
    sources: SourceMaps,
    *,
    property_detail_id: str,
    listing: dict[str, JsonValue],
    required: RequiredListingFields,
    property_detail: dict[str, JsonValue] | None,
) -> AuctionSubmission:
    possession = map_possession_status(
        pick_str(sources, "propertyPossessionType", "possessionStatus")
    )
    is_auction_active = _is_auction_available(property_detail, listing)
    auction_status = pick_raw(sources, "auctionStatus") if is_auction_active else None

    if is_auction_active:
        source_auction_id = pick_id(sources, "auctionId")
        auction_start_at = pick_datetime(sources, "auctionFrom", "auctionStartTime", "auctionStartsAt")
        auction_end_at = pick_datetime(sources, "auctionExtendedTo", "auctionTo", "auctionEndTime", "auctionEndsAt")
        emd_deadline_at = pick_datetime(sources, "emdEnd", "emdEndTime", "emdDeadlineAt")
        emd_starts_at = pick_datetime(sources, "emdStart", "emdStartTime", "emdStartsAt")
        emd_amount = pick_positive_float(sources, "emdAmount", "emd")
        inspection_at = pick_datetime(sources, "inspectionStart", "inspectionAt")
        inspection_ends_at = pick_datetime(sources, "inspectionEnd", "inspectionEndsAt")
        contact_name = pick_str(sources, "contactName", "inspectionName", "officerName")
        contact_phone = pick_str(
            sources, "contactPhone", "inspectionMobileNo", "mobileNo", "phoneNo"
        )
        is_available_flag: bool | None = (
            bool(pick_raw(sources, "isAuctionAvailable"))
            if isinstance(pick_raw(sources, "isAuctionAvailable"), bool)
            else True
        )
    else:
        source_auction_id = None
        auction_start_at = None
        auction_end_at = None
        emd_deadline_at = None
        emd_starts_at = None
        emd_amount = None
        inspection_at = None
        inspection_ends_at = None
        contact_name = None
        contact_phone = None
        is_available_flag = False

    return AuctionSubmission(
        source_name=SOURCE_LISTING_PREFIX,
        external_id=property_detail_id,
        external_property_id=pick_id(sources, "propertyUniqueId", "bankPropertyId"),
        bank_name=required.bank_name,
        bank_branch=pick_str(sources, "branch", "departmentName"),
        bank_address=pick_str(sources, "bankAddress", "branchAddress"),
        branch_ifsc=pick_str(sources, "branchIFSC", "branchIfsc", "ifsc"),
        property=_property_from_sources(
            sources,
            property_detail_id=property_detail_id,
            listing=listing,
            required=required,
        ),
        reserve_price=(
            pick_positive_float(sources, "reservePrice", "auctionPrice")
            if is_auction_active
            else None
        ),
        source_auction_id=source_auction_id,
        source_auction_status=(
            str(auction_status) if auction_status is not None else None
        ),
        is_auction_available=is_available_flag,
        currency="INR",
        indicative_market_value=pick_positive_float(
            sources, "indicativePrice", "propertyPrice"
        ),
        source_url=source_detail_url(property_detail_id),
        auction_start_at=auction_start_at,
        auction_end_at=auction_end_at,
        emd_deadline_at=emd_deadline_at,
        emd_starts_at=emd_starts_at,
        emd_amount=emd_amount,
        inspection_at=inspection_at,
        inspection_ends_at=inspection_ends_at,
        legal_action=pick_str(sources, "legalAction", "propTypeOfAction"),
        possession_status=possession,
        contact_name=contact_name,
        contact_phone=contact_phone,
        documents=documents_from_property_detail(
            property_detail,
            property_detail_id=property_detail_id,
        ),
    )


def map_baanknet_item(
    listing: dict[str, JsonValue],
    *,
    detail: dict[str, JsonValue] | None = None,
    property_detail: dict[str, JsonValue] | None = None,
    allow_incomplete: bool,
    auction_detail: dict[str, JsonValue] | None = None,
) -> MappingOutcome:
    """Property-detail first, then detail, then listing. Empty values lose."""
    external_id = optional_id(listing.get("propertyDetailId"))
    if external_id is None and property_detail is not None:
        external_id = optional_id(property_detail.get("propertyDetailId"))
    if external_id is None:
        return MappingOutcome(
            issue=MappingIssue(
                property_detail_id=None,
                reason="missing propertyDetailId",
                fields=["propertyDetailId"],
            )
        )

    property_detail_id = external_id
    sources = _sources(listing, detail, property_detail)
    required = _required_from_sources(sources)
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

    asset_decision = get_asset_kind_classifier().classify(
        listing,
        detail,
        property_detail,
    )
    auction = _auction_from_sources(
        sources,
        property_detail_id=property_detail_id,
        listing=listing,
        required=required,
        property_detail=property_detail,
    )
    if auction_detail is not None:
        auction_id = auction_id_for_property(listing, property_detail)
        if auction_id is None:
            raise ValueError("Auction detail supplied for a property without a current event")
        validate_auction_identity(auction_detail, auction_id=auction_id, property_detail_id=property_detail_id)
        enrich_auction(auction, auction_detail)
        auction.documents.extend(documents_from_auction_detail(auction_detail, auction_id=auction_id))
    if auction is not None:
        auction.asset_class = wire_asset_class(asset_decision.kind)
    return MappingOutcome(
        auction=auction,
        issue=issue,
        warnings=auction_availability_warnings(listing, property_detail_id),
        asset_kind=asset_decision.kind,
        asset_kind_reason=asset_decision.reason,
    )
