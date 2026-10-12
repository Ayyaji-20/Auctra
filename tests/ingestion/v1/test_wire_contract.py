import json
from datetime import datetime, timezone
from pathlib import Path

import pytest

from ingestion.v1.envelope import (
    build_batch_request,
    build_complete_request,
    build_fail_request,
    build_run_start_request,
)
from ingestion.v1.serializer import assert_camel_case_keys, serialize_record
from models.auction import DocumentRef, StoredAssetRef
from scrapers.sources.baank_net import BaankNetScraper
from tests.ingestion.v1.conftest import validate_against_schema
from tests.scrapers.sources.baank_net.helpers import make_settings

OBSERVED_AT = datetime(2026, 8, 15, 8, 31, 0, tzinfo=timezone.utc)


def _auction_from_listing_fixture(name: str):

    path = Path(__file__).resolve().parents[2] / "fixtures" / "baanknet" / name
    body = json.loads(path.read_text(encoding="utf-8"))
    scraper = BaankNetScraper(make_settings())
    hits = scraper._extract_properties(body)
    auction = scraper._try_map_item(hits[0])
    assert auction is not None
    return auction


def test_serialize_baanknet_normal_validates_against_record_schema(record_schema):
    auction = _auction_from_listing_fixture("listing_normal.json")
    wire = serialize_record(auction, observed_at=OBSERVED_AT)

    assert wire["recordKey"] == "BAANKNET:293156"
    assert wire["sourceRecordId"] == "293156"
    assert wire["property"]["propertyType"] == "OTHER"  # LAND_PLOT → OTHER on wire
    assert wire["property"]["address"]["line1"].startswith("All that piece")
    assert wire["property"]["address"]["locality"] == "UTTARAHALLI"
    assert wire["property"]["address"]["district"] == "Bengaluru Urban"
    assert wire["property"]["subType"] == "Plot"
    assert wire["auction"]["sourceAuctionId"] == "339016"
    assert wire["auction"]["reservePrice"]["amount"] == "6300000.00"
    assert wire["property"]["area"]["unit"] == "SQ_FT"
    assert wire["auction"]["status"] == "SCHEDULED"
    assert isinstance(wire["auction"]["reservePrice"]["amount"], str)

    assert_camel_case_keys(wire)
    validate_against_schema(wire, record_schema)


def test_serialize_document_is_primary(record_schema):
    auction = _auction_from_listing_fixture("listing_normal.json")
    auction.documents = [
        DocumentRef(
            document_type="PHOTO",
            source_url="https://cdn.example.com/photo.jpg",
            original_filename="photo.jpg",
            mime_type="image/jpeg",
            is_primary=True,
        )
    ]

    wire = serialize_record(auction, observed_at=OBSERVED_AT)

    assert wire["documents"][0]["isPrimary"] is True
    validate_against_schema(wire, record_schema)


def test_serialize_missing_optional_still_validates(record_schema):
    auction = _auction_from_listing_fixture("listing_missing_optional.json")
    wire = serialize_record(auction, observed_at=OBSERVED_AT)

    assert wire["recordKey"] == "BAANKNET:289007"
    assert wire["property"]["propertyType"] == "RESIDENTIAL"
    assert "area" not in wire["property"]
    assert wire["auction"]["status"] == "DRAFT"
    assert wire["auction"]["auctionStartsAt"] == "2026-08-15T08:31:00Z"

    validate_against_schema(wire, record_schema)


def test_serialize_type_token_line1_uses_property_title(record_schema):
    auction = _auction_from_listing_fixture("listing_line1_type_token.json")
    wire = serialize_record(auction, observed_at=OBSERVED_AT)

    assert wire["property"]["address"]["line1"].startswith("All that piece")
    assert wire["property"]["address"]["line1"] != "RESIDENTIAL"

    validate_against_schema(wire, record_schema)


def test_batch_envelope_validates(batch_request_schema, record_schema):
    auction = _auction_from_listing_fixture("listing_normal.json")
    record = serialize_record(auction, observed_at=OBSERVED_AT)
    validate_against_schema(record, record_schema)

    batch = build_batch_request(batch_id="batch-001", sequence=1, records=[record])
    assert_camel_case_keys(batch)
    validate_against_schema(batch, batch_request_schema)


def test_lenient_serialize_omits_missing_line1():
    auction = _auction_from_listing_fixture("listing_normal.json")
    auction.property.address.line1 = None

    wire = serialize_record(auction, observed_at=OBSERVED_AT, lenient=True)

    assert "line1" not in wire["property"]["address"]
    assert wire["property"]["address"]["city"] == "Bengaluru"


def test_serialize_asset_class_vehicle_fixture(record_schema, contracts_root):

    fixture_path = contracts_root / "fixtures" / "record.valid-asset-class-vehicle.json"
    if not fixture_path.is_file():
        pytest.skip("record.valid-asset-class-vehicle.json not in API contracts")
    fixture = json.loads(fixture_path.read_text(encoding="utf-8"))
    validate_against_schema(fixture, record_schema)
    assert fixture["assetClass"] == "VEHICLE"
    assert fixture["property"]["subType"] == "Others"


