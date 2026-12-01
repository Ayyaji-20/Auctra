"""Tests for pure listing-to-submission mapping."""

from __future__ import annotations

from datetime import datetime, timezone

import pytest

from ingestion.v1.serializer import serialize_record
from scrapers.sources.baank_net.mapping import (
    label_from_value,
    map_property_type,
)
from scrapers.sources.baank_net.mapping.fields import map_property_type_from_sources
from scrapers.sources.baank_net.mapping.record import (
    auction_availability_warnings,
    map_baanknet_item,
    resolve_required_fields,
)
from scrapers.sources.baank_net.urls import source_detail_url
from tests.scrapers.sources.baank_net.helpers import load_fixture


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


def test_map_baanknet_item_rejects_missing_identity():
    outcome = map_baanknet_item({}, allow_incomplete=True)
    assert outcome.auction is None
    assert outcome.issue is not None
    assert outcome.issue.fields == ["propertyDetailId"]


def test_map_baanknet_item_rejects_blank_identity():
    outcome = map_baanknet_item(_listing(propertyDetailId=""), allow_incomplete=True)
    assert outcome.auction is None
    assert outcome.issue is not None
    assert outcome.issue.fields == ["propertyDetailId"]


def test_map_baanknet_item_maps_required_fields():
    outcome = map_baanknet_item(_listing(), allow_incomplete=False)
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

    assert auction.source_url == source_detail_url(295100)


def test_map_baanknet_item_strict_mode_drops_incomplete_record():
    outcome = map_baanknet_item(
        _listing(bankName=None),
        allow_incomplete=False,
    )
    assert outcome.auction is None
    assert outcome.issue is not None
    assert outcome.issue.fields == ["bankName"]


