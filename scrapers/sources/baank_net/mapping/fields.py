from __future__ import annotations

import re
from datetime import date, datetime

from models.auction import AreaUnit, ImageRef
from utils.datetime_utils import parse_iso_datetime
from utils.json_types import JsonValue

SourceMaps = tuple[dict[str, JsonValue] | None, ...]

_TYPE_TOKEN_LOCALITIES = frozenset(
    {"RESIDENTIAL", "COMMERCIAL", "INDUSTRIAL", "AGRICULTURAL"}
)
# BaankNet property-detail often nests labels as {"propertySubType": "Plot", ...}.
_NESTED_LABEL_KEYS: tuple[str, ...] = (
    "propertySubType",
    "propertyPossessionType",
    "propertyType",
    "propertyOwnershipType",
    "propertyTitleDeedType",
    "ownerRelationship",
    "typeOfAction",
    "name",
)
_AREA_UNIT_MAP = {
    "sq feet": "SQFT",
    "square feet": "SQFT",
    "sq ft": "SQFT",
    "sqft": "SQFT",
    "sq yard": "SQYARD",
    "sq yards": "SQYARD",
    "square yard": "SQYARD",
    "square yards": "SQYARD",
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
_LEADING_NUMBER_RE = re.compile(r"^\s*(\d+(?:\.\d+)?)")


def optional_id(value: JsonValue) -> str | None:
    if value is None or value == "":
        return None
    if isinstance(value, dict):
        return None
    return str(value)


def label_from_value(
    value: JsonValue,
    *,
    preferred_keys: tuple[str, ...] = (),
) -> str | None:
    """Pull a label from a string or nested BaankNet object (never str(dict))."""
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        return None
    if isinstance(value, str):
        return value
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, dict):
        for key in (*preferred_keys, *_NESTED_LABEL_KEYS):
            if key not in value:
                continue
            nested = label_from_value(
                value[key],
                preferred_keys=preferred_keys,
            )
            if nested is not None:
                return nested
        return None
    return None


def non_empty_str(value: JsonValue) -> str | None:
    """Legacy string coercion. Prefer ``label_from_value`` for wire labels."""
    if isinstance(value, dict):
        return label_from_value(value)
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


def as_int(value: JsonValue) -> int | None:
    number = as_float(value)
    if number is None:
        return None
    if number < 0 or not number.is_integer():
        return None
    return int(number)


_TRUE_LABELS = frozenset({"true", "yes", "y", "1", "corner", "corner plot"})
_FALSE_LABELS = frozenset({"false", "no", "n", "0"})

_OWNERSHIP_TYPE_MAP = {
    "freehold": "Freehold",
    "free hold": "Freehold",
    "cold free": "Freehold",
    "leasehold": "Leasehold",
    "lease hold": "Leasehold",
    "cooperative": "Cooperative",
    "co-operative": "Cooperative",
    "co operative": "Cooperative",
    "power of attorney": "Power of Attorney",
    "poa": "Power of Attorney",
}

_POSSESSION_STATUS_MAP = {
    "physical": "Physical",
    "symbolic": "Symbolic",
    "constructive": "Symbolic",
}

