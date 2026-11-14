from __future__ import annotations

import hashlib
import json
from datetime import date, datetime
from decimal import Decimal

from ingestion.v1.constants import HASH_VERSION
from ingestion.v1.formats import decimal_string, to_utc_z_seconds
from ingestion.v1.normalize import normalize_text
from models.auction import AuctionSubmission, DocumentRef
from utils.json_types import JsonObject


def _norm(value: object) -> str:
    if value is None:
        return ""
    if isinstance(value, (float, Decimal)):
        return decimal_string(value)
    if isinstance(value, datetime):
        return to_utc_z_seconds(value)
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


def _norm_text(value: str | None) -> str:
    return normalize_text(value)


def _sha256_canonical(payload: JsonObject) -> str:
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def _document_fingerprint(document: DocumentRef) -> str:
    doc_type = _norm(document.document_type).upper()
    if document.storage is not None and document.storage.checksum_sha256:
        return f"{doc_type}:{document.storage.checksum_sha256}"
    if document.source_document_id:
        return f"{doc_type}:id:{_norm(document.source_document_id)}"
    return f"{doc_type}:url:{_norm_text(document.source_url)}"


def _document_fingerprints(documents: list[DocumentRef]) -> list[str]:
    return sorted(_document_fingerprint(document) for document in documents)

# Filters documents by scope ("PROPERTY" or "AUCTION")
def _scoped_documents(auction: AuctionSubmission, scope: str) -> list[DocumentRef]:
    return [document for document in auction.documents if (
        any(reference.subject_scope == scope for reference in document.source_references)
        or (not document.source_references and scope == "PROPERTY")
    )]

# Sorts the ammenties in Alphabetical order
def _sorted_amenities(amenities: list[str]) -> list[str]:
    return sorted(_norm_text(item) for item in amenities)

# To Generate Lisitng hash
def listing_hash(
    auction: AuctionSubmission,
    *,
    image_ids: list[str] | None = None,
) -> str:
    prop = auction.property
    addr = prop.address
    currency = auction.currency or "INR"
    area_part = ""
    if prop.area_value is not None and prop.area_unit is not None:
        area_part = f"{_norm(prop.area_value)}:{prop.area_unit}"
    built_part = ""
    if prop.built_up_area is not None:
        built_part = f"{_norm(prop.built_up_area.value)}:{prop.built_up_area.unit}"
    carpet_part = ""
    if prop.carpet_area is not None:
        carpet_part = f"{_norm(prop.carpet_area.value)}:{prop.carpet_area.unit}"
    price_per_sq_feet_part = ""
    if prop.price_per_sq_feet is not None:
        price_per_sq_feet_part = f"{decimal_string(prop.price_per_sq_feet)}:{currency}"
    indicative_market_value_part = ""
    if auction.indicative_market_value is not None:
        indicative_market_value_part = (
            f"{decimal_string(auction.indicative_market_value)}:{currency}"
        )

    payload = {
        "title": _norm_text(prop.title),
        "description": _norm_text(prop.description),
        "propertyType": _norm(prop.property_type),
        "subType": _norm_text(prop.sub_type),
        "line1": _norm_text(addr.line1),
        "locality": _norm_text(addr.locality),
        "district": _norm_text(addr.district),
        "city": _norm_text(addr.city),
        "state": _norm_text(addr.state),
        "postalCode": _norm_text(addr.postal_code),
        "area": area_part,
        "builtUpArea": built_part,
        "carpetArea": carpet_part,
        "possessionStatus": _norm_text(prop.occupancy_status),
        "externalPropertyId": _norm_text(auction.external_property_id),
        "imageIds": sorted(image_ids or []),
        "ownershipType": _norm_text(prop.ownership_type),
        "ownershipOfProperty": _norm_text(prop.ownership_of_property),
        "titleDeedType": _norm_text(prop.title_deed_type),
        "ownerName": _norm_text(prop.owner_name),
        "borrowerName": _norm_text(prop.borrower_name),
        "borrowerAddress": _norm_text(prop.borrower_address),
        "guarantorName": _norm_text(prop.guarantor_name),
        "guarantorAddress": _norm_text(prop.guarantor_address),
        "latitude": _norm_text(prop.latitude),
        "longitude": _norm_text(prop.longitude),
        "nearestLandmark": _norm_text(prop.nearest_landmark),
        "isCorner": _norm(prop.is_corner),
        "facing": _norm_text(prop.facing),
        "furnishing": _norm_text(prop.furnishing),
        "floor": _norm_text(prop.floor),
        "totalFloors": _norm_text(prop.total_floors),
        "unitsOnFloor": _norm(prop.units_on_floor),
        "rooms": _norm(prop.rooms),
        "bathrooms": _norm(prop.bathrooms),
        "carParking": _norm(prop.car_parking),
        "amenities": _sorted_amenities(prop.amenities),
        "projectName": _norm_text(prop.project_name),
        "developerName": _norm_text(prop.developer_name),
        "ageOfConstruction": _norm(prop.age_of_construction),
        "waterAvailability": _norm_text(prop.water_availability),
        "electricityStatus": _norm_text(prop.electricity_status),
        "highlights": _norm_text(prop.highlights),
        "pricePerSqFeet": price_per_sq_feet_part,
        "indicativeMarketValue": indicative_market_value_part,
        "symbolicPossessionOn": _norm(prop.symbolic_possession_on),
        "physicalPossessionOn": _norm(prop.physical_possession_on),
        "assetClass": _norm(auction.asset_class),
        "documents": _document_fingerprints(_scoped_documents(auction, "PROPERTY")),
    }
    if prop.is_loan_available is not None:
        payload["isLoanAvailable"] = _norm(prop.is_loan_available)
    return _sha256_canonical(payload)


