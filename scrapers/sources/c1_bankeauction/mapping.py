from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
import re
from decimal import Decimal, InvalidOperation

from models.auction import (
    Address,
    AreaMeasure,
    AssetClassWire,
    AuctionSubmission,
    DocumentRef,
    PropertySubmission,
    PropertyType,
)
from scrapers.sources.c1_bankeauction.address import find_address
from scrapers.sources.c1_bankeauction.area import Area, find_areas
from scrapers.sources.c1_bankeauction.constants import SOURCE_NAME
from scrapers.sources.c1_bankeauction.detail import DetailPage
from scrapers.sources.c1_bankeauction.listing import ListingRow
from scrapers.sources.c1_bankeauction.urls import absolute_url
from utils.indian_states import map_indian_state

IST = timezone(timedelta(hours=5, minutes=30))
# Contract maxLength for short text fields (e.g. borrowerName, subType, bankBranch, city).
TEXT_MAX = 500
MISSING = {"", "--", "-", "na", "n/a", "not available", "null", "none"}

# Detail page labels, exactly as the site writes them.
BANK = "Event Bank/Organisation Name"
BRANCH = "Event Branch"
EVENT_TYPE = "Event Type"
CATEGORY = "Property Category"
SUB_CATEGORY = "Property Sub Category"
DESCRIPTION = "Property Description"
BORROWER = "Borrower's Name"
OFFER_LAST_DATE = "Offer (First Round Quote) Submission Last Date"
INSPECTION_FROM = "Date of Inspection of Property (From)"
INSPECTION_TO = "Date of Inspection of Property (To)"
AUCTION_START = "Auction Start Date and Time"
AUCTION_END = "Auction End Date and Time"
NIT_DOCUMENTS = "View NIT Documents"

# Checked in order; the first keyword found in the sub category wins.
_PROPERTY_TYPES: tuple[tuple[str, PropertyType], ...] = (
    ("agri", "AGRICULTURAL"),
    ("factory", "INDUSTRIAL"),
    ("industr", "INDUSTRIAL"),
    ("flat", "RESIDENTIAL_APARTMENT"),
    ("apartment", "RESIDENTIAL_APARTMENT"),
    ("house", "RESIDENTIAL_HOUSE"),
    ("villa", "RESIDENTIAL_HOUSE"),
    ("bungalow", "RESIDENTIAL_HOUSE"),
    ("shop", "COMMERCIAL"),
    ("office", "COMMERCIAL"),
    ("commer", "COMMERCIAL"),  # also the site's spelling "Commerical"
    ("plot", "LAND_PLOT"),
    ("land", "LAND_PLOT"),
    ("residential", "RESIDENTIAL_HOUSE"),  # after "plot", so "Residential Plot" stays a plot
)


@dataclass(frozen=True)
class MappingIssue:
    event_id: str | None
    reason: str


def clean(value: str | None) -> str | None:
    if value is None:
        return None
    text = " ".join(value.split())
    return None if text.lower() in MISSING else text


def clean_block(value: str | None) -> str | None:
    """Like clean(), but keeps line breaks (multi-lot descriptions list one lot per line)."""
    if value is None:
        return None
    lines = [" ".join(line.split()) for line in value.strip().splitlines()]
    text = "\n".join(lines).strip()
    return None if text.lower() in MISSING else text


def parse_rupees(value: str | None) -> float | None:
    """'4184460.00' and '41,84,460.00' both become 4184460.0."""
    text = clean(value)
    if text is None:
        return None
    try:
        amount = Decimal(text.replace(",", "").replace("₹", "").strip())
    except InvalidOperation:
        return None
    return float(amount) if amount > 0 else None


def parse_ist_datetime(value: str | None) -> datetime | None:
    """'19 Oct 2026 10:30' (India time) becomes a UTC datetime."""
    text = clean(value)
    if text is None:
        return None
    try:
        local = datetime.strptime(text, "%d %b %Y %H:%M")
    except ValueError:
        return None
    if local.year < 2000:  # a blank detail page shows 01 Jan 1970 05:30
        return None
    return local.replace(tzinfo=IST).astimezone(timezone.utc)


def parse_listing_date(value: str | None) -> date | None:
    text = clean(value)
    if text is None:
        return None
    try:
        return datetime.strptime(text, "%d %b %Y").date()
    except ValueError:
        return None


def map_property_type(sub_category: str | None) -> PropertyType | None:
    text = (clean(sub_category) or "").lower()
    if not text:
        return None
    for keyword, property_type in _PROPERTY_TYPES:
        if keyword in text:
            return property_type
    return "OTHER"