_INDIAN_STATE_MAP = {
    "andhra pradesh": "Andhra Pradesh",
    "ap": "Andhra Pradesh",
    "arunachal pradesh": "Arunachal Pradesh",
    "assam": "Assam",
    "bihar": "Bihar",
    "chhattisgarh": "Chhattisgarh",
    "goa": "Goa",
    "gujarat": "Gujarat",
    "gj": "Gujarat",
    "haryana": "Haryana",
    "hr": "Haryana",
    "himachal pradesh": "Himachal Pradesh",
    "hp": "Himachal Pradesh",
    "jharkhand": "Jharkhand",
    "karnataka": "Karnataka",
    "ka": "Karnataka",
    "kerala": "Kerala",
    "kl": "Kerala",
    "madhya pradesh": "Madhya Pradesh",
    "mp": "Madhya Pradesh",
    "maharashtra": "Maharashtra",
    "mh": "Maharashtra",
    "manipur": "Manipur",
    "meghalaya": "Meghalaya",
    "mizoram": "Mizoram",
    "nagaland": "Nagaland",
    "odisha": "Odisha",
    "orissa": "Odisha",
    "punjab": "Punjab",
    "pb": "Punjab",
    "rajasthan": "Rajasthan",
    "rj": "Rajasthan",
    "sikkim": "Sikkim",
    "tamil nadu": "Tamil Nadu",
    "tn": "Tamil Nadu",
    "telangana": "Telangana",
    "ts": "Telangana",
    "tripura": "Tripura",
    "uttar pradesh": "Uttar Pradesh",
    "up": "Uttar Pradesh",
    "uttarakhand": "Uttarakhand",
    "uk": "Uttarakhand",
    "west bengal": "West Bengal",
    "wb": "West Bengal",
    "delhi": "Delhi",
    "nct of delhi": "Delhi",
    "dl": "Delhi",
    "jammu and kashmir": "Jammu and Kashmir",
    "jk": "Jammu and Kashmir",
    "ladakh": "Ladakh",
    "puducherry": "Puducherry",
    "pondicherry": "Puducherry",
    "chandigarh": "Chandigarh",
    "ch": "Chandigarh",
}


def _lookup_label(value: str | None, mapping: dict[str, str]) -> str | None:
    if value is None:
        return None
    mapped = mapping.get(value.strip().lower())
    return mapped if mapped is not None else value


def map_ownership_type(value: str | None) -> str | None:
    return _lookup_label(value, _OWNERSHIP_TYPE_MAP)


_PROPERTY_FACING_MAP = {
    "N": "N",
    "NORTH": "N",
    "NE": "NE",
    "NORTH EAST": "NE",
    "NORTH EASTERN": "NE",
    "E": "E",
    "EAST": "E",
    "SE": "SE",
    "SOUTH EAST": "SE",
    "SOUTH EASTERN": "SE",
    "S": "S",
    "SOUTH": "S",
    "SW": "SW",
    "SOUTH WEST": "SW",
    "SOUTH WESTERN": "SW",
    "W": "W",
    "WEST": "W",
    "NW": "NW",
    "NORTH WEST": "NW",
    "NORTH WESTERN": "NW",
}


def map_property_facing(value: str | None) -> str | None:
    if value is None:
        return None
    normalized = " ".join(value.upper().replace("-", " ").split())
    if normalized.endswith(" FACING"):
        normalized = normalized[:-7]
    return _PROPERTY_FACING_MAP.get(normalized)


def map_possession_status(value: str | None) -> str | None:
    return _lookup_label(value, _POSSESSION_STATUS_MAP)


def map_indian_state(value: str | None) -> str | None:
    return _lookup_label(value, _INDIAN_STATE_MAP)


def as_bool(value: JsonValue) -> bool | None:
    if isinstance(value, bool):
        return value
    text = label_from_value(value)
    if text is None:
        return None
    key = text.strip().lower()
    if key in _TRUE_LABELS:
        return True
    if key in _FALSE_LABELS:
        return False
    return None


def parse_datetime(value: JsonValue) -> datetime | date | None:
    return parse_iso_datetime(value)


def parse_calendar_date(value: JsonValue) -> date | None:
    parsed = parse_datetime(value)
    if isinstance(parsed, datetime):
        return parsed.date()
    if isinstance(parsed, date):
        return parsed
    raw = non_empty_str(value)
    if raw is None or len(raw) < 10:
        return None
    try:
        return date.fromisoformat(raw[:10])
    except ValueError:
        return None


def _is_missing(value: JsonValue) -> bool:
    return value is None or value == ""


def pick_raw(sources: SourceMaps, *keys: str) -> JsonValue:
    """First non-empty value across sources, then keys. Sources are already ordered."""
    for source in sources:
        if not source:
            continue
        for key in keys:
            if key not in source:
                continue
            value = source[key]
            if not _is_missing(value):
                return value
    return None


