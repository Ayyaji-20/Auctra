from __future__ import annotations

import json
from pathlib import Path

from scrapers.sources.baank_net.asset_kind import (
    RegexAssetKindClassifier,
    get_asset_kind_classifier,
    resolve_property_type_id,
)
from scrapers.sources.baank_net.mapping.record import map_baanknet_item
from ingestion.v1.serializer import serialize_record
from datetime import datetime, timezone

FIXTURES = Path(__file__).resolve().parents[3] / "fixtures" / "baanknet"
OBSERVED_AT = datetime(2026, 9, 10, 12, 0, 0, tzinfo=timezone.utc)


def _source(name: str) -> dict:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def test_type5_vehicle_is_classified():
    decision = RegexAssetKindClassifier().classify(_source("listing_other_vehicle.json"))
    assert decision.kind == "vehicle"
    assert decision.property_type_id == 5


def test_type5_machinery_is_classified():
    decision = RegexAssetKindClassifier().classify(
        _source("listing_other_machinery.json")
    )
    assert decision.kind == "machinery"
    assert decision.property_type_id == 5


def test_type5_land_stays_property():
    decision = RegexAssetKindClassifier().classify(_source("listing_other_land.json"))
    assert decision.kind == "property"
    assert decision.property_type_id == 5


def test_types_1_to_4_skip_keyword_pass():
    listing = {
        "propertyTypeId": 1,
        "propertyType": "Residential",
        "propertyHeading": "MARUTI parking near flat",
        "propertyTitle": "Residential flat with car parking",
    }
    decision = RegexAssetKindClassifier().classify(listing)
    assert decision.kind == "property"
    assert resolve_property_type_id(listing) == 1


def test_machinery_wins_over_vehicle_brand_in_title():
    listing = {
        "propertyTypeId": 5,
        "propertyHeading": "PLANT AND MACHINERY including Tata conveyor line",
    }
    decision = RegexAssetKindClassifier().classify(listing)
    assert decision.kind == "machinery"


def test_factory_returns_regex_classifier():
    assert isinstance(get_asset_kind_classifier(), RegexAssetKindClassifier)


def test_map_vehicle_keeps_baanknet_type_fields():
    outcome = map_baanknet_item(
        _source("listing_other_vehicle.json"),
        allow_incomplete=True,
    )
    assert outcome.auction is not None
    assert outcome.asset_kind == "vehicle"
    assert outcome.auction.property.property_type == "OTHER"
    assert outcome.auction.property.sub_type == "Others"
    wire = serialize_record(outcome.auction, observed_at=OBSERVED_AT, lenient=True)
    assert wire["assetClass"] == "VEHICLE"
    assert wire["property"]["propertyType"] == "OTHER"
    assert wire["property"]["subType"] == "Others"
    assert "assetClassReason" not in wire


def test_map_machinery_keeps_baanknet_subtype():
    outcome = map_baanknet_item(
        _source("listing_other_machinery.json"),
        allow_incomplete=True,
    )
    assert outcome.auction is not None
    assert outcome.asset_kind == "machinery"
    assert outcome.auction.property.sub_type == "Others"
    wire = serialize_record(outcome.auction, observed_at=OBSERVED_AT, lenient=True)
    assert wire["assetClass"] == "MACHINERY"


def test_residential_maps_asset_class_property():
    outcome = map_baanknet_item(
        {
            "propertyDetailId": 1,
            "propertyTypeId": 1,
            "propertyType": "Residential",
            "propertySubType": "Flat",
            "bankName": "Test Bank",
            "cityName": "Bengaluru",
            "stateName": "Karnataka",
            "propertyTitle": "Flat for sale",
            "propertyPrice": 1_000_000,
        },
        allow_incomplete=True,
    )
    assert outcome.auction is not None
    assert outcome.asset_kind == "property"
    wire = serialize_record(outcome.auction, observed_at=OBSERVED_AT, lenient=True)
    assert wire["assetClass"] == "PROPERTY"
