"""Tests for BaankNet source snapshot payload."""

from scrapers.sources.baank_net.source_snapshot import (
    BaankNetSourceSnapshot,
    build_source_snapshot_bytes,
)


def test_build_source_snapshot_bytes_is_stable_json():
    snapshot = BaankNetSourceSnapshot(
        property_detail_id="295517",
        listing={"propertyDetailId": 295517},
        detail={"bankBranch": "Main"},
    )
    body = build_source_snapshot_bytes(snapshot)
    assert body == (
        b'{"detail":{"bankBranch":"Main"},'
        b'"listing":{"propertyDetailId":295517},'
        b'"propertyDetail":null,'
        b'"propertyDetailId":"295517"}'
    )
