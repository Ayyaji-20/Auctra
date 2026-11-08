from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal

from ingestion.v1.constants import INTERNAL_TO_WIRE_AREA_UNIT, INTERNAL_TO_WIRE_PROPERTY_TYPE
from ingestion.v1.formats import decimal_string, to_utc_z
from ingestion.v1.hashes import record_hashes
from ingestion.v1.identity import resolve_listing_identity
from models.auction import Address, AreaMeasure, AuctionSubmission, DocumentRef, StoredAssetRef
from utils.json_types import JsonObject, JsonValue


def _money(amount: float | Decimal, currency: str) -> dict[str, str]:
    return {"amount": decimal_string(amount), "currency": currency}


def _area(value: float, unit: str) -> dict[str, str]:
    wire_unit = INTERNAL_TO_WIRE_AREA_UNIT.get(unit)
    if wire_unit is None:
        raise ValueError(f"unsupported area unit for wire: {unit}")
    return {"value": decimal_string(value), "unit": wire_unit}


def _wire_area_measure(measure: AreaMeasure | None) -> dict[str, str] | None:
    if measure is None:
        return None
    return _area(measure.value, measure.unit)


def _wire_property_type(internal_type: str | None) -> str | None:
    if internal_type is None:
        return None
    return INTERNAL_TO_WIRE_PROPERTY_TYPE.get(internal_type, "OTHER")


def _auction_status(auction: AuctionSubmission) -> str:
    if auction.auction_start_at is not None:
        return "SCHEDULED"
    return "DRAFT"


def _auction_starts_at(auction: AuctionSubmission, observed_at: datetime) -> str:
    if auction.auction_start_at is not None:
        return to_utc_z(auction.auction_start_at)
    return to_utc_z(observed_at)


def _put(dest: JsonObject, key: str, value: JsonValue | None) -> None:
    if value is not None:
        dest[key] = value


def _calendar_date(value: date | datetime | None) -> str | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.date().isoformat()
    return value.isoformat()


def _wire_address(addr: Address, *, lenient: bool) -> JsonObject:
    if not lenient:
        if not addr.line1 or not addr.city or not addr.state:
            raise ValueError(
                "address line1, city, and state are required for wire serialization"
            )
        address: JsonObject = {
            "line1": addr.line1,
            "city": addr.city,
            "state": addr.state,
            "postalCode": addr.postal_code,
            "country": addr.country or "IN",
        }
        _put(address, "locality", addr.locality)
        _put(address, "district", addr.district)
        return address

    address = {"country": addr.country or "IN"}
    _put(address, "line1", addr.line1)
    _put(address, "locality", addr.locality)
    _put(address, "district", addr.district)
    _put(address, "city", addr.city)
    _put(address, "state", addr.state)
    _put(address, "postalCode", addr.postal_code)
    return address


def _optional_utc(value: datetime | date | None) -> str | None:
    return to_utc_z(value) if value else None


def _put_optional_auction_fields(
    block: JsonObject,
    auction: AuctionSubmission,
) -> None:
    _put(block, "generalOfficerName", auction.general_officer_name)
    _put(block, "generalOfficerDesignation", auction.general_officer_designation)
    _put(block, "extensionTriggerWindowMinutes", auction.extension_trigger_window_minutes)
    _put(block, "extensionDurationMinutes", auction.extension_duration_minutes)
    if auction.increment_price is not None:
        block["incrementPrice"] = _money(auction.increment_price, auction.currency)
    if auction.increment_price_during_extension is not None:
        block["incrementPriceDuringExtension"] = _money(auction.increment_price_during_extension, auction.currency)
    _put(block, "bankAddress", auction.bank_address)
    _put(block, "branchIfsc", auction.branch_ifsc)
    _put(block, "emdStartsAt", _optional_utc(auction.emd_starts_at))
    _put(block, "emdDeadlineAt", _optional_utc(auction.emd_deadline_at))
    _put(block, "inspectionAt", _optional_utc(auction.inspection_at))
    _put(block, "inspectionEndsAt", _optional_utc(auction.inspection_ends_at))
    _put(block, "legalAction", auction.legal_action)
    _put(block, "sourceAuctionId", auction.source_auction_id)
    if "contactName" not in block:
        _put(block, "contactName", auction.contact_name)
    if "contactPhone" not in block:
        _put(block, "contactPhone", auction.contact_phone)
    if auction.indicative_market_value is not None:
        block["indicativeMarketValue"] = _money(
            auction.indicative_market_value, auction.currency
        )


