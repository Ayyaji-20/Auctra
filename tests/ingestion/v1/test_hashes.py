from dataclasses import replace
from datetime import datetime, timedelta, timezone

import pytest

from ingestion.v1.constants import HASH_VERSION
from ingestion.v1.hashes import auction_hash, listing_hash, record_hashes
from ingestion.v1.identity import resolve_listing_identity
from ingestion.v1.serializer import serialize_record
from models.auction import (
    Address,
    AreaMeasure,
    AuctionSubmission,
    DocumentRef,
    PropertySubmission,
    StoredAssetRef,
)
from scrapers.sources.baank_net import BaankNetScraper
from tests.scrapers.sources.baank_net.helpers import (
    load_fixture,
    make_settings,
    make_source_config,
    no_detail_http,
)
from utils.http_client import HttpResponse

IST = timezone(timedelta(hours=5, minutes=30))
OBSERVED_AT = datetime(2026, 8, 15, 8, 31, 0, tzinfo=timezone.utc)

# Pinned so a normalization change fails the test.
EXPECTED_LISTING_HASH = "a5fbfde92e159b38515a5fb6d1ee718840da413ef00d3aa7947edf1107a87bbe"
EXPECTED_AUCTION_HASH = "5408e31ac3b36e911feed9b9e899fc2ddadb5bf8171066cfd3cee355d87eb684"


def build_auction(tz: timezone = timezone.utc) -> AuctionSubmission:
    return AuctionSubmission(
        source_name="BAANKNET",
        external_id="293156",
        bank_name="Union Bank of India",
        external_property_id="UBI-293156",
        property=PropertySubmission(
            property_type="LAND_PLOT",
            address=Address(
                line1="UTTARAHALLI",
                city="Bengaluru",
                state="Karnataka",
                postal_code="560061",
            ),
            title="Plot at Uttarahalli",
            description="All that piece and parcel",
            area_value=1200.0,
            area_unit="SQFT",
            occupancy_status="VACANT",
        ),
        reserve_price=6300000.0,
        emd_amount=630000.0,
        auction_start_at=datetime(2026, 9, 10, 6, 30, tzinfo=tz),
        auction_end_at=datetime(2026, 9, 10, 11, 30, tzinfo=tz),
        emd_deadline_at=datetime(2026, 9, 10, 6, 30, tzinfo=tz),
        source_url="https://baanknet.com/property-detail/293156",
    )


@pytest.fixture
def auction() -> AuctionSubmission:
    return build_auction()


def test_hashes_match_pinned_digests(auction):
    hashes = record_hashes(auction)

    assert hashes["listingHash"] == EXPECTED_LISTING_HASH
    assert hashes["auctionHash"] == EXPECTED_AUCTION_HASH
    assert hashes["hashVersion"] == HASH_VERSION


def test_same_instant_in_different_offsets_hashes_identically():
    utc_auction = build_auction(timezone.utc)
    ist_auction = replace(
        utc_auction,
        auction_start_at=datetime(2026, 9, 10, 12, 0, tzinfo=IST),
        auction_end_at=datetime(2026, 9, 10, 17, 0, tzinfo=IST),
        emd_deadline_at=datetime(2026, 9, 10, 12, 0, tzinfo=IST),
    )

    assert auction_hash(ist_auction) == auction_hash(utc_auction)


def test_naive_datetime_is_treated_as_utc(auction):
    naive = replace(auction, auction_start_at=datetime(2026, 9, 10, 6, 30))

    assert auction_hash(naive) == auction_hash(auction)


def test_sub_second_jitter_is_not_a_change(auction):
    jittered = replace(
        auction,
        auction_start_at=datetime(2026, 9, 10, 6, 30, 0, 250_000, tzinfo=timezone.utc),
    )

    assert auction_hash(jittered) == auction_hash(auction)


def test_listing_whitespace_formatting_is_not_a_change(auction):
    spaced = replace(
        auction,
        property=replace(
            auction.property,
            title="  Plot at Uttarahalli  ",
            address=replace(
                auction.property.address,
                line1="  UTTARAHALLI  ",
                city="  Bengaluru ",
            ),
        ),
    )

    assert listing_hash(spaced) == listing_hash(auction)


def test_changed_auction_field_changes_only_auction_hash(auction):
    repriced = replace(auction, reserve_price=6400000.0)

    assert auction_hash(repriced) != auction_hash(auction)
    assert listing_hash(repriced) == listing_hash(auction)