_VEHICLE_WORDS = ("vehicle", "car", "bus", "truck", "tractor", "bike", "scooter", "motorcycle")


def map_asset_class(category: str | None, sub_category: str | None = None) -> AssetClassWire | None:
    """Immovable (also "Immovable and Movable") is PROPERTY; purely movable is VEHICLE or MACHINERY."""
    text = (clean(category) or "").lower()
    if not text:
        return None
    if text.startswith("immovable"):
        return "PROPERTY"
    kind = (clean(sub_category) or "").lower()
    return "VEHICLE" if any(word in kind for word in _VEHICLE_WORDS) else "MACHINERY"


_GOLD = re.compile(r"gold|jewel|ornament", re.I)


def is_gold(category: str | None, sub_category: str | None) -> bool:
    """Gold-loan auctions (Movable / Gold) aren't property; they are skipped."""
    return not (clean(category) or "").lower().startswith("immovable") and bool(
        _GOLD.search(clean(sub_category) or "")
    )


def build_title(sub_category: str | None, city: str | None, state: str | None) -> str | None:
    """'<sub category> in <city>, <state>', in the site's own words, e.g. 'Flat in Nashik, Maharashtra'."""
    place = ", ".join(part for part in (city, state) if part)
    if sub_category and place:
        return f"{sub_category} in {place}"
    return sub_category or place or None


def _measure(area: Area | None) -> AreaMeasure | None:
    return AreaMeasure(area.value, area.unit) if area else None


def limit(text: str | None, max_length: int = TEXT_MAX) -> str | None:
    return text[:max_length] if text else text


def _notice_documents(detail: DetailPage) -> list[DocumentRef]:
    documents: list[DocumentRef] = []
    for href in detail.links.get(NIT_DOCUMENTS, []):
        url = absolute_url(href)
        documents.append(
            DocumentRef(document_type="NOTICE", source_url=url, source_document_id=url)
        )
    return documents


def map_c1_auction(
    row: ListingRow, detail: DetailPage, *, source_url: str
) -> AuctionSubmission | MappingIssue:
    if detail.event_id != row.event_id:
        return MappingIssue(
            row.event_id,
            f"detail page is for event {detail.event_id!r}, not {row.event_id!r}",
        )

    fields = detail.fields
    sub_category = clean(row.sub_category) or clean(fields.get(SUB_CATEGORY))
    category = clean(row.category) or clean(fields.get(CATEGORY))
    if is_gold(category, sub_category):
        return MappingIssue(row.event_id, f"gold auction ({sub_category}), not property: skipped")
    asset_class = map_asset_class(category, sub_category)
    city = limit(clean(row.city))
    state = map_indian_state(clean(row.state))
    description = clean_block(row.description) or clean_block(fields.get(DESCRIPTION))
    # Copied word for word from the description; whatever isn't found stays empty for the steward.
    address = find_address(description)
    areas = find_areas(description)

    return AuctionSubmission(
        source_name=SOURCE_NAME,
        external_id=row.event_id,
        external_property_id=row.product_id,
        source_url=source_url,
        bank_name=clean(row.bank_name) or clean(fields.get(BANK)),
        bank_branch=limit(clean(fields.get(BRANCH))),
        legal_action=clean(row.event_type) or clean(fields.get(EVENT_TYPE)),
        reserve_price=parse_rupees(row.reserve_price),
        emd_amount=parse_rupees(row.emd_amount),
        auction_start_at=parse_ist_datetime(fields.get(AUCTION_START)),
        auction_end_at=parse_ist_datetime(fields.get(AUCTION_END)),
        emd_deadline_at=parse_ist_datetime(fields.get(OFFER_LAST_DATE))
        or parse_listing_date(row.bid_last_date),
        inspection_at=parse_ist_datetime(fields.get(INSPECTION_FROM)),
        inspection_ends_at=parse_ist_datetime(fields.get(INSPECTION_TO)),
        asset_class=asset_class,
        documents=_notice_documents(detail),
        property=PropertySubmission(
            address=Address(
                line1=limit(address.line1),
                city=city,
                state=state,
                district=limit(address.district),
                postal_code=address.postal_code,
            ),
            title=limit(build_title(sub_category, city, state)),
            property_type=map_property_type(sub_category),
            sub_type=limit(sub_category),
            description=description,
            area_value=areas.area.value if areas.area else None,
            area_unit=areas.area.unit if areas.area else None,
            built_up_area=_measure(areas.built_up),
            carpet_area=_measure(areas.carpet),
            borrower_name=limit(clean(fields.get(BORROWER))),
        ),
    )
