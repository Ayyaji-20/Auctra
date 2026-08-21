from __future__ import annotations

import hashlib
import json
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from models.auction import AuctionSubmission

from ingestion.v1.constants import HASH_VERSION


def _norm(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, float):
        return format(Decimal(str(value)).quantize(Decimal("0.01")), "f")
    if isinstance(value, (datetime, date)):
        if isinstance(value, datetime):
            utc = value.astimezone().replace(tzinfo=None) if value.tzinfo else value
            return utc.strftime("%Y-%m-%dT%H:%M:%SZ")
        return value.isoformat()
    return str(value)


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
        "title": _norm(prop.title),
        "description": _norm(prop.description),
        "propertyType": prop.property_type,
        "line1": _norm(addr.line1),
        "city": _norm(addr.city),
        "state": _norm(addr.state),
        "postalCode": _norm(addr.postal_code),
        "area": area_part,
        "possessionStatus": _norm(prop.occupancy_status),
        "externalPropertyId": _norm(auction.external_property_id),
        "imageIds": sorted(image_ids or []),
    }
    return _sha256_canonical(payload)


def auction_hash(auction: AuctionSubmission) -> str:
    payload = {
        "reservePrice": _norm(auction.reserve_price),
        "emdAmount": _norm(auction.emd_amount),
        "emdDeadlineAt": _norm(auction.emd_deadline_at),
        "auctionStartAt": _norm(auction.auction_start_at),
        "auctionEndAt": _norm(auction.auction_end_at),
        "inspectionAt": _norm(auction.inspection_at),
        "bankName": _norm(auction.bank_name),
        "bankBranch": _norm(auction.bank_branch),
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