def test_lenient_serialize_sparse_incomplete_listing(record_schema):
    auction = _auction_from_listing_fixture("listing_missing_optional.json")
    auction.bank_name = None
    auction.bank_branch = None
    auction.reserve_price = None
    auction.indicative_market_value = None
    auction.auction_start_at = None
    auction.property.property_type = None

    wire = serialize_record(auction, observed_at=OBSERVED_AT, lenient=True)

    assert "propertyType" not in wire["property"]
    assert "bankName" not in wire["auction"]
    assert "reservePrice" not in wire["auction"]
    assert "auctionStartsAt" not in wire["auction"]
    assert "status" not in wire["auction"]
    assert wire["auction"] == {}
    assert wire["recordKey"] == "BAANKNET:289007"

    validate_against_schema(wire, record_schema)


def test_serialize_storage_backed_assets_validates(record_schema):
    auction = _auction_from_listing_fixture("listing_normal.json")
    storage = StoredAssetRef(
        storage_bucket="auctra-storage",
        storage_key="ingestion/baanknet/run/BAANKNET__293156/documents/notice.pdf",
        checksum_sha256="a" * 64,
        byte_size=128,
        mime_type="application/pdf",
        original_filename="notice.pdf",
    )
    auction.documents = [
        DocumentRef(
            document_type="NOTICE",
            source_url="https://cdn.example.com/notice.pdf",
            original_filename="notice.pdf",
            mime_type="application/pdf",
            storage=storage,
        ),
        DocumentRef(
            document_type="PHOTO",
            source_url="https://cdn.example.com/photo.jpg",
            original_filename="photo.jpg",
            mime_type="image/jpeg",
            storage=StoredAssetRef(
                storage_bucket="auctra-storage",
                storage_key="ingestion/baanknet/run/BAANKNET__293156/photos/photo.jpg",
                checksum_sha256="b" * 64,
                byte_size=4096,
                mime_type="image/jpeg",
                original_filename="photo.jpg",
            ),
        ),
    ]
    auction.source_snapshot = StoredAssetRef(
        storage_bucket="auctra-storage",
        storage_key="ingestion/baanknet/run/BAANKNET__293156/snapshots/source-snapshot.json",
        checksum_sha256="c" * 64,
        byte_size=2048,
        mime_type="application/json",
        original_filename="source-snapshot.json",
    )

    wire = serialize_record(auction, observed_at=OBSERVED_AT)

    assert "sourceUrl" not in wire["documents"][0]
    assert wire["documents"][0]["storageBucket"] == "auctra-storage"
    assert wire["documents"][0]["checksumSha256"] == "a" * 64
    assert wire["documents"][1]["documentType"] == "PHOTO"
    assert wire["sourceSnapshot"]["mimeType"] == "application/json"
    assert wire["sourceSnapshot"]["byteSize"] == 2048

    assert_camel_case_keys(wire)
    validate_against_schema(wire, record_schema)


def test_run_complete_fail_envelopes_validate(
    run_start_request_schema,
    complete_request_schema,
    fail_request_schema,
):
    started = build_run_start_request(
        client_run_id="client-run-1",
        mode="TARGETED",
        scope={"city": "Bengaluru", "bank": "Union Bank", "pageLimit": 10},
        started_at=OBSERVED_AT,
        scraper_version="test",
    )
    validate_against_schema(started, run_start_request_schema)

    complete = build_complete_request(
        ended_at=OBSERVED_AT,
        last_sequence=1,
        discovered_count=10,
        submitted_record_count=9,
        locally_rejected_count=1,
        is_complete=False,
    )
    validate_against_schema(complete, complete_request_schema)

    fail = build_fail_request(
        ended_at=OBSERVED_AT,
        last_attempted_sequence=2,
        last_acknowledged_sequence=1,
        code="SOURCE_RETRY_EXHAUSTED",
        message="Safe summary",
        retryable=False,
    )
    validate_against_schema(fail, fail_request_schema)


def test_local_backend_contract_accepts_enrichment_money_and_ownership(record_schema):
    auction = _auction_from_listing_fixture("listing_normal.json")
    auction.property.ownership_of_property = "Joint ownership"
    auction.property.price_per_sq_feet = 5250.5
    auction.indicative_market_value = 7500000.0
    wire = serialize_record(auction, observed_at=OBSERVED_AT)
    assert wire["property"]["ownershipOfProperty"] == "Joint ownership"
    assert wire["property"]["pricePerSqFeet"] == {"amount": "5250.50", "currency": "INR"}
    assert wire["auction"]["indicativeMarketValue"] == {"amount": "7500000.00", "currency": "INR"}
    validate_against_schema(wire, record_schema)
    for field in ("ownershipOfProperty", "pricePerSqFeet"):
        wire["property"][field] = None
    wire["auction"]["indicativeMarketValue"] = None
    validate_against_schema(wire, record_schema)
