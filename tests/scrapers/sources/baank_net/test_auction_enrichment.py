from datetime import datetime, timezone
from decimal import Decimal
from unittest.mock import Mock

import pytest

from ingestion.v1.hashes import auction_hash, listing_hash
from ingestion.v1.serializer import serialize_record
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net.auction_enrichment import auction_id_for_property, minutes
from scrapers.sources.baank_net.detail_enrichment import documents_from_auction_detail
from scrapers.sources.baank_net.detail_fetch import fetch_auction_detail_record
from scrapers.sources.baank_net.constants import API_BASE_URL, DETAIL_PATH, PROPERTY_DETAIL_PATH
from scrapers.sources.baank_net.mapping.listing_pipeline import assemble_mapped_record
from scrapers.sources.baank_net.mapping.record import map_baanknet_item
from scrapers.sources.baank_net.source_snapshot import BaankNetSourceSnapshot, build_source_snapshot_bytes
from utils.http_client import HttpResponse


LISTING = {
    "propertyDetailId": 299466, "auctionId": 368955, "bankName": "Example Bank",
    "cityName": "Example City", "stateName": "Kerala", "propertyAddress": "Property address",
}
PROPERTY = {
    "propertyDetailId": 299466, "auctionId": 368955, "isAuctionAvailable": True,
    "isLoanAvailable": False, "carpetArea": "161.23 square meter",
    "auction": {"auctionId": 368955, "reservePrice": 100, "inspectionName": "Old officer"},
}
AUCTION = {
    "auctionId": 368955, "propertyDetailId": 299466,
    "reservePrice": 2500000, "emd": "250000.00000",
    "auctionFrom": "2026-10-26T06:30:00.000Z", "auctionTo": "2026-10-26T07:30:00.000Z",
    "auctionExtendedTo": "2026-10-26T08:00:00.000Z", "emdEnd": "2026-10-26T06:00:00.000Z",
    "incrementPrice": 10000, "incrementPriceExtension": "10000.00000", "extendBy": 10, "extendTime": 10,
    "checkerName": "General officer", "checkerDesignation": "Manager",
    "inspectionName": "Inspection officer", "inspectionMobileNo": "9999999999",
    "carpetAreaSqft": "999", "measurementName": "square feet",
    "address": "Auction copy must not replace property address",
    "auctionDocuments": [{"filename": "notice.pdf", "url": "https://cdn.example.com/auction/1.pdf", "description": "SALE NOTICE"}],
    "propertyMedia": [{"url": "https://cdn.example.com/duplicate.jpg"}],
}


def mapped(detail=None, property_detail=None):
    return map_baanknet_item(
        LISTING, property_detail=PROPERTY if property_detail is None else property_detail,
        auction_detail=detail, allow_incomplete=False,
    ).auction


def test_event_fields_override_without_replacing_property_data():
    auction = mapped(AUCTION)
    assert auction.property.address.line1 == "Property address"
    assert auction.property.carpet_area.value == 161.23
    assert auction.property.carpet_area.unit == "SQM"
    assert auction.property.is_loan_available is False
    wire = serialize_record(auction, observed_at=datetime.now(timezone.utc), lenient=True)
    assert wire["property"]["isLoanAvailable"] is False
    assert wire["auction"]["reservePrice"]["amount"] == "2500000.00"
    assert wire["auction"]["emdAmount"]["amount"] == "250000.00"
    assert wire["auction"]["auctionStartsAt"] == "2026-10-26T06:30:00Z"
    assert wire["auction"]["auctionEndsAt"] == "2026-10-26T08:00:00Z"
    assert wire["auction"]["emdDeadlineAt"] == "2026-10-26T06:00:00Z"
    assert wire["auction"]["generalOfficerName"] == "General officer"
    assert wire["auction"]["contactName"] == "Inspection officer"
    assert wire["auction"]["incrementPrice"] == {"amount": "10000.00", "currency": "INR"}
    assert wire["auction"]["extensionDurationMinutes"] == 10
    assert len(auction.documents) == 1
    assert wire["documents"][0]["sourceReferences"][0]["sourceAuctionId"] == "368955"


@pytest.mark.parametrize("value", [None, False, True])
def test_loan_availability_preserves_unknown_and_boolean(value):
    auction = mapped(property_detail={**PROPERTY, "isLoanAvailable": value})
    assert auction.property.is_loan_available is value
    wire = serialize_record(auction, observed_at=datetime.now(timezone.utc), lenient=True)
    assert wire["property"].get("isLoanAvailable") is value