def test_emd_change_changes_only_auction_hash(auction):
    changed = replace(auction, emd_amount=700000.0)

    assert auction_hash(changed) != auction_hash(auction)
    assert listing_hash(changed) == listing_hash(auction)


def test_auction_status_change_changes_only_auction_hash(auction):
    scheduled = replace(
        auction,
        source_auction_id="339016",
        source_auction_status="1",
        is_auction_available=True,
    )
    unscheduled = replace(
        scheduled,
        source_auction_id=None,
        source_auction_status=None,
        is_auction_available=False,
    )

    assert auction_hash(scheduled) != auction_hash(unscheduled)
    assert listing_hash(scheduled) == listing_hash(unscheduled)


def test_changed_listing_field_changes_only_listing_hash(auction):
    moved = replace(
        auction,
        property=replace(
            auction.property,
            address=replace(auction.property.address, line1="KENGERI"),
        ),
    )

    assert listing_hash(moved) != listing_hash(auction)
    assert auction_hash(moved) == auction_hash(auction)


def test_hash_change_does_not_change_listing_identity(auction):
    repriced = replace(auction, reserve_price=6400000.0)
    moved = replace(
        auction,
        property=replace(
            auction.property,
            address=replace(auction.property.address, line1="KENGERI"),
        ),
    )

    base_key = resolve_listing_identity(auction).record_key
    assert resolve_listing_identity(repriced).record_key == base_key
    assert resolve_listing_identity(moved).record_key == base_key


def test_image_order_does_not_affect_listing_hash(auction):
    forward = listing_hash(auction, image_ids=["img-1", "img-2"])
    reversed_order = listing_hash(auction, image_ids=["img-2", "img-1"])

    assert forward == reversed_order


def test_hash_rounding_agrees_with_serialized_amount():
    auction = replace(build_auction(), reserve_price=12.345, emd_amount=None)
    wire = serialize_record(auction, observed_at=OBSERVED_AT)

    assert wire["auction"]["reservePrice"]["amount"] == "12.35"
    assert auction_hash(auction) == auction_hash(replace(auction, reserve_price=12.35))


def test_baanknet_fixture_maps_auction_fields_for_hash(tmp_path):

    scraper = BaankNetScraper(
        make_settings(),
        source_config=make_source_config(),
    )
    with no_detail_http(scraper):
        auctions = scraper.parse_response(
            HttpResponse(
                status_code=200, text="", body=load_fixture("listing_normal.json")
            )
        )
    auction = auctions[0]

    assert auction.source_auction_id == "339016"
    assert auction.source_auction_status == "1"
    assert auction.is_auction_available is True
    assert auction_hash(auction) != auction_hash(build_auction())


def test_split_area_fields_change_listing_hash(auction):
    split = replace(
        auction,
        property=replace(
            auction.property,
            built_up_area=AreaMeasure(value=1089.0, unit="SQFT"),
            carpet_area=AreaMeasure(value=5.0, unit="SQFT"),
        ),
    )

    assert listing_hash(split) != listing_hash(auction)
    assert auction_hash(split) == auction_hash(auction)


def test_locality_and_district_change_listing_hash(auction):
    moved = replace(
        auction,
        property=replace(
            auction.property,
            address=replace(
                auction.property.address,
                locality="Bommasandra",
                district="Bengaluru Urban",
            ),
        ),
    )

    assert listing_hash(moved) != listing_hash(auction)
    assert auction_hash(moved) == auction_hash(auction)


def test_inspection_ends_at_changes_auction_hash(auction):
    changed = replace(
        auction,
        inspection_ends_at=datetime(2026, 9, 9, 6, 30, tzinfo=timezone.utc),
    )

    assert auction_hash(changed) != auction_hash(auction)
    assert listing_hash(changed) == listing_hash(auction)


def test_owner_name_change_changes_only_listing_hash(auction):
    changed = replace(
        auction,
        property=replace(auction.property, owner_name="Rajesh Kumar"),
    )

    assert listing_hash(changed) != listing_hash(auction)
    assert auction_hash(changed) == auction_hash(auction)


def test_coordinates_change_changes_only_listing_hash(auction):
    changed = replace(
        auction,
        property=replace(
            auction.property,
            latitude="12.9716",
            longitude="77.5946",
        ),
    )

    assert listing_hash(changed) != listing_hash(auction)
    assert auction_hash(changed) == auction_hash(auction)


def test_contact_change_changes_only_auction_hash(auction):
    changed = replace(auction, contact_name="Branch Manager", contact_phone="9876543210")

    assert auction_hash(changed) != auction_hash(auction)
    assert listing_hash(changed) == listing_hash(auction)


