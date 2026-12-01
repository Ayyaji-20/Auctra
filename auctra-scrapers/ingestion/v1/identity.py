from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from typing import Literal

from models.auction import AuctionSubmission

from ingestion.v1.constants import FINGERPRINT_VERSION
from ingestion.v1.formats import decimal_string
from ingestion.v1.normalize import normalize_text
from utils.json_types import JsonObject

IdentityStrategy = Literal["SOURCE_ID", "FINGERPRINT"]


@dataclass(frozen=True)
class ListingIdentity:
    strategy: IdentityStrategy
    record_key: str
    source_record_id: str | None
    fallback_fingerprint: str | None
    fingerprint_version: str | None
    ambiguous: bool


def normalize_source_name(source_name: str) -> str:
    return source_name.replace("_", "").upper()


def normalize_identity_text(value: str | None) -> str:
    return normalize_text(value)


def namespaced_source_id(source_name: str, external_id: str) -> str:
    return f"{normalize_source_name(source_name)}:{external_id}"


def _norm(value: object) -> str:
    if value is None:
        return ""
    if isinstance(value, float):
        return decimal_string(value)
    return str(value)


def _sha256_canonical(payload: JsonObject) -> str:
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


#When the source does not have a stable id, we build a physical identity that does not change
def _fallback_payload(auction: AuctionSubmission) -> dict[str, str]:
    prop = auction.property
    addr = prop.address
    area_part = ""
    if prop.area_value is not None and prop.area_unit is not None:
        area_part = f"{_norm(prop.area_value)}:{prop.area_unit}"

    return {
        "line1": normalize_identity_text(addr.line1),
        "propertyType": _norm(prop.property_type),
        "area": area_part,
        "city": normalize_identity_text(addr.city),
        "postalCode": normalize_identity_text(addr.postal_code),
    }

#Evaluates whether the address information is specific enough to avoid identity collisions.
def _is_ambiguous_fallback(auction: AuctionSubmission) -> bool:
    prop = auction.property
    addr = prop.address
    has_line1 = bool(normalize_identity_text(addr.line1))
    has_city = bool(normalize_identity_text(addr.city))
    has_state = bool(normalize_identity_text(addr.state))
    has_type = (
        prop.property_type is not None and prop.property_type != "OTHER"
    )
    has_area = prop.area_value is not None and prop.area_unit is not None
    return not (has_line1 and has_city and has_state and (has_type or has_area))


def fallback_fingerprint_v1(auction: AuctionSubmission) -> str:
    return _sha256_canonical(_fallback_payload(auction))

#Resolved the identity based on if Source Id is present or not
def resolve_listing_identity(auction: AuctionSubmission) -> ListingIdentity:
    external_id = (auction.external_id or "").strip()
    if external_id:
        record_key = namespaced_source_id(auction.source_name, external_id)
        return ListingIdentity(
            strategy="SOURCE_ID",
            record_key=record_key,
            source_record_id=external_id,
            fallback_fingerprint=None,
            fingerprint_version=None,
            ambiguous=False,
        )

    source = normalize_source_name(auction.source_name)
    digest = fallback_fingerprint_v1(auction)
    return ListingIdentity(
        strategy="FINGERPRINT",
        record_key=f"{source}:fp:{digest}",
        source_record_id=None,
        fallback_fingerprint=digest,
        fingerprint_version=FINGERPRINT_VERSION,
        ambiguous=_is_ambiguous_fallback(auction),
    )
