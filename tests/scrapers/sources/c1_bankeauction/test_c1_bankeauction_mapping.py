from __future__ import annotations

import json
from datetime import date, datetime, timezone
from pathlib import Path

import jsonschema
import pytest

from ingestion.v1.identity import resolve_listing_identity
from ingestion.v1.paths import api_contracts_root
from ingestion.v1.serializer import serialize_record
from models.auction import AuctionSubmission
from scrapers.sources.c1_bankeauction.detail import parse_detail_page
from scrapers.sources.c1_bankeauction.listing import ListingRow, parse_listing_response
from scrapers.sources.c1_bankeauction.mapping import (
    MappingIssue,
    map_asset_class,
    map_c1_auction,
    map_property_type,
    parse_ist_datetime,
    parse_listing_date,
    parse_rupees,
)
from scrapers.sources.c1_bankeauction.urls import canonical_detail_url

FIXTURES = Path(__file__).resolve().parents[3] / "fixtures" / "c1_bankeauction"
OBSERVED_AT = datetime(2026, 10, 16, 8, 0, tzinfo=timezone.utc)


def _row(event_id: str) -> ListingRow:
    page = parse_listing_response((FIXTURES / "listing_page.json").read_text(encoding="utf-8"))
    return next(row for row in page.rows if row.event_id == event_id)


def _map(event_id: str, detail_file: str) -> AuctionSubmission | MappingIssue:
    row = _row(event_id)
    detail = parse_detail_page((FIXTURES / detail_file).read_text(encoding="utf-8"))
    url = canonical_detail_url(row.category, row.sub_category, row.city, row.product_id)
    return map_c1_auction(row, detail, source_url=url)


def test_parse_rupees():
    assert parse_rupees("4184460.00") == 4184460.0
    assert parse_rupees("41,84,460.00") == 4184460.0
    assert parse_rupees("0.00") is None
    assert parse_rupees("--") is None
    assert parse_rupees(None) is None


def test_parse_ist_datetime_converts_to_utc():
    assert parse_ist_datetime("19 Oct 2026 10:30") == datetime(2026, 10, 19, 5, 0, tzinfo=timezone.utc)
    assert parse_ist_datetime("Not available") is None
    assert parse_ist_datetime("01 Jan 1970 05:30") is None
    assert parse_ist_datetime("garbage") is None


def test_parse_listing_date():
    assert parse_listing_date("16 Oct 2026") == date(2026, 10, 16)
    assert parse_listing_date("") is None


@pytest.mark.parametrize(
    ("sub_category", "expected"),
    [
        ("Commerical", "COMMERCIAL"),
        ("Residential Plot", "LAND_PLOT"),
        ("Residential", "RESIDENTIAL_HOUSE"),
        ("Land", "LAND_PLOT"),
        ("Flat", "RESIDENTIAL_APARTMENT"),
        ("Agricultural land", "AGRICULTURAL"),
        ("Factory Land and Building and Plant and Machinery", "INDUSTRIAL"),
        ("Basement", "OTHER"),
        (None, None),
    ],
)
def test_map_property_type(sub_category, expected):
    assert map_property_type(sub_category) == expected


def test_maps_a_normal_auction():
    auction = _map("241942", "detail_normal.html")
    assert isinstance(auction, AuctionSubmission)

    assert auction.source_name == "c1_bankeauction"
    assert auction.external_id == "241942"
    assert auction.external_property_id == "240756"
    assert auction.source_url == "https://www.bankeauctions.com/immovable-commerical-bhavnagar-240756"
    assert auction.bank_name == "HDB Financial Services Limited"
    assert auction.bank_branch == "HDB Financial Services Limited, Lower Parel, Mumbai - BO"
    assert auction.legal_action == "SARFAESI"
    assert auction.reserve_price == 4184460.0
    assert auction.emd_amount == 418446.0
    assert auction.auction_start_at == datetime(2026, 10, 19, 5, 0, tzinfo=timezone.utc)
    assert auction.auction_end_at == datetime(2026, 10, 19, 10, 30, tzinfo=timezone.utc)
    assert auction.emd_deadline_at == datetime(2026, 10, 16, 10, 30, tzinfo=timezone.utc)
    assert auction.inspection_at is None
    assert auction.asset_class == "PROPERTY"
    assert auction.property.property_type == "COMMERCIAL"
    assert auction.property.address.city == "Bhavnagar"
    assert auction.property.borrower_name == "SAMPLE BORROWER"


