"""BaankNet asset-kind classification (property / vehicle / machinery).

Regex implementation today; swap via ``get_asset_kind_classifier()`` for AI later.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal, Protocol

from models.auction import AssetClassWire
from scrapers.sources.baank_net.mapping import label_from_value
from utils.json_types import JsonValue

AssetKind = Literal["property", "vehicle", "machinery"]

_WIRE_ASSET_CLASS: dict[AssetKind, AssetClassWire] = {
    "property": "PROPERTY",
    "vehicle": "VEHICLE",
    "machinery": "MACHINERY",
}

REAL_ESTATE_TYPE_IDS: frozenset[int] = frozenset({1, 2, 3, 4})
OTHER_PROPERTY_TYPE_ID: int = 5

_LABEL_TO_TYPE_ID: dict[str, int] = {
    "residential": 1,
    "commercial": 2,
    "agriculture": 3,
    "agricultural": 3,
    "industrial": 4,
    "other": OTHER_PROPERTY_TYPE_ID,
    "others": OTHER_PROPERTY_TYPE_ID,
}

_MACHINERY_PHRASES: tuple[str, ...] = (
    "plant and machinery",
    "plant & machinery",
    "palnt and machinery",
    "p&m",
)

_MACHINERY_WORDS: tuple[str, ...] = (
    "machinery",
    "equipment",
)

_VEHICLE_WORDS: tuple[str, ...] = (
    "vehicle",
    "vehicles",
    "car",
    "cars",
    "bike",
    "bikes",
    "scooter",
    "scooters",
    "motorcycle",
    "motorcycles",
    "truck",
    "trucks",
    "bus",
    "buses",
    "tractor",
    "tractors",
)

_VEHICLE_BRANDS: tuple[str, ...] = (
    "maruti",
    "hyundai",
    "tata",
    "mahindra",
    "honda",
    "toyota",
    "ford",
    "chevrolet",
    "nissan",
    "renault",
    "kia",
    "skoda",
    "volkswagen",
    "bmw",
    "mercedes",
    "audi",
    "swift",
    "wagon",
    "creta",
    "safari",
    "jimny",
    "i20",
    "alto",
    "baleno",
    "dzire",
    "innova",
    "fortuner",
)

_TEXT_KEYS: tuple[str, ...] = (
    "propertyHeading",
    "propertyTitle",
    "specificPropSubType",
    "propertySubType",
    "propertyType",
)

_MACHINERY_PATTERN = re.compile(
    "|".join(
        [re.escape(phrase) for phrase in _MACHINERY_PHRASES]
        + [rf"\b{re.escape(word)}\b" for word in _MACHINERY_WORDS]
    ),
    re.IGNORECASE,
)

_VEHICLE_PATTERN = re.compile(
    "|".join(
        [rf"\b{re.escape(word)}\b" for word in _VEHICLE_WORDS + _VEHICLE_BRANDS]
    ),
    re.IGNORECASE,
)


@dataclass(frozen=True)
class AssetKindDecision:
    kind: AssetKind
    property_type_id: int | None
    reason: str | None = None
    confidence: float | None = None


class AssetKindClassifier(Protocol):
    def classify(self, *sources: dict[str, JsonValue] | None) -> AssetKindDecision: ...


class RegexAssetKindClassifier:
    """Keyword classifier for BaankNet type 5 / unknown listings."""

    def classify(self, *sources: dict[str, JsonValue] | None) -> AssetKindDecision:
        type_id = resolve_property_type_id(*sources)
        if type_id in REAL_ESTATE_TYPE_IDS:
            return AssetKindDecision(kind="property", property_type_id=type_id)

        haystack = _text_corpus(*sources)
        machinery = _MACHINERY_PATTERN.search(haystack)
        if machinery is not None:
            return AssetKindDecision(
                kind="machinery",
                property_type_id=type_id,
                reason=f"keyword:{machinery.group(0).casefold()}",
            )

        vehicle = _VEHICLE_PATTERN.search(haystack)
        if vehicle is not None:
            return AssetKindDecision(
                kind="vehicle",
                property_type_id=type_id,
                reason=f"keyword:{vehicle.group(0).casefold()}",
            )

        return AssetKindDecision(kind="property", property_type_id=type_id)


def get_asset_kind_classifier() -> AssetKindClassifier:
    return RegexAssetKindClassifier()


def wire_asset_class(kind: AssetKind) -> AssetClassWire:
    return _WIRE_ASSET_CLASS[kind]


def resolve_property_type_id(
    *sources: dict[str, JsonValue] | None,
) -> int | None:
    for source in sources:
        if not source:
            continue
        type_id = _type_id_from_record(source)
        if type_id is not None:
            return type_id
    return None


def _type_id_from_record(source: dict[str, JsonValue]) -> int | None:
    parsed = _coerce_type_id(source.get("propertyTypeId"))
    if parsed is not None:
        return parsed

    nested = source.get("propertyType")
    if isinstance(nested, dict):
        nested_id = _coerce_type_id(nested.get("propertyTypeId"))
        if nested_id is not None:
            return nested_id
        return _type_id_from_label(
            label_from_value(nested, preferred_keys=("propertyType", "name"))
        )

    return _type_id_from_label(
        label_from_value(nested, preferred_keys=("propertyType",))
    )


def _coerce_type_id(value: JsonValue) -> int | None:
    if isinstance(value, bool) or value is None or value == "":
        return None
    if isinstance(value, int):
        return value if value > 0 else None
    if isinstance(value, float) and value == int(value) and value > 0:
        return int(value)
    if isinstance(value, str):
        cleaned = value.strip()
        if cleaned.isdigit():
            return int(cleaned)
    return None


def _type_id_from_label(label: str | None) -> int | None:
    if label is None:
        return None
    return _LABEL_TO_TYPE_ID.get(label.strip().casefold())


def _text_corpus(*sources: dict[str, JsonValue] | None) -> str:
    parts: list[str] = []
    for source in sources:
        if not source:
            continue
        for key in _TEXT_KEYS:
            if key not in source:
                continue
            label = label_from_value(
                source[key],
                preferred_keys=(key, "propertySubType", "propertyType", "name"),
            )
            if label:
                parts.append(label)
    return " ".join(parts)
