"""Tests for discovery-summary serialization and resume parsing."""

from __future__ import annotations

import pytest

from scrapers.sources.baank_net.discovery_state import (
    build_resume_state,
    discovery_summary_payload,
    listing_refs_from_payload,
    read_discovery_payload,
    resume_payload_mismatch,
    run_mode_for,
)
from scrapers.sources.baank_net.models import BaankNetListingRef, DiscoveryRunResult


def _discovery(**overrides) -> DiscoveryRunResult:
    defaults = dict(
        filters={"cityId": 3974},
        page_size=25,
        max_pages=None,
        end_page=None,
        start_page=1,
        pages_visited=2,
        listing_refs=[
            BaankNetListingRef(
                property_detail_id="295100",
                source_url="https://baanknet.com/property-detail/295100",
                discovered_on_page=1,
                raw_source={"propertyDetailId": 295100},
            )
        ],
        run_state="complete",
        is_complete=True,
        stop_reason="source_termination",
        raw_properties=[{"propertyDetailId": 295100}],
    )
    defaults.update(overrides)
    return DiscoveryRunResult(**defaults)


@pytest.mark.parametrize(
    ("run_state", "is_complete", "expected"),
    [
        ("failed", False, "FAILED"),
        ("aborted", False, "ABORTED"),
        ("running", False, "RUNNING"),
        ("complete", True, "COMPLETE"),
        ("limited", False, "LIMITED"),
    ],
)
def test_run_mode_for(run_state, is_complete, expected):
    discovery = _discovery(run_state=run_state, is_complete=is_complete)
    assert run_mode_for(discovery) == expected


def test_discovery_summary_payload_round_trips_listing_refs():
    payload = discovery_summary_payload(
        _discovery(),
        source="baank_net",
        client_run_id="run-1",
        mapping_errors=[],
    )
    assert payload["clientRunId"] == "run-1"
    assert payload["count"] == 1
    assert payload["listingRefs"][0]["recordKey"] == "BAANKNET:295100"

    refs = listing_refs_from_payload(payload)
    assert [ref.property_detail_id for ref in refs] == ["295100"]
    assert refs[0].raw_source == {"propertyDetailId": 295100}


def test_discovery_summary_payload_omits_raw_listings_when_empty():
    payload = discovery_summary_payload(
        _discovery(raw_properties=[]),
        source="baank_net",
        client_run_id="run-1",
        mapping_errors=[],
    )
    assert "properties" not in payload


def test_read_discovery_payload_missing_file_is_not_a_warning(tmp_path):
    payload, warning = read_discovery_payload(tmp_path / "absent.json")
    assert payload is None
    assert warning is None


def test_read_discovery_payload_warns_on_corrupt_file(tmp_path):
    path = tmp_path / "broken.json"
    path.write_text("{not json", encoding="utf-8")
    payload, warning = read_discovery_payload(path)
    assert payload is None
    assert warning is not None


def test_resume_payload_mismatch_detects_other_run():
    mismatch = resume_payload_mismatch(
        {"clientRunId": "other"},
        client_run_id="run-1",
        current_filters={},
    )
    assert mismatch is not None and "clientRunId" in mismatch


def test_resume_payload_mismatch_detects_scope_change():
    mismatch = resume_payload_mismatch(
        {"clientRunId": "run-1", "filters": {"cityId": 1}},
        client_run_id="run-1",
        current_filters={"cityId": 2},
    )
    assert mismatch is not None and "filters" in mismatch


def test_resume_payload_mismatch_accepts_matching_run():
    assert (
        resume_payload_mismatch(
            {"clientRunId": "run-1", "filters": {"cityId": 1}},
            client_run_id="run-1",
            current_filters={"cityId": 1},
        )
        is None
    )


def test_build_resume_state_derives_missing_fields():
    refs = [
        BaankNetListingRef(
            property_detail_id="1",
            source_url="u1",
            discovered_on_page=1,
        ),
        BaankNetListingRef(
            property_detail_id="2",
            source_url="u2",
            discovered_on_page=2,
        ),
    ]
    state = build_resume_state({}, refs, default_start_page=7)

    assert state.pages_visited == 2
    assert state.start_page == 7
    assert state.visited_discovery_states == [1, 2]
    assert state.duplicates_skipped == 0
    assert state.pagination_loop_detected is False
    assert state.raw_properties == []


def test_build_resume_state_prefers_recorded_values():
    refs = [
        BaankNetListingRef(
            property_detail_id="1",
            source_url="u1",
            discovered_on_page=4,
        )
    ]
    state = build_resume_state(
        {
            "pagesVisited": 3,
            "startPage": 2,
            "visitedDiscoveryStates": [2, 3, 4],
            "duplicatesSkipped": 5,
            "paginationLoopDetected": True,
            "properties": [{"propertyDetailId": 1}, "junk"],
        },
        refs,
        default_start_page=1,
    )

    assert state.pages_visited == 3
    assert state.start_page == 2
    assert state.visited_discovery_states == [2, 3, 4]
    assert state.duplicates_skipped == 5
    assert state.pagination_loop_detected is True
    assert state.raw_properties == [{"propertyDetailId": 1}]


def test_listing_refs_from_payload_skips_malformed_entries():
    refs = listing_refs_from_payload(
        {
            "listingRefs": [
                "junk",
                {"propertyDetailId": 1},
                {"discoveredOnPage": 1},
                {"propertyDetailId": 2, "discoveredOnPage": 3, "sourceUrl": "u"},
            ]
        }
    )
    assert [ref.property_detail_id for ref in refs] == ["2"]
    assert refs[0].discovered_on_page == 3