def _wire_auction_block(
    auction: AuctionSubmission,
    *,
    observed_at: datetime,
    lenient: bool,
) -> JsonObject:
    if not lenient:
        if auction.reserve_price is None and auction.is_auction_available is not False:
            raise ValueError("reserve_price is required for wire serialization")
        if not auction.bank_name:
            raise ValueError("bank_name is required for wire serialization")
        block: JsonObject = {
            "bankName": auction.bank_name,
            "bankBranch": auction.bank_branch,
            "auctionStartsAt": _auction_starts_at(auction, observed_at),
            "status": _auction_status(auction),
            "emdAmount": (
                _money(auction.emd_amount, auction.currency)
                if auction.emd_amount is not None
                else None
            ),
            "auctionEndsAt": (
                to_utc_z(auction.auction_end_at)
                if auction.auction_end_at is not None
                else None
            ),
            "contactName": auction.contact_name,
            "contactPhone": auction.contact_phone,
        }
        if auction.reserve_price is not None:
            block["reservePrice"] = _money(auction.reserve_price, auction.currency)
        _put_optional_auction_fields(block, auction)
        return block

    block = {}
    _put(block, "bankName", auction.bank_name)
    _put(block, "bankBranch", auction.bank_branch)
    if auction.reserve_price is not None:
        block["reservePrice"] = _money(auction.reserve_price, auction.currency)
    if auction.emd_amount is not None:
        block["emdAmount"] = _money(auction.emd_amount, auction.currency)
    if auction.auction_start_at is not None:
        block["auctionStartsAt"] = to_utc_z(auction.auction_start_at)
        block["status"] = _auction_status(auction)
    if auction.auction_end_at is not None:
        block["auctionEndsAt"] = to_utc_z(auction.auction_end_at)
    _put_optional_auction_fields(block, auction)
    return block


def _wire_stored_asset(storage: StoredAssetRef) -> JsonObject:
    return {
        "originalFilename": storage.original_filename,
        "mimeType": storage.mime_type,
        "checksumSha256": storage.checksum_sha256,
        "storageBucket": storage.storage_bucket,
        "storageKey": storage.storage_key,
        "byteSize": storage.byte_size,
    }


def _wire_documents(documents: list[DocumentRef]) -> list[JsonObject]:
    wire: list[JsonObject] = []
    for document in documents:
        if document.storage is not None:
            entry: JsonObject = {
                "documentType": document.document_type,
                **_wire_stored_asset(document.storage),
            }
            if document.original_filename:
                entry["originalFilename"] = document.original_filename
        else:
            entry = {
                "documentType": document.document_type,
                "sourceUrl": document.source_url,
            }
            if document.original_filename:
                entry["originalFilename"] = document.original_filename
            if document.mime_type:
                entry["mimeType"] = document.mime_type
        if document.source_references:
            entry["sourceReferences"] = [
                {
                    "subjectScope": reference.subject_scope,
                    "sourceDocumentId": reference.source_document_id,
                    "sourceUrl": reference.source_url,
                    **({"sourceAuctionId": reference.source_auction_id} if reference.source_auction_id else {}),
                }
                for reference in document.source_references
            ]
        if document.is_primary is not None:
            entry["isPrimary"] = document.is_primary
        wire.append(entry)
    return wire