def test_nit_is_a_reference_only():
    auction = _map("241942", "detail_normal.html")
    assert isinstance(auction, AuctionSubmission)
    [notice] = auction.documents
    assert notice.document_type == "NOTICE"
    assert notice.source_url.endswith("/public/uploads/event_auction/ce03b0e584a219c1b534ca856f169d19.zip")
    assert notice.storage is None


def test_multi_lot_event_is_one_record_with_its_lines_kept():
    auction = _map("241347", "detail_multi_lot.html")
    assert isinstance(auction, AuctionSubmission)
    description = auction.property.description or ""
    assert description.count("\n") > 40
    assert "Lot No. 45" in description


def test_detail_for_another_event_is_rejected():
    issue = _map("241942", "detail_multi_lot.html")
    assert isinstance(issue, MappingIssue)
    assert "241347" in issue.reason


def test_not_found_detail_is_rejected():
    issue = _map("241942", "detail_not_found.html")
    assert isinstance(issue, MappingIssue)


def test_record_key_is_namespaced_and_stable():
    first = _map("241942", "detail_normal.html")
    second = _map("241942", "detail_normal.html")
    assert isinstance(first, AuctionSubmission) and isinstance(second, AuctionSubmission)
    assert resolve_listing_identity(first).record_key == "C1BANKEAUCTION:241942"
    assert serialize_record(first, observed_at=OBSERVED_AT, lenient=True) == serialize_record(
        second, observed_at=OBSERVED_AT, lenient=True
    )


def test_wire_record_validates_against_the_contract():
    root = api_contracts_root()
    schema_path = root / "schemas" / "record.json"
    if not schema_path.is_file():
        pytest.skip("API contracts not available; set AUCTRA_API_CONTRACTS")
    schema = json.loads(schema_path.read_text(encoding="utf-8"))

    for event_id, detail in (("241942", "detail_normal.html"), ("241347", "detail_multi_lot.html")):
        auction = _map(event_id, detail)
        assert isinstance(auction, AuctionSubmission)
        wire = serialize_record(auction, observed_at=OBSERVED_AT, lenient=True)
        errors = list(jsonschema.Draft202012Validator(schema).iter_errors(wire))
        assert not errors, [f"{e.json_path}: {e.message}" for e in errors]


def test_blank_detail_page_for_an_unknown_product_is_rejected():
    detail = parse_detail_page(
        (FIXTURES / "detail_property_not_found.html").read_text(encoding="utf-8")
    )
    assert detail.event_id is None
    assert parse_ist_datetime(detail.fields["Auction Start Date and Time"]) is None
    issue = map_c1_auction(_row("241942"), detail, source_url="https://example.test")
    assert isinstance(issue, MappingIssue)


def test_vehicle_listings_are_kept_as_vehicle():
    page = parse_listing_response(
        (FIXTURES / "listing_wide_page1.json").read_text(encoding="utf-8")
    )
    vehicle = next(row for row in page.rows if row.category == "Movable")
    detail = parse_detail_page(
        (FIXTURES / "detail_normal.html").read_text(encoding="utf-8").replace(
            "241942", vehicle.event_id
        )
    )
    auction = map_c1_auction(vehicle, detail, source_url="https://example.test")
    assert isinstance(auction, AuctionSubmission)
    assert auction.asset_class == "VEHICLE"
    assert auction.property.sub_type == "Vehicle"


@pytest.mark.parametrize(
    ("category", "sub_category", "expected"),
    [
        ("Immovable", "Land", "PROPERTY"),
        ("Immovable and Movable", "Factory Land and Building and Plant and Machinery", "PROPERTY"),
        ("Movable", "Vehicle", "VEHICLE"),
        ("Movable", "Plant and Machinery", "MACHINERY"),
        (None, "Land", None),
    ],
)
def test_map_asset_class(category, sub_category, expected):
    assert map_asset_class(category, sub_category) == expected


def test_long_borrower_name_is_clamped_to_500():
    detail = parse_detail_page(
        (FIXTURES / "detail_normal.html").read_text(encoding="utf-8").replace(
            "SAMPLE BORROWER", "B" * 700
        )
    )
    auction = map_c1_auction(_row("241942"), detail, source_url="https://example.test")
    assert isinstance(auction, AuctionSubmission)
    assert len(auction.property.borrower_name or "") == 500
