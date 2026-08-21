from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal, ROUND_HALF_UP
from typing import Any

from models.auction import AuctionSubmission

from ingestion.v1.constants import (
    INTERNAL_TO_WIRE_AREA_UNIT,
    INTERNAL_TO_WIRE_PROPERTY_TYPE,
)
from ingestion.v1.hashes import record_hashes


def _format_money(amount: float | None, currency: str = "INR") -> dict[str, str]:
    if amount is None:
        raise ValueError("reserve price is required for wire serialization")
    quantized = Decimal(str(amount)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    text = format(quantized, "f")
    if "." in text:
        whole, frac = text.split(".", 1)
        text = f"{whole}.{frac[:2].ljust(2, '0')}"
    else:
        text = f"{text}.00"
    return {"amount": text, "currency": currency}


def _format_area(value: float, unit: str) -> dict[str, str]:
    wire_unit = INTERNAL_TO_WIRE_AREA_UNIT.get(unit)
    if wire_unit is None:
        raise ValueError(f"unsupported area unit for wire: {unit}")
    quantized = Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    text = format(quantized, "f")
    if "." in text:
        whole, frac = text.split(".", 1)
        text = f"{whole}.{frac[:2].ljust(2, '0')}"
    else:
        text = f"{text}.00"
    return {"value": text, "unit": wire_unit}


def _to_utc_z(value: datetime | date) -> str:
    if isinstance(value, date) and not isinstance(value, datetime):
        return f"{value.isoformat()}T00:00:00Z"
    dt = value
    if dt.tzinfo is not None:
        from datetime import timezone

        dt = dt.astimezone(timezone.utc).replace(tzinfo=None)
    ms = dt.microsecond // 1000
    if ms:
        return dt.strftime(f"%Y-%m-%dT%H:%M:%S.{ms:03d}Z")
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def _wire_property_type(internal_type: str) -> str:
    return INTERNAL_TO_WIRE_PROPERTY_TYPE.get(internal_type, "OTHER")


def _auction_status(auction: AuctionSubmission) -> str:
    if auction.auction_start_at is not None:
        return "SCHEDULED"
    return "DRAFT"


def _auction_starts_at(auction: AuctionSubmission, observed_at: datetime) -> str:
    if auction.auction_start_at is not None:
        return _to_utc_z(auction.auction_start_at)
    return _to_utc_z(observed_at)


def _optional_field(value: Any) -> Any:
    return value if value is not None else None


def serialize_record(
    auction: AuctionSubmission,
    *,
    observed_at: datetime,
    image_ids: list[str] | None = None,
) -> dict[str, Any]:
    if not auction.source_url:
        raise ValueError("source_url is required for wire serialization")

    prop = auction.property
    addr = prop.address
    record: dict[str, Any] = {
        "recordKey": f"{auction.source_name}:{auction.external_id}",
        "sourceRecordId": auction.external_id,
        "sourcePropertyId": _optional_field(auction.external_property_id),
        "sourceUrl": auction.source_url,
        "observedAt": _to_utc_z(observed_at),
        "identity": {
            "strategy": "SOURCE_ID",
            "fallbackFingerprint": None,
            "fingerprintVersion": None,
        },
        "hashes": record_hashes(auction, image_ids=image_ids),
        "property": {
            "propertyType": _wire_property_type(prop.property_type),
            "title": _optional_field(prop.title),
            "description": _optional_field(prop.description),
            "address": {
                "line1": addr.line1,
                "city": addr.city,
                "state": addr.state,
                "postalCode": _optional_field(addr.postal_code),
                "country": addr.country or "IN",
            },
        },
        "auction": {
            "bankName": auction.bank_name,
            "bankBranch": _optional_field(auction.bank_branch),
            "reservePrice": _format_money(auction.reserve_price, auction.currency),
            "emdAmount": (
                _format_money(auction.emd_amount, auction.currency)
                if auction.emd_amount is not None
                else None
            ),
            "auctionStartsAt": _auction_starts_at(auction, observed_at),
            "auctionEndsAt": (
                _to_utc_z(auction.auction_end_at)
                if auction.auction_end_at is not None
                else None
            ),
            "status": _auction_status(auction),
        },
        "documents": [],
    }

    if prop.area_value is not None and prop.area_unit is not None:
        record["property"]["area"] = _format_area(prop.area_value, prop.area_unit)
    else:
        record["property"]["area"] = None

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