def test_map_baanknet_item_lenient_mode_keeps_incomplete_record():
    outcome = map_baanknet_item(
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


def test_description_uses_the_longest_source_text_not_the_short_detail_title():
    listing = _listing(
        propertyHeading="146.91 sq meter Individual House for sale in Hardoi",
        propertyTitle=(
            "All that part and parcel of Property Land/Building admeasuring "
            "area 146.91 Sq. mtr house premises which is part of Gata no 1029, "
            "mohalla Hardevganj, Pargana Bangar, Tehsil Sadar, Distt Hardoi."
        ),
    )
    detail = {
        "propertyTitle": "Individual House for sale in",
        "propertyAddress": (
            "All that part and parcel of Property Land/Building admeasuring "
            "area 146.91 Sq. mtr house premises."
        ),
    }
    property_detail = {
        "propertyHeading": "Individual House for sale in Hardoi",
    }

    outcome = map_baanknet_item(
        listing,
        detail=detail,
        property_detail=property_detail,
        allow_incomplete=False,
    )

    auction = outcome.auction
    assert auction is not None
    assert auction.property.title == "Individual House for sale in Hardoi"
    assert auction.property.description == listing["propertyTitle"]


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
        ownerName="Owner Example",
        borrowerName="Borrower Example",
        borrowerAddress="Borrower address only",
        guarantorName="Guarantor Example",
        guarantorAddress="Guarantor address",
        contactName="Inspection Officer",
        contactPhone="9999999999",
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
    assert auction.property.area_value == 5.0
    assert auction.property.built_up_area.value == 1089.0
    assert auction.property.built_up_area is not None
    assert auction.property.built_up_area.value == 1089.0
    assert auction.property.carpet_area is None
    assert auction.property.latitude == "12.805252"
    assert auction.property.longitude == "77.677005"
    assert auction.property.rooms == 2
    assert auction.indicative_market_value is None
    assert auction.property.owner_name == "Owner Example"
    assert auction.property.borrower_name == "Borrower Example"
    assert auction.property.borrower_address == "Borrower address only"
    assert auction.property.guarantor_name == "Guarantor Example"
    assert auction.property.guarantor_address == "Guarantor address"
    assert auction.contact_name == "Inspection Officer"
    assert auction.contact_phone == "9999999999"
    assert auction.documents[0].is_primary is True
    assert auction.image_document_ids() == ["1"]


def test_label_from_value_unwraps_nested_baanknet_objects():
    assert (
        label_from_value(
            {
                "propertySubType": "Individual House",
                "propertySubTypeId": 2,
                "propertyType": {"propertyType": "Residential", "propertyTypeId": 1},
            },
            preferred_keys=("propertySubType",),
        )
        == "Individual House"
    )
    assert (
        label_from_value({"propertyPossessionType": "Symbolic"})
        == "Symbolic"
    )
    assert label_from_value({"name": "Ludhiana", "State": {"name": "Punjab"}}) == (
        "Ludhiana"
    )
    assert label_from_value({"propertySubTypeId": 2}) is None


def test_map_property_type_returns_none_without_source_evidence():
    assert map_property_type({}) is None
    assert map_property_type({"propertySubTypeId": 2}) is None


@pytest.mark.parametrize(
    ("property_type", "property_subtype", "expected"),
    [
        ("Residential", "Flat", "RESIDENTIAL_APARTMENT"),
        ("Residential", "Individual House", "RESIDENTIAL_HOUSE"),
        ("Residential", "Plot", "LAND_PLOT"),
        ("Industrial", "Industrial Plot", "INDUSTRIAL"),
        ("Industrial", "Industrial Shed", "INDUSTRIAL"),
        ("Commercial", "Shops", "COMMERCIAL"),
        (
            {"propertyType": "Industrial", "propertyTypeId": 4},
            {
                "propertySubType": "Industrial Plot",
                "propertySubTypeId": 12,
                "propertyType": {"propertyType": "Industrial", "propertyTypeId": 4},
            },
            "INDUSTRIAL",
        ),
    ],
)
def test_map_property_type_prefers_industrial_over_plot(
    property_type, property_subtype, expected
):
    assert (
        map_property_type(
            {
                "propertyType": property_type,
                "propertySubType": property_subtype,
            }
        )
        == expected
    )


def test_nested_property_detail_labels_map_to_short_wire_strings():
    listing = _listing(
        propertyType="Residential",
        propertySubType="House",
        propertyPossessionType="Physical",
        districtName="Listing District",
        propertyPrice=6_300_000,
        reservePrice=6_300_000,
    )
    property_detail = load_fixture("property_detail_nested_labels.json")["data"]

    outcome = map_baanknet_item(
        listing,
        detail=None,
        property_detail=property_detail,
        allow_incomplete=False,
    )
    auction = outcome.auction
    assert auction is not None
    assert auction.property.sub_type == "Individual House"
    assert auction.property.occupancy_status == "Symbolic"
    assert auction.possession_status == "Symbolic"
    assert auction.property.address.district == "Ludhiana"
    assert auction.property.address.city == "Ludhiana"
    assert auction.property.address.state == "Punjab"
    assert auction.property.property_type == "RESIDENTIAL_HOUSE"
    assert auction.property.ownership_type == "Freehold"
    assert auction.property.title_deed_type == "Sale Deed"
    assert "{" not in (auction.property.sub_type or "")
    assert len(auction.property.sub_type or "") <= 80

    wire = serialize_record(
        auction,
        observed_at=datetime(2026, 9, 9, tzinfo=timezone.utc),
    )
    assert wire["property"]["subType"] == "Individual House"
    assert wire["property"]["propertyType"] == "RESIDENTIAL"
    assert wire["property"]["possessionStatus"] == "Symbolic"
    assert wire["property"]["address"]["district"] == "Ludhiana"
    assert len(wire["property"]["subType"]) <= 80
    assert "{" not in wire["property"]["subType"]
    assert "{" not in wire["property"]["possessionStatus"]
    assert "{" not in wire["property"]["address"]["district"]


def test_map_baanknet_owner_relationship_to_ownership_of_property():
    listing = _listing(propertyPrice=2_000_000, reservePrice=2_000_000)
    property_detail = {
        "propertyDetailId": 251759,
        "ownerRelationship": {
            "ownerRelationship": "Borrower & Guarantor",
        },
    }
    outcome = map_baanknet_item(
        listing,
        property_detail=property_detail,
        allow_incomplete=False,
    )
    assert outcome.auction is not None
    assert outcome.auction.property.ownership_of_property == "Borrower & Guarantor"

    wire = serialize_record(
        outcome.auction,
        observed_at=datetime(2026, 9, 9, tzinfo=timezone.utc),
    )
    assert wire["property"]["ownershipOfProperty"] == "Borrower & Guarantor"


def test_map_baanknet_officer_name_and_phone_no_fallbacks():
    # officerDesignation (internal bank maker) is ignored and never mapped to contact.
    listing_with_maker = _listing(
        officerDesignation="Dudekula Hussain Basha - Maker - Scale - I - Officer",
        propertyPrice=5_000_000,
        reservePrice=5_000_000,
    )
    outcome = map_baanknet_item(listing_with_maker, allow_incomplete=False)
    assert outcome.auction is not None
    assert outcome.auction.contact_name is None
    assert outcome.auction.contact_phone is None

    wire_null = serialize_record(
        outcome.auction,
        observed_at=datetime(2026, 9, 9, tzinfo=timezone.utc),
    )
    assert wire_null["auction"]["contactName"] is None
    assert wire_null["auction"]["contactPhone"] is None

    # BaankNet auction contact fields inspectionName and inspectionMobileNo are mapped.
    listing_with_inspection = _listing(
        inspectionName="rajesh kumar",
        inspectionMobileNo="9592505484",
        propertyPrice=5_000_000,
        reservePrice=5_000_000,
    )
    outcome_inspection = map_baanknet_item(listing_with_inspection, allow_incomplete=False)
    assert outcome_inspection.auction is not None
    assert outcome_inspection.auction.contact_name == "rajesh kumar"
    assert outcome_inspection.auction.contact_phone == "9592505484"

    # contactName and contactPhone are also mapped.
    listing_with_contacts = _listing(
        contactName="MUKESH KUMAR JHA",
        contactPhone="9671578940",
        propertyPrice=5_000_000,
        reservePrice=5_000_000,
    )
    outcome_contacts = map_baanknet_item(listing_with_contacts, allow_incomplete=False)
    assert outcome_contacts.auction is not None
    assert outcome_contacts.auction.contact_name == "MUKESH KUMAR JHA"
    assert outcome_contacts.auction.contact_phone == "9671578940"

    wire = serialize_record(
        outcome_contacts.auction,
        observed_at=datetime(2026, 9, 9, tzinfo=timezone.utc),
    )
    assert wire["auction"]["contactName"] == "MUKESH KUMAR JHA"
    assert wire["auction"]["contactPhone"] == "9671578940"


def test_map_baanknet_item_clears_auction_when_is_auction_available_false():
    # When property_detail has isAuctionAvailable=False and auction=None,
    # stale auction dates and contact info from listing crawl must be nullified.
    listing = _listing(
        propertyDetailId=251759,
        auctionId=339016,
        auctionStartTime="2026-10-14T05:30:00.000Z",
        auctionEndTime="2026-10-14T11:30:00.000Z",
        emdStartTime="2026-10-01T05:30:00.000Z",
        emdEndTime="2026-10-13T11:30:00.000Z",
        emdAmount=295400,
        contactName="P GOWRI SHANKAR",
        contactPhone="9994376626",
        propertyPrice=2954000,
    )
    property_detail = {
        "propertyDetailId": 251759,
        "isAuctionAvailable": False,
        "auction": None,
        "auctionId": None,
        "propertyPrice": "2954000.00000",
    }
    detail = {
        "officerDesignation": "Dudekula Hussain Basha - Maker - Scale - I - Officer",
    }

    outcome = map_baanknet_item(
        listing,
        detail=detail,
        property_detail=property_detail,
        allow_incomplete=False,
    )
    auction = outcome.auction
    assert auction is not None
    assert auction.is_auction_available is False
    assert auction.source_auction_id is None
    assert auction.source_auction_status is None
    assert auction.auction_start_at is None
    assert auction.auction_end_at is None
    assert auction.emd_deadline_at is None
    assert auction.emd_starts_at is None
    assert auction.emd_amount is None
    assert auction.inspection_at is None
    assert auction.inspection_ends_at is None
    assert auction.contact_name is None
    assert auction.contact_phone is None

    wire = serialize_record(
        auction,
        observed_at=datetime(2026, 10, 14, tzinfo=timezone.utc),
    )
    assert wire["auction"]["status"] == "DRAFT"
    assert wire["auction"]["contactName"] is None
    assert wire["auction"]["contactPhone"] is None
    assert wire["auction"]["auctionEndsAt"] is None


@pytest.mark.parametrize("item,expected", [
    ({"propertySubType": "Agricultural Land"}, "AGRICULTURAL"),
    ({"propertyType": "Agricultural", "propertySubType": "Land"}, "AGRICULTURAL"),
    ({"propertyType": "Residential", "propertySubType": "Plot"}, "LAND_PLOT"),
    ({"propertyType": "Industrial", "propertySubType": "Plot"}, "INDUSTRIAL"),
    ({"propertyType": "Commercial", "propertySubType": "Land"}, "COMMERCIAL"),
    ({"propertyType": "Commercial", "propertySubType": "Flat"}, "OTHER"),
    ({"propertyType": "Residential", "propertySubType": "Agricultural Land"}, "OTHER"),
    ({"propertyTypeId": 4, "propertyType": "Residential", "propertySubType": "Plot"}, "INDUSTRIAL"),
    ({"propertyTypeId": 1, "propertySubTypeId": 2, "propertySubType": "Industrial Plot"}, "RESIDENTIAL_HOUSE"),
    ({"propertyType": "Unsupported spacecraft"}, "OTHER"),
    ({"propertyTypeId": 999}, None),
    ({}, None),
])
def test_specific_property_classification_and_conflicts(item, expected):
    assert map_property_type(item) == expected


def test_type_from_sources_preserves_parent_subtype_context():
    assert map_property_type_from_sources((
        {"propertyType": "Commercial"},
        {"propertyType": "Residential", "propertySubType": "Flat"},
    )) == "COMMERCIAL"
    assert map_property_type_from_sources((
        {"propertyType": "Residential", "propertySubType": "Flat"},
        {"propertyTypeId": 4, "propertySubType": "Plot"},
    )) == "INDUSTRIAL"


def test_reserve_price_never_falls_back_to_property_price():
    outcome = map_baanknet_item(_listing(propertyPrice=6_000_000), allow_incomplete=True)
    assert outcome.auction is not None
    assert outcome.auction.reserve_price is None
    assert outcome.auction.indicative_market_value == 6_000_000.0
    wire = serialize_record(
        outcome.auction, observed_at=datetime(2026, 9, 9, tzinfo=timezone.utc), lenient=True
    )
    assert "reservePrice" not in wire["auction"]


def test_reserve_price_prefers_reserve_then_auction_price():
    both = map_baanknet_item(
        _listing(propertyPrice=9_000_000, reservePrice=4_000_000, auctionPrice=4_500_000),
        allow_incomplete=True,
    )
    auction_only = map_baanknet_item(
        _listing(propertyPrice=9_000_000, auctionPrice=4_500_000), allow_incomplete=True
    )
    assert both.auction is not None and both.auction.reserve_price == 4_000_000.0
    assert auction_only.auction is not None and auction_only.auction.reserve_price == 4_500_000.0


def test_strict_serialization_requires_reserve_only_for_active_auctions():
    active = map_baanknet_item(_listing(propertyPrice=6_000_000), allow_incomplete=False)
    assert active.auction is not None
    with pytest.raises(ValueError, match="reserve_price"):
        serialize_record(active.auction, observed_at=datetime(2026, 9, 9, tzinfo=timezone.utc))

    active.auction.is_auction_available = False
    wire = serialize_record(active.auction, observed_at=datetime(2026, 9, 9, tzinfo=timezone.utc))
    assert "reservePrice" not in wire["auction"]