def pick_str(sources: SourceMaps, *keys: str) -> str | None:
    raw = pick_raw(sources, *keys)
    return normalize_name(label_from_value(raw, preferred_keys=keys))


def pick_id(sources: SourceMaps, *keys: str) -> str | None:
    return optional_id(pick_raw(sources, *keys))


def pick_positive_float(sources: SourceMaps, *keys: str) -> float | None:
    for source in sources:
        if not source:
            continue
        for key in keys:
            value = parse_area_number(source.get(key))
            if value is not None:
                return value
    return None


def pick_int(sources: SourceMaps, *keys: str) -> int | None:
    return as_int(pick_raw(sources, *keys))


def pick_bool(sources: SourceMaps, *keys: str) -> bool | None:
    return as_bool(pick_raw(sources, *keys))


def pick_datetime(sources: SourceMaps, *keys: str) -> datetime | date | None:
    return parse_datetime(pick_raw(sources, *keys))


def pick_date(sources: SourceMaps, *keys: str) -> date | None:
    return parse_calendar_date(pick_raw(sources, *keys))


def pick_string_list(sources: SourceMaps, *keys: str) -> list[str]:
    raw = pick_raw(sources, *keys)
    if not isinstance(raw, list):
        return []
    values: list[str] = []
    for item in raw:
        text = normalize_name(label_from_value(item, preferred_keys=keys))
        if text is not None:
            values.append(text)
    return values


def pick_coord(sources: SourceMaps, *keys: str) -> str | None:
    raw = pick_raw(sources, *keys)
    text = label_from_value(raw, preferred_keys=keys)
    if text is not None:
        return text
    number = as_float(raw)
    if number is None:
        return None
    return format(number, "f").rstrip("0").rstrip(".") or "0"


def parse_area_number(value: JsonValue) -> float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)) and value > 0:
        return float(value)
    text = non_empty_str(value)
    if text is None:
        return None
    match = _LEADING_NUMBER_RE.match(text.replace(",", ""))
    if match is None:
        return None
    number = float(match.group(1))
    if number <= 0:
        return None
    return number


def map_area_unit(value: JsonValue) -> AreaUnit | None:
    text = non_empty_str(value)
    if text is None:
        return None
    return _AREA_UNIT_MAP.get(text.strip().lower())


def pick_area_unit(sources: SourceMaps) -> AreaUnit | None:
    mapped = map_area_unit(pick_raw(sources, "measurementAbb", "measurementName"))
    if mapped is not None:
        return mapped
    for source in sources:
        if not source:
            continue
        for key in ("area", "builtUpArea", "carpetArea"):
            unit = map_area_unit(source.get(key))
            if unit is not None:
                return unit
            text = non_empty_str(source.get(key))
            if text is None:
                continue
            for token, unit_name in _AREA_UNIT_MAP.items():
                if token in text.lower():
                    return unit_name  # type: ignore[return-value]
    return None


def usable_locality(value: str | None) -> str | None:
    if value is None or value.strip().upper() in _TYPE_TOKEN_LOCALITIES:
        return None
    return value


# Reviewed source IDs from the captured detail fixture and mapper cases.
_REVIEWED_PARENT_TYPES = {1: "residential", 4: "industrial"}
_REVIEWED_SUBTYPES = {(1, 2): "RESIDENTIAL_HOUSE", (4, 12): "INDUSTRIAL"}


def _property_parent_id(item: dict[str, JsonValue]) -> int | None:
    value = item.get("propertyTypeId")
    parent = item.get("propertyType")
    subtype = item.get("propertySubType")
    if value is None and isinstance(parent, dict):
        value = parent.get("propertyTypeId")
    if value is None and isinstance(subtype, dict):
        nested_parent = subtype.get("propertyType")
        if isinstance(nested_parent, dict):
            value = nested_parent.get("propertyTypeId")
    return as_int(value) if not isinstance(value, bool) else None


