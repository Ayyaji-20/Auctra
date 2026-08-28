"""Unit tests for run-scoped crawl state (issue #9)."""

from __future__ import annotations

import pytest

from scrapers.base.exceptions import ScrapeError
from scrapers.crawl.run_state import CrawlRunState


def test_listing_identity_is_namespaced():
    state = CrawlRunState(source_name="BAANKNET")
    assert state.listing_identity("1001") == "BAANKNET:1001"


def test_try_admit_listing_allows_first_emit_only():
    state = CrawlRunState(source_name="BAANKNET")

    assert state.try_admit_listing("1001") is True
    assert state.try_admit_listing("1001") is False
    assert state.duplicates_skipped == 1


def test_begin_discovery_state_tracks_pages_in_visit_order():
    state = CrawlRunState(source_name="BAANKNET")
    state.begin_discovery_state(1)
    state.begin_discovery_state(2)

    assert state.visited_discovery_states == [1, 2]


def test_begin_discovery_state_rejects_repeated_page():
    state = CrawlRunState(source_name="BAANKNET")
    state.begin_discovery_state(1)

    with pytest.raises(ScrapeError, match="pagination loop"):
        state.begin_discovery_state(1)

    assert state.pagination_loop_detected is True


def test_next_discovery_page_returns_incremented_page():
    state = CrawlRunState(source_name="BAANKNET")
    assert state.next_discovery_page(3) == 4
