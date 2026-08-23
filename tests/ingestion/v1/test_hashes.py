from dataclasses import replace
from datetime import datetime, timedelta, timezone

import pytest

from ingestion.v1.constants import HASH_VERSION
from ingestion.v1.hashes import auction_hash, listing_hash, record_hashes
from ingestion.v1.serializer import serialize_record
from models.auction import Address, AuctionSubmission, PropertySubmission

IST = timezone(timedelta(hours=5, minutes=30))
OBSERVED_AT = datetime(2026, 8, 15, 8, 31, 0, tzinfo=timezone.utc)

# Digests are pinned so an accidental change to normalization fails loudly instead
# of silently invalidating every stored hash.
EXPECTED_LISTING_HASH = "2b59bd16f3354872b4a28643422d8ca057742a2f5a0ad6bece5ba6f641ad8f6a"
EXPECTED_AUCTION_HASH = "b3720ae49e490efd1ef2c6e981a8a5e35f6f63d359027d0e6ecff205b28a1b60"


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
    # The same moment written as +00:00 and +05:30 must not look like a change,
    # and the digest must not depend on the machine's local timezone.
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


def test_changed_auction_field_changes_only_auction_hash(auction):
    repriced = replace(auction, reserve_price=6400000.0)

    assert auction_hash(repriced) != auction_hash(auction)
    assert listing_hash(repriced) == listing_hash(auction)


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


def test_image_order_does_not_affect_listing_hash(auction):
    forward = listing_hash(auction, image_ids=["img-1", "img-2"])
    reversed_order = listing_hash(auction, image_ids=["img-2", "img-1"])

    assert forward == reversed_order


def test_hash_rounding_agrees_with_serialized_amount():
    # A hash that rounds differently from the wire payload would describe a price
    # the API never received.
    auction = replace(build_auction(), reserve_price=12.345, emd_amount=None)
    wire = serialize_record(auction, observed_at=OBSERVED_AT)

    assert wire["auction"]["reservePrice"]["amount"] == "12.35"
    assert auction_hash(auction) == auction_hash(replace(auction, reserve_price=12.35))