def _type_families(label: str) -> set[str]:
    words = set(re.findall(r"[a-z]+", label.lower()))
    families = set()
    if words & {"agricultural", "agriculture", "farm", "farmland", "farmhouse"}:
        families.add("agricultural")
    if words & {"industrial", "industry", "factory", "manufacturing"}:
        families.add("industrial")
    if words & {"commercial", "shop", "shops", "office", "retail", "showroom"}:
        families.add("commercial")
    if words & {"residential", "apartment", "flat", "house", "villa", "bungalow"}:
        families.add("residential")
    return families


def map_property_type(item: dict[str, JsonValue]) -> str | None:
    """Reviewed IDs win; parent context constrains subtype and generic land rules."""
    parent_id = _property_parent_id(item)
    subtype_value = item.get("propertySubType")
    subtype_id = item.get("propertySubTypeId")
    if subtype_id is None and isinstance(subtype_value, dict):
        subtype_id = subtype_value.get("propertySubTypeId")
    subtype_id = as_int(subtype_id) if not isinstance(subtype_id, bool) else None
    reviewed = _REVIEWED_SUBTYPES.get((parent_id, subtype_id))
    if reviewed is not None:
        return reviewed

    raw_type = label_from_value(item.get("propertyType"), preferred_keys=("propertyType",)) or ""
    raw_subtype = label_from_value(subtype_value, preferred_keys=("propertySubType",)) or ""
    raw = f"{raw_type} {raw_subtype}".strip().lower()
    if not raw and parent_id not in _REVIEWED_PARENT_TYPES:
        return None

    parent = _REVIEWED_PARENT_TYPES.get(parent_id)
    if parent is None:
        parents = _type_families(raw_type)
        if len(parents) > 1:
            return "OTHER"
        parent = next(iter(parents), None)
        subtypes = _type_families(raw_subtype)
        if parent is not None and subtypes - {parent}:
            return "OTHER"
    else:
        # A reviewed explicit ID outranks contradictory free-text labels.
        raw = raw_subtype.lower()

    family = parent
    if family is None:
        families = _type_families(raw)
        if len(families) > 1:
            return "OTHER"
        family = next(iter(families), None)
    if family == "agricultural":
        return "AGRICULTURAL"
    if family == "industrial":
        return "INDUSTRIAL"
    if family == "commercial":
        return "COMMERCIAL"
    if family == "residential":
        if any(word in raw for word in ("apartment", "flat")):
            return "RESIDENTIAL_APARTMENT"
        if any(word in raw for word in ("house", "villa", "bungalow")):
            return "RESIDENTIAL_HOUSE"
    # LAND_PLOT already maps to the backend's OTHER; no new wire enum is invented.
    if re.search(r"\b(plot|land)\b", raw):
        return "LAND_PLOT"
    return "OTHER"


def map_property_type_from_sources(sources: SourceMaps) -> str | None:
    candidates = [source for source in sources if source]
    if not candidates:
        return None
    for source in candidates:
        if _property_parent_id(source) in _REVIEWED_PARENT_TYPES:
            return map_property_type(source)
    # Keep a source's parent/subtype pair together, avoiding contradictory merges.
    for source in candidates:
        if source.get("propertyType") is not None or source.get("propertySubType") is not None:
            return map_property_type(source)
    return None


def classify_areas(
    plot: float | None,
    built: float | None,
    carpet: float | None,
    unit: AreaUnit | None,
) -> tuple[float | None, float | None, float | None, AreaUnit | None]:
    """Preserve the source meaning of each field without numeric size inference."""
    return plot, built, carpet, unit


def reserve_price_from_values(
    primary: float | None,
    corroborating: float | None,
) -> float | None:
    if primary is not None:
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


def _image_document_id(url: str, property_detail_id: str) -> str | None:
    match = _PHOTO_FILE_ID_RE.search(url.replace("\\", "/"))
    if match is None:
        return None
    listed_id, file_id = match.group(1), match.group(2)
    if listed_id != property_detail_id:
        return f"{property_detail_id}:{file_id}"
    return f"{listed_id}:{file_id}"
