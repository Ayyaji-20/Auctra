"""BaankNet page-local dedupe tests."""

from __future__ import annotations

import json
from unittest.mock import patch

import pytest

from config.settings import Settings
from scrapers.base.exceptions import ScrapeError
from scrapers.crawl.run_state import CrawlRunState
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper
from tests.scrapers.sources.baank_net.helpers import (
    load_fixture,
    make_settings,
    make_source_config,
    mock_urlopen_response,
)


@pytest.fixture
def seen_settings() -> Settings:
    return make_settings()


@pytest.fixture
def seen_source_config() -> BaankNetConfig:
    return make_source_config(page_size=2, max_pages=None)


@patch("utils.http_client.urlopen")
def test_discover_reports_same_page_duplicate_count(mock_urlopen, tmp_path):
    settings = Settings(scraper_request_delay_seconds=0.01, _env_file=None)
    source_config = make_source_config(
        page_size=10,
        max_pages=1,
    )
    body = json.dumps(load_fixture("listing_page1_duplicate_hit.json")).encode()
    mock_urlopen.return_value = mock_urlopen_response(body=body)

    scraper = BaankNetScraper(settings, source_config=source_config)
    result = scraper.discover()

    assert result.discovered_count == 2
    assert result.listing_refs == []
    assert result.duplicates_skipped == 1
    assert result.visited_discovery_states == [1]
    assert result.pagination_loop_detected is False
    assert not (tmp_path / "out.json").exists()


@patch("utils.http_client.urlopen")
def test_discover_does_not_dedupe_across_pages(
    mock_urlopen, seen_settings, seen_source_config, tmp_path
):
    page1 = load_fixture("listing_page1_envelope.json")
    page2 = json.loads(json.dumps(page1))
    page2["data"]["currentPage"] = 2
    page2["data"]["totalPages"] = 2
    mock_urlopen.side_effect = [
        mock_urlopen_response(body=json.dumps(page1).encode()),
        mock_urlopen_response(body=json.dumps(page2).encode()),
    ]

    scraper = BaankNetScraper(seen_settings, source_config=seen_source_config)
    result = scraper.discover()

    assert result.pages_visited == 2
    assert result.discovered_count == 4
    assert result.duplicates_skipped == 0
    assert result.visited_discovery_states == [1, 2]


@patch.object(CrawlRunState, "next_discovery_page", return_value=1)
@patch("utils.http_client.urlopen")
def test_discover_marks_pagination_loop_in_memory(
    mock_urlopen, _mock_next, seen_settings, seen_source_config, tmp_path
):
    page1 = json.dumps(load_fixture("listing_page1_envelope.json")).encode()
    mock_urlopen.return_value = mock_urlopen_response(body=page1)

    scraper = BaankNetScraper(seen_settings, source_config=seen_source_config)

    with pytest.raises(ScrapeError, match="pagination loop"):
        scraper.discover()

    discovery = scraper.last_discovery
    assert discovery is not None
    assert discovery.run_state == "failed"
    assert discovery.stop_reason == "pagination_loop"
    assert discovery.pagination_loop_detected is True
    assert discovery.visited_discovery_states == [1]
    assert discovery.discovered_count == 2
    assert not (tmp_path / "out.json").exists()


@patch("utils.http_client.urlopen")
def test_next_run_revisits_previously_seen_listings(mock_urlopen, tmp_path):
    settings = Settings(scraper_request_delay_seconds=0.01, _env_file=None)
    source_config = make_source_config(
        page_size=10,
        max_pages=1,
    )
    body = json.dumps(load_fixture("listing_page1_envelope.json")).encode()
    mock_urlopen.return_value = mock_urlopen_response(body=body)

    first = BaankNetScraper(settings, source_config=source_config)
    first_result = first.discover()

    second = BaankNetScraper(settings, source_config=source_config)
    second_result = second.discover()

    assert first_result.discovered_count == 2
    assert second_result.discovered_count == 2
    assert first_result.duplicates_skipped == 0
    assert second_result.duplicates_skipped == 0
