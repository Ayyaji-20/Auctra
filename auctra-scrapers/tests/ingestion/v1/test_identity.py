from dataclasses import replace
from datetime import datetime, timezone

from ingestion.v1.constants import FINGERPRINT_VERSION
from ingestion.v1.hashes import auction_hash, listing_hash
from ingestion.v1.identity import (
    fallback_fingerprint_v1,
    namespaced_source_id,
    resolve_listing_identity,
)
from ingestion.v1.serializer import serialize_record
from models.auction import Address, AuctionSubmission, PropertySubmission
from tests.ingestion.v1.conftest import validate_against_schema
from tests.ingestion.v1.test_hashes import OBSERVED_AT, build_auction

# Pinned so an accidental change to fingerprint normalization fails loudly.
EXPECTED_FALLBACK_FINGERPRINT = (
    "cd55461e6b90fecf9782cb0cc377095e49ac75bfa6c2a9adcf25de7819c57f9e"
)


def _build_fingerprint_auction(*, external_id: str = "") -> AuctionSubmission:
    auction = build_auction()
    return replace(auction, external_id=external_id)


def test_same_source_id_is_stable_across_resolution():
    auction = build_auction()
    first = resolve_listing_identity(auction)
    second = resolve_listing_identity(auction)

    assert first == second
    assert first.record_key == "BAANKNET:293156"
    assert first.strategy == "SOURCE_ID"
    assert first.source_record_id == "293156"


def test_different_sources_do_not_collide_on_same_external_id():
    auction_a = build_auction()
    auction_b = replace(build_auction(), source_name="OTHER_SOURCE")

    key_a = namespaced_source_id(auction_a.source_name, auction_a.external_id)
    key_b = namespaced_source_id(auction_b.source_name, auction_b.external_id)

    assert key_a == "BAANKNET:293156"
    assert key_b == "OTHERSOURCE:293156"
    assert key_a != key_b


def test_formatting_only_changes_do_not_alter_fallback_fingerprint():
    base = _build_fingerprint_auction()
    spaced = replace(
        base,
        property=replace(
            base.property,
            address=replace(
                base.property.address,
                line1="  UTTARAHALLI  ",
                city="  Bengaluru ",
                postal_code=" 560061 ",
            ),
        ),
    )

    assert fallback_fingerprint_v1(base) == fallback_fingerprint_v1(spaced)


def test_reserve_price_change_does_not_change_source_identity():
    auction = build_auction()
    repriced = replace(auction, reserve_price=6400000.0)

    assert resolve_listing_identity(auction).record_key == resolve_listing_identity(
        repriced
    ).record_key
    assert auction_hash(repriced) != auction_hash(auction)


def test_ambiguous_fallback_is_marked_for_review():
    auction = replace(
        _build_fingerprint_auction(),
        property=PropertySubmission(
            property_type="OTHER",
            address=Address(line1="", city="", state="Karnataka"),
        ),
    )
    identity = resolve_listing_identity(auction)

    assert identity.strategy == "FINGERPRINT"
    assert identity.source_record_id is None
    assert identity.fallback_fingerprint is not None
    assert identity.fingerprint_version == FINGERPRINT_VERSION
    assert identity.ambiguous is True


def test_fallback_fingerprint_is_deterministic_and_pinned():
    auction = _build_fingerprint_auction()
    digest = fallback_fingerprint_v1(auction)

    assert digest == EXPECTED_FALLBACK_FINGERPRINT
    assert digest == fallback_fingerprint_v1(auction)
    assert digest != listing_hash(auction)


def test_fingerprint_identity_serializes_and_validates(record_schema):
    auction = _build_fingerprint_auction()
    wire = serialize_record(auction, observed_at=OBSERVED_AT)

    assert wire["identity"]["strategy"] == "FINGERPRINT"
    assert wire["sourceRecordId"] is None
    assert wire["identity"]["fallbackFingerprint"] == EXPECTED_FALLBACK_FINGERPRINT
    assert wire["recordKey"] == f"BAANKNET:fp:{EXPECTED_FALLBACK_FINGERPRINT}"
    assert wire["identity"]["fingerprintVersion"] == FINGERPRINT_VERSION

    validate_against_schema(wire, record_schema)


def test_baanknet_happy_path_uses_source_id_strategy():
    auction = build_auction()
    wire = serialize_record(auction, observed_at=OBSERVED_AT)

    assert wire["recordKey"] == "BAANKNET:293156"
    assert wire["identity"]["strategy"] == "SOURCE_ID"
    assert wire["identity"]["fallbackFingerprint"] is None
