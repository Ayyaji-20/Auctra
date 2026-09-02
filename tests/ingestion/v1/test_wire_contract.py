from datetime import datetime, timezone

from config.settings import Settings
from ingestion.v1.envelope import (
    build_batch_request,
    build_complete_request,
    build_fail_request,
    build_run_start_request,
)
from ingestion.v1.serializer import assert_camel_case_keys, serialize_record
from scrapers.sources.baank_net import BaankNetScraper
from tests.ingestion.v1.conftest import validate_against_schema

FIXTURES = Settings(scraper_request_delay_seconds=0.01, _env_file=None)
OBSERVED_AT = datetime(2026, 8, 15, 8, 31, 0, tzinfo=timezone.utc)


def _auction_from_listing_fixture(name: str):
    import json
    from pathlib import Path

    path = Path(__file__).resolve().parents[2] / "fixtures" / "baanknet" / name
    body = json.loads(path.read_text(encoding="utf-8"))
    scraper = BaankNetScraper(FIXTURES)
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
    assert wire["property"]["address"]["line1"] == "UTTARAHALLI"
    assert wire["auction"]["reservePrice"]["amount"] == "6300000.00"
    assert wire["property"]["area"]["unit"] == "SQ_FT"
    assert wire["auction"]["status"] == "SCHEDULED"
    assert isinstance(wire["auction"]["reservePrice"]["amount"], str)

    assert_camel_case_keys(wire)
    validate_against_schema(wire, record_schema)


def test_serialize_missing_optional_still_validates(record_schema):
    auction = _auction_from_listing_fixture("listing_missing_optional.json")
    wire = serialize_record(auction, observed_at=OBSERVED_AT)

    assert wire["recordKey"] == "BAANKNET:289007"
    assert wire["property"]["propertyType"] == "RESIDENTIAL"
    assert wire["property"]["area"] is None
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
