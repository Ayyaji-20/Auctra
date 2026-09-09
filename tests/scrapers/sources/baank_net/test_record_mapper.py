"""Tests for pure listing-to-submission mapping."""

from __future__ import annotations

import pytest

from scrapers.sources.baank_net.mapping import classify_areas
from scrapers.sources.baank_net.record_mapper import (
    auction_availability_warnings,
    map_baanknet_item,
    map_listing_item,
    resolve_required_fields,
)


def _listing(**overrides) -> dict:
    item = {
        "propertyDetailId": 295100,
        "bankName": "  Union   Bank of India ",
        "cityName": "Bengaluru",
        "stateName": "Karnataka",
        "locality": "Jayanagar",
        "propertyTitle": "3BHK flat",
    }
    item.update(overrides)
    return item


def test_resolve_required_fields_normalizes_whitespace():
    required = resolve_required_fields(_listing())
    assert required.bank_name == "Union Bank of India"
    assert required.missing() == []


def test_resolve_required_fields_reports_each_missing_label():
    required = resolve_required_fields({"propertyDetailId": 1})
    assert required.missing() == ["bankName", "cityName", "stateName", "address line1"]


def test_map_listing_item_rejects_missing_identity():
    outcome = map_listing_item({}, allow_incomplete=True)
    assert outcome.auction is None
    assert outcome.issue is not None
    assert outcome.issue.fields == ["propertyDetailId"]


def test_map_listing_item_rejects_blank_identity():
    outcome = map_listing_item(_listing(propertyDetailId=""), allow_incomplete=True)
    assert outcome.auction is None
    assert outcome.issue is not None
    assert outcome.issue.fields == ["propertyDetailId"]


def test_map_listing_item_maps_required_fields():
    outcome = map_listing_item(_listing(), allow_incomplete=False)
    assert outcome.issue is None
    auction = outcome.auction
    assert auction is not None
    assert auction.source_name == "BAANKNET"
    assert auction.external_id == "295100"
    assert auction.bank_name == "Union Bank of India"
    assert auction.property.address.city == "Bengaluru"
    assert auction.property.address.line1 == "3BHK flat"
    assert auction.property.address.locality == "Jayanagar"
    assert auction.currency == "INR"
    assert auction.source_url.endswith("/property-detail/295100")


def test_map_listing_item_strict_mode_drops_incomplete_record():
    outcome = map_listing_item(
        _listing(bankName=None),
        allow_incomplete=False,
    )
    assert outcome.auction is None
    assert outcome.issue is not None
    assert outcome.issue.fields == ["bankName"]


def test_map_listing_item_lenient_mode_keeps_incomplete_record():
    outcome = map_listing_item(
        _listing(bankName=None),
        allow_incomplete=True,
    )
    assert outcome.auction is not None
    assert outcome.auction.bank_name is None
    assert outcome.issue is not None


@pytest.mark.parametrize(
    ("item", "expected_count"),
    [
        ({"isAuctionAvailable": True, "auctionId": None}, 1),
        ({"isAuctionAvailable": False, "auctionId": 42}, 1),
        ({"isAuctionAvailable": True, "auctionId": 42}, 0),
        ({}, 0),
    ],
)
def test_auction_availability_warnings(item, expected_count):
    assert len(auction_availability_warnings(item, "295100")) == expected_count


def test_classify_areas_prefers_built_up_when_listing_area_is_carpet():
    plot, built, carpet, unit = classify_areas(5.0, 1089.0, None, "SQFT")
    assert plot == 1089.0
    assert built == 1089.0
    assert carpet == 5.0
    assert unit == "SQFT"


def test_classify_areas_treats_zero_as_missing():
    plot, built, carpet, unit = classify_areas(None, 1245.0, None, "SQFT")
    assert plot == 1245.0
    assert built == 1245.0
    assert carpet is None
    assert unit == "SQFT"


def test_map_baanknet_item_property_detail_wins_over_listing():
    listing = _listing(
        bankName="Listing Bank",
        departmentName="LISTING BRANCH",
        locality="Indiranagar",
        propertyTitle="Listing title",
        area=5,
        builtUpArea=0,
        measurementAbb="sq feet",
        npaAmount=6_300_000,
        inspectionName="Should not map",
        inspectionMobileNo="9999999999",
    )
    property_detail = {
        "bankName": "PD Bank",
        "propertyAddress": "PD line1",
        "branch": "PD BRANCH",
        "builtUpArea": 1089,
        "latitude": "12.805252",
        "longitude": "77.677005",
        "rooms": 2,
        "propertyDocuments": [],
        "propertyPhotos": [
            {
                "fileUrl": "https://cdn.example.com/main.jpg",
                "fileId": "1",
                "isMainImage": True,
            }
        ],
    }
    detail = {"branch": "DETAIL BRANCH", "propertyAddress": "Detail line1"}

    outcome = map_baanknet_item(
        listing,
        detail=detail,
        property_detail=property_detail,
        allow_incomplete=False,
    )

    auction = outcome.auction
    assert auction is not None
    assert auction.bank_name == "PD Bank"
    assert auction.bank_branch == "PD BRANCH"
    assert auction.property.address.line1 == "PD line1"
    assert auction.property.address.locality == "Indiranagar"
    assert auction.property.area_value == 1089.0
    assert auction.property.built_up_area is not None
    assert auction.property.built_up_area.value == 1089.0
    assert auction.property.carpet_area is not None
    assert auction.property.carpet_area.value == 5.0
    assert auction.property.latitude == "12.805252"
    assert auction.property.longitude == "77.677005"
    assert auction.property.rooms == 2
    assert auction.indicative_market_value is None
    assert auction.contact_name is None
    assert auction.contact_phone is None
    assert auction.documents[0].is_primary is True
    assert auction.image_document_ids() == ["1"]
