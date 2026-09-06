"""Tests for pure listing-to-submission mapping."""

from __future__ import annotations

import pytest

from scrapers.sources.baank_net.record_mapper import (
    auction_availability_warnings,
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


def test_map_listing_item_maps_required_fields():
    outcome = map_listing_item(_listing(), allow_incomplete=False)
    assert outcome.issue is None
    auction = outcome.auction
    assert auction is not None
    assert auction.source_name == "BAANKNET"
    assert auction.external_id == "295100"
    assert auction.bank_name == "Union Bank of India"
    assert auction.property.address.city == "Bengaluru"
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