def _wire_property_block(auction: AuctionSubmission, *, lenient: bool) -> JsonObject:
    prop = auction.property
    block: JsonObject = {
        "address": _wire_address(prop.address, lenient=lenient),
    }
    _put(block, "propertyType", _wire_property_type(prop.property_type))
    _put(block, "title", prop.title)
    _put(block, "description", prop.description)
    if prop.area_value is not None and prop.area_unit is not None:
        block["area"] = _area(prop.area_value, prop.area_unit)
    _put(block, "subType", prop.sub_type)
    _put(block, "possessionStatus", prop.occupancy_status or auction.possession_status)
    _put(block, "ownershipType", prop.ownership_type)
    _put(block, "titleDeedType", prop.title_deed_type)
    _put(block, "ownerName", prop.owner_name)
    _put(block, "borrowerName", prop.borrower_name)
    _put(block, "borrowerAddress", prop.borrower_address)
    _put(block, "guarantorName", prop.guarantor_name)
    _put(block, "guarantorAddress", prop.guarantor_address)
    _put(block, "builtUpArea", _wire_area_measure(prop.built_up_area))
    _put(block, "carpetArea", _wire_area_measure(prop.carpet_area))
    _put(block, "latitude", prop.latitude)
    _put(block, "longitude", prop.longitude)
    _put(block, "nearestLandmark", prop.nearest_landmark)
    _put(block, "isLoanAvailable", prop.is_loan_available)
    _put(block, "isCorner", prop.is_corner)
    _put(block, "facing", prop.facing)
    _put(block, "furnishing", prop.furnishing)
    _put(block, "floor", prop.floor)
    _put(block, "totalFloors", prop.total_floors)
    _put(block, "unitsOnFloor", prop.units_on_floor)
    _put(block, "rooms", prop.rooms)
    _put(block, "bathrooms", prop.bathrooms)
    _put(block, "carParking", prop.car_parking)
    if prop.amenities:
        block["amenities"] = prop.amenities
    _put(block, "projectName", prop.project_name)
    _put(block, "developerName", prop.developer_name)
    _put(block, "ageOfConstruction", prop.age_of_construction)
    _put(block, "waterAvailability", prop.water_availability)
    _put(block, "electricityStatus", prop.electricity_status)
    _put(block, "highlights", prop.highlights)
    # Contract: currency amount per square foot; omit missing optional values.
    if prop.price_per_sq_feet is not None:
        block["pricePerSqFeet"] = _money(prop.price_per_sq_feet, auction.currency)
    _put(block, "ownershipOfProperty", prop.ownership_of_property)
    _put(block, "symbolicPossessionOn", _calendar_date(prop.symbolic_possession_on))
    _put(block, "physicalPossessionOn", _calendar_date(prop.physical_possession_on))
    return block


def serialize_record(
    auction: AuctionSubmission,
    *,
    observed_at: datetime,
    image_ids: list[str] | None = None,
    lenient: bool = False,
) -> JsonObject:
    if not auction.source_url:
        raise ValueError("source_url is required for wire serialization")

    identity = resolve_listing_identity(auction)

    record: JsonObject = {
        "recordKey": identity.record_key,
        "sourceRecordId": identity.source_record_id,
        "sourcePropertyId": auction.external_property_id,
        "sourceUrl": auction.source_url,
        "observedAt": to_utc_z(observed_at),
        "identity": {
            "strategy": identity.strategy,
            "fallbackFingerprint": identity.fallback_fingerprint,
            "fingerprintVersion": identity.fingerprint_version,
        },
        "hashes": record_hashes(auction, image_ids=image_ids),
        "property": _wire_property_block(auction, lenient=lenient),
        "auction": _wire_auction_block(
            auction,
            observed_at=observed_at,
            lenient=lenient,
        ),
        "documents": _wire_documents(auction.documents),
    }
    _put(record, "assetClass", auction.asset_class)
    if auction.source_snapshot is not None:
        record["sourceSnapshot"] = _wire_stored_asset(auction.source_snapshot)
    return record


def assert_camel_case_keys(value: object, *, path: str = "") -> None:
    if isinstance(value, dict):
        for key, nested in value.items():
            if "_" in key:
                raise AssertionError(f"snake_case key at {path}.{key}")
            assert_camel_case_keys(nested, path=f"{path}.{key}" if path else key)
    elif isinstance(value, list):
        for index, item in enumerate(value):
            assert_camel_case_keys(item, path=f"{path}[{index}]")