# To Generate Auction hash
def auction_hash(auction: AuctionSubmission) -> str:
    payload = {
        "auctionId": _norm(auction.source_auction_id),
        "auctionStatus": _norm(auction.source_auction_status),
        "isAuctionAvailable": _norm(auction.is_auction_available),
        "reservePrice": _norm(auction.reserve_price),
        "emdAmount": _norm(auction.emd_amount),
        "emdDeadlineAt": _norm(auction.emd_deadline_at),
        "auctionStartAt": _norm(auction.auction_start_at),
        "auctionEndAt": _norm(auction.auction_end_at),
        "inspectionAt": _norm(auction.inspection_at),
        "inspectionEndsAt": _norm(auction.inspection_ends_at),
        "emdStartsAt": _norm(auction.emd_starts_at),
        "bankName": _norm_text(auction.bank_name),
        "bankBranch": _norm_text(auction.bank_branch),
        "bankAddress": _norm_text(auction.bank_address),
        "branchIfsc": _norm_text(auction.branch_ifsc),
        "legalAction": _norm_text(auction.legal_action),
        "contactName": _norm_text(auction.contact_name),
        "contactPhone": _norm_text(auction.contact_phone),
    }
    for key, value in (
        ("generalOfficerName", auction.general_officer_name),
        ("generalOfficerDesignation", auction.general_officer_designation),
        ("incrementPrice", auction.increment_price),
        ("incrementPriceDuringExtension", auction.increment_price_during_extension),
        ("extensionTriggerWindowMinutes", auction.extension_trigger_window_minutes),
        ("extensionDurationMinutes", auction.extension_duration_minutes),
    ):
        if value is not None:
            payload[key] = _norm(value)
    documents = _scoped_documents(auction, "AUCTION")
    if documents:
        payload["documents"] = _document_fingerprints(documents)
    return _sha256_canonical(payload)


def record_hashes(
    auction: AuctionSubmission,
    *,
    image_ids: list[str] | None = None,
) -> dict[str, str]:
    return {
        "listingHash": listing_hash(auction, image_ids=image_ids),
        "auctionHash": auction_hash(auction),
        "hashVersion": HASH_VERSION,
    }