def test_notice_document_change_changes_only_listing_hash(auction):
    notice = DocumentRef(
        document_type="NOTICE",
        source_url="https://baanknet.com/files/notice.pdf",
        source_document_id="293156:notice",
    )
    with_notice = replace(auction, documents=[notice])

    assert listing_hash(with_notice) != listing_hash(auction)
    assert auction_hash(with_notice) == auction_hash(auction)


def test_stored_document_checksum_change_changes_listing_hash(auction):
    storage_a = StoredAssetRef(
        storage_bucket="auctra-storage",
        storage_key="ingestion/notice-a.pdf",
        checksum_sha256="a" * 64,
        byte_size=100,
        mime_type="application/pdf",
        original_filename="notice.pdf",
    )
    storage_b = replace(storage_a, checksum_sha256="b" * 64)
    doc_a = DocumentRef(document_type="NOTICE", source_url="", storage=storage_a)
    doc_b = DocumentRef(document_type="NOTICE", source_url="", storage=storage_b)
    first = replace(auction, documents=[doc_a])
    second = replace(auction, documents=[doc_b])

    assert listing_hash(first) != listing_hash(second)
    assert auction_hash(first) == auction_hash(second)


def test_amenities_and_asset_class_change_listing_hash(auction):
    enriched = replace(
        auction,
        asset_class="PROPERTY",
        property=replace(auction.property, amenities=["Lift", "Parking"]),
    )

    assert listing_hash(enriched) != listing_hash(auction)
    assert auction_hash(enriched) == auction_hash(auction)


def test_serialized_record_hash_detects_enrichment_only_change(auction):
    baseline = serialize_record(auction, observed_at=OBSERVED_AT)
    enriched = replace(
        auction,
        property=replace(auction.property, owner_name="Updated Owner"),
    )
    updated = serialize_record(enriched, observed_at=OBSERVED_AT)

    assert baseline["hashes"]["listingHash"] != updated["hashes"]["listingHash"]
    assert baseline["hashes"]["auctionHash"] == updated["hashes"]["auctionHash"]
    assert baseline["recordKey"] == updated["recordKey"]


def test_ownership_of_property_change_changes_only_listing_hash(auction):
    changed = replace(
        auction,
        property=replace(auction.property, ownership_of_property="Freehold"),
    )

    assert listing_hash(changed) != listing_hash(auction)
    assert auction_hash(changed) == auction_hash(auction)


def test_ownership_of_property_whitespace_normalization_invariance(auction):
    clean = replace(
        auction,
        property=replace(auction.property, ownership_of_property="Freehold"),
    )
    spaced = replace(
        auction,
        property=replace(auction.property, ownership_of_property="   Freehold   "),
    )

    assert listing_hash(clean) == listing_hash(spaced)


def test_price_per_sq_feet_change_changes_only_listing_hash(auction):
    priced = replace(
        auction,
        property=replace(auction.property, price_per_sq_feet=5250.0),
    )

    assert listing_hash(priced) != listing_hash(auction)
    assert auction_hash(priced) == auction_hash(auction)


def test_price_per_sq_feet_numeric_and_currency_formatting_invariance(auction):
    p_float = replace(
        auction,
        property=replace(auction.property, price_per_sq_feet=5250.0),
    )
    p_int = replace(
        auction,
        property=replace(auction.property, price_per_sq_feet=5250),
    )
    p_float2 = replace(
        auction,
        property=replace(auction.property, price_per_sq_feet=5250.00),
    )

    assert listing_hash(p_float) == listing_hash(p_int) == listing_hash(p_float2)

    different_currency = replace(p_float, currency="USD")
    assert listing_hash(different_currency) != listing_hash(p_float)
    assert auction_hash(different_currency) == auction_hash(p_float)


def test_indicative_market_value_change_changes_only_listing_hash(auction):
    priced = replace(auction, indicative_market_value=7500000.0)

    assert listing_hash(priced) != listing_hash(auction)
    assert auction_hash(priced) == auction_hash(auction)


def test_indicative_market_value_numeric_and_currency_formatting_invariance(auction):
    v_float = replace(auction, indicative_market_value=7500000.0)
    v_int = replace(auction, indicative_market_value=7500000)
    v_float2 = replace(auction, indicative_market_value=7500000.00)

    assert listing_hash(v_float) == listing_hash(v_int) == listing_hash(v_float2)

    different_currency = replace(v_float, currency="EUR")
    assert listing_hash(different_currency) != listing_hash(v_float)
    assert auction_hash(different_currency) == auction_hash(v_float)

