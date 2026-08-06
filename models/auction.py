from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Literal

#Different types of properties
PropertyType = Literal[
    "RESIDENTIAL_APARTMENT",
    "RESIDENTIAL_HOUSE",
    "COMMERCIAL",
    "INDUSTRIAL",
    "LAND_PLOT",
    "AGRICULTURAL",
    "OTHER",
]

#Different units to measure area
AreaUnit = Literal["SQFT", "SQM", "ACRE", "HECTARE"]


@dataclass
class Address:
#Standard physical address for a property asset
    line1: str
    city: str
    state: str
    line2: str | None = None
    postal_code: str | None = None
    country: str = "IN"

#An externally hosted property image link.
@dataclass
class ImageRef:
    url: str

#Physical characteristics of the property parsed from the source.
@dataclass
class PropertySubmission:
    property_type: PropertyType
    address: Address
    title: str | None = None
    description: str | None = None
    occupancy_status: str | None = None
    area_value: float | None = None
    area_unit: AreaUnit | None = None
    latitude: float | None = None
    longitude: float | None = None
    images: list[ImageRef] = field(default_factory=list)

#A standardized scraped property auction from a source.
@dataclass
class AuctionSubmission:
    source_name: str
    external_id: str
    bank_name: str
    property: PropertySubmission

    external_property_id: str | None = None
    source_url: str | None = None
    bank_branch: str | None = None
    auction_start_at: datetime | date | None = None
    auction_end_at: datetime | date | None = None
    emd_deadline_at: datetime | date | None = None
    inspection_at: datetime | date | None = None
    reserve_price: float | None = None
    emd_amount: float | None = None
    indicative_market_value: float | None = None
    currency: str = "INR"
    possession_status: str | None = None
    contact_name: str | None = None
    contact_phone: str | None = None
    contact_email: str | None = None
    key_risks: str | None = None
    due_diligence_summary: str | None = None
