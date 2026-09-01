from __future__ import annotations

import hashlib
import json
from datetime import date, datetime
from typing import Any

from models.auction import AuctionSubmission

from ingestion.v1.constants import HASH_VERSION
from ingestion.v1.formats import decimal_string, to_utc_z_seconds
from ingestion.v1.normalize import normalize_text


def _norm(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, float):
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


def _sha256_canonical(payload: dict[str, Any]) -> str:
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def listing_hash(
    auction: AuctionSubmission,
    *,
    image_ids: list[str] | None = None,
) -> str:
    prop = auction.property
    addr = prop.address
    area_part = ""
    if prop.area_value is not None and prop.area_unit is not None:
        area_part = f"{_norm(prop.area_value)}:{prop.area_unit}"

    payload = {
        "title": _norm_text(prop.title),
        "description": _norm_text(prop.description),
        "propertyType": prop.property_type,
        "line1": _norm_text(addr.line1),
        "city": _norm_text(addr.city),
        "state": _norm_text(addr.state),
        "postalCode": _norm_text(addr.postal_code),
        "area": area_part,
        "possessionStatus": _norm_text(prop.occupancy_status),
        "externalPropertyId": _norm_text(auction.external_property_id),
        "imageIds": sorted(image_ids or []),
    }
    return _sha256_canonical(payload)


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
        "bankName": _norm_text(auction.bank_name),
        "bankBranch": _norm_text(auction.bank_branch),
    }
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
