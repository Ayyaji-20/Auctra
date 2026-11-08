from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

# Shared shape every scraper should.

PropertyType = Literal[
    "RESIDENTIAL_APARTMENT",
    "RESIDENTIAL_HOUSE",
    "COMMERCIAL",
    "INDUSTRIAL",
    "LAND_PLOT",
    "AGRICULTURAL",
    "OTHER",
]

AssetClassWire = Literal["PROPERTY", "VEHICLE", "MACHINERY"]

AreaUnit = Literal[
    "SQFT", "SQM", "SQYARD", "ACRE", "HECTARE", "CENT", "DECIMAL", "GUNTHA", "KANAL", "MARLA", "BIGHA"
]


@dataclass
class Address:
    # Property address.
    line1: str | None = None
    city: str | None = None
    state: str | None = None
    locality: str | None = None
    district: str | None = None
    postal_code: str | None = None
    country: str = "IN"


@dataclass
class AreaMeasure:
    value: float
    unit: AreaUnit


@dataclass
class ImageRef:
    # Link to a property image.
    url: str
    # Stable source image id when known (e.g. BAANKNET "{propertyDetailId}:{fileId}").
    source_document_id: str | None = None


@dataclass
class StoredAssetRef:
    """Completed ingestion asset stored in S3 (mint → PUT → complete)."""

    storage_bucket: str
    storage_key: str
    checksum_sha256: str
    byte_size: int
    mime_type: str
    original_filename: str


@dataclass(frozen=True)
class DocumentSourceReference:
    subject_scope: Literal["PROPERTY", "AUCTION"]
    source_document_id: str
    source_url: str
    source_auction_id: str | None = None


@dataclass
class DocumentRef:
    """Source document with optional completed S3 storage metadata."""

    document_type: str
    source_url: str
    source_document_id: str | None = None
    original_filename: str | None = None
    storage_filename: str | None = None
    mime_type: str | None = None
    is_primary: bool | None = None
    storage: StoredAssetRef | None = None
    source_references: list[DocumentSourceReference] = field(default_factory=list)

@dataclass
class PropertySubmission:
    # Property details from the source.
    address: Address
    property_type: PropertyType | None = None
    title: str | None = None
    description: str | None = None
    occupancy_status: str | None = None
    sub_type: str | None = None
    ownership_type: str | None = None
    ownership_of_property: str | None = None
    title_deed_type: str | None = None
    owner_name: str | None = None
    borrower_name: str | None = None
    borrower_address: str | None = None
    guarantor_name: str | None = None
    guarantor_address: str | None = None
    area_value: float | None = None
    area_unit: AreaUnit | None = None
    built_up_area: AreaMeasure | None = None
    carpet_area: AreaMeasure | None = None
    price_per_sq_feet: float | None = None
    latitude: str | None = None
    longitude: str | None = None
    nearest_landmark: str | None = None
    is_loan_available: bool | None = None
    is_corner: bool | None = None
    facing: str | None = None
    furnishing: str | None = None
    floor: str | None = None
    total_floors: str | None = None
    units_on_floor: int | None = None
    rooms: int | None = None
    bathrooms: int | None = None
    car_parking: int | None = None
    amenities: list[str] = field(default_factory=list)
    project_name: str | None = None
    developer_name: str | None = None
    age_of_construction: str | int | None = None
    water_availability: str | None = None
    electricity_status: str | None = None
    highlights: str | None = None
    symbolic_possession_on: date | None = None
    physical_possession_on: date | None = None
    images: list[ImageRef] = field(default_factory=list)


@dataclass
class AuctionSubmission:
    # One auction listing, normalized from a source.
    source_name: str
    external_id: str
    bank_name: str | None
    property: PropertySubmission

    external_property_id: str | None = None
    source_url: str | None = None
    bank_branch: str | None = None
    bank_address: str | None = None
    branch_ifsc: str | None = None
    auction_start_at: datetime | date | None = None
    auction_end_at: datetime | date | None = None
    emd_deadline_at: datetime | date | None = None
    emd_starts_at: datetime | date | None = None
    inspection_at: datetime | date | None = None
    inspection_ends_at: datetime | date | None = None
    legal_action: str | None = None
    reserve_price: float | Decimal | None = None
    emd_amount: float | Decimal | None = None
    source_auction_id: str | None = None
    source_auction_status: str | None = None
    is_auction_available: bool | None = None
    indicative_market_value: float | None = None
    currency: str = "INR"
    possession_status: str | None = None
    general_officer_name: str | None = None
    general_officer_designation: str | None = None
    increment_price: Decimal | None = None
    increment_price_during_extension: Decimal | None = None
    extension_trigger_window_minutes: int | None = None
    extension_duration_minutes: int | None = None
    contact_name: str | None = None
    contact_phone: str | None = None
    documents: list[DocumentRef] = field(default_factory=list)
    source_snapshot: StoredAssetRef | None = None
    asset_class: AssetClassWire | None = None

    def image_document_ids(self) -> list[str]:
        """Sorted unique image ids used in the listing hash."""
        ids: set[str] = set()
        for image in self.property.images:
            if image.source_document_id:
                ids.add(image.source_document_id)
        for document in self.documents:
            if (
                document.document_type.upper() == "PHOTO"
                and document.source_document_id
            ):
                ids.add(document.source_document_id)
        return sorted(ids)