def test_null_event_values_do_not_resurrect_stale_nested_values():
    auction = mapped({**AUCTION, "inspectionName": None, "emd": None, "extendBy": 0})
    assert auction.contact_name is None
    assert auction.emd_amount is None
    assert auction.extension_duration_minutes == 0


@pytest.mark.parametrize("field,value", [("auctionId", 1), ("propertyDetailId", 1)])
def test_mismatched_event_is_rejected(field, value):
    with pytest.raises(ScrapeError, match="does not match"):
        mapped({**AUCTION, field: value})


@pytest.mark.parametrize("value", [-1, True, "1.5", "NaN", "Infinity", "bad", 2147483648])
def test_invalid_extension_minutes(value):
    with pytest.raises(ScrapeError):
        minutes(value)


def test_pdfs_have_stable_identity_and_media_is_not_duplicated():
    first = {"filename": "same.pdf", "url": "https://cdn.example.com/1.pdf"}
    second = {"filename": "same.pdf", "url": "https://cdn.example.com/2.pdf"}
    before = documents_from_auction_detail({"auctionDocuments": [first, second]}, auction_id="368955")
    after = documents_from_auction_detail({"auctionDocuments": [second, first, first]}, auction_id="368955")
    assert before == after
    assert len(before) == 2
    assert all(document.document_type == "DOCUMENT" for document in before)


def test_hashes_track_the_correct_subject():
    original = mapped(AUCTION)
    changed = mapped({**AUCTION, "incrementPrice": 20000})
    assert listing_hash(original) == listing_hash(changed)
    assert auction_hash(original) != auction_hash(changed)
    changed = mapped({**AUCTION, "auctionDocuments": []})
    assert listing_hash(original) == listing_hash(changed)
    assert auction_hash(original) != auction_hash(changed)
    changed.property.is_loan_available = True
    assert listing_hash(original) != listing_hash(changed)


def test_pipeline_fetches_once_and_snapshots_unavailable_detail():
    scraper = Mock()
    scraper._fetch_property_detail_record.return_value = PROPERTY
    scraper._fetch_detail_record.return_value = None
    scraper._fetch_auction_detail_record.return_value = None
    scraper.source_config.submit_incomplete_records = False
    snapshot = BaankNetSourceSnapshot("299466")
    result = assemble_mapped_record(scraper, LISTING, "299466", snapshot=snapshot)
    scraper._fetch_auction_detail_record.assert_called_once_with("368955", property_detail_id="299466")
    assert result.reserve_price == 100
    assert b'"auctionDetailState":"unavailable"' in build_source_snapshot_bytes(snapshot)


def test_no_auction_skips_the_extra_fetch():
    scraper = Mock()
    scraper._fetch_property_detail_record.return_value = {**PROPERTY, "auction": None}
    scraper._fetch_detail_record.return_value = None
    scraper.source_config.submit_incomplete_records = False
    assemble_mapped_record(scraper, LISTING, "299466")
    scraper._fetch_auction_detail_record.assert_not_called()
    assert auction_id_for_property(LISTING, {**PROPERTY, "auction": None}) is None


def test_invalid_date_and_money_are_not_silently_accepted():
    for change in ({"auctionFrom": "bad"}, {"reservePrice": "2500000 INR"}, {"incrementPrice": -1}):
        with pytest.raises(ScrapeError):
            mapped({**AUCTION, **change})
    assert mapped(AUCTION).increment_price == Decimal("10000")


def test_auction_fetch_uses_the_shared_paced_json_path_and_preserves_property_urls():
    fetch = Mock(return_value=HttpResponse(status_code=200, text="", body={"data": AUCTION}))
    assert fetch_auction_detail_record(fetch, "368955", property_detail_id="299466", logger=Mock()) == AUCTION
    assert fetch.call_args.args == ("/auction/detail/368955",)
    assert fetch.call_args.kwargs["pace"] == "detail"
    assert API_BASE_URL + DETAIL_PATH.format(property_detail_id="299466") == "https://baanknet.com/api/v1/property/detail/299466"
    assert API_BASE_URL + PROPERTY_DETAIL_PATH.format(property_detail_id="299466") == "https://baanknet.com/api/v1/property/detail/property/299466"
