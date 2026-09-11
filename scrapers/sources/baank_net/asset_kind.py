"""Classify a BaankNet listing as property, vehicle, or machinery."""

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

# Type IDs 1-4 are real estate; 5 ("Other") is checked against keywords.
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

# Keywords that mark a listing as machinery or vehicle.
_MACHINERY_PHRASES = ("plant and machinery", "plant & machinery", "palnt and machinery", "p&m")
_MACHINERY_WORDS = ("machinery", "equipment")
_VEHICLE_WORDS = (
    "vehicle", "vehicles", "car", "cars", "bike", "bikes", "scooter", "scooters",
    "motorcycle", "motorcycles", "truck", "trucks", "bus", "buses", "tractor", "tractors",
)
_VEHICLE_BRANDS = (
    "maruti", "hyundai", "tata", "mahindra", "honda", "toyota", "ford", "chevrolet",
    "nissan", "renault", "kia", "skoda", "volkswagen", "bmw", "mercedes", "audi",
    "swift", "wagon", "creta", "safari", "jimny", "i20", "alto", "baleno", "dzire",
    "innova", "fortuner",
)

# Listing fields scanned for keywords.
_TEXT_KEYS = ("propertyHeading", "propertyTitle", "specificPropSubType", "propertySubType", "propertyType")


def _compile(*, phrases: tuple[str, ...] = (), words: tuple[str, ...] = ()) -> re.Pattern[str]:
    parts = [re.escape(p) for p in phrases] + [rf"\b{re.escape(w)}\b" for w in words]
    return re.compile("|".join(parts), re.IGNORECASE)


_MACHINERY_PATTERN = _compile(phrases=_MACHINERY_PHRASES, words=_MACHINERY_WORDS)
_VEHICLE_PATTERN = _compile(words=_VEHICLE_WORDS + _VEHICLE_BRANDS)


@dataclass(frozen=True)
class AssetKindDecision:
    kind: AssetKind
    property_type_id: int | None
    reason: str | None = None
    confidence: float | None = None


class AssetKindClassifier(Protocol):
    def classify(self, *sources: dict[str, JsonValue] | None) -> AssetKindDecision: ...


class RegexAssetKindClassifier:
    """Real-estate types stay property; type 5 / unknown are scanned for movable assets."""

    def classify(self, *sources: dict[str, JsonValue] | None) -> AssetKindDecision:
        type_id = resolve_property_type_id(*sources)
        if type_id in REAL_ESTATE_TYPE_IDS:
            return AssetKindDecision(kind="property", property_type_id=type_id)
        kind, reason = classify_asset_text(_text_corpus(*sources))
        return AssetKindDecision(kind=kind, property_type_id=type_id, reason=reason)


def get_asset_kind_classifier() -> AssetKindClassifier:
    return RegexAssetKindClassifier()


def wire_asset_class(kind: AssetKind) -> AssetClassWire:
    return _WIRE_ASSET_CLASS[kind]


def classify_asset_text(text: str) -> tuple[AssetKind, str | None]:
    """Match keywords in listing text. Machinery takes priority over vehicle."""
    machinery = _MACHINERY_PATTERN.search(text)
    if machinery is not None:
        return "machinery", f"keyword:{machinery.group(0).casefold()}"
    vehicle = _VEHICLE_PATTERN.search(text)
    if vehicle is not None:
        return "vehicle", f"keyword:{vehicle.group(0).casefold()}"
    return "property", None


def resolve_property_type_id(*sources: dict[str, JsonValue] | None) -> int | None:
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

    return _type_id_from_label(label_from_value(nested, preferred_keys=("propertyType",)))


def _coerce_type_id(value: JsonValue) -> int | None:
    if isinstance(value, bool) or value is None or value == "":
        return None
    if isinstance(value, int):
        return value if value > 0 else None
    if isinstance(value, float) and value == int(value) and value > 0:
        return int(value)
    if isinstance(value, str) and value.strip().isdigit():
        return int(value.strip())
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
