from __future__ import annotations

import re
from datetime import date, datetime

from models.auction import AuctionSubmission, ImageRef
from utils.datetime_utils import parse_iso_datetime
from utils.json_types import JsonValue

_TYPE_TOKEN_LOCALITIES = frozenset(
    {"RESIDENTIAL", "COMMERCIAL", "INDUSTRIAL", "AGRICULTURAL"}
)
_AREA_UNIT_MAP = {
    "sq feet": "SQFT",
    "square feet": "SQFT",
    "sq ft": "SQFT",
    "sqft": "SQFT",
    "sq.m": "SQM",
    "sq m": "SQM",
    "square meter": "SQM",
    "square metres": "SQM",
    "acre": "ACRE",
    "acres": "ACRE",
    "hectare": "HECTARE",
    "hectares": "HECTARE",
}
_PHOTO_FILE_ID_RE = re.compile(
    r"/Property/Images/.+/(\d+)/(\d+)\.[A-Za-z0-9]+(?:\?.*)?$",
    re.IGNORECASE,
)


def optional_id(value: JsonValue) -> str | None:
    if value is None or value == "":
        return None
    return str(value)


def non_empty_str(value: JsonValue) -> str | None:
    if value is None or value == "":
        return None
    return str(value)


def normalize_name(value: str | None) -> str | None:
    """Light normalization only; do not fabricate missing values."""
    if value is None:
        return None
    return " ".join(value.strip().split())


def as_float(value: JsonValue) -> float | None:
    if value is None or value == "":
        return None
    try:
        return float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None


def parse_datetime(value: JsonValue) -> datetime | date | None:
    return parse_iso_datetime(value)


def map_property_type(item: dict[str, JsonValue]) -> str:
    """
    Derive a PropertyType enum from available evidence.
    If we cannot map confidently, return OTHER.
    """
    raw_type = str(item.get("propertyType") or "")
    raw_subtype = str(item.get("propertySubType") or "")
    raw = f"{raw_type} {raw_subtype}".strip().lower()

    def has(keyword: str) -> bool:
        return keyword.lower() in raw

    if has("apartment") or has("flat"):
        return "RESIDENTIAL_APARTMENT"
    if has("house") or has("villa") or has("bungalow"):
        return "RESIDENTIAL_HOUSE"
    if has("plot") or has("land"):
        return "LAND_PLOT"
    if has("commercial"):
        return "COMMERCIAL"
    if has("industrial"):
        return "INDUSTRIAL"
    if has("agricultural") or has("farm"):
        return "AGRICULTURAL"

    return "OTHER"


def address_line1(item: dict[str, JsonValue]) -> str | None:
    locality = non_empty_str(item.get("locality"))
    if locality is not None and locality.strip().upper() not in _TYPE_TOKEN_LOCALITIES:
        return locality
    return non_empty_str(item.get("propertyTitle"))


def map_area(item: dict[str, JsonValue]) -> tuple[float | None, str | None]:
    raw_area = item.get("area")
    if isinstance(raw_area, (int, float)) and not isinstance(raw_area, bool) and raw_area > 0:
        value = float(raw_area)
    else:
        raw_built = item.get("builtUpArea")
        if (
            isinstance(raw_built, (int, float))
            and not isinstance(raw_built, bool)
            and raw_built > 0
        ):
            value = float(raw_built)
        else:
            return None, None

    unit_key = str(item.get("measurementAbb") or item.get("measurementName") or "")
    unit = _AREA_UNIT_MAP.get(unit_key.strip().lower())
    if unit is None:
        return None, None
    return value, unit


def reserve_price(item: dict[str, JsonValue]) -> float | None:
    primary = as_float(item.get("propertyPrice"))
    corroborating = as_float(item.get("auctionPrice"))
    if primary is not None:
        if corroborating is not None and abs(primary - corroborating) > 0.01:
            return primary
        return primary
    return corroborating


def map_images(
    item: dict[str, JsonValue],
    property_detail_id: str,
) -> list[ImageRef]:
    photos = item.get("photos")
    if not isinstance(photos, list):
        return []

    images: list[ImageRef] = []
    seen_ids: set[str] = set()
    for photo in photos:
        url: str | None = None
        if isinstance(photo, str):
            url = photo
        elif isinstance(photo, dict):
            for key in ("url", "imageUrl", "fileUrl", "path"):
                candidate = photo.get(key)
                if isinstance(candidate, str) and candidate:
                    url = candidate
                    break
        if not url:
            continue
        doc_id = _image_document_id(url, property_detail_id)
        if doc_id is not None and doc_id in seen_ids:
            continue
        if doc_id is not None:
            seen_ids.add(doc_id)
        images.append(ImageRef(url=url, source_document_id=doc_id))

    images.sort(key=lambda image: image.source_document_id or image.url)
    return images


def detail_enrichment_needed(auction: AuctionSubmission) -> bool:
    return (
        auction.bank_branch is None
        or auction.external_property_id is None
        or auction.property.description is None
    )


def apply_detail_enrichment(
    auction: AuctionSubmission,
    detail: dict[str, JsonValue],
) -> AuctionSubmission:
    """Fill only empty optionals; listing evidence always wins."""
    if auction.bank_branch is None:
        auction.bank_branch = normalize_name(non_empty_str(detail.get("branch")))
    if auction.external_property_id is None:
        auction.external_property_id = non_empty_str(detail.get("bankPropertyId"))
    if auction.property.description is None:
        auction.property.description = non_empty_str(detail.get("propertyAddress"))
    return auction


def _image_document_id(url: str, property_detail_id: str) -> str | None:
    match = _PHOTO_FILE_ID_RE.search(url.replace("\\", "/"))
    if match is None:
        return None
    listed_id, file_id = match.group(1), match.group(2)
    if listed_id != property_detail_id:
        return f"{property_detail_id}:{file_id}"
    return f"{listed_id}:{file_id}"
