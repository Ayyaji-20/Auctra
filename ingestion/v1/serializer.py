from __future__ import annotations

from datetime import datetime
from typing import Any

from models.auction import Address, AuctionSubmission, DocumentRef, StoredAssetRef

from ingestion.v1.constants import (
    INTERNAL_TO_WIRE_AREA_UNIT,
    INTERNAL_TO_WIRE_PROPERTY_TYPE,
)
from ingestion.v1.formats import decimal_string, to_utc_z
from ingestion.v1.hashes import record_hashes
from ingestion.v1.identity import resolve_listing_identity


def _money(amount: float, currency: str) -> dict[str, str]:
    return {"amount": decimal_string(amount), "currency": currency}


def _area(value: float, unit: str) -> dict[str, str]:
    wire_unit = INTERNAL_TO_WIRE_AREA_UNIT.get(unit)
    if wire_unit is None:
        raise ValueError(f"unsupported area unit for wire: {unit}")
    return {"value": decimal_string(value), "unit": wire_unit}


def _wire_property_type(internal_type: str) -> str:
    return INTERNAL_TO_WIRE_PROPERTY_TYPE.get(internal_type, "OTHER")


def _auction_status(auction: AuctionSubmission) -> str:
    if auction.auction_start_at is not None:
        return "SCHEDULED"
    return "DRAFT"


def _auction_starts_at(auction: AuctionSubmission, observed_at: datetime) -> str:
    if auction.auction_start_at is not None:
        return to_utc_z(auction.auction_start_at)
    return to_utc_z(observed_at)


def _wire_address(addr: Address, *, lenient: bool) -> dict[str, Any]:
    if not lenient:
        if not addr.line1 or not addr.city or not addr.state:
            raise ValueError(
                "address line1, city, and state are required for wire serialization"
            )
        return {
            "line1": addr.line1,
            "city": addr.city,
            "state": addr.state,
            "postalCode": addr.postal_code,
            "country": addr.country or "IN",
        }

    address: dict[str, Any] = {"country": addr.country or "IN"}
    if addr.line1:
        address["line1"] = addr.line1
    if addr.city:
        address["city"] = addr.city
    if addr.state:
        address["state"] = addr.state
    if addr.postal_code:
        address["postalCode"] = addr.postal_code
    return address


def _wire_auction_block(
    auction: AuctionSubmission,
    *,
    observed_at: datetime,
    lenient: bool,
) -> dict[str, Any]:
    block: dict[str, Any] = {
        "auctionStartsAt": _auction_starts_at(auction, observed_at),
        "status": _auction_status(auction),
    }

    if not lenient:
        if auction.reserve_price is None:
            raise ValueError("reserve_price is required for wire serialization")
        if not auction.bank_name:
            raise ValueError("bank_name is required for wire serialization")
        block.update(
            {
                "bankName": auction.bank_name,
                "bankBranch": auction.bank_branch,
                "reservePrice": _money(auction.reserve_price, auction.currency),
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
            }
        )
        return block

    if auction.bank_name:
        block["bankName"] = auction.bank_name
    if auction.bank_branch:
        block["bankBranch"] = auction.bank_branch
    if auction.reserve_price is not None:
        block["reservePrice"] = _money(auction.reserve_price, auction.currency)
    if auction.emd_amount is not None:
        block["emdAmount"] = _money(auction.emd_amount, auction.currency)
    if auction.auction_end_at is not None:
        block["auctionEndsAt"] = to_utc_z(auction.auction_end_at)
    return block


def _wire_stored_asset(storage: StoredAssetRef) -> dict[str, Any]:
    return {
        "originalFilename": storage.original_filename,
        "mimeType": storage.mime_type,
        "checksumSha256": storage.checksum_sha256,
        "storageBucket": storage.storage_bucket,
        "storageKey": storage.storage_key,
        "byteSize": storage.byte_size,
    }


def _wire_documents(documents: list[DocumentRef]) -> list[dict[str, Any]]:
    wire: list[dict[str, Any]] = []
    for document in documents:
        if document.storage is not None:
            entry: dict[str, Any] = {
                "documentType": document.document_type,
                **_wire_stored_asset(document.storage),
            }
        else:
            entry = {
                "documentType": document.document_type,
                "sourceUrl": document.source_url,
            }
            if document.original_filename:
                entry["originalFilename"] = document.original_filename
            if document.mime_type:
                entry["mimeType"] = document.mime_type
        wire.append(entry)
    return wire


def serialize_record(
    auction: AuctionSubmission,
    *,
    observed_at: datetime,
    image_ids: list[str] | None = None,
    lenient: bool = False,
) -> dict[str, Any]:
    if not auction.source_url:
        raise ValueError("source_url is required for wire serialization")

    prop = auction.property
    identity = resolve_listing_identity(auction)

    record: dict[str, Any] = {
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
        "property": {
            "propertyType": _wire_property_type(prop.property_type),
            "title": prop.title,
            "description": prop.description,
            "address": _wire_address(prop.address, lenient=lenient),
            "area": (
                _area(prop.area_value, prop.area_unit)
                if prop.area_value is not None and prop.area_unit is not None
                else None
            ),
        },
        "auction": _wire_auction_block(
            auction,
            observed_at=observed_at,
            lenient=lenient,
        ),
        "documents": _wire_documents(auction.documents),
    }
    if auction.source_snapshot is not None:
        record["sourceSnapshot"] = _wire_stored_asset(auction.source_snapshot)
    return record


def assert_camel_case_keys(value: Any, *, path: str = "") -> None:
    if isinstance(value, dict):
        for key, nested in value.items():
            if "_" in key:
                raise AssertionError(f"snake_case key at {path}.{key}")
            assert_camel_case_keys(nested, path=f"{path}.{key}" if path else key)
    elif isinstance(value, list):
        for index, item in enumerate(value):
            assert_camel_case_keys(item, path=f"{path}[{index}]")
